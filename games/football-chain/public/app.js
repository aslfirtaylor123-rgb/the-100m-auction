/* Football Chain — client */
(() => {
'use strict';

// ---------- helpers ----------
// Where this game lives on the server (e.g. /chain/), read from the page's <base>.
const BASE = new URL(document.baseURI).pathname;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const COLORS = ['#22e07f', '#c6ff3d', '#ffc94a', '#ff8a3d', '#ff4d5e', '#ff5fb7', '#b07cff', '#5c7cff', '#5cc8ff', '#2ee6d6', '#f2f2f2', '#9aa3a0'];
const LIGHT_TEXT = new Set([4, 5, 6, 7]);
const store = {
  get(k, d) { try { const v = localStorage.getItem('fc.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('fc.' + k, JSON.stringify(v)); } catch {} },
};

function avatarHTML(a, name, size = '') {
  a = a || { color: 0, kit: 10 };
  const c = COLORS[a.color] || COLORS[0];
  const label = a.kit || (name || '?').slice(0, 1).toUpperCase();
  return `<span class="avatar ${size} ${LIGHT_TEXT.has(a.color) ? 'light' : ''}" style="--c:${c}" title="${esc(name)}">${esc(label)}</span>`;
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

// ---------- state ----------
const S = {
  me: { userId: store.get('userId'), token: store.get('token'), name: store.get('name', ''), avatar: store.get('avatar', { color: Math.floor(Math.random() * 12), kit: 1 + Math.floor(Math.random() * 30) }) },
  profile: null,
  room: null,
  role: null,
  offset: 0, bestRtt: Infinity,
  ws: null, connected: false, retry: 0,
  pendingJoin: new URLSearchParams(location.search).get('room'),
  pendingSpectate: new URLSearchParams(location.search).get('watch') === '1',
  prev: { chainLen: 0, resultAt: 0, turnN: 0, status: null, lastTick: null },
  sound: store.get('sound', true),
};
const now = () => Date.now() + S.offset;

// Where friends should go: internet link (launcher's tunnel) > same-Wi-Fi link > this page's address.
S.config = { publicUrl: null, lanUrl: null };
fetch('api/config').then((r) => r.json()).then((c) => { S.config = c; if (c.version) $('#ver').textContent = 'v' + c.version; if (S.room && S.room.status === 'lobby') renderInvite(S.room); }).catch(() => {});
const isLocalHost = () => /^(localhost|127\.|\[::1\])/.test(location.hostname);
function inviteBase() {
  if (S.config.publicUrl) return S.config.publicUrl.replace(/\/$/, '');
  if (isLocalHost() && S.config.lanUrl) return S.config.lanUrl.replace(/\/$/, '');
  return location.origin;
}
function inviteUrl(code) { return `${inviteBase()}${BASE}?room=${code}`; }

// ---------- sound (synthesised, no assets) ----------
const Sound = {
  ctx: null,
  ensure() {
    if (!this.ctx) { try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return null; } }
    if (this.ctx.state === 'suspended') this.ctx.resume();
    return this.ctx;
  },
  tone(freq, dur, { type = 'sine', vol = 0.18, delay = 0, slide = 0 } = {}) {
    if (!S.sound) return;
    const ctx = this.ensure(); if (!ctx) return;
    const t0 = ctx.currentTime + delay;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t0);
    if (slide) o.frequency.exponentialRampToValueAtTime(freq * slide, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(vol, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t0); o.stop(t0 + dur + 0.05);
  },
  whistle() { this.tone(2350, 0.18, { type: 'sine', vol: 0.12 }); this.tone(2500, 0.35, { type: 'sine', vol: 0.12, delay: 0.2 }); },
  tick(urgent) { this.tone(urgent ? 1100 : 820, 0.06, { type: 'square', vol: urgent ? 0.07 : 0.04 }); },
  correct() { [660, 880, 1320].forEach((f, i) => this.tone(f, 0.22, { type: 'triangle', vol: 0.16, delay: i * 0.07 })); },
  wrong() { this.tone(220, 0.35, { type: 'sawtooth', vol: 0.1, slide: 0.6 }); this.tone(165, 0.4, { type: 'square', vol: 0.06, delay: 0.05, slide: 0.7 }); },
  myturn() { this.tone(988, 0.12, { type: 'triangle', vol: 0.15 }); this.tone(1319, 0.2, { type: 'triangle', vol: 0.15, delay: 0.1 }); },
  win() { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => this.tone(f, 0.26, { type: 'triangle', vol: 0.16, delay: i * 0.12 })); },
  pop() { this.tone(600, 0.08, { type: 'sine', vol: 0.1, slide: 1.8 }); },
};
document.addEventListener('pointerdown', () => Sound.ensure(), { once: true });

// ---------- connection ----------
function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}${BASE}ws`);
  S.ws = ws;
  setConn('wait');
  ws.onopen = () => {
    S.retry = 0;
    send({ t: 'hello', userId: S.me.userId, token: S.me.token, name: S.me.name || undefined, avatar: S.me.avatar });
    // clock sync: keep the lowest-latency sample
    S.bestRtt = Infinity;
    for (let i = 0; i < 5; i++) setTimeout(() => send({ t: 'ping', id: performance.now() }), i * 250);
  };
  ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } onMessage(m); };
  ws.onclose = () => {
    S.connected = false; setConn('bad');
    const delay = Math.min(8000, 500 * 2 ** S.retry++);
    setTimeout(connect, delay);
  };
}
function send(obj) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(obj)); }
function setConn(state) {
  const el = $('#conn');
  el.className = 'conn ' + (state === 'ok' ? 'ok' : state === 'bad' ? 'bad' : '');
  $('span', el).textContent = state === 'ok' ? 'Online' : state === 'bad' ? 'Reconnecting…' : 'Connecting…';
}

function onMessage(m) {
  switch (m.t) {
    case 'welcome': {
      S.connected = true; setConn('ok');
      S.me.userId = m.userId; S.me.token = m.token;
      store.set('userId', m.userId); store.set('token', m.token);
      S.profile = m.profile;
      if (!S.me.name) { S.me.name = m.profile.name; }
      renderMe();
      const rejoin = S.pendingJoin || (S.room && S.room.code);
      if (rejoin && !store.get('name') && !S.pendingSpectate) { S.joinAfterProfile = rejoin; S.pendingJoin = null; openProfile(); }
      else if (rejoin) { send({ t: 'join', code: rejoin, spectate: S.pendingSpectate }); S.pendingJoin = null; }
      else if (!store.get('name')) openProfile();
      loadHome();
      break;
    }
    case 'pong': {
      const rtt = performance.now() - m.id;
      if (rtt < S.bestRtt) { S.bestRtt = rtt; S.offset = m.serverNow + rtt / 2 - Date.now(); }
      break;
    }
    case 'profile': S.profile = m.profile; renderMe(); break;
    case 'joined':
      S.role = m.role;
      history.replaceState(null, '', `${BASE}?room=${m.code}`);
      if (m.notice) toast(m.notice);
      break;
    case 'left':
      S.room = null; S.role = null; history.replaceState(null, '', BASE); show('home'); loadHome();
      break;
    case 'room': onRoom(m.room); break;
    case 'react': floatReact(m.emoji, m.from); break;
    case 'error':
      toast(m.message || 'Something went wrong');
      if (m.code === 'no_room') { history.replaceState(null, '', BASE); S.room = null; show('home'); }
      break;
  }
}

// ---------- screens ----------
function show(name) {
  for (const s of $$('.screen')) s.classList.toggle('hidden', s.id !== 'screen-' + name);
  S.screen = name;
}

function onRoom(r) {
  const prevStatus = S.room && S.room.status;
  // sample clock offset from each update when no ping sample is better
  S.room = r;
  const me = r.players.find((p) => p.id === S.me.userId);
  S.role = me ? 'player' : 'spectator';
  if (r.status === 'lobby') { S.prev.chainLen = 0; S.prev.turnN = 0; show('lobby'); renderLobby(r); $('#swapBanner').classList.add('hidden'); }
  else if (r.status === 'starting' || r.status === 'playing') { show('game'); renderGame(r, prevStatus); }
  else if (r.status === 'finished') {
    if (prevStatus !== 'finished') { show('results'); renderResults(r, true); }
    else renderResults(r, false);
  }
  S.prev.status = r.status;
}

// ---------- profile ----------
function renderMe() {
  const p = S.me;
  $('#meBtn').innerHTML = `${avatarHTML(p.avatar, p.name)}<span class="nm">${esc(p.name || 'Set name')}</span>`;
}
function openProfile() {
  $('#pName').value = S.me.name || '';
  $('#pKit').value = S.me.avatar.kit;
  const box = $('#pColors');
  box.innerHTML = COLORS.map((c, i) => `<button type="button" data-i="${i}" style="background:${c}" class="${i === S.me.avatar.color ? 'on' : ''}" aria-label="Colour ${i + 1}"></button>`).join('');
  updatePreview();
  $('#profileDlg').showModal();
  setTimeout(() => $('#pName').focus(), 50);
}
function updatePreview() {
  const color = Number(($('#pColors .on') || {}).dataset?.i ?? S.me.avatar.color);
  $('#pvAvatar').outerHTML = `<span id="pvAvatar">${avatarHTML({ color, kit: $('#pKit').value || 1 }, $('#pName').value, 'xl')}</span>`;
}
$('#pColors').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  $$('#pColors button').forEach((x) => x.classList.toggle('on', x === b));
  updatePreview();
});
$('#pKit').addEventListener('input', updatePreview);
$('#pName').addEventListener('input', updatePreview);
$('#profileForm').addEventListener('submit', () => {
  const name = $('#pName').value.trim().slice(0, 16) || 'Player';
  const kit = Math.max(1, Math.min(99, parseInt($('#pKit').value, 10) || 1));
  const color = Number(($('#pColors .on') || {}).dataset?.i ?? 0);
  S.me.name = name; S.me.avatar = { color, kit };
  store.set('name', name); store.set('avatar', S.me.avatar);
  renderMe();
  send({ t: 'profile', name, avatar: S.me.avatar });
  if (S.joinAfterProfile) { send({ t: 'join', code: S.joinAfterProfile }); S.joinAfterProfile = null; }
});
$('#meBtn').addEventListener('click', openProfile);

function needName() {
  if (!store.get('name')) { openProfile(); return true; }
  return false;
}

// ---------- home ----------
$('#createBtn').addEventListener('click', () => { if (needName()) return; send({ t: 'create', settings: store.get('lastSettings', {}) }); });
$('#joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  if (needName()) return;
  const code = $('#joinCode').value.trim().toUpperCase();
  if (code.length !== 5) return toast('Room codes are 5 characters.');
  send({ t: 'join', code });
});
$('#joinCode').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });
$('#dailyBtn').addEventListener('click', () => { if (needName()) return; send({ t: 'daily' }); });
$('#soloBtn').addEventListener('click', () => { if (needName()) return; send({ t: 'solo' }); });
$('.brand').addEventListener('click', (e) => {
  e.preventDefault();
  if (S.room && S.room.status === 'playing' && S.role === 'player' && !confirm('Leave the match? You will be eliminated.')) return;
  if (S.room) send({ t: 'leave' }); else { show('home'); loadHome(); }
});

$$('.tab').forEach((t) => t.addEventListener('click', () => {
  $$('.tab').forEach((x) => x.classList.toggle('on', x === t));
  $$('.tab-body').forEach((b) => b.classList.toggle('hidden', b.id !== 'tab-' + t.dataset.tab));
  if (t.dataset.tab === 'me') loadMe();
  if (t.dataset.tab === 'live') loadLive();
}));
let lbBy = 'points';
$('#lbBy').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  lbBy = b.dataset.by;
  $$('#lbBy button').forEach((x) => x.classList.toggle('on', x === b));
  loadLeaderboard();
});

async function getJSON(url) { const r = await fetch(url); if (!r.ok) throw new Error(r.status); return r.json(); }

// Discord links: shown only when the server has DISCORD_URL set.
getJSON('api/links').then((l) => {
  for (const a of document.querySelectorAll('[data-discord]')) {
    if (l && l.discord) { a.href = l.discord; a.hidden = false; } else a.hidden = true;
  }
}).catch(() => {});

function loadHome() {
  if (S.room) return;
  show('home');
  getJSON('api/daily').then((d) => {
    $('#dailyClub').textContent = d.club;
    const mine = d.board.find((x) => x.id === S.me.userId);
    $('#dailyBtn').textContent = mine ? 'Beat your score' : "Play today's";
    $('#dailyBoard').innerHTML = d.board.length
      ? d.board.slice(0, 5).map((x) => `<li class="${x.id === S.me.userId ? 'me' : ''}">${avatarHTML(x.avatar, x.name)}<span>${esc(x.name)} <span class="muted">· ${x.length} links</span></span><span class="val">${x.score}</span></li>`).join('')
      : '<li class="empty" style="display:block">No scores yet today. Be the first.</li>';
    S.soloBoard = d.solo || [];
    $('#soloBoard').innerHTML = S.soloBoard.length
      ? S.soloBoard.slice(0, 5).map((x) => `<li class="${x.id === S.me.userId ? 'me' : ''}">${avatarHTML(x.avatar, x.name)}<span>${esc(x.name)} <span class="muted">· ${x.length} links</span></span><span class="val">${x.score}</span></li>`).join('')
      : '<li class="empty" style="display:block">No solo runs yet. Set the first high score.</li>';
  }).catch(() => {});
  loadLeaderboard();
  if (!$('#tab-me').classList.contains('hidden')) loadMe();
}

function loadLeaderboard() {
  getJSON('api/leaderboard?by=' + lbBy).then((list) => {
    const fmt = (u) => lbBy === 'wins' ? `${u.wins}<div class="sub">${u.games} played</div>` : lbBy === 'winrate' ? `${u.winRate}%<div class="sub">${u.games} played</div>` : lbBy === 'chain' ? `${u.bestChain}<div class="sub">in a row</div>` : `${u.points.toLocaleString()}<div class="sub">pts</div>`;
    $('#lbList').innerHTML = list.length
      ? list.slice(0, 20).map((u) => `<li class="${u.id === S.me.userId ? 'me' : ''}">${avatarHTML(u.avatar, u.name)}<span>${esc(u.name)}</span><span class="val" style="text-align:right">${fmt(u)}</span></li>`).join('')
      : `<li class="empty" style="display:block">${lbBy === 'winrate' ? 'Play 5 games to qualify for win %.' : 'No matches played yet. Start one!'}</li>`;
  }).catch(() => {});
}

function loadMe() {
  if (!S.me.userId) return;
  getJSON('api/profile/' + S.me.userId).then(({ profile: p, history }) => {
    const modeName = { classic: 'Classic', blitz: 'Blitz', survival: 'Survival', endless: 'Endless', hard: 'Hard Mode', daily: 'Daily', solo: 'Solo run' };
    $('#tab-me').innerHTML = `
      <div class="stats-grid">
        <div class="stat"><b>${p.games}</b><span>Matches</span></div>
        <div class="stat"><b>${p.wins}</b><span>Wins</span></div>
        <div class="stat"><b>${p.winRate}%</b><span>Win rate</span></div>
        <div class="stat"><b>${p.accuracy}%</b><span>Answer accuracy</span></div>
        <div class="stat"><b>${p.bestChain}</b><span>Best streak</span></div>
        <div class="stat"><b>${p.points.toLocaleString()}</b><span>Total points</span></div>
      </div>
      <h3>Match history</h3>
      ${history.length ? `<ul class="history">${history.map((m) => {
        const me = m.players.find((x) => x.id === S.me.userId) || {};
        const won = m.winnerId === S.me.userId;
        const res = m.players.length === 1 ? `${me.score} pts` : won ? '<span class="win">Won</span>' : `<span class="loss">#${me.place || '-'}</span>`;
        return `<li><div class="h-top"><span>${modeName[m.mode] || m.mode} · ${m.players.length} player${m.players.length > 1 ? 's' : ''} · ${m.length} links</span><span>${res}</span></div>
          <div class="h-chain">${m.chain.slice(0, 12).map((c, i) => (i ? (c.swap ? ' ⟳ ' : ' → ') : '') + esc(c.name)).join('')}${m.chain.length > 12 ? ' → …' : ''}</div>
          <div class="h-chain">${new Date(m.endedAt).toLocaleString()} · ${me.score || 0} pts</div></li>`;
      }).join('')}</ul>` : '<p class="empty">No matches yet.</p>'}`;
  }).catch(() => { $('#tab-me').innerHTML = '<p class="empty">Play a match to start your stats.</p>'; });
}

