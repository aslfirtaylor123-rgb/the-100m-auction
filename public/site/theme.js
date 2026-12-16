// Club colours for the whole site (home page and both games). A plain script loaded in
// <head> so the saved colours are applied before the page paints. One choice, saved in
// this browser, carries across every page. Exposes window.Theme.
(function () {
  // base tints the backgrounds, accent is buttons and highlights.
  var THEMES = [
    { id: 'classic', name: 'Classic', group: 'Classic', base: '#0b1736', accent: '#22c55e' },
    // Premier League
    { id: 'ARS', name: 'Arsenal', group: 'England', base: '#ef0107', accent: '#ffffff' },
    { id: 'AVL', name: 'Aston Villa', group: 'England', base: '#670e36', accent: '#95bfe5' },
    { id: 'BOU', name: 'Bournemouth', group: 'England', base: '#1a1a1a', accent: '#da291c' },
    { id: 'BRE', name: 'Brentford', group: 'England', base: '#e30613', accent: '#ffffff' },
    { id: 'BHA', name: 'Brighton', group: 'England', base: '#0057b8', accent: '#ffffff' },
    { id: 'CHE', name: 'Chelsea', group: 'England', base: '#034694', accent: '#dba111' },
    { id: 'COV', name: 'Coventry City', group: 'England', base: '#1f6f8b', accent: '#59cbe8' },
    { id: 'CRY', name: 'Crystal Palace', group: 'England', base: '#1b458f', accent: '#c4122e' },
    { id: 'EVE', name: 'Everton', group: 'England', base: '#003399', accent: '#ffffff' },
    { id: 'FUL', name: 'Fulham', group: 'England', base: '#1a1a1a', accent: '#ffffff' },
    { id: 'HUL', name: 'Hull City', group: 'England', base: '#1a1a1a', accent: '#f5a12d' },
    { id: 'IPS', name: 'Ipswich Town', group: 'England', base: '#3a64a3', accent: '#ffffff' },
    { id: 'LEE', name: 'Leeds United', group: 'England', base: '#1d428a', accent: '#ffcd00' },
    { id: 'LIV', name: 'Liverpool', group: 'England', base: '#c8102e', accent: '#f6eb61' },
    { id: 'MCI', name: 'Man City', group: 'England', base: '#1c2c5b', accent: '#6cabdd' },
    { id: 'MUN', name: 'Man Utd', group: 'England', base: '#da291c', accent: '#fbe122' },
    { id: 'NEW', name: 'Newcastle', group: 'England', base: '#241f20', accent: '#ffffff' },
    { id: 'NFO', name: "Nott'm Forest", group: 'England', base: '#dd0000', accent: '#ffffff' },
    { id: 'SUN', name: 'Sunderland', group: 'England', base: '#eb172b', accent: '#ffffff' },
    { id: 'TOT', name: 'Spurs', group: 'England', base: '#132257', accent: '#ffffff' },
    { id: 'WHU', name: 'West Ham', group: 'England', base: '#7a263a', accent: '#1bb1e7' },
    { id: 'WOL', name: 'Wolves', group: 'England', base: '#231f20', accent: '#fdb913' },
    // Europe and Scotland
    { id: 'RMA', name: 'Real Madrid', group: 'Europe', base: '#00529f', accent: '#febe10' },
    { id: 'BAR', name: 'Barcelona', group: 'Europe', base: '#a50044', accent: '#edbb00' },
    { id: 'ATM', name: 'Atlético Madrid', group: 'Europe', base: '#cb3524', accent: '#ffffff' },
    { id: 'BAY', name: 'Bayern Munich', group: 'Europe', base: '#dc052d', accent: '#ffffff' },
    { id: 'BVB', name: 'Dortmund', group: 'Europe', base: '#1a1a1a', accent: '#fde100' },
    { id: 'PSG', name: 'Paris Saint-Germain', group: 'Europe', base: '#004170', accent: '#da291c' },
    { id: 'JUV', name: 'Juventus', group: 'Europe', base: '#1a1a1a', accent: '#ffffff' },
    { id: 'MIL', name: 'AC Milan', group: 'Europe', base: '#fb090b', accent: '#ffffff' },
    { id: 'INT', name: 'Inter', group: 'Europe', base: '#0068a8', accent: '#ffffff' },
    { id: 'NAP', name: 'Napoli', group: 'Europe', base: '#12a0d7', accent: '#ffffff' },
    { id: 'AJA', name: 'Ajax', group: 'Europe', base: '#d2122e', accent: '#ffffff' },
    { id: 'BEN', name: 'Benfica', group: 'Europe', base: '#e83030', accent: '#ffffff' },
    { id: 'POR', name: 'Porto', group: 'Europe', base: '#00428c', accent: '#ffffff' },
    { id: 'CEL', name: 'Celtic', group: 'Europe', base: '#018749', accent: '#ffffff' },
    { id: 'RAN', name: 'Rangers', group: 'Europe', base: '#1b458f', accent: '#ffffff' },
  ];
  var KEY = 'fgh.theme';
  var OLD_KEY = 'auction.theme'; // the auction's own setting from before the hub

  function hex(h) {
    h = h.replace('#', '');
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
  }
  function toHex(c) {
    return '#' + c.map(function (v) { return Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0'); }).join('');
  }
  function mix(a, b, t) {
    var x = hex(a), y = hex(b);
    return toHex([0, 1, 2].map(function (i) { return x[i] + (y[i] - x[i]) * t; }));
  }
  function lum(h) {
    var c = hex(h).map(function (v) {
      v /= 255;
      return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function contrast(a, b) {
    var x = lum(a), y = lum(b);
    return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
  }
  // Lighten a colour until it reads on the background.
  function readable(c, bg, min) {
    for (var i = 0; i < 10 && contrast(c, bg) < min; i++) c = mix(c, '#ffffff', 0.18);
    return c;
  }
  function onColour(accent, base) {
    var on = lum(accent) > 0.3 ? mix(base, '#000000', 0.82) : '#ffffff';
    if (contrast(on, accent) < 4.5) on = lum(accent) > 0.3 ? '#000000' : '#ffffff';
    return on;
  }
  function rgb(h) { return hex(h).join(', '); }

  // Shared values every page uses (the settings panel, the footer).
  function core(t) {
    var bg = mix(t.base, '#000000', 0.8);
    var accent = readable(t.accent, mix(t.base, '#000000', 0.73), 3.2);
    return {
      '--site-bg': mix(t.base, '#000000', 0.86),
      '--site-panel': bg,
      '--site-accent': accent,
      '--site-on-accent': onColour(accent, t.base),
      '--site-muted': mix('#ffffff', t.base, 0.3),
    };
  }

  // Each page names its look on <html data-site="home|chain|auction">.
  var PAGES = {
    auction: function (t) {
      var bg800 = mix(t.base, '#000000', 0.73);
      var accent = readable(t.accent, bg800, 3.2);
      return {
        '--navy-950': mix(t.base, '#000000', 0.86), '--navy-900': mix(t.base, '#000000', 0.8),
        '--navy-800': bg800, '--navy-700': mix(t.base, '#000000', 0.62), '--navy-600': mix(t.base, '#000000', 0.5),
        '--muted': mix('#ffffff', t.base, 0.3),
        '--green': accent,
        '--green-press': mix(accent, '#000000', 0.18),
        '--green-hover': mix(accent, '#ffffff', 0.15),
        '--green-soft': mix(accent, '#ffffff', 0.45),
        '--green-rgb': rgb(accent),
        '--on-green': onColour(accent, t.base),
      };
    },
    chain: function (t) {
      var bg = mix(t.base, '#000000', 0.9);
      var card2 = mix(t.base, '#000000', 0.78);
      var accent = readable(t.accent, bg, 5);
      // Players need a second colour that still stands apart from clubs.
      var second = readable(mix(t.base, '#ffffff', 0.25), bg, 4.5);
      if (contrast(second, accent) < 1.4) second = readable('#c6ff3d', bg, 4.5);
      return {
        '--bg': bg,
        '--bg-rgb': rgb(bg),
        '--bg-2': mix(t.base, '#000000', 0.85),
        '--card': 'rgba(' + rgb(card2) + ', 0.82)',
        '--card-2': card2,
        '--line': 'rgba(' + rgb(accent) + ', 0.1)',
        '--line-2': 'rgba(' + rgb(accent) + ', 0.2)',
        '--muted': readable(mix('#ffffff', t.base, 0.4), bg, 4.5),
        '--green': accent,
        '--green-2': mix(accent, '#000000', 0.2),
        '--green-rgb': rgb(accent),
        '--on-green': onColour(accent, t.base),
        '--club': accent,
        '--player': second,
        '--lime': second,
        '--lime-rgb': rgb(second),
      };
    },
    home: function (t) {
      var accent = readable(t.accent, mix(t.base, '#000000', 0.73), 3.2);
      var on = onColour(accent, t.base);
      return {
        '--bg': mix(t.base, '#000000', 0.88),
        '--navy': mix(t.base, '#000000', 0.8),
        '--navy-2': mix(t.base, '#000000', 0.74),
        '--muted': mix('#ffffff', t.base, 0.3),
        '--green': accent, '--on-green': on,
        '--chain': accent, '--on-chain': on,
        '--glow-rgb': rgb(accent),
      };
    },
  };

  function byId(id) {
    for (var i = 0; i < THEMES.length; i++) if (THEMES[i].id === id) return THEMES[i];
    return THEMES[0];
  }
  function saved() {
    try { return localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY) || 'classic'; } catch (e) { return 'classic'; }
  }
  var current = byId(saved());
  var applied = [];

  function page() { return document.documentElement.getAttribute('data-site') || 'home'; }

  function varsFor(t) {
    var out = core(t);
    // Classic keeps each game's own original look.
    if (t.id !== 'classic') {
      var extra = (PAGES[page()] || PAGES.home)(t);
      for (var k in extra) out[k] = extra[k];
    }
    return out;
  }

  function apply(id, save) {
    current = byId(id);
    var vars = varsFor(current);
    var root = document.documentElement;
    for (var i = 0; i < applied.length; i++) root.style.removeProperty(applied[i]);
    applied = [];
    for (var k in vars) { root.style.setProperty(k, vars[k]); applied.push(k); }
    root.dataset.theme = current.id;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta && current.id !== 'classic') meta.setAttribute('content', vars['--site-panel']);
    if (save) {
      try { localStorage.setItem(KEY, current.id); } catch (e) { /* private mode: applies for now */ }
    }
    document.dispatchEvent(new CustomEvent('themechange', { detail: current }));
    return current;
  }

  // Another tab changed it: follow along.
  window.addEventListener('storage', function (e) { if (e.key === KEY && e.newValue) apply(e.newValue, false); });

  apply(current.id, false);
  window.Theme = {
    list: THEMES,
    current: function () { return current; },
    apply: function (id) { return apply(id, true); },
    // The auction draws its team image with these.
    vars: function () { return Object.assign({}, PAGES.auction(current.id === 'classic' ? { base: '#0b1736', accent: '#22c55e' } : current)); },
  };
})();
