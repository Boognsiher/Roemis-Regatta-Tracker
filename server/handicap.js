'use strict';

/**
 * Wertungssysteme (Yardstick) je Wettfahrt - reine Funktionen, keine I/O.
 *
 * Berechnete Zeit = gesegelte Zeit x Faktor / Yardstickzahl. Ein fester Faktor aendert die Rangfolge NICHT (alle Zeiten werden mit derselben
 * Zahl multipliziert), nur die angezeigte berechnete Zeit. Was sich zwischen den Systemen wirklich unterscheidet, sind die Zahlenlisten.
 * Deshalb: ein System pro Wettfahrt (nicht mischen), Zahlen je Klasse und Liste getrennt gespeichert, KEIN stilles Zurueckfallen auf eine
 * andere Liste, wenn einer Klasse die Zahl fehlt (das wuerde die Wertung verfaelschen, ohne dass es jemand merkt).
 *
 * Herkunft der Angaben (Stand 28.11.2026):
 *  - DSV: Faktor 100 aus den DSV-Yardstickregeln 2026 (Angabe des Projekts; das Regel-PDF liegt im Repo nicht vor). Zahlenliste DSV 2026 in
 *    docs/yardstick/ (gegen das DSV-PDF "Yardstickzahlen" 2026 abgeglichen, alle 1985 Zahlen stimmen).
 *  - Oesterreich: Faktor 600 laut ÖSV Yardstick-Regulativ, Fassung 2024 (Angabe des Projekts, NICHT gegen die Quelle geprueft - das
 *    Regulativ liegt nicht vor). Eine ÖSV-Zahlenliste liegt nicht vor.
 *  - Schweiz: Reglement Yardstick 2021 von Swiss Sailing - Formel und Zahlenliste NOCH NICHT bekannt. Faktor 100 ist eine vorlaeufige Annahme,
 *    damit das System vorbereitet ist; es ist ueberall als "vorlaeufig" gekennzeichnet, bis das Reglement vorliegt.
 *  - Eigener Faktor: frei (> 0), mit den Zahlen einer waehlbaren Liste (Standard DSV).
 */

/** Zahlenlisten, die je Klasse gespeichert werden koennen. */
const LISTS = {
  dsv: { label: 'DSV' },
  oesv: { label: 'Österreich (ÖSV)' },
  ch: { label: 'Schweiz' }
};

const SYSTEMS = {
  dsv: { label: 'DSV', factor: 100, list: 'dsv', provisional: false },
  oesv: { label: 'Österreich (ÖSV)', factor: 600, list: 'oesv', provisional: false, note: 'Faktor 600 laut ÖSV Yardstick-Regulativ 2024 - nicht gegen die aktuelle Quelle geprüft' },
  ch: { label: 'Schweiz', factor: 100, list: 'ch', provisional: true, note: 'vorläufig: Schweizer Formel und Zahlenliste noch nicht bekannt, Faktor 100 ist eine Annahme' },
  custom: { label: 'Eigener Faktor', factor: null, list: 'dsv', provisional: false }
};

const DEFAULT = { system: 'dsv', factor: 100, list: 'dsv' };

/** Faktor ist sinnvoll, wenn > 0 und endlich; nach oben grosszuegig, weil andere Systeme andere Groessenordnungen haben (ÖSV: 600). */
const validFactor = (f) => Number.isFinite(f) && f > 0 && f <= 100000;

/**
 * Wertungssystem einer Wettfahrt normalisieren. Fehlt das Feld (bestehende Wettfahrten), gilt DSV mit Faktor 100 - genau wie bisher.
 * factor: Vorbelegung je System, darf ueberschrieben werden (z. B. wenn ein Verband den Faktor aendert); bei "custom" Pflicht.
 * list: welche Zahlenliste gilt; fuer dsv/oesv/ch fest, nur bei "custom" waehlbar.
 * Wirft bei ungueltigen Angaben einen Fehler mit status 400 (damit die API eine klare Meldung liefert).
 */
function normalize(h) {
  if (h == null || h === '') return { ...DEFAULT };
  const system = String(h.system || 'dsv');
  const def = SYSTEMS[system];
  if (!def) throw Object.assign(new Error(`Unbekanntes Wertungssystem: ${system}`), { status: 400 });
  const raw = h.factor === undefined || h.factor === null || h.factor === '' ? def.factor : Number(h.factor);
  if (!validFactor(raw)) throw Object.assign(new Error('Faktor muss eine Zahl grösser als 0 sein'), { status: 400 });
  const list = system === 'custom' ? (LISTS[h.list] ? h.list : 'dsv') : def.list;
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
  return `Yardstick ${def.label}${def.provisional ? ' (vorläufig)' : ''}, Faktor ${fmt(n.factor)}`;
}

/** Fuer Anzeige und API: normalisiertes System plus Bezeichnung und Hinweis. */
function describe(h) {
  const n = normalize(h);
  const def = SYSTEMS[n.system];
  return { ...n, label: label(n), listLabel: LISTS[n.list].label, provisional: !!def.provisional, note: def.note || null };
}

module.exports = { LISTS, SYSTEMS, DEFAULT, normalize, yardstickFor, label, describe };
