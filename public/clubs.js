// Restrained club accents keyed by short club code. Unknown clubs fall back to slate.
const COLOURS = {
  // Premier League (current and past), keyed by FPL short name
  ARS: '#db0007', AVL: '#7b1d3f', BOU: '#c8102e', BRE: '#e30613', BHA: '#0057b8', BUR: '#6c1d45',
  CHE: '#034694', COV: '#5cb3e6', CRY: '#1b458f', EVE: '#003399', FUL: '#e5e7eb', HUL: '#f5a12d',
  IPS: '#3a64a3', LEE: '#ffcd00', LEI: '#003090', LIV: '#c8102e', LUT: '#f78f1e', MCI: '#6cabdd',
  MUN: '#da291c', NEW: '#d1d5db', NFO: '#dd0000', SHU: '#ee2737', SOU: '#d71920', SUN: '#eb172b',
  TOT: '#e5e7eb', WAT: '#fbee23', WHU: '#7a263a', WOL: '#fdb913', NOR: '#00a650', MID: '#e11b22',
  BLB: '#009ee0', BOL: '#263c7e', STK: '#e03a3e', BLP: '#f68712', PNE: '#e5e7eb',
  // Spain
  RMA: '#febe10', BAR: '#a50044', ATM: '#cb3524', VAL: '#ee3524', ATH: '#ee2523', ESY: '#1e64c8', DEP: '#1b5aa6',
  SEV: '#d8051f', BET: '#00954c', RSO: '#0067b1', VIL: '#ffe667',
  // Italy
  MIL: '#fb090b', INT: '#0068a8', JUV: '#d1d5db', ROM: '#8e1f2f', LAZ: '#87d8f7', NAP: '#12a0d7', FIO: '#482e92',
  TOR: '#8a1e03', CAG: '#a6192e', SAM: '#1b5faa', PAR: '#ffd200', ATA: '#1e71b8',
  // Germany
  BAY: '#dc052d', BVB: '#fde100', BMG: '#00b04f', HSV: '#0a3f86', FCK: '#e2001a', KOL: '#ed1c24', SGE: '#e1000f',
  LEV: '#e32221', RBL: '#dd0741', VFB: '#e32219',
  // France
  PSG: '#004170', OM: '#2faee0', OL: '#1c3f94', ASM: '#e51b22', REI: '#ef3340', MHS: '#f58025', GIR: '#1b2c5a', LIL: '#e01e13',
  // Netherlands, Portugal, Scotland, Belgium, Turkey
  AJA: '#d2122e', PSV: '#ed1c24', FEY: '#e30613', BEN: '#e30613', POR: '#003893', SCP: '#008057',
  CEL: '#018749', RAN: '#1b458f', AND: '#5b2c86', GAL: '#a90432',
  // South America
  SAN: '#e5e7eb', BOT: '#9ca3af', FLA: '#c52613', COR: '#e5e7eb', VAS: '#9ca3af', PAL: '#006437', SAO: '#e4002b',
  CRU: '#1e40af', FLU: '#7a0026', INR: '#e30613', BOC: '#103f79', RIV: '#e2001a', VEL: '#1e3a8a', PEN: '#fde100', NAC: '#1e40af',
  // Central and eastern Europe
  DMO: '#1e40af', SPM: '#d7141a', DYK: '#1d4ed8', CZV: '#e30613', HON: '#e30613', MTK: '#1e3a8a', SLA: '#e30613',
  DUK: '#facc15', LEG: '#007a3d', STM: '#2563eb',
};
export const clubColour = (club) => COLOURS[club] || '#5b665f';
