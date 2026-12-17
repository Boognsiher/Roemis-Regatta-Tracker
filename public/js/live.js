(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmtDur = (s) => {
    if (s == null) return '–';
    const t = Math.round(Math.abs(s));
    const h = Math.floor(t / 3600);
    return `${h}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const fmtGap = (s) => {
    if (s == null) return '–';
    if (s < 1) return 'f&uuml;hrt';
    const t = Math.round(s);
    return `+${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };

  let races = [];
  let cups = [];
  let cupData = null;
  const RACE_HEAD = $('table').tHead.innerHTML;
  const CUP_HEAD = '<tr><th class="rk">Rang</th><th class="bt">Boot</th><th class="col-cls">Klasse</th><th>Beste Zeit</th><th>Berechnet</th><th>Fahrten</th><th>Jetzt</th></tr>';
  const fmtClockCH = (ts) => new Date(ts).toLocaleTimeString('de-CH', { timeZone: 'Europe/Zurich', hour12: false, hour: '2-digit', minute: '2-digit' });
  const fmtDayCH = (ts) => new Date(ts).toLocaleDateString('de-CH', { timeZone: 'Europe/Zurich', day: '2-digit', month: '2-digit', year: 'numeric' });
  const cupRunning = (c) => { const d = new Date().toISOString().slice(0, 10); return !c.official && c.fromDate <= d && d <= c.toDate; };
  // Bootsbezeichnung ohne doppelte Segelnummer (selbst angemeldete Tracker heissen schon "SUI 7 Anna")
  const boatLabel = (e) => { const n = String(e.name || ''), s = String(e.sailNo || ''); return !s ? n : n.startsWith(s) ? n : `${s} ${n}`.trim(); };
  // Klasse unter dem Bootsnamen: nur auf dem Handy sichtbar, dort ist die Spalte Klasse ausgeblendet (style.css .col-cls / .cls-sub)
  const clsSub = (e, missing = '') => `<div class="hint cls-sub">${esc(e.className)} (${e.yardstick != null ? e.yardstick : `<span class="warn-text">Zahl fehlt${missing}</span>`})</div>`;
  let currentId = null;
  let events = [];
  // Tempo in km/h, wenn das Event Auto, Velo oder zu Fuss als Kartensymbol hat (sonst Knoten)
  const raceKmh = () => { const r = races.find((x) => x.id === currentId); const ev = r && events.find((e) => e.id === r.eventId); return !!(ev && ev.icon && ev.icon !== 'boat'); };
  let ranking = null;

  async function getJson(url) {
    const res = await fetch(url);
    if (res.status === 401) { location.replace('/login.html?next=/live.html'); throw new Error('Anmeldung erforderlich'); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  }

  function pickDefault() {
    const wanted = new URLSearchParams(location.search).get('race');
    if (wanted && (races.some((r) => r.id === wanted) || cups.some((c) => `cup:${c.id}` === wanted))) return wanted;
    const now = Date.now();
    const running = races.filter((r) => !r.official && now < r.startTs + r.cutoffMinutes * 60000);
    if (running.length) return running.sort((a, b) => b.startTs - a.startTs)[0].id;
    // Cup-Event: laufender Cup vor alten Wettfahrten
    const cup = cups.find(cupRunning) || (!races.length && cups[0]);
    if (cup) return `cup:${cup.id}`;
    return races.slice().sort((a, b) => b.startTs - a.startTs)[0]?.id || null;
  }

  /** Cup: Rangliste nach Bestzeit (Yardstick), dazu wer gerade unterwegs ist. */
  function renderCup() {
    const d = cupData;
    if (!d) return;
    $('table').tHead.innerHTML = CUP_HEAD;
    const c = d.cup || {};
    $('clock').textContent = '';
    $('state').textContent = c.official ? 'offiziell' : (c.running ? 'Cup läuft' : 'Cup beendet');
    $('notice').textContent = `Cup ${c.fromDate || ''} bis ${c.toDate || ''} · beste Fahrt je Boot zählt${c.handicap ? ` · ${c.handicap.label}` : ''} · alle Fahrten unter «Ergebnisse»`;
    const DIR = { vorwaerts: 'vorwärts', rueckwaerts: 'rückwärts' };
    const rows = d.entries.map((e) => {
      const open = e.open ? `<b>unterwegs</b> seit ${fmtClockCH(e.open.startTs)}<div class="hint">${e.open.marksDone} von ${e.open.of} Bojen${e.open.direction ? ` · ${DIR[e.open.direction] || ''}` : ''}</div>` : '';
      return `<tr>
        <td class="num rk"><b>${e.rank ?? (e.status !== 'OK' && e.status !== 'NORUN' ? esc(e.status) : '–')}</b></td>
        <td class="bt"><span class="boat-dot" style="display:inline-block;width:10px;height:10px;background:${esc(e.color || '#888')};margin-right:6px"></span>${esc(boatLabel(e))}<div class="hint">${esc(e.helm)}</div>${clsSub(e)}</td>
        <td class="col-cls">${esc(e.className)} (${e.yardstick != null ? e.yardstick : '<span class="warn-text">Zahl fehlt</span>'})</td>
        <td class="num">${fmtDur(e.elapsedSec)}${e.bestStartTs ? `<div class="hint">${e.bestNr ? `Fahrt ${e.bestNr} · ` : ''}${esc(fmtDayCH(e.bestStartTs))}</div>` : ''}</td>
        <td class="num"><b>${fmtDur(e.correctedSec)}</b></td>
        <td class="num">${e.attemptCount ?? e.runCount}${e.validCount != null && e.validCount !== e.attemptCount ? `<div class="hint">${e.validCount} gültig</div>` : ''}</td>
        <td>${open}</td></tr>`;
    });
    $('rows').innerHTML = rows.join('') || '<tr><td colspan="7" class="hint">Keine angemeldeten Boote.</td></tr>';
  }

  function render() {
    const r = ranking;
    if (!r) return;
    $('notice').innerHTML = '';
    const hc = r.race && r.race.handicap;
    const hcTxt = hc ? ` · ${hc.label}${hc.provisional && hc.note ? ` (${hc.note})` : ''}` : '';
    if (r.needsCourse) {
      $('notice').innerHTML = '<b>F&uuml;r diese Wettfahrt ist kein Kurs (Bojen) gespeichert</b> - die Live-Rangliste braucht den Kurs. Die Wettfahrtleitung kann ihn unter &laquo;Wettfahrtleitung &rarr; Kurs&raquo; zeichnen.';
    } else if (r.marks.length) {
      const exact = r.marks.every((m) => m.exact);
      const found = r.marks.filter((m) => !m.approx).length;
      const lenTxt = ` - Rundenlänge ca. ${Math.round(r.lapLenM)} m, ${r.race.laps} Runden`;
      $('notice').textContent = exact
        ? `Bojen: exakte Positionen der Wettfahrtleitung (${r.marks.length})${lenTxt}`
        : `Bojen: ${found} von ${r.marks.length} aus den Aufzeichnungen erkannt${found < r.marks.length ? ' (sonst gezeichnete Position)' : ''}${lenTxt}`;
    }
    if (hcTxt) $('notice').append(document.createTextNode(`${$('notice').textContent ? '' : 'Wertung'}${hcTxt}`));
    const kmh = raceKmh();
    const rows = r.entries.map((e) => {
      const lap = e.status === 'FIN' ? 'Ziel' : `Runde ${e.lapNow || Math.min(e.lapsDone + 1, r.race.laps)}/${r.race.laps}${e.lapUncertain ? ' ⚠' : ''}`;
      const time = e.status === 'FIN' ? `<b>${fmtDur(e.correctedSec)}</b>` : (e.projectedCorrectedSec != null ? `&asymp; ${fmtDur(e.projectedCorrectedSec)}` : '–');
      const status = e.status === 'PRESTART' ? 'Vorstart' : e.status === 'NODATA' ? 'keine Daten' : '';
      const old = e.lastFixAgeSec != null && e.lastFixAgeSec > 30 && e.status !== 'FIN' ? `<div class="warn-text">Daten ${Math.round(e.lastFixAgeSec)} s alt</div>` : '';
      return `<tr>
        <td class="num rk"><b>${e.rank ?? '–'}</b></td>
        <td class="bt"><span class="boat-dot" style="display:inline-block;width:10px;height:10px;background:${esc(e.color || '#888')};margin-right:6px"></span>${esc(boatLabel(e))}
          <div class="hint">${esc(e.helm)} ${status ? `· ${status}` : ''}</div>${clsSub(e, ' - keine Wertung')}${old}</td>
        <td class="col-cls">${esc(e.className)} (${e.yardstick != null ? e.yardstick : '<span class="warn-text">Zahl fehlt - keine Wertung</span>'})</td>
        <td class="prog"><div class="bar"><div style="width:${Math.round(e.progressPct)}%"></div></div>
          <div class="hint">${lap} · ${Math.round(e.progressPct)} %</div></td>
        <td class="num">${time}</td>
        <td class="num">${e.gapCorrectedSec == null ? '–' : fmtGap(e.gapCorrectedSec)}</td>
        <td class="num">${e.gapM == null ? '–' : (e.gapM < 1 ? 'vorne' : `${Math.round(e.gapM)} m`)}</td>
        <td class="num">${e.speedKn == null ? '–' : kmh ? `${(e.speedKn * 1.852).toFixed(1)} km/h` : `${e.speedKn.toFixed(1)} kn`}</td></tr>`;
    });
    $('rows').innerHTML = rows.join('') || '<tr><td colspan="8" class="hint">Keine registrierten Boote.</td></tr>';
    tick();
  }

  function tick() {
    if (currentId && currentId.startsWith('cup:')) return;
    const r = ranking && ranking.race;
    if (!r) return;
    const d = (Date.now() - r.startTs) / 1000;
    $('clock').textContent = d < 0 ? `Start in ${fmtDur(-d)}` : fmtDur(d);
    $('state').textContent = r.official ? 'offiziell abgeschlossen' : (r.running ? 'läuft' : 'beendet (Zielschluss)');
  }

  async function loadRanking() {
    if (!currentId) return;
    if (currentId.startsWith('cup:')) {
      try { cupData = await getJson(`/api/cups/${encodeURIComponent(currentId.slice(4))}/results`); renderCup(); } catch (e) { $('notice').textContent = e.message; }
      return;
    }
    $('table').tHead.innerHTML = RACE_HEAD;
    try { ranking = await getJson(`/api/races/${currentId}/live`); render(); } catch (e) { $('notice').textContent = e.message; }
  }

  function connectWs() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.type === 'ranking' && msg.raceId === currentId) { ranking = msg.ranking; render(); }
    };
    ws.onclose = () => setTimeout(connectWs, 3000);
    ws.onerror = () => ws.close();
  }

  let wsStarted = false;
  async function init() {
    const reg = await getJson('/api/regatta');
    EventPick.setReg(reg);
    EventPick.mount($('event-select'), () => { ranking = null; init().catch(() => {}); }, $('event-wrap'));
    events = reg.events || [];
    races = reg.races.filter((r) => r.startTs != null && EventPick.raceVisible(r));
    cups = (reg.cups || []).filter((c) => EventPick.raceVisible(c));
    $('race-select').innerHTML = cups.map((c) => `<option value="cup:${esc(c.id)}">Cup ${esc(c.name)}</option>`).join('')
      + races.slice().sort((a, b) => b.startTs - a.startTs)
        .map((r) => `<option value="${r.id}">${esc(r.name)} (${new Date(r.startTs).toLocaleString('de-CH', { hour12: false })})</option>`).join('');
    currentId = pickDefault();
    if (!currentId) { ranking = null; $('table').tHead.innerHTML = RACE_HEAD; $('rows').innerHTML = '<tr><td colspan="8" class="hint">Noch keine gestartete Wettfahrt.</td></tr>'; return; }
    $('race-select').value = currentId;
    await loadRanking();
    if (!wsStarted) { wsStarted = true; connectWs(); }
  }

  $('race-select').addEventListener('change', (e) => { currentId = e.target.value; ranking = null; cupData = null; $('notice').textContent = ''; loadRanking(); });
  setInterval(tick, 1000);
  setInterval(loadRanking, 10000); // Reserve, falls die Live-Verbindung ausfaellt
  init().catch((e) => { $('rows').innerHTML = `<tr><td colspan="8" class="hint">${esc(e.message)}</td></tr>`; });
})();
