// Owns the player data for every game mode: live refreshes, cached snapshots, bundled
// curated lists, position mappings, CSV import/export and pool validation.
//
// Each mode has its own pool and never borrows players from another mode. A pool is
// only offered to rooms once it passes validation (exactly 300 unique players, every
// one with a playable position) and can fill a legal 4-3-3 for at least two managers.

import fs from 'node:fs';
import path from 'node:path';
import { kvGet, kvSet, transaction } from '../db.js';
import { FPL_SOURCE, TOP_N, fetchJson, rankBootstrap, compareRank, normName } from './fpl.js';
import { FD_SOURCE, fetchFootballDataSquads, matchProviderPositions } from './footballData.js';
import { ApiFootball, AF_SOURCE, AF_RANKING, AF_RANKING_LABEL, fetchLeague, rankLeague } from './apiFootball.js';
import { loadSeed, parsePositionList, resolvePositions, sortPositions } from './positions.js';
import { parseCsv, toCsv } from './csv.js';
import { generateDemoPlayers, DEMO_META } from './demo.js';
import { checkPoolForRoomSize } from '../engine/feasibility.js';
import { SLOT_TYPES, TYPE_CAP, TYPE_NAME_PLURAL, playerTypes } from '../shared/formation.js';
import { DEFAULT_MODE, MODES, MODE_BY_ID, isMode } from '../shared/modes.js';

const FPL_LABEL = 'Top 300 by FPL points';
const PROVIDER_TTL_MS = 24 * 60 * 60 * 1000;
const KEEP_SNAPSHOTS = 5;
const MAX_MANAGERS = 10;
const MIN_MANAGERS = 2;

/** Position overrides: Premier League keys stay as they always were; other modes are prefixed. */
export const overrideKey = (p, mode = DEFAULT_MODE) => {
  const base = p.code ? `code:${p.code}` : `id:${p.id}`;
  return mode === DEFAULT_MODE ? base : `${mode}|id:${p.id}`;
};

const kindsFor = (mode) => (mode === DEFAULT_MODE ? { live: 'live', csv: 'csv' } : { live: `live:${mode}`, csv: `csv:${mode}` });
const kvKey = (mode, name) => (mode === DEFAULT_MODE ? name : `${name}:${mode}`);

/** Check a ranked list is a playable pool: exactly 300 unique, positioned players. */
export function validatePool(players, { mode = DEFAULT_MODE } = {}) {
  const mk = MODE_BY_ID[mode]?.kind;
  if (!Array.isArray(players) || !players.length) return { ok: false, reason: 'There are no players in this pool yet.' };
  if (players.length !== TOP_N) return { ok: false, reason: `The pool has ${players.length} players; it needs exactly ${TOP_N}.` };
  const ids = new Set();
  const names = new Map();
  for (const p of players) {
    if (ids.has(String(p.id))) return { ok: false, reason: `Player ID ${p.id} appears twice.` };
    ids.add(String(p.id));
    // Legends: one entry per person. Current leagues: the same name at the same club twice is a duplicate.
    const key = mk === 'legends' ? normName(p.fullName || p.name) : `${normName(p.fullName || p.name)}@${p.club}`;
    if (names.has(key)) return { ok: false, reason: `${p.name} appears twice (${names.get(key)} and ${p.id}).` };
    names.set(key, p.id);
  }
  const unplayable = players.filter((p) => !playerTypes(p).length);
  if (unplayable.length) {
    return { ok: false, reason: `${unplayable.length} player${unplayable.length === 1 ? ' has' : 's have'} no playable position (e.g. ${unplayable[0].name}). Fix them on the Data admin page.` };
  }
  return { ok: true, reason: '' };
}

