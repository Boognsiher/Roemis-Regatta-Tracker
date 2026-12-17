'use strict';

/**
 * Regatta-Daten: Yardstick-Klassen, Bootsregistrierung, Start-/Ziellinie, Wettfahrten + Auswertung.
 * Persistenz wie im Rest der App: eine JSON-Datei, atomar geschrieben.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { customAlphabet } = require('nanoid');
const store = require('./store');
const timing = require('./timing');
const courseLib = require('./course');
const autostart = require('./autostart');
const quality = require('./quality');
const handicap = require('./handicap');
const cupLib = require('./cup');
const ghostLib = require('./ghost');

const FILE = path.join(store.DATA_DIR, 'regatta.json');
// Anonymisierte Spuren geloeschter Events (je Wettfahrt eine Datei, damit regatta.json klein bleibt)
const ARCHIVE_DIR = path.join(store.DATA_DIR, 'archive');
const archiveFile = (raceId) => path.join(ARCHIVE_DIR, `${String(raceId).replace(/[^a-z0-9]/gi, '')}.json`);
const genId = customAlphabet('23456789abcdefghjkmnpqrstuvwxyz', 6);

const STATUS_CODES = ['DNS', 'DNF', 'DSQ', 'OCS', 'RET', 'DNC'];

/** @type {{classes: object[], boats: Record<string, object>, line: object|null, races: object[]}} */
const state = Object.assign(
  { classes: [], boats: {}, events: [], line: null, finishLine: null, course: null, courses: [], customRegions: [], activeCourseId: null, liveCourseId: null, races: [], cups: [] },
  store.loadJson(FILE, {})
);

// ---------- Kurse (Vorlagen mit Geometrie + Zaehlregeln) ----------
// Ein Kurs buendelt Linie, Bahnmarken und die Regeln, nach denen gezaehlt wird. state.line/state.course sind die Arbeitskopie des
// aktiven Kurses (der Editor bearbeitet immer den aktiven Kurs); Wettfahrten kopieren Geometrie und Regeln eines Kurses beim Anlegen.
const COURSE_KINDS = {
  loop: { lapMode: 'loop', name: 'Neuer Rundkurs', description: 'Immer in dieselbe Richtung durch die Linie (Richtung Boje 1); Start und Ziel nur zwischen den Marken.' },
  bounce: { lapMode: 'bounce', name: 'Neuer Kurs (hin und zurueck)', description: 'Linie wird je Runde zweimal gegenlaeufig gekreuzt (Start auf die Kursseite, Rundenende zurueck).' },
  distance: { lapMode: 'distance', name: 'Neue Langstrecke (Start, Bojen, Ziel)', description: 'Eine Wertung von Start bis Ziel, keine Runden: Start-Linie, Bojen der Reihe nach, Ziel (eigene Ziellinie oder dieselbe Linie zurueck). Die Bojen werden geprueft und fehlende gemeldet.' }
};

/** Zaehlmodus normalisieren: 'loop' (Rundkurs), 'bounce' (hin und zurueck) oder 'distance' (Langstrecke Start - Bojen - Ziel). */
const normLapMode = (v) => (v === 'bounce' ? 'bounce' : v === 'distance' ? 'distance' : 'loop');
const DEFAULT_COURSE = {
  name: 'Rundkurs, Linie in der Mitte (Boje 1 oben, Boje 2 unten)',
  description: 'Durchgang immer Richtung Boje 1 zwischen Zielboot und Zielboje; Abstieg von Boje 1 zu Boje 2 ausserhalb der Linie (Verlaengerung = Runden-Anzeiger); Start und Ziel nur zwischen den Marken; 2 Runden.',
  lapMode: 'loop'
};

let timer = null;
function save() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    store.saveJsonAtomic(FILE, state);
  }, 300);
}

/** Ausstehende Speicherung sofort ausfuehren (beim Beenden des Servers). */
function flush() {
  if (timer) { clearTimeout(timer); timer = null; }
  store.saveJsonAtomic(FILE, state);
}

function httpError(status, message) {
  const e = new Error(message);
  e.status = status;
  return e;
}

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const isPoint = (p) => p && isNum(p.lat) && isNum(p.lon) && Math.abs(p.lat) <= 90 && Math.abs(p.lon) <= 180;
const point = (p) => ({ lat: p.lat, lon: p.lon });

// ---------- Yardstick-Klassen ----------

// Klassen speichern ihre Zahl je Liste in yardsticks { dsv, oesv, ch }. "yardstick" (ohne s) bleibt die DSV-Zahl - so lesen alte Daten,
// alte Clients (Tracker-App, Tracker-Seite) und bestehende Tests weiter dasselbe wie bisher (siehe handicap.yardstickFor).

function assertList(list) {
  if (!handicap.LISTS[list]) throw httpError(400, `Unbekannte Yardstick-Liste: ${list}`);
}

/**
 * Wertebereich: DSV-Zahlen wie bisher 30-400. Fuer die anderen Listen ist der Bereich nicht bekannt (ÖSV rechnet mit Faktor 600, die Zahlen
 * liegen vermutlich anders; die Liste liegt nicht vor) - dort nur pruefen, dass es eine positive Zahl ist, statt einen Bereich zu erfinden.
 */
function checkYardstick(ys, list) {
  if (list === 'dsv') { if (!(ys >= 30 && ys <= 400)) throw httpError(400, 'Yardstick-Zahl ungueltig (30-400)'); return; }
  if (!(Number.isFinite(ys) && ys > 0 && ys < 100000)) throw httpError(400, 'Yardstick-Zahl ungueltig (muss groesser als 0 sein)');
}

function setListValue(c, list, ys) {
  c.yardsticks = { ...(c.yardsticks || (c.yardstick != null ? { dsv: c.yardstick } : {})) };
  if (ys == null) delete c.yardsticks[list]; else c.yardsticks[list] = ys;
  if (list === 'dsv') { if (ys == null) delete c.yardstick; else c.yardstick = ys; }
}

/** Klasse anlegen oder (gleicher Name, Gross/Klein egal) ihre Zahl in der Liste setzen. list: 'dsv' (Standard), 'oesv', 'ch'. */
function addClass(name, yardstick, list = 'dsv') {
  assertList(list);
  const ys = Number(yardstick);
  name = String(name || '').trim().slice(0, 60);
  if (!name) throw httpError(400, 'Klassenname fehlt');
  checkYardstick(ys, list);
  // Auch zusammengelegte Namen (aliases) treffen: sonst legt der naechste Import derselben Liste "J/70" wieder als eigene Klasse an
  const lower = name.toLowerCase();
  const existing = state.classes.find((c) => c.name.toLowerCase() === lower || (c.aliases || []).some((a) => a.toLowerCase() === lower));
  if (existing) {
    setListValue(existing, list, ys);
    save();
    return existing;
  }
  const c = { id: genId(), name };
  setListValue(c, list, ys);
  state.classes.push(c);
  state.classes.sort((x, y) => x.name.localeCompare(y.name, 'de'));
  save();
  return c;
}

/** Zahl einer Klasse in einer Liste setzen (null/leer = entfernen). Fuer die Bearbeitung in der Klassen-Tabelle. */
function setClassYardstick(id, list, yardstick) {
  assertList(list);
  const c = state.classes.find((x) => x.id === id);
  if (!c) throw httpError(404, 'Klasse unbekannt');
  if (yardstick === null || yardstick === undefined || yardstick === '') {
    setListValue(c, list, null);
  } else {
    const ys = Number(String(yardstick).replace(',', '.'));
    checkYardstick(ys, list);
    setListValue(c, list, ys);
  }
  save();
  return c;
}

/**
 * Liest eine Yardstick-Liste als Text: je Zeile "Name;Zahl" (auch Komma/Tab, Header werden ignoriert) und schreibt die Zahlen in die
 * Liste list (Standard DSV). Gleicher Name (Gross/Klein egal) = bestehende Klasse wird ergaenzt, nicht verdoppelt.
 * replace: die Zahlen DIESER Liste bei unbenutzten Klassen entfernen und danach Klassen ganz ohne Zahl loeschen (die anderen Listen bleiben).
 * Klassen, die noch von Booten verwendet werden, behalten ihre Zahl wie bisher (sonst stuenden registrierte Boote ploetzlich ohne Wertung da).
 */
function importClasses(text, replace, list = 'dsv') {
  assertList(list);
  if (replace) {
    const used = new Set(Object.values(state.boats).map((b) => b.classId));
    for (const c of state.classes) if (!used.has(c.id)) setListValue(c, list, null);
    state.classes = state.classes.filter((c) => used.has(c.id) || Object.keys(handicap.LISTS).some((l) => handicap.yardstickFor(c, l) != null));
  }
  let added = 0;
  const skipped = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^(.*?)[;\t,]\s*"?(\d+(?:[.,]\d+)?)"?\s*$/);
    if (!m) { skipped.push(line); continue; }
    try {
      // Anfuehrungszeichen nur entfernen, wenn sie den ganzen Namen umschliessen (CSV aus Excel). Vorher wurde jedes einzelne am Rand
      // entfernt: aus 'Herreshoff Design "Anny"' (ÖSV-Liste) wurde 'Herreshoff Design "Anny'.
      const rawName = m[1].trim();
      const name = /^".*"$/.test(rawName) ? rawName.slice(1, -1).replace(/""/g, '"') : rawName;
      addClass(name, m[2].replace(',', '.'), list);
      added += 1;
    } catch {
      skipped.push(line);
    }
  }
  return { added, skipped };
}

function deleteClass(id) {
  if (Object.values(state.boats).some((b) => b.classId === id)) {
    throw httpError(409, 'Klasse wird noch von einem Boot verwendet');
  }
  const before = state.classes.length;
  state.classes = state.classes.filter((c) => c.id !== id);
  if (state.classes.length === before) throw httpError(404, 'Klasse unbekannt');
  save();
}

/**
 * Klassen von Hand zusammenlegen (28.11.2026): dieselbe Klasse heisst in den Listen oft verschieden ("J 70 OD" DSV, "J/70" ÖSV, "J70" CH).
 * Bewusst KEIN automatisches Zusammenfuehren nach aehnlichen Namen - das waere Raten; die Wettfahrtleitung entscheidet.
 * target behaelt Namen und Id; von den Quellen kommen die Zahlen der Listen, in denen target keine hat, ihre Namen als aliases (damit ein
 * erneuter Import sie wieder trifft) und ihre Boote. Widersprechen sich Zahlen derselben Liste, wird abgebrochen (Wettfahrtleitung gleicht
 * erst an) - sonst ginge eine Zahl still verloren.
 * Freigegebene Wettfahrten bleiben unveraendert (eingefrorene Teilnehmerliste, siehe freezeRace). Nicht freigegebene Wettfahrten mit
 * automatischer Start-Erkennung: der erkannte Start der Quelle geht auf target ueber; sind beide Klassen dort getrennt gestartet, wird
 * abgebrochen (sonst bekaemen die Boote der Quelle still eine andere Startzeit).
 */
function mergeClasses(targetId, sourceIds) {
  const target = state.classes.find((c) => c.id === targetId);
  if (!target) throw httpError(404, 'Klasse unbekannt');
  const ids = [...new Set((Array.isArray(sourceIds) ? sourceIds : [sourceIds]).map(String))].filter((id) => id !== targetId);
  if (!ids.length) throw httpError(400, 'Keine weitere Klasse zum Zusammenlegen gewählt');
  const sources = ids.map((id) => state.classes.find((c) => c.id === id) || (() => { throw httpError(404, `Klasse unbekannt: ${id}`); })());
  const all = [target, ...sources];

  const conflicts = [];
  for (const l of Object.keys(handicap.LISTS)) {
    const vals = all.map((c) => ({ c, v: handicap.yardstickFor(c, l) })).filter((x) => x.v != null);
    if (new Set(vals.map((x) => x.v)).size > 1) conflicts.push(`${handicap.LISTS[l].label}: ${vals.map((x) => `${x.c.name} ${x.v}`).join(', ')}`);
  }
  if (conflicts.length) throw httpError(409, `Zahlen widersprechen sich (${conflicts.join('; ')}) - erst angleichen, dann zusammenlegen`);

  const open = state.races.filter((r) => !r.official);
  for (const r of open) {
    const starts = r.classStarts || {};
    const started = all.filter((c) => starts[c.id]);
    if (new Set(started.map((c) => starts[c.id].ts)).size > 1) {
      throw httpError(409, `In der Wettfahrt "${r.name}" sind ${started.map((c) => c.name).join(' und ')} getrennt gestartet - erst dort die Starts klären`);
    }
  }

  for (const s of sources) {
    for (const l of Object.keys(handicap.LISTS)) {
      const v = handicap.yardstickFor(s, l);
      if (v != null && handicap.yardstickFor(target, l) == null) setListValue(target, l, v);
    }
  }
  const aliases = new Set(target.aliases || []);
  for (const s of sources) [s.name, ...(s.aliases || [])].forEach((n) => { if (n.toLowerCase() !== target.name.toLowerCase()) aliases.add(n); });
  target.aliases = [...aliases].sort((a, b) => a.localeCompare(b, 'de'));

  let boatsMoved = 0;
  for (const b of Object.values(state.boats)) if (ids.includes(b.classId)) { b.classId = target.id; boatsMoved += 1; }
  for (const r of open) {
    for (const key of ['classStarts', 'classEnds']) {
      const m = r[key];
      if (!m) continue;
      for (const id of ids) {
        if (m[id] && !m[target.id]) m[target.id] = m[id];
        delete m[id];
      }
    }
    liveCache.delete(r.id);
  }
  state.classes = state.classes.filter((c) => !ids.includes(c.id));
  save();
  return { class: target, merged: sources.map((s) => s.name), boatsMoved };
}

// ---------- Boote ----------

/**
 * Boot registrieren. Das Event (eventId) bleibt erhalten, wenn der Skipper seine Angaben aendert; nur die Wettfahrtleitung
 * (opts.eventId, auch null = ohne Event) und die Selbst-Anmeldung setzen es.
 */
function registerBoat(trackerId, { sailNo, helm, classId }, opts = {}) {
  if (!store.getTracker(trackerId)) throw httpError(404, 'Tracker unbekannt');
  if (!state.classes.some((c) => c.id === classId)) throw httpError(400, 'Klasse unbekannt');
  const prev = state.boats[trackerId];
  let eventId = prev && prev.eventId ? prev.eventId : null;
  if (opts.eventId !== undefined) {
    if (opts.eventId && !eventById(opts.eventId)) throw httpError(404, 'Event unbekannt');
    eventId = opts.eventId || null;
  }
  state.boats[trackerId] = {
    sailNo: String(sailNo || '').trim().slice(0, 20),
    helm: String(helm || '').trim().slice(0, 60),
    classId
  };
  if (eventId) state.boats[trackerId].eventId = eventId;
  save();
  return state.boats[trackerId];
}

function unregisterBoat(trackerId) {
  delete state.boats[trackerId];
  save();
}

// ---------- Events ----------
// Ein Event (z. B. "Herbstregatta 2026") buendelt Boote und Wettfahrten: Eine Wettfahrt wertet nur die Boote ihres Events. Wettfahrten und
// Boote ohne Event bilden eine eigene Gruppe (Bestand vor den Events). Skipper melden sich ueber den Anmelde-Link des Events selbst an
// (signupKey: zufaellig, nur die Wettfahrtleitung sieht ihn; wer den Link hat, kann sich anmelden).
const genKey = customAlphabet('23456789abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ', 12);
const eventById = (id) => (id ? state.events.find((e) => e.id === id) || null : null);
/** Gehoert das Boot zum Event der Wettfahrt? (beide ohne Event zaehlt auch) */
const sameEvent = (race, boat) => ((race && race.eventId) || null) === ((boat && boat.eventId) || null);
/** Gehoert das Boot zur Wettfahrt? Gleiches Event; hat die Wettfahrt eine Startgruppe, zaehlen nur Boote der Klassen dieser Gruppe. */
function boatInRace(race, boat) {
  if (!sameEvent(race, boat)) return false;
  if (!race || !race.groupId) return true;
  const ev = eventById(race.eventId);
  const g = ev && (ev.groups || []).find((x) => x.id === race.groupId);
  return !g || (g.classIds || []).includes(boat && boat.classId);
}

/** Datum 'YYYY-MM-DD' pruefen; leer -> null. */
function parseDay(v, label) {
  if (v === undefined || v === null || v === '') return null;
  const s = String(v).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(`${s}T00:00:00Z`))) throw httpError(400, `${label} ungueltig (JJJJ-MM-TT)`);
  return s;
}

/**
 * (29.11.2026, Datenschutz) Ab wann die Daten eines Events geloescht werden: RETENTION_DAYS (Standard 90) nach dem Ende des Enddatums.
 * Ohne Enddatum: nie automatisch (die Wettfahrtleitung sieht dann einen Hinweis). Siehe server/retention.js.
 */