function loadLive() {
  getJSON('api/rooms').then((list) => {
    $('#tab-live').innerHTML = list.length
      ? `<ul class="live-list">${list.map((r) => `<li><span><b>${esc(r.code)}</b> · ${esc(r.mode)} · ${r.players} players · chain ${r.chain}${r.spectators ? ` · ${r.spectators} watching` : ''}</span><button class="btn btn-sm" data-watch="${esc(r.code)}">Watch</button></li>`).join('')}</ul>`
      : '<p class="empty">No live matches right now. You can also spectate any room by adding <code>&amp;watch=1</code> to its invite link.</p>';
  }).catch(() => {});
}
$('#tab-live').addEventListener('click', (e) => {
  const b = e.target.closest('[data-watch]'); if (!b) return;
  send({ t: 'join', code: b.dataset.watch, spectate: true });
});

// ---------- lobby ----------
const MODE_INFO = {
  classic: ['Classic', 'Alternate club and player. 3 lives.'],
  blitz: ['Blitz', 'Same chain, tiny timers. Think fast.'],
  survival: ['Survival', 'One wrong answer and you\'re out.'],
  endless: ['Endless', 'No lives. Ends when nobody can continue.'],
  hard: ['Hard Mode', 'Superstars and iconic links rejected.'],
};
const TIMERS = { classic: [30, 20, 15], blitz: [10, 8, 6], survival: [30, 20, 15], endless: [30, 25, 20], hard: [30, 25, 20], daily: [25, 25, 25], solo: [25, 25, 25] };

