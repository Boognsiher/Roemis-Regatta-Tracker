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
 *  - Bojen  = alle Bojen/Tore des Kurses der Reihe nach, VORWAERTS (1, 2, 3) oder RUECKWAERTS (3, 2, 1), je innerhalb des Suchradius gerundet
 *             oder passiert. Beide Richtungen zaehlen in derselben Rangliste (der Wind kommt nicht immer von derselben Seite).
 *  - Ziel   = erster Durchgang durch die Ziellinie (eigene Ziellinie des Kurses, sonst die Start-Linie), egal in welche Richtung, nach der letzten Boje.
 *  - Die Bahn darf die Linie mitten im Kurs kreuzen (z. B. Linie in der Mitte, Boje oben und unten): Ein solcher Durchgang beendet die laufende
 *    Fahrt nicht, er eroeffnet nur eine weitere Kandidaten-Fahrt, die parallel laeuft. Enden mehrere gueltige Kandidaten am selben Ziel-Durchgang,
 *    zaehlt der mit dem spaetesten Start (= die kuerzeste Fahrt). Ein Ziel-Durchgang ist zugleich der Start der naechsten Runde.
 *  - Keine Maximaldauer. Eine Fahrt endet aber, wenn der Tracker laenger als maxGapMinutes keine Position sendet (ausgeschaltet).
 *  - Mindestdauer minRunSeconds (Schutz gegen GPS-Zittern an der Linie).
 *  - Ueberlappende gueltige Runden: es bleibt die Folge ohne Ueberlappung, jeweils die zuerst beendete Runde zuerst.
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

