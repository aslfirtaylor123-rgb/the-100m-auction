// Shared by the server and the browser. No Node-only imports here.
//
// Each manager picks a formation. A formation is 11 slots; every slot has a "kind"
// that says which player types may fill it (a wing-back slot takes a full-back or a
// winger on that side). The pitch is drawn with attack at the top: x and y are
// percentages, x = 0 on the left touchline, y = 0 at the opponent's goal line.

// Player types: what a player's detailed positions boil down to.
export const SLOT_TYPES = ['GK', 'RB', 'CB', 'LB', 'MID', 'RW', 'ST', 'LW'];
export const TYPE_NAME = {
  GK: 'goalkeeper', RB: 'right-back', CB: 'centre-back', LB: 'left-back',
  MID: 'midfielder', RW: 'right winger', ST: 'striker', LW: 'left winger',
};
export const TYPE_NAME_PLURAL = {
  GK: 'goalkeepers', RB: 'right-backs', CB: 'centre-backs', LB: 'left-backs',
  MID: 'midfielders', RW: 'right wingers', ST: 'strikers', LW: 'left wingers',
};

// Slot kinds: which player types a slot accepts.
export const KINDS = {
  GK: { accepts: ['GK'], name: 'goalkeeper', plural: 'goalkeepers' },
  RB: { accepts: ['RB'], name: 'right-back', plural: 'right-backs' },
  CB: { accepts: ['CB'], name: 'centre-back', plural: 'centre-backs' },
  LB: { accepts: ['LB'], name: 'left-back', plural: 'left-backs' },
  RWB: { accepts: ['RB', 'RW'], name: 'right wing-back', plural: 'right wing-backs' },
  LWB: { accepts: ['LB', 'LW'], name: 'left wing-back', plural: 'left wing-backs' },
  MID: { accepts: ['MID'], name: 'midfielder', plural: 'midfielders' },
  RW: { accepts: ['RW'], name: 'right winger', plural: 'right wingers' },
  LW: { accepts: ['LW'], name: 'left winger', plural: 'left wingers' },
  ST: { accepts: ['ST'], name: 'striker', plural: 'strikers' },
  // 7-a-side: one kind of defender who can play anywhere across the back.
  DEF: { accepts: ['RB', 'CB', 'LB'], name: 'defender', plural: 'defenders' },
};
export const KIND_IDS = Object.keys(KINDS);

const s = (id, kind, label, x, y) => ({ id, kind, type: kind, label, x, y });
const BACK4 = [
  s('GK', 'GK', 'GK', 50, 90),
  s('RB', 'RB', 'RB', 88, 69),
  s('CB1', 'CB', 'CB', 63, 73),
  s('CB2', 'CB', 'CB', 37, 73),
  s('LB', 'LB', 'LB', 12, 69),
];
const BACK3 = [
  s('GK', 'GK', 'GK', 50, 90),
  s('CB1', 'CB', 'CB', 74, 72),
  s('CB2', 'CB', 'CB', 50, 75),
  s('CB3', 'CB', 'CB', 26, 72),
];
// 7-a-side: a keeper and six outfield players.
const GK7 = s('GK', 'GK', 'GK', 50, 88);
const BACK2 = [GK7, s('DF1', 'DEF', 'DEF', 68, 67), s('DF2', 'DEF', 'DEF', 32, 67)];
const BACK3_7 = [GK7, s('DF1', 'DEF', 'DEF', 79, 64), s('DF2', 'DEF', 'DEF', 50, 68), s('DF3', 'DEF', 'DEF', 21, 64)];
const BACK5 = [
  s('GK', 'GK', 'GK', 50, 90),
  s('RWB', 'RWB', 'RWB', 89, 60),
  s('CB1', 'CB', 'CB', 72, 73),
  s('CB2', 'CB', 'CB', 50, 76),
  s('CB3', 'CB', 'CB', 28, 73),
  s('LWB', 'LWB', 'LWB', 11, 60),
];

