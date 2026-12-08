// Mini league after full time: every XI plays every other XI home and away.
// Pure functions. Results come from team strength (where each player sits in the
// mode's top-300 ranking, not the fee paid) plus a seeded random draw, so they
// are reproducible and the same for everyone in the room.
import { SLOTS } from '../shared/formation.js';

// How much each slot counts towards attack and defence (each column sums to 1).
const ATTACK = { ST: 0.26, RW: 0.17, LW: 0.17, CM1: 0.1, CM2: 0.1, CM3: 0.1, RB: 0.03, LB: 0.03, CB1: 0.02, CB2: 0.02, GK: 0 };
const DEFENCE = { GK: 0.26, CB1: 0.17, CB2: 0.17, RB: 0.1, LB: 0.1, CM1: 0.06, CM2: 0.06, CM3: 0.06, RW: 0.01, LW: 0.01, ST: 0 };
// Who tends to score (relative weights by slot).
const SCORER = { ST: 6, RW: 3.5, LW: 3.5, CM1: 1.4, CM2: 1.4, CM3: 1.4, RB: 0.5, LB: 0.5, CB1: 0.45, CB2: 0.45, GK: 0 };

const HOME_XG = 1.5;
const AWAY_XG = 1.15;
const SPREAD = 18; // rating points that multiply expected goals by e

/** Rating 60–100 from a player's rank in a pool of `poolSize` (1 = best). */
export function playerRating(rank, poolSize = 300) {
  const r = Math.min(Math.max(Number(rank) || poolSize, 1), poolSize);
  return 100 - (40 * (r - 1)) / Math.max(1, poolSize - 1);
}

export function teamStrength(squad, players, poolSize = 300) {
  let attack = 0;
  let defence = 0;
  for (const s of SLOTS) {
    const p = players[squad[s.id]];
    const q = p ? playerRating(p.rank, poolSize) : 50;
    attack += q * ATTACK[s.id];
    defence += q * DEFENCE[s.id];
  }
  return { attack: round1(attack), defence: round1(defence), overall: round1((attack + defence) / 2) };
}

/** Double round robin (circle method). Second half mirrors the first with home and away swapped. */
export function makeFixtures(ids, random = Math.random) {
  const teams = shuffle([...ids], random);
  if (teams.length % 2) teams.push(null);
  const n = teams.length;
  const rounds = [];
  let rot = teams.slice(1);
  for (let r = 0; r < n - 1; r++) {
    const line = [teams[0], ...rot];
    const games = [];
    for (let i = 0; i < n / 2; i++) {
      const a = line[i];
      const b = line[n - 1 - i];
      if (a === null || b === null) continue;
      // Alternate who is at home so nobody gets a long run of home games.
      games.push((r + i) % 2 ? [b, a] : [a, b]);
    }
    rounds.push(games);
    rot = [rot[rot.length - 1], ...rot.slice(0, -1)];
  }
  const second = rounds.map((g) => g.map(([h, a]) => [a, h]));
  return [...rounds, ...second];
}

function poisson(lambda, random) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= random();
  } while (p > L && k < 12);
  return k - 1;
}

function pickScorer(squad, players, poolSize, random) {
  const options = SLOTS.map((s) => {
    const p = players[squad[s.id]];
    return { id: squad[s.id], w: p ? SCORER[s.id] * (playerRating(p.rank, poolSize) / 80) : 0 };
  }).filter((o) => o.id && o.w > 0);
  const total = options.reduce((s, o) => s + o.w, 0);
  let x = random() * total;
  for (const o of options) if ((x -= o.w) <= 0) return o.id;
  return options.at(-1)?.id || null;
}

export function playMatch(home, away, random = Math.random) {
  const xgH = clamp(HOME_XG * Math.exp((home.str.attack - away.str.defence) / SPREAD), 0.2, 4.5);
  const xgA = clamp(AWAY_XG * Math.exp((away.str.attack - home.str.defence) / SPREAD), 0.15, 4);
  const hg = poisson(xgH, random);
  const ag = poisson(xgA, random);
  const goals = [];
  for (let i = 0; i < hg; i++) goals.push({ side: 'h', playerId: pickScorer(home.squad, home.players, home.poolSize, random), min: 1 + Math.floor(random() * 90) });
  for (let i = 0; i < ag; i++) goals.push({ side: 'a', playerId: pickScorer(away.squad, away.players, away.poolSize, random), min: 1 + Math.floor(random() * 90) });
  goals.sort((a, b) => a.min - b.min);
  return { hg, ag, goals };
}

/**
 * Build the whole season up front. Only revealed matchdays are ever shown, so
 * nobody sees a result early.
 */
export function buildSeason(managers, players, { random = Math.random, poolSize = 300 } = {}) {
  const teams = Object.fromEntries(managers.map((m) => [m.id, { squad: m.squad, players, poolSize, str: teamStrength(m.squad, players, poolSize) }]));
  const rounds = makeFixtures(managers.map((m) => m.id), random);
  const matchdays = rounds.map((games, i) =>
    games.map(([h, a]) => ({ md: i + 1, home: h, away: a, ...playMatch(teams[h], teams[a], random) })),
  );
  const strength = Object.fromEntries(Object.entries(teams).map(([id, t]) => [id, t.str]));
  return { matchdays, strength };
}

/** League table from played matches: points, then goal difference, goals scored, then wins. */
export function leagueTable(ids, matches) {
  const row = Object.fromEntries(ids.map((id) => [id, { id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, gd: 0, pts: 0, form: [] }]));
  for (const m of matches) {
    const h = row[m.home];
    const a = row[m.away];
    if (!h || !a) continue;
    h.p++;
    a.p++;
    h.gf += m.hg;
    h.ga += m.ag;
    a.gf += m.ag;
    a.ga += m.hg;
    if (m.hg > m.ag) {
      h.w++;
      a.l++;
      h.pts += 3;
      h.form.push('W');
      a.form.push('L');
    } else if (m.hg < m.ag) {
      a.w++;
      h.l++;
      a.pts += 3;
      h.form.push('L');
      a.form.push('W');
    } else {
      h.d++;
      a.d++;
      h.pts++;
      a.pts++;
      h.form.push('D');
      a.form.push('D');
    }
  }
  const rows = Object.values(row);
  for (const r of rows) {
    r.gd = r.gf - r.ga;
    r.form = r.form.slice(-5);
  }
  rows.sort((x, y) => y.pts - x.pts || y.gd - x.gd || y.gf - x.gf || y.w - x.w);
  let pos = 0;
  rows.forEach((r, i) => {
    const prev = rows[i - 1];
    if (!prev || prev.pts !== r.pts || prev.gd !== r.gd || prev.gf !== r.gf || prev.w !== r.w) pos = i + 1;
    r.pos = pos;
  });
  return rows;
}

export function topScorers(matches, limit = 5) {
  const goals = {};
  for (const m of matches) for (const g of m.goals) if (g.playerId) goals[g.playerId] = (goals[g.playerId] || 0) + 1;
  return Object.entries(goals)
    .map(([playerId, n]) => ({ playerId, goals: n }))
    .sort((a, b) => b.goals - a.goals || a.playerId.localeCompare(b.playerId))
    .slice(0, limit);
}

function shuffle(a, random) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const round1 = (x) => Math.round(x * 10) / 10;
