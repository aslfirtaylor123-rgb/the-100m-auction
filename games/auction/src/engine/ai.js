// Computer managers ("AI"). They live inside a room like anyone else, but the server
// makes their decisions: how much a player is worth to them, when to bid, jump,
// match at the cap or pass.

import { formationsFor } from '../shared/formation.js';

export const AI_SEATS = [
  ['Robo Rob', 'Rob United'],
  ['Auto Ali', 'Athletic Ali'],
  ['Bot Bev', 'Bev Rovers'],
  ['Chip Charlie', 'Charlie City'],
  ['Data Dee', 'Dee Wanderers'],
  ['Echo Ed', 'Ed Albion'],
  ['Fizz Fran', 'Fran Town'],
  ['Gizmo Gus', 'Gus Villa'],
  ['Hal Harriet', 'Harriet Hotspur'],
  ['Turbo Tez', 'Tez Rangers'],
];

/** A random formation for this mode. */
export function aiFormation(mode, random) {
  const list = formationsFor(mode || 'eleven');
  return list[Math.floor(random() * list.length)].id;
}

/**
 * What this player is worth to this AI right now, in £m.
 * Better players (by FPL rank) are worth much more; an AI with lots of money per
 * empty slot pays more; each AI has its own appetite, plus a little per-player mood.
 */
export function aiValue(room, m, pid) {
  const s = room.s;
  const budget = s.settings.budget || 100;
  const size = room.emptySlots(m) + room.count(m);
  const perSlot = budget / size;
  const idx = s.ranking.indexOf(pid);
  const q = idx < 0 ? 0 : 1 - idx / Math.max(1, s.ranking.length);
  const top = perSlot * 4.5;
  let v = 1 + (top - 1) * Math.pow(q, 3);
  const empty = room.emptySlots(m);
  const richness = m.balance / Math.max(1, empty) / perSlot;
  v *= Math.min(1.8, Math.max(0.4, Math.pow(richness, 0.7)));
  // Late on with cash to spare, don't sit on it: decent players become worth a good chunk of it.
  v = Math.max(v, (m.balance / Math.max(1, empty)) * (0.25 + 0.6 * q));
  v *= m.aiStyle || 1;
  const lot = s.lot;
  if (lot && lot.playerId === pid) {
    lot.aiMood ||= {};
    if (lot.aiMood[m.id] === undefined) lot.aiMood[m.id] = 0.85 + room.random() * 0.3;
    v *= lot.aiMood[m.id];
  }
  return Math.max(1, Math.round(v));
}

/** What this AI does next on the live lot: {type:'bid', amount} | {type:'match'} | {type:'pass'} | null. */
export function aiDecision(room, m) {
  const you = room.youView(m.id);
  if (!you || !(you.canBid || you.canMatch || you.canPass)) return null;
  const lot = room.s.lot;
  const value = aiValue(room, m, lot.playerId);
  const cap = room.s.settings.maxPrice;
  if (you.canMatch) return value >= cap * 0.95 ? { type: 'match' } : { type: 'pass' };
  if (you.canBid) {
    const next = room.nextBid();
    if (value >= next) {
      let amount = next;
      // Now and then jump straight up when the player's worth a lot more than the price.
      if (value - next >= 6 && room.random() < 0.35) amount = next + Math.floor((value - next) * (0.2 + room.random() * 0.3));
      amount = Math.min(amount, you.maxBid);
      if (cap) amount = Math.min(amount, cap);
      return { type: 'bid', amount: Math.max(next, amount) };
    }
  }
  return you.canPass ? { type: 'pass' } : null;
}
