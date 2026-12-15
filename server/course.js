'use strict';

/**
 * Kurs (Bojen) und Live-Rangliste - reine Funktionen ohne I/O.
 *
 * Der Kurs ist eine grobe, von Hand gezeichnete Strecke fuer EINE Runde (Bojen in Fahrtreihenfolge, ohne Start/Ziel-Linie).
 * Die genauen Bojenpositionen werden aus den Aufzeichnungen der Boote bestimmt: In der Naehe jedes gezeichneten Punkts
 * suchen wir pro Boot den Punkt mit der staerksten Kursaenderung (Rundung); der Median ueber alle Boote und Runden ist die
 * Bojenposition. Die gezeichneten Strecken dienen nur dazu, die Bojen zu finden (keine Wendewinkel).
 *
 * Fortschritt eines Boots = zurueckgelegte Strecke entlang  Linie -> Boje 1 -> ... -> Boje n -> Linie (je Runde).
 * Rangliste = geschaetzte berechnete Zielzeit: (verstrichene Zeit * Gesamtstrecke / Fortschritt) * 100 / Yardstick.
 * Referenz fuer den Abstand ist das vorderste Boot (groesster Fortschritt) und das Boot mit der besten berechneten Zeit.
 */

const timing = require('./timing');

const DEFAULTS = {
  radiusM: 250,         // Suchradius um die gezeichneten Punkte
  refineRadiusM: 120,   // Suchradius um die verfeinerten Bojen (2. Durchgang)
  minTurnDeg: 25,       // ab dieser Kursaenderung gilt ein Punkt als Rundung, sonst nur als Vorbeifahrt
  turnWindowS: 20,      // Zeitfenster vor/nach dem Punkt zur Kursbestimmung
  outlierM: 80,         // Wendepunkte weiter als das von der Mitte weg werden verworfen
  minProgressFrac: 0.03, // Prognose erst ab diesem Anteil der Gesamtstrecke ...
  minElapsedS: 60       // ... und nach dieser Zeit
};

const dist = (p, q) => Math.hypot(p.x - q.x, p.y - q.y);
const bearing = (p, q) => ((Math.atan2(q.x - p.x, q.y - p.y) * 180) / Math.PI + 360) % 360;
const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };
const median = (arr) => { const s = [...arr].sort((a, b) => a - b); const n = s.length; return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

function toXY(pl, fixes) {
  return fixes.map((f) => { const q = pl.proj(f); return { t: f.ts, x: q.x, y: q.y }; });
}

/**
 * Punkt der staerksten Kursaenderung (Rundung) innerhalb eines Besuchs [i0..i1] um die Boje m.
 * Nur Punkte innerhalb von maxDistM kommen als Rundung in Frage. Ohne deutliche Kursaenderung (Vorbeifahrt) zaehlt der
 * naechste Punkt, aber nur, wenn er nah genug an der Boje liegt (passMaxM).
 */
/**
 * Auf welcher Seite des Boots liegt die Boje m, wenn das Boot von p nach q faehrt? 'port' = Backbord (links, Boje an Backbord gelassen = gegen den
 * Uhrzeigersinn gerundet), 'starboard' = Steuerbord (rechts, im Uhrzeigersinn). null, wenn die Boje fast auf der Fahrtlinie liegt (unter 3 m, nicht unterscheidbar).
 * Koordinaten: x Ost, y Nord.
 */
function markSide(p, q, m) {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy);
  if (len < 8) return null;
  const c = (dx * (m.y - p.y) - dy * (m.x - p.x)) / len;      // seitlicher Abstand der Boje, positiv = links der Fahrtrichtung
  if (Math.abs(c) < 3) return null;
  return c > 0 ? 'port' : 'starboard';
}

