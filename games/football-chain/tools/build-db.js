#!/usr/bin/env node
// Football Chain: build the big player database from Wikidata.
//
// Run it once on your own computer (it needs the internet and Node 18 or newer):
//
//     node tools/build-db.js            the full download (about 1-2 hours)
//     node tools/build-db.js --sample   a quick test (about a minute) to check it all works
//
// It looks up every club in the leagues listed below, then every footballer who
// has played for those clubs (loans included), and saves the lot to
//     server/data/generated/world.json.gz
// which the game loads when it starts. Upload that file to GitHub in the same folder.
//
// If it stops (internet drops, laptop sleeps), just run it again: everything it
// already downloaded is saved in tools/.wd-cache and it carries on where it left off.
//
// Data: Wikidata (https://www.wikidata.org), free to reuse under CC0.
'use strict';
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

// ---------------------------------------------------------------------------
// The leagues. Each entry is the league's English Wikipedia page title (other
// names in the list are tried if the first isn't found). Add or remove lines freely.
const LEAGUES = [
  // ---- Europe ----
  ['Europe', 'England', 'Premier League'],
  ['Europe', 'England', 'EFL Championship'],
  ['Europe', 'England', 'EFL League One'],
  ['Europe', 'England', 'EFL League Two'],
  ['Europe', 'England', ['National League (English football)', 'National League (division)']],
  ['Europe', 'Scotland', 'Scottish Premiership'],
  ['Europe', 'Scotland', 'Scottish Championship'],
  ['Europe', 'Spain', 'La Liga'],
  ['Europe', 'Spain', ['Segunda División', 'Segunda División (Spain)']],
  ['Europe', 'Italy', 'Serie A'],
  ['Europe', 'Italy', 'Serie B'],
  ['Europe', 'Germany', 'Bundesliga'],
  ['Europe', 'Germany', '2. Bundesliga'],
  ['Europe', 'France', 'Ligue 1'],
  ['Europe', 'France', 'Ligue 2'],
  ['Europe', 'Netherlands', 'Eredivisie'],
  ['Europe', 'Netherlands', 'Eerste Divisie'],
  ['Europe', 'Portugal', 'Primeira Liga'],
  ['Europe', 'Portugal', ['Liga Portugal 2', 'Segunda Liga']],
  ['Europe', 'Belgium', ['Belgian Pro League', 'Belgian First Division A']],
  ['Europe', 'Turkey', 'Süper Lig'],
  ['Europe', 'Greece', ['Super League Greece', 'Super League Greece 1']],
  ['Europe', 'Austria', 'Austrian Football Bundesliga'],
  ['Europe', 'Switzerland', 'Swiss Super League'],
  ['Europe', 'Denmark', 'Danish Superliga'],
  ['Europe', 'Norway', 'Eliteserien'],
  ['Europe', 'Sweden', 'Allsvenskan'],
  ['Europe', 'Finland', 'Veikkausliiga'],
  ['Europe', 'Russia', 'Russian Premier League'],
  ['Europe', 'Ukraine', 'Ukrainian Premier League'],
  ['Europe', 'Poland', 'Ekstraklasa'],
  ['Europe', 'Czech Republic', ['Czech First League', 'Czech National Football League']],
  ['Europe', 'Slovakia', ['Slovak First Football League', 'Niké liga']],
  ['Europe', 'Croatia', ['Croatian Football League', 'SuperSport HNL']],
  ['Europe', 'Serbia', 'Serbian SuperLiga'],
  ['Europe', 'Slovenia', 'Slovenian PrvaLiga'],
  ['Europe', 'Hungary', 'Nemzeti Bajnokság I'],
  ['Europe', 'Romania', ['Liga I', 'SuperLiga (Romania)']],
  ['Europe', 'Bulgaria', ['First Professional Football League (Bulgaria)', 'Bulgarian First League']],
  ['Europe', 'Greece', 'Super League Greece 2'],
  ['Europe', 'Cyprus', 'Cypriot First Division'],
  ['Europe', 'Israel', 'Israeli Premier League'],
  ['Europe', 'Ireland', 'League of Ireland Premier Division'],
  ['Europe', 'Northern Ireland', 'NIFL Premiership'],
  ['Europe', 'Wales', 'Cymru Premier'],
  ['Europe', 'Bosnia and Herzegovina', 'Premier League of Bosnia and Herzegovina'],
  ['Europe', 'Kazakhstan', 'Kazakhstan Premier League'],
  ['Europe', 'Iceland', ['Besta deild karla', 'Úrvalsdeild karla (football)']],
  // ---- South America ----
  ['South America', 'Brazil', 'Campeonato Brasileiro Série A'],
  ['South America', 'Brazil', 'Campeonato Brasileiro Série B'],
  ['South America', 'Argentina', ['Argentine Primera División', 'Liga Profesional de Fútbol']],
  ['South America', 'Argentina', ['Primera Nacional', 'Primera B Nacional']],
  ['South America', 'Uruguay', 'Uruguayan Primera División'],
  ['South America', 'Chile', 'Chilean Primera División'],
  ['South America', 'Colombia', 'Categoría Primera A'],
  ['South America', 'Paraguay', 'Paraguayan Primera División'],
  ['South America', 'Peru', ['Liga 1 (Peru)', 'Peruvian Primera División']],
  ['South America', 'Ecuador', ['Ecuadorian Serie A', 'LigaPro Serie A']],
  ['South America', 'Bolivia', 'Bolivian Primera División'],
  ['South America', 'Venezuela', ['Venezuelan Primera División', 'Liga FUTVE']],
  // ---- North and Central America ----
  ['North America', 'USA / Canada', 'Major League Soccer'],
  ['North America', 'USA', 'USL Championship'],
  ['North America', 'USA', ['North American Soccer League (1968–1984)', 'North American Soccer League (1968–84)']],
  ['North America', 'Canada', 'Canadian Premier League'],
  ['North America', 'Mexico', 'Liga MX'],
  ['North America', 'Mexico', ['Liga de Expansión MX', 'Ascenso MX']],
  ['North America', 'Costa Rica', ['Liga FPD', 'Primera División de Costa Rica']],
  ['North America', 'Honduras', 'Liga Nacional de Fútbol Profesional de Honduras'],
  ['North America', 'Guatemala', ['Liga Nacional de Fútbol de Guatemala', 'Liga Guate']],
  // ---- Asia (and Australia, which plays in Asia) ----
  ['Asia', 'Saudi Arabia', 'Saudi Pro League'],
  ['Asia', 'Japan', 'J1 League'],
  ['Asia', 'Japan', 'J2 League'],
  ['Asia', 'South Korea', 'K League 1'],
  ['Asia', 'China', 'Chinese Super League'],
  ['Asia', 'Qatar', 'Qatar Stars League'],
  ['Asia', 'United Arab Emirates', ['UAE Pro League', 'UAE Pro-League']],
  ['Asia', 'Iran', ['Persian Gulf Pro League', 'Iran Pro League']],
  ['Asia', 'Australia', ['A-League Men', 'A-League']],
  ['Asia', 'India', 'Indian Super League'],
  ['Asia', 'Thailand', 'Thai League 1'],
  ['Asia', 'Malaysia', 'Malaysia Super League'],
  ['Asia', 'Indonesia', ['Liga 1 (Indonesia)', 'Super League (Indonesia)']],
  ['Asia', 'Uzbekistan', 'Uzbekistan Super League'],
  ['Asia', 'Kuwait', 'Kuwait Premier League'],
  ['Asia', 'Iraq', ['Iraq Stars League', 'Iraqi Premier League']],
  ['Asia', 'Hong Kong', 'Hong Kong Premier League'],
  ['Asia', 'Vietnam', 'V.League 1'],
];

