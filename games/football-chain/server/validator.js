// Football answer validation.
//
// Two verified sources, checked in order:
//   1. The curated offline database in ./data (instant, works with no network).
//   2. Wikidata (https://query.wikidata.org) — the structured database behind
//      Wikipedia, which records every professional spell as
//      "member of sports team" (P54) on the player's item. This covers
//      hundreds of thousands of men's and women's footballers, past and present.
//
// An answer is accepted only when one of these sources records the exact
// player→club link. Nothing is ever accepted on a name match alone, and if a
// source cannot be reached the answer is rejected rather than guessed.
'use strict';
const fs = require('fs');
const path = require('path');
const { clubKey, playerKey, score } = require('./names');
const CLUBS = require('./data/clubs');
const PLAYERS = require('./data/players');
const { loadWorld } = require('./data/world');
const NONE = Object.freeze([]);

// Wikidata identifiers used below.
const WD = {
  footballer: 'Q937857',          // occupation: association football player
  footballClub: 'Q476028',        // association football club
  nationalTeam: 'Q1194951',       // national sports team (and its subclasses)
  female: 'Q6581072',
};

const YOUTH_RE = /\b(u-?\d{2}|under-?\d{2}|reserves?|academy|youth|juvenil|primavera|jong|castilla|b team|ii)\b|\s(B|C)$/i;

class Validator {
  constructor(opts = {}) {
    this.useWikidata = opts.wikidata !== false;
    this.endpoint = opts.endpoint || 'https://query.wikidata.org/sparql';
    this.timeoutMs = opts.timeoutMs || 8000;
    this.cacheFile = opts.cacheFile || null;
    this.fetch = opts.fetch || globalThis.fetch;
    this.cache = new Map();
    this._loadCache();

    // Build the local index.
    this.clubs = {};
    for (const [code, [name, aliases, country, gender]] of Object.entries(CLUBS)) {
      const keys = new Set([clubKey(name), ...aliases.map(clubKey)].filter(Boolean));
      this.clubs[code] = { code, name, aliases, country, gender, keys: [...keys], players: [] };
    }
    this.players = PLAYERS.map((p, i) => {
      for (const c of p.clubs) {
        if (!this.clubs[c]) throw new Error(`Unknown club code ${c} for ${p.name}`);
        this.clubs[c].players.push(i);
      }
      const keys = new Set([playerKey(p.name), ...p.aliases.map(playerKey)].filter(Boolean));
      return { ...p, clubs: [...p.clubs], icons: [...p.icons], aliases: [...p.aliases], id: i, keys: [...keys] };
    });
    this.curatedCount = this.players.length;
    for (const c of Object.values(this.clubs)) c.curatedPlayers = c.players.length;

    // The big downloaded database (tools/build-db.js), merged on top.
    const world = opts.world !== undefined ? opts.world : loadWorld();
    this.world = null;
    if (world) this._mergeWorld(world);
  }

