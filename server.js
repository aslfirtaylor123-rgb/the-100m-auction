// Football Game Hub: one server for both games.
//   /         the home page (pick a game)
//   /chain/   Football Chain
//   /auction/ The £100m Auction
import fs from 'node:fs';
import os from 'node:os';
import http from 'node:http';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import express from 'express';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

// ---------- settings ----------
// Your settings live in .env next to this file (copy .env.example). Hosts like Render set them in their dashboard.
const envFile = path.join(ROOT, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
const env = process.env;
const PORT = Number(env.PORT) || 3000;

// Both games keep their saved data in ./data unless told otherwise.
env.DATA_DIR ||= path.join(ROOT, 'data', 'football-chain');
env.DATABASE_PATH ||= path.join(ROOT, 'data', 'auction.db');

// Same-Wi-Fi address, so invite links work for mates on your network when you play locally.
function lanAddress() {
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) if (a.family === 'IPv4' && !a.internal) return a.address;
  }
  return null;
}
const lan = lanAddress();
if (lan && !env.LAN_URL && !env.RENDER) env.LAN_URL = `http://${lan}:${PORT}`;

// The community's Discord invite. Set DISCORD_URL to use a different one.
env.DISCORD_URL ||= 'https://discord.gg/jbHptvEWmZ';
// Your Ko-fi or Buy Me a Coffee page (SUPPORT_URL). Only those two sites are accepted;
// with nothing set, the Support buttons stay hidden.
const SUPPORT_URL = /^https:\/\/(www\.)?(ko-fi\.com|buymeacoffee\.com)\/[A-Za-z0-9_.-]+\/?$/.test((env.SUPPORT_URL || '').trim()) ? env.SUPPORT_URL.trim() : '';
const DISCORD_URL = /^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]+\/?$/.test((env.DISCORD_URL || '').trim()) ? env.DISCORD_URL.trim() : '';

// ---------- the server ----------
const hub = express();
hub.disable('x-powered-by');
hub.set('trust proxy', env.TRUST_PROXY === '1' || !!env.RENDER ? 1 : false);
const server = http.createServer(hub);

// The £100m Auction (Express + Socket.IO) mounts on the shared server.
const { createAppServer } = await import('./games/auction/src/server.js');
const auction = createAppServer({
  httpServer: server,
  basePath: '/auction',
  skipEnvFile: true,
  cachePages: env.NODE_ENV === 'production',
});

// Football Chain (plain Node + its own WebSocket).
const chain = require('./games/football-chain/server/index.js');

// Old links from when the games ran on their own: send them to the right place.
hub.get('/r/:code', (req, res) => res.redirect(302, `/auction/r/${encodeURIComponent(req.params.code)}`));
hub.get('/', (req, res, next) => {
  const room = req.query.room;
  if (typeof room === 'string' && /^[A-Za-z0-9]{3,8}$/.test(room)) {
    return res.redirect(302, `/chain/?room=${room}${req.query.watch === '1' ? '&watch=1' : ''}`);
  }
  next();
});

// Always use the trailing slash, so each game's links stay inside it.
hub.use((req, res, next) => {
  if (req.path === '/chain' || req.path === '/auction') {
    const q = req.originalUrl.slice(req.path.length);
    return res.redirect(301, req.path + '/' + q);
  }
  next();
});

hub.use('/auction', auction.app);
hub.use('/chain', (req, res) => {
  req.basePath = '/chain';
  chain.handle(req, res);
});

// ---------- home page ----------
hub.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'",
  });
  next();
});

hub.get('/api/hub', (req, res) => {
  // How many games are on right now, for the "live" chips on the home page.
  let chainLive = 0;
  let chainPlayers = 0;
  for (const room of chain.rooms.values()) {
    if (room.isEmpty() || room.status === 'finished') continue;
    chainLive += 1;
    chainPlayers += room.players.length;
  }
  let auctionLive = 0;
  let auctionPlayers = 0;
  for (const set of auction.rooms.sockets.values()) {
    if (!set || !set.size) continue;
    auctionLive += 1;
    auctionPlayers += set.size;
  }
  res.set('Cache-Control', 'no-store').json({
    chain: { rooms: chainLive, players: chainPlayers },
    auction: { rooms: auctionLive, players: auctionPlayers },
    discord: DISCORD_URL || null,
    support: SUPPORT_URL || null,
  });
});

hub.get('/healthz', (req, res) => res.json({ ok: true }));

// Site-wide links every page reads before site.js runs (Discord, Support).
hub.get('/site/config.js', (req, res) => {
  res.type('text/javascript').set('Cache-Control', 'no-cache')
    .send(`window.FGH_CONFIG = ${JSON.stringify({ discord: DISCORD_URL || null, support: SUPPORT_URL || null })};\n`);
});

// For search engines.
const siteUrl = (req) => (env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
hub.get('/robots.txt', (req, res) => {
  res.type('text/plain').send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /auction/admin\nDisallow: /auction/r/\n\nSitemap: ${siteUrl(req)}/sitemap.xml\n`);
});
hub.get('/sitemap.xml', (req, res) => {
  const base = siteUrl(req);
  const urls = ['/', '/chain/', '/auction/', '/privacy'].map((p) => `  <url><loc>${base}${p}</loc></url>`).join('\n');
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`);
});

// Home page: link previews (Discord, WhatsApp…) need full addresses for the share image.
let homeHtml = null;
hub.get(['/', '/index.html'], (req, res) => {
  if (!homeHtml || env.NODE_ENV !== 'production') homeHtml = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  res.type('html').set('Cache-Control', 'no-cache').send(homeHtml.replaceAll('__ORIGIN__', siteUrl(req)));
});

hub.use(express.static(path.join(ROOT, 'public'), { maxAge: env.NODE_ENV === 'production' ? '1h' : 0, extensions: ['html'] }));
hub.use((req, res) => res.status(404).sendFile(path.join(ROOT, 'public', '404.html')));

// ---------- WebSockets ----------
// Socket.IO answers /auction/socket.io itself; Football Chain's socket is /chain/ws.
server.on('upgrade', (req, sock) => {
  const p = (req.url || '').split('?')[0];
  if (p === '/chain/ws') return chain.wsEndpoint.handleUpgrade(req, sock);
  if (p.startsWith('/auction/socket.io/')) return;
  sock.destroy();
});

// ---------- start ----------
chain.startBackground();
if (auction.config.autoRefresh) auction.data.startSchedule();

server.listen(PORT, env.HOST || '0.0.0.0', () => {
  const st = auction.data.status();
  console.log('');
  console.log('  Football Game Hub is running');
  console.log(`  Home page:          http://localhost:${PORT}`);
  console.log(`  Football Chain:     http://localhost:${PORT}/chain/`);
  console.log(`  The £100m Auction:  http://localhost:${PORT}/auction/`);
  if (env.LAN_URL) console.log(`  Mates on your Wi-Fi: ${env.LAN_URL}`);
  console.log('');
  for (const line of chain.describe()) console.log(`  Football Chain: ${line}`);
  console.log(`  Auction player data: ${st.available ? `${st.meta.label}, ${st.meta.season}` : 'fetching (demo players work meanwhile)'}`);
  console.log(SUPPORT_URL ? `  Support button: ${SUPPORT_URL}` : '  Support button: hidden (set SUPPORT_URL in .env to your Ko-fi or Buy Me a Coffee page)');
  if (!auction.config.adminPassword) console.log('  Auction data admin is off: set ADMIN_PASSWORD in .env to turn on /auction/admin');
  console.log('');
});

const shutdown = () => {
  auction.close().finally(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