const RETENTION_DAYS = Math.max(1, parseInt(process.env.PRIVACY_RETENTION_DAYS || '90', 10) || 90);
function purgeAt(ev) {
  if (!ev || !ev.endDate) return null;
  return Date.parse(`${ev.endDate}T23:59:59Z`) + RETENTION_DAYS * 86400000;
}

const EVENT_KINDS = ['regatta', 'cup'];
function parseKind(v) {
  if (v === undefined || v === null || v === '') return null;
  if (!EVENT_KINDS.includes(v)) throw httpError(400, 'Art des Events ungueltig (regatta oder cup)');
  return v;
}

/**
 * Kartensymbol der Teilnehmer eines Events (17.12.2026): boat (Segelboot, Standard und fuer alle bestehenden Events), car (Auto),
 * bike (Velo), walk (zu Fuss). Gespeichert wird nur ein abweichendes Symbol.
 */
const EVENT_ICONS = ['boat', 'car', 'bike', 'walk'];
function parseIcon(v) {
  if (v === undefined || v === null || v === '') return null;
  if (!EVENT_ICONS.includes(v)) throw httpError(400, 'Symbol ungueltig (boat, car, bike oder walk)');
  return v === 'boat' ? null : v;
}

/** Vorgaben fuer neue Wettfahrten eines Events (aus dem Assistenten): Runden, Zielschluss, Wertung. null = keine. */
function parseRaceDefaults(v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return null;
  const out = {};
  const laps = Number(v.laps);
  if (v.laps != null && v.laps !== '') { if (!Number.isInteger(laps) || laps < 1 || laps > 10) throw httpError(400, 'Runden: 1 bis 10'); out.laps = laps; }
  const cut = Number(v.cutoffMin);
  if (v.cutoffMin != null && v.cutoffMin !== '') { if (!Number.isFinite(cut) || cut < 10 || cut > 1440) throw httpError(400, 'Zielschluss: 10 bis 1440 Minuten'); out.cutoffMin = Math.round(cut); }
  if (v.handicap != null) out.handicap = handicap.normalize(v.handicap);
  return out;
}

/** Art eines Events: gespeichert, sonst "cup", wenn ein Cup daran haengt (aeltere Events), sonst "regatta". */
function eventKind(ev) {
  if (!ev) return 'regatta';
  if (ev.kind) return ev.kind;
  return (state.cups || []).some((c) => c.eventId === ev.id) ? 'cup' : 'regatta';
}

/**
 * Neues Event. kind: 'regatta' (normale Wettfahrt) oder 'cup'. Der Einrichtungs-Assistent gibt zusaetzlich courseId (Kurs des Events),
 * signupOpen / allowNoEmail und bei einem Cup die Angaben fuer den Cup mit (cup: { name, minRunSeconds, handicap }); der Cup laeuft dann
 * ueber die Daten des Events. Alles wird zuerst geprueft, damit bei einem Fehler kein halbes Event uebrig bleibt.
 */
function createEvent({ name, startDate, endDate, kind, courseId, signupOpen, allowNoEmail, cup, raceDefaults, icon } = {}) {
  const n = String(name || '').trim().slice(0, 80);
  if (!n) throw httpError(400, 'Name fehlt');
  const sd = parseDay(startDate, 'Startdatum');
  const ed = parseDay(endDate, 'Enddatum');
  if (sd && ed && ed < sd) throw httpError(400, 'Enddatum liegt vor dem Startdatum');
  const k = parseKind(kind);
  const ic = parseIcon(icon);
  if (courseId && !courseById(courseId)) throw httpError(404, 'Kurs unbekannt');
  if (cup && k !== 'cup') throw httpError(400, 'Cup-Angaben nur bei einem Cup-Event');
  const rd = parseRaceDefaults(raceDefaults);
  if (k === 'cup' && cup) {
    if (!courseId) throw httpError(400, 'Kurs waehlen');
    if (!sd || !ed) throw httpError(400, 'Zeitraum (von/bis) angeben');
  }
  // allowNoEmail: Anmeldung auch ohne Mail-Adresse (Event-QR-Code scannen, Tracker oeffnet sich direkt auf dem Handy)
  const ev = {
    id: genId(), name: n, signupKey: genKey(),
    signupOpen: signupOpen === undefined ? true : signupOpen === true || signupOpen === 'true',
    allowNoEmail: allowNoEmail === undefined ? true : allowNoEmail === true || allowNoEmail === 'true',
    startDate: sd, endDate: ed, createdAt: Date.now()
  };
  if (k) ev.kind = k;
  if (ic) ev.icon = ic;
  if (courseId) ev.courseId = courseId;
  if (rd) ev.raceDefaults = rd;
  state.events.push(ev);
  let createdCup = null;
  if (k === 'cup' && cup) {
    try {
      createdCup = createCup({ name: cup.name || n, eventId: ev.id, courseId, fromDate: sd, toDate: ed, minRunSeconds: cup.minRunSeconds, handicap: cup.handicap });
    } catch (e) {
      state.events = state.events.filter((x) => x.id !== ev.id);
      throw e;
    }
  }
  save();
  return createdCup ? { ...ev, cupId: createdCup.id } : ev;
}

/** Startgruppen eines Events pruefen: Name, Klassen (nur bekannte, jede Klasse hoechstens in einer Gruppe), Kurs. */
function normGroups(input, prev = []) {
  if (!Array.isArray(input)) throw httpError(400, 'groups muss eine Liste sein');
  if (input.length > 8) throw httpError(400, 'Hoechstens 8 Startgruppen');
  const used = new Set();
  return input.map((g, i) => {
    const name = String((g && g.name) || '').trim().slice(0, 40);
    if (!name) throw httpError(400, `Startgruppe ${i + 1}: Name fehlt`);
    if (g.courseId && !courseById(g.courseId)) throw httpError(404, 'Kurs unbekannt');
    const classIds = [...new Set((Array.isArray(g.classIds) ? g.classIds : []).filter((c) => state.classes.some((k) => k.id === c)))].filter((c) => !used.has(c));
    classIds.forEach((c) => used.add(c));
    const old = (prev || []).find((p) => p.id === g.id);
    return { id: old ? old.id : genId(), name, classIds, courseId: g.courseId || null };
  });
}

function updateEvent(id, patch = {}) {
  const ev = eventById(id);
  if (!ev) throw httpError(404, 'Event unbekannt');
  if (patch.name != null) ev.name = String(patch.name).trim().slice(0, 80) || ev.name;
  if (patch.startDate !== undefined || patch.endDate !== undefined) {
    const sd = patch.startDate !== undefined ? parseDay(patch.startDate, 'Startdatum') : ev.startDate || null;
    const ed = patch.endDate !== undefined ? parseDay(patch.endDate, 'Enddatum') : ev.endDate || null;
    if (sd && ed && ed < sd) throw httpError(400, 'Enddatum liegt vor dem Startdatum');
    if (ev.purgedAt) throw httpError(409, 'Die Daten dieses Events wurden bereits geloescht');
    ev.startDate = sd;
    ev.endDate = ed;
  }
  // Kurs des Events (ein Kurs, auf der Live-Karte dieses Events) und Startgruppen (Klassen -> eigener Kurs)
  if (patch.courseId !== undefined) {
    if (patch.courseId && !courseById(patch.courseId)) throw httpError(404, 'Kurs unbekannt');
    ev.courseId = patch.courseId || null;
  }
  if (patch.groups !== undefined) ev.groups = normGroups(patch.groups, ev.groups);
  if (patch.raceDefaults !== undefined) { const rd = parseRaceDefaults(patch.raceDefaults); if (rd) ev.raceDefaults = rd; else delete ev.raceDefaults; }
  if (patch.kind !== undefined) { const k = parseKind(patch.kind); if (k) ev.kind = k; else delete ev.kind; }
  if (patch.icon !== undefined) { const ic = parseIcon(patch.icon); if (ic) ev.icon = ic; else delete ev.icon; }
  // Windrichtung (Grad, woher der Wind weht; leer = unbekannt, die Karte schaetzt sie dann aus dem Kurs)
  if (patch.windDeg !== undefined) {
    if (patch.windDeg === null || patch.windDeg === '') ev.windDeg = null;
    else {
      const w = Number(patch.windDeg);
      if (!Number.isFinite(w) || w < 0 || w > 360) throw httpError(400, 'Windrichtung muss zwischen 0 und 360 Grad liegen');
      ev.windDeg = Math.round(w) % 360;
    }
  }
  if (patch.signupOpen != null) ev.signupOpen = patch.signupOpen === true || patch.signupOpen === 'true';
  if (patch.allowNoEmail != null) ev.allowNoEmail = patch.allowNoEmail === true || patch.allowNoEmail === 'true';
  if (patch.newKey) ev.signupKey = genKey();          // alter Anmelde-Link gilt danach nicht mehr
  // Tracker-Stopp: 'now' = sofort, Zahl = geplanter Zeitpunkt (ms), null = aufheben (siehe trackerStop)
  if (patch.stopAt !== undefined) {
    if (patch.stopAt === null || patch.stopAt === '') ev.stopAt = null;
    else if (patch.stopAt === 'now') ev.stopAt = Date.now();
    else if (isNum(Number(patch.stopAt)) && Number(patch.stopAt) > 0) ev.stopAt = Number(patch.stopAt);
    else throw httpError(400, 'stopAt ungueltig');
  }
  save();
  return ev;
}

/** Nur leere Events loeschen: Wettfahrten und Boote eines Events wuerden sonst ploetzlich in der Gruppe "ohne Event" landen. */
function deleteEvent(id) {
  const ev = eventById(id);
  if (!ev) throw httpError(404, 'Event unbekannt');
  const races = state.races.filter((r) => r.eventId === id).length;
  const boats = Object.entries(state.boats).filter(([t, b]) => b.eventId === id && store.getTracker(t)).length;
  if (races || boats) throw httpError(409, `Event hat noch ${races} Wettfahrt(en) und ${boats} Boot(e) - zuerst loeschen oder verschieben`);
  state.events = state.events.filter((e) => e.id !== id);
  save();
}

/**
 * Loeschfrist eines Events erreicht (server/retention.js): Ergebnisse jeder Wettfahrt dauerhaft speichern (Rang, Segelnummer, Name, Klasse,
 * Zeiten), dann alle Tracker des Events samt Spuren loeschen und die Registrierungen entfernen. Liefert die geloeschten Tracker-IDs.
 * Die Wettfahrten bleiben (mit gespeichertem Ergebnis), das Event bleibt mit purgedAt bestehen.
 */
const ANON_COLORS = ['#d7263d', '#1b8a3a', '#2457c5', '#e07000', '#8e24aa', '#00838f', '#c2185b', '#6d8f00', '#5d4037', '#00695c', '#b71c1c', '#4527a0'];

/**
 * Anonymisierte Spuren einer Wettfahrt (Datenschutz-Variante "ohne Namen, nur Wettfahrtzeit"): je Boot nur die Positionen vom Start
 * seiner Klasse bis 1 min nach dem Zieldurchgang (ohne Ziel: Zielschluss) - kein Hafen, keine An- und Heimfahrt. Nur Zeit, Ort, Tempo.
 * Beschriftung "<Klasse> <n>", Reihenfolge und Nummern zufaellig (nicht nach Rang), kein Bezug zu Tracker, Segelnummer, Name oder Mail.
 * Achtung: Ueber die (mit Namen) veroeffentlichten Ergebnisse bleibt eine Spur zuordenbar - pseudonym, nicht anonym (Datenschutzerklaerung).
 */
function anonymousTracks(race, results, max = 3000) {
  const finish = new Map(results.entries.map((e) => [e.trackerId, e.finishTs || null]));
  const tracks = [];
  for (const b of roster(race)) {
    const start = classStart(race, b.classId) ?? race.startTs;
    if (start == null) continue;
    const end = finish.get(b.trackerId) ? finish.get(b.trackerId) + 60000 : classCutoffTs(race, start);
    const pts = timing.normalizeFixes(store.readHistoryCached(b.trackerId).filter((f) => f.ts >= start && f.ts <= end));
    if (!pts.length) continue;
    const step = Math.max(1, Math.ceil(pts.length / max));
    tracks.push({ classId: b.classId, className: b.className, startTs: start,
      points: pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((f) => ({ ts: f.ts, lat: f.lat, lon: f.lon, speed: f.speed ?? null })) });
  }
  for (let i = tracks.length - 1; i > 0; i -= 1) { const j = crypto.randomInt(i + 1); [tracks[i], tracks[j]] = [tracks[j], tracks[i]]; }
  const perClass = {};
  return tracks.map((t, i) => ({ ...t, label: `${t.className} ${(perClass[t.classId] = (perClass[t.classId] || 0) + 1)}`, color: ANON_COLORS[i % ANON_COLORS.length] }));
}

/** Tracker-IDs in gespeicherten Ergebnissen durch neutrale ersetzen (kein Bezug mehr zu den anonymen Spuren oder alten Links). */
function scrubIds(obj, ids) {
  let s = JSON.stringify(obj);
  ids.forEach((id, i) => { s = s.split(id).join(`x${i + 1}`); });
  return JSON.parse(s);
}

function purgeEvent(id, now = Date.now()) {
  const ev = eventById(id);
  if (!ev) throw httpError(404, 'Event unbekannt');
  const ids = Object.entries(state.boats).filter(([, b]) => b.eventId === id).map(([t]) => t);
  for (const race of state.races.filter((r) => r.eventId === id && !r.archive)) {
    const results = computeResults(race, now);
    let stats = null;
    try { stats = raceStats(race.id, now); } catch (e) { stats = null; }
    const tracks = anonymousTracks(race, results);
    if (tracks.length) {
      fs.mkdirSync(ARCHIVE_DIR, { recursive: true });
      store.saveJsonAtomic(archiveFile(race.id), { raceId: race.id, at: now, tracks });
    }
    race.archive = { at: now, results: scrubIds(results, ids), stats: stats && scrubIds(stats, ids), tracks: tracks.length };
    liveCache.delete(race.id);
  }
  // Cups des Events: Rangliste (mit Fahrten) dauerhaft speichern, Tracker-IDs neutralisieren
  for (const cup of (state.cups || []).filter((c) => c.eventId === id && !c.archive)) {
    cup.archive = { at: now, results: scrubIds(computeCupResults(cup, now, { fresh: true }), ids) };
    cupCache.delete(cup.id);
  }
  const trackerIds = Object.entries(state.boats).filter(([, b]) => b.eventId === id).map(([t]) => t);
  for (const t of trackerIds) {
    store.deleteTracker(t);
    delete state.boats[t];
  }
  ev.purgedAt = now;
  ev.signupOpen = false;
  save();
  return trackerIds;
}

/**
 * (29.11.2026, Datenschutz) Namen einer Steuerperson auf Wunsch aus den Ergebnissen entfernen - auch aus freigegebenen (eingefroren)
 * und nach der Loeschfrist gespeicherten Wettfahrten. entryId: trackerId des Eintrags (bei gespeicherten Ergebnissen "x<n>").
 * Laufender Tracker: Steuerperson leer, Trackername = Segelnummer. Gespeicherte Ergebnisse: in allen Wettfahrten desselben Events
 * (dort ist "x<n>" dasselbe Boot). Segelnummer, Klasse, Rang und Zeiten bleiben. Liefert die Anzahl geaenderter Wettfahrten.
 */
function removeName(raceId, entryId, { cupId } = {}) {
  const race = cupId ? getCup(cupId) : getRace(raceId);
  let changed = 0;
  if (race.archive) {
    for (const r of state.races.filter((x) => x.archive && (x.eventId || null) === (race.eventId || null))) {
      const e = r.archive.results.entries.find((x) => x.trackerId === entryId);
      if (!e) continue;
      const old = [e.name, e.helm].filter((s) => s && s.length >= 2 && s !== e.sailNo);
      e.helm = '';
      e.name = e.sailNo || '';
      if (r.archive.stats) {
        let s = JSON.stringify(r.archive.stats);
        for (const o of old) s = s.split(JSON.stringify(o).slice(1, -1)).join(e.sailNo || '');
        r.archive.stats = JSON.parse(s);
      }
      changed += 1;
    }
    for (const c of (state.cups || []).filter((x) => x.archive && (x.eventId || null) === (race.eventId || null))) {
      const e = c.archive.results.entries.find((x) => x.trackerId === entryId);
      if (e) { e.helm = ''; e.name = e.sailNo || ''; changed += 1; }
    }
  } else {
    const tr = store.getTracker(entryId);
    if (!tr) throw httpError(404, 'Boot unbekannt');
    const b = state.boats[entryId];
    if (b) b.helm = '';
    store.renameTracker(entryId, (b && b.sailNo) || 'Boot');
    for (const r of state.races) {
      if (r.frozen && r.frozen.boats[entryId]) { r.frozen.boats[entryId].helm = ''; changed += 1; }
      liveCache.delete(r.id);
    }
    for (const c of state.cups || []) {
      const e = c.frozen && c.frozen.results.entries.find((x) => x.trackerId === entryId);
      if (e) { e.helm = ''; e.name = (b && b.sailNo) || e.sailNo || ''; changed += 1; }
      cupCache.delete(c.id);
    }
    changed = Math.max(changed, 1);
  }
  if (!changed) throw httpError(404, 'Eintrag nicht gefunden');
  save();
  return changed;
}

