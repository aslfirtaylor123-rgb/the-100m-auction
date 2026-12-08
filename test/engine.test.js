import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { checkPoolForRoomSize } from '../src/engine/feasibility.js';
import { SLOT_IDS, canPlaySlot, squadPlayerIds, placePlayer, emptySquad } from '../src/shared/formation.js';
import { fakeClock, seeded, mkPlayer, snapshotFrom, startedRoom, forceLot, grant, demoSnapshot } from './helpers.js';

function clearLot(room) {
  if (room.s.lot?.phase === 'bidding') room.s.draw.unshift(room.s.lot.playerId);
  room.s.lot = null;
}

/** Generic players: one full XI per team index. */
function teamPlayers(i, { skip = [] } = {}) {
  const spec = [['GK', ['GK']], ['RB', ['RB']], ['CBa', ['CB']], ['CBb', ['CB']], ['LB', ['LB']], ['M1', ['CM']], ['M2', ['DM']], ['M3', ['AM']], ['RW', ['RW']], ['ST', ['ST']], ['LW', ['LW']]];
  return spec.filter(([k]) => !skip.includes(k)).map(([k, pos]) => mkPlayer(`${k}-${i}`, pos, { id: `${k}-${i}` }));
}

test('max bid keeps £1m per remaining empty slot (the £17m example)', () => {
  const { room, ids } = startedRoom({ managers: 2 });
  clearLot(room);
  const [a] = ids;
  // Give A seven players costing £80m in total, leaving £20m and four empty slots.
  const pool = room.s.draw;
  const picks = [];
  for (const pid of pool) {
    if (picks.length === 7) break;
    const m = room.manager(a);
    if (placePlayer(m.squad, room.s.players, pid)) {
      grant(room, a, pid, picks.length === 0 ? 20 : 10);
      picks.push(pid);
    }
  }
  const m = room.manager(a);
  assert.equal(m.balance, 20);
  assert.equal(room.emptySlots(m), 4);
  assert.equal(room.maxBid(m), 17);
  // Put a player A can use on the block.
  const target = room.s.draw.find((pid) => placePlayer(m.squad, room.s.players, pid));
  forceLot(room, target);
  const lotNo = room.s.lot.no;
  const over = room.bid(a, { lotNo, amount: 18, opId: 'x1' });
  assert.equal(over.ok, false);
  assert.equal(over.code, 'budget');
  assert.match(over.error, /Your max bid is £17m: you must keep £1m for each of your 3 other empty slots/);
  assert.equal(room.youView(a).maxBid, 17);
  const ok = room.bid(a, { lotNo, amount: 17, opId: 'x2' });
  assert.equal(ok.ok, true);
});

test('uncontested £1m sale is awarded immediately when the only rival passes', () => {
  const { room, ids } = startedRoom({ managers: 2 });
  const [a, b] = ids;
  const { no, playerId } = room.s.lot;
  assert.equal(room.nextBid(), 1);
  assert.equal(room.bid(a, { lotNo: no, amount: 1, opId: 'o1' }).ok, true);
  assert.equal(room.s.lot.phase, 'bidding');
  assert.equal(room.pass(b, { lotNo: no, opId: 'o2' }).ok, true);
  assert.equal(room.s.lot.phase, 'result');
  assert.equal(room.s.lot.result.type, 'sold');
  assert.match(room.s.lot.result.text, /sold to Host for £1m$/);
  assert.equal(room.manager(a).balance, 99);
  assert.ok(squadPlayerIds(room.manager(a).squad).includes(playerId));
});

test('everyone passing without a bid leaves the player unsold and charges nobody', () => {
  const { room, ids } = startedRoom({ managers: 3 });
  const { no, playerId } = room.s.lot;
  for (const id of ids) room.pass(id, { lotNo: no });
  assert.equal(room.s.lot.result.type, 'unsold');
  assert.match(room.s.lot.result.text, /^No bids for /);
  assert.ok(room.s.aside.includes(playerId));
  for (const id of ids) assert.equal(room.manager(id).balance, 100);
});