/** Largest room (2–10) this pool can give a legal XI to, plus the shortages at two managers if none. */
export function poolCapacity(players) {
  const byId = Object.fromEntries(players.map((p) => [p.id, p]));
  const ids = players.filter((p) => playerTypes(p).length).map((p) => p.id);
  const supply = Object.fromEntries(SLOT_TYPES.map((t) => [t, 0]));
  for (const p of players) for (const t of playerTypes(p)) supply[t]++;
  for (let n = MAX_MANAGERS; n >= MIN_MANAGERS; n--) {
    if (checkPoolForRoomSize(byId, ids, n).ok) return { maxManagers: n, supply, shortages: [] };
  }
  const check = checkPoolForRoomSize(byId, ids, MIN_MANAGERS);
  return { maxManagers: 0, supply, shortages: check.shortages.map((s) => ({ ...s, label: TYPE_NAME_PLURAL[s.type] })) };
}

export class DataService {
  constructor({ db, config, fetchImpl = globalThis.fetch, seedPath, modesDir, log = console }) {
    this.db = db;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.seed = loadSeed(seedPath);
    this.modesDir = modesDir || (seedPath ? path.join(path.dirname(seedPath), 'modes') : null);
    this.log = log;
    this.refreshing = new Map(); // mode -> promise
    this.timers = [];
    this.cache = new Map(); // mode -> {pool, status}
    this.bundledCache = new Map();
  }

  invalidate() {
    this.cache.clear();
  }

  // ---------- snapshots ----------
  latest(kind) {
    const row = this.db.prepare('SELECT id, kind, meta, players FROM snapshots WHERE kind = ? ORDER BY id DESC LIMIT 1').get(kind);
    if (!row) return null;
    return { id: row.id, kind: row.kind, meta: JSON.parse(row.meta), players: JSON.parse(row.players) };
  }

  saveSnapshot(kind, meta, players) {
    const id = transaction(this.db, () => {
      const info = this.db
        .prepare('INSERT INTO snapshots (kind, created_at, meta, players) VALUES (?, ?, ?, ?)')
        .run(kind, Date.now(), JSON.stringify(meta), JSON.stringify(players));
      this.db
        .prepare('DELETE FROM snapshots WHERE kind = ? AND id NOT IN (SELECT id FROM snapshots WHERE kind = ? ORDER BY id DESC LIMIT ?)')
        .run(kind, kind, KEEP_SNAPSHOTS);
      return Number(info.lastInsertRowid);
    });
    this.invalidate();
    return id;
  }

  /** Curated lists shipped with the app (data/modes/<mode>.csv). */
  bundled(mode) {
    if (this.bundledCache.has(mode)) return this.bundledCache.get(mode);
    let out = null;
    try {
      const file = this.modesDir && path.join(this.modesDir, `${mode}.csv`);
      if (file && fs.existsSync(file)) {
        const editions = this.editions();
        const ed = editions[mode] || {};
        const res = this.parseDataset(fs.readFileSync(file, 'utf8'), { mode, requireRank: true });
        if (res.players) {
          out = {
            id: `bundled:${mode}`,
            kind: 'bundled',
            meta: {
              kind: 'bundled',
              isDemo: false,
              label: ed.label || 'Curated top 300',
              ranking: ed.ranking || 'Curated ranking (see data/modes/README.md).',
              season: ed.edition || 'Curated edition',
              source: `Curated list bundled with the game (data/modes/${mode}.csv)`,
              refreshedAt: ed.updated ? Date.parse(ed.updated) : fs.statSync(file).mtimeMs,
            },
            players: res.players,
            errors: res.errors,
          };
        } else out = { error: res.errors[0] || 'The bundled list could not be read.' };
      }
    } catch (e) {
      out = { error: `The bundled list could not be read: ${e.message}` };
    }
    this.bundledCache.set(mode, out);
    return out;
  }

  editions() {
    try {
      const f = this.modesDir && path.join(this.modesDir, 'editions.json');
      return f && fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
    } catch {
      return {};
    }
  }

  activeKind(mode = DEFAULT_MODE) {
    const def = MODE_BY_ID[mode];
    if (!def) return null;
    if (def.kind === 'demo') return 'demo';
    const k = kindsFor(mode);
    const pref = kvGet(this.db, kvKey(mode, 'activeSource'), def.kind === 'legends' ? 'bundled' : 'live');
    if (pref === 'csv' && this.latest(k.csv)) return 'csv';
    if (def.kind === 'legends') return this.bundled(mode)?.players ? 'bundled' : this.latest(k.csv) ? 'csv' : null;
    if (this.latest(k.live)) return 'live';
    if (this.latest(k.csv)) return 'csv';
    return null;
  }

