// Game modes. Shared by the server and the browser. No Node-only imports here.
//
// Every mode plays the same auction (2–10 managers, £100m, 4-3-3). Only the player
// pool changes. A room's mode is chosen by the host in the lobby and locked, with its
// player snapshot, the moment the auction starts.

export const DEFAULT_MODE = 'pl-current';

export const MODES = [
  {
    id: 'pl-current',
    name: 'Premier League — Current Top 300',
    short: 'Premier League',
    kind: 'current',
    competition: 'Premier League',
    fdCode: 'PL',
    description: "This season's Premier League. The 300 players with the most FPL points so far, at the clubs they play for today.",
  },
  {
    id: 'laliga-current',
    name: 'La Liga — Current Top 300',
    short: 'La Liga',
    kind: 'current',
    competition: 'La Liga',
    apiLeague: 140,
    fdCode: 'PD',
    description: "This season's La Liga. The 300 players who have contributed most so far: league minutes weighted by match rating.",
  },
  {
    id: 'seriea-current',
    name: 'Serie A — Current Top 300',
    short: 'Serie A',
    kind: 'current',
    competition: 'Serie A',
    apiLeague: 135,
    fdCode: 'SA',
    description: "This season's Serie A. The 300 players who have contributed most so far: league minutes weighted by match rating.",
  },
  {
    id: 'ligue1-current',
    name: 'Ligue 1 — Current Top 300',
    short: 'Ligue 1',
    kind: 'current',
    competition: 'Ligue 1',
    apiLeague: 61,
    fdCode: 'FL1',
    description: "This season's Ligue 1. The 300 players who have contributed most so far: league minutes weighted by match rating.",
  },
  {
    id: 'bundesliga-current',
    name: 'Bundesliga — Current Top 300',
    short: 'Bundesliga',
    kind: 'current',
    competition: 'Bundesliga',
    apiLeague: 78,
    fdCode: 'BL1',
    description: "This season's Bundesliga. The 300 players who have contributed most so far: league minutes weighted by match rating.",
  },
  {
    id: 'world-legends',
    name: 'World Football — Top 300 Players Ever',
    short: 'World legends',
    kind: 'legends',
    description: 'The greatest players in history, from every league and every era. Pelé to Mbappé, one entry each, shown with the club they are most associated with.',
  },
  {
    id: 'pl-legends',
    name: 'Premier League — All-Time Top 300',
    short: 'Premier League legends',
    kind: 'legends',
    description: 'The best Premier League players since 1992, judged only on what they did in the Premier League. Retired greats and current stars together.',
  },
  {
    id: 'demo',
    name: 'Demo — Fictional Players',
    short: 'Demo',
    kind: 'demo',
    description: 'Invented players at invented clubs, for trying the game out. Not real players and not real rankings.',
  },
];

export const MODE_IDS = MODES.map((m) => m.id);
export const MODE_BY_ID = Object.fromEntries(MODES.map((m) => [m.id, m]));
export const modeName = (id) => MODE_BY_ID[id]?.name || MODE_BY_ID[DEFAULT_MODE].name;
export const isMode = (id) => Object.prototype.hasOwnProperty.call(MODE_BY_ID, id);
