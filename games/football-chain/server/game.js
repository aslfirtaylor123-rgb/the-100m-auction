// Game rooms: turns, timers, lives, scoring and mode rules. All authoritative.
'use strict';
const crypto = require('crypto');
const { playerKey, clubKey } = require('./names');

const MODES = {
  classic:  { label: 'Classic',   lives: 3, timer: { easy: 30, normal: 20, hard: 15 } },
  blitz:    { label: 'Blitz',     lives: 3, timer: { easy: 10, normal: 8,  hard: 6 } },
  survival: { label: 'Survival',  lives: 1, timer: { easy: 30, normal: 20, hard: 15 } },
  endless:  { label: 'Endless',   lives: Infinity, timer: { easy: 30, normal: 25, hard: 20 } },
  hard:     { label: 'Hard Mode', lives: 3, timer: { easy: 30, normal: 25, hard: 20 }, obscureOnly: true },
  daily:    { label: 'Daily Challenge', lives: 3, timer: { easy: 25, normal: 25, hard: 25 } },
  solo:     { label: 'Solo Run', lives: 3, timer: { easy: 25, normal: 25, hard: 25 } },
};
const DIFFICULTIES = ['easy', 'normal', 'hard'];
const GENDERS = ['m', 'w', 'both'];
const GRACE_MS = 400;        // network allowance on the deadline
const START_COUNTDOWN = 3500;
const RESULT_PAUSE = 1400;   // brief pause so everyone sees the verdict

function sanitizeSettings(s = {}, prev = {}) {
  const out = { ...{ mode: 'classic', difficulty: 'normal', gender: 'm', maxPlayers: 8, typos: 'ask' }, ...prev };
  if (s.typos === 'ask' || s.typos === 'auto') out.typos = s.typos;
  if (MODES[s.mode] && s.mode !== 'daily' && s.mode !== 'solo') out.mode = s.mode;
  if (DIFFICULTIES.includes(s.difficulty)) out.difficulty = s.difficulty;
  if (GENDERS.includes(s.gender)) out.gender = s.gender;
  if (Number.isInteger(s.maxPlayers)) out.maxPlayers = Math.min(8, Math.max(2, s.maxPlayers));
  return out;
}

class Room {
  constructor({ code, host, settings, validator, onUpdate, onFinish, daily, solo, pickStart }) {
    this.code = code;
    this.pickStart = pickStart || null; // server-wide "no repeats" picker
    this.hostId = host.id;
    this.validator = validator;
    this.onUpdate = onUpdate;
    this.onFinish = onFinish;
    this.daily = daily || null; // { date, club }
    this.solo = !!solo; // a solo high-score run (from the home page, or carried on after a daily)
    this.settings = daily ? { mode: 'daily', difficulty: 'normal', gender: daily.club.gender, maxPlayers: 1, typos: 'ask' }
      : solo ? { mode: 'solo', difficulty: 'normal', gender: 'm', maxPlayers: 1, typos: 'ask' }
      : sanitizeSettings(settings);
    this.status = 'lobby';
    this.players = [];
    this.spectators = new Map();
    this.createdAt = Date.now();
    this.reset();
  }

  reset() {
    this.status = 'lobby';
    this.chain = [];
    this.used = new Set();
    this.turn = null;
    this.feed = [];
    this.consecutiveFails = 0;
    this.lastSwap = null;
    this.swaps = 0;
    this.winnerId = null;
    this.startAt = null;
    this.matchId = null;
    clearTimeout(this._timer);
    for (const p of this.players) Object.assign(p, freshStats());
  }

  get mode() { return MODES[this.settings.mode]; }
  get single() { return !!(this.daily || this.solo); }

