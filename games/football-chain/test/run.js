// End-to-end tests: real server, real WebSocket clients (Node's built-in WebSocket),
// plus a mock Wikidata endpoint to exercise the live-validation path offline.
'use strict';
const assert = require('assert');
const http = require('http');
const os = require('os');
const path = require('path');
const fs = require('fs');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fc-'));
process.env.DATA_DIR = tmp;
process.env.WIKIDATA = 'off'; // the game server itself runs offline in tests
process.env.FC_WORLD = process.env.FC_WORLD || 'off'; // tests use the hand-made list unless told otherwise

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function validatorTests() {
  console.log('Validator (offline database)');
  const { Validator } = require('../server/validator');
  const v = new Validator({ wikidata: false });
  const club = (c) => v.clubEntity(v.clubs[c]);
  const g = { gender: 'm' };
  ok((await v.checkPlayer('Cristiano Ronaldo', club('MUN'), g)).ok, 'accepts Ronaldo → Man United');
  ok((await v.checkPlayer('luka modric', club('RMA'), g)).entity.name === 'Luka Modrić', 'accent-insensitive: "luka modric"');
  ok((await v.checkPlayer('Zlatan Ibrahimovich', club('MUN'), g)).ok, 'forgives a typo: "Ibrahimovich"');
  ok(!(await v.checkPlayer('Lionel Messi', club('MUN'), g)).ok, 'rejects Messi → Man United');
  ok((await v.checkPlayer('Messy', club('BAR'), g)).ok, 'one-letter typo of a real answer is forgiven ("Messy")');
  ok(!(await v.checkPlayer('Mess', club('BAR'), g)).ok, 'short fragments need an exact match ("Mess" rejected)');
  ok(!(await v.checkPlayer('Kolo Toure', club('BAR'), g)).ok, "similar name doesn't borrow another player's link (Kolo ≠ Yaya at Barça)");
  ok(!(await v.checkPlayer('Harry Potter', club('TOT'), g)).ok, 'rejects a made-up player');
  const kane = (await v.checkPlayer('Kane', club('TOT'), g)).entity;
  ok((await v.checkClub('Bayern', kane, g)).entity.name === 'Bayern Munich', 'club alias: "Bayern" → Bayern Munich');
  ok(!(await v.checkClub('Arsenal', kane, g)).ok, 'rejects Kane → Arsenal');
  ok((await v.checkClub('Spurs', (await v.checkPlayer('Modric', club('RMA'), g)).entity, g)).ok, 'nickname: "Spurs"');
  ok((await v.checkPlayer('Ronaldo', club('COR'), g)).entity.name === 'Ronaldo Nazário', 'ambiguous "Ronaldo" resolves by club (Corinthians → R9)');
  const w = { gender: 'w' };
  ok((await v.checkPlayer('Sam Kerr', v.clubEntity(v.clubs.CHEW), w)).ok, "women's: Sam Kerr → Chelsea Women");
  ok(!(await v.checkPlayer('Sam Kerr', club('CHE'), g)).ok, "men's game doesn't accept women's players");
  const hard = await v.checkPlayer('Rooney', club('MUN'), g);
  ok(hard.ok && hard.obvious, 'Rooney ↔ Man United is flagged obvious (Hard Mode)');
  const sub = await v.checkPlayer('Peter Crouch', club('POM'), g);
  ok(sub.ok && !sub.obvious, 'Crouch ↔ Portsmouth is not obvious');

  console.log('Dead-end detection (offline)');
  const totti = (await v.checkPlayer('Totti', club('ROM'), g)).entity;
  ok(await v.isDeadEnd(totti, (c) => c.local === 'ROM', g), 'one-club man (Totti) after Roma is a dead end');
  const cr = (await v.checkPlayer('Cristiano Ronaldo', club('MUN'), g)).entity;
  ok(!(await v.isDeadEnd(cr, (c) => c.local === 'MUN', g)), 'Ronaldo after Man United is not a dead end');
  ok(await v.isDeadEnd(cr, (c) => ['SCP', 'MUN', 'RMA', 'JUV', 'NAS'].includes(c.local), g), 'Ronaldo with all five clubs used is a dead end');

  console.log('Validator (Wikidata path, mock endpoint)');
  const seen = [];
  const mock = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const q = decodeURIComponent(body.replace(/^query=/, '').replace(/\+/g, ' '));
      seen.push(q);
      const json = (rows) => { res.writeHead(200, { 'Content-Type': 'application/sparql-results+json' }); res.end(JSON.stringify({ results: { bindings: rows } })); };
      const uri = (q) => ({ type: 'uri', value: 'http://www.wikidata.org/entity/' + q });
      const lit = (v) => ({ type: 'literal', value: String(v) });
      if (q.includes('ORDER BY DESC(?links) LIMIT 3')) return json([{ x: uri('Q18656'), links: lit(150) }]); // resolve Man United
      if (q.includes('ps:P54 wd:Q18656') && q.includes('"Bebe"')) {
        return json([{ p: uri('Q298564'), pLabel: lit('Bebé'), links: lit(20), apps: lit(7) }]);
      }
      if (q.includes('wd:Q298564 p:P54') && q.includes('"Besiktas"')) {
        return json([{ c: uri('Q5000'), cLabel: lit('Beşiktaş J.K.'), links: lit(80), apps: lit(10) }]);
      }
      if (q.includes('wd:Q298564 p:P54') && q.includes('"Benfica B"')) {
        return json([{ c: uri('Q5001'), cLabel: lit('S.L. Benfica B'), links: lit(10), apps: lit(10) }]);
      }
      if (q.includes('wd:Q298564 p:P54') && !q.includes('EntitySearch')) {
        return json([{ c: uri('Q18656'), cLabel: lit('Manchester United F.C.') }, { c: uri('Q5000'), cLabel: lit('Beşiktaş J.K.') }, { c: uri('Q5001'), cLabel: lit('S.L. Benfica B') }]);
      }
      if (q.includes('"Server Down"')) { res.writeHead(503); return res.end(); }
      json([]);
    });
  });
  await new Promise((r) => mock.listen(0, r));
  const wv = new Validator({ endpoint: `http://127.0.0.1:${mock.address().port}/sparql`, timeoutMs: 2000 });
  const mun = wv.clubEntity(wv.clubs.MUN);
  const bebe = await wv.checkPlayer('Bebe', mun, g);
  ok(bebe.ok && bebe.source === 'wikidata' && bebe.entity.qid === 'Q298564', 'long-tail player verified via Wikidata (Bebé → Man United)');
  ok(seen.some((q) => q.includes('wdt:P106 wd:Q937857') && q.includes('EntitySearch')), 'query requires occupation = footballer and uses entity search');
  ok(seen.some((q) => q.includes('FILTER NOT EXISTS { ?p wdt:P21 wd:Q6581072 }')), "men's game filters out women in the query");
  const bes = await wv.checkClub('Besiktas', bebe.entity, g);
  ok(bes.ok && bes.entity.name === 'Beşiktaş', 'Wikidata club result mapped onto local club (Beşiktaş)');
  ok(!(await wv.checkClub('Benfica B', bebe.entity, g)).ok, 'reserve/B teams are not accepted as clubs');
  const usedKeys = (names) => (c) => names.some((n) => clubKeyOf(c.name) === clubKeyOf(n));
  const { clubKey: clubKeyOf } = require('../server/names');
  ok(!(await wv.isDeadEnd(bebe.entity, usedKeys(['Manchester United']), g)), 'Wikidata career: Bebé after Man United still has clubs left');
  ok(await wv.isDeadEnd(bebe.entity, usedKeys(['Manchester United', 'Beşiktaş']), g), 'Wikidata career: dead end once all his senior clubs are used (B team ignored)');
  ok(!(await wv.checkPlayer('Nobody Atall', mun, g)).ok, 'unknown name rejected when Wikidata has no matching link');
  const down = await wv.checkPlayer('Server Down', mun, g);
  ok(!down.ok && down.unverifiable, 'if the database is unreachable the answer is rejected, never guessed');
  mock.close();

  console.log('API-Football source (mock endpoint)');
  const { ApiFootball, FootballData } = require('../server/sources');
  let afCalls = 0, afMode = 'ok';
  const af = http.createServer((req, res) => {
    afCalls++;
    const u = new URL(req.url, 'http://x');
    const send = (response, errors = []) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ errors, response })); };
    if (req.headers['x-apisports-key'] !== 'TESTKEY') return send([], { token: 'Error/Missing application key.' });
    if (afMode === 'limit') return send([], { requests: 'You have reached the request limit for the day' });
    if (u.pathname === '/players/profiles') {
      const q = (u.searchParams.get('search') || '').toLowerCase();
      const all = [{ player: { id: 900, name: 'João Félix', firstname: 'João Félix', lastname: 'Sequeira' } }, { player: { id: 901, name: 'Felix Nmecha', firstname: 'Felix', lastname: 'Nmecha' } },
        { player: { id: 902, name: 'P. Roberts', firstname: 'Patrick', lastname: 'Roberts' } }];
      const fold = (x) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      return send(all.filter((r) => fold(r.player.name).includes(q) || fold(r.player.lastname).includes(q)));
    }
    if (u.pathname === '/players/teams' && u.searchParams.get('player') === '900') {
      return send([
        { team: { id: 211, name: 'Benfica' }, seasons: [2018, 2019] },
        { team: { id: 530, name: 'Atletico Madrid' }, seasons: [2019, 2020, 2021, 2022] },
        { team: { id: 49, name: 'Chelsea' }, seasons: [2022, 2024] },
        { team: { id: 529, name: 'Barcelona' }, seasons: [2023] },
        { team: { id: 27, name: 'Portugal' }, seasons: [2019] },
        { team: { id: 9999, name: 'Benfica B' }, seasons: [2017] },
      ]);
    }
    if (u.pathname === '/players/teams' && u.searchParams.get('player') === '902') {
      return send([
        { team: { id: 36, name: 'Fulham' }, seasons: [2014] },
        { team: { id: 50, name: 'Manchester City' }, seasons: [2015, 2016] },
        { team: { id: 247, name: 'Celtic' }, seasons: [2016, 2017] },
        { team: { id: 746, name: 'Sunderland' }, seasons: [2022, 2023] },
        { team: { id: 10000, name: 'England U21' }, seasons: [2016] },
        { team: { id: 10001, name: 'England' }, seasons: [2017] },
      ]);
    }
    if (u.pathname === '/teams') {
      const id = u.searchParams.get('id');
      return send([{ team: { id: Number(id), name: 'x', national: ['27', '10001'].includes(id) } }]);
    }
    send([]);
  });
  await new Promise((r) => af.listen(0, r));
  const av = new Validator({ wikidata: false });
  av.addSource(new ApiFootball({ key: 'TESTKEY', validator: av, base: `http://127.0.0.1:${af.address().port}` }));
  const atm = av.clubEntity(av.clubs.ATM);
  const jf = await av.checkPlayer('Joao Felix', atm, g);
  ok(jf.ok && jf.source === 'api-football' && jf.entity.name === 'João Félix', 'player outside the offline list verified with API-Football (João Félix → Atlético)');
  ok(jf.exact, 'correct spelling needs no confirmation');
  const typo = await av.checkPlayer('Joao Felixx', atm, g);
  ok(typo.ok && !typo.exact, 'small typo ("Joao Felixx") is matched but flagged for "Did you mean…?"');
  ok(!(await av.checkPlayer('Joao Felix', av.clubEntity(av.clubs.LIV), g)).ok, 'API-Football: rejects João Félix → Liverpool');
  const che = await av.checkClub('Chelsea', jf.entity, g);
  ok(che.ok && che.entity.name === 'Chelsea', 'API-Football career list: João Félix → Chelsea (mapped to local club)');
  ok(!(await av.checkClub('Portugal', jf.entity, g)).ok, 'national teams are not accepted as clubs');
  ok(!(await av.checkClub('Benfica B', jf.entity, g)).ok, 'B teams are not accepted as clubs');
  const pr = await av.checkPlayer('Patrick Roberts', av.clubEntity(av.clubs.SUN), g);
  ok(pr.ok && pr.source === 'api-football' && pr.entity.name === 'Patrick Roberts', 'Patrick Roberts (not in the offline list) verified with API-Football');
  const usedL = (codes) => (c) => codes.includes(c.local);
  ok(await av.isDeadEnd(pr.entity, usedL(['FUL', 'MCI', 'CEL', 'SUN']), { gender: 'm', usedClubNames: ['Fulham', 'Manchester City', 'Celtic', 'Sunderland'] }), 'all his clubs used = dead end, career from API-Football with Wikidata off (national and U21 teams ignored)');
  ok(!(await av.isDeadEnd(pr.entity, usedL(['FUL', 'MCI', 'SUN']), { gender: 'm', usedClubNames: ['Fulham', 'Manchester City', 'Sunderland'] })), 'with Celtic still unused it is not a dead end');
  const jobeLocal = (await av.checkPlayer('Jobe Bellingham', av.clubEntity(av.clubs.SUN), g)).entity;
  ok(await av.isDeadEnd(jobeLocal, usedL(['BVB', 'BIR', 'SUN']), { gender: 'm' }), 'Jobe Bellingham after Dortmund, Birmingham and Sunderland = dead end');
  const before = afCalls;
  await av.checkPlayer('Joao Felix', atm, g);
  ok(afCalls === before, 'repeat lookups are served from the cache (saves the daily quota)');
  afMode = 'limit';
  const lim = await av.checkPlayer('Some Newname', av.clubEntity(av.clubs.ARS), g);
  ok(!lim.ok && lim.unverifiable, 'when the daily limit is hit, unverifiable answers are rejected, not guessed');
  af.close();

  console.log('football-data.org source (mock endpoint)');
  const fdm = http.createServer((req, res) => {
    if (req.headers['x-auth-token'] !== 'FDTOKEN') { res.writeHead(403); return res.end('{}'); }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (req.url.endsWith('/competitions/PL/teams')) {
      return res.end(JSON.stringify({ teams: [{ id: 57, name: 'Arsenal FC', shortName: 'Arsenal', tla: 'ARS', squad: [{ id: 1, name: 'Myles Lewis-Skelly' }, { id: 2, name: 'Bukayo Saka' }] }] }));
    }
    res.end(JSON.stringify({ teams: [] }));
  });
  await new Promise((r) => fdm.listen(0, r));
  const fv = new Validator({ wikidata: false });
  const fds = new FootballData({ token: 'FDTOKEN', validator: fv, base: `http://127.0.0.1:${fdm.address().port}/v4`, file: path.join(tmp, 'fd.json'), delayMs: 0 });
  fv.addSource(fds);
  await fds.refresh(true);
  ok(fds.loaded && fds.teams.length === 1, 'current squads index built from football-data.org');
  const mls = await fv.checkPlayer('Lewis-Skelly', fv.clubEntity(fv.clubs.ARS), g);
  ok(mls.ok && mls.source === 'football-data' && mls.entity.name === 'Myles Lewis-Skelly', 'current squad player verified (Lewis-Skelly → Arsenal)');
  ok(!(await fv.checkPlayer('Lewis-Skelly', fv.clubEntity(fv.clubs.CHE), g)).ok, 'not accepted for a club he is not in');
  fdm.close();
}