/** Gibt es schon eine gueltige Fahrt mit diesem Start (in der anderen Richtung)? */
const byFinishHas = (map, startTs) => [...map.values()].some((r) => r.startTs === startTs);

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

  // Der Kurs zaehlt in beiden Richtungen (Bojen vorwaerts 1, 2, 3 ... oder rueckwaerts ... 3, 2, 1), damit er bei jeder Windrichtung gesegelt
  // werden kann. Jeder Linien-Durchgang eroeffnet je Richtung einen Kandidaten; beide kommen in dieselbe Rangliste.
  const FLIP = { port: 'starboard', starboard: 'port' };
  const orders = [{ dir: 'vorwaerts', idx: marksXY.map((_, i) => i) }];
  if (marksXY.length > 1) orders.push({ dir: 'rueckwaerts', idx: marksXY.map((_, i) => marksXY.length - 1 - i) });
  orders.forEach((ord) => {
    ord.xy = ord.idx.map((i) => marksXY[i]);
    // Verlangte Umrundungsseite: rueckwaerts gefahren liegt die Boje auf der anderen Seite
    ord.want = ord.idx.map((i) => {
      const r = marks[i] && (marks[i].rounding === 'port' || marks[i].rounding === 'starboard') ? marks[i].rounding : null;
      return r && ord.dir === 'rueckwaerts' ? FLIP[r] : r;
    });
  });

  const byFinish = new Map();
  starts.forEach((s, idx) => {
    const tMax = Math.min(segEndAt(s.ts), to);
    // Nur den Ausschnitt um diese Fahrt betrachten (Daten ueber Monate): 60 s Vorlauf fuer die Kursbestimmung an der ersten Boje
    const i0 = lowerBound(pts, s.ts - 60000);
    const i1 = lowerBound(pts, tMax + 60000);
    const win = pts.slice(i0, i1);
    const stillRunning = tMax === lastTs && lastTs >= now - gapMs && now <= to;   // Tracker sendet noch, Cup laeuft noch
    const next = starts[idx + 1];
    let bestTry = null;                                                          // weitester ungueltiger Versuch dieses Starts
    orders.forEach((ord) => {
      const evs = ord.xy.length ? courseLib.detectRoundings(win, ord.xy, s.ts, tMax, o.radiusM, turnOpts, mid, 1) : [];
      const lastMarkTs = evs.length ? evs[evs.length - 1].t : s.ts;
      const fin = evs.length === ord.xy.length
        ? finishes.find((f) => f.ts > lastMarkTs && f.ts > s.ts && f.ts - s.ts >= minMs && f.ts <= tMax) || null
        : null;
      if (fin) {
        const warnings = [];
        evs.forEach((e) => {
          const want = ord.want[e.k];
          if (!want || ord.xy[e.k].gate) return;
          const side = courseLib.sideAtClosest(win, ord.xy[e.k], e.t);
          if (side && side !== want) warnings.push(`Boje ${ord.idx[e.k] + 1} ${SIDE[side]} gelassen, verlangt ist ${SIDE[want]} - bitte pruefen`);
        });
        if (fin.uncertaintyMs > 10000) warnings.push(`Zieldurchgang unsicher: Luecke von ${Math.round(fin.uncertaintyMs / 1000)} s zwischen den GPS-Positionen`);
        if (s.uncertaintyMs > 10000) warnings.push(`Startdurchgang unsicher: Luecke von ${Math.round(s.uncertaintyMs / 1000)} s zwischen den GPS-Positionen`);
        const run = {
          startTs: s.ts,
          finishTs: fin.ts,
          elapsedSec: (fin.ts - s.ts) / 1000,
          direction: ord.dir,
          uncertaintyMs: Math.max(s.uncertaintyMs, fin.uncertaintyMs),
          marks: evs.map((e) => ({ n: ord.idx[e.k] + 1, ts: e.t, passOnly: !!e.passOnly })),
          warnings
        };
        const prev = byFinish.get(fin.ts);
        if (!prev || run.startTs > prev.startTs) byFinish.set(fin.ts, run);   // Neustart: der spaetere Start (kuerzere Fahrt) zaehlt
        return;
      }
      const item = {
        startTs: s.ts, direction: ord.dir, marksDone: evs.length, of: ord.xy.length,
        nextMark: evs.length < ord.xy.length ? ord.idx[evs.length] + 1 : null, firstMarkTs: evs.length ? evs[0].t : null
      };
      if (!bestTry || item.marksDone > bestTry.marksDone) bestTry = item;
    });
    if (!bestTry || byFinishHas(byFinish, s.ts)) return;
    const item = bestTry;
    // Laufende Fahrt: von den parallelen Kandidaten die mit den meisten Bojen (bei Gleichstand der spaetere Start)
    if (stillRunning) {
      const o0 = result.open;
      if (!o0 || item.marksDone > o0.marksDone || (item.marksDone === o0.marksDone && s.ts > o0.startTs)) result.open = item;
      return;
    }
    // Abgebrochener Versuch: nur melden, wenn er wirklich angefangen wurde (erste Boje erreicht) und kein neuer Start ihn vorher abgeloest hat
    if (!item.marksDone || (next && next.ts < item.firstMarkTs)) return;
    item.reason = item.marksDone < item.of
      ? `Boje ${item.nextMark} nicht gerundet (Radius ${o.radiusM} m)`
      : 'kein Zieldurchgang (Tracker vorher ausgeschaltet oder Cup-Ende)';
    result.incomplete.push(item);
  });
  // Unvollstaendige Versuche, deren Start zu einer gueltigen Fahrt gehoert (Neustart davor), nicht doppelt melden
  // Ein Boot segelt nie zwei Runden gleichzeitig: ueberlappende gueltige Runden (z. B. Linie in der Mitte -> eine versetzte Runde von der Mitte
  // der 1. bis zur Mitte der 2. Runde) werden ausgeblendet. Behalten wird der Reihe nach jeweils die Runde, die zuerst fertig ist
  // (Entscheid der Wettfahrtleitung 15.12.2026). Ein Ziel-Durchgang darf zugleich der Start der naechsten Runde sein.
  const kept = [];
  let keptFinish = -Infinity;
  for (const r of [...byFinish.values()].sort((a, b) => a.finishTs - b.finishTs)) {
    if (r.startTs < keptFinish) continue;
    kept.push(r);
    keptFinish = r.finishTs;
  }
  result.runs = kept.sort((a, b) => a.startTs - b.startTs);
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