function renderLobby(r) {
  const isHost = r.hostId === S.me.userId;
  $('#lobbyCode').textContent = r.code;
  $('#lobbyCount').textContent = `${r.players.length}/${r.settings.maxPlayers}`;
  const slots = [];
  for (let i = 0; i < r.settings.maxPlayers; i++) {
    const p = r.players[i];
    slots.push(p
      ? `<li class="${p.connected ? '' : 'off'}">${avatarHTML(p.avatar, p.name, 'lg')}<div><span class="nm">${esc(p.name)}${p.id === S.me.userId ? ' <span class="muted">(you)</span>' : ''}</span>${p.id === r.hostId ? '<span class="tag">Host</span>' : ''}</div></li>`
      : '<li class="empty-slot">Waiting for player…</li>');
  }
  $('#lobbyPlayers').innerHTML = slots.join('');
  renderInvite(r);
  $('#lobbySpecs').textContent = r.spectators.length ? `Watching: ${r.spectators.map((s) => s.name).join(', ')}` : '';
  $('#hostNote').textContent = isHost ? '' : '· host decides';

  $('#setMode').innerHTML = Object.entries(MODE_INFO).map(([k, [n, d]]) => `<button class="mode ${r.settings.mode === k ? 'on' : ''}" data-v="${k}"><b>${n}</b><span>${d}</span></button>`).join('');
  $$('#setDiff button').forEach((b) => b.classList.toggle('on', b.dataset.v === r.settings.difficulty));
  $$('#setGender button').forEach((b) => b.classList.toggle('on', b.dataset.v === r.settings.gender));
  $$('#setTypos button').forEach((b) => b.classList.toggle('on', b.dataset.v === (r.settings.typos || 'ask')));
  $('#setMax').innerHTML = [2, 3, 4, 5, 6, 7, 8].map((n) => `<button data-v="${n}" class="${r.settings.maxPlayers === n ? 'on' : ''}">${n}</button>`).join('');
  const t = TIMERS[r.settings.mode][['easy', 'normal', 'hard'].indexOf(r.settings.difficulty)];
  $('#diffHint').textContent = `${t}s per answer. ${{ easy: 'Starts from a giant club.', normal: 'Starts from a well-known club.', hard: 'Starts from a well-known club.' }[r.settings.difficulty]}`;
  for (const id of ['#setMode', '#setDiff', '#setGender', '#setMax', '#setTypos']) $(id).classList.toggle('locked', !isHost);
  const start = $('#startBtn');
  start.classList.toggle('hidden', !isHost);
  start.disabled = r.players.length < 2;
  $('#startHint').textContent = isHost ? (r.players.length < 2 ? 'Share the code — you need at least 2 players.' : 'Everyone ready? Kick off!') : `Waiting for the host to kick off…`;
  if (S.role === 'spectator') $('#startHint').textContent = 'You are spectating this room.';
}
function hostSetting(key, val) {
  if (!S.room || S.room.hostId !== S.me.userId) return;
  const s = { ...S.room.settings, [key]: val };
  store.set('lastSettings', { mode: s.mode, difficulty: s.difficulty, gender: s.gender, maxPlayers: s.maxPlayers, typos: s.typos });
  send({ t: 'settings', settings: s });
}
$('#setMode').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) hostSetting('mode', b.dataset.v); });
$('#setDiff').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) hostSetting('difficulty', b.dataset.v); });
$('#setGender').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) hostSetting('gender', b.dataset.v); });
$('#setTypos').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) hostSetting('typos', b.dataset.v); });
$('#setMax').addEventListener('click', (e) => { const b = e.target.closest('[data-v]'); if (b) hostSetting('maxPlayers', Number(b.dataset.v)); });
$('#startBtn').addEventListener('click', () => send({ t: 'start' }));
$('#leaveLobby').addEventListener('click', () => send({ t: 'leave' }));
function copyInvite() {
  const url = inviteUrl(S.room.code);
  const done = () => toast('Invite link copied — send it to your mates!');
  if (navigator.share && matchMedia('(pointer:coarse)').matches) {
    navigator.share({ title: 'Football Chain', text: `Join my Football Chain room ${S.room.code}`, url }).catch(() => {});
  } else if (navigator.clipboard) navigator.clipboard.writeText(url).then(done, () => prompt('Copy this link', url));
  else prompt('Copy this link', url);
}
$('#copyLink').addEventListener('click', copyInvite);
$('#copyLink2').addEventListener('click', copyInvite);

