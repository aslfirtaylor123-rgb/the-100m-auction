import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { fakeClock, seeded, demoSnapshot, forceLot, grant } from './helpers.js';
import { canPlaySlot } from '../src/shared/formation.js';

function lobby(n, settings = {}) {
  const now = fakeClock();
  const created = Room.create({ code: 'RULES', name: 'Host', team: 'Host FC', now, random: seeded(), settings });
  const room = created.room;
  const ids = [created.manager.id];
  for (let i = 1; i < n; i++) {
    const j = room.join({ name: `M${i}`, team: `Team ${i}` });
    room.setReady(j.manager.id, true);
    ids.push(j.manager.id);
  }
  return { room, ids, now };
}
const clear = (room) => { if (room.s.lot?.phase === 'bidding') room.s.draw.unshift(room.s.lot.playerId); room.s.lot = null; };

test('host sets the rules in the lobby only', () => {
  const { room, ids } = lobby(2);
  assert.equal(room.setRules(ids[1], { maxPrice: 30 }).ok, false);
  assert.equal(room.setRules(ids[0], { maxPrice: 30, startPrices: 'rank' }).ok, true);
  assert.equal(room.s.settings.maxPrice, 30);
  assert.equal(room.setRules(ids[0], { maxPrice: null }).ok, true);
  assert.equal(room.s.settings.maxPrice, null);
  assert.equal(room.setRules(ids[0], { maxPrice: 5 }).ok, false);
  assert.equal(room.setRules(ids[0], { startPrices: 'random' }).ok, false);
  room.start(ids[0], demoSnapshot());
  assert.equal(room.setRules(ids[0], { maxPrice: 50 }).ok, false);
});

test('the price cap limits every bid, jump bids included', () => {
  const { room, ids } = lobby(2, { maxPrice: 40 });
  room.start(ids[0], demoSnapshot());
  const m = room.manager(ids[0]);
  assert.equal(room.maxBid(m), 40);
  const lot = room.s.lot;
  const res = room.bid(ids[0], { lotNo: lot.no, amount: 60 });
  assert.equal(res.ok, false);
  assert.match(res.error, /£40m is the most/);
  assert.equal(room.bid(ids[0], { lotNo: lot.no, amount: 40 }).ok, true);
});

test('starting prices by rank: top players open higher, and bids below the opening are refused', () => {
  const { room, ids } = lobby(2, { startPrices: 'rank', maxPrice: 40 });
  room.start(ids[0], demoSnapshot());
  clear(room);
  const top = room.s.ranking[0];
  assert.ok(room.openingPrice(top) > 1);
  const rest = room.s.ranking.slice(150);
  assert.ok(rest.every((pid) => room.openingPrice(pid) === 1));
  forceLot(room, top);
  const lot = room.s.lot;
  const open = lot.opening;
  assert.equal(room.publicView().lot.nextBid, open);
  const low = room.bid(ids[0], { lotNo: lot.no, amount: 1 });
  assert.equal(low.ok, false);
  assert.match(low.error, /opens at/);
  assert.equal(room.bid(ids[0], { lotNo: lot.no, amount: open }).ok, true);
  assert.equal(room.publicView().lot.nextBid, open + 1);
});

test('an unsold player comes back at half his starting price', () => {
  const { room, ids, now } = lobby(2, { startPrices: 'rank' });
  room.start(ids[0], demoSnapshot());
  clear(room);
  const top = room.s.ranking[0];
  const before = room.openingPrice(top);
  forceLot(room, top);
  for (const id of ids) room.pass(id, { lotNo: room.s.lot.no });
  assert.equal(room.s.lot.result.type, 'unsold');
  const after = room.openingPrice(top);
  assert.equal(after, Math.floor(before / 2) > 1 ? Math.floor(before / 2) : 1);
});

test('with a cap and starting prices, a full auction still finishes with legal XIs', () => {
  for (const shape of [{ maxPrice: 40, startPrices: 'rank' }, { maxPrice: 20, startPrices: 'rank' }, { maxPrice: null, startPrices: 'rank' }]) {
    const { room, ids } = lobby(6, shape);
    assert.equal(room.start(ids[0], demoSnapshot()).ok, true);
    let guard = 0;
    while (room.s.status === 'auction' && guard++ < 5000) {
      const lot = room.s.lot;
      if (!lot) break;
      if (lot.phase === 'bidding') {
        const next = room.nextBid();
        // Big spenders: bid the max they can on the opening lot.
        const buyer = ids.find((id) => lot.eligible[id]?.ok && room.maxBid(room.manager(id)) >= next);
        if (buyer) room.bid(buyer, { lotNo: lot.no, amount: Math.max(next, Math.min(room.maxBid(room.manager(buyer)), next + 5)) });
        for (const id of ids) if (id !== buyer && room.s.lot?.phase === 'bidding') room.pass(id, { lotNo: lot.no });
      }
      if (room.s.lot?.phase === 'result') room.advance();
    }
    assert.equal(room.s.status, 'finished', `${JSON.stringify(shape)}: ${room.s.stuck || ''}`);
    for (const m of room.s.managers) {
      assert.ok(m.balance >= 0);
      if (shape.maxPrice) for (const p of m.purchases) assert.ok(p.price <= shape.maxPrice);
      for (const [slot, pid] of Object.entries(m.squad)) assert.ok(pid && canPlaySlot(room.player(pid), slot, m.formation));
    }
  }
});

