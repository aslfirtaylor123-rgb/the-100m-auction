// Mini league after the vote: fixtures, results, table and the room flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeFixtures, buildSeason, leagueTable, playerRating, teamStrength, playMatch } from '../src/engine/league.js';
import { SLOT_IDS } from '../src/shared/formation.js';
import { seeded, startedRoom, fakeClock } from './helpers.js';

test('fixtures: everyone plays everyone home and away, once per matchday', () => {
  for (const n of [2, 3, 4, 7, 10]) {
    const ids = Array.from({ length: n }, (_, i) => `m${i}`);
    const rounds = makeFixtures(ids, seeded(n));
    assert.equal(rounds.length, n % 2 ? 2 * n : 2 * (n - 1), `${n} teams`);
    const pairs = new Map();
    for (const games of rounds) {
      const seen = new Set();
      for (const [h, a] of games) {
        assert.notEqual(h, a);
        assert.ok(!seen.has(h) && !seen.has(a), 'nobody plays twice on a matchday');
        seen.add(h);
        seen.add(a);
        pairs.set(`${h}>${a}`, (pairs.get(`${h}>${a}`) || 0) + 1);
      }
    }
    assert.equal(pairs.size, n * (n - 1), 'every ordered pair (home and away) appears');
    assert.ok([...pairs.values()].every((c) => c === 1), 'exactly once each');
  }
});

test('table: 3 for a win, 1 for a draw, sorted by points then goal difference then goals', () => {
  const t = leagueTable(['a', 'b', 'c'], [
    { home: 'a', away: 'b', hg: 2, ag: 0 },
    { home: 'b', away: 'c', hg: 1, ag: 1 },
    { home: 'c', away: 'a', hg: 3, ag: 1 },
  ]);
  assert.deepEqual(t.map((r) => [r.id, r.pts, r.gd]), [['c', 4, 2], ['a', 3, 0], ['b', 1, -2]]);
  assert.deepEqual(t[0].form, ['D', 'W']);
  const tied = leagueTable(['x', 'y'], [{ home: 'x', away: 'y', hg: 1, ag: 1 }]);
  assert.deepEqual(tied.map((r) => r.pos), [1, 1], 'level on everything shares the position');
});

test('ratings come from pool rank; a stronger XI wins more often over many games', () => {
  assert.equal(playerRating(1), 100);
  assert.equal(playerRating(300), 60);
  const players = {};
  const mkSquad = (prefix, rank) => Object.fromEntries(SLOT_IDS.map((s) => {
    const id = `${prefix}${s}`;
    players[id] = { id, rank };
    return [s, id];
  }));
  const strong = { squad: mkSquad('s', 10), players, poolSize: 300 };
  const weak = { squad: mkSquad('w', 280), players, poolSize: 300 };
  strong.str = teamStrength(strong.squad, players);
  weak.str = teamStrength(weak.squad, players);
  assert.ok(strong.str.attack > weak.str.attack && strong.str.defence > weak.str.defence);
  const rnd = seeded(7);
  let wins = 0;
  let losses = 0;
  for (let i = 0; i < 400; i++) {
    const m = playMatch(i % 2 ? strong : weak, i % 2 ? weak : strong, rnd);
    const strongGoals = i % 2 ? m.hg : m.ag;
    const weakGoals = i % 2 ? m.ag : m.hg;
    if (strongGoals > weakGoals) wins++;
    else if (weakGoals > strongGoals) losses++;
    assert.equal(m.goals.length, m.hg + m.ag);
    assert.ok(m.goals.every((g) => players[g.playerId] && !g.playerId.endsWith('GK')), 'scorers are outfield players in the XI');
  }
  assert.ok(wins > losses * 3, `strong ${wins} wins vs ${losses} losses`);
  assert.ok(losses > 0, 'upsets can happen');
});

