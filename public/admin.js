import { POSITIONS, TYPE_NAME_PLURAL } from '/shared/formation.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = (t) => (t ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(t)) : 'never');
let token = sessionStorage.getItem('adminToken');
let players = [];
let editing = null;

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
  const st = await call('GET', '/api/admin/status');
  if (!st.ok) return;
  renderStatus(st.status);
  const pl = await call('GET', '/api/admin/players');
  players = pl.players || [];
  renderPlayers();
}

function renderStatus(s) {
  const m = s.meta;
  const rows = [];
  if (!s.available) rows.push('<p class="err"><strong>No player data yet.</strong> Hosts can only start demo rooms until a refresh succeeds or you import a CSV dataset.</p>');
  else {
    rows.push(`<p><strong>${esc(m.label)}</strong> · Season ${esc(m.season)} · ${s.count} players · Source: ${esc(m.source)} · Last successful refresh: ${fmt(m.refreshedAt)}${s.kind === 'csv' ? ' (CSV import is active)' : ''}</p>`);
    if (m.excluded) rows.push(`<p class="muted">Excluded before ranking: ${m.excluded.left} who left their club or the league, ${m.excluded.removed} removed, ${m.excluded.duplicate} duplicates.</p>`);
    rows.push(`<p>${s.needsReview ? `<span class="badge badge-amber">${s.needsReview} need review</span>` : '<span class="badge badge-green">All positions mapped</span>'} ${s.unplayable ? `<span class="badge badge-amber">${s.unplayable} with no position (left out of games)</span>` : ''}</p>`);
    rows.push(`<div class="supply">${Object.entries(s.supply).map(([t, n]) => `<span>${esc(TYPE_NAME_PLURAL[t])}: ${n} (enough for ${s.maxManagersByType[t]} teams)</span>`).join('')}</div>`);
    rows.push(`<p class="muted">Detailed positions provider: ${s.providerConfigured ? (m.positionsProvider ? `${esc(m.positionsProvider.name)}, ${m.positionsProvider.matched} matched, ${m.positionsProvider.detailed} with a detailed position` : `configured but not used${m.providerError ? `: ${esc(m.providerError)}` : ''}`) : 'not configured (set FOOTBALL_DATA_API_KEY to try football-data.org)'}. Bundled seed mapping and your edits fill the rest.</p>`);
  }
  if (s.lastError) rows.push(`<p class="err">Last refresh attempt failed ${fmt(s.lastError.at)}: ${esc(s.lastError.message)}${s.available ? '. Using the saved copy.' : ''}</p>`);
  if (s.kind === 'csv') rows.push('<p><button class="btn btn-small" id="btn-use-live" type="button">Switch back to live FPL data</button></p>');
  $('status').innerHTML = rows.join('');
  $('btn-use-live')?.addEventListener('click', async () => {
    const r = await call('POST', '/api/admin/source', { kind: 'live' });
    if (!r.ok) alert(r.error);
    load();
  });
}

function renderPlayers() {
  const q = $('q').value.trim().toLowerCase();
  const only = $('only-review').checked;
  const list = players.filter((p) => (!only || p.needsReview || p.key === editing) && (!q || `${p.name} ${p.fullName} ${p.club}`.toLowerCase().includes(q)));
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
            <td>${esc(p.club)}</td><td>${p.points}</td>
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
    const r = await call('PUT', `/api/admin/positions/${encodeURIComponent(t.dataset.save)}`, { positions, name: p?.name });
    if (!r.ok) return alert(r.error);
    editing = null;
    load();
  } else if (t.dataset.clear) {
    await call('DELETE', `/api/admin/positions/${encodeURIComponent(t.dataset.clear)}`);
    editing = null;
    load();
  }
});
$('q').addEventListener('input', renderPlayers);
$('only-review').addEventListener('change', renderPlayers);

$('btn-refresh').addEventListener('click', async (e) => {
  e.target.disabled = true;
  e.target.textContent = 'Refreshing…';
  const r = await call('POST', '/api/admin/refresh');
  e.target.disabled = false;
  e.target.textContent = 'Refresh from FPL now';
  if (!r.ok) alert(`Refresh failed: ${r.error}`);
  load();
});

$('btn-export').addEventListener('click', async () => {
  const res = await fetch('/api/admin/export.csv', { headers: { Authorization: `Bearer ${token}` } });
  if (!res.ok) return alert('Nothing to export yet.');
  const blob = await res.blob();
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'top300-positions.csv';
  a.click();
});

$('form-import').mode.addEventListener('change', (e) => ($('season-wrap').hidden = e.target.value !== 'dataset'));
$('form-import').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const file = f.file.files[0];
  const csv = file ? await file.text() : f.csv.value;
  if (f.mode.value === 'dataset' && !confirm('Replace the player list used by new rooms with this CSV?')) return;
  const r = await call('POST', '/api/admin/import', { csv, mode: f.mode.value, season: f.season.value, filename: file?.name || 'pasted.csv' });
  const errs = (r.errors || []).slice(0, 15).map((x) => `<li>${esc(x)}</li>`).join('');
  $('import-result').innerHTML = r.ok
    ? `<p class="ok">Imported ${r.updated ?? r.imported} rows.</p>${errs ? `<ul class="err">${errs}</ul>` : ''}`
    : `<ul class="err">${errs || `<li>${esc(r.error || 'Import failed')}</li>`}</ul>`;
  if (r.ok) load();
});

if (token) load();
else showLogin();
