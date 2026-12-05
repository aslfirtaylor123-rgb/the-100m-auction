// Fantasy Premier League public data (no key needed). Runs on the server only.

export const FPL_SOURCE = 'Fantasy Premier League (fantasy.premierleague.com)';
export const TOP_N = 300;

export async function fetchJson(url, { fetchImpl = fetch, timeoutMs = 20000, headers = {} } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { headers: { Accept: 'application/json', 'User-Agent': 'The100mAuction/1.0', ...headers }, signal: ctrl.signal });
    if (!res.ok) throw new Error(`${url} responded ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

export function seasonLabel(bootstrap) {
  const first = bootstrap?.events?.[0]?.deadline_time;
  const y = first ? new Date(first).getUTCFullYear() : new Date().getUTCFullYear();
  return `${y}/${String((y + 1) % 100).padStart(2, '0')}`;
}

export const normName = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/ø/gi, 'o')
    .replace(/ß/g, 'ss')
    .replace(/ı/g, 'i')
    .toLowerCase()
    .replace(/[^a-z ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Rank eligible players: current Premier League clubs only, players who've left
 * (FPL status "u") or been removed are excluded, duplicates collapsed.
 * Order: FPL points desc, minutes desc, FPL player id asc.
 */
export function rankBootstrap(bootstrap) {
  if (!Array.isArray(bootstrap?.elements) || !Array.isArray(bootstrap?.teams)) throw new Error('FPL data is missing players or teams');
  if (bootstrap.teams.length !== 20) throw new Error(`Expected 20 Premier League clubs, got ${bootstrap.teams.length}`);
  const teams = new Map(bootstrap.teams.map((t) => [t.id, t]));
  const excluded = { left: 0, removed: 0, noClub: 0, duplicate: 0 };
  const byId = new Map();
  const byCode = new Map();
  for (const e of bootstrap.elements) {
    const team = teams.get(e.team);
    if (!team) {
      excluded.noClub++;
      continue;
    }
    if (e.removed) {
      excluded.removed++;
      continue;
    }
    if (e.status === 'u') {
      excluded.left++;
      continue;
    }
    const p = {
      id: String(e.id),
      code: e.code ? String(e.code) : null,
      name: e.web_name,
      fullName: `${e.first_name} ${e.second_name}`.trim(),
      club: team.short_name,
      clubName: team.name,
      teamCode: team.code,
      points: Number(e.total_points) || 0,
      minutes: Number(e.minutes) || 0,
      elementType: e.element_type,
      status: e.status,
      photo: e.code ? `https://resources.premierleague.com/premierleague/photos/players/110x140/p${e.code}.png` : null,
    };
    if (byId.has(p.id)) {
      excluded.duplicate++;
      continue;
    }
    const prev = p.code && byCode.get(p.code);
    if (prev) {
      excluded.duplicate++;
      if (better(p, prev)) {
        byId.delete(prev.id);
        byId.set(p.id, p);
        byCode.set(p.code, p);
      }
      continue;
    }
    byId.set(p.id, p);
    if (p.code) byCode.set(p.code, p);
  }
  const ranked = [...byId.values()].sort(compareRank);
  ranked.forEach((p, i) => (p.rank = i + 1));
  return { season: seasonLabel(bootstrap), ranked, excluded, totalElements: bootstrap.elements.length };
}

export function compareRank(a, b) {
  return b.points - a.points || b.minutes - a.minutes || idNum(a.id) - idNum(b.id) || String(a.id).localeCompare(String(b.id));
}
const idNum = (id) => (Number.isFinite(Number(id)) ? Number(id) : Number.MAX_SAFE_INTEGER);
const better = (a, b) => compareRank(a, b) < 0;
