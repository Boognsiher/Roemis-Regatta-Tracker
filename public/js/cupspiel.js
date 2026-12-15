/**
 * Cup-Segelspiel: einfache Segel-Simulation, um die Cup-Erkennung (server/cup.js, im Browser ueber /js/cuplogic.js) auszuprobieren.
 * Welt in Metern (x Ost, y Nord) um einen festen Ursprung; das Boot erzeugt im GPS-Takt Positionen mit Zeitstempel wie ein echter Tracker.
 * Die Positionen gehen unveraendert an CupLogic.cup.findRuns - dieselbe Funktion, die auf dem Server die Cup-Rangliste rechnet.
 */
(() => {
  'use strict';
  const { cup, timing } = window.CupLogic;
  const $ = (id) => document.getElementById(id);
  const cv = $('sea');
  const g = cv.getContext('2d');
  const W = cv.width;
  const H = cv.height;

  // ---------- Welt und Projektion ----------
  // Ursprung und Ausschnitt: Standard ein frei gesetzter Kurs um 47.2/8.8; ein Kurs der Website setzt beides auf seine Lage (loadCourse)
  let LAT0 = 47.2;
  let LON0 = 8.8;
  const mLat = (Math.PI / 180) * 6371000;
  let mLon = mLat * Math.cos((LAT0 * Math.PI) / 180);
  const toLL = (p) => ({ lat: LAT0 + p.y / mLat, lon: LON0 + p.x / mLon });
  const toXYm = (q) => ({ x: (q.lon - LON0) * mLon, y: (q.lat - LAT0) * mLat });
  let VIEW_M = 2000;                                 // sichtbare Breite in Metern
  let scale = W / VIEW_M;
  /** Boje fuer die Erkennung: Tor als {a, b}, sonst Punkt mit gewuenschter Umrundungsseite */
  const markLL = (m) => (m.gate ? { a: toLL(m.gate[0]), b: toLL(m.gate[1]) } : { ...toLL(m), ...(m.rounding ? { rounding: m.rounding } : {}) });
  const sx = (x) => W / 2 + x * scale;
  const sy = (y) => H / 2 - y * scale;
  const fromScreen = (px, py) => ({ x: (px - W / 2) / scale, y: (H / 2 - py) / scale });

  // ---------- Kurs ----------
  const course = { line: null, finish: null, marks: [] };
  let mode = null;                                   // 'line' | 'finish' | 'mark'
  let pending = null;                                // erster Punkt einer Linie
  const PRESETS = {
    sketch: { line: [{ x: -60, y: 0 }, { x: 60, y: 0 }], finish: null, marks: [{ x: -40, y: 550 }, { x: -40, y: -550 }], wind: 0 },
    updown: { line: [{ x: -70, y: -450 }, { x: 70, y: -450 }], finish: null, marks: [{ x: 0, y: 450 }, { x: -60, y: -250 }, { x: 0, y: 450 }], wind: 0 }
  };

  /** Linie fuer timing.prepareLine: die Richtung spielt fuer den Cup keine Rolle, der Referenzpunkt liegt einfach senkrecht neben der Mitte. */
  function lineObj(seg) {
    const [A, B] = seg;
    const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
    const ref = { x: mid.x - (B.y - A.y), y: mid.y + (B.x - A.x) };
    return { a: toLL(A), b: toLL(B), mark: toLL(ref) };
  }

  // ---------- Boot ----------
  const WIND_KN = 12;
  const VMAX = 6.4;                                  // m/s bei halbem Wind (~12 kn)
  const boat = { x: 0, y: 0, hdg: 0, v: 0 };
  let simTs = Date.UTC(2027, 4, 1, 8, 0, 0);
  const T0 = simTs;
  let lastFixTs = 0;
  let fixes = [];
  let sailing = false;
  let paused = false;
  const keys = { left: false, right: false };
  let result = { runs: [], open: null, incomplete: [] };

  const windFrom = () => parseFloat($('wind').value) || 0;
  const angDiff = (a, b) => { const d = Math.abs(a - b) % 360; return d > 180 ? 360 - d : d; };

  /** Polare: unter 45° zum Wind kein Vortrieb (Boot bleibt stehen), sonst Halbwind am schnellsten, vor dem Wind etwas langsamer. */
  function targetSpeed(hdg) {
    const twa = angDiff(hdg, windFrom());
    if (twa < 45) return 0;
    const f = twa <= 90 ? 0.65 + 0.35 * ((twa - 45) / 45) : 1 - 0.3 * ((twa - 90) / 90);
    return VMAX * f;
  }

  function placeBoat() {
    // 150 m vor der Startlinie, auf der Seite weg von der ersten Boje, Bug zur Linie
    const [A, B] = course.line;
    const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
    let nx = -(B.y - A.y);
    let ny = B.x - A.x;
    const len = Math.hypot(nx, ny) || 1;
    nx /= len; ny /= len;
    const m1 = course.marks[0];
    if (m1 && (m1.x - mid.x) * nx + (m1.y - mid.y) * ny > 0) { nx = -nx; ny = -ny; }
    boat.x = mid.x + nx * 150;
    boat.y = mid.y + ny * 150;
    boat.hdg = (Math.atan2(-nx, -ny) * 180) / Math.PI;
    if (angDiff(boat.hdg, windFrom()) < 50) boat.hdg += 50;   // nicht im Wind starten
    boat.v = 0;
  }

  function step(dt) {
    // Drehrate in Spielzeit: der Wenderadius (Tempo / Drehrate, bei 12 kn rund 15 m) bleibt in jeder Zeitraffer-Stufe gleich
    const turn = 25;                                   // Grad pro Sekunde Spielzeit
    if (keys.left) boat.hdg -= turn * dt.sim;
    if (keys.right) boat.hdg += turn * dt.sim;
    boat.hdg = (boat.hdg + 360) % 360;
    const target = targetSpeed(boat.hdg);
    const k = Math.min(1, dt.sim / (target < boat.v ? 6 : 12));   // beschleunigen langsamer als abbremsen
    boat.v += (target - boat.v) * k;
    const r = (boat.hdg * Math.PI) / 180;
    boat.x += Math.sin(r) * boat.v * dt.sim;
    boat.y += Math.cos(r) * boat.v * dt.sim;
    // Rand der Karte: das Boot bleibt am Rand haengen und verliert Fahrt
    const maxX = VIEW_M / 2 - 15;
    const maxY = H / scale / 2 - 15;
    if (Math.abs(boat.x) > maxX || Math.abs(boat.y) > maxY) {
      boat.x = Math.max(-maxX, Math.min(maxX, boat.x));
      boat.y = Math.max(-maxY, Math.min(maxY, boat.y));
      boat.v *= 0.5;
    }
    simTs += dt.sim * 1000;
    const rate = (parseFloat($('rate').value) || 1) * 1000;
    if (simTs - lastFixTs >= rate) {
      const n = $('noise').checked ? 3 : 0;
      const jitter = () => (Math.random() * 2 - 1) * n;
      fixes.push({ ...toLL({ x: boat.x + jitter(), y: boat.y + jitter() }), ts: Math.round(simTs), speed: boat.v, accuracy: n || 1 });
      lastFixTs = simTs;
    }
  }

  // ---------- Erkennung (echte Server-Logik) ----------
  function evaluate() {
    if (!course.line || fixes.length < 2) return;
    const pl = timing.prepareLine(lineObj(course.line));
    const finishPl = course.finish ? timing.prepareLine(lineObj(course.finish)) : null;
    result = cup.findRuns({
      pl, finishPl, fixes, marks: course.marks.map(markLL), now: simTs,
      options: { minRunSeconds: parseFloat($('minrun').value) || 120, radiusM: parseFloat($('radius').value) || 60 }
    });
    renderResult();
  }

  const fmt = (s) => {
    if (s == null) return '–';
    const t = Math.round(s);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const clockOf = (ts) => fmt((ts - T0) / 1000);

  function renderResult() {
    const best = result.runs.length ? result.runs.reduce((a, b) => (b.elapsedSec < a.elapsedSec ? b : a)) : null;
    $('bestTime').textContent = best ? fmt(best.elapsedSec) : '–';
    $('runs').innerHTML = result.runs.map((r, i) => `<tr class="${r === best ? 'best' : ''}"><td>${i + 1} ${r.direction === 'rueckwaerts' ? '↩' : '→'}</td><td>${clockOf(r.startTs)}</td>
      <td>${fmt(r.elapsedSec)}</td><td>${r.marks.map((m) => `${m.n}${m.passOnly ? ' (vorbei)' : ''}${m.wideM != null ? ` <span class="bad">(weit, ${m.wideM} m)</span>` : ''}`).join(' → ') || '–'}</td></tr>`).join('')
      || '<tr><td colspan="4" class="hint">Noch keine gültige Fahrt.</td></tr>';
    const o = result.open;
    const dirTxt = (x) => (x.direction === 'rueckwaerts' ? 'rückwärts' : 'vorwärts');
    $('status').innerHTML = o
      ? `<b>Unterwegs</b> seit ${clockOf(o.startTs)} (${fmt((simTs - o.startTs) / 1000)}): ${o.marksDone} von ${o.of} Bojen${o.marksDone ? ` (${dirTxt(o)})` : ''}${o.nextMark ? `, als Nächstes Boje ${o.nextMark}${o.marksDone ? '' : ` (oder Boje ${o.of} für rückwärts)`}` : ', jetzt ins Ziel'}.`
      : sailing ? 'Keine laufende Fahrt: durch die Startlinie fahren (beide Richtungen zählen).' : 'Noch nicht losgefahren.';
    $('incomplete').innerHTML = result.incomplete.length
      ? `Abgebrochene Versuche: ${result.incomplete.slice(-5).map((x) => `${clockOf(x.startTs)} <span class="bad">${x.reason}</span>`).join(' · ')}` : '';
  }

  // ---------- Zeichnen ----------
  function drawLine(seg, color, label) {
    if (!seg) return;
    const [A, B] = seg;
    g.save();
    g.strokeStyle = color; g.lineWidth = 2; g.setLineDash([8, 6]);
    g.beginPath(); g.moveTo(sx(A.x), sy(A.y)); g.lineTo(sx(B.x), sy(B.y)); g.stroke();
    g.setLineDash([]);
    for (const P of seg) { g.fillStyle = '#f28c00'; g.beginPath(); g.arc(sx(P.x), sy(P.y), 6, 0, 7); g.fill(); g.strokeStyle = '#7a4500'; g.lineWidth = 1; g.stroke(); }
    g.fillStyle = color; g.font = 'bold 14px system-ui'; g.fillText(label, sx(B.x) + 10, sy(B.y) + 5);
    g.restore();
  }

  function draw() {
    g.clearRect(0, 0, W, H);
    g.fillStyle = '#dcebf7'; g.fillRect(0, 0, W, H);
    // Gitter 250 m
    g.strokeStyle = 'rgba(11,99,197,0.08)'; g.lineWidth = 1;
    for (let x = -VIEW_M; x <= VIEW_M; x += VIEW_M > 4000 ? 1000 : 250) { g.beginPath(); g.moveTo(sx(x), 0); g.lineTo(sx(x), H); g.stroke(); }
    for (let y = -VIEW_M; y <= VIEW_M; y += VIEW_M > 4000 ? 1000 : 250) { g.beginPath(); g.moveTo(0, sy(y)); g.lineTo(W, sy(y)); g.stroke(); }
    // Wind
    const wr = (windFrom() * Math.PI) / 180;
    g.save(); g.translate(60, 60);
    g.strokeStyle = '#14212b'; g.fillStyle = '#14212b'; g.lineWidth = 3;
    const wx = Math.sin(wr); const wy = -Math.cos(wr);
    g.beginPath(); g.moveTo(wx * 30, wy * 30); g.lineTo(-wx * 25, -wy * 25); g.stroke();
    g.beginPath(); g.moveTo(-wx * 35, -wy * 35); g.lineTo(-wx * 20 + wy * 8, -wy * 20 - wx * 8); g.lineTo(-wx * 20 - wy * 8, -wy * 20 + wx * 8); g.fill();
    g.font = '12px system-ui'; g.fillText(`Wind ${WIND_KN} kn`, -30, 52);
    g.restore();
    // Bojen mit Radius
    const radius = parseFloat($('radius').value) || 60;
    const next = result.open ? result.open.marksDone : 0;
    course.marks.forEach((m, i) => {
      g.fillStyle = sailing && i === next && result.open ? 'rgba(242,183,5,0.25)' : 'rgba(11,99,197,0.08)';
      g.beginPath(); g.arc(sx(m.x), sy(m.y), radius * scale, 0, 7); g.fill();
      if (m.gate) {
        g.strokeStyle = '#e8590c'; g.lineWidth = 2; g.setLineDash([4, 4]);
        g.beginPath(); g.moveTo(sx(m.gate[0].x), sy(m.gate[0].y)); g.lineTo(sx(m.gate[1].x), sy(m.gate[1].y)); g.stroke(); g.setLineDash([]);
        m.gate.forEach((q) => { g.fillStyle = '#e8590c'; g.beginPath(); g.arc(sx(q.x), sy(q.y), 6, 0, 7); g.fill(); });
      } else { g.fillStyle = '#e8590c'; g.beginPath(); g.arc(sx(m.x), sy(m.y), 8, 0, 7); g.fill(); }
      g.fillStyle = '#14212b'; g.font = 'bold 15px system-ui'; g.fillText(String(i + 1), sx(m.x) + 11, sy(m.y) - 9);
    });
    // Kurslinie (Reihenfolge)
    if (course.line && course.marks.length) {
      const [A, B] = course.line;
      const pts = [{ x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 }, ...course.marks];
      const end = course.finish ? course.finish : course.line;
      pts.push({ x: (end[0].x + end[1].x) / 2, y: (end[0].y + end[1].y) / 2 });
      g.strokeStyle = 'rgba(20,33,43,0.18)'; g.lineWidth = 1; g.setLineDash([3, 5]);
      g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(sx(p.x), sy(p.y)) : g.moveTo(sx(p.x), sy(p.y)))); g.stroke(); g.setLineDash([]);
    }
    // Rundungsstrahlen: wer sie kreuzt, hat die Boje umrundet, auch weit ausserhalb des Radius (gleiche Rechnung wie der Server)
    if (course.line && course.marks.length) {
      const lm = { x: (course.line[0].x + course.line[1].x) / 2, y: (course.line[0].y + course.line[1].y) / 2 };
      const em = course.finish ? { x: (course.finish[0].x + course.finish[1].x) / 2, y: (course.finish[0].y + course.finish[1].y) / 2 } : lm;
      g.save(); g.strokeStyle = 'rgba(232,89,12,0.45)'; g.lineWidth = 2; g.setLineDash([2, 6]);
      course.marks.forEach((m, k) => {
        const d = cup.roundingRay(k === 0 ? lm : course.marks[k - 1], m, k === course.marks.length - 1 ? em : course.marks[k + 1]);
        if (!d || m.gate) return;
        g.beginPath(); g.moveTo(sx(m.x), sy(m.y)); g.lineTo(sx(m.x + d.x * 300), sy(m.y + d.y * 300)); g.stroke();
      });
      g.restore();
    }
    drawLine(course.line, '#1b8a3a', course.finish ? 'Start (rückwärts: Ziel)' : 'Start / Ziel');
    drawLine(course.finish, '#c2185b', 'Ziel (rückwärts: Start)');
    if (pending) { g.fillStyle = '#f28c00'; g.beginPath(); g.arc(sx(pending.x), sy(pending.y), 6, 0, 7); g.fill(); }
    // Spur
    if (fixes.length > 1) {
      g.strokeStyle = '#d7263d'; g.lineWidth = 2; g.beginPath();
      fixes.forEach((f, i) => { const x = sx((f.lon - LON0) * mLon); const y = sy((f.lat - LAT0) * mLat); if (i) g.lineTo(x, y); else g.moveTo(x, y); });
      g.stroke();
    }
    // Boot
    if (sailing) {
      g.save(); g.translate(sx(boat.x), sy(boat.y)); g.rotate((boat.hdg * Math.PI) / 180);
      g.fillStyle = '#fff'; g.strokeStyle = '#14212b'; g.lineWidth = 1.5;
      g.beginPath(); g.moveTo(0, -14); g.quadraticCurveTo(8, 0, 5, 10); g.lineTo(-5, 10); g.quadraticCurveTo(-8, 0, 0, -14); g.fill(); g.stroke();
      // Segel: Baum zeigt nach Lee
      const rel = ((windFrom() - boat.hdg + 540) % 360) - 180;     // Wind von links (<0) oder rechts (>0)
      const twa = Math.abs(rel);
      // Baum auf die Lee-Seite: Wind von rechts -> Baum nach links (positive Drehung schwenkt das hintere Ende nach Backbord)
      const boom = Math.min(80, Math.max(8, (twa - 30) * 0.6)) * (rel > 0 ? 1 : -1);
      g.rotate((boom * Math.PI) / 180);
      g.strokeStyle = boat.v < 0.3 ? '#b35c00' : '#0b63c5'; g.lineWidth = 3;
      g.beginPath(); g.moveTo(0, -4); g.lineTo(0, 14); g.stroke();
      g.restore();
      if (paused) { g.fillStyle = 'rgba(20,33,43,0.7)'; g.font = 'bold 28px system-ui'; g.fillText('Pause', W / 2 - 40, 40); }
    } else if (mode) {
      g.fillStyle = 'rgba(20,33,43,0.75)'; g.font = '16px system-ui';
      g.fillText({ line: 'Startlinie: zwei Marken anklicken', finish: 'Ziellinie: zwei Marken anklicken', mark: 'Bojen in Fahrtreihenfolge anklicken' }[mode], 20, H - 20);
    }
  }

  // ---------- Hauptschleife ----------
  let lastFrame = null;
  let lastEval = 0;
  function loop(t) {
    const dtReal = lastFrame == null ? 0 : Math.min(0.1, (t - lastFrame) / 1000);
    lastFrame = t;
    if (sailing && !paused && dtReal > 0) {
      const steering = keys.left || keys.right;                        // zwei Zeitraffer: einer beim Steuern, einer ohne
      const factor = (steering ? parseFloat($('steerSpeedup').value) : parseFloat($('speedup').value)) || 1;
      $('factor').textContent = steering ? `${factor}× (steuern)` : `${factor}×`;
      let rest = dtReal * factor;
      const sub = rest / Math.ceil(rest / 0.5);
      while (rest > 1e-9) { const d = Math.min(sub, rest); step({ sim: d, real: (d / (dtReal * factor)) * dtReal }); rest -= d; }
      $('clock').textContent = fmt((simTs - T0) / 1000);
      $('kn').textContent = `${(boat.v * 1.9438).toFixed(1)} kn`;
      if (t - lastEval > 400) { evaluate(); lastEval = t; }
    }
    draw();
    requestAnimationFrame(loop);
  }

  // ---------- Bedienung ----------
  const modeBtns = { line: $('m-line'), finish: $('m-finish'), mark: $('m-mark') };
  function setMode(m) {
    mode = mode === m ? null : m;
    pending = null;
    Object.entries(modeBtns).forEach(([k, b]) => b.classList.toggle('on', k === mode));
  }
  Object.entries(modeBtns).forEach(([k, b]) => b.addEventListener('click', () => setMode(k)));
  function setupMsg() {
    const miss = [];
    if (!course.line) miss.push('Startlinie fehlt');
    if (!course.marks.length) miss.push('noch keine Boje (geht auch ohne: dann zählt Start bis Ziel)');
    $('setup-msg').textContent = miss.join(' · ');
    $('go').disabled = !course.line;
  }
  cv.addEventListener('click', (ev) => {
    if (!mode) return;
    const r = cv.getBoundingClientRect();
    const p = fromScreen(((ev.clientX - r.left) / r.width) * W, ((ev.clientY - r.top) / r.height) * H);
    if (mode === 'mark') { course.marks.push(p); restartRuns(); }
    else if (!pending) pending = p;
    else {
      if (Math.hypot(p.x - pending.x, p.y - pending.y) < 5) return;
      course[mode] = [pending, p];
      pending = null;
      setMode(mode);
      restartRuns();
    }
    setupMsg();
  });
  $('c-undo').addEventListener('click', () => { course.marks.pop(); restartRuns(); setupMsg(); });
  $('c-nofinish').addEventListener('click', () => { course.finish = null; restartRuns(); });
  $('c-clear').addEventListener('click', () => { course.line = null; course.finish = null; course.marks = []; stop(); setupMsg(); });
  function preset(name) {
    const p = PRESETS[name];
    if (VIEW_M !== 2000 || LAT0 !== 47.2) { VIEW_M = 2000; scale = W / VIEW_M; LAT0 = 47.2; LON0 = 8.8; mLon = mLat * Math.cos((LAT0 * Math.PI) / 180); if ($('course-pick')) $('course-pick').value = ''; }
    course.line = p.line.map((q) => ({ ...q }));
    course.finish = p.finish;
    course.marks = p.marks.map((q) => ({ ...q }));
    $('wind').value = String(p.wind);
    setMode(null);
    stop();
    setupMsg();
  }
  $('p-sketch').addEventListener('click', () => preset('sketch'));
  $('p-updown').addEventListener('click', () => preset('updown'));
  ['radius', 'minrun'].forEach((id) => $(id).addEventListener('change', evaluate));

  /** Kurs geaendert waehrend der Fahrt: Spur bleibt, Erkennung rechnet neu (wie "Kurs neu uebernehmen" im Cup). */
  function restartRuns() { result = { runs: [], open: null, incomplete: [] }; evaluate(); renderResult(); }
  function stop() { sailing = false; fixes = []; result = { runs: [], open: null, incomplete: [] }; $('reset').disabled = true; $('go').textContent = 'Losfahren'; renderResult(); }

  $('go').addEventListener('click', () => {
    if (!course.line) return;
    setMode(null);
    if (sailing) { stop(); return; }
    fixes = [];
    simTs = T0; lastFixTs = 0;
    placeBoat();
    sailing = true; paused = false;
    $('reset').disabled = false;
    $('go').textContent = 'Neu beginnen (Spur löschen)';
    renderResult();
    cv.focus();
  });
  $('reset').addEventListener('click', () => { placeBoat(); });

  // Zeitraffer: Stufen aus der Auswahl, mit Knoepfen und den Tasten + / - (die Lenkung bleibt in Echtzeit, das Boot bleibt steuerbar)
  function shiftSpeed(d) {
    const sel = $('speedup');
    sel.selectedIndex = Math.max(0, Math.min(sel.options.length - 1, sel.selectedIndex + d));
    $('factor').textContent = `${sel.value}×`;
  }
  $('speedup').addEventListener('change', () => shiftSpeed(0));
  $('faster').addEventListener('click', () => shiftSpeed(1));
  $('slower').addEventListener('click', () => shiftSpeed(-1));
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (e.key === '+' || e.key === '=') shiftSpeed(1);
    if (e.key === '-' || e.key === '_') shiftSpeed(-1);
  });

  const keyMap = { ArrowLeft: 'left', ArrowRight: 'right' };
  window.addEventListener('keydown', (e) => {
    if (e.target.matches('input, select, textarea')) return;
    if (keyMap[e.key]) { keys[keyMap[e.key]] = true; e.preventDefault(); }
    if (e.key === ' ' && sailing) { paused = !paused; e.preventDefault(); }
  });
  window.addEventListener('keyup', (e) => { if (keyMap[e.key]) keys[keyMap[e.key]] = false; });
  const hold = (el, k) => {
    const on = (e) => { keys[k] = true; e.preventDefault(); };
    const off = () => { keys[k] = false; };
    el.addEventListener('pointerdown', on); el.addEventListener('pointerup', off); el.addEventListener('pointerleave', off); el.addEventListener('pointercancel', off);
  };
  hold($('k-left'), 'left');
  hold($('k-right'), 'right');
  $('k-pause').addEventListener('click', () => { if (sailing) paused = !paused; });

  // ---------- Fahrt speichern (Artifact-Datenbank, sonst als JSON in die Zwischenablage) ----------
  let db = null;
  try { if (window.claude && window.claude.use) window.claude.use('db').then((d) => { db = d; }).catch(() => {}); } catch (e) { /* ohne Datenbank */ }
  const r2 = (v) => Math.round(v * 100) / 100;
  const toM = (f) => [r2((f.ts - T0) / 1000), r2((f.lon - LON0) * mLon), r2((f.lat - LAT0) * mLat)];
  function snapshot() {
    evaluate();
    const rel = (ts) => r2((ts - T0) / 1000);
    return {
      savedAt: new Date().toISOString(),
      note: $('save-note').value.trim().slice(0, 1000),
      settings: { windFrom: windFrom(), radiusM: parseFloat($('radius').value) || 60, minRunSeconds: parseFloat($('minrun').value) || 120,
        gpsRateS: parseFloat($('rate').value) || 1, noise: $('noise').checked, speedup: parseFloat($('speedup').value) || 1 },
      course: { line: course.line, finish: course.finish, marks: course.marks },
      origin: { lat: LAT0, lon: LON0, t0: T0 },
      points: fixes.length,
      found: {
        runs: result.runs.map((r) => ({ start: rel(r.startTs), finish: rel(r.finishTs), elapsedSec: r2(r.elapsedSec), direction: r.direction, marks: r.marks.map((m) => m.n) })),
        open: result.open ? { ...result.open, startTs: rel(result.open.startTs), firstMarkTs: result.open.firstMarkTs == null ? null : rel(result.open.firstMarkTs) } : null,
        incomplete: result.incomplete.map((x) => ({ start: rel(x.startTs), direction: x.direction, marksDone: x.marksDone, reason: x.reason }))
      }
    };
  }
  $('save').addEventListener('click', async () => {
    if (!fixes.length) return;
    const meta = snapshot();
    const track = fixes.map(toM);                                 // [Sekunden seit Start, x Ost m, y Nord m]
    const CHUNK = 4000;
    $('save').disabled = true;
    $('save-msg').textContent = 'Speichere …';
    try {
      if (!db) {
        await navigator.clipboard.writeText(JSON.stringify({ ...meta, track }));
        $('save-msg').textContent = 'Keine Datenbank hier: Fahrt als JSON in die Zwischenablage kopiert.';
        return;
      }
      const id = `${meta.savedAt.replace(/[^0-9]/g, '').slice(0, 14)}-${Math.random().toString(36).slice(2, 6)}`;
      const parts = Math.ceil(track.length / CHUNK);
      for (let i = 0; i < parts; i += 1) await db.doc(`fahrten/${id}/teile/${i}`).set({ n: i, track: track.slice(i * CHUNK, (i + 1) * CHUNK) });
      await db.doc(`fahrten/${id}`).set({ ...meta, parts });
      $('save-msg').textContent = `Gespeichert (${fixes.length} Positionen, ${meta.found.runs.length} Runden). Sag Claude Bescheid, dann wird sie ausgewertet.`;
      $('save-note').value = '';
    } catch (e) {
      $('save-msg').textContent = `Speichern fehlgeschlagen: ${e && e.message ? e.message : e}`;
    } finally {
      $('save').disabled = !fixes.length;
    }
  });
  setInterval(() => { if (fixes.length && $('save').disabled && $('save-msg').textContent !== 'Speichere …') $('save').disabled = false; }, 1000);

  // ---------- Kurse der Website (nur auf regattazeit.ch; in der eigenstaendigen Fassung bleibt die Auswahl verborgen) ----------
  function setView(points) {
    const xs = points.map((p) => p.x);
    const ys = points.map((p) => p.y);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    VIEW_M = Math.max(1000, w * 1.5, h * 1.5 * (W / H));
    scale = W / VIEW_M;
  }
  async function loadCourse(id) {
    const res = await fetch(`/api/public/courses/${encodeURIComponent(id)}`);
    if (!res.ok) throw new Error(`Kurs nicht gefunden (${res.status})`);
    const c = (await res.json()).course;
    if (!c.line || !c.line.a) throw new Error('Der Kurs hat keine Startlinie');
    const marks = (c.course && c.course.marks) || [];
    const all = [c.line.a, c.line.b, ...(c.finishLine ? [c.finishLine.a, c.finishLine.b] : []), ...marks.flatMap((m) => (m.a ? [m.a, m.b] : [m]))];
    LAT0 = all.reduce((t, q) => t + q.lat, 0) / all.length;
    LON0 = all.reduce((t, q) => t + q.lon, 0) / all.length;
    mLon = mLat * Math.cos((LAT0 * Math.PI) / 180);
    course.line = [toXYm(c.line.a), toXYm(c.line.b)];
    course.finish = c.finishLine && c.finishLine.a ? [toXYm(c.finishLine.a), toXYm(c.finishLine.b)] : null;
    course.marks = marks.map((m) => {
      if (m.a && m.b) { const A = toXYm(m.a); const B = toXYm(m.b); return { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2, gate: [A, B] }; }
      return { ...toXYm(m), ...(m.rounding ? { rounding: m.rounding } : {}) };
    });
    setView([...course.line, ...(course.finish || []), ...course.marks.flatMap((m) => (m.gate ? m.gate : [m]))]);
    const r = (c.course && c.course.radiusM) || 250;
    $('radius').value = c.lapMode === 'distance' && r === 250 ? 400 : r;
    $('minrun').value = c.minLapSeconds || 120;
    setMode(null); stop(); setupMsg();
    $('setup-msg').textContent = `Kurs „${c.name}“ geladen (${course.marks.length} Bojen, Radius ${$('radius').value} m).`;
  }
  async function initCourses() {
    let list; let active = null;
    try { const res = await fetch('/api/public/courses'); if (!res.ok) return; const j = await res.json(); list = j.courses || []; active = j.activeCourseId || null; } catch (e) { return; }
    if (!list.length) return;
    const sel = $('course-pick');
    sel.innerHTML = '<option value="">– eigener Kurs –</option>' + list.map((c) => `<option value="${String(c.id).replace(/[^a-z0-9]/gi, '')}"></option>`).join('');
    list.forEach((c, i) => { sel.options[i + 1].textContent = `${c.regionName ? `${c.regionName} · ` : ''}${c.name}`; });
    $('course-pick-row').style.display = '';
    sel.addEventListener('change', () => {
      if (!sel.value) { VIEW_M = 2000; scale = W / VIEW_M; LAT0 = 47.2; LON0 = 8.8; mLon = mLat * Math.cos((LAT0 * Math.PI) / 180); preset('sketch'); return; }
      loadCourse(sel.value).catch((e) => { $('setup-msg').textContent = e.message; });
    });
    // ?course=<id> aus dem Link, sonst der in der Wettfahrtleitung gewaehlte Kurs; nur ?course=eigen startet mit eigenem Kurs
    const param = new URLSearchParams(location.search).get('course');
    const want = param === 'eigen' ? null : (param || active);
    if (want && list.some((c) => c.id === want)) { sel.value = want; loadCourse(want).catch((e) => { $('setup-msg').textContent = e.message; }); }
  }

  preset('sketch');
  initCourses();
  requestAnimationFrame(loop);
})();