function client(port, name) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const c = { ws, name, room: null, msgs: [], userId: null, waiters: [] };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    c.msgs.push(m);
    if (m.t === 'welcome') c.userId = m.userId;
    if (m.t === 'room') c.room = m.room;
    c.waiters = c.waiters.filter((w) => !w(m));
  };
  c.send = (o) => ws.send(JSON.stringify(o));
  c.until = (pred, ms = 6000) => new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`${name}: timeout waiting`)), ms);
    const check = (m) => { if (pred(m, c)) { clearTimeout(t); res(m); return true; } return false; };
    if (c.room && pred({ t: 'room', room: c.room }, c)) { clearTimeout(t); return res(c.room); }
    c.waiters.push(check);
  });
  c.open = new Promise((r) => (ws.onopen = r));
  return c;
}

async function swapTest() {
  console.log('Chain swap in a match');
  const { Validator } = require('../server/validator');
  const { Room } = require('../server/game');
  const v = new Validator({ wikidata: false });
  const room = new Room({ code: 'SWAP1', host: { id: 'a' }, settings: { mode: 'classic', difficulty: 'easy', gender: 'm' }, validator: v, onUpdate() {} });
  room.addPlayer({ id: 'a', name: 'A' }); room.addPlayer({ id: 'b', name: 'B' });
  for (const p of room.players) Object.assign(p, { lives: 3 });
  room.status = 'playing';
  const roma = v.clubEntity(v.clubs.ROM);
  room.chain.push({ type: 'club', name: roma.name, key: roma.key, entity: roma, start: true });
  room.markUsed(roma);
  room.newTurn('a');
  await room.answer('a', 'Totti');
  ok(room.chain.length === 2 && room.chain[1].name === 'Francesco Totti', 'Totti accepted for Roma');
  await sleep(1700);
  const last = room.chain[room.chain.length - 1];
  ok(last.swap && last.type === 'club' && last.name !== 'AS Roma', `dead end → chain swapped to a fresh club (${last.name})`);
  ok(room.turn.playerId === 'b' && room.turn.expecting === 'player', 'next player names a player for the new club');
  ok(room.view().lastSwap && /Totti/.test(room.view().lastSwap.reason), 'players are told why the chain swapped');
  clearTimeout(room._timer);

  // Slow career lookup: the swap still happens as soon as the answer comes back.
  const slow = new Room({ code: 'SWAP2', host: { id: 'a' }, settings: { mode: 'classic', difficulty: 'easy', gender: 'm' }, validator: v, onUpdate() {} });
  slow.addPlayer({ id: 'a', name: 'A' }); slow.addPlayer({ id: 'b', name: 'B' });
  for (const p of slow.players) Object.assign(p, { lives: 3 });
  slow.status = 'playing';
  const sun = v.clubEntity(v.clubs.SUN);
  slow.chain.push({ type: 'club', name: sun.name, key: sun.key, entity: sun, start: true });
  slow.markUsed(sun);
  const realCheck = v.isDeadEnd.bind(v);
  v.isDeadEnd = async () => { await sleep(2600); return true; };
  slow.newTurn('a');
  await slow.answer('a', 'Jordan Henderson');
  await sleep(1700);
  ok(!slow.chain[slow.chain.length - 1].swap && slow.turn.playerId === 'b', 'slow check: play moves on after the usual pause');
  await sleep(1300);
  const l2 = slow.chain[slow.chain.length - 1];
  ok(l2.swap && slow.turn.playerId === 'b' && slow.turn.expecting === 'player', 'slow check: chain swaps the moment the result arrives, same player gets a fresh clock');
  clearTimeout(slow._timer);

  // Safety net: everyone fails on the same link -> swap (data missed a dead end).
  v.isDeadEnd = async () => false;
  const net = new Room({ code: 'SWAP3', host: { id: 'a' }, settings: { mode: 'classic', difficulty: 'easy', gender: 'm' }, validator: v, onUpdate() {} });
  net.addPlayer({ id: 'a', name: 'A' }); net.addPlayer({ id: 'b', name: 'B' });
  for (const p of net.players) Object.assign(p, { lives: 3 });
  net.status = 'playing';
  net.chain.push({ type: 'club', name: sun.name, key: sun.key, entity: sun, start: true });
  net.markUsed(sun);
  net.newTurn('a');
  await net.answer('a', 'Jordan Henderson');
  await sleep(1600);
  net.pass('b');
  await sleep(1600);
  ok(!net.chain[net.chain.length - 1].swap, 'one failure on a link does not swap');
  net.pass('a');
  await sleep(1600);
  const l3 = net.chain[net.chain.length - 1];
  ok(l3.swap && /Nobody could continue from Jordan Henderson/.test(l3.reason), 'when every player fails on the same link, the chain swaps');
  clearTimeout(net._timer);
  v.isDeadEnd = realCheck;
}

