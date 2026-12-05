// Owns the player data: live refreshes, cached snapshots, position mappings, CSV, demo.

import { kvGet, kvSet, transaction } from '../db.js';
import { FPL_SOURCE, TOP_N, fetchJson, rankBootstrap, compareRank } from './fpl.js';
import { FD_SOURCE, fetchFootballDataSquads, matchProviderPositions } from './footballData.js';
import { loadSeed, parsePositionList, resolvePositions, sortPositions } from './positions.js';
import { parseCsv, toCsv } from './csv.js';
import { generateDemoPlayers, DEMO_META } from './demo.js';
import { SLOT_TYPES, TYPE_CAP, playerTypes } from '../shared/formation.js';

const RANKING_LABEL = 'Top 300 by FPL points';
const PROVIDER_TTL_MS = 24 * 60 * 60 * 1000;
const KEEP_SNAPSHOTS = 5;

export const overrideKey = (p) => (p.code ? `code:${p.code}` : `id:${p.id}`);

export class DataService {
  constructor({ db, config, fetchImpl = globalThis.fetch, seedPath, log = console }) {
    this.db = db;
    this.config = config;
    this.fetchImpl = fetchImpl;
    this.seed = loadSeed(seedPath);
    this.log = log;
    this.refreshing = null;
    this.timer = null;
  }

  // ---------- snapshots ----------
  latest(kind) {
    const row = this.db.prepare('SELECT id, kind, meta, players FROM snapshots WHERE kind = ? ORDER BY id DESC LIMIT 1').get(kind);
    if (!row) return null;
    return { id: row.id, kind: row.kind, meta: JSON.parse(row.meta), players: JSON.parse(row.players) };
  }

  saveSnapshot(kind, meta, players) {
    return transaction(this.db, () => {
      const info = this.db
        .prepare('INSERT INTO snapshots (kind, created_at, meta, players) VALUES (?, ?, ?, ?)')
        .run(kind, Date.now(), JSON.stringify(meta), JSON.stringify(players));
      this.db
        .prepare('DELETE FROM snapshots WHERE kind = ? AND id NOT IN (SELECT id FROM snapshots WHERE kind = ? ORDER BY id DESC LIMIT ?)')
        .run(kind, kind, KEEP_SNAPSHOTS);
      return Number(info.lastInsertRowid);
    });
  }

  activeKind() {
    const pref = kvGet(this.db, 'activeSource', 'live');
    if (pref === 'csv' && this.latest('csv')) return 'csv';
    if (this.latest('live')) return 'live';
    if (this.latest('csv')) return 'csv';
    return null;
  }

  setActiveSource(kind) {
    if (!['live', 'csv'].includes(kind)) throw new Error('Unknown source');
    if (!this.latest(kind)) throw new Error(`There is no ${kind === 'csv' ? 'CSV' : 'live'} snapshot yet.`);
    kvSet(this.db, 'activeSource', kind);
  }

  // ---------- refresh ----------
  async refresh() {
    if (this.refreshing) return this.refreshing;
    this.refreshing = this._refresh().finally(() => (this.refreshing = null));
    return this.refreshing;
  }

  async _refresh() {
    const attemptAt = Date.now();
    kvSet(this.db, 'lastAttemptAt', attemptAt);
    try {
      const boot = await fetchJson(this.config.fplUrl, { fetchImpl: this.fetchImpl });
      const { season, ranked, excluded, totalElements } = rankBootstrap(boot);
      if (ranked.length < TOP_N) throw new Error(`Only ${ranked.length} eligible players in the FPL data`);
      const top = ranked.slice(0, TOP_N);
      const provider = await this.providerPositions(top, season);
      for (const p of top) {
        const hit = provider.matches.get(p.id);
        if (hit) p.providerPosition = hit.position;
      }
      const meta = {
        kind: 'live',
        isDemo: false,
        label: RANKING_LABEL,
        ranking: `${RANKING_LABEL} (ties: minutes played, then FPL player ID)`,
        season,
        source: FPL_SOURCE,
        refreshedAt: attemptAt,
        excluded,
        totalElements,
        positionsProvider: provider.used ? { name: FD_SOURCE, matched: provider.matches.size, detailed: provider.detailed } : null,
        providerError: provider.error || null,
      };
      this.saveSnapshot('live', meta, top);
      kvSet(this.db, 'lastError', null);
      kvSet(this.db, 'lastSuccessAt', attemptAt);
      this.log.info?.(`[data] refreshed ${season}: ${top.length} players`);
      return { ok: true, meta };
    } catch (err) {
      const message = err?.name === 'AbortError' ? 'FPL request timed out' : String(err?.message || err);
      kvSet(this.db, 'lastError', { at: attemptAt, message });
      this.log.warn?.(`[data] refresh failed: ${message}`);
      return { ok: false, error: message };
    }
  }