  setActiveSource(mode, kind) {
    if (!isMode(mode)) throw new Error('Unknown game mode');
    const def = MODE_BY_ID[mode];
    const allowed = def.kind === 'legends' ? ['bundled', 'csv'] : ['live', 'csv'];
    if (!allowed.includes(kind)) throw new Error('Unknown source');
    if (kind === 'csv' && !this.latest(kindsFor(mode).csv)) throw new Error('There is no CSV import for this mode yet.');
    if (kind === 'live' && !this.latest(kindsFor(mode).live)) throw new Error('There is no live snapshot for this mode yet.');
    if (kind === 'bundled' && !this.bundled(mode)?.players) throw new Error('The bundled list is missing.');
    kvSet(this.db, kvKey(mode, 'activeSource'), kind);
    this.invalidate();
  }

  /** The raw snapshot rooms would use for this mode, or null. */
  snapshot(mode = DEFAULT_MODE) {
    const kind = this.activeKind(mode);
    if (!kind) return null;
    if (kind === 'demo') return { id: 'demo', kind: 'demo', meta: { ...DEMO_META }, players: generateDemoPlayers() };
    if (kind === 'bundled') return this.bundled(mode);
    const snap = this.latest(kindsFor(mode)[kind]);
    return snap ? { ...snap, kind } : null;
  }

  // ---------- refresh ----------
  refresh(mode = DEFAULT_MODE) {
    if (this.refreshing.has(mode)) return this.refreshing.get(mode);
    const def = MODE_BY_ID[mode];
    let job;
    if (mode === DEFAULT_MODE) job = this._refreshFpl();
    else if (def?.apiLeague) job = this._refreshLeague(def);
    else return Promise.resolve({ ok: false, error: def ? 'This mode uses a curated list, so there is nothing to refresh. Import a CSV to change it.' : 'Unknown game mode' });
    const p = job.finally(() => this.refreshing.delete(mode));
    this.refreshing.set(mode, p);
    this.invalidate();
    return p;
  }

  recordFailure(mode, attemptAt, message) {
    kvSet(this.db, kvKey(mode, 'lastError'), { at: attemptAt, message });
    this.log.warn?.(`[data] ${mode} refresh failed: ${message}`);
    this.invalidate();
    return { ok: false, error: message };
  }

  recordSuccess(mode, attemptAt) {
    kvSet(this.db, kvKey(mode, 'lastError'), null);
    kvSet(this.db, kvKey(mode, 'lastSuccessAt'), attemptAt);
  }

  async _refreshFpl() {
    const mode = DEFAULT_MODE;
    const attemptAt = Date.now();
    kvSet(this.db, kvKey(mode, 'lastAttemptAt'), attemptAt);
    try {
      const boot = await fetchJson(this.config.fplUrl, { fetchImpl: this.fetchImpl });
      const { season, ranked, excluded, totalElements } = rankBootstrap(boot);
      if (ranked.length < TOP_N) throw new Error(`Only ${ranked.length} eligible players in the FPL data`);
      const top = ranked.slice(0, TOP_N);
      const provider = await this.providerPositions(mode, top, season);
      for (const p of top) {
        const hit = provider.matches.get(p.id);
        if (hit) p.providerPosition = hit.position;
      }
      const meta = {
        kind: 'live',
        mode,
        isDemo: false,
        label: FPL_LABEL,
        ranking: `${FPL_LABEL} this season (ties: minutes played, then FPL player ID)`,
        season,
        source: FPL_SOURCE,
        refreshedAt: attemptAt,
        excluded,
        totalElements,
        positionsProvider: provider.used ? { name: FD_SOURCE, matched: provider.matches.size, detailed: provider.detailed } : null,
        providerError: provider.error || null,
      };
      const check = validatePool(this.applyPositions(top, mode), { mode });
      if (!check.ok) throw new Error(`The new data failed validation: ${check.reason}`);
      this.saveSnapshot('live', meta, top);
      this.recordSuccess(mode, attemptAt);
      this.log.info?.(`[data] refreshed ${season}: ${top.length} players`);
      return { ok: true, meta };
    } catch (err) {
      return this.recordFailure(mode, attemptAt, err?.name === 'AbortError' ? 'FPL request timed out' : String(err?.message || err));
    }
  }

