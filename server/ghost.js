'use strict';

/**
 * Geist (Ghost-Modus, 17.12.2026): Auf der Karte faehrt die schnellste Runde bzw. Cup-Fahrt als halbdurchsichtiges Boot mit. Sobald das
 * verfolgte Boot die Linie ueberquert (Runde bzw. Fahrt beginnt), startet der Geist zeitgleich an seinem eigenen Start-Durchgang - so sieht man
 * live, ob man vor oder hinter der Bestzeit liegt. Reine Funktionen, keine I/O (Aufbereitung der Daten: regatta.ghostFor).
 *
 * Runden einer Wettfahrt (Segmente): Runde 1 vom Start-Durchgang (nicht vom Startsignal - der Geist soll an der Linie losfahren) bis zum Ende
 * der 1. Runde, jede weitere Runde von Rundenende zu Rundenende. Langstrecke: Start-Durchgang bis Ziel. Cup: die erkannten Fahrten (server/cup.js).
 */

/** Runden-Segmente einer Wettfahrt aus computeResults-Eintraegen: [{ trackerId, lap, startTs, endTs, sec }]. */
function raceSegments(entries, { minLapSeconds = 0 } = {}) {
  const out = [];
  for (const e of entries || []) {
    if (e.startCrossingTs == null || ['DSQ', 'OCS', 'RET', 'DNC', 'DNS'].includes(e.status)) continue;
    let from = e.startCrossingTs;
    for (const l of e.laps || []) {
      if (l.ts > from && (l.ts - from) / 1000 >= minLapSeconds) out.push({ trackerId: e.trackerId, lap: l.n, startTs: from, endTs: l.ts, sec: (l.ts - from) / 1000 });
      from = l.ts;
    }
  }
  return out;
}

/**
 * Laufende Runde eines Boots zur Zeit at: { lap, startTs, untilTs } (untilTs = Ende dieser Runde, falls schon bekannt) oder null
 * (noch nicht ueber die Linie, oder alle Runden gesegelt).
 */
function raceTrigger(entry, at, totalLaps) {
  if (!entry || entry.startCrossingTs == null || at < entry.startCrossingTs) return null;
  const laps = entry.laps || [];
  let startTs = entry.startCrossingTs;
  let lap = 1;
  for (const l of laps) {
    if (l.ts > at) return { lap, startTs, untilTs: l.ts };
    startTs = l.ts;
    lap = l.n + 1;
  }
  if (laps.length >= (totalLaps || 1) || (entry.finishTs != null && entry.finishTs <= at)) return null;   // im Ziel: keine Runde mehr
  return { lap, startTs, untilTs: null };
}

/** Schnellstes Segment, ohne die Runde, die das verfolgte Boot gerade selbst faehrt (exclude: { trackerId, startTs }). */
function fastest(segments, exclude = null) {
  let best = null;
  for (const s of segments || []) {
    if (exclude && s.trackerId === exclude.trackerId && s.startTs === exclude.startTs) continue;
    if (!best || s.sec < best.sec) best = s;
  }
  return best;
}

/**
 * Laufende Cup-Fahrt eines Boots zur Zeit at aus seinen Fahrten (attempts von computeCupResults, oder eine frische Erkennung):
 * die zuletzt begonnene vor at, die bei at noch nicht im Ziel ist. { startTs, direction, untilTs } oder null.
 */
function cupTrigger(attempts, at) {
  let cur = null;
  for (const a of attempts || []) {
    if (a.startTs > at) continue;
    if (!cur || a.startTs > cur.startTs) cur = a;
  }
  if (!cur || (cur.finishTs != null && cur.finishTs <= at)) return null;
  return { startTs: cur.startTs, direction: cur.direction || 'vorwaerts', untilTs: cur.finishTs ?? null };
}

/**
 * Bestzeit des Cups als Geist: schnellste gueltige, nicht gestrichene Fahrt aller gewerteten Boote. Faehrt das verfolgte Boot den Kurs
 * rueckwaerts, zuerst die schnellste rueckwaerts gefahrene (sonst waere der Geist auf der anderen Seite des Kurses); gibt es keine, die schnellste insgesamt.
 */
function cupBest(entries, { direction = null, exclude = null } = {}) {
  const runs = [];
  for (const e of entries || []) {
    if (e.status && e.status !== 'OK' && e.status !== 'NORUN') continue;       // ausgeschlossene Boote (DSQ, RET, DNC) nicht als Massstab
    for (const r of e.runs || []) {
      if (r.struck || r.elapsedSec == null) continue;
      if (exclude && e.trackerId === exclude.trackerId && r.startTs === exclude.startTs) continue;
      runs.push({ trackerId: e.trackerId, startTs: r.startTs, endTs: r.finishTs, sec: r.elapsedSec, direction: r.direction || 'vorwaerts', nr: r.nr || null });
    }
  }
  const pick = (list) => list.reduce((a, b) => (!a || b.sec < a.sec ? b : a), null);
  return (direction && pick(runs.filter((r) => r.direction === direction))) || pick(runs);
}

/** Spur des Geists: Punkte zwischen startTs und endTs als { t: ms seit Start, lat, lon }, hoechstens max Punkte (Anfang und Ende exakt). */
function ghostPath(fixes, startTs, endTs, max = 1500) {
  const pts = (fixes || []).filter((f) => f.ts >= startTs - 2000 && f.ts <= endTs + 2000);
  if (!pts.length) return [];
  const step = Math.max(1, Math.ceil(pts.length / max));
  return pts.filter((_, i) => i % step === 0 || i === pts.length - 1).map((f) => ({ t: f.ts - startTs, lat: f.lat, lon: f.lon }));
}

module.exports = { raceSegments, raceTrigger, fastest, cupTrigger, cupBest, ghostPath };
