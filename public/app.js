import { SLOTS, SLOT_BY_ID, SLOT_TYPES, canPlaySlot, playerTypes } from '/shared/formation.js';
import { fmtM } from '/shared/money.js';
import { clubColour } from '/clubs.js';
import { MODES, MODE_BY_ID, DEFAULT_MODE } from '/shared/modes.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const initials = (name) => String(name || '?').split(/[\s.\-]+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
const timeFmt = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' });

const S = {
  code: null, token: null, me: null, socket: null,
  room: null, you: null, players: {}, ranking: [], showPhotos: true,
  offset: 0, rttBest: Infinity,
  tab: 'auction', selected: null, finalIdx: 0, pending: null,
  pool: { q: '', pos: 'ALL', status: 'available' },
  lastLotNo: null, lastPrice: null, view: null,
};

const store = {
  get(code) {
    try { return JSON.parse(localStorage.getItem(`auction:${code}`)); } catch { return null; }
  },
  set(code, v) {
    localStorage.setItem(`auction:${code}`, JSON.stringify(v));
    localStorage.setItem('auction:last', code);
  },
  del(code) { localStorage.removeItem(`auction:${code}`); },
};

async function api(method, url, body) {
  try {
    const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok && json.ok !== false, status: res.status, ...json };
  } catch {
    return { ok: false, error: "Couldn't reach the server. Check your connection." };
  }
}

let toastTimer;
function toast(msg, bad = false) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.toggle('bad', bad);
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

function show(view) {
  S.view = view;
  for (const v of ['home', 'lobby', 'game', 'final', 'message']) $(`view-${v}`).hidden = v !== view;
}

function message(title, body) {
  $('message-title').textContent = title;
  $('message-body').textContent = body;
  show('message');
}

function dataLine(meta, { usingCache = false } = {}) {
  if (!meta) return '';
  const mode = meta.modeName ? `<strong>${esc(meta.modeName)}</strong> · ` : '';
  if (meta.isDemo) return `${mode}<strong>${esc(meta.label)}</strong> · ${esc(meta.ranking || 'Demo pool')}`;
  const when = meta.refreshedAt ? dateFmt.format(new Date(meta.refreshedAt)) : 'unknown';
  const verb = refreshVerb(meta.kind || meta.sourceKind);
  const season = /edition/i.test(meta.season || '') ? esc(meta.season) : `${esc(seasonWord(meta))} ${esc(meta.season)}`;
  return `${mode}${esc(meta.label)} · ${season} · Source: ${esc(meta.source)} · ${verb} ${esc(when)}${usingCache ? ' · <em>live refresh failing, using the saved copy</em>' : ''}`;
}
const refreshVerb = (kind) => (kind === 'csv' ? 'Imported' : kind === 'bundled' ? 'Last reviewed' : 'Refreshed');
const seasonWord = (meta) => ((meta.modeKind || MODE_BY_ID[meta.mode || meta.id]?.kind) === 'legends' || meta.sourceKind === 'bundled' || meta.kind === 'bundled' ? 'Edition' : 'Season');
const modeKind = () => S.room?.dataMeta?.modeKind || MODE_BY_ID[S.room?.mode]?.kind || 'current';

/** One-line stats for a player, worded for the mode's ranking. */
function statParts(p, { short = false } = {}) {
  const n = S.ranking.length || 300;
  const kind = modeKind();
  const parts = [];
  if (kind === 'legends') {
    parts.push(`#${p.rank} of ${n}`);
    if (p.era) parts.push(short ? p.era : `Era ${p.era}`);
    return parts;
  }
  const mode = S.room?.dataMeta?.mode || S.room?.mode;
  if (p.points !== null && p.points !== undefined) {
    if (mode === DEFAULT_MODE) parts.push(`${p.points} FPL pts`);
    else if (kind === 'demo') parts.push(`${p.points} pts`);
    else parts.push(`Score ${p.points}`);
  }
  if (!short && p.rating) parts.push(`Rating ${Number(p.rating).toFixed(2)}`);
  if (!short) parts.push(`#${p.rank} of ${n}`);
  if (!short && p.minutes) parts.push(`${Number(p.minutes).toLocaleString('en-GB')} mins`);
  return parts;
}

const serverNow = () => Date.now() + S.offset;

// ---------------------------------------------------------------- boot & home
async function boot() {
  const m = location.pathname.match(/^\/r\/([A-Za-z0-9]+)/);
  if (!m) return showHome();
  const code = m[1].toUpperCase();
  const claim = new URLSearchParams(location.search).get('claim');
  if (claim) {
    const r = await api('POST', `/api/rooms/${code}/claim`, { claim });
    history.replaceState(null, '', `/r/${code}`);
    if (r.ok) store.set(code, { token: r.token, managerId: r.managerId });
    else toast(r.error || 'That rejoin link has expired.', true);
  }
  const saved = store.get(code);
  if (saved?.token) return enterRoom(code, saved);
  const info = await api('GET', `/api/rooms/${code}`);
  if (!info.ok) return message('Room not found', info.error || "We couldn't find that room.");
  if (!info.joinable) {
    return message(
      info.status === 'lobby' ? 'This room is full' : 'This auction has already started',
      info.status === 'lobby' ? 'Rooms take up to 10 managers.' : 'The room is locked to new managers. If you were already playing on another device, ask the host for a rejoin link.',
    );
  }
  await showHome();
  const f = $('form-join');
  f.code.value = code;
  f.name.focus();
}

let homeModes = [];
async function showHome() {
  show('home');
  const st = await api('GET', '/api/status');
  homeModes = st.modes || [];
  const sel = $('create-mode');
  const prev = sel.value || DEFAULT_MODE;
  sel.innerHTML = MODES.map((m) => {
    const ms = homeModes.find((x) => x.id === m.id);
    return `<option value="${m.id}">${esc(m.name)}${ms && !ms.available ? ' (not available yet)' : ''}</option>`;
  }).join('');
  sel.value = prev;
  renderCreateBrief();
  $('passcode-wrap').hidden = !st.hostPasscodeRequired;
  const last = localStorage.getItem('auction:last');
  if (last && store.get(last)) {
    const p = $('rejoin-last');
    p.hidden = false;
    p.innerHTML = `Back to room <a href="/r/${esc(last)}">${esc(last)}</a>`;
  }
}

function renderCreateBrief() {
  const id = $('create-mode').value;
  const m = MODE_BY_ID[id];
  const ms = homeModes.find((x) => x.id === id);
  if (!m) return;
  let status = '';
  if (ms?.available) status = `Ready: ${esc(ms.season)}, up to ${ms.maxManagers} managers.`;
  else if (ms) status = `<span class="warn">Not playable yet.</span> ${esc(ms.reason)} You can still create the room and pick another mode in the lobby.`;
  $('create-mode-brief').innerHTML = `${esc(m.description)}<br>${status}`;
}
$('create-mode').addEventListener('change', renderCreateBrief);