let lastInvite = '';
function renderInvite(r) {
  const url = inviteUrl(r.code);
  $('#inviteUrl').textContent = url;
  $('#waLink').href = 'https://wa.me/?text=' + encodeURIComponent(`Join my Football Chain game ⚽ ${url}`);
  if (url !== lastInvite) {
    lastInvite = url;
    try { $('#inviteQr').innerHTML = QR.svg(url, { border: 2 }); } catch { $('#inviteQr').innerHTML = ''; }
  }
  const w = $('#inviteWarn');
  const base = inviteBase();
  if (/\/\/(localhost|127\.)/.test(base)) {
    w.textContent = "This link only works on this computer. Start the game with the launcher to get a link your mates can open from anywhere.";
    w.classList.remove('hidden');
  } else if (!S.config.publicUrl && /\/\/(192\.168|10\.|172\.)/.test(base)) {
    w.textContent = 'This link works for phones on the same Wi-Fi as this computer.';
    w.classList.remove('hidden');
  } else w.classList.add('hidden');
  $('#inviteHelp').textContent = S.config.publicUrl ? 'Scan with your phone camera — works on any Wi-Fi or mobile data.' : 'Scan with your phone camera, or send the link.';
}
$('#gCopy').addEventListener('click', copyInvite);

// ---------- game ----------
const input = $('#answerInput');
let lastTypingSent = 0;
input.addEventListener('input', () => {
  if (Date.now() - lastTypingSent > 1200) { send({ t: 'typing' }); lastTypingSent = Date.now(); }
});
$('#answerForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || !isMyTurn()) return;
  const sug = S.room.turn.suggest;
  if (sug && text === sug.text) { send({ t: 'confirm', yes: true }); return; } // Enter again = "Yes"

  send({ t: 'answer', text });
  input.disabled = true; $('#answerBtn').disabled = true;
});
$('#passBtn').addEventListener('click', () => { if (isMyTurn()) send({ t: 'pass' }); });
$('#sugYes').addEventListener('click', () => send({ t: 'confirm', yes: true }));
$('#sugNo').addEventListener('click', () => { send({ t: 'confirm', yes: false }); input.select(); input.focus(); });
$('#gLeave').addEventListener('click', () => {
  if (S.role === 'player' && S.room.status === 'playing' && !confirm('Leave the match? You will be eliminated.')) return;
  send({ t: 'leave' });
});
$('#reacts').addEventListener('click', (e) => { const b = e.target.closest('[data-e]'); if (b) send({ t: 'react', emoji: b.dataset.e }); });

