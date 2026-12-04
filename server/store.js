'use strict';

/**
 * Sehr einfache, dateibasierte Persistenz (JSON).
 * Kein DB-Server noetig -> laeuft ueberall, auch auf einem Raspberry Pi.
 * Reicht locker fuer ein paar Dutzend Tracker mit Positions-Updates alle paar Sekunden.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { nanoid, customAlphabet } = require('nanoid');
const timing = require('./timing');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const TRACKERS_FILE = path.join(DATA_DIR, 'trackers.json');
const CONFIGS_FILE = path.join(DATA_DIR, 'configs.json');
const POSITIONS_FILE = path.join(DATA_DIR, 'positions.json');
// Vollstaendige, unbegrenzte Aufzeichnung aller Fixes (Grundlage fuer die offizielle Zeitmessung).
const HISTORY_DIR = path.join(DATA_DIR, 'history');

// Wie viele Punkte pro Tracker als "Spur" (Track auf der Karte) behalten werden.
const MAX_TRAIL_POINTS = parseInt(process.env.MAX_TRAIL_POINTS || '1000', 10);
// Nach wie vielen Sekunden ohne Update ein Tracker als "offline" gilt.
const STALE_AFTER_MS = parseInt(process.env.STALE_AFTER_SECONDS || '90', 10) * 1000;

const idAlphabet = '23456789abcdefghjkmnpqrstuvwxyz'; // ohne 0/O/1/l/i zur besseren Lesbarkeit
const genId = customAlphabet(idAlphabet, 6);

const COLOR_PALETTE = [      // kraeftige, auf heller Karte gut sichtbare Farben
  '#d7263d', '#1b8a3a', '#2457c5', '#e07000', '#8e24aa',
  '#00838f', '#c2185b', '#6d8f00', '#5d4037', '#00695c',
  '#ad1457', '#37474f', '#8d6e00', '#1565c0', '#b71c1c',
  '#4527a0', '#00796b'
];

function ensureDataDir() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function saveJsonAtomic(file, data) {
  ensureDataDir();
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

ensureDataDir();

/** @type {Record<string, {id:string,name:string,token:string,color:string,createdAt:number}>} */
let trackers = loadJson(TRACKERS_FILE, {});
/** @type {Record<string, {latest: object|null, trail: object[]}>} */
let positions = loadJson(POSITIONS_FILE, {});

/** Konfiguration der Segeluhr-App pro Tracker (beliebiges JSON-Objekt). @type {Record<string, {updatedAt:number,data:object}>} */
let configs = loadJson(CONFIGS_FILE, {});

let saveTimer = null;
function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    saveJsonAtomic(TRACKERS_FILE, trackers);
    saveJsonAtomic(POSITIONS_FILE, positions);
    saveJsonAtomic(CONFIGS_FILE, configs);
  }, 1000);
}

/** Ausstehende Speicherung sofort ausfuehren (beim Beenden des Servers). */
function flush() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  saveJsonAtomic(TRACKERS_FILE, trackers);
  saveJsonAtomic(POSITIONS_FILE, positions);
  saveJsonAtomic(CONFIGS_FILE, configs);
}

function pickColor() {
  const used = new Set(Object.values(trackers).map((t) => t.color));
  const free = COLOR_PALETTE.find((c) => !used.has(c));
  return free || COLOR_PALETTE[Object.keys(trackers).length % COLOR_PALETTE.length];
}

/** Kleinste freie LoRa-Nummer (1..250) - so heisst das Funk-Geraet in der Firmware (TRACKER_ID). */
function nextLoraId() {
  const used = new Set(Object.values(trackers).map((t) => t.loraId).filter((n) => n != null));
  for (let n = 1; n <= 250; n += 1) if (!used.has(n)) return n;
  return null;
}

