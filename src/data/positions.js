// Detailed playing positions. FPL only says GKP/DEF/MID/FWD, which can't tell a
// left-back from a centre-back, so positions are resolved in layers:
//   1. host overrides (admin page / CSV import)        -> source "override"
//   2. a detailed provider (football-data.org, if key) -> source "provider"
//   3. the bundled seed mapping (data/positions-seed.csv) -> source "seed"
//   4. a provisional guess from FPL's broad category    -> source "fpl-broad", flagged for review

import fs from 'node:fs';
import { POSITIONS } from '../shared/formation.js';
import { parseCsv } from './csv.js';

const ALIASES = {
  GK: 'GK', GKP: 'GK', G: 'GK', GOALKEEPER: 'GK', KEEPER: 'GK',
  RB: 'RB', RWB: 'RB', 'RIGHT-BACK': 'RB', 'RIGHT BACK': 'RB', 'RIGHTBACK': 'RB', 'RIGHT WING-BACK': 'RB',
  CB: 'CB', 'CENTRE-BACK': 'CB', 'CENTER-BACK': 'CB', 'CENTRE BACK': 'CB', 'CENTER BACK': 'CB', 'CENTRAL DEFENDER': 'CB',
  LB: 'LB', LWB: 'LB', 'LEFT-BACK': 'LB', 'LEFT BACK': 'LB', 'LEFTBACK': 'LB', 'LEFT WING-BACK': 'LB',
  DM: 'DM', CDM: 'DM', 'DEFENSIVE MIDFIELD': 'DM', 'DEFENSIVE MIDFIELDER': 'DM',
  CM: 'CM', 'CENTRAL MIDFIELD': 'CM', 'CENTRAL MIDFIELDER': 'CM', 'CENTRE MIDFIELD': 'CM',
  AM: 'AM', CAM: 'AM', 'ATTACKING MIDFIELD': 'AM', 'ATTACKING MIDFIELDER': 'AM',
  RW: 'RW', RM: 'RW', 'RIGHT WINGER': 'RW', 'RIGHT WING': 'RW', 'RIGHT MIDFIELD': 'RW', 'RIGHT MIDFIELDER': 'RW',
  LW: 'LW', LM: 'LW', 'LEFT WINGER': 'LW', 'LEFT WING': 'LW', 'LEFT MIDFIELD': 'LW', 'LEFT MIDFIELDER': 'LW',
  ST: 'ST', CF: 'ST', FW: 'ST', STRIKER: 'ST', 'CENTRE-FORWARD': 'ST', 'CENTER-FORWARD': 'ST', 'CENTRE FORWARD': 'ST', 'SECOND STRIKER': 'ST',
};

/** Parse "RW|ST", "RW/ST", "RW; ST" or "Right Winger" into position codes. */
export function parsePositionList(input) {
  const raw = String(input || '').trim();
  if (!raw) return { positions: [], unknown: [] };
  const whole = ALIASES[raw.toUpperCase()];
  if (whole) return { positions: [whole], unknown: [] };
  const parts = raw.split(/[|/;,]+/).map((x) => x.trim()).filter(Boolean);
  const positions = [];
  const unknown = [];
  for (const p of parts) {
    const code = ALIASES[p.toUpperCase()];
    if (code) {
      if (!positions.includes(code)) positions.push(code);
    } else unknown.push(p);
  }
  return { positions: sortPositions(positions), unknown };
}

export function sortPositions(list) {
  return [...new Set(list)].filter((p) => POSITIONS.includes(p)).sort((a, b) => POSITIONS.indexOf(a) - POSITIONS.indexOf(b));
}

/** Map a provider's detailed position text; broad categories return null (not detailed enough). */
export function mapProviderPosition(text) {
  if (!text) return null;
  const code = ALIASES[String(text).trim().toUpperCase()];
  return code || null;
}

const BROAD = { 1: ['GK'], 2: ['CB'], 3: ['CM'], 4: ['ST'] };

export function loadSeed(file) {
  const map = new Map();
  if (!file || !fs.existsSync(file)) return map;
  const { records } = parseCsv(fs.readFileSync(file, 'utf8'));
  for (const r of records) {
    const code = String(r.fpl_code || '').trim();
    const { positions } = parsePositionList(r.positions);
    if (code && positions.length) map.set(code, positions);
  }
  return map;
}

/**
 * @param {object} p player with code, elementType
 * @param {{override?:string[], provider?:string, seed?:string[]}} layers
 */
export function resolvePositions(p, { override, provider, seed, csv } = {}) {
  if (override?.length) return { positions: sortPositions(override), posSource: 'override', needsReview: false, note: '' };
  if (csv?.length) return { positions: sortPositions(csv), posSource: 'csv', needsReview: false, note: '' };
  const prov = provider ? mapProviderPosition(provider) : null;
  if (prov && seed?.length) {
    if (seed.includes(prov)) return { positions: sortPositions(seed), posSource: 'seed+provider', needsReview: false, note: '' };
    return {
      positions: [prov],
      posSource: 'provider',
      needsReview: true,
      note: `Provider says ${provider}; seed mapping says ${seed.join('/')}. Check which is right.`,
    };
  }
  if (prov) return { positions: [prov], posSource: 'provider', needsReview: false, note: 'Single primary position from provider. Add others if he plays them.' };
  if (seed?.length) {
    if (p.elementType === 1 && !seed.includes('GK')) {
      return { positions: sortPositions(seed), posSource: 'seed', needsReview: true, note: 'FPL lists him as a goalkeeper.' };
    }
    return { positions: sortPositions(seed), posSource: 'seed', needsReview: false, note: '' };
  }
  const broad = BROAD[p.elementType];
  if (p.elementType === 1) return { positions: ['GK'], posSource: 'fpl-broad', needsReview: false, note: 'Goalkeeper per FPL.' };
  if (broad) {
    const label = { 2: 'Defender', 3: 'Midfielder', 4: 'Forward' }[p.elementType];
    return {
      positions: broad,
      posSource: 'fpl-broad',
      needsReview: true,
      note: `No detailed mapping. FPL only says "${label}", so ${broad[0]} is a provisional guess.${provider ? ` Provider says "${provider}".` : ''}`,
    };
  }
  return { positions: [], posSource: 'missing', needsReview: true, note: 'No position data at all.' };
}
