// Home page: show how many games are on, and the Discord link if one is set.
(() => {
  'use strict';
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

  function refresh() {
    fetch('/api/hub', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (!d) return;
        for (const key of ['chain', 'auction']) {
          const el = document.querySelector(`[data-live="${key}"]`);
          const n = d[key] && d[key].rooms;
          if (!el) continue;
          if (n > 0) {
            el.textContent = n === 1 ? (window.I18n ? I18n.t('1 game on') : '1 game on') : (window.I18n ? I18n.t(`${n} games on`) : `${n} games on`);
            el.hidden = false;
          } else el.hidden = true;
        }
        // A Discord invite set on the server (DISCORD_URL) wins over the built-in one.
        if (d.discord) document.querySelectorAll('[data-discord-card]').forEach((a) => { a.href = d.discord; });
      })
      .catch(() => {});
  }

  refresh();
  setInterval(() => { if (!document.hidden) refresh(); }, 20000);
})();
