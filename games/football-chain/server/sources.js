// Remote football data sources used to verify player <-> club links.
//
//   ApiFootball   - api-football.com (API-Sports). Full career history via
//                   /players/teams. Needs a free key; 100 requests/day on the free plan.
//   FootballData  - football-data.org. Free tier has no career history, only
//                   current squads of the top leagues, so it is used as a
//                   local "current squads" index refreshed once a day.
//
// Each source exposes:
//   findPlayer(input, club, ctx)  -> hit | null   (throws SourceDown when unreachable)
//   findClub(input, player, ctx)  -> hit | null
// where hit = { entity, fame, obvious }.
'use strict';
const fs = require('fs');
const path = require('path');
const { clubKey, playerKey, score } = require('./names');

class SourceDown extends Error {}
const YOUTH_RE = /\b(u-?\d{2}|under-?\d{2}|reserves?|academy|youth|juvenil|primavera|jong|castilla|b team|ii)\b|\s(B|C)$/i;
const WOMEN_RE = /\b(women|womens|ladies|femenino|femeni|feminin|feminine|frauen|wfc)\b|\sW$/i;

function bestScore(input, keys) {
  let b = 0;
  for (const k of keys) if (k) b = Math.max(b, score(input, k));
  return b;
}
// Names a club entity can be matched by (its own name + local aliases when known).
function clubKeysOf(club, validator) {
  const keys = new Set([clubKey(club.name)]);
  if (club.local && validator.clubs[club.local]) for (const k of validator.clubs[club.local].keys) keys.add(k);
  return [...keys].filter(Boolean);
}
function genderOk(teamName, gender) {
  if (gender === 'both' || !gender) return true;
  const w = WOMEN_RE.test(teamName);
  return gender === 'w' ? w : !w;
}

// ---------------------------------------------------------------------------
class ApiFootball {
  constructor({ key, validator, fetch, base, timeoutMs }) {
    this.name = 'api-football';
    this.key = key;
    this.v = validator;
    this.fetch = fetch || globalThis.fetch;
    this.base = (base || 'https://v3.football.api-sports.io').replace(/\/$/, '');
    this.timeoutMs = timeoutMs || 8000;
    this.blockedUntil = 0;
  }

  async get(pathAndQuery) {
    const ck = 'af:' + pathAndQuery;
    if (this.v.cache.has(ck)) return this.v.cache.get(ck);
    if (Date.now() < this.blockedUntil) throw new SourceDown('daily limit reached');
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    let json;
    try {
      const res = await this.fetch(this.base + pathAndQuery, { headers: { 'x-apisports-key': this.key }, signal: ctrl.signal });
      if (!res.ok) throw new SourceDown('HTTP ' + res.status);
      json = await res.json();
    } catch (e) {
      throw e instanceof SourceDown ? e : new SourceDown(e.message);
    } finally { clearTimeout(t); }
    const errs = json.errors && (Array.isArray(json.errors) ? json.errors : Object.values(json.errors));
    if (errs && errs.length) {
      const msg = errs.join(' ');
      if (/limit|quota|requests/i.test(msg)) this.blockedUntil = nextMidnightUtc();
      throw new SourceDown(msg);
    }
    const out = json.response || [];
    this.v._remember(ck, out);
    return out;
  }

  displayName(p) {
    if (p.name && !/^[A-Z]\.\s/.test(p.name)) return p.name;
    const first = (p.firstname || '').split(' ')[0];
    return [first, p.lastname].filter(Boolean).join(' ') || p.name;
  }

  playerKeys(p) {
    const first = (p.firstname || '').split(' ')[0];
    const lastWord = (p.lastname || '').split(' ').pop();
    return [p.name, `${p.firstname || ''} ${p.lastname || ''}`, `${first} ${p.lastname || ''}`, `${first} ${lastWord}`, p.lastname, lastWord]
      .map(playerKey).filter((k) => k && k.length >= 3);
  }

