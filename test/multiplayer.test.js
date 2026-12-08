// End-to-end: a real HTTP + Socket.IO server, separate clients with their own sessions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { io as ioc } from 'socket.io-client';
import { createAppServer } from '../src/server.js';
import { SLOT_IDS, canPlaySlot } from '../src/shared/formation.js';

const boot = JSON.parse(fs.readFileSync(new URL('./fixtures-fpl.json', import.meta.url), 'utf8'));
const fetchImpl = async () => ({ ok: true, status: 200, json: async () => boot });
const quiet = { info() {}, warn() {}, error: console.error };

async function startServer(extra = {}) {
  const srv = createAppServer({ skipEnvFile: true, dbPath: ':memory:', fetchImpl, bidSeconds: 2, resultMs: 20, log: quiet, adminPassword: 'pw', hostPasscode: '', socketRatePerSec: 1000, jumpLockMs: 0, leagueKickoffMs: 50, leagueMatchdayMs: 100, ...extra });
  await srv.data.refresh();
  await new Promise((r) => srv.server.listen(0, '127.0.0.1', r));
  srv.url = `http://127.0.0.1:${srv.server.address().port}`;
  return srv;
}

async function post(url, body) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
}

function connect(url, code, token) {
  const s = ioc(url, { auth: { code, token }, transports: ['websocket'], forceNew: true, reconnection: false });
  const c = { s, room: null, you: null, cat: null, errors: [] };
  s.on('room', (r) => (c.room = r));
  s.on('lot', (d) => {
    if (!c.room) return;
    c.room.lot = d.lot;
    c.room.activity.push(...d.activity);
  });
  s.on('you', (y) => (c.you = y));
  s.on('catalogue', (cat) => (c.cat = cat));
  s.on('connect_error', (e) => c.errors.push(e.message));
  c.emit = (ev, p = {}) => new Promise((res) => s.emit(ev, p, res));
  c.ready = new Promise((res, rej) => {
    s.once('connect', () => res());
    s.once('connect_error', (e) => rej(e));
  });
  return c;
}

