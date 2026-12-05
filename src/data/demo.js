// DEMO MODE ONLY. Fictional players at fictional clubs, used when there is no live
// data and no cached snapshot. Rooms using it are labelled as demo everywhere.

const FIRST = ['Alfie', 'Bram', 'Callum', 'Dario', 'Eli', 'Femi', 'Gus', 'Hal', 'Ivo', 'Jonah', 'Kian', 'Luca', 'Milo', 'Nico', 'Oren', 'Pip', 'Quin', 'Rafe', 'Seb', 'Teo', 'Umar', 'Vic', 'Wes', 'Xavi', 'Yann', 'Zac'];
const LAST = ['Ashdown', 'Brackley', 'Cotterill', 'Dunmore', 'Elsworth', 'Fairhurst', 'Gedling', 'Holloway', 'Ingleby', 'Jessop', 'Kettering', 'Lowther', 'Marlow', 'Northam', 'Ockley', 'Penrose', 'Quarrie', 'Redfern', 'Stanmore', 'Thursby', 'Upton', 'Varley', 'Whitlock', 'Yardley'];
export const DEMO_CLUBS = [
  ['ASH', 'Ashford Albion'], ['BRK', 'Brookfield Town'], ['CAS', 'Castleton United'], ['DUN', 'Dunmore Rovers'],
  ['ELM', 'Elmstead City'], ['FAL', 'Falcombe Athletic'], ['GRV', 'Greyvale'], ['HAR', 'Harrowgate Wanderers'],
  ['IRN', 'Ironbridge'], ['KES', 'Kestrel Park'],
];

// Position patterns and how many of each appear in the 300.
const PATTERNS = [
  [['GK'], 26],
  [['RB'], 18], [['RB', 'CB'], 8], [['RB', 'RW'], 4],
  [['CB'], 44], [['CB', 'DM'], 6],
  [['LB'], 18], [['LB', 'CB'], 6], [['LB', 'LW'], 4],
  [['DM', 'CM'], 24], [['CM'], 30], [['CM', 'AM'], 24], [['AM', 'RW'], 6], [['AM', 'LW'], 6],
  [['RW'], 18], [['RW', 'LW'], 6], [['RW', 'ST'], 6],
  [['ST'], 28], [['ST', 'LW'], 6],
  [['LW'], 12],
];

function rng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

export function generateDemoPlayers() {
  const r = rng(20261205);
  const out = [];
  const used = new Set();
  let i = 0;
  for (const [positions, count] of PATTERNS) {
    for (let k = 0; k < count; k++) {
      let name;
      do name = `${FIRST[Math.floor(r() * FIRST.length)]} ${LAST[Math.floor(r() * LAST.length)]}`;
      while (used.has(name));
      used.add(name);
      const [club, clubName] = DEMO_CLUBS[Math.floor(r() * DEMO_CLUBS.length)];
      i++;
      out.push({
        id: `demo${String(i).padStart(3, '0')}`,
        code: null,
        name,
        fullName: name,
        club,
        clubName,
        points: Math.floor(15 + r() * 110),
        minutes: Math.floor(300 + r() * 1000),
        positions,
        posSource: 'demo',
        needsReview: false,
        photo: null,
        demo: true,
      });
    }
  }
  out.sort((a, b) => b.points - a.points || b.minutes - a.minutes || a.id.localeCompare(b.id));
  out.forEach((p, idx) => (p.rank = idx + 1));
  return out.slice(0, 300);
}

export const DEMO_META = {
  kind: 'demo',
  isDemo: true,
  label: 'DEMO MODE: fictional players',
  ranking: 'Demo pool (not real rankings)',
  season: 'Demo',
  source: 'Built-in demo data. These players and clubs are invented.',
  refreshedAt: null,
};