  // Search by surname, then keep candidates whose name matches what was typed.
  // If the surname itself is misspelt the search finds nothing, so fall back to
  // the other words of the name, then to the first 4 letters of the surname.
  async searchPlayers(names) {
    const out = new Map();
    for (const name of names) {
      const k = playerKey(name);
      const words = k.split(' ').filter((w) => w.length >= 3);
      if (!words.length) continue;
      const last = words[words.length - 1];
      const terms = [last, ...words.slice(0, -1).reverse()];
      if (last.length >= 5) terms.push(last.slice(0, 4));
      for (const term of [...new Set(terms)]) {
        const rows = await this.get('/players/profiles?search=' + encodeURIComponent(term));
        let found = false;
        for (const r of rows) {
          const p = r.player || r;
          if (!p || !p.id) continue;
          const sc = bestScore(k, this.playerKeys(p));
          if (sc > 0) {
            found = true;
            if (!out.has(p.id) || out.get(p.id).s < sc) out.set(p.id, { p, s: sc });
          }
        }
        if (found) break;
      }
      if (out.size) break;
    }
    return [...out.values()].sort((a, b) => b.s - a.s).slice(0, 3);
  }

  async careerTeams(playerId) {
    const rows = await this.get('/players/teams?player=' + playerId);
    return rows.map((r) => r.team).filter((t) => t && t.name);
  }

  async isNational(teamId) {
    const rows = await this.get('/teams?id=' + teamId);
    return !!(rows[0] && rows[0].team && rows[0].team.national);
  }

  async findPlayer(input, club, ctx) {
    const names = [input, ...(ctx.localNames || [])];
    const cands = await this.searchPlayers(names);
    const ckeys = clubKeysOf(club, this.v);
    for (const { p } of cands) {
      const teams = await this.careerTeams(p.id);
      const hit = teams.find((t) => !YOUTH_RE.test(t.name) && bestScore(clubKey(t.name), ckeys) > 0);
      if (hit) {
        const name = this.displayName(p);
        const mapped = this.v._mapPlayer(name, ctx.gender);
        const entity = mapped ? this.v.playerEntity(mapped)
          : { type: 'player', key: 'AF:' + p.id, name, local: null, qid: null, fame: 1, aliases: [p.lastname].filter(Boolean) };
        entity.afId = p.id;
        return { entity, fame: mapped ? mapped.fame : 1, obvious: !!(mapped && (mapped.fame >= 3 || (club.local && mapped.icons.includes(club.local)))) };
      }
    }
    return null;
  }

