/**
 * Event-Auswahl fuer Zuschauer (Live-Karte, Live-Rangliste, Ergebnisse). Ein Event buendelt Boote und Wettfahrten; gezeigt werden nur
 * die des gewaehlten Events. Ohne Events (alter Stand) ist alles sichtbar und die Auswahl bleibt verborgen.
 * Wahl: ?event=<id> in der Adresse, sonst die zuletzt gewaehlte (im Browser gemerkt), sonst das Event mit der neuesten Wettfahrt.
 * "" = ohne Event (Boote und Wettfahrten von vor den Events); nur angeboten, wenn es solche gibt.
 */
(() => {
  'use strict';
  const KEY = 'regatta-tracker:event';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let reg = null;
  let cur = '';
  let resolved = false;   // cur ist erst nach der ersten Aufloesung eine echte Wahl (sonst gewinnt das leere '' = ohne Event)

  const events = () => (reg && reg.events) || [];
  const has = () => events().length > 0;
  const boatEv = (id) => (reg && reg.boats && reg.boats[id] && reg.boats[id].eventId) || '';
  const hasUnassigned = () => !!reg && ((reg.races || []).some((r) => !r.eventId) || Object.values(reg.boats || {}).some((b) => !b.eventId));
  const valid = (id) => (id === '' ? hasUnassigned() : events().some((e) => e.id === id));

  /**
   * Vorwahl: die Gruppe mit der zuletzt gestarteten Wettfahrt - auch "ohne Event" (29.11.2026: ein frisch eroeffnetes Event ohne
   * Wettfahrten verdraengte sonst die laufenden/letzten Wettfahrten ohne Event, und Zuschauer sahen eine leere Karte).
   * Hat keine Gruppe eine gestartete Wettfahrt: das zuletzt eroeffnete Event.
   */
  function newest() {
    const score = (id) => Math.max(0, ...(reg.races || []).filter((r) => (r.eventId || '') === id).map((r) => r.startTs || 0));
    const list = events().slice().sort((a, b) => (score(b.id) - score(a.id)) || (b.createdAt - a.createdAt));
    const best = list.length ? list[0].id : '';
    return hasUnassigned() && score('') > score(best) ? '' : best;
  }

  function resolve() {
    if (!has()) { cur = ''; return; }
    const url = new URLSearchParams(location.search).get('event');
    let stored = null;
    try { stored = localStorage.getItem(KEY); } catch { /* egal */ }
    for (const c of [url, resolved ? cur : null, stored]) if (c != null && valid(c)) { cur = c; resolved = true; return; }
    cur = newest();
    resolved = true;
  }

  const api = {
    /** Regatta-Daten (/api/regatta) setzen; liefert true, wenn sich die Sicht (Event oder Zuordnung der Boote) geaendert hat. */
    setReg(r) {
      const before = api.signature();
      reg = r;
      resolve();
      return api.signature() !== before;
    },
    signature: () => (reg ? `${cur}|${Object.entries(reg.boats || {}).map(([k, b]) => `${k}:${b.eventId || ''}`).sort().join(',')}` : ''),
    current: () => cur,
    currentName: () => (events().find((e) => e.id === cur) || {}).name || '',
    hasEvents: has,
    raceVisible: (r) => !has() || (r.eventId || '') === cur,
    trackerVisible: (id) => !has() || boatEv(id) === cur,
    choose(id) {
      cur = id || '';
      try { localStorage.setItem(KEY, cur); } catch { /* egal */ }
      const u = new URL(location.href);
      if (u.searchParams.has('event')) { u.searchParams.set('event', cur); history.replaceState(null, '', u); }
    },
    /** Auswahlfeld fuellen (verborgen ohne Events); onChange(id) nach einer Wahl. wrap = Element, das ein-/ausgeblendet wird. */
    mount(select, onChange, wrap = select) {
      api.render(select, wrap);
      if (!select.dataset.bound) {
        select.dataset.bound = '1';
        select.addEventListener('change', () => { api.choose(select.value); onChange(select.value); });
      }
    },
    render(select, wrap = select) {
      wrap.style.display = has() ? '' : 'none';
      if (!has()) return;
      const opts = events().slice().sort((a, b) => b.createdAt - a.createdAt).map((e) => `<option value="${esc(e.id)}">${esc(e.name)}</option>`);
      if (hasUnassigned()) opts.push('<option value="">Ohne Event</option>');
      select.innerHTML = opts.join('');
      select.value = cur;
    }
  };
  window.EventPick = api;
})();