  // ---------- the downloaded Wikidata database ----------
  // Clubs and players that are already in the hand-made list are matched up and
  // their careers combined; everything else is added as new.
  _mergeWorld(world) {
    const t0 = Date.now();
    // Clubs: match a downloaded club to a hand-made one by name (one-to-one, the
    // best-known downloaded club wins a name like "Arsenal").
    const curatedByKey = new Map();
    for (const c of Object.values(this.clubs)) {
      if (c.gender !== 'm') continue;
      for (const k of c.keys) if (!curatedByKey.has(k)) curatedByKey.set(k, c.code);
    }
    const claims = new Map(); // curated code -> { i, strength, links }
    world.clubs.forEach(([qid, label, aliases, , , links], i) => {
      let code = curatedByKey.get(clubKey(label)), strength = 2;
      if (!code) {
        strength = 1;
        for (const a of aliases) if ((code = curatedByKey.get(clubKey(a)))) break;
      }
      if (!code) return;
      const cur = claims.get(code);
      if (!cur || strength > cur.strength || (strength === cur.strength && links > cur.links)) claims.set(code, { i, strength, links });
    });
    const codeOf = new Array(world.clubs.length);
    for (const [code, { i }] of claims) codeOf[i] = code;

    world.clubs.forEach(([qid, label, aliases, country, league, links], i) => {
      let c;
      if (codeOf[i]) {
        c = this.clubs[codeOf[i]];
        this.cache.set('qid:club:' + c.code, qid);
      } else {
        // "Liverpool F.C. (Montevideo)" can also be typed as "Liverpool Montevideo" or "Liverpool".
        const plain = label.replace(/\s*\(.*?\)\s*/g, ' ').trim();
        c = this.clubs[qid] = { code: qid, name: label, aliases: [], country, gender: 'm', keys: [], players: [], world: true };
        for (const k of [label, plain]) {
          const key = clubKey(k);
          if (key && !c.keys.includes(key)) c.keys.push(key);
        }
        this.cache.set('qid:club:' + qid, qid);
      }
      c.links = Math.max(c.links || 0, links || 0);
      c.league = c.league || league;
      for (const a of aliases) {
        const key = clubKey(a);
        if (key && key.length >= 2 && !c.keys.includes(key)) c.keys.push(key);
      }
      codeOf[i] = c.code;
    });

    // Players: match by exact name + a shared club, otherwise add.
    const curatedByName = new Map();
    for (let i = 0; i < this.curatedCount; i++) {
      const p = this.players[i];
      if (p.gender !== 'm') continue;
      for (const k of p.keys) {
        if (!curatedByName.has(k)) curatedByName.set(k, []);
        curatedByName.get(k).push(p);
      }
    }
    let merged = 0;
    for (const [qid, label, aliases, links, birth, spells] of world.players) {
      const clubs = [];
      const icons = [];
      for (const [ci, apps, start, end] of spells) {
        const code = codeOf[ci];
        if (!code || clubs.includes(code)) continue;
        clubs.push(code);
        // A long or big spell makes the link "obvious" for Hard Mode.
        const years = start && end ? end - start : 0;
        if (apps >= 150 || years >= 7) icons.push(code);
      }
      if (!clubs.length) continue;
      const fame = fameFromLinks(links);
      const key = playerKey(label);
      const twin = (curatedByName.get(key) || []).find((p) => p.clubs.some((c) => clubs.includes(c)));
      if (twin) {
        for (const code of clubs) {
          if (!twin.clubs.includes(code)) {
            twin.clubs.push(code);
            this.clubs[code].players.push(twin.id);
          }
        }
        twin.fame = Math.max(twin.fame, fame);
        twin.qid = qid;
        this.cache.set('qid:player:' + twin.id, qid);
        merged++;
        continue;
      }
      const keys = new Set([key]);
      const words = key.split(' ');
      // Surname on its own ("Haaland"), and the last two words for longer names.
      if (words.length >= 2 && words[words.length - 1].length >= 3) keys.add(words[words.length - 1]);
      if (words.length >= 3) keys.add(words.slice(-2).join(' '));
      for (const a of aliases) {
        const k = playerKey(a);
        if (k && k.length >= 3) keys.add(k);
      }
      const id = this.players.length;
      // Kept lean: there can be 100,000+ of these. Other names live in `keys`.
      this.players.push({ name: label, aliases: NONE, fame, clubs, icons: icons.length ? icons : NONE, gender: 'm', id, keys: [...keys].filter(Boolean), qid, links, world: true });
      for (const code of clubs) this.clubs[code].players.push(id);
    }
    this.world = { built: world.built, clubs: world.clubs.length, players: world.players.length, merged, ms: Date.now() - t0 };
    this._buildIndex();
  }

