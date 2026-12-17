/**
 * Geist (Ghost-Modus der Karte, 17.12.2026): Rechnungen ohne Karte, auch im Test benutzt.
 * Spur des Geists: [{ t: ms seit seinem Start-Durchgang, lat, lon }] (Server: /api/trackers/:id/ghost).
 */
(() => {
  'use strict';

  const M_LAT = 110574;
  const mLon = (lat) => 111320 * Math.cos((lat * Math.PI) / 180);

  /** Position des Geists nach t ms (linear zwischen den Punkten); nach dem Ende bleibt er im Ziel stehen (done). null vor dem Start/ohne Spur. */
  function posAt(path, t) {
    if (!path || !path.length || t < 0) return null;
    const last = path[path.length - 1];
    if (t >= last.t) return { lat: last.lat, lon: last.lon, idx: path.length - 1, done: true };
    let lo = 0;
    let hi = path.length - 1;
    if (t <= path[0].t) return { lat: path[0].lat, lon: path[0].lon, idx: 0, done: false };
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (path[mid].t <= t) lo = mid; else hi = mid; }
    const a = path[lo];
    const b = path[hi];
    const u = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
    return { lat: a.lat + u * (b.lat - a.lat), lon: a.lon + u * (b.lon - a.lon), idx: lo, done: false };
  }

  /** Fahrtrichtung des Geists (Grad) um t: von der Position 5 s vorher zur jetzigen; null, wenn er kaum faehrt. */
  function headingAt(path, t) {
    const p = posAt(path, Math.min(t, path[path.length - 1].t));
    const q = posAt(path, Math.max(0, Math.min(t, path[path.length - 1].t) - 5000));
    if (!p || !q) return null;
    const dx = (p.lon - q.lon) * mLon(q.lat);
    const dy = (p.lat - q.lat) * M_LAT;
    if (Math.hypot(dx, dy) < 2) return null;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }

  /**
   * Abstand zum Geist in Sekunden: Wann war der Geist an der Stelle, wo das Boot jetzt ist? gap = eigene Zeit seit Start - Zeit des Geists dort.
   * Positiv = man liegt hinter der Bestzeit, negativ = davor. Gesucht wird nur in einem Zeitfenster um die eigene Zeit (der Kurs kann sich
   * kreuzen, z. B. an der Linie) und hoechstens maxM Meter neben der Spur des Geists; sonst null (Spur weicht zu weit ab).
   */
  function gapSec(path, pos, elapsedMs, { windowMs = 600000, maxM = 250 } = {}) {
    if (!path || path.length < 2 || !pos || !(elapsedMs >= 0)) return null;
    const kx = mLon(pos.lat);
    let best = null;
    for (let i = 1; i < path.length; i += 1) {
      const a = path[i - 1];
      const b = path[i];
      if (b.t < elapsedMs - windowMs) continue;
      if (a.t > elapsedMs + windowMs) break;
      const ax = (a.lon - pos.lon) * kx;
      const ay = (a.lat - pos.lat) * M_LAT;
      const bx = (b.lon - pos.lon) * kx;
      const by = (b.lat - pos.lat) * M_LAT;
      const ex = bx - ax;
      const ey = by - ay;
      const len2 = ex * ex + ey * ey;
      const u = len2 > 0 ? Math.max(0, Math.min(1, -(ax * ex + ay * ey) / len2)) : 0;
      const d = Math.hypot(ax + u * ex, ay + u * ey);
      const t = a.t + u * (b.t - a.t);
      // Bei gleichem Abstand (Boot steht neben einer Stelle, die der Geist zweimal passiert) die Zeit nehmen, die naeher an der eigenen liegt
      if (!best || d < best.d - 1 || (Math.abs(d - best.d) <= 1 && Math.abs(t - elapsedMs) < Math.abs(best.t - elapsedMs))) best = { d, t };
    }
    if (!best || best.d > maxM) return null;
    return (elapsedMs - best.t) / 1000;
  }

  /** Zeit als m:ss (bzw. h:mm:ss), ohne Vorzeichen. */
  function fmt(sec) {
    const s = Math.round(Math.abs(sec));
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const r = String(s % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${r}` : `${m}:${r}`;
  }

  /** Text zum Abstand: "0:23 hinter dem Geist" / "0:12 vor dem Geist" / "gleichauf". */
  function gapText(gap) {
    if (gap == null) return '';
    if (Math.abs(gap) < 1) return 'gleichauf mit dem Geist';
    return gap > 0 ? `${fmt(gap)} hinter dem Geist` : `${fmt(gap)} vor dem Geist`;
  }

  const api = { posAt, headingAt, gapSec, gapText, fmt };
  if (typeof window !== 'undefined') window.GhostCalc = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
