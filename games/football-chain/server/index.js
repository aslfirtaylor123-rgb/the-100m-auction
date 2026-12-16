// Football Chain — HTTP + WebSocket server.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const ws = require('./ws');
const { Store } = require('./store');
const { Validator } = require('./validator');
const { Room, makeCode } = require('./game');
const { ApiFootball, FootballData } = require('./sources');

const PORT = Number(process.env.PORT) || 3000;
const VERSION = require('../package.json').version;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const PUBLIC = path.join(__dirname, '..', 'public');

const store = new Store(path.join(DATA_DIR, 'db.json'));
const validator = new Validator({
  wikidata: process.env.WIKIDATA !== 'off',
  cacheFile: path.join(DATA_DIR, 'wikidata-cache.json'),
  endpoint: process.env.WIKIDATA_ENDPOINT || undefined,
});

// Jobs that only run in a real server (not in tests). See startBackground().
const backgroundJobs = [];

// Optional extra data sources (free keys). See README.
if (process.env.FOOTBALL_DATA_TOKEN) {
  const fd = new FootballData({ token: process.env.FOOTBALL_DATA_TOKEN, validator, file: path.join(DATA_DIR, 'football-data-squads.json') });
  validator.addSource(fd);
  backgroundJobs.push(() => {
    fd.refresh().catch(() => {});
    setInterval(() => fd.refresh().catch(() => {}), 6 * 3600 * 1000).unref();
  });
}
if (process.env.API_FOOTBALL_KEY) {
  validator.addSource(new ApiFootball({ key: process.env.API_FOOTBALL_KEY, validator }));
}

const rooms = new Map();          // code -> Room
const sockets = new Map();        // userId -> Set<socket>
const memberships = new Map();    // socket -> { userId, code }
const lastReact = new Map();      // userId -> timestamp (reaction rate limit)

// ---------- broadcasting ----------
function broadcast(room) {
  const view = room.view();
  const msg = JSON.stringify({ t: 'room', room: view });
  for (const [sock, m] of memberships) if (m.code === room.code) sock.send(msg);
}

function onFinish(room) {
  const s = room.settings;
  const match = {
    id: room.matchId, code: room.code, mode: s.mode, difficulty: s.difficulty, gender: s.gender,
    endedAt: Date.now(), length: room.chain.filter((c) => !c.start).length, swaps: room.swaps || 0,
    winnerId: room.winnerId,
    chain: room.chain.map((c) => ({ type: c.type, name: c.name, byName: c.byName || null, swap: !!c.swap })),
    players: room.players.map((p) => ({ id: p.id, name: p.name, avatar: p.avatar, score: p.score, correct: p.correct, place: p.place })),
  };
  store.recordMatch(match, room.players.map((p) => ({
    id: p.id, score: p.score, answers: p.answers, correct: p.correct, bestStreak: p.bestStreak,
    won: room.players.length > 1 && p.id === room.winnerId,
  })));
  if (room.single) {
    const p = room.players[0];
    const u = p && store.data.users[p.id];
    if (u && s.mode === 'daily') store.recordDaily(room.daily.date, u, p.score, p.correct);
    if (u && s.mode === 'solo') store.recordSolo(u, p.score, p.correct);
  }
}

// Starting clubs: random, but a club isn't reused until most of the pool has
// had a turn. The memory is saved, so it survives restarts.
function pickStart(pool) {
  const recent = (store.data.recentStarts = store.data.recentStarts || []);
  const keep = Math.max(1, Math.floor(pool.length * 0.75));
  const recentInPool = recent.filter((k) => pool.some((c) => c.key === k)).slice(-keep);
  let fresh = pool.filter((c) => !recentInPool.includes(c.key));
  if (!fresh.length) fresh = pool.filter((c) => c.key !== recent[recent.length - 1]);
  if (!fresh.length) fresh = pool;
  const club = fresh[crypto.randomInt(fresh.length)];
  recent.push(club.key);
  if (recent.length > 200) recent.splice(0, recent.length - 200);
  store.save();
  return club;
}

// Your Discord invite (only real Discord invite links are used; anything else is ignored).
const DISCORD_URL = /^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]+\/?$/.test((process.env.DISCORD_URL || '').trim()) ? process.env.DISCORD_URL.trim() : '';

function createRoom(user, settings, daily, solo) {
  const code = makeCode((c) => rooms.has(c));
  const room = new Room({ code, host: user, settings, validator, onUpdate: broadcast, onFinish, daily, solo, pickStart });
  rooms.set(code, room);
  return room;
}

// ---------- daily challenge ----------
function today() { return new Date().toISOString().slice(0, 10); }
function dailyClub(date) {
  const pool = validator.startClubs('m', 'normal');
  const h = crypto.createHash('sha256').update('football-chain:' + date).digest();
  return pool[h.readUInt32BE(0) % pool.length];
}