  async _refreshLeague(def) {
    const mode = def.id;
    const attemptAt = Date.now();
    kvSet(this.db, kvKey(mode, 'lastAttemptAt'), attemptAt);
    if (!this.config.apiFootballKey) return this.recordFailure(mode, attemptAt, 'No API-Football key is set (API_FOOTBALL_KEY).');
    try {
      const api = new ApiFootball({ key: this.config.apiFootballKey, fetchImpl: this.fetchImpl, minIntervalMs: this.config.apiFootballIntervalMs ?? 6500 });
      const raw = await fetchLeague(api, def.apiLeague);
      const { season, ranked, excluded, totalStats } = rankLeague(raw);
      if (ranked.length < TOP_N) throw new Error(`Only ${ranked.length} players in current ${def.competition} squads have played this season, so there aren't 300 to rank yet`);
      const top = ranked.slice(0, TOP_N);
      const provider = await this.providerPositions(mode, top, season, def.fdCode);
      for (const p of top) {
        const hit = provider.matches.get(p.id);
        if (hit) p.providerPosition = hit.position;
      }
      const meta = {
        kind: 'live',
        mode,
        isDemo: false,
        label: AF_RANKING_LABEL,
        ranking: AF_RANKING,
        season,
        source: AF_SOURCE,
        refreshedAt: attemptAt,
        excluded,
        totalElements: totalStats,
        requests: api.requests,
        positionsProvider: provider.used ? { name: FD_SOURCE, matched: provider.matches.size, detailed: provider.detailed } : null,
        providerError: provider.error || null,
      };
      const check = validatePool(this.applyPositions(top, mode), { mode });
      if (!check.ok) throw new Error(`The new data failed validation: ${check.reason}`);
      this.saveSnapshot(kindsFor(mode).live, meta, top);
      this.recordSuccess(mode, attemptAt);
      this.log.info?.(`[data] refreshed ${def.competition} ${season}: ${top.length} players (${api.requests} requests)`);
      return { ok: true, meta };
    } catch (err) {
      return this.recordFailure(mode, attemptAt, err?.name === 'AbortError' ? 'API-Football request timed out' : String(err?.message || err));
    }
  }

  async providerPositions(mode, players, season, competition = 'PL') {
    const key = this.config.footballDataKey;
    if (!key) return { used: false, matches: new Map() };
    try {
      const cacheKey = mode === DEFAULT_MODE ? 'fdSquads' : `fdSquads:${mode}`;
      let cache = kvGet(this.db, cacheKey);
      if (!cache || Date.now() - cache.fetchedAt > PROVIDER_TTL_MS) {
        const startYear = Number(String(season).slice(0, 4)) || undefined;
        const teams = await fetchFootballDataSquads(key, { fetchImpl: this.fetchImpl, season: startYear, competition });
        cache = { fetchedAt: Date.now(), teams };
        kvSet(this.db, cacheKey, cache);
      }
      const matches = matchProviderPositions(players, cache.teams);
      const detailed = [...matches.values()].filter((m) => m.mapped).length;
      return { used: true, matches, detailed };
    } catch (err) {
      this.log.warn?.(`[data] football-data.org failed for ${mode}: ${err.message}`);
      return { used: false, matches: new Map(), error: err.message };
    }
  }