$('form-create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const err = f.querySelector('.form-error');
  err.textContent = '';
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  const r = await api('POST', '/api/rooms', { name: f.name.value, team: f.team.value, passcode: f.passcode.value, mode: f.mode.value });
  btn.disabled = false;
  if (!r.ok) {
    err.textContent = r.error || 'Could not create the room.';
    return;
  }
  store.set(r.code, { token: r.token, managerId: r.managerId });
  history.pushState(null, '', `/r/${r.code}`);
  enterRoom(r.code, { token: r.token, managerId: r.managerId });
});

$('form-join').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const err = f.querySelector('.form-error');
  err.textContent = '';
  const code = f.code.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const saved = store.get(code);
  if (saved?.token) {
    history.pushState(null, '', `/r/${code}`);
    return enterRoom(code, saved);
  }
  const r = await api('POST', `/api/rooms/${code}/join`, { name: f.name.value, team: f.team.value });
  if (!r.ok) {
    err.textContent = r.error || 'Could not join that room.';
    return;
  }
  store.set(code, { token: r.token, managerId: r.managerId });
  history.pushState(null, '', `/r/${code}`);
  enterRoom(code, { token: r.token, managerId: r.managerId });
});

window.addEventListener('popstate', () => location.reload());

// ---------------------------------------------------------------- socket
function enterRoom(code, saved) {
  S.code = code;
  S.token = saved.token;
  S.me = saved.managerId;
  if (S.socket) S.socket.disconnect();
  const socket = io({ auth: { code, token: saved.token }, transports: ['websocket', 'polling'], reconnectionDelayMax: 4000 });
  S.socket = socket;
  socket.on('connect', () => {
    $('conn').hidden = true;
    S.rttBest = Infinity;
    syncClock();
  });
  socket.on('disconnect', () => ($('conn').hidden = false));
  socket.on('connect_error', (err) => {
    if (err.message === 'bad_token' || err.message === 'room_not_found') {
      socket.disconnect();
      store.del(code);
      if (err.message === 'room_not_found') return message('Room not found', 'This room no longer exists.');
      location.replace(`/r/${code}`);
      return;
    }
    $('conn').hidden = false;
  });
  socket.on('auth_error', (d) => {
    store.del(code);
    socket.disconnect();
    message(d?.title || "You're no longer in this room", d?.error || '');
  });
  socket.on('catalogue', (cat) => {
    S.players = Object.fromEntries(cat.players.map((p) => [p.id, p]));
    S.ranking = cat.players.map((p) => p.id);
    S.showPhotos = cat.showPhotos;
    S.lastLotNo = null;
    if (S.view === 'game') renderGame();
  });
  socket.on('room', onRoom);
  socket.on('lot', (d) => {
    if (!S.room) return;
    S.room.lot = d.lot;
    if (d.activity?.length) S.room.activity = [...S.room.activity, ...d.activity].slice(-60);
    if (S.view === 'game') {
      renderAuction();
      renderControls();
      renderFeed();
    }
  });
  socket.on('you', (y) => {
    S.you = y;
    if (S.view === 'final') renderVoting();
    if (S.view === 'game') {
      renderControls();
      renderTopbar();
    }
  });
  socket.on('presence', (d) => {
    if (!S.room) return;
    S.room.online = d.online;
    if (S.view === 'lobby') renderLobby();
    if (S.view === 'game') renderStandings();
  });
}

function syncClock(n = 4) {
  for (let i = 0; i < n; i++) {
    setTimeout(() => {
      const t0 = performance.now();
      const d0 = Date.now();
      S.socket.timeout(5000).emit('sync', {}, (err, r) => {
        if (err || !r?.t) return;
        const rtt = performance.now() - t0;
        if (rtt < S.rttBest) {
          S.rttBest = rtt;
          S.offset = r.t - (d0 + rtt / 2);
        }
      });
    }, i * 250);
  }
}
setInterval(() => {
  if (S.socket?.connected) {
    S.rttBest *= 1.5;
    syncClock(2);
  }
}, 60_000);
document.addEventListener('visibilitychange', () => {
  if (!document.hidden && S.socket?.connected) syncClock(2);
});

/** Emit with an ack; retry once on timeout with the same opId (server de-duplicates). */
function send(ev, payload) {
  return new Promise((resolve) => {
    const attempt = (n) => {
      S.socket.timeout(4000).emit(ev, payload, (err, res) => {
        if (!err) return resolve(res || { ok: false });
        if (n < 1) return attempt(n + 1);
        resolve({ ok: false, error: 'Connection problem. Check the price: your action may not have reached the server.' });
      });
    };
    attempt(0);
  });
}

function onRoom(r) {
  const prevStatus = S.room?.status;
  const prevMode = S.room?.mode;
  S.room = r;
  if (r.status === 'lobby' && prevMode && prevMode !== r.mode && r.hostId !== S.me) {
    toast(`The host switched to ${MODE_BY_ID[r.mode]?.name || 'another mode'}. Tap I'm ready again.`);
  }
  const meta = r.dataMeta || r.dataPreview;
  $('demo-banner').hidden = !meta?.isDemo;
  if (r.status === 'lobby') {
    show('lobby');
    renderLobby();
  } else if (r.status === 'auction') {
    if (S.view !== 'game') {
      show('game');
      setTab(S.tab);
    }
    renderGame();
  } else if (r.status === 'finished') {
    if (prevStatus !== 'finished' || S.view !== 'final') {
      S.finalIdx = Math.max(0, r.managers.findIndex((m) => m.id === S.me));
      show('final');
    }
    renderFinal();
  }
}

// ---------------------------------------------------------------- lobby
function renderLobby() {
  const r = S.room;
  const isHost = r.hostId === S.me;
  const me = r.managers.find((m) => m.id === S.me);
  const online = new Set(r.online || []);
  $('lobby-code').textContent = r.code;
  const link = `${location.origin}/r/${r.code}`;
  $('invite-link').value = link;
  $('btn-share-invite').hidden = !navigator.share;
  const ready = r.managers.filter((m) => m.ready).length;
  $('lobby-count').textContent = `${r.managers.length}/10 · ${ready} ready`;
  $('lobby-managers').innerHTML = r.managers
    .map(
      (m) => `<li>
        <span class="dot ${online.has(m.id) ? 'on' : ''}" title="${online.has(m.id) ? 'Online' : 'Offline'}"></span>
        <span class="who"><strong>${esc(m.name)}${m.id === S.me ? ' (you)' : ''}</strong><span>${esc(m.team)}</span></span>
        ${m.id === r.hostId ? '<span class="badge badge-grey">Host</span>' : ''}
        <span class="badge ${m.ready ? 'badge-green' : 'badge-grey'}">${m.ready ? 'Ready' : 'Not ready'}</span>
        ${isHost && m.id !== S.me ? `<button class="btn btn-small btn-ghost" data-kick="${esc(m.id)}" aria-label="Remove ${esc(m.name)}">Remove</button>` : ''}
      </li>`,
    )
    .join('');
  const btnReady = $('btn-ready');
  btnReady.setAttribute('aria-pressed', String(!!me?.ready));
  btnReady.textContent = me?.ready ? 'Ready ✓' : "I'm ready";
  btnReady.classList.toggle('btn-primary', !!me?.ready);
  $('host-controls').hidden = !isHost;
  $('guest-note').hidden = isHost;
  $('guest-note').innerHTML = me?.ready
    ? "You're ready. Waiting for the host to open the transfer window. Once it opens, the room locks to new managers."
    : "<strong>Tap I'm ready</strong> or the auction will start without you.";
  $('guest-note').classList.toggle('nudge', !me?.ready);
  $('btn-leave').hidden = isHost;
  const pc = r.poolCheck;
  const notReady = r.managers.length - ready;
  const startOk = ready >= 2 && ready <= 10 && (!pc || pc.ok);
  $('btn-start').disabled = !startOk;
  $('start-note').textContent =
    ready < 2
      ? 'You need at least 2 ready managers.'
      : pc && !pc.ok
        ? `Pick a mode that's ready to play, or fix this one on the Data admin page.`
        : `${ready} manager${ready === 1 ? '' : 's'} will play ${MODE_BY_ID[r.mode]?.short || ''}.${notReady ? ` ${notReady} not ready will be left out.` : ''} Each gets £100m. The room, the mode and the player pool lock when the window opens.`;
  renderModeCard(isHost);
}

