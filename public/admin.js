import { POSITIONS, TYPE_NAME_PLURAL } from '/shared/formation.js';
import { MODES, MODE_BY_ID, DEFAULT_MODE } from '/shared/modes.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (t) => (t ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t)) : 'never');
let token = sessionStorage.getItem('adminToken');
let players = [];
let editing = null;
let mode = sessionStorage.getItem('adminMode') || DEFAULT_MODE;
if (!MODE_BY_ID[mode]) mode = DEFAULT_MODE;
const q = (url) => `${url}${url.includes('?') ? '&' : '?'}mode=${encodeURIComponent(mode)}`;

const CSV_HELP = {
  pl: 'Columns: <code>player_id, fpl_code, name, club, fpl_points, minutes, positions</code>. Ranked by fpl_points, then minutes.',
  current: 'Columns: <code>rank, player_id, name, club, club_name, score, minutes, rating, positions</code>. Ranked by rank (or score if there is no rank column). Use club codes such as RMA or BAR.',
  legends: 'Columns: <code>rank, player_id, name, full_name, club, club_name, era, positions</code>. Ranked by rank. One row per player; duplicate names are rejected. <code>era</code> is free text such as <code>1990s–2000s</code>; <code>club</code> is the representative club.',
};

const modeSel = $('admin-mode');
modeSel.innerHTML = MODES.filter((m) => m.kind !== 'demo').map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
modeSel.value = mode;
modeSel.addEventListener('change', () => {
  mode = modeSel.value;
  sessionStorage.setItem('adminMode', mode);
  editing = null;
  load();
});

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    sessionStorage.removeItem('adminToken');
    token = null;
    showLogin();
  }
  const json = await res.json().catch(() => ({}));
  return { status: res.status, ...json };
}

function showLogin() {
  $('login-card').hidden = false;
  $('admin-body').hidden = true;
}

$('form-login').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const res = await fetch('/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: f.password.value }) });
  const json = await res.json();
  if (!json.ok) {
    f.querySelector('.form-error').textContent = json.error;
    return;
  }
  token = json.token;
  sessionStorage.setItem('adminToken', token);
  load();
});

async function load() {
  $('login-card').hidden = true;
  $('admin-body').hidden = false;
  const def = MODE_BY_ID[mode];
  const isPl = mode === DEFAULT_MODE;
  $('btn-refresh').hidden = def.kind === 'legends';
  $('btn-refresh').textContent = isPl ? 'Refresh from FPL now' : 'Refresh from API-Football now';
  $('stat-head').textContent = def.kind === 'legends' ? 'Era' : isPl ? 'Pts' : 'Score';
  $('csv-help').innerHTML = `${CSV_HELP[isPl ? 'pl' : def.kind]} Separate several positions with <code>|</code>, e.g. <code>RW|ST</code>. Export CSV gives you the current list to edit.`;
  const st = await call('GET', q('/api/admin/status'));
  if (!st.ok) return;
  renderSummary(st.summary || []);
  renderStatus(st.status);
  const pl = await call('GET', q('/api/admin/players'));
  players = pl.players || [];
  renderPlayers();
}

function renderSummary(list) {
  $('modes-summary').innerHTML = list
    .filter((m) => m.kind !== 'demo')
    .map((m) => `<div>${m.available ? '<span class="badge badge-green">Playable</span>' : '<span class="badge badge-amber">Unavailable</span>'} ${esc(m.name)}${m.available ? ` · ${esc(m.season)} · up to ${m.maxManagers} managers` : ` · ${esc(m.reason)}`}</div>`)
    .join('');
}