/**
 * Tracker-Stopp eines Events (29.11.2026): Die Wettfahrtleitung setzt stopAt (sofort oder geplant). Ab diesem Zeitpunkt bekommen die
 * Tracker des Events bei jeder Positionsmeldung { stopAt, stopReason } zurueck. App (ab 1.5) und Tracker-Webseite stoppen dann, wenn sie
 * VOR stopAt gestartet wurden - wer danach neu startet (naechster Regattatag), sendet normal weiter. Aeltere Apps ignorieren das Feld.
 * Liefert {} (kein Stopp) oder { stopAt, stopReason }.
 */
function trackerStop(trackerId, now = Date.now()) {
  const b = state.boats[trackerId];
  const ev = b && eventById(b.eventId);
  if (!ev || !ev.stopAt || ev.stopAt > now) return {};
  return { stopAt: ev.stopAt, stopReason: `Die Wettfahrtleitung hat die Tracker für «${ev.name}» gestoppt.` };
}

/** Event zum Anmelde-Schluessel (Vergleich in konstanter Zeit). */
function eventByKey(key) {
  if (typeof key !== 'string' || !key) return null;
  const h = (x) => crypto.createHash('sha256').update(x).digest();
  return state.events.find((e) => crypto.timingSafeEqual(h(e.signupKey), h(key))) || null;
}

// ---------- Regionen (feste Tags) ----------
const REG = require('./regions');
function allRegions() {
  const custom = (state.customRegions || []).map((r) => ({ ...r, custom: true }));
  return [...REG.REGIONS, ...custom];
}
function regionIdOrEmpty(id) {
  if (!id) return '';
  return allRegions().some((r) => r.id === id) ? String(id) : '';
}
/** Eigenes Tag ergaenzen (nur Wettfahrtleitung). Gleiche Schreibweise (ohne Gross-/Kleinschreibung) wird nicht doppelt angelegt. */
function addRegion({ name, country }) {
  const n = String(name || '').trim().replace(/\s+/g, ' ').slice(0, 60);
  if (n.length < 2) throw httpError(400, 'Name der Region fehlt');
  const dup = allRegions().find((r) => r.name.toLowerCase() === n.toLowerCase());
  if (dup) return dup;
  let id = n.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || genId();
  while (allRegions().some((r) => r.id === id)) id += '-' + genId().slice(0, 3);
  if (!Array.isArray(state.customRegions)) state.customRegions = [];
  const r = { id, name: n, country: String(country || '').trim().slice(0, 12) };
  state.customRegions.push(r);
  save();
  return r;
}

/** Laenge einer Runde in Metern (Linie -> Bojen -> Linie); Langstrecke: Start -> Bojen -> Ziel */
function courseLengthM(c) {
  const pts = [];
  const mid = (m) => (m && m.a && m.b ? { lat: (m.a.lat + m.b.lat) / 2, lon: (m.a.lon + m.b.lon) / 2 } : m);
  const l = c.line && c.line.a ? mid(c.line) : null;
  const marks = ((c.course && c.course.marks) || []).map(mid);
  if (l) pts.push(l);
  pts.push(...marks);
  const e = c.finishLine && c.finishLine.a ? mid(c.finishLine) : l;
  if (e && pts.length) pts.push(e);
  let d = 0;
  for (let i = 1; i < pts.length; i++) {
    const dy = (pts[i].lat - pts[i - 1].lat) * 111320;
    const dx = (pts[i].lon - pts[i - 1].lon) * 111320 * Math.cos((pts[i].lat * Math.PI) / 180);
    d += Math.hypot(dx, dy);
  }
  return Math.round(d);
}

/** Kurzfassung fuer die oeffentliche Bibliothek (ohne Geometrie ausser Anzahl) */
function courseSummary(c) {
  const reg = allRegions().find((r) => r.id === c.region);
  return { id: c.id, name: c.name, description: c.description || '', region: c.region || '', regionName: reg ? reg.name : '', lapMode: c.lapMode, laps: c.laps,
    marks: ((c.course && c.course.marks) || []).length, lengthM: courseLengthM(c), hasLine: !!c.line };
}

function newCourse(o = {}) {
  return {
    id: genId(),
    name: String(o.name || DEFAULT_COURSE.name).trim().slice(0, 80),
    description: String(o.description || '').slice(0, 400),
    region: regionIdOrEmpty(o.region),
    lapMode: normLapMode(o.lapMode),
    startOnExtension: o.startOnExtension === true,
    laps: normLapMode(o.lapMode) === 'distance' ? 1 : Math.max(1, Math.min(10, parseInt(o.laps, 10) || 2)),
    minLapSeconds: Math.max(10, parseInt(o.minLapSeconds, 10) || 120),
    cutoffMinutes: Math.min(24 * 60, Math.max(10, parseInt(o.cutoffMinutes, 10) || 180)),
    line: o.line ? JSON.parse(JSON.stringify(o.line)) : null,
    finishLine: o.finishLine ? JSON.parse(JSON.stringify(o.finishLine)) : null,
    course: o.course ? JSON.parse(JSON.stringify(o.course)) : null
  };
}

function courseById(id) {
  return state.courses.find((c) => c.id === id) || null;
}

function activeCourse() {
  return courseById(state.activeCourseId) || state.courses[0] || null;
}

/** Beim Laden: Altbestand (eine globale Linie/ein Kurs) in einen ersten Kurs uebernehmen; sicherstellen, dass einer aktiv ist. */
function migrateCourses() {
  if (!Array.isArray(state.courses)) state.courses = [];
  if (!state.courses.length) {
    state.courses.push(newCourse({ ...DEFAULT_COURSE, line: state.line, course: state.course }));
  }
  if (!courseById(state.activeCourseId)) state.activeCourseId = state.courses[0].id;
  const a = activeCourse();
  state.line = a.line ? JSON.parse(JSON.stringify(a.line)) : null;
  state.finishLine = a.finishLine ? JSON.parse(JSON.stringify(a.finishLine)) : null;
  state.course = a.course ? JSON.parse(JSON.stringify(a.course)) : null;
}

function listCourses() {
  return state.courses;
}

/** Neuer Kurs: nach Typ (loop/bounce) oder als Kopie eines bestehenden Kurses (Geometrie und Regeln). Wird aktiv. */
function createCourse({ name, kind, copyFrom }) {
  let c;
  if (copyFrom) {
    const src = courseById(copyFrom);
    if (!src) throw httpError(404, 'Kurs unbekannt');
    c = newCourse({ ...src, name: name || `${src.name} (Kopie)` });
  } else {
    const k = COURSE_KINDS[kind] || COURSE_KINDS.loop;
    c = newCourse({ name: name || k.name, description: k.description, lapMode: k.lapMode });
  }
  state.courses.push(c);
  activateCourse(c.id);
  return c;
}

/** Kurs als Datei (JSON) zum Wiederverwenden: enthaelt Regeln und die komplette Geometrie (Linie, Ziellinie, Bojen mit Umrundungsseite). */
function exportCourse(id) {
  const c = courseById(id);
  if (!c) throw httpError(404, 'Kurs unbekannt');
  const { name, description, region, lapMode, laps, minLapSeconds, cutoffMinutes, startOnExtension, line, finishLine, course } = c;
  return { format: 'regattazeit-kurs', version: 1, exportedAt: new Date().toISOString(), course: { name, description, region, lapMode, laps, minLapSeconds, cutoffMinutes, startOnExtension, line, finishLine, course } };
}

/** Kurs aus einer Export-Datei als NEUEN Kurs anlegen (wird aktiv). Geometrie wird wie bei der Eingabe geprueft. */
function importCourse(data, replaceId) {
  const isGate = (m) => m && isPoint(m.a) && isPoint(m.b);
  const withRounding = (m) => (m.rounding === 'port' || m.rounding === 'starboard' ? { ...point(m), rounding: m.rounding } : point(m));
  const src = data && data.format === 'regattazeit-kurs' && data.course;
  if (!src || typeof src !== 'object') throw httpError(400, 'Keine gueltige Kurs-Datei (erwartet: Export aus "Kurs exportieren")');
  if (src.line && !(isPoint(src.line.a) && isPoint(src.line.b) && isPoint(src.line.mark))) throw httpError(400, 'Linie in der Datei ungueltig');
  const c = newCourse({ ...src, name: `${src.name || 'Importierter Kurs'}` });
  if (c.line) c.line = { a: point(c.line.a), b: point(c.line.b), mark: point(c.line.mark) };
  if (c.finishLine && !(isPoint(c.finishLine.a) && isPoint(c.finishLine.b))) c.finishLine = null;
  if (c.course) {
    const marks = Array.isArray(c.course.marks) ? c.course.marks : [];
    if (marks.some((m) => !(isGate(m) || isPoint(m)))) throw httpError(400, 'Bojen in der Datei ungueltig');
    c.course = { marks: marks.map((m) => (isGate(m) ? { a: point(m.a), b: point(m.b) } : withRounding(m))), radiusM: Number(c.course.radiusM) || 250, exact: !!c.course.exact };
  }
  if (replaceId) {
    const old = courseById(replaceId);
    if (!old) throw httpError(404, 'Kurs unbekannt');
    c.id = old.id;
    state.courses[state.courses.indexOf(old)] = c;
    if (state.activeCourseId === c.id) activateCourse(c.id); else save();
    return c;
  }
  state.courses.push(c);
  activateCourse(c.id);
  return c;
}

function updateCourse(id, patch) {
  const c = courseById(id);
  if (!c) throw httpError(404, 'Kurs unbekannt');
  if (patch.name != null) c.name = String(patch.name).trim().slice(0, 80) || c.name;
  if (patch.description != null) c.description = String(patch.description).slice(0, 400);
  if (patch.region != null) c.region = regionIdOrEmpty(patch.region);
  if (patch.lapMode != null) { c.lapMode = normLapMode(patch.lapMode); if (c.lapMode === 'distance') c.laps = 1; }
  if (patch.startOnExtension != null) c.startOnExtension = patch.startOnExtension === true || patch.startOnExtension === 'true';
  if (patch.laps != null && c.lapMode !== 'distance') c.laps = Math.max(1, Math.min(10, parseInt(patch.laps, 10) || c.laps));
  if (patch.minLapSeconds != null) c.minLapSeconds = Math.max(10, parseInt(patch.minLapSeconds, 10) || c.minLapSeconds);
  if (patch.cutoffMinutes != null) c.cutoffMinutes = Math.min(24 * 60, Math.max(10, parseInt(patch.cutoffMinutes, 10) || c.cutoffMinutes));
  save();
  return c;
}

/** Kurs aktivieren: Linie und Bahnmarken des Kurses werden zur Arbeitskopie (Editor), neue Wettfahrten nutzen ihn als Vorgabe. */
function activateCourse(id) {
  const c = courseById(id);
  if (!c) throw httpError(404, 'Kurs unbekannt');
  state.activeCourseId = c.id;
  state.line = c.line ? JSON.parse(JSON.stringify(c.line)) : null;
  state.finishLine = c.finishLine ? JSON.parse(JSON.stringify(c.finishLine)) : null;
  state.course = c.course ? JSON.parse(JSON.stringify(c.course)) : null;
  save();
  return c;
}

function deleteCourse(id) {
  if (!courseById(id)) throw httpError(404, 'Kurs unbekannt');
  if (state.courses.length <= 1) throw httpError(409, 'Der letzte Kurs kann nicht geloescht werden');
  state.courses = state.courses.filter((c) => c.id !== id);
  if (state.activeCourseId === id) activateCourse(state.courses[0].id);
  if (state.liveCourseId === id) state.liveCourseId = null;
  for (const ev of state.events) {
    if (ev.courseId === id) ev.courseId = null;
    (ev.groups || []).forEach((g) => { if (g.courseId === id) g.courseId = null; });
  }
  save();
}

/**
 * Kurs auf der oeffentlichen Live-Karte aufschalten (courseId) oder abschalten (null). Unabhaengig vom Kurs, den die Wettfahrtleitung gerade bearbeitet
 * (aktiver Kurs): auf der Live-Karte erscheint nur, was die Wettfahrtleitung aufgeschaltet hat; Aenderungen am aufgeschalteten Kurs sind sofort sichtbar.
 */
/** Kurs fuer ein Event aufschalten (eventId) bzw. abschalten (courseId null); ohne eventId wie frueher global. */
function setEventCourse(eventId, courseId) {
  const ev = eventById(eventId);
  if (!ev) throw httpError(404, 'Event unbekannt');
  if (courseId && !courseById(courseId)) throw httpError(404, 'Kurs unbekannt');
  ev.courseId = courseId || null;
  save();
  return ev;
}

function setLiveCourse(courseId) {
  if (courseId === null || courseId === undefined || courseId === '') { state.liveCourseId = null; save(); return null; }
  const c = courseById(courseId);
  if (!c) throw httpError(404, 'Kurs unbekannt');
  state.liveCourseId = c.id;
  save();
  return c;
}

// ---------- Linie ----------

function setLine(line) {
  if (!line || !isPoint(line.a) || !isPoint(line.b) || !isPoint(line.mark)) {
    throw httpError(400, 'Linie braucht a, b und mark (je lat/lon)');
  }
  const candidate = { a: point(line.a), b: point(line.b), mark: point(line.mark) };
  if (!timing.prepareLine(candidate)) throw httpError(400, 'Linie ungueltig (zu kurz oder Referenzpunkt auf der Linie)');
  state.line = candidate;
  const ac = activeCourse();
  if (ac) ac.line = JSON.parse(JSON.stringify(candidate));
  save();
  return state.line;
}

/**
 * Ziellinie fuer die Langstrecke (eigene Linie, getrennt vom Start): { a, b, mark? } oder null (= Ziel ueber die Start-Linie). Die Referenz "mark" legt die
 * Kursseite fest (Seite, von der die Boote kommen); ohne Angabe gilt die LETZTE Boje des Kurses (siehe resolveFinishLine).
 */
function setFinishLine(line) {
  const ac = activeCourse();
  if (line === null) {
    state.finishLine = null;
    if (ac) ac.finishLine = null;
    save();
    return null;
  }
  if (!line || !isPoint(line.a) || !isPoint(line.b) || (line.mark != null && !isPoint(line.mark))) {
    throw httpError(400, 'Ziellinie braucht a und b (je lat/lon), optional mark');
  }
  const candidate = { a: point(line.a), b: point(line.b) };
  if (line.mark != null) candidate.mark = point(line.mark);
  const pj = timing.makeProjector((candidate.a.lat + candidate.b.lat) / 2, (candidate.a.lon + candidate.b.lon) / 2);
  const pa = pj(candidate.a);
  const pb = pj(candidate.b);
  if (Math.hypot(pb.x - pa.x, pb.y - pa.y) < 1) throw httpError(400, 'Ziellinie zu kurz (weniger als 1 m)');
  if (candidate.mark && !timing.prepareLine(candidate)) throw httpError(400, 'Ziellinie ungueltig (Referenzpunkt liegt auf der Linie)');
  state.finishLine = candidate;
  if (ac) ac.finishLine = JSON.parse(JSON.stringify(candidate));
  save();
  return state.finishLine;
}

/**
 * Ziellinie einer Wettfahrt mit Referenzpunkt (fuer timing.prepareLine): eingegebene Referenz, sonst die letzte Boje des Kurses (bei einem Tor deren Mitte).
 * Rueckgabe: Linie | null (keine eigene Ziellinie) | undefined (Ziellinie vorhanden, aber ohne Referenz und ohne Kurs-Bojen).
 */
function resolveFinishLine(race) {
  const f = race && race.finishLine;
  if (!f) return null;
  if (f.mark) return f;
  const marks = race.course && race.course.marks;
  if (!marks || !marks.length) return undefined;
  const last = marks[marks.length - 1];
  const mark = last.a && last.b ? { lat: (last.a.lat + last.b.lat) / 2, lon: (last.a.lon + last.b.lon) / 2 } : last;
  const line = { a: f.a, b: f.b, mark };
  return timing.prepareLine(line) ? line : undefined;
}

/**
 * Grobe Bojen-Strecke (in Fahrtreihenfolge fuer EINE Runde, ohne Start/Ziel-Linie). Die genauen Positionen findet das
 * System selbst aus den Logs der Boote (Wendepunkte in der Naehe der gezeichneten Punkte).
 */