async function waitFor(fn, ms = 5000, label = 'condition') {
  const start = Date.now();
  while (Date.now() - start < ms) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function setupRoom(srv, n) {
  const host = await post(`${srv.url}/api/rooms`, { name: 'Host', team: 'Host Hotspurs' });
  assert.equal(host.status, 201);
  const code = host.body.code;
  const seats = [{ name: 'Host', ...host.body }];
  for (let i = 1; i < n; i++) {
    const j = await post(`${srv.url}/api/rooms/${code}/join`, { name: `Mate${i}`, team: `Mate ${i} FC` });
    assert.equal(j.status, 201, JSON.stringify(j.body));
    seats.push({ name: `Mate${i}`, ...j.body });
  }
  const clients = seats.map((seat) => Object.assign(connect(srv.url, code, seat.token), { seat }));
  await Promise.all(clients.map((c) => c.ready));
  await waitFor(() => clients.every((c) => c.room && c.you), 3000, 'initial state');
  for (const c of clients.slice(1)) assert.equal((await c.emit('ready', { ready: true })).ok, true);
  return { code, clients };
}

test('10 managers in separate sessions play a full game to the final teams', { timeout: 120_000 }, async () => {
  const srv = await startServer();
  try {
    const { code, clients } = await setupRoom(srv, 10);
    const started = await clients[0].emit('start');
    assert.equal(started.ok, true, started.error);
    await waitFor(() => clients.every((c) => c.room.status === 'auction' && c.cat?.players.length === 300), 3000, 'start');

    // The room is now locked to new managers.
    const late = await post(`${srv.url}/api/rooms/${code}/join`, { name: 'Late', team: 'Late FC' });
    assert.equal(late.status, 400);
    assert.match(late.body.error, /locked/);

    // Bots: each acts once per (lot, price) state they see.
    let rnd = 12345;
    const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const acted = new Map();
    const loop = setInterval(() => {
      for (const c of clients) {
        const y = c.you;
        const lot = c.room?.lot;
        if (!y || !lot || lot.phase !== 'bidding' || y.lotNo !== lot.no) continue;
        const key = `${lot.no}:${lot.price}`;
        if (acted.get(c.seat.managerId) === key) continue;
        if (y.canBid && rand() < 0.45) {
          acted.set(c.seat.managerId, key);
          const amount = Math.min(y.maxBid, lot.price + 1 + (rand() < 0.15 ? 2 : 0));
          c.emit('bid', { lotNo: lot.no, amount, opId: `${c.seat.managerId}-${key}` });
        } else if (y.canPass) {
          acted.set(c.seat.managerId, key);
          c.emit('pass', { lotNo: lot.no, opId: `p-${c.seat.managerId}-${key}` });
        }
      }
    }, 3);
    await waitFor(() => clients.every((c) => c.room?.status === 'finished'), 100_000, 'game to finish');
    clearInterval(loop);

    const final = clients[3].room;
    assert.equal(final.managers.length, 10);
    const seen = new Set();
    const cat = Object.fromEntries(clients[3].cat.players.map((p) => [p.id, p]));
    for (const m of final.managers) {
      assert.equal(m.count, 11, `${m.name} has 11`);
      for (const slot of SLOT_IDS) {
        const pid = m.squad[slot];
        assert.ok(canPlaySlot(cat[pid], slot), `${cat[pid].name} legal at ${slot}`);
        assert.ok(!seen.has(pid));
        seen.add(pid);
      }
      const spent = m.purchases.reduce((s, p) => s + p.price, 0);
      assert.equal(spent + m.balance, 100);
    }
    const sales = srv.db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT player_id) AS d FROM sales WHERE room_code = ?').get(code);
    assert.equal(sales.n, 110);
    assert.equal(sales.d, 110);

    // Vote, then the mini league plays out live: 18 matchdays, 90 games, same for everyone.
    assert.equal(final.league.started, false);
    assert.equal(final.league.total, 18);
    for (let i = 0; i < clients.length; i++) {
      const res = await clients[i].emit('vote', { managerId: clients[(i + 1) % clients.length].seat.managerId });
      assert.equal(res.ok, true, res.error);
    }
    await waitFor(() => clients.every((c) => c.room.league?.started), 2000, 'league kick-off');
    assert.equal((await clients[4].emit('skipLeague')).ok, false, 'only the host can skip');
    await waitFor(() => clients.every((c) => c.room.league.revealed >= 2), 3000, 'matchdays revealed on the timer');
    assert.equal((await clients[0].emit('skipLeague')).ok, true);
    await waitFor(() => clients.every((c) => c.room.league.done), 2000, 'league finished');
    const L = clients[7].room.league;
    assert.equal(L.results.length, 90);
    assert.equal(L.table.length, 10);
    assert.ok(L.table.every((t) => t.p === 18));
    assert.equal(JSON.stringify(clients[2].room.league.table), JSON.stringify(L.table));
    for (const c of clients) c.s.close();
  } finally {
    await srv.close();
  }
});

