// Language for the whole site. A plain script loaded in <head> right after theme.js.
// The pages are written in English; for other languages this swaps each piece of
// English the player can see (including messages from the server) for its
// translation, as it appears. Names of players, clubs and teams are left alone.
(function () {
  var LANGS = [
    { code: 'en', name: 'English' },
    { code: 'es', name: 'Español' },
    { code: 'fr', name: 'Français' },
    { code: 'de', name: 'Deutsch' },
    { code: 'it', name: 'Italiano' },
    { code: 'pt', name: 'Português' },
  ];
  var KEY = 'fgh.lang';
  var codes = LANGS.map(function (l) { return l.code; });

  function detect() {
    var list = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'en']);
    for (var i = 0; i < list.length; i++) {
      var c = String(list[i] || '').slice(0, 2).toLowerCase();
      if (codes.indexOf(c) >= 0) return c;
    }
    return 'en';
  }
  var lang = 'en';
  try { lang = localStorage.getItem(KEY) || detect(); } catch (e) { lang = detect(); }
  if (codes.indexOf(lang) < 0) lang = 'en';
  document.documentElement.lang = lang;

  // Load the dictionary before the page body is read, so there's no flash of English.
  if (lang !== 'en') document.write('<script src="/site/lang/' + lang + '.js"><\/script>');

  var exact = null;   // English -> translation
  var patterns = [];  // [RegExp, template with {1} {2}…]
  var done = new WeakMap(); // node -> text we last wrote, so our own edits aren't re-translated
  var ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
  var SKIP = { SCRIPT: 1, STYLE: 1, CODE: 1, SVG: 1 };

  function esc(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function setup() {
    var d = window.FGH_DICT;
    if (!d || exact) return !!exact;
    exact = Object.create(null);
    var keys = d.keys, vals = d.values;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i], v = vals[i];
      if (!v) continue;
      if (k.indexOf('{1}') >= 0) {
        var src = '^' + esc(k).replace(/\\\{(\d+)\\\}/g, '(.*?)') + '$';
        patterns.push([new RegExp(src), v]);
      } else exact[k] = v;
    }
    // Longer, more specific patterns first.
    patterns.sort(function (a, b) { return b[0].source.length - a[0].source.length; });
    return true;
  }

  // English sentence -> translation (or undefined). Pieces captured by a pattern are
  // translated too where they're known (a position name inside a sentence, say).
  function lookup(key, depth) {
    var hit = exact[key];
    if (hit !== undefined) return hit;
    for (var i = 0; i < patterns.length; i++) {
      var m = key.match(patterns[i][0]);
      if (!m) continue;
      return patterns[i][1].replace(/\{(\d+)\}/g, function (_, n) {
        var part = m[Number(n)] || '';
        var inner = depth < 2 ? lookup(part.trim(), depth + 1) : undefined;
        if (inner === undefined) return part;
        return part.match(/^\s*/)[0] + inner + part.match(/\s*$/)[0];
      });
    }
    return undefined;
  }

  function translate(text) {
    var key = text.replace(/\s+/g, ' ').trim();
    if (!key) return null;
    var hit = lookup(key, 0);
    if (hit === undefined) return null;
    // Keep the spaces around the text as they were.
    var lead = text.match(/^\s*/)[0], trail = text.match(/\s*$/)[0];
    return lead + hit + trail;
  }

  function doText(node) {
    var cur = node.data;
    if (done.get(node) === cur) return;
    var out = translate(cur);
    if (out !== null && out !== cur) { node.data = out; done.set(node, out); }
  }
  function doEl(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute(a)) continue;
      var v = el.getAttribute(a), mark = 'data-i18n-' + a;
      if (el.getAttribute(mark) === v) continue;
      var out = translate(v);
      if (out !== null) { el.setAttribute(a, out); el.setAttribute(mark, out); }
    }
  }
  function walk(root) {
    if (root.nodeType === 3) { if (!skipped(root.parentNode)) doText(root); return; }
    if (root.nodeType !== 1 || SKIP[root.nodeName.toUpperCase()] || root.closest && root.closest('[translate="no"]')) return;
    doEl(root);
    var w = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode: function (n) {
        if (n.nodeType === 1) return SKIP[n.nodeName.toUpperCase()] || n.getAttribute('translate') === 'no' ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    var n;
    while ((n = w.nextNode())) { if (n.nodeType === 3) doText(n); else doEl(n); }
  }
  function skipped(el) {
    if (!el || el.nodeType !== 1) return false;
    return !!SKIP[el.nodeName.toUpperCase()] || !!(el.closest && el.closest('[translate="no"]'));
  }

  function start() {
    if (lang === 'en' || !setup()) return;
    var t = translate(document.title);
    if (t) document.title = t;
    walk(document.body);
    new MutationObserver(function (list) {
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.type === 'characterData') { if (!skipped(m.target.parentNode)) doText(m.target); }
        else if (m.type === 'attributes') doEl(m.target);
        else for (var j = 0; j < m.addedNodes.length; j++) walk(m.addedNodes[j]);
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    // Pop-up messages (confirm boxes) in the games.
    var c = window.confirm;
    window.confirm = function (msg) { var x = translate(String(msg)); return c.call(window, x === null ? msg : x); };
    var al = window.alert;
    window.alert = function (msg) { var x = translate(String(msg)); return al.call(window, x === null ? msg : x); };
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();

  window.I18n = {
    list: LANGS,
    current: function () { return lang; },
    // Translate a bit of English from code (null when there's no translation).
    t: function (s) { return lang === 'en' || !setup() ? s : (translate(s) || s); },
    set: function (code) {
      if (codes.indexOf(code) < 0 || code === lang) return;
      try { localStorage.setItem(KEY, code); } catch (e) { /* private mode */ }
      location.reload();
    },
  };
})();