/**
 * Seite der Boje zur Fahrtrichtung am Punkt der groessten Naehe (innerhalb +-60 s um tCenter): 'port' = Boje links, 'starboard' = rechts.
 * Fahrtrichtung aus den Punkten um die Naehe (+-6 s, bei langsamer Fahrt bis +-20 s, damit die Sehne mindestens 8 m lang ist).
 * null = Boje fast auf der Fahrtlinie (< 5 m); undefined = nicht bestimmbar (zu wenig Punkte/Bewegung).
 */
function sideAtClosest(pts, m, tCenter) {
  let j = -1;
  let best = Infinity;
  for (let i = 0; i < pts.length; i += 1) {
    if (Math.abs(pts[i].t - tCenter) > 60000) continue;
    const d = dist(pts[i], m);
    if (d < best) { best = d; j = i; }
  }
  if (j < 0) return undefined;
  if (best < 5) return null;
  for (const w of [6000, 10000, 20000]) {
    let a = j;
    while (a > 0 && pts[j].t - pts[a - 1].t <= w) a -= 1;
    let b = j;
    while (b < pts.length - 1 && pts[b + 1].t - pts[j].t <= w) b += 1;
    if (a === b) continue;
    const s = markSide(pts[a], pts[b], m);
    if (s !== null || Math.hypot(pts[b].x - pts[a].x, pts[b].y - pts[a].y) >= 8) return s;
  }
  return undefined;
}

function findApex(pts, i0, i1, m, o, maxDistM = Infinity, passMaxM = Infinity) {
  const W = o.turnWindowS * 1000;
  let best = null;
  let closest = null;
  for (let j = i0; j <= i1; j += 1) {
    const dm = dist(pts[j], m);
    if (dm > maxDistM) continue;
    let a = j;
    while (a > 0 && pts[j].t - pts[a].t < W) a -= 1;
    if (pts[j].t - pts[a].t < W) continue;                  // zu wenig Vorlauf
    let b = j;
    while (b < pts.length - 1 && pts[b].t - pts[j].t < W) b += 1;
    if (pts[b].t - pts[j].t < W) continue;                  // noch zu wenig Nachlauf (Boot gerade erst an der Boje)
    const still = dist(pts[a], pts[j]) < 8 || dist(pts[j], pts[b]) < 8;
    const turn = still ? 0 : angDiff(bearing(pts[a], pts[j]), bearing(pts[j], pts[b]));
    // mit Vorzeichen: positiv = Rechtsdrehung (im Uhrzeigersinn), negativ = Linksdrehung
    const signed = still ? 0 : ((bearing(pts[j], pts[b]) - bearing(pts[a], pts[j]) + 540) % 360) - 180;
    if (!best || turn > best.turn) best = { j, turn, signed, dm, a, b };
    if (!closest || dm < closest.dm) closest = { j, turn, signed, dm, a, b };
  }
  if (!best) return null;
  if (best.turn >= o.minTurnDeg) {
    const p = pts[best.j];
    // Rundung: die Boje liegt auf der Innenseite der Kurve (Rechtsdrehung = Steuerbord, Linksdrehung = Backbord). Die Sehne a-b schneidet die Ecke ab und taugt hier nicht.
    return { t: p.t, x: p.x, y: p.y, turn: best.turn, passOnly: false, side: best.dm < 5 ? null : best.signed > 0 ? 'starboard' : 'port' };   // wer die Boje fast beruehrt, laesst sich nicht sicher einer Seite zuordnen
  }
  if (closest.dm > passMaxM) return null;                   // zu weit weg fuer eine blosse Vorbeifahrt
  const p = pts[closest.j];
  return { t: p.t, x: p.x, y: p.y, turn: closest.turn, passOnly: true, side: markSide(pts[closest.a], pts[closest.b], m) };
}

/**
 * Tor: zwei Marken. Gezaehlt wird die erste Kreuzung der Verbindungslinie von der Anfahrtsseite (Seite, auf der der
 * vorherige Punkt des Kurses liegt) auf die andere Seite, zwischen den Marken (mit etwas Toleranz fuer GPS-Fehler).
 */
