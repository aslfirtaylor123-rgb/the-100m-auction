import { Room } from '../src/engine/room.js';
import { placePlayer } from '../src/shared/formation.js';
import { generateDemoPlayers } from '../src/data/demo.js';

export function fakeClock(start = 1_000_000) {
  let t = start;
  const now = () => t;
  now.advance = (ms) => (t += ms);
  now.set = (v) => (t = v);
  return now;
}

export function seeded(seed = 42) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = s;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

let n = 0;
export function mkPlayer(name, positions, extra = {}) {
  n++;
  return { id: extra.id || `t${n}`, name, fullName: name, club: 'TST', clubName: 'Test FC', points: 100 - n, minutes: 900, positions, ...extra };
}

/** Pad a custom list with enough generic players so the pool supports `managers` teams. */
export function snapshotFrom(players) {
  return { meta: { label: 'Test pool', source: 'test', season: 'test', isDemo: true }, players };
}

export function demoSnapshot() {
  return { meta: { label: 'Demo', source: 'demo', season: 'demo', isDemo: true }, players: generateDemoPlayers() };
}

export function startedRoom({ managers = 2, snapshot = demoSnapshot(), now = fakeClock(), random = seeded(), settings = {} } = {}) {
  const created = Room.create({ code: 'TEST1', name: 'Host', team: 'Host FC', settings, now, random });
  const room = created.room;
  const ids = [created.manager.id];
  for (let i = 1; i < managers; i++) {
    const j = room.join({ name: `M${i}`, team: `Team ${i}` });
    room.setReady(j.manager.id, true);
    ids.push(j.manager.id);
  }
  const res = room.start(ids[0], snapshot);
  if (!res.ok) throw new Error(res.error);
  return { room, ids, now };
}

/** Force a particular player onto the block (test-only). */
export function forceLot(room, pid) {
  const s = room.s;
  if (s.lot && s.lot.phase === 'bidding') {
    s.draw.unshift(s.lot.playerId);
  }
  s.draw = s.draw.filter((x) => x !== pid);
  s.aside = s.aside.filter((x) => x !== pid);
  s.draw.unshift(pid);
  s.lot = null;
  room.startNextLot();
  if (s.lot.playerId !== pid) throw new Error(`Could not force ${pid}; got ${s.lot.playerId}`);
}

/** Give a manager a player directly (test setup), keeping the pool consistent. */
export function grant(room, mid, pid, price = 1) {
  const s = room.s;
  const m = room.manager(mid);
  s.draw = s.draw.filter((x) => x !== pid);
  s.aside = s.aside.filter((x) => x !== pid);
  const squad = placePlayer(m.squad, s.players, pid, m.formation);
  if (!squad) throw new Error(`grant: ${pid} doesn't fit`);
  m.squad = squad;
  m.balance -= price;
  m.purchases.push({ playerId: pid, price, lotNo: 0 });
  s.sold[pid] = { managerId: mid, price, lotNo: 0 };
}