  // After a daily (or a solo run) ends: carry on with the same score, 3 fresh
  // lives and a fresh, well-known club. The daily score is already saved; from
  // here it counts as a solo run for the high-score table.
  continueRun(byId) {
    // Only once, straight after a daily: a solo run that ends is over (or the high score would mean nothing).
    if (byId !== this.hostId || this.status !== 'finished' || this.settings.mode !== 'daily') return 'Nothing to carry on.';
    const p = this.players[0];
    if (!p) return 'Nothing to carry on.';
    if (this.settings.mode === 'daily') this.carriedFrom = { date: this.daily.date, score: p.score };
    this.solo = true;
    this.settings = { ...this.settings, mode: 'solo', gender: this.settings.gender === 'both' ? 'both' : this.settings.gender };
    this.matchId = crypto.randomBytes(6).toString('hex');
    Object.assign(p, { lives: this.mode.lives, eliminated: false, place: null, streak: 0 });
    this.winnerId = null;
    this.consecutiveFails = 0;
    this.status = 'playing';
    const last = this.chain[this.chain.length - 1];
    this.swapChain(last ? last.entity : { name: 'the last club' }, 'Keep playing');
    if (this.status !== 'playing') return null;
    this.log('start', `${p.name} keeps going on ${p.score} points!`);
    this.newTurn(p.id);
    return null;
  }
  get timerSecs() { return this.mode.timer[this.settings.difficulty]; }
  alive() { return this.players.filter((p) => !p.eliminated); }
  player(id) { return this.players.find((p) => p.id === id); }

  // ---------- membership ----------
  addPlayer(user, asSpectator) {
    const existing = this.player(user.id);
    if (existing) { existing.connected = true; existing.name = user.name; existing.avatar = user.avatar; return { role: 'player' }; }
    if (asSpectator || this.status !== 'lobby' || this.players.length >= this.settings.maxPlayers) {
      this.spectators.set(user.id, { id: user.id, name: user.name, avatar: user.avatar });
      this.update();
      return { role: 'spectator', reason: asSpectator ? null : this.status !== 'lobby' ? 'Game in progress — you are spectating.' : 'Room is full — you are spectating.' };
    }
    this.spectators.delete(user.id);
    this.players.push({ id: user.id, name: user.name, avatar: user.avatar, connected: true, ...freshStats() });
    this.log('join', `${user.name} joined`);
    this.update();
    return { role: 'player' };
  }

  removeMember(id, explicit) {
    if (this.spectators.delete(id)) { this.update(); return; }
    const p = this.player(id);
    if (!p) return;
    if (this.status === 'lobby' || this.status === 'finished') {
      if (explicit || this.status === 'lobby') {
        this.players = this.players.filter((x) => x.id !== id);
        this.log('leave', `${p.name} left`);
      } else p.connected = false;
    } else {
      p.connected = false;
      if (explicit && !p.eliminated) {
        p.eliminated = true; p.lives = 0;
        this.log('elim', `${p.name} left the match`);
        if (this.turn && this.turn.playerId === id && !this.turn.validating) { this.advance(); return; }
        this.checkEnd();
      }
    }
    if (this.hostId === id) {
      const next = this.players.find((x) => x.connected);
      if (next) this.hostId = next.id;
    }
    this.update();
  }

  isEmpty() {
    return !this.players.some((p) => p.connected) && this.spectators.size === 0;
  }

  setSettings(byId, s) {
    if (byId !== this.hostId || this.status !== 'lobby' || this.daily) return;
    this.settings = sanitizeSettings(s, this.settings);
    while (this.players.length > this.settings.maxPlayers) {
      const p = this.players.pop();
      this.spectators.set(p.id, { id: p.id, name: p.name, avatar: p.avatar });
    }
    this.update();
  }