// The order of this list is the order of the menu. 4-3-3 first: it's the default.
export const FORMATION_LIST = [
  {
    id: '4-3-3', name: '4-3-3',
    slots: [...BACK4,
      s('CM1', 'MID', 'CM', 81, 40), s('CM2', 'MID', 'CM', 50, 45), s('CM3', 'MID', 'CM', 19, 40),
      s('RW', 'RW', 'RW', 83, 13), s('ST', 'ST', 'ST', 50, 9), s('LW', 'LW', 'LW', 17, 13)],
  },
  {
    id: '4-4-2', name: '4-4-2',
    slots: [...BACK4,
      s('RM', 'RW', 'RM', 86, 40), s('CM1', 'MID', 'CM', 62, 45), s('CM2', 'MID', 'CM', 38, 45), s('LM', 'LW', 'LM', 14, 40),
      s('ST1', 'ST', 'ST', 63, 11), s('ST2', 'ST', 'ST', 37, 11)],
  },
  {
    id: '4-2-3-1', name: '4-2-3-1',
    slots: [...BACK4,
      s('DM1', 'MID', 'CDM', 63, 52), s('DM2', 'MID', 'CDM', 37, 52),
      s('RW', 'RW', 'RW', 84, 27), s('AM', 'MID', 'CAM', 50, 30), s('LW', 'LW', 'LW', 16, 27),
      s('ST', 'ST', 'ST', 50, 8)],
  },
  {
    id: '4-1-2-1-2', name: '4-4-2 diamond',
    slots: [...BACK4,
      s('DM', 'MID', 'CDM', 50, 56), s('CM1', 'MID', 'CM', 76, 43), s('CM2', 'MID', 'CM', 24, 43), s('AM', 'MID', 'CAM', 50, 30),
      s('ST1', 'ST', 'ST', 63, 10), s('ST2', 'ST', 'ST', 37, 10)],
  },
  {
    id: '4-5-1', name: '4-5-1',
    slots: [...BACK4,
      s('RM', 'RW', 'RM', 87, 33), s('CM1', 'MID', 'CM', 68, 47), s('CM2', 'MID', 'CDM', 50, 53), s('CM3', 'MID', 'CM', 32, 47), s('LM', 'LW', 'LM', 13, 33),
      s('ST', 'ST', 'ST', 50, 9)],
  },
  {
    id: '3-5-2', name: '3-5-2',
    slots: [...BACK3,
      s('RWB', 'RWB', 'RWB', 89, 44), s('CM1', 'MID', 'CM', 70, 46), s('CM2', 'MID', 'CDM', 50, 52), s('CM3', 'MID', 'CM', 30, 46), s('LWB', 'LWB', 'LWB', 11, 44),
      s('ST1', 'ST', 'ST', 63, 11), s('ST2', 'ST', 'ST', 37, 11)],
  },
  {
    id: '3-4-3', name: '3-4-3',
    slots: [...BACK3,
      s('RWB', 'RWB', 'RWB', 88, 46), s('CM1', 'MID', 'CM', 62, 49), s('CM2', 'MID', 'CM', 38, 49), s('LWB', 'LWB', 'LWB', 12, 46),
      s('RW', 'RW', 'RW', 81, 16), s('ST', 'ST', 'ST', 50, 9), s('LW', 'LW', 'LW', 19, 16)],
  },
  {
    id: '3-4-2-1', name: '3-4-2-1',
    slots: [...BACK3,
      s('RWB', 'RWB', 'RWB', 88, 47), s('CM1', 'MID', 'CM', 62, 51), s('CM2', 'MID', 'CM', 38, 51), s('LWB', 'LWB', 'LWB', 12, 47),
      s('AM1', 'MID', 'CAM', 66, 27), s('AM2', 'MID', 'CAM', 34, 27),
      s('ST', 'ST', 'ST', 50, 8)],
  },
  {
    id: '5-3-2', name: '5-3-2',
    slots: [...BACK5,
      s('CM1', 'MID', 'CM', 72, 43), s('CM2', 'MID', 'CM', 50, 47), s('CM3', 'MID', 'CM', 28, 43),
      s('ST1', 'ST', 'ST', 63, 11), s('ST2', 'ST', 'ST', 37, 11)],
  },
];
for (const f of FORMATION_LIST) f.mode = 'eleven';
FORMATION_LIST.push(
  {
    id: '7:2-3-1', name: '2-3-1', mode: 'seven',
    slots: [...BACK2, s('RM', 'RW', 'RM', 84, 40), s('CM', 'MID', 'CM', 50, 44), s('LM', 'LW', 'LM', 16, 40), s('ST', 'ST', 'ST', 50, 12)],
  },
  {
    id: '7:3-2-1', name: '3-2-1', mode: 'seven',
    slots: [...BACK3_7, s('CM1', 'MID', 'CM', 66, 40), s('CM2', 'MID', 'CM', 34, 40), s('ST', 'ST', 'ST', 50, 12)],
  },
  {
    id: '7:3-1-2', name: '3-1-2', mode: 'seven',
    slots: [...BACK3_7, s('CM', 'MID', 'CM', 50, 42), s('ST1', 'ST', 'ST', 65, 13), s('ST2', 'ST', 'ST', 35, 13)],
  },
  {
    id: '7:2-1-2-1', name: '2-1-2-1', mode: 'seven',
    slots: [...BACK2, s('DM', 'MID', 'CDM', 50, 50), s('RW', 'RW', 'RW', 83, 28), s('LW', 'LW', 'LW', 17, 28), s('ST', 'ST', 'ST', 50, 10)],
  },
  {
    id: '7:2-2-2', name: '2-2-2', mode: 'seven',
    slots: [...BACK2, s('CM1', 'MID', 'CM', 66, 42), s('CM2', 'MID', 'CM', 34, 42), s('ST1', 'ST', 'ST', 65, 13), s('ST2', 'ST', 'ST', 35, 13)],
  },
);