function isMyTurn() {
  const r = S.room;
  return r && r.status === 'playing' && r.turn && r.turn.playerId === S.me.userId && !r.turn.validating && !r.turn.locked;
}

function renderGame(r, prevStatus) {
  $('#gMode').textContent = r.modeLabel + (r.obscureOnly ? '' : '') + ` · ${r.timerSecs}s`;
  const single = !!(r.daily || r.solo);
  $('#gCode').textContent = r.solo ? (r.carriedFrom ? `Solo run · from the daily` : 'Solo run') : r.daily ? `Daily · ${r.daily.date}` : `Room ${r.code}`;
  $('#gSpecs').textContent = r.spectators.length ? `👁 ${r.spectators.length}` : '';
  $('#gCopy').classList.toggle('hidden', single);
  $('#reacts').classList.toggle('hidden', single);

  // Kick-off countdown
  const ko = $('#kickoff');
  if (r.status === 'starting') {
    ko.classList.remove('hidden');
    if (prevStatus !== 'starting') runKickoff(r.startAt);
  } else ko.classList.add('hidden');

  renderPlayers(r);
  renderChain(r);
  renderTurn(r);
  handleResult(r);
  handleSwap(r);
}

function handleSwap(r) {
  const sw = r.lastSwap;
  if (!sw || sw.at <= (S.prev.swapAt || 0)) return;
  const fresh = S.prev.swapAt || Date.now() - sw.at < 5000;
  S.prev.swapAt = sw.at;
  if (!fresh) return;
  const b = $('#swapBanner');
  b.innerHTML = `<span class="ico">${SWAP_ICON}</span><div>Dead end! Chain swapped to <b>${esc(sw.to)}</b><small>${esc(sw.reason)}.</small></div>`;
  b.classList.remove('hidden');
  b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
  $('#verdict').classList.add('hidden');
  Sound.whistle();
  clearTimeout(handleSwap._t);
  handleSwap._t = setTimeout(() => b.classList.add('hidden'), 5000);
}

