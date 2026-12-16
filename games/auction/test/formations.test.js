import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { checkPoolForRoomSize } from '../src/engine/feasibility.js';
import {
  FORMATION_LIST, FORMATIONS, formation, canPlaySlot, placePlayer, emptySquad, arrangeInFormation, squadPlayerIds,
} from '../src/shared/formation.js';
import { fakeClock, seeded, mkPlayer, snapshotFrom, forceLot, grant, demoSnapshot } from './helpers.js';

const byId = (list) => Object.fromEntries(list.map((p) => [p.id, p]));

function lobby(n = 2) {
  const now = fakeClock();
  const created = Room.create({ code: 'FORM1', name: 'Host', team: 'Host FC', now, random: seeded() });
  const room = created.room;
  const ids = [created.manager.id];
  for (let i = 1; i < n; i++) {
    const j = room.join({ name: `M${i}`, team: `Team ${i}` });
    room.setReady(j.manager.id, true);
    ids.push(j.manager.id);
  }
  return { room, ids };
}

function clearLot(room) {
  if (room.s.lot?.phase === 'bidding') room.s.draw.unshift(room.s.lot.playerId);
  room.s.lot = null;
}

test('every formation has the right number of slots, one keeper, unique ids and on-pitch coordinates', () => {
  for (const f of FORMATION_LIST) {
    const F = FORMATIONS[f.id];
    const size = f.mode === 'seven' ? 7 : 11;
    assert.equal(F.slots.length, size, f.id);
    assert.equal(new Set(F.slotIds).size, size, `${f.id} ids unique`);
    assert.equal(F.slots.filter((s) => s.kind === 'GK').length, 1, `${f.id} one GK`);
    for (const s of F.slots) assert.ok(s.x > 0 && s.x < 100 && s.y > 0 && s.y < 100, `${f.id} ${s.id} on the pitch`);
  }
});

test('managers start on 4-3-3 and can pick any formation in the lobby', () => {
  const { room, ids } = lobby(2);
  const [a] = ids;
  assert.equal(room.manager(a).formation, '4-3-3');
  assert.equal(room.setFormation(a, '3-5-2').ok, true);
  assert.equal(room.manager(a).formation, '3-5-2');
  assert.deepEqual(Object.keys(room.manager(a).squad).sort(), [...FORMATIONS['3-5-2'].slotIds].sort());
  assert.equal(room.publicView().managers[0].formation, '3-5-2');
  assert.equal(room.setFormation(a, '2-2-6').ok, false);
});

test('a 4-4-2 takes two strikers; a 4-3-3 only one', () => {
  const players = byId([mkPlayer('S1', ['ST'], { id: 's1' }), mkPlayer('S2', ['ST'], { id: 's2' })]);
  let sq = placePlayer(emptySquad('4-4-2'), players, 's1', '4-4-2');
  sq = placePlayer(sq, players, 's2', '4-4-2');
  assert.ok(sq);
  assert.deepEqual(squadPlayerIds(sq).sort(), ['s1', 's2']);
  const one = placePlayer(emptySquad('4-3-3'), players, 's1', '4-3-3');
  assert.equal(placePlayer(one, players, 's2', '4-3-3'), null);
});

test('wing-back slots take a full-back or a winger from that side only', () => {
  const rb = mkPlayer('RB', ['RB'], { id: 'rb' });
  const rw = mkPlayer('RW', ['RW'], { id: 'rw' });
  const lw = mkPlayer('LW', ['LW'], { id: 'lw' });
  assert.ok(canPlaySlot(rb, 'RWB', '3-5-2'));
  assert.ok(canPlaySlot(rw, 'RWB', '3-5-2'));
  assert.ok(!canPlaySlot(lw, 'RWB', '3-5-2'));
  assert.ok(canPlaySlot(lw, 'LWB', '5-3-2'));
  // A diamond has no wide slots at all.
  const diamond = formation('4-1-2-1-2');
  assert.ok(!diamond.slots.some((s) => canPlaySlot(rw, s.id, diamond)));
});

test('players keep their slot when switching formation where possible', () => {
  const list = [
    mkPlayer('Keeper', ['GK'], { id: 'gk' }), mkPlayer('Centre', ['CB'], { id: 'cb' }),
    mkPlayer('Right', ['RB'], { id: 'rb' }), mkPlayer('Wide', ['RW'], { id: 'rw' }),
  ];
  const players = byId(list);
  let sq = emptySquad('4-3-3');
  for (const p of list) sq = placePlayer(sq, players, p.id, '4-3-3');
  const { squad } = arrangeInFormation(squadPlayerIds(sq), players, '3-4-3', sq);
  assert.equal(squad.GK, 'gk');
  assert.equal(squad.CB1, 'cb');
  assert.equal(squad.RW, 'rw');
  assert.equal(squad.RWB, 'rb');
  // 3-5-2 has one right-sided slot, so a right-back and a right winger can't both fit.
  assert.equal(arrangeInFormation(squadPlayerIds(sq), players, '3-5-2', sq).squad, null);
  const bad = arrangeInFormation(['rb', 'rw', 'cb', 'gk'], players, '4-1-2-1-2', sq);
  assert.equal(bad.squad, null);
  assert.equal(bad.misfit, 'rw');
});

