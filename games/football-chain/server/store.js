// Tiny JSON-file persistence for profiles, match history, leaderboards and daily scores.
// Writes are debounced and atomic (write temp file, then rename).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

class Store {
  constructor(file) {
    this.file = file;
    this.data = { users: {}, matches: [], daily: {} };
    try { Object.assign(this.data, JSON.parse(fs.readFileSync(file, 'utf8'))); } catch {}
  }

  save() {
    if (this._t) return;
    this._t = setTimeout(() => {
      this._t = null;
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        const tmp = this.file + '.tmp';
        fs.writeFileSync(tmp, JSON.stringify(this.data));
        fs.renameSync(tmp, this.file);
      } catch (e) { console.error('store save failed', e.message); }
    }, 1000);
  }

  // Anonymous identities: the client keeps {id, token}; the token proves ownership.
  identify(id, token, name, avatar) {
    let u = id && this.data.users[id];
    if (!u || u.token !== token) {
      id = crypto.randomBytes(8).toString('hex');
      token = crypto.randomBytes(16).toString('hex');
      u = this.data.users[id] = {
        id, token, name: 'Player', avatar: { color: 0, kit: 10 }, created: Date.now(),
        games: 0, wins: 0, points: 0, answers: 0, correct: 0, bestChain: 0, bestScore: 0, dailyBest: {},
      };
    }
    if (name) u.name = cleanName(name);
    if (avatar) u.avatar = { color: clampInt(avatar.color, 0, 11), kit: clampInt(avatar.kit, 1, 99) };
    u.lastSeen = Date.now();
    this.save();
    return u;
  }

  publicUser(u) {
    if (!u) return null;
    return {
      id: u.id, name: u.name, avatar: u.avatar, games: u.games, wins: u.wins, points: u.points,
      answers: u.answers, correct: u.correct, bestChain: u.bestChain, bestScore: u.bestScore,
      winRate: u.games ? Math.round((u.wins / u.games) * 100) : 0,
      accuracy: u.answers ? Math.round((u.correct / u.answers) * 100) : 0,
    };
  }

  recordMatch(match, perPlayer) {
    this.data.matches.unshift(match);
    if (this.data.matches.length > 2000) this.data.matches.length = 2000;
    for (const p of perPlayer) {
      const u = this.data.users[p.id];
      if (!u) continue;
      u.games += 1;
      if (p.won) u.wins += 1;
      u.points += p.score;
      u.answers += p.answers;
      u.correct += p.correct;
      u.bestChain = Math.max(u.bestChain, p.bestStreak);
      u.bestScore = Math.max(u.bestScore, p.score);
    }
    this.save();
  }

  recordDaily(date, user, score, length) {
    const board = (this.data.daily[date] = this.data.daily[date] || {});
    const prev = board[user.id];
    if (!prev || score > prev.score) board[user.id] = { id: user.id, name: user.name, avatar: user.avatar, score, length, at: Date.now() };
    if (prev) board[user.id].attempts = (prev.attempts || 1) + 1; else board[user.id].attempts = 1;
    // keep only the last 30 days
    const keys = Object.keys(this.data.daily).sort();
    while (keys.length > 30) delete this.data.daily[keys.shift()];
    this.save();
  }

  // Solo runs: everyone's best single run, all time.
  recordSolo(user, score, length) {
    const board = (this.data.solo = this.data.solo || {});
    const prev = board[user.id];
    user.soloBest = Math.max(user.soloBest || 0, score);
    if (!prev || score > prev.score) board[user.id] = { id: user.id, name: user.name, avatar: user.avatar, score, length, at: Date.now() };
    const ids = Object.keys(board);
    if (ids.length > 500) {
      for (const id of ids.sort((a, b) => board[a].score - board[b].score).slice(0, ids.length - 500)) delete board[id];
    }
    this.save();
  }

  soloBoard() {
    return Object.values(this.data.solo || {}).sort((a, b) => b.score - a.score || b.length - a.length).slice(0, 50);
  }

  dailyBoard(date) {
    return Object.values(this.data.daily[date] || {}).sort((a, b) => b.score - a.score || b.length - a.length).slice(0, 50);
  }

  leaderboard(by = 'points') {
    const users = Object.values(this.data.users).filter((u) => u.games > 0);
    const val = {
      points: (u) => u.points,
      wins: (u) => u.wins,
      winrate: (u) => (u.games >= 5 ? u.wins / u.games : -1),
      chain: (u) => u.bestChain,
    }[by] || ((u) => u.points);
    return users.filter((u) => val(u) >= 0).sort((a, b) => val(b) - val(a)).slice(0, 50).map((u) => this.publicUser(u));
  }

  history(userId, limit = 20) {
    return this.data.matches.filter((m) => m.players.some((p) => p.id === userId)).slice(0, limit);
  }
}

function cleanName(s) {
  const n = String(s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16);
  return n || 'Player';
}
function clampInt(v, lo, hi) {
  v = Math.round(Number(v));
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;
}

module.exports = { Store, cleanName };
