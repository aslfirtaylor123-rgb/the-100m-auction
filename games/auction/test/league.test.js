import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { buildFixtures, simulateLeague, leagueTable, seededRandom } from '../src/engine/league.js';
import { squadPlayerIds } from '../src/shared/formation.js';
import { fakeClock, seeded, demoSnapshot, forceLot, grant } from './helpers.js';

function lobby(n) {
  const now = fakeClock();
  const created = Room.create({ code: 'LEAG1', name: 'Host', team: 'Host FC', now, random: seeded() });
  const room = created.room;
  const ids = [created.manager.id];
  for (let i = 1; i < n; i++) {
    const j = room.join({ name: `M${i}`, team: `Team ${i}` });
    room.setReady(j.manager.id, true);
    ids.push(j.manager.id);
  }
  return { room, ids, now };
}

function playOut(room, ids) {
  let guard = 0;
  while (room.s.status === 'auction' && guard++ < 3000) {
    const lot = room.s.lot;
    if (!lot) break;
    if (lot.phase === 'bidding') {
      const live = ids.filter((id) => room.manager(id));
      const buyer = live.find((id) => lot.eligible[id]?.ok && room.maxBid(room.manager(id)) >= 1);
      if (buyer) room.bid(buyer, { lotNo: lot.no, amount: 1 });
      for (const id of live) if (id !== buyer && room.s.lot?.phase === 'bidding') room.pass(id, { lotNo: lot.no });
    }
    if (room.s.lot?.phase === 'result') room.advance();
  }
}

test('fixtures: every pair meets twice, once at each ground, nobody plays twice in a matchday', () => {
  for (const n of [2, 3, 4, 5, 10]) {
    const ids = Array.from({ length: n }, (_, i) => `t${i}`);
    const days = buildFixtures(ids);
    assert.equal(days.length, n % 2 ? 2 * n : 2 * (n - 1), `${n} teams`);
    const seen = new Map();
    for (const games of days) {
      const busy = new Set();
      for (const g of games) {
        assert.ok(!busy.has(g.home) && !busy.has(g.away), 'one game per team per matchday');
        busy.add(g.home); busy.add(g.away);
        const k = `${g.home}>${g.away}`;
        seen.set(k, (seen.get(k) || 0) + 1);
      }
    }
    for (const a of ids) for (const b of ids) if (a !== b) assert.equal(seen.get(`${a}>${b}`), 1, `${a} hosts ${b} once`);
  }
});

test('a league is seeded: same teams and seed, same results', () => {
  const { room, ids } = lobby(4);
  room.start(ids[0], demoSnapshot());
  playOut(room, ids);
  assert.equal(room.s.status, 'finished');
  const a = simulateLeague({ managers: room.s.managers, players: room.s.players, seed: 42 });
  const b = simulateLeague({ managers: room.s.managers, players: room.s.players, seed: 42 });
  assert.deepEqual(a, b);
  const table = leagueTable(room.s.managers, a.matchdays);
  assert.equal(table.length, 4);
  for (const r of table) assert.equal(r.p, 6);
  const goals = table.reduce((s, r) => s + r.gf, 0);
  assert.equal(goals, table.reduce((s, r) => s + r.ga, 0));
  for (const games of a.matchdays) for (const g of games) {
    assert.equal(g.goals.filter((x) => x.side === 'h').length, g.hg);
    for (const x of g.goals) {
      const team = room.manager(x.side === 'h' ? g.home : g.away);
      assert.ok(squadPlayerIds(team.squad).includes(x.pid), 'scorer plays for the scoring team');
    }
  }
});