function renderStatus(s) {
  const m = s.meta;
  const rows = [];
  if (!s.available) rows.push(`<p class="err"><strong>This mode can't be played yet.</strong> ${esc(s.reason || '')}</p>`);
  if (m) {
    const word = s.kind === 'bundled' || MODE_BY_ID[mode].kind === 'legends' ? 'Edition' : 'Season';
    const verb = s.kind === 'csv' ? 'Imported' : s.kind === 'bundled' ? 'Last reviewed' : 'Last successful refresh';
    const season = /edition/i.test(m.season || '') ? esc(m.season) : `${word} ${esc(m.season)}`;
    rows.push(`<p><strong>${esc(m.label)}</strong> · ${season} · ${s.count} players · Source: ${esc(m.source)} · ${verb}: ${s.kind === 'bundled' ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium' }).format(new Date(m.refreshedAt)) : fmt(m.refreshedAt)}${s.kind === 'csv' ? ' (CSV import is active)' : ''}</p>`);
    if (m.ranking) rows.push(`<p class="muted">Ranking: ${esc(m.ranking)}</p>`);
    if (m.excluded) rows.push(`<p class="muted">Excluded before ranking: ${Object.entries(m.excluded).map(([k, v]) => `${v} ${esc(EXCLUDED[k] || k)}`).join(', ')}.</p>`);
    rows.push(`<p>${s.needsReview ? `<span class="badge badge-amber">${s.needsReview} need review</span>` : '<span class="badge badge-green">All positions mapped</span>'} ${s.unplayable ? `<span class="badge badge-amber">${s.unplayable} with no position (left out of games)</span>` : ''}</p>`);
    if (s.supply) rows.push(`<div class="supply">${Object.entries(s.supply).map(([t, n]) => `<span>${esc(TYPE_NAME_PLURAL[t])}: ${n} (enough for ${s.maxManagersByType[t]} teams)</span>`).join('')}</div>`);
    if (MODE_BY_ID[mode].kind === 'current') rows.push(`<p class="muted">Detailed positions provider: ${s.providerConfigured ? (m.positionsProvider ? `${esc(m.positionsProvider.name)}, ${m.positionsProvider.matched} matched, ${m.positionsProvider.detailed} with a detailed position` : `configured but not used${m.providerError ? `: ${esc(m.providerError)}` : ''}`) : 'not configured (set FOOTBALL_DATA_API_KEY to try football-data.org)'}. ${mode === DEFAULT_MODE ? 'Bundled seed mapping and your' : 'Your'} edits fill the rest.</p>`);
  }
  if (MODE_BY_ID[mode].kind === 'current' && mode !== DEFAULT_MODE && !s.apiFootballConfigured && !s.hasLive) rows.push('<p class="muted">Live refresh needs API_FOOTBALL_KEY on the server. Until then you can import a 300-row CSV below.</p>');
  if (s.lastError) rows.push(`<p class="err">Last refresh attempt failed ${fmt(s.lastError.at)}: ${esc(s.lastError.message)}${s.available ? '. Using the saved copy.' : ''}</p>`);
  const back = MODE_BY_ID[mode].kind === 'legends' ? (s.hasBundled ? 'bundled' : null) : s.hasLive ? 'live' : null;
  if (s.kind === 'csv' && back) rows.push(`<p><button class="btn btn-small" id="btn-use-live" type="button">Switch back to the ${back === 'bundled' ? 'bundled curated list' : 'live data'}</button></p>`);
  if (s.kind !== 'csv' && s.hasCsv) rows.push('<p><button class="btn btn-small" id="btn-use-csv" type="button">Use my last CSV import instead</button></p>');
  $('status').innerHTML = rows.join('');
  $('btn-use-csv')?.addEventListener('click', async () => {
    const r = await call('POST', q('/api/admin/source'), { kind: 'csv' });
    if (!r.ok) alert(r.error);
    load();
  });
  $('btn-use-live')?.addEventListener('click', async () => {
    const r = await call('POST', q('/api/admin/source'), { kind: back });
    if (!r.ok) alert(r.error);
    load();
  });
}

const EXCLUDED = { left: 'who left their club or the league', removed: 'removed', duplicate: 'duplicates', notInSquad: 'not in a current squad', noMinutes: 'with no league minutes' };