  async providerPositions(players, season) {
    const key = this.config.footballDataKey;
    if (!key) return { used: false, matches: new Map() };
    try {
      let cache = kvGet(this.db, 'fdSquads');
      if (!cache || Date.now() - cache.fetchedAt > PROVIDER_TTL_MS) {
        const startYear = Number(String(season).slice(0, 4)) || undefined;
        const teams = await fetchFootballDataSquads(key, { fetchImpl: this.fetchImpl, season: startYear });
        cache = { fetchedAt: Date.now(), teams };
        kvSet(this.db, 'fdSquads', cache);
      }
      const matches = matchProviderPositions(players, cache.teams);
      const detailed = [...matches.values()].filter((m) => m.mapped).length;
      return { used: true, matches, detailed };
    } catch (err) {
      this.log.warn?.(`[data] football-data.org failed: ${err.message}`);
      return { used: false, matches: new Map(), error: err.message };
    }
  }

  startSchedule() {
    const hours = Math.max(1, Number(this.config.refreshHours) || 6);
    const kick = () => this.refresh().catch(() => {});
    kick();
    this.timer = setInterval(kick, hours * 3600 * 1000);
    this.timer.unref?.();
  }

  stop() {
    clearInterval(this.timer);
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
    return clean;
  }

  clearOverride(key) {
    this.db.prepare('DELETE FROM position_overrides WHERE key = ?').run(key);
  }

  applyPositions(players) {
    const overrides = this.overrides();
    return players.map((p) => {
      const r = resolvePositions(p, {
        override: overrides.get(overrideKey(p)),
        provider: p.providerPosition,
        seed: p.code ? this.seed.get(String(p.code)) : null,
        csv: p.csvPositions,
      });
      return { ...p, positions: r.positions, posSource: r.posSource, needsReview: r.needsReview, posNote: r.note };
    });
  }

  // ---------- what rooms use ----------
  /** The pool a room would freeze if it started now. demo=true gives the fictional pool. */
  pool({ demo = false } = {}) {
    if (demo) {
      return { meta: { ...DEMO_META }, players: generateDemoPlayers() };
    }
    const kind = this.activeKind();
    if (!kind) return null;
    const snap = this.latest(kind);
    const players = this.applyPositions(snap.players).map(({ elementType, status, csvPositions, ...rest }) => ({ ...rest, elementType }));
    const review = players.filter((p) => p.needsReview).length;
    return { meta: { ...snap.meta, needsReview: review, frozenAt: Date.now() }, players };
  }

  status() {
    const kind = this.activeKind();
    const snap = kind ? this.latest(kind) : null;
    const lastError = kvGet(this.db, 'lastError');
    const lastSuccessAt = kvGet(this.db, 'lastSuccessAt');
    const out = {
      available: !!snap,
      demoAvailable: true,
      lastAttemptAt: kvGet(this.db, 'lastAttemptAt'),
      lastSuccessAt,
      lastError,
      refreshing: !!this.refreshing,
      providerConfigured: !!this.config.footballDataKey,
    };
    if (snap) {
      const players = this.applyPositions(snap.players);
      out.meta = snap.meta;
      out.kind = kind;
      out.count = players.length;
      out.needsReview = players.filter((p) => p.needsReview).length;
      out.unplayable = players.filter((p) => !playerTypes(p).length).length;
      out.usingCache = kind === 'live' && !!lastError && lastError.at > (snap.meta.refreshedAt || 0);
      const supply = {};
      for (const t of SLOT_TYPES) supply[t] = players.filter((p) => playerTypes(p).includes(t)).length;
      out.supply = supply;
      out.maxManagersByType = Object.fromEntries(SLOT_TYPES.map((t) => [t, Math.floor(supply[t] / TYPE_CAP[t])]));
    }
    return out;
  }