test('the host starts the league and matchdays are revealed one at a time', () => {
  const { room, ids, now } = lobby(3);
  room.start(ids[0], demoSnapshot());
  playOut(room, ids);
  assert.equal(room.startLeague(ids[1]).ok, false);
  assert.equal(room.startLeague(ids[0]).ok, true);
  let v = room.publicView().league;
  assert.equal(v.total, 6);
  assert.equal(v.revealed, 0);
  assert.equal(v.matchdays.length, 0);
  assert.ok(room.nextWakeAt());
  now.advance(2600);
  assert.equal(room.tick(), true);
  v = room.publicView().league;
  assert.equal(v.revealed, 1);
  assert.equal(v.matchdays.length, 1);
  assert.equal(v.table.reduce((s, r) => s + r.p, 0), 2);
  assert.equal(room.tick(), false);
  assert.equal(room.skipLeague(ids[0]).ok, true);
  v = room.publicView().league;
  assert.equal(v.done, true);
  assert.equal(v.matchdays.length, 6);
  assert.equal(room.nextWakeAt(), null);
  assert.ok(room.s.activity.some((x) => x.kind === 'league' && /win the league/.test(x.text)));
});

test('host can kick an idle manager mid-auction: their signings go back in the draw', () => {
  const { room, ids } = lobby(3);
  room.start(ids[0], demoSnapshot());
  const [host, a, b] = ids;
  if (room.s.lot?.phase === 'bidding') room.s.draw.unshift(room.s.lot.playerId);
  room.s.lot = null;
  const signed = room.s.draw.slice(0, 2);
  for (const pid of signed) grant(room, b, pid);
  room.startNextLot();
  assert.equal(room.kick(a, b).ok, false, 'only the host');
  assert.equal(room.kick(host, host).ok, false);
  const res = room.kick(host, b);
  assert.equal(res.ok, true, res.error);
  assert.equal(room.manager(b), null);
  for (const pid of signed) {
    assert.ok(!room.s.sold[pid], 'no longer sold');
    assert.ok(room.s.draw.includes(pid) || room.s.lot?.playerId === pid, 'back in the draw');
  }
  assert.ok(!(b in room.s.lot.eligible));
  playOut(room, ids);
  assert.equal(room.s.status, 'finished');
  assert.equal(room.s.managers.length, 2);
});

test('kicking the top bidder restarts bidding on that player', () => {
  const { room, ids } = lobby(3);
  room.start(ids[0], demoSnapshot());
  const [host, a, b] = ids;
  const lot = room.s.lot;
  room.bid(a, { lotNo: lot.no, amount: 1 });
  room.bid(b, { lotNo: lot.no, amount: 2 });
  room.pass(host, { lotNo: lot.no });
  assert.equal(room.kick(host, b).ok, true);
  assert.equal(room.s.lot.phase, 'bidding');
  assert.equal(room.s.lot.leaderId, null);
  assert.equal(room.s.lot.price, 0);
  assert.deepEqual(room.s.lot.passed, []);
});

test('kicking the last challenger ends the lot straight away', () => {
  const { room, ids } = lobby(2);
  room.start(ids[0], demoSnapshot());
  const [host, a] = ids;
  room.bid(host, { lotNo: room.s.lot.no, amount: 1 });
  assert.equal(room.kick(host, a).ok, true);
  assert.equal(room.s.lot.phase, 'result');
  assert.equal(room.s.lot.result.type, 'sold');
});

test('idle managers are counted when a lot runs out without them; acting resets it', () => {
  const { room, ids, now } = lobby(2);
  room.start(ids[0], demoSnapshot());
  const [host, a] = ids;
  room.bid(host, { lotNo: room.s.lot.no, amount: 1 });
  now.advance(16000);
  room.tick();
  assert.equal(room.manager(a).missed, 1);
  assert.equal(room.manager(host).missed || 0, 0);
  assert.equal(room.publicView().managers.find((m) => m.id === a).missed, 1);
  now.advance(5000);
  room.tick();
  room.pass(a, { lotNo: room.s.lot.no });
  assert.equal(room.manager(a).missed, 0);
});

test('seededRandom is deterministic and in range', () => {
  const r1 = seededRandom(7), r2 = seededRandom(7);
  for (let i = 0; i < 100; i++) {
    const x = r1();
    assert.equal(x, r2());
    assert.ok(x >= 0 && x < 1);
  }
});
