/**
 * Tabelle "Alle Fahrten" (Cup, Seite Ergebnisse): sortieren per Klick auf den Spaltenkopf und filtern nach Boot, Datum,
 * Richtung und Status. Reine Logik ohne HTML, damit sie im Test (node) laeuft.
 * Eine Zeile ist { e, a }: e = Boot-Eintrag der Cup-Rangliste, a = eine Fahrt daraus (e.attempts).
 * Leere Werte (z. B. keine Zielzeit) stehen beim Sortieren immer am Schluss, egal in welche Richtung.
 */
(() => {
  'use strict';
  const boatKey = (e) => `${e.sailNo || ''} ${e.name || ''}`.trim().toLowerCase();
  // Sortierwert je Spalte; Datum und Start sortieren beide nach der Startzeit
  const VALUE = {
    boot: (r) => boatKey(r.e),
    nr: (r) => r.a.nr,
    datum: (r) => r.a.startTs,
    start: (r) => r.a.startTs,
    ziel: (r) => r.a.finishTs,
    richtung: (r) => r.a.direction,
    gesegelt: (r) => r.a.elapsedSec,
    berechnet: (r) => r.a.correctedSec,
    status: (r) => `${r.a.best ? 0 : 1}${r.a.state}`   // Bestzeit zuerst, dann nach Status
  };
  const DEFAULT = { sort: 'boot', dir: 1, f: { boat: '', day: '', direction: '', state: '' } };

  const cmp = (x, y) => (typeof x === 'string' || typeof y === 'string' ? String(x).localeCompare(String(y), 'de', { numeric: true }) : x - y);

  /** Alle Fahrten als Zeilen, gefiltert. dayOf(ts) liefert den Tag als Text (Schweizer Zeit), wie er in der Tabelle steht. */
  function rows(entries, f = DEFAULT.f, dayOf = (ts) => new Date(ts).toISOString().slice(0, 10)) {
    const out = [];
    for (const e of entries || []) {
      if (f.boat && e.trackerId !== f.boat) continue;
      for (const a of e.attempts || []) {
        if (f.day && dayOf(a.startTs) !== f.day) continue;
        if (f.direction && a.direction !== f.direction) continue;
        if (f.state && !(f.state === 'best' ? a.best : a.state === f.state)) continue;
        out.push({ e, a });
      }
    }
    return out;
  }

  /** Sortiert die Zeilen nach Spalte key (dir 1 = aufsteigend, -1 = absteigend); bei Gleichstand Boot und Fahrt-Nr. */
  function sort(list, key = 'boot', dir = 1) {
    const val = VALUE[key] || VALUE.boot;
    return [...list].sort((p, q) => {
      const x = val(p), y = val(q);
      const nx = x == null || x === '', ny = y == null || y === '';
      if (nx !== ny) return nx ? 1 : -1;
      return (nx ? 0 : dir * cmp(x, y)) || cmp(VALUE.boot(p), VALUE.boot(q)) || p.a.nr - q.a.nr;
    });
  }

  /** Klick auf einen Spaltenkopf: gleiche Spalte dreht die Richtung, neue Spalte beginnt aufsteigend (Zeiten: schnellste zuerst). */
  const toggle = (view, key) => ({ ...view, sort: key, dir: view.sort === key ? -view.dir : 1 });

  /** Werte fuer die Filter-Auswahlen: Boote, Tage (neueste zuerst), Richtungen und Status, die es in den Fahrten gibt. */
  function options(entries, dayOf) {
    const all = rows(entries, DEFAULT.f, dayOf);
    const uniq = (arr) => [...new Set(arr.filter(Boolean))];
    return {
      boats: (entries || []).filter((e) => (e.attempts || []).length).sort((p, q) => cmp(boatKey(p), boatKey(q))),
      days: uniq([...all].sort((p, q) => q.a.startTs - p.a.startTs).map((r) => dayOf(r.a.startTs))),
      directions: uniq(all.map((r) => r.a.direction)),
      states: uniq(all.map((r) => r.a.state))
    };
  }

  window.RunTable = { DEFAULT, rows, sort, toggle, options, VALUE };
})();