function runKickoff(startAt) {
  const el = $('#kickoffNum');
  let last = null;
  const step = () => {
    if (!S.room || S.room.status !== 'starting') return;
    const left = Math.max(0, Math.ceil((startAt - now()) / 1000));
    if (left !== last) {
      last = left;
      el.textContent = left || '⚽';
      el.style.animation = 'none'; void el.offsetWidth; el.style.animation = '';
      if (left > 0) Sound.tick(false); else Sound.whistle();
    }
    if (left > 0) requestAnimationFrame(step);
  };
  step();
}

function renderPlayers(r) {
  const turnId = r.turn && r.turn.playerId;
  $('#gPlayers').innerHTML = r.players.map((p) => {
    let lives = '';
    if (p.maxLives == null) lives = '<span class="inf">∞</span>';
    else for (let i = 0; i < p.maxLives; i++) lives += `<i class="${i < p.lives ? '' : 'lost'}"></i>`;
    const cls = ['gp', p.id === turnId ? 'active' : '', p.eliminated ? 'out' : '', p.connected ? '' : 'dc'].join(' ');
    return `<li class="${cls}" data-id="${p.id}">${avatarHTML(p.avatar, p.name)}<div style="min-width:0"><div class="nm">${esc(p.name)}${p.id === S.me.userId ? '<span class="me-tag">YOU</span>' : ''}</div>
      <div class="row"><span class="lives" title="Lives">${p.eliminated ? '<span class="inf">OUT</span>' : lives}</span><span class="pts">${p.score}</span></div></div></li>`;
  }).join('');
}

const linkCount = (chain) => chain.filter((c) => !c.start).length;
const SWAP_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h13l-3-3M20 15H7l3 3"/></svg>';

function renderChain(r) {
  const list = $('#chainList');
  const len = r.chain.length;
  const links = linkCount(r.chain);
  $('#chainLen').textContent = links ? `· ${links} link${links === 1 ? '' : 's'}` : '';
  const grew = len > S.prev.chainLen;
  list.innerHTML = [...r.chain].reverse().map((c, i) => `
    <li class="${c.type} ${c.swap ? 'swap' : ''} ${i === 0 ? 'latest' : ''}" ${i === 0 && !grew ? 'style="animation:none"' : ''}>
      <div class="c-name">${esc(c.name)}</div>
      <div class="c-meta">${c.swap ? 'New chain · dead end swapped' : c.start ? 'Starting club' : `${esc(c.byName)} · +${c.points}`}</div>
    </li>`).join('');
  // current card
  const last = r.chain[len - 1];
  const card = $('#currentCard');
  if (last) {
    card.classList.toggle('is-player', last.type === 'player');
    card.classList.toggle('is-swap', !!last.swap);
    $('#curType').textContent = last.swap ? 'NEW CHAIN' : last.start ? 'STARTING CLUB' : last.type === 'club' ? 'CLUB' : 'PLAYER';
    $('#curName').textContent = last.name;
    const longest = Math.max(...last.name.split(' ').map((w) => w.length));
    $('#curName').classList.toggle('long', last.name.length > 16 || longest > 11);
    $('#curName').classList.toggle('xlong', last.name.length > 26 || longest > 15);
    $('#curBy').textContent = last.swap ? (last.reason || '') : last.start ? '' : `named by ${last.byName}`;
    if (grew) { card.classList.remove('swap'); void card.offsetWidth; card.classList.add('swap'); }
  } else {
    $('#curType').textContent = 'GET READY'; $('#curName').textContent = '—'; $('#curBy').textContent = '';
  }
  S.prev.chainLen = len;
}