function renderModeCard(isHost) {
  const r = S.room;
  const def = MODE_BY_ID[r.mode] || MODE_BY_ID[DEFAULT_MODE];
  const st = r.modeStatus || {};
  const sel = $('mode-select');
  $('mode-select-wrap').hidden = !isHost;
  $('mode-owner').textContent = isHost ? 'Only you can change this' : 'Chosen by the host';
  if (isHost) {
    const opts = MODES.map((m) => {
      const ms = (r.modes || []).find((x) => x.id === m.id);
      return `<option value="${m.id}">${esc(m.name)}${ms && !ms.available ? ' (unavailable)' : ''}</option>`;
    }).join('');
    if (sel.dataset.opts !== opts) {
      sel.innerHTML = opts;
      sel.dataset.opts = opts;
    }
    if (document.activeElement !== sel) sel.value = r.mode;
  }
  $('mode-name').textContent = def.name;
  $('mode-desc').textContent = def.description;
  const facts = [];
  if (st.season) facts.push([seasonWord({ ...st, mode: r.mode }), st.season]);
  if (st.ranking) facts.push(['Ranking', st.ranking]);
  if (st.source) facts.push(['Source', st.source]);
  if (st.refreshedAt) facts.push([refreshVerb(st.sourceKind), (st.sourceKind === 'bundled' ? dayFmt : dateFmt).format(new Date(st.refreshedAt)) + (st.usingCache ? ' (latest refresh failed; using this saved copy)' : '')]);
  if (st.count) facts.push(['Players', `${st.count}${st.needsReview ? ` · ${st.needsReview} with provisional positions` : ''}`]);
  $('mode-facts').innerHTML = facts.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('');
  const pc = r.poolCheck;
  const el = $('mode-status');
  if (!pc) {
    el.className = 'mode-status';
    el.textContent = 'Checking the player pool…';
  } else if (pc.ok) {
    el.className = 'mode-status ok';
    el.innerHTML = `<span class="icon" aria-hidden="true">✓</span><strong>Pool ready.</strong> Enough players for ${pc.managers} legal XIs${st.maxManagers ? ` (up to ${st.maxManagers} managers)` : ''}.`;
  } else {
    el.className = 'mode-status bad';
    const detail = pc.shortages?.length ? ` ${pc.shortages.map((s) => `${esc(s.label)}: need ${s.needed}, ${s.eligible} eligible`).join('; ')}.` : '';
    el.innerHTML = `<span class="icon" aria-hidden="true">!</span><strong>Can't start in this mode.</strong> ${esc(pc.reason || '')}${detail}`;
  }
}

$('mode-select').addEventListener('change', async (e) => {
  const mode = e.target.value;
  if (mode === S.room?.mode) return;
  const readyGuests = S.room.managers.filter((m) => m.ready && m.id !== S.room.hostId).length;
  if (readyGuests && !confirm(`Switch to ${MODE_BY_ID[mode].name}? Everyone who is ready will need to tap I'm ready again.`)) {
    e.target.value = S.room.mode;
    return;
  }
  const res = await send('mode', { mode });
  if (!res.ok) {
    toast(res.error, true);
    e.target.value = S.room.mode;
  }
});

$('lobby-managers').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-kick]')?.dataset.kick;
  if (!id) return;
  const res = await send('kick', { managerId: id });
  if (!res.ok) toast(res.error, true);
});
$('btn-ready').addEventListener('click', async () => {
  const me = S.room.managers.find((m) => m.id === S.me);
  const res = await send('ready', { ready: !me?.ready });
  if (!res.ok) toast(res.error, true);
});
$('btn-start').addEventListener('click', async () => {
  $('lobby-error').textContent = '';
  const waiting = S.room.managers.filter((m) => !m.ready).map((m) => m.name);
  const modeLabel = MODE_BY_ID[S.room.mode]?.name || '';
  if (waiting.length) {
    const who = waiting.length === 1 ? `${waiting[0]} hasn't` : `${waiting.slice(0, -1).join(', ')} and ${waiting.at(-1)} haven't`;
    if (!confirm(`${who} tapped I'm ready and won't be in the game. Seats and the mode (${modeLabel}) lock once you start. Open the transfer window anyway?`)) return;
  }
  $('btn-start').disabled = true;
  const res = await send('start', {});
  if (!res.ok) {
    $('lobby-error').textContent = res.error;
    $('btn-start').disabled = false;
  }
});
$('btn-leave').addEventListener('click', async () => {
  if (!confirm('Leave this room?')) return;
  const res = await send('leave', {});
  if (res.ok) {
    store.del(S.code);
    location.href = '/';
  } else toast(res.error, true);
});
$('btn-copy-invite').addEventListener('click', () => copy($('invite-link').value, 'Invite link copied'));
$('btn-share-invite').addEventListener('click', () =>
  navigator.share?.({ title: 'The £100m Auction', text: `Join my auction room ${S.code}`, url: $('invite-link').value }).catch(() => {}),
);

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    prompt('Copy this:', text);
  }
}

// ---------------------------------------------------------------- game
function renderGame() {
  renderTopbar();
  renderAuction();
  renderControls();
  renderMyPitch();
  renderStandings();
  renderFeed();
  if (S.tab === 'pool') renderPool();
  $('game-data').innerHTML = dataLine(S.room.dataMeta);
  $('pool-label').innerHTML = `${esc(S.room.dataMeta?.modeName || '')} · ${esc(S.room.dataMeta?.ranking || S.room.dataMeta?.label || '')} The draw order is secret.`;
}

function renderTopbar() {
  const r = S.room;
  if (!r) return;
  $('tb-code').textContent = r.code;
  const signed = r.managers.reduce((s, m) => s + m.count, 0);
  $('tb-lot').innerHTML = r.lot ? `Player ${r.lot.no}<span class="tb-extra"> · ${signed}/${r.managers.length * 11} signed</span>` : '';
  $('tb-paused').hidden = !r.paused;
  $('tb-mode').textContent = MODE_BY_ID[r.mode]?.short || '';
  const isHost = r.hostId === S.me;
  const pb = $('btn-pause');
  pb.hidden = !isHost;
  pb.textContent = r.paused ? 'Resume' : 'Pause';
  pb.classList.toggle('btn-primary', r.paused);
  if (S.you) $('tb-balance').textContent = fmtM(S.you.balance);
}