function gateCrossing(pts, gate, fromIdx, tFrom, tTo, approach, tolM = 15) {
  const A = { x: gate.ax, y: gate.ay };
  const dx = gate.bx - gate.ax;
  const dy = gate.by - gate.ay;
  const len2 = dx * dx + dy * dy;
  const len = Math.sqrt(len2);
  if (len < 1) return null;
  const side = (p) => dx * (p.y - A.y) - dy * (p.x - A.x);
  const sa = Math.sign(side(approach)) || 1;
  for (let i = Math.max(fromIdx, 1); i < pts.length; i += 1) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    if (p1.t > tTo) break;
    if (p1.t < tFrom) continue;
    const s0 = side(p0);
    const s1 = side(p1);
    if (Math.sign(s0) === sa && Math.sign(s1) === -sa) {
      const u = s0 / (s0 - s1);
      const x = p0.x + (p1.x - p0.x) * u;
      const y = p0.y + (p1.y - p0.y) * u;
      const along = ((x - A.x) * dx + (y - A.y) * dy) / len2;
      if (along >= -tolM / len && along <= 1 + tolM / len) return { index: i, t: p0.t + (p1.t - p0.t) * u, x, y };
    }
  }
  return null;
}

/**
 * Rundungen der Reihe nach (Boje 1, 2, ...) im Zeitfenster [tFrom, tTo].
 * Ein "Besuch" beginnt beim Betreten des Kreises (radiusM) und endet erst deutlich ausserhalb (Hysterese), damit
 * GPS-Rauschen an der Kreisgrenze ihn nicht zerhackt.
 */
function detectRoundings(pts, marks, tFrom, tTo, radiusM, o, mid, passFrac = 0.6) {
  const events = [];
  const outR = radiusM * 1.2 + 20;
  let i = 0;
  while (i < pts.length && pts[i].t < tFrom) i += 1;
  let k = 0;
  while (k < marks.length && i < pts.length) {
    const m = marks[k];
    if (m.gate) {
      const prev = k === 0 ? mid : marks[k - 1];
      const g = gateCrossing(pts, m.gate, i, tFrom, tTo, prev || { x: m.x, y: m.y - 1 });
      if (!g) break;
      events.push({ k, t: g.t, x: g.x, y: g.y, turn: 0, passOnly: false, gate: true });
      i = g.index;
      k += 1;
      continue;
    }
    while (i < pts.length && pts[i].t <= tTo && dist(pts[i], m) > radiusM) i += 1;
    if (i >= pts.length || pts[i].t > tTo) break;
    const i0 = i;
    while (i < pts.length && pts[i].t <= tTo && dist(pts[i], m) <= outR) i += 1;
    const apex = findApex(pts, i0, i - 1, m, o, radiusM, radiusM * passFrac);
    if (apex) { events.push({ k, ...apex }); k += 1; continue; }
    if (i >= pts.length || pts[i].t > tTo) break;           // Besuch noch nicht abgeschlossen (Daten enden)
    // sonst: blosse Vorbeifahrt in grossem Abstand -> weiter nach einem naechsten Besuch suchen
  }
  return events;
}

/** Auswertung eines Boots gegen die Bojen: Runden (Linie) und Rundungen je Runde. */
function analyzeBoatCourse({ pl, fixes, race, marksXY, radiusM, o }) {
  const norm = timing.normalizeFixes(fixes);
  const analysis = timing.analyzeBoat(pl, norm, { startTs: race.startTs, laps: race.laps, minLapSeconds: race.minLapSeconds, endTs: race.endTs ?? null, lapMode: race.lapMode || 'bounce', startOnExtension: race.startOnExtension === true, finishPl: race.finishPl || null });
  const pts = toXY(pl, norm);
  const lastT = pts.length ? pts[pts.length - 1].t : race.startTs;
  const mid = { x: pl.a.x + pl.dx / 2, y: pl.a.y + pl.dy / 2 };
  const lapStarts = [race.startTs].concat(analysis.laps.map((l) => l.ts));
  const touched = Math.min(race.laps, analysis.laps.length + 1);
  const roundings = [];
  for (let l = 0; l < touched; l += 1) {
    const tTo = l < analysis.laps.length ? analysis.laps[l].ts : Math.min(lastT, race.endTs ?? Infinity);
    roundings.push(detectRoundings(pts, marksXY, lapStarts[l], tTo, radiusM, o, mid));
  }
  return { analysis, pts, roundings };
}

