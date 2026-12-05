// Shared by the server and the browser. No Node-only imports here.
//
// The 4-3-3:            GK
//              RB · CB · CB · LB
//                CM · CM · CM
//                RW · ST · LW

export const SLOTS = [
  { id: 'GK', type: 'GK', label: 'GK' },
  { id: 'RB', type: 'RB', label: 'RB' },
  { id: 'CB1', type: 'CB', label: 'CB' },
  { id: 'CB2', type: 'CB', label: 'CB' },
  { id: 'LB', type: 'LB', label: 'LB' },
  { id: 'CM1', type: 'MID', label: 'CM' },
  { id: 'CM2', type: 'MID', label: 'CM' },
  { id: 'CM3', type: 'MID', label: 'CM' },
  { id: 'RW', type: 'RW', label: 'RW' },
  { id: 'ST', type: 'ST', label: 'ST' },
  { id: 'LW', type: 'LW', label: 'LW' },
];
export const SLOT_IDS = SLOTS.map((s) => s.id);
export const SLOT_BY_ID = Object.fromEntries(SLOTS.map((s) => [s.id, s]));
export const SQUAD_SIZE = SLOTS.length; // 11

// Slot "types" are what the formation needs; a player's detailed positions map onto them.
export const SLOT_TYPES = ['GK', 'RB', 'CB', 'LB', 'MID', 'RW', 'ST', 'LW'];
export const TYPE_CAP = { GK: 1, RB: 1, CB: 2, LB: 1, MID: 3, RW: 1, ST: 1, LW: 1 };
export const TYPE_NAME = {
  GK: 'goalkeeper', RB: 'right-back', CB: 'centre-back', LB: 'left-back',
  MID: 'midfielder', RW: 'right winger', ST: 'striker', LW: 'left winger',
};
export const TYPE_NAME_PLURAL = {
  GK: 'goalkeepers', RB: 'right-backs', CB: 'centre-backs', LB: 'left-backs',
  MID: 'midfielders', RW: 'right wingers', ST: 'strikers', LW: 'left wingers',
};

// Detailed playing positions a player can be listed with.
export const POSITIONS = ['GK', 'RB', 'CB', 'LB', 'DM', 'CM', 'AM', 'RW', 'ST', 'LW'];
export const POSITION_NAME = {
  GK: 'Goalkeeper', RB: 'Right-back', CB: 'Centre-back', LB: 'Left-back',
  DM: 'Defensive midfielder', CM: 'Central midfielder', AM: 'Attacking midfielder',
  RW: 'Right winger', ST: 'Striker', LW: 'Left winger',
};
export const POS_TO_TYPE = {
  GK: 'GK', RB: 'RB', CB: 'CB', LB: 'LB', DM: 'MID', CM: 'MID', AM: 'MID', RW: 'RW', ST: 'ST', LW: 'LW',
};

export function emptySquad() {
  return Object.fromEntries(SLOT_IDS.map((id) => [id, null]));
}

export function playerTypes(player) {
  const out = new Set();
  for (const p of player?.positions || []) if (POS_TO_TYPE[p]) out.add(POS_TO_TYPE[p]);
  return [...out];
}

export function canPlaySlot(player, slotId) {
  const slot = SLOT_BY_ID[slotId];
  return !!slot && playerTypes(player).includes(slot.type);
}

export function squadPlayerIds(squad) {
  return SLOT_IDS.map((id) => squad[id]).filter(Boolean);
}

export function squadCount(squad) {
  return squadPlayerIds(squad).length;
}

/**
 * Try to add a player to a squad, moving existing signings between their eligible
 * slots if needed (augmenting path). Returns the new squad, or null if no legal
 * arrangement exists. Prefers an empty eligible slot so nobody moves unnecessarily.
 */
export function placePlayer(squad, players, newId) {
  const next = { ...squad };
  const get = (id) => players[id];
  const newPlayer = get(newId);
  if (!newPlayer) return null;

  // 1. Direct placement into an empty eligible slot.
  for (const slotId of SLOT_IDS) {
    if (next[slotId] === null && canPlaySlot(newPlayer, slotId)) {
      next[slotId] = newId;
      return next;
    }
  }
  // 2. Augmenting path: shuffle existing players along their eligible slots.
  const visited = new Set();
  const tryPlace = (pid) => {
    const p = get(pid);
    for (const slotId of SLOT_IDS) {
      if (!canPlaySlot(p, slotId) || visited.has(slotId)) continue;
      visited.add(slotId);
      const occupant = next[slotId];
      if (occupant === null || tryPlace(occupant)) {
        next[slotId] = pid;
        return true;
      }
    }
    return false;
  };
  return tryPlace(newId) ? next : null;
}

export function fitsSquad(squad, players, newId) {
  return placePlayer(squad, players, newId) !== null;
}

/** Move a signing to another slot; swap with the occupant if the occupant can play the vacated slot. */
export function moveInSquad(squad, players, playerId, targetSlot) {
  const from = SLOT_IDS.find((s) => squad[s] === playerId);
  if (!from) return { ok: false, error: "That player isn't in your XI." };
  if (!SLOT_BY_ID[targetSlot]) return { ok: false, error: 'Unknown position.' };
  if (from === targetSlot) return { ok: true, squad };
  const p = players[playerId];
  if (!canPlaySlot(p, targetSlot)) {
    return { ok: false, error: `${p.name} can't play ${SLOT_BY_ID[targetSlot].label}.` };
  }
  const occupantId = squad[targetSlot];
  const next = { ...squad };
  if (occupantId) {
    const occ = players[occupantId];
    if (!canPlaySlot(occ, from)) {
      return { ok: false, error: `${occ.name} can't swap to ${SLOT_BY_ID[from].label}.` };
    }
    next[from] = occupantId;
  } else {
    next[from] = null;
  }
  next[targetSlot] = playerId;
  return { ok: true, squad: next };
}

/** The slot types a squad still has open in its current arrangement. */
export function openTypes(squad) {
  const out = [];
  for (const s of SLOTS) if (!squad[s.id]) out.push(s.type);
  return out;
}

export function positionsLabel(positions) {
  return (positions || []).join(' / ');
}