function setAvatar(p) {
  const img = $('lot-photo');
  $('lot-initials').textContent = initials(p.name);
  img.hidden = true;
  img.removeAttribute('src');
  if (S.showPhotos && p.photo) {
    img.onload = () => (img.hidden = false);
    img.onerror = () => (img.hidden = true);
    img.alt = '';
    img.src = p.photo;
  }
}

function renderAuction() {
  const r = S.room;
  const lot = r?.lot;
  if (!lot) {
    $('lot-name').textContent = r?.stuck ? 'Stalled' : 'Waiting…';
    return;
  }
  const p = S.players[lot.playerId] || { name: '…', positions: [] };
  if (S.lastLotNo !== lot.no) {
    S.lastLotNo = lot.no;
    S.lastPrice = null;
    S.pending = null;
    $('lot-stripe').style.background = clubColour(p.club);
    $('lot-avatar').style.borderColor = clubColour(p.club);
    setAvatar(p);
    $('lot-name').textContent = p.name;
    $('lot-name').title = p.fullName || p.name;
    $('lot-club').textContent = modeKind() === 'legends' ? `${p.clubName || p.club || ''} · representative club` : `${p.clubName || p.club || ''}`;
    $('lot-positions').innerHTML = (p.positions || []).map((x) => `<span class="pos ${x}" title="${esc(x)}">${esc(x)}</span>`).join('');
    $('lot-stats').textContent = statParts(p).join(' · ');
    $('jump-amount').value = '';
  }
  const hasBid = !!lot.leaderId;
  const priceEl = $('price');
  priceEl.textContent = hasBid ? fmtM(lot.price) : '–';
  priceEl.classList.toggle('none', !hasBid);
  const leader = r.managers.find((m) => m.id === lot.leaderId);
  const le = $('leader');
  le.textContent = leader ? (leader.id === S.me ? 'You' : leader.name) : 'No bids yet';
  le.classList.toggle('me', leader?.id === S.me);
  $('leader-team').textContent = leader ? leader.team : 'Bidding opens at £1m';
  S.lastPrice = lot.price;
  const res = $('result');
  if (lot.phase === 'result' && lot.result) {
    res.hidden = false;
    res.className = `result ${lot.result.type}`;
    res.textContent = lot.result.text;
  } else res.hidden = true;
}

function renderControls() {
  const y = S.you;
  const lot = S.room?.lot;
  const next = lot ? lot.price + 1 : 1;
  const bid = $('btn-bid');
  const pass = $('btn-pass');
  bid.textContent = `Bid ${fmtM(next)}`;
  const locked = jumpLocked(lot);
  const canBid = !!y?.canBid && lot?.phase === 'bidding' && !locked;
  const canPass = !!y?.canPass && lot?.phase === 'bidding';
  bid.disabled = !canBid;
  document.querySelector('.bidstate')?.classList.toggle('jumped', locked);
  pass.disabled = !canPass;
  const reason = $('reason');
  let text = y?.reason || '';
  if (!text && lot?.phase === 'bidding' && canBid) text = lot.leaderId ? `Bid ${fmtM(next)} to lead, or pass. Passing is final for this player.` : 'Bidding opens at £1m. Passing is final for this player.';
  if (lot?.phase === 'result') text = 'Next player coming up…';
  clearTimeout(S.lockTimer);
  if (locked) {
    // Don't rely on animation frames (paused in background tabs): wake up when the freeze ends.
    S.lockTimer = setTimeout(renderControls, Math.min(1000, Math.max(30, lot.lockedUntil - serverNow() + 30)));
  }
  if (locked && !y?.isLeader && lot?.phase === 'bidding') {
    const who = S.room.managers.find((m) => m.id === lot.leaderId);
    const secs = Math.max(1, Math.ceil((lot.lockedUntil - serverNow()) / 1000));
    text = `Jump bid! ${who?.name || 'Someone'} went to ${fmtM(lot.price)}. Bidding reopens in ${secs}s…`;
  }
  if (!y && S.room?.status === 'auction') text = "You're not one of the managers in this game.";
  reason.textContent = text;
  reason.classList.toggle('ok', !y?.reason || lot?.phase !== 'bidding');
  reason.classList.toggle('lead', !!y?.isLeader && lot?.phase === 'bidding');
  $('maxbid').textContent = fmtM(y?.maxBid ?? 0);
  $('slots-left').textContent = y ? ` ${y.emptySlots} slot${y.emptySlots === 1 ? '' : 's'} to fill` : '';
  const jump = $('jump-amount');
  jump.min = String(next);
  jump.max = String(Math.max(next, y?.maxBid || next));
  jump.placeholder = String(Math.min(next + 4, Math.max(next, y?.maxBid || next)));
  jump.disabled = !canBid;
  $('form-jump').querySelector('button').disabled = !canBid;
}

/** True while bidding is frozen after a jump bid (server enforces it too). */
function jumpLocked(lot) {
  return !!(lot && lot.phase === 'bidding' && !S.room?.paused && lot.lockedUntil && lot.lockedUntil > serverNow());
}

/** Clock, glow and state pill. Idempotent: safe to call as often as we like. */
function tick() {
  renderLeagueClock();
  const lot = S.room?.lot;
  if (S.view === 'game' && lot) {
    // Re-render controls as the jump-bid freeze counts down and ends.
    const lockKey = jumpLocked(lot) ? Math.ceil((lot.lockedUntil - serverNow()) / 1000) : 0;
    if (lockKey !== S.lockKey) {
      S.lockKey = lockKey;
      renderControls();
    }
  }
  const clock = $('clock');
  if (S.view === 'game' && lot) {
    const total = (lot.bidSeconds || 15) * 1000;
    let remaining = 0;
    if (S.room.paused) remaining = lot.phase === 'bidding' ? lot.remainingMs || 0 : 0;
    else if (lot.phase === 'bidding' && lot.deadline) remaining = Math.max(0, lot.deadline - serverNow());
    const secs = Math.ceil(remaining / 1000);
    const secsEl = $('clock-secs');
    if (secsEl.textContent !== String(secs)) secsEl.textContent = String(secs);
    $('clock-fill').style.transform = `scaleX(${Math.min(1, remaining / total)})`;
    const bidding = lot.phase === 'bidding' && !S.room.paused;
    const finalSecs = bidding && secs <= 5;
    // Colour is never the only cue: the state pill and the line under the clock say it in words.
    let state = '';
    let cue = '';
    if (S.room.paused) [state, cue] = ['Paused', 'Paused by the host'];
    else if (lot.phase === 'result') [state, cue] = [lot.result?.type === 'sold' ? 'Sold' : 'Unsold', 'Next player coming up'];
    else if (finalSecs) [state, cue] = ['⏱ Final seconds', '⏱ Final seconds: a bid now resets the clock to 5'];
    else if (bidding) [state, cue] = ['● Live', lot.leaderId ? 'Bids in the last 5 seconds reset the clock to 5' : 'Live: bidding opens at £1m'];
    const lotEl = $('lot');
    lotEl.classList.toggle('live', bidding && !finalSecs);
    lotEl.classList.toggle('final', finalSecs);
    const stateEl = $('lot-state');
    if (stateEl.textContent !== state) {
      stateEl.textContent = state;
      stateEl.className = `lot-state ${finalSecs ? 'final' : bidding ? 'live' : lot.result?.type === 'sold' ? 'sold' : ''}`;
    }
    const cueEl = $('clock-cue');
    if (cueEl.textContent !== cue) cueEl.textContent = cue;
    clock.classList.toggle('paused', !!S.room.paused);
    clock.classList.toggle('final', finalSecs);
  }
}

