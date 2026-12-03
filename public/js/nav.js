/**
 * Gemeinsame Navigation: gleiche Knoepfe auf allen Seiten, die aktuelle Seite ist markiert (aria-current) und nicht klickbar.
 * Das gewaehlte Event wird an die Links angehaengt (?event=<id>), damit man nach der Wahl in diesem Event bleibt.
 * Einbinden: <nav id="mainnav"></nav> und <script src="/js/nav.js"></script>; optional data-extra="admin" fuer Verwaltungs-Links.
 */
(() => {
  'use strict';
  const el = document.getElementById('mainnav');
  if (!el) return;
  const KEY = 'regatta-tracker:event';
  const ITEMS = [
    { href: '/start.html', label: 'Start', noEvent: true },
    { href: '/index.html', label: 'Karte' },
    { href: '/live.html', label: 'Rangliste' },
    { href: '/results.html', label: 'Ergebnisse' },
    { href: '/kurse.html', label: 'Kurse', noEvent: true },
    { href: '/regatta.html', label: 'Wettfahrtleitung' },
    { href: '/admin.html', label: 'Admin', noEvent: true }
  ];
  const here = location.pathname === '/' ? '/start.html' : location.pathname;
  const eventId = () => {
    const u = new URLSearchParams(location.search).get('event');
    if (u != null) return u;
    try { return localStorage.getItem(KEY) || ''; } catch { return ''; }
  };
  const href = (it) => (it.noEvent || !eventId() ? it.href : `${it.href}?event=${encodeURIComponent(eventId())}`);
  const render = () => {
    el.innerHTML = ITEMS.map((it) => (it.href === here
      ? `<span class="nav-btn current" aria-current="page">${it.label}</span>`
      : `<a class="nav-btn" href="${href(it)}">${it.label}</a>`)).join('');
  };
  render();
  // Die Event-Wahl kann sich nach dem Laden aendern (Auswahlfeld): Link beim Antippen frisch setzen (ohne die Leiste neu zu bauen)
  const refresh = (e) => {
    const a = e.target.closest && e.target.closest('a.nav-btn');
    if (!a) return;
    const it = ITEMS.find((x) => x.href === new URL(a.getAttribute('href'), location.origin).pathname);
    if (it) a.setAttribute('href', href(it));
  };
  el.addEventListener('pointerdown', refresh);
  el.addEventListener('click', refresh, true);
})();