  startSchedule() {
    const hours = Math.max(1, Number(this.config.refreshHours) || 6);
    const kick = () => this.refresh(DEFAULT_MODE).catch(() => {});
    kick();
    this.timers.push(setInterval(kick, hours * 3600 * 1000));
    if (this.config.apiFootballKey) {
      // One league after another, so the request budget is spread out.
      const leagueHours = Math.max(1, Number(this.config.leagueRefreshHours) || 24);
      const leagues = MODES.filter((m) => m.apiLeague);
      const run = async () => {
        for (const m of leagues) await this.refresh(m.id).catch(() => {});
      };
      setTimeout(run, 5000).unref?.();
      this.timers.push(setInterval(run, leagueHours * 3600 * 1000));
    }
    for (const t of this.timers) t.unref?.();
  }

  stop() {
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
  }

  // ---------- positions ----------
  overrides() {
    const map = new Map();
    for (const r of this.db.prepare('SELECT key, positions FROM position_overrides').all()) map.set(r.key, JSON.parse(r.positions));
    return map;
  }

  setOverride(key, positions, name = null) {
    const clean = sortPositions(positions);
    if (!clean.length) throw new Error('Choose at least one position.');
    this.db
      .prepare('INSERT INTO position_overrides (key, positions, name, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET positions = excluded.positions, name = excluded.name, updated_at = excluded.updated_at')
      .run(key, JSON.stringify(clean), name, Date.now());
    this.invalidate();
    return clean;
  }

  clearOverride(key) {
    this.db.prepare('DELETE FROM position_overrides WHERE key = ?').run(key);
    this.invalidate();
  }

  applyPositions(players, mode = DEFAULT_MODE) {
    const overrides = this.overrides();
    return players.map((p) => {
      const r = resolvePositions(p, {
        override: overrides.get(overrideKey(p, mode)),
        provider: p.providerPosition,
        seed: mode === DEFAULT_MODE && p.code ? this.seed.get(String(p.code)) : null,
        csv: p.csvPositions,
      });
      return { ...p, positions: r.positions, posSource: r.posSource, needsReview: r.needsReview, posNote: r.note };
    });
  }

  // ---------- what rooms use ----------
  computed(mode) {
    if (this.cache.has(mode)) return this.cache.get(mode);
    const snap = this.snapshot(mode);
    let out = { pool: null, check: { ok: false, reason: '' }, capacity: null };
    if (snap?.players) {
      const players =
        snap.kind === 'demo'
          ? snap.players
          : this.applyPositions(snap.players, mode).map(({ status, csvPositions, ...rest }) => rest);
      const review = players.filter((p) => p.needsReview).length;
      const pool = { meta: { ...snap.meta, mode, modeName: MODE_BY_ID[mode].name, modeKind: MODE_BY_ID[mode].kind, needsReview: review, snapshotId: snap.id }, players };
      const check = validatePool(players, { mode });
      out = { pool, check, capacity: check.ok ? poolCapacity(players) : null };
    }
    this.cache.set(mode, out);
    return out;
  }

  /** The pool a room in this mode would freeze if it started now, or null. */
  pool({ mode = DEFAULT_MODE, demo = false } = {}) {
    if (demo) mode = 'demo';
    if (!isMode(mode)) return null;
    const c = this.computed(mode);
    return c.pool ? { meta: { ...c.pool.meta, frozenAt: Date.now() }, players: c.pool.players } : null;
  }