// Smooth bar via animation frames when we can; a timer keeps the numbers right even where
// frames are paused (background tabs, some in-app browsers) and under reduced motion.
function frame() {
  tick();
  if (!reducedMotion.matches) requestAnimationFrame(frame);
}
setInterval(tick, 250);

async function doBid(amount) {
  const lot = S.room?.lot;
  const y = S.you;
  if (!lot || !y?.canBid || lot.phase !== 'bidding') return;
  if (jumpLocked(lot)) return toast('Jump bid just went in. Bidding reopens in a moment.', true);
  if (!Number.isInteger(amount) || amount < lot.price + 1) return toast(`The next bid is at least ${fmtM(lot.price + 1)}.`, true);
  if (amount > y.maxBid) return toast(`Your max bid is ${fmtM(y.maxBid)}.`, true);
  const key = `${lot.no}:${lot.price}`;
  if (S.pending === key) return; // ignore double taps on the same price
  S.pending = key;
  $('btn-bid').classList.add('pending');
  const opId = `${S.me}:${lot.no}:${amount}:${Math.random().toString(36).slice(2, 10)}`;
  const res = await send('bid', { lotNo: lot.no, amount, opId });
  $('btn-bid').classList.remove('pending');
  if (S.pending === key) S.pending = null;
  if (!res.ok) toast(res.error || 'Bid not accepted.', true);
  else $('jump-amount').value = '';
}

async function doPass() {
  const lot = S.room?.lot;
  if (!lot || !S.you?.canPass) return;
  const res = await send('pass', { lotNo: lot.no, opId: `${S.me}:${lot.no}:pass` });
  if (!res.ok) toast(res.error, true);
}

$('btn-bid').addEventListener('click', () => doBid((S.room?.lot?.price ?? 0) + 1));
$('btn-pass').addEventListener('click', doPass);
$('form-jump').addEventListener('submit', (e) => {
  e.preventDefault();
  const v = Number($('jump-amount').value);
  doBid(v);
});
$('btn-pause').addEventListener('click', async () => {
  const res = await send(S.room.paused ? 'resume' : 'pause', {});
  if (!res.ok) toast(res.error, true);
});

// Tabs
function setTab(tab) {
  S.tab = tab;
  $('view-game').dataset.tab = tab;
  for (const b of document.querySelectorAll('.tabbar button')) {
    if (b.dataset.tab === tab) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
  }
  if (tab === 'pool') renderPool();
}
document.querySelector('.tabbar').addEventListener('click', (e) => {
  const t = e.target.closest('button[data-tab]')?.dataset.tab;
  if (t) setTab(t);
});
$('btn-pool-desktop').addEventListener('click', () => setTab(S.tab === 'pool' ? 'auction' : 'pool'));
$('btn-close-pool').addEventListener('click', () => setTab('auction'));

// ---------------------------------------------------------------- pitch
const POS_XY = { LW: [17, 13], ST: [50, 9], RW: [83, 13], CM1: [19, 40], CM2: [50, 45], CM3: [81, 40], LB: [12, 69], CB2: [37, 73], CB1: [63, 73], RB: [88, 69], GK: [50, 90] };

function pitchHtml(manager, { interactive = false, fees = true, selected = null } = {}) {
  const fee = Object.fromEntries((manager.purchases || []).map((p) => [p.playerId, p.price]));
  const fromSlot = selected ? SLOTS.find((s) => manager.squad[s.id] === selected)?.id : null;
  const selPlayer = selected ? S.players[selected] : null;
  return SLOTS.map((s) => {
    const pid = manager.squad[s.id];
    const p = pid ? S.players[pid] : null;
    const [x, y] = POS_XY[s.id];
    const cls = ['slot'];
    if (!p) cls.push('empty');
    if (selected) {
      if (pid === selected) cls.push('selected');
      else if (canPlaySlot(selPlayer, s.id) && (!pid || canPlaySlot(S.players[pid], fromSlot))) cls.push('target');
      else cls.push('dim');
    }
    const tag = interactive ? 'button' : 'div';
    const attrs = `class="${cls.join(' ')}" style="left:${x}%;top:${y}%" data-slot="${s.id}"${interactive ? ' type="button"' : ''}`;
    if (!p) return `<${tag} ${attrs} aria-label="Empty ${s.label} slot"><span class="s-pos">${s.label}</span></${tag}>`;
    const label = `${p.name}, ${s.label}${fees ? `, ${fmtM(fee[pid])}` : ''}. Plays ${p.positions.join(', ')}`;
    return `<${tag} ${attrs} data-player="${esc(pid)}" aria-label="${esc(label)}"><span class="kit" style="background:${clubColour(p.club)}"></span><span class="s-pos">${s.label}</span><span class="s-name">${esc(p.name)}</span><span class="s-club">${esc(p.club)}</span>${fees ? `<span class="s-fee">${fmtM(fee[pid])}</span>` : ''}</${tag}>`;
  }).join('');
}

function renderMyPitch() {
  const me = S.room.managers.find((m) => m.id === S.me);
  if (!me) return;
  if (S.selected && !Object.values(me.squad).includes(S.selected)) S.selected = null;
  $('my-pitch').innerHTML = pitchHtml(me, { interactive: true, selected: S.selected });
  const spent = me.purchases.reduce((s, p) => s + p.price, 0);
  $('xi-title').textContent = me.team;
  $('xi-summary').textContent = `${me.count}/11 · spent ${fmtM(spent)} · ${fmtM(me.balance)} left`;
}

$('my-pitch').addEventListener('click', async (e) => {
  const el = e.target.closest('.slot');
  if (!el) return;
  const pid = el.dataset.player;
  const slot = el.dataset.slot;
  if (!S.selected) {
    if (pid) S.selected = pid;
    renderMyPitch();
    return;
  }
  if (pid === S.selected) {
    S.selected = null;
    renderMyPitch();
    return;
  }
  if (el.classList.contains('target')) {
    const sel = S.selected;
    S.selected = null;
    const res = await send('move', { playerId: sel, slot });
    if (!res.ok) toast(res.error, true);
    renderMyPitch();
    return;
  }
  S.selected = pid || null;
  renderMyPitch();
});

// ---------------------------------------------------------------- standings & feed
function renderStandings() {
  const r = S.room;
  const online = new Set(r.online || []);
  const isHost = r.hostId === S.me;
  $('standings').querySelector('tbody').innerHTML = r.managers
    .map(
      (m) => `<tr class="${m.id === S.me ? 'me' : ''}">
        <td><span class="dot ${online.has(m.id) ? 'on' : ''}" style="display:inline-block;margin-right:6px"></span>${esc(m.name)}<span class="sub">${esc(m.team)}${
          isHost && m.id !== S.me ? ` · <a href="#" data-claim="${esc(m.id)}">rejoin link</a>` : ''
        }</span></td>
        <td>${m.count}/11</td><td>${fmtM(m.balance)}</td></tr>`,
    )
    .join('');
}