// Extra clubs to include even if their league isn't above (English Wikipedia titles).
const EXTRA_CLUBS = [];

// Who to keep: footballers born in 1950 or later, plus older legends who are well known.
const MIN_BIRTH_YEAR = 1950;
const LEGEND_SITELINKS = 40;

// ---------------------------------------------------------------------------
const SAMPLE = process.argv.includes('--sample');
const SPARQL = process.env.WD_SPARQL || 'https://query.wikidata.org/sparql';
const WP_API = process.env.WP_API || 'https://en.wikipedia.org/w/api.php';
const USER_AGENT = 'FootballChainDB/1.0 (https://football-chain.onrender.com; one-off database build for a football quiz)';
const CONCURRENCY = Number(process.env.WD_CONCURRENCY || 2);
const CACHE_DIR = process.env.WD_CACHE || path.join(__dirname, '.wd-cache');
const DEFAULT_OUT = fs.existsSync(path.join(__dirname, '..', 'server', 'data'))
  ? path.join(__dirname, '..', 'server', 'data', 'generated', 'world.json.gz')
  : path.join(process.cwd(), 'world.json.gz');
const OUT = argValue('--out') || (SAMPLE ? path.join(path.dirname(DEFAULT_OUT), 'world-sample.json.gz') : DEFAULT_OUT);
const LABEL_LANGS = 'en,es,pt,fr,de,it,nl,tr,ja,ko';

