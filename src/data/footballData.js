// Optional detailed-position provider: football-data.org v4 (the free tier covers the
// Premier League, La Liga, Serie A, Ligue 1 and the Bundesliga; needs a free API key in
// FOOTBALL_DATA_API_KEY). One request returns every squad in a competition.
// Squad "position" values are used only when they are detailed
// (e.g. "Right-Back"); broad ones ("Defence") are ignored and the player stays flagged.

import { fetchJson, normName } from './fpl.js';
import { mapProviderPosition } from './positions.js';

export const FD_SOURCE = 'football-data.org';
const TLA_ALIASES = { NFO: ['NOT', 'NFO'], WHU: ['WHU'], BHA: ['BHA', 'BRI'], TOT: ['TOT'], MUN: ['MUN'], MCI: ['MCI'] };

export async function fetchFootballDataSquads(key, { fetchImpl, season, competition = 'PL' } = {}) {
  const url = `https://api.football-data.org/v4/competitions/${encodeURIComponent(competition)}/teams${season ? `?season=${season}` : ''}`;
  const json = await fetchJson(url, { fetchImpl, headers: { 'X-Auth-Token': key } });
  if (!Array.isArray(json?.teams)) throw new Error('football-data.org returned no teams');
  return json.teams.map((t) => ({
    tla: t.tla,
    name: t.name,
    shortName: t.shortName,
    squad: (t.squad || []).map((p) => ({ name: p.name, position: p.position })),
  }));
}

function matchTeam(fplClub, fplClubName, teams) {
  const tlas = TLA_ALIASES[fplClub] || [fplClub];
  const byTla = teams.find((t) => tlas.includes(t.tla));
  if (byTla) return byTla;
  const n = normName(fplClubName).replace(/\b(fc|afc)\b/g, '').trim();
  return teams.find((t) => {
    const a = normName(t.shortName);
    const b = normName(t.name);
    return a === n || b.includes(n) || n.includes(a);
  });
}

function nameScore(player, candidate) {
  const full = normName(player.fullName);
  const web = normName(player.name);
  const c = normName(candidate);
  if (c === full) return 100;
  const cTokens = c.split(' ');
  const fTokens = full.split(' ');
  const last = fTokens[fTokens.length - 1];
  if (c === web) return 90;
  if (cTokens.includes(web) && web.length > 3) return 70;
  if (cTokens[cTokens.length - 1] === last && cTokens[0]?.[0] === fTokens[0]?.[0]) return 60;
  if (fTokens.every((t) => cTokens.includes(t))) return 55;
  return 0;
}

/** Returns Map<playerId, {position, mapped}> for players we could confidently match. */
export function matchProviderPositions(players, teams) {
  const out = new Map();
  for (const p of players) {
    const team = matchTeam(p.club, p.clubName, teams);
    if (!team) continue;
    let best = null;
    let second = 0;
    for (const s of team.squad) {
      const score = nameScore(p, s.name);
      if (!best || score > best.score) {
        second = best?.score || 0;
        best = { score, s };
      } else if (score > second) second = score;
    }
    if (best && best.score >= 55 && best.score > second) {
      out.set(p.id, { position: best.s.position, mapped: mapProviderPosition(best.s.position) });
    }
  }
  return out;
}