  // ---------- flow ----------
  start(byId) {
    if (byId !== this.hostId || this.status !== 'lobby') return 'Only the host can start.';
    const min = this.single ? 1 : 2;
    if (this.players.length < min) return `Need at least ${min} players.`;
    this.status = 'starting';
    this.matchId = crypto.randomBytes(6).toString('hex');
    const lives = this.mode.lives;
    for (const p of this.players) Object.assign(p, freshStats(), { lives });
    this.startAt = Date.now() + START_COUNTDOWN;
    // random first player, then rotate
    this.firstIdx = this.single ? 0 : crypto.randomInt(this.players.length);
    this.update();
    this._timer = setTimeout(() => this.begin(), START_COUNTDOWN);
    return null;
  }

  begin() {
    let club = this.daily ? this.daily.club : null;
    const forced = process.env.FC_START_CLUB && this.validator.clubs[process.env.FC_START_CLUB]; // developer/testing aid
    if (!club && forced) club = this.validator.clubEntity(forced);
    if (!club) club = this.pickClub();
    this.status = 'playing';
    this.chain.push({ type: 'club', name: club.name, key: club.key, start: true, entity: club, at: Date.now() });
    this.markUsed(club);
    this.log('start', `Kick-off! Starting club: ${club.name}`);
    this.newTurn(this.players[this.firstIdx].id);
  }

  newTurn(playerId) {
    clearTimeout(this._timer);
    const last = this.chain[this.chain.length - 1];
    const n = (this.turn ? this.turn.n : 0) + 1;
    const ms = this.timerSecs * 1000;
    this.turn = {
      n, playerId,
      expecting: last.type === 'club' ? 'player' : 'club',
      startedAt: Date.now(),
      deadline: Date.now() + ms,
      duration: ms,
      validating: false,
      typing: false,
    };
    this._timer = setTimeout(() => this.timeout(n), ms + GRACE_MS);
    this.update();
  }

  timeout(n) {
    if (!this.turn || this.turn.n !== n || this.status !== 'playing') return;
    if (this.turn.validating) return; // the in-flight answer decides
    this.turn.suggest = null; // an unconfirmed "Did you mean...?" doesn't count
    this.fail(this.player(this.turn.playerId), 'timeout', "Time's up!");
  }

  async answer(byId, text) {
    const t = this.turn;
    if (this.status !== 'playing' || !t || t.playerId !== byId || t.validating) return;
    const received = Date.now();
    if (received > t.deadline + GRACE_MS) return;
    text = String(text || '').trim().slice(0, 80);
    if (!text) return;
    const p = this.player(byId);
    t.suggest = null;
    t.validating = true;
    t.attempt = text;
    this.update();

    const last = this.chain[this.chain.length - 1];
    const ctx = { gender: this.settings.gender };
    let res;
    try {
      res = t.expecting === 'player'
        ? await this.validator.checkPlayer(text, last.entity, ctx)
        : await this.validator.checkClub(text, last.entity, ctx);
    } catch (e) {
      res = { ok: false, reason: "Couldn't verify that answer, so it can't be accepted." };
    }
    if (!this.turn || this.turn.n !== t.n || this.status !== 'playing') return; // turn moved on
    t.validating = false;

    if (!res.ok) return this.fail(p, 'wrong', res.reason, text);
    if (this.isUsed(res.entity)) return this.fail(p, 'repeat', `${res.entity.name} has already been used in this chain.`, text);
    if (this.mode.obscureOnly && res.obvious) {
      return this.fail(p, 'obvious', `${res.entity.name} ↔ ${last.name} is too obvious for Hard Mode. Find a less famous link!`, text);
    }

    // Small spelling mistake: ask "Did you mean ...?" before counting it (the clock keeps running).
    if (!res.exact && this.settings.typos !== 'auto') {
      t.suggest = { name: res.entity.name, text, res, received };
      this.update();
      return;
    }
    this.accept(p, t, res, text, received);
  }

  confirm(byId, yes) {
    const t = this.turn;
    if (this.status !== 'playing' || !t || t.playerId !== byId || !t.suggest || t.locked) return;
    const s = t.suggest;
    t.suggest = null;
    if (!yes) { this.update(); return; } // let them retype
    if (Date.now() > t.deadline + GRACE_MS) return;
    if (this.isUsed(s.res.entity)) return this.fail(this.player(byId), 'repeat', `${s.res.entity.name} has already been used in this chain.`, s.text);
    this.accept(this.player(byId), t, s.res, s.text, Date.now());
  }

