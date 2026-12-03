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

  /**
   * Pfad aus Geraden und Bogen: Start -> Bojen -> Ziel. Rechnet in Metern um den ersten Punkt (flach, reicht fuer einen Kurs).
   * Tor (kind 'gate' mit ga/gb): die Linie geht zwischen den beiden Marken durch, teilt sich dann und umrundet jede Marke von innen nach aussen;
   * beide Aeste laufen danach wieder zu einer Linie zusammen. Rueckgabe: lines = Liste von Linienzuegen (Tore teilen den Zug), segs = Pfeilstuecke.
   */
  function buildPath(nodes) {
    const o = nodes[0];
    const kx = 111320 * Math.cos(o.lat * RAD);
    const ky = 110540;
    const conv = (p) => ({ x: (p.lon - o.lon) * kx, y: (p.lat - o.lat) * ky });
    const xy = (p) => { const q = { ...conv(p), rounding: p.rounding, kind: p.kind, rf: p.rf || 1, mi: p.mi, lap: p.lap }; if (p.ga && p.gb) { q.ga = conv(p.ga); q.gb = conv(p.gb); } return q; };
    const back = (q) => ({ lat: o.lat + q.y / ky, lon: o.lon + q.x / kx });
    const P = nodes.map(xy);
    let extent = 0;
    P.forEach((a) => P.forEach((b) => { extent = Math.max(extent, Math.hypot(a.x - b.x, a.y - b.y)); }));
    const rCap = Math.max(140, extent * 0.035);   // Bogenradius waechst mit der Kursgroesse, damit die Runden auch bei langen Kursen sichtbaren Abstand haben
    const dist = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
    const segs = [];            // gerade Stuecke [{a, b}] fuer die Pfeile
    let cur = [back(P[0])];     // aktueller Linienzug
    cur.lap = 0;
    let curLap = 0;
    const lines = [cur];
    let from = P[0];            // wo die naechste Gerade beginnt
    const turn = {};            // Drehsinn je Boje (mi) aus der ersten Runde, fuer spaetere Runden mit Kehrtwende (Hin und zurueck an derselben Boje)
    for (let i = 1; i < P.length; i++) {
      const m = P[i];
      const prev = P[i - 1];
      const next = P[i + 1];
      if (m.lap != null && m.lap !== curLap) { const lastPt = cur[cur.length - 1]; cur = [lastPt]; cur.lap = m.lap; curLap = m.lap; lines.push(cur); }
      if (m.kind === 'gate' && m.ga && next) {
        const dP = dist(prev, m);
        const u = dP > 1e-6 ? { x: (m.x - prev.x) / dP, y: (m.y - prev.y) / dP } : { x: 0, y: -1 };   // Fahrtrichtung durch das Tor
        const h = dist(m.ga, m.gb) / 2;
        const w = h > 1e-6 ? { x: (m.gb.x - m.ga.x) / (2 * h), y: (m.gb.y - m.ga.y) / (2 * h) } : { x: 1, y: 0 };   // von Marke A nach B
        const rho = Math.max(h, 8);             // Kreis um die Marke durch die Tor-Mitte: glatter Uebergang von der Anfahrt
        const dN = dist(m, next);
        const qd = Math.min(dN * 0.7, Math.max(h * 5, 60));
        const Q = { x: m.x + ((next.x - m.x) / dN) * qd, y: m.y + ((next.y - m.y) / dN) * qd };
        segs.push({ a: from, b: m });
        cur.push(back(m));                               // durch das Tor bis zur Mitte
        const branch = (mk, sgn) => {                    // sgn: +1 fuer Marke A (innen = Richtung B), -1 fuer Marke B
          const ww = { x: w.x * sgn, y: w.y * sgn };
          const br = [];
          const steps = 24;
          for (let k = 0; k <= steps; k++) {
            const t = (Math.PI * k) / steps;
            br.push(back({ x: mk.x + rho * (Math.cos(t) * ww.x + Math.sin(t) * u.x), y: mk.y + rho * (Math.cos(t) * ww.y + Math.sin(t) * u.y) }));
          }
          const outer = { x: mk.x - rho * ww.x, y: mk.y - rho * ww.y };
          br.push(back(Q));
          br.lap = m.lap || 0;
          lines.push(br);
          segs.push({ a: outer, b: Q });
        };
        branch(m.ga, 1);
        branch(m.gb, -1);
        cur = [back(Q)];
        cur.lap = m.lap || 0;
        lines.push(cur);
        from = Q;
        continue;
      }
      if (m.kind !== 'mark' || !next) { segs.push({ a: from, b: m }); cur.push(back(m)); from = m; continue; }
      const dP = dist(prev, m);
      const dN = dist(m, next);
      const cross = (m.x - prev.x) * (next.y - m.y) - (m.y - prev.y) * (next.x - m.x);   // >0: Strecke biegt nach links ab
      const dot = (m.x - prev.x) * (next.x - m.x) + (m.y - prev.y) * (next.y - m.y);
      const straight = Math.abs(cross) < 1e-6 * dP * dN && dot > 0;     // geradeaus durch die Boje; Kehrtwende (dot < 0) wird als Schleife um die Boje gezeichnet
      const hairpin = Math.abs(cross) < 1e-6 * dP * dN && dot <= 0;
      const ccw = m.rounding === 'port' ? true : m.rounding === 'starboard' ? false : hairpin ? (m.mi != null && turn[m.mi] != null ? turn[m.mi] : true) : cross > 0;   // Backbord lassen = gegen den Uhrzeigersinn
      if (m.mi != null && !hairpin) turn[m.mi] = ccw;
      const r = Math.min(Math.max(Math.min(dP, dN) * 0.14, 12), rCap) * m.rf;
      if (dP <= r * 1.2 || dN <= r * 1.2 || straight) { segs.push({ a: from, b: m }); cur.push(back(m)); from = m; continue; }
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
      cur.push(back(e1));
      const steps = Math.max(4, Math.ceil((sweep * 180) / Math.PI / 8));
      for (let k = 1; k < steps; k++) {
        const th = ccw ? t1 + (sweep * k) / steps : t1 - (sweep * k) / steps;
        cur.push(back({ x: m.x + r * Math.cos(th), y: m.y + r * Math.sin(th) }));
      }
      cur.push(back(e2));
      from = e2;
    }
    return { pts: lines.flat(), lines: lines.filter((l) => l.length > 1), segs: segs.map((s) => ({ a: back(s.a), b: back(s.b) })) };
  }

  /** Winkel einer Strecke auf dem Bildschirm in Grad (0 = nach oben/Norden, im Uhrzeigersinn) */
  function bearing(a, b) {
    const pa = L.CRS.EPSG3857.project(L.latLng(a.lat, a.lon));
    const pb = L.CRS.EPSG3857.project(L.latLng(b.lat, b.lon));
    return (Math.atan2(pb.x - pa.x, pb.y - pa.y) * 180) / Math.PI;
  }

  /**
   * Start- und Zielpunkt auf einer gemeinsamen Linie, so gewaehlt dass sich Anfahrt und Zieleinlauf nicht ueberschneiden.
   * Linksherum (Boje an Backbord) verlaesst man eine Boje rechts der Fahrtrichtung, rechtsherum links. Der Start liegt auf der Seite, auf der man
   * die erste Boje anfaehrt, das Ziel auf der Seite, auf der man aus der letzten Boje kommt; liegen beide auf derselben Seite, startet man in der Mitte.
   * Drehsinn je Boje: gesetzte Rundung, sonst aus dem Kursverlauf (ohne klare Richtung Backbord).
   * Rueckgabe: start, end (Punkte), first/last = 'port' | 'starboard' (Rundung fuer die erste bzw. letzte Boje, falls dort keine gesetzt ist).
   */
  function startEnd(line, marks) {
    const c = line && line.a && line.b ? centre(line) : null;
    const ms = (marks || []).filter((m) => ok(centre(m)));
    if (!c || !ms.length) return { start: c, end: c, first: 'port', last: 'port' };
    const kx = 111320 * Math.cos(c.lat * RAD);
    const ky = 110540;
    const P = (p) => { const q = centre(p); return { x: (q.lon - c.lon) * kx, y: (q.lat - c.lat) * ky }; };
    const hx = ((line.b.lon - line.a.lon) / 2) * kx;
    const hy = ((line.b.lat - line.a.lat) / 2) * ky;
    const L0 = { x: 0, y: 0 };
    const turn = (mark, prev, next) => {
      if (mark.rounding === 'port') return true;
      if (mark.rounding === 'starboard') return false;
      const m = P(mark);
      const cr = (m.x - prev.x) * (next.y - m.y) - (m.y - prev.y) * (next.x - m.x);
      return Math.abs(cr) < 1e-6 * Math.hypot(m.x - prev.x, m.y - prev.y) * Math.hypot(next.x - m.x, next.y - m.y) ? true : cr > 0;
    };
    const n = ms.length;
    const ccwF = turn(ms[0], L0, n > 1 ? P(ms[1]) : L0);
    const ccwL = turn(ms[n - 1], n > 1 ? P(ms[n - 2]) : L0, L0);
    const rightOf = (dx, dy) => (hx * dy - hy * dx > 0 ? 1 : -1);   // Ende der Linie, das rechts der Richtung (dx, dy) liegt
    const f = P(ms[0]);
    const l = P(ms[n - 1]);
    let sStart = rightOf(f.x, f.y) * (ccwF ? 1 : -1);
    const sEnd = rightOf(-l.x, -l.y) * (ccwL ? 1 : -1);
    let kStart = 0.4 * sStart;
    if (n > 1 ? sStart === sEnd : false) kStart = 0;       // beide Seiten gleich: Start in der Mitte
    const at = (t) => ({ lat: c.lat + (t * hy) / ky, lon: c.lon + (t * hx) / kx });
    return { start: at(kStart), end: at(0.4 * sEnd), first: ccwF ? 'port' : 'starboard', last: ccwL ? 'port' : 'starboard' };
  }

  /** Aussehen einer Runde: 'color' = jede Runde eigene Farbe, 'dash' = ab Runde 2 gestrichelt, sonst alle gleich */
  const LAP_COLORS = ['#ffffff', '#ffd23f', '#4cc9f0', '#f72585'];
  const lapLook = (style, lap, base) => (style === 'color' ? { color: lap ? LAP_COLORS[lap % LAP_COLORS.length] : base, dash: null }
    : style === 'dash' ? { color: base, dash: lap ? '8 7' : null } : { color: base, dash: null });
  /** gesetzte Rundung fuer erste/letzte Boje, wenn keine eingestellt ist (damit Zeichnung und Start/Ziel-Seite zusammenpassen) */
  const autoRound = (se, mi, n, m) => (!se || (m.a && m.b) ? undefined : mi === 0 ? se.first : mi === n - 1 ? se.last : undefined);
  function draw(layer, { line, finishLine, marks, laps, lapMode, color, lapStyle }) {
    const nodes = [];
    const n = lapMode === 'distance' ? 1 : Math.max(1, Math.min(10, parseInt(laps, 10) || 1));
    const hasLine = line && line.a && line.b;
    const sep = finishLine && finishLine.a && finishLine.b;
    const se = hasLine && !sep && (marks || []).length ? startEnd(line, marks) : null;
    if (hasLine) nodes.push({ ...(se ? se.start : centre(line)), kind: 'start' });
    const endLine = sep ? finishLine : line;
    for (let lap = 0; lap < n; lap++) {
      (marks || []).forEach((m, mi) => {
        const c = centre(m);
        if (ok(c)) nodes.push({ lat: c.lat, lon: c.lon, kind: m.a && m.b ? 'gate' : 'mark', rounding: m.rounding || autoRound(se, mi, (marks || []).length, m), rf: 1 + 1.0 * lap, lap, mi, ga: m.a && m.b ? m.a : undefined, gb: m.a && m.b ? m.b : undefined });
      });
      // Nur das Ziel liegt auf der Linie; zwischen den Runden geht es direkt von der letzten zur ersten Boje (Start/Ziel-Linie gilt nur fuer Start und Ziel)
      const last = lap === n - 1;
      if (last && endLine && endLine.a && endLine.b && nodes.length > 1) nodes.push({ ...(se ? se.end : centre(endLine)), kind: 'end', lap: n - 1 });
    }
    const clean = nodes.filter(ok);
    if (clean.length < 2) return;
    const { lines, segs } = buildPath(clean);
    if (n > 1 && hasLine) L.marker([clean[0].lat, clean[0].lon], { icon: L.divIcon({ className: 'route-laps', html: `<span style="background:#17222e;color:#fff;border:1px solid #fff;border-radius:10px;padding:1px 6px;font:600 11px system-ui;white-space:nowrap">${n} Runden</span>`, iconAnchor: [-6, -6] }), interactive: false, keyboard: false }).addTo(layer);
    lines.forEach((ln) => { const st = lapLook(lapStyle || 'plain', ln.lap || 0, color || '#ffffff'); L.polyline(ln.map((p) => [p.lat, p.lon]), { color: st.color, weight: 3, opacity: 0.9, dashArray: st.dash, interactive: false }).addTo(layer); });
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
  window.RouteLine = { draw, startEnd, autoRound, lapLook, buildPath, labelsOn, setLabels, markIcon, markMarker };
})();
