/**
 * Ergebnisliste nach Kategorie (Bootsklasse) aufteilen (Seite Ergebnisse).
 * Warum: An Regatten mit mehreren Klassen will man neben der Gesamtwertung auch "wer hat bei den Lasern gewonnen" sehen.
 * Die Ranglisten vom Server sind schon nach Rang sortiert; hier wird nur aufgeteilt und je Klasse neu durchnummeriert
 * (Rang in der Klasse = Reihenfolge der Boote mit Rang; Boote ohne Rang, z. B. DNF, bleiben ohne Klassenrang am Ende).
 * Modus: '' = Gesamt, '*' = nach Klasse getrennt (eine Tabelle je Klasse), sonst Name einer Klasse = nur diese Klasse.
 */
(() => {
  'use strict';
  const ALL = '';
  const SPLIT = '*';
  const clsOf = (e) => String(e.className || '').trim() || 'ohne Klasse';

  /** Klassennamen aller Einträge, alphabetisch und ohne Doppelte. */
  function classNames(entries) {
    return [...new Set((entries || []).map(clsOf))].sort((a, b) => a.localeCompare(b, 'de'));
  }

  /** Einträge einer Klasse mit Klassenrang: [{ e, rank, overall }]. rank = Rang in dieser Liste, overall = Rang gesamt. */
  function rerank(entries, rankKey) {
    let n = 0;
    return entries.map((e) => ({ e, rank: e[rankKey] != null ? ++n : null, overall: e[rankKey] ?? null }));
  }

  /**
   * Teilt entries (nach rankKey sortiert) je nach mode auf: [{ title, rows: [{ e, rank, overall }] }].
   * title ist null bei der Gesamtwertung. Ein unbekannter Klassenname gibt eine leere Liste mit diesem Titel.
   */
  function split(entries, mode, rankKey = 'rank') {
    const list = entries || [];
    if (!mode) return [{ title: null, rows: list.map((e) => ({ e, rank: e[rankKey] ?? null, overall: e[rankKey] ?? null })) }];
    const names = mode === SPLIT ? classNames(list) : [mode];
    return names.map((name) => ({ title: name, rows: rerank(list.filter((e) => clsOf(e) === name), rankKey) }));
  }

  window.ResultGroup = { ALL, SPLIT, classNames, split, clsOf };
})();
