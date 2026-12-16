import { SLOT_TYPES, MODES, formationsFor, formation, canPlaySlot, playerTypes } from './shared/formation.js';

const roomMode = () => (MODES[S.room?.settings?.mode] ? S.room.settings.mode : 'eleven');
const squadSize = (m) => formation(m?.formation).size;
import { fmtM } from './shared/money.js';
import { clubColour } from './clubs.js';

// Where this game lives on the server (e.g. /auction/), read from the page's <base>.
const BASE = new URL(document.baseURI).pathname;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const initials = (name) => String(name || '?').split(/[\s.\-]+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const dateFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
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
  if (meta.isDemo) return `<strong>${esc(meta.label)}</strong> · ${esc(meta.ranking || 'Demo pool')}`;
  if (meta.isLegends) return `<strong>${esc(meta.label)}</strong> · ${esc(meta.ranking)}`;
  const when = meta.refreshedAt ? dateFmt.format(new Date(meta.refreshedAt)) : 'unknown';
  const verb = meta.kind === 'csv' ? 'Imported' : 'Last successful refresh';
  return `<strong>${esc(meta.label)}</strong> · Season ${esc(meta.season)} · Source: ${esc(meta.source)} · ${verb} ${esc(when)}${usingCache ? ' · <em>live refresh failing, using the saved copy</em>' : ''}`;
}

const serverNow = () => Date.now() + S.offset;

// ---------------------------------------------------------------- boot & home
async function boot() {
  const m = location.pathname.slice(BASE.length - 1).match(/^\/r\/([A-Za-z0-9]+)/);
  if (!m) return showHome();
  const code = m[1].toUpperCase();
  const claim = new URLSearchParams(location.search).get('claim');
  if (claim) {
    const r = await api('POST', `api/rooms/${code}/claim`, { claim });
    history.replaceState(null, '', `r/${code}`);
    if (r.ok) store.set(code, { token: r.token, managerId: r.managerId });
    else toast(r.error || 'That rejoin link has expired.', true);
  }
  const saved = store.get(code);
  if (saved?.token) return enterRoom(code, saved);
  const info = await api('GET', `api/rooms/${code}`);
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

// Discord links: shown only when the server has DISCORD_URL set.
function applyDiscord(url) {
  for (const a of document.querySelectorAll('[data-discord]')) {
    if (url) { a.href = url; a.hidden = false; } else a.hidden = true;
  }
}
api('GET', 'api/status').then((st) => applyDiscord(st && st.discordUrl)).catch(() => {});

async function showHome() {
  show('home');
  const st = await api('GET', 'api/status');
  applyDiscord(st.discordUrl);
  $('home-data').innerHTML = st.available ? dataLine(st.meta, { usingCache: st.usingCache }) : 'Live player data is loading or unavailable.';
  $('passcode-wrap').hidden = !st.hostPasscodeRequired;
  $('demo-wrap').hidden = !!st.available;
  const last = localStorage.getItem('auction:last');
  if (last && store.get(last)) {
    const p = $('rejoin-last');
    p.hidden = false;
    p.innerHTML = `Back to room <a href="r/${esc(last)}">${esc(last)}</a>`;
  }
}

$('form-create').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const err = f.querySelector('.form-error');
  err.textContent = '';
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  const r = await api('POST', 'api/rooms', { name: f.name.value, team: f.team.value, passcode: f.passcode.value, demo: f.demo.checked, pool: f.pool.value });
  btn.disabled = false;
  if (!r.ok) {
    err.textContent = r.error || 'Could not create the room.';
    if (r.code === 'no_data') $('demo-wrap').hidden = false;
    return;
  }
  store.set(r.code, { token: r.token, managerId: r.managerId });
  history.pushState(null, '', `r/${r.code}`);
  enterRoom(r.code, { token: r.token, managerId: r.managerId });
});

$('form-solo').addEventListener('submit', async (e) => {
  e.preventDefault();
  const f = e.currentTarget;
  const err = f.querySelector('.form-error');
  err.textContent = '';
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  const r = await api('POST', 'api/rooms', {
    name: f.name.value,
    team: f.team.value,
    passcode: $('form-create').passcode.value,
    demo: $('form-create').demo.checked,
    pool: f.pool.value,
    solo: { opponents: Number(f.opponents.value), mode: f.mode.value },
  });
  btn.disabled = false;
  if (!r.ok) {
    err.textContent = r.error || 'Could not set up the game.';
    if (r.code === 'no_data') $('demo-wrap').hidden = false;
    return;
  }
  store.set(r.code, { token: r.token, managerId: r.managerId });
  history.pushState(null, '', `r/${r.code}`);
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
    history.pushState(null, '', `r/${code}`);
    return enterRoom(code, saved);
  }
  const r = await api('POST', `api/rooms/${code}/join`, { name: f.name.value, team: f.team.value });
  if (!r.ok) {
    err.textContent = r.error || 'Could not join that room.';
    return;
  }
  store.set(code, { token: r.token, managerId: r.managerId });
  history.pushState(null, '', `r/${code}`);
  enterRoom(code, { token: r.token, managerId: r.managerId });
});

