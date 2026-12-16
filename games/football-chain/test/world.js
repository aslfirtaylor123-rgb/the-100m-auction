// Tests the big-database pipeline end to end, offline:
//   a fake Wikipedia + Wikidata (about 3,000 clubs, 60,000 players)
//   -> tools/build-db.js downloads from it and writes world.json.gz
//   -> the game loads that file, merged with the hand-made list, and checks answers.
// Run with: node test/world.js
'use strict';
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { execFile } = require('child_process');

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg); }

// ---------- a fake world ----------
let seed = 7;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const FIRST = ['Lucas', 'Mateo', 'Kenji', 'Ahmed', 'Jonas', 'Rafael', 'Diego', 'Luka', 'Oscar', 'Theo', 'Hugo', 'Yusuf', 'Ivan', 'Pablo', 'Marco', 'Sami', 'Kofi', 'Hiro', 'Leon', 'Tomás', 'Andrés', 'Nikolai', 'Emil', 'Felipe', 'Joon', 'Bruno', 'Caio', 'Dario', 'Ezra', 'Farid'];
const SYL = ['ka', 'ro', 'mi', 'ten', 'bal', 'dor', 'vik', 'san', 'lu', 'mar', 'ez', 'ov', 'ski', 'ga', 'nu', 'rel', 'tos', 'ber', 'qui', 'lan', 'zo', 'fe', 'hal', 'mok', 'tir'];
const surname = () => {
  let s = '';
  for (let k = 0, n = 2 + Math.floor(rnd() * 2); k < n; k++) s += SYL[Math.floor(rnd() * SYL.length)];
  return s[0].toUpperCase() + s.slice(1);
};

const leagueTitles = new Map(); // title -> qid
const clubsByLeague = new Map(); // league qid -> [club]
const clubs = []; // { qid, label, links, country }
const REAL = {
  PL: [['Q18656', 'Manchester United F.C.', 190], ['Q50602', 'Manchester City F.C.', 150], ['Q5794', 'Everton F.C.', 90], ['Q9617', 'Arsenal F.C.', 170]],
  EFL: [['Q19571', 'Derby County F.C.', 60]],
  BL: [['Q41420', 'Borussia Dortmund', 120]],
  NOR: [['Q207728', 'Molde FK', 45]],
  MLS: [['Q19511', 'D.C. United', 55]],
  SAU: [['Q193441', 'Al-Hilal SFC', 70]],
  URU: [['Q1813434', 'Liverpool F.C. (Montevideo)', 25]],
};
const realFor = { 'Premier League': 'PL', 'EFL Championship': 'EFL', Bundesliga: 'BL', Eliteserien: 'NOR', 'Major League Soccer': 'MLS', 'Saudi Pro League': 'SAU', 'Uruguayan Primera División': 'URU' };