const YOUTH_RE = /\b(u-?\d{2}|under-?\d{2}|reserves?|academy|youth|juvenil|primavera|jong|castilla|b team|ii)\b|\s(B|C)$/i;
const WOMEN_RE = /\b(women|womens|ladies|femenino|femeni|feminin|feminine|frauen|wfc|femminile|feminino)\b|\sW$/i;

function argValue(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : null;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const idOf = (uri) => String(uri).split('/').pop();
const yearOf = (v) => {
  const m = /^(-?\d{4})/.exec(String(v || ''));
  return m ? Number(m[1]) : 0;
};
function fmtTime(ms) {
  const s = Math.round(ms / 1000);
  return s < 90 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

// ---------- fetching, with a cache so re-runs carry on where they stopped ----------
fs.mkdirSync(CACHE_DIR, { recursive: true });
let requests = 0;
let cacheHits = 0;

async function http(url, init, label) {
  for (let attempt = 1; ; attempt++) {
    let res;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 75_000);
      res = await fetch(url, { ...init, signal: ctrl.signal });
      clearTimeout(t);
    } catch (e) {
      if (attempt >= 6) throw new Error(`${label}: ${e.message}`);
      await sleep(4000 * attempt);
      continue;
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 6) throw new Error(`${label}: HTTP ${res.status}`);
      const ra = Number(res.headers.get('retry-after'));
      const wait = ra > 0 ? ra * 1000 : 5000 * attempt;
      if (res.status === 429) process.stdout.write(`\n   Wikidata asked us to slow down, waiting ${Math.round(wait / 1000)}s...`);
      await sleep(wait);
      continue;
    }
    if (!res.ok) throw new Error(`${label}: HTTP ${res.status}`);
    return res.json();
  }
}

async function cached(key, fn) {
  const file = path.join(CACHE_DIR, crypto.createHash('sha1').update(key).digest('hex') + '.json');
  if (fs.existsSync(file)) {
    try {
      cacheHits++;
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
  }
  const out = await fn();
  fs.writeFileSync(file, JSON.stringify(out));
  return out;
}

function sparql(query, label = 'Wikidata') {
  return cached('sparql:' + query, async () => {
    requests++;
    const json = await http(SPARQL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/sparql-results+json',
        'User-Agent': USER_AGENT,
      },
      body: 'query=' + encodeURIComponent(query),
    }, label);
    return (json.results && json.results.bindings) || [];
  });
}

// English Wikipedia titles -> Wikidata ids (follows redirects).
async function resolveTitles(titles) {
  const out = new Map();
  for (let i = 0; i < titles.length; i += 40) {
    const batch = titles.slice(i, i + 40);
    const url = `${WP_API}?action=query&format=json&formatversion=2&redirects=1&prop=pageprops&ppprop=wikibase_item&titles=${encodeURIComponent(batch.join('|'))}`;
    const json = await cached('wp:' + url, async () => {
      requests++;
      return http(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' } }, 'Wikipedia');
    });
    const q = json.query || {};
    const pages = new Map((q.pages || []).map((p) => [p.title, p]));
    const hop = new Map();
    for (const n of q.normalized || []) hop.set(n.from, n.to);
    for (const r of q.redirects || []) hop.set(r.from, r.to);
    for (const t of batch) {
      let cur = t;
      for (let k = 0; k < 3 && hop.has(cur); k++) cur = hop.get(cur);
      const p = pages.get(cur);
      if (p && !p.missing && p.pageprops && p.pageprops.wikibase_item) out.set(t, { qid: p.pageprops.wikibase_item, title: p.title });
    }
  }
  return out;
}

// Run `fn` over `items`, a few at a time.
async function pool(items, n, fn) {
  let next = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i], i);
    }
  });
  await Promise.all(workers);
}

