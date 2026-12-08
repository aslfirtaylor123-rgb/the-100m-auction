// The authoritative game state machine for one room. Pure logic: no sockets, no timers,
// no database. The RoomManager calls these methods one at a time (Node is single
// threaded, so each call is atomic), persists the state, then broadcasts.

import crypto from 'node:crypto';
import {
  SLOT_IDS, SQUAD_SIZE, TYPE_NAME, TYPE_NAME_PLURAL, SLOT_BY_ID,
  emptySquad, placePlayer, moveInSquad, squadCount, playerTypes, canPlaySlot,
} from '../shared/formation.js';
import { fmtM } from '../shared/money.js';
import { checkRoomFeasibility, checkPoolForRoomSize } from './feasibility.js';
import { DEFAULT_MODE, MODE_BY_ID, isMode } from '../shared/modes.js';
import { buildSeason, leagueTable, topScorers } from './league.js';

export const MIN_MANAGERS = 2;
export const MAX_MANAGERS = 10;
export const BUDGET = 100;
const ACTIVITY_KEEP = 80;
const OPS_KEEP = 40;

export const hashToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const newToken = () => crypto.randomBytes(24).toString('base64url');
const newId = () => crypto.randomBytes(6).toString('hex');
const cryptoRandom = () => crypto.randomInt(0, 2 ** 32) / 2 ** 32;

