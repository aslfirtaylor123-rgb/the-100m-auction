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
    apiFootballKey: env.API_FOOTBALL_KEY || '',
    apiFootballIntervalMs: num(env.API_FOOTBALL_INTERVAL_MS, 6500),
    leagueRefreshHours: num(env.LEAGUE_REFRESH_HOURS, 24),
    fplUrl: env.FPL_URL || 'https://fantasy.premierleague.com/api/bootstrap-static/',
    refreshHours: num(env.REFRESH_INTERVAL_HOURS, 6),
    autoRefresh: env.DISABLE_AUTO_REFRESH !== '1',
    bidSeconds: num(env.BID_SECONDS, 15),
    extendSeconds: 5,
    resultMs: num(env.RESULT_PAUSE_MS, 3000),
    jumpLockMs: num(env.JUMP_BID_LOCK_MS, 2000),
    leagueKickoffMs: num(env.LEAGUE_KICKOFF_MS, 5000),
    leagueMatchdayMs: num(env.LEAGUE_MATCHDAY_MS, 6000),
    trustProxy: env.TRUST_PROXY === '1',
    socketRatePerSec: num(env.SOCKET_RATE_PER_SEC, 10),
    showPhotos: env.SHOW_PLAYER_PHOTOS !== '0',
    ...overrides,
  };
}
