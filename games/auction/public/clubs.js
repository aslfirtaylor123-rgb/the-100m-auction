// Restrained club accents keyed by FPL short name. Unknown clubs fall back to slate.
const COLOURS = {
  ARS: '#db0007', AVL: '#7b1d3f', BOU: '#c8102e', BRE: '#e30613', BHA: '#0057b8', BUR: '#6c1d45',
  CHE: '#034694', COV: '#5cb3e6', CRY: '#1b458f', EVE: '#003399', FUL: '#e5e7eb', HUL: '#f5a12d',
  IPS: '#3a64a3', LEE: '#ffcd00', LEI: '#003090', LIV: '#c8102e', LUT: '#f78f1e', MCI: '#6cabdd',
  MUN: '#da291c', NEW: '#d1d5db', NFO: '#dd0000', SHU: '#ee2737', SOU: '#d71920', SUN: '#eb172b',
  TOT: '#e5e7eb', WAT: '#fbee23', WHU: '#7a263a', WOL: '#fdb913', NOR: '#00a650', MID: '#e11b22',
  // Clubs that only appear in the all-time legends pool
  BLB: '#009ee0', BOL: '#263c7e', STK: '#e03a3e', SWA: '#cbd5e1', WBA: '#122f67',
};
export const clubColour = (club) => COLOURS[club] || '#64748b';