function createTracker(name) {
  const id = genId();
  const token = nanoid(32);
  const tracker = {
    id,
    name: (name || `Tracker ${id}`).slice(0, 60),
    token,
    color: pickColor(),
    loraId: nextLoraId(),
    createdAt: Date.now()
  };
  trackers[id] = tracker;
  positions[id] = { latest: null, trail: [] };
  scheduleSave();
  return tracker;
}

function listTrackers() {
  return Object.values(trackers);
}

function getTracker(id) {
  return trackers[id] || null;
}

function getConfig(id) {
  return configs[id] || null;
}

function setConfig(id, data) {
  if (!trackers[id]) return null;
  configs[id] = { updatedAt: Date.now(), data };
  scheduleSave();
  return configs[id];
}

function deleteTracker(id) {
  const existed = !!trackers[id];
  delete trackers[id];
  delete positions[id];
  delete configs[id];
  try { fs.unlinkSync(historyFile(id)); } catch { /* keine Historie vorhanden */ }
  historyCache.delete(id);
  if (existed) scheduleSave();
  return existed;
}

function verifyToken(id, token) {
  const t = trackers[id];
  if (!t || !token || typeof token !== 'string') return false;
  const a = crypto.createHash('sha256').update(t.token).digest();
  const b = crypto.createHash('sha256').update(token).digest();
  return crypto.timingSafeEqual(a, b);
}

function renameTracker(id, name) {
  const t = trackers[id];
  if (!t) return null;
  t.name = (name || t.name).slice(0, 60);
  scheduleSave();
  return t;
}

function historyFile(id) {
  return path.join(HISTORY_DIR, `${id}.jsonl`);
}

function appendHistory(id, entry) {
  try {
    fs.mkdirSync(HISTORY_DIR, { recursive: true });
    fs.appendFileSync(historyFile(id), JSON.stringify(entry) + '\n');
  } catch (err) {
    console.error('[history] Schreiben fehlgeschlagen:', err.message);
  }
}

/** Alle aufgezeichneten Fixes eines Trackers (ungeordnet, ggf. mit Duplikaten). */
function readHistory(id) {
  let raw;
  try {
    raw = fs.readFileSync(historyFile(id), 'utf8');
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split('\n')) {
    if (!line) continue;
    try { out.push(JSON.parse(line)); } catch { /* halbe Zeile nach Absturz ueberspringen */ }
  }
  return out;
}

/** Tracker zu einem Tracker-Token finden (null = Token gehoert keinem Tracker). Zeitkonstanter Vergleich. */
function findTrackerByToken(token) {
  if (!token || typeof token !== 'string') return null;
  let found = null;
  for (const t of Object.values(trackers)) {
    if (verifyToken(t.id, token)) found = t; // alle durchlaufen, damit die Laufzeit nicht verraet, wo ein Treffer liegt
  }
  return found;
}

function getTrackerByLoraId(n) {
  return Object.values(trackers).find((t) => t.loraId === n) || null;
}

/** LoRa-Nummer eines Trackers aendern (null = keine). Gibt Fehlermeldung als String zurueck oder null. */
function setLoraId(id, n) {
  const t = trackers[id];
  if (!t) return 'Tracker unbekannt';
  if (n !== null && !(Number.isInteger(n) && n >= 1 && n <= 250)) return 'LoRa-Nr muss 1-250 sein';
  const other = n === null ? null : getTrackerByLoraId(n);
  if (other && other.id !== id) return `LoRa-Nr ${n} ist schon bei "${other.name}" vergeben`;
  t.loraId = n;
  scheduleSave();
  return null;
}

