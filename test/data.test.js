import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { openDb } from '../src/db.js';
import { DataService } from '../src/data/dataService.js';
import { rankBootstrap } from '../src/data/fpl.js';
import { parsePositionList, resolvePositions } from '../src/data/positions.js';
import { parseCsv, toCsv } from '../src/data/csv.js';
import { generateDemoPlayers } from '../src/data/demo.js';
import { checkPoolForRoomSize } from '../src/engine/feasibility.js';

const boot = JSON.parse(fs.readFileSync(new URL('./fixtures-fpl.json', import.meta.url), 'utf8'));
const okFetch = async () => ({ ok: true, status: 200, json: async () => boot });
const downFetch = async () => {
  throw new Error('network down');
};
const svc = (fetchImpl = okFetch) =>
  new DataService({ db: openDb(':memory:'), config: { fplUrl: 'x' }, fetchImpl, seedPath: 'data/positions-seed.csv', log: {} });

test('ranking: excludes leavers, removed and duplicates; ties by minutes then id', () => {
  const t = boot.teams.slice(0, 20);
  const mk = (id, code, pts, mins, extra = {}) => ({ id, code, web_name: `P${id}`, first_name: 'A', second_name: `P${id}`, team: t[0].id, element_type: 3, total_points: pts, minutes: mins, status: 'a', ...extra });
  const res = rankBootstrap({
    teams: t,
    events: [{ deadline_time: '2026-08-21T17:30:00Z' }],
    elements: [mk(5, 50, 10, 100), mk(3, 30, 10, 200), mk(4, 40, 10, 100), mk(9, 90, 99, 999, { status: 'u' }), mk(8, 80, 50, 10, { removed: true }), mk(6, 30, 5, 5)],
  });
  assert.deepEqual(res.ranked.map((p) => p.id), ['3', '4', '5']);
  assert.equal(res.excluded.left, 1);
  assert.equal(res.excluded.removed, 1);
  assert.equal(res.excluded.duplicate, 1);
  assert.equal(res.season, '2026/27');
});

test('live refresh builds exactly 300 labelled players with source and season', async () => {
  const ds = svc();
  const r = await ds.refresh();
  assert.equal(r.ok, true);
  const pool = ds.pool();
  assert.equal(pool.players.length, 300);
  assert.equal(pool.meta.label, 'Top 300 by FPL points');
  assert.equal(pool.meta.season, '2026/27');
  assert.match(pool.meta.source, /Fantasy Premier League/);
  assert.equal(pool.meta.isDemo, false);
  assert.ok(pool.players.every((p) => p.status !== 'u'));
  const ids = pool.players.map((p) => p.id);
  assert.equal(new Set(ids).size, 300);
  const players = Object.fromEntries(pool.players.map((p) => [p.id, p]));
  assert.equal(checkPoolForRoomSize(players, ids, 10).ok, true, 'today’s pool supports 10 managers');
});

test('provider outage keeps the cached snapshot; no cache means no data (demo only)', async () => {
  const ds = svc();
  await ds.refresh();
  ds.fetchImpl = downFetch;
  const r = await ds.refresh();
  assert.equal(r.ok, false);
  const st = ds.status();
  assert.equal(st.available, true);
  assert.equal(st.usingCache, true);
  assert.equal(ds.pool().players.length, 300);

  const empty = svc(downFetch);
  await empty.refresh();
  assert.equal(empty.status().available, false);
  assert.equal(empty.pool(), null);
  const demo = empty.pool({ demo: true });
  assert.equal(demo.meta.isDemo, true);
  assert.match(demo.meta.label, /DEMO/);
  assert.notEqual(demo.meta.label, 'Top 300 by FPL points');
});

test('positions: overrides beat seed; unmapped outfielders are flagged; FPL keepers are GK', () => {
  assert.deepEqual(parsePositionList('RW|ST').positions, ['RW', 'ST']);
  assert.deepEqual(parsePositionList('Right-Back').positions, ['RB']);
  assert.deepEqual(parsePositionList('lwb / cdm').positions, ['LB', 'DM']);
  assert.deepEqual(parsePositionList('XX|ST').unknown, ['XX']);
  assert.equal(resolvePositions({ elementType: 2 }, {}).needsReview, true);
  assert.deepEqual(resolvePositions({ elementType: 1 }, {}).positions, ['GK']);
  assert.equal(resolvePositions({ elementType: 1 }, {}).needsReview, false);
  assert.deepEqual(resolvePositions({ elementType: 3 }, { seed: ['RW'], override: ['RW', 'LW'] }).positions, ['RW', 'LW']);
  const conflict = resolvePositions({ elementType: 2 }, { seed: ['CB'], provider: 'Left-Back' });
  assert.deepEqual(conflict.positions, ['LB']);
  assert.equal(conflict.needsReview, true);
  assert.equal(resolvePositions({ elementType: 2 }, { provider: 'Defence' }).needsReview, true, 'broad provider value is not enough');
});

test('CSV: position corrections become overrides; dataset import needs 300 rows', async () => {
  const ds = svc();
  await ds.refresh();
  const before = ds.pool().players.find((p) => p.name === 'Saka');
  const res = ds.importCsv(`player_id,name,positions\n${before.id},Saka,RW|LW\n999999,Nobody,ZZ\n`, { type: 'positions' });
  assert.equal(res.ok, true);
  assert.equal(res.updated, 1);
  assert.match(res.errors[0], /unknown position/);
  assert.deepEqual(ds.pool().players.find((p) => p.name === 'Saka').positions, ['RW', 'LW']);

  const small = ds.importCsv(fs.readFileSync('data/sample-players.csv', 'utf8'), { type: 'dataset' });
  assert.equal(small.ok, false);
  assert.match(small.errors[0], /at least 300/);

  const exported = ds.exportCsv();
  const { records } = parseCsv(exported);
  assert.equal(records.length, 300);
  const rows = records.map((r) => ({ ...r }));
  const csv = toCsv(['player_id', 'fpl_code', 'name', 'club', 'fpl_points', 'minutes', 'positions'], rows);
  const full = ds.importCsv(csv, { type: 'dataset', season: '2026/27', filename: 'mine.csv' });
  assert.equal(full.ok, true, JSON.stringify(full.errors));
  const pool = ds.pool();
  assert.equal(pool.meta.kind, 'csv');
  assert.match(pool.meta.source, /CSV import/);
  ds.setActiveSource('pl-current', 'live');
  assert.equal(ds.pool().meta.kind, 'live');
});

test('demo pool is fictional, 300 strong and supports 10 managers', () => {
  const players = generateDemoPlayers();
  assert.equal(players.length, 300);
  assert.ok(players.every((p) => p.demo && p.id.startsWith('demo')));
  const map = Object.fromEntries(players.map((p) => [p.id, p]));
  assert.equal(checkPoolForRoomSize(map, players.map((p) => p.id), 10).ok, true);
});