  // Index every player by the first two letters of each word of each name, so a
  // search across 100,000+ players only scores the few hundred that could match.
  _buildIndex() {
    const idx = new Map();
    for (const p of this.players) {
      const seen = new Set();
      for (const k of p.keys) for (const w of k.split(' ')) {
        const pre = w.slice(0, 2);
        if (!pre || seen.has(pre)) continue;
        seen.add(pre);
        let a = idx.get(pre);
        if (!a) idx.set(pre, (a = []));
        a.push(p.id);
      }
    }
    this.index = new Map([...idx].map(([k, a]) => [k, Int32Array.from(a)]));
  }
  // Players who might match `input`: anyone sharing a word start with it.
  _candidates(input) {
    if (!this.index) return null;
    const ids = new Set();
    for (const w of playerKey(input).split(' ')) {
      const a = this.index.get(w.slice(0, 2));
      if (a) for (const id of a) ids.add(id);
    }
    return [...ids];
  }

  // ---------- local lookups ----------
  _genderOk(g, mode) { return mode === 'both' || !mode || g === mode; }

  findClubsLocal(input, gender, codes) {
    const k = clubKey(input);
    if (!k) return [];
    const out = [];
    for (const c of codes ? codes.map((x) => this.clubs[x]) : Object.values(this.clubs)) {
      if (!this._genderOk(c.gender, gender)) continue;
      let best = 0;
      for (const key of c.keys) best = Math.max(best, score(k, key));
      if (best > 0) out.push({ club: c, score: best });
    }
    return out.sort((a, b) => b.score - a.score || (b.club.links || 999) - (a.club.links || 999) || b.club.players.length - a.club.players.length);
  }

  findPlayersLocal(input, gender, ids) {
    const k = playerKey(input);
    if (!k) return [];
    if (!ids && this.index) ids = this._candidates(input);
    const out = [];
    for (const p of ids ? ids.map((i) => this.players[i]) : this.players) {
      if (!this._genderOk(p.gender, gender)) continue;
      let best = 0;
      for (const key of p.keys) best = Math.max(best, score(k, key));
      if (best > 0) out.push({ player: p, score: best });
    }
    return out.sort((a, b) => b.score - a.score || b.player.fame - a.player.fame || (b.player.links || 999) - (a.player.links || 999));
  }

  clubEntity(c) {
    return { type: 'club', key: c.world ? c.code : 'L:' + c.code, name: c.name, local: c.code, qid: this.cache.get('qid:club:' + c.code) || null, gender: c.gender, country: c.country };
  }
  playerEntity(p) {
    return { type: 'player', key: p.world ? p.qid : 'L:P' + p.id, name: p.name, local: p.id, qid: p.qid || this.cache.get('qid:player:' + p.id) || null, gender: p.gender, fame: p.fame };
  }

  // Start clubs: well-covered clubs so the first answer is always findable.
  // Chains always start from a well-known club, whatever the difficulty: the big
  // hand-made clubs (Barcelona, Juventus, Bayern...). The downloaded database is
  // only there so real but obscure links in the middle of a chain are accepted.
  // Counted on the hand-made list only, so downloading more doesn't change it.
  startClubs(gender, difficulty) {
    // 'wide' and 'any' are fallbacks for very long games that have used up the big clubs.
    const min = { easy: 14, wide: 5, any: 2 }[difficulty] || 10;
    return Object.values(this.clubs)
      .filter((c) => !c.world && this._genderOk(c.gender, gender))
      .filter((c) => c.curatedPlayers >= (c.gender === 'w' ? Math.min(min, 4) : min))
      .map((c) => this.clubEntity(c));
  }

  // ---------- main checks ----------
  // ---------- remote sources (tried in order until one confirms the link) ----------
  addSource(src) { (this.sources = this.sources || []).push(src); }
  remoteSources() {
    const list = [];
    for (const s of this.sources || []) if (s.name === 'football-data') list.push(s);
    if (this.useWikidata) list.push(this._wikidataSource());
    for (const s of this.sources || []) if (s.name !== 'football-data') list.push(s);
    return list;
  }