window.addEventListener('popstate', () => location.reload());

// ---------------------------------------------------------------- socket
function enterRoom(code, saved) {
  S.code = code;
  S.token = saved.token;
  S.me = saved.managerId;
  if (S.socket) S.socket.disconnect();
  const socket = io({ path: BASE + 'socket.io', auth: { code, token: saved.token }, transports: ['websocket', 'polling'], reconnectionDelayMax: 4000 });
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
      location.replace(`r/${code}`);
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
  S.room = r;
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
  const link = `${location.origin}${BASE}r/${r.code}`;
  $('invite-link').value = link;
  $('btn-share-invite').hidden = !navigator.share;
  const ready = r.managers.filter((m) => m.ready).length;
  $('lobby-count').textContent = `${r.managers.length}/10 · ${ready} ready`;
  $('lobby-managers').innerHTML = r.managers
    .map(
      (m) => `<li>
        <span class="dot ${online.has(m.id) || m.ai ? 'on' : ''}" title="${m.ai ? 'AI' : online.has(m.id) ? 'Online' : 'Offline'}"></span>
        <span class="who"><strong>${esc(m.name)}${m.id === S.me ? ' (you)' : ''}</strong><span>${esc(m.team)} · ${esc(formation(m.formation).name)}</span></span>
        ${m.id === r.hostId ? '<span class="badge badge-grey">Host</span>' : ''}
        ${m.ai ? '<span class="badge badge-grey">AI</span>' : ''}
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
  $('ai-wrap').hidden = !isHost || r.managers.length >= 10;
  $('guest-note').hidden = isHost;
  $('guest-note').innerHTML = me?.ready
    ? "You're ready. Waiting for the host to start. Once it starts, the room locks to new managers."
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
      : `${ready} manager${ready === 1 ? '' : 's'} will play.${notReady ? ` ${notReady} not ready will be left out.` : ''} Each gets £100m. The room locks when you start.`;
  $('lobby-data').innerHTML = r.dataPreview
    ? dataLine(r.dataPreview) + (r.dataPreview.needsReview ? `<br>${r.dataPreview.needsReview} players have provisional positions the host can review on the Data admin page.` : '')
    : 'Player data is still loading…';
  renderLobbyFormation(me);
  renderRules();
  const pcEl = $('lobby-poolcheck');
  if (!pc) pcEl.textContent = '';
  else if (pc.ok) pcEl.innerHTML = `<span class="badge badge-green">Pool checked</span> Enough players for ${pc.managers} legal XIs.`;
  else pcEl.innerHTML = `<span class="badge badge-amber">Not enough players</span> For ${pc.managers} managers: ${pc.shortages.map((s) => `${esc(s.label)} short by ${s.missing} (need ${s.needed}, ${s.eligible} eligible)`).join('; ')}.`;
}

function formationButtons(current) {
  return formationsFor(roomMode()).map((f) => `<button type="button" data-formation="${f.id}" aria-pressed="${f.id === current}">${esc(f.name)}</button>`).join('');
}
function ratingHtml(r) {
  if (!r) return '';
  return `<span class="rating" title="Team strength, worked out the same way as the mini league: attack and defence out of 99"><span>ATT <b>${r.att}</b></span><span>DEF <b>${r.def}</b></span></span>`;
}

function renderRules() {
  const r = S.room;
  const st = r.settings || {};
  const isHost = r.hostId === S.me;
  const cap = $('rule-cap'), start = $('rule-start'), mode = $('rule-mode'), pool = $('rule-pool');
  if (document.activeElement !== pool) pool.value = st.pool === 'legends' ? 'legends' : 'current';
  pool.disabled = !isHost;
  if (document.activeElement !== mode) mode.value = roomMode();
  mode.disabled = !isHost;
  if (document.activeElement !== cap) cap.value = String(st.maxPrice || 0);
  if (document.activeElement !== start) start.value = st.startPrices === 'rank' ? 'rank' : 'flat';
  cap.disabled = !isHost;
  start.disabled = !isHost;
  const bits = [];
  if (st.pool === 'legends') bits.push('All-time legends: 300 Premier League greats from 1992 to now, ranked by peak rating.');
  if (roomMode() === 'seven') bits.push(`7-a-side: a keeper and six players each, ${st.bidSeconds}-second bidding and quicker results.`);
  bits.push(st.maxPrice ? `Nobody can pay more than ${fmtM(st.maxPrice)} for one player.` : 'No limit on what one player can cost.');
  bits.push(st.startPrices === 'rank' ? 'The best players open at up to £15m; anyone nobody buys comes back later at half price.' : 'Every player opens at £1m.');
  if (!isHost) bits.push('Only the host can change these.');
  $('rules-note').textContent = bits.join(' ');
}
async function sendRules() {
  const res = await send('rules', { maxPrice: Number($('rule-cap').value) || null, startPrices: $('rule-start').value, mode: $('rule-mode').value, pool: $('rule-pool').value });
  if (!res.ok) toast(res.error, true);
}
$('rule-cap').addEventListener('change', sendRules);
$('rule-pool').addEventListener('change', sendRules);
$('rule-mode').addEventListener('change', sendRules);
$('rule-start').addEventListener('change', sendRules);

function renderLobbyFormation(me) {
  if (!me) return;
  const F = formation(me.formation);
  const seg = $('lobby-formation');
  if (seg.dataset.current !== F.id || seg.dataset.mode !== roomMode()) {
    seg.dataset.mode = roomMode();
    seg.innerHTML = formationButtons(F.id);
    seg.dataset.current = F.id;
  }
  const pitch = $('lobby-formation-pitch');
  pitch.classList.toggle('crowded', F.crowded);
  pitch.innerHTML = F.slots.map((x) => `<div class="slot empty" style="left:${x.x}%;top:${x.y}%"><span class="s-pos">${x.label}</span></div>`).join('');
}
async function chooseFormation(id) {
  const res = await send('formation', { formation: id });
  if (!res.ok) toast(res.error, true);
  return res;
}
$('lobby-formation').addEventListener('click', (e) => {
  const id = e.target.closest('[data-formation]')?.dataset.formation;
  if (id) chooseFormation(id);
});

$('lobby-managers').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-kick]')?.dataset.kick;
  if (!id) return;
  const res = await send('kick', { managerId: id });
  if (!res.ok) toast(res.error, true);
});
$('btn-add-ai').addEventListener('click', async () => {
  const res = await send('addAi', {});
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
  if (waiting.length) {
    const who = waiting.length === 1 ? `${waiting[0]} hasn't` : `${waiting.slice(0, -1).join(', ')} and ${waiting.at(-1)} haven't`;
    if (!confirm(`${who} tapped I'm ready and won't be in the game. Seats lock once you start. Start anyway?`)) return;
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
    location.href = BASE;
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
  $('pool-label').innerHTML = `${esc(S.room.dataMeta?.isDemo ? S.room.dataMeta.ranking : S.room.dataMeta?.label || '')}. The draw order is secret.`;
}

function renderTopbar() {
  const r = S.room;
  if (!r) return;
  $('tb-code').textContent = r.code;
  const signed = r.managers.reduce((s, m) => s + m.count, 0);
  $('tb-lot').innerHTML = r.lot ? `Player ${r.lot.no}<span class="tb-extra"> · ${signed}/${r.managers.reduce((n, m) => n + squadSize(m), 0)} signed</span>` : '';
  $('tb-paused').hidden = !r.paused;
  const isHost = r.hostId === S.me;
  const pb = $('btn-pause');
  pb.hidden = !isHost;
  pb.textContent = r.paused ? 'Resume' : 'Pause';
  pb.classList.toggle('btn-primary', r.paused);
  if (S.you) $('tb-balance').textContent = `${fmtM(S.you.balance)} left`;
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
    $('lot').style.setProperty('--club', clubColour(p.club));
    $('lot-avatar').style.borderColor = clubColour(p.club);
    setAvatar(p);
    $('lot-name').textContent = p.name;
    $('lot-name').title = p.fullName || p.name;
    $('lot-club').textContent = `${p.clubName || p.club || ''}`;
    $('lot-positions').innerHTML = (p.positions || []).map((x) => `<span class="pos ${x}" title="${esc(x)}">${esc(x)}</span>`).join('');
    $('lot-stats').textContent = p.legend
      ? `Legend rating ${p.rating} · #${p.rank} of ${S.ranking.length}`
      : `${p.points} FPL pts · #${p.rank} of ${S.ranking.length} · ${Number(p.minutes).toLocaleString('en-GB')} mins`;
    $('jump-amount').value = '';
  }
  const hasBid = !!lot.leaderId;
  $('price-label').textContent = hasBid ? 'Current bid' : 'Opening price';
  $('price').textContent = hasBid ? fmtM(lot.price) : fmtM(lot.opening || 1);
  const leader = r.managers.find((m) => m.id === lot.leaderId);
  const le = $('leader');
  le.textContent = leader ? (leader.id === S.me ? 'You' : leader.name) : 'No bids yet';
  le.classList.toggle('me', leader?.id === S.me);
  $('leader-team').textContent = leader ? leader.team : '';
  if (S.lastPrice !== null && lot.price !== S.lastPrice && !reducedMotion.matches) {
    const b = document.querySelector('.bidstate');
    b.classList.remove('flash');
    void b.offsetWidth;
    b.classList.add('flash');
  }
  S.lastPrice = lot.price;
  const res = $('result');
  if (lot.phase === 'result' && lot.result) {
    res.hidden = false;
    res.className = `result ${lot.result.type}`;
    const d = lot.result.draw;
    if (d && S.drawShown !== lot.no && !reducedMotion.matches) {
      // Spin through the names in the draw, then land on the winner.
      S.drawShown = lot.no;
      const names = d.entrants.map((id) => S.room.managers.find((m) => m.id === id)?.name || '?');
      const winner = S.room.managers.find((m) => m.id === d.winnerId)?.name || '?';
      const steps = names.length * 3 + Math.max(0, names.indexOf(winner));
      let i = 0;
      clearTimeout(S.drawTimer);
      const spin = () => {
        if (S.room?.lot?.no !== lot.no) { S.drawTimer = null; return; }
        if (i > steps) { res.textContent = lot.result.text; S.drawTimer = null; return; }
        res.textContent = `🎲 Draw: ${names[i % names.length]}…`;
        const wait = i === steps ? 700 : 70 + i * 12;
        i++;
        S.drawTimer = setTimeout(spin, wait);
      };
      spin();
    } else if (!d || S.drawShown !== lot.no || !S.drawTimer) res.textContent = lot.result.text;
  } else res.hidden = true;
  if (lot.phase === 'bidding' && lot.capped) {
    $('price-label').textContent = 'Cap reached';
    const n = lot.capped.matchers.length;
    const mine = lot.capped.matchers.includes(S.me);
    le.textContent = `${n} in the draw`;
    le.classList.toggle('me', mine);
    $('leader-team').textContent = mine ? "You're in" : 'Match to join';
  }
}

