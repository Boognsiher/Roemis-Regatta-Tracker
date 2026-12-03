/**
 * Fahrtlinie des Kurses: Start -> Bojen/Tore in Reihenfolge -> Ziel (Ziellinie oder zurueck zur Startlinie), mit Richtungspfeilen
 * und nummerierten Abschnitten, wie in einer Kursskizze. Nur Darstellung; fuer Zeitnahme und Wertung ohne Bedeutung.
 * RouteLine.draw(layerGroup, { line, finishLine, marks }) - Punkte als {lat, lon}, Tore als {a, b}.
 */
(() => {
  'use strict';
  const centre = (m) => (m && m.a && m.b ? { lat: (m.a.lat + m.b.lat) / 2, lon: (m.a.lon + m.b.lon) / 2 } : m);
  const ok = (p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lon);

  /** Winkel einer Strecke auf dem Bildschirm in Grad (0 = nach oben/Norden, im Uhrzeigersinn) */
  function bearing(a, b) {
    const pa = L.CRS.EPSG3857.project(L.latLng(a.lat, a.lon));
    const pb = L.CRS.EPSG3857.project(L.latLng(b.lat, b.lon));
    return (Math.atan2(pb.x - pa.x, pb.y - pa.y) * 180) / Math.PI;
  }

  function draw(layer, { line, finishLine, marks }) {
    const pts = [];
    if (line && line.a && line.b) pts.push({ ...centre(line), kind: 'start' });
    (marks || []).forEach((m, i) => { const c = centre(m); if (ok(c)) pts.push({ lat: c.lat, lon: c.lon, kind: 'mark', n: i + 1 }); });
    const endLine = finishLine && finishLine.a && finishLine.b ? finishLine : line;
    if (endLine && endLine.a && endLine.b && pts.length > 1) pts.push({ ...centre(endLine), kind: 'end' });
    const clean = pts.filter(ok);
    if (clean.length < 2) return;
    L.polyline(clean.map((p) => [p.lat, p.lon]), { color: '#ffffff', weight: 3, opacity: 0.85, interactive: false }).addTo(layer);
    for (let i = 1; i < clean.length; i++) {
      const a = clean[i - 1];
      const b = clean[i];
      if (a.lat === b.lat && a.lon === b.lon) continue;
      const mid = { lat: (a.lat + b.lat) / 2, lon: (a.lon + b.lon) / 2 };
      const html = `<div style="transform:rotate(${bearing(a, b).toFixed(0)}deg);width:18px;height:18px;line-height:18px;text-align:center;color:#fff;`
        + 'text-shadow:0 0 3px #000,0 0 3px #000;font-size:18px">&#9650;</div>';
      L.marker([mid.lat, mid.lon], { icon: L.divIcon({ className: 'route-arrow', html, iconSize: [18, 18], iconAnchor: [9, 9] }), interactive: false, keyboard: false }).addTo(layer);
    }
  }
  window.RouteLine = { draw };
})();
