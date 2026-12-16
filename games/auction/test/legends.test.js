import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { generateLegends, LEGENDS_META } from '../src/data/legends.js';
import { FORMATIONS, formation, canPlaySlot, playerTypes } from '../src/shared/formation.js';
import { checkPoolForRoomSize } from '../src/engine/feasibility.js';
import { fakeClock, seeded } from './helpers.js';

const SETTINGS = { bidSeconds: 15, extendSeconds: 5, resultMs: 3000, jumpLockMs: 2000, maxPrice: 40, startPrices: 'rank' };
const legendsSnapshot = () => ({ meta: { ...LEGENDS_META }, players: generateLegends() });

test('the legends pool has 300 different players, each with positions and a rating', () => {
  const list = generateLegends();
  assert.equal(list.length, 300);
  assert.equal(new Set(list.map((p) => p.id)).size, 300);
  assert.equal(new Set(list.map((p) => p.name)).size, 300);
  for (const p of list) {
    assert.ok(playerTypes(p).length, `${p.name} has a playable position`);
    assert.ok(p.rating >= 78 && p.rating <= 97, `${p.name} rating`);
    assert.ok(p.clubName && p.clubName !== p.club, `${p.name} has a club name`);
  }
});

test('10 managers can all field a full team in every formation, 11-a-side and 7-a-side', () => {
  const list = generateLegends();
  const players = Object.fromEntries(list.map((p) => [p.id, p]));
  const ids = list.map((p) => p.id);
  for (const id of Object.keys(FORMATIONS)) {
    const res = checkPoolForRoomSize(players, ids, Array(10).fill(id));
    assert.equal(res.ok, true, `${id}: ${JSON.stringify(res.shortages)}`);
  }
});

for (const mode of ['eleven', 'seven']) {
  test(`a 10-manager legends auction (${mode === 'eleven' ? '11' : '7'}-a-side) finishes with every team complete and legal`, () => {
    const now = fakeClock();
    const created = Room.create({ code: 'LEGND', name: 'Alfie', team: 'Alfie FC', now, random: seeded(11), settings: SETTINGS });
    const { room } = created;
    const me = created.manager.id;
    assert.equal(room.setRules(me, { pool: 'legends' }).ok, true);
    assert.equal(room.s.settings.pool, 'legends');
    assert.equal(room.setRules(me, { pool: 'nonsense' }).ok, false);
    if (mode === 'seven') assert.equal(room.setRules(me, { mode: 'seven' }).ok, true);
    for (let i = 0; i < 9; i++) assert.equal(room.addAi(me).ok, true);
    assert.equal(room.start(me, legendsSnapshot()).ok, true);
    assert.equal(room.s.dataMeta.isLegends, true);
    let guard = 0;
    while (room.s.status === 'auction' && guard++ < 80000) {
      const y = room.youView(me);
      if (y.canBid && room.nextBid() <= 3) room.bid(me, { lotNo: room.s.lot.no, amount: room.nextBid() });
      if (room.aiWaiting().length) room.aiStep();
      now.advance(900);
      room.tick();
    }
    assert.equal(room.s.status, 'finished', room.s.stuck || '');
    const size = mode === 'eleven' ? 11 : 7;
    for (const m of room.s.managers) {
      assert.equal(room.count(m), size, `${m.team} has ${size}`);
      const f = formation(m.formation);
      for (const [slot, pid] of Object.entries(m.squad)) {
        assert.ok(pid, `${m.team} ${slot} filled`);
        assert.ok(canPlaySlot(room.player(pid), slot, f), `${room.player(pid).name} can play ${slot}`);
      }
    }
  });
}