function buildFakeWorld(leagues) {
  let q = 9000000;
  for (const [region, country, names] of leagues) {
    const title = [].concat(names)[0];
    if (leagueTitles.has(title)) continue;
    const lq = 'Q' + q++;
    leagueTitles.set(title, lq);
    const list = [];
    for (const [cq, label, links] of REAL[realFor[title]] || []) list.push({ qid: cq, label, links, country });
    while (list.length < 34) list.push({ qid: 'Q' + q++, label: `${surname()} ${['FC', 'United', 'City', 'Athletic', 'SC'][Math.floor(rnd() * 5)]}`, links: Math.floor(rnd() * rnd() * 80), country });
    list.push({ qid: 'Q' + q++, label: `${list[3].label} B`, links: 2, country }); // a B team: must be skipped
    clubsByLeague.set(lq, list);
    clubs.push(...list);
  }
  // 60,000 players with 1-6 clubs each.
  const players = [];
  for (let i = 0; i < 60000; i++) {
    const n = 1 + Math.floor(rnd() * 6);
    const cs = new Set();
    while (cs.size < n) cs.add(clubs[Math.floor(rnd() * clubs.length)].qid);
    const links = Math.floor(Math.pow(rnd(), 4) * 120);
    players.push({ qid: 'Q' + (20000000 + i), label: `${FIRST[Math.floor(rnd() * FIRST.length)]} ${surname()}`, links, birth: 1940 + Math.floor(rnd() * 66), spells: [...cs].map((c) => ({ c, start: 1990 + Math.floor(rnd() * 30), apps: Math.floor(rnd() * 200) })) });
  }
  players.push({ qid: 'Q1394', label: 'Erling Haaland', links: 120, birth: 2000, spells: [{ c: 'Q207728', start: 2017, end: 2018, apps: 39 }, { c: 'Q41420', start: 2020, end: 2022, apps: 67 }, { c: 'Q50602', start: 2022, apps: 100 }] });
  players.push({ qid: 'Q4500', label: 'Wayne Rooney', links: 110, birth: 1985, spells: [{ c: 'Q5794', start: 2002, end: 2004, apps: 67 }, { c: 'Q18656', start: 2004, end: 2017, apps: 393 }, { c: 'Q5794', start: 2017, end: 2018, apps: 31 }, { c: 'Q19511', start: 2018, end: 2019, apps: 48 }, { c: 'Q19571', start: 2020, end: 2021, apps: 30 }] });
  players.push({ qid: 'Q99', label: 'Sarah Example', links: 30, birth: 1995, female: true, spells: [{ c: 'Q9617', start: 2015, apps: 10 }] });
  players.push({ qid: 'Q98', label: 'Old Timer', links: 3, birth: 1931, spells: [{ c: 'Q9617', start: 1950, apps: 10 }] });
  return players;
}

function startFake(players) {
  const byClub = new Map();
  for (const p of players) for (const s of p.spells) {
    if (!byClub.has(s.c)) byClub.set(s.c, []);
    byClub.get(s.c).push([p, s]);
  }
  const aliasOf = { Q18656: ['Man Utd'], Q193441: ['Al Hilal', 'Al-Hilal'], Q50602: ['Man City'], Q1394: ['Erling Braut Haaland'] };
  const lit = (v) => ({ type: 'literal', value: String(v) });
  const uri = (q) => ({ type: 'uri', value: 'http://www.wikidata.org/entity/' + q });
  let count = 0;
  const server = http.createServer((req, res) => {
    count++;
    const send = (obj) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.method === 'GET') {
      const u = new URL(req.url, 'http://x');
      const titles = u.searchParams.get('titles').split('|');
      return send({ query: { pages: titles.map((t) => (leagueTitles.has(t) ? { title: t, pageprops: { wikibase_item: leagueTitles.get(t) } } : { title: t, missing: true })) } });
    }
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const q = decodeURIComponent(body.replace(/^query=/, '').replace(/\+/g, ' '));
      let m;
      if ((m = /wdt:P118 wd:(Q\d+)/.exec(q))) {
        return send({ results: { bindings: (clubsByLeague.get(m[1]) || []).map((c) => ({ club: uri(c.qid), clubLabel: lit(c.label), links: lit(c.links), countryLabel: lit(c.country) })) } });
      }
      if ((m = /ps:P54 wd:(Q\d+)/.exec(q))) {
        const rows = [];
        for (const [p, s] of byClub.get(m[1]) || []) {
          const r = { p: uri(p.qid), pLabel: lit(p.label), links: lit(p.links), birth: lit(`${p.birth}-05-01T00:00:00Z`), female: lit(p.female ? 'true' : 'false'), start: lit(`${s.start}-07-01T00:00:00Z`), apps: lit(s.apps) };
          if (s.end) r.end = lit(`${s.end}-06-30T00:00:00Z`);
          if (p.qid === 'Q1394') { r.pLabel = lit('アーリング・ハーランド'); r.en = lit('Erling Haaland'); }
          rows.push(r);
        }
        return send({ results: { bindings: rows } });
      }
      if (q.includes('skos:altLabel')) {
        const qids = [...q.matchAll(/wd:(Q\d+)/g)].map((x) => x[1]);
        const rows = [];
        for (const x of qids) for (const a of aliasOf[x] || []) rows.push({ x: uri(x), alt: lit(a) });
        return send({ results: { bindings: rows } });
      }
      send({ results: { bindings: [] } });
    });
  });
  return new Promise((r) => server.listen(0, () => r({ server, port: server.address().port, count: () => count })));
}

