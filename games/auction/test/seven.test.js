import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { formation, canPlaySlot, formationsFor } from '../src/shared/formation.js';
import { fakeClock, seeded, demoSnapshot } from './helpers.js';

function lobby(n, settings = {}) {
  const now = fakeClock();
  const created = Room.create({ code: 'SEVEN', name: 'Host', team: 'Host FC', now, random: seeded(), settings: { bidSeconds: 15, extendSeconds: 5, resultMs: 3000, ...settings } });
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
  while (room.s.status === 'auction' && guard++ < 4000) {
    const lot = room.s.lot;
    if (!lot) break;
    if (lot.phase === 'bidding') {
      const next = room.nextBid();
      const buyer = ids.find((id) => lot.eligible[id]?.ok && room.maxBid(room.manager(id)) >= next);
      if (buyer) room.bid(buyer, { lotNo: lot.no, amount: next });
      for (const id of ids) if (id !== buyer && room.s.lot?.phase === 'bidding' && !room.s.lot.capped) room.pass(id, { lotNo: lot.no });
    }
    if (room.s.lot?.phase === 'result') room.advance();
  }
}

test('there are several 7-a-side formations, each a keeper and six outfield players', () => {
  const list = formationsFor('seven');
  assert.ok(list.length >= 4);
  for (const f of list) {
    const F = formation(f.id);
    assert.equal(F.size, 7);
    assert.equal(F.slots.filter((x) => x.kind === 'GK').length, 1);
  }
});

test('switching to 7-a-side speeds the room up and resets formations; switching back restores it', () => {
  const { room, ids } = lobby(2);
  room.setFormation(ids[1], '3-5-2');
  assert.equal(room.setRules(ids[1], { mode: 'seven' }).ok, false, 'host only');
  assert.equal(room.setRules(ids[0], { mode: 'seven' }).ok, true);
  const st = room.s.settings;
  assert.equal(st.mode, 'seven');
  assert.equal(st.bidSeconds, 10);
  assert.equal(st.extendSeconds, 3);
  assert.equal(st.resultMs, 2000);
  for (const id of ids) {
    assert.equal(room.manager(id).formation, '7:2-3-1');
    assert.equal(Object.keys(room.manager(id).squad).length, 7);
  }
  assert.equal(room.setFormation(ids[1], '4-4-2').ok, false, "11-a-side shapes aren't allowed");
  assert.equal(room.setFormation(ids[1], '7:3-1-2').ok, true);
  assert.equal(room.setRules(ids[0], { mode: 'eleven' }).ok, true);
  assert.equal(st.bidSeconds, 15);
  assert.equal(st.resultMs, 3000);
  assert.equal(room.manager(ids[1]).formation, '4-3-3');
  assert.equal(room.setRules(ids[0], { mode: 'five' }).ok, false);
});

test('a new manager joining a 7-a-side room gets a 7-a-side formation', () => {
  const { room, ids } = lobby(1);
  room.setRules(ids[0], { mode: 'seven' });
  const j = room.join({ name: 'Late', team: 'Late FC' });
  assert.equal(j.manager.formation, '7:2-3-1');
});

test('a full 7-a-side auction finishes with legal 7-player teams, then the league runs', () => {
  const { room, ids, now } = lobby(6);
  room.setRules(ids[0], { mode: 'seven', maxPrice: 40, startPrices: 'rank' });
  const shapes = ['7:2-3-1', '7:3-2-1', '7:3-1-2', '7:2-1-2-1', '7:2-2-2', '7:2-3-1'];
  ids.forEach((id, i) => assert.equal(room.setFormation(id, shapes[i]).ok, true));
  assert.equal(room.start(ids[0], demoSnapshot()).ok, true);
  assert.equal(room.s.lot.deadline - now(), 10_000, '10-second clock');
  playOut(room, ids);
  assert.equal(room.s.status, 'finished', room.s.stuck || '');
  for (const id of ids) {
    const m = room.manager(id);
    assert.equal(room.count(m), 7);
    for (const slot of formation(m.formation).slots) assert.ok(canPlaySlot(room.player(m.squad[slot.id]), slot.id, m.formation));
    const r = room.publicView().managers.find((x) => x.id === id).rating;
    assert.ok(r.att > 0 && r.def > 0);
  }
  assert.equal(room.startLeague(ids[0]).ok, true);
  room.skipLeague(ids[0]);
  const lg = room.publicView().league;
  assert.equal(lg.total, 10);
  assert.ok(lg.table.every((row) => row.p === 10));
});