export const MODES = {
  eleven: { id: 'eleven', name: '11-a-side', size: 11, defaultFormation: '4-3-3' },
  seven: { id: 'seven', name: '7-a-side', size: 7, defaultFormation: '7:2-3-1' },
};
export const DEFAULT_FORMATION = '4-3-3';
export const formationsFor = (mode) => FORMATION_LIST.filter((f) => f.mode === (MODES[mode] ? mode : 'eleven'));
export const defaultFormationFor = (mode) => (MODES[mode] || MODES.eleven).defaultFormation;

function build(f) {
  const slotById = Object.fromEntries(f.slots.map((x) => [x.id, x]));
  const kindCap = {};
  for (const x of f.slots) kindCap[x.kind] = (kindCap[x.kind] || 0) + 1;
  // Fill specialist slots before flexible ones so nobody shuffles about needlessly.
  const fillOrder = [...f.slots].sort((a, b) => KINDS[a.kind].accepts.length - KINDS[b.kind].accepts.length);
  // Lines with five players need narrower cards on the pitch.
  const crowded = f.slots.some((a, i) => f.slots.some((b, j) => i !== j && Math.abs(a.y - b.y) < 12 && Math.abs(a.x - b.x) < 23));
  return { ...f, size: f.slots.length, slotIds: f.slots.map((x) => x.id), slotById, kindCap, kinds: Object.keys(kindCap), fillOrder, crowded };
}
export const FORMATIONS = Object.fromEntries(FORMATION_LIST.map((f) => [f.id, build(f)]));
export const FORMATION_IDS = FORMATION_LIST.map((f) => f.id);

/** A formation object from an id or a manager. Unknown ids fall back to 4-3-3. */
export function formation(f) {
  if (f && typeof f === 'object') {
    if (f.slotById) return f;
    return FORMATIONS[f.formation] || FORMATIONS[DEFAULT_FORMATION];
  }
  return FORMATIONS[f] || FORMATIONS[DEFAULT_FORMATION];
}
export const isFormation = (id) => Object.hasOwn(FORMATIONS, String(id));

// Kept for older callers: the default formation's slots.
export const SLOTS = FORMATIONS[DEFAULT_FORMATION].slots;
export const SLOT_IDS = FORMATIONS[DEFAULT_FORMATION].slotIds;
export const SLOT_BY_ID = FORMATIONS[DEFAULT_FORMATION].slotById;
export const SQUAD_SIZE = 11;
export const TYPE_CAP = FORMATIONS[DEFAULT_FORMATION].kindCap;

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

export function emptySquad(f) {
  return Object.fromEntries(formation(f).slotIds.map((id) => [id, null]));
}

export function playerTypes(player) {
  const out = new Set();
  for (const p of player?.positions || []) if (POS_TO_TYPE[p]) out.add(POS_TO_TYPE[p]);
  return [...out];
}

