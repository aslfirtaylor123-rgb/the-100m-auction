// RoomManager: keeps live rooms in memory, persists every change to SQLite atomically,
// runs server-side timers and pushes lightweight updates to sockets.

import crypto from 'node:crypto';
import { Room } from './engine/room.js';
import { transaction } from './db.js';
import { checkPoolForRoomSize } from './engine/feasibility.js';
import { playerTypes, TYPE_NAME_PLURAL } from './shared/formation.js';
import { DEFAULT_MODE, MODE_BY_ID, isMode } from './shared/modes.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DAY = 24 * 3600 * 1000;

export function normaliseCode(code) {
  return String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
}

export class RoomManager {
  constructor({ db, data, config, now = Date.now, log = console }) {
    this.db = db;
    this.data = data;
    this.config = config;
    this.now = now;
    this.log = log;
    this.rooms = new Map(); // code -> Room
    this.json = new Map(); // code -> last persisted JSON (for rollback)
    this.timers = new Map();
    this.sockets = new Map(); // code -> Set<socket>
    this.io = null;
    this.loadAll();
    this.cleanupTimer = setInterval(() => this.cleanup(), 3600 * 1000);
    this.cleanupTimer.unref?.();
  }

  attach(io) {
    this.io = io;
  }

  loadAll() {
    const rows = this.db.prepare('SELECT code, state FROM rooms').all();
    for (const r of rows) {
      try {
        const state = JSON.parse(r.state);
        if (!isMode(state.mode)) state.mode = state.useDemo ? 'demo' : DEFAULT_MODE; // rooms from before game modes
        const room = new Room(state, { now: this.now });
        room.restoreAfterRestart();
        this.rooms.set(r.code, room);
        this.json.set(r.code, JSON.stringify(room.s));
        this.schedule(room);
      } catch (e) {
        this.log.error?.(`[rooms] could not load ${r.code}: ${e.message}`);
      }
    }
  }

  newCode() {
    for (let i = 0; i < 50; i++) {
      let code = '';
      for (let j = 0; j < 5; j++) code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
      if (!this.rooms.has(code) && !this.db.prepare('SELECT 1 FROM rooms WHERE code = ?').get(code)) return code;
    }
    throw new Error('Could not allocate a room code');
  }

  get(code) {
    return this.rooms.get(normaliseCode(code)) || null;
  }

  settings() {
    return { bidSeconds: this.config.bidSeconds, extendSeconds: this.config.extendSeconds, resultMs: this.config.resultMs, jumpLockMs: this.config.jumpLockMs, leagueKickoffMs: this.config.leagueKickoffMs, leagueMatchdayMs: this.config.leagueMatchdayMs };
  }

