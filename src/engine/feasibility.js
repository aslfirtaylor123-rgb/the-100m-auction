// Room-wide feasibility: can the remaining pool still complete every manager's XI?
//
// Modelled as a max-flow problem. Each unfinished manager contributes one node per
// slot type (GK, RB, CB×2, LB, MID×3, RW, ST, LW). Players they already own can
// only flow into their own manager's slot types (so rearrangements are allowed);
// pool players are grouped by the set of slot types they can fill and may flow to
// any manager. Every player is counted once, however many positions they cover.
//
// Because the players a manager owns can always be arranged legally (checked at
// purchase), Mendelsohn–Dulmage guarantees that "all slots can be saturated" is
// exactly "every team can still be completed".

import { SLOT_TYPES, TYPE_CAP, SQUAD_SIZE, playerTypes, squadPlayerIds } from '../shared/formation.js';

class FlowGraph {
  constructor() {
    this.head = [];
    this.to = [];
    this.cap = [];
    this.next = [];
  }
  node() {
    this.head.push(-1);
    return this.head.length - 1;
  }
  edge(u, v, c) {
    const add = (a, b, cc) => {
      this.to.push(b);
      this.cap.push(cc);
      this.next.push(this.head[a]);
      this.head[a] = this.to.length - 1;
      return this.to.length - 1;
    };
    const e = add(u, v, c);
    add(v, u, 0);
    return e;
  }
  // Edmonds–Karp augmenting from current residual state. Flow values here are ≤ 110.
  maxflow(s, t) {
    let total = 0;
    const n = this.head.length;
    for (;;) {
      const prevEdge = new Int32Array(n).fill(-1);
      const seen = new Uint8Array(n);
      const queue = [s];
      seen[s] = 1;
      while (queue.length && !seen[t]) {
        const u = queue.shift();
        for (let e = this.head[u]; e !== -1; e = this.next[e]) {
          const v = this.to[e];
          if (!seen[v] && this.cap[e] > 0) {
            seen[v] = 1;
            prevEdge[v] = e;
            if (v === t) break;
            queue.push(v);
          }
        }
      }
      if (!seen[t]) return total;
      let push = Infinity;
      for (let v = t; v !== s; v = this.to[prevEdge[v] ^ 1]) push = Math.min(push, this.cap[prevEdge[v]]);
      for (let v = t; v !== s; v = this.to[prevEdge[v] ^ 1]) {
        this.cap[prevEdge[v]] -= push;
        this.cap[prevEdge[v] ^ 1] += push;
      }
      total += push;
    }
  }
}

/**
 * @param {object} args
 * @param {Array<{id:string, squad:object}>} args.managers
 * @param {Record<string, object>} args.players  id -> player (with positions)
 * @param {Iterable<string>} args.poolIds         players still obtainable (unseen, set aside, on the block)
 * @param {{managerId:string, playerId:string}|null} [args.extra] hypothetical purchase to test
 * @param {string|null} [args.priorityManagerId]  fill this manager first so shortages are blamed on others
 * @returns {{ok:boolean, short:Array<{managerId:string,type:string,missing:number}>}}
 */
export function checkRoomFeasibility({ managers, players, poolIds, extra = null, priorityManagerId = null }) {
  const pool = new Set(poolIds);
  if (extra) pool.delete(extra.playerId);

  const g = new FlowGraph();
  const S = g.node();
  const T = g.node();

  const teams = [];
  for (const m of managers) {
    const owned = squadPlayerIds(m.squad);
    if (extra && extra.managerId === m.id) owned.push(extra.playerId);
    if (owned.length >= SQUAD_SIZE) continue; // complete teams need nothing
    const typeNode = {};
    const sinkEdge = {};
    for (const t of SLOT_TYPES) typeNode[t] = g.node();
    for (const pid of owned) {
      const pn = g.node();
      g.edge(S, pn, 1);
      for (const t of playerTypes(players[pid])) g.edge(pn, typeNode[t], 1);
    }
    teams.push({ id: m.id, typeNode, sinkEdge });
  }
  if (!teams.length) return { ok: true, short: [] };

  // Group pool players by the slot types they can fill.
  const groups = new Map();
  for (const pid of pool) {
    const types = playerTypes(players[pid]).sort();
    if (!types.length) continue;
    const key = types.join(',');
    const g0 = groups.get(key) || { types, count: 0 };
    g0.count++;
    groups.set(key, g0);
  }
  for (const { types, count } of groups.values()) {
    const gn = g.node();
    g.edge(S, gn, count);
    for (const team of teams) for (const t of types) g.edge(gn, team.typeNode[t], TYPE_CAP[t]);
  }

  // Sink edges: priority manager first so later shortfalls land on other teams.
  const ordered = [...teams].sort((a, b) => (a.id === priorityManagerId ? -1 : b.id === priorityManagerId ? 1 : 0));
  let flow = 0;
  let need = 0;
  for (const [i, team] of ordered.entries()) {
    for (const t of SLOT_TYPES) team.sinkEdge[t] = g.edge(team.typeNode[t], T, TYPE_CAP[t]);
    need += SQUAD_SIZE;
    if (i === 0 && priorityManagerId && team.id === priorityManagerId) flow += g.maxflow(S, T);
  }
  flow += g.maxflow(S, T);

  if (flow >= need) return { ok: true, short: [] };
  const short = [];
  for (const team of ordered) {
    for (const t of SLOT_TYPES) {
      const missing = g.cap[team.sinkEdge[t]];
      if (missing > 0) short.push({ managerId: team.id, type: t, missing });
    }
  }
  return { ok: false, short };
}

/** Before a room starts: can this pool supply a legal XI for every one of `count` managers? */
export function checkPoolForRoomSize(players, poolIds, count) {
  const managers = Array.from({ length: count }, (_, i) => ({ id: `m${i}`, squad: {} }));
  const res = checkRoomFeasibility({ managers, players, poolIds });
  if (res.ok) return { ok: true, shortages: [] };
  const missingByType = {};
  for (const s of res.short) missingByType[s.type] = (missingByType[s.type] || 0) + s.missing;
  const eligible = {};
  for (const t of SLOT_TYPES) eligible[t] = 0;
  for (const pid of poolIds) for (const t of playerTypes(players[pid])) eligible[t]++;
  const shortages = Object.entries(missingByType).map(([type, missing]) => ({
    type,
    missing,
    needed: TYPE_CAP[type] * count,
    eligible: eligible[type],
  }));
  return { ok: false, shortages };
}