test('time expiring with no bid marks the player unsold', () => {
  const { room, now } = startedRoom({ managers: 2 });
  const pid = room.s.lot.playerId;
  now.advance(14_999);
  assert.equal(room.tick(), false);
  now.advance(1);
  assert.equal(room.tick(), true);
  assert.equal(room.s.lot.result.type, 'unsold');
  assert.ok(room.s.aside.includes(pid));
});

test('a late bid restores the countdown to five seconds', () => {
  const { room, ids, now } = startedRoom({ managers: 2 });
  const [a, b] = ids;
  const lotNo = room.s.lot.no;
  now.advance(12_000); // 3s left
  assert.equal(room.bid(a, { lotNo, amount: 1 }).ok, true);
  assert.equal(room.s.lot.deadline - now(), 5000);
  now.advance(4_000); // 1s left
  assert.equal(room.bid(b, { lotNo, amount: 2 }).ok, true);
  assert.equal(room.s.lot.deadline - now(), 5000);
  now.advance(4_999);
  assert.equal(room.tick(), false);
  now.advance(1);
  assert.equal(room.tick(), true);
  assert.equal(room.s.lot.result.type, 'sold');
  assert.equal(room.s.lot.result.managerId, b);
  assert.equal(room.manager(b).balance, 98);
  // An early bid does not extend the clock.
  now.advance(5000);
  room.tick();
  const lot2 = room.s.lot;
  room.bid(a, { lotNo: lot2.no, amount: 1 });
  assert.equal(lot2.deadline - now(), 15_000);
});

test('simultaneous "Bid £8m" taps: first valid one wins, stale tap is rejected, not raised', () => {
  const { room, ids } = startedRoom({ managers: 3, settings: { jumpLockMs: 0 } });
  const [a, b, c] = ids;
  const lotNo = room.s.lot.no;
  room.bid(c, { lotNo, amount: 7 });
  const first = room.bid(a, { lotNo, amount: 8, opId: 'a-8' });
  const second = room.bid(b, { lotNo, amount: 8, opId: 'b-8' });
  assert.equal(first.ok, true);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'outbid');
  assert.match(second.error, /Host has already bid £8m\. Next bid is £9m\./);
  assert.equal(room.s.lot.price, 8);
  assert.equal(room.s.lot.leaderId, a);
  // Retrying the same tap (same opId) is a no-op, never a second bid.
  const retry = room.bid(a, { lotNo, amount: 8, opId: 'a-8' });
  assert.equal(retry.duplicate, true);
  assert.equal(room.s.lot.bids.length, 2);
});

test('leader cannot outbid themselves or withdraw; outbid manager can bid again', () => {
  const { room, ids } = startedRoom({ managers: 3, settings: { jumpLockMs: 0 } });
  const [a, b] = ids;
  const lotNo = room.s.lot.no;
  room.bid(a, { lotNo, amount: 3 });
  assert.equal(room.bid(a, { lotNo, amount: 4 }).code, 'leader');
  assert.equal(room.pass(a, { lotNo }).code, 'leader');
  room.bid(b, { lotNo, amount: 4 });
  assert.equal(room.bid(a, { lotNo, amount: 6 }).ok, true); // jump bid
  assert.equal(room.s.lot.price, 6);
  // Pass is final for this player only.
  room.pass(b, { lotNo });
  assert.equal(room.bid(b, { lotNo, amount: 10 }).code, 'passed');
});

test('award immediately when remaining challengers cannot afford the next bid', () => {
  const { room, ids } = startedRoom({ managers: 2 });
  clearLot(room);
  const [a, b] = ids;
  // B has £12m and 1 empty slot -> max bid £12m... give B ten players for £88m.
  const mb = room.manager(b);
  for (const pid of [...room.s.draw]) {
    if (room.count(mb) === 10) break;
    if (placePlayer(mb.squad, room.s.players, pid)) grant(room, b, pid, room.count(mb) === 9 ? 7 : 9);
  }
  assert.equal(room.count(mb), 10);
  assert.equal(mb.balance, 12);
  const target = room.s.draw.find((pid) => placePlayer(mb.squad, room.s.players, pid) && placePlayer(room.manager(a).squad, room.s.players, pid));
  forceLot(room, target);
  const lotNo = room.s.lot.no;
  assert.equal(room.bid(a, { lotNo, amount: 12 }).ok, true);
  assert.equal(room.s.lot.phase, 'result', 'B cannot afford £13m so A wins at once');
  assert.equal(room.s.lot.result.managerId, a);
});