  /** Is this mode playable, and if not, exactly why? Shown to every manager in the lobby. */
  modeStatus(mode = DEFAULT_MODE) {
    const def = MODE_BY_ID[mode];
    if (!def) return { id: mode, available: false, reason: 'Unknown game mode.' };
    const c = this.computed(mode);
    const lastError = kvGet(this.db, kvKey(mode, 'lastError'));
    const refreshing = this.refreshing.has(mode);
    const base = { id: mode, name: def.name, kind: def.kind, refreshing };
    if (!c.pool) {
      let reason;
      if (def.kind === 'legends') reason = this.bundled(mode)?.error || 'The curated list for this mode is missing from the server.';
      else if (mode === DEFAULT_MODE) reason = lastError ? `Couldn't fetch live FPL data (${lastError.message}) and there's no saved copy yet.` : 'Fetching the first copy of this season’s FPL data…';
      else if (!this.config.apiFootballKey) reason = 'Not set up yet: the server needs an API-Football key (API_FOOTBALL_KEY), or the host can import a CSV on the Data admin page.';
      else if (refreshing) reason = 'Fetching this season’s data. This can take several minutes…';
      else reason = lastError ? `The last refresh failed (${lastError.message}) and there's no verified copy yet.` : 'Waiting for the first refresh.';
      return { ...base, available: false, reason };
    }
    const m = c.pool.meta;
    const info = {
      ...base,
      season: m.season,
      label: m.label,
      ranking: m.ranking,
      source: m.source,
      refreshedAt: m.refreshedAt,
      sourceKind: m.kind,
      isDemo: !!m.isDemo,
      count: c.pool.players.length,
      needsReview: m.needsReview || 0,
      usingCache: m.kind === 'live' && !!lastError && lastError.at > (m.refreshedAt || 0),
      lastErrorAt: lastError?.at || null,
    };
    if (!c.check.ok) return { ...info, available: false, reason: c.check.reason };
    const cap = c.capacity;
    if (cap.maxManagers < MIN_MANAGERS) {
      const short = cap.shortages.map((s) => `${s.label} short by ${s.missing}`).join(', ');
      return { ...info, available: false, maxManagers: 0, supply: cap.supply, reason: `This pool can't fill a legal 4-3-3 for two managers (${short}).` };
    }
    return { ...info, available: true, maxManagers: cap.maxManagers, supply: cap.supply, reason: '' };
  }

  modesSummary() {
    return MODES.map((m) => this.modeStatus(m.id));
  }

  /** Detailed status for the admin page. */
  status(mode = DEFAULT_MODE) {
    const st = this.modeStatus(mode);
    const c = this.computed(mode);
    const kind = this.activeKind(mode);
    const out = {
      ...st,
      mode,
      kind,
      lastAttemptAt: kvGet(this.db, kvKey(mode, 'lastAttemptAt')),
      lastSuccessAt: kvGet(this.db, kvKey(mode, 'lastSuccessAt')),
      lastError: kvGet(this.db, kvKey(mode, 'lastError')),
      providerConfigured: !!this.config.footballDataKey,
      apiFootballConfigured: !!this.config.apiFootballKey,
      hasCsv: !!this.latest(kindsFor(mode).csv),
      hasLive: !!this.latest(kindsFor(mode).live),
      hasBundled: MODE_BY_ID[mode]?.kind === 'legends' && !!this.bundled(mode)?.players,
    };
    if (c.pool) {
      const players = c.pool.players;
      out.meta = c.pool.meta;
      out.unplayable = players.filter((p) => !playerTypes(p).length).length;
      const supply = {};
      for (const t of SLOT_TYPES) supply[t] = players.filter((p) => playerTypes(p).includes(t)).length;
      out.supply = supply;
      out.maxManagersByType = Object.fromEntries(SLOT_TYPES.map((t) => [t, Math.floor(supply[t] / TYPE_CAP[t])]));
    }
    return out;
  }