// ---------- the queries ----------
// Only clubs and teams: players and seasons are tagged with their league too.
// (association football club, sports club, sports team, and anything that's a kind of those)
const clubsInLeagueQuery = (leagueQid) => `SELECT DISTINCT ?club ?clubLabel ?en ?links ?countryLabel WHERE {
  ?club wdt:P118 wd:${leagueQid} .
  ?club wdt:P31/wdt:P279* ?type .
  VALUES ?type { wd:Q476028 wd:Q847017 wd:Q12973014 }
  FILTER NOT EXISTS { ?club wdt:P31 wd:Q5 }
  FILTER NOT EXISTS { ?club wdt:P31 wd:Q28140340 }
  OPTIONAL { ?club rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?club wikibase:sitelinks ?links }
  OPTIONAL { ?club wdt:P17 ?country }
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${LABEL_LANGS}". }
}`;

const playersAtClubQuery = (clubQid) => `SELECT ?p ?pLabel ?en ?links ?birth ?start ?end ?apps ?female WHERE {
  ?p p:P54 ?st . ?st ps:P54 wd:${clubQid} .
  ?p wdt:P106 wd:Q937857 .
  OPTIONAL { ?st pq:P580 ?start }
  OPTIONAL { ?st pq:P582 ?end }
  OPTIONAL { ?st pq:P1350 ?apps }
  OPTIONAL { ?p rdfs:label ?en . FILTER(LANG(?en) = "en") }
  OPTIONAL { ?p wikibase:sitelinks ?links }
  OPTIONAL { ?p wdt:P569 ?birth }
  BIND(EXISTS { ?p wdt:P21 wd:Q6581072 } AS ?female)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "${LABEL_LANGS}". }
}`;

const aliasesQuery = (qids, withShort) => `SELECT ?x ?alt WHERE {
  VALUES ?x { ${qids.map((q) => 'wd:' + q).join(' ')} }
  { ?x skos:altLabel ?alt . FILTER(LANG(?alt) = "en") }
  ${withShort ? 'UNION { ?x wdt:P1813 ?alt . FILTER(LANG(?alt) = "en") }' : ''}
}`;