function renderControls() {
  const y = S.you;
  const lot = S.room?.lot;
  const next = lot ? lot.nextBid || lot.price + 1 : 1;
  const bid = $('btn-bid');
  const pass = $('btn-pass');
  const capped = !!lot?.capped && lot.phase === 'bidding';
  const cap = S.room?.settings?.maxPrice;
  bid.textContent = capped ? (y?.matched ? "You're in the draw" : `Match ${fmtM(cap)}`) : `Bid ${fmtM(next)}`;
  const locked = jumpLocked(lot) && !capped;
  const canBid = capped ? !!y?.canMatch : !!y?.canBid && lot?.phase === 'bidding' && !locked;
  const canPass = !!y?.canPass && lot?.phase === 'bidding';
  bid.disabled = !canBid;
  document.querySelector('.bidstate')?.classList.toggle('jumped', locked);
  pass.disabled = !canPass;
  const reason = $('reason');
  let text = y?.reason || '';
  if (!text && lot?.phase === 'bidding' && canBid) text = lot.leaderId ? `Bid ${fmtM(next)} to lead, or pass. Passing is final for this player.` : `Bidding opens at ${fmtM(next)}. Passing is final for this player.`;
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
  if (capped) {
    const names = lot.capped.matchers.map((id) => (id === S.me ? 'you' : S.room.managers.find((m) => m.id === id)?.name || '?'));
    const secs = Math.max(0, Math.ceil(((lot.deadline || 0) - serverNow()) / 1000));
    text = `${fmtM(cap)} cap reached! ${y?.canMatch ? 'Match to enter the draw, or pass. ' : ''}In the draw: ${names.join(', ')}. Draw in ${secs}s.`;
    clearTimeout(S.capTimer);
    S.capTimer = setTimeout(renderControls, 500);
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
  jump.disabled = !canBid || capped;
  $('form-jump').querySelector('button').disabled = !canBid || capped;
}

/** True while bidding is frozen after a jump bid (server enforces it too). */
function jumpLocked(lot) {
  return !!(lot && lot.phase === 'bidding' && !S.room?.paused && lot.lockedUntil && lot.lockedUntil > serverNow());
}

function frame() {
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
    clock.classList.toggle('paused', !!S.room.paused);
    clock.classList.toggle('low', !S.room.paused && lot.phase === 'bidding' && secs <= 5 && secs > 3);
    clock.classList.toggle('crit', !S.room.paused && lot.phase === 'bidding' && secs <= 3);
  }
  if (reducedMotion.matches) setTimeout(frame, 250);
  else requestAnimationFrame(frame);
}