/** Median der Rundungspunkte je Boje (mit Ausreisser-Filter). */
function refineMarks(marksXY, perBoat, o) {
  return marksXY.map((m, k) => {
    if (m.gate) return { x: m.x, y: m.y, n: 0, gate: m.gate };       // Tore sind bekannte Positionen
    let pts = [];
    for (const b of perBoat) for (const lap of b.roundings) for (const e of lap) if (e.k === k) pts.push(e);
    const turning = pts.filter((e) => !e.passOnly);
    if (turning.length >= 2 || (turning.length === 1 && pts.length === 1)) pts = turning;
    if (!pts.length) return { x: m.x, y: m.y, n: 0 };
    let c = { x: median(pts.map((e) => e.x)), y: median(pts.map((e) => e.y)) };
    const keep = pts.filter((e) => dist(e, c) <= o.outlierM);
    if (keep.length) c = { x: median(keep.map((e) => e.x)), y: median(keep.map((e) => e.y)) };
    return { x: c.x, y: c.y, n: keep.length };
  });
}

function minSpacing(nodes) {
  let m = Infinity;
  for (let i = 1; i < nodes.length; i += 1) m = Math.min(m, dist(nodes[i - 1], nodes[i]));
  return m;
}

/** Bojen erkennen: 1. Durchgang mit gezeichneten Punkten, 2. Durchgang mit den gefundenen Positionen. */
function detectCourse({ pl, race: race0, boatsFixes, approxMarks, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const mid = { x: pl.a.x + pl.dx / 2, y: pl.a.y + pl.dy / 2 };
  // Langstrecke mit eigener Ziellinie: Ziel-Linie fuer die Auswertung vorbereiten und ihre Mitte (im Koordinatensystem der Start-Linie) merken
  const fl = race0.finishLine || null;
  const finishPl = fl ? timing.prepareLine(fl) : null;
  const race = finishPl ? { ...race0, finishPl } : race0;
  const endMid = finishPl ? (() => { const A = pl.proj(fl.a); const B = pl.proj(fl.b); return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 }; })() : null;
  const toXY = (m) => {
    if (m.a && m.b) {
      const A = pl.proj(m.a);
      const B = pl.proj(m.b);
      return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, gate: { ax: A.x, ay: A.y, bx: B.x, by: B.y } };
    }
    return pl.proj(m);
  };
  const outMark = (m, k, extra) => (m.gate
    ? { ...pl.unproj(m), gate: { a: approxMarks[k].a, b: approxMarks[k].b }, n: 0, approx: false, exact: true, drawn: approxMarks[k] }
    : { ...pl.unproj(m), ...extra, drawn: approxMarks[k] });
  const marks0 = approxMarks.map(toXY);

  // Exakte Positionen (von der Wettfahrtleitung eingegeben): nicht verfeinern, nur Rundungen je Boot erkennen
  if (o.exact) {
    const r = Math.min(o.radiusM, 0.4 * minSpacing([mid, ...marks0, mid]));
    const perBoat = boatsFixes.map((fixes) => analyzeBoatCourse({ pl, fixes, race, marksXY: marks0, radiusM: r, o }));
    return {
      marks: marks0.map((m, k) => (m.gate ? outMark(m, k) : { ...pl.unproj(m), n: 0, approx: false, exact: true, drawn: approxMarks[k] })),
      marksXY: marks0,
      mid,
      endMid,
      perBoat
    };
  }
  const r1 = Math.min(o.radiusM, 0.4 * minSpacing([mid, ...marks0, mid]));
  const run = (marks, radiusM) => boatsFixes.map((fixes) => analyzeBoatCourse({ pl, fixes, race, marksXY: marks, radiusM, o }));

  const pass1 = run(marks0, r1);
  const marks1 = refineMarks(marks0, pass1, o);
  const m1 = marks1.map((m) => ({ x: m.x, y: m.y, gate: m.gate }));
  const r2 = Math.min(o.refineRadiusM, 0.4 * minSpacing([mid, ...m1, mid]));
  const pass2 = run(m1, r2);
  const marks2 = refineMarks(m1, pass2, o);
  const finalMarks = marks2.map((m, k) => (m.n > 0 ? m : { ...marks1[k], n: marks1[k].n }));
  const finalXY = finalMarks.map((m) => ({ x: m.x, y: m.y, gate: m.gate }));
  // Falls sich durch die Verfeinerung Positionen verschoben haben, mit den endgueltigen Bojen neu auswerten
  const moved = finalXY.some((m, k) => dist(m, m1[k]) > 5);
  const per = moved ? run(finalXY, r2) : pass2;

  return {
    marks: finalMarks.map((m, k) => outMark(m, k, { n: m.n, approx: m.n === 0 })),
    marksXY: finalXY,
    mid,
    endMid,
    perBoat: per
  };
}