async function main() {
  // Read the league list out of the real script so the fake world matches it.
  const src = fs.readFileSync(path.join(__dirname, '..', 'tools', 'build-db.js'), 'utf8');
  const LEAGUES = eval(src.slice(src.indexOf('const LEAGUES = [') + 'const LEAGUES = '.length, src.indexOf('];', src.indexOf('const LEAGUES = [')) + 1));
  const players = buildFakeWorld(LEAGUES);
  const fake = await startFake(players);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fcw-'));
  const out = path.join(tmp, 'world.json.gz');

  console.log('Download script (against a fake Wikidata)');
  const env = { ...process.env, WD_SPARQL: `http://127.0.0.1:${fake.port}/sparql`, WP_API: `http://127.0.0.1:${fake.port}/w/api.php`, WD_CACHE: path.join(tmp, 'cache'), WD_CONCURRENCY: '4' };
  const run = () => new Promise((resolve, reject) => execFile(process.execPath, [path.join(__dirname, '..', 'tools', 'build-db.js'), '--out', out], { env, maxBuffer: 1 << 24 }, (e, stdout, stderr) => (e ? reject(new Error(stderr || e.message)) : resolve(stdout))));
  const t0 = Date.now();
  const log1 = await run();
  const firstMs = Date.now() - t0;
  ok(fs.existsSync(out), `wrote the database in ${(firstMs / 1000).toFixed(1)}s (${(fs.statSync(out).size / 1048576).toFixed(1)} MB)`);
  const before = fake.count();
  const log2 = await run();
  ok(fake.count() === before, 're-running reuses everything already downloaded (no new requests)');
  ok(/Done in/.test(log2), 'second run finishes');

  const { loadWorld } = require('../server/data/world');
  const world = loadWorld(out);
  ok(world.leagues.length === LEAGUES.length, `all ${LEAGUES.length} leagues found`);
  ok(world.clubs.length > 2500 && !world.clubs.some((c) => / B$/.test(c[1])), `${world.clubs.length} clubs, B teams skipped`);
  ok(!world.players.some((p) => p[1] === 'Sarah Example'), "women's players aren't put in men's clubs");
  ok(!world.players.some((p) => p[1] === 'Old Timer'), 'players born before 1950 are left out unless famous');
  const haa = world.players.find((p) => p[1] === 'Erling Haaland');
  ok(haa && haa[5].length === 3 && haa[2].includes('Erling Braut Haaland'), 'Haaland has 3 clubs and his full-name alias');
  const roo = world.players.find((p) => p[1] === 'Wayne Rooney');
  const mu = world.clubs.findIndex((c) => c[0] === 'Q18656');
  ok(roo[5].find((s) => s[0] === mu)[1] === 393, 'Rooney: 393 Man United apps');
  const ev = world.clubs.findIndex((c) => c[0] === 'Q5794');
  ok(roo[5].find((s) => s[0] === ev)[1] === 98, 'two Everton spells are combined (67 + 31 apps)');

  console.log('Game with the big database loaded');
  const { Validator } = require('../server/validator');
  const tl = Date.now();
  const v = new Validator({ wikidata: false, world });
  const loadMs = Date.now() - tl;
  ok(v.players.length > 45000, `loaded ${v.players.length} players and ${Object.keys(v.clubs).length} clubs in ${loadMs}ms`);
  const g = { gender: 'm' };
  const club = (code) => v.clubEntity(v.clubs[code]);
  ok(v.clubs.MUN.links === 190 && !v.clubs.Q18656, 'Manchester United F.C. is matched to the existing Man United (not added twice)');
  ok(v.clubs.Q19511 && v.clubs.Q19511.name === 'D.C. United', 'D.C. United is added as a new club');
  const rooney = await v.checkPlayer('Rooney', club('Q19511'), g);
  ok(rooney.ok && rooney.entity.local < v.curatedCount, 'Rooney → D.C. United accepted, and he is the same Rooney as before (careers merged)');
  ok((await v.checkClub('DC United', rooney.entity, g)).ok, 'Rooney → "DC United" accepted as a club answer');
  ok((await v.checkPlayer('Wayne Rooney', club('MUN'), g)).obvious, 'Rooney ↔ Man United is still obvious for Hard Mode');
  const molde = Object.values(v.clubs).find((c) => c.keys.includes('molde'));
  const haaland = await v.checkPlayer('Haaland', v.clubEntity(molde), g);
  ok(haaland.ok && haaland.entity.name === 'Erling Haaland', 'surname only: "Haaland" → Molde accepted');
  ok((await v.checkPlayer('Erling Braut Haaland', v.clubEntity(molde), g)).ok, 'Wikidata alias: "Erling Braut Haaland"');
  ok((await v.checkClub('Dortmund', haaland.entity, g)).ok, 'Haaland → Dortmund accepted');
  ok(!(await v.checkClub('Arsenal', haaland.entity, g)).ok, 'Haaland → Arsenal rejected');
  const byQid = (q) => v.clubs[q] || Object.values(v.clubs).find((c) => v.cache.get('qid:club:' + c.code) === q);
  const hilal = byQid('Q193441');
  ok(hilal && hilal.keys.includes('al hilal'), 'club nicknames from Wikidata ("Al Hilal")');
  const liv = byQid('Q1813434');
  ok(liv && liv.keys.includes('liverpool montevideo') && v.clubs.LIV.name === 'Liverpool', 'Liverpool (Montevideo) stays separate from Liverpool');

  // Random generated players: accepted at their clubs, rejected elsewhere.
  const sample = v.players.filter((p) => p.world).filter((_, i) => i % 997 === 0).slice(0, 50);
  let good = 0, bad = 0;
  for (const p of sample) {
    if ((await v.checkPlayer(p.name, club(p.clubs[0]), g)).ok) good++;
    const other = Object.keys(v.clubs).find((c) => v.clubs[c].gender === 'm' && !p.clubs.includes(c) && !v.clubs[c].players.some((i) => v.players[i].name === p.name));
    if ((await v.checkPlayer(p.name, club(other), g)).ok) bad++;
  }
  ok(good === sample.length && bad === 0, `${good}/${sample.length} downloaded players accepted at their club, none at a club they didn't play for`);

  // Speed: answers are checked against the club's own players first.
  let t = Date.now();
  for (const p of sample) await v.checkPlayer(p.name, club(p.clubs[0]), g);
  const hitMs = (Date.now() - t) / sample.length;
  t = Date.now();
  for (let i = 0; i < 20; i++) await v.checkPlayer('Zzyzx Nobody', club('MUN'), g);
  const missMs = (Date.now() - t) / 20;
  ok(hitMs < 20 && missMs < 400, `answer checks are quick: ${hitMs.toFixed(1)}ms for a right answer, ${missMs.toFixed(0)}ms for a wrong one`);

  const easy = v.startClubs('m', 'easy'), normal = v.startClubs('m', 'normal'), hard = v.startClubs('m', 'hard');
  ok(easy.length < normal.length && normal.length === hard.length && easy.some((c) => c.local === 'MUN'), `starting clubs: ${easy.length} easy, ${normal.length} normal and hard`);
  ok(![...easy, ...normal, ...hard].some((c) => v.clubs[c.local].world), 'chains only start from well-known clubs, even with the big database loaded');
  ok((await v.checkPlayer('Sam Kerr', v.clubEntity(v.clubs.CHEW), { gender: 'w' })).ok, "women's game still works");

  fake.server.close();
  console.log(`\nAll ${passed} checks passed.`);
}

main().catch((e) => {
  console.error('FAILED:', e);
  process.exit(1);
});
