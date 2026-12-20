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
 *             oder passiert, ODER weit aussen umrundet: die Spur kreuzt den Rundungsstrahl hinter der Boje (bis rayM, siehe roundingRay). Beide Richtungen zaehlen in derselben Rangliste (der Wind kommt nicht immer von derselben Seite).
 *  - Ziel   = erster Durchgang durch die Ziellinie (eigene Ziellinie des Kurses, sonst die Start-Linie), egal in welche Richtung, nach der letzten Boje.
 *             Rueckwaerts gefahren tauschen Start- und Ziellinie die Rollen (Kurs beidseitig fahrbar).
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
  lineTolM: 3,           // GPS-Toleranz an den Linien-Enden (wie bei den Wettfahrten)
  rayM: 1000             // Rundung auch weit aussen: Spur kreuzt den "Rundungsstrahl" hinter der Boje bis so weit (siehe roundingRay).
                         // 300 m war zu kurz: bei Radius 250 m blieben nur 50 m ausserhalb des Kreises (Spiel 20.12.: Boje 1 rund 350 m hinten umrundet, zaehlte nicht)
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
 * Rundungsstrahl einer Boje: zeigt von der Boje nach aussen, weg vom Kurs (Winkelhalbierende weg von der vorherigen und der naechsten Station,
 * bei der ersten/letzten Boje ist das die Linie). Wer die Boje umrundet, kreuzt diesen Strahl - egal in welchem Abstand. So zaehlt auch eine weit
 * aussen (schlecht) gerundete Boje, waehrend ein Boot, das vorher abdreht, den Strahl nie kreuzt. null, wenn vorher und nachher fast in einer
 * Flucht liegen (Boje wird nur passiert, nicht gerundet): dann gilt nur der Radius.
 * Koordinaten in Metern (x Ost, y Nord). Auch vom Segelspiel zum Zeichnen benutzt.
 */
function roundingRay(prev, m, next) {
  const unit = (dx, dy) => { const l = Math.hypot(dx, dy); return l < 1 ? null : { x: dx / l, y: dy / l }; };
  const a = unit(m.x - prev.x, m.y - prev.y);
  const b = unit(m.x - next.x, m.y - next.y);
  if (!a || !b) return null;
  const d = unit(a.x + b.x, a.y + b.y);
  if (!d || a.x * b.x + a.y * b.y < -0.94) return null;                  // Winkel ueber ~160 Grad: keine Rundung
  return d;
}

/** Erster Zeitpunkt ab tFrom, an dem die Spur den Strahl (Boje m, Richtung d, Laenge len) kreuzt; null, wenn nie bis tTo. */
function rayCrossing(pts, m, d, len, tFrom, tTo) {
  for (let i = 1; i < pts.length; i += 1) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    if (p1.t < tFrom) continue;
    if (p0.t > tTo) break;
    const ex = p1.x - p0.x;
    const ey = p1.y - p0.y;
    const den = ex * d.y - ey * d.x;
    if (Math.abs(den) < 1e-9) continue;
    const wx = m.x - p0.x;
    const wy = m.y - p0.y;
    const u = (wx * d.y - wy * d.x) / den;                                // Anteil auf dem Spur-Stueck
    const r = (wx * ey - wy * ex) / den;                                  // Abstand laengs des Strahls
    if (u < 0 || u > 1 || r < 0 || r > len) continue;
    const t = p0.t + u * (p1.t - p0.t);
    if (t >= tFrom && t <= tTo) return { t, x: p0.x + u * ex, y: p0.y + u * ey, distM: r };
  }
  return null;
}

/**
 * Bojen der Reihe nach finden (Ersatz fuer course.detectRoundings): je Boje das fruehere von "Rundung/Vorbeifahrt im Radius" und "Strahl gekreuzt".
 */