  async _askSources(kind, input, ref, ctx, localNames) {
    let answered = false, down = false;
    for (const src of this.remoteSources()) {
      try {
        const hit = kind === 'player'
          ? await src.findPlayer(input, ref, { ...ctx, localNames })
          : await src.findClub(input, ref, { ...ctx, localNames });
        answered = true;
        if (hit) return { hit, source: src.name };
      } catch (e) {
        down = true;
      }
    }
    return { hit: null, unverifiable: down && !answered };
  }

  // Is `input` a footballer who played for `club`?
  async checkPlayer(input, club, ctx = {}) {
    const gender = ctx.gender || 'both';
    if (club.local && this.clubs[club.local]) {
      const hits = this.findPlayersLocal(input, gender, this.clubs[club.local].players);
      if (hits.length) {
        const p = hits[0].player;
        return this._result(this.playerEntity(p), {
          source: 'local',
          fame: p.fame,
          obvious: p.fame >= 3 || p.icons.includes(club.local),
          exact: hits[0].score === 1,
        });
      }
    }
    const local = this.findPlayersLocal(input, gender);
    const r = await this._askSources('player', input, club, { gender }, local.slice(0, 2).map((h) => h.player.name));
    if (r.hit) return this._result(r.hit.entity, { source: r.source, fame: r.hit.fame, obvious: r.hit.obvious, exact: this._exactPlayer(input, r.hit.entity) });
    if (r.unverifiable) return { ok: false, reason: `Couldn't reach the football databases to verify "${input}", so it can't be accepted.`, unverifiable: true };
    if (local.length) return { ok: false, reason: `No record of ${local[0].player.name} playing for ${club.name}.` };
    return { ok: false, reason: `No record of a footballer called "${input}" at ${club.name}.` };
  }

  // Is `input` a club that `player` played for?
  async checkClub(input, player, ctx = {}) {
    const gender = ctx.gender || 'both';
    if (player.local != null && this.players[player.local]) {
      const p = this.players[player.local];
      const hits = this.findClubsLocal(input, gender, p.clubs);
      if (hits.length) {
        const c = hits[0].club;
        return this._result(this.clubEntity(c), {
          source: 'local',
          fame: p.fame,
          obvious: p.fame >= 3 || p.icons.includes(c.code),
          exact: hits[0].score === 1,
        });
      }
    }
    const local = this.findClubsLocal(input, gender);
    const r = await this._askSources('club', input, player, { gender }, local.slice(0, 2).map((h) => h.club.name));
    if (r.hit) return this._result(r.hit.entity, { source: r.source, fame: r.hit.fame, obvious: r.hit.obvious, exact: this._exactClub(input, r.hit.entity) });
    if (r.unverifiable) return { ok: false, reason: `Couldn't reach the football databases to verify "${input}", so it can't be accepted.`, unverifiable: true };
    if (local.length) return { ok: false, reason: `No record of ${player.name} playing for ${local[0].club.name}.` };
    return { ok: false, reason: `No record of ${player.name} playing for a club called "${input}".` };
  }

  // Was the answer typed correctly (so no "Did you mean...?" is needed)?
  _exactPlayer(input, ent) {
    const k = playerKey(input);
    const keys = new Set([playerKey(ent.name), playerKey(ent.name).split(' ').pop(), ...(ent.aliases || []).map(playerKey)]);
    if (ent.local != null && this.players[ent.local]) for (const x of this.players[ent.local].keys) keys.add(x);
    return keys.has(k);
  }
  _exactClub(input, ent) {
    const k = clubKey(input);
    const keys = new Set([clubKey(ent.name), ...(ent.aliases || []).map(clubKey)]);
    if (ent.local && this.clubs[ent.local]) for (const x of this.clubs[ent.local].keys) keys.add(x);
    return keys.has(k);
  }

