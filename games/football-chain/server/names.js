// Name normalisation and conservative fuzzy matching.
// Fuzzy matching only forgives spelling slips (accents, a typo or two);
// it never decides whether a connection is real — that is always checked
// against the database afterwards.
'use strict';

const SPECIAL = { ø: 'o', Ø: 'o', æ: 'ae', Æ: 'ae', ß: 'ss', ł: 'l', Ł: 'l', đ: 'd', Đ: 'd', ı: 'i', œ: 'oe', Œ: 'oe', þ: 'th', ð: 'd' };

function fold(s) {
  return String(s || '')
    .replace(/[øØæÆßłŁđĐıœŒþð]/g, (c) => SPECIAL[c])
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[.'’`´]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// Words that don't distinguish clubs ("FC", "Calcio", "Women"...)
const CLUB_NOISE = new Set([
  'fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ss', 'ssc', 'cd', 'rc', 'rcd', 'ud', 'sl', 'vfl', 'sv', 'tsg', 'ogc',
  'club', 'calcio', 'football', 'futbol', 'futebol', 'the', 'fk', 'sk', 'jk', 'bc', 'acf', 'aj', 'losc',
  'women', 'womens', 'ladies', 'wfc', 'lfc', 'femeni', 'femenino', 'feminine', 'feminin', 'w', 'frauen', 'f',
]);

function clubKey(s) {
  const t = fold(s).split(' ').filter((w) => w && !CLUB_NOISE.has(w));
  return t.join(' ');
}

function playerKey(s) {
  return fold(s);
}

// Optimal-string-alignment distance (Levenshtein + adjacent transposition).
function distance(a, b, max = 99) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const m = a.length, n = b.length;
  let prev2 = null, prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      if (prev2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[n];
}

// How many typos we forgive for a string of this length.
function tolerance(len) {
  if (len <= 4) return 0;
  if (len <= 7) return 1;
  if (len <= 13) return 2;
  return 3;
}

// Score how well `input` (already keyed) matches `candidate` (keyed).
// 1 = exact, 0.9 = all words match with small typos, 0.8 = whole-string typo, 0 = no match.
function score(input, candidate) {
  if (!input || !candidate) return 0;
  if (input === candidate) return 1;
  const d = distance(input, candidate, 3);
  if (d <= tolerance(Math.min(input.length, candidate.length))) return 0.85 - d * 0.02;
  // Word-level: every typed word must match a distinct word of the candidate.
  const iw = input.split(' '), cw = candidate.split(' ');
  if (iw.length >= 2 && iw.length <= cw.length) {
    const used = new Set();
    for (const w of iw) {
      let hit = -1;
      for (let k = 0; k < cw.length; k++) {
        if (used.has(k)) continue;
        if (distance(w, cw[k], 2) <= tolerance(Math.min(w.length, cw[k].length))) { hit = k; break; }
      }
      if (hit < 0) return 0;
      used.add(hit);
    }
    return iw.length === cw.length ? 0.9 : 0.75;
  }
  return 0;
}

module.exports = { fold, clubKey, playerKey, distance, score };