/** Geometrie einer Runde: Linienmitte -> Bojen -> Linienmitte (Langstrecke mit eigener Ziellinie: ... -> Mitte der Ziellinie). */
function courseGeometry(mid, marksXY, laps, endMid = null) {
  const nodes = [mid, ...marksXY, endMid || mid];
  const legLen = [];
  const cum = [0];
  for (let i = 1; i < nodes.length; i += 1) {
    const l = dist(nodes[i - 1], nodes[i]);
    legLen.push(l);
    cum.push(cum[cum.length - 1] + l);
  }
  const lapLen = cum[cum.length - 1];
  return { nodes, legLen, cum, lapLen, totalLen: lapLen * laps, laps };
}

/** Fortschritt (m) entlang des Kurses fuer Runde lap (0-basiert), marksDone Bojen gerundet, aktuelle Position pos. */
function progressMeters(geo, lap, marksDone, pos) {
  const k = clamp(marksDone, 0, geo.legLen.length - 1);
  const A = geo.nodes[k];
  const B = geo.nodes[k + 1];
  const L = geo.legLen[k];
  const f = L > 0 ? clamp(((pos.x - A.x) * (B.x - A.x) + (pos.y - A.y) * (B.y - A.y)) / (L * L), 0, 1) : 0;
  return lap * geo.lapLen + geo.cum[k] + f * L;
}

function speedKn(pts) {
  if (pts.length < 2) return null;
  const last = pts[pts.length - 1];
  let i = pts.length - 2;
  while (i > 0 && last.t - pts[i].t < 10000) i -= 1;
  const dt = (last.t - pts[i].t) / 1000;
  return dt > 0 ? (dist(pts[i], last) / dt) * 1.9438445 : null;
}

/**
 * Live-Rangliste.
 * boats: [{ trackerId, name, sailNo, helm, className, yardstick, fixes }], race: { startTs, laps, minLapSeconds, endTs, handicapFactor },
 * approxMarks: gezeichnete Bojenpunkte [{lat, lon}], now: Zeitpunkt (ms).
 * handicapFactor: Faktor des Wertungssystems (DSV 100, ÖSV 600; ohne Angabe 100 wie bisher). yardstick null = Klasse hat keine Zahl im
 * System der Wettfahrt: das Boot erscheint mit Fortschritt, aber ohne berechnete Zeit/Prognose und ohne Rang (noYardstick = true).
 */