  create({ name, team, mode = DEFAULT_MODE, demo = false }) {
    if (demo) mode = 'demo';
    if (!isMode(mode)) return { ok: false, error: 'Pick one of the game modes.', code: 'bad_mode' };
    const code = this.newCode();
    const res = Room.create({ code, name, team, mode, settings: this.settings(), now: this.now });
    if (!res.ok) return res;
    const json = JSON.stringify(res.room.s);
    this.db
      .prepare('INSERT INTO rooms (code, status, state, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(code, res.room.s.status, json, this.now(), this.now());
    this.rooms.set(code, res.room);
    this.json.set(code, json);
    return { ok: true, code, token: res.token, managerId: res.manager.id };
  }

  /** Run a mutation atomically: apply, persist (rolling back memory on failure), broadcast, reschedule. */
  act(code, fn, { light = false } = {}) {
    const room = this.get(code);
    if (!room) return { ok: false, error: 'Room not found.', code: 'no_room' };
    const before = { no: room.s.lot?.no, phase: room.s.lot?.phase, status: room.s.status, paused: room.s.paused };
    let res;
    try {
      res = fn(room);
    } catch (e) {
      this.log.error?.(`[rooms] ${room.code} action failed: ${e.stack || e}`);
      this.rollback(room);
      return { ok: false, error: 'Something went wrong on the server. Nothing was charged.' };
    }
    if (!res?.ok || res.duplicate) return res;
    const sale = room.lastSale;
    room.lastSale = null;
    if (!this.persist(room, sale)) return { ok: false, error: "The server couldn't save that. Nothing changed; please try again." };
    const structural =
      !light ||
      room.s.lot?.no !== before.no ||
      room.s.lot?.phase !== before.phase ||
      room.s.status !== before.status ||
      room.s.paused !== before.paused;
    if (structural) this.broadcastRoom(room);
    else this.broadcastLot(room, res.entry);
    this.schedule(room);
    return res;
  }

  rollback(room) {
    const prev = this.json.get(room.code);
    if (prev) room.s = JSON.parse(prev);
    room.lastSale = null;
  }

  persist(room, sale) {
    const json = JSON.stringify(room.s);
    try {
      transaction(this.db, () => {
        this.db.prepare('UPDATE rooms SET status = ?, state = ?, updated_at = ? WHERE code = ?').run(room.s.status, json, this.now(), room.code);
        if (sale) {
          this.db
            .prepare('INSERT INTO sales (room_code, lot_no, player_id, manager_id, price, at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(room.code, sale.lotNo, sale.playerId, sale.managerId, sale.price, this.now());
        }
      });
      this.json.set(room.code, json);
      return true;
    } catch (e) {
      this.log.error?.(`[rooms] persist failed for ${room.code}: ${e.message}`);
      this.rollback(room);
      return false;
    }
  }

  schedule(room) {
    clearTimeout(this.timers.get(room.code));
    const at = room.nextWakeAt();
    if (at === null || at === undefined) return;
    const t = setTimeout(() => this.onTimer(room.code), Math.max(0, at - this.now()) + 5);
    t.unref?.();
    this.timers.set(room.code, t);
  }

  onTimer(code) {
    const room = this.get(code);
    if (!room) return;
    const res = this.act(code, (r) => (r.tick() ? { ok: true } : { ok: false }));
    if (!res?.ok) this.schedule(room);
  }

  // ---------- sockets ----------
  addSocket(code, socket) {
    if (!this.sockets.has(code)) this.sockets.set(code, new Set());
    this.sockets.get(code).add(socket);
    this.broadcastPresence(code);
  }

  removeSocket(code, socket) {
    this.sockets.get(code)?.delete(socket);
    this.broadcastPresence(code);
  }

  online(code) {
    const ids = new Set();
    for (const s of this.sockets.get(code) || []) ids.add(s.data.managerId);
    return [...ids];
  }

  broadcastPresence(code) {
    this.io?.to(`room:${code}`).emit('presence', { online: this.online(code), t: this.now() });
  }

  /** Lobby-only: every mode's status (for the selector) and a room-size check for the chosen one. */
  lobbyExtras(room) {
    if (room.s.status !== 'lobby') return {};
    const modes = this.data.modesSummary();
    const mode = room.s.mode || DEFAULT_MODE;
    const st = modes.find((m) => m.id === mode);
    const ready = room.s.managers.filter((m) => m.ready).length;
    const size = Math.max(2, ready);
    let poolCheck;
    if (!st?.available) poolCheck = { managers: size, ok: false, reason: st?.reason || 'This mode is not available.', shortages: [] };
    else if (st.maxManagers >= size) poolCheck = { managers: size, ok: true, shortages: [] };
    else {
      const pool = this.data.pool({ mode });
      const players = Object.fromEntries(pool.players.map((p) => [p.id, p]));
      const ids = pool.players.filter((p) => playerTypes(p).length).map((p) => p.id);
      const check = checkPoolForRoomSize(players, ids, size);
      poolCheck = {
        managers: size,
        ok: check.ok,
        maxManagers: st.maxManagers,
        reason: check.ok ? '' : `${MODE_BY_ID[mode].short} can fill legal XIs for up to ${st.maxManagers} managers, not ${size}.`,
        shortages: check.shortages.map((s) => ({ ...s, label: TYPE_NAME_PLURAL[s.type] })),
      };
    }
    return { modes, modeStatus: st || null, dataPreview: st?.available || st?.count ? st : null, poolCheck };
  }

  roomPayload(room) {
    return { ...room.publicView(), ...this.lobbyExtras(room), online: this.online(room.code), t: this.now() };
  }

  catalogue(room) {
    if (room.s.status === 'lobby') return null;
    return {
      code: room.code,
      startedAt: room.s.startedAt,
      showPhotos: this.config.showPhotos && !room.s.dataMeta?.isDemo,
      players: room.s.ranking.map((id) => {
        const p = room.s.players[id];
        return {
          id: p.id, name: p.name, fullName: p.fullName, club: p.club, clubName: p.clubName, points: p.points, minutes: p.minutes,
          rank: p.rank, positions: p.positions, photo: p.photo || null, era: p.era || null, rating: p.rating ?? null,
        };
      }),
    };
  }

  sendYou(room, socket) {
    socket.emit('you', { ...room.youView(socket.data.managerId), t: this.now() });
  }

  /** Players are sent once per socket per game, always before any state that refers to them. */
  ensureCatalogue(room, socket) {
    if (room.s.status === 'lobby' || socket.data.catalogueFor === room.s.startedAt) return;
    socket.data.catalogueFor = room.s.startedAt;
    socket.emit('catalogue', this.catalogue(room));
  }

  broadcastRoom(room) {
    const payload = this.roomPayload(room);
    const sockets = this.sockets.get(room.code) || new Set();
    for (const s of sockets) {
      if (room.s.status !== 'lobby' && !room.manager(s.data.managerId)) {
        // Joined the lobby but wasn't ready when the host started: tell them plainly.
        sockets.delete(s);
        s.emit('auth_error', {
          title: "You're not in this game",
          error: "The host started the auction before you tapped I'm ready, so the game began without you. Ask the host to set up a new room and tap I'm ready before they start.",
        });
        s.disconnect(true);
        continue;
      }
      this.ensureCatalogue(room, s);
      s.emit('room', payload);
      this.sendYou(room, s);
    }
  }

  broadcastLot(room, entry) {
    const payload = { lot: room.lotView(), activity: entry ? [entry] : [], t: this.now() };
    for (const s of this.sockets.get(room.code) || []) {
      s.emit('lot', payload);
      this.sendYou(room, s);
    }
  }

  // ---------- housekeeping ----------
  cleanup() {
    const now = this.now();
    for (const [code, room] of this.rooms) {
      const age = now - (room.s.updatedAt || room.s.createdAt);
      const expired =
        (room.s.status === 'lobby' && age > 3 * DAY) ||
        (room.s.status === 'auction' && age > 7 * DAY) ||
        (room.s.status === 'finished' && age > 60 * DAY);
      if (expired && !(this.sockets.get(code)?.size > 0)) {
        clearTimeout(this.timers.get(code));
        this.rooms.delete(code);
        this.json.delete(code);
        this.db.prepare('DELETE FROM rooms WHERE code = ?').run(code);
        this.db.prepare('DELETE FROM sales WHERE room_code = ?').run(code);
      }
    }
  }

  stop() {
    clearInterval(this.cleanupTimer);
    for (const t of this.timers.values()) clearTimeout(t);
  }
}