$('standings').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-claim]')?.dataset.claim;
  if (!id) return;
  e.preventDefault();
  const res = await send('claim', { managerId: id });
  if (!res.ok) return toast(res.error, true);
  copy(`${location.origin}/r/${S.code}?claim=${res.claim}`, 'Rejoin link copied. It works once, for 30 minutes.');
});

function renderFeed() {
  const items = [...(S.room.activity || [])].reverse().slice(0, 40);
  $('feed').innerHTML = items
    .map((a) => `<li class="${esc(a.kind)}"><time>${timeFmt.format(new Date(a.at))}</time><span>${esc(a.text)}</span></li>`)
    .join('');
}

// ---------------------------------------------------------------- pool
const POS_FILTERS = ['ALL', ...SLOT_TYPES];
const STATUS_FILTERS = [['available', 'Available'], ['sold', 'Sold'], ['all', 'All']];
$('pool-pos').innerHTML = POS_FILTERS.map((p) => `<button type="button" data-pos="${p}" aria-pressed="${p === 'ALL'}">${p === 'MID' ? 'CM' : p === 'ALL' ? 'All' : p}</button>`).join('');
$('pool-status').innerHTML = STATUS_FILTERS.map(([k, l]) => `<button type="button" data-status="${k}" aria-pressed="${k === 'available'}">${l}</button>`).join('');
$('pool-pos').addEventListener('click', (e) => {
  const p = e.target.closest('[data-pos]')?.dataset.pos;
  if (!p) return;
  S.pool.pos = p;
  for (const b of $('pool-pos').children) b.setAttribute('aria-pressed', String(b.dataset.pos === p));
  renderPool();
});
$('pool-status').addEventListener('click', (e) => {
  const s = e.target.closest('[data-status]')?.dataset.status;
  if (!s) return;
  S.pool.status = s;
  for (const b of $('pool-status').children) b.setAttribute('aria-pressed', String(b.dataset.status === s));
  renderPool();
});
let searchTimer;
$('pool-search').addEventListener('input', (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    S.pool.q = e.target.value.trim().toLowerCase();
    renderPool();
  }, 120);
});

function renderPool() {
  const r = S.room;
  if (!r || !S.ranking.length) return;
  const aside = new Set(r.aside || []);
  const onBlock = r.lot?.phase === 'bidding' ? r.lot.playerId : null;
  const byId = Object.fromEntries(r.managers.map((m) => [m.id, m]));
  const { q, pos, status } = S.pool;
  const rows = [];
  for (const id of S.ranking) {
    const p = S.players[id];
    const sold = r.sold[id];
    if (status === 'available' && sold) continue;
    if (status === 'sold' && !sold) continue;
    if (pos !== 'ALL' && !playerTypes(p).includes(pos)) continue;
    if (q && !`${p.name} ${p.fullName} ${p.club} ${p.clubName}`.toLowerCase().includes(q)) continue;
    let st = 'Available';
    let cls = '';
    if (sold) {
      st = `${esc(byId[sold.managerId]?.name || '?')} · ${fmtM(sold.price)}`;
      cls = 'sold';
    } else if (id === onBlock) {
      st = '<strong>On the block</strong>';
      cls = 'onblock';
    } else if (aside.has(id)) st = 'Unsold · may return';
    rows.push(
      `<li class="${cls}"><span class="rank">${p.rank}</span><span><span class="pname">${esc(p.name)}</span> <span class="pmeta">${esc(p.club)} · ${p.positions.join('/')}${statParts(p, { short: true }).filter((x) => !x.startsWith('#')).map((x) => ` · ${esc(x)}`).join('')}</span></span><span class="pstatus">${st}</span></li>`,
    );
  }
  $('pool-list').innerHTML = rows.length ? rows.join('') : '<li><span></span><span class="muted">No players match.</span><span></span></li>';
}

