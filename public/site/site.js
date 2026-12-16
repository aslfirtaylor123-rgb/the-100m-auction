// Shared bits for every page of Football Game Hub: the settings panel (club colours and
// language), the Discord and TikTok buttons, and the site footer.
// Needs theme.js and i18n.js loaded first (in <head>).
(function () {
  'use strict';
  // /site/config.js (from the server) can override the Discord invite and sets the
  // Support page (Ko-fi or Buy Me a Coffee). No Support page: no Support buttons.
  var CFG = window.FGH_CONFIG || {};
  var LINKS = {
    discord: CFG.discord || 'https://discord.gg/jbHptvEWmZ',
    tiktok: 'https://www.tiktok.com/@footballgamehub',
    support: CFG.support || '',
  };
  var t = function (s) { return window.I18n ? window.I18n.t(s) : s; };

  var ICONS = {
    discord: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/></svg>',
    tiktok: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="4" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M10 9.2v5.6l4.8-2.8z" fill="currentColor"/></svg>',
    heart: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 20s-7-4.4-9.2-8.6C1.3 8.5 2.9 5 6.3 5c2 0 3.2 1.1 3.9 2.2l1.8 2 1.8-2C14.5 6.1 15.7 5 17.7 5c3.4 0 5 3.5 3.5 6.4C19 15.6 12 20 12 20z" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/></svg>',
    gear: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><circle cx="12" cy="12" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 2.8v2.4M12 18.8v2.4M2.8 12h2.4M18.8 12h2.4M5.5 5.5l1.7 1.7M16.8 16.8l1.7 1.7M5.5 18.5l1.7-1.7M16.8 7.2l1.7-1.7" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  };

  function el(html) {
    var d = document.createElement('div');
    d.innerHTML = html.trim();
    return d.firstChild;
  }
  function escText(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; });
  }

  // ---------- settings panel ----------
  var dlg = null;
  function build() {
    var themes = window.Theme ? window.Theme.list : [];
    var groups = [];
    themes.forEach(function (th) {
      var g = groups.filter(function (x) { return x.name === th.group; })[0];
      if (!g) groups.push((g = { name: th.group, items: [] }));
      g.items.push(th);
    });
    var html =
      '<dialog class="fgh-dlg" aria-labelledby="fgh-dlg-title">' +
      '<div class="fgh-dlg-head"><h2 id="fgh-dlg-title">Settings</h2>' +
      '<button type="button" class="fgh-btn" data-fgh-close>Done</button></div>' +
      '<div class="fgh-tabs" role="tablist">' +
      '<button type="button" role="tab" class="fgh-tab" data-fgh-tab="colours" aria-selected="true">Club colours</button>' +
      '<button type="button" role="tab" class="fgh-tab" data-fgh-tab="language" aria-selected="false">Language</button>' +
      '</div>' +
      '<section class="fgh-pane" data-fgh-pane="colours">' +
      '<p class="fgh-note">Pick your club. It changes the colours on every page, on this phone or computer only.</p>' +
      groups.map(function (g) {
        return '<h3 class="fgh-group">' + escText(g.name === 'Classic' ? 'Standard' : g.name === 'England' ? 'Premier League' : 'Europe and Scotland') + '</h3>' +
          '<div class="fgh-grid">' + g.items.map(function (th) {
            return '<button type="button" class="fgh-opt" data-fgh-theme="' + th.id + '" aria-pressed="false">' +
              '<span class="fgh-sw" aria-hidden="true" data-base="' + th.base + '" data-accent="' + th.accent + '"></span>' +
              '<span translate="no">' + escText(th.name) + '</span></button>';
          }).join('') + '</div>';
      }).join('') +
      '</section>' +
      '<section class="fgh-pane" data-fgh-pane="language" hidden>' +
      '<p class="fgh-note">The page reloads in your language. If you are in a game, you will rejoin it.</p>' +
      '<div class="fgh-grid fgh-langs">' + (window.I18n ? window.I18n.list : []).map(function (l) {
        return '<button type="button" class="fgh-opt" data-fgh-lang="' + l.code + '" lang="' + l.code + '" aria-pressed="false"><span translate="no">' + escText(l.name) + '</span></button>';
      }).join('') + '</div>' +
      '</section>' +
      '</dialog>';
    dlg = el(html);
    // Swatch colours go in through the style API (pages block inline style attributes).
    dlg.querySelectorAll('.fgh-sw').forEach(function (sw) {
      sw.style.background = 'linear-gradient(135deg,' + sw.getAttribute('data-base') + ' 50%,' + sw.getAttribute('data-accent') + ' 50%)';
    });
    document.body.appendChild(dlg);
    dlg.addEventListener('click', function (e) {
      if (e.target === dlg || e.target.closest('[data-fgh-close]')) return dlg.close();
      var tab = e.target.closest('[data-fgh-tab]');
      if (tab) return show(tab.getAttribute('data-fgh-tab'));
      var th = e.target.closest('[data-fgh-theme]');
      if (th && window.Theme) { window.Theme.apply(th.getAttribute('data-fgh-theme')); mark(); return; }
      var lg = e.target.closest('[data-fgh-lang]');
      if (lg && window.I18n) window.I18n.set(lg.getAttribute('data-fgh-lang'));
    });
  }
  function mark() {
    var cur = window.Theme ? window.Theme.current().id : '';
    var lang = window.I18n ? window.I18n.current() : 'en';
    dlg.querySelectorAll('[data-fgh-theme]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-fgh-theme') === cur)); });
    dlg.querySelectorAll('[data-fgh-lang]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-fgh-lang') === lang)); });
  }
  function show(tab) {
    dlg.querySelectorAll('[data-fgh-tab]').forEach(function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-fgh-tab') === tab)); });
    dlg.querySelectorAll('[data-fgh-pane]').forEach(function (p) { p.hidden = p.getAttribute('data-fgh-pane') !== tab; });
  }
  function open(tab) {
    if (!dlg) build();
    mark();
    show(tab === 'language' ? 'language' : 'colours');
    dlg.showModal();
    var sel = dlg.querySelector('[data-fgh-pane]:not([hidden]) [aria-pressed="true"]');
    if (sel) sel.focus();
  }

  // ---------- buttons and footer ----------
  function socialButtons(cls) {
    return '<a class="' + cls + ' fgh-discord" href="' + LINKS.discord + '" target="_blank" rel="noopener">' + ICONS.discord + '<span>Discord</span></a>' +
      '<a class="' + cls + ' fgh-tiktok" href="' + LINKS.tiktok + '" target="_blank" rel="noopener">' + ICONS.tiktok + '<span>TikTok</span></a>' +
      (LINKS.support ? '<a class="' + cls + ' fgh-support" href="' + LINKS.support + '" target="_blank" rel="noopener">' + ICONS.heart + '<span>Support us</span></a>' : '');
  }
  function footer() {
    var year = new Date().getFullYear();
    return '<div class="fgh-foot-inner">' +
      '<div class="fgh-foot-brand"><a href="/" class="fgh-foot-logo"><img src="/logo.svg" alt="" width="36" height="36"><span>Football Game Hub</span></a>' +
      '<p>Free football games for you and your mates.</p></div>' +
      '<nav class="fgh-foot-links" aria-label="Footer">' +
      '<a href="/chain/">Football Chain</a><a href="/auction/">The £100m Auction</a>' +
      '<a href="/#how">How to play</a><a href="/privacy">Privacy</a>' +
      '<button type="button" class="fgh-linkbtn" data-site-settings>Settings</button></nav>' +
      '<div class="fgh-foot-social">' + socialButtons('fgh-social') + '</div>' +
      '</div>' +
      '<p class="fgh-legal"><span translate="no">© ' + year + '</span> <span>Football Game Hub. A fan-made project, not affiliated with the Premier League, any club or any player.</span></p>';
  }

  function fill(root) {
    root = root || document;
    root.querySelectorAll('[data-site-footer]:not([data-filled])').forEach(function (f) { f.innerHTML = footer(); f.setAttribute('data-filled', ''); f.classList.add('fgh-foot'); });
    root.querySelectorAll('[data-site-social]:not([data-filled])').forEach(function (s) { s.innerHTML = socialButtons(s.getAttribute('data-site-social') || 'fgh-social'); s.setAttribute('data-filled', ''); });
    root.querySelectorAll('[data-site-settings-btn]:not([data-filled])').forEach(function (b) {
      b.innerHTML = ICONS.gear + '<span>' + escText(b.getAttribute('data-label') || 'Settings') + '</span>';
      b.setAttribute('data-site-settings', b.getAttribute('data-site-settings') || '');
      b.setAttribute('data-filled', '');
    });
    root.querySelectorAll('a[data-tiktok]').forEach(function (a) { a.href = LINKS.tiktok; a.hidden = false; });
    root.querySelectorAll('a[data-discord-card]').forEach(function (a) { a.href = LINKS.discord; });
    // Support links: point them at the page, or keep them hidden when there isn't one.
    root.querySelectorAll('[data-support]').forEach(function (el) {
      if (LINKS.support && el.tagName === 'A') el.href = LINKS.support;
      el.hidden = !LINKS.support;
    });
  }

  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-site-settings]');
    if (!b) return;
    e.preventDefault();
    open(b.getAttribute('data-site-settings') || 'colours');
  });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', function () { fill(); });
  else fill();

  window.Site = { open: open, links: LINKS, fill: fill, t: t };
})();