test('mid-auction switch: allowed when signings fit, refused when they do not', () => {
  const { room, ids } = lobby(2);
  const snap = demoSnapshot();
  room.start(ids[0], snap);
  clearLot(room);
  const [a] = ids;
  const m = room.manager(a);
  const winger = Object.values(room.s.players).find((p) => p.positions.length === 1 && p.positions[0] === 'RW');
  const striker = Object.values(room.s.players).find((p) => p.positions.length === 1 && p.positions[0] === 'ST');
  grant(room, a, winger.id);
  grant(room, a, striker.id);
  room.startNextLot();
  const refused = room.setFormation(a, '4-1-2-1-2');
  assert.equal(refused.ok, false);
  assert.match(refused.error, /don't fit a 4-4-2 diamond/);
  assert.equal(m.formation, '4-3-3');
  const ok = room.setFormation(a, '3-4-3');
  assert.equal(ok.ok, true, ok.error);
  assert.equal(m.formation, '3-4-3');
  assert.deepEqual(squadPlayerIds(m.squad).sort(), [winger.id, striker.id].sort());
  assert.ok(room.s.activity.some((x) => x.kind === 'formation'));
  // Eligibility for the player on the block was recomputed for the new shape.
  assert.equal(room.s.lot.eligible[a].ok, room.eligibilityFor(m, room.s.lot.playerId, room.poolIds()).ok);
});

test('the leading bidder cannot switch to a shape the player on the block would not fit', () => {
  const { room, ids } = lobby(2);
  room.start(ids[0], demoSnapshot());
  clearLot(room);
  const [a] = ids;
  const winger = Object.values(room.s.players).find((p) => p.positions.length === 1 && p.positions[0] === 'LW');
  forceLot(room, winger.id);
  assert.equal(room.bid(a, { lotNo: room.s.lot.no, amount: 1 }).ok, true);
  const res = room.setFormation(a, '4-1-2-1-2');
  assert.equal(res.ok, false);
  assert.equal(res.code, 'leader');
});

test('a 4-4-2 manager can buy a second striker at auction', () => {
  const { room, ids } = lobby(2);
  const [a, b] = ids;
  room.setFormation(a, '4-4-2');
  room.start(ids[0], demoSnapshot());
  clearLot(room);
  const strikers = Object.values(room.s.players).filter((p) => p.positions.length === 1 && p.positions[0] === 'ST');
  grant(room, a, strikers[0].id);
  forceLot(room, strikers[1].id);
  const lotNo = room.s.lot.no;
  assert.equal(room.s.lot.eligible[a].ok, true);
  room.bid(a, { lotNo, amount: 1 });
  room.pass(b, { lotNo });
  assert.equal(room.s.lot.result.type, 'sold');
  const sq = room.manager(a).squad;
  assert.deepEqual([sq.ST1, sq.ST2].sort(), [strikers[0].id, strikers[1].id].sort());
});

test('pool check counts what each chosen formation needs', () => {
  // Three keepers, plenty of centre-backs, but only four strikers.
  const list = [];
  let i = 0;
  const add = (pos, n) => { for (let k = 0; k < n; k++) list.push(mkPlayer(`${pos}${k}`, [pos], { id: `p${i++}` })); };
  add('GK', 3); add('RB', 3); add('LB', 3); add('CB', 9); add('CM', 12); add('RW', 3); add('LW', 3); add('ST', 4);
  const players = byId(list);
  const ids = list.map((p) => p.id);
  assert.equal(checkPoolForRoomSize(players, ids, ['4-3-3', '4-3-3', '4-3-3']).ok, true);
  const res = checkPoolForRoomSize(players, ids, ['4-4-2', '4-4-2', '4-4-2']);
  assert.equal(res.ok, false);
  const st = res.shortages.find((s) => s.type === 'ST');
  assert.equal(st.needed, 6);
  assert.equal(st.eligible, 4);
  assert.equal(st.label, 'strikers');
});

test('a full auction with mixed formations finishes with every XI legal', () => {
  const { room, ids } = lobby(4);
  const shapes = ['4-4-2', '3-5-2', '4-2-3-1', '5-3-2'];
  ids.forEach((id, i) => room.setFormation(id, shapes[i]));
  assert.equal(room.start(ids[0], demoSnapshot()).ok, true);
  let guard = 0;
  while (room.s.status === 'auction' && guard++ < 2000) {
    const lot = room.s.lot;
    if (!lot) break;
    if (lot.phase === 'bidding') {
      const buyer = ids.find((id) => lot.eligible[id]?.ok && room.maxBid(room.manager(id)) >= 1);
      if (buyer) room.bid(buyer, { lotNo: lot.no, amount: 1 });
      for (const id of ids) if (id !== buyer) room.pass(id, { lotNo: lot.no });
    }
    if (room.s.lot?.phase === 'result') room.advance();
  }
  assert.equal(room.s.status, 'finished', room.s.stuck || 'should finish');
  ids.forEach((id, i) => {
    const m = room.manager(id);
    assert.equal(m.formation, shapes[i]);
    for (const slot of formation(m.formation).slots) {
      const pid = m.squad[slot.id];
      assert.ok(pid, `${shapes[i]} ${slot.id} filled`);
      assert.ok(canPlaySlot(room.player(pid), slot.id, m.formation), `${pid} legal at ${slot.id}`);
    }
  });
});
