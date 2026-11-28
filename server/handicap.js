'use strict';

/**
 * Wertungssysteme (Yardstick) je Wettfahrt - reine Funktionen, keine I/O.
 *
 * Berechnete Zeit = gesegelte Zeit x Faktor / Yardstickzahl. Ein fester Faktor aendert die Rangfolge NICHT (alle Zeiten werden mit derselben
 * Zahl multipliziert), nur die angezeigte berechnete Zeit. Was sich zwischen den Systemen wirklich unterscheidet, sind die Zahlenlisten.
 * Deshalb: ein System pro Wettfahrt (nicht mischen), Zahlen je Klasse und Liste getrennt gespeichert, KEIN stilles Zurueckfallen auf eine
 * andere Liste, wenn einer Klasse die Zahl fehlt (das wuerde die Wertung verfaelschen, ohne dass es jemand merkt).
 *
 * Herkunft der Angaben (geprueft am 28.11.2026 an den Primaerquellen):
 *  - DSV: DSV-Yardstickregeln 2026: "Berechnete Zeit = gesegelte Zeit x 100 : Yardstickzahl"; "Revierlisten haben Vorrang vor der DSV-Liste".
 *    Zahlenliste DSV 2026 in docs/yardstick/ (gegen das DSV-PDF "Yardstickzahlen" 2026 abgeglichen, alle 1985 Zahlen stimmen).
 *  - Oesterreich: Yardstickregulativ des OeSV 2026 (gueltig ab 2026, letzte Aenderung 27.3.2026), B.1: "Gesegelte Zeit mal 600 gebrochen
 *    durch die Yardstickzahl", als ganze Zahl kaufmaennisch gerundet; gleiche berechnete Zeit = gleicher Platz (WRS A7) - beides macht
 *    timing.rankEntries bereits (Math.round, gleicher Rang). Listen: Tiefwasser gilt auf allen oesterreichischen Revieren inkl. Donau,
 *    AUSGENOMMEN Bodensee und Neusiedler See; Flachwasser ausschliesslich am Neusiedler See; Bodensee: Zahlen des Bodensee-Segler-Verbands
 *    (nicht enthalten). Die beiden Listen in docs/yardstick/ sind Stand 2025 und kamen ohne Quell-PDF: NICHT gegen die Quelle geprueft
 *    (Plausibilitaet: gleichnamige Klassen im Median 6-fache DSV-Zahl).
 *  - Schweiz: Das Swiss-Sailing-Reglement Yardstick (Ausgabe Dezember 2021) enthaelt KEINE Formel fuer die berechnete Zeit - nur, wie die
 *    Zahlen entstehen und gelten ("Es gilt die ganze Saison dieselbe Yardstickzahl", Einzelboote nur mit der Zahl ihres Zertifikats).
 *    Faktor 100 bleibt deshalb eine Annahme (die Zahlen liegen auf der DSV-Skala, Median-Verhaeltnis 1,00 - ein Hinweis, kein Beleg),
 *    weiter "vorlaeufig". Zahlenliste 2026 in docs/yardstick/ ohne Quell-PDF, nicht gegen die Quelle geprueft.
 *  - Eigener Faktor: frei (> 0), mit den Zahlen einer waehlbaren Liste (Standard DSV).
 */

/** Zahlenlisten, die je Klasse gespeichert werden koennen. short: Kurzform fuer Tabellen und Auswahllisten. */
const LISTS = {
  dsv: { label: 'DSV', short: 'DSV' },
  oesv: { label: 'Österreich Tiefwasser', short: 'ÖSV-TW' },
  oesv_ns: { label: 'Österreich Neusiedlersee', short: 'ÖSV-NS' },
  ch: { label: 'Schweiz', short: 'CH' }
};