// ---------------------------------------------------------------- final
function renderFinal() {
  const r = S.room;
  const ms = r.managers;
  S.finalIdx = Math.min(Math.max(0, S.finalIdx), ms.length - 1);
  const m = ms[S.finalIdx];
  let record = null;
  for (const x of ms) for (const p of x.purchases) if (!record || p.price > record.price) record = { ...p, manager: x };
  $('final-record').textContent = record ? `Record signing: ${S.players[record.playerId]?.name} to ${record.manager.name} for ${fmtM(record.price)}` : '';
  $('final-kicker').textContent = `Full time · ${r.dataMeta?.modeName || MODE_BY_ID[r.mode]?.name || ''}`;
  $('team-chips').innerHTML = ms
    .map((x, i) => `<button type="button" role="tab" aria-selected="${i === S.finalIdx}" data-idx="${i}">${esc(x.team)}</button>`)
    .join('');
  const spent = m.purchases.reduce((s, p) => s + p.price, 0);
  $('final-team-name').textContent = m.team;
  $('final-team-sub').textContent = `${m.name} · spent ${fmtM(spent)} · ${fmtM(m.balance)} left`;
  $('final-pitch').innerHTML = pitchHtml(m, { fees: true });
  $('compare').querySelector('tbody').innerHTML = ms
    .map((x) => {
      const sp = x.purchases.reduce((s, p) => s + p.price, 0);
      const top = [...x.purchases].sort((a, b) => b.price - a.price)[0];
      return `<tr><td><strong>${esc(x.team)}</strong><br><span class="muted small">${esc(x.name)}</span></td><td>${fmtM(sp)}</td><td>${fmtM(x.balance)}</td><td>${top ? `${esc(S.players[top.playerId]?.name)} ${fmtM(top.price)}` : '-'}</td></tr>`;
    })
    .join('');
  $('final-data').innerHTML = dataLine(r.dataMeta);
  renderVoting();
  renderLeague();
  document.querySelector('#team-chips [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

function moveTeam(d) {
  const n = S.room.managers.length;
  S.finalIdx = (S.finalIdx + d + n) % n;
  renderFinal();
}
$('btn-prev-team').addEventListener('click', () => moveTeam(-1));
$('btn-next-team').addEventListener('click', () => moveTeam(1));
$('team-chips').addEventListener('click', (e) => {
  const i = e.target.closest('[data-idx]')?.dataset.idx;
  if (i === undefined) return;
  S.finalIdx = Number(i);
  renderFinal();
});
let touchX = null;
$('final-pitch').addEventListener('touchstart', (e) => (touchX = e.touches[0].clientX), { passive: true });
$('final-pitch').addEventListener('touchend', (e) => {
  if (touchX === null) return;
  const dx = e.changedTouches[0].clientX - touchX;
  touchX = null;
  if (Math.abs(dx) > 50) moveTeam(dx < 0 ? 1 : -1);
});

$('btn-download').addEventListener('click', async () => {
  const m = S.room.managers[S.finalIdx];
  // Make sure the broadcast fonts are loaded before drawing them onto the canvas.
  await Promise.all(['800 64px "Barlow Condensed"', '700 30px "Barlow Condensed"', '600 28px Inter', '400 22px Inter'].map((f) => document.fonts?.load(f).catch(() => {})));
  const canvas = drawTeamImage(m);
  canvas.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${m.team.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'team'}-xi.png`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }, 'image/png');
});

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

const DISPLAY = '"Barlow Condensed", "Arial Narrow", Arial, sans-serif';
const BODY = 'Inter, system-ui, Arial, sans-serif';

function fitText(g, text, maxW, size, weight = 800, family = DISPLAY) {
  let s = size;
  do g.font = `${weight} ${s}px ${family}`;
  while (g.measureText(text).width > maxW && --s > 14);
  return s;
}

function drawTeamImage(m) {
  const W = 1080;
  const H = 1350;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#0f3a28');
  bg.addColorStop(0.35, '#121514');
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  const meta = S.room.dataMeta;
  const modeLabel = meta?.isDemo ? 'DEMO MODE · FICTIONAL PLAYERS' : (meta?.modeName || MODE_BY_ID[S.room.mode]?.name || '').toUpperCase();
  g.fillStyle = '#f5b335';
  fitText(g, `THE £100M AUCTION · ${modeLabel}`, W - 120, 32, 700);
  g.fillText(`THE £100M AUCTION · ${modeLabel}`, W / 2, 62);
  g.fillStyle = '#f5f1e8';
  fitText(g, m.team.toUpperCase(), W - 120, 88, 800);
  g.fillText(m.team.toUpperCase(), W / 2, 146);
  const spent = m.purchases.reduce((s, p) => s + p.price, 0);
  g.fillStyle = '#aab2a8';
  g.font = `600 28px ${BODY}`;
  g.fillText(`${m.name} · spent ${fmtM(spent)} · ${fmtM(m.balance)} left`, W / 2, 192);

  const px = 60, py = 222, pw = 960, ph = 1040;
  for (let i = 0; i < 10; i++) {
    g.fillStyle = i % 2 ? '#145233' : '#175a39';
    g.fillRect(px, py + (ph / 10) * i, pw, ph / 10);
  }
  g.strokeStyle = 'rgba(245,241,232,0.42)';
  g.lineWidth = 4;
  g.strokeRect(px, py, pw, ph);
  g.beginPath();
  g.arc(px + pw / 2, py, 150, 0, Math.PI);
  g.stroke();
  g.strokeRect(px + pw * 0.22, py + ph * 0.85, pw * 0.56, ph * 0.15);

  const fee = Object.fromEntries(m.purchases.map((p) => [p.playerId, p.price]));
  for (const s of SLOTS) {
    const pid = m.squad[s.id];
    const p = S.players[pid];
    const [x, y] = POS_XY[s.id];
    const cx = px + (pw * x) / 100;
    const cy = py + (ph * y) / 100;
    const w = 214, h = 132;
    g.fillStyle = 'rgba(13,15,14,0.9)';
    roundRect(g, cx - w / 2, cy - h / 2, w, h, 16);
    g.fill();
    g.fillStyle = clubColour(p?.club);
    roundRect(g, cx - w / 2, cy - h / 2, w, 8, 4);
    g.fill();
    g.fillStyle = '#aab2a8';
    g.font = `700 20px ${BODY}`;
    g.fillText(SLOT_BY_ID[s.id].label, cx, cy - 32);
    g.fillStyle = '#f5f1e8';
    const nm = (p?.name || '-').toUpperCase();
    fitText(g, nm, w - 18, 38, 800);
    g.fillText(nm, cx, cy + 8);
    g.fillStyle = '#8fe8b3';
    g.font = `800 32px ${DISPLAY}`;
    g.fillText(pid ? fmtM(fee[pid]) : '', cx, cy + 48);
  }
  g.fillStyle = '#aab2a8';
  g.font = `400 22px ${BODY}`;
  const foot = meta?.isDemo ? 'Demo mode: fictional players' : `${meta?.label || ''} · ${meta?.season || ''} · ${meta?.source || ''}`;
  fitText(g, foot, W - 80, 22, 400, BODY);
  g.fillText(foot, W / 2, H - 40);
  return c;
}

// ---------------------------------------------------------------- keyboard
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const typing = e.target.matches('input, textarea, select');
  if (S.view === 'final' && !typing) {
    if (e.key === 'ArrowLeft') moveTeam(-1);
    if (e.key === 'ArrowRight') moveTeam(1);
    return;
  }
  if (S.view !== 'game') return;
  if (e.key === 'Escape') {
    if (typing) e.target.blur();
    if (S.selected) {
      S.selected = null;
      renderMyPitch();
    }
    if (S.tab === 'pool') setTab('auction');
    return;
  }
  if (typing) return;
  const k = e.key.toLowerCase();
  if (k === 'b') {
    e.preventDefault();
    doBid((S.room?.lot?.price ?? 0) + 1);
  } else if (k === 'p') {
    e.preventDefault();
    doPass();
  } else if (k === 'j') {
    e.preventDefault();
    $('jump-amount').focus();
  } else if (['1', '2', '3', '4'].includes(k)) {
    setTab(['auction', 'xi', 'pool', 'activity'][Number(k) - 1]);
  }
});

frame();
boot();

// ---------------------------------------------------------------- voting
function renderVoting() {
  const r = S.room;
  const v = r?.voting;
  if (!v) return;
  const teamOf = (id) => r.managers.find((m) => m.id === id);
  const myVote = S.you?.myVote || null;
  const isHost = r.hostId === S.me;
  const options = $('vote-options');
  const results = $('vote-results');
  $('btn-reveal').hidden = !isHost || v.revealed || !v.voted.length;
  if (!v.revealed) {
    results.hidden = true;
    options.hidden = false;
    const mine = myVote ? teamOf(myVote) : null;
    $('vote-status').innerHTML =
      `<strong>${v.voted.length} of ${v.total}</strong> have voted. Results stay hidden until everyone has voted${isHost ? ' or you reveal them' : ''}. ` +
      (mine ? `You voted for <strong>${esc(mine.team)}</strong>. You can change it until the results are out.` : "Pick the best XI. You can't vote for your own team.");
    options.innerHTML = r.managers
      .filter((m) => m.id !== S.me)
      .map((m) => `<button type="button" class="vote-btn" data-vote="${esc(m.id)}" aria-pressed="${m.id === myVote}"><strong>${esc(m.team)}</strong><span>${esc(m.name)}</span></button>`)
      .join('');
    return;
  }
  options.hidden = true;
  results.hidden = false;
  const winners = new Set(v.winners || []);
  $('vote-status').innerHTML = winners.size
    ? `${winners.size > 1 ? "It's a tie!" : 'Best XI:'} <strong>${[...winners].map((id) => esc(teamOf(id)?.team)).join(' and ')}</strong>`
    : 'No votes were cast.';
  const votersFor = (id) => Object.entries(v.ballots || {}).filter(([, t]) => t === id).map(([voter]) => teamOf(voter)?.name).filter(Boolean);
  results.innerHTML = [...r.managers]
    .sort((a, b) => (v.tally[b.id] || 0) - (v.tally[a.id] || 0))
    .map((m) => {
      const n = v.tally[m.id] || 0;
      const from = votersFor(m.id);
      return `<li class="${winners.has(m.id) ? 'winner' : ''}"><span><strong>${esc(m.team)}</strong> <span class="muted">${esc(m.name)}</span>${winners.has(m.id) ? ' <span class="badge badge-green">Winner</span>' : ''}<br><span class="muted small">${from.length ? `Votes from ${from.map(esc).join(', ')}` : 'No votes'}</span></span><span class="vote-count">${n}</span></li>`;
    })
    .join('');
}

// ---------------------------------------------------------------- mini league
let leagueSeen = null; // matchdays already shown; null until the first render
function renderLeague() {
  const r = S.room;
  const L = r.league;
  if (!L) return;
  const team = (id) => r.managers.find((m) => m.id === id);
  const tname = (id) => esc(team(id)?.team || 'Team');
  const isHost = r.hostId === S.me;
  $('btn-skip-league').hidden = !isHost || !L.started || L.done;
  $('league-body').hidden = !L.started;
  $('league-all').hidden = !L.started || !L.revealed;
  if (!L.started) {
    $('league-status').innerHTML = `Kicks off as soon as the votes are in. Everyone plays everyone home and away: <strong>${L.total} matchdays</strong>.`;
    $('league-champ').hidden = true;
    return;
  }
  renderLeagueClock();
  const champs = L.champions || [];
  $('league-champ').hidden = !champs.length;
  if (champs.length) {
    const top = L.table[0];
    $('league-champ').innerHTML = `<span class="trophy" aria-hidden="true">🏆</span><strong>${champs.map(tname).join(' & ')}</strong> ${champs.length > 1 ? 'share the title' : 'win the mini league'} with ${top.pts} points (${top.w} won, ${top.d} drawn, ${top.l} lost).`;
  }

  const scorer = (pid) => esc(S.players[pid]?.name || 'Unknown');
  const goalsText = (goals, side) => {
    const by = new Map();
    for (const g of goals.filter((x) => x.side === side)) by.set(g.playerId, [...(by.get(g.playerId) || []), `${g.min}'`]);
    return [...by].map(([pid, mins]) => `${scorer(pid)} ${mins.join(', ')}`).join(' · ');
  };
  const fixture = (g, played) => {
    const mine = g.home === S.me || g.away === S.me;
    const hw = played && g.hg > g.ag;
    const aw = played && g.ag > g.hg;
    const cls = (w, l) => (played ? (w ? 'won' : l ? 'lost' : '') : '');
    return `<li class="${mine ? 'me' : ''}"><div class="fx-line"><span class="fx-team fx-home ${cls(hw, aw)}">${tname(g.home)}</span><span class="fx-score">${played ? `${g.hg}–${g.ag}` : 'v'}</span><span class="fx-team ${cls(aw, hw)}">${tname(g.away)}</span></div>${
      played && g.goals.length ? `<div class="fx-goals"><span class="h">${goalsText(g.goals, 'h')}</span><span>${goalsText(g.goals, 'a')}</span></div>` : ''
    }</li>`;
  };
  const latest = L.results.filter((g) => g.md === L.revealed);
  $('league-latest-title').textContent = L.revealed ? `Matchday ${L.revealed} results` : 'Latest results';
  $('league-latest').innerHTML = latest.length ? latest.map((g) => fixture(g, true)).join('') : '<li class="muted">No games played yet.</li>';
  $('league-next-title').hidden = $('league-next').hidden = !L.next.length;
  if (L.next.length) {
    $('league-next-title').textContent = `Up next: matchday ${L.next[0].md}`;
    $('league-next').innerHTML = L.next.map((g) => fixture(g, false)).join('');
  }

  $('league-table').querySelector('tbody').innerHTML = L.table
    .map((t) => {
      const m = team(t.id);
      const gd = t.gd > 0 ? `+${t.gd}` : String(t.gd);
      const form = t.form.length ? `<span class="form" aria-label="Last ${t.form.length}: ${t.form.join(' ')}">${t.form.map((f) => `<span class="${f}">${f}</span>`).join('')}</span>` : '';
      return `<tr class="${t.id === S.me ? 'me' : ''} ${champs.includes(t.id) ? 'champ' : ''}"><td>${t.pos}</td><td class="tm"><strong>${esc(m?.team || '')}</strong><small>${esc(m?.name || '')}</small></td><td>${t.p}</td><td>${t.w}</td><td>${t.d}</td><td>${t.l}</td><td>${gd}</td><td class="pts">${t.pts}</td><td class="form-cell">${form}</td></tr>`;
    })
    .join('');
  $('league-scorers').innerHTML = L.scorers.length
    ? L.scorers
        .map((x) => {
          const owner = r.managers.find((m) => Object.values(m.squad).includes(x.playerId));
          return `<li><strong>${scorer(x.playerId)}</strong> <span>${owner ? esc(owner.team) : ''} · ${x.goals} goal${x.goals === 1 ? '' : 's'}</span></li>`;
        })
        .join('')
    : '<li class="muted">No goals yet.</li>';

  if (!$('league-all').open || leagueSeen !== L.revealed) {
    const byMd = new Map();
    for (const g of L.results) byMd.set(g.md, [...(byMd.get(g.md) || []), g]);
    $('league-results').innerHTML = [...byMd]
      .reverse()
      .map(([md, games]) => `<h4>Matchday ${md}</h4><ul class="fixtures">${games.map((g) => fixture(g, true)).join('')}</ul>`)
      .join('');
  }
  if (leagueSeen !== null && L.revealed > leagueSeen && L.done && champs.includes(S.me)) toast("You've won the mini league! 🏆");
  leagueSeen = L.revealed;
}

/** "Next matchday in 4s": updated by the clock tick so it counts down between broadcasts. */
function renderLeagueClock() {
  const L = S.room?.league;
  if (!L?.started || S.view !== 'final') return;
  let text;
  if (L.done) text = `<strong>Final table</strong> · all ${L.total} matchdays played.`;
  else {
    const secs = Math.max(0, Math.ceil(((L.nextAt || 0) - serverNow()) / 1000));
    text = L.revealed
      ? `<strong>Matchday ${L.revealed} of ${L.total}</strong> · next matchday in ${secs}s`
      : `<strong>Kick-off in ${secs}s</strong> · ${L.total} matchdays, everyone plays everyone home and away.`;
  }
  const el = $('league-status');
  if (el.innerHTML !== text) el.innerHTML = text;
}

$('btn-skip-league').addEventListener('click', async () => {
  if (!confirm('Play every remaining matchday now and show the final table?')) return;
  const res = await send('skipLeague', {});
  if (!res.ok) toast(res.error, true);
});

$('vote-options').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-vote]')?.dataset.vote;
  if (!id) return;
  const res = await send('vote', { managerId: id });
  if (!res.ok) toast(res.error, true);
});
$('btn-reveal').addEventListener('click', async () => {
  if (!confirm('Reveal the results now? Anyone who has not voted will miss out.')) return;
  const res = await send('revealVotes', {});
  if (!res.ok) toast(res.error, true);
});