// Gecachte Historie: Datei wird nur einmal komplett gelesen, danach nur noch das neu Angehaengte. Das Ergebnis darf
// von Aufrufern nicht veraendert werden (gemeinsames Array).
const historyCache = new Map();
function readHistoryCached(id) {
  const file = historyFile(id);
  let st;
  try { st = fs.statSync(file); } catch { historyCache.delete(id); return []; }
  let c = historyCache.get(id);
  if (!c || st.size < c.size) c = { size: 0, fixes: [], carry: '' };
  if (st.size > c.size) {
    const len = st.size - c.size;
    const buf = Buffer.alloc(len);
    const fd = fs.openSync(file, 'r');
    try { fs.readSync(fd, buf, 0, len, c.size); } finally { fs.closeSync(fd); }
    const lines = (c.carry + buf.toString('utf8')).split('\n');
    c.carry = lines.pop(); // letzte (evtl. unvollstaendige) Zeile erst beim naechsten Mal
    for (const line of lines) {
      if (!line) continue;
      try { c.fixes.push(JSON.parse(line)); } catch { /* defekte Zeile ueberspringen */ }
    }
    c.size = st.size;
  }
  historyCache.set(id, c);
  return c.fixes;
}

/** Pro Tracker: Anzahl Eintraege sowie erste/letzte Zeit der Aufzeichnung. */
function historySummary() {
  return Object.values(trackers).map((t) => {
    const fixes = readHistoryCached(t.id);
    let first = null;
    let last = null;
    for (const f of fixes) {
      if (first === null || f.ts < first) first = f.ts;
      if (last === null || f.ts > last) last = f.ts;
    }
    return { trackerId: t.id, name: t.name, loraId: t.loraId ?? null, count: fixes.length, firstTs: first, lastTs: last };
  });
}

function recordPosition(id, pos) {
  if (!positions[id]) positions[id] = { latest: null, trail: [] };
  const entry = {
    lat: pos.lat,
    lon: pos.lon,
    accuracy: pos.accuracy ?? null,
    speed: pos.speed ?? null, // m/s
    heading: pos.heading ?? null, // Grad
    battery: pos.battery ?? null, // 0..1
    ts: pos.ts || Date.now()
  };
  if (pos.src) entry.src = pos.src;   // 'own' = Handy/eigener Tracker-Token, 'gw' = ueber das Gateway (LoRa/Master); siehe timing.dropShadowSource
  appendHistory(id, entry);
  const trail = positions[id].trail;
  // Nachgesendete (aeltere) Fixes duerfen die "aktuelle" Position nicht ueberschreiben.
  if (!positions[id].latest || entry.ts >= positions[id].latest.ts) positions[id].latest = entry;
  trail.push(entry);
  if (trail.length > 1 && trail[trail.length - 2].ts > entry.ts) trail.sort((x, y) => x.ts - y.ts);
  if (positions[id].trail.length > MAX_TRAIL_POINTS) {
    positions[id].trail.splice(0, positions[id].trail.length - MAX_TRAIL_POINTS);
  }
  scheduleSave();
  return entry;
}

/**
 * Lebenszeichen eines Trackers ohne GPS-Fix (Akku, Empfang). Die Position bleibt unveraendert: Gibt es eine fruehere Position, bleibt
 * sie stehen; gibt es keine, wird nichts angezeigt. Es wird nichts in die Historie geschrieben.
 */
function recordStatus(id, st) {
  if (!trackers[id]) return null;
  if (!positions[id]) positions[id] = { latest: null, trail: [] };
  const ts = Number.isFinite(st.ts) ? st.ts : Date.now();
  const prev = positions[id].status;
  if (prev && prev.ts > ts) return prev;
  positions[id].status = {
    ts,
    battery: Number.isFinite(st.battery) ? st.battery : (prev ? prev.battery : null),
    rssi: Number.isFinite(st.rssi) ? st.rssi : null,
    snr: Number.isFinite(st.snr) ? st.snr : null,
    gpsState: Number.isInteger(st.gpsState) && st.gpsState >= 0 && st.gpsState <= 3 ? st.gpsState : null,   // 0 stumm, 1 keine Satelliten, 2 Suche, 3 Fix da, aber GPS-Zeit noch nicht verlaesslich
    sats: Number.isInteger(st.sats) && st.sats >= 0 && st.sats <= 255 ? st.sats : null
  };
  scheduleSave();
  return positions[id].status;
}