test('team ratings appear once the auction starts and climb as you sign players', () => {
  const { room, ids } = lobby(2);
  assert.equal(room.publicView().managers[0].rating, null);
  room.start(ids[0], demoSnapshot());
  clear(room);
  const r0 = room.publicView().managers[0].rating;
  assert.deepEqual([r0.att, r0.def], [0, 0]);
  grant(room, ids[0], room.s.ranking[0]);
  const r1 = room.publicView().managers[0].rating;
  assert.ok(r1.att + r1.def > 0);
  assert.ok(r1.att <= 99 && r1.def <= 99);
});

function cappedLot(n, cap = 40) {
  const { room, ids, now } = lobby(n, { maxPrice: cap, matchMs: 6000 });
  room.start(ids[0], demoSnapshot());
  clear(room);
  const pid = room.s.ranking[0];
  forceLot(room, pid);
  return { room, ids, now, pid, lot: room.s.lot };
}

test('hitting the cap opens a match window instead of winning straight away', () => {
  const { room, ids, lot } = cappedLot(3);
  assert.equal(room.bid(ids[0], { lotNo: lot.no, amount: 40 }).ok, true);
  assert.equal(room.s.lot.phase, 'bidding', 'others can still match');
  assert.ok(room.s.lot.capped);
  const y = room.youView(ids[1]);
  assert.equal(y.canMatch, true);
  assert.equal(y.canBid, false);
  assert.match(y.reason, /Match it/);
  assert.equal(room.youView(ids[0]).matched, true);
  // A bid above the cap is impossible; a bid at the cap counts as a match.
  assert.equal(room.bid(ids[1], { lotNo: lot.no, amount: 41 }).ok, false);
  assert.equal(room.bid(ids[1], { lotNo: lot.no, amount: 40 }).ok, true);
  assert.deepEqual(room.s.lot.capped.matchers, [ids[0], ids[1]]);
});

test('nobody matches: the first to hit the cap wins', () => {
  const { room, ids, lot, pid } = cappedLot(3);
  room.bid(ids[0], { lotNo: lot.no, amount: 40 });
  room.pass(ids[1], { lotNo: lot.no });
  room.pass(ids[2], { lotNo: lot.no });
  assert.equal(room.s.lot.phase, 'result');
  assert.equal(room.s.sold[pid].managerId, ids[0]);
  assert.equal(room.s.lot.result.draw, undefined);
});

test('several matchers: one wins at random, pays the cap, and the draw is shown', () => {
  const winners = new Set();
  for (let seed = 1; seed <= 30; seed++) {
    const now = fakeClock();
    const created = Room.create({ code: 'DRAWS', name: 'H', team: 'H FC', now, random: seeded(seed), settings: { maxPrice: 40 } });
    const room = created.room;
    const ids = [created.manager.id];
    for (let i = 1; i < 3; i++) { const j = room.join({ name: `M${i}`, team: `T${i}` }); room.setReady(j.manager.id, true); ids.push(j.manager.id); }
    room.start(ids[0], demoSnapshot());
    clear(room);
    const pid = room.s.ranking[0];
    forceLot(room, pid);
    const no = room.s.lot.no;
    room.bid(ids[0], { lotNo: no, amount: 40 });
    room.match(ids[1], { lotNo: no });
    assert.equal(room.s.lot.phase, 'bidding');
    room.match(ids[2], { lotNo: no }); // last possible matcher: the draw happens now
    assert.equal(room.s.lot.phase, 'result');
    const d = room.s.lot.result.draw;
    assert.deepEqual(d.entrants, ids);
    assert.equal(room.s.sold[pid].managerId, d.winnerId);
    assert.equal(room.s.sold[pid].price, 40);
    assert.equal(room.manager(d.winnerId).balance, 60);
    for (const id of ids) if (id !== d.winnerId) assert.equal(room.manager(id).balance, 100);
    winners.add(d.winnerId === ids[0] ? 'first' : 'other');
  }
  assert.ok(winners.has('first') && winners.has('other'), 'the first to hit the cap does not always win');
});

test('the match window closes on time and the draw runs', () => {
  const { room, ids, lot, now, pid } = cappedLot(3);
  room.bid(ids[0], { lotNo: lot.no, amount: 40 });
  room.match(ids[1], { lotNo: lot.no });
  now.advance(5000);
  assert.equal(room.tick(), false);
  now.advance(1500);
  assert.equal(room.tick(), true);
  assert.equal(room.s.lot.phase, 'result');
  assert.ok([ids[0], ids[1]].includes(room.s.sold[pid].managerId));
});

test('someone who cannot afford the cap cannot match, and does not hold up the draw', () => {
  const { room, ids, lot } = cappedLot(2);
  room.manager(ids[1]).balance = 30;
  room.bid(ids[0], { lotNo: lot.no, amount: 40 });
  assert.equal(room.s.lot.phase, 'result', 'nobody else could match');
});
