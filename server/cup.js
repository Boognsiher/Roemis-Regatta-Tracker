'use strict';

/**
 * Cup-Modus: Fahrten-Erkennung (reine Funktionen, keine I/O).
 *
 * Ein Cup laeuft ueber Wochen oder Monate auf einem fest abgesteckten Kurs (Start-Linie, Bojen in fester Reihenfolge, Ziel). Jedes Boot
 * schaltet seinen Tracker ein, wann es will, und faehrt den Kurs ab - so oft es will. Es gibt kein Startsignal: Die Zeit einer Fahrt
 * laeuft vom eigenen Durchgang durch die Start-Linie bis zum Durchgang durch die Ziellinie.
 *
 * Regeln (mit der Wettfahrtleitung abgestimmt am 15.12.2026):
 *  - Start  = Durchgang durch die Start-Linie zwischen den Marken, in BEIDE Richtungen. Jeder Durchgang eroeffnet eine neue Kandidaten-Fahrt.
 *  - Bojen  = alle Bojen/Tore des Kurses in der vorgegebenen Reihenfolge, je innerhalb des Suchradius gerundet oder passiert.
 *  - Ziel   = erster Durchgang durch die Ziellinie (eigene Ziellinie des Kurses, sonst die Start-Linie), egal in welche Richtung, nach der letzten Boje.
 *  - Die Bahn darf die Linie mitten im Kurs kreuzen (z. B. Linie in der Mitte, Boje oben und unten): Ein solcher Durchgang beendet die laufende
 *    Fahrt nicht, er eroeffnet nur eine weitere Kandidaten-Fahrt, die parallel laeuft. Enden mehrere gueltige Kandidaten am selben Ziel-Durchgang,
 *    zaehlt der mit dem spaetesten Start (= die kuerzeste Fahrt). Ein Ziel-Durchgang ist zugleich der Start der naechsten Runde.
 *  - Keine Maximaldauer. Eine Fahrt endet aber, wenn der Tracker laenger als maxGapMinutes keine Position sendet (ausgeschaltet).
 *  - Mindestdauer minRunSeconds (Schutz gegen GPS-Zittern an der Linie).
 *  - Gewertet wird je Boot die schnellste gueltige, nicht gestrichene Fahrt (Streichen macht die Wettfahrtleitung, siehe regatta.js).
 */

const timing = require('./timing');
const courseLib = require('./course');

const DEFAULTS = {
  minRunSeconds: 120,
  maxGapMinutes: 60,     // laengere Funkstille = Tracker aus, Fahrt zu Ende
  radiusM: 250,
  lineTolM: 3            // GPS-Toleranz an den Linien-Enden (wie bei den Wettfahrten)
};

/** Fahrt-Kennung, stabil ueber Neuberechnungen (fuer das Streichen): Tracker und Start-Sekunde. */
const runId = (trackerId, startTs) => `${trackerId}-${Math.round(startTs / 1000)}`;

/** Index des ersten Elements mit t >= ts (binaere Suche, pts nach t sortiert). */
function lowerBound(pts, ts) {
  let lo = 0;
  let hi = pts.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (pts[mid].t < ts) lo = mid + 1; else hi = mid; }
  return lo;
}

/** Bojen ins lokale Meter-System der Start-Linie (Tor: Mitte plus Torlinie). */
function marksToXY(pl, marks) {
  return (marks || []).map((m) => {
    if (m.a && m.b) {
      const A = pl.proj(m.a);
      const B = pl.proj(m.b);
      return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, gate: { ax: A.x, ay: A.y, bx: B.x, by: B.y } };
    }
    return pl.proj(m);
  });
}

/**
 * Alle Fahrten eines Boots finden.
 * fixes: Rohdaten (werden normalisiert), marks: Bojen des Kurses [{lat,lon,rounding?} | {a,b}], finishPl: vorbereitete Ziellinie oder null (= Start-Linie).
 * Die Richtung der Linien spielt keine Rolle (der Referenzpunkt von prepareLine wird nur fuer die Rechnung gebraucht).
 * from/to: Zeitraum des Cups (ms), now: aktueller Zeitpunkt (fuer Fahrten, die noch unterwegs sind).
 * Rueckgabe: { runs: [{ startTs, finishTs, elapsedSec, uncertaintyMs, marks:[{n,ts}], warnings }], open: { startTs, marksDone, of } | null,
 *              incomplete: [{ startTs, marksDone, of, reason }] }
 */
