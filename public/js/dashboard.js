(() => {
  'use strict';

  const map = L.map('map', { zoomControl: true }).setView([47.0, 8.3], 9);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap Mitwirkende'
  }).addTo(map);

  const boatListEl = document.getElementById('boat-list');
  const MAX_CLIENT_TRAIL = 600; // so viele Spurpunkte pro Boot haelt der Browser hoechstens

  /** id -> { marker, line, data, trail, full } ; full = ganze Spur aus der Historie (nur im Modus "Ganze Spur anzeigen") */
  const boats = new Map();
  const MAX_FULL_TRAIL = 20000;   // Obergrenze, falls der Browser lange offen bleibt und live weitere Punkte anhaengt
  // Standard: ganze Spur an (die Wahl wird pro Browser gemerkt)
  let fullTrack = true;
  try { fullTrack = localStorage.getItem('fullTrack') !== '0'; } catch (e) { /* Standard an */ }
  let hasFitOnce = false;
  /** Ansicht einer gewaehlten Wettfahrt (null = Live): { id, view, layer, items, tMin, tMax, t, playing, speed, timer } */
  let raceMode = null;
  let racesList = [];          // Wettfahrten (aus /api/regatta) fuer die Auswahl
  let raceStatsData = null;    // Best-of der gewaehlten Wettfahrt
  let followId = null;         // Tracker, dem die Karte folgt (Live und Wiedergabe); null = frei

  function fmtAge(ts) {
    if (!ts) return 'nie';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 60) return `vor ${s}s`;
    if (s < 3600) return `vor ${Math.round(s / 60)}min`;
    return `vor ${Math.round(s / 3600)}h`;
  }

  /** Tempo: Knoten fuer Schiffe, km/h fuer Auto, Velo und zu Fuss (Kartensymbol des Events). */
  const kmh = (kind) => !!kind && kind !== 'boat';
  function fmtSpeed(mps, kind) {
    if (mps == null) return '–';
    return kmh(kind) ? `${(mps * 3.6).toFixed(1)} km/h` : `${(mps * 1.94384).toFixed(1)} kn`;
  }

  /** Farbe fuer die helle Karte: zu helle/blasse Tracker-Farben (Gelbgruen, Rosa, Hellblau ...) werden abgedunkelt und gesaettigt, der Farbton bleibt. */
  const visCache = new Map();
  function vis(hex) {
    if (visCache.has(hex)) return visCache.get(hex);
    const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || ''));
    if (!m) return hex;
    const n = parseInt(m[1], 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    let h = 0, sat = 0;
    const l = (mx + mn) / 2;
    if (mx !== mn) {
      const d = mx - mn;
      sat = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
      h = mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
      h *= 60;
    }
    const out = `hsl(${Math.round(h)}, ${Math.round((sat < 0.1 ? 0 : Math.max(sat, 0.65)) * 100)}%, ${Math.round(Math.min(l, 0.42) * 100)}%)`;
    visCache.set(hex, out);
    return out;
  }

  /** Kurs (0-360°) von Punkt a nach b; null, wenn sie kaum auseinander liegen (< 3 m). */
  function bearingDeg(a, b) {
    const dy = (b.lat - a.lat) * 110574;
    const dx = (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180);
    if (Math.hypot(dx, dy) < 3) return null;
    return (Math.atan2(dx, dy) * 180 / Math.PI + 360) % 360;
  }

  /** Fahrtrichtung: GPS-Kurs, wenn das Boot faehrt; sonst aus den letzten Punkten der Spur (pts, bis idx). */
  function headingFrom(pts, idx, last) {
    if (last && Number.isFinite(last.heading) && Number.isFinite(last.speed) && last.speed > 0.7) return last.heading;
    for (let i = idx - 1; i >= 0 && i >= idx - 15; i--) {
      const h = bearingDeg(pts[i], pts[idx]);
      if (h != null) return h;
    }
    return null;
  }

  let regData = null;   // letzte /api/regatta-Antwort (Event-Wind, Kurse)

  /**
   * Windrichtung (Grad, woher der Wind weht) fuer die Icons: Eingabe der Wettfahrtleitung (Event), sonst geschaetzt aus dem Kurs
   * (vom Start zur ersten Boje = Luv). Ohne beides null (Icons zeigen dann immer das Grosssegel).
   */
  /** Event der gewaehlten Wettfahrt bzw. der Cup-Fahrten im Vergleich (id "cup:<cupId>:..."); null, wenn unbekannt. */
  function raceEventId() {
    if (!regData || !raceMode) return null;
    const cupM = /^cup:([^:]+):/.exec(String(raceMode.id));
    const r = cupM ? (regData.cups || []).find((c) => c.id === cupM[1]) : (regData.races || []).find((x) => x.id === raceMode.id);
    return r ? r.eventId || '' : null;
  }

  function windDeg() {
    if (!regData) return null;
    let evId = EventPick.current();
    let course = null;
    if (raceMode) {
      const re = raceEventId();
      if (re != null) evId = re;
      course = raceMode.view && raceMode.view.course;
    } else {
      const list = (regData.eventCourses || {})[evId] || [];
      course = list.length ? list[0].course : (regData.liveCourse || null);
    }
    const ev = (regData.events || []).find((e) => e.id === evId);
    if (ev && Number.isFinite(ev.windDeg)) return ev.windDeg;
    const mark = course && course.marks && course.marks[0];
    const m1 = mark && (mark.a || mark);
    const ln = course && course.line;
    if (!m1 || !ln || !ln.a || !ln.b || (course.lapMode || '') === 'distance') return null;
    return bearingDeg({ lat: (ln.a.lat + ln.b.lat) / 2, lon: (ln.a.lon + ln.b.lon) / 2 }, m1);
  }

  /**
   * Boot von oben (Jolle, Bug oben, gedreht in Fahrtrichtung): farbiger Rumpf, Grosssegel als dunkler Strich vom Mast ueber das Heck hinaus
   * auf der Leeseite (je weiter vom Wind weg, desto weiter ausgefiert; ohne Windrichtung mittig).
   */
  function boatIcon(color, stale, heading, wind) {
    color = vis(color);
    const rot = Number.isFinite(heading) ? Math.round(heading) : 0;
    const edge = stale ? '#888' : '#fff';
    const MX = 12, MY = 9;                                      // Mastfuss
    let s = 1;                                                  // 1 = Wind von Steuerbord (Baum geht nach Backbord = links)
    let trim = 4;
    if (Number.isFinite(heading) && Number.isFinite(wind)) {
      const rel = (wind - heading + 360) % 360;                 // Wind von vorne = 0
      const twa = rel > 180 ? 360 - rel : rel;                  // 0 = in den Wind, 180 = vor dem Wind
      s = rel > 0 && rel < 180 ? 1 : -1;
      trim = twa <= 50 ? 5 : twa <= 90 ? 22 : twa <= 110 ? 42 : 68;
    }
    const t = (trim * Math.PI) / 180;
    const ex = MX - s * 14 * Math.sin(t);
    const ey = MY + 14 * Math.cos(t);
    const cx = (MX + ex) / 2 - s * 1.8 * Math.cos(t);            // Segel bauchig nach Lee
    const cy = (MY + ey) / 2 - s * 1.8 * Math.sin(t) * 0 + 0;
    const main = `<path d="M${MX} ${MY}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="#fff" stroke-width="3.4" stroke-linecap="round"/>
      <path d="M${MX} ${MY}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${ex.toFixed(1)} ${ey.toFixed(1)}" fill="none" stroke="#3b4752" stroke-width="1.8" stroke-linecap="round"/>`;
    return L.divIcon({
      className: '',
      html: `<svg width="72" height="90" viewBox="-4 -12 32 40" style="transform-origin:36px 54px;transform:rotate(${rot}deg);opacity:${stale ? 0.55 : 1};filter:drop-shadow(0 0 1.5px rgba(0,0,0,0.55));overflow:visible">
        <path d="M12 2C16 6 18 11 18 17Q18 21.5 16 22.5H8Q6 21.5 6 17C6 11 8 6 12 2Z" fill="${color}" stroke="${edge}" stroke-width="1.5" stroke-linejoin="round"/>
        ${main}
      </svg>`,
      iconSize: [72, 90],
      iconAnchor: [36, 54]
    });
  }

  /**
   * Kartensymbol je Event (17.12.2026, Wettfahrtleitung waehlt es im Assistenten): boat (Segelboot, Standard), car, bike, walk.
   * Live: das Event des Trackers (sonst das gewaehlte); Wiedergabe/Vergleich: das Event der Wettfahrt bzw. des Cups.
   */
  const ICON_KINDS = ['boat', 'car', 'bike', 'walk'];
  function eventIconKind(evId) {
    const ev = ((regData && regData.events) || []).find((e) => e.id === evId);
    return ev && ICON_KINDS.includes(ev.icon) ? ev.icon : 'boat';
  }
  function trackerIconKind(id) {
    const b = regData && regData.boats && regData.boats[id];
    return eventIconKind((b && b.eventId) || EventPick.current());
  }
  function raceIconKind() {
    const re = raceEventId();
    return eventIconKind(re != null ? re : EventPick.current());
  }

  /** Weisse Bildchen (viewBox 0 0 24 24, aufrecht, nicht gedreht) fuer Auto, Velo und zu Fuss. */
  const PICTO = {
    car: `<path d="M4.5 15.5v-3.2l2.3-4.3h10.4l2.3 4.3v3.2z" fill="#fff"/><path d="M8 11.6l1.3-2.4h5.4l1.3 2.4z" fill="COLOR"/>
      <circle cx="8.2" cy="15.8" r="2" fill="#fff" stroke="COLOR" stroke-width="1"/><circle cx="15.8" cy="15.8" r="2" fill="#fff" stroke="COLOR" stroke-width="1"/>`,
    bike: `<g fill="none" stroke="#fff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      <circle cx="6.5" cy="15" r="3.3"/><circle cx="17.5" cy="15" r="3.3"/>
      <path d="M6.5 15L9.6 9.6H15.2L17.5 15M9.6 9.6L12 15H6.5M12 15L15.2 9.6M8.6 8.2H10.8M15.2 9.6L14.6 7.2H16.4"/></g>`,
    walk: `<circle cx="13.2" cy="4.6" r="2" fill="#fff"/><g fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">
      <path d="M12.6 8.2L11 13.4L13.4 16.4L13.8 20.2M11 13.4L9 16.6L7.4 19.6M12.4 9L9.6 11.2M12.4 9L14.6 11.6L16.4 12.2"/></g>`
  };

  /** Rundes Symbol in der Tracker-Farbe mit Bildchen; ein Zacken am Rand zeigt die Fahrtrichtung (ohne Richtung keiner). */
  function badgeIcon(kind, color, stale, heading) {
    color = vis(color);
    const edge = stale ? '#888' : '#fff';
    const pointer = Number.isFinite(heading)
      ? `<g transform="rotate(${Math.round(heading)} 20 20)"><path d="M20 1.5L25 8.5H15Z" fill="${color}" stroke="${edge}" stroke-width="1.5" stroke-linejoin="round"/></g>` : '';
    return L.divIcon({
      className: '',
      html: `<svg width="40" height="40" viewBox="0 0 40 40" style="opacity:${stale ? 0.55 : 1};filter:drop-shadow(0 0 1.5px rgba(0,0,0,0.55));overflow:visible">
        ${pointer}<circle cx="20" cy="20" r="13.5" fill="${color}" stroke="${edge}" stroke-width="2"/>
        <g transform="translate(9.2 9.2) scale(0.9)">${PICTO[kind].replace(/COLOR/g, color)}</g>
      </svg>`,
      iconSize: [40, 40],
      iconAnchor: [20, 20]
    });
  }

  function markerIcon(kind, color, stale, heading, wind) {
    return kind === 'boat' || !PICTO[kind] ? boatIcon(color, stale, heading, wind) : badgeIcon(kind, color, stale, heading);
  }
  const labelOffset = (kind) => [kind === 'boat' ? 26 : 16, 0];

  function upsertBoat(t) {
    // Nur Boote des gewaehlten Events (js/eventpick.js); ohne Events alle
    if (!EventPick.trackerVisible(t.id)) { if (boats.has(t.id)) removeBoat(t.id); return; }
    const latest = t.latest;
    let entry = boats.get(t.id);

    if (!entry) {
      entry = { marker: null, line: null, data: t, trail: [], full: null, fullInfo: null };
      boats.set(t.id, entry);
    }
    entry.data = t;

    if (!latest) {
      renderList();
      return;
    }

    const latlng = [latest.lat, latest.lon];

    if (!entry.marker) {
      entry.hdg = headingFrom(t.trail || entry.trail, (t.trail || entry.trail).length - 1, latest) ?? entry.hdg;
      const kind = trackerIconKind(t.id);
      entry.marker = L.marker(latlng, { icon: markerIcon(kind, t.color, t.stale, entry.hdg, windDeg()) })
        .bindTooltip(t.name, { permanent: true, direction: 'right', offset: labelOffset(kind), className: 'boat-label' })
        .on('click', () => toggleFollow(t.id));
      entry.line = L.polyline([], { color: vis(t.color), weight: 4, opacity: 0.9, className: 'boat-trail' });
      if (!raceMode) { entry.marker.addTo(map); entry.line.addTo(map); }
    } else {
      entry.marker.setLatLng(latlng);
      { const tr = Array.isArray(t.trail) ? t.trail : entry.trail; entry.hdg = headingFrom(tr, tr.length - 1, latest) ?? entry.hdg; }
      entry.marker.setIcon(markerIcon(trackerIconKind(t.id), t.color, t.stale, entry.hdg, windDeg()));
      entry.marker.setTooltipContent(t.name);
    }

    // Spur: komplette (ausgeduennte) Spur beim Laden, danach haengt der Browser jede neue Position selbst an.
    if (Array.isArray(t.trail)) {
      entry.trail = t.trail.slice();
    } else {
      const last = entry.trail[entry.trail.length - 1];
      // GPS-Rauschen im Stillstand nicht in die Spur zeichnen (Tempo ~0, Position springt wenige Meter)
      const still = last && Number.isFinite(latest.speed) && latest.speed < 0.5 && Number.isFinite(last.speed) && last.speed < 0.5
        && Math.hypot((latest.lon - last.lon) * 111320 * Math.cos((last.lat * Math.PI) / 180), (latest.lat - last.lat) * 110574) < 30;
      const poor = Number.isFinite(latest.accuracy) && latest.accuracy > 50;   // schlechte Genauigkeit: nicht in die Spur zeichnen (Marker bleibt)
      if ((!last || latest.ts > last.ts) && !still && !poor) entry.trail.push(latest);
      if (entry.trail.length > MAX_CLIENT_TRAIL) entry.trail.splice(0, entry.trail.length - MAX_CLIENT_TRAIL);
    }
    if (fullTrack) {
      if (!entry.full) loadFullTrack(entry);
      else {
        const lastF = entry.full[entry.full.length - 1];
        if (!lastF || latest.ts > lastF.ts) entry.full.push(latest);
        if (entry.full.length > MAX_FULL_TRAIL) entry.full.splice(0, entry.full.length - MAX_FULL_TRAIL);
      }
    }
    redrawLine(entry);
    if (!raceMode && followId === t.id) { followPan(true); if (ghostOn) ghostUpdate(); }

    if (!hasFitOnce && !raceMode) {
      hasFitOnce = true;
      map.setView(latlng, 14);
    }

    renderList();
  }

  // ---- Ganze Spur aus der Historie (zum Testen, 17.11.2026) ----
  const fullTrackEl = document.getElementById('full-track');
  if (fullTrackEl) fullTrackEl.checked = fullTrack;
  const trackRangeEl = document.getElementById('track-range');
  const trackInfoEl = document.getElementById('track-info');

  // Nur die Darstellung wird geglaettet; Zeitnahme und Daten bleiben unveraendert.
  const smoothEl = document.getElementById('smooth-track');
  let smoothOn = true;
  try { smoothOn = localStorage.getItem('smoothTrack') !== '0'; } catch (e) { /* ohne Speicher: Standard an */ }
  if (smoothEl) smoothEl.checked = smoothOn;

  /**
   * Spur fuer die Anzeige glaetten: (1) Punkte, die weniger als MIN_STEP_M vom letzten behaltenen liegen, entfallen (GPS-Zittern im Stand,
   * Kreisel beim Warten); (2) Eckenschneiden nach Chaikin (2 Durchgaenge) rundet die Zickzacks. Anfangs- und Endpunkt bleiben exakt.
   */
  const MIN_STEP_M = 3;
  function smoothTrack(pts) {
    if (pts.length < 3) return pts.map((p) => [p.lat, p.lon]);
    const k = Math.cos((pts[0].lat * Math.PI) / 180);
    const dist = (a, b) => Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * k);
    const kept = [pts[0]];
    for (let i = 1; i < pts.length - 1; i += 1) if (dist(kept[kept.length - 1], pts[i]) >= MIN_STEP_M) kept.push(pts[i]);
    kept.push(pts[pts.length - 1]);
    let line = kept.map((p) => [p.lat, p.lon]);
    for (let it = 0; it < 2 && line.length > 2; it += 1) {
      const out = [line[0]];
      for (let i = 0; i < line.length - 1; i += 1) {
        const [a, b] = [line[i], line[i + 1]];
        out.push([0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]], [0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1]]);
      }
      out.push(line[line.length - 1]);
      line = out;
    }
    return line;
  }

  function redrawLine(entry) {
    if (!entry.line) return;
    const pts = fullTrack && entry.full ? entry.full : entry.trail;
    entry.line.setLatLngs(smoothOn ? smoothTrack(pts) : pts.map((p) => [p.lat, p.lon]));
  }
  if (smoothEl) smoothEl.addEventListener('change', () => {
    smoothOn = smoothEl.checked;
    try { localStorage.setItem('smoothTrack', smoothOn ? '1' : '0'); } catch (e) { /* egal */ }
    for (const entry of boats.values()) redrawLine(entry);
  });

  function fmtClock(ts) {
    return new Date(ts).toLocaleString('de-CH', { hour12: false, day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  }

  function renderTrackInfo() {
    if (!trackInfoEl) return;
    if (!fullTrack) { trackInfoEl.textContent = ''; return; }
    const lines = [];
    const none = [];   // Boote ohne jede Position: keine Spur zu laden (vorher stand dort fuer immer "laedt ...")
    for (const entry of boats.values()) {
      const i = entry.fullInfo;
      if (!i && !entry.data.latest) { none.push(entry.data.name); continue; }
      if (!i) { lines.push(`${entry.data.name}: laedt ...`); continue; }
      lines.push(i.total ? `${entry.data.name}: ${i.total} Punkte, ${fmtClock(i.from)} bis ${fmtClock(i.to)}${i.shown < i.total ? ` (angezeigt ${i.shown})` : ''}` : `${entry.data.name}: keine Daten`);
    }
    if (none.length) lines.push(`Noch keine Positionen: ${none.join(', ')}`);
    trackInfoEl.innerHTML = lines.map((l) => l.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]))).join('<br>');
  }

  async function loadFullTrack(entry) {
    entry.fullInfo = null;
    try {
      const res = await fetch(`/api/trackers/${encodeURIComponent(entry.data.id)}/track?mode=${trackRangeEl.value}&hours=24&max=3000`);
      if (res.status === 401) { location.replace('/login.html?next=/index.html'); return; }
      const data = await res.json();
      if (!fullTrack) return;   // zwischenzeitlich wieder ausgeschaltet
      entry.full = data.points || [];
      entry.fullInfo = { total: data.total, shown: data.shown, from: data.from, to: data.to };
      redrawLine(entry);
    } catch (err) {
      console.error('Ganze Spur nicht geladen', err);
      entry.full = null;
    }
    renderTrackInfo();
  }

  async function applyFullTrackMode() {
    fullTrack = !!(fullTrackEl && fullTrackEl.checked);
    try { localStorage.setItem('fullTrack', fullTrack ? '1' : '0'); } catch (e) { /* egal */ }
    for (const entry of boats.values()) entry.full = null;
    if (!fullTrack) { for (const entry of boats.values()) redrawLine(entry); renderTrackInfo(); return; }
    renderTrackInfo();
    await Promise.all([...boats.values()].map(loadFullTrack));
  }
  if (fullTrackEl) fullTrackEl.addEventListener('change', applyFullTrackMode);
  if (trackRangeEl) trackRangeEl.addEventListener('change', () => { if (fullTrack) applyFullTrackMode(); });

  function removeBoat(id) {
    if (!raceMode && followId === id) setFollow(null);
    const entry = boats.get(id);
    if (entry) {
      if (entry.marker) map.removeLayer(entry.marker);
      if (entry.line) map.removeLayer(entry.line);
      boats.delete(id);
    }
    renderList();
  }

  function gpsStateText(st) {
    if (!st || st.gpsState == null) return '';
    const names = ['GPS-Modul stumm', 'keine Satelliten', 'Suche', 'Fix da, GPS-Zeit wird noch abgeglichen'];
    return ` (${names[st.gpsState] || '?'}${st.sats ? `, ${st.sats} Sat.` : ''})`;
  }

  function renderList() {
    if (raceMode) { renderRaceList(); return; }
    renderFollowSelect();
    const items = [...boats.values()].sort((a, b) => a.data.name.localeCompare(b.data.name));
    if (items.length === 0) {
      boatListEl.innerHTML = '<p class="empty-state">Noch keine Tracker aktiv.</p>';
      return;
    }
    const total = items.length;
    const onlineCount = items.filter(({ data: t }) => t.online).length;
    const withFix = items.filter(({ data: t }) => t.online && !t.noFix && !t.stale).length;
    const summary = `<div class="hint" style="margin-bottom:0.5rem"><b>${onlineCount} von ${total}</b> Trackern online · ${withFix} mit GPS-Fix</div>`;
    const sumEl = document.getElementById('sidebar-summary');
    // Eingeklappt (Handy) zeigt die Leiste das gewaehlte Event, damit man sieht, wessen Boote man sieht
    if (sumEl) sumEl.textContent = `${EventPick.currentName() ? `${EventPick.currentName()} · ` : ''}${onlineCount} von ${total} online`;
    boatListEl.innerHTML = summary + items.map(({ data: t }) => `
      <div class="boat-card ${t.stale ? 'stale' : ''}" data-id="${t.id}">
        <div class="boat-dot" style="background:${vis(t.color)}"></div>
        <div class="boat-info">
          <div class="boat-name">${escapeHtml(t.name)}</div>
          <div class="boat-meta">
            ${t.noFix ? `online, kein GPS-Fix${gpsStateText(t.status)}${t.status && t.status.battery != null ? ` · Akku ${Math.round(t.status.battery * 100)}%` : ''}${t.latest ? ` · letzte Position ${fmtAge(t.latest.ts)}` : ''}`
              : t.latest ? `${fmtAge(t.latest.ts)} · ${fmtSpeed(t.latest.speed, trackerIconKind(t.id))}${t.online ? '' : ' · offline'}` : (t.online ? 'online, noch keine Position' : 'offline')}
          </div>
        </div>
      </div>
    `).join('');
    markFollowedCard();

    boatListEl.querySelectorAll('.boat-card').forEach((el) => {
      el.addEventListener('click', () => {
        const entry = boats.get(el.dataset.id);
        if (entry && entry.marker) toggleFollow(el.dataset.id);
      });
    });
  }

  /** Bootsname mit Segelnummer, ohne sie doppelt zu zeigen (selbst angemeldete Tracker heissen schon "SUI 7 Anna"). */
  function boatLabel(b) { const n = String(b.name || ''), sn = String(b.sailNo || ''); return !sn || n.startsWith(sn) ? n || sn : `${sn} ${n}`.trim(); }

  // ---- Karte folgt einem Boot (17.12.2026): Auswahl oben links, Klick auf Boot/Karte/Rangliste; Verschieben von Hand beendet das Folgen ----
  const followCtl = L.control({ position: 'topleft' });
  followCtl.onAdd = () => {
    const d = L.DomUtil.create('div', 'leaflet-bar follow-ctl');
    d.innerHTML = '<label title="Karte bleibt auf dem gewählten Boot und fährt mit. Karte von Hand verschieben beendet das Folgen.">'
      + '<span class="follow-ico" aria-hidden="true">&#8982;</span><select id="follow-select" aria-label="Karte folgt Boot"><option value="">Boot folgen …</option></select></label>'
      + '<button type="button" class="follow-stop" title="Folgen beenden" aria-label="Folgen beenden">&times;</button>'
      + '<button type="button" class="follow-ghost" aria-pressed="false" title="Geist: Sobald das verfolgte Boot über die Linie fährt, fährt die schnellste Runde (im Cup die Bestzeit) halbdurchsichtig mit.">&#128123; Geist</button>';
    L.DomEvent.disableClickPropagation(d);
    L.DomEvent.disableScrollPropagation(d);
    return d;
  };
  followCtl.addTo(map);
  const followBox = followCtl.getContainer();
  const followSel = followBox.querySelector('select');
  followSel.addEventListener('change', () => setFollow(followSel.value || null));
  followBox.querySelector('.follow-stop').addEventListener('click', () => setFollow(null));
  map.on('dragstart', () => { if (followId) setFollow(null); });

  /** Boote, denen man folgen kann: live alle mit Position, in der Wiedergabe alle Boote der Wettfahrt. */
  function followCandidates() {
    if (raceMode) return raceMode.items.map((it) => ({ id: it.b.trackerId, name: boatLabel(it.b) }));
    return [...boats.values()].filter((e) => e.marker).map((e) => ({ id: e.data.id, name: e.data.name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  function renderFollowSelect() {
    const list = followCandidates();
    const html = `<option value="">${followId ? 'nicht folgen' : 'Boot folgen …'}</option>${list.map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.name)}</option>`).join('')}`;
    if (followSel.dataset.html !== html) { followSel.innerHTML = html; followSel.dataset.html = html; }   // offene Auswahl nicht unnoetig neu aufbauen
    followSel.value = followId || '';
    followBox.classList.toggle('on', !!followId);
  }
  function markFollowedCard() {
    boatListEl.querySelectorAll('.boat-card').forEach((el) => el.classList.toggle('following', el.dataset.id === followId));
  }
  /** Aktuelle Position des gefolgten Boots (live: Marker, Wiedergabe: Position zur Zeit der Zeitleiste). */
  function followPos() {
    if (!followId) return null;
    if (raceMode) {
      const it = raceMode.items.find((x) => x.b.trackerId === followId);
      const p = it && posAt(it.pts, raceMode.t);
      return p ? L.latLng(p.lat, p.lon) : null;
    }
    const e = boats.get(followId);
    return e && e.marker ? e.marker.getLatLng() : null;
  }
  function followPan(animate) {
    const p = followPos();
    if (p) map.panTo(p, { animate, duration: 0.5 });
  }
  function setFollow(id) {
    followId = id || null;
    // Zoomen mit Rad/zwei Fingern bleibt auf dem Boot zentriert (Leaflet liest die Option beim Zoomen)
    map.options.scrollWheelZoom = followId ? 'center' : true;
    map.options.touchZoom = followId ? 'center' : true;
    renderFollowSelect();
    markFollowedCard();
    ghostReset();
    if (lastLive && selectedRankId) renderRankBox();
    const p = followPos();
    if (p) map.setView(p, Math.max(map.getZoom(), 15));
  }
  function toggleFollow(id) { setFollow(followId === id ? null : id); }

  // ---- Geist (17.12.2026): schnellste Runde bzw. Cup-Bestzeit faehrt ab dem Linien-Durchgang des verfolgten Boots halbdurchsichtig mit ----
  // Server: /api/trackers/:id/ghost (laufende Runde des Boots = trigger, schnellste Runde = ghost mit Spur). Live gilt die Zeit der letzten
  // Position des Boots (Geist und Boot zur selben Zeit, unabhaengig von der Uhr des Handys), in der Wiedergabe die Zeit der Zeitleiste.
  let ghostOn = false;
  try { ghostOn = localStorage.getItem('ghostOn') === '1'; } catch (e) { /* Standard aus */ }
  const ghostBtn = followBox.querySelector('.follow-ghost');
  // Anzeige unten auf der Karte (oben rechts liegt die Rangliste, oben links ist auf dem Handy kein Platz fuer eine Zeile Text)
  const ghostInfoEl = document.createElement('div');
  ghostInfoEl.id = 'ghost-info';
  ghostInfoEl.hidden = true;
  document.getElementById('map').appendChild(ghostInfoEl);
  const ghostLayer = L.layerGroup().addTo(map);
  let ghost = { ctx: '', info: null, path: null, key: null, busy: false, fetchedAt: 0, marker: null, trail: null, hdg: null };

  /** Rahmen fuer die Abfrage: Tracker, Parameter und die Zeit, zu der Boot und Geist verglichen werden (null = noch keine Position). */
  function ghostCtx() {
    if (!followId) return null;
    if (raceMode) {
      const it = raceMode.items.find((x) => x.b.trackerId === followId);
      if (!it) return null;
      const cupM = /^cup:([^:]+):/.exec(String(raceMode.id));
      if (cupM) {
        // Cup-Vergleich: alle Fahrten auf denselben Start gelegt; echte Zeit = eigener Start + Zeit seit dem gemeinsamen Start
        const real = it.b.realStartTs != null ? it.b.realStartTs + (raceMode.t - it.b.startTs) : null;
        const p = posAt(it.pts, raceMode.t);
        return real == null ? null : { tracker: followId.replace(/-\d+$/, ''), q: `cup=${encodeURIComponent(cupM[1])}`, t: real, pos: p, key: `cup|${raceMode.id}|${followId}` };
      }
      return { tracker: followId, q: `race=${encodeURIComponent(raceMode.id)}`, t: raceMode.t, pos: posAt(it.pts, raceMode.t), key: `race|${raceMode.id}|${followId}` };
    }
    const e = boats.get(followId);
    const last = e && e.data && e.data.latest;
    return last ? { tracker: followId, q: '', t: last.ts, pos: last, key: `live|${followId}`, live: true } : null;
  }

  function ghostClear() {
    ghostLayer.clearLayers();
    ghost.marker = null;
    ghost.trail = null;
  }
  function ghostReset() {
    ghostClear();
    ghost = { ctx: '', info: null, path: null, key: null, busy: false, fetchedAt: 0, marker: null, trail: null, hdg: null };
    ghostUpdate();
  }

  /** Passt die letzte Antwort noch zur Zeit t? (Wiedergabe: innerhalb der Runde, fuer die sie gilt) */
  function ghostFresh(c) {
    const i = ghost.info;
    if (!i) return false;
    if (c.live) return Date.now() - ghost.fetchedAt < 8000;
    const tr = i.trigger;
    if (tr && c.t >= tr.startTs && (tr.untilTs != null ? c.t < tr.untilTs : Math.abs(c.t - i.at) < 5000)) return true;
    return !tr && Math.abs(c.t - i.at) < 2000;
  }

  async function ghostFetch(c) {
    if (ghost.busy || Date.now() - ghost.fetchedAt < 1000) return;
    ghost.busy = true;
    const mine = ghost;
    try {
      const qs = [c.q, c.live ? '' : `at=${Math.round(c.t)}`, mine.key ? `have=${encodeURIComponent(mine.key)}` : ''].filter(Boolean).join('&');
      const res = await fetch(`/api/trackers/${encodeURIComponent(c.tracker)}/ghost${qs ? `?${qs}` : ''}`);
      if (ghost !== mine) return;                                  // inzwischen anderes Boot oder andere Wettfahrt
      const data = res.ok ? await res.json() : { reason: `Geist nicht verfügbar (HTTP ${res.status})`, trigger: null, ghost: null, at: c.t };
      mine.fetchedAt = Date.now();
      if (data.ghost) {
        if (data.ghost.path) { mine.path = data.ghost.path; mine.key = data.ghost.key; ghostClear(); }
        else if (data.ghost.key !== mine.key) { mine.path = null; mine.key = null; }
      }
      mine.info = data;
    } catch (err) {
      mine.fetchedAt = Date.now();
    } finally {
      mine.busy = false;
    }
    if (ghost === mine) ghostRender(ghostCtx());
  }

  /** Bei jeder neuen Position (live) bzw. jeder Zeit der Zeitleiste: Geist nachfuehren, wenn noetig neu abfragen. */
  function ghostUpdate() {
    ghostBtn.classList.toggle('on', ghostOn);
    ghostBtn.setAttribute('aria-pressed', String(ghostOn));
    ghostBtn.hidden = !followId;
    const c = ghostOn ? ghostCtx() : null;
    if (!c) { ghostClear(); ghostInfoEl.hidden = true; ghostInfoEl.textContent = ''; return; }
    if (ghost.ctx !== c.key) { ghostClear(); ghost = { ctx: c.key, info: null, path: null, key: null, busy: false, fetchedAt: 0, marker: null, trail: null, hdg: null }; }
    if (!ghostFresh(c)) ghostFetch(c);
    ghostRender(c);
  }

  function ghostRender(c) {
    if (!c || !ghostOn) return;
    const i = ghost.info;
    ghostInfoEl.hidden = false;
    ghostInfoEl.classList.toggle('with-tl', !!raceMode);
    if (!i) { ghostInfoEl.textContent = 'Geist: lädt …'; return; }
    const g = i.ghost;
    if (!i.trigger || !g || !ghost.path || g.key !== ghost.key) {
      ghostClear();
      ghostInfoEl.textContent = `Geist: ${i.reason || 'wartet'}`;
      return;
    }
    const elapsed = c.t - i.trigger.startTs;
    const p = GhostCalc.posAt(ghost.path, elapsed);
    if (!p) { ghostClear(); return; }
    const kind = raceMode ? raceIconKind() : trackerIconKind(followId);
    const h = GhostCalc.headingAt(ghost.path, elapsed);
    const who = g.self ? 'du selbst' : boatLabel(g);
    const what = i.kind === 'cup' ? `Bestzeit${g.nr ? ` (Fahrt ${g.nr})` : ''}` : `schnellste Runde${g.lap ? ` (R${g.lap})` : ''}`;
    if (!ghost.marker) {
      ghost.trail = L.polyline([], { color: '#5f6b75', weight: 3, opacity: 0.55, dashArray: '6 6', interactive: false }).addTo(ghostLayer);
      ghost.marker = L.marker([p.lat, p.lon], { icon: markerIcon(kind, '#78909c', false, h, windDeg()), opacity: 0.55, interactive: false, zIndexOffset: -500, keyboard: false })
        .bindTooltip(`👻 ${escapeHtml(g.sailNo || g.name || 'Geist')}`, { permanent: true, direction: 'right', offset: labelOffset(kind), className: 'boat-label ghost-label' })
        .addTo(ghostLayer);
      ghost.hdg = h;
    } else {
      ghost.marker.setLatLng([p.lat, p.lon]);
      if (h != null && (ghost.hdg == null || Math.abs(((h - ghost.hdg + 540) % 360) - 180) >= 4)) { ghost.hdg = h; ghost.marker.setIcon(markerIcon(kind, '#78909c', false, h, windDeg())); }
    }
    const upto = ghost.path.slice(0, p.idx + 1).map((q) => [q.lat, q.lon]);
    upto.push([p.lat, p.lon]);
    ghost.trail.setLatLngs(upto);
    const gap = GhostCalc.gapSec(ghost.path, c.pos, elapsed);
    const lapTxt = i.kind === 'cup' ? '' : ` · Runde ${i.trigger.lap}`;
    const gapTxt = GhostCalc.gapText(gap);
    const state = p.done
      ? `Geist im Ziel${gapTxt ? ` · ${gapTxt}` : ` seit ${GhostCalc.fmt(elapsed / 1000 - g.sec)}`}`
      : gapTxt || `${GhostCalc.fmt(elapsed / 1000)} seit der Linie`;
    ghostInfoEl.textContent = `👻 ${what}: ${who} ${GhostCalc.fmt(g.sec)}${lapTxt} · ${state}`;
    ghostInfoEl.classList.toggle('ahead', gap != null && gap < -0.5 && !p.done);
    ghostInfoEl.classList.toggle('behind', (gap != null && gap > 0.5) || (p.done && elapsed / 1000 > g.sec));
  }

  ghostBtn.addEventListener('click', () => {
    ghostOn = !ghostOn;
    try { localStorage.setItem('ghostOn', ghostOn ? '1' : '0'); } catch (e) { /* egal */ }
    ghostReset();
  });
  // Live: alle 8 s nachfragen (neue Runde, neue Bestzeit), auch wenn das Boot gerade keine Position schickt
  setInterval(() => { if (ghostOn && followId && !raceMode) ghostUpdate(); }, 8000);

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  // Kleine Statusmeldung des Servers: nur Online/Offline je Boot
  function applyStatus(staleMap, onlineMap) {
    for (const [id, online] of Object.entries(onlineMap || {})) {
      const e = boats.get(id);
      if (e) e.data.online = online;
    }
    for (const [id, stale] of Object.entries(staleMap || {})) {
      const entry = boats.get(id);
      if (!entry || entry.data.stale === stale) continue;
      entry.data.stale = stale;
      if (entry.marker && entry.data.latest) entry.marker.setIcon(markerIcon(trackerIconKind(id), entry.data.color, stale, entry.hdg, windDeg()));
    }
    renderList();
  }

  function applySnapshot(trackers) {
    const ids = new Set(trackers.map((t) => t.id));
    for (const id of [...boats.keys()]) {
      if (!ids.has(id)) removeBoat(id);
    }
    trackers.forEach(upsertBoat);
  }

  // ---- Wettfahrtkurs auf der Karte (Start-/Ziellinie, Bojen, Tore des aktiven Kurses) ----
  const courseEl = document.getElementById('show-course');
  const courseLayer = L.layerGroup().addTo(map);
  let showCourse = true;
  let courseBounds = [];
  const zoomBtn = document.getElementById('zoom-course');
  if (zoomBtn) zoomBtn.addEventListener('click', async () => {
    if (!courseBounds.length) await drawCourse();
    if (courseBounds.length) map.fitBounds(courseBounds, { maxZoom: 16, padding: [30, 30] });
    else zoomBtn.textContent = 'Kein Kurs aufgeschaltet';
  });
  try { showCourse = localStorage.getItem('showCourse') !== '0'; } catch (e) { /* Standard: an */ }
  if (courseEl) courseEl.checked = showCourse;
  const escHtml = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const SIDE_TXT = { port: ' (Backbord)', starboard: ' (Steuerbord)' };
  async function drawCourse() {
    courseLayer.clearLayers();
    if (!showCourse) return;
    let reg;
    try {
      const res = await fetch('/api/regatta');
      if (res.status === 401) return;
      reg = await res.json();
      regData = reg;
    } catch (err) { return; }
    courseBounds = [];
    // Wettfahrt gewaehlt: der Kurs-Stand dieser Wettfahrt. Sonst die Kurse des gewaehlten Events: ein Kurs des Events und je Startgruppe ein eigener
    // (Events ohne eigenen Kurs zeigen den frueher global aufgeschalteten).
    const statusEl = document.getElementById('course-status');
    const setStatus = (t) => { if (statusEl) statusEl.textContent = t; };
    let lives;
    if (raceMode) lives = [{ live: { name: raceMode.view.race.name, line: raceMode.view.course.line, finishLine: raceMode.view.course.finishLine, marks: raceMode.view.course.marks, laps: raceMode.view.race.laps, lapMode: raceMode.view.race.lapMode }, group: null, cup: !!raceMode.view.race.cup }];
    else {
      EventPick.setReg(reg);
      if (EventPick.hasEvents()) lives = ((reg.eventCourses || {})[EventPick.current()] || []).map((x) => ({ live: x.course, group: x.groupName, cup: !!x.cup }));
      else lives = reg.liveCourse ? [{ live: reg.liveCourse, group: null }] : [];
    }
    if (!lives.length) { setStatus('Kein Kurs aufgeschaltet (die Wettfahrtleitung schaltet ihn auf).'); return; }
    const ll = (q) => [q.lat, q.lon];
    const COLORS = ['#ffffff', '#ffd54f', '#80deea', '#ce93d8', '#a5d6a7', '#ffab91', '#90caf9', '#f48fb1'];
    const status = [];
    const allPts = [];
    lives.forEach(({ live, group, cup }, idx) => {
      const marks = live.marks || [];
      const line = live.line;
      const f = live.finishLine;
      const tag = group ? `${group}: ` : '';
      if (!(line && line.a) && !marks.length) { status.push(`${tag}Kurs "${live.name}" hat noch keine Linie und keine Bojen.`); return; }
      status.push(`${raceMode ? 'Wettfahrt' : tag + 'Aufgeschaltet'}: ${live.name} (${line ? 'Linie' : 'ohne Linie'}, ${marks.length} Boje(n)/Tor(e))`);
      if (line && line.a && line.b) {
        L.polyline([ll(line.a), ll(line.b)], { color: '#e6194b', weight: 4 }).bindTooltip(`${group ? `${group}: ` : ''}Start${f && !cup ? '' : ' / Ziel'}`, { permanent: true, direction: 'top', className: 'tip-mini' }).addTo(courseLayer);
      }
      if (f && f.a && f.b) L.polyline([ll(f.a), ll(f.b)], { color: '#3cb44b', weight: 4 }).bindTooltip(cup ? `${group ? `${group}: ` : ''}Start / Ziel` : 'Ziel', { permanent: true, direction: 'bottom', className: 'tip-mini' }).addTo(courseLayer);
      marks.forEach((m, i) => {
        if (m.a && m.b) {
          L.polyline([ll(m.a), ll(m.b)], { color: '#f58231', weight: 4 }).addTo(courseLayer);
          RouteLine.markMarker(ll(m.a), { text: `T${i + 1}`, kind: 'gate', name: `${tag}Tor ${i + 1}`, labels: RouteLine.labelsOn() }).addTo(courseLayer);
          L.circleMarker(ll(m.b), { radius: 6, color: '#f58231', fillOpacity: 0.8 }).addTo(courseLayer);
        } else {
          RouteLine.markMarker(ll(m), { text: String(i + 1), kind: 'mark', rounding: m.rounding, name: escHtml(`${tag}Boje ${i + 1}${SIDE_TXT[m.rounding] || ''}`), labels: RouteLine.labelsOn() }).addTo(courseLayer);
        }
      });
      if (window.RouteLine) RouteLine.draw(courseLayer, { line, finishLine: f, marks, laps: live.laps, lapMode: live.lapMode, color: COLORS[idx % COLORS.length] });
      allPts.push(line && line.a, line && line.b, f && f.a, f && f.b, ...marks.flatMap((m) => (m.a ? [m.a, m.b] : [m])));
    });
    setStatus(status.join(' · '));
    // Punkte der Kurse merken (fuer den Knopf "Zum Kurs zoomen"); beim ersten Laden auf den Kurs zoomen, falls noch kein Boot die Karte bestimmt hat
    courseBounds = allPts.filter(Boolean).map(ll);
    if (!drawCourse.fitted && !boats.size && courseBounds.length) {
      drawCourse.fitted = true;
      map.fitBounds(courseBounds, { maxZoom: 16, padding: [30, 30] });
    }
  }
  const labelsEl = document.getElementById('show-labels');
  if (labelsEl) {
    labelsEl.checked = RouteLine.labelsOn();
    labelsEl.addEventListener('change', () => { RouteLine.setLabels(labelsEl.checked); drawCourse(); });
  }
  if (courseEl) courseEl.addEventListener('change', () => {
    showCourse = courseEl.checked;
    try { localStorage.setItem('showCourse', showCourse ? '1' : '0'); } catch (e) { /* egal */ }
    drawCourse();
  });
  drawCourse();
  setInterval(drawCourse, 30000);

  // ---- Ranglisten-Overlay auf der Karte: die ersten 5 Boote nach berechneter Zeit (Yardstick) der laufenden bzw. letzten Wettfahrt ----
  const rankToggleEl = document.getElementById('show-rank');
  let showRank = true;
  let rankCollapsed = false;
  try { showRank = localStorage.getItem('showRank') !== '0'; rankCollapsed = localStorage.getItem('rankCollapsed') === '1'; } catch (e) { /* Standard: an */ }
  if (rankToggleEl) rankToggleEl.checked = showRank;
  const rankBox = document.createElement('div');
  rankBox.id = 'rank-overlay';
  rankBox.style.display = 'none';
  const mapEl = document.getElementById('map');
  if (mapEl) mapEl.appendChild(rankBox);
  rankBox.addEventListener('click', (ev) => {                         // Klick auf die Ueberschrift klappt die Liste ein/aus
    if (!ev.target.closest('.rank-head') || ev.target.closest('select')) return;
    rankCollapsed = !rankCollapsed;
    try { localStorage.setItem('rankCollapsed', rankCollapsed ? '1' : '0'); } catch (e) { /* egal */ }
    rankBox.classList.toggle('collapsed', rankCollapsed);
  });
  ['mousedown', 'dblclick', 'wheel', 'touchstart'].forEach((n) => rankBox.addEventListener(n, (ev) => ev.stopPropagation()));
  const fmtRankTime = (s) => {
    if (s == null || !Number.isFinite(s)) return '–';
    const t = Math.round(s);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const fmtRankGap = (s) => {
    const t = Math.round(Math.abs(s));
    return `+${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  let lastLive = null;          // zuletzt geladene Live-Rangliste (fuer Neuzeichnen beim Klick)
  let selectedRankId = null;    // Boot, dessen Details gezeigt werden
  const fmtDist = (m) => (m == null ? '–' : m >= 1000 ? `${(m / 1000).toFixed(2).replace('.', ',')} km` : `${Math.round(m)} m`);
  const fmtKn = (v, kind) => (v == null ? '–' : kmh(kind) ? `${(v * 1.852).toFixed(1).replace('.', ',')} km/h` : `${v.toFixed(1).replace('.', ',')} kn`);
  const rankIconKind = (trackerId) => (raceMode ? raceIconKind() : trackerIconKind(trackerId));
  const fmtGapSec = (s) => `${Math.floor(Math.abs(s) / 60)}:${String(Math.round(Math.abs(s)) % 60).padStart(2, '0')}`;

  // ---- Datenqualitaet je Boot (server/quality.js) in den Boots-Details ----
  // Die Live-Rangliste rechnet sie nicht (alle 5 s, zu teuer). Quelle: im Ergebnis-Ersatz direkt am Eintrag, in der Wettfahrt-Ansicht
  // aus dem Best-of (/stats liefert quality je Boot mit), sonst beim Klick auf ein Boot einmal /results laden und 30 s merken.
  let qualityCache = { raceId: null, at: 0, map: {}, loading: false };
  const Q_TXT = { ok: 'gut', warn: 'gelb – bitte prüfen', bad: 'rot – bitte prüfen' };
  function qualityFor(e) {
    if (e.quality) return e.quality;
    if (raceMode && raceStatsData && raceStatsData.quality) return raceStatsData.quality[e.trackerId] || null;
    const raceId = lastLive && lastLive.race ? lastLive.race.id : null;
    return raceId && qualityCache.raceId === raceId ? qualityCache.map[e.trackerId] || null : null;
  }
  async function loadQuality() {
    const raceId = !raceMode && lastLive && lastLive.race ? lastLive.race.id : null;
    if (!raceId || qualityCache.loading || (qualityCache.raceId === raceId && Date.now() - qualityCache.at < 30000)) return;
    qualityCache.loading = true;
    try {
      const res = await fetch(`/api/races/${encodeURIComponent(raceId)}/results`);
      if (!res.ok) return;
      const data = await res.json();
      qualityCache = { raceId, at: Date.now(), map: Object.fromEntries((data.entries || []).filter((x) => x.quality).map((x) => [x.trackerId, x.quality])), loading: false };
      renderRankBox();
    } catch (err) { /* ohne Qualitaetsangabe weiter */ } finally { qualityCache.loading = false; }
  }

  /** Detailblock zu einem Boot: Tempo, Kurs, VMG, naechste Boje, Boot davor/dahinter. */
  function rankDetailHtml(e) {
    const rows = [];
    const row = (k, v) => rows.push(`<div class="rank-kv"><span>${k}</span><b>${v}</b></div>`);
    const name = escHtml([e.sailNo, e.name].filter(Boolean).join(' '));
    if (e.status === 'FIN') {
      row('Gesegelt', fmtRankTime(e.elapsedSec));
      row('Berechnet (Yardstick)', fmtRankTime(e.correctedSec));
    } else {
      row('Geschwindigkeit', fmtKn(e.speedKn, rankIconKind(e.trackerId)));
      row('Kurs', e.headingDeg != null ? `${e.headingDeg}°` : '–');
      if (e.nextMark) {
        row(`Naechste: ${escHtml(e.nextMark.label)}`, `${fmtDist(e.nextMark.distM)} · Peilung ${e.nextMark.bearingDeg}°`);
        row('VMG zur Marke', e.vmgKn != null ? `${fmtKn(e.vmgKn, rankIconKind(e.trackerId))}${e.vmgKn < 0 ? ' (faehrt weg)' : ''}` : '–');
      }
      row('Fortschritt', `${Math.round(e.progressPct || 0)} % · Runde ${e.lapNow}`);
      if (e.elapsedSec != null) row('Zeit seit Start', fmtRankTime(e.elapsedSec));
      row('Vor mir (Kurs)', e.ahead ? `${escHtml(e.ahead.name)} · ${fmtDist(e.ahead.courseM)} (Luftlinie ${fmtDist(e.ahead.directM)})` : 'niemand – ich fuehre');
      row('Hinter mir (Kurs)', e.behind ? `${escHtml(e.behind.name)} · ${fmtDist(e.behind.courseM)} (Luftlinie ${fmtDist(e.behind.directM)})` : 'niemand');
    }
    if (e.rankAhead) row('Wertung: Vordermann', `${escHtml(e.rankAhead.name)} · ${fmtGapSec(e.rankAhead.gapSec)} vorn`);
    if (e.rankBehind) row('Wertung: Hintermann', `${escHtml(e.rankBehind.name)} · ${fmtGapSec(e.rankBehind.gapSec)} zurueck`);
    if (e.lastFixAgeSec != null && e.lastFixAgeSec > 15) row('Letzte Position', `vor ${Math.round(e.lastFixAgeSec)} s`);
    const q = qualityFor(e);
    if (q) {
      row('Datenqualität', `<span class="q-dot q-${q.level}"></span>${Q_TXT[q.level] || q.level}`);
      if (q.reasons && q.reasons.length) rows.push(`<div class="hint" style="text-align:right">${q.reasons.map(escHtml).join('<br>')}</div>`);
    }
    return `<div class="rank-detail"><div class="rank-dhead"><b>${name}</b> <span class="hint">${escHtml(e.className || '')} · Platz ${e.rank ?? '–'}</span><button type="button" class="rank-close" aria-label="Details schliessen">&times;</button></div>${rows.join('')}<button type="button" class="rank-follow secondary" data-id="${escHtml(e.trackerId)}">${followId === e.trackerId ? 'Karte nicht mehr mitführen' : 'Karte mitführen (folgen)'}</button></div>`;
  }

  function renderRankBox() {
    const live = lastLive;
    if (!live) return;
    const rows = (live.entries || []).filter((e) => e.rank != null).slice(0, 5);
    const state = !live.race || live.race.startTs == null ? 'wartet auf Start' : live.race.official ? 'offiziell' : live.race.running ? 'laeuft' : 'beendet';
    const sel = rows.find((e) => e.trackerId === selectedRankId);
    // Wertungssystem der Wettfahrt nennen (z. B. "Yardstick DSV, Faktor 100"); ohne Angabe (alter Server) wie bisher nur "Yardstick"
    const hc = live.race && live.race.handicap;
    const hcTxt = hc ? `${escHtml(hc.label)}${hc.provisional ? ' ⚠' : ''}` : 'Yardstick';
    rankBox.innerHTML = `<div class="rank-head"><b>${raceMode ? '' : escHtml(live.race ? live.race.name : '')}</b>${racePickerHtml()} <span class="hint" title="${escHtml((hc && hc.note) || '')}">${state} · ${hcTxt}</span><span class="rank-arrow">${rankCollapsed ? '&#9662;' : '&#9652;'}</span></div>`
      + `<div class="rank-body">${rows.length ? rows.map((e) => `<div class="rank-row${e.trackerId === selectedRankId ? ' sel' : ''}" data-id="${escHtml(e.trackerId)}" title="Klick: Details"><span class="rank-n">${e.rank}</span><span class="rank-boat">${escHtml([e.sailNo, e.name].filter(Boolean).join(' '))}<span class="hint"> ${escHtml(e.className || '')}</span></span><span class="rank-t">${e.status === 'FIN' ? fmtRankTime(e.correctedSec) : (e.gapCorrectedSec ? fmtRankGap(e.gapCorrectedSec) : 'vorn')}${e.status === 'FIN' ? '' : `<span class="hint"> ${Math.round(e.progressPct || 0)}%</span>`}</span></div>`).join('') : '<div class="hint">Noch keine Wertung.</div>'}${sel ? rankDetailHtml(sel) : (raceMode && raceMode.view.race.cup ? '<div class="hint" style="margin-top:0.2rem">gesegelte Zeit der Fahrten; alle starten zur gleichen Zeit, ▶ unten spielt sie gemeinsam ab.</div>' : '<div class="hint" style="margin-top:0.2rem">berechnete Zeit (Yardstick); unterwegs: Rueckstand auf den Ersten. Boot anklicken fuer Details.</div>')}${bestOfHtml()}</div>`;
    rankBox.classList.toggle('collapsed', rankCollapsed);
    rankBox.style.display = 'block';
  }
  rankBox.addEventListener('click', (ev) => {
    if (ev.target.closest('.rank-close')) { selectedRankId = null; renderRankBox(); return; }
    const fb = ev.target.closest('.rank-follow');
    if (fb) { toggleFollow(fb.dataset.id); return; }
    const row = ev.target.closest('.rank-row');
    if (row) { selectedRankId = selectedRankId === row.dataset.id ? null : row.dataset.id; renderRankBox(); if (selectedRankId) loadQuality(); }
  });
  rankBox.addEventListener('change', (ev) => {
    if (ev.target.classList.contains('rank-race')) selectRace(ev.target.value || null);
  });

  async function refreshRanking() {
    if (!showRank && !raceMode) { rankBox.style.display = 'none'; return; }
    try {
      const res = await fetch('/api/regatta');
      if (res.status === 401) return;
      const reg = await res.json();
      applyReg(reg);
      syncRacePickers();
      if (raceMode) return;                      // Wettfahrt gewaehlt: Rangliste kommt von der Zeitleiste
      const now = Date.now();
      const started = racesList.filter((r) => r.startTs != null);
      const running = started.filter((r) => !r.official && now < r.startTs + (r.cutoffMinutes || 180) * 60000);
      const race = (running.length ? running : started).sort((a, b) => b.startTs - a.startTs)[0] || racesList.filter((r) => r.auto && !r.official)[0];
      if (!race) { rankBox.style.display = 'none'; return; }
      lastLive = await (await fetch(`/api/races/${race.id}/live`)).json();
      renderRankBox();
    } catch (err) { /* keine Daten: Overlay bleibt wie es ist */ }
  }
  if (rankToggleEl) rankToggleEl.addEventListener('change', () => {
    showRank = rankToggleEl.checked;
    try { localStorage.setItem('showRank', showRank ? '1' : '0'); } catch (e) { /* egal */ }
    refreshRanking();
  });
  refreshRanking();
  setInterval(refreshRanking, 10000);

  // ---- Wettfahrt-Ansicht: Auswahl, Spuren je Wettfahrt, Zeitleiste zum Abspielen, Best-of ----
  const raceSelectEl = document.getElementById('race-select');
  const raceState = (r) => {
    const now = Date.now();
    if (r.startTs == null) return 'wartet';
    if (r.official) return 'offiziell';
    return now < r.startTs + (r.cutoffMinutes || 180) * 60000 ? 'laeuft' : 'beendet';
  };
  /** Wettfahrten fuer die Auswahl: laufende zuerst, danach nach Start absteigend. */
  function raceOptions() {
    const order = { laeuft: 0, wartet: 1, beendet: 2, offiziell: 2 };
    return racesList.slice().sort((a, b) => (order[raceState(a)] - order[raceState(b)]) || ((b.startTs || 0) - (a.startTs || 0)));
  }
  /** Abgespielte Cup-Fahrten stehen als eigene Auswahl in der Liste (sonst springt die Auswahl auf Live). */
  const cupOption = () => (raceMode && raceMode.view.race.cup ? `<option value="${escHtml(raceMode.id)}" selected>${escHtml(raceMode.view.race.name)}</option>` : '');
  function racePickerHtml() {
    const cur = raceMode ? raceMode.id : '';
    return `<select class="rank-race" title="Wettfahrt waehlen">${'<option value="">Live (aktuell)</option>'}${cupOption()}${raceOptions().map((r) => `<option value="${escHtml(r.id)}"${r.id === cur ? ' selected' : ''}>${escHtml(r.name)} (${raceState(r)})</option>`).join('')}</select>`;
  }
  function syncRacePickers() {
    if (!raceSelectEl) return;
    const cur = raceMode ? raceMode.id : '';
    raceSelectEl.innerHTML = `<option value="">Live (aktuell)</option>${cupOption()}${raceOptions().map((r) => `<option value="${escHtml(r.id)}">${escHtml(r.name)} (${raceState(r)})</option>`).join('')}`;
    raceSelectEl.value = cur;
  }
  if (raceSelectEl) raceSelectEl.addEventListener('change', () => selectRace(raceSelectEl.value || null));

  // Zeitleiste (unten auf der Karte)
  const tl = document.createElement('div');
  tl.id = 'timeline';
  tl.style.display = 'none';
  tl.innerHTML = '<button type="button" id="tl-play" title="Abspielen / Pause">&#9654;</button>'
    + '<input type="range" id="tl-range" min="0" max="1000" value="1000" step="1" />'
    + '<span id="tl-label" class="tl-label"></span>'
    + '<select id="tl-speed" title="Geschwindigkeit"><option value="5">5×</option><option value="20" selected>20×</option><option value="60">60×</option><option value="200">200×</option></select>'
    + '<button type="button" id="tl-end" title="Zum Ende / Live">Ende</button>';
  if (mapEl) mapEl.appendChild(tl);
  ['mousedown', 'dblclick', 'wheel', 'touchstart', 'click'].forEach((n) => tl.addEventListener(n, (ev) => ev.stopPropagation()));
  const tlPlay = tl.querySelector('#tl-play');
  const tlRange = tl.querySelector('#tl-range');
  const tlLabel = tl.querySelector('#tl-label');
  const tlSpeed = tl.querySelector('#tl-speed');
  const tlEnd = tl.querySelector('#tl-end');
  const fmtTod = (ts) => new Date(ts).toLocaleTimeString('de-CH', { hour12: false });

  /** Position eines Boots zur Zeit t (linear interpoliert); null vor dem ersten Punkt. */
  function posAt(pts, t) {
    if (!pts.length || t < pts[0].ts) return null;
    let lo = 0;
    let hi = pts.length - 1;
    if (t >= pts[hi].ts) return { lat: pts[hi].lat, lon: pts[hi].lon, idx: hi };
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].ts <= t) lo = mid; else hi = mid; }
    const a = pts[lo];
    const b = pts[hi];
    const u = b.ts > a.ts ? (t - a.ts) / (b.ts - a.ts) : 0;
    return { lat: a.lat + u * (b.lat - a.lat), lon: a.lon + u * (b.lon - a.lon), idx: lo };
  }
  const distM = (a, b) => Math.hypot((b.lat - a.lat) * 111320, (b.lon - a.lon) * 111320 * Math.cos((a.lat * Math.PI) / 180));
  function speedAtKn(pts, t) {
    const p = posAt(pts, t);
    const q = posAt(pts, t - 10000);
    if (!p || !q) return null;
    const dt = 10;
    return (distM(q, p) / dt) * 1.9438445;
  }

  function setTime(t) {
    if (!raceMode) return;
    raceMode.t = Math.max(raceMode.tMin, Math.min(raceMode.tMax, t));
    const T = raceMode.t;
    for (const it of raceMode.items) {
      const p = posAt(it.pts, T);
      if (!p) { if (it.marker && raceMode.layer.hasLayer(it.marker)) raceMode.layer.removeLayer(it.marker); it.trail.setLatLngs([]); continue; }
      if (!raceMode.layer.hasLayer(it.marker)) it.marker.addTo(raceMode.layer);
      it.marker.setLatLng([p.lat, p.lon]);
      { const h = headingFrom(it.pts, p.idx, it.pts[p.idx]); if (h != null && (it.hdg == null || Math.abs(((h - it.hdg + 540) % 360) - 180) >= 4)) { it.hdg = h; it.marker.setIcon(markerIcon(raceIconKind(), it.b.color, false, h, windDeg())); } }
      const prefix = it.pts.slice(0, p.idx + 1);
      prefix.push({ lat: p.lat, lon: p.lon });
      it.trail.setLatLngs(smoothOn ? smoothTrack(prefix) : prefix.map((q) => [q.lat, q.lon]));
    }
    tlRange.value = String(Math.round(((T - raceMode.tMin) / Math.max(1, raceMode.tMax - raceMode.tMin)) * 1000));
    const startTs = raceMode.view.race.startTs;
    const rel = startTs != null ? Math.round((T - startTs) / 1000) : null;
    tlLabel.textContent = `${raceMode.view.race.aligned ? 'seit Start' : fmtTod(T)}${rel != null ? ` · ${rel < 0 ? '−' : '+'}${Math.floor(Math.abs(rel) / 60)}:${String(Math.abs(rel) % 60).padStart(2, '0')}` : ''}`;
    const nowMs = performance.now();
    if (!raceMode.listAt || nowMs - raceMode.listAt > 500) { raceMode.listAt = nowMs; renderRaceList(); }
    if (followId) { followPan(!raceMode.playing); if (ghostOn) ghostUpdate(); }
    scheduleRankAt();
  }

  let rankAtTimer = null;
  function scheduleRankAt() {
    if (rankAtTimer) return;
    rankAtTimer = setTimeout(async () => {
      rankAtTimer = null;
      if (!raceMode || raceMode.view.race.cup) return;
      const mode = raceMode;
      try {
        const atEnd = mode.t >= mode.tMax - 500 && mode.view.race.running;
        const res = await fetch(`/api/races/${mode.id}/live${atEnd ? '' : `?at=${Math.round(mode.t)}`}`);
        if (!res.ok || raceMode !== mode) return;
        let live = await res.json();
        if (!(live.entries || []).some((e) => e.rank != null)) {
          // Kein Kurs/keine Live-Wertung: Endergebnis der Wettfahrt zeigen
          const r2 = await fetch(`/api/races/${mode.id}/results`);
          if (r2.ok) { const results = await r2.json(); live = { race: { name: results.race.name, startTs: results.race.startTs, official: results.race.official, running: false, handicap: results.race.handicap }, entries: results.entries }; }
        }
        if (raceMode !== mode) return;
        lastLive = live;
        renderRankBox();
      } catch (err) { /* Rangliste bleibt wie sie ist */ }
    }, 1200);
  }

  function stopPlay() {
    if (!raceMode) return;
    raceMode.playing = false;
    if (raceMode.timer) { clearInterval(raceMode.timer); raceMode.timer = null; }
    tlPlay.innerHTML = '&#9654;';
  }
  function startPlay() {
    if (!raceMode) return;
    if (raceMode.t >= raceMode.tMax - 500) setTime(raceMode.tMin);
    raceMode.playing = true;
    tlPlay.innerHTML = '&#10074;&#10074;';
    let last = performance.now();
    raceMode.timer = setInterval(() => {
      const now = performance.now();
      const dtMs = now - last;
      last = now;
      setTime(raceMode.t + dtMs * Number(tlSpeed.value));
      if (raceMode.t >= raceMode.tMax) stopPlay();
    }, 100);
  }
  tlPlay.addEventListener('click', () => { if (!raceMode) return; if (raceMode.playing) stopPlay(); else startPlay(); });
  tlRange.addEventListener('input', () => {
    if (!raceMode) return;
    stopPlay();
    setTime(raceMode.tMin + (Number(tlRange.value) / 1000) * (raceMode.tMax - raceMode.tMin));
  });
  tlEnd.addEventListener('click', () => { if (!raceMode) return; stopPlay(); setTime(raceMode.tMax); });

  function clearRaceLayers() {
    if (!raceMode) return;
    stopPlay();
    map.removeLayer(raceMode.layer);
    if (raceMode.refreshTimer) clearInterval(raceMode.refreshTimer);
  }

  /** Spuren einer Wettfahrt zeichnen und Zeitleiste aufsetzen (view = Antwort von /api/races/:id/view). */
  function buildRaceLayers(view, keepTime) {
    const prev = raceMode;
    const layer = L.layerGroup().addTo(map);
    const kind = raceIconKind();
    const items = view.boats.map((b) => {
      const full = L.polyline(smoothOn ? smoothTrack(b.points) : b.points.map((q) => [q.lat, q.lon]), { color: vis(b.color), weight: 3, opacity: 0.4, className: 'boat-trail' }).addTo(layer);
      const trail = L.polyline([], { color: vis(b.color), weight: 5, opacity: 0.95, className: 'boat-trail' }).addTo(layer);
      const marker = L.marker([b.points[0].lat, b.points[0].lon], { icon: markerIcon(kind, b.color, false) })
        .bindTooltip(escHtml(boatLabel(b)), { permanent: true, direction: 'right', offset: labelOffset(kind), className: 'boat-label' });
      marker.on('click', () => toggleFollow(b.trackerId));
      return { b, pts: b.points, full, trail, marker };
    });
    const all = view.boats.flatMap((b) => b.points.map((p) => p.ts));
    const tMin = all.length ? Math.min(...all) : (view.window ? view.window.from : Date.now());
    const tMax = all.length ? Math.max(...all) : tMin;
    return { prev, layer, items, tMin, tMax };
  }

  async function enterRace(view, firstTime) {
    if (raceMode) clearRaceLayers();
    for (const entry of boats.values()) {            // Live-Marker und -Spuren ausblenden
      if (entry.marker) map.removeLayer(entry.marker);
      if (entry.line) map.removeLayer(entry.line);
    }
    const built = buildRaceLayers(view);
    raceMode = { id: view.race.id, view, layer: built.layer, items: built.items, tMin: built.tMin, tMax: built.tMax, t: built.tMax, playing: false, timer: null, refreshTimer: null };
    tl.style.display = 'flex';
    if (trackControlsEl) trackControlsEl.classList.add('in-race');
    syncRacePickers();
    drawCourse();
    if (!view.boats.length) { tlLabel.textContent = view.window ? 'keine Spuren in dieser Wettfahrt' : 'noch nicht gestartet'; }
    const pts = view.boats.flatMap((b) => b.points.map((p) => [p.lat, p.lon]));
    if (followId && !raceMode.items.some((it) => it.b.trackerId === followId)) setFollow(null);   // gefolgtes Boot faehrt hier nicht mit
    if (pts.length && !followId) map.fitBounds(pts, { maxZoom: 17, padding: [40, 40] });
    setTime(raceMode.tMax);
    loadRaceStats();
    // Laufende Wettfahrt: Spuren regelmaessig nachladen; steht die Zeitleiste am Ende, laeuft sie mit
    if (view.race.running) {
      raceMode.refreshTimer = setInterval(refreshRaceView, 10000);
    }
  }

  async function refreshRaceView() {
    if (!raceMode) return;
    const mode = raceMode;
    try {
      const res = await fetch(`/api/races/${mode.id}/view`);
      if (!res.ok || raceMode !== mode) return;
      const view = await res.json();
      const follow = mode.t >= mode.tMax - 500;
      const t = mode.t;
      const wasPlaying = mode.playing;
      const timerOld = mode.refreshTimer;
      stopPlay();
      map.removeLayer(mode.layer);
      const built = buildRaceLayers(view);
      Object.assign(mode, { view, layer: built.layer, items: built.items, tMin: built.tMin, tMax: built.tMax });
      mode.refreshTimer = timerOld;
      setTime(follow ? mode.tMax : t);
      if (wasPlaying && !follow) startPlay();
      if (!view.race.running && mode.refreshTimer) { clearInterval(mode.refreshTimer); mode.refreshTimer = null; }
    } catch (err) { /* naechster Versuch in 10 s */ }
  }

  function leaveRace() {
    if (!raceMode) return;
    clearRaceLayers();
    raceMode = null;
    raceStatsData = null;
    tl.style.display = 'none';
    if (trackControlsEl) trackControlsEl.classList.remove('in-race');
    for (const entry of boats.values()) {            // Live-Anzeige wieder einblenden
      if (entry.marker) entry.marker.addTo(map);
      if (entry.line) entry.line.addTo(map);
      redrawLine(entry);
    }
    const sumEl = document.getElementById('sidebar-summary');
    if (sumEl) sumEl.textContent = 'Boote';
    syncRacePickers();
    drawCourse();
    if (followId) { const e = boats.get(followId); if (e && e.marker) followPan(false); else setFollow(null); }
    ghostReset();
    renderList();
    lastLive = null;
    refreshRanking();
  }

  async function selectRace(id) {
    if (!id) { leaveRace(); return; }
    if (raceMode && raceMode.id === id) return;
    try {
      // Cup-Fahrten: "cup:<cupId>:<fahrt>,<fahrt>" (aus Ergebnisse -> Alle Fahrten)
      const cupM = /^cup:([^:]+):(.+)$/.exec(id);
      const res = await fetch(cupM ? `/api/cups/${encodeURIComponent(cupM[1])}/view?runs=${encodeURIComponent(cupM[2])}` : `/api/races/${encodeURIComponent(id)}/view`);
      if (res.status === 401) { location.replace(`/login.html?next=${encodeURIComponent(location.pathname + location.search)}`); return; }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      selectedRankId = null;
      const view = await res.json();
      await enterRace(view);
      if (view.race.cup) showCupRank(view);
    } catch (err) {
      console.error('Wettfahrt nicht geladen', err);
      syncRacePickers();
    }
  }

  /** Cup-Fahrten im Vergleich: Rangliste-Kasten nach gesegelter Zeit (ungueltige ohne Rang). */
  function showCupRank(view) {
    const done = view.boats.filter((b) => b.elapsedSec != null && b.state !== 'ungueltig').sort((a, b) => a.elapsedSec - b.elapsedSec);
    lastLive = {
      race: { name: view.race.name, startTs: view.race.startTs, official: view.race.official, running: false, handicap: { label: 'gesegelte Zeit' } },
      entries: done.map((b, i) => ({ rank: i + 1, trackerId: b.trackerId, sailNo: b.sailNo, name: b.name, className: b.className, status: 'FIN', correctedSec: b.elapsedSec }))
    };
    renderRankBox();
  }

  /** Boote der gewaehlten Wettfahrt in der Seitenleiste: Klasse und Tempo zur Zeit der Zeitleiste. */
  function renderRaceList() {
    if (!raceMode) return;
    const v = raceMode.view;
    const sumEl = document.getElementById('sidebar-summary');
    if (sumEl) sumEl.textContent = `${v.race.name} · ${v.boats.length} Boote`;
    const head = `<div class="hint" style="margin-bottom:0.5rem"><b>${escHtml(v.race.name)}</b> · ${v.boats.length} Boote${v.window ? '' : ' · noch nicht gestartet'}</div>`;
    boatListEl.innerHTML = head + raceMode.items.map((it) => {
      const sp = speedAtKn(it.pts, raceMode.t);
      const p = posAt(it.pts, raceMode.t);
      return `<div class="boat-card" data-id="${escHtml(it.b.trackerId)}"><div class="boat-dot" style="background:${vis(it.b.color)}"></div><div class="boat-info"><div class="boat-name">${escHtml([it.b.sailNo, it.b.name].filter(Boolean).join(' '))}</div><div class="boat-meta">${escHtml(it.b.className || '')}${p ? ` · ${fmtKn(sp, raceIconKind())}` : ' · noch nicht gestartet'}</div></div></div>`;
    }).join('') || '<p class="empty-state">Keine Boote mit Spuren in dieser Wettfahrt.</p>';
    markFollowedCard();
    renderFollowSelect();
    boatListEl.querySelectorAll('.boat-card').forEach((el) => {
      el.addEventListener('click', () => {
        const it = raceMode && raceMode.items.find((x) => x.b.trackerId === el.dataset.id);
        const p = it && posAt(it.pts, raceMode.t);
        if (p || it) toggleFollow(el.dataset.id);
      });
    });
  }

  // Best-of der gewaehlten Wettfahrt (Server: /api/races/:id/stats), nur Boote im Ziel
  async function loadRaceStats() {
    if (!raceMode || raceMode.view.race.cup) return;
    const mode = raceMode;
    try {
      const res = await fetch(`/api/races/${mode.id}/stats`);
      if (!res.ok || raceMode !== mode) return;
      raceStatsData = await res.json();
      renderRankBox();
    } catch (err) { /* kein Best-of */ }
  }
  function awardValue(a) {
    if (a.unit === 's') return fmtRankTime(a.value);
    if (a.unit === 'kn') return fmtKn(a.value, raceIconKind());
    if (a.unit === 'm') return fmtDist(a.value);
    return String(a.value);
  }
  function bestOfHtml() {
    if (!raceMode || !raceStatsData || !(raceStatsData.awards || []).length) return '';
    return `<details class="rank-bestof"><summary>Best-of dieser Wettfahrt</summary>${raceStatsData.awards.map((a) => `<div class="rank-kv"><span>${escHtml(a.title)}</span><b>${escHtml(a.boat)} · ${escHtml(awardValue(a))}</b></div>`).join('')}</details>`;
  }
  const trackControlsEl = document.getElementById('track-controls');

  async function loadInitial() {
    try {
      const res = await fetch('/api/trackers');
      if (res.status === 401) { location.replace('/login.html?next=/index.html'); return; }
      const data = await res.json();
      applySnapshot(data.trackers || []);
    } catch (err) {
      console.error('Konnte Tracker nicht laden', err);
    }
  }

  let opened = false;
  function connectWs() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'snapshot') applySnapshot(msg.trackers);
      else if (msg.type === 'status') applyStatus(msg.stale, msg.online);
      else if (msg.type === 'position' || msg.type === 'tracker-created' || msg.type === 'tracker-updated') {
        upsertBoat(msg.tracker);
      } else if (msg.type === 'tracker-deleted') {
        removeBoat(msg.id);
      }
    };
    ws.onclose = () => setTimeout(connectWs, 2000);
    // Verbindung abgelehnt (Anmeldung abgelaufen)? Dann zur Anmeldung.
    ws.onopen = () => { opened = true; };
    ws.onerror = () => {
      if (!opened) {
        // Nie verbunden: pruefen, ob die Anmeldung fehlt
        fetch('/api/session').then((r) => r.json()).then((st) => {
          if (st.enabled && !st.role) location.replace('/login.html?next=/index.html');
        }).catch(() => {});
      }
      ws.close();
    };
  }

  // Handy: Bootliste ein-/ausklappen (die Karte soll den Bildschirm fuellen); nach der Groessenaenderung die Karte neu vermessen
  const sidebarEl = document.getElementById('sidebar');
  const toggleEl = document.getElementById('sidebar-toggle');
  if (sidebarEl && toggleEl) {
    toggleEl.addEventListener('click', () => {
      const collapsed = sidebarEl.classList.toggle('collapsed');
      toggleEl.setAttribute('aria-expanded', String(!collapsed));
      document.getElementById('sidebar-arrow').innerHTML = collapsed ? '&#9650;' : '&#9660;';
      setTimeout(() => map.invalidateSize(), 250);
    });
    window.addEventListener('resize', () => map.invalidateSize());
  }

  // Altersanzeige der Boote periodisch auffrischen, ohne auf neue Daten zu warten.
  setInterval(renderList, 5000);

  // ---- Event-Auswahl: Karte, Bootliste, Wettfahrten und Rangliste zeigen nur das gewaehlte Event ----
  const eventSelectEl = document.getElementById('event-select');
  /** Regatta-Daten uebernehmen; hat sich das Event oder die Zuordnung der Boote geaendert, die Boote neu laden. */
  function applyReg(reg) {
    regData = reg;
    const changed = EventPick.setReg(reg);
    racesList = (reg.races || []).filter(EventPick.raceVisible);
    if (eventSelectEl) EventPick.mount(eventSelectEl, onEventChange, document.getElementById('event-wrap'));
    if (changed && started) loadInitial();
  }
  function onEventChange() {
    if (raceMode) leaveRace();
    lastLive = null;
    loadInitial();
    refreshRanking();
    drawCourse.fitted = false;
    drawCourse();   // Kurse des neu gewaehlten Events
  }
  let started = false;
  (async () => {
    try {
      const res = await fetch('/api/regatta');
      if (res.ok) applyReg(await res.json());
    } catch (err) { /* ohne Regatta-Daten: alle Boote */ }
    started = true;
    loadInitial();
    connectWs();
    // Aufruf aus den Ergebnissen: index.html?cupRuns=<cupId>:<fahrt>,<fahrt> spielt diese Cup-Fahrten ab
    const cupRuns = new URLSearchParams(location.search).get('cupRuns');
    if (cupRuns && /^[^:]+:.+$/.test(cupRuns)) selectRace(`cup:${cupRuns}`);
  })();
})();
