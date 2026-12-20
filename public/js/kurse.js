/** Kurs-Editor: Kurs auf der Karte zeichnen, Bild exportieren, in die Kursbibliothek speichern (nur mit Anmeldung). */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const token = (() => { try { return localStorage.getItem('regatta-tracker:admin-token') || ''; } catch { return ''; } })();
  const RL = window.RouteLine;

  async function api(path, method = 'GET', body, auth) {
    const res = await fetch(path, { method, headers: { ...(auth ? { 'x-admin-token': token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }

  // ---- Modell ----
  const K = { line: null, finishLine: null, marks: [], replaceId: '', pending: null, tool: 'line' };
  let regions = [];
  const pt = (ll) => ({ lat: +ll.lat.toFixed(6), lon: +ll.lng.toFixed(6) });
  const mid = (m) => (m.a && m.b ? { lat: (m.a.lat + m.b.lat) / 2, lon: (m.a.lon + m.b.lon) / 2 } : m);
  const model = () => ({
    name: $('k-name').value.trim() || 'Kurs', regionName: (regions.find((r) => r.id === $('k-region').value) || {}).name || '',
    lapMode: $('k-mode').value, laps: parseInt($('k-laps').value, 10) || 1, line: K.line, finishLine: K.finishLine,
    marks: K.marks, wind: $('k-wind').value === '' ? NaN : Number($('k-wind').value), lengthM: lengthM()
  });
  function lengthM() {
    const pts = [];
    if (K.line) pts.push(mid(K.line));
    K.marks.forEach((m) => pts.push(mid(m)));
    const e = K.finishLine ? mid(K.finishLine) : K.line && mid(K.line);
    if (e && pts.length) pts.push(e);
    let d = 0;
    for (let i = 1; i < pts.length; i++) d += Math.hypot((pts[i].lon - pts[i - 1].lon) * 111320 * Math.cos(pts[i].lat * Math.PI / 180), (pts[i].lat - pts[i - 1].lat) * 111320);
    return Math.round(d);
  }
  const say = (t, err) => { const m = $('k-msg'); m.textContent = t || ''; m.className = err ? 'error-msg' : 'hint'; };

  // ---- Karte ----
  const map = L.map('k-map').setView([47.0, 8.3], 8);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
  const layer = L.layerGroup().addTo(map);
  const handle = (ll, color, onMove) => {
    const m = L.marker(ll, { draggable: true, icon: L.divIcon({ className: 'k-handle', html: `<div style="width:16px;height:16px;border-radius:50%;background:${color};border:2px solid #fff;box-shadow:0 0 3px #000"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }) });
    m.on('dragend', () => { onMove(pt(m.getLatLng())); redraw(); });
    return m.addTo(layer);
  };
  function redraw() {
    layer.clearLayers();
    const mode = $('k-mode').value;
    const lineForRoute = K.line && K.line.a && K.line.b ? K.line : null;
    RL.draw(layer, { line: lineForRoute, finishLine: K.finishLine, marks: K.marks, laps: $('k-laps').value, lapMode: mode, color: '#ffffff' });
    if (K.line) {
      L.polyline([[K.line.a.lat, K.line.a.lon], [K.line.b.lat, K.line.b.lon]], { color: '#e63946', weight: 6 }).addTo(layer);
      handle([K.line.a.lat, K.line.a.lon], '#e63946', (p) => { K.line.a = p; });
      handle([K.line.b.lat, K.line.b.lon], '#e63946', (p) => { K.line.b = p; });
    }
    if (K.finishLine) {
      L.polyline([[K.finishLine.a.lat, K.finishLine.a.lon], [K.finishLine.b.lat, K.finishLine.b.lon]], { color: '#2a9d8f', weight: 6 }).addTo(layer);
      handle([K.finishLine.a.lat, K.finishLine.a.lon], '#2a9d8f', (p) => { K.finishLine.a = p; });
      handle([K.finishLine.b.lat, K.finishLine.b.lon], '#2a9d8f', (p) => { K.finishLine.b = p; });
    }
    K.marks.forEach((m, i) => {
      if (m.a && m.b) {
        L.polyline([[m.a.lat, m.a.lon], [m.b.lat, m.b.lon]], { color: '#f58231', weight: 4, dashArray: '8 6' }).addTo(layer);
        handle([m.a.lat, m.a.lon], '#f58231', (p) => { m.a = p; });
        handle([m.b.lat, m.b.lon], '#f58231', (p) => { m.b = p; });
      } else {
        const mk = L.marker([m.lat, m.lon], { icon: RL.markIcon(i + 1, 'mark', m.rounding), draggable: true, keyboard: false }).addTo(layer);
        mk.on('dragend', () => { Object.assign(m, pt(mk.getLatLng())); redraw(); });
      }
    });
    if (K.pending) L.circleMarker([K.pending.lat, K.pending.lon], { radius: 7, color: '#fff', fillColor: '#58a6ff', fillOpacity: 1 }).addTo(layer);
    renderList();
    renderPreview();
  }
  const HELP = {
    line: 'Startlinie: zwei Punkte auf die Karte tippen (Startschiff, Pin). Start und Ziel sind bei Rundkursen dieselbe Linie.',
    mark: 'Boje: auf die Karte tippen. Die Reihenfolge ist die Fahrtreihenfolge. Punkte sind ziehbar.',
    gate: 'Tor: zwei Punkte auf die Karte tippen (beide Marken des Tores).',
    finish: 'Ziellinie: zwei Punkte auf die Karte tippen. Mit eigener Ziellinie zählt die Startlinie nur für den Start; gewertet wird eine Zeit vom Start bis zum Ziel (Zwischenrunden werden nicht einzeln gewertet). Ohne Ziellinie ist das Ziel die Startlinie.',
    '': 'Verschieben: Punkte der Linie, Bojen und Tore mit dem Finger oder der Maus ziehen. Karte verschieben wie gewohnt.'
  };
  function setTool(t) {
    K.tool = t; K.pending = null;
    document.querySelectorAll('#k-tools .tool').forEach((b) => b.classList.toggle('active', b.dataset.tool === t));
    $('k-help').textContent = HELP[t] || '';
    redraw();
  }
  map.on('click', (e) => {
    const p = pt(e.latlng);
    if (K.tool === 'mark') { K.marks.push(p); }
    else if (K.tool === 'line' || K.tool === 'gate' || K.tool === 'finish') {
      if (!K.pending) { K.pending = p; redraw(); return; }
      const pair = { a: K.pending, b: p };
      K.pending = null;
      if (K.tool === 'line') K.line = pair; else if (K.tool === 'finish') K.finishLine = pair; else K.marks.push(pair);
      if (K.tool === 'line') setTool('mark'); else if (K.tool === 'finish') setTool('');
    } else return;
    redraw();
  });

  // ---- Liste (Ablauf) ----
  function renderList() {
    const rows = [];
    if (K.line) rows.push('<div class="mark-card"><b>Start</b> – Linie gesetzt <button class="secondary k-del" data-k="line">Entfernen</button></div>');
    K.marks.forEach((m, i) => {
      const gate = !!(m.a && m.b);
      rows.push(`<div class="mark-card"><b>${i + 1}. ${gate ? 'Tor' : 'Boje'}</b>
        ${gate ? '' : `<select class="k-round" data-i="${i}"><option value="">Seite offen</option><option value="port"${m.rounding === 'port' ? ' selected' : ''}>Backbord lassen ↺</option><option value="starboard"${m.rounding === 'starboard' ? ' selected' : ''}>Steuerbord lassen ↻</option></select>`}
        <span class="k-acts"><button class="secondary k-up" data-i="${i}" ${i === 0 ? 'disabled' : ''}>↑</button><button class="secondary k-dn" data-i="${i}" ${i === K.marks.length - 1 ? 'disabled' : ''}>↓</button><button class="secondary k-del" data-k="mark" data-i="${i}">Entfernen</button></span></div>`);
    });
    if (K.finishLine) rows.push('<div class="mark-card"><b>Ziel</b> – Linie gesetzt <button class="secondary k-del" data-k="finish">Entfernen</button></div>');
    $('k-list').innerHTML = rows.join('') || '<p class="hint">Noch nichts gezeichnet.</p>';
  }
  $('k-list').addEventListener('change', (e) => {
    if (e.target.classList.contains('k-round')) { const m = K.marks[+e.target.dataset.i]; if (e.target.value) m.rounding = e.target.value; else delete m.rounding; redraw(); }
  });
  $('k-list').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    const i = +b.dataset.i;
    if (b.classList.contains('k-up') && i > 0) [K.marks[i - 1], K.marks[i]] = [K.marks[i], K.marks[i - 1]];
    else if (b.classList.contains('k-dn') && i < K.marks.length - 1) [K.marks[i + 1], K.marks[i]] = [K.marks[i], K.marks[i + 1]];
    else if (b.classList.contains('k-del')) { if (b.dataset.k === 'line') K.line = null; else if (b.dataset.k === 'finish') K.finishLine = null; else K.marks.splice(i, 1); }
    redraw();
  });

  // ---- Vorschau = exportiertes Bild ----
  let prevTimer = null;
  function renderPreview() {
    clearTimeout(prevTimer);
    prevTimer = setTimeout(() => {
      const el = $('k-preview');
      if (!K.line && !K.marks.length) { el.innerHTML = ''; return; }
      el.innerHTML = `<h3 style="margin:0.6rem 0 0.3rem">Vorschau Bild (Ausschreibung)</h3>${window.CourseImg.svg(model()).replace('<svg ', '<svg style="width:100%;height:auto;border:1px solid var(--border,#444);border-radius:8px" ')}`;
    }, 150);
  }

  // ---- Regionen ----
  const optHtml = (list, sel) => list.map((r) => `<option value="${esc(r.id)}"${r.id === sel ? ' selected' : ''}>${esc(r.name)}${r.country ? ` (${esc(r.country)})` : ''}</option>`).join('');
  function fillRegionSelect() {
    const f = $('k-rfilter').value.trim().toLowerCase();
    const sel = $('k-region').value;
    const list = regions.filter((r) => !f || r.name.toLowerCase().includes(f) || r.id === sel);
    $('k-region').innerHTML = `<option value="">– Region wählen –</option>${optHtml(list, sel)}${token ? '<option value="__new">＋ Neue Region ergänzen …</option>' : ''}`;
    $('k-region').value = list.some((r) => r.id === sel) ? sel : '';
  }
  $('k-rfilter').addEventListener('input', fillRegionSelect);
  $('k-region').addEventListener('change', async () => {
    if ($('k-region').value !== '__new') { renderPreview(); return; }
    const name = prompt('Name der neuen Region (See, Meer, Revier). Bitte prüfen, dass es sie nicht schon in der Liste gibt.');
    try {
      if (name) { const r = (await api('/api/admin/regions', 'POST', { name }, true)).region; await loadRegions(); $('k-region').value = r.id; }
      else $('k-region').value = '';
    } catch (e) { say(e.message, true); $('k-region').value = ''; }
    renderPreview();
  });

  async function loadRegions() {
    regions = (await api('/api/public/regions')).regions.sort((a, b) => a.name.localeCompare(b.name, 'de'));
    fillRegionSelect();
    const withCourses = regions.filter((r) => r.courses);
    const cur = $('lib-region').value;
    $('lib-region').innerHTML = `<option value="">Alle Regionen</option>${withCourses.map((r) => `<option value="${esc(r.id)}">${esc(r.name)} (${r.courses})</option>`).join('')}`;
    $('lib-region').value = cur;
  }

  // ---- Bibliothek ----
  const fmtLen = (m) => (m >= 1000 ? `${(m / 1000).toFixed(2).replace('.', ',')} km` : `${m} m`);
  async function loadLib() {
    const q = new URLSearchParams({ q: $('lib-q').value, region: $('lib-region').value });
    const list = (await api(`/api/public/courses?${q}`)).courses;
    $('lib-sum').textContent = `– ${list.length} Kurs${list.length === 1 ? '' : 'e'}`;
    let last = null;
    $('lib-list').innerHTML = list.map((c) => {
      const head = c.regionName !== last ? `<h4 class="lib-region">${esc(c.regionName || 'Ohne Region')}</h4>` : '';
      last = c.regionName;
      return `${head}<div class="course-card" data-id="${esc(c.id)}"><div class="cc-main"><b>${esc(c.name)}</b>
        <div class="hint">${c.lapMode === 'distance' ? 'Langstrecke' : `${c.laps} Runden`} · ${c.marks} Boje(n)/Tor(e) · ${fmtLen(c.lengthM)}</div></div>
        <div class="cc-actions">${c.hasLine ? `<a class="cc-test" href="/cupspiel.html?course=${encodeURIComponent(c.id)}" target="_blank" rel="noopener" title="Diesen Kurs im Segelspiel abfahren">⛵ Testen</a>` : ''}<button class="secondary lib-load">Laden</button></div></div>`;
    }).join('') || '<p class="hint">Keine Kurse gefunden.</p>';
  }
  $('lib-q').addEventListener('input', () => loadLib().catch(() => {}));
  $('lib-region').addEventListener('change', () => loadLib().catch(() => {}));
  $('lib-list').addEventListener('click', async (e) => {
    const b = e.target.closest('.lib-load'); if (!b) return;
    try {
      const f = (await api(`/api/public/courses/${encodeURIComponent(b.closest('.course-card').dataset.id)}`)).course;
      K.line = f.line ? { a: f.line.a, b: f.line.b } : null;
      K.finishLine = f.finishLine ? { a: f.finishLine.a, b: f.finishLine.b } : null;
      K.marks = ((f.course && f.course.marks) || []).map((m) => JSON.parse(JSON.stringify(m)));
      K.replaceId = b.closest('.course-card').dataset.id;
      $('k-name').value = f.name; $('k-desc').value = f.description || ''; $('k-mode').value = f.lapMode; $('k-laps').value = f.laps;
      $('k-rfilter').value = ''; fillRegionSelect(); $('k-region').value = f.region || '';
      $('k-save').textContent = 'Änderungen speichern (ersetzt diesen Kurs)'; $('k-save-new').style.display = '';
      onMode(); fit(); redraw(); setTool(''); say(`«${f.name}» geladen.`);
    } catch (err) { say(err.message, true); }
  });

  function fit() {
    const ps = [];
    if (K.line) ps.push([K.line.a.lat, K.line.a.lon], [K.line.b.lat, K.line.b.lon]);
    K.marks.forEach((m) => (m.a && m.b ? ps.push([m.a.lat, m.a.lon], [m.b.lat, m.b.lon]) : ps.push([m.lat, m.lon])));
    if (ps.length) map.fitBounds(ps, { maxZoom: 17, padding: [40, 40] });
  }
  function onMode() {
    const d = $('k-mode').value === 'distance';
    $('k-laps-f').style.display = d ? 'none' : '';
  }
  ['k-mode', 'k-laps', 'k-name', 'k-wind'].forEach((id) => $(id).addEventListener('input', () => { onMode(); redraw(); }));

  // ---- Speichern / Export ----
  function payload() {
    if (!K.line) throw new Error('Startlinie fehlt (zwei Punkte).');
    if (!K.marks.length) throw new Error('Mindestens eine Boje oder ein Tor fehlt.');
    if (!$('k-name').value.trim()) throw new Error('Name fehlt.');
    const first = mid(K.marks[0]);
    const mode = $('k-mode').value;
    return { format: 'regattazeit-kurs', version: 1, course: {
      name: $('k-name').value.trim(), description: $('k-desc').value.trim(), region: $('k-region').value === '__new' ? '' : $('k-region').value,
      lapMode: mode, laps: mode === 'distance' ? 1 : (parseInt($('k-laps').value, 10) || 1),
      line: { a: K.line.a, b: K.line.b, mark: { lat: first.lat, lon: first.lon } },
      finishLine: K.finishLine || null,
      course: { marks: K.marks, radiusM: 100, exact: true } } };
  }
  async function save(asNew) {
    if (!token) { say('Zum Speichern in die Bibliothek bitte zuerst im Admin-Bereich als Wettfahrtleitung anmelden. Bild-Export geht auch ohne.', true); return; }
    try {
      const body = payload();
      if (!body.course.region) throw new Error('Bitte eine Region aus der Liste wählen (so findet die Wettfahrtleitung den Kurs).');
      if (K.replaceId && !asNew) body.replaceId = K.replaceId;
      const c = (await api('/api/admin/courses/save', 'POST', body, true)).course;
      K.replaceId = c.id;
      $('k-save').textContent = 'Änderungen speichern (ersetzt diesen Kurs)'; $('k-save-new').style.display = '';
      say(`Gespeichert: «${c.name}».`);
      await loadRegions(); await loadLib();
    } catch (e) { say(e.message, true); }
  }
  $('k-save').addEventListener('click', () => save(false));
  $('k-save-new').addEventListener('click', () => save(true));
  const download = (blob, name) => { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); };
  const fname = (ext) => `kurs-${($('k-name').value || 'kurs').replace(/[^\w-]+/g, '_')}.${ext}`;
  $('k-png').addEventListener('click', async () => {
    if (!K.line && !K.marks.length) { say('Zuerst einen Kurs zeichnen.', true); return; }
    try { download(await window.CourseImg.png(model()), fname('png')); say('Bild gespeichert.'); } catch (e) { say(e.message, true); }
  });
  $('k-svg').addEventListener('click', () => {
    if (!K.line && !K.marks.length) { say('Zuerst einen Kurs zeichnen.', true); return; }
    download(new Blob([window.CourseImg.svg(model())], { type: 'image/svg+xml' }), fname('svg'));
  });
  // Im Segelspiel testen: der gezeichnete Stand (auch ungespeichert) geht ueber localStorage an cupspiel.html?course=editor
  $('k-test').addEventListener('click', () => {
    if (!K.line) { say('Zum Testen braucht der Kurs eine Startlinie (zwei Punkte).', true); return; }
    if (!K.marks.length) { say('Zum Testen braucht der Kurs mindestens eine Boje oder ein Tor.', true); return; }
    const mode = $('k-mode').value;
    const c = { name: $('k-name').value.trim() || 'Entwurf aus dem Kurs-Editor', lapMode: mode,
      line: { a: K.line.a, b: K.line.b }, finishLine: K.finishLine || null, course: { marks: K.marks, radiusM: 100 } };
    try { localStorage.setItem('regatta.kursTest', JSON.stringify(c)); } catch (e) { say('Der Browser erlaubt keinen Zwischenspeicher (localStorage). Bitte den Kurs speichern und in der Bibliothek auf „Testen“ tippen.', true); return; }
    const w = window.open('/cupspiel.html?course=editor', '_blank');
    if (!w) location.href = '/cupspiel.html?course=editor';
    say('Segelspiel geöffnet (neuer Tab). Änderungen hier danach erneut mit „Im Segelspiel testen“ übernehmen.');
  });
  $('k-reset').addEventListener('click', () => {
    if ((K.line || K.marks.length) && !confirm('Alles verwerfen und neu beginnen?')) return;
    Object.assign(K, { line: null, finishLine: null, marks: [], replaceId: '', pending: null });
    $('k-name').value = ''; $('k-desc').value = '';
    $('k-save').textContent = 'In Bibliothek speichern'; $('k-save-new').style.display = 'none';
    setTool('line'); say('');
  });
  document.querySelectorAll('#k-tools .tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));
  $('k-labels').checked = RL.labelsOn();
  $('k-labels').addEventListener('change', () => { RL.setLabels($('k-labels').checked); });

  onMode(); setTool('line');
  if (!token) $('k-save').title = 'Nur mit Anmeldung als Wettfahrtleitung';
  loadRegions().then(loadLib).catch((e) => say(e.message, true));
  window.__kurse = { K, map };
})();