// ---------- WebSocket protocol ----------
function leaveCurrent(sock, explicit) {
  const m = memberships.get(sock);
  if (!m || !m.code) return;
  const room = rooms.get(m.code);
  m.code = null;
  if (!room) return;
  // only remove the member if this was their last socket in the room
  const stillThere = [...memberships].some(([s, mm]) => s !== sock && mm.userId === m.userId && mm.code === room.code);
  if (!stillThere) room.removeMember(m.userId, explicit);
}

function join(sock, user, code, spectate) {
  const room = rooms.get(String(code || '').toUpperCase());
  if (!room) return sock.send({ t: 'error', code: 'no_room', message: 'Room not found. Check the code and try again.' });
  if (room.single && room.hostId !== user.id) spectate = true;
  leaveCurrent(sock, false);
  memberships.get(sock).code = room.code;
  const r = room.addPlayer(user, spectate);
  sock.send({ t: 'joined', code: room.code, role: r.role, notice: r.reason || null });
  broadcast(room);
}

const handlers = {
  hello(sock, msg) {
    const u = store.identify(msg.userId, msg.token, msg.name, msg.avatar);
    const m = memberships.get(sock);
    m.userId = u.id;
    if (!sockets.has(u.id)) sockets.set(u.id, new Set());
    sockets.get(u.id).add(sock);
    sock.send({ t: 'welcome', userId: u.id, token: u.token, profile: store.publicUser(u), serverNow: Date.now() });
  },
  profile(sock, msg, user) {
    store.identify(user.id, user.token, msg.name, msg.avatar);
    sock.send({ t: 'profile', profile: store.publicUser(user) });
    const code = memberships.get(sock).code;
    const room = code && rooms.get(code);
    if (room) {
      const p = room.player(user.id);
      if (p && room.status === 'lobby') { p.name = user.name; p.avatar = user.avatar; broadcast(room); }
    }
  },
  create(sock, msg, user) {
    const room = createRoom(user, msg.settings);
    join(sock, user, room.code, false);
  },
  join(sock, msg, user) { join(sock, user, msg.code, !!msg.spectate); },
  leave(sock) { leaveCurrent(sock, true); sock.send({ t: 'left' }); },
  settings(sock, msg, user) { const r = roomOf(sock); if (r) r.setSettings(user.id, msg.settings || {}); },
  start(sock, msg, user) {
    const r = roomOf(sock);
    if (!r) return;
    const err = r.start(user.id);
    if (err) sock.send({ t: 'error', message: err });
  },
  answer(sock, msg, user) { const r = roomOf(sock); if (r) r.answer(user.id, msg.text); },
  confirm(sock, msg, user) { const r = roomOf(sock); if (r) r.confirm(user.id, !!msg.yes); },
  pass(sock, msg, user) { const r = roomOf(sock); if (r) r.pass(user.id); },
  typing(sock, msg, user) { const r = roomOf(sock); if (r) r.typing(user.id); },
  rematch(sock, msg, user) { const r = roomOf(sock); if (r) r.rematch(user.id); },
  react(sock, msg, user) {
    const r = roomOf(sock);
    const allowed = ['⚽', '🔥', '😂', '😱', '👏', '🧤'];
    if (!r || !allowed.includes(msg.emoji)) return;
    const now = Date.now();
    if (now - (lastReact.get(user.id) || 0) < 700) return;
    lastReact.set(user.id, now);
    const out = JSON.stringify({ t: 'react', from: user.name, emoji: msg.emoji });
    for (const [s, m] of memberships) if (m.code === r.code) s.send(out);
  },
  daily(sock, msg, user) {
    const date = today();
    const room = createRoom(user, null, { date, club: dailyClub(date) });
    join(sock, user, room.code, false);
    room.start(user.id);
  },
  solo(sock, msg, user) {
    const room = createRoom(user, null, null, true);
    join(sock, user, room.code, false);
    room.start(user.id);
  },
  keepPlaying(sock, msg, user) {
    const r = roomOf(sock);
    if (!r) return;
    const err = r.continueRun(user.id);
    if (err) sock.send({ t: 'error', message: err });
  },
  ping(sock, msg) { sock.send({ t: 'pong', id: msg.id, serverNow: Date.now() }); },
};

function roomOf(sock) {
  const m = memberships.get(sock);
  return m && m.code ? rooms.get(m.code) : null;
}

// ---------- HTTP ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

function sendJSON(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}

// The page carries <base href="/">; when mounted (e.g. at /chain), the hub sets
// req.basePath so every link and the WebSocket stay inside the game.
let indexCache = null;
function sendIndex(req, res) {
  const send = (html) => {
    res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
    const origin = (process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || `http://${req.headers.host || 'localhost'}`).replace(/\/$/, '');
    res.end(html.replace('<base href="/">', `<base href="${req.basePath || ''}/">`).replaceAll('__ORIGIN__', origin));
  };
  if (indexCache) return send(indexCache);
  fs.readFile(path.join(PUBLIC, 'index.html'), 'utf8', (err, html) => {
    if (err) { res.writeHead(404); return res.end('Not found'); }
    if (process.env.NODE_ENV === 'production') indexCache = html;
    send(html);
  });
}

