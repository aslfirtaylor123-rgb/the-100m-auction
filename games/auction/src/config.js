import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(overrides = {}) {
  const envFile = path.join(ROOT, '.env');
  if (!overrides.skipEnvFile && fs.existsSync(envFile)) process.loadEnvFile(envFile);
  const env = process.env;
  const num = (v, d) => (v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    port: num(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
    dbPath: env.DATABASE_PATH || path.join(ROOT, 'data', 'auction.db'),
    seedPath: path.join(ROOT, 'data', 'positions-seed.csv'),
    adminPassword: env.ADMIN_PASSWORD || '',
    sessionSecret: env.SESSION_SECRET || '',
    hostPasscode: env.HOST_PASSCODE || '',
    footballDataKey: env.FOOTBALL_DATA_API_KEY || '',
    fplUrl: env.FPL_URL || 'https://fantasy.premierleague.com/api/bootstrap-static/',
    refreshHours: num(env.REFRESH_INTERVAL_HOURS, 6),
    autoRefresh: env.DISABLE_AUTO_REFRESH !== '1',
    bidSeconds: num(env.BID_SECONDS, 15),
    extendSeconds: 5,
    resultMs: num(env.RESULT_PAUSE_MS, 3000),
    jumpLockMs: num(env.JUMP_BID_LOCK_MS, 2000),
    leagueRevealMs: num(env.LEAGUE_REVEAL_MS, 6000),
    maxPrice: num(env.MAX_PRICE, 40),
    startPrices: env.START_PRICES === 'flat' ? 'flat' : 'rank',
    trustProxy: env.TRUST_PROXY === '1',
    socketRatePerSec: num(env.SOCKET_RATE_PER_SEC, 10),
    showPhotos: env.SHOW_PLAYER_PHOTOS !== '0',
    // Your Discord invite (only real Discord invite links are used; anything else is ignored).
    discordUrl: /^https:\/\/(discord\.gg|discord\.com\/invite)\/[A-Za-z0-9-]+\/?$/.test((env.DISCORD_URL || '').trim()) ? env.DISCORD_URL.trim() : '',
    ...overrides,
  };
}