function liveRanking({ line, race, approxMarks, boats, now, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const factor = race.handicapFactor > 0 ? race.handicapFactor : 100;
  const out = { updatedAt: now, elapsedSec: race.startTs == null ? null : Math.max(0, (now - race.startTs) / 1000), needsCourse: false, marks: [], lapLenM: null, totalM: null, entries: [], leaderId: null, foremostId: null };
  const pl = timing.prepareLine(line);
  if (!pl || race.startTs == null) return out;
  if (!approxMarks || !approxMarks.length) {
    out.needsCourse = true;
    return out;
  }

  const det = detectCourse({ pl, race, boatsFixes: boats.map((b) => b.fixes), approxMarks, options: o });
  const geo = courseGeometry(det.mid, det.marksXY, race.laps, det.endMid);
  out.marks = det.marks;
  out.lapLenM = geo.lapLen;
  out.totalM = geo.totalLen;

  const entries = boats.map((b, idx) => {
    const { analysis, pts, roundings } = det.perBoat[idx];
    const e = {
      trackerId: b.trackerId, name: b.name, sailNo: b.sailNo, helm: b.helm, className: b.className, yardstick: b.yardstick,
      status: 'NODATA', lapsDone: analysis.laps.length, lapNow: analysis.laps.length + 1, lapUncertain: false, marksDone: 0, progressM: 0, progressPct: 0, elapsedSec: null,
      correctedSec: null, projectedCorrectedSec: null, rank: null, gapCorrectedSec: null, gapM: null, speedKn: null, lastFixAgeSec: null
    };
    if (!(b.yardstick > 0)) e.noYardstick = true;
    if (!pts.length) return e;
    const last = pts[pts.length - 1];
    e.lastFixAgeSec = Math.max(0, (now - last.t) / 1000);
    e.speedKn = speedKn(pts);
    if (analysis.status === 'FIN') {
      e.status = 'FIN';
      e.lapsDone = race.laps;
      e.progressM = geo.totalLen;
      e.elapsedSec = analysis.elapsedSec;
      e.correctedSec = timing.correctedSeconds(analysis.elapsedSec, b.yardstick, factor);   // null, wenn die Klasse keine Zahl im System hat
    } else if (last.t < race.startTs) {
      e.status = 'PRESTART';
    } else {
      e.status = 'RACING';
      // Runde: gezaehlte Durchgaenge zwischen den Marken, bei Widerspruch gelten die Verlaengerungs-Durchgaenge (zeigen die Runde an)
      const lapNow = Math.min(race.laps, Math.max(analysis.laps.length + 1, (analysis.lapInfo && analysis.lapInfo.current) || 1));
      const lap = lapNow - 1;
      e.lapNow = lapNow;
      e.lapUncertain = !!(analysis.lapInfo && analysis.lapInfo.uncertain);
      const done = lap === analysis.laps.length ? (roundings[lap] || []).length : 0;
      e.marksDone = done;
      e.progressM = progressMeters(geo, lap, done, last);
      e.elapsedSec = (last.t - race.startTs) / 1000;
      // Details fuer die Anzeige (Klick auf ein Boot): Position, Kurs, naechstes Ziel (Boje/Tor/Ziel), Abstand, Peilung und VMG dorthin
      const ll = pl.unproj(last);
      e.pos = { lat: ll.lat, lon: ll.lon };
      let ia = pts.length - 2;
      while (ia > 0 && last.t - pts[ia].t < 10000) ia -= 1;
      const moved = ia >= 0 && dist(pts[ia], last) > 8;
      e.headingDeg = moved ? Math.round(bearing(pts[ia], last)) : null;
      const kNext = clamp(done, 0, geo.legLen.length - 1);
      const target = geo.nodes[kNext + 1];
      const isFinish = kNext + 1 >= geo.nodes.length - 1;
      e.nextMark = { label: isFinish ? 'Ziel' : (det.marksXY[kNext] && det.marksXY[kNext].gate ? `Tor ${kNext + 1}` : `Boje ${kNext + 1}`), distM: Math.round(dist(last, target)), bearingDeg: Math.round(bearing(last, target)) };
      if (e.speedKn != null && e.headingDeg != null) e.vmgKn = Math.round(e.speedKn * Math.cos((angDiff(e.headingDeg, e.nextMark.bearingDeg) * Math.PI) / 180) * 10) / 10;
      const frac = geo.totalLen > 0 ? e.progressM / geo.totalLen : 0;
      if (frac >= o.minProgressFrac && e.elapsedSec >= o.minElapsedS) {
        e.projectedCorrectedSec = timing.correctedSeconds((e.elapsedSec * geo.totalLen) / e.progressM, b.yardstick, factor);
      }
    }
    e.progressPct = geo.totalLen > 0 ? Math.min(100, (100 * e.progressM) / geo.totalLen) : 0;
    return e;
  });

  // Rang nach (End- oder prognostizierter) berechneter Zeit
  const time = (e) => (e.status === 'FIN' ? e.correctedSec : e.projectedCorrectedSec);
  const ranked = entries.filter((e) => time(e) != null).sort((a, b) => time(a) - time(b));
  ranked.forEach((e, i) => { e.rank = i + 1; });
  if (ranked.length) {
    out.leaderId = ranked[0].trackerId;
    const t0 = time(ranked[0]);
    ranked.forEach((e) => { e.gapCorrectedSec = time(e) - t0; });
  }
  const withData = entries.filter((e) => e.status === 'RACING' || e.status === 'FIN');
  if (withData.length) {
    const front = withData.reduce((a, b) => (b.progressM > a.progressM ? b : a));
    out.foremostId = front.trackerId;
    withData.forEach((e) => { e.gapM = front.progressM - e.progressM; });
  }
  addNeighbors(entries);
  entries.sort((a, b) => (a.rank ?? 1e6) - (b.rank ?? 1e6) || b.progressM - a.progressM || a.name.localeCompare(b.name, 'de'));
  out.entries = entries;
  return out;
}

/**
 * Nachbarn je Boot: das Boot direkt davor und dahinter nach Fortschritt auf dem Kurs (Abstand laengs der Bahn und Luftlinie) sowie in der Rangliste
 * (Abstand in berechneter Zeit zum Vorderen/Hinteren). Auch fuer zusammengefuehrte Klassen-Listen aufrufbar.
 */
function addNeighbors(entries) {
  const dm = (a, b) => {
    const k = Math.cos((a.lat * Math.PI) / 180);
    return Math.round(Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * k));
  };
  const racing = entries.filter((e) => e.pos && (e.status === 'RACING'));
  const byProgress = racing.slice().sort((a, b) => b.progressM - a.progressM);
  byProgress.forEach((e, i) => {
    const ahead = byProgress[i - 1];
    const behind = byProgress[i + 1];
    e.ahead = ahead ? { name: [ahead.sailNo, ahead.name].filter(Boolean).join(' '), courseM: Math.round(ahead.progressM - e.progressM), directM: dm(e.pos, ahead.pos) } : null;
    e.behind = behind ? { name: [behind.sailNo, behind.name].filter(Boolean).join(' '), courseM: Math.round(e.progressM - behind.progressM), directM: dm(e.pos, behind.pos) } : null;
  });
  const ranked = entries.filter((e) => e.rank != null).sort((a, b) => a.rank - b.rank);
  ranked.forEach((e, i) => {
    const up = ranked[i - 1];
    const down = ranked[i + 1];
    const t = (x) => (x.status === 'FIN' ? x.correctedSec : x.projectedCorrectedSec);
    e.rankAhead = up ? { name: [up.sailNo, up.name].filter(Boolean).join(' '), gapSec: Math.round(t(e) - t(up)) } : null;
    e.rankBehind = down ? { name: [down.sailNo, down.name].filter(Boolean).join(' '), gapSec: Math.round(t(down) - t(e)) } : null;
  });
}

