// The authoritative game state machine for one room. Pure logic: no sockets, no timers,
// no database. The RoomManager calls these methods one at a time (Node is single
// threaded, so each call is atomic), persists the state, then broadcasts.

import crypto from 'node:crypto';
import {
  KINDS, MODES, defaultFormationFor, formation, isFormation, arrangeInFormation,
  emptySquad, placePlayer, moveInSquad, squadCount, squadPlayerIds, playerTypes, canPlaySlot,
} from '../shared/formation.js';
import { fmtM } from '../shared/money.js';
import { checkRoomFeasibility, checkPoolForRoomSize } from './feasibility.js';
import { simulateLeague, leagueTable, topScorers, hashString, teamRating, qualityYardstick } from './league.js';

import { AI_SEATS, aiFormation, aiDecision } from './ai.js';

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

  static create({ code, name, team, settings, now = Date.now, random }) {
    const state = {
      v: 1,
      code,
      createdAt: now(),
      updatedAt: now(),
      status: 'lobby', // lobby | auction | finished
      hostId: null,
      settings: { budget: BUDGET, bidSeconds: 15, extendSeconds: 5, resultMs: 3000, jumpLockMs: 2000, ...settings },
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
    return this.count(m) >= formation(m.formation).size;
  }
  emptySlots(m) {
    return formation(m.formation).size - this.count(m);
  }
  /** Leave at least £1m for every slot that would still be empty after this purchase. */
  maxBid(m) {
    const empty = this.emptySlots(m);
    if (empty <= 0) return 0;
    const afford = Math.max(0, m.balance - (empty - 1));
    const cap = this.s.settings.maxPrice;
    return cap ? Math.min(afford, cap) : afford;
  }
  nextBid() {
    const lot = this.s.lot;
    if (!lot) return 1;
    return lot.price ? lot.price + 1 : lot.opening || 1;
  }

  /** What a player opens at. With starting prices by quality, top players open higher. */
  openingPrice(pid) {
    return (this.s.reserve && this.s.reserve[pid]) || 1;
  }

  /** Starting prices from FPL rank, scaled to the budget and never above the price cap. */
  buildReserves(ids) {
    const budget = this.s.settings.budget || BUDGET;
    const cap = this.s.settings.maxPrice || budget;
    const tiers = [[3, 15], [10, 10], [25, 6], [50, 4], [100, 2]];
    const out = {};
    ids.forEach((pid, i) => {
      const rank = this.s.players[pid]?.rank || i + 1;
      const tier = tiers.find(([upTo]) => rank <= upTo);
      const price = tier ? Math.max(1, Math.round((tier[1] * budget) / 100)) : 1;
      if (price > 1) out[pid] = Math.min(price, cap);
    });
    return out;
  }

  /** Host sets the room rules in the lobby. */
  /** Is this formation one of the current mode's? */
  fitsMode(fid) {
    return isFormation(fid) && formation(fid).mode === (this.s.settings.mode || 'eleven');
  }

  /**
   * Switch between 11-a-side and 7-a-side. 7-a-side is the quick version: shorter
   * bidding clock, shorter late-bid reset, quicker results, draws and league.
   * Everyone's formation resets to the new mode's default.
   */
  applyMode(mode) {
    const st = this.s.settings;
    if (!st.base) st.base = { bidSeconds: st.bidSeconds, extendSeconds: st.extendSeconds, resultMs: st.resultMs, matchMs: st.matchMs ?? 6000, leagueRevealMs: st.leagueRevealMs ?? 6000 };
    const b = st.base;
    const pace = mode === 'seven'
      ? { bidSeconds: Math.min(b.bidSeconds, 10), extendSeconds: Math.min(b.extendSeconds, 3), resultMs: Math.min(b.resultMs, 2000), matchMs: Math.min(b.matchMs, 4000), leagueRevealMs: Math.min(b.leagueRevealMs, 3500) }
      : { ...b };
    Object.assign(st, pace, { mode });
    for (const m of this.s.managers) {
      m.formation = m.ai ? aiFormation(mode, this.random) : defaultFormationFor(mode);
      m.squad = emptySquad(m.formation);
    }
  }

  // ---------- computer managers ----------
  /** Host adds a computer manager to the lobby. */
  addAi(byId) {
    if (!this.isHost(byId)) return fail('Only the host can add AI managers.');
    if (this.s.status !== 'lobby') return fail('The auction has already started.');
    if (this.s.managers.length >= MAX_MANAGERS) return fail('This room is full (10 managers).', 'full');
    const taken = new Set(this.s.managers.map((m) => m.name.toLowerCase()));
    const seat = AI_SEATS.find(([n]) => !taken.has(n.toLowerCase()));
    if (!seat) return fail('No more AI managers available.');
    const f = aiFormation(this.s.settings.mode, this.random);
    const manager = {
      id: newId(),
      name: seat[0],
      team: seat[1],
      ai: true,
      aiStyle: Math.round((0.8 + this.random() * 0.45) * 100) / 100,
      ready: true,
      tokenHash: null,
      balance: this.s.settings.budget,
      formation: f,
      squad: emptySquad(f),
      purchases: [],
      joinedAt: this.now(),
    };
    this.s.managers.push(manager);
    this.log('join', `${manager.name} (AI) joined as ${manager.team}`, { managerId: manager.id });
    this.touch();
    return { ok: true, manager };
  }

  hasAi() {
    return this.s.managers.some((m) => m.ai);
  }

  /** AI managers who have something to do on the live lot. */
  aiWaiting() {
    if (this.s.status !== 'auction' || this.s.paused) return [];
    const lot = this.s.lot;
    if (!lot || lot.phase !== 'bidding') return [];
    return this.s.managers.filter((m) => {
      if (!m.ai) return false;
      const y = this.youView(m.id);
      return y && (y.canBid || y.canMatch || y.canPass);
    });
  }

  /**
   * One round of AI thinking: everyone not interested passes, and one interested
   * AI (picked at random) bids or matches. The others think again next round.
   */
  aiStep() {
    const waiting = this.aiWaiting();
    if (!waiting.length) return fail('Nothing for the AI to do.', 'idle');
    const lot = this.s.lot;
    const lotNo = lot.no;
    const keen = [];
    let entry = null;
    for (const m of waiting) {
      const d = aiDecision(this, m);
      if (!d) continue;
      if (d.type === 'pass') {
        const r = this.pass(m.id, { lotNo });
        if (r.ok) entry = r.entry || entry;
      } else keen.push([m, d]);
      if (this.s.lot?.no !== lotNo || this.s.lot?.phase !== 'bidding') return { ok: true, entry };
    }
    if (keen.length) {
      if (lot.lockedUntil && this.now() < lot.lockedUntil) return entry ? { ok: true, entry } : fail('Jump-bid lock.', 'wait');
      const [m, d] = keen[Math.floor(this.random() * keen.length)];
      const r = d.type === 'match' ? this.match(m.id, { lotNo }) : this.bid(m.id, { lotNo, amount: d.amount });
      if (r.ok) entry = r.entry || entry;
    }
    return entry ? { ok: true, entry } : { ok: true };
  }

  /** At full time each AI votes for the best-rated team that isn't theirs. */
  aiVote() {
    const others = this.s.managers;
    if (others.length < 2) return;
    const ys = this.yardstick();
    const score = (m) => {
      const r = teamRating(m, this.s.players, ys);
      return (r?.att || 0) + (r?.def || 0) + this.random() * 15;
    };
    for (const m of this.s.managers.filter((x) => x.ai)) {
      const pick = others.filter((x) => x.id !== m.id).sort((a, b) => score(b) - score(a))[0];
      if (pick && !this.s.votesRevealed) this.vote(m.id, pick.id);
    }
  }

  setRules(byId, { maxPrice, startPrices, mode, pool } = {}) {
    if (!this.isHost(byId)) return fail('Only the host can change the rules.');
    if (this.s.status !== 'lobby') return fail('Rules are locked once the auction starts.');
    if (maxPrice !== undefined) {
      const v = maxPrice === null || maxPrice === 0 || maxPrice === '' ? null : Number(maxPrice);
      if (v !== null && (!Number.isInteger(v) || v < 11 || v > this.s.settings.budget)) return fail('Pick a price cap from the list.');
      this.s.settings.maxPrice = v;
    }
    if (startPrices !== undefined) {
      if (!['flat', 'rank'].includes(startPrices)) return fail('Pick a starting-price option from the list.');
      this.s.settings.startPrices = startPrices;
    }
    if (pool !== undefined) {
      if (!['current', 'legends'].includes(pool)) return fail('Pick a player pool from the list.');
      this.s.settings.pool = pool;
    }
    if (mode !== undefined && mode !== (this.s.settings.mode || 'eleven')) {
      if (!MODES[mode]) return fail('Pick a mode from the list.');
      this.applyMode(mode);
    }
    this.touch();
    return { ok: true };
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
      formation: defaultFormationFor(this.s.settings.mode),
      squad: emptySquad(defaultFormationFor(this.s.settings.mode)),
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
    if (byId === targetId) return fail("You can't remove yourself.");
    const m = this.manager(targetId);
    if (!m) return fail('Unknown manager.');
    if (this.s.status === 'finished') return fail("The auction's over, so every team stays in.");
    if (this.s.status === 'lobby') {
      this.s.managers = this.s.managers.filter((x) => x.id !== targetId);
      this.log('leave', `${m.name} was removed by the host`, { managerId: m.id });
      this.touch();
      return { ok: true };
    }
    return this.kickDuringAuction(m);
  }

  /**
   * Remove a manager mid-auction. Their signings go back into the draw at random
   * places, and the player on the block carries on without them.
   */
  kickDuringAuction(m) {
    const released = squadPlayerIds(m.squad);
    this.s.managers = this.s.managers.filter((x) => x.id !== m.id);
    for (const pid of released) {
      delete this.s.sold[pid];
      const at = Math.floor(this.random() * (this.s.draw.length + 1));
      this.s.draw.splice(at, 0, pid);
    }
    if (this.s.votes) delete this.s.votes[m.id];
    const n = released.length;
    this.log('leave', `${m.name} was kicked by the host${n ? `. Their ${n} signing${n === 1 ? '' : 's'} go${n === 1 ? 'es' : ''} back in the draw` : ''}.`, { managerId: m.id });
    const lot = this.s.lot;
    if (lot) {
      delete lot.eligible[m.id];
      lot.passed = lot.passed.filter((x) => x !== m.id);
      if (lot.capped) lot.capped.matchers = lot.capped.matchers.filter((x) => x !== m.id);
      if (lot.phase === 'bidding') {
        if (lot.leaderId === m.id && lot.capped?.matchers.length) {
          lot.leaderId = lot.capped.matchers[0]; // the draw carries on without them
        } else if (lot.leaderId === m.id) {
          delete lot.capped;
          // Their bid is void: bidding on this player starts again.
          lot.price = 0;
          lot.leaderId = null;
          lot.passed = [];
          lot.bids = [];
          lot.lockedUntil = null;
          lot.lockRemainingMs = 0;
          if (!this.s.paused) lot.deadline = this.now() + this.s.settings.bidSeconds * 1000;
          else lot.remainingMs = this.s.settings.bidSeconds * 1000;
          this.log('info', `${m.name} was the top bidder, so bidding for ${this.player(lot.playerId).name} starts again`);
        }
        const pool = this.poolIds();
        for (const x of this.s.managers) lot.eligible[x.id] = this.eligibilityFor(x, lot.playerId, pool);
        if (!this.s.paused) this.checkEarlyFinish();
      }
    }
    if (this.s.stuck) this.s.stuck = null;
    if (!lot && !this.s.paused) this.advance();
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

    const players = {};
    for (const p of snapshot.players) players[p.id] = p;
    const ids = snapshot.players.map((p) => p.id);
    const unplayable = ids.filter((id) => !playerTypes(players[id]).length);
    const poolIds = ids.filter((id) => playerTypes(players[id]).length);
    const check = checkPoolForRoomSize(players, poolIds, ready.map((m) => formation(m.formation).id));
    if (!check.ok) {
      const parts = check.shortages.map(
        (s) => `${s.label}: ${s.needed} needed, ${s.eligible} eligible (short by ${s.missing})`,
      );
      return { ok: false, code: 'pool_short', shortages: check.shortages, error: `This player pool can't give ${ready.length} managers a legal XI. ${parts.join('; ')}.` };
    }

    const dropped = this.s.managers.filter((m) => !m.ready);
    this.s.managers = ready;
    for (const m of this.s.managers) {
      m.balance = this.s.settings.budget;
      m.formation = this.fitsMode(m.formation) ? formation(m.formation).id : defaultFormationFor(this.s.settings.mode);
      m.squad = emptySquad(m.formation);
      m.purchases = [];
    }
    this.s.players = players;
    this.s.ranking = ids;
    this.s.dataMeta = { ...snapshot.meta, unplayable: unplayable.length };
    this.s.draw = this.shuffle(poolIds);
    this.s.aside = [];
    this.s.sold = {};
    this.s.reserve = this.s.settings.startPrices === 'rank' ? this.buildReserves(poolIds) : {};
    this.s.status = 'auction';
    this.s.startedAt = this.now();
    this.s.claims = {};
    for (const m of dropped) this.log('leave', `${m.name} wasn't ready and was left out`, { managerId: m.id });
    this.log('start', `The auction is under way with ${ready.length} managers. Seats are now locked.`);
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
    if (this.isComplete(m)) return { ok: false, code: 'complete', reason: 'Your team is complete.' };
    const p = this.player(pid);
    const F = formation(m.formation);
    if (!placePlayer(m.squad, this.s.players, pid, F)) {
      const fits = F.slots.filter((x) => canPlaySlot(p, x.id, F));
      if (!fits.length) {
        return { ok: false, code: 'nofit', reason: `Doesn't fit your ${F.name}: it has no slot for a ${p.positions.join('/')}.` };
      }
      const labels = [...new Set(fits.map((x) => x.label))];
      return {
        ok: false,
        code: 'nofit',
        reason: `Doesn't fit your XI: your ${labels.join(' and ')} ${fits.length > 1 ? 'slots are' : 'slot is'} full.`,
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
        reason: plural ? `Other teams need the remaining eligible ${KINDS[t].plural}.` : `Another team needs the last eligible ${KINDS[t].name}.`,
      };
    }
    const own = feas.short[0];
    return { ok: false, code: 'self', reason: `Signing him would leave no eligible ${KINDS[own.type].name} for your XI.` };
  }

  /** Signature-cached check used when choosing the next reveal. */
  makeBuyableCheck() {
    const pool = this.poolIds();
    const unfinished = this.s.managers.filter((m) => !this.isComplete(m));
    const cache = new Map();
    return (pid) => {
      const types = playerTypes(this.player(pid)).sort().join(',');
      if (!types) return false;
      const open = this.openingPrice(pid);
      const key = `${types}@${open}`;
      if (cache.has(key)) return cache.get(key);
      const ok = unfinished.some((m) => this.maxBid(m) >= open && this.eligibilityFor(m, pid, pool).ok);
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
    if (!pid && this.s.reserve && Object.keys(this.s.reserve).length) {
      // Nobody can afford anyone left at their starting price: everyone left opens at £1m.
      this.s.reserve = {};
      this.log('info', 'Prices drop: every player left now opens at £1m');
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
      opening: this.openingPrice(pid),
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
    if (lot.capped) {
      // At the cap, nobody can go higher: a bid at the cap is a match.
      if (amount === this.s.settings.maxPrice) return this.match(mid, { lotNo, opId });
      return this.remember(mid, opId, fail(`${p.name} is at the ${fmtM(this.s.settings.maxPrice)} cap. Tap Match to enter the draw.`, 'capped'));
    }
    if (this.isComplete(m)) return this.remember(mid, opId, fail('Your team is complete.'));
    if (lot.leaderId === mid) return this.remember(mid, opId, fail("You're already the highest bidder.", 'leader'));
    if (lot.passed.includes(mid)) return this.remember(mid, opId, fail("You've passed on this player.", 'passed'));
    if (!Number.isInteger(amount) || amount < 1) return this.remember(mid, opId, fail('Bids must be whole £1m amounts.'));
    if (lot.lockedUntil && this.now() < lot.lockedUntil) {
      const leader = this.manager(lot.leaderId);
      return this.remember(mid, opId, fail(`${leader?.name || 'Someone'} just jumped to ${fmtM(lot.price)}. Bidding reopens in a moment.`, 'jump_lock'));
    }
    const next = this.nextBid();
    if (amount < next && !lot.price) {
      return this.remember(mid, opId, fail(`Bidding on ${p.name} opens at ${fmtM(next)}.`, 'opening'));
    }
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
    this.active(mid);
    const cap = this.s.settings.maxPrice;
    if (cap && amount >= cap) {
      // Top price reached: everyone else gets a few seconds to match, then a draw.
      lot.capped = { matchers: [mid], at: now };
      lot.deadline = Math.max(now, lot.lockedUntil || 0) + (this.s.settings.matchMs ?? 6000);
      const entry = this.log('bid', `${m.name} hit the ${fmtM(cap)} cap for ${p.name}. Match it to enter the draw!`, { managerId: mid, playerId: p.id, amount, jump: isJump, capped: true });
      this.checkEarlyFinish();
      this.touch();
      return this.remember(mid, opId, { ok: true, entry });
    }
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
    const cap = this.s.settings.maxPrice;
    if (cap && max === cap) return `${fmtM(cap)} is the most anyone can pay for one player in this room.`;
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
    this.active(mid);
    const entry = this.log('pass', `${m.name} passed`, { managerId: mid, playerId: lot.playerId });
    this.checkEarlyFinish();
    this.touch();
    return this.remember(mid, opId, { ok: true, entry });
  }

  /** At the price cap: join the draw for this player at the top price. */
  match(mid, { lotNo, opId } = {}) {
    const dup = this.recalled(mid, opId);
    if (dup) return dup;
    const guard = this.liveLotGuard(mid, lotNo);
    if (guard) return this.remember(mid, opId, guard);
    const lot = this.s.lot;
    const m = this.manager(mid);
    const p = this.player(lot.playerId);
    const cap = this.s.settings.maxPrice;
    if (!lot.capped) return this.remember(mid, opId, fail('There is nothing to match yet.', 'not_capped'));
    if (lot.capped.matchers.includes(mid)) return this.remember(mid, opId, { ok: true });
    if (this.isComplete(m)) return this.remember(mid, opId, fail('Your team is complete.'));
    if (lot.passed.includes(mid)) return this.remember(mid, opId, fail("You've passed on this player.", 'passed'));
    const elig = lot.eligible[mid];
    if (!elig?.ok) return this.remember(mid, opId, fail(elig?.reason || "You can't bid on this player.", 'ineligible'));
    if (this.maxBid(m) < cap) return this.remember(mid, opId, fail(this.budgetReason(m), 'budget'));
    lot.capped.matchers.push(mid);
    this.active(mid);
    const entry = this.log('bid', `${m.name} matched ${fmtM(cap)} for ${p.name}`, { managerId: mid, playerId: p.id, amount: cap, match: true });
    this.checkEarlyFinish();
    this.touch();
    return this.remember(mid, opId, { ok: true, entry });
  }

  /** The match window is over: one matcher wins, picked at random if there's more than one. */
  resolveCap() {
    const lot = this.s.lot;
    const entrants = lot.capped.matchers.filter((id) => this.manager(id));
    const winnerId = entrants.length > 1 ? entrants[Math.floor(this.random() * entrants.length)] : entrants[0];
    lot.leaderId = winnerId;
    this.sell();
    if (entrants.length > 1) {
      const names = entrants.map((id) => this.manager(id).name);
      const p = this.player(lot.playerId);
      const text = `Draw! ${this.manager(winnerId).name} wins ${p.name} for ${fmtM(lot.price)} (from ${names.join(', ')})`;
      lot.result = { ...lot.result, text, draw: { entrants, winnerId } };
      lot.resultUntil += 2500; // time for the draw to play out on screen
      this.log('draw', text, { managerId: winnerId, playerId: p.id });
    }
  }

  /** Managers who could still make the next bid (or, at the cap, still match it). */
  activeChallengers() {
    const lot = this.s.lot;
    const next = lot.capped ? this.s.settings.maxPrice : this.nextBid();
    const inDraw = lot.capped ? lot.capped.matchers : [];
    return this.s.managers.filter(
      (m) =>
        m.id !== lot.leaderId &&
        !inDraw.includes(m.id) &&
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
    if (lot.capped) return this.resolveCap();
    if (lot.leaderId) this.sell();
    else this.unsold('passed');
  }

  sell() {
    const lot = this.s.lot;
    const m = this.manager(lot.leaderId);
    const p = this.player(lot.playerId);
    const squad = placePlayer(m.squad, this.s.players, p.id, m.formation);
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
    if (this.s.reserve?.[p.id] > 1) {
      // Nobody wanted him at that price: he comes back later at half.
      const half = Math.floor(this.s.reserve[p.id] / 2);
      if (half > 1) this.s.reserve[p.id] = half;
      else delete this.s.reserve[p.id];
    }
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
    if (this.s.status === 'finished') return this.tickLeague();
    if (this.s.status !== 'auction' || this.s.paused) return false;
    const lot = this.s.lot;
    if (!lot) return false;
    const now = this.now();
    if (lot.phase === 'bidding' && now >= lot.deadline) {
      this.markIdle(lot);
      if (lot.capped) this.resolveCap();
      else if (lot.leaderId) this.sell();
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

  /** Who sat through a whole lot they could have bid on without bidding or passing. */
  markIdle(lot) {
    for (const m of this.s.managers) {
      if (m.id === lot.leaderId || this.isComplete(m) || lot.passed.includes(m.id) || lot.capped?.matchers.includes(m.id)) continue;
      if (!lot.eligible[m.id]?.ok || this.maxBid(m) < this.nextBid()) continue;
      if (lot.bids.some((b) => b.managerId === m.id)) continue;
      m.missed = (m.missed || 0) + 1;
    }
  }

  active(mid) {
    const m = this.manager(mid);
    if (m) m.missed = 0;
  }

  advance() {
    if (this.s.managers.every((m) => this.isComplete(m))) {
      this.s.status = 'finished';
      this.s.finishedAt = this.now();
      this.s.lot = null;
      this.s.draw = [];
      this.log('finish', 'Full time! Every manager has a legal team.');
      this.aiVote();
      return;
    }
    this.startNextLot();
  }

  nextWakeAt() {
    const lg = this.s.league;
    if (this.s.status === 'finished') return lg && lg.revealed < lg.matchdays.length ? lg.nextRevealAt : null;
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
    const lg = this.s.league;
    if (this.s.status === 'finished' && lg && lg.revealed < lg.matchdays.length) {
      lg.nextRevealAt = Math.max(lg.nextRevealAt, this.now() + 1000);
      return;
    }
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
    const res = moveInSquad(m.squad, this.s.players, playerId, slotId, m.formation);
    if (!res.ok) return res;
    m.squad = res.squad;
    this.touch();
    return { ok: true };
  }

  /**
   * Switch formation. Free in the lobby. During the auction your signings must fit the
   * new shape, and every team (you included) must still be able to finish.
   */
  setFormation(mid, formationId) {
    const m = this.manager(mid);
    if (!m) return fail('Unknown manager.');
    if (!isFormation(formationId)) return fail('Pick a formation from the list.');
    if (!this.fitsMode(formationId)) return fail(`That formation isn't for ${MODES[this.s.settings.mode || 'eleven'].name}.`);
    if (this.s.status === 'finished') return fail('Full time has gone, so formations are locked.');
    const F = formation(formationId);
    const current = formation(m.formation);
    if (current.id === F.id) return { ok: true };
    const owned = squadPlayerIds(m.squad);
    const { squad, misfit } = arrangeInFormation(owned, this.s.players, F, m.squad);
    if (!squad) {
      const p = this.player(misfit);
      return fail(`Your signings don't fit a ${F.name}: there's no room for ${p?.name || 'one of them'} (${p?.positions?.join('/') || '?'}).`, 'nofit');
    }
    if (this.s.status === 'auction') {
      const lot = this.s.lot;
      const live = lot && lot.phase === 'bidding';
      const extra = live && lot.leaderId ? { managerId: lot.leaderId, playerId: lot.playerId } : null;
      if (extra?.managerId === mid && !placePlayer(squad, this.s.players, lot.playerId, F)) {
        return fail(`You're the top bidder for ${this.player(lot.playerId).name}, who wouldn't fit a ${F.name}. Try again after this player.`, 'leader');
      }
      const trial = this.s.managers.map((x) => (x.id === mid ? { ...x, formation: F.id, squad } : x));
      const feas = checkRoomFeasibility({ managers: trial, players: this.s.players, poolIds: this.poolIds(), extra, priorityManagerId: mid });
      if (!feas.ok) {
        const mine = feas.short.find((x) => x.managerId === mid);
        if (mine) return fail(`There aren't enough ${KINDS[mine.type].plural} left to finish a ${F.name}.`, 'room');
        return fail(`Not now: other teams need the remaining ${KINDS[feas.short[0].type].plural}.`, 'room');
      }
    }
    m.formation = F.id;
    m.squad = squad;
    if (this.s.status === 'auction') {
      const lot = this.s.lot;
      if (lot && lot.phase === 'bidding') {
        const pool = this.poolIds();
        for (const x of this.s.managers) lot.eligible[x.id] = this.eligibilityFor(x, lot.playerId, pool);
      }
      this.log('formation', `${m.name} switched to a ${F.name}`, { managerId: mid });
    }
    this.touch();
    return { ok: true };
  }

  // ---------- voting (after full time) ----------
  /** Vote for the best XI. You can't vote for your own team; you can change your vote until results are revealed. */
  vote(mid, targetId) {
    if (this.s.status !== 'finished') return fail('Voting opens when every team is complete.');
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
    if (this.s.status !== 'finished') return fail('Voting opens when every team is complete.');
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

  // ---------- mini league ----------
  /** Host kicks off the league: every XI plays every other twice, revealed a matchday at a time. */
  startLeague(byId) {
    if (!this.isHost(byId)) return fail('Only the host can start the league.');
    if (this.s.status !== 'finished') return fail('The league starts once every team is complete.');
    if (this.s.league) return { ok: true };
    if (this.s.managers.length < 2) return fail('You need at least two teams for a league.');
    const seed = hashString(`${this.s.code}:${this.s.finishedAt}:${this.s.managers.map((m) => m.id).join(',')}`);
    const { matchdays } = simulateLeague({ managers: this.s.managers, players: this.s.players, seed });
    const intervalMs = this.s.settings.leagueRevealMs ?? 6000;
    this.s.league = { startedAt: this.now(), intervalMs, revealed: 0, nextRevealAt: this.now() + 2500, matchdays, done: false };
    const n = this.s.managers.length;
    this.log('league', `The league kicks off: ${matchdays.length} matchdays, ${n * (n - 1)} games`);
    this.touch();
    return { ok: true };
  }

  /** Host reveals every remaining result at once. */
  skipLeague(byId) {
    if (!this.isHost(byId)) return fail('Only the host can skip to the final table.');
    const lg = this.s.league;
    if (!lg) return fail("The league hasn't started.");
    if (lg.revealed >= lg.matchdays.length) return { ok: true };
    lg.revealed = lg.matchdays.length;
    this.finishLeague();
    this.touch();
    return { ok: true };
  }

  tickLeague() {
    const lg = this.s.league;
    if (!lg || lg.revealed >= lg.matchdays.length || this.now() < lg.nextRevealAt) return false;
    lg.revealed++;
    lg.nextRevealAt = this.now() + lg.intervalMs;
    if (lg.revealed >= lg.matchdays.length) this.finishLeague();
    this.touch();
    return true;
  }

  finishLeague() {
    const lg = this.s.league;
    if (lg.done) return;
    lg.done = true;
    const table = leagueTable(this.s.managers, lg.matchdays);
    const champ = this.manager(table[0]?.id);
    if (champ) this.log('league', `🏆 ${champ.team} (${champ.name}) win the league with ${table[0].pts} points!`, { managerId: champ.id });
  }

  leagueView() {
    const lg = this.s.league;
    if (!lg) return null;
    const played = lg.matchdays.slice(0, lg.revealed);
    return {
      total: lg.matchdays.length,
      revealed: lg.revealed,
      intervalMs: lg.intervalMs,
      nextRevealAt: lg.revealed < lg.matchdays.length ? lg.nextRevealAt : null,
      done: lg.revealed >= lg.matchdays.length,
      matchdays: played,
      table: leagueTable(this.s.managers, played),
      scorers: topScorers(played, 5),
    };
  }

  yardstick() {
    if (!this._yard || this._yardFor !== this.s.players) {
      this._yard = qualityYardstick(this.s.players);
      this._yardFor = this.s.players;
    }
    return this._yard;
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
      nextBid: lot.price ? lot.price + 1 : lot.opening || 1,
      opening: lot.opening || 1,
      capped: lot.capped ? { matchers: lot.capped.matchers } : null,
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
      ai: !!m.ai,
      formation: formation(m.formation).id,
      balance: m.balance,
      squad: m.squad,
      purchases: m.purchases,
      count: this.count(m),
      missed: m.missed || 0,
      rating: this.s.status === 'lobby' ? null : teamRating(m, this.s.players, this.yardstick()),
    };
  }

  publicView() {
    const s = this.s;
    return {
      code: s.code,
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
    else if (base.complete) reason = 'Your team is complete.';
    else if (isLeader) reason = "You're the highest bidder.";
    else if (passed) reason = 'You passed on this player.';
    else if (!elig.ok) reason = elig.reason;
    else if (base.maxBid < this.nextBid()) reason = this.budgetReason(m);
    const live = lot.phase === 'bidding' && !this.s.paused;
    const cap = this.s.settings.maxPrice;
    const matched = !!lot.capped?.matchers.includes(mid);
    let canMatch = false;
    if (lot.capped && live) {
      if (matched) reason = isLeader ? "You hit the cap. You're in the draw." : "You matched. You're in the draw.";
      else if (!reason || reason === this.budgetReason(m)) {
        canMatch = !base.complete && !passed && !!elig.ok && base.maxBid >= cap;
        reason = canMatch ? `${fmtM(cap)} is the cap. Match it to enter the draw, or pass.` : reason || this.budgetReason(m);
      }
    }
    return {
      ...base,
      lotNo: lot.no,
      isLeader,
      passed,
      eligible: !!elig.ok,
      canBid: live && !reason && !lot.capped,
      canMatch,
      matched,
      canPass: live && !base.complete && !isLeader && !passed && !matched,
      reason,
    };
  }
}