test('simultaneous bids, stale taps, retries, pause and reconnect', { timeout: 30_000 }, async () => {
  const srv = await startServer({ bidSeconds: 15 });
  try {
    const { code, clients } = await setupRoom(srv, 3);
    const [host, a, b] = clients;
    await host.emit('start');
    await waitFor(() => clients.every((c) => c.room?.lot?.phase === 'bidding' && c.you?.lotNo), 3000, 'first lot');
    const lotNo = host.room.lot.no;

    // Get to £7m, then two mates tap "Bid £8m" at the same moment.
    assert.equal((await host.emit('bid', { lotNo, amount: 7, opId: 'h7' })).ok, true);
    const [ra, rb] = await Promise.all([a.emit('bid', { lotNo, amount: 8, opId: 'a8' }), b.emit('bid', { lotNo, amount: 8, opId: 'b8' })]);
    const oks = [ra, rb].filter((r) => r.ok);
    const fails = [ra, rb].filter((r) => !r.ok);
    assert.equal(oks.length, 1, 'exactly one £8m bid accepted');
    assert.equal(fails[0].code, 'outbid');
    assert.match(fails[0].error, /has already bid £8m\. Next bid is £9m\./);
    await waitFor(() => clients.every((c) => c.room.lot.price === 8), 2000, 'price shown to all');
    const winner = ra.ok ? a : b;
    const loser = ra.ok ? b : a;
    assert.equal(loser.you.canBid, true);

    // Retrying the winning tap is recognised and does nothing.
    const retry = await winner.emit('bid', { lotNo, amount: 8, opId: ra.ok ? 'a8' : 'b8' });
    assert.equal(retry.duplicate, true);
    assert.equal(host.room.lot.bidCount, 2);

    // Pause freezes time for everyone.
    assert.equal((await a.emit('pause')).ok, false, 'only host can pause');
    assert.equal((await host.emit('pause')).ok, true);
    await waitFor(() => clients.every((c) => c.room.paused && c.room.lot.remainingMs > 0), 2000, 'paused');
    const frozen = loser.room.lot.remainingMs;
    assert.equal((await loser.emit('bid', { lotNo, amount: 9, opId: 'l9' })).code, 'paused');

    // The leader drops off; the standing bid survives. Reconnect from the "same browser" (same token).
    winner.s.close();
    await waitFor(() => !host.room.online || host.room.online.length === 3 || true, 100);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(srv.rooms.get(code).s.lot.leaderId, winner.seat.managerId);
    const again = connect(srv.url, code, winner.seat.token);
    await again.ready;
    await waitFor(() => again.room && again.you, 2000, 'restored state');
    assert.equal(again.you.isLeader, true);
    assert.equal(again.room.lot.price, 8);
    assert.equal(again.room.paused, true);
    assert.equal(again.room.lot.remainingMs, frozen);

    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await host.emit('resume')).ok, true);
    await waitFor(() => !host.room.paused && host.room.lot.deadline, 2000, 'resumed');
    const left = host.room.lot.deadline - Date.now();
    assert.ok(Math.abs(left - frozen) < 400, `resumed with ~${frozen}ms, got ${left}`);

    // A bad token is refused.
    const bad = connect(srv.url, code, 'not-a-token');
    await assert.rejects(bad.ready);
    for (const c of [host, a, b, again]) c.s.close();
  } finally {
    await srv.close();
  }
});

test('rooms survive a server restart (persistent state)', { timeout: 30_000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'auction-'));
  const dbPath = path.join(dir, 'test.db');
  const srv = await startServer({ dbPath, bidSeconds: 15 });
  const { code, clients } = await setupRoom(srv, 2);
  await clients[0].emit('start');
  await waitFor(() => clients[0].room?.lot?.phase === 'bidding', 2000, 'lot');
  const lotNo = clients[0].room.lot.no;
  await clients[1].emit('bid', { lotNo, amount: 5, opId: 'x' });
  await waitFor(() => clients[0].room.lot.price === 5, 2000, 'bid');
  const seat = clients[1].seat;
  for (const c of clients) c.s.close();
  await srv.close();

  const srv2 = await startServer({ dbPath, bidSeconds: 15 });
  try {
    const c = connect(srv2.url, code, seat.token);
    await c.ready;
    await waitFor(() => c.room && c.you, 2000, 'state after restart');
    assert.equal(c.room.lot.no, lotNo);
    assert.equal(c.room.lot.price, 5);
    assert.equal(c.you.isLeader, true);
    c.s.close();
  } finally {
    await srv2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a manager who was not ready when the host started is told they are not in the game', { timeout: 20_000 }, async () => {
  const srv = await startServer();
  try {
    const host = await post(`${srv.url}/api/rooms`, { name: 'Host', team: 'H' });
    const code = host.body.code;
    const ready = await post(`${srv.url}/api/rooms/${code}/join`, { name: 'Ready', team: 'R' });
    const slow = await post(`${srv.url}/api/rooms/${code}/join`, { name: 'Nathan', team: 'N' });
    const [h, r, n] = [host.body, ready.body, slow.body].map((seat) => Object.assign(connect(srv.url, code, seat.token), { seat }));
    await Promise.all([h.ready, r.ready, n.ready]);
    await waitFor(() => h.room && r.room && n.room, 2000, 'lobby state');
    await r.emit('ready', { ready: true });
    let told = null;
    n.s.on('auth_error', (d) => (told = d));
    assert.equal((await h.emit('start')).ok, true);
    await waitFor(() => told, 2000, 'left-out notice');
    assert.equal(told.title, "You're not in this game");
    assert.match(told.error, /before you tapped I'm ready/);
    await waitFor(() => !n.s.connected, 2000, 'disconnect');
    await waitFor(() => h.room.status === 'auction' && h.room.managers.length === 2, 2000, 'game started with 2');
    for (const c of [h, r]) c.s.close();
  } finally {
    await srv.close();
  }
});

