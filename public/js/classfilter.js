/**
 * Durchsuchbare Klassen-Auswahl (Tracker-Seite und Wettfahrtleitung).
 * Warum: Mit vollstaendigen Yardstick-Listen (DSV komplett, Schweiz, ÖSV) gibt es Tausende Klassen - eine Klappliste ohne Suche ist dann
 * vor allem auf dem Handy nicht bedienbar. Ein Suchfeld filtert die Optionen der Auswahl; die gewaehlte Klasse bleibt immer drin,
 * damit beim Tippen nichts unbemerkt umspringt.
 * Suche: Gross/Klein, Leerzeichen, Bindestriche und Schraegstriche egal ("ilca7" findet "Laser Standard ILCA 7"); mehrere Woerter
 * muessen alle vorkommen ("laser 7" findet "Laser Standard ILCA 7").
 */
(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s\-/_.]+/g, '');
  const MAX = 200;   // mehr Treffer zeigt die Liste nicht an (sonst wieder unbedienbar); der Hinweis sagt, dass man genauer suchen soll

  function matches(name, query) {
    const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean).map(norm);
    const n = norm(name);
    return words.every((w) => n.includes(w));
  }

  /** Klasse passt, wenn ihr Name oder einer ihrer Alias-Namen (zusammengelegte Klassen, z. B. "J/70" in "J 70 OD") passt. */
  const matchesClass = (c, query) => [c.name, ...(c.aliases || [])].some((n) => matches(n, query));

  /**
   * Fuellt select mit den Klassen, die zu query passen. label(c) liefert den Anzeigetext. Gibt { shown, total, truncated } zurueck.
   * placeholder: erster leerer Eintrag ("Klasse waehlen ...").
   */
  function fill(select, classes, { query = '', selectedId = select.value, label = (c) => c.name, placeholder = 'Klasse wählen …' } = {}) {
    const hits = classes.filter((c) => matchesClass(c, query));
    const shownList = hits.slice(0, MAX);
    const sel = classes.find((c) => c.id === selectedId);
    if (sel && !shownList.includes(sel)) shownList.unshift(sel);
    select.innerHTML = `<option value="">${esc(placeholder)}</option>` + shownList.map((c) => `<option value="${esc(c.id)}">${esc(label(c))}</option>`).join('');
    select.value = sel ? sel.id : '';
    return { shown: Math.min(hits.length, MAX), total: hits.length, truncated: hits.length > MAX };
  }

  /** Text unter dem Suchfeld: "12 Treffer" bzw. "über 200 Treffer - genauer suchen". */
  function hint(r, query) {
    if (!query) return r.truncated ? `${r.total} Klassen - Namen eintippen zum Suchen` : '';
    if (!r.total) return 'Keine Klasse gefunden - anders schreiben oder bei der Wettfahrtleitung melden';
    return r.truncated ? `${r.total} Treffer - genauer suchen` : `${r.total} Treffer`;
  }

  window.ClassFilter = { fill, hint, matches, matchesClass };
})();