/** Can a player with these types fill a slot of this kind? */
export function typesFitKind(types, kind) {
  const acc = KINDS[kind]?.accepts || [];
  return types.some((t) => acc.includes(t));
}

export function canPlaySlot(player, slotId, f) {
  const slot = formation(f).slotById[slotId];
  return !!slot && typesFitKind(playerTypes(player), slot.kind);
}

export function squadPlayerIds(squad) {
  return Object.values(squad || {}).filter(Boolean);
}

export function squadCount(squad) {
  return squadPlayerIds(squad).length;
}

/**
 * Try to add a player to a squad, moving existing signings between their eligible
 * slots if needed (augmenting path). Returns the new squad, or null if no legal
 * arrangement exists. Prefers an empty eligible slot so nobody moves unnecessarily.
 */
export function placePlayer(squad, players, newId, f) {
  const F = formation(f);
  const next = { ...squad };
  const get = (id) => players[id];
  const newPlayer = get(newId);
  if (!newPlayer) return null;

  // 1. Direct placement into an empty eligible slot (specialist slots first).
  for (const slot of F.fillOrder) {
    if (!next[slot.id] && canPlaySlot(newPlayer, slot.id, F)) {
      next[slot.id] = newId;
      return next;
    }
  }
  // 2. Augmenting path: shuffle existing players along their eligible slots.
  const visited = new Set();
  const tryPlace = (pid) => {
    const p = get(pid);
    for (const slot of F.fillOrder) {
      if (!canPlaySlot(p, slot.id, F) || visited.has(slot.id)) continue;
      visited.add(slot.id);
      const occupant = next[slot.id];
      if (!occupant || tryPlace(occupant)) {
        next[slot.id] = pid;
        return true;
      }
    }
    return false;
  };
  return tryPlace(newId) ? next : null;
}

export function fitsSquad(squad, players, newId, f) {
  return placePlayer(squad, players, newId, f) !== null;
}

/**
 * Lay out a set of signings in a formation. Players keep a slot with the same id
 * when they can (so a CB stays CB1), then everyone else is matched in.
 * Returns the squad, or {squad:null, misfit} naming a player who can't be fitted.
 */
export function arrangeInFormation(playerIds, players, f, previous = {}) {
  const F = formation(f);
  let squad = emptySquad(F);
  const rest = [];
  for (const pid of playerIds) {
    const was = Object.keys(previous).find((k) => previous[k] === pid);
    if (was && F.slotById[was] && !squad[was] && canPlaySlot(players[pid], was, F)) squad[was] = pid;
    else rest.push(pid);
  }
  for (const pid of rest) {
    const next = placePlayer(squad, players, pid, F);
    if (!next) return { squad: null, misfit: pid };
    squad = next;
  }
  return { squad, misfit: null };
}

/** Move a signing to another slot; swap with the occupant if the occupant can play the vacated slot. */
export function moveInSquad(squad, players, playerId, targetSlot, f) {
  const F = formation(f);
  const from = F.slotIds.find((x) => squad[x] === playerId);
  if (!from) return { ok: false, error: "That player isn't in your XI." };
  if (!F.slotById[targetSlot]) return { ok: false, error: 'Unknown position.' };
  if (from === targetSlot) return { ok: true, squad };
  const p = players[playerId];
  if (!canPlaySlot(p, targetSlot, F)) {
    return { ok: false, error: `${p.name} can't play ${F.slotById[targetSlot].label}.` };
  }
  const occupantId = squad[targetSlot];
  const next = { ...squad };
  if (occupantId) {
    const occ = players[occupantId];
    if (!canPlaySlot(occ, from, F)) {
      return { ok: false, error: `${occ.name} can't swap to ${F.slotById[from].label}.` };
    }
    next[from] = occupantId;
  } else {
    next[from] = null;
  }
  next[targetSlot] = playerId;
  return { ok: true, squad: next };
}

/** The slot kinds a squad still has open in its current arrangement. */
export function openTypes(squad, f) {
  const F = formation(f);
  const out = [];
  for (const x of F.slots) if (!squad[x.id]) out.push(x.kind);
  return out;
}

export function positionsLabel(positions) {
  return (positions || []).join(' / ');
}