function findRuns({ pl, finishPl = null, fixes: fixesRaw, marks = [], from = -Infinity, to = Infinity, now = Infinity, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const turnOpts = { ...courseLib.DEFAULTS, radiusM: o.radiusM };
  const fixes = timing.normalizeFixes(fixesRaw).filter((f) => f.ts >= from && f.ts <= to);
  const result = { runs: [], open: null, incomplete: [] };
  if (!pl || fixes.length < 2) return result;

  const tol = { finishTolM: o.lineTolM, startExtensionM: 0 };
  const starts = timing.findCrossings(pl, fixes, null, tol).filter((c) => !c.onExtension);
  const finishes = finishPl ? timing.findCrossings(finishPl, fixes, null, tol).filter((c) => !c.onExtension) : starts;

  // Ende des Abschnitts ohne grosse Funkluecke ab jedem Fix (Tracker aus = Fahrt zu Ende)
  const gapMs = o.maxGapMinutes * 60000;
  const segEnd = new Array(fixes.length);
  for (let i = fixes.length - 1; i >= 0; i -= 1) {
    segEnd[i] = i === fixes.length - 1 || fixes[i + 1].ts - fixes[i].ts > gapMs ? fixes[i].ts : segEnd[i + 1];
  }
  const segEndAt = (ts) => { let lo = 0, hi = fixes.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (fixes[m].ts <= ts) lo = m; else hi = m - 1; } return segEnd[lo]; };

  const pts = courseLib.toXY(pl, fixes);
  const marksXY = marksToXY(pl, marks);
  const mid = { x: pl.a.x + pl.dx / 2, y: pl.a.y + pl.dy / 2 };
  const lastTs = fixes[fixes.length - 1].ts;
  const minMs = o.minRunSeconds * 1000;
  const SIDE = { port: 'an Backbord', starboard: 'an Steuerbord' };

  const byFinish = new Map();
  starts.forEach((s, idx) => {
    const tMax = Math.min(segEndAt(s.ts), to);
    // Nur den Ausschnitt um diese Fahrt betrachten (Daten ueber Monate): 60 s Vorlauf fuer die Kursbestimmung an der ersten Boje
    const i0 = lowerBound(pts, s.ts - 60000);
    const i1 = lowerBound(pts, tMax + 60000);
    const win = pts.slice(i0, i1);
    const evs = marksXY.length ? courseLib.detectRoundings(win, marksXY, s.ts, tMax, o.radiusM, turnOpts, mid, 1) : [];
    const lastMarkTs = evs.length ? evs[evs.length - 1].t : s.ts;
    let fin = null;
    if (evs.length === marksXY.length) {
      fin = finishes.find((f) => f.ts > lastMarkTs && f.ts > s.ts && f.ts - s.ts >= minMs && f.ts <= tMax) || null;
    }
    if (fin) {
      const warnings = [];
      evs.forEach((e) => {
        const want = marks[e.k] && (marks[e.k].rounding === 'port' || marks[e.k].rounding === 'starboard') ? marks[e.k].rounding : null;
        if (!want || marksXY[e.k].gate) return;
        const side = courseLib.sideAtClosest(win, marksXY[e.k], e.t);
        if (side && side !== want) warnings.push(`Boje ${e.k + 1} ${SIDE[side]} gelassen, verlangt ist ${SIDE[want]} - bitte pruefen`);
      });
      if (fin.uncertaintyMs > 10000) warnings.push(`Zieldurchgang unsicher: Luecke von ${Math.round(fin.uncertaintyMs / 1000)} s zwischen den GPS-Positionen`);
      if (s.uncertaintyMs > 10000) warnings.push(`Startdurchgang unsicher: Luecke von ${Math.round(s.uncertaintyMs / 1000)} s zwischen den GPS-Positionen`);
      const run = {
        startTs: s.ts,
        finishTs: fin.ts,
        elapsedSec: (fin.ts - s.ts) / 1000,
        uncertaintyMs: Math.max(s.uncertaintyMs, fin.uncertaintyMs),
        marks: evs.map((e) => ({ n: e.k + 1, ts: e.t, passOnly: !!e.passOnly })),
        warnings
      };
      const prev = byFinish.get(fin.ts);
      if (!prev || run.startTs > prev.startTs) byFinish.set(fin.ts, run);   // Neustart: der spaetere Start (kuerzere Fahrt) zaehlt
      return;
    }
    // Keine gueltige Fahrt ab diesem Start. Nur melden, wenn sie wirklich angefangen wurde (Boje 1 erreicht) und kein neuer Start sie vorher abgeloest hat.
    const item = { startTs: s.ts, marksDone: evs.length, of: marksXY.length };
    const stillRunning = tMax === lastTs && lastTs >= now - gapMs && now <= to;   // Tracker sendet noch, Cup laeuft noch
    // Laufende Fahrt: von den parallelen Kandidaten die mit den meisten Bojen (bei Gleichstand der spaetere Start)
    if (stillRunning) {
      const o0 = result.open;
      if (!o0 || item.marksDone > o0.marksDone || (item.marksDone === o0.marksDone && s.ts > o0.startTs)) result.open = item;
      return;
    }
    const next = starts[idx + 1];
    if (!evs.length || (next && next.ts < evs[0].t)) return;
    item.reason = evs.length < marksXY.length
      ? `Boje ${evs.length + 1} nicht gerundet (Radius ${o.radiusM} m)`
      : 'kein Zieldurchgang (Tracker vorher ausgeschaltet oder Cup-Ende)';
    result.incomplete.push(item);
  });
  // Unvollstaendige Versuche, deren Start zu einer gueltigen Fahrt gehoert (Neustart davor), nicht doppelt melden
  result.runs = [...byFinish.values()].sort((a, b) => a.startTs - b.startTs);
  result.incomplete = result.incomplete.filter((x) => !result.runs.some((r) => x.startTs >= r.startTs && x.startTs <= r.finishTs));
  // Eine laufende Fahrt, die vor dem letzten Ziel begann, ist dort schon gewertet (oder abgeloest): nur Kandidaten nach dem letzten Ziel zeigen
  const lastFinish = result.runs.length ? Math.max(...result.runs.map((r) => r.finishTs)) : -Infinity;
  if (result.open && result.open.startTs < lastFinish) result.open = null;
  return result;
}

/**
 * Rangliste nach einer Zeit (key 'elapsedSec' oder 'correctedSec'), ganze Sekunden, gleiche Zeit = gleicher Rang. Schreibt e[rankKey].
 */
function rankBy(entries, key, rankKey) {
  const ranked = entries.filter((e) => e[key] != null).sort((x, y) => Math.round(x[key]) - Math.round(y[key]));
  let rank = 0;
  ranked.forEach((e, i) => {
    if (i === 0 || Math.round(e[key]) !== Math.round(ranked[i - 1][key])) rank = i + 1;
    e[rankKey] = rank;
  });
  entries.forEach((e) => { if (e[key] == null) e[rankKey] = null; });
  return entries;
}

module.exports = { findRuns, rankBy, runId, DEFAULTS };