  // ---------- CSV ----------
  exportCsv() {
    const kind = this.activeKind();
    if (!kind) return null;
    const players = this.applyPositions(this.latest(kind).players);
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

  /**
   * mode "positions": rows with player_id and/or fpl_code plus positions -> saved as overrides.
   * mode "dataset": a full player list (≥300 rows) that becomes the active ranking.
   */
  importCsv(text, { mode = 'positions', season = '', filename = 'upload.csv' } = {}) {
    const { header, records } = parseCsv(text);
    const errors = [];
    if (!records.length) return { ok: false, errors: ['The CSV has no data rows.'] };
    if (mode === 'positions') {
      if (!header.includes('positions')) return { ok: false, errors: ['Missing a "positions" column.'] };
      if (!header.includes('player_id') && !header.includes('fpl_code')) return { ok: false, errors: ['Need a "player_id" or "fpl_code" column.'] };
      const kind = this.activeKind();
      const current = kind ? this.latest(kind).players : [];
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
        const key = r.fpl_code ? `code:${r.fpl_code}` : p ? overrideKey(p) : r.player_id ? `id:${r.player_id}` : null;
        if (!key) {
          errors.push(`Line ${r._line}: no player_id or fpl_code`);
          continue;
        }
        this.setOverride(key, positions, r.name || p?.name || null);
        updated++;
      }
      return { ok: true, updated, errors };
    }

    // dataset
    const need = ['player_id', 'name', 'club', 'fpl_points', 'minutes'];
    const missing = need.filter((h) => !header.includes(h));
    if (missing.length) return { ok: false, errors: [`Missing column(s): ${missing.join(', ')}`] };
    const seen = new Set();
    const players = [];
    for (const r of records) {
      const id = String(r.player_id).trim();
      const points = Number(r.fpl_points);
      const minutes = Number(r.minutes);
      if (!id || !r.name || !r.club || !Number.isFinite(points) || !Number.isFinite(minutes)) {
        errors.push(`Line ${r._line}: needs player_id, name, club and numeric fpl_points and minutes`);
        continue;
      }
      if (seen.has(id)) {
        errors.push(`Line ${r._line}: duplicate player_id ${id} skipped`);
        continue;
      }
      seen.add(id);
      const { positions, unknown } = parsePositionList(r.positions);
      if (unknown.length) errors.push(`Line ${r._line}: unknown position(s) ${unknown.join(', ')} ignored`);
      players.push({
        id,
        code: r.fpl_code ? String(r.fpl_code) : null,
        name: r.name,
        fullName: r.full_name || r.name,
        club: r.club.toUpperCase().slice(0, 4),
        clubName: r.club_name || r.club,
        points,
        minutes,
        elementType: null,
        csvPositions: positions.length ? positions : null,
        photo: r.fpl_code ? `https://resources.premierleague.com/premierleague/photos/players/110x140/p${r.fpl_code}.png` : null,
      });
    }
    if (players.length < TOP_N) {
      return { ok: false, errors: [`A dataset import needs at least ${TOP_N} valid players; found ${players.length}.`, ...errors.slice(0, 20)] };
    }
    players.sort(compareRank);
    const top = players.slice(0, TOP_N);
    top.forEach((p, i) => (p.rank = i + 1));
    const meta = {
      kind: 'csv',
      isDemo: false,
      label: RANKING_LABEL,
      ranking: `${RANKING_LABEL} (ties: minutes played, then player ID)`,
      season: String(season || '').slice(0, 20) || 'Season not stated',
      source: `CSV import by the host (${String(filename).slice(0, 80)})`,
      refreshedAt: Date.now(),
    };
    this.saveSnapshot('csv', meta, top);
    kvSet(this.db, 'activeSource', 'csv');
    return { ok: true, imported: top.length, errors };
  }
}