function renderTurn(r) {
  const t = r.turn;
  const banner = $('#turnBanner');
  const mine = t && t.playerId === S.me.userId;
  const player = t && r.players.find((p) => p.id === t.playerId);
  const last = r.chain[r.chain.length - 1];
  const form = $('#answerForm');

  if (r.status !== 'playing' || !t) {
    banner.textContent = r.status === 'starting' ? 'Get ready…' : '';
    $('#prompt').innerHTML = '';
    form.classList.add('hidden'); $('#passBtn').classList.add('hidden');
    return;
  }
  const newTurn = t.n !== S.prev.turnN;
  if (newTurn) {
    S.prev.turnN = t.n;
    S.prev.lastTick = null;
    banner.classList.remove('turn-anim'); void banner.offsetWidth; banner.classList.add('turn-anim');
    if (mine) { Sound.myturn(); input.value = ''; }
  }
  banner.classList.toggle('mine', mine);
  banner.innerHTML = mine ? 'Your turn!'
    : `${esc(player ? player.name : '…')}'s turn${t.typing && !t.validating ? '<span class="typing"><i></i><i></i><i></i></span>' : ''}`;

  const need = t.expecting === 'player'
    ? `Name a <b class="need-player">player</b> who played for <b>${esc(last.name)}</b>`
    : `Name another <b class="need-club">club</b> that <b>${esc(last.name)}</b> played for`;
  $('#prompt').innerHTML = need + (r.obscureOnly ? '<br><small class="muted">Hard Mode: no superstars, no iconic links</small>' : '');

  const canPlay = S.role === 'player' && !(r.players.find((p) => p.id === S.me.userId) || {}).eliminated;
  form.classList.toggle('hidden', !canPlay);
  $('#passBtn').classList.toggle('hidden', !mine);
  const enabled = isMyTurn();
  input.disabled = !enabled;
  $('#answerBtn').disabled = !enabled;
  input.placeholder = enabled ? (t.expecting === 'player' ? 'Type a player…' : 'Type a club…') : mine ? 'Checking…' : 'Wait for your turn…';
  if (enabled && newTurn) setTimeout(() => input.focus(), 30);
  if (!mine && !t.validating && newTurn) input.value = '';

  // "Did you mean ...?"
  const sug = $('#suggest');
  const showSug = mine && t.suggest && !t.locked;
  sug.classList.toggle('hidden', !showSug);
  if (showSug) {
    const fresh = $('#suggestName').textContent !== t.suggest.name;
    $('#suggestName').textContent = t.suggest.name;
    $('#suggestTyped').textContent = `You typed “${t.suggest.text}”`;
    if (fresh) { Sound.pop(); setTimeout(() => $('#sugYes').focus(), 30); }
  } else $('#suggestName').textContent = '';
  if (!mine && t.suggest && !t.locked) banner.innerHTML = `${esc(player ? player.name : '…')} is checking their spelling…`;

  const v = $('#validating');
  v.classList.toggle('hidden', !t.validating);
  if (t.validating) v.innerHTML = `<i></i> Checking “${esc(t.attempt || '')}”…`;
}

function handleResult(r) {
  const res = r.lastResult;
  if (!res || res.at <= S.prev.resultAt) return;
  const fresh = S.prev.resultAt !== 0 || Date.now() - res.at < 5000;
  S.prev.resultAt = res.at;
  if (!fresh) return;
  const who = r.players.find((p) => p.id === res.playerId);
  const name = who ? who.name : '';
  const v = $('#verdict');
  v.className = 'verdict ' + (res.ok ? 'ok' : 'bad');
  if (res.ok) {
    v.innerHTML = `<span class="ico">✓</span><div>${esc(name)}: <b>${esc(res.name)}</b> +${res.points}<small>${{ wikidata: 'Verified on Wikidata', 'api-football': 'Verified with API-Football', 'football-data': 'Verified with football-data.org' }[res.source] || 'Verified in the football database'}${res.text && res.text.toLowerCase() !== res.name.toLowerCase() ? ` · you typed “${esc(res.text)}”` : ''}</small></div>`;
    Sound.correct();
  } else {
    const head = { timeout: "Time's up", pass: 'Passed', repeat: 'Already used', obvious: 'Too obvious', wrong: 'Wrong' }[res.kind] || 'Wrong';
    v.innerHTML = `<span class="ico">✕</span><div>${esc(name)}: ${head}${res.text ? ` — “${esc(res.text)}”` : ''}${res.eliminated ? ' · <b>eliminated</b>' : ''}<small>${esc(res.reason)}</small></div>`;
    Sound.wrong();
    if (res.playerId === S.me.userId) { const f = $('#answerForm'); f.classList.remove('shake'); void f.offsetWidth; f.classList.add('shake'); }
  }
  const row = $(`.gp[data-id="${res.playerId}"]`);
  if (row) { row.classList.add(res.ok ? 'flash-ok' : 'flash-bad'); }
  clearTimeout(handleResult._t);
  handleResult._t = setTimeout(() => v.classList.add('hidden'), 4200);
}

// Timer loop (smooth, synced to server clock)
const CIRC = 2 * Math.PI * 52;
function timerLoop() {
  const r = S.room;
  const tEl = $('#timer');
  if (S.screen === 'game' && r && r.turn && r.status === 'playing') {
    const left = Math.max(0, r.turn.deadline - now());
    const frac = Math.max(0, Math.min(1, left / r.turn.duration));
    const paused = r.turn.validating || r.turn.locked;
    $('#timerFill').style.strokeDashoffset = String(CIRC * (1 - frac));
    const secs = Math.ceil(left / 1000);
    $('#timerNum').textContent = secs;
    tEl.className = 'timer ' + (paused ? 'idle' : secs <= 3 ? 'danger' : secs <= 6 ? 'warn' : '');
    if (!paused && secs <= 5 && secs > 0 && S.prev.lastTick !== secs) {
      S.prev.lastTick = secs;
      if (r.turn.playerId === S.me.userId || S.role === 'spectator') Sound.tick(secs <= 3);
      else if (secs <= 3) Sound.tick(false);
    }
  } else if (S.screen === 'game') {
    $('#timerFill').style.strokeDashoffset = '0';
    $('#timerNum').textContent = '--';
    tEl.className = 'timer idle';
  }
  requestAnimationFrame(timerLoop);
}
requestAnimationFrame(timerLoop);

function floatReact(emoji, from) {
  const el = document.createElement('div');
  el.className = 'floater';
  el.style.left = (15 + Math.random() * 70) + '%';
  el.innerHTML = `${esc(emoji)}<small>${esc(from)}</small>`;
  $('#floaters').appendChild(el);
  Sound.pop();
  setTimeout(() => el.remove(), 2300);
}

