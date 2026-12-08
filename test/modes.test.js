// Game modes: player pools per mode, host-only mode changes, and locking the pool at kick-off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { DataService, validatePool, poolCapacity } from '../src/data/dataService.js';
import { rankLeague } from '../src/data/apiFootball.js';
import { generateDemoPlayers } from '../src/data/demo.js';
import { Room } from '../src/engine/room.js';
import { MODES, DEFAULT_MODE } from '../src/shared/modes.js';
import { playerTypes } from '../src/shared/formation.js';
import { fakeClock, seeded } from './helpers.js';

const boot = JSON.parse(fs.readFileSync(new URL('./fixtures-fpl.json', import.meta.url), 'utf8'));
const okFetch = async () => ({ ok: true, status: 200, json: async () => boot });
const svc = (config = {}) =>
  new DataService({ db: openDb(':memory:'), config: { fplUrl: 'x', ...config }, fetchImpl: okFetch, seedPath: 'data/positions-seed.csv', log: {} });

test('mode registry: Premier League current is the default and every mode has a description', () => {
  assert.equal(DEFAULT_MODE, 'pl-current');
  const ids = MODES.map((m) => m.id);
  for (const id of ['pl-current', 'laliga-current', 'seriea-current', 'ligue1-current', 'bundesliga-current', 'world-legends', 'pl-legends']) assert.ok(ids.includes(id), id);
  for (const m of MODES) assert.ok(m.description.length > 40, `${m.id} needs a description`);
  assert.match(MODES.find((m) => m.id === 'pl-legends').description, /1992/);
});

for (const mode of ['world-legends', 'pl-legends']) {
  test(`${mode}: bundled list has exactly 300 unique players and fills 10 legal 4-3-3s`, () => {
    const ds = svc();
    const st = ds.modeStatus(mode);
    assert.equal(st.available, true, st.reason);
    assert.equal(st.count, 300);
    assert.equal(st.maxManagers, 10);
    const pool = ds.pool({ mode });
    assert.equal(pool.meta.mode, mode);
    assert.equal(pool.players.length, 300);
    assert.equal(new Set(pool.players.map((p) => p.id)).size, 300);
    assert.equal(new Set(pool.players.map((p) => p.fullName.toLowerCase())).size, 300);
    assert.ok(pool.players.every((p) => p.era && p.clubName && playerTypes(p).length), 'every legend has an era, a club and a playable position');
    assert.deepEqual(pool.players.map((p) => p.rank), Array.from({ length: 300 }, (_, i) => i + 1));
    assert.equal(validatePool(pool.players, { mode }).ok, true);
  });
}

test('current-league modes without credentials or an import are unavailable with a specific reason', () => {
  const ds = svc();
  for (const mode of ['laliga-current', 'seriea-current', 'ligue1-current', 'bundesliga-current']) {
    const st = ds.modeStatus(mode);
    assert.equal(st.available, false);
    assert.match(st.reason, /API_FOOTBALL_KEY/);
    assert.equal(ds.pool({ mode }), null, 'never falls back to demo or another mode');
  }
});

test('Premier League current pool comes from FPL and is never borrowed by another mode', async () => {
  const ds = svc();
  assert.equal((await ds.refresh('pl-current')).ok, true);
  const pl = ds.pool({ mode: 'pl-current' });
  assert.equal(pl.players.length, 300);
  assert.equal(pl.meta.mode, 'pl-current');
  assert.equal(ds.pool({ mode: 'laliga-current' }), null);
  assert.equal(ds.pool({ mode: 'world-legends' }).meta.mode, 'world-legends');
});

test('validatePool: needs exactly 300, unique ids, unique legends, playable positions', () => {
  const demo = generateDemoPlayers();
  assert.equal(validatePool(demo, { mode: 'demo' }).ok, true);
  assert.match(validatePool(demo.slice(0, 299), { mode: 'demo' }).reason, /299 players/);
  const dupId = demo.map((p, i) => (i === 5 ? { ...p, id: demo[4].id } : p));
  assert.match(validatePool(dupId, { mode: 'demo' }).reason, /appears twice/);
  const dupName = demo.map((p, i) => (i === 5 ? { ...p, name: demo[4].name, fullName: demo[4].fullName, club: 'XYZ' } : p));
  assert.equal(validatePool(dupName, { mode: 'laliga-current' }).ok, true, 'same name at a different club is allowed in current leagues');
  assert.match(validatePool(dupName, { mode: 'world-legends' }).reason, /appears twice/);
  const noPos = demo.map((p, i) => (i === 7 ? { ...p, positions: [] } : p));
  assert.match(validatePool(noPos, { mode: 'demo' }).reason, /no playable position/);
});

test('poolCapacity counts multi-position players once and reports shortages', () => {
  const demo = generateDemoPlayers();
  assert.equal(poolCapacity(demo).maxManagers, 10);
  const noKeepers = demo.filter((p) => !p.positions.includes('GK'));
  const cap = poolCapacity(noKeepers);
  assert.equal(cap.maxManagers, 0);
  assert.ok(cap.shortages.some((s) => s.type === 'GK'));
  // Ten players each listed at RW and ST can't fill 10 RW slots and 10 ST slots.
  const tight = [];
  let id = 0;
  const add = (positions, n) => {
    for (let i = 0; i < n; i++) tight.push({ id: `x${id++}`, name: `P${id}`, fullName: `P${id}`, club: 'T', positions });
  };
  add(['GK'], 10);
  add(['RB'], 10);
  add(['CB'], 20);
  add(['LB'], 10);
  add(['CM'], 30);
  add(['LW'], 10);
  add(['RW', 'ST'], 10);
  assert.equal(poolCapacity(tight).maxManagers, 5);
});