  // ---------- CSV ----------
  exportCsv(mode = DEFAULT_MODE) {
    const c = this.computed(mode);
    if (!c.pool) return null;
    const players = c.pool.players;
    const kind = MODE_BY_ID[mode].kind;
    if (mode === DEFAULT_MODE || kind === 'demo') {
      const header = ['player_id', 'fpl_code', 'name', 'full_name', 'club', 'fpl_points', 'minutes', 'positions', 'source', 'needs_review', 'note'];
      return toCsv(
        header,
        players.map((p) => ({
          player_id: p.id,
          fpl_code: p.code || '',
          name: p.name,
          full_name: p.fullName,
          club: p.club,
          fpl_points: p.points,
          minutes: p.minutes,
          positions: p.positions.join('|'),
          source: p.posSource,
          needs_review: p.needsReview ? 'yes' : '',
          note: p.posNote || '',
        })),
      );
    }
    if (kind === 'legends') {
      const header = ['rank', 'player_id', 'name', 'full_name', 'club', 'club_name', 'era', 'positions'];
      return toCsv(
        header,
        players.map((p) => ({ rank: p.rank, player_id: p.id, name: p.name, full_name: p.fullName, club: p.club, club_name: p.clubName, era: p.era || '', positions: p.positions.join('|') })),
      );
    }
    const header = ['rank', 'player_id', 'name', 'full_name', 'club', 'club_name', 'score', 'minutes', 'rating', 'positions', 'source', 'needs_review', 'note'];
    return toCsv(
      header,
      players.map((p) => ({
        rank: p.rank,
        player_id: p.id,
        name: p.name,
        full_name: p.fullName,
        club: p.club,
        club_name: p.clubName,
        score: p.points,
        minutes: p.minutes,
        rating: p.rating ?? '',
        positions: p.positions.join('|'),
        source: p.posSource,
        needs_review: p.needsReview ? 'yes' : '',
        note: p.posNote || '',
      })),
    );
  }

  /**
   * Parse a full ranked dataset. Ranking comes from a "rank" column (1 = best) if present,
   * otherwise from "fpl_points" or "score" (highest first), then minutes, then player ID.
   */
  parseDataset(text, { mode = DEFAULT_MODE, requireRank = false } = {}) {
    const { header, records } = parseCsv(text);
    const errors = [];
    if (!records.length) return { errors: ['The CSV has no data rows.'] };
    const need = ['player_id', 'name', 'club'];
    const missing = need.filter((h) => !header.includes(h));
    if (missing.length) return { errors: [`Missing column(s): ${missing.join(', ')}`] };
    const rankCol = header.includes('rank') ? 'rank' : null;
    const scoreCol = header.includes('fpl_points') ? 'fpl_points' : header.includes('score') ? 'score' : null;
    if (requireRank && !rankCol) return { errors: ['Missing a "rank" column.'] };
    if (!rankCol && !scoreCol) return { errors: ['Add a "rank" column (1 = best), or a "score" or "fpl_points" column to rank by.'] };
    const legends = MODE_BY_ID[mode]?.kind === 'legends';
    const seen = new Set();
    const seenNames = new Map();
    const players = [];
    for (const r of records) {
      const id = String(r.player_id).trim();
      const rank = rankCol ? Number(r[rankCol]) : null;
      const score = scoreCol ? Number(r[scoreCol]) : null;
      const minutes = r.minutes === undefined || r.minutes === '' ? 0 : Number(r.minutes);
      if (!id || !r.name || !r.club || (rankCol ? !Number.isFinite(rank) : !Number.isFinite(score)) || !Number.isFinite(minutes)) {
        errors.push(`Line ${r._line}: needs player_id, name, club and a numeric ${rankCol || scoreCol}`);
        continue;
      }
      if (seen.has(id)) {
        errors.push(`Line ${r._line}: duplicate player_id ${id} skipped`);
        continue;
      }
      const nameKey = legends ? normName(r.full_name || r.name) : null;
      if (nameKey && seenNames.has(nameKey)) {
        errors.push(`Line ${r._line}: ${r.name} is already in the list (line ${seenNames.get(nameKey)}); one entry per player`);
        continue;
      }
      seen.add(id);
      if (nameKey) seenNames.set(nameKey, r._line);
      const { positions, unknown } = parsePositionList(r.positions);
      if (unknown.length) errors.push(`Line ${r._line}: unknown position(s) ${unknown.join(', ')} ignored`);
      players.push({
        id,
        code: r.fpl_code ? String(r.fpl_code) : null,
        name: r.name,
        fullName: r.full_name || r.name,
        club: r.club.toUpperCase().slice(0, 4),
        clubName: r.club_name || r.club,
        era: r.era || null,
        points: score ?? null,
        minutes,
        rating: r.rating ? Number(r.rating) : null,
        csvRank: rank,
        elementType: null,
        csvPositions: positions.length ? positions : null,
        photo: mode === DEFAULT_MODE && r.fpl_code ? `https://resources.premierleague.com/premierleague/photos/players/110x140/p${r.fpl_code}.png` : null,
      });
    }
    if (players.length < TOP_N) {
      return { errors: [`A dataset needs at least ${TOP_N} valid players; found ${players.length}.`, ...errors.slice(0, 20)] };
    }
    if (rankCol) players.sort((a, b) => a.csvRank - b.csvRank || String(a.id).localeCompare(String(b.id)));
    else players.sort(compareRank);
    const top = players.slice(0, TOP_N);
    top.forEach((p, i) => {
      p.rank = i + 1;
      delete p.csvRank;
    });
    return { players: top, errors, rankCol, scoreCol };
  }