  accept(p, t, res, text, received) {
    // Correct!
    const remaining = Math.max(0, t.deadline - received);
    const speed = Math.round(50 * (remaining / t.duration));
    const obscurity = (3 - Math.min(3, res.fame || 1)) * 25 + (res.obvious ? 0 : 15);
    p.streak += 1;
    const streakBonus = 10 * Math.min(p.streak - 1, 5);
    const points = 100 + speed + obscurity + streakBonus;
    p.score += points;
    p.answers += 1;
    p.correct += 1;
    p.bestStreak = Math.max(p.bestStreak, p.streak);
    this.consecutiveFails = 0;
    this.chain.push({
      type: res.entity.type, name: res.entity.name, key: res.entity.key, entity: res.entity,
      by: p.id, byName: p.name, typed: text, points, source: res.source, at: Date.now(),
    });
    this.markUsed(res.entity);
    this.lastResult = { ok: true, playerId: p.id, text, name: res.entity.name, points, source: res.source, at: Date.now() };
    this.log('ok', `${p.name}: ${res.entity.name} (+${points})`);

    // Dead end? If every club this player played for has been used, nobody can
    // continue from him, so the chain swaps to a fresh starting club. The check
    // can take a few seconds online: if it isn't back by the end of the result
    // pause, play moves on and the swap happens the moment it comes back.
    const n = t.n;
    const link = this.chain.length;
    const check = { done: false, dead: false, used: false };
    if (res.entity.type === 'player') {
      Promise.race([
        this.validator.isDeadEnd(res.entity, (c) => this.isUsed(c), { gender: this.settings.gender, usedClubNames: this.usedClubNames() }),
        new Promise((r) => setTimeout(() => r(false), 15000)),
      ]).catch(() => false).then((dead) => {
        check.done = true; check.dead = dead;
        if (dead && !check.used) this.lateSwap(link, res.entity);
      });
    } else check.done = true;
    this.pauseThen(() => {
      if (this.status !== 'playing' || !this.turn || this.turn.n !== n) return;
      check.used = check.done;
      if (check.done && check.dead) this.swapChain(res.entity);
      if (this.status === 'playing') this.advance();
    });
  }

  // The dead-end check came back after play had moved on: swap now if the
  // chain is still waiting on that player and nobody is mid-answer.
  lateSwap(link, entity) {
    if (this.status !== 'playing' || this.chain.length !== link || !this.turn) return;
    if (this.turn.validating || this.turn.locked) {
      setTimeout(() => this.lateSwap(link, entity), 500);
      return;
    }
    this.swapChain(entity);
    if (this.status === 'playing') this.newTurn(this.turn.playerId); // same player, fresh clock, new club
  }

  usedClubNames() {
    return this.chain.filter((c) => c.type === 'club').map((c) => c.name);
  }

  // A random starting club, avoiding clubs used in this chain and (via the
  // server-wide picker) clubs that started recent games.
  pickClub() {
    let pool = this.validator.startClubs(this.settings.gender, this.settings.difficulty).filter((c) => !this.isUsed(c));
    for (const wider of ['normal', 'wide', 'any']) {
      if (pool.length) break;
      pool = this.validator.startClubs(this.settings.gender, wider).filter((c) => !this.isUsed(c));
    }
    if (!pool.length) return null;
    return this.pickStart ? this.pickStart(pool) : pool[crypto.randomInt(pool.length)];
  }