test('API-Football ranking: contribution score, current squads only, ties by minutes then id', () => {
  const teams = [{ id: 1, name: 'Real Madrid', code: 'REA' }, { id: 2, name: 'Barcelona', code: 'BAR' }];
  const squads = new Map([
    ['10', { teamId: 1, position: 'Attacker' }],
    ['11', { teamId: 2, position: 'Midfielder' }],
    ['12', { teamId: 2, position: 'Defender' }],
    ['13', { teamId: 1, position: 'Goalkeeper' }],
  ]);
  const row = (id, mins, rating, league = 140) => ({ player: { id, name: `P${id}`, firstname: 'A', lastname: `P${id}` }, statistics: [{ league: { id: league }, games: { minutes: mins, rating: String(rating), appearences: 10, position: 'Midfielder' }, goals: { total: 1, assists: 0 } }] });
  const res = rankLeague({
    leagueId: 140,
    season: 2026,
    teams,
    squads,
    stats: [row(10, 900, 7.0), row(11, 1800, 7.0), row(12, 900, 7.0), row(13, 0, 6.5), row(99, 3000, 8), row(11, 100, 6)],
  });
  assert.deepEqual(res.ranked.map((p) => p.id), ['af11', 'af10', 'af12']);
  assert.equal(res.ranked[0].points, 140, '1800 mins × 7.0 / 90');
  assert.equal(res.excluded.notInSquad, 1, 'player 99 is not in a current squad');
  assert.equal(res.excluded.noMinutes, 1);
  assert.equal(res.excluded.duplicate, 1);
  assert.equal(res.season, '2026/27');
  assert.equal(res.ranked[0].clubName, 'Barcelona');
});

test('CSV dataset import makes a current-league mode playable, labelled as an import', () => {
  const ds = svc();
  const demo = generateDemoPlayers();
  const lines = ['rank,player_id,name,club,club_name,score,minutes,positions', ...demo.map((p, i) => `${i + 1},la${i},${p.name},${p.club},${p.clubName},${300 - i},900,${p.positions.join('|')}`)];
  const r = ds.importCsv(lines.join('\n'), { type: 'dataset', mode: 'laliga-current', season: '2026/27', filename: 'laliga.csv' });
  assert.equal(r.ok, true, JSON.stringify(r.errors));
  const st = ds.modeStatus('laliga-current');
  assert.equal(st.available, true, st.reason);
  assert.equal(st.sourceKind, 'csv');
  assert.equal(ds.pool({ mode: 'laliga-current' }).meta.mode, 'laliga-current');
  assert.equal(ds.modeStatus('seriea-current').available, false, 'other leagues are untouched');
  const short = ds.importCsv(lines.slice(0, 200).join('\n'), { type: 'dataset', mode: 'seriea-current', season: '2026/27' });
  assert.equal(short.ok, false);
});

function lobby(mode) {
  const now = fakeClock();
  const created = Room.create({ code: 'MODE1', name: 'Host', team: 'H', mode, now, random: seeded() });
  const room = created.room;
  const guest = room.join({ name: 'Guest', team: 'G' }).manager;
  room.setReady(guest.id, true);
  return { room, hostId: created.manager.id, guestId: guest.id };
}

test('setMode: host only, lobby only, known modes, and it clears ready states', () => {
  const { room, hostId, guestId } = lobby('world-legends');
  assert.equal(room.s.mode, 'world-legends');
  assert.equal(room.setMode(guestId, 'demo').code, 'not_host');
  assert.equal(room.s.mode, 'world-legends');
  assert.equal(room.setMode(hostId, 'nope').code, 'bad_mode');
  assert.equal(room.setMode(hostId, 'pl-legends').ok, true);
  assert.equal(room.s.mode, 'pl-legends');
  assert.equal(room.s.managers.find((m) => m.id === guestId).ready, false, 'guest must tap ready again');
  assert.match(room.s.activity.at(-1).text, /All-Time Top 300/);
  assert.equal(room.publicView().mode, 'pl-legends');
});

test('start locks the chosen pool: wrong-mode snapshots are refused, mode cannot change after kick-off', () => {
  const ds = svc();
  const { room, hostId, guestId } = lobby('pl-legends');
  const wrong = room.start(hostId, ds.pool({ mode: 'world-legends' }));
  assert.equal(wrong.code, 'wrong_pool');
  assert.equal(room.s.status, 'lobby');
  const ok = room.start(hostId, ds.pool({ mode: 'pl-legends' }));
  assert.equal(ok.ok, true, ok.error);
  assert.equal(room.s.dataMeta.mode, 'pl-legends');
  assert.equal(room.s.dataMeta.modeName, 'Premier League — All-Time Top 300');
  assert.equal(room.setMode(hostId, 'world-legends').code, 'locked');
  assert.equal(room.s.mode, 'pl-legends');
  void guestId;
});