/**
 * Langstrecke: Bojen der Reihe nach zwischen Start-Durchgang (startPassTs) und Ziel (endTs) pruefen. Gerundet/passiert zaehlt wie bei der Live-Rangliste
 * (Rundung ab minTurnDeg Kursaenderung innerhalb radiusM, blosse Vorbeifahrt bis 0.6 x radiusM, Tor = Durchfahrt). Rueckgabe je Boje: { k, t (ms) | null, passOnly }.
 * approxMarks sind die eingegebenen Bojen (exakt, nicht aus den Logs verfeinert).
 */
function checkMarks({ pl, fixes, approxMarks, startPassTs, endTs = null, options = {} }) {
  const o = { ...DEFAULTS, ...options };
  const toXYm = (m) => {
    if (m.a && m.b) {
      const A = pl.proj(m.a);
      const B = pl.proj(m.b);
      return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, gate: { ax: A.x, ay: A.y, bx: B.x, by: B.y } };
    }
    return pl.proj(m);
  };
  const marksXY = approxMarks.map(toXYm);
  const pts = toXY(pl, timing.normalizeFixes(fixes));
  const mid = { x: pl.a.x + pl.dx / 2, y: pl.a.y + pl.dy / 2 };
  // Jede Boje einzeln suchen: eine ausgelassene Boje soll die spaeteren nicht verdecken (die Reihenfolge wird danach geprueft)
  const tTo = endTs == null ? Infinity : endTs;
  const out = marksXY.map((m, k) => {
    const prev = k === 0 ? mid : marksXY[k - 1];
    // Langstrecke: eine Vorbeifahrt innerhalb des eingestellten Radius gilt als Boje passiert (volle Toleranz; bei Rundkurs/Live-Rangliste strenger: 0.6 x Radius)
    const ev = detectRoundings(pts, [m], startPassTs, tTo, o.radiusM, o, prev, o.passFrac ?? 1)[0];
    // Umrundungsrichtung: gewuenscht (approxMarks[k].rounding 'port'/'starboard', sonst beliebig) gegen die beobachtete Seite; Tore haben keine Seite
    const want = approxMarks[k].rounding === 'port' || approxMarks[k].rounding === 'starboard' ? approxMarks[k].rounding : null;
    // Seite zur naechsten Annaeherung (Langstrecke): auf welcher Seite der Fahrtrichtung liegt die Boje, wenn das Boot ihr am naechsten ist. Bei weitem Abstand
    // (bis zum vollen Radius) taugt die Drehrichtung der Rundung nicht: Wer in 150 m Abstand wendet, ohne die Boje zu umrunden, dreht auch irgendwie.
    let side = ev && !m.gate ? ev.side || null : null;
    if (ev && !m.gate) {
      const near = sideAtClosest(pts, m, ev.t);
      if (near !== undefined) side = near;
    }
    // Naechste Annaeherung des Wegs an die Boje (zwischen Start und Ende): zeigt, ob die gezeichnete Position zu weit von der echten Boje liegt
    let closestM = null;
    if (!m.gate) for (const q of pts) { if (q.t < startPassTs || q.t > tTo) continue; const d = dist(q, m); if (closestM === null || d < closestM) closestM = d; }
    return { k, t: ev ? ev.t : null, passOnly: ev ? !!ev.passOnly : null, rounding: want, side, wrongSide: !!(want && side && side !== want), closestM: closestM === null ? null : Math.round(closestM) };
  });
  let last = -Infinity;
  out.forEach((r) => {
    r.inOrder = r.t == null || r.t >= last;
    if (r.t != null) last = Math.max(last, r.t);
  });
  return out;
}

module.exports = {
  checkMarks, sideAtClosest, toXY,
  DEFAULTS, addNeighbors, gateCrossing, detectRoundings, findApex, refineMarks, detectCourse, courseGeometry, progressMeters, liveRanking, analyzeBoatCourse
};