  // Start a new chain segment from a random unused club.
  swapChain(stuck, why) {
    const club = this.pickClub();
    if (!club) { this.log('swap', `Every club ${stuck.name} played for is used, and there are no fresh clubs left!`); this.finish(); return; }
    const reason = why || `Every club ${stuck.name} played for has been used`;
    this.consecutiveFails = 0;
    this.chain.push({ type: 'club', name: club.name, key: club.key, entity: club, start: true, swap: true, reason, at: Date.now() });
    this.markUsed(club);
    this.swaps = (this.swaps || 0) + 1;
    this.lastSwap = { at: Date.now(), from: stuck.name, to: club.name, reason };
    this.log('swap', `${reason}. New chain from ${club.name}!`);
  }

  pass(byId) {
    const t = this.turn;
    if (this.status !== 'playing' || !t || t.playerId !== byId || t.validating) return;
    this.fail(this.player(byId), 'pass', 'Passed.');
  }

  fail(p, kind, reason, text) {
    if (!p) return;
    clearTimeout(this._timer);
    p.answers += kind === 'timeout' || kind === 'pass' ? 0 : 1;
    p.streak = 0;
    let eliminated = false;
    if (Number.isFinite(p.lives)) {
      p.lives -= 1;
      if (p.lives <= 0) { p.lives = 0; p.eliminated = true; eliminated = true; }
    }
    this.consecutiveFails += 1;
    this.lastResult = { ok: false, playerId: p.id, kind, text: text || null, reason, eliminated, at: Date.now() };
    this.log(kind, `${p.name}: ${reason}${eliminated ? ' — eliminated!' : ''}`);
    if (this.turn) this.turn.locked = true;
    this.update();
    // Safety net: if every player still in has failed on the same link, nobody
    // can continue from it (or the data missed a dead end), so swap the chain.
    // Endless mode keeps its own rule: the match ends there.
    const stuck = this.settings.mode !== 'endless' && this.consecutiveFails >= Math.max(1, this.alive().length);
    this.pauseThen(() => {
      if (this.checkEnd()) return;
      const last = this.chain[this.chain.length - 1];
      if (stuck && last) this.swapChain(last.entity, `Nobody could continue from ${last.name}`);
      if (this.status === 'playing') this.advance();
    });
  }

  pauseThen(fn) {
    clearTimeout(this._timer);
    if (this.turn) this.turn.locked = true;
    this.update();
    this._timer = setTimeout(fn, RESULT_PAUSE);
  }

  advance() {
    if (this.checkEnd()) return;
    const alive = this.alive();
    const curIdx = this.players.findIndex((x) => x.id === (this.turn && this.turn.playerId));
    let next = null;
    for (let k = 1; k <= this.players.length; k++) {
      const cand = this.players[(curIdx + k + this.players.length) % this.players.length];
      if (!cand.eliminated) { next = cand; break; }
    }
    if (!next) next = alive[0];
    this.newTurn(next.id);
  }

  checkEnd() {
    if (this.status !== 'playing') return this.status === 'finished';
    const alive = this.alive();
    const multi = this.players.length > 1;
    let over = false;
    if (this.settings.mode === 'endless') {
      // The chain is dead once every remaining player has failed on the same link.
      over = this.consecutiveFails >= Math.max(1, alive.length) || alive.length === 0;
    } else {
      over = multi ? alive.length <= 1 : alive.length === 0;
    }
    if (!over) return false;
    this.finish();
    return true;
  }

  finish() {
    clearTimeout(this._timer);
    this.status = 'finished';
    this.turn = null;
    const ranked = [...this.players].sort((a, b) => (b.eliminated ? 0 : 1) - (a.eliminated ? 0 : 1) || b.score - a.score);
    let winner;
    if (this.settings.mode === 'endless' || this.players.length === 1) winner = [...this.players].sort((a, b) => b.score - a.score)[0];
    else winner = this.alive()[0] || ranked[0];
    this.winnerId = this.players.length > 1 ? winner.id : null;
    // final placement: winner first, then by elimination order / score
    const order = [winner, ...ranked.filter((p) => p !== winner)];
    order.forEach((p, i) => { p.place = i + 1; });
    this.log('end', this.winnerId ? `${winner.name} wins!` : `Final score: ${winner.score}`);
    this.update();
    this.onFinish && this.onFinish(this);
  }