test('multi-position reshuffle: a RW/ST at right wing moves to striker to fit a new right winger', () => {
  const players = [
    ...teamPlayers(0, { skip: ['ST'] }),
    ...teamPlayers(1),
    ...teamPlayers(2),
    mkPlayer('Flex', ['RW', 'ST'], { id: 'flex' }),
    mkPlayer('Winger', ['RW'], { id: 'winger' }),
  ];
  const { room, ids } = startedRoom({ managers: 2, snapshot: snapshotFrom(players) });
  clearLot(room);
  const [a, b] = ids;
  grant(room, a, 'flex');
  const m = room.manager(a);
  // Put Flex on the right wing with striker empty, and fill the rest except ST.
  m.squad = { ...emptySquad(), RW: 'flex' };
  for (const k of ['GK', 'RB', 'CBa', 'CBb', 'LB', 'M1', 'M2', 'M3', 'LW']) grant(room, a, `${k}-0`);
  // Also fill RW-0 for team 0? skip — RW-0 stays in the pool for others.
  assert.equal(m.squad.RW, 'flex');
  assert.equal(m.squad.ST, null);
  forceLot(room, 'winger');
  assert.equal(room.s.lot.eligible[a].ok, true, 'Winger fits once Flex moves to ST');
  const lotNo = room.s.lot.no;
  room.bid(a, { lotNo, amount: 1 });
  room.pass(b, { lotNo });
  assert.equal(room.s.lot.result.type, 'sold');
  assert.equal(m.squad.RW, 'winger');
  assert.equal(m.squad.ST, 'flex');
  assert.equal(room.count(m), 11);
});

test('several teams needing the same final position: specific reason and correct completion', () => {
  const X = mkPlayer('Xavier Both', ['LB', 'CB'], { id: 'X' });
  const Y = mkPlayer('Yusuf Left', ['LB'], { id: 'Y' });
  const Z = mkPlayer('Zane Centre', ['CB'], { id: 'Z' });
  const players = [...teamPlayers(0, { skip: ['LB'] }), ...teamPlayers(1, { skip: ['LB'] }), ...teamPlayers(2, { skip: ['CBb'] }), X, Y, Z];
  const { room, ids, now } = startedRoom({ managers: 3, snapshot: snapshotFrom(players) });
  clearLot(room);
  const [a, b, c] = ids;
  for (const p of teamPlayers(0, { skip: ['LB'] })) grant(room, a, p.id);
  for (const p of teamPlayers(1, { skip: ['LB'] })) grant(room, b, p.id);
  for (const p of teamPlayers(2, { skip: ['CBb'] })) grant(room, c, p.id);
  assert.deepEqual(new Set(room.poolIds()), new Set(['X', 'Y', 'Z']));

  forceLot(room, 'X');
  assert.equal(room.s.lot.eligible[a].ok, true);
  assert.equal(room.s.lot.eligible[b].ok, true);
  assert.equal(room.s.lot.eligible[c].ok, false);
  assert.equal(room.s.lot.eligible[c].reason, 'Another team needs the last eligible left-back.');
  assert.equal(room.youView(c).reason, 'Another team needs the last eligible left-back.');
  const lotNo = room.s.lot.no;
  assert.equal(room.bid(c, { lotNo, amount: 1 }).code, 'ineligible');

  // Play it out with natural reveals: A and B take the left-backs, C takes Zane.
  room.bid(a, { lotNo, amount: 1 });
  room.pass(b, { lotNo });
  assert.equal(room.s.lot.result.managerId, a);
  let guard = 0;
  while (room.s.status === 'auction' && guard++ < 50) {
    now.advance(room.s.settings.resultMs);
    room.tick();
    if (room.s.status !== 'auction') break;
    const lot = room.s.lot;
    const buyer = ids.find((id) => room.youView(id).canBid);
    assert.ok(buyer, 'every reveal is buyable by someone');
    room.bid(buyer, { lotNo: lot.no, amount: 1 });
    for (const id of ids) if (id !== buyer && room.youView(id).canPass) room.pass(id, { lotNo: lot.no });
    if (room.s.lot.phase === 'bidding') {
      now.advance(15_000);
      room.tick();
    }
  }
  assert.equal(room.s.status, 'finished');
  assert.equal(room.manager(b).squad.LB, 'Y');
  assert.ok(squadPlayerIds(room.manager(c).squad).includes('Z'));
});