test('room: league starts when the votes are in, reveals matchdays on the timer, crowns a champion', () => {
  const now = fakeClock();
  const { room, ids } = startedRoom({ managers: 3, now, settings: { leagueKickoffMs: 1000, leagueMatchdayMs: 500 } });
  finishAuction(room, ids);
  assert.equal(room.s.status, 'finished');
  assert.deepEqual(room.publicView().league, { started: false, total: 6 });
  assert.equal(room.nextWakeAt(), null);

  room.vote(ids[0], ids[1]);
  room.vote(ids[1], ids[2]);
  room.vote(ids[2], ids[1]);
  let L = room.publicView().league;
  assert.equal(L.started, true);
  assert.equal(L.revealed, 0);
  assert.equal(L.results.length, 0, 'no results leak before kick-off');
  assert.equal(L.next.length, 1);
  assert.equal(L.next[0].hg, undefined, 'upcoming fixtures carry no score');
  assert.equal(room.nextWakeAt(), now() + 1000);

  assert.equal(room.tick(), false, 'too early');
  now.advance(1000);
  assert.equal(room.tick(), true);
  L = room.publicView().league;
  assert.equal(L.revealed, 1);
  assert.equal(L.results.length, 1);
  for (let i = 0; i < 5; i++) {
    now.advance(500);
    assert.equal(room.tick(), true);
  }
  L = room.publicView().league;
  assert.equal(L.done, true);
  assert.equal(L.results.length, 6, '3 teams: 6 games');
  assert.ok(L.champions.length >= 1);
  assert.equal(L.table.reduce((s, r) => s + r.p, 0), 12);
  assert.equal(room.nextWakeAt(), null);
  assert.match(room.s.activity.at(-1).text, /mini league/);
});

test('room: only the host can skip to the final table; the league is the same for everyone', () => {
  const now = fakeClock();
  const { room, ids } = startedRoom({ managers: 4, now });
  finishAuction(room, ids);
  assert.equal(room.skipLeague(ids[0]).ok, false, 'not before the vote');
  assert.equal(room.revealVotes(ids[0]).ok, false, 'nobody has voted');
  room.vote(ids[1], ids[2]);
  assert.equal(room.revealVotes(ids[0]).ok, true);
  assert.equal(room.skipLeague(ids[1]).ok, false);
  assert.equal(room.skipLeague(ids[0]).ok, true);
  const L = room.publicView().league;
  assert.equal(L.done, true);
  assert.equal(L.total, 6);
  assert.equal(L.results.length, 12);
  const once = JSON.stringify(L);
  assert.equal(JSON.stringify(room.publicView().league), once, 'stable once played');
});

test('season is built once from the frozen squads and survives being saved', () => {
  const { room, ids } = startedRoom({ managers: 2 });
  finishAuction(room, ids);
  room.vote(ids[0], ids[1]);
  room.vote(ids[1], ids[0]);
  const saved = JSON.parse(JSON.stringify(room.s));
  assert.equal(saved.league.matchdays.length, 2);
  const season = buildSeason(room.s.managers, room.s.players, { random: seeded(1) });
  assert.equal(season.matchdays.flat().length, 2);
});

/** Hand each manager a legal XI straight from the pool and finish the auction. */
function finishAuction(room, ids) {
  const s = room.s;
  const free = [...s.draw, ...s.aside, ...(s.lot ? [s.lot.playerId] : [])];
  for (const id of ids) {
    const m = room.manager(id);
    for (const slot of SLOT_IDS) {
      if (m.squad[slot]) continue;
      const i = free.findIndex((pid) => room.player(pid).positions.some((p) => fits(slot, p)));
      m.squad[slot] = free.splice(i, 1)[0];
      m.purchases.push({ playerId: m.squad[slot], price: 1 });
      m.balance -= 1;
    }
  }
  s.lot = null;
  room.advance();
}
const fits = (slot, pos) =>
  ({ GK: ['GK'], RB: ['RB'], LB: ['LB'], CB1: ['CB'], CB2: ['CB'], CM1: ['DM', 'CM', 'AM'], CM2: ['DM', 'CM', 'AM'], CM3: ['DM', 'CM', 'AM'], RW: ['RW'], LW: ['LW'], ST: ['ST'] })[slot].includes(pos);