  _wikidataSource() {
    const v = this;
    return {
      name: 'wikidata',
      async findPlayer(input, club, ctx) {
        const clubQid = club.qid || (await v._resolveQid(club, 'club'));
        if (!clubQid) return null;
        const rows = await v._wdPlayersAtClub(uniq([input, ...(ctx.localNames || [])]), clubQid, ctx.gender);
        if (!rows.length) return null;
        const r = rows[0];
        const mapped = v._mapPlayer(r.label, ctx.gender);
        const ent = mapped ? v.playerEntity(mapped) : { type: 'player', key: r.qid, name: r.label, local: null, qid: r.qid, fame: fameFromLinks(r.links) };
        ent.qid = r.qid;
        if (mapped) v._remember('qid:player:' + mapped.id, r.qid);
        return {
          entity: ent,
          fame: mapped ? mapped.fame : fameFromLinks(r.links),
          obvious: !!((mapped && (mapped.fame >= 3 || (club.local && mapped.icons.includes(club.local)))) || r.links >= 90 || r.apps >= 150),
        };
      },
      async findClub(input, player, ctx) {
        const playerQid = player.qid || (await v._resolveQid(player, 'player'));
        if (!playerQid) return null;
        const rows = await v._wdClubsOfPlayer(uniq([input, ...(ctx.localNames || [])]), playerQid);
        if (!rows.length) return null;
        const r = rows[0];
        const mapped = v._mapClub(r.label, ctx.gender);
        const ent = mapped ? v.clubEntity(mapped) : { type: 'club', key: r.qid, name: r.label, local: null, qid: r.qid };
        ent.qid = r.qid;
        if (mapped) v._remember('qid:club:' + mapped.code, r.qid);
        const lp = player.local != null ? v.players[player.local] : null;
        return {
          entity: ent,
          fame: lp ? lp.fame : player.fame || 1,
          obvious: !!((lp && (lp.fame >= 3 || (mapped && lp.icons.includes(mapped.code)))) || r.apps >= 150 || (player.fame || 1) >= 3),
        };
      },
    };
  }

  // Every club this player is known to have played for: the offline database,
  // Wikidata's full career list and API-Football's career list, merged.
  // Returns null when no source could say (then we never swap on a guess).
  async knownClubs(player, ctx = {}) {
    const gender = ctx.gender || 'both';
    const clubs = [];
    let answered = false;
    if (player.local != null && this.players[player.local]) {
      for (const code of this.players[player.local].clubs) {
        if (this._genderOk(this.clubs[code].gender, gender)) clubs.push(this.clubEntity(this.clubs[code]));
      }
      answered = true;
    }
    const tasks = [];
    if (this.useWikidata) {
      tasks.push((async () => {
        const qid = player.qid || (await this._resolveQid(player, 'player'));
        if (!qid) return;
        for (const r of await this._wdAllClubs(qid)) {
          if (YOUTH_RE.test(r.label) || !womenOk(r.label, gender)) continue;
          const mapped = this._mapClub(r.label, gender);
          const ent = mapped ? this.clubEntity(mapped) : { type: 'club', key: r.qid, name: r.label, local: null };
          ent.qid = r.qid;
          clubs.push(ent);
        }
        answered = true;
      })());
    }
    const af = (this.sources || []).find((x) => x.name === 'api-football');
    if (af) {
      tasks.push((async () => {
        let id = player.afId;
        if (!id) {
          const cands = await af.searchPlayers([player.name]);
          const best = cands.find((c) => c.s === 1);
          if (!best) return;
          id = best.p.id;
        }
        for (const t of await af.careerTeams(id)) {
          if (YOUTH_RE.test(t.name) || !womenOk(t.name, gender)) continue;
          const mapped = this._mapClub(t.name, gender);
          if (!mapped && (await af.isNational(t.id))) continue;
          clubs.push(mapped ? this.clubEntity(mapped) : { type: 'club', key: 'AFT:' + t.id, name: t.name, local: null });
        }
        answered = true;
      })());
    }
    await Promise.all(tasks.map((p) => p.catch(() => {})));
    return answered ? clubs : null;
  }