test('pausing freezes the remaining time; resuming restores it', () => {
  const { room, ids, now } = startedRoom({ managers: 2 });
  const [host, other] = ids;
  now.advance(6_000);
  assert.equal(room.pause(other).ok, false, 'only the host can pause');
  assert.equal(room.pause(host).ok, true);
  assert.equal(room.s.lot.remainingMs, 9_000);
  now.advance(60_000);
  assert.equal(room.tick(), false);
  assert.equal(room.bid(other, { lotNo: room.s.lot.no, amount: 1 }).code, 'paused');
  assert.equal(room.youView(other).reason, 'The auction is paused.');
  room.resume(host);
  assert.equal(room.s.lot.deadline - now(), 9_000);
});

test('pool check explains which positions are short before the game begins', () => {
  const players = [...teamPlayers(0), ...teamPlayers(1, { skip: ['LB', 'RB'] }), mkPlayer('Extra', ['CM'])];
  const map = Object.fromEntries(players.map((p) => [p.id, p]));
  const res = checkPoolForRoomSize(map, players.map((p) => p.id), 2);
  assert.equal(res.ok, false);
  const types = res.shortages.map((s) => s.type).sort();
  assert.deepEqual(types, ['LB', 'RB']);
  const created = Room.create({ code: 'Q', name: 'H', team: 'HT', now: fakeClock() });
  const j = created.room.join({ name: 'G', team: 'GT' });
  created.room.setReady(j.manager.id, true);
  const start = created.room.start(created.manager.id, snapshotFrom(players));
  assert.equal(start.ok, false);
  assert.match(start.error, /right-backs: 2 needed, 1 eligible/);
  assert.equal(created.room.s.status, 'lobby');
});

test('room locks after start and seats are restored by token', () => {
  const created = Room.create({ code: 'L', name: 'Host', team: 'H FC', now: fakeClock() });
  const room = created.room;
  const j = room.join({ name: 'Ben', team: "Ben's Bandits" });
  assert.equal(room.join({ name: 'ben', team: 'x' }).code, 'name_taken');
  room.setReady(j.manager.id, true);
  room.start(created.manager.id, demoSnapshot());
  assert.equal(room.join({ name: 'Late', team: 'Late FC' }).code, 'locked');
  assert.equal(room.authenticate(j.token).id, j.manager.id);
  assert.equal(room.authenticate('nope'), null);
});

test('reveals only buyable players, sets unsold aside, then brings them back', () => {
  const players = [...teamPlayers(0), ...teamPlayers(1)];
  const { room, ids, now } = startedRoom({ managers: 2, snapshot: snapshotFrom(players) });
  const [a, b] = ids;
  const first = room.s.lot.playerId; // e.g. "ST-0"
  const [kind, idx] = first.split('-');
  const twin = `${kind}-${idx === '0' ? 1 : 0}`;
  room.pass(a, { lotNo: room.s.lot.no });
  room.pass(b, { lotNo: room.s.lot.no });
  assert.deepEqual(room.s.aside, [first]);
  clearLot(room);
  // Everyone else is signed, so each team needs one ${kind}: the twin (unseen) and first (set aside).
  const owner = (pid) => (pid.endsWith('-0') ? a : b);
  for (const pid of [...room.s.draw]) if (pid !== twin && pid !== first) grant(room, owner(pid), pid);
  room.s.lot = { phase: 'result', no: room.s.lotNo, playerId: first, passed: [], bids: [] };
  room.advance();
  assert.equal(room.s.lot.playerId, twin, 'set-aside player waits while an unseen eligible player remains');
  room.bid(owner(twin), { lotNo: room.s.lot.no, amount: 1 });
  now.advance(15_000);
  room.tick();
  now.advance(5_000);
  room.tick();
  assert.equal(room.s.lot.playerId, first, 'then the unsold player returns to the draw');
  assert.deepEqual(room.s.aside, []);
});

