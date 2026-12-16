// Mini league: every XI plays every other XI twice (home and away). Pure and seeded:
// the same teams and seed always give the same results.
import { formation, squadPlayerIds, MODES } from '../shared/formation.js';

/** Small seeded PRNG (mulberry32). */
export function seededRandom(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashString(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Double round robin by the circle method. Each team meets every other team once at
 * home and once away; with an odd number of teams one team sits out each matchday.
 * @returns {Array<Array<{home:string, away:string}>>} matchdays
 */
export function buildFixtures(ids) {
  const teams = [...ids];
  if (teams.length < 2) return [];
  if (teams.length % 2) teams.push(null); // bye
  const n = teams.length;
  const rounds = [];
  let order = [...teams];
  for (let r = 0; r < n - 1; r++) {
    const games = [];
    for (let i = 0; i < n / 2; i++) {
      const a = order[i];
      const b = order[n - 1 - i];
      if (a === null || b === null) continue;
      // Alternate who's at home so nobody gets a long run of home games.
      games.push((r + i) % 2 ? { home: b, away: a } : { home: a, away: b });
    }
    rounds.push(games);
    order = [order[0], order[n - 1], ...order.slice(1, n - 1)];
  }
  const second = rounds.map((games) => games.map((g) => ({ home: g.away, away: g.home })));
  return [...rounds, ...second];
}

// How much each slot adds to attack and to defence.
const SLOT_WEIGHT = {
  GK: [0, 1.4], CB: [0.05, 1.0], RB: [0.2, 0.8], LB: [0.2, 0.8], RWB: [0.35, 0.6], LWB: [0.35, 0.6],
  CDM: [0.2, 0.6], CM: [0.4, 0.4], CAM: [0.65, 0.2], RM: [0.65, 0.3], LM: [0.65, 0.3],
  RW: [0.8, 0.15], LW: [0.8, 0.15], ST: [1.0, 0.05],
  DEF: [0.12, 0.9], // 7-a-side defender
};
// How likely each slot is to score, relative to a striker.
const SCORE_WEIGHT = { DEF: 0.08, GK: 0, CB: 0.08, RB: 0.06, LB: 0.06, RWB: 0.12, LWB: 0.12, CDM: 0.12, CM: 0.25, CAM: 0.5, RM: 0.45, LM: 0.45, RW: 0.6, LW: 0.6, ST: 1 };

/** A 0..1 quality score from FPL points and points per 90, scaled to the best in the room. */
export function playerQuality(p, best) {
  const pts = Math.max(0, p?.points || 0);
  const per90 = pts / Math.max(p?.minutes || 0, 270) * 90;
  return 0.35 + 0.65 * (0.65 * (pts / best.points) + 0.35 * Math.min(1, per90 / best.per90));
}

export function teamStrength(m, players, best) {
  const F = formation(m.formation);
  let att = 0;
  let def = 0;
  const scorers = [];
  for (const slot of F.slots) {
    const pid = m.squad[slot.id];
    if (!pid) continue;
    const q = playerQuality(players[pid], best);
    const [a, d] = SLOT_WEIGHT[slot.label] || [0.4, 0.4];
    att += q * a;
    def += q * d;
    const w = (SCORE_WEIGHT[slot.label] ?? 0.2) * q * q;
    if (w > 0) scorers.push({ pid, w });
  }
  return { att, def, scorers };
}

function poisson(lambda, rnd) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do {
    k++;
    p *= rnd();
  } while (p > L && k < 12);
  return k - 1;
}

function pick(list, rnd) {
  const total = list.reduce((s, x) => s + x.w, 0);
  let r = rnd() * total;
  for (const x of list) {
    r -= x.w;
    if (r <= 0) return x.pid;
  }
  return list[list.length - 1].pid;
}

/**
 * Play the whole league.
 * @returns {{matchdays: Array<Array<{home,away,hg,ag,goals:Array<{pid,side,min}>}>>, strength: object}}
 */
export function simulateLeague({ managers, players, seed }) {
  const rnd = seededRandom(seed);
  const all = Object.values(players);
  const best = {
    points: Math.max(1, ...all.map((p) => p.points || 0)),
    per90: Math.max(1, ...all.map((p) => ((p.points || 0) / Math.max(p.minutes || 0, 270)) * 90)),
  };
  const strength = {};
  for (const m of managers) if (squadPlayerIds(m.squad).length) strength[m.id] = teamStrength(m, players, best);
  const ids = managers.map((m) => m.id).filter((id) => strength[id]);
  const avgAtt = ids.reduce((s, id) => s + strength[id].att, 0) / Math.max(1, ids.length);
  const avgDef = ids.reduce((s, id) => s + strength[id].def, 0) / Math.max(1, ids.length);

  // Small-sided games are higher scoring.
  const seven = managers.some((m) => formation(m.formation).mode === 'seven');
  const base = seven ? 1.75 : 1.3;
  const xg = (a, d, home) => {
    const ratio = Math.pow(strength[a].att / avgAtt, 1.6) * Math.pow(avgDef / strength[d].def, 1.3);
    return Math.min(seven ? 5.5 : 4.2, Math.max(0.25, base * ratio * (home ? 1.12 : 0.92)));
  };

  const matchdays = buildFixtures(ids).map((games) =>
    games.map(({ home, away }) => {
      const hg = poisson(xg(home, away, true), rnd);
      const ag = poisson(xg(away, home, false), rnd);
      const goals = [];
      for (let i = 0; i < hg; i++) goals.push({ pid: pick(strength[home].scorers, rnd), side: 'h', min: 1 + Math.floor(rnd() * 90) });
      for (let i = 0; i < ag; i++) goals.push({ pid: pick(strength[away].scorers, rnd), side: 'a', min: 1 + Math.floor(rnd() * 90) });
      goals.sort((a, b) => a.min - b.min);
      return { home, away, hg, ag, goals };
    }),
  );
  return { matchdays };
}

/** League table from the matchdays played so far. */
export function leagueTable(managers, matchdays) {
  const row = Object.fromEntries(managers.map((m) => [m.id, { id: m.id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, gd: 0, pts: 0, form: [] }]));
  for (const games of matchdays) {
    for (const g of games) {
      const h = row[g.home];
      const a = row[g.away];
      if (!h || !a) continue;
      h.p++; a.p++;
      h.gf += g.hg; h.ga += g.ag; a.gf += g.ag; a.ga += g.hg;
      if (g.hg > g.ag) { h.w++; a.l++; h.pts += 3; h.form.push('W'); a.form.push('L'); }
      else if (g.hg < g.ag) { a.w++; h.l++; a.pts += 3; a.form.push('W'); h.form.push('L'); }
      else { h.d++; a.d++; h.pts++; a.pts++; h.form.push('D'); a.form.push('D'); }
    }
  }
  const name = Object.fromEntries(managers.map((m) => [m.id, m.team || m.name || '']));
  return Object.values(row)
    .map((r) => ({ ...r, gd: r.gf - r.ga, form: r.form.slice(-5) }))
    .sort((x, y) => y.pts - x.pts || y.gd - x.gd || y.gf - x.gf || y.w - x.w || name[x.id].localeCompare(name[y.id]));
}

/** Top scorers from the matchdays played so far. */
export function topScorers(matchdays, limit = 5) {
  const goals = {};
  for (const games of matchdays) {
    for (const g of games) {
      for (const x of g.goals) {
        const team = x.side === 'h' ? g.home : g.away;
        const k = x.pid;
        goals[k] ||= { pid: x.pid, managerId: team, goals: 0 };
        goals[k].goals++;
      }
    }
  }
  return Object.values(goals).sort((a, b) => b.goals - a.goals).slice(0, limit);
}

/** Best points and points-per-90 in a set of players: the yardstick for quality. */
export function qualityYardstick(players) {
  const all = Object.values(players);
  return {
    points: Math.max(1, ...all.map((p) => p.points || 0)),
    per90: Math.max(1, ...all.map((p) => ((p.points || 0) / Math.max(p.minutes || 0, 270)) * 90)),
  };
}

// The default formation's attack and defence weights in each mode: the "100%" mark for ratings.
function refWeights(mode) {
  const F = formation(MODES[mode]?.defaultFormation || MODES.eleven.defaultFormation);
  let att = 0, def = 0;
  for (const sl of F.slots) {
    const [a, d] = SLOT_WEIGHT[sl.label] || [0.4, 0.4];
    att += a; def += d;
  }
  return { att, def };
}

/**
 * Attack and defence ratings (0-99) for an XI, from the same numbers the league
 * simulation uses. Empty slots count as nothing, so ratings climb as you sign players.
 * Formations shift them: more attackers means a higher attack and a lower defence.
 */
export function teamRating(m, players, best) {
  const F = formation(m.formation);
  let att = 0;
  let def = 0;
  for (const slot of F.slots) {
    const pid = m.squad[slot.id];
    if (!pid) continue;
    const r = Math.max(0, Math.min(1, (playerQuality(players[pid], best) - 0.45) / 0.55));
    const [a, d] = SLOT_WEIGHT[slot.label] || [0.4, 0.4];
    att += a * r;
    def += d * r;
  }
  const ref = refWeights(F.mode);
  const A = Math.min(99, Math.round((att / ref.att) * 100));
  const D = Math.min(99, Math.round((def / ref.def) * 100));
  return { att: A, def: D, ovr: Math.round((A + D) / 2) };
}