async function gameTests() {
  console.log('Multiplayer over WebSocket');
  const { server, validator } = require('../server/index');
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;

  const a = client(port, 'Alice'), b = client(port, 'Bob'), s = client(port, 'Spec');
  await Promise.all([a.open, b.open, s.open]);
  for (const c of [a, b, s]) c.send({ t: 'hello', name: c.name, avatar: { color: 2, kit: 9 } });
  await Promise.all([a, b, s].map((c) => c.until((m) => m.t === 'welcome')));
  ok(a.userId && b.userId && a.userId !== b.userId, 'clients get distinct identities');

  a.send({ t: 'create', settings: { mode: 'classic', difficulty: 'easy', gender: 'm', maxPlayers: 4 } });
  const r0 = await a.until((m) => m.t === 'room');
  const code = r0.room ? r0.room.code : r0.code;
  ok(/^[A-Z0-9]{5}$/.test(code), `room created with code ${code}`);
  b.send({ t: 'join', code });
  await a.until((m, c) => c.room && c.room.players.length === 2);
  ok(true, 'second player joined, host sees 2 players');
  s.send({ t: 'join', code, spectate: true });
  await a.until((m, c) => c.room && c.room.spectators.length === 1);
  ok(true, 'spectator joined');

  b.send({ t: 'settings', settings: { mode: 'survival' } });
  await sleep(100);
  ok(a.room.settings.mode === 'classic', 'non-host cannot change settings');
  a.send({ t: 'settings', settings: { mode: 'classic', difficulty: 'easy' } });

  a.send({ t: 'start' });
  await a.until((m, c) => c.room && c.room.status === 'playing', 8000);
  const r = a.room;
  ok(r.chain.length === 1 && r.chain[0].type === 'club', `kick-off with starting club ${r.chain[0].name}`);
  ok(Math.abs(r.turn.deadline - r.turn.startedAt || 0) >= 0 && r.turn.duration === 30000, 'turn has a 30s server deadline (easy)');
  await s.until((m, c) => c.room && c.room.status === 'playing');
  ok(true, 'spectator receives live state');

  const byId = { [a.userId]: a, [b.userId]: b };
  const startCode = Object.values(validator.clubs).find((c) => c.name === r.chain[0].name).code;

  // Helper: find a valid unused answer from the offline DB.
  const used = new Set([r.chain[0].name]);
  function validAnswer(room) {
    const last = room.chain[room.chain.length - 1];
    if (room.turn.expecting === 'player') {
      const c = Object.values(validator.clubs).find((x) => x.name === last.name);
      const names = c.players.map((i) => validator.players[i].name).filter((n) => !used.has(n));
      return names.find((n) => n.split(' ').pop().length >= 6 && /^[a-z ]+$/i.test(n)) || names[0];
    } else {
      const p = validator.players.find((x) => x.name === last.name);
      for (const cc of p.clubs) if (!used.has(validator.clubs[cc].name)) return validator.clubs[cc].name;
    }
    return null;
  }

  // 1. Correct answer, typed with a small mistake -> "Did you mean ...?" -> Yes
  let cur = byId[a.room.turn.playerId];
  let other = cur === a ? b : a;
  let ans = validAnswer(a.room);
  const words = ans.split(' ');
  const lw = words[words.length - 1];
  const typo = lw.length >= 6 ? [...words.slice(0, -1), lw.slice(0, 2) + lw[3] + lw[2] + lw.slice(4)].join(' ') : ans + 'x';
  cur.send({ t: 'answer', text: typo });
  await a.until((m, c) => c.room.turn && c.room.turn.suggest);
  ok(a.room.turn.suggest.name === ans && a.room.chain.length === 1, `typo "${typo}" → server asks "Did you mean ${ans}?"`);
  cur.send({ t: 'confirm', yes: true });
  await a.until((m, c) => c.room.chain.length === 2);
  ok(a.room.chain[1].name === ans && a.room.chain[1].type === 'player', `correct answer accepted: ${ans}`);
  used.add(ans);
  ok(a.room.players.find((p) => p.id === cur.userId).score >= 100, 'points awarded');
  await a.until((m, c) => c.room.turn && c.room.turn.playerId === other.userId && !c.room.turn.locked);
  ok(true, 'turn passed to the other player');

  // 2. Out-of-turn answer ignored
  cur.send({ t: 'answer', text: 'Anything' });
  await sleep(150);
  ok(a.room.chain.length === 2, 'out-of-turn answers are ignored');

  // 3. Wrong connection costs a life, same prompt goes to next player
  [cur, other] = [other, cur];
  const lastPlayer = validator.players.find((x) => x.name === a.room.chain[1].name);
  const wrongClub = Object.values(validator.clubs).find((c) => c.gender === 'm' && !lastPlayer.clubs.includes(c.code));
  cur.send({ t: 'answer', text: wrongClub.name });
  await a.until((m, c) => c.room.lastResult && !c.room.lastResult.ok);
  const loser = a.room.players.find((p) => p.id === cur.userId);
  ok(loser.lives === 2, `wrong link (${lastPlayer.name} → ${wrongClub.name}) rejected and costs a life`);
  ok(a.room.chain.length === 2, 'chain unchanged after wrong answer');
  await a.until((m, c) => c.room.turn && c.room.turn.playerId === other.userId && !c.room.turn.locked);

  // 4. Repeat of starting club is rejected
  [cur, other] = [other, cur];
  if (lastPlayer.clubs.includes(startCode)) {
    cur.send({ t: 'answer', text: r.chain[0].name });
    await a.until((m, c) => c.room.lastResult && c.room.lastResult.kind === 'repeat');
    ok(true, 'repeating a used club is rejected');
    await a.until((m, c) => c.room.turn && c.room.turn.playerId === other.userId && !c.room.turn.locked);
    [cur, other] = [other, cur];
  }

  // 5. Pass
  cur.send({ t: 'pass' });
  await a.until((m, c) => c.room.lastResult && c.room.lastResult.kind === 'pass');
  ok(true, 'pass costs the turn');

  // 6. Play wrong answers until someone is eliminated → game over
  await a.until((m, c) => c.room.status === 'finished' || (c.room.turn && !c.room.turn.locked));
  let guard = 0;
  while (a.room.status === 'playing' && guard++ < 10) {
    const p = byId[a.room.turn.playerId];
    p.send({ t: 'answer', text: 'Definitely Not A Club FC' });
    await a.until((m, c) => c.room.status === 'finished' || (c.room.lastResult && c.room.lastResult.text === 'Definitely Not A Club FC' && c.room.turn && c.room.turn.n !== undefined && c.room.turn.locked));
    await a.until((m, c) => c.room.status === 'finished' || (c.room.turn && !c.room.turn.locked));
  }
  ok(a.room.status === 'finished' && a.room.winnerId, 'game ends when only one player has lives left');
  await sleep(1200);
  const prof = await (await fetch(`http://127.0.0.1:${port}/api/profile/${a.room.winnerId}`)).json();
  ok(prof.profile.games === 1 && prof.profile.wins === 1 && prof.history.length === 1, 'stats, win and match history persisted');
  const lb = await (await fetch(`http://127.0.0.1:${port}/api/leaderboard`)).json();
  ok(lb.length === 2, 'leaderboard lists both players');

  // 7. Rematch back to lobby
  byId[a.room.hostId].send({ t: 'rematch' });
  await a.until((m, c) => c.room.status === 'lobby');
  ok(true, 'rematch returns room to the lobby');

  // 8. Timeout (blitz hard = 6s)
  a.send({ t: 'settings', settings: { mode: 'blitz', difficulty: 'hard' } });
  await a.until((m, c) => c.room.settings.mode === 'blitz' && c.room.settings.difficulty === 'hard');
  a.send({ t: 'start' });
  await a.until((m, c) => c.room.status === 'playing', 8000);
  ok(a.room.turn.duration === 6000, 'blitz/hard timer is 6s');
  await a.until((m, c) => c.room.lastResult && c.room.lastResult.kind === 'timeout', 9000);
  ok(true, 'timer expiry is enforced by the server');

  // 9. Reconnect: drop Bob's socket and rejoin with same identity
  const bobId = b.userId;
  const tok = b.msgs.find((m) => m.t === 'welcome').token;
  b.ws.close();
  await a.until((m, c) => c.room.players.find((p) => p.id === bobId && !p.connected));
  ok(true, 'disconnect is shown to others');
  const b2 = client(port, 'Bob');
  await b2.open;
  b2.send({ t: 'hello', userId: bobId, token: tok, name: 'Bob' });
  await b2.until((m) => m.t === 'welcome');
  ok(b2.userId === bobId, 'reconnect keeps identity');
  b2.send({ t: 'join', code });
  await a.until((m, c) => c.room.players.find((p) => p.id === bobId && p.connected));
  ok(b2.room && b2.room.players.find((p) => p.id === bobId), 'reconnected player resumes in the same match');

  // 10. Starting clubs don't repeat game after game
  const { rooms: allRooms, store: st } = require('../server/index');
  const pick = allRooms.get(code).pickStart;
  const poolNow = validator.startClubs('m', 'easy');
  const seen = [];
  for (let i = 0; i < 12; i++) seen.push(pick(poolNow).key);
  ok(new Set(seen).size === 12, `12 games in a row start from 12 different clubs (pool of ${poolNow.length})`);
  ok(Array.isArray(st.data.recentStarts) && st.data.recentStarts.length >= 12, 'recent starting clubs are saved, so restarts keep the variety');

  // 11. Daily
  const d = client(port, 'Dee');
  await d.open;
  d.send({ t: 'hello', name: 'Dee' });
  await d.until((m) => m.t === 'welcome');
  d.send({ t: 'daily' });
  await d.until((m, c) => c.room && c.room.daily && c.room.status === 'playing', 8000);
  const daily = await (await fetch(`http://127.0.0.1:${port}/api/daily`)).json();
  ok(d.room.chain[0].name === daily.club, `daily challenge starts from today's club (${daily.club})`);

  for (const c of [a, b2, s, d]) c.ws.close();
  server.close();
}

(async () => {
  try {
    await validatorTests();
    await swapTest();
    await gameTests();
    console.log(`\nAll ${passed} checks passed.`);
    process.exit(0);
  } catch (e) {
    console.error('\nFAILED:', e);
    process.exit(1);
  }
})();
