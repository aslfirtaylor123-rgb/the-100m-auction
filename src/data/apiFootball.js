// API-Football (api-sports.io) for the four current non-Premier League modes.
// Needs API_FOOTBALL_KEY. Runs on the server only; the key never reaches a browser.
//
// For each league, per refresh:
//   1. /leagues?id=…&current=true      -> the current season
//   2. /teams?league=…&season=…        -> the clubs in the league now
//   3. /players/squads?team=…          -> who is in each club's squad today (membership check)
//   4. /players?league=…&season=…      -> season statistics, paged
// Roughly 55–60 requests per league. The free plan's daily allowance is too small for
// four leagues, so a paid plan (or a CSV import from /admin) is needed in practice.

import { fetchJson } from './fpl.js';

export const AF_SOURCE = 'API-Football (api-sports.io)';
export const AF_RANKING_LABEL = 'Top 300 by contribution score';
export const AF_RANKING =
  'Contribution score = league minutes this season × average API-Football match rating ÷ 90. Ties: more minutes, then lower API-Football player ID. Only players in a current league squad count.';
const BASE = 'https://v3.football.api-sports.io';
const MAX_PAGES = 60;

export class ApiFootball {
  constructor({ key, fetchImpl = globalThis.fetch, minIntervalMs = 6500, base = BASE, sleep }) {
    this.key = key;
    this.fetchImpl = fetchImpl;
    this.minIntervalMs = minIntervalMs;
    this.base = base;
    this.last = 0;
    this.requests = 0;
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  async get(path, params = {}) {
    const wait = this.last + this.minIntervalMs - Date.now();
    if (wait > 0) await this.sleep(wait);
    this.last = Date.now();
    this.requests++;
    const qs = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, String(v)])).toString();
    const json = await fetchJson(`${this.base}${path}${qs ? `?${qs}` : ''}`, { fetchImpl: this.fetchImpl, headers: { 'x-apisports-key': this.key } });
    const errors = json?.errors;
    const list = Array.isArray(errors) ? errors : errors && typeof errors === 'object' ? Object.values(errors) : [];
    if (list.length) throw new Error(`API-Football: ${list.join('; ')}`);
    return json;
  }
}

/** Fetch everything needed to rank one league. */
export async function fetchLeague(api, leagueId) {
  const lg = await api.get('/leagues', { id: leagueId, current: 'true' });
  const season = lg.response?.[0]?.seasons?.find((s) => s.current)?.year;
  if (!season) throw new Error(`API-Football has no current season for league ${leagueId}`);
  const teamsRes = await api.get('/teams', { league: leagueId, season });
  const teams = (teamsRes.response || []).map((t) => ({ id: t.team.id, name: t.team.name, code: t.team.code || null }));
  if (teams.length < 16) throw new Error(`API-Football returned only ${teams.length} clubs for league ${leagueId}`);
  const squads = new Map();
  for (const t of teams) {
    const r = await api.get('/players/squads', { team: t.id });
    for (const p of r.response?.[0]?.players || []) squads.set(String(p.id), { teamId: t.id, position: p.position || null });
  }
  const stats = [];
  let page = 1;
  let total = 1;
  do {
    const r = await api.get('/players', { league: leagueId, season, page });
    total = Number(r.paging?.total) || 1;
    stats.push(...(r.response || []));
    page++;
  } while (page <= total && page <= MAX_PAGES);
  return { leagueId, season, teams, squads, stats };
}

export const seasonText = (year) => `${year}/${String((Number(year) + 1) % 100).padStart(2, '0')}`;
const BROAD_TYPE = { Goalkeeper: 1, Defender: 2, Midfielder: 3, Attacker: 4 };

const clubCode = (team) => (team.code ? String(team.code).toUpperCase().slice(0, 4) : String(team.name).replace(/[^A-Za-z]/g, '').slice(0, 3).toUpperCase());

/**
 * Rank a league by contribution score. Pure: no network.
 * Players must be in a current squad of a club in the league, with league minutes > 0.
 */
export function rankLeague({ leagueId, season, teams, squads, stats }) {
  const teamById = new Map(teams.map((t) => [t.id, t]));
  const excluded = { notInSquad: 0, noMinutes: 0, duplicate: 0 };
  const byId = new Map();
  for (const row of stats) {
    const pid = String(row?.player?.id ?? '');
    if (!pid) continue;
    if (byId.has(pid)) {
      excluded.duplicate++;
      continue;
    }
    const sq = squads.get(pid);
    const team = sq && teamById.get(sq.teamId);
    if (!team) {
      excluded.notInSquad++;
      continue;
    }
    let minutes = 0;
    let ratingMins = 0;
    let ratingSum = 0;
    let apps = 0;
    let goals = 0;
    let assists = 0;
    let broad = null;
    for (const s of row.statistics || []) {
      if (s?.league?.id !== undefined && Number(s.league.id) !== Number(leagueId)) continue;
      const m = Number(s?.games?.minutes) || 0;
      minutes += m;
      const r = Number.parseFloat(s?.games?.rating);
      if (Number.isFinite(r) && m > 0) {
        ratingSum += r * m;
        ratingMins += m;
      }
      apps += Number(s?.games?.appearences) || 0;
      goals += Number(s?.goals?.total) || 0;
      assists += Number(s?.goals?.assists) || 0;
      broad ||= s?.games?.position || null;
    }
    if (minutes <= 0) {
      excluded.noMinutes++;
      continue;
    }
    const rating = ratingMins ? ratingSum / ratingMins : 0;
    const position = sq.position || broad;
    byId.set(pid, {
      id: `af${pid}`,
      code: null,
      name: row.player.name || `${row.player.firstname || ''} ${row.player.lastname || ''}`.trim(),
      fullName: `${row.player.firstname || ''} ${row.player.lastname || ''}`.trim() || row.player.name,
      club: clubCode(team),
      clubName: team.name,
      points: Math.round(((minutes * rating) / 90) * 10) / 10,
      minutes,
      rating: Math.round(rating * 100) / 100,
      apps,
      goals,
      assists,
      elementType: BROAD_TYPE[position] || null,
      providerPosition: null,
      broadPosition: position || null,
      photo: row.player.photo || null,
    });
  }
  const ranked = [...byId.values()].sort(compareContribution);
  ranked.forEach((p, i) => (p.rank = i + 1));
  return { season: seasonText(season), ranked, excluded, totalStats: stats.length };
}

export function compareContribution(a, b) {
  return b.points - a.points || b.minutes - a.minutes || num(a.id) - num(b.id);
}
const num = (id) => Number(String(id).replace(/\D/g, '')) || Number.MAX_SAFE_INTEGER;