function roundMarks(win, list, rays, tFrom, tTo, o, turnOpts, mid) {
  const evs = [];
  let t = tFrom;
  for (let k = 0; k < list.length; k += 1) {
    const prev = k === 0 ? mid : list[k - 1];
    const near = courseLib.detectRoundings(win, [list[k]], t, tTo, o.radiusM, turnOpts, prev, 1)[0] || null;
    const ray = !list[k].gate && rays[k] ? rayCrossing(win, list[k], rays[k], o.rayM, t, tTo) : null;
    const ev = near && (!ray || near.t <= ray.t) ? { ...near, k } : ray ? { k, t: ray.t, x: ray.x, y: ray.y, passOnly: false, ...(ray.distM > o.radiusM ? { wide: Math.round(ray.distM) } : {}) } : null;   // Hinweis nur ausserhalb des Radius
    if (!ev) break;
    evs.push(ev);
    t = ev.t;
  }
  return evs;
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
  const lineCross = timing.findCrossings(pl, fixes, null, tol).filter((c) => !c.onExtension);
  const finishCross = finishPl ? timing.findCrossings(finishPl, fixes, null, tol).filter((c) => !c.onExtension) : lineCross;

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

  // Der Kurs zaehlt in beiden Richtungen, damit er bei jeder Windrichtung gesegelt werden kann: vorwaerts (Start-Linie, Bojen 1, 2, 3, Ziel)
  // oder rueckwaerts (Ziellinie als Start, Bojen 3, 2, 1, Start-Linie als Ziel; ohne eigene Ziellinie dieselbe Linie). Beide in derselben Rangliste.
  const FLIP = { port: 'starboard', starboard: 'port' };
  // Mitte der Ziellinie (fuer den Rundungsstrahl der letzten Boje), sonst die Start-Linie
  const endMid = finishPl ? pl.proj(finishPl.unproj({ x: finishPl.a.x + finishPl.dx / 2, y: finishPl.a.y + finishPl.dy / 2 })) : mid;
  const orders = [{ dir: 'vorwaerts', idx: marksXY.map((_, i) => i), starts: lineCross, finishes: finishCross, from: mid, end: endMid }];
  if (marksXY.length > 1 || finishPl) {
    orders.push({ dir: 'rueckwaerts', idx: marksXY.map((_, i) => marksXY.length - 1 - i), starts: finishCross, finishes: lineCross, from: endMid, end: mid });
  }
  orders.forEach((ord) => {
    ord.xy = ord.idx.map((i) => marksXY[i]);
    ord.rays = ord.xy.map((m, k) => roundingRay(k === 0 ? ord.from : ord.xy[k - 1], m, k === ord.xy.length - 1 ? ord.end : ord.xy[k + 1]));
    // Verlangte Umrundungsseite: rueckwaerts gefahren liegt die Boje auf der anderen Seite
    ord.want = ord.idx.map((i) => {
      const r = marks[i] && (marks[i].rounding === 'port' || marks[i].rounding === 'starboard') ? marks[i].rounding : null;
      return r && ord.dir === 'rueckwaerts' ? FLIP[r] : r;
    });
  });

  const byFinish = new Map();
  const tries = new Map();                                                       // weitester ungueltiger Versuch je Start-Durchgang
  orders.forEach((ord) => ord.starts.forEach((s, idx) => {
    const tMax = Math.min(segEndAt(s.ts), to);
    // Nur den Ausschnitt um diese Fahrt betrachten (Daten ueber Monate): 60 s Vorlauf fuer die Kursbestimmung an der ersten Boje
    const win = pts.slice(lowerBound(pts, s.ts - 60000), lowerBound(pts, tMax + 60000));
    const evs = ord.xy.length ? roundMarks(win, ord.xy, ord.rays, s.ts, tMax, o, turnOpts, ord.from) : [];
    const lastMarkTs = evs.length ? evs[evs.length - 1].t : s.ts;
    const fin = evs.length === ord.xy.length
      ? ord.finishes.find((f) => f.ts > lastMarkTs && f.ts > s.ts && f.ts - s.ts >= minMs && f.ts <= tMax) || null
      : null;
    if (fin) {
      const warnings = [];
      evs.forEach((e) => {
        const want = ord.want[e.k];
        if (!want || ord.xy[e.k].gate) return;
        const side = courseLib.sideAtClosest(win, ord.xy[e.k], e.t);
        if (side && side !== want) warnings.push(`Boje ${ord.idx[e.k] + 1} ${SIDE[side]} gelassen, verlangt ist ${SIDE[want]} - bitte pruefen`);
      });
      evs.filter((e) => e.wide != null).forEach((e) => warnings.push(`Boje ${ord.idx[e.k] + 1} weit aussen gerundet (Spur ${e.wide} m hinter der Boje, ausserhalb des Radius ${o.radiusM} m)`));
      if (fin.uncertaintyMs > 10000) warnings.push(`Zieldurchgang unsicher: Luecke von ${Math.round(fin.uncertaintyMs / 1000)} s zwischen den GPS-Positionen`);
      if (s.uncertaintyMs > 10000) warnings.push(`Startdurchgang unsicher: Luecke von ${Math.round(s.uncertaintyMs / 1000)} s zwischen den GPS-Positionen`);
      const run = {
        startTs: s.ts,
        finishTs: fin.ts,
        elapsedSec: (fin.ts - s.ts) / 1000,
        direction: ord.dir,
        uncertaintyMs: Math.max(s.uncertaintyMs, fin.uncertaintyMs),
        marks: evs.map((e) => ({ n: ord.idx[e.k] + 1, ts: e.t, passOnly: !!e.passOnly, ...(e.wide != null ? { wideM: e.wide } : {}) })),
        warnings
      };
      const prev = byFinish.get(fin.ts);
      if (!prev || run.startTs > prev.startTs) byFinish.set(fin.ts, run);   // Neustart: der spaetere Start (kuerzere Fahrt) zaehlt
      return;
    }
    const next = ord.starts[idx + 1];
    const item = {
      startTs: s.ts, direction: ord.dir, marksDone: evs.length, of: ord.xy.length,
      nextMark: evs.length < ord.xy.length ? ord.idx[evs.length] + 1 : null, firstMarkTs: evs.length ? evs[0].t : null,
      superseded: !!(next && evs.length && next.ts < evs[0].t),
      stillRunning: tMax === lastTs && lastTs >= now - gapMs && now <= to        // Tracker sendet noch, Cup laeuft noch
    };
    const t0 = tries.get(s.ts);
    if (!t0 || item.marksDone > t0.marksDone) tries.set(s.ts, item);
  }));
  for (const [ts, t] of [...tries.entries()].sort((x, y) => x[0] - y[0])) {
    if (byFinishHas(byFinish, ts)) continue;
    const { stillRunning, superseded, ...item } = t;
    // Laufende Fahrt: von den parallelen Kandidaten die mit den meisten Bojen (bei Gleichstand der spaetere Start)
    if (stillRunning) {
      const o0 = result.open;
      if (!o0 || item.marksDone > o0.marksDone || (item.marksDone === o0.marksDone && ts > o0.startTs)) result.open = item;
      continue;
    }
    // Abgebrochener Versuch: nur melden, wenn er wirklich angefangen wurde (erste Boje erreicht) und kein neuer Start ihn vorher abgeloest hat
    if (!item.marksDone || superseded) continue;
    item.reason = item.marksDone < item.of
      ? `Boje ${item.nextMark} nicht gerundet (Radius ${o.radiusM} m)`
      : 'kein Zieldurchgang (Tracker vorher ausgeschaltet oder Cup-Ende)';
    result.incomplete.push(item);
  }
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

module.exports = { findRuns, rankBy, runId, roundingRay, DEFAULTS };