test('towards the end, if everyone still needs a keeper, keepers are drawn immediately', () => {
  const players = [...teamPlayers(0), ...teamPlayers(1), ...teamPlayers(2)];
  const { room, ids } = startedRoom({ managers: 2, snapshot: snapshotFrom(players) });
  clearLot(room);
  const [a, b] = ids;
  for (const p of teamPlayers(0, { skip: ['GK', 'ST'] })) grant(room, a, p.id);
  for (const p of teamPlayers(1, { skip: ['GK', 'LW'] })) grant(room, b, p.id);
  // Put outfielders that both can use at the front of the draw.
  room.s.draw = ['ST-2', 'LW-2', ...room.s.draw.filter((x) => !['ST-2', 'LW-2'].includes(x))];
  room.startNextLot();
  assert.ok(canPlaySlot(room.player(room.s.lot.playerId), 'GK'), 'a keeper is drawn first');
});

test('a full 10-manager game with random bidders ends with every XI legal and money conserved', () => {
  const now = fakeClock();
  const random = seeded(7);
  const { room, ids } = startedRoom({ managers: 10, now, random: seeded(99) });
  let steps = 0;
  while (room.s.status === 'auction' && steps++ < 5000) {
    const lot = room.s.lot;
    if (lot.phase === 'bidding') {
      // Each manager acts once per round in random order.
      for (const id of [...ids].sort(() => random() - 0.5)) {
        const you = room.youView(id);
        if (room.s.lot.phase !== 'bidding') break;
        if (you.canBid && random() < 0.6) {
          const amt = Math.min(you.maxBid, room.nextBid() + (random() < 0.2 ? 3 : 0));
          room.bid(id, { lotNo: lot.no, amount: amt, opId: `${id}-${steps}` });
        } else if (you.canPass && random() < 0.5) room.pass(id, { lotNo: lot.no });
      }
      now.advance(1000);
      room.tick();
    } else {
      now.advance(room.s.settings.resultMs);
      room.tick();
    }
  }
  assert.equal(room.s.status, 'finished');
  const seen = new Set();
  let spent = 0;
  for (const id of ids) {
    const m = room.manager(id);
    assert.equal(room.count(m), 11);
    assert.ok(m.balance >= 0);
    for (const slot of SLOT_IDS) {
      const pid = m.squad[slot];
      assert.ok(canPlaySlot(room.player(pid), slot), `${pid} can play ${slot}`);
      assert.ok(!seen.has(pid), 'no player sold twice');
      seen.add(pid);
    }
    const fees = m.purchases.reduce((s, p) => s + p.price, 0);
    assert.equal(fees + m.balance, 100);
    spent += fees;
  }
  assert.equal(Object.keys(room.s.sold).length, 110);
  assert.ok(spent > 110);
});

test('a jump bid freezes bidding for 2 seconds, then reopens with at least 5 seconds left', () => {
  const { room, ids, now } = startedRoom({ managers: 3 });
  const [a, b, c] = ids;
  const lotNo = room.s.lot.no;
  // A normal +£1m bid does not freeze anything.
  assert.equal(room.bid(a, { lotNo, amount: 1 }).ok, true);
  assert.equal(room.s.lot.lockedUntil ?? null, null);
  now.advance(12_500); // 2.5s left on the clock
  // B jumps from £2m (the minimum) to £8m.
  assert.equal(room.bid(b, { lotNo, amount: 8 }).ok, true);
  assert.equal(room.s.lot.lockedUntil - now(), 2000);
  assert.equal(room.s.lot.deadline - now(), 7000, 'lock + the usual 5 seconds');
  assert.match(room.s.activity.at(-1).text, /jumped to £8m/);
  // During the freeze nobody can bid, even the exact next amount.
  now.advance(1999);
  const blocked = room.bid(c, { lotNo, amount: 9 });
  assert.equal(blocked.code, 'jump_lock');
  assert.match(blocked.error, /just jumped to £8m/);
  // Passing is still allowed during the freeze.
  assert.equal(room.pass(a, { lotNo }).ok, true);
  now.advance(1);
  assert.equal(room.bid(c, { lotNo, amount: 9 }).ok, true, 'bidding reopens after 2 seconds');
});