const DEFAULT_RADIUS_M = 250;         // Standard-Suchradius (Rundkurs/Hin-und-zurueck)
const LONG_COURSE_RADIUS_M = 400;     // Langstrecke: man faehrt nicht so nah an die Boje; der alte Standardwert 250 wird dort als 400 gewertet
/** Wirksamer Radius der Bojenpruefung. Langstrecke: Standardwert 250 -> 400 m; jeder andere eingegebene Wert gilt unveraendert. */
function markRadius(race) {
  const r = (race.course && race.course.radiusM) || DEFAULT_RADIUS_M;
  return race.lapMode === 'distance' && r === DEFAULT_RADIUS_M ? LONG_COURSE_RADIUS_M : r;
}

function setCourse(marks, radiusM, exact) {
  if (marks === null) { state.course = null; const a0 = activeCourse(); if (a0) a0.course = null; save(); return null; }
  // Eintrag = einzelne Boje {lat, lon} oder Tor {a: {lat, lon}, b: {lat, lon}} (zwei Marken, Durchfahrt zaehlt)
  const isGate = (m) => m && isPoint(m.a) && isPoint(m.b);
  if (!Array.isArray(marks) || marks.length < 1 || marks.length > 20 || !marks.every((m) => isPoint(m) || isGate(m))) {
    throw httpError(400, 'Kurs braucht 1-20 Eintraege (Boje: lat/lon, Tor: a und b mit lat/lon)');
  }
  const r = Number.isFinite(radiusM) ? Math.min(1000, Math.max(30, radiusM)) : 250;
  // exact: Positionen sind von der Wettfahrtleitung eingegeben (genau) und werden NICHT aus den Logs verfeinert
  // Einzelne Bojen koennen eine Umrundungsrichtung tragen: 'port' = Boje an Backbord lassen (gegen den Uhrzeigersinn), 'starboard' = an Steuerbord (im Uhrzeigersinn)
  const withRounding = (m) => (m.rounding === 'port' || m.rounding === 'starboard' ? { ...point(m), rounding: m.rounding } : point(m));
  state.course = { marks: marks.map((m) => (isGate(m) ? { a: point(m.a), b: point(m.b) } : withRounding(m))), radiusM: r, exact: !!exact };
  const ac = activeCourse();
  if (ac) ac.course = JSON.parse(JSON.stringify(state.course));
  save();
  return state.course;
}

// ---------- Wettfahrten ----------

function getRace(id) {
  const r = state.races.find((x) => x.id === id);
  if (!r) throw httpError(404, 'Wettfahrt unbekannt');
  return r;
}

function assertEditable(race) {
  if (race.official) throw httpError(409, 'Wettfahrt ist offiziell freigegeben - erst zuruecknehmen');
}

const clone = (o) => (o ? JSON.parse(JSON.stringify(o)) : null);
const parseCutoff = (v, fallback) => Math.min(24 * 60, Math.max(10, parseInt(v, 10) || fallback));

/**
 * Wettfahrt anlegen. Geometrie (Linie, Bahnmarken) und Zaehlregeln kommen vom gewaehlten Kurs (courseId, sonst der aktive Kurs);
 * explizit angegebene Werte (Runden, Zielschluss, Modus, ...) ueberschreiben die Vorgaben des Kurses.
 * Mit startTs (auch in der Vergangenheit) wird sie sofort aus den vorhandenen Aufzeichnungen gewertet.
 */
function createRace({ name, laps, minLapSeconds, cutoffMinutes, startTs, lapMode, startOnExtension, courseId, auto, autoFrom, autoTo, handicap: hc, eventId, groupId }) {
  // Startgruppe des Events: bestimmt Kurs (falls keiner angegeben) und die gewerteten Klassen
  let group = null;
  if (groupId) {
    const ev = eventById(eventId);
    group = ev && (ev.groups || []).find((g) => g.id === groupId);
    if (!group) throw httpError(404, 'Startgruppe unbekannt');
    if (!courseId && group.courseId) courseId = group.courseId;
  }
  const c = (courseId && courseById(courseId)) || activeCourse() || newCourse();
  if (courseId && !courseById(courseId)) throw httpError(404, 'Kurs unbekannt');
  if (eventId && !eventById(eventId)) throw httpError(404, 'Event unbekannt');
  const pick = (v, fallback) => (v === undefined || v === null || v === '' ? fallback : v);
  const race = {
    id: genId(),
    name: String(name || `Wettfahrt ${state.races.length + 1}`).trim().slice(0, 60),
    eventId: eventId || null,
    groupId: group ? group.id : null,
    courseId: c.id,
    courseName: c.name,
    laps: normLapMode(pick(lapMode, c.lapMode)) === 'distance' ? 1 : Math.max(1, Math.min(10, parseInt(pick(laps, c.laps), 10) || 2)),
    minLapSeconds: Math.max(10, parseInt(pick(minLapSeconds, c.minLapSeconds), 10) || 120),
    cutoffMinutes: parseCutoff(pick(cutoffMinutes, c.cutoffMinutes), 180),
    lapMode: normLapMode(pick(lapMode, c.lapMode)),
    startOnExtension: pick(startOnExtension, c.startOnExtension) === true || pick(startOnExtension, c.startOnExtension) === 'true',
    startTs: null,
    auto: auto === true || auto === 'true',
    autoFrom: isNum(autoFrom) ? autoFrom : Date.now(),   // ab wann Positionen fuer die Start-Erkennung zaehlen
    autoTo: isNum(autoTo) ? autoTo : null,                 // bis wann (null = laufend); in der Vergangenheit = nachtraegliche Auswertung
    classStarts: {},                                       // automatisch erkannte Startzeiten je Klasse { classId: { ts, final, boats, early } }
    classEnds: {},                                         // automatisch erkanntes Ende je Klasse { classId: { ts, reason } }
    line: clone(c.line),
    finishLine: clone(c.finishLine),
    course: clone(c.course),
    overrides: {},
    official: false,
    // Wertungssystem (ein System pro Wettfahrt, nicht mischen); ohne Angabe DSV/100 wie bisher
    handicap: handicap.normalize(hc),
    createdAt: Date.now()
  };
  if (!race.auto && startTs != null && startTs !== '') {
    if (!isNum(startTs)) throw httpError(400, 'startTs ungueltig');
    if (!race.line) throw httpError(400, 'Zuerst Start-/Ziellinie festlegen');
    race.startTs = startTs;
  }
  state.races.push(race);
  save();
  return race;
}

/** Zielschluss einer Wettfahrt (ms): Durchgaenge danach zaehlen nicht mehr. */
function raceEnd(race) {
  if (race.auto) {
    const ends = Object.values(race.classStarts || {}).map((s) => s.ts + (race.cutoffMinutes || 180) * 60000);
    return ends.length ? Math.max(...ends) : null;
  }
  return race.startTs == null ? null : race.startTs + (race.cutoffMinutes || 180) * 60000;
}

/** Startzeit einer Klasse (ms): bei automatischer Erkennung die erkannte Klassen-Startzeit, sonst der gemeinsame Start. */
function classStart(race, classId) {
  if (race.auto) { const s = (race.classStarts || {})[classId]; return s ? s.ts : null; }
  return race.startTs;
}
const classCutoffTs = (race, start) => start + (race.cutoffMinutes || 180) * 60000;

/** Boote (trackerId -> classId) der Wettfahrt, nur mit gueltiger Klasse und bekanntem Tracker. */
function raceBoats(race) {
  return Object.entries(state.boats).filter(([id, b]) => boatInRace(race, b) && store.getTracker(id) && state.classes.some((c) => c.id === b.classId)).map(([id, b]) => ({ trackerId: id, classId: b.classId }));
}

/**
 * Automatische Start-Erkennung aktualisieren (nur Wettfahrten mit auto=true). Endgueltig erkannte Starts (final) bleiben stehen.
 * race.startTs wird auf den fruehesten Klassenstart gesetzt, damit die uebrige Oberflaeche (Anzeige "gestartet") unveraendert funktioniert.
 */
function refreshAuto(race, now = Date.now()) {
  if (!race.auto || race.official) return;
  const pl = timing.prepareLine(race.line);
  if (!pl) return;
  race.classStarts = race.classStarts || {};
  const upTo = Math.min(now, race.autoTo != null ? race.autoTo : now);
  const complete = race.autoTo != null && now >= race.autoTo;
  const boats = raceBoats(race);
  let changed = false;
  for (const cls of state.classes) {
    const cur = race.classStarts[cls.id];
    if (cur && cur.final) continue;
    const cands = {};
    for (const b of boats.filter((x) => x.classId === cls.id)) {
      const fixes = store.readHistoryCached(b.trackerId).filter((f) => f.ts >= race.autoFrom && f.ts <= upTo);
      cands[b.trackerId] = autostart.boatStartCandidates(pl, fixes, { minLapSeconds: race.minLapSeconds, startExtensionM: race.startOnExtension ? 400 : 0 });
    }
    const det = autostart.detectClassStart(cands, upTo, { complete, minLapSeconds: race.minLapSeconds });
    if (det.ts == null) {
      if (cur) { delete race.classStarts[cls.id]; changed = true; }
      continue;
    }
    const next = { ts: det.ts, final: det.final, boats: det.boats, early: det.early };
    if (JSON.stringify(cur) !== JSON.stringify(next)) { race.classStarts[cls.id] = next; changed = true; }
  }
  const starts = Object.values(race.classStarts).map((s) => s.ts);
  const first = starts.length ? Math.min(...starts) : null;
  if (race.startTs !== first) { race.startTs = first; changed = true; }
  if (changed) { save(); liveCache.delete(race.id); }
}

/**
 * Ende je Klasse festhalten: alle gestarteten Boote im Ziel (Zeit des letzten) oder Zielschluss erreicht.
 * meta: [{ classId, started, status, finishTs }] aus der Auswertung.
 */
function refreshEnds(race, meta, now = Date.now()) {
  if (!race.auto || race.official) return;
  race.classEnds = race.classEnds || {};
  let changed = false;
  for (const cls of state.classes) {
    const cs = (race.classStarts || {})[cls.id];
    if (!cs || !cs.final || race.classEnds[cls.id]) continue;
    const mine = meta.filter((m) => m.classId === cls.id && m.started);
    let end = null;
    if (now >= classCutoffTs(race, cs.ts)) end = { ts: classCutoffTs(race, cs.ts), reason: 'Zielschluss' };
    else if (mine.length && mine.every((m) => m.status === 'FIN' && m.finishTs != null)) end = { ts: Math.max(...mine.map((m) => m.finishTs)), reason: 'alle im Ziel' };
    if (end) { race.classEnds[cls.id] = end; changed = true; }
  }
  if (changed) { save(); liveCache.delete(race.id); }
}

/** Phase einer Klasse: WAIT (kein Start erkannt), STARTING (Start erkannt, noch nicht endgueltig), RACING, DONE. */
/**
 * Regelmaessig aufrufen (index.js): wertet automatische Wettfahrten aus, damit Start und Ende auch ohne Zuschauer erkannt werden
 * (die Wettfahrt erscheint dann von selbst als gestartet bzw. beendet). Nur bis 24 h nach Scharfstellung und nur solange nicht alle Klassen beendet sind.
 */
function tickAuto(now = Date.now()) {
  for (const race of state.races) {
    if (!race.auto || race.official || !race.line || race.archive) continue;
    if (now > (race.autoFrom || 0) + 24 * 3600000) continue;
    const cls = state.classes.filter((c) => raceBoats(race).some((b) => b.classId === c.id));
    if (cls.length && cls.every((c) => (race.classEnds || {})[c.id])) continue;
    computeResults(race, now);
  }
}

function classPhase(race, classId) {
  const cs = (race.classStarts || {})[classId];
  if (!cs) return 'WAIT';
  if ((race.classEnds || {})[classId]) return 'DONE';
  return cs.final ? 'RACING' : 'STARTING';
}

function autoClasses(race) {
  return state.classes.filter((c) => raceBoats(race).some((b) => b.classId === c.id)).map((c) => {
    const cs = (race.classStarts || {})[c.id] || null;
    const ce = (race.classEnds || {})[c.id] || null;
    return { classId: c.id, name: c.name, phase: classPhase(race, c.id), startTs: cs ? cs.ts : null, startFinal: !!(cs && cs.final), startBoats: cs ? cs.boats.length : 0, early: cs ? cs.early.length : 0, endTs: ce ? ce.ts : null, endReason: ce ? ce.reason : null };
  });
}

/** Linie und Kurs der Wettfahrt auf die aktuell gespeicherten Werte setzen (fuer nachtraegliche Wettfahrten). */
function applyGeometry(id, { line = true, course = true, courseId } = {}) {
  const race = getRace(id);
  assertEditable(race);
  const c = (courseId && courseById(courseId)) || courseById(race.courseId) || activeCourse();
  if (c) { race.courseId = c.id; race.courseName = c.name; }
  if (line) { race.line = clone(c ? c.line : state.line); race.finishLine = clone(c ? c.finishLine : state.finishLine); }
  if (course) race.course = clone(c ? c.course : state.course);
  save();
  return race;
}

function updateRace(id, patch) {
  const race = getRace(id);
  assertEditable(race);
  if (patch.name != null) race.name = String(patch.name).trim().slice(0, 60) || race.name;
  if (patch.laps != null && race.lapMode !== 'distance') race.laps = Math.max(1, Math.min(10, parseInt(patch.laps, 10) || race.laps));
  if (patch.minLapSeconds != null) race.minLapSeconds = Math.max(10, parseInt(patch.minLapSeconds, 10) || race.minLapSeconds);
  if (patch.startOnExtension != null) race.startOnExtension = patch.startOnExtension === true || patch.startOnExtension === 'true';
  if (patch.lapMode != null) { race.lapMode = normLapMode(patch.lapMode); if (race.lapMode === 'distance') race.laps = 1; }
  if (patch.auto != null) { race.auto = patch.auto === true || patch.auto === 'true'; if (race.auto) { race.classStarts = {}; race.classEnds = {}; race.startTs = null; race.autoFrom = isNum(patch.autoFrom) ? patch.autoFrom : Date.now(); } }
  if (patch.cutoffMinutes != null) race.cutoffMinutes = parseCutoff(patch.cutoffMinutes, race.cutoffMinutes || 180);
  // In ein anderes Event verschieben (null = ohne Event): gewertet werden danach die Boote dieses Events
  if (patch.eventId !== undefined) {
    if (patch.eventId && !eventById(patch.eventId)) throw httpError(404, 'Event unbekannt');
    race.eventId = patch.eventId || null; race.groupId = null; race.classStarts = race.auto ? {} : race.classStarts; race.classEnds = race.auto ? {} : race.classEnds; liveCache.delete(race.id);
  }
  // Wertungssystem aendern: Ergebnisse, Live-Rangliste und CSV rechnen beim naechsten Abruf neu (wie bei geaenderten Yardstickzahlen).
  if (patch.handicap != null) { race.handicap = handicap.normalize(patch.handicap); liveCache.delete(race.id); }
  save();
  return race;
}

function deleteRace(id) {
  const race = getRace(id);
  assertEditable(race);
  state.races = state.races.filter((r) => r.id !== id);
  try { fs.unlinkSync(archiveFile(id)); } catch (e) { /* keine anonymisierten Spuren */ }
  save();
}

/** Startsignal setzen (ts in ms, Standard: jetzt). Uebernimmt die aktuelle Linie. */
function startRace(id, ts) {
  const race = getRace(id);
  assertEditable(race);
  const t = isNum(ts) ? ts : Date.now();
  // Geometrie des Kurses dieser Wettfahrt in der aktuellen Fassung uebernehmen (Aenderungen am Kurs vor dem Start gelten)
  const src = courseById(race.courseId);
  if (src && src.line) { race.line = clone(src.line); race.course = clone(src.course); }
  if (!race.line) throw httpError(400, 'Zuerst Start-/Ziellinie festlegen');
  race.auto = false;                           // manueller Start gilt fuer alle Klassen und ersetzt die automatische Erkennung
  race.startTs = t;
  save();
  return race;
}

function clearStart(id) {
  const race = getRace(id);
  assertEditable(race);
  race.startTs = null;
  race.classStarts = {};
  race.classEnds = {};
  save();
  return race;
}

/** Manuelle Korrektur durch die Wettfahrtleitung: Status, Zielzeit, Zeitstrafe, Bemerkung. */
function setOverride(raceId, trackerId, o) {
  const race = getRace(raceId);
  assertEditable(race);
  if (!store.getTracker(trackerId)) throw httpError(404, 'Tracker unbekannt');
  const ov = {};
  if (o.status) {
    if (!STATUS_CODES.includes(o.status)) throw httpError(400, 'Statuscode ungueltig');
    ov.status = o.status;
  }
  if (o.finishTs != null && o.finishTs !== '') {
    if (!isNum(o.finishTs)) throw httpError(400, 'finishTs ungueltig');
    ov.finishTs = o.finishTs;
  }
  if (o.penaltySec) {
    if (!isNum(o.penaltySec) || o.penaltySec < 0) throw httpError(400, 'Zeitstrafe ungueltig');
    ov.penaltySec = o.penaltySec;
  }
  if (o.note) ov.note = String(o.note).slice(0, 200);
  if (Object.keys(ov).length) race.overrides[trackerId] = ov;
  else delete race.overrides[trackerId];
  save();
  return race;
}