  rematch(byId) {
    if (byId !== this.hostId || this.status !== 'finished' || this.daily) return;
    // drop disconnected players, promote waiting spectators
    this.players = this.players.filter((p) => p.connected);
    for (const s of this.spectators.values()) {
      if (this.players.length >= this.settings.maxPlayers) break;
      this.players.push({ ...s, connected: true, ...freshStats() });
      this.spectators.delete(s.id);
    }
    this.reset();
    this.update();
  }

  typing(byId) {
    if (this.turn && this.turn.playerId === byId && !this.turn.typing) {
      this.turn.typing = true;
      this.update();
      setTimeout(() => { if (this.turn && this.turn.playerId === byId) { this.turn.typing = false; } }, 1500);
    }
  }

  // ---------- helpers ----------
  markUsed(ent) {
    this.used.add(ent.key);
    if (ent.qid) this.used.add(ent.qid);
    this.used.add((ent.type === 'club' ? 'c:' + clubKey(ent.name) : 'p:' + playerKey(ent.name)));
  }
  isUsed(ent) {
    return this.used.has(ent.key) || (ent.qid && this.used.has(ent.qid)) ||
      this.used.has(ent.type === 'club' ? 'c:' + clubKey(ent.name) : 'p:' + playerKey(ent.name));
  }
  log(kind, text) {
    this.feed.push({ kind, text, at: Date.now() });
    if (this.feed.length > 30) this.feed.shift();
  }
  update() { this.onUpdate && this.onUpdate(this); }

  view() {
    return {
      code: this.code,
      hostId: this.hostId,
      settings: this.settings,
      modeLabel: this.mode.label,
      timerSecs: this.timerSecs,
      obscureOnly: !!this.mode.obscureOnly,
      status: this.status,
      startAt: this.startAt,
      daily: this.daily ? { date: this.daily.date } : null,
      solo: this.solo,
      carriedFrom: this.carriedFrom || null,
      players: this.players.map((p) => ({
        id: p.id, name: p.name, avatar: p.avatar, connected: p.connected,
        lives: Number.isFinite(p.lives) ? p.lives : null, maxLives: Number.isFinite(this.mode.lives) ? this.mode.lives : null,
        score: p.score, eliminated: p.eliminated, streak: p.streak, correct: p.correct, place: p.place || null,
      })),
      spectators: [...this.spectators.values()].map((s) => ({ id: s.id, name: s.name, avatar: s.avatar })),
      chain: this.chain.map((c) => ({ type: c.type, name: c.name, by: c.by || null, byName: c.byName || null, points: c.points || 0, start: !!c.start, swap: !!c.swap, reason: c.reason || null, source: c.source || null })),
      lastSwap: this.lastSwap || null,
      turn: this.turn && {
        n: this.turn.n, playerId: this.turn.playerId, expecting: this.turn.expecting,
        deadline: this.turn.deadline, duration: this.turn.duration,
        validating: this.turn.validating, typing: this.turn.typing, locked: !!this.turn.locked,
        attempt: this.turn.validating ? this.turn.attempt : null,
        suggest: this.turn.suggest ? { name: this.turn.suggest.name, text: this.turn.suggest.text } : null,
      },
      lastResult: this.lastResult || null,
      feed: this.feed.slice(-12),
      winnerId: this.winnerId,
      serverNow: Date.now(),
    };
  }
}

function freshStats() {
  return { lives: 0, score: 0, eliminated: false, streak: 0, bestStreak: 0, answers: 0, correct: 0, place: null };
}

function makeCode(exists) {
  const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += A[crypto.randomInt(A.length)];
    if (!exists(c)) return c;
  }
}

module.exports = { Room, MODES, makeCode, sanitizeSettings };