test('game mode: guests see the change, only the host can change it, readiness resets, start locks the pool', { timeout: 20_000 }, async () => {
  const srv = await startServer();
  try {
    const host = await post(`${srv.url}/api/rooms`, { name: 'Host', team: 'H', mode: 'world-legends' });
    assert.equal(host.status, 201);
    const code = host.body.code;
    const guest = await post(`${srv.url}/api/rooms/${code}/join`, { name: 'Guest', team: 'G' });
    const [h, g] = [host.body, guest.body].map((seat) => Object.assign(connect(srv.url, code, seat.token), { seat }));
    await Promise.all([h.ready, g.ready]);
    await waitFor(() => h.room && g.room, 2000, 'lobby state');
    assert.equal(g.room.mode, 'world-legends');
    assert.equal(g.room.modeStatus.available, true);
    assert.equal(g.room.poolCheck.ok, true);

    // Unavailable modes can be selected but not started, with a specific reason.
    assert.equal((await h.emit('mode', { mode: 'seriea-current' })).ok, true);
    await waitFor(() => g.room.mode === 'seriea-current', 2000, 'guest sees unavailable mode');
    assert.equal(g.room.modeStatus.available, false);
    assert.match(g.room.modeStatus.reason, /API_FOOTBALL_KEY/);
    assert.equal(g.room.poolCheck.ok, false);
    await g.emit('ready', { ready: true });
    const blocked = await h.emit('start');
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /Serie A .* can't be played right now/);

    // A guest can't change the mode.
    const denied = await g.emit('mode', { mode: 'demo' });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, 'not_host');

    // Host switches: guest sees it and must ready again.
    await waitFor(() => g.room.managers.find((m) => m.name === 'Guest').ready, 2000, 'guest ready');
    assert.equal((await h.emit('mode', { mode: 'pl-legends' })).ok, true);
    await waitFor(() => g.room.mode === 'pl-legends', 2000, 'guest sees mode change');
    assert.equal(g.room.managers.find((m) => m.name === 'Guest').ready, false);
    assert.ok(g.room.activity.some((a) => a.kind === 'mode'));

    await g.emit('ready', { ready: true });
    assert.equal((await h.emit('start')).ok, true);
    await waitFor(() => g.room.status === 'auction', 2000, 'auction started');
    assert.equal(g.room.dataMeta.mode, 'pl-legends');
    await waitFor(() => g.cat, 2000, 'catalogue');
    const names = new Set(Object.values(g.cat.players || g.cat).map((p) => p.name));
    assert.ok(names.has('Alan Shearer') || names.has('Thierry Henry'), 'the catalogue is the Premier League legends pool');
    const locked = await h.emit('mode', { mode: 'world-legends' });
    assert.equal(locked.ok, false);
    assert.equal(locked.code, 'locked');
    for (const c of [h, g]) c.s.close();
  } finally {
    await srv.close();
  }
});