function setOfficial(id, official) {
  const race = getRace(id);
  if (official && race.startTs == null) throw httpError(400, 'Wettfahrt hat keinen Start');
  race.official = !!official;
  race.officialAt = official ? Date.now() : null;
  // Freigeben friert Teilnehmer, Klassen und Yardstickzahlen ein; Zuruecknehmen loest das (beim erneuten Freigeben gilt der dann aktuelle Stand)
  if (race.official) freezeRace(race); else delete race.frozen;
  save();
  return race;
}

/**
 * Teilnehmerliste einer Wettfahrt einfrieren (28.11.2026): je Tracker Segelnummer, Steuermann, Klasse und die Yardstickzahl der Liste der
 * Wettfahrt. Grund: ÖSV-Regulativ und Swiss-Sailing-Reglement verlangen dieselbe Zahl fuer die ganze Serie bzw. Saison - und ein
 * freigegebenes Ergebnis darf sich nicht aendern, nur weil spaeter jemand eine Zahl korrigiert, eine Liste neu importiert, ein Boot
 * umregistriert oder Klassen zusammenlegt. Vorher rechnete auch eine freigegebene Wettfahrt immer mit den aktuellen Zahlen.
 * Eine Serie (mehrere Wettfahrten mit gemeinsamer Zahl) gibt es im System nicht; eingefroren wird je Wettfahrt beim Freigeben.
 */
function freezeRace(race) {
  const list = handicap.normalize(race.handicap).list;
  const boats = {};
  for (const [trackerId, b] of Object.entries(state.boats)) {
    const cls = state.classes.find((c) => c.id === b.classId);
    if (!store.getTracker(trackerId) || !cls || !boatInRace(race, b)) continue;
    boats[trackerId] = { sailNo: b.sailNo, helm: b.helm, classId: cls.id, className: cls.name, yardstick: handicap.yardstickFor(cls, list) };
  }
  race.frozen = { at: Date.now(), boats };
}

/**
 * Teilnehmer einer Wettfahrt: freigegeben = eingefrorene Liste, sonst die aktuelle Registrierung mit den aktuellen Zahlen.
 * Je Eintrag { trackerId, sailNo, helm, classId, className, yardstick, yardstickNow } (yardstickNow nur bei eingefrorenen: heutige Zahl).
 */
function roster(race) {
  const list = handicap.normalize(race.handicap).list;
  const now = (classId) => handicap.yardstickFor(state.classes.find((c) => c.id === classId), list);
  if (race.official && race.frozen) {
    return Object.entries(race.frozen.boats).filter(([id]) => store.getTracker(id))
      .map(([trackerId, f]) => ({ trackerId, ...f, yardstickNow: now(f.classId) }));
  }
  return Object.entries(state.boats).filter(([, b]) => boatInRace(race, b)).map(([trackerId, b]) => {
    const cls = state.classes.find((c) => c.id === b.classId);
    return cls && store.getTracker(trackerId) ? { trackerId, sailNo: b.sailNo, helm: b.helm, classId: cls.id, className: cls.name, yardstick: handicap.yardstickFor(cls, list) } : null;
  }).filter(Boolean);
}

// Bestand: vor dem 28.11.2026 freigegebene Wettfahrten haben noch keine eingefrorene Liste - jetzt mit dem aktuellen Stand nachholen
// (genau die Zahlen, mit denen sie bisher angezeigt wurden), damit sie sich ab jetzt nicht mehr aendern.
if (state.races.some((r) => r.official && !r.frozen)) { for (const r of state.races) if (r.official && !r.frozen) freezeRace(r); save(); }

// ---------- Auswertung ----------

/** Nur die Positionen im Zeitfenster der Wettfahrt (15 min vor Start bis kurz nach Zielschluss). */
function windowFixes(fixes, race, start = race.startTs) {
  const from = start - 15 * 60000;
  const to = classCutoffTs(race, start) + 5 * 60000;
  return fixes.filter((f) => f.ts >= from && f.ts <= to);
}

function computeResults(race, now = Date.now()) {
  // Nach der Loeschfrist sind Spuren und Tracker weg: dann gilt das beim Loeschen gespeicherte Ergebnis (bleibt dauerhaft sichtbar)
  if (race.archive) return clone(race.archive.results);
  refreshAuto(race, now);
  const hc = handicap.describe(race.handicap);
  const base = {
    race: {
      id: race.id, name: race.name, laps: race.laps, startTs: race.startTs,
      official: race.official, officialAt: race.officialAt || null, auto: !!race.auto, classes: race.auto ? autoClasses(race) : [],
      handicap: hc, frozenAt: race.official && race.frozen ? race.frozen.at : null
    },
    entries: []
  };
  if (race.startTs == null) return base;

  const pl = timing.prepareLine(race.line);
  const distance = race.lapMode === 'distance';
  const finishLine = resolveFinishLine(race);          // null = Ziel ueber die Start-Linie, undefined = Ziellinie ohne Referenz
  const finishPl = finishLine ? timing.prepareLine(finishLine) : null;
  const entries = [];
  const meta = [];
  for (const boat of roster(race)) {
    const { trackerId } = boat;
    const tracker = store.getTracker(trackerId);
    const cls = { id: boat.classId, name: boat.className };
    const ov = race.overrides[trackerId] || {};
    const cStart = classStart(race, cls.id);                       // Startzeit dieser Klasse (null = Klasse noch nicht gestartet)
    const cEnd = cStart == null ? null : classCutoffTs(race, cStart);

    const fixes = pl && cStart != null ? windowFixes(store.readHistoryCached(trackerId), race, cStart) : [];
    const a = pl && cStart == null
      ? { status: 'DNS', laps: [], finishTs: null, elapsedSec: null, uncertaintyMs: null, warnings: ['Klasse noch nicht gestartet'] }
      : pl
      ? timing.analyzeBoat(pl, fixes, { ...race, startTs: cStart, endTs: cEnd, finishPl })
      : { status: 'DNS', laps: [], finishTs: null, elapsedSec: null, uncertaintyMs: null, warnings: ['Keine Linie definiert'] };
    if (finishLine === undefined) a.warnings = a.warnings.concat('Ziellinie hat keine Referenz (Kursseite): Referenzpunkt eingeben oder Bojen festlegen');
    // Langstrecke: Bojen der Reihe nach pruefen (Start-Durchgang bis Ziel bzw. Zielschluss); fehlende werden gemeldet, ohne die Wertung zu aendern
    let markResults = null;
    if (distance && pl && a.startPassTs && race.course && race.course.marks && race.course.marks.length) {
      markResults = courseLib.checkMarks({
        pl, fixes, approxMarks: race.course.marks, startPassTs: a.startPassTs, endTs: a.finishTs || cEnd, options: { radiusM: markRadius(race) }
      }).map((m) => ({ n: m.k + 1, ts: m.t, passOnly: m.passOnly, inOrder: m.inOrder, rounding: m.rounding, side: m.side, wrongSide: m.wrongSide, closestM: m.closestM }));
      const missing = markResults.filter((m) => m.ts == null).map((m) => m.n);
      if (missing.length) {
        const near = markResults.filter((m) => m.ts == null && m.closestM != null).map((m) => `Boje ${m.n}: ${m.closestM} m`).join(', ');
        a.warnings = a.warnings.concat(`Boje ${missing.join(', ')} nicht gerundet/passiert (Radius ${markRadius(race)} m${near ? `; naechste Annaeherung ${near}` : ''}) - bitte pruefen`);
      }
      const SIDE = { port: 'an Backbord', starboard: 'an Steuerbord' };
      markResults.filter((m) => m.wrongSide).forEach((m) => {
        a.warnings = a.warnings.concat(`Boje ${m.n} ${SIDE[m.side]} gelassen, verlangt ist ${SIDE[m.rounding]} (falsche Umrundungsrichtung) - bitte pruefen`);
      });
      const wrongOrder = markResults.filter((m) => m.ts != null && !m.inOrder).map((m) => m.n);
      if (wrongOrder.length) a.warnings = a.warnings.concat(`Boje ${wrongOrder.join(', ')} wurde vor einer frueheren Boje gerundet (falsche Reihenfolge) - bitte pruefen`);
    }

    let { status, finishTs, elapsedSec } = a;
    const warnings = a.warnings.slice();
    if (ov.finishTs != null) {
      finishTs = ov.finishTs;
      elapsedSec = (finishTs - cStart) / 1000;
      status = 'FIN';
      warnings.push('Zielzeit manuell gesetzt');
    }
    if (ov.status) status = ov.status;

    // Datenqualitaet (nur Warnung, aendert weder Status noch Zeit noch Rang): Zeitfenster Start-Durchgang bis Ziel bzw. Zielschluss
    // (bei laufender Wettfahrt bis jetzt). Gemessen wird am GPS-Ziel (a.finishTs), nicht an einer manuell gesetzten Zielzeit -
    // gerade dann will die Wettfahrtleitung sehen, wie gut die Spur war.
    let q = null;
    if (pl && cStart != null) {
      const startPass = a.startCrossingTs ?? a.startPassTs ?? null;
      const from = startPass ?? cStart;
      const to = a.finishTs ?? Math.min(cEnd, now);
      const events = [];
      if (startPass != null) events.push({ label: 'Start', ts: startPass });
      (a.laps || []).forEach((l) => { if (l.ts !== a.finishTs) events.push({ label: `Runde ${l.n}`, ts: l.ts }); });
      if (a.finishTs != null) events.push({ label: 'Ziel', ts: a.finishTs });
      (markResults || []).forEach((m) => { if (m.ts != null) events.push({ label: `Boje ${m.n}`, ts: m.ts }); });
      q = quality.boatQuality({ fixesRaw: fixes, from, to, events });
      // Ohne jede Position steht schon "Keine GPS-Daten ab dem Start" in den Warnungen; kein zweiter Satz dazu.
      const qw = q.metrics.pointsRaw > 0 ? quality.qualityWarning(q) : null;
      if (qw) warnings.push(qw);
    }

    // Zahl aus der Liste des Wertungssystems der Wettfahrt. Fehlt sie: keine berechnete Zeit, kein Rang, deutliche Warnung -
    // bewusst kein Zurueckfallen auf eine andere Liste (das wuerde Boote nach unterschiedlichen Massstaeben werten, ohne dass es auffaellt).
    // Freigegeben: Zahl vom Zeitpunkt der Freigabe (eingefroren); weicht die heutige ab, steht das als Hinweis dabei
    const ys = boat.yardstick;
    if ('yardstickNow' in boat && boat.yardstickNow !== ys) warnings.push(`Yardstickzahl beim Freigeben eingefroren: ${ys ?? 'keine'} (heute in der Liste: ${boat.yardstickNow ?? 'keine'})`);
    if (ys == null) warnings.push(`Klasse ${cls.name} hat keine Yardstickzahl für ${hc.listLabel} - keine berechnete Zeit, bitte Zahl in der Yardstick-Liste ergänzen`);
    let correctedSec = null;
    if (status === 'FIN' && elapsedSec != null && ys != null) {
      correctedSec = timing.correctedSeconds(elapsedSec, ys, hc.factor) + (ov.penaltySec || 0);
    }
    meta.push({ classId: cls.id, started: (a.startCrossingTs ?? a.startPassTs ?? null) != null, status, finishTs });
    entries.push({
      trackerId,
      name: tracker.name,
      color: tracker.color,
      sailNo: boat.sailNo,
      helm: boat.helm,
      className: cls.name,
      yardstick: ys,                                   // Zahl der Liste dieser Wettfahrt (null = fehlt)
      status,
      laps: a.laps.map((l) => ({ n: l.n, ts: l.ts, lapSeconds: l.lapSeconds })),
      finishTs,
      elapsedSec,
      correctedSec,
      penaltySec: ov.penaltySec || 0,
      uncertaintyMs: ov.finishTs != null ? null : a.uncertaintyMs,
      note: ov.note || '',
      lapInfo: a.lapInfo || null,
      startCrossingTs: a.startCrossingTs ?? a.startPassTs ?? null,
      marks: markResults,
      quality: q,
      warnings
    });
  }
  refreshEnds(race, meta, now);
  if (race.auto) base.race.classes = autoClasses(race);
  timing.rankEntries(entries);
  const order = (e) => (e.rank != null ? e.rank : 1e6);
  entries.sort((x, y) => order(x) - order(y) || x.name.localeCompare(y.name, 'de'));
  base.entries = entries;
  return base;
}

function toCsv(results) {
  const fmt = (s) => {
    if (s == null) return '';
    const t = Math.round(s);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  // Kopf mit dem Wertungssystem: eine Ergebnisliste ohne Angabe, nach welcher Liste und mit welchem Faktor gerechnet wurde, ist nicht nachpruefbar.
  const hc = (results.race && results.race.handicap) || handicap.describe(null);
  const rows = [
    ['Wettfahrt', results.race ? results.race.name : ''],
    ['Wertung', hc.label],
    [],
    ['Rang', 'Segelnr', 'Boot', 'Steuermann', 'Klasse', `YS (${hc.listLabel})`, 'Status', 'Gesegelte Zeit', 'Berechnete Zeit', 'Bemerkung']
  ];
  for (const e of results.entries) {
    rows.push([e.rank ?? '', e.sailNo, e.name, e.helm, e.className, e.yardstick ?? 'fehlt', e.status,
      fmt(e.elapsedSec), fmt(e.correctedSec), e.note]);
  }
  return '﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n') + '\r\n';
}

const liveShape = (c) => ({ id: c.id, name: c.name, line: c.line || null, finishLine: c.finishLine || null, marks: (c.course && c.course.marks) || [], lapMode: c.lapMode, laps: c.laps });
/**
 * Kurse, die auf der Live-Karte eines Events gezeigt werden: { eventId: [{ groupId, groupName, course }] }.
 * Ein Kurs je Event (ev.courseId) und je Startgruppe ein eigener. Events ohne eigenen Kurs zeigen den frueher global aufgeschalteten (liveCourseId).
 */
function eventCourses() {
  const out = {};
  const fallback = courseById(state.liveCourseId);
  for (const ev of state.events) {
    const list = [];
    // Cup: Kurs in beide Richtungen fahrbar, jede Linie ist je nach Richtung Start oder Ziel (Karte beschriftet beide mit "Start / Ziel")
    const cup = eventKind(ev) === 'cup';
    const main = courseById(ev.courseId);
    if (main) list.push({ groupId: null, groupName: null, cup, course: liveShape(main) });
    for (const g of ev.groups || []) { const c = courseById(g.courseId); if (c) list.push({ groupId: g.id, groupName: g.name, cup, course: liveShape(c) }); }
    if (!list.length && fallback) list.push({ groupId: null, groupName: null, cup, course: liveShape(fallback) });
    out[ev.id] = list;
  }
  return out;
}

function publicState() {
  return {
    classes: state.classes,
    boats: state.boats,
    line: state.line,
    finishLine: state.finishLine,
    course: state.course,
    courses: state.courses,
    regions: allRegions().filter((r) => state.courses.some((c) => c.region === r.id)),
    activeCourseId: state.activeCourseId,
    liveCourseId: state.liveCourseId || null,
    // Events oeffentlich nur mit Name (der Anmelde-Schluessel bleibt bei der Wettfahrtleitung)
    events: state.events.map((e) => ({ id: e.id, name: e.name, startDate: e.startDate || null, endDate: e.endDate || null, createdAt: e.createdAt, courseId: e.courseId || null, windDeg: e.windDeg == null ? null : e.windDeg, icon: e.icon || 'boat', groups: (e.groups || []).map((g) => ({ id: g.id, name: g.name, classIds: g.classIds || [], courseId: g.courseId || null })) })),
    eventCourses: eventCourses(),
    liveCourse: (() => { const c = courseById(state.liveCourseId); return c ? liveShape(c) : null; })(),
    cups: publicCups(),
    races: state.races.map((r) => ({
      id: r.id, name: r.name, eventId: r.eventId || null, groupId: r.groupId || null, courseId: r.courseId || null, courseName: r.courseName || null, laps: r.laps, minLapSeconds: r.minLapSeconds, cutoffMinutes: r.cutoffMinutes || 180,
      lapMode: r.lapMode || 'bounce', startOnExtension: r.startOnExtension === true, startTs: r.startTs, official: r.official, auto: !!r.auto, autoFrom: r.autoFrom || null, autoTo: r.autoTo || null, classes: r.auto ? autoClasses(r) : [], overrides: r.overrides, hasLine: !!r.line, hasFinishLine: !!r.finishLine, hasCourse: !!r.course,
      handicap: handicap.describe(r.handicap)
    })),
    // Fuer die Oberflaeche: verfuegbare Wertungssysteme und Listen mit Vorbelegung und Hinweisen (eine Quelle fuer Server und Browser)
    handicapSystems: Object.entries(handicap.SYSTEMS).map(([id, s]) => ({ id, label: s.label, factor: s.factor, list: s.lists[0], lists: s.lists, provisional: !!s.provisional, note: s.note || null })),
    yardstickLists: Object.entries(handicap.LISTS).map(([id, l]) => ({ id, label: l.label, short: l.short }))
  };
}