  async findClub(input, player, ctx) {
    let id = player.afId;
    if (!id) {
      const cands = await this.searchPlayers([player.name]);
      const exact = cands.find((c) => c.s === 1) || cands[0];
      if (!exact) return null;
      id = exact.p.id;
    }
    const teams = await this.careerTeams(id);
    const k = clubKey(input);
    const localKeys = this.v.findClubsLocal(input, ctx.gender).filter((h) => h.score === 1).map((h) => h.club.keys).flat();
    const matches = teams
      .filter((t) => !YOUTH_RE.test(t.name) && genderOk(t.name, ctx.gender))
      .map((t) => ({ t, s: Math.max(score(k, clubKey(t.name)), localKeys.some((lk) => lk === clubKey(t.name)) ? 1 : 0) }))
      .filter((m) => m.s > 0)
      .sort((a, b) => b.s - a.s);
    for (const { t } of matches) {
      if (await this.isNational(t.id)) continue; // national teams aren't clubs
      const mapped = this.v._mapClub(t.name, ctx.gender);
      const entity = mapped ? this.v.clubEntity(mapped) : { type: 'club', key: 'AFT:' + t.id, name: t.name, local: null, qid: null, aliases: [] };
      entity.afId = t.id;
      const lp = player.local != null ? this.v.players[player.local] : null;
      return { entity, fame: lp ? lp.fame : player.fame || 1, obvious: !!(lp && (lp.fame >= 3 || (mapped && lp.icons.includes(mapped.code)))) };
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// football-data.org: builds a local index of current squads (free tier) once a day.
const FD_COMPETITIONS = ['PL', 'ELC', 'PD', 'SA', 'BL1', 'FL1', 'DED', 'PPL', 'BSA'];

class FootballData {
  constructor({ token, validator, fetch, base, file, delayMs }) {
    this.name = 'football-data';
    this.token = token;
    this.v = validator;
    this.fetch = fetch || globalThis.fetch;
    this.base = (base || 'https://api.football-data.org/v4').replace(/\/$/, '');
    this.file = file;
    this.delayMs = delayMs == null ? 6500 : delayMs; // free tier: 10 calls/minute
    this.teams = [];
    this.loaded = false;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.teams = saved.teams || [];
      this.builtAt = saved.builtAt || 0;
      this.loaded = this.teams.length > 0;
    } catch { this.builtAt = 0; }
  }

  // Refresh in the background; never blocks the game.
  async refresh(force) {
    if (this.refreshing) return;
    if (!force && Date.now() - this.builtAt < 24 * 3600 * 1000 && this.loaded) return;
    this.refreshing = true;
    const teams = [];
    try {
      for (let i = 0; i < FD_COMPETITIONS.length; i++) {
        if (i) await new Promise((r) => setTimeout(r, this.delayMs));
        try {
          const res = await this.fetch(`${this.base}/competitions/${FD_COMPETITIONS[i]}/teams`, { headers: { 'X-Auth-Token': this.token } });
          if (!res.ok) continue; // e.g. competition not on this plan
          const json = await res.json();
          for (const t of json.teams || []) {
            teams.push({
              id: t.id,
              name: t.name,
              keys: [...new Set([t.name, t.shortName, t.tla].map(clubKey).filter((k) => k && k.length >= 3))],
              squad: (t.squad || []).filter((p) => p && p.name).map((p) => ({ id: p.id, name: p.name, key: playerKey(p.name) })),
            });
          }
        } catch { /* skip this competition */ }
      }
      if (teams.some((t) => t.squad.length)) {
        this.teams = teams;
        this.builtAt = Date.now();
        this.loaded = true;
        try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify({ builtAt: this.builtAt, teams })); } catch {}
      }
    } finally { this.refreshing = false; }
  }

  teamsForClub(club) {
    const ckeys = clubKeysOf(club, this.v);
    return this.teams.filter((t) => t.keys.some((k) => ckeys.includes(k)));
  }

  async findPlayer(input, club, ctx) {
    if (!this.loaded || ctx.gender === 'w') return null;
    const k = playerKey(input);
    for (const t of this.teamsForClub(club)) {
      const hit = t.squad.map((p) => ({ p, s: Math.max(score(k, p.key), score(k, p.key.split(' ').pop())) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s)[0];
      if (hit) {
        const mapped = this.v._mapPlayer(hit.p.name, ctx.gender);
        const entity = mapped ? this.v.playerEntity(mapped) : { type: 'player', key: 'FD:' + hit.p.id, name: hit.p.name, local: null, qid: null, fame: 1, aliases: [] };
        return { entity, fame: mapped ? mapped.fame : 1, obvious: !!(mapped && mapped.fame >= 3) };
      }
    }
    return null;
  }

  async findClub(input, player, ctx) {
    if (!this.loaded || ctx.gender === 'w') return null;
    const pk = playerKey(player.name);
    const k = clubKey(input);
    for (const t of this.teams) {
      if (!t.squad.some((p) => p.key === pk)) continue;
      if (t.keys.some((tk) => score(k, tk) > 0)) {
        const mapped = this.v._mapClub(t.name, ctx.gender);
        const entity = mapped ? this.v.clubEntity(mapped) : { type: 'club', key: 'FDT:' + t.id, name: t.name, local: null, qid: null, aliases: [] };
        return { entity, fame: player.fame || 1, obvious: false };
      }
    }
    return null;
  }
}

function nextMidnightUtc() {
  const d = new Date();
  d.setUTCHours(24, 0, 0, 0);
  return d.getTime();
}

module.exports = { ApiFootball, FootballData, SourceDown };