const nextOf = (lot) => (lot ? lot.nextBid || lot.price + 1 : 1);

/** The big green button: bid the next amount, or match the cap when a player is capped. */
function primaryAction() {
  const lot = S.room?.lot;
  if (lot?.capped) return doMatch();
  return doBid(nextOf(lot));
}

async function doMatch() {
  const lot = S.room?.lot;
  if (!lot?.capped || !S.you?.canMatch) return;
  if (S.pending === `m${lot.no}`) return;
  S.pending = `m${lot.no}`;
  const opId = `${S.me}:${lot.no}:match`;
  const res = await send('match', { lotNo: lot.no, opId });
  if (S.pending === `m${lot.no}`) S.pending = null;
  if (!res.ok) toast(res.error || 'Match not accepted.', true);
}

async function doBid(amount) {
  const lot = S.room?.lot;
  const y = S.you;
  if (!lot || !y?.canBid || lot.phase !== 'bidding') return;
  if (jumpLocked(lot)) return toast('Jump bid just went in. Bidding reopens in a moment.', true);
  const minNext = lot.nextBid || lot.price + 1;
  if (!Number.isInteger(amount) || amount < minNext) return toast(`The next bid is at least ${fmtM(minNext)}.`, true);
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

$('btn-bid').addEventListener('click', () => primaryAction());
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
function pitchHtml(manager, { interactive = false, fees = true, selected = null } = {}) {
  const fee = Object.fromEntries((manager.purchases || []).map((p) => [p.playerId, p.price]));
  const F = formation(manager.formation);
  const fromSlot = selected ? F.slots.find((s) => manager.squad[s.id] === selected)?.id : null;
  const selPlayer = selected ? S.players[selected] : null;
  return F.slots.map((s) => {
    const pid = manager.squad[s.id];
    const p = pid ? S.players[pid] : null;
    const { x, y } = s;
    const cls = ['slot'];
    if (!p) cls.push('empty');
    if (selected) {
      if (pid === selected) cls.push('selected');
      else if (canPlaySlot(selPlayer, s.id, F) && (!pid || canPlaySlot(S.players[pid], fromSlot, F))) cls.push('target');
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
  $('my-pitch').classList.toggle('crowded', formation(me.formation).crowded);
  const sel = $('xi-formation');
  if (sel.dataset.mode !== roomMode()) {
    sel.innerHTML = formationsFor(roomMode()).map((f) => `<option value="${f.id}">${esc(f.name)}</option>`).join('');
    sel.dataset.mode = roomMode();
  }
  if (document.activeElement !== sel) sel.value = formation(me.formation).id;
  sel.disabled = S.room.status === 'finished';
  const spent = me.purchases.reduce((s, p) => s + p.price, 0);
  $('xi-title').textContent = me.team;
  $('xi-summary').innerHTML = `${me.count}/${squadSize(me)} · spent ${fmtM(spent)} · ${fmtM(me.balance)} left ${ratingHtml(me.rating)}`;
}

$('xi-formation').addEventListener('change', async (e) => {
  const sel = e.target;
  S.selected = null;
  const res = await chooseFormation(sel.value);
  sel.blur();
  if (!res.ok) {
    const me = S.room.managers.find((m) => m.id === S.me);
    sel.value = formation(me?.formation).id;
  }
  renderMyPitch();
});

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
        <td><span class="dot ${online.has(m.id) || m.ai ? 'on' : ''}" style="display:inline-block;margin-right:6px"></span>${esc(m.name)}${
          m.ai ? '<span class="badge badge-grey">AI</span>' : m.missed >= 2 ? `<span class="badge badge-amber" title="Let ${m.missed} players go by without bidding or passing">Idle</span>` : !online.has(m.id) ? '<span class="badge badge-grey">Offline</span>' : ''
        }<span class="sub">${esc(m.team)} · ${esc(formation(m.formation).name)} ${ratingHtml(m.rating)}${
          isHost && m.id !== S.me ? `${m.ai ? '' : ` · <a href="#" data-claim="${esc(m.id)}">rejoin link</a>`} · <a href="#" class="kick" data-kick="${esc(m.id)}">kick</a>` : ''
        }</span></td>
        <td>${m.count}/${squadSize(m)}</td><td>${fmtM(m.balance)}</td></tr>`,
    )
    .join('');
}

$('standings').addEventListener('click', async (e) => {
  const kickId = e.target.closest('[data-kick]')?.dataset.kick;
  if (kickId) {
    e.preventDefault();
    const m = S.room.managers.find((x) => x.id === kickId);
    if (!m) return;
    const n = m.count;
    const ok = confirm(`Kick ${m.name} (${m.team}) out of the auction?${n ? ` Their ${n} signing${n === 1 ? '' : 's'} go back into the draw.` : ''} They can't rejoin.`);
    if (!ok) return;
    const res = await send('kick', { managerId: kickId });
    if (!res.ok) toast(res.error, true);
    else toast(`${m.name} was kicked.`);
    return;
  }
  const id = e.target.closest('[data-claim]')?.dataset.claim;
  if (!id) return;
  e.preventDefault();
  const res = await send('claim', { managerId: id });
  if (!res.ok) return toast(res.error, true);
  copy(`${location.origin}${BASE}r/${S.code}?claim=${res.claim}`, 'Rejoin link copied. It works once, for 30 minutes.');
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
      `<li class="${cls}"><span class="rank">${p.rank}</span><span><span class="pname">${esc(p.name)}</span> <span class="pmeta">${esc(p.club)} · ${p.positions.join('/')} · ${p.legend ? `rating ${p.rating}` : `${p.points} pts`}</span></span><span class="pstatus">${st}</span></li>`,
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
  $('final-record').textContent = record ? `Most expensive signing: ${S.players[record.playerId]?.name} to ${record.manager.name} for ${fmtM(record.price)}` : '';
  $('team-chips').innerHTML = ms
    .map((x, i) => `<button type="button" role="tab" aria-selected="${i === S.finalIdx}" data-idx="${i}">${esc(x.team)}</button>`)
    .join('');
  const spent = m.purchases.reduce((s, p) => s + p.price, 0);
  $('final-team-name').textContent = m.team;
  $('final-team-sub').innerHTML = `${esc(m.name)} · spent ${fmtM(spent)} · ${fmtM(m.balance)} left ${ratingHtml(m.rating)}`;
  $('final-pitch').innerHTML = pitchHtml(m, { fees: true });
  $('final-pitch').classList.toggle('crowded', formation(m.formation).crowded);
  $('compare').querySelector('tbody').innerHTML = ms
    .map((x) => {
      const sp = x.purchases.reduce((s, p) => s + p.price, 0);
      const top = [...x.purchases].sort((a, b) => b.price - a.price)[0];
      return `<tr><td><strong>${esc(x.team)}</strong><br><span class="muted small">${esc(x.name)}</span></td><td>${fmtM(sp)}</td><td>${fmtM(x.balance)}</td><td>${ratingHtml(x.rating)}</td><td>${top ? `${esc(S.players[top.playerId]?.name)} ${fmtM(top.price)}` : '-'}</td></tr>`;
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

// The crest for the team image, loaded once.
let crestImg = null;
function loadCrest() {
  if (crestImg) return crestImg;
  crestImg = new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = 'crest.svg';
  });
  return crestImg;
}

$('btn-download').addEventListener('click', async () => {
  const m = S.room.managers[S.finalIdx];
  // Make sure the brand fonts are ready before drawing with them.
  await Promise.all([document.fonts.load('60px Anton'), document.fonts.load('600 30px Inter')]).catch(() => {});
  const crest = await loadCrest();
  const canvas = drawTeamImage(m, crest);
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

function fitText(g, text, maxW, size, weight = 800) {
  let s = size;
  const family = weight === 'display' ? 'Anton, Impact, sans-serif' : 'Inter, system-ui, Arial, sans-serif';
  const w = weight === 'display' ? 400 : weight;
  do g.font = `${w} ${s}px ${family}`;
  while (g.measureText(text).width > maxW && --s > 14);
  return s;
}

function drawTeamImage(m, crest) {
  const W = 1080;
  const H = 1350;
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d');
  const tv = window.Theme ? window.Theme.vars() : {};
  const col = {
    bg: tv['--navy-800'] || '#0b1736', deep: tv['--navy-950'] || '#050c20', accent: tv['--green'] || '#22c55e', soft: tv['--green-soft'] || '#86efac',
    muted: tv['--muted'] || '#a8b5d4', card: tv['--navy-950'] || '#050c20',
  };
  const bg = g.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, col.bg);
  bg.addColorStop(1, col.deep);
  g.fillStyle = bg;
  g.fillRect(0, 0, W, H);
  // Header: crest, then the team like a broadcast caption.
  const hx = crest ? 196 : 60;
  if (crest) g.drawImage(crest, 56, 40, 120, 120);
  g.textAlign = 'left';
  g.textBaseline = 'alphabetic';
  g.fillStyle = col.accent;
  g.font = '400 30px Anton, Impact, sans-serif';
  g.fillText('THE £100M AUCTION', hx, 72);
  g.fillStyle = '#ffffff';
  const teamName = m.team.toUpperCase();
  fitText(g, teamName, W - hx - 60, 70, 'display');
  g.fillText(teamName, hx, 142);
  const spent = m.purchases.reduce((s, p) => s + p.price, 0);
  g.fillStyle = col.muted;
  g.font = '600 26px Inter, system-ui, Arial, sans-serif';
  g.fillText(`${m.name} · ${formation(m.formation).name} · spent ${fmtM(spent)} · ${fmtM(m.balance)} left`, hx, 184);
  g.fillStyle = col.accent;
  g.fillRect(0, 206, W, 6);
  g.textAlign = 'center';

  const px = 60, py = 240, pw = 960, ph = 1020;
  for (let i = 0; i < 10; i++) {
    g.fillStyle = i % 2 ? '#1a6134' : '#1d6b39';
    g.fillRect(px, py + (ph / 10) * i, pw, ph / 10);
  }
  g.strokeStyle = 'rgba(255,255,255,0.45)';
  g.lineWidth = 4;
  g.strokeRect(px, py, pw, ph);
  g.beginPath();
  g.arc(px + pw / 2, py, 150, 0, Math.PI);
  g.stroke();
  g.strokeRect(px + pw * 0.22, py + ph * 0.85, pw * 0.56, ph * 0.15);

  const fee = Object.fromEntries(m.purchases.map((p) => [p.playerId, p.price]));
  for (const s of formation(m.formation).slots) {
    const pid = m.squad[s.id];
    const p = S.players[pid];
    const { x, y } = s;
    const cx = px + (pw * x) / 100;
    const cy = py + (ph * y) / 100;
    const w = formation(m.formation).crowded ? 176 : 210, h = 128;
    g.fillStyle = col.card;
    roundRect(g, cx - w / 2, cy - h / 2, w, h, 16);
    g.fill();
    g.fillStyle = clubColour(p?.club);
    roundRect(g, cx - w / 2, cy - h / 2, w, 8, 4);
    g.fill();
    g.fillStyle = col.soft;
    g.font = '400 22px Anton, Impact, sans-serif';
    g.fillText(s.label, cx, cy - 30);
    g.fillStyle = '#ffffff';
    const nm = (p?.name || '-').toUpperCase();
    fitText(g, nm, w - 18, 34, 'display');
    g.fillText(nm, cx, cy + 8);
    g.fillStyle = col.soft;
    g.font = '400 28px Anton, Impact, sans-serif';
    g.fillText(pid ? fmtM(fee[pid]) : '', cx, cy + 46);
  }
  g.fillStyle = col.muted;
  g.font = '500 22px Inter, system-ui, Arial, sans-serif';
  const meta = S.room.dataMeta;
  g.fillText(meta?.isDemo ? 'Demo mode: fictional players' : `${meta?.label || ''} · ${meta?.season || ''} · ${meta?.source || ''}`, W / 2, H - 40);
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
    primaryAction();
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

// ---------------------------------------------------------------- club colours + language
// The site-wide settings panel (site.js) handles both; these buttons just open it.
document.addEventListener('click', (e) => {
  if (!e.target.closest('[data-theme-open]')) return;
  window.Site?.open('colours');
});

// ---------------------------------------------------------------- mini league
function renderLeague() {
  const r = S.room;
  const lg = r.league;
  const isHost = r.hostId === S.me;
  const team = (id) => r.managers.find((m) => m.id === id);
  $('btn-league-start').hidden = !(isHost && !lg);
  $('btn-league-skip').hidden = !(isHost && lg && !lg.done);
  $('league-table-wrap').hidden = !lg || !lg.revealed;
  if (!lg) {
    const n = r.managers.length;
    $('league-status').textContent = n < 2
      ? 'You need at least two teams for a league.'
      : `Every XI plays every other twice, home and away: ${n * (n - 1)} games, simulated from ${S.room.dataMeta?.isLegends ? 'legend ratings' : 'FPL form'} and formations. ${isHost ? 'Kick it off when everyone is watching.' : 'Waiting for the host to kick it off.'}`;
    $('league-mds').innerHTML = '';
    $('league-results').innerHTML = '';
    $('league-scorers').innerHTML = '';
    $('league-progress').hidden = true;
    return;
  }
  const champ = lg.done ? team(lg.table[0]?.id) : null;
  $('league-status').innerHTML = lg.done
    ? `🏆 <strong>${esc(champ?.team || '')}</strong> (${esc(champ?.name || '')}) win the league with ${lg.table[0].pts} points!`
    : lg.revealed
      ? `Matchday ${lg.revealed} of ${lg.total}. Next results coming up…`
      : 'Kick-off! The first results are coming in…';
  $('league-progress').hidden = lg.done;
  // Matchday chips
  const latest = lg.revealed;
  if (S.leagueSeen !== latest) {
    S.leagueMd = latest;
    S.leagueFresh = latest;
    S.leagueSeen = latest;
  }
  const md = Math.min(S.leagueMd || latest, latest);
  $('league-mds').innerHTML = Array.from({ length: latest }, (_, i) => i + 1)
    .map((n) => `<button type="button" role="tab" aria-selected="${n === md}" data-md="${n}">MD${n}</button>`)
    .join('');
  document.querySelector('#league-mds [aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const games = md ? lg.matchdays[md - 1] : [];
  const fresh = md === S.leagueFresh;
  const scorerLine = (g, side) =>
    g.goals.filter((x) => x.side === side).map((x) => `${esc(S.players[x.pid]?.name || '?')} ${x.min}'`).join(', ');
  $('league-results').innerHTML = games
    .map((g, i) => {
      const h = team(g.home), a = team(g.away);
      const mine = g.home === S.me || g.away === S.me;
      return `<li class="fixture ${fresh ? 'fresh' : ''} ${mine ? 'mine' : ''}" style="animation-delay:${i * 0.12}s">
        <div class="fx-row"><span class="${g.hg > g.ag ? 'won' : ''}">${esc(h?.team || '?')}</span><span class="score">${g.hg} – ${g.ag}</span><span class="${g.ag > g.hg ? 'won' : ''}">${esc(a?.team || '?')}</span></div>
        ${g.goals.length ? `<div class="scorers"><span>${scorerLine(g, 'h')}</span><span>${scorerLine(g, 'a')}</span></div>` : ''}
      </li>`;
    })
    .join('');
  S.leagueFresh = null;
  $('league-table').querySelector('tbody').innerHTML = lg.table
    .map((row, i) => {
      const m = team(row.id);
      const cls = [lg.done && i === 0 ? 'champ' : '', row.id === S.me ? 'me' : ''].join(' ');
      const form = row.form.map((f) => `<i class="${f}" title="${f}"></i>`).join('');
      return `<tr class="${cls}"><td>${i + 1}</td><td><strong>${esc(m?.team || '?')}</strong>${lg.done && i === 0 ? ' 🏆' : ''}<span class="form" aria-label="Form ${row.form.join(' ')}">${form}</span></td><td>${row.p}</td><td>${row.w}</td><td>${row.d}</td><td>${row.l}</td><td>${row.gd > 0 ? '+' : ''}${row.gd}</td><td><strong>${row.pts}</strong></td></tr>`;
    })
    .join('');
  $('league-scorers').innerHTML = lg.scorers.length
    ? `<h3 class="small muted" style="margin:14px 0 0">Top scorers</h3><ol class="scorer-list">${lg.scorers
        .map((x) => `<li><strong>${esc(S.players[x.pid]?.name || '?')}</strong> (${esc(team(x.managerId)?.team || '?')}) ${x.goals}</li>`)
        .join('')}</ol>`
    : '';
  tickLeagueBar();
}

function tickLeagueBar() {
  clearTimeout(S.leagueTimer);
  const lg = S.room?.league;
  if (!lg || lg.done || !lg.nextRevealAt || S.room.status !== 'finished') return;
  const left = Math.max(0, lg.nextRevealAt - serverNow());
  const span = lg.revealed ? lg.intervalMs : 2500;
  $('league-progress-fill').style.width = `${Math.min(100, (1 - left / span) * 100)}%`;
  S.leagueTimer = setTimeout(tickLeagueBar, 250);
}

$('league-mds').addEventListener('click', (e) => {
  const n = e.target.closest('[data-md]')?.dataset.md;
  if (!n) return;
  S.leagueMd = Number(n);
  renderLeague();
});
$('btn-league-start').addEventListener('click', async () => {
  const res = await send('startLeague', {});
  if (!res.ok) toast(res.error, true);
});
$('btn-league-skip').addEventListener('click', async () => {
  const res = await send('skipLeague', {});
  if (!res.ok) toast(res.error, true);
});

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
