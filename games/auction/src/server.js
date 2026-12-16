import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { Server as IOServer } from 'socket.io';
import { loadConfig, ROOT } from './config.js';
import { openDb } from './db.js';
import { DataService } from './data/dataService.js';
import { RoomManager, normaliseCode } from './rooms.js';
import { adminRouter } from './admin.js';

function rateLimiter({ windowMs, max }) {
  const hits = new Map();
  setInterval(() => hits.clear(), windowMs).unref?.();
  return (key) => {
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    return n <= max;
  };
}

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

export function createAppServer(overrides = {}) {
  const config = loadConfig(overrides);
  if (!config.sessionSecret) config.sessionSecret = crypto.randomBytes(32).toString('hex');
  const log = overrides.log || console;
  const db = openDb(config.dbPath);
  const data = new DataService({ db, config, fetchImpl: overrides.fetchImpl, seedPath: config.seedPath, log });
  const rooms = new RoomManager({ db, data, config, log });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy ? 1 : false);
  app.use(express.json({ limit: '3mb' }));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin',
      'X-Frame-Options': 'DENY',
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' data: blob: https://resources.premierleague.com; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; frame-ancestors 'none'",
    });
    next();
  });

  // basePath: where the game is mounted, e.g. '/auction' when it runs inside the games hub.
  const basePath = String(overrides.basePath || '').replace(/\/$/, '');
  const pub = path.join(ROOT, 'public');
  app.use('/shared', express.static(path.join(ROOT, 'src', 'shared'), { maxAge: 0 }));
  app.use(express.static(pub, { index: false, maxAge: 0 }));
  // The pages carry <base href="/">; point it at the mount path so every link stays inside the game.
  const pages = {};
  const page = (name) => (req, res) => {
    if (!pages[name] || !overrides.cachePages) pages[name] = fs.readFileSync(path.join(pub, name), 'utf8').replace('<base href="/">', `<base href="${basePath}/">`);
    const origin = (config.publicUrl || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
    res.type('html').set('Cache-Control', 'no-cache').send(pages[name].replaceAll('__ORIGIN__', origin));
  };
  const sendIndex = page('index.html');
  app.get('/', sendIndex);
  app.get('/r/:code', sendIndex);
  app.get('/admin', page('admin.html'));
  app.get('/healthz', (req, res) => res.json({ ok: true }));

  const createLimit = rateLimiter({ windowMs: 10 * 60 * 1000, max: 20 });
  const joinLimit = rateLimiter({ windowMs: 60 * 1000, max: 30 });

  app.get('/api/status', (req, res) => {
    const st = data.status();
    res.json({
      available: st.available,
      meta: st.meta ? { label: st.meta.label, ranking: st.meta.ranking, season: st.meta.season, source: st.meta.source, refreshedAt: st.meta.refreshedAt, kind: st.kind } : null,
      usingCache: !!st.usingCache,
      lastError: st.lastError ? { at: st.lastError.at } : null,
      needsReview: st.needsReview || 0,
      hostPasscodeRequired: !!config.hostPasscode,
      discordUrl: config.discordUrl || null,
      t: Date.now(),
    });
  });

  app.post('/api/rooms', (req, res) => {
    if (!createLimit(req.ip)) return res.status(429).json({ ok: false, error: 'Too many rooms created. Try again in a few minutes.' });
    const { name, team, passcode, demo, solo, pool } = req.body || {};
    if (config.hostPasscode && !safeEqual(passcode || '', config.hostPasscode)) {
      return res.status(403).json({ ok: false, error: 'That host passcode is wrong.' });
    }
    const soloOpts = solo && typeof solo === 'object' ? { opponents: Number(solo.opponents), mode: solo.mode === 'seven' ? 'seven' : 'eleven' } : null;
    const out = rooms.create({ name, team, demo: !!demo, solo: soloOpts, pool: pool === 'legends' ? 'legends' : 'current' });
    res.status(out.ok ? 201 : 400).json(out);
  });

  app.get('/api/rooms/:code', (req, res) => {
    const room = rooms.get(req.params.code);
    if (!room) return res.status(404).json({ ok: false, error: "We couldn't find that room. Check the code." });
    res.json({
      ok: true,
      code: room.code,
      status: room.s.status,
      managers: room.s.managers.length,
      joinable: room.s.status === 'lobby' && room.s.managers.length < 10,
      demo: !!room.s.useDemo,
    });
  });

  app.post('/api/rooms/:code/join', (req, res) => {
    if (!joinLimit(req.ip)) return res.status(429).json({ ok: false, error: 'Too many attempts. Wait a minute.' });
    const code = normaliseCode(req.params.code);
    let out = null;
    const r = rooms.act(code, (room) => {
      out = room.join(req.body || {});
      return out;
    });
    if (!r.ok) return res.status(r.code === 'no_room' ? 404 : 400).json({ ok: false, error: r.error, code: r.code });
    res.status(201).json({ ok: true, code, token: out.token, managerId: out.manager.id });
  });

  app.post('/api/rooms/:code/claim', (req, res) => {
    if (!joinLimit(req.ip)) return res.status(429).json({ ok: false, error: 'Too many attempts. Wait a minute.' });
    const code = normaliseCode(req.params.code);
    let out = null;
    const r = rooms.act(code, (room) => {
      out = room.redeemClaim(String(req.body?.claim || ''));
      return out;
    });
    if (!r.ok) return res.status(400).json({ ok: false, error: r.error });
    // Disconnect the old device holding this seat.
    for (const s of rooms.sockets.get(code) || []) {
      if (s.data.managerId === out.manager.id) {
        s.emit('auth_error', { error: 'This seat was moved to another device.' });
        s.disconnect(true);
      }
    }
    res.json({ ok: true, code, token: out.token, managerId: out.manager.id });
  });

  app.use('/api/admin', adminRouter({ config, data, safeEqual }));
  app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'Not found' }));

  // Inside the hub, the hub owns the HTTP server and passes it in.
  const sharedServer = !!overrides.httpServer;
  const server = overrides.httpServer || http.createServer(app);
  const io = new IOServer(server, {
    path: `${basePath}/socket.io`,
    destroyUpgrade: !sharedServer,
    perMessageDeflate: { threshold: 2048 },
    httpCompression: { threshold: 2048 },
    maxHttpBufferSize: 64 * 1024,
    pingInterval: 20000,
    pingTimeout: 25000,
    serveClient: true,
  });
  rooms.attach(io);

  io.use((socket, next) => {
    const { code, token } = socket.handshake.auth || {};
    const room = rooms.get(code);
    if (!room) return next(new Error('room_not_found'));
    const m = room.authenticate(token);
    if (!m) return next(new Error('bad_token'));
    socket.data = { code: room.code, managerId: m.id };
    next();
  });

  io.on('connection', (socket) => {
    const { code, managerId } = socket.data;
    socket.join(`room:${code}`);
    const room = rooms.get(code);
    rooms.addSocket(code, socket);
    rooms.ensureCatalogue(room, socket);
    socket.emit('room', rooms.roomPayload(room));
    rooms.sendYou(room, socket);

    const rate = config.socketRatePerSec;
    const burst = rate * 2;
    let tokens = burst;
    let last = Date.now();
    const allow = () => {
      const now = Date.now();
      tokens = Math.min(burst, tokens + ((now - last) / 1000) * rate);
      last = now;
      if (tokens < 1) return false;
      tokens -= 1;
      return true;
    };
    const on = (ev, handler) =>
      socket.on(ev, (payload, ack) => {
        const reply = typeof ack === 'function' ? ack : () => {};
        if (!allow()) return reply({ ok: false, error: 'Slow down a moment.' });
        try {
          const res = handler(payload && typeof payload === 'object' ? payload : {});
          reply({ ok: !!res?.ok, error: res?.error, code: res?.code, duplicate: res?.duplicate, claim: res?.claim, shortages: res?.shortages, t: Date.now() });
        } catch (e) {
          log.error?.(e);
          reply({ ok: false, error: 'Server error.' });
        }
      });

    on('sync', () => ({ ok: true }));
    on('bid', (p) => rooms.act(code, (r) => r.bid(managerId, { lotNo: Number(p.lotNo), amount: Number(p.amount), opId: p.opId }), { light: true }));
    on('pass', (p) => rooms.act(code, (r) => r.pass(managerId, { lotNo: Number(p.lotNo), opId: p.opId }), { light: true }));
    on('ready', (p) => rooms.act(code, (r) => r.setReady(managerId, !!p.ready)));
    on('pause', () => rooms.act(code, (r) => r.pause(managerId)));
    on('resume', () => rooms.act(code, (r) => r.resume(managerId)));
    on('move', (p) => rooms.act(code, (r) => r.move(managerId, String(p.playerId || ''), String(p.slot || ''))));
    on('formation', (p) => rooms.act(code, (r) => r.setFormation(managerId, String(p.formation || ''))));
    on('vote', (p) => rooms.act(code, (r) => r.vote(managerId, String(p.managerId || ''))));
    on('revealVotes', () => rooms.act(code, (r) => r.revealVotes(managerId)));
    on('startLeague', () => rooms.act(code, (r) => r.startLeague(managerId)));
    on('match', (p) => rooms.act(code, (r) => r.match(managerId, { lotNo: Number(p.lotNo), opId: p.opId }), { light: true }));
    on('rules', (p) => rooms.act(code, (r) => r.setRules(managerId, { maxPrice: p.maxPrice, startPrices: p.startPrices, mode: p.mode, pool: p.pool })));
    on('addAi', () => rooms.act(code, (r) => r.addAi(managerId)));
    on('skipLeague', () => rooms.act(code, (r) => r.skipLeague(managerId)));
    on('claim', (p) => rooms.act(code, (r) => r.createClaim(managerId, String(p.managerId || ''))));
    on('kick', (p) => {
      const target = String(p.managerId || '');
      const res = rooms.act(code, (r) => r.kick(managerId, target));
      if (res.ok) {
        for (const s of rooms.sockets.get(code) || []) {
          if (s.data.managerId === target) {
            s.emit('auth_error', { error: 'The host removed you from this room.' });
            s.disconnect(true);
          }
        }
      }
      return res;
    });
    on('leave', () => {
      const res = rooms.act(code, (r) => r.leave(managerId));
      if (res.ok) setTimeout(() => socket.disconnect(true), 50);
      return res;
    });
    on('start', () => {
      const res = rooms.act(code, (r) => {
        const pool = rooms.poolFor(r);
        if (!pool) return { ok: false, error: 'No player data is available yet. Try again in a moment.' };
        return r.start(managerId, pool);
      });
      return res;
    });

    socket.on('disconnect', () => rooms.removeSocket(code, socket));
  });

  const close = () =>
    new Promise((resolve) => {
      rooms.stop();
      data.stop();
      const done = () => {
        try {
          db.close();
        } catch {}
        resolve();
      };
      if (sharedServer) {
        for (const s of io.sockets.sockets.values()) s.disconnect(true);
        done();
      } else {
        io.close();
        server.close(done);
      }
    });

  return { app, server, io, rooms, data, config, db, close };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const srv = createAppServer();
  const { config } = srv;
  if (config.autoRefresh) srv.data.startSchedule();
  srv.server.listen(config.port, config.host, () => {
    const st = srv.data.status();
    console.log(`The £100m Auction is running on http://localhost:${config.port}`);
    console.log(st.available ? `Player data: ${st.meta.label}, ${st.meta.season} (${st.kind})` : 'Player data: fetching… (demo mode is available meanwhile)');
    if (!config.adminPassword) console.log('Admin page disabled: set ADMIN_PASSWORD in .env to enable /admin');
  });
  const shutdown = () => srv.close().then(() => process.exit(0));
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