// ---------- Live-Rangliste ----------

const LIVE_TTL_MS = 3000;
const liveCache = new Map();

/** Laeuft die Wettfahrt gerade (Start gesetzt, noch nicht Zielschluss, nicht offiziell abgeschlossen)? */
function isRunning(race, now = Date.now()) {
  if (race.auto) {
    return !race.official && Object.entries(race.classStarts || {}).some(([id, s]) => !(race.classEnds || {})[id] && now < classCutoffTs(race, s.ts));
  }
  return race.startTs != null && !race.official && now < raceEnd(race);
}

function computeLive(race, now = Date.now()) {
  const from = race.startTs - 15 * 60000;
  const hc = handicap.describe(race.handicap);
  const boats = [];
  for (const [trackerId, boat] of Object.entries(state.boats)) {
    const tracker = store.getTracker(trackerId);
    const cls = state.classes.find((c) => c.id === boat.classId);
    if (!tracker || !cls || !boatInRace(race, boat)) continue;
    boats.push({
      // yardstick: Zahl der Liste dieser Wettfahrt; null = fehlt -> liveRanking rechnet weder Zeit noch Prognose (kein Rang)
      trackerId, name: tracker.name, sailNo: boat.sailNo, helm: boat.helm, className: cls.name, yardstick: handicap.yardstickFor(cls, hc.list), classId: cls.id,
      color: tracker.color,
      fixes: store.readHistoryCached(trackerId).filter((f) => f.ts >= from && f.ts <= now)
    });
  }
  const mkRace = (startTs) => ({
    startTs, laps: race.laps, minLapSeconds: race.minLapSeconds, endTs: startTs == null ? null : classCutoffTs(race, startTs), lapMode: race.lapMode || 'bounce', startOnExtension: race.startOnExtension === true,
    finishLine: resolveFinishLine(race) || null,
    handicapFactor: hc.factor
  });
  const opts = race.course ? { radiusM: markRadius(race), exact: !!race.course.exact } : {};
  const rank = (args) => courseLib.liveRanking({ line: race.line, approxMarks: race.course ? race.course.marks : [], now, options: opts, ...args });

  let ranking;
  if (!race.auto) {
    ranking = rank({ race: mkRace(race.startTs), boats });
  } else {
    // Jede Klasse hat ihre eigene Startzeit: pro Klasse rechnen, danach zusammenfuehren und neu nach berechneter Zeit ordnen
    const parts = [];
    const waiting = [];
    for (const cls of state.classes) {
      const group = boats.filter((b) => b.classId === cls.id);
      if (!group.length) continue;
      const cs = classStart(race, cls.id);
      if (cs == null) { waiting.push(...group); continue; }
      parts.push(rank({ race: mkRace(cs), boats: group.map((b) => ({ ...b, fixes: b.fixes.filter((f) => f.ts >= cs - 15 * 60000) })) }));
    }
    const head = parts[0] || rank({ race: mkRace(null), boats: [] });
    ranking = { ...head, entries: parts.flatMap((x) => x.entries) };
    ranking.entries.push(...waiting.map((b) => ({
      trackerId: b.trackerId, name: b.name, sailNo: b.sailNo, helm: b.helm, className: b.className, yardstick: b.yardstick,
      status: 'PRESTART', lapsDone: 0, lapNow: 1, lapUncertain: false, marksDone: 0, progressM: 0, progressPct: 0, elapsedSec: null,
      correctedSec: null, projectedCorrectedSec: null, rank: null, gapCorrectedSec: null, gapM: null, speedKn: null, lastFixAgeSec: null
    })));
    const time = (e) => (e.status === 'FIN' ? e.correctedSec : e.projectedCorrectedSec);
    const ranked = ranking.entries.filter((e) => time(e) != null).sort((x, y) => time(x) - time(y));
    ranking.entries.forEach((e) => { e.rank = null; e.gapCorrectedSec = null; });
    ranked.forEach((e, i) => { e.rank = i + 1; e.gapCorrectedSec = time(e) - time(ranked[0]); });
    ranking.leaderId = ranked.length ? ranked[0].trackerId : null;
    courseLib.addNeighbors(ranking.entries);                       // Nachbarn ueber alle Klassen neu bestimmen
    ranking.entries.sort((x, y) => (x.rank ?? 1e6) - (y.rank ?? 1e6) || y.progressM - x.progressM || x.name.localeCompare(y.name, 'de'));
    ranking.elapsedSec = race.startTs == null ? null : Math.max(0, (now - race.startTs) / 1000);
  }
  const colors = Object.fromEntries(boats.map((b) => [b.trackerId, b.color]));
  ranking.entries.forEach((e) => { e.color = colors[e.trackerId]; });
  return {
    race: { id: race.id, name: race.name, laps: race.laps, startTs: race.startTs, official: race.official, running: isRunning(race, now), auto: !!race.auto, classes: race.auto ? autoClasses(race) : [], handicap: hc },
    ...ranking
  };
}

/**
 * Ansicht einer Wettfahrt fuer die Live-Karte: Kurs-Stand der Wettfahrt, Spuren der registrierten Boote im Zeitfenster der Wettfahrt
 * (15 min vor dem Klassen-Start bis Zielschluss + 5 min, bei laufender Wettfahrt bis jetzt), auf max Punkte je Boot ausgeduennt.
 * Die Zuordnung der Spuren ergibt sich aus Zeitfenster und Registrierung; es werden keine Daten kopiert.
 */
function raceView(id, { max = 3000, now = Date.now() } = {}) {
  const race = getRace(id);
  if (race.archive) {
    // Nach der Loeschfrist: nur noch die anonymisierten Spuren ("Soling 1", "Soling 2" ...), ohne Segelnummer und Name
    const tracks = race.archive.tracks ? (store.loadJson(archiveFile(race.id), {}).tracks || []) : [];
    const boats = tracks.map((t, i) => ({ trackerId: `anon${i + 1}`, name: t.label, color: t.color, sailNo: '', helm: '', className: t.className, startTs: t.startTs, points: t.points, anonymous: true }));
    const all = boats.flatMap((b) => [b.points[0].ts, b.points[b.points.length - 1].ts]);
    return { race: { id: race.id, name: race.name, startTs: race.startTs, official: race.official, running: false, auto: !!race.auto, lapMode: race.lapMode || 'bounce', laps: race.laps, classes: [], archived: race.archive.at, anonymous: true },
      course: { line: race.line || null, finishLine: race.finishLine || null, marks: (race.course && race.course.marks) || [], radiusM: null },
      window: all.length ? { from: Math.min(...all), to: Math.max(...all) } : null, boats };
  }
  refreshAuto(race, now);
  const cutoffMs = (race.cutoffMinutes || 180) * 60000;
  const out = {
    race: { id: race.id, name: race.name, startTs: race.startTs, official: race.official, running: isRunning(race, now), auto: !!race.auto, lapMode: race.lapMode || 'bounce', laps: race.laps, classes: race.auto ? autoClasses(race) : [] },
    course: { line: race.line || null, finishLine: resolveFinishLine(race) || race.finishLine || null, marks: (race.course && race.course.marks) || [], radiusM: race.course ? markRadius(race) : null },
    window: null,
    boats: []
  };
  if (race.startTs == null) return out;
  const to = Math.min(now, (raceEnd(race) || race.startTs + cutoffMs) + 5 * 60000);
  out.window = { from: race.startTs - 15 * 60000, to };
  for (const b of roster(race)) {
    const tracker = store.getTracker(b.trackerId);
    const cls = { name: b.className };
    const boat = b;
    const start = classStart(race, b.classId) ?? race.startTs;
    const from = start - 15 * 60000;
    const pts = timing.normalizeFixes(store.readHistoryCached(b.trackerId).filter((f) => f.ts >= from && f.ts <= to));   // ohne schlechte Genauigkeit und Rauschen
    if (!pts.length) continue;
    const step = Math.max(1, Math.ceil(pts.length / max));
    const thin = pts.filter((_, i) => i % step === 0 || i === pts.length - 1)
      .map((f) => ({ ts: f.ts, lat: f.lat, lon: f.lon, speed: f.speed ?? null }));
    out.boats.push({ trackerId: b.trackerId, name: tracker.name, color: tracker.color, sailNo: boat.sailNo, helm: boat.helm, className: cls.name, startTs: start, points: thin });
  }
  return out;
}

/**
 * Best-of einer Wettfahrt: schnellstes Boot (gesegelt/berechnet), hoechste Geschwindigkeit und Durchschnittsgeschwindigkeit, kuerzeste/laengste Strecke.
 * Strecke und Tempo zaehlen vom Start-Durchgang bis zum Ziel (nur Boote im Ziel); Tempo aus den Positionen (10-s-Fenster, Ausreisser-sicher),
 * weil nicht jede Quelle (LoRa-Tracker) eine Geschwindigkeit mitschickt.
 */
function raceStats(id, now = Date.now()) {
  const race = getRace(id);
  if (race.archive) return clone(race.archive.stats || { race: { id: race.id, name: race.name, startTs: race.startTs }, awards: [], boats: [], quality: {} });
  const res = computeResults(race, now);
  const out = { race: { id: race.id, name: race.name, startTs: race.startTs, handicap: res.race.handicap }, awards: [], boats: [], quality: {} };
  if (race.startTs == null) return out;
  // Datenqualitaet aller Boote (auch nicht im Ziel) fuer die Boots-Details der Live-Karte; die Live-Rangliste selbst rechnet sie nicht
  // (alle 5 s, waere zu teuer), das Best-of wird ohnehin aus computeResults geladen.
  for (const e of res.entries) if (e.quality) out.quality[e.trackerId] = { level: e.quality.level, reasons: e.quality.reasons, source: e.quality.source };
  const KN = 1.9438445;
  const metres = (a, b) => Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));
  for (const e of res.entries) {
    if (e.status !== 'FIN' || e.finishTs == null) continue;
    const t0 = e.startCrossingTs != null ? e.startCrossingTs : e.finishTs - e.elapsedSec * 1000;
    const fixes = timing.normalizeFixes(store.readHistoryCached(e.trackerId).filter((f) => f.ts >= t0 - 15000 && f.ts <= e.finishTs + 15000))
      .filter((f) => f.ts >= t0 && f.ts <= e.finishTs);
    if (fixes.length < 2) continue;
    let dist = 0;
    for (let i = 1; i < fixes.length; i += 1) dist += metres(fixes[i - 1], fixes[i]);
    let maxMs = 0;
    for (let i = 0, j = 0; i < fixes.length; i += 1) {
      while (j < fixes.length - 1 && fixes[j].ts - fixes[i].ts < 10000) j += 1;
      const dt = (fixes[j].ts - fixes[i].ts) / 1000;
      if (dt >= 8) maxMs = Math.max(maxMs, metres(fixes[i], fixes[j]) / dt);
    }
    const sailedSec = (e.finishTs - t0) / 1000;
    out.boats.push({
      trackerId: e.trackerId, name: e.name, sailNo: e.sailNo, className: e.className, rank: e.rank, elapsedSec: e.elapsedSec, correctedSec: e.correctedSec,
      distanceM: Math.round(dist), maxSpeedKn: Math.round(maxMs * KN * 10) / 10, avgSpeedKn: sailedSec > 0 ? Math.round((dist / sailedSec) * KN * 10) / 10 : null
    });
  }
  const label = (b) => [b.sailNo, b.name].filter(Boolean).join(' ');
  const best = (list, key, dir) => list.length ? list.reduce((a, b) => (dir * (b[key] - a[key]) > 0 ? b : a)) : null;
  const add = (title, b, value, unit) => { if (b) out.awards.push({ title, boat: label(b), className: b.className, value, unit }); };
  const fin = out.boats;
  const byElapsed = best(fin.filter((b) => b.elapsedSec != null), 'elapsedSec', -1);
  const byCorrected = best(fin.filter((b) => b.correctedSec != null), 'correctedSec', -1);
  add('Schnellstes Boot (gesegelte Zeit)', byElapsed, byElapsed && byElapsed.elapsedSec, 's');
  add('Sieger nach Yardstick (berechnete Zeit)', byCorrected, byCorrected && byCorrected.correctedSec, 's');
  const fastest = best(fin, 'maxSpeedKn', 1);
  add('Hoechstgeschwindigkeit', fastest, fastest && fastest.maxSpeedKn, 'kn');
  const avg = best(fin.filter((b) => b.avgSpeedKn != null), 'avgSpeedKn', 1);
  add('Hoechste Durchschnittsgeschwindigkeit', avg, avg && avg.avgSpeedKn, 'kn');
  const shortest = best(fin, 'distanceM', -1);
  add('Kuerzeste Strecke', shortest, shortest && shortest.distanceM, 'm');
  if (fin.length > 1) { const longest = best(fin, 'distanceM', 1); add('Laengste Strecke', longest, longest && longest.distanceM, 'm'); }
  return out;
}

/** Live-Rangliste zu einem beliebigen Zeitpunkt (Zeitleiste einer beendeten oder laufenden Wettfahrt); nicht gecacht. */
/** Live-Ansicht einer archivierten Wettfahrt (Spuren geloescht): keine Boote, nur der Hinweis. */
const archivedLive = (race) => ({ race: { id: race.id, name: race.name, startTs: race.startTs, official: race.official, running: false, auto: !!race.auto, classes: [], archived: race.archive.at }, updatedAt: race.archive.at, elapsedSec: null, needsCourse: false, marks: [], entries: [], leaderId: null, foremostId: null });

function getLiveAt(id, at) {
  const race = getRace(id);
  if (race.archive) return archivedLive(race);
  if (!Number.isFinite(at)) throw httpError(400, 'at ungueltig');
  refreshAuto(race, at);
  if (race.startTs == null || at < race.startTs) {
    return { race: { id: race.id, name: race.name, startTs: race.startTs, official: race.official, running: false, auto: !!race.auto, classes: race.auto ? autoClasses(race) : [] }, updatedAt: at, elapsedSec: null, needsCourse: false, marks: [], entries: [], leaderId: null, foremostId: null };
  }
  return computeLive(race, at);
}

/** Wie computeLive, aber hoechstens alle LIVE_TTL_MS neu berechnet (viele Zuschauer, gleiche Daten). */
function getLive(id, now = Date.now()) {
  const race = getRace(id);
  if (race.archive) return archivedLive(race);
  if (race.auto) {
    const c0 = liveCache.get(id);
    if (c0 && now - c0.at < LIVE_TTL_MS) return c0.data;
    computeResults(race, now);                                    // aktualisiert Start-Erkennung und Klassen-Ende
    if (race.startTs == null) {
      const waiting = { race: { id: race.id, name: race.name, laps: race.laps, startTs: null, official: race.official, running: false, auto: true, classes: autoClasses(race) }, updatedAt: now, elapsedSec: null, needsCourse: false, marks: [], entries: [], leaderId: null, foremostId: null };
      liveCache.set(id, { at: now, data: waiting });
      return waiting;
    }
  } else if (race.startTs == null) throw httpError(400, 'Wettfahrt hat keinen Start');
  const c = liveCache.get(id);
  if (c && now - c.at < LIVE_TTL_MS) return c.data;
  const data = computeLive(race, now);
  liveCache.set(id, { at: now, data });
  return data;
}

function runningRaces(now = Date.now()) {
  return state.races.filter((r) => isRunning(r, now));
}

// ---------- Cup (Bestzeit ueber Wochen/Monate auf festem Kurs) ----------
// Ein Cup gehoert zu einem Event (Anmeldung und Tracker wie gewohnt) und kopiert beim Anlegen Linie, Ziellinie und Bojen eines Kurses.
// Jedes Boot faehrt den Kurs im Zeitraum fromDate..toDate so oft es will; gewertet wird die schnellste gueltige Fahrt (Erkennung: server/cup.js).
// Zwei Ranglisten: nach gesegelter Zeit (rankElapsed) und nach berechneter Yardstick-Zeit (rank). Freigeben friert die Rangliste ein.

const CUP_TTL_MS = 30000;               // Auswertung ueber Monate an Daten: hoechstens alle 30 s neu rechnen
const cupCache = new Map();
const CUP_STATUS = ['DSQ', 'RET', 'DNC'];

