/**
 * Fahrtlinie des Kurses: Start -> Bojen/Tore in Reihenfolge -> Ziel (Ziellinie oder zurueck zur Startlinie), mit Richtungspfeilen
 * und Rundungen um die Bojen, wie in einer Kursskizze. Nur Darstellung; fuer Zeitnahme und Wertung ohne Bedeutung.
 * Rundungsseite: ist an der Boje "an Backbord/Steuerbord lassen" gesetzt, gilt diese; sonst die Seite, zu der die Strecke dort abbiegt.
 * Runden: bei Rundkurs/hin und zurueck wird die Strecke so oft gefahren, wie Runden eingestellt sind; die Boegen jeder weiteren Runde
 * liegen etwas weiter aussen (wie in der Kursskizze mit zwei ineinanderliegenden Schleifen). Langstrecke: immer eine Runde.
 * RouteLine.draw(layerGroup, { line, finishLine, marks, laps, lapMode }) - Punkte als {lat, lon}, Tore als {a, b}.
 */
(() => {
  'use strict';
  const centre = (m) => (m && m.a && m.b ? { lat: (m.a.lat + m.b.lat) / 2, lon: (m.a.lon + m.b.lon) / 2 } : m);
  const ok = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon);
  const RAD = Math.PI / 180;

  /** Pfad aus Geraden und Bogen: Start -> Bojen -> Ziel. Rechnet in Metern um den ersten Punkt (flach, reicht fuer einen Kurs). */
  function buildPath(nodes) {
    const o = nodes[0];
    const kx = 111320 * Math.cos(o.lat * RAD);
    const ky = 110540;
    const xy = (p) => ({ x: (p.lon - o.lon) * kx, y: (p.lat - o.lat) * ky, rounding: p.rounding, kind: p.kind, rf: p.rf || 1 });
    const back = (q) => ({ lat: o.lat + q.y / ky, lon: o.lon + q.x / kx });
    const P = nodes.map(xy);
    const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
    const segs = [];            // gerade Stuecke [{a, b}] fuer die Pfeile
    const pts = [back(P[0])];   // Linienpunkte
    let from = P[0];            // wo die naechste Gerade beginnt
    for (let i = 1; i < P.length; i++) {
      const m = P[i];
      const prev = P[i - 1];
      const next = P[i + 1];
      if (m.kind !== 'mark' || !next) { segs.push({ a: from, b: m }); pts.push(back(m)); from = m; continue; }
      const dP = dist(prev, m);
      const dN = dist(m, next);
      const cross = (m.x - prev.x) * (next.y - m.y) - (m.y - prev.y) * (next.x - m.x);   // >0: Strecke biegt nach links ab
      const ccw = m.rounding === 'port' ? true : m.rounding === 'starboard' ? false : cross > 0;   // Backbord lassen = gegen den Uhrzeigersinn
      const r = Math.min(Math.max(Math.min(dP, dN) * 0.14, 12), 140) * m.rf;
      if (dP <= r * 1.2 || dN <= r * 1.2 || Math.abs(cross) < 1e-6) { segs.push({ a: from, b: m }); pts.push(back(m)); from = m; continue; }
      const phiP = Math.atan2(prev.y - m.y, prev.x - m.x);
      const phiN = Math.atan2(next.y - m.y, next.x - m.x);
      const aP = Math.acos(r / dP);
      const aN = Math.acos(r / dN);
      const t1 = ccw ? phiP + aP : phiP - aP;
      const t2 = ccw ? phiN - aN : phiN + aN;
      let sweep = ccw ? t2 - t1 : t1 - t2;
      sweep = ((sweep % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      const e1 = { x: m.x + r * Math.cos(t1), y: m.y + r * Math.sin(t1) };
      const e2 = { x: m.x + r * Math.cos(t2), y: m.y + r * Math.sin(t2) };
      segs.push({ a: from, b: e1 });
      pts.push(back(e1));
      const steps = Math.max(4, Math.ceil((sweep * 180) / Math.PI / 8));
      for (let k = 1; k < steps; k++) {
        const th = ccw ? t1 + (sweep * k) / steps : t1 - (sweep * k) / steps;
        pts.push(back({ x: m.x + r * Math.cos(th), y: m.y + r * Math.sin(th) }));
      }
      pts.push(back(e2));
      from = e2;
    }
    return { pts, segs: segs.map((s) => ({ a: back(s.a), b: back(s.b) })) };
  }

  /** Winkel einer Strecke auf dem Bildschirm in Grad (0 = nach oben/Norden, im Uhrzeigersinn) */
  function bearing(a, b) {
    const pa = L.CRS.EPSG3857.project(L.latLng(a.lat, a.lon));
    const pb = L.CRS.EPSG3857.project(L.latLng(b.lat, b.lon));
    return (Math.atan2(pb.x - pa.x, pb.y - pa.y) * 180) / Math.PI;
  }

  function draw(layer, { line, finishLine, marks, laps, lapMode, color }) {
    const nodes = [];
    const n = lapMode === 'distance' ? 1 : Math.max(1, Math.min(10, parseInt(laps, 10) || 1));
    const hasLine = line && line.a && line.b;
    if (hasLine) nodes.push({ ...centre(line), kind: 'start' });
    const endLine = finishLine && finishLine.a && finishLine.b ? finishLine : line;
    for (let lap = 0; lap < n; lap++) {
      (marks || []).forEach((m) => {
        const c = centre(m);
        if (ok(c)) nodes.push({ lat: c.lat, lon: c.lon, kind: m.a && m.b ? 'gate' : 'mark', rounding: m.rounding, rf: 1 + 0.5 * lap });
      });
      // Nur das Ziel liegt auf der Linie; zwischen den Runden geht es direkt von der letzten zur ersten Boje (Start/Ziel-Linie gilt nur fuer Start und Ziel)
      const last = lap === n - 1;
      if (last && endLine && endLine.a && endLine.b && nodes.length > 1) nodes.push({ ...centre(endLine), kind: 'end' });
    }
    const clean = nodes.filter(ok);
    if (clean.length < 2) return;
    const { pts, segs } = buildPath(clean);
    if (n > 1 && hasLine) L.marker([clean[0].lat, clean[0].lon], { icon: L.divIcon({ className: 'route-laps', html: `<span style="background:#17222e;color:#fff;border:1px solid #fff;border-radius:10px;padding:1px 6px;font:600 11px system-ui;white-space:nowrap">${n} Runden</span>`, iconAnchor: [-6, -6] }), interactive: false, keyboard: false }).addTo(layer);
    L.polyline(pts.map((p) => [p.lat, p.lon]), { color: color || '#ffffff', weight: 3, opacity: 0.85, interactive: false }).addTo(layer);
    segs.forEach(({ a, b }) => {
      if (Math.abs(a.lat - b.lat) < 1e-9 && Math.abs(a.lon - b.lon) < 1e-9) return;
      const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
      const html = `<div style="transform:rotate(${bearing(a, b).toFixed(0)}deg);width:18px;height:18px;line-height:18px;text-align:center;color:${color || '#fff'};`
        + 'text-shadow:0 0 3px #000,0 0 3px #000;font-size:18px">&#9650;</div>';
      L.marker([mid.lat, mid.lon], { icon: L.divIcon({ className: 'route-arrow', html, iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, keyboard: false }).addTo(layer);
    });
  }
  // ---- Bojen-Symbole: Nummer im Kreis, Seite als Pfeil; Namen nur auf Wunsch (Schalter "Beschriftungen") oder beim Antippen ----
  const LKEY = 'regatta-tracker:labels';
  const labelsOn = () => {
    try { const v = localStorage.getItem(LKEY); if (v === '1' || v === '0') return v === '1'; } catch { /* Standard */ }
    return window.innerWidth > 760;   // Handy: aus, Desktop: an
  };
  const setLabels = (on) => { try { localStorage.setItem(LKEY, on ? '1' : '0'); } catch { /* nur Komfort */ } };
  const SIDE_SYM = { port: '&#8634;', starboard: '&#8635;' };   // Backbord = gegen den Uhrzeigersinn, Steuerbord = im Uhrzeigersinn
  /** Symbol einer Boje (kind 'mark', rund) oder eines Tores (kind 'gate', eckig); text = Nummer */
  function markIcon(text, kind, rounding) {
    const sym = rounding && SIDE_SYM[rounding] ? `<span style="position:absolute;right:-7px;top:-9px;background:#fff;color:#111;border-radius:50%;width:15px;height:15px;line-height:15px;font-size:12px;font-weight:700">${SIDE_SYM[rounding]}</span>` : '';
    const html = `<div style="position:relative;width:26px;height:26px;line-height:26px;text-align:center;background:#f58231;color:#111;font:700 13px system-ui;`
      + `border:2px solid #fff;box-shadow:0 0 3px #000;border-radius:${kind === 'gate' ? '6px' : '50%'}">${text}${sym}</div>`;
    return L.divIcon({ className: 'mark-icon', html, iconSize: [26, 26], iconAnchor: [13, 13] });
  }
  /** Marker mit Symbol; name = voller Text (beim Antippen, oder dauernd sichtbar bei eingeschalteten Beschriftungen) */
  function markMarker(latlng, { text, kind, rounding, name, labels }) {
    const m = L.marker(latlng, { icon: markIcon(text, kind, rounding), keyboard: false });
    m.bindTooltip(name, { permanent: !!labels, direction: 'top', offset: [0, -14] });
    return m;
  }
  window.RouteLine = { draw, buildPath, labelsOn, setLabels, markIcon, markMarker };
})();
