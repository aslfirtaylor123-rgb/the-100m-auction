import test from 'node:test';
import assert from 'node:assert/strict';
import { Room } from '../src/engine/room.js';
import { formation, canPlaySlot } from '../src/shared/formation.js';
import { fakeClock, seeded, demoSnapshot } from './helpers.js';

const SETTINGS = { bidSeconds: 15, extendSeconds: 5, resultMs: 3000, jumpLockMs: 2000, maxPrice: 40, startPrices: 'rank' };

function soloRoom(opponents, { mode = 'eleven', seed = 7 } = {}) {
  const now = fakeClock();
  const created = Room.create({ code: 'SOLO1', name: 'Alfie', team: 'Alfie FC', now, random: seeded(seed), settings: SETTINGS });
  const room = created.room;
  const me = created.manager.id;
  if (mode !== 'eleven') assert.equal(room.setRules(me, { mode }).ok, true);
  for (let i = 0; i < opponents; i++) assert.equal(room.addAi(me).ok, true);
  return { room, me, now };
}

/** Run the auction like the server would: AI thinks every ~1s, the clock ticks, the human does `human`. */
function run(room, now, human = () => {}) {
  let guard = 0;
  while (room.s.status === 'auction' && guard++ < 60000) {
    human();
    if (room.aiWaiting().length) room.aiStep();
    now.advance(900);
    room.tick();
  }
}

test('the host can add AI managers in the lobby, each with its own name, a formation and ready', () => {
  const { room, me } = soloRoom(0);
  const j = room.join({ name: 'Mate', team: 'Mate FC' });
  assert.equal(room.addAi(j.manager.id).ok, false, 'host only');
  for (let i = 0; i < 8; i++) assert.equal(room.addAi(me).ok, true);
  assert.equal(room.addAi(me).ok, false, 'room full at 10');
  const ai = room.s.managers.filter((m) => m.ai);
  assert.equal(ai.length, 8);
  assert.equal(new Set(ai.map((m) => m.name)).size, 8);
  assert.ok(ai.every((m) => m.ready && formation(m.formation).mode === 'eleven'));
  assert.equal(room.authenticate(''), null);
  assert.ok(room.publicView().managers.find((m) => m.id === ai[0].id).ai);
});

test('switching a room with AI to 7-a-side gives the AI 7-a-side formations', () => {
  const { room, me } = soloRoom(4);
  room.setRules(me, { mode: 'seven' });
  for (const m of room.s.managers) assert.equal(formation(m.formation).size, 7);
});

test('a solo 11-a-side game against 5 AI finishes with legal teams, and the AI spend their money sensibly', () => {
  const { room, me, now } = soloRoom(5);
  assert.equal(room.start(me, demoSnapshot()).ok, true);
  // The human bids £1m on anything they can, otherwise lets the AI get on with it.
  run(room, now, () => {
    const y = room.youView(me);
    if (y.canBid && room.nextBid() === 1) room.bid(me, { lotNo: room.s.lot.no, amount: 1 });
  });
  assert.equal(room.s.status, 'finished', room.s.stuck || '');
  for (const m of room.s.managers) {
    assert.equal(room.count(m), 11);
    for (const slot of formation(m.formation).slots) assert.ok(canPlaySlot(room.player(m.squad[slot.id]), slot.id, m.formation));
  }
  const ai = room.s.managers.filter((m) => m.ai);
  for (const m of ai) assert.ok(m.balance <= 30, `${m.name} left ${m.balance}m unspent`);
  const top = Math.max(...ai.flatMap((m) => m.purchases.map((p) => p.price)));
  assert.ok(top >= 15, `someone paid big for a star (top price ${top})`);
  // Every AI has voted for someone else.
  for (const m of ai) assert.ok(room.s.votes[m.id] && room.s.votes[m.id] !== m.id);
  assert.equal(room.s.votesRevealed, false, 'still waiting on the human');
  assert.equal(room.vote(me, ai[0].id).ok, true);
  assert.equal(room.s.votesRevealed, true);
  assert.equal(room.startLeague(me).ok, true);
});

test('a 7-a-side game against 9 AI finishes with 7-player teams', () => {
  const { room, me, now } = soloRoom(9, { mode: 'seven', seed: 11 });
  assert.equal(room.start(me, demoSnapshot()).ok, true);
  run(room, now, () => {
    const y = room.youView(me);
    if (y.canBid && room.nextBid() === 1) room.bid(me, { lotNo: room.s.lot.no, amount: 1 });
  });
  assert.equal(room.s.status, 'finished', room.s.stuck || '');
  for (const m of room.s.managers) assert.equal(room.count(m), 7);
});

test('AI never acts while the game is paused', () => {
  const { room, me } = soloRoom(3);
  room.start(me, demoSnapshot());
  room.pause(me);
  assert.equal(room.aiWaiting().length, 0);
  assert.equal(room.aiStep().ok, false);
});