function getCup(id) {
  const c = (state.cups || []).find((x) => x.id === id);
  if (!c) throw httpError(404, 'Cup unbekannt');
  return c;
}

function assertCupEditable(cup) {
  if (cup.official) throw httpError(409, 'Cup ist offiziell freigegeben - erst zuruecknehmen');
}

/** Zeitraum des Cups in ms: von 00:00 des ersten bis 23:59:59 des letzten Tages (UTC, wie die Loeschfrist der Events). */
function cupWindow(cup) {
  return { from: Date.parse(`${cup.fromDate}T00:00:00Z`), to: Date.parse(`${cup.toDate}T23:59:59Z`) };
}

const parseMinRun = (v, fallback) => Math.max(10, parseInt(v, 10) || fallback);

/** Geometrie (Linie, Ziellinie, Bojen) eines Kurses in den Cup kopieren. */
function copyCupCourse(cup, c) {
  if (!c.line || !timing.prepareLine(c.line)) throw httpError(400, 'Der Kurs hat keine gueltige Start-Linie');
  cup.courseId = c.id;
  cup.courseName = c.name;
  cup.line = clone(c.line);
  cup.finishLine = clone(c.finishLine);
  cup.course = clone(c.course);
}

function createCup({ name, eventId, courseId, fromDate, toDate, minRunSeconds, handicap: hc } = {}) {
  if (eventId && !eventById(eventId)) throw httpError(404, 'Event unbekannt');
  const c = (courseId && courseById(courseId)) || null;
  if (!c) throw httpError(400, 'Kurs waehlen');
  const fd = parseDay(fromDate, 'Startdatum');
  const td = parseDay(toDate, 'Enddatum');
  if (!fd || !td) throw httpError(400, 'Zeitraum (von/bis) angeben');
  if (td < fd) throw httpError(400, 'Enddatum liegt vor dem Startdatum');
  const cup = {
    id: genId(),
    name: String(name || 'Cup').trim().slice(0, 60) || 'Cup',
    eventId: eventId || null,
    fromDate: fd,
    toDate: td,
    minRunSeconds: parseMinRun(minRunSeconds, c.minLapSeconds || 120),
    handicap: handicap.normalize(hc),
    struck: {},          // gestrichene Fahrten { runId: { note, at } }
    overrides: {},       // je Boot { status: 'DSQ'|'RET'|'DNC', note }
    official: false,
    createdAt: Date.now()
  };
  copyCupCourse(cup, c);
  state.cups.push(cup);
  save();
  return cup;
}

function updateCup(id, patch = {}) {
  const cup = getCup(id);
  assertCupEditable(cup);
  if (patch.name != null) cup.name = String(patch.name).trim().slice(0, 60) || cup.name;
  if (patch.fromDate !== undefined) cup.fromDate = parseDay(patch.fromDate, 'Startdatum') || cup.fromDate;
  if (patch.toDate !== undefined) cup.toDate = parseDay(patch.toDate, 'Enddatum') || cup.toDate;
  if (cup.toDate < cup.fromDate) throw httpError(400, 'Enddatum liegt vor dem Startdatum');
  if (patch.minRunSeconds != null) cup.minRunSeconds = parseMinRun(patch.minRunSeconds, cup.minRunSeconds);
  if (patch.handicap != null) cup.handicap = handicap.normalize(patch.handicap);
  if (patch.eventId !== undefined) {
    if (patch.eventId && !eventById(patch.eventId)) throw httpError(404, 'Event unbekannt');
    cup.eventId = patch.eventId || null;
  }
  // Kurs neu uebernehmen (gleicher oder anderer Kurs): alle Fahrten werden mit der neuen Geometrie neu erkannt
  if (patch.courseId) {
    const c = courseById(patch.courseId);
    if (!c) throw httpError(404, 'Kurs unbekannt');
    copyCupCourse(cup, c);
  }
  cupCache.delete(cup.id);
  save();
  return cup;
}

function deleteCup(id) {
  const cup = getCup(id);
  assertCupEditable(cup);
  state.cups = state.cups.filter((c) => c.id !== id);
  cupCache.delete(id);
  save();
}

/** Fahrt streichen (struck=true, mit Begruendung) oder wieder zaehlen lassen. */
function strikeCupRun(id, rid, { struck = true, note = '' } = {}) {
  const cup = getCup(id);
  assertCupEditable(cup);
  const key = String(rid || '');
  if (!/^[a-z0-9]+-\d+$/i.test(key)) throw httpError(400, 'Fahrt ungueltig');
  if (struck === true || struck === 'true') cup.struck[key] = { note: String(note || '').slice(0, 200), at: Date.now() };
  else delete cup.struck[key];
  cupCache.delete(cup.id);
  save();
  return cup;
}

/** Boot ganz ausschliessen (DSQ/RET/DNC) oder Bemerkung setzen; leer = aufheben. */
function setCupOverride(id, trackerId, { status, note } = {}) {
  const cup = getCup(id);
  assertCupEditable(cup);
  if (!store.getTracker(trackerId)) throw httpError(404, 'Tracker unbekannt');
  const ov = {};
  if (status) {
    if (!CUP_STATUS.includes(status)) throw httpError(400, 'Statuscode ungueltig');
    ov.status = status;
  }
  if (note) ov.note = String(note).slice(0, 200);
  if (Object.keys(ov).length) cup.overrides[trackerId] = ov;
  else delete cup.overrides[trackerId];
  cupCache.delete(cup.id);
  save();
  return cup;
}

/** Freigeben friert die ganze Rangliste ein (Fahrten, Zeiten, Yardstickzahlen); Zuruecknehmen rechnet wieder live. */
function setCupOfficial(id, official, now = Date.now()) {
  const cup = getCup(id);
  if (official) {
    if (cup.archive) throw httpError(409, 'Cup ist archiviert');
    cup.official = false;
    const results = computeCupResults(cup, now, { fresh: true });
    cup.official = true;
    cup.officialAt = now;
    cup.frozen = { at: now, results };
  } else {
    if (cup.archive) throw httpError(409, 'Cup ist archiviert (Spuren geloescht) - Freigabe bleibt');
    cup.official = false;
    cup.officialAt = null;
    delete cup.frozen;
  }
  cupCache.delete(cup.id);
  save();
  return cup;
}

function cupFinishPl(cup) {
  const f = cup.finishLine;
  if (!f || !f.a || !f.b) return null;
  if (f.mark && timing.prepareLine(f)) return timing.prepareLine(f);
  const pj = timing.makeProjector((f.a.lat + f.b.lat) / 2, (f.a.lon + f.b.lon) / 2);
  const un = timing.makeUnprojector((f.a.lat + f.b.lat) / 2, (f.a.lon + f.b.lon) / 2);
  const A = pj(f.a);
  const B = pj(f.b);
  const mark = un({ x: (A.x + B.x) / 2 - (B.y - A.y), y: (A.y + B.y) / 2 + (B.x - A.x) });   // senkrecht neben der Mitte
  return timing.prepareLine({ a: f.a, b: f.b, mark });
}

function cupHead(cup, hc, extra = {}) {
  const w = cupWindow(cup);
  return {
    id: cup.id, name: cup.name, eventId: cup.eventId || null, courseName: cup.courseName || null, fromDate: cup.fromDate, toDate: cup.toDate,
    from: w.from, to: w.to, minRunSeconds: cup.minRunSeconds,
    marks: ((cup.course && cup.course.marks) || []).length, official: !!cup.official, officialAt: cup.officialAt || null, handicap: hc, ...extra
  };
}

/**
 * Cup-Rangliste. Je Boot alle erkannten Fahrten (gestrichene markiert), die beste gueltige Fahrt, Rang nach gesegelter Zeit (rankElapsed)
 * und nach berechneter Zeit (rank). Freigegeben: eingefrorener Stand; archiviert (Loeschfrist): gespeicherter Stand.
 */
/**
 * Alle Fahrten eines Boots der Reihe nach, nummeriert ab 1 (aelteste zuerst): gueltige, gestrichene, ungueltige (abgebrochene Versuche) und die
 * laufende. Schreibt e.attempts, e.attemptCount, e.validCount und die Nummer auch in e.runs[].nr. Auch fuer eingefrorene/archivierte Staende,
 * die das Feld noch nicht hatten (wird aus runs/incomplete/open gebildet).
 */
function addCupAttempts(data) {
  for (const e of (data && data.entries) || []) {
    const list = [];
    for (const r of e.runs || []) {
      list.push({ runId: r.id, startTs: r.startTs, finishTs: r.finishTs, direction: r.direction || 'vorwaerts', elapsedSec: r.elapsedSec, correctedSec: r.correctedSec,
        state: r.struck ? 'gestrichen' : 'gueltig', best: !!r.best, note: r.struck ? (r.strikeNote || '') : (r.warnings || []).join('; ') });
    }
    for (const x of e.incomplete || []) {
      list.push({ runId: null, startTs: x.startTs, finishTs: null, direction: x.direction || 'vorwaerts', elapsedSec: null, correctedSec: null,
        state: 'ungueltig', best: false, note: `${x.reason || ''}${x.of != null ? ` (${x.marksDone} von ${x.of} Bojen)` : ''}` });
    }
    if (e.open) {
      list.push({ runId: null, startTs: e.open.startTs, finishTs: null, direction: e.open.direction || 'vorwaerts', elapsedSec: null, correctedSec: null,
        state: 'unterwegs', best: false, note: `${e.open.marksDone} von ${e.open.of} Bojen` });
    }
    list.sort((a, b) => a.startTs - b.startTs);
    list.forEach((a, i) => { a.nr = i + 1; });
    const nrOf = new Map(list.filter((a) => a.runId).map((a) => [a.runId, a.nr]));
    (e.runs || []).forEach((r) => { r.nr = nrOf.get(r.id) || null; });
    e.attempts = list;
    e.attemptCount = list.length;
    e.validCount = list.filter((a) => a.state === 'gueltig').length;
    e.bestNr = e.bestRunId ? nrOf.get(e.bestRunId) || null : null;
  }
  return data;
}

function computeCupResults(cup, now = Date.now(), { fresh = false } = {}) {
  if (cup.archive) return addCupAttempts(clone(cup.archive.results));
  if (cup.official && cup.frozen) return addCupAttempts(clone(cup.frozen.results));
  const cached = cupCache.get(cup.id);
  if (!fresh && cached && now - cached.at < CUP_TTL_MS) return clone(cached.data);
  const hc = handicap.describe(cup.handicap);
  const w = cupWindow(cup);
  const pl = timing.prepareLine(cup.line);
  // Ziellinie: Richtung egal - fehlt die Referenz (Kursseite), genuegt ein beliebiger Punkt neben der Linie fuer die Rechnung
  const finishPl = cupFinishPl(cup);
  const marks = (cup.course && cup.course.marks) || [];
  const radiusM = (cup.course && cup.course.radiusM) || DEFAULT_RADIUS_M;
  const headWarnings = [];
  if (!pl) headWarnings.push('Keine gueltige Start-Linie');
  const entries = [];
  for (const boat of roster({ eventId: cup.eventId, groupId: null, handicap: cup.handicap })) {
    const tracker = store.getTracker(boat.trackerId);
    const ov = cup.overrides[boat.trackerId] || {};
    const found = pl
      ? cupLib.findRuns({ pl, finishPl, fixes: store.readHistoryCached(boat.trackerId), marks, from: w.from, to: w.to, now,
        options: { minRunSeconds: cup.minRunSeconds, radiusM } })
      : { runs: [], open: null, incomplete: [] };
    const ys = boat.yardstick;
    const runs = found.runs.map((r) => {
      const id = cupLib.runId(boat.trackerId, r.startTs);
      const s = cup.struck[id];
      return { id, ...r, correctedSec: timing.correctedSeconds(r.elapsedSec, ys, hc.factor), struck: !!s, strikeNote: s ? s.note : '' };
    });
    const valid = runs.filter((r) => !r.struck);
    const best = valid.length ? valid.reduce((a, b) => (b.elapsedSec < a.elapsedSec ? b : a)) : null;
    if (best) best.best = true;
    const warnings = [];
    if (ys == null) warnings.push(`Klasse ${boat.className} hat keine Yardstickzahl für ${hc.listLabel} - keine berechnete Zeit`);
    if (best) warnings.push(...best.warnings);
    const status = ov.status || (best ? 'OK' : 'NORUN');
    entries.push({
      trackerId: boat.trackerId, name: tracker.name, color: tracker.color, sailNo: boat.sailNo, helm: boat.helm, className: boat.className, yardstick: ys,
      status,
      runCount: runs.length,
      bestRunId: best ? best.id : null,
      bestStartTs: best ? best.startTs : null,
      elapsedSec: best && !ov.status ? best.elapsedSec : null,
      correctedSec: best && !ov.status ? best.correctedSec : null,
      note: ov.note || '',
      runs: runs.sort((a, b) => b.startTs - a.startTs),
      open: found.open,
      incomplete: found.incomplete.sort((a, b) => b.startTs - a.startTs).slice(0, 20),
      warnings
    });
  }
  cupLib.rankBy(entries, 'elapsedSec', 'rankElapsed');
  cupLib.rankBy(entries, 'correctedSec', 'rank');
  const order = (e) => (e.rank != null ? e.rank : e.rankElapsed != null ? 5e5 + e.rankElapsed : 1e6);
  entries.sort((x, y) => order(x) - order(y) || x.name.localeCompare(y.name, 'de'));
  const data = { cup: cupHead(cup, hc, { running: now >= w.from && now <= w.to, warnings: headWarnings, updatedAt: now }), entries };
  addCupAttempts(data);
  cupCache.set(cup.id, { at: now, data });
  return clone(data);
}

const CUP_VIEW_COLORS = ['#e6194b', '#4363d8', '#3cb44b', '#f58231', '#911eb4', '#42d4f4', '#f032e6', '#9a6324', '#000075', '#808000'];

/**
 * Ausgewaehlte Cup-Fahrten zum Abspielen auf der Karte (gleiche Form wie raceView). keys: Fahrt-Kennungen "<trackerId>-<Start-Sekunde>"
 * (wie runId, auch fuer ungueltige/laufende). Alle Fahrten werden auf denselben Start gelegt (ts = Start der ersten + Zeit seit eigenem Start),
 * damit man Fahrten von verschiedenen Tagen direkt vergleichen kann; realStartTs nennt den echten Start.
 */
function cupView(id, keys, { max = 3000, now = Date.now() } = {}) {
  const cup = getCup(id);
  if (cup.archive) throw httpError(410, 'Cup archiviert - die Spuren sind geloescht');
  const want = [...new Set((keys || []).map(String).filter((k) => /^[a-z0-9]+-\d+$/i.test(k)))].slice(0, 12);
  if (!want.length) throw httpError(400, 'Keine Fahrt gewaehlt');
  const res = computeCupResults(cup, now);
  const w = cupWindow(cup);
  const picked = [];
  for (const k of want) {
    const m = k.match(/^(.+)-(\d+)$/);
    const e = res.entries.find((x) => x.trackerId === m[1]);
    const a = e && (e.attempts || []).find((x) => Math.round(x.startTs / 1000) === Number(m[2]));
    if (a) picked.push({ e, a });
  }
  if (!picked.length) throw httpError(404, 'Fahrt nicht gefunden');
  const base = picked[0].a.startTs;
  const perBoat = {};
  picked.forEach(({ e }) => { perBoat[e.trackerId] = (perBoat[e.trackerId] || 0) + 1; });
  const DIR = { vorwaerts: 'vorwärts', rueckwaerts: 'rückwärts' };
  const boats = [];
  picked.forEach(({ e, a }, i) => {
    const tracker = store.getTracker(e.trackerId);
    if (!tracker) return;
    const end = Math.min(a.finishTs != null ? a.finishTs + 30000 : a.startTs + 3 * 3600000, w.to, now);
    const pts = timing.normalizeFixes(store.readHistoryCached(e.trackerId).filter((f) => f.ts >= a.startTs - 30000 && f.ts <= end));
    if (!pts.length) return;
    const step = Math.max(1, Math.ceil((pts.length * picked.length) / max));
    const thin = pts.filter((_, j) => j % step === 0 || j === pts.length - 1)
      .map((f) => ({ ts: base + (f.ts - a.startTs), lat: f.lat, lon: f.lon, speed: f.speed ?? null }));
    const color = perBoat[e.trackerId] > 1 || picked.length > 1 ? CUP_VIEW_COLORS[i % CUP_VIEW_COLORS.length] : tracker.color;
    const t = swissTime(a.startTs);
    boats.push({
      trackerId: `${e.trackerId}-${Math.round(a.startTs / 1000)}`, name: `Fahrt ${a.nr}`, color, sailNo: e.sailNo || tracker.name, helm: e.helm,
      className: `${t.day} ${t.time.slice(0, 5)} · ${DIR[a.direction] || a.direction} · ${a.elapsedSec != null ? `${Math.floor(a.elapsedSec / 60)}:${String(Math.round(a.elapsedSec % 60)).padStart(2, '0')} min` : (a.state === 'unterwegs' ? 'unterwegs' : 'ungültig')}`,
      startTs: base, realStartTs: a.startTs, elapsedSec: a.elapsedSec, state: a.state, points: thin
    });
  });
  const all = boats.flatMap((b) => [b.points[0].ts, b.points[b.points.length - 1].ts]);
  return {
    race: { id: `cup:${cup.id}:${want.join(',')}`, name: `${cup.name}: ${boats.length === 1 ? `${boats[0].sailNo} Fahrt ${boats[0].name.slice(6)}` : `${boats.length} Fahrten im Vergleich`}`,
      startTs: base, official: !!cup.official, running: false, lapMode: 'distance', laps: 1, classes: [], cup: true, aligned: boats.length > 1 },
    course: { line: cup.line || null, finishLine: cup.finishLine || null, marks: (cup.course && cup.course.marks) || [], radiusM: (cup.course && cup.course.radiusM) || null },
    window: all.length ? { from: Math.min(...all), to: Math.max(...all) } : null,
    boats
  };
}