const UNCHECKED = 'Zahlen nicht gegen die Quelle geprüft (kein Quell-PDF)';
/** lists: erlaubte Zahlenlisten des Systems (die erste ist die Vorgabe); bei mehreren waehlt man sie pro Wettfahrt (z. B. das ÖSV-Revier). */
const SYSTEMS = {
  dsv: { label: 'DSV', factor: 100, lists: ['dsv'], provisional: false },
  oesv: { label: 'Österreich (ÖSV)', factor: 600, lists: ['oesv', 'oesv_ns'], provisional: false, note: `Faktor 600 laut OeSV-Yardstickregulativ 2026 (B.1). Tiefwasser: alle Reviere inkl. Donau, nicht Bodensee/Neusiedler See; Neusiedlersee: nur Neusiedler See; Bodensee: Zahlen des Bodensee-Segler-Verbands. Listen Stand 2025, ${UNCHECKED}` },
  ch: { label: 'Schweiz', factor: 100, lists: ['ch'], provisional: true, note: `vorläufig: das Swiss-Sailing-Reglement Yardstick (2021) enthält keine Formel für die berechnete Zeit - Faktor 100 ist eine Annahme; Zahlenliste 2026, ${UNCHECKED}` },
  custom: { label: 'Eigener Faktor', factor: null, lists: ['dsv', 'oesv', 'oesv_ns', 'ch'], provisional: false }
};

const DEFAULT = { system: 'dsv', factor: 100, list: 'dsv' };

/** Faktor ist sinnvoll, wenn > 0 und endlich; nach oben grosszuegig, weil andere Systeme andere Groessenordnungen haben (ÖSV: 600). */
const validFactor = (f) => Number.isFinite(f) && f > 0 && f <= 100000;

/**
 * Wertungssystem einer Wettfahrt normalisieren. Fehlt das Feld (bestehende Wettfahrten), gilt DSV mit Faktor 100 - genau wie bisher.
 * factor: Vorbelegung je System, darf ueberschrieben werden (z. B. wenn ein Verband den Faktor aendert); bei "custom" Pflicht.
 * list: welche Zahlenliste gilt - eine der erlaubten Listen des Systems (ÖSV: Revier Tiefwasser oder Neusiedlersee; eigener Faktor: jede),
 * sonst die Vorgabe des Systems.
 * Wirft bei ungueltigen Angaben einen Fehler mit status 400 (damit die API eine klare Meldung liefert).
 */
function normalize(h) {
  if (h == null || h === '') return { ...DEFAULT };
  const system = String(h.system || 'dsv');
  const def = SYSTEMS[system];
  if (!def) throw Object.assign(new Error(`Unbekanntes Wertungssystem: ${system}`), { status: 400 });
  const raw = h.factor === undefined || h.factor === null || h.factor === '' ? def.factor : Number(h.factor);
  if (!validFactor(raw)) throw Object.assign(new Error('Faktor muss eine Zahl grösser als 0 sein'), { status: 400 });
  const list = def.lists.includes(h.list) ? h.list : def.lists[0];
  return { system, factor: raw, list };
}

/**
 * Yardstickzahl einer Klasse in einer Liste - oder null, wenn die Klasse dort keine Zahl hat.
 * Abwaertskompatibel: Klassen von frueher haben nur "yardstick" = Liste DSV.
 */
function yardstickFor(cls, list = 'dsv') {
  if (!cls) return null;
  const v = cls.yardsticks && cls.yardsticks[list] != null ? Number(cls.yardsticks[list]) : (list === 'dsv' ? Number(cls.yardstick) : NaN);
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Lesbare Bezeichnung, z. B. "Yardstick DSV, Faktor 100" oder "Yardstick Schweiz (vorläufig), Faktor 100". */
function label(h) {
  const n = normalize(h);
  const def = SYSTEMS[n.system];
  const fmt = (f) => String(f).replace('.', ',');
  if (n.system === 'custom') return `Yardstick eigener Faktor ${fmt(n.factor)} (Zahlen: ${LISTS[n.list].label})`;
  // Bei mehreren Listen (ÖSV-Revier) gehoert die Liste in die Bezeichnung - sonst ist das Ergebnis nicht nachpruefbar
  const which = def.lists.length > 1 ? ` ${LISTS[n.list].label.replace(/^Österreich /, '')}` : '';
  return `Yardstick ${def.label}${which}${def.provisional ? ' (vorläufig)' : ''}, Faktor ${fmt(n.factor)}`;
}

/** Fuer Anzeige und API: normalisiertes System plus Bezeichnung und Hinweis. */
function describe(h) {
  const n = normalize(h);
  const def = SYSTEMS[n.system];
  return { ...n, label: label(n), listLabel: LISTS[n.list].label, provisional: !!def.provisional, note: def.note || null };
}

module.exports = { LISTS, SYSTEMS, DEFAULT, normalize, yardstickFor, label, describe };