// ---------- results ----------
function renderResults(r, first) {
  const winner = r.players.find((p) => p.id === r.winnerId);
  const me = r.players.find((p) => p.id === S.me.userId);
  const solo = r.players.length === 1;
  if (solo) {
    const p0 = r.players[0];
    if (r.solo) {
      const best = Math.max(p0.score, ...(S.soloBoard || []).filter((x) => x.id === S.me.userId).map((x) => x.score));
      $('#resEyebrow').textContent = r.carriedFrom ? `Solo run · carried on from the daily` : 'Solo run';
      $('#resTitle').textContent = `${p0.score} pts`;
      $('#resSub').innerHTML = `${p0.correct} links in total.${r.carriedFrom ? ` Your daily score (${r.carriedFrom.score}) is saved on today's board.` : ''} <span class="solo-best">${p0.score >= best ? 'New personal best!' : `Your best: ${best}`}</span>`;
    } else {
      $('#resEyebrow').textContent = r.daily ? `Daily challenge · ${r.daily.date}` : 'Full time';
      $('#resTitle').textContent = `${p0.score} pts`;
      $('#resSub').textContent = `${p0.correct} links before your lives ran out.${r.daily ? ' Your score is on the daily board. Keep playing to chase a solo high score.' : ''}`;
    }
  } else {
    $('#resEyebrow').textContent = 'Full time';
    $('#resTitle').textContent = winner ? (winner.id === S.me.userId ? 'You win!' : `${winner.name} wins`) : 'Full time';
    $('#resSub').textContent = r.settings.mode === 'endless'
      ? `The chain died after ${linkCount(r.chain)} links. Highest score takes it.`
      : `Last one standing after ${linkCount(r.chain)} links.`;
  }
  const ranked = [...r.players].sort((a, b) => (a.place || 99) - (b.place || 99));
  $('#resTable').innerHTML = ranked.map((p) => `<li class="${p.id === S.me.userId ? 'me' : ''}">${avatarHTML(p.avatar, p.name)}<span>${esc(p.name)} <span class="muted">· ${p.correct} correct</span></span><span class="val">${p.score}</span></li>`).join('');
  const swaps = r.chain.filter((c) => c.swap).length;
  $('#resLen').textContent = `· ${linkCount(r.chain)} links${swaps ? ` · ${swaps} swap${swaps === 1 ? '' : 's'}` : ''}`;
  $('#resChain').innerHTML = r.chain.map((c, i) => `${c.swap ? '<span class="swap-mark" title="Dead end: chain swapped">⟳</span>' : i ? '<span class="link"></span>' : ''}<span class="chip ${c.type} ${c.swap ? 'swapped' : ''}" title="${c.swap ? esc(c.reason || 'New chain') : c.byName ? esc(c.byName) : 'Start'}">${esc(c.name)}</span>`).join('');
  const isHost = r.hostId === S.me.userId;
  $('#rematchBtn').classList.toggle('hidden', !isHost || !!r.daily);
  $('#rematchBtn').textContent = 'Rematch';
  if (!isHost && !r.daily) $('#resSub').textContent += ' Waiting for the host to start a rematch…';
  const single = !!(r.daily || r.solo);
  if (single) {
    $('#rematchBtn').classList.remove('hidden');
    $('#rematchBtn').textContent = r.solo ? 'New solo run' : 'Try again';
    $('#rematchBtn').classList.toggle('btn-primary', !me);
  }
  // Carry on with the same score, 3 fresh lives and a new famous club.
  const canKeep = !!(r.daily && !r.solo && me);
  $('#keepBtn').classList.toggle('hidden', !canKeep);
  $('#rematchBtn').classList.toggle('btn-primary', !canKeep);
  if (first) {
    if ((winner && winner.id === S.me.userId) || (solo && me)) { Sound.win(); confetti(); } else Sound.whistle();
  }
}
$('#rematchBtn').addEventListener('click', () => {
  if (S.room && S.room.solo) { send({ t: 'leave' }); setTimeout(() => send({ t: 'solo' }), 150); }
  else if (S.room && S.room.daily) { send({ t: 'leave' }); setTimeout(() => send({ t: 'daily' }), 150); }
  else send({ t: 'rematch' });
});
$('#keepBtn').addEventListener('click', () => send({ t: 'keepPlaying' }));
$('#resHome').addEventListener('click', () => send({ t: 'leave' }));

function confetti() {
  const colors = ['#22e07f', '#c6ff3d', '#ffc94a', '#fff', '#5cc8ff'];
  for (let i = 0; i < 90; i++) {
    const c = document.createElement('div');
    c.className = 'confetti';
    c.style.left = Math.random() * 100 + 'vw';
    c.style.background = colors[i % colors.length];
    c.style.animationDuration = 2 + Math.random() * 2.5 + 's';
    c.style.animationDelay = Math.random() * 0.6 + 's';
    c.style.transform = `rotate(${Math.random() * 360}deg)`;
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 5500);
  }
}

// ---------- misc ----------
function renderSoundBtn() { $('#soundBtn').textContent = S.sound ? '🔊' : '🔇'; }
$('#soundBtn').addEventListener('click', () => { S.sound = !S.sound; store.set('sound', S.sound); renderSoundBtn(); if (S.sound) Sound.pop(); });
renderSoundBtn();
renderMe();
connect();
})();