// ---------- main ----------
async function main() {
  const t0 = Date.now();
  console.log(`\nFootball Chain database builder${SAMPLE ? ' (SAMPLE run: just a few clubs, to check it works)' : ''}`);
  console.log('Data from Wikidata (wikidata.org). Already-downloaded parts are reused.\n');

  // 1. Leagues
  const leagueList = SAMPLE ? LEAGUES.filter((l) => ['Premier League', 'Saudi Pro League', 'Major League Soccer'].includes([].concat(l[2])[0])) : LEAGUES;
  const titles = [...new Set(leagueList.flatMap((l) => [].concat(l[2])))];
  const resolved = await resolveTitles(titles);
  const leagues = [];
  const missing = [];
  for (const [region, country, names] of leagueList) {
    const hit = [].concat(names).map((t) => resolved.get(t)).find(Boolean);
    if (hit && !leagues.some((l) => l.qid === hit.qid)) leagues.push({ region, country, title: hit.title, qid: hit.qid });
    else if (!hit) missing.push([].concat(names)[0]);
  }
  console.log(`1/4  Leagues: found ${leagues.length} of ${leagueList.length}.`);
  if (missing.length) console.log(`     Couldn't find on Wikipedia (skipped): ${missing.join('; ')}`);

  // 2. Clubs in those leagues
  const clubs = new Map(); // qid -> club
  let done = 0;
  await pool(leagues, CONCURRENCY, async (lg) => {
    const rows = await sparql(clubsInLeagueQuery(lg.qid), lg.title);
    let n = 0;
    for (const r of rows) {
      const qid = idOf(r.club.value);
      // The English name if there is one, otherwise the best other language.
      const label = r.en ? r.en.value : r.clubLabel ? r.clubLabel.value : qid;
      if (label === qid || YOUTH_RE.test(label) || WOMEN_RE.test(label)) continue;
      if (!clubs.has(qid)) {
        clubs.set(qid, { qid, label, links: Number(r.links ? r.links.value : 0), country: r.countryLabel ? r.countryLabel.value : lg.country, league: lg.title, region: lg.region });
        n++;
      }
    }
    lg.clubs = n;
    done++;
    process.stdout.write(`\r2/4  Clubs: ${done}/${leagues.length} leagues, ${clubs.size} clubs so far   `);
  });
  if (EXTRA_CLUBS.length) {
    const extra = await resolveTitles(EXTRA_CLUBS);
    for (const [, { qid, title }] of extra) if (!clubs.has(qid)) clubs.set(qid, { qid, label: title, links: 0, country: '', league: '', region: '' });
  }
  console.log(`\r2/4  Clubs: ${clubs.size} clubs in ${leagues.length} leagues.                    `);
  const thin = leagues.filter((l) => l.clubs < 6).map((l) => `${l.title} (${l.clubs})`);
  if (thin.length) console.log(`     Few clubs found for: ${thin.join(', ')}`);

  // 3. Players at each club
  let clubList = [...clubs.values()].sort((a, b) => b.links - a.links);
  if (SAMPLE) clubList = clubList.slice(0, 12);
  const players = new Map(); // qid -> player
  const failed = [];
  done = 0;
  const t3 = Date.now();
  await pool(clubList, CONCURRENCY, async (club) => {
    let rows;
    try {
      rows = await sparql(playersAtClubQuery(club.qid), club.label);
    } catch (e) {
      failed.push(club.label);
      rows = [];
    }
    for (const r of rows) {
      if (r.female && r.female.value === 'true') continue;
      const qid = idOf(r.p.value);
      const label = r.en ? r.en.value : r.pLabel ? r.pLabel.value : qid;
      if (label === qid) continue;
      let p = players.get(qid);
      if (!p) players.set(qid, (p = { qid, label, links: 0, birth: 0, clubs: new Map() }));
      p.links = Math.max(p.links, Number(r.links ? r.links.value : 0));
      const by = yearOf(r.birth && r.birth.value);
      if (by && (!p.birth || by < p.birth)) p.birth = by;
      let spell = p.clubs.get(club.qid);
      if (!spell) p.clubs.set(club.qid, (spell = { apps: 0, start: 0, end: 0, seen: new Set() }));
      // One row per spell (and per extra value), so add apps once per distinct spell.
      const s = yearOf(r.start && r.start.value);
      const e = yearOf(r.end && r.end.value);
      const a = Number(r.apps ? r.apps.value : 0) || 0;
      const sk = `${s}-${e}-${a}`;
      if (!spell.seen.has(sk)) {
        spell.seen.add(sk);
        spell.apps += a;
      }
      if (s && (!spell.start || s < spell.start)) spell.start = s;
      if (e && e > spell.end) spell.end = e;
    }
    done++;
    const left = clubList.length - done;
    const per = (Date.now() - t3) / done;
    process.stdout.write(`\r3/4  Players: ${done}/${clubList.length} clubs, ${players.size} players so far, about ${fmtTime(left * per)} to go   `);
  });
  console.log(`\r3/4  Players: ${players.size} footballers found at ${clubList.length} clubs.                                   `);

  // Keep footballers from roughly the last 50 years, plus famous older legends.
  const kept = [...players.values()].filter((p) => {
    if (p.birth) return p.birth >= MIN_BIRTH_YEAR || p.links >= LEGEND_SITELINKS;
    const lastYear = Math.max(0, ...[...p.clubs.values()].map((s) => Math.max(s.start, s.end)));
    return lastYear >= 1975 || p.links >= 5;
  });

  // 4. Other names (nicknames, short names) for clubs and the better-known players
  const aliasTargets = [
    ...[...clubs.values()].map((c) => [c, true]),
    ...kept.filter((p) => p.links >= 4).map((p) => [p, false]),
  ];
  const aliases = new Map();
  const batches = [];
  for (let i = 0; i < aliasTargets.length; i += 250) batches.push(aliasTargets.slice(i, i + 250));
  done = 0;
  await pool(batches, CONCURRENCY, async (batch) => {
    const club = batch.filter(([, c]) => c).map(([x]) => x.qid);
    const ply = batch.filter(([, c]) => !c).map(([x]) => x.qid);
    for (const [qids, withShort] of [[club, true], [ply, false]]) {
      if (!qids.length) continue;
      let rows = [];
      try {
        rows = await sparql(aliasesQuery(qids, withShort), 'other names');
      } catch {}
      for (const r of rows) {
        const q = idOf(r.x.value);
        const a = r.alt.value.trim();
        if (!a || a.length > 40) continue;
        if (!aliases.has(q)) aliases.set(q, []);
        const list = aliases.get(q);
        if (list.length < 8 && !list.includes(a)) list.push(a);
      }
    }
    done++;
    process.stdout.write(`\r4/4  Other names: ${done}/${batches.length}   `);
  });
  console.log(`\r4/4  Other names: done.                `);

  // ---------- write the file ----------
  const clubOut = [...clubs.values()].sort((a, b) => b.links - a.links);
  const clubIdx = new Map(clubOut.map((c, i) => [c.qid, i]));
  const data = {
    v: 1,
    built: new Date().toISOString(),
    source: 'Wikidata (wikidata.org), CC0',
    sample: SAMPLE || undefined,
    leagues: leagues.map((l) => ({ q: l.qid, title: l.title, country: l.country, region: l.region })),
    clubs: clubOut.map((c) => [c.qid, c.label, aliases.get(c.qid) || [], c.country, c.league, c.links]),
    players: kept
      .sort((a, b) => b.links - a.links)
      .map((p) => [
        p.qid,
        p.label,
        (aliases.get(p.qid) || []).filter((a) => a !== p.label),
        p.links,
        p.birth,
        [...p.clubs.entries()].filter(([q]) => clubIdx.has(q)).map(([q, s]) => [clubIdx.get(q), s.apps, s.start, s.end]),
      ]),
  };
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const gz = zlib.gzipSync(JSON.stringify(data), { level: 9 });
  fs.writeFileSync(OUT, gz);

  console.log(`\nDone in ${fmtTime(Date.now() - t0)}: ${data.clubs.length} clubs and ${data.players.length} players.`);
  console.log(`Saved to ${OUT} (${(gz.length / 1048576).toFixed(1)} MB).`);
  if (failed.length) console.log(`Couldn't download ${failed.length} clubs (run it again to retry): ${failed.slice(0, 10).join(', ')}${failed.length > 10 ? '...' : ''}`);
  console.log(`(${requests} downloads, ${cacheHits} reused from earlier runs)`);

  if (SAMPLE) {
    console.log('\n--- Sample: copy everything from here down and send it to Claude ---');
    for (const l of leagues) console.log(`League: ${l.title} = ${l.qid}, ${l.clubs} clubs`);
    for (const c of clubList.slice(0, 6)) {
      const ps = kept.filter((p) => p.clubs.has(c.qid)).sort((a, b) => b.links - a.links);
      const top = ps.slice(0, 6).map((p) => {
        const s = p.clubs.get(c.qid);
        return `${p.label} (${s.start || '?'}-${s.end || 'now'}${s.apps ? `, ${s.apps} apps` : ''})`;
      });
      console.log(`${c.label} [${c.qid}, ${c.country}] ${ps.length} players, aka ${(aliases.get(c.qid) || []).slice(0, 4).join(' / ') || '-'}: ${top.join('; ')}`);
    }
    const star = kept.find((p) => /haaland|salah|ronaldo/i.test(p.label));
    if (star) console.log(`Example career: ${star.label}: ${[...star.clubs.keys()].map((q) => clubs.get(q).label).join(', ')}`);
    console.log('--- end of sample ---');
  } else {
    console.log('\nNext: upload that file to GitHub, in the folder server/data/generated, and Render will pick it up.');
  }
}

main().catch((e) => {
  console.error('\nSomething went wrong:', e.message);
  console.error('Check your internet connection and run it again; it will carry on where it stopped.');
  process.exit(1);
});