function renderPlayers() {
  const term = $('q').value.trim().toLowerCase();
  const only = $('only-review').checked;
  const list = players.filter((p) => (!only || p.needsReview || p.key === editing) && (!term || `${p.name} ${p.fullName} ${p.club} ${p.clubName || ''}`.toLowerCase().includes(term)));
  $('players').querySelector('tbody').innerHTML = list.length
    ? list
        .map((p) => {
          const posCell =
            editing === p.key
              ? `<div class="pos-edit">${POSITIONS.map((x) => `<label><input type="checkbox" value="${x}" ${p.positions.includes(x) ? 'checked' : ''}>${x}</label>`).join('')}</div>
                 <div style="margin-top:6px;display:flex;gap:6px"><button class="btn btn-small btn-primary" data-save="${esc(p.key)}">Save</button><button class="btn btn-small" data-cancel>Cancel</button>${p.overridden ? `<button class="btn btn-small btn-ghost" data-clear="${esc(p.key)}">Remove my edit</button>` : ''}</div>`
              : `${esc(p.positions.join(' / ') || '-')}`;
          return `<tr>
            <td>${p.rank}</td>
            <td><strong>${esc(p.name)}</strong><br><span class="muted">${esc(p.fullName)}</span>${p.note ? `<div class="note">${esc(p.note)}</div>` : ''}</td>
            <td>${esc(p.club)}</td><td>${MODE_BY_ID[mode].kind === 'legends' ? esc(p.era || '') : esc(p.points ?? '')}</td>
            <td>${posCell}</td>
            <td>${esc(p.posSource)}${p.needsReview ? ' <span class="badge badge-amber">Review</span>' : ''}</td>
            <td>${editing === p.key ? '' : `<button class="btn btn-small" data-edit="${esc(p.key)}">Edit</button>`}</td>
          </tr>`;
        })
        .join('')
    : '<tr><td colspan="7" class="muted">Nothing to review. Untick the box to see everyone.</td></tr>';
}

$('players').addEventListener('click', async (e) => {
  const t = e.target;
  if (t.dataset.edit) {
    editing = t.dataset.edit;
    renderPlayers();
  } else if (t.dataset.cancel !== undefined) {
    editing = null;
    renderPlayers();
  } else if (t.dataset.save) {
    const row = t.closest('td');
    const positions = [...row.querySelectorAll('input:checked')].map((i) => i.value);
    const p = players.find((x) => x.key === t.dataset.save);
    const r = await call('PUT', q(`/api/admin/positions/${encodeURIComponent(t.dataset.save)}`), { positions, name: p?.name });
    if (!r.ok) return alert(r.error);
    editing = null;
    load();
  } else if (t.dataset.clear) {
    await call('DELETE', q(`/api/admin/positions/${encodeURIComponent(t.dataset.clear)}`));
    editing = null;
    load();
  }
});
$('q').addEventListener('input', renderPlayers);
$('only-review').addEventListener('change', renderPlayers);

$('btn-refresh').addEventListener('click', async (e) => {
  const label = e.target.textContent;
  e.target.disabled = true;
  e.target.textContent = mode === DEFAULT_MODE ? 'Refreshing…' : 'Refreshing (API-Football is slow on the free plan, this can take a few minutes)…';
  const r = await call('POST', q('/api/admin/refresh'));
  e.target.disabled = false;
  e.target.textContent = label;
  if (!r.ok) alert(`Refresh failed: ${r.error}`);
  load();
});

$('btn-export').addEventListener('click', async () => {
  const res = await fetch(q('/api/admin/export.csv'), { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return alert('Nothing to export yet.');
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${mode}-top300.csv`;
  a.click();
});

$('form-import').type.addEventListener('change', (e) => ($('season-wrap').hidden = e.target.value !== 'dataset'));
$('form-import').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const file = f.file.files[0];
  const csv = file ? await file.text() : f.csv.value;
  if (f.type.value === 'dataset' && !confirm(`Replace the ${MODE_BY_ID[mode].name} player list used by new rooms with this CSV?`)) return;
  const r = await call('POST', '/api/admin/import', { csv, type: f.type.value, mode, season: f.season.value, filename: file?.name || 'pasted.csv' });
  const errs = (r.errors || []).slice(0, 15).map((x) => `<li>${esc(x)}</li>`).join('');
  $('import-result').innerHTML = r.ok
    ? `<p class="ok">Imported ${r.updated ?? r.imported} rows.</p>${errs ? `<ul class="err">${errs}</ul>` : ''}`
    : `<ul class="err">${errs || `<li>${esc(r.error || 'Import failed')}</li>`}</ul>`;
  if (r.ok) load();
});

if (token) load();
else showLogin();