// ---------- Geist (Ghost-Modus der Karte): schnellste Runde bzw. Cup-Bestzeit faehrt ab dem eigenen Linien-Durchgang mit ----------

const GHOST_TTL_MS = 5000;
const ghostResultsCache = new Map();
const GHOST_CUP_LOOKBACK_MS = 12 * 3600000;     // laufende Cup-Fahrt: nur die letzten 12 h des verfolgten Boots neu erkennen (schnell, live)

/** computeResults, je Wettfahrt hoechstens alle 5 s neu (viele Zuschauer mit Geist, Abfrage alle paar Sekunden). */
function ghostRaceResults(race, now) {
  const c = ghostResultsCache.get(race.id);
  if (c && now - c.at < GHOST_TTL_MS) return c.data;
  const data = computeResults(race, now);
  ghostResultsCache.set(race.id, { at: now, data });
  return data;
}

/** Zeitraum, in dem eine Wettfahrt als Rahmen fuer den Geist gilt: 15 min vor dem Start bis Zielschluss. */
function raceSpan(race) {
  const end = raceEnd(race) ?? (race.startTs == null ? null : race.startTs + (race.cutoffMinutes || 180) * 60000);
  return race.startTs == null || end == null ? null : { from: race.startTs - 15 * 60000, to: end };
}

function ghostTrack(trackerId, startTs, endTs) {
  return ghostLib.ghostPath(timing.normalizeFixes(store.readHistoryCached(trackerId).filter((f) => f.ts >= startTs - 5000 && f.ts <= endTs + 5000)), startTs, endTs);
}

/**
 * Geist fuer ein verfolgtes Boot zur Zeit at (ms; live: jetzt). Rahmen: raceId oder cupId, sonst automatisch der Cup des Events (Zeitraum
 * enthaelt at) bzw. die Wettfahrt des Boots, die zu dieser Zeit laeuft. have: Kennung des Geists, den der Browser schon hat (dann ohne Spur).
 * Rueckgabe: { kind, name, at, trigger, ghost, reason } - trigger = laufende Runde/Fahrt des Boots (null: wartet auf Linie oder im Ziel),
 * ghost = schnellste Runde/Fahrt mit Spur (t = ms seit ihrem eigenen Start-Durchgang).
 */
function ghostFor({ trackerId, raceId = null, cupId = null, at = null, have = null, now = Date.now() } = {}) {
  if (!trackerId || !store.getTracker(trackerId)) throw httpError(404, 'Tracker unbekannt');
  const t = Number.isFinite(at) ? Math.min(at, now) : now;
  const boat = state.boats[trackerId] || null;
  let cup = cupId ? getCup(cupId) : null;
  let race = raceId ? getRace(raceId) : null;
  if (!cup && !race) {
    cup = (state.cups || []).find((c) => !c.archive && boat && c.eventId && c.eventId === boat.eventId && (() => { const w = cupWindow(c); return t >= w.from && t <= w.to; })()) || null;
    if (!cup) {
      race = state.races.filter((r) => !r.archive && boat && boatInRace(r, boat)).filter((r) => { const s = raceSpan(r); return s && t >= s.from && t <= s.to; })
        .sort((a, b) => b.startTs - a.startTs)[0] || null;
    }
  }
  const out = (kind, name, extra) => ({ kind, name, at: t, trigger: null, ghost: null, reason: null, ...extra });
  const withPath = (g) => {
    const key = `${g.trackerId}-${Math.round(g.startTs)}`;
    const tr = store.getTracker(g.trackerId);
    const reg = state.boats[g.trackerId] || {};
    return { key, trackerId: g.trackerId, name: tr ? tr.name : '', sailNo: reg.sailNo || '', color: tr ? tr.color : '#888', startTs: g.startTs, endTs: g.endTs, sec: g.sec,
      self: g.trackerId === trackerId, lap: g.lap || null, nr: g.nr || null, direction: g.direction || null, path: have === key ? null : ghostTrack(g.trackerId, g.startTs, g.endTs) };
  };

  if (cup) {
    if (cup.archive) return out('cup', cup.name, { reason: 'Cup archiviert - Spuren gelöscht' });
    const w = cupWindow(cup);
    const pl = timing.prepareLine(cup.line);
    if (!pl) return out('cup', cup.name, { reason: 'Cup hat keine gültige Start-Linie' });
    const from = Math.max(w.from, t - GHOST_CUP_LOOKBACK_MS);
    const fixes = store.readHistoryCached(trackerId).filter((f) => f.ts >= from - 60000 && f.ts <= t);
    const found = cupLib.findRuns({ pl, finishPl: cupFinishPl(cup), fixes, marks: (cup.course && cup.course.marks) || [], from, to: Math.min(t, w.to), now: t,
      options: { minRunSeconds: cup.minRunSeconds, radiusM: (cup.course && cup.course.radiusM) || DEFAULT_RADIUS_M } });
    const trigger = ghostLib.cupTrigger([...found.runs, ...(found.open ? [found.open] : [])], t);
    if (!trigger) return out('cup', cup.name, { reason: 'Geist startet, sobald das Boot die Start-Linie überquert' });
    const res = computeCupResults(cup, now);
    const best = ghostLib.cupBest(res.entries, { direction: trigger.direction, exclude: { trackerId, startTs: trigger.startTs } });
    if (!best) return out('cup', cup.name, { trigger, reason: 'Noch keine gültige Fahrt im Cup' });
    return out('cup', cup.name, { trigger, ghost: withPath(best) });
  }
  if (race) {
    if (race.archive) return out('race', race.name, { reason: 'Wettfahrt archiviert - Spuren gelöscht' });
    if (race.startTs == null) return out('race', race.name, { reason: 'Wettfahrt noch nicht gestartet' });
    const res = ghostRaceResults(race, now);
    const entry = res.entries.find((e) => e.trackerId === trackerId);
    if (!entry) return out('race', race.name, { reason: 'Boot fährt in dieser Wettfahrt nicht mit' });
    const trigger = ghostLib.raceTrigger(entry, t, race.laps);
    if (!trigger) {
      return out('race', race.name, { reason: entry.startCrossingTs == null || t < entry.startCrossingTs ? 'Geist startet, sobald das Boot über die Linie fährt' : 'Im Ziel' });
    }
    // Schnellste Runde: live nur bereits gesegelte Runden, in der Wiedergabe alle der Wettfahrt (ohne die Runde, die das Boot gerade selbst faehrt)
    const segs = ghostLib.raceSegments(res.entries, { minLapSeconds: race.minLapSeconds || 0 }).filter((s) => s.endTs <= now);
    const best = ghostLib.fastest(segs, { trackerId, startTs: trigger.startTs });
    if (!best) return out('race', race.name, { trigger, reason: 'Noch keine Runde gesegelt' });
    return out('race', race.name, { trigger, ghost: withPath(best) });
  }
  return out(null, null, { reason: 'Keine laufende Wettfahrt und kein Cup für dieses Boot' });
}

/** Zeitpunkt in Schweizer Zeit (Europe/Zurich, Sommer-/Winterzeit automatisch): { day: '16.12.2026', time: '14:03:27' }. */
function swissTime(ts) {
  if (ts == null) return { day: '', time: '' };
  const parts = {};
  for (const p of new Intl.DateTimeFormat('de-CH', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(ts))) parts[p.type] = p.value;
  return { day: `${parts.day}.${parts.month}.${parts.year}`, time: `${parts.hour}:${parts.minute}:${parts.second}` };
}

const CUP_STATE_LABEL = { gueltig: 'gültig', gestrichen: 'gestrichen', ungueltig: 'ungültig', unterwegs: 'unterwegs' };
const CUP_DIR_LABEL = { vorwaerts: 'vorwärts', rueckwaerts: 'rückwärts' };

function cupCsv(results) {
  const fmt = (s) => {
    if (s == null) return '';
    const t = Math.round(s);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const local = (ts) => { const t = swissTime(ts); return t.day ? `${t.day} ${t.time}` : ''; };
  addCupAttempts(results);
  const c = results.cup || {};
  const hc = c.handicap || handicap.describe(null);
  const rows = [
    ['Cup', c.name || ''],
    ['Zeitraum', `${c.fromDate || ''} bis ${c.toDate || ''}`],
    ['Wertung', hc.label],
    ['Zeiten', 'Schweizer Zeit'],
    [],
    ['Rang Yardstick', 'Rang gesegelt', 'Segelnr', 'Boot', 'Steuermann', 'Klasse', `YS (${hc.listLabel})`, 'Status', 'Beste gesegelte Zeit', 'Beste berechnete Zeit', 'Beste Fahrt Nr.', 'Start der besten Fahrt', 'Fahrten', 'davon gültig', 'Bemerkung']
  ];
  for (const e of results.entries) {
    rows.push([e.rank ?? '', e.rankElapsed ?? '', e.sailNo, e.name, e.helm, e.className, e.yardstick ?? 'fehlt', e.status,
      fmt(e.elapsedSec), fmt(e.correctedSec), e.bestNr ?? '', local(e.bestStartTs), e.attemptCount, e.validCount, e.note]);
  }
  rows.push([], ['Alle Fahrten'],
    ['Segelnr', 'Boot', 'Steuermann', 'Fahrt Nr.', 'Datum', 'Startzeit', 'Zielzeit', 'Richtung', 'Status', 'Gesegelte Zeit', 'Berechnete Zeit', 'Bestzeit', 'Hinweis']);
  for (const e of results.entries) {
    for (const a of e.attempts) {
      const st = swissTime(a.startTs);
      rows.push([e.sailNo, e.name, e.helm, a.nr, st.day, st.time, (() => { const f = swissTime(a.finishTs); return f.day && f.day !== st.day ? `${f.day} ${f.time}` : f.time; })(), CUP_DIR_LABEL[a.direction] || a.direction, CUP_STATE_LABEL[a.state] || a.state,
        fmt(a.elapsedSec), fmt(a.correctedSec), a.best ? 'ja' : '', a.note]);
    }
  }
  return '﻿' + rows.map((r) => r.map(q).join(';')).join('\r\n') + '\r\n';
}

function publicCups() {
  return (state.cups || []).map((c) => ({
    id: c.id, name: c.name, eventId: c.eventId || null, courseId: c.courseId || null, courseName: c.courseName || null, fromDate: c.fromDate, toDate: c.toDate,
    minRunSeconds: c.minRunSeconds, official: !!c.official, archived: !!c.archive,
    marks: ((c.course && c.course.marks) || []).length, hasFinishLine: !!c.finishLine, handicap: handicap.describe(c.handicap),
    struck: c.struck, overrides: c.overrides
  }));
}

// ---------- Export ----------

function parseTime(v) {
  if (v === undefined || v === null || v === '') return null;
  const n = /^\d+$/.test(String(v)) ? Number(v) : Date.parse(v);
  if (!Number.isFinite(n)) throw httpError(400, `Zeit ungueltig: ${v}`);
  return n;
}

/** Aufzeichnungen fuer den Export waehlen: ganze Historie, Zeitfenster (from/to) oder eine Wettfahrt (race). */
function exportSelection({ race, from, to, trackers }) {
  let f = parseTime(from);
  let t = parseTime(to);
  let name = 'Regatta';
  let geo = { line: state.line, finishLine: state.finishLine, course: state.course };
  if (race) {
    const r = getRace(race);
    if (r.startTs == null) throw httpError(400, 'Wettfahrt hat keinen Start');
    f = r.startTs - 10 * 60000;
    t = raceEnd(r) + 10 * 60000;
    name = r.name;
    geo = { line: r.line, finishLine: r.finishLine, course: r.course };
  }
  // Kurs als Wegpunkte (Linie, Ziellinie, Referenz, Bojen/Tore) und als Route in Fahrtreihenfolge
  const waypoints = [];
  const route = [];
  const SIDE = { port: ' (Backbord lassen)', starboard: ' (Steuerbord lassen)' };
  if (geo.line) {
    waypoints.push({ lat: geo.line.a.lat, lon: geo.line.a.lon, name: 'Start Linie A' }, { lat: geo.line.b.lat, lon: geo.line.b.lon, name: 'Start Linie B' });
    if (geo.line.mark) waypoints.push({ lat: geo.line.mark.lat, lon: geo.line.mark.lon, name: 'Referenz Kursseite' });
    route.push({ lat: (geo.line.a.lat + geo.line.b.lat) / 2, lon: (geo.line.a.lon + geo.line.b.lon) / 2, name: 'Start' });
  }
  if (geo.course) {
    geo.course.marks.forEach((m, i) => {
      if (m.a) {
        waypoints.push({ lat: m.a.lat, lon: m.a.lon, name: `Tor ${i + 1} A` }, { lat: m.b.lat, lon: m.b.lon, name: `Tor ${i + 1} B` });
        route.push({ lat: (m.a.lat + m.b.lat) / 2, lon: (m.a.lon + m.b.lon) / 2, name: `Tor ${i + 1}` });
      } else {
        const nm = `Boje ${i + 1}${SIDE[m.rounding] || ''}${geo.course.exact ? '' : ' (grob)'}`;
        waypoints.push({ lat: m.lat, lon: m.lon, name: nm });
        route.push({ lat: m.lat, lon: m.lon, name: nm });
      }
    });
  }
  if (geo.finishLine && geo.finishLine.a && geo.finishLine.b) {
    waypoints.push({ lat: geo.finishLine.a.lat, lon: geo.finishLine.a.lon, name: 'Ziel Linie A' }, { lat: geo.finishLine.b.lat, lon: geo.finishLine.b.lon, name: 'Ziel Linie B' });
    route.push({ lat: (geo.finishLine.a.lat + geo.finishLine.b.lat) / 2, lon: (geo.finishLine.a.lon + geo.finishLine.b.lon) / 2, name: 'Ziel' });
  }
  const routes = route.length > 1 ? [{ name: 'Kurs', points: route }] : [];
  // trackers=none: nur der Kurs, keine Logdaten
  const ids = trackers === 'none' ? [] : trackers ? String(trackers).split(',').filter(Boolean) : store.listTrackers().map((x) => x.id);
  const entries = [];
  for (const id of ids) {
    const tr = store.getTracker(id);
    if (!tr) continue;
    const boat = state.boats[id];
    const cls = boat && state.classes.find((c) => c.id === boat.classId);
    entries.push({
      tracker: { id: tr.id, name: tr.name, loraId: tr.loraId ?? null },
      boat: boat ? { sailNo: boat.sailNo, helm: boat.helm, className: cls ? cls.name : '' } : null,
      fixes: store.readHistoryCached(id)
    });
  }
  return { entries, from: f, to: t, name, waypoints, routes };
}

migrateCourses();

module.exports = {
  listCourses, courseSummary, allRegions, addRegion, courseLengthM, createCourse, exportCourse, importCourse, updateCourse, activateCourse, deleteCourse, courseById, activeCourse,
  exportSelection, computeLive, getLive, getLiveAt, raceView, raceStats, isRunning, runningRaces,
  flush, state, STATUS_CODES, httpError, publicState,
  createEvent, updateEvent, deleteEvent, eventKind, eventById, eventByKey, trackerStop, purgeEvent, removeName, purgeAt, RETENTION_DAYS,
  setCourse, setFinishLine, setLiveCourse, setEventCourse, raceBoats, resolveFinishLine, applyGeometry, raceEnd, windowFixes,
  addClass, importClasses, setClassYardstick, deleteClass, mergeClasses, registerBoat, unregisterBoat, setLine,
  getRace, tickAuto, createRace, updateRace, deleteRace, startRace, clearStart, setOverride, setOfficial,
  computeResults, toCsv,
  getCup, createCup, updateCup, deleteCup, strikeCupRun, setCupOverride, setCupOfficial, computeCupResults, cupCsv, cupWindow, swissTime, cupView, ghostFor
};
