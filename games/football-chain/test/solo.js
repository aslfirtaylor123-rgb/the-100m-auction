// Solo runs, "Keep playing" after the daily, and easy chain starts.
// Run with: node test/solo.js
'use strict';
const assert = require('assert');
process.env.FC_WORLD = process.env.FC_WORLD || 'off';
const { Validator } = require('../server/validator');
const { Room } = require('../server/game');

let passed = 0;
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (fn, ms = 8000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timed out'); await sleep(50); } };

(async () => {
  const v = new Validator({ wikidata: false });
  const big = new Set(v.startClubs('m', 'normal').map((c) => c.name));
  console.log('Chain starts');
  ok(big.has('FC Barcelona') && big.has('Juventus') && big.size >= 25 && big.size <= 40, `chains start from ${big.size} well-known clubs`);
  ok(v.startClubs('m', 'hard').length === big.size, 'Hard Mode starts from the same well-known clubs');
  ok(v.startClubs('m', 'easy').length < big.size, 'Easy starts from only the very biggest clubs');
  ok(!v.startClubs('m', 'normal').some((c) => v.clubs[c.local].world), 'never from a downloaded-only club');

  console.log('Daily, then Keep playing');
  const finished = [];
  const user = { id: 'aaaaaaaaaaaaaaaa', name: 'Alfie', avatar: { color: 1, kit: 10 } };
  const daily = { date: '2026-12-14', club: v.clubEntity(v.clubs.MUN) };
  const room = new Room({ code: 'DAILY', host: user, validator: v, daily, onUpdate() {}, onFinish: (r) => finished.push({ mode: r.settings.mode, score: r.players[0].score }) });
  room.addPlayer(user);
  room.start(user.id);
  await waitFor(() => room.status === 'playing' && room.turn);
  // One right answer, then three passes.
  await room.answer(user.id, 'Cristiano Ronaldo');
  await waitFor(() => room.turn && room.turn.playerId === user.id && !room.turn.locked && room.chain.length === 2);
  const dailyScore = room.players[0].score;
  ok(dailyScore > 0, `a right answer scores (${dailyScore})`);
  for (let i = 0; i < 3; i++) {
    await waitFor(() => room.status === 'playing' && room.turn && !room.turn.locked);
    room.pass(user.id);
  }
  await waitFor(() => room.status === 'finished');
  ok(finished.length === 1 && finished[0].mode === 'daily' && finished[0].score === dailyScore, 'the daily ends and is recorded as a daily score');
  ok(room.continueRun('someone-else') && room.status === 'finished', 'only the player can carry on');
  ok(room.continueRun(user.id) === null && room.status === 'playing', 'Keep playing carries on');
  const p = room.players[0];
  ok(p.score === dailyScore && p.lives === 3 && !p.eliminated, 'same score, 3 fresh lives');
  ok(room.settings.mode === 'solo' && room.view().solo && room.view().carriedFrom.score === dailyScore, 'it is now a solo run, carried on from the daily');
  const last = room.chain[room.chain.length - 1];
  ok(last.swap && big.has(last.name), `it carries on from a fresh well-known club (${last.name})`);
  for (let i = 0; i < 3; i++) {
    await waitFor(() => room.status === 'playing' && room.turn && !room.turn.locked);
    room.pass(user.id);
  }
  await waitFor(() => room.status === 'finished');
  ok(finished.length === 2 && finished[1].mode === 'solo' && finished[1].score === dailyScore, 'the carried-on run is recorded as a solo score (the daily is not counted twice)');
  ok(room.continueRun(user.id) && room.status === 'finished', "you can only keep playing once: a solo run that ends is over");

  console.log('Solo run from the home page');
  const s = new Room({ code: 'SOLO1', host: user, validator: v, solo: true, onUpdate() {}, onFinish: (r) => finished.push({ mode: r.settings.mode }) });
  s.addPlayer(user);
  ok(s.start(user.id) === null, 'a solo run starts with one player');
  await waitFor(() => s.status === 'playing');
  ok(big.has(s.chain[0].name), `it starts from a well-known club (${s.chain[0].name})`);
  const other = { id: 'bbbbbbbbbbbbbbbb', name: 'Ben', avatar: { color: 2, kit: 9 } };
  ok(s.addPlayer(other).role === 'spectator', 'anyone else joining only watches');
  clearTimeout(s._timer);

  console.log('Store');
  const { Store } = require('../server/store');
  const os = require('os'), path = require('path'), fs = require('fs');
  const st = new Store(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'fcs-')), 'store.json'));
  const u = st.identify(null, null, 'Alfie', { color: 1, kit: 10 });
  st.recordSolo(u, 300, 3); st.recordSolo(u, 200, 2);
  ok(st.soloBoard()[0].score === 300 && u.soloBest === 300, 'the solo board keeps your best run');
  console.log(`\nAll ${passed} checks passed.`);
  process.exit(0);
})().catch((e) => { console.error('FAILED:', e); process.exit(1); });