/** Wann wurde zuletzt irgendetwas vom Tracker gehoert (Position oder Lebenszeichen)? */
function lastSeenTs(pos) {
  return Math.max((pos && pos.latest && pos.latest.ts) || 0, (pos && pos.status && pos.status.ts) || 0);
}

function isStale(entry) {
  if (!entry) return true;
  return Date.now() - entry.ts > STALE_AFTER_MS;
}

// Wie viele Spurpunkte pro Boot beim Laden/Verbinden an die Zuschauer gehen (ausgeduennt, damit es klein bleibt).
const PUBLIC_TRAIL_POINTS = parseInt(process.env.PUBLIC_TRAIL_POINTS || '150', 10);

/** Gleichmaessig auf hoechstens max Punkte ausduennen (erster und letzter Punkt bleiben). */
function decimate(arr, max) {
  if (arr.length <= max) return arr;
  const out = [];
  const step = (arr.length - 1) / (max - 1);
  for (let i = 0; i < max; i += 1) out.push(arr[Math.round(i * step)]);
  return out;
}

/**
 * Oeffentliche Sicht auf einen Tracker. Standard: mit (ausgeduennter) Spur - fuer das erste Laden.
 * { trail: false }: nur letzte Position, ohne Spur - fuer Live-Updates (der Browser haengt sie selbst an die Spur an).
 */
function getPublicTracker(id, { trail = true } = {}) {
  const t = trackers[id];
  if (!t) return null;
  const pos = positions[id] || { latest: null, trail: [] };
  const out = {
    id: t.id,
    name: t.name,
    color: t.color,
    latest: pos.latest,
    stale: isStale(pos.latest)
  };
  out.online = Date.now() - lastSeenTs(pos) <= STALE_AFTER_MS;   // irgendetwas gehoert (Position oder Lebenszeichen)
  if (pos.status) {
    out.status = pos.status;
    // Lebenszeichen kommen, aber die letzte Position ist veraltet (oder es gab noch nie eine): Tracker hat keinen GPS-Fix
    out.noFix = out.online && out.stale;
  }
  if (trail) out.trail = decimate(timing.dropJitter(pos.trail), PUBLIC_TRAIL_POINTS);
  return out;
}

/** Nur der Online/Offline-Zustand aller Tracker (sehr klein) - fuer die regelmaessige Statusmeldung. */
function staleMap() {
  const out = {};
  for (const t of Object.values(trackers)) out[t.id] = isStale((positions[t.id] || {}).latest);
  return out;
}

/** Online-Zustand aller Tracker (Position oder Lebenszeichen kuerzlich gehoert) - fuer die regelmaessige Statusmeldung. */
function onlineMap() {
  const out = {};
  for (const t of Object.values(trackers)) out[t.id] = Date.now() - lastSeenTs(positions[t.id]) <= STALE_AFTER_MS;
  return out;
}

/**
 * Import getrackter Logs (z.B. Flash-Log eines Trackers, Segeluhr-Log, GPX): schreibt nur in die Historie. Zeitstempel, die schon vorhanden
 * sind, werden uebersprungen (doppelter Import ist unkritisch). Die Live-Position wird nur ersetzt, wenn ein importierter Punkt neuer ist.
 */