function handle(req, res) {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  if (p.startsWith('/api/')) {
    if (p === '/api/leaderboard') return sendJSON(res, 200, store.leaderboard(url.searchParams.get('by')));
    if (p === '/api/links') return sendJSON(res, 200, { discord: DISCORD_URL || null });
    if (p === '/api/daily') {
      const date = today();
      return sendJSON(res, 200, { date, club: dailyClub(date).name, board: store.dailyBoard(date), solo: store.soloBoard().slice(0, 10) });
    }
    const prof = p.match(/^\/api\/profile\/([a-f0-9]{16})$/);
    if (prof) {
      const u = store.data.users[prof[1]];
      if (!u) return sendJSON(res, 404, { error: 'not found' });
      return sendJSON(res, 200, { profile: store.publicUser(u), history: store.history(u.id) });
    }
    if (p === '/api/rooms') {
      // public list of live games (for spectating)
      const live = [...rooms.values()].filter((r) => !r.daily && r.status === 'playing')
        .map((r) => ({ code: r.code, mode: r.mode.label, players: r.players.length, chain: r.chain.length, spectators: r.spectators.size }))
        .slice(0, 20);
      return sendJSON(res, 200, live);
    }
    if (p === '/api/config') {
      // Set by the launcher: PUBLIC_URL = internet link (Cloudflare tunnel), LAN_URL = same-Wi-Fi link.
      return sendJSON(res, 200, { publicUrl: process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || null, lanUrl: process.env.LAN_URL || null, version: VERSION });
    }
    if (p === '/api/health') return sendJSON(res, 200, { ok: true, rooms: rooms.size, sources: ['offline', ...validator.remoteSources().map((s) => s.name)], players: validator.players.length, clubs: Object.keys(validator.clubs).length, world: validator.world ? validator.world.built : null });
    return sendJSON(res, 404, { error: 'not found' });
  }
  if (p === '/' || p === '/index.html') return sendIndex(req, res);
  const file = path.normalize(path.join(PUBLIC, p));
  if (!file.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return sendIndex(req, res); // SPA fallback (e.g. /r/CODE)
    fs.readFile(file, (err2, buf) => {
      if (err2) { res.writeHead(404); return res.end('Not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(buf);
    });
  });
}

const server = http.createServer(handle);

function onSocket(sock) {
  memberships.set(sock, { userId: null, code: null });
  sock.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg.t !== 'string' || !handlers[msg.t]) return;
    const m = memberships.get(sock);
    if (msg.t !== 'hello' && msg.t !== 'ping' && !m.userId) return sock.send({ t: 'error', message: 'Say hello first.' });
    const user = m.userId ? store.data.users[m.userId] : null;
    try { handlers[msg.t](sock, msg, user); } catch (e) { console.error('handler error', msg.t, e); }
  });
  sock.on('close', () => {
    leaveCurrent(sock, false);
    const m = memberships.get(sock);
    if (m && m.userId && sockets.has(m.userId)) sockets.get(m.userId).delete(sock);
    memberships.delete(sock);
  });
}

// Stand-alone server: WebSocket on /ws. The hub uses wsEndpoint.handleUpgrade instead.
ws.attach(server, '/ws', onSocket);
const wsEndpoint = ws.createEndpoint(onSocket);

// Clean up abandoned rooms.
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (room.isEmpty()) {
      room._emptySince = room._emptySince || now;
      if (now - room._emptySince > 120000) { room.reset(); rooms.delete(code); }
    } else room._emptySince = null;
  }
}, 30000).unref();

let started = false;
function startBackground() {
  if (started) return;
  started = true;
  for (const job of backgroundJobs) job();
}

function describe() {
  const lines = [`Offline database: ${validator.players.length} players, ${Object.keys(validator.clubs).length} clubs.`];
  if (validator.world) lines.push(`(includes the downloaded Wikidata database from ${validator.world.built.slice(0, 10)}: ${validator.world.clubs} clubs, ${validator.world.players} players)`);
  else lines.push('(no downloaded database found: put world.json.gz in games/football-chain/server/data/generated, or run the "2 - Build full database" file)');
  return lines;
}

if (require.main === module) {
  startBackground();
  server.listen(PORT, () => {
    console.log(`⚽ Football Chain v${VERSION} running on http://localhost:${PORT}`);
    console.log(`   Offline database: ${validator.players.length} players, ${Object.keys(validator.clubs).length} clubs.`);
    if (validator.world) console.log(`   (includes the downloaded Wikidata database from ${validator.world.built.slice(0, 10)}: ${validator.world.clubs} clubs, ${validator.world.players} players)`);
    else console.log('   (no downloaded database found; run "node tools/build-db.js" to add thousands more)');
    console.log(`   Answer checks: offline database -> ${validator.remoteSources().map((s) => s.name).join(' -> ') || '(no online sources)'}`);
  });
}

module.exports = { server, handle, wsEndpoint, startBackground, describe, rooms, store, validator, VERSION };