  /**
   * type "positions": rows with player_id (and/or fpl_code for the Premier League) plus positions -> overrides.
   * type "dataset": a full ranked player list (≥300 rows) that becomes this mode's pool.
   */
  importCsv(text, { type = 'positions', mode = DEFAULT_MODE, season = '', filename = 'upload.csv' } = {}) {
    if (!isMode(mode) || mode === 'demo') return { ok: false, errors: ['Pick a real game mode to import into.'] };
    if (type === 'positions') {
      const { header, records } = parseCsv(text);
      const errors = [];
      if (!records.length) return { ok: false, errors: ['The CSV has no data rows.'] };
      if (!header.includes('positions')) return { ok: false, errors: ['Missing a "positions" column.'] };
      if (!header.includes('player_id') && !header.includes('fpl_code')) return { ok: false, errors: ['Need a "player_id" or "fpl_code" column.'] };
      const current = this.snapshot(mode)?.players || [];
      const byId = new Map(current.map((p) => [String(p.id), p]));
      let updated = 0;
      for (const r of records) {
        const { positions, unknown } = parsePositionList(r.positions);
        if (unknown.length) {
          errors.push(`Line ${r._line}: unknown position(s) ${unknown.join(', ')}`);
          continue;
        }
        if (!positions.length) continue; // blank = leave as is
        const p = (r.player_id && byId.get(String(r.player_id))) || null;
        let key = null;
        if (mode === DEFAULT_MODE) key = r.fpl_code ? `code:${r.fpl_code}` : p ? overrideKey(p, mode) : r.player_id ? `id:${r.player_id}` : null;
        else if (r.player_id) key = overrideKey({ id: String(r.player_id) }, mode);
        if (!key) {
          errors.push(`Line ${r._line}: no player_id${mode === DEFAULT_MODE ? ' or fpl_code' : ''}`);
          continue;
        }
        this.setOverride(key, positions, r.name || p?.name || null);
        updated++;
      }
      return { ok: true, updated, errors };
    }

    const res = this.parseDataset(text, { mode });
    if (!res.players) return { ok: false, errors: res.errors };
    const check = validatePool(this.applyPositions(res.players, mode), { mode });
    if (!check.ok) return { ok: false, errors: [`Not imported: ${check.reason}`, ...res.errors.slice(0, 20)] };
    const label =
      res.rankCol ? 'Ranked by imported CSV' : mode === DEFAULT_MODE && res.scoreCol === 'fpl_points' ? FPL_LABEL : 'Top 300 by imported score';
    const ranking = res.rankCol
      ? 'Ranked by the "rank" column of a CSV imported by the host.'
      : `Ranked by the CSV's ${res.scoreCol} column, highest first (ties: minutes, then player ID).`;
    const meta = {
      kind: 'csv',
      mode,
      isDemo: false,
      label,
      ranking,
      season: String(season || '').slice(0, 30) || 'Season not stated',
      source: `CSV import by the host (${String(filename).slice(0, 80)})`,
      refreshedAt: Date.now(),
    };
    this.saveSnapshot(kindsFor(mode).csv, meta, res.players);
    kvSet(this.db, kvKey(mode, 'activeSource'), 'csv');
    this.invalidate();
    return { ok: true, imported: res.players.length, errors: res.errors };
  }
}
