/**
 * Kursskizze als Bild (SVG -> PNG) fuer die Ausschreibung: Nordpfeil, Massstab, Startlinie, Bojen mit Nummer und Rundungsseite,
 * Richtungspfeile, Runden, optional Windpfeil. Reine Darstellung, unabhaengig von der Karte. Benutzt RouteLine.buildPath.
 * CourseImg.svg(model) -> SVG-Text; CourseImg.png(model) -> Promise<Blob>.
 * model: { name, regionName, laps, lapMode, line{a,b}, finishLine{a,b}, marks[], wind (Grad, woher), lengthM }
 */
(() => {
  'use strict';
  const RAD = Math.PI / 180;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const centre = (m) => (m && m.a && m.b ? { lat: (m.a.lat + m.b.lat) / 2, lon: (m.a.lon + m.b.lon) / 2 } : m);
  const fmtLen = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2).replace('.', ',')} km (${(m / 1852).toFixed(2).replace('.', ',')} sm)` : `${m} m`);

  function svg(model) {
    const W = 1200;
    const marks = model.marks || [];
    let line = model.line && model.line.a ? model.line : null;
    let widened = false;
    const fin = model.finishLine && model.finishLine.a ? model.finishLine : null;
    const laps = model.lapMode === 'distance' ? 1 : Math.max(1, parseInt(model.laps, 10) || 1);
    const nodes = [];
    // Das Bild ist eine Skizze: die gemeinsame Start/Ziel-Linie wird so weit gezogen, dass Start- und Zielpunkt ausserhalb der Rundungsbogen
    // der letzten Runde liegen (sonst kreuzen sich die Wege). Nicht massstabgetreu.
    if (line && !fin && marks.length) {
      const c0 = centre(line);
      const kx0 = 111320 * Math.cos(c0.lat * RAD);
      const d = (p, q) => Math.hypot((p.lon - q.lon) * kx0, (p.lat - q.lat) * 110540);
      const pts0 = [c0, ...marks.map(centre), c0];
      let dmin = Infinity; let ext = 0;
      pts0.forEach((p, i) => { if (i) dmin = Math.min(dmin, d(p, pts0[i - 1])); pts0.forEach((q) => { ext = Math.max(ext, d(p, q)); }); });
      const rLast = Math.min(Math.max(dmin * 0.14, 12), Math.max(140, ext * 0.035)) * laps;
      const half = d(line.a, line.b) / 2;
      const need = rLast * 1.2 + 20;
      if (half > 0 && 0.4 * half < need) {
        const f = need / (0.4 * half);
        const grow = (p) => ({ lat: c0.lat + (p.lat - c0.lat) * f, lon: c0.lon + (p.lon - c0.lon) * f });
        line = { ...line, a: grow(line.a), b: grow(line.b) };
        widened = true;
      }
    }
    // Knoten wie in RouteLine.draw
    const se = line && !fin && marks.length ? window.RouteLine.startEnd(line, marks) : null;
    if (line) nodes.push({ ...(se ? se.start : centre(line)), kind: 'start' });
    // Gezeichnete Linie: nur der Teil zwischen Start- und Zielpunkt (mit etwas Rand), nach rechts geschoben statt symmetrisch verlaengert;
    // die Wege auf der anderen Seite (hinab) liegen so ausserhalb der Linie.
    let lineDraw = line;
    if (line && se && widened) {
      const c1 = centre(line);
      const kx1 = 111320 * Math.cos(c1.lat * RAD);
      const ux = (line.b.lon - line.a.lon) * kx1; const uy = (line.b.lat - line.a.lat) * 110540; const ul = Math.hypot(ux, uy) || 1;
      const proj = (p) => (((p.lon - c1.lon) * kx1) * ux + ((p.lat - c1.lat) * 110540) * uy) / ul;   // Meter entlang der Linie ab Mitte
      const us = proj(se.start); const ue = proj(se.end);
      const gap = Math.abs(ue - us);
      const lo = Math.min(us, ue) - Math.max(0.04 * gap, 3); const hi = Math.max(us, ue) + Math.max(0.2 * gap, 8);   // links knapp am Start, rechts etwas ueber das Ziel hinaus
      const at = (m) => ({ lat: c1.lat + (m * uy) / ul / 110540, lon: c1.lon + (m * ux) / ul / kx1 });
      lineDraw = { ...line, a: at(lo), b: at(hi) };
    }
    const endLine = fin || line;
    for (let lap = 0; lap < laps; lap++) {
      marks.forEach((m, mi) => { const c = centre(m); nodes.push({ lat: c.lat, lon: c.lon, kind: m.a && m.b ? 'gate' : 'mark', rounding: m.rounding || window.RouteLine.autoRound(se, mi, marks.length, m), rf: 1 + 1.0 * lap, lap, mi, ga: m.a && m.b ? m.a : undefined, gb: m.a && m.b ? m.b : undefined }); });
      if (lap === laps - 1 && endLine && nodes.length > 1) nodes.push({ ...(se ? se.end : centre(endLine)), kind: 'end', lap: laps - 1 });
    }
    const all = [];
    [lineDraw && lineDraw.a, lineDraw && lineDraw.b, fin && fin.a, fin && fin.b].forEach((p) => p && all.push(p));
    marks.forEach((m) => (m.a && m.b ? all.push(m.a, m.b) : all.push(m)));
    if (!all.length) return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="400" viewBox="0 0 ${W} 400"><rect width="100%" height="100%" fill="#fff"/><text x="40" y="200" font-family="sans-serif" font-size="28">Noch kein Kurs gezeichnet</text></svg>`;
    const o = all[0];
    const kx = 111320 * Math.cos(o.lat * RAD);
    const ky = 110540;
    const xy = (p) => ({ x: (p.lon - o.lon) * kx, y: -(p.lat - o.lat) * ky });
    let path = []; let lines = [];
    let segs = [];
    if (nodes.length >= 2) { const bp = window.RouteLine.buildPath(nodes); path = bp.pts.map(xy); lines = bp.lines.map((l) => { const q = l.map(xy); q.lap = l.lap; return q; }); segs = bp.segs.map((s) => ({ a: xy(s.a), b: xy(s.b) })); }
    const pts = [...all.map(xy), ...path];
    let minX = Math.min(...pts.map((p) => p.x)); let maxX = Math.max(...pts.map((p) => p.x));
    let minY = Math.min(...pts.map((p) => p.y)); let maxY = Math.max(...pts.map((p) => p.y));
    const spanX = Math.max(maxX - minX, 120); const spanY = Math.max(maxY - minY, 120);
    const top = 130; const bottom = 120 + marks.length * 0; const padPx = 90;
    const scaleW = (W - 2 * padPx) / spanX;
    const maxH = 1300;
    const scale = Math.min(scaleW, (maxH - top - bottom - 2 * padPx) / spanY);
    const H = Math.max(700, Math.round(spanY * scale + top + bottom + 2 * padPx));
    const cx = (minX + maxX) / 2; const cy = (minY + maxY) / 2;
    const X = (p) => (W / 2 + (p.x - cx) * scale).toFixed(1);
    const Y = (p) => (top + padPx + (H - top - bottom - 2 * padPx) / 2 + (p.y - cy) * scale).toFixed(1);
    const out = [];
    out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Arial, Helvetica, sans-serif">`);
    out.push(`<rect width="100%" height="100%" fill="#ffffff"/><rect x="2" y="2" width="${W - 4}" height="${H - 4}" fill="none" stroke="#1d3557" stroke-width="3"/>`);
    // Titel
    out.push(`<text x="40" y="62" font-size="40" font-weight="700" fill="#1d3557">${esc(model.name || 'Kurs')}</text>`);
    const sub = [model.regionName, model.lapMode === 'distance' ? 'Langstrecke' : `${laps} ${laps === 1 ? 'Runde' : 'Runden'}`, model.lengthM ? `ca. ${fmtLen(model.lengthM)} pro ${model.lapMode === 'distance' ? 'Strecke' : 'Runde'}` : ''].filter(Boolean).join('  ·  ');
    out.push(`<text x="40" y="104" font-size="24" fill="#444">${esc(sub)}</text>`);
    // Nordpfeil
    out.push(`<g transform="translate(${W - 70},60)"><polygon points="0,-34 14,18 0,8 -14,18" fill="#1d3557"/><text y="46" text-anchor="middle" font-size="20" font-weight="700" fill="#1d3557">N</text></g>`);
    // Windpfeil (Wind kommt aus ... Grad)
    if (Number.isFinite(model.wind)) {
      out.push(`<g transform="translate(${W - 160},62) rotate(${(model.wind + 180) % 360})"><line x1="0" y1="-28" x2="0" y2="26" stroke="#2a9d8f" stroke-width="5"/><polygon points="0,34 -12,12 12,12" fill="#2a9d8f"/></g><text x="${W - 160}" y="108" text-anchor="middle" font-size="18" fill="#2a9d8f">Wind ${Math.round(model.wind)}°</text>`);
    }
    // Pfad
    const LC = ['#1d3557', '#e07a00', '#2a9d8f', '#9b2fae'];
    if (!model.lapStyle) model.lapStyle = 'plain';
    if (model.lapStyle === 'color' && laps > 1) {
      let lx = 40;
      for (let k = 0; k < laps; k++) { out.push(`<rect x="${lx}" y="122" width="26" height="6" fill="${LC[k % LC.length]}"/><text x="${lx + 34}" y="130" font-size="18" fill="#333">Runde ${k + 1}</text>`); lx += 140; }
    }
    lines.forEach((ln) => out.push(`<polyline fill="none" stroke="${model.lapStyle === 'color' ? LC[(ln.lap || 0) % LC.length] : '#1d3557'}" ${model.lapStyle === 'dash' && ln.lap ? 'stroke-dasharray="14 10" ' : ''}stroke-width="4" stroke-linejoin="round" points="${ln.map((p) => `${X(p)},${Y(p)}`).join(' ')}"/>`));
    segs.forEach(({ a, b }) => {
      const dx = b.x - a.x; const dy = b.y - a.y;
      if (Math.hypot(dx, dy) * scale < 40) return;
      const ang = Math.atan2(dx, -dy) / RAD;
      out.push(`<polygon points="0,-11 9,9 -9,9" fill="#1d3557" transform="translate(${X({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })},${Y({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 })}) rotate(${ang.toFixed(0)})"/>`);
    });
    const label = (p, text, dx = 0, dy = 0, color = '#111') => out.push(`<text x="${Number(X(p)) + dx}" y="${Number(Y(p)) + dy}" font-size="22" font-weight="700" fill="${color}" stroke="#fff" stroke-width="5" paint-order="stroke" text-anchor="middle">${esc(text)}</text>`);
    // Startlinie / Ziellinie
    const drawLine = (l, color, text) => {
      const a = xy(l.a); const b = xy(l.b);
      out.push(`<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="${color}" stroke-width="8" stroke-linecap="round"/>`);
      [a, b].forEach((p) => out.push(`<circle cx="${X(p)}" cy="${Y(p)}" r="9" fill="${color}" stroke="#fff" stroke-width="3"/>`));
      label({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, text, 0, 38, color);
    };
    if (lineDraw) drawLine(lineDraw, '#e63946', fin ? 'Start' : (model.lapMode === 'distance' ? 'Start / Ziel' : 'Start / Ziel'));
    if (fin) drawLine(fin, '#2a9d8f', 'Ziel');
    // Bojen und Tore mit Nummer
    marks.forEach((m, i) => {
      if (m.a && m.b) {
        const a = xy(m.a); const b = xy(m.b);
        out.push(`<line x1="${X(a)}" y1="${Y(a)}" x2="${X(b)}" y2="${Y(b)}" stroke="#f58231" stroke-width="4" stroke-dasharray="10 8"/>`);
        [a, b].forEach((p) => out.push(`<circle cx="${X(p)}" cy="${Y(p)}" r="12" fill="#f58231" stroke="#fff" stroke-width="3"/>`));
        label({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, `Tor ${i + 1}`, 0, -18, '#a64b00');
      } else {
        const p = xy(m);
        out.push(`<circle cx="${X(p)}" cy="${Y(p)}" r="18" fill="#f58231" stroke="#fff" stroke-width="3"/><text x="${X(p)}" y="${Number(Y(p)) + 7}" text-anchor="middle" font-size="20" font-weight="700" fill="#111">${i + 1}</text>`);
        if (m.rounding) out.push(`<text x="${Number(X(p)) + 30}" y="${Number(Y(p)) - 14}" font-size="26" font-weight="700" fill="#1d3557">${m.rounding === 'port' ? '↺' : '↻'}</text>`);
      }
    });
    // Massstab (rund auf 100/200/500/1000 m)
    const nice = [50, 100, 200, 250, 500, 1000, 2000, 5000].filter((v) => v * scale <= 300).pop() || 50;
    const sx = 40; const sy = H - 70;
    out.push(`<g stroke="#111" stroke-width="3"><line x1="${sx}" y1="${sy}" x2="${sx + nice * scale}" y2="${sy}"/><line x1="${sx}" y1="${sy - 8}" x2="${sx}" y2="${sy + 8}"/><line x1="${sx + nice * scale}" y1="${sy - 8}" x2="${sx + nice * scale}" y2="${sy + 8}"/></g><text x="${sx}" y="${sy - 14}" font-size="20" fill="#111">${nice >= 1000 ? nice / 1000 + ' km' : nice + ' m'}</text>`);
    // Legende
    const leg = [];
    marks.forEach((m, i) => leg.push(m.a && m.b ? `${i + 1} Tor` : `${i + 1} Boje${m.rounding ? (m.rounding === 'port' ? ' (Backbord)' : ' (Steuerbord)') : ''}`));
    out.push(`<text x="${W - 40}" y="${H - 70}" text-anchor="end" font-size="20" fill="#333">${esc(leg.join('  ·  '))}</text>`);
    out.push(`<text x="${W - 40}" y="${H - 34}" text-anchor="end" font-size="16" fill="#888">Schematische Skizze, nicht massstäblich genau · regattazeit.ch</text>`);
    out.push('</svg>');
    return out.join('');
  }

  function png(model, scale = 2) {
    const text = svg(model);
    return new Promise((resolve, reject) => {
      const img = new Image();
      const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth * scale; c.height = img.naturalHeight * scale;
        const g = c.getContext('2d');
        g.scale(scale, scale);
        g.drawImage(img, 0, 0);
        URL.revokeObjectURL(url);
        c.toBlob((b) => (b ? resolve(b) : reject(new Error('Bild konnte nicht erzeugt werden'))), 'image/png');
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Bild konnte nicht erzeugt werden')); };
      img.src = url;
    });
  }
  window.CourseImg = { svg, png };
})();