function cleanText(s, max) {
  return String(s ?? '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

const fail = (error, code = 'invalid') => ({ ok: false, error, code });

export class Room {
  constructor(state, { now = Date.now, random = cryptoRandom } = {}) {
    this.s = state;
    this.now = now;
    this.random = random;
  }

  static create({ code, name, team, settings, mode = DEFAULT_MODE, now = Date.now, random }) {
    const state = {
      v: 1,
      code,
      mode: isMode(mode) ? mode : DEFAULT_MODE, // chosen by the host in the lobby; locked at start
      createdAt: now(),
      updatedAt: now(),
      status: 'lobby', // lobby | auction | finished
      hostId: null,
      settings: { budget: BUDGET, bidSeconds: 15, extendSeconds: 5, resultMs: 3000, jumpLockMs: 2000, leagueKickoffMs: 5000, leagueMatchdayMs: 6000, ...settings },
      managers: [],
      dataMeta: null,
      players: {},
      ranking: [],
      draw: [],
      aside: [],
      sold: {},
      lot: null,
      lotNo: 0,
      paused: false,
      activity: [],
      seq: 0,
      ops: {},
      claims: {},
      startedAt: null,
      finishedAt: null,
      stuck: null,
      votes: {}, // voterId -> managerId whose XI they think is best
      votesRevealed: false,
      league: null, // mini league, built when the votes are revealed
    };
    const room = new Room(state, { now, random });
    const res = room.join({ name, team });
    if (!res.ok) return res;
    state.hostId = res.manager.id;
    res.manager.ready = true;
    return { ok: true, room, manager: res.manager, token: res.token };
  }

  get code() {
    return this.s.code;
  }

  // ---------- helpers ----------
  manager(id) {
    return this.s.managers.find((m) => m.id === id) || null;
  }
  isHost(id) {
    return this.s.hostId === id;
  }
  count(m) {
    return squadCount(m.squad);
  }
  isComplete(m) {
    return this.count(m) >= SQUAD_SIZE;
  }
  emptySlots(m) {
    return SQUAD_SIZE - this.count(m);
  }
  /** Leave at least £1m for every slot that would still be empty after this purchase. */
  maxBid(m) {
    const empty = this.emptySlots(m);
    if (empty <= 0) return 0;
    return Math.max(0, m.balance - (empty - 1));
  }
  nextBid() {
    return this.s.lot ? this.s.lot.price + 1 : 1;
  }
  player(id) {
    return this.s.players[id];
  }
  /** Every player still obtainable this game: unseen, set aside, or on the block. */
  poolIds() {
    const ids = [...this.s.draw, ...this.s.aside];
    if (this.s.lot && this.s.lot.phase === 'bidding') ids.push(this.s.lot.playerId);
    return ids;
  }
  log(kind, text, extra = {}) {
    const entry = { seq: ++this.s.seq, at: this.now(), kind, text, ...extra };
    this.s.activity.push(entry);
    if (this.s.activity.length > ACTIVITY_KEEP) this.s.activity.splice(0, this.s.activity.length - ACTIVITY_KEEP);
    return entry;
  }
  touch() {
    this.s.updatedAt = this.now();
  }

  // ---------- identity & lobby ----------
  join({ name, team }) {
    const cleanName = cleanText(name, 20);
    const cleanTeam = cleanText(team, 28);
    if (!cleanName) return fail('Enter a display name.');
    if (!cleanTeam) return fail('Enter a team name.');
    if (this.s.status !== 'lobby') return fail('This auction has already started, so the room is locked.', 'locked');
    if (this.s.managers.length >= MAX_MANAGERS) return fail('This room is full (10 managers).', 'full');
    if (this.s.managers.some((m) => m.name.toLowerCase() === cleanName.toLowerCase())) {
      return fail('Someone in this room already has that name.', 'name_taken');
    }
    const token = newToken();
    const manager = {
      id: newId(),
      name: cleanName,
      team: cleanTeam,
      ready: false,
      tokenHash: hashToken(token),
      balance: this.s.settings.budget,
      squad: emptySquad(),
      purchases: [],
      joinedAt: this.now(),
    };
    this.s.managers.push(manager);
    this.log('join', `${manager.name} joined as ${manager.team}`, { managerId: manager.id });
    this.touch();
    return { ok: true, manager, token };
  }

  authenticate(token) {
    if (!token) return null;
    const h = hashToken(token);
    return this.s.managers.find((m) => m.tokenHash && crypto.timingSafeEqual(Buffer.from(m.tokenHash), Buffer.from(h))) || null;
  }

  /** Host can mint a one-time link that moves a seat to a new device. */
  createClaim(byId, managerId) {
    if (!this.isHost(byId)) return fail('Only the host can do that.');
    const m = this.manager(managerId);
    if (!m) return fail('Unknown manager.');
    for (const [c, v] of Object.entries(this.s.claims)) if (v.managerId === managerId || v.expiresAt < this.now()) delete this.s.claims[c];
    const claim = crypto.randomBytes(9).toString('base64url');
    this.s.claims[claim] = { managerId, expiresAt: this.now() + 30 * 60 * 1000 };
    this.touch();
    return { ok: true, claim };
  }

  redeemClaim(claim) {
    const c = this.s.claims[claim];
    if (!c || c.expiresAt < this.now()) return fail('That rejoin link has expired or was already used.');
    delete this.s.claims[claim];
    const m = this.manager(c.managerId);
    if (!m) return fail('That seat no longer exists.');
    const token = newToken();
    m.tokenHash = hashToken(token);
    this.log('rejoin', `${m.name} moved to a new device`, { managerId: m.id });
    this.touch();
    return { ok: true, manager: m, token };
  }

  setReady(id, ready) {
    const m = this.manager(id);
    if (!m) return fail('Unknown manager.');
    if (this.s.status !== 'lobby') return fail('The auction has already started.');
    m.ready = !!ready;
    this.touch();
    return { ok: true };
  }

  kick(byId, targetId) {
    if (!this.isHost(byId)) return fail('Only the host can remove managers.');
    if (this.s.status !== 'lobby') return fail('Seats are locked once the auction starts.');
    if (byId === targetId) return fail("You can't remove yourself.");
    const m = this.manager(targetId);
    if (!m) return fail('Unknown manager.');
    this.s.managers = this.s.managers.filter((x) => x.id !== targetId);
    this.log('leave', `${m.name} was removed by the host`, { managerId: m.id });
    this.touch();
    return { ok: true };
  }

  leave(id) {
    const m = this.manager(id);
    if (!m) return fail('Unknown manager.');
    if (this.s.status !== 'lobby') return fail('Seats are locked once the auction starts.');
    if (this.isHost(id)) return fail("The host can't leave the lobby. Just close the room.");
    this.s.managers = this.s.managers.filter((x) => x.id !== id);
    this.log('leave', `${m.name} left`, { managerId: id });
    this.touch();
    return { ok: true };
  }

  /** Host-only, lobby-only. Changing mode clears everyone else's ready state. */
  setMode(byId, modeId) {
    if (!this.manager(byId)) return fail('Unknown manager.');
    if (!this.isHost(byId)) return fail('Only the host can change the game mode.', 'not_host');
    if (this.s.status !== 'lobby') return fail('The game mode is locked once the auction starts.', 'locked');
    if (!isMode(modeId)) return fail('Unknown game mode.', 'bad_mode');
    if (this.s.mode === modeId) return { ok: true };
    this.s.mode = modeId;
    let cleared = 0;
    for (const m of this.s.managers) {
      if (m.id !== this.s.hostId && m.ready) {
        m.ready = false;
        cleared++;
      }
    }
    this.log('mode', `The host switched the game to ${MODE_BY_ID[modeId].name}.${cleared ? " Everyone needs to tap I'm ready again." : ''}`, { mode: modeId });
    this.touch();
    return { ok: true, cleared };
  }

  // ---------- starting ----------
  /**
   * @param {string} byId
   * @param {{meta:object, players:Array<object>}} snapshot ranked list (best first), frozen into the room
   */
  start(byId, snapshot) {
    if (!this.isHost(byId)) return fail('Only the host can start the auction.');
    if (this.s.status !== 'lobby') return fail('The auction has already started.');
    const ready = this.s.managers.filter((m) => m.ready);
    if (ready.length < MIN_MANAGERS) return fail(`You need at least ${MIN_MANAGERS} ready managers to start.`);
    if (ready.length > MAX_MANAGERS) return fail(`A room can have at most ${MAX_MANAGERS} managers.`);
    if (!snapshot || !snapshot.players?.length) return fail('No player data is available yet.');
    const mode = this.s.mode || DEFAULT_MODE;
    if (snapshot.meta?.mode && snapshot.meta.mode !== mode) {
      return fail(`That player pool belongs to a different game mode. Expected ${MODE_BY_ID[mode].name}.`, 'wrong_pool');
    }

    const players = {};
    for (const p of snapshot.players) players[p.id] = p;
    const ids = snapshot.players.map((p) => p.id);
    const unplayable = ids.filter((id) => !playerTypes(players[id]).length);
    const poolIds = ids.filter((id) => playerTypes(players[id]).length);
    const check = checkPoolForRoomSize(players, poolIds, ready.length);
    if (!check.ok) {
      const parts = check.shortages.map(
        (s) => `${TYPE_NAME_PLURAL[s.type]}: ${s.needed} needed, ${s.eligible} eligible (short by ${s.missing})`,
      );
      return { ok: false, code: 'pool_short', shortages: check.shortages, error: `This player pool can't give ${ready.length} managers a legal XI. ${parts.join('; ')}.` };
    }

    const dropped = this.s.managers.filter((m) => !m.ready);
    this.s.managers = ready;
    for (const m of this.s.managers) {
      m.balance = this.s.settings.budget;
      m.squad = emptySquad();
      m.purchases = [];
    }
    this.s.players = players;
    this.s.ranking = ids;
    this.s.dataMeta = { ...snapshot.meta, mode, modeName: MODE_BY_ID[mode].name, modeKind: MODE_BY_ID[mode].kind, unplayable: unplayable.length };
    this.s.draw = this.shuffle(poolIds);
    this.s.aside = [];
    this.s.sold = {};
    this.s.status = 'auction';
    this.s.startedAt = this.now();
    this.s.claims = {};
    for (const m of dropped) this.log('leave', `${m.name} wasn't ready and was left out`, { managerId: m.id });
    this.log('start', `The transfer window is open: ${MODE_BY_ID[mode].name}, ${ready.length} managers. Seats and the player pool are now locked.`);
    this.startNextLot();
    this.touch();
    return { ok: true };
  }

  shuffle(arr) {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }

  // ---------- eligibility ----------
  /** Can manager m legally buy player pid right now? Returns {ok, reason}. */
  eligibilityFor(m, pid, poolIds) {
    if (this.isComplete(m)) return { ok: false, code: 'complete', reason: 'Your XI is complete.' };
    const p = this.player(pid);
    if (!placePlayer(m.squad, this.s.players, pid)) {
      const full = [...new Set(SLOT_IDS.filter((s) => canPlaySlot(p, s)).map((s) => SLOT_BY_ID[s].label))];
      return {
        ok: false,
        code: 'nofit',
        reason: `Doesn't fit your XI: your ${full.join(' and ')} ${full.length > 1 || full[0] === 'CB' || full[0] === 'CM' ? 'slots are' : 'slot is'} full.`,
      };
    }
    const feas = checkRoomFeasibility({
      managers: this.s.managers,
      players: this.s.players,
      poolIds,
      extra: { managerId: m.id, playerId: pid },
      priorityManagerId: m.id,
    });
    if (feas.ok) return { ok: true, reason: '' };
    const others = feas.short.filter((x) => x.managerId !== m.id);
    if (others.length) {
      const t = others[0].type;
      const plural = others.length > 1 || others[0].missing > 1;
      return {
        ok: false,
        code: 'room',
        reason: plural ? `Other teams need the remaining eligible ${TYPE_NAME_PLURAL[t]}.` : `Another team needs the last eligible ${TYPE_NAME[t]}.`,
      };
    }
    const own = feas.short[0];
    return { ok: false, code: 'self', reason: `Signing him would leave no eligible ${TYPE_NAME[own.type]} for your XI.` };
  }

  /** Signature-cached check used when choosing the next reveal. */
  makeBuyableCheck() {
    const pool = this.poolIds();
    const unfinished = this.s.managers.filter((m) => !this.isComplete(m));
    const cache = new Map();
    return (pid) => {
      const key = playerTypes(this.player(pid)).sort().join(',');
      if (!key) return false;
      if (cache.has(key)) return cache.get(key);
      const ok = unfinished.some((m) => this.eligibilityFor(m, pid, pool).ok);
      cache.set(key, ok);
      return ok;
    };
  }

  needsKeeper(m) {
    if (this.s.players && m.squad.GK) return false;
    return !Object.values(m.squad).some((pid) => pid && canPlaySlot(this.player(pid), 'GK'));
  }

  /** Choose the next player to reveal. Mutates draw/aside (removes the pick). */
  pickNext() {
    const unfinished = this.s.managers.filter((m) => !this.isComplete(m));
    if (!unfinished.length) return null;
    const isKeeper = (pid) => canPlaySlot(this.player(pid), 'GK');

    // Towards the end: if everyone left still needs a keeper, go straight to keepers.
    const allNeedKeeper = unfinished.every((m) => this.needsKeeper(m));
    const nearEnd = unfinished.every((m) => this.emptySlots(m) <= 3) || unfinished.some((m) => this.emptySlots(m) === 1);
    let buyable = this.makeBuyableCheck();
    const take = (pid) => {
      this.s.draw = this.s.draw.filter((x) => x !== pid);
      this.s.aside = this.s.aside.filter((x) => x !== pid);
      return pid;
    };
    if (allNeedKeeper && nearEnd) {
      const pid = [...this.s.draw, ...this.shuffle(this.s.aside)].find((id) => isKeeper(id) && buyable(id));
      if (pid) return { pid: take(pid), forcedKeeper: true };
    }
    let pid = this.s.draw.find(buyable);
    if (!pid && this.s.aside.length) {
      // Nobody left unseen that anyone can buy: unsold players return to the draw.
      this.s.draw = [...this.s.draw, ...this.shuffle(this.s.aside)];
      this.s.aside = [];
      this.log('info', 'Unsold players are back in the draw');
      buyable = this.makeBuyableCheck();
      pid = this.s.draw.find(buyable);
    }
    return pid ? { pid: take(pid), forcedKeeper: false } : null;
  }

  startNextLot() {
    const pick = this.pickNext();
    if (!pick) {
      this.s.lot = null;
      this.s.stuck = 'No remaining player can be bought by an unfinished team.';
      this.log('info', this.s.stuck);
      return;
    }
    const { pid } = pick;
    this.s.lotNo += 1;
    const now = this.now();
    this.s.lot = {
      no: this.s.lotNo,
      playerId: pid,
      phase: 'bidding',
      price: 0,
      leaderId: null,
      passed: [],
      bids: [],
      openedAt: now,
      deadline: now + this.s.settings.bidSeconds * 1000,
      remainingMs: null,
      resultUntil: null,
      result: null,
      eligible: {},
    };
    const pool = this.poolIds();
    for (const m of this.s.managers) this.s.lot.eligible[m.id] = this.eligibilityFor(m, pid, pool);
    if (pick.forcedKeeper) this.log('info', 'Everyone still needs a keeper, so keepers come next');
  }

  // ---------- bidding ----------
  remember(mid, opId, res) {
    if (!opId) return res;
    const list = (this.s.ops[mid] ||= []);
    list.push([String(opId).slice(0, 64), { ok: res.ok, error: res.error, code: res.code }]);
    if (list.length > OPS_KEEP) list.splice(0, list.length - OPS_KEEP);
    return res;
  }
  recalled(mid, opId) {
    if (!opId) return null;
    const hit = (this.s.ops[mid] || []).find(([id]) => id === String(opId).slice(0, 64));
    return hit ? { ...hit[1], duplicate: true } : null;
  }

  liveLotGuard(mid, lotNo) {
    if (this.s.status !== 'auction') return fail("The auction isn't running.");
    if (this.s.paused) return fail('The auction is paused.', 'paused');
    const lot = this.s.lot;
    if (!lot || lot.no !== lotNo || lot.phase !== 'bidding') return fail("That player's auction has already finished.", 'stale');
    const m = this.manager(mid);
    if (!m) return fail('Unknown manager.');
    return null;
  }

  bid(mid, { lotNo, amount, opId } = {}) {
    const dup = this.recalled(mid, opId);
    if (dup) return dup;
    const guard = this.liveLotGuard(mid, lotNo);
    if (guard) return this.remember(mid, opId, guard);
    const lot = this.s.lot;
    const m = this.manager(mid);
    const p = this.player(lot.playerId);
    if (this.isComplete(m)) return this.remember(mid, opId, fail('Your XI is complete.'));
    if (lot.leaderId === mid) return this.remember(mid, opId, fail("You're already the highest bidder.", 'leader'));
    if (lot.passed.includes(mid)) return this.remember(mid, opId, fail("You've passed on this player.", 'passed'));
    if (!Number.isInteger(amount) || amount < 1) return this.remember(mid, opId, fail('Bids must be whole £1m amounts.'));
    if (lot.lockedUntil && this.now() < lot.lockedUntil) {
      const leader = this.manager(lot.leaderId);
      return this.remember(mid, opId, fail(`${leader?.name || 'Someone'} just jumped to ${fmtM(lot.price)}. Bidding reopens in a moment.`, 'jump_lock'));
    }
    const next = this.nextBid();
    if (amount < next) {
      // A stale tap: the price moved before this reached us. Never bump it silently.
      return this.remember(mid, opId, fail(`${this.manager(lot.leaderId)?.name || 'Someone'} has already bid ${fmtM(lot.price)}. Next bid is ${fmtM(next)}.`, 'outbid'));
    }
    const elig = lot.eligible[mid];
    if (!elig?.ok) return this.remember(mid, opId, fail(elig?.reason || "You can't bid on this player.", 'ineligible'));
    const max = this.maxBid(m);
    if (amount > max) return this.remember(mid, opId, fail(this.budgetReason(m), 'budget'));

    const now = this.now();
    const isJump = amount > next;
    lot.price = amount;
    lot.leaderId = mid;
    lot.bids.push({ managerId: mid, amount, at: now, jump: isJump });
    const extendMs = this.s.settings.extendSeconds * 1000;
    if (lot.deadline - now < extendMs) lot.deadline = now + extendMs;
    const lockMs = this.s.settings.jumpLockMs ?? 2000;
    if (isJump && lockMs > 0) {
      // A jump bid freezes bidding briefly so everyone sees the new price,
      // and leaves at least the usual late-bid window once bidding reopens.
      lot.lockedUntil = now + lockMs;
      lot.deadline = Math.max(lot.deadline, lot.lockedUntil + extendMs);
    }
    const entry = this.log('bid', `${m.name} ${isJump ? 'jumped to' : 'bid'} ${fmtM(amount)} for ${p.name}`, { managerId: mid, playerId: p.id, amount, jump: isJump });
    this.checkEarlyFinish();
    this.touch();
    return this.remember(mid, opId, { ok: true, entry });
  }

  budgetReason(m) {
    const max = this.maxBid(m);
    const others = this.emptySlots(m) - 1;
    if (others <= 0) return `Your max bid is ${fmtM(max)}: that's all you have left.`;
    return `Your max bid is ${fmtM(max)}: you must keep £1m for each of your ${others} other empty slot${others === 1 ? '' : 's'}.`;
  }

  pass(mid, { lotNo, opId } = {}) {
    const dup = this.recalled(mid, opId);
    if (dup) return dup;
    const guard = this.liveLotGuard(mid, lotNo);
    if (guard) return this.remember(mid, opId, guard);
    const lot = this.s.lot;
    const m = this.manager(mid);
    if (lot.leaderId === mid) return this.remember(mid, opId, fail("You're the highest bidder, so you can't withdraw.", 'leader'));
    if (lot.passed.includes(mid)) return this.remember(mid, opId, { ok: true });
    lot.passed.push(mid);
    const entry = this.log('pass', `${m.name} passed`, { managerId: mid, playerId: lot.playerId });
    this.checkEarlyFinish();
    this.touch();
    return this.remember(mid, opId, { ok: true, entry });
  }

  /** Managers who could still make the next bid. */
  activeChallengers() {
    const lot = this.s.lot;
    const next = lot.price + 1;
    return this.s.managers.filter(
      (m) =>
        m.id !== lot.leaderId &&
        !this.isComplete(m) &&
        !lot.passed.includes(m.id) &&
        lot.eligible[m.id]?.ok &&
        this.maxBid(m) >= next,
    );
  }

  checkEarlyFinish() {
    const lot = this.s.lot;
    if (!lot || lot.phase !== 'bidding') return;
    if (this.activeChallengers().length) return;
    if (lot.leaderId) this.sell();
    else this.unsold('passed');
  }

  sell() {
    const lot = this.s.lot;
    const m = this.manager(lot.leaderId);
    const p = this.player(lot.playerId);
    const squad = placePlayer(m.squad, this.s.players, p.id);
    if (!squad) throw new Error(`Invariant broken: ${p.name} no longer fits ${m.name}'s XI`);
    m.squad = squad;
    m.balance -= lot.price;
    m.purchases.push({ playerId: p.id, price: lot.price, lotNo: lot.no, at: this.now() });
    this.s.sold[p.id] = { managerId: m.id, price: lot.price, lotNo: lot.no };
    const text = `${p.name} sold to ${m.name} for ${fmtM(lot.price)}`;
    this.finishLot({ type: 'sold', managerId: m.id, price: lot.price, text });
    this.log('sold', text, { managerId: m.id, playerId: p.id, amount: lot.price });
    this.lastSale = { lotNo: lot.no, playerId: p.id, managerId: m.id, price: lot.price };
  }

  unsold(why) {
    const lot = this.s.lot;
    const p = this.player(lot.playerId);
    this.s.aside.push(p.id);
    const text = `No bids for ${p.name}`;
    this.finishLot({ type: 'unsold', why, text });
    this.log('unsold', text, { playerId: p.id });
  }

  finishLot(result) {
    const lot = this.s.lot;
    lot.phase = 'result';
    lot.result = result;
    lot.deadline = null;
    lot.resultUntil = this.now() + this.s.settings.resultMs;
  }

  /** Called by the timer. Returns true if anything changed. */
  tick() {
    if (this.s.status === 'finished') return this.leagueTick();
    if (this.s.status !== 'auction' || this.s.paused) return false;
    const lot = this.s.lot;
    if (!lot) return false;
    const now = this.now();
    if (lot.phase === 'bidding' && now >= lot.deadline) {
      if (lot.leaderId) this.sell();
      else this.unsold('time');
      this.touch();
      return true;
    }
    if (lot.phase === 'result' && now >= lot.resultUntil) {
      this.advance();
      this.touch();
      return true;
    }
    return false;
  }

  advance() {
    if (this.s.managers.every((m) => this.isComplete(m))) {
      this.s.status = 'finished';
      this.s.finishedAt = this.now();
      this.s.lot = null;
      this.s.draw = [];
      this.log('finish', 'Full time! Every manager has a legal XI.');
      return;
    }
    this.startNextLot();
  }

  nextWakeAt() {
    if (this.s.status === 'finished') return this.s.league && !this.s.league.done ? this.s.league.nextAt : null;
    if (this.s.status !== 'auction' || this.s.paused || !this.s.lot) return null;
    return this.s.lot.phase === 'bidding' ? this.s.lot.deadline : this.s.lot.resultUntil;
  }

  // ---------- host controls ----------
  pause(byId) {
    if (!this.isHost(byId)) return fail('Only the host can pause.');
    if (this.s.status !== 'auction') return fail("The auction isn't running.");
    if (this.s.paused) return { ok: true };
    const lot = this.s.lot;
    const now = this.now();
    this.s.paused = true;
    if (lot) {
      if (lot.phase === 'bidding') {
        lot.remainingMs = Math.max(0, lot.deadline - now);
        lot.deadline = null;
        lot.lockRemainingMs = lot.lockedUntil ? Math.max(0, lot.lockedUntil - now) : 0;
        lot.lockedUntil = null;
      } else {
        lot.remainingMs = Math.max(0, lot.resultUntil - now);
        lot.resultUntil = null;
      }
    }
    this.log('pause', 'The host paused the auction');
    this.touch();
    return { ok: true };
  }

  resume(byId) {
    if (!this.isHost(byId)) return fail('Only the host can resume.');
    if (this.s.status !== 'auction') return fail("The auction isn't running.");
    if (!this.s.paused) return { ok: true };
    const lot = this.s.lot;
    const now = this.now();
    this.s.paused = false;
    if (lot) {
      const remaining = lot.remainingMs ?? 0;
      if (lot.phase === 'bidding') {
        lot.deadline = now + Math.max(remaining, 1000);
        lot.lockedUntil = lot.lockRemainingMs ? now + lot.lockRemainingMs : null;
        lot.lockRemainingMs = 0;
      } else lot.resultUntil = now + remaining;
      lot.remainingMs = null;
    }
    this.log('resume', 'The host resumed the auction');
    this.touch();
    return { ok: true };
  }

  /** After a server restart, give everyone a fair moment before a deadline fires. */
  restoreAfterRestart() {
    if (this.s.status !== 'auction' || this.s.paused || !this.s.lot) return;
    const now = this.now();
    const lot = this.s.lot;
    if (lot.phase === 'bidding') lot.deadline = Math.max(lot.deadline, now + this.s.settings.extendSeconds * 1000);
    else lot.resultUntil = Math.max(lot.resultUntil, now + 1000);
  }

  // ---------- squad ----------
  move(mid, playerId, slotId) {
    const m = this.manager(mid);
    if (!m) return fail('Unknown manager.');
    if (this.s.status === 'lobby') return fail('Nothing to arrange yet.');
    const res = moveInSquad(m.squad, this.s.players, playerId, slotId);
    if (!res.ok) return res;
    m.squad = res.squad;
    this.touch();
    return { ok: true };
  }

  // ---------- voting (after full time) ----------
  /** Vote for the best XI. You can't vote for your own team; you can change your vote until results are revealed. */
  vote(mid, targetId) {
    if (this.s.status !== 'finished') return fail('Voting opens when every XI is complete.');
    const voter = this.manager(mid);
    if (!voter) return fail('Unknown manager.');
    const votes = (this.s.votes ||= {});
    if (this.s.votesRevealed) return fail('Voting has closed. The results are in.');
    if (targetId === mid) return fail("You can't vote for your own team.", 'self_vote');
    const target = this.manager(targetId);
    if (!target) return fail('Pick one of the teams in this room.');
    const changed = votes[mid] && votes[mid] !== targetId;
    votes[mid] = targetId;
    this.log('vote', `${voter.name} ${changed ? 'changed their vote' : 'voted'}`, { managerId: mid });
    if (this.s.managers.every((m) => votes[m.id])) this.closeVoting('Everyone has voted.');
    this.touch();
    return { ok: true };
  }

  revealVotes(byId) {
    if (!this.isHost(byId)) return fail('Only the host can reveal the results early.');
    if (this.s.status !== 'finished') return fail('Voting opens when every XI is complete.');
    if (this.s.votesRevealed) return { ok: true };
    if (!Object.keys(this.s.votes || {}).length) return fail('Nobody has voted yet.');
    this.closeVoting('The host revealed the results.');
    this.touch();
    return { ok: true };
  }

  voteTally() {
    const tally = Object.fromEntries(this.s.managers.map((m) => [m.id, 0]));
    for (const t of Object.values(this.s.votes || {})) if (t in tally) tally[t]++;
    return tally;
  }

  closeVoting(why) {
    this.s.votesRevealed = true;
    const tally = this.voteTally();
    const top = Math.max(...Object.values(tally));
    const winners = this.s.managers.filter((m) => tally[m.id] === top && top > 0);
    const names = winners.map((m) => `${m.team} (${m.name})`).join(' and ');
    this.log('votes', `${why} ${winners.length > 1 ? `It's a tie: ${names}` : `Best XI: ${names}`} with ${top} vote${top === 1 ? '' : 's'}.`);
    this.startLeague();
  }

  // ---------- mini league (after the vote) ----------
  /** Everyone plays everyone home and away. The whole season is drawn now; matchdays are revealed one at a time. */
  startLeague() {
    if (this.s.league || this.s.managers.length < 2) return;
    const season = buildSeason(this.s.managers, this.s.players, { random: this.random, poolSize: this.s.ranking.length || 300 });
    const kickoff = this.s.settings.leagueKickoffMs ?? 5000;
    this.s.league = { matchdays: season.matchdays, strength: season.strength, revealed: 0, nextAt: this.now() + kickoff, done: false };
    const n = season.matchdays.length;
    this.log('league', `The mini league kicks off! Everyone plays everyone home and away: ${n} matchday${n === 1 ? '' : 's'}.`);
  }

  leagueTick() {
    const L = this.s.league;
    if (!L || L.done || this.now() < L.nextAt) return false;
    this.revealMatchday();
    this.touch();
    return true;
  }

  revealMatchday() {
    const L = this.s.league;
    const games = L.matchdays[L.revealed];
    L.revealed++;
    const team = (id) => this.manager(id)?.team || 'A team';
    this.log('result', `Matchday ${L.revealed}: ${games.map((g) => `${team(g.home)} ${g.hg}–${g.ag} ${team(g.away)}`).join(' · ')}`, { md: L.revealed });
    if (L.revealed >= L.matchdays.length) {
      L.done = true;
      L.nextAt = null;
      const table = leagueTable(this.s.managers.map((m) => m.id), L.matchdays.flat());
      const champs = table.filter((r) => r.pos === 1);
      const names = champs.map((r) => team(r.id)).join(' and ');
      this.log('champion', `Full time in the mini league! ${names} ${champs.length > 1 ? 'share the title' : 'are champions'} with ${champs[0].pts} points.`);
    } else {
      L.nextAt = this.now() + (this.s.settings.leagueMatchdayMs ?? 6000);
    }
  }

  /** Host only: play the rest of the season at once. */
  skipLeague(byId) {
    if (!this.isHost(byId)) return fail('Only the host can skip to the final table.');
    const L = this.s.league;
    if (!L) return fail('The mini league starts once the votes are in.');
    if (L.done) return { ok: true };
    while (!L.done) this.revealMatchday();
    this.touch();
    return { ok: true };
  }

  leagueView() {
    const n = this.s.managers.length;
    const total = n < 2 ? 0 : 2 * (n % 2 ? n : n - 1);
    const L = this.s.league;
    if (!L) return { started: false, total };
    const played = L.matchdays.slice(0, L.revealed).flat();
    const table = leagueTable(this.s.managers.map((m) => m.id), played);
    return {
      started: true,
      total: L.matchdays.length,
      revealed: L.revealed,
      nextAt: L.nextAt,
      done: L.done,
      results: played,
      next: L.done ? [] : L.matchdays[L.revealed].map(({ md, home, away }) => ({ md, home, away })),
      table,
      scorers: topScorers(played),
      strength: L.strength,
      champions: L.done ? table.filter((r) => r.pos === 1).map((r) => r.id) : [],
    };
  }

  votingView() {
    const votes = this.s.votes || {};
    const base = {
      revealed: !!this.s.votesRevealed,
      voted: Object.keys(votes).filter((id) => this.manager(id)),
      total: this.s.managers.length,
    };
    if (!this.s.votesRevealed) return base;
    const tally = this.voteTally();
    const top = Math.max(...Object.values(tally));
    return { ...base, tally, ballots: votes, winners: top > 0 ? Object.keys(tally).filter((id) => tally[id] === top) : [] };
  }

  // ---------- views ----------
  lotView() {
    const lot = this.s.lot;
    if (!lot) return null;
    return {
      no: lot.no,
      playerId: lot.playerId,
      phase: lot.phase,
      price: lot.price,
      nextBid: lot.price + 1,
      leaderId: lot.leaderId,
      passed: lot.passed,
      bidCount: lot.bids.length,
      deadline: lot.deadline,
      remainingMs: lot.remainingMs,
      lockedUntil: lot.lockedUntil || null,
      lockMs: this.s.settings.jumpLockMs ?? 2000,
      resultUntil: lot.resultUntil,
      result: lot.result,
      bidSeconds: this.s.settings.bidSeconds,
    };
  }

  managerView(m) {
    return {
      id: m.id,
      name: m.name,
      team: m.team,
      ready: m.ready,
      balance: m.balance,
      squad: m.squad,
      purchases: m.purchases,
      count: this.count(m),
    };
  }

  publicView() {
    const s = this.s;
    return {
      code: s.code,
      mode: s.mode || DEFAULT_MODE,
      status: s.status,
      hostId: s.hostId,
      paused: s.paused,
      settings: s.settings,
      dataMeta: s.dataMeta,
      managers: s.managers.map((m) => this.managerView(m)),
      lot: this.lotView(),
      lotNo: s.lotNo,
      sold: s.sold,
      aside: s.aside,
      activity: s.activity.slice(-40),
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      stuck: s.stuck,
      voting: s.status === 'finished' ? this.votingView() : null,
      league: s.status === 'finished' ? this.leagueView() : null,
    };
  }

  youView(mid) {
    const m = this.manager(mid);
    if (!m) return null;
    const lot = this.s.lot;
    const base = {
      id: m.id,
      isHost: this.isHost(mid),
      balance: m.balance,
      emptySlots: this.emptySlots(m),
      maxBid: this.maxBid(m),
      complete: this.isComplete(m),
      myVote: (this.s.votes || {})[mid] || null,
    };
    if (this.s.status !== 'auction' || !lot) return { ...base, canBid: false, canPass: false, reason: '' };
    const elig = lot.eligible[mid] || { ok: false, reason: '' };
    const isLeader = lot.leaderId === mid;
    const passed = lot.passed.includes(mid);
    let reason = '';
    if (this.s.paused) reason = 'The auction is paused.';
    else if (lot.phase !== 'bidding') reason = '';
    else if (base.complete) reason = 'Your XI is complete.';
    else if (isLeader) reason = "You're the highest bidder.";
    else if (passed) reason = 'You passed on this player.';
    else if (!elig.ok) reason = elig.reason;
    else if (base.maxBid < lot.price + 1) reason = this.budgetReason(m);
    const live = lot.phase === 'bidding' && !this.s.paused;
    return {
      ...base,
      lotNo: lot.no,
      isLeader,
      passed,
      eligible: !!elig.ok,
      canBid: live && !reason,
      canPass: live && !base.complete && !isLeader && !passed,
      reason,
    };
  }
}