  // True when every club the player is known to have played for is already in
  // the chain. Names from different sources are matched loosely
  // ("Birmingham" = "Birmingham City", "Sunderland A.F.C." = "Sunderland").
  async isDeadEnd(player, isUsed, ctx = {}) {
    const clubs = await this.knownClubs(player, ctx);
    if (!clubs || !clubs.length) return false;
    const usedKeys = (ctx.usedClubNames || []).map(clubKey).filter(Boolean);
    return clubs.every((c) => isUsed(c) || usedKeys.some((k) => sameClubKey(clubKey(c.name), k)));
  }

  async _wdAllClubs(playerQid) {
    const q = `SELECT ?c ?cLabel WHERE {
      wd:${playerQid} p:P54 ?st . ?st ps:P54 ?c .
      FILTER NOT EXISTS { ?c wdt:P31/wdt:P279* wd:${WD.nationalTeam} }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,es,fr,de,it,pt,nl". }
    } LIMIT 80`;
    const rows = await this._sparql(q);
    return rows.map((r) => ({ qid: idOf(r.c.value), label: r.cLabel ? r.cLabel.value : idOf(r.c.value) }));
  }

  _result(entity, meta) {
    return { ok: true, entity, ...meta };
  }

  _mapPlayer(label, gender) {
    const hits = this.findPlayersLocal(label, gender).filter((h) => h.score === 1);
    return hits.length === 1 ? hits[0].player : null;
  }
  _mapClub(label, gender) {
    if (YOUTH_RE.test(label)) return null;
    const hits = this.findClubsLocal(label, gender).filter((h) => h.score === 1);
    return hits.length ? hits[0].club : null;
  }

  // ---------- Wikidata ----------
  async _resolveQid(ent, type) {
    const cacheKey = `qid:${type}:${ent.local}`;
    if (ent.local != null && this.cache.has(cacheKey)) return this.cache.get(cacheKey);
    const filter = type === 'player'
      ? `?x wdt:P106 wd:${WD.footballer} .`
      : `?x wdt:P31/wdt:P279* wd:${WD.footballClub} .`;
    const q = `SELECT ?x ?links WHERE {
      ${searchService(ent.name, '?x', 10)}
      ${filter}
      OPTIONAL { ?x wikibase:sitelinks ?links }
    } ORDER BY DESC(?links) LIMIT 3`;
    const rows = await this._sparql(q);
    const qid = rows.length ? idOf(rows[0].x.value) : null;
    if (ent.local != null && qid) this._remember(cacheKey, qid);
    return qid;
  }

  async _wdPlayersAtClub(terms, clubQid, gender) {
    const genderFilter = gender === 'w' ? `?p wdt:P21 wd:${WD.female} .`
      : gender === 'm' ? `FILTER NOT EXISTS { ?p wdt:P21 wd:${WD.female} }` : '';
    const unions = terms.map((t) => `{ ${searchService(t, '?p', 15)} }`).join(' UNION ');
    const q = `SELECT ?p ?pLabel (MAX(?l) AS ?links) (MAX(?a) AS ?apps) WHERE {
      ${unions}
      ?p wdt:P106 wd:${WD.footballer} .
      ?p p:P54 ?st . ?st ps:P54 wd:${clubQid} .
      OPTIONAL { ?st pq:P1350 ?a }
      OPTIONAL { ?p wikibase:sitelinks ?l }
      ${genderFilter}
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,es,fr,de,it,pt,nl". }
    } GROUP BY ?p ?pLabel ORDER BY DESC(?links) LIMIT 5`;
    const rows = await this._sparql(q);
    return rows.map((r) => ({ qid: idOf(r.p.value), label: r.pLabel ? r.pLabel.value : idOf(r.p.value), links: num(r.links), apps: num(r.apps) }));
  }