function importPositions(id, list) {
  if (!trackers[id]) return null;
  const seen = new Set(readHistoryCached(id).map((f) => f.ts));
  const maxTs = Date.now() + 5 * 60 * 1000;
  const minTs = Date.UTC(2020, 0, 1);
  const fresh = [];
  let duplicates = 0;
  let invalid = 0;
  const optNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  for (const p of list) {
    const ts = p && Number.isFinite(p.ts) ? Math.round(p.ts) : NaN;
    if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180 || !(ts >= minTs && ts <= maxTs)) { invalid += 1; continue; }
    if (seen.has(ts)) { duplicates += 1; continue; }
    seen.add(ts);
    fresh.push({ lat: p.lat, lon: p.lon, accuracy: optNum(p.accuracy), speed: optNum(p.speed), heading: optNum(p.heading), battery: optNum(p.battery), ts });
  }
  fresh.sort((a, b) => a.ts - b.ts);
  if (fresh.length) {
    try {
      fs.mkdirSync(HISTORY_DIR, { recursive: true });
      fs.appendFileSync(historyFile(id), fresh.map((e) => JSON.stringify(e)).join('\n') + '\n');
    } catch (err) {
      console.error('[import] Schreiben fehlgeschlagen:', err.message);
      return { imported: 0, duplicates, invalid, error: 'Schreiben fehlgeschlagen' };
    }
    if (!positions[id]) positions[id] = { latest: null, trail: [] };
    const newest = fresh[fresh.length - 1];
    if (!positions[id].latest || newest.ts > positions[id].latest.ts) positions[id].latest = newest;
    scheduleSave();
  }
  return { imported: fresh.length, duplicates, invalid, from: fresh.length ? fresh[0].ts : null, to: fresh.length ? fresh[fresh.length - 1].ts : null };
}

// Ganze Spur aus der Historie (17.11.2026, zum Testen): Die Karte haelt live nur die letzten MAX_TRAIL_POINTS Punkte; diese Abfrage liest die
// vollstaendige Aufzeichnung (gleiche Rausch-Filterung wie die Zeitmessung) und duennt sie auf hoechstens "max" Punkte aus.
//   mode 'segment': ab der letzten Pause (Luecke > gapMs) = "letzte Fahrt";  'hours': letzte N Stunden;  'all': alles.
const TRACK_MAX_DEFAULT = 3000;
const TRACK_MAX_LIMIT = 10000;
const TRACK_SEGMENT_GAP_MS = 30 * 60 * 1000;
function getTrack(id, { mode = 'segment', hours = 24, max = TRACK_MAX_DEFAULT, gapMs = TRACK_SEGMENT_GAP_MS } = {}) {
  if (!trackers[id]) return null;
  const fixes = timing.normalizeFixes(readHistoryCached(id));   // Kopie: sortiert, ohne Duplikate und Stillstandsrauschen
  let start = 0;
  if (mode === 'segment') {
    start = Math.max(0, fixes.length - 1);
    while (start > 0 && fixes[start].ts - fixes[start - 1].ts <= gapMs) start -= 1;
  } else if (mode === 'hours') {
    const from = Date.now() - hours * 3600 * 1000;
    start = fixes.findIndex((f) => f.ts >= from);
    if (start < 0) start = fixes.length;
  }
  const part = fixes.slice(start);
  const limit = Math.max(2, Math.min(TRACK_MAX_LIMIT, Math.floor(max) || TRACK_MAX_DEFAULT));
  const points = decimate(part, limit).map((f) => ({ lat: f.lat, lon: f.lon, ts: f.ts, speed: f.speed ?? null }));
  return { mode, total: part.length, shown: points.length, from: part.length ? part[0].ts : null, to: part.length ? part[part.length - 1].ts : null, points };
}

function listPublicTrackers() {
  return listTrackers().map((t) => getPublicTracker(t.id));
}

function clearTrail(id) {
  if (!positions[id]) return false;
  positions[id].trail = positions[id].latest ? [positions[id].latest] : [];
  scheduleSave();
  return true;
}

module.exports = {
  readHistoryCached,
  historySummary,
  flush,
  findTrackerByToken,
  decimate,
  staleMap,
  getTrack,
  importPositions,
  onlineMap,
  getTrackerByLoraId,
  setLoraId,
  readHistory,
  loadJson,
  saveJsonAtomic,
  DATA_DIR,
  createTracker,
  listTrackers,
  getTracker,
  deleteTracker,
  getConfig,
  setConfig,
  verifyToken,
  renameTracker,
  recordPosition,
  recordStatus,
  getPublicTracker,
  listPublicTrackers,
  clearTrail,
  STALE_AFTER_MS
};