test('pausing during a jump-bid freeze keeps the rest of the freeze for after resume', () => {
  const { room, ids, now } = startedRoom({ managers: 3 });
  const [host, b, c] = ids;
  const lotNo = room.s.lot.no;
  room.bid(b, { lotNo, amount: 5 });
  now.advance(500);
  room.pause(host);
  now.advance(30_000);
  room.resume(host);
  assert.equal(room.s.lot.lockedUntil - now(), 1500);
  assert.equal(room.bid(c, { lotNo, amount: 6 }).code, 'jump_lock');
});

function finishedRoom(managers = 3) {
  const { room, ids, now } = startedRoom({ managers, settings: { jumpLockMs: 0 } });
  let guard = 0;
  while (room.s.status === 'auction' && guard++ < 2000) {
    const lot = room.s.lot;
    if (lot.phase === 'bidding') {
      const buyer = ids.find((id) => room.youView(id).canBid);
      if (buyer) room.bid(buyer, { lotNo: lot.no, amount: 1 });
      for (const id of ids) if (room.s.lot.phase === 'bidding' && room.youView(id).canPass) room.pass(id, { lotNo: lot.no });
    }
    now.advance(20_000);
    room.tick();
  }
  assert.equal(room.s.status, 'finished');
  return { room, ids };
}

test('voting: no voting for your own team, changeable, results hidden until everyone votes', () => {
  const { room, ids } = finishedRoom(3);
  const [a, b, c] = ids;
  assert.equal(room.vote(a, a).code, 'self_vote');
  assert.equal(room.vote(a, a).error, "You can't vote for your own team.");
  assert.equal(room.vote(a, 'nobody').ok, false);
  assert.equal(room.vote(a, b).ok, true);
  assert.equal(room.vote(a, c).ok, true, 'can change vote');
  assert.equal(room.youView(a).myVote, c);
  let view = room.publicView().voting;
  assert.equal(view.revealed, false);
  assert.equal(view.tally, undefined, 'no tally leaks before reveal');
  assert.deepEqual(view.voted, [a]);
  room.vote(b, c);
  room.vote(c, a);
  view = room.publicView().voting;
  assert.equal(view.revealed, true, 'auto-reveals once everyone has voted');
  assert.equal(view.tally[c], 2);
  assert.deepEqual(view.winners, [c]);
  assert.equal(room.vote(a, b).ok, false, 'voting closes after the reveal');
  assert.match(room.s.activity.findLast((a) => a.kind === 'votes').text, /Best XI: Team 2 \(M2\) with 2 votes/);
});

test('voting: host can reveal early; ties are shown as ties; not before full time', () => {
  const { room: live, ids: liveIds } = startedRoom({ managers: 2 });
  assert.equal(live.vote(liveIds[0], liveIds[1]).ok, false);
  const { room, ids } = finishedRoom(4);
  const [host, b, c, d] = ids;
  assert.equal(room.revealVotes(host).ok, false, 'nothing to reveal yet');
  room.vote(b, c);
  room.vote(c, b);
  assert.equal(room.revealVotes(b).ok, false, 'only the host');
  assert.equal(room.revealVotes(host).ok, true);
  const view = room.publicView().voting;
  assert.deepEqual(new Set(view.winners), new Set([b, c]));
  assert.match(room.s.activity.findLast((a) => a.kind === 'votes').text, /It's a tie/);
});