  async _wdClubsOfPlayer(terms, playerQid) {
    const unions = terms.map((t) => `{ ${searchService(t, '?c', 15)} }`).join(' UNION ');
    const q = `SELECT ?c ?cLabel (MAX(?l) AS ?links) (MAX(?a) AS ?apps) WHERE {
      ${unions}
      wd:${playerQid} p:P54 ?st . ?st ps:P54 ?c .
      OPTIONAL { ?st pq:P1350 ?a }
      OPTIONAL { ?c wikibase:sitelinks ?l }
      FILTER NOT EXISTS { ?c wdt:P31/wdt:P279* wd:${WD.nationalTeam} }
      SERVICE wikibase:label { bd:serviceParam wikibase:language "en,es,fr,de,it,pt,nl". }
    } GROUP BY ?c ?cLabel ORDER BY DESC(?links) LIMIT 10`;
    const rows = await this._sparql(q);
    return rows
      .map((r) => ({ qid: idOf(r.c.value), label: r.cLabel ? r.cLabel.value : idOf(r.c.value), links: num(r.links), apps: num(r.apps) }))
      .filter((r) => !YOUTH_RE.test(r.label)); // a youth/reserve side isn't the club
  }

  async _sparql(query) {
    const key = 'q:' + query.replace(/\s+/g, ' ');
    if (this.cache.has(key)) return this.cache.get(key);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), this.timeoutMs);
    try {
      const res = await this.fetch(this.endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/sparql-results+json',
          'User-Agent': 'FootballChain/1.0 (multiplayer football quiz; answer validation)',
        },
        body: 'query=' + encodeURIComponent(query),
        signal: ctrl.signal,
      });
      if (!res.ok) throw new Error('Wikidata HTTP ' + res.status);
      const json = await res.json();
      const rows = (json.results && json.results.bindings) || [];
      this._remember(key, rows);
      return rows;
    } finally {
      clearTimeout(t);
    }
  }

  // ---------- cache ----------
  _remember(k, v) {
    this.cache.set(k, v);
    if (this.cache.size > 20000) this.cache.delete(this.cache.keys().next().value);
    this._scheduleSave();
  }
  _loadCache() {
    if (!this.cacheFile) return;
    try {
      const obj = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      for (const [k, v] of Object.entries(obj)) this.cache.set(k, v);
    } catch {}
  }
  _scheduleSave() {
    if (!this.cacheFile || this._saveT) return;
    this._saveT = setTimeout(() => {
      this._saveT = null;
      try {
        fs.mkdirSync(path.dirname(this.cacheFile), { recursive: true });
        fs.writeFileSync(this.cacheFile, JSON.stringify(Object.fromEntries(this.cache)));
      } catch {}
    }, 2000);
    this._saveT.unref && this._saveT.unref();
  }
}

function searchService(term, v, limit) {
  return `SERVICE wikibase:mwapi {
        bd:serviceParam wikibase:endpoint "www.wikidata.org";
                        wikibase:api "EntitySearch";
                        mwapi:search "${sparqlStr(term)}";
                        mwapi:language "en";
                        mwapi:limit "${limit}".
        ${v} wikibase:apiOutputItem mwapi:item.
      }`;
}
function sparqlStr(s) {
  return String(s).slice(0, 80).replace(/[\\"\n\r\t]/g, ' ').trim();
}
const WOMEN_RE = /\b(women|womens|ladies|femenino|femeni|feminin|feminine|frauen|wfc)\b|\sW$|\bW\.?F\.?C\.?$/i;
function womenOk(label, gender) {
  if (!gender || gender === 'both') return true;
  return gender === 'w' ? WOMEN_RE.test(label) : !WOMEN_RE.test(label);
}
function sameClubKey(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const [sh, lg] = a.length <= b.length ? [a, b] : [b, a];
  if (sh.length >= 7 && (lg.startsWith(sh + ' ') || lg.endsWith(' ' + sh))) return true;
  return score(a, b) >= 0.8;
}
function idOf(uri) { return uri.split('/').pop(); }
function num(b) { return b ? Number(b.value) || 0 : 0; }
function uniq(a) { const s = new Set(); return a.filter((x) => { const k = x.toLowerCase(); if (s.has(k)) return false; s.add(k); return true; }); }
function fameFromLinks(n) { return n >= 90 ? 3 : n >= 35 ? 2 : 1; }

module.exports = { Validator, WD };
