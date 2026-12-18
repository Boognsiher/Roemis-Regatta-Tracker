(() => {
  'use strict';
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (s) => {
    if (s == null) return '–';
    const t = Math.round(s);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  // Datenqualitaet als kleine Ampel; die Gruende stehen im Tooltip (oeffentliche Seite: knapp halten, Details hat die Wettfahrtleitung)
  const Q_LABEL = { ok: 'gut', warn: 'gelb - bitte prüfen', bad: 'rot - bitte prüfen' };
  const qDot = (q) => (q ? `<span class="q-dot q-${q.level}" title="${esc(`Datenqualität ${Q_LABEL[q.level]}${q.reasons.length ? `\n${q.reasons.join('\n')}` : ''}`)}" aria-label="Datenqualität ${Q_LABEL[q.level]}"></span>` : '');

  // Bootsbezeichnung ohne doppelte Segelnummer (selbst angemeldete Tracker heissen schon "SUI 7 Anna")
  const boatLabel = (e) => { const n = String(e.name || ''), s = String(e.sailNo || ''); return !s ? n : n.startsWith(s) ? n : `${s} ${n}`.trim(); };
  // Klasse: eigene Spalte (PC) bzw. unter dem Bootsnamen (Handy, dort ist die Spalte ausgeblendet: style.css .col-cls / .cls-sub)
  const clsTxt = (e) => `${esc(e.className)} (${e.yardstick != null ? e.yardstick : 'Zahl fehlt'})`;
  const clsSub = (e) => `<div class="hint cls-sub">${clsTxt(e)}</div>`;

  // Cup: zum Vergleich angekreuzte Fahrten je Cup (bleibt beim Neuladen der Seite alle 15 s erhalten)
  const picked = {};
  const pickSet = (cupId) => (picked[cupId] = picked[cupId] || new Set());
  const mapUrl = (cupId, keys) => `/index.html?cupRuns=${encodeURIComponent(cupId)}:${keys.map(encodeURIComponent).join(',')}`;
  function syncCompare(cupId) {
    const btn = document.querySelector(`.cup-compare[data-cup="${CSS.escape(cupId)}"]`);
    if (!btn) return;
    const n = pickSet(cupId).size;
    btn.disabled = n === 0;
    btn.textContent = n > 1 ? `${n} Fahrten auf der Karte vergleichen` : n === 1 ? '1 Fahrt auf der Karte abspielen' : 'Fahrten ankreuzen zum Abspielen / Vergleichen';
  }
  document.addEventListener('change', (ev) => {
    const cb = ev.target.closest && ev.target.closest('.cup-pick');
    if (!cb) return;
    const set = pickSet(cb.dataset.cup);
    if (cb.checked) set.add(cb.dataset.key); else set.delete(cb.dataset.key);
    syncCompare(cb.dataset.cup);
  });
  document.addEventListener('click', (ev) => {
    const btn = ev.target.closest && ev.target.closest('.cup-compare');
    if (!btn || btn.disabled) return;
    location.href = mapUrl(btn.dataset.cup, [...pickSet(btn.dataset.cup)]);
  });

  // Kategorie (Bootsklasse): '' = Gesamt, '*' = nach Klasse getrennt, sonst nur diese Klasse (js/resultgroup.js). Bleibt gespeichert.
  const CAT_KEY = 'regatta-tracker:results-category';
  let cat = '';
  try { cat = localStorage.getItem(CAT_KEY) || ''; } catch { /* egal */ }
  const catSel = document.getElementById('cat-select');
  catSel.addEventListener('change', () => {
    cat = catSel.value;
    try { localStorage.setItem(CAT_KEY, cat); } catch { /* egal */ }
    render();
  });
  function fillCategories(names) {
    if (cat && cat !== ResultGroup.SPLIT && !names.includes(cat)) cat = '';   // Klasse gibt es in diesem Event nicht: Gesamt zeigen
    document.getElementById('cat-wrap').style.display = names.length > 1 ? '' : 'none';
    if (names.length < 2) cat = '';
    catSel.innerHTML = `<option value="">Gesamt (alle Klassen)</option><option value="*">Nach Klasse getrennt</option>`
      + names.map((n) => `<option value="${esc(n)}">nur ${esc(n)}</option>`).join('');
    catSel.value = cat;
  }
  /**
   * Ranglisten-Tabellen je nach Kategorie: eine Tabelle (Gesamt / eine Klasse) oder eine je Klasse mit Zwischentitel.
   * row(r) bekommt { e, rank, overall } und liefert die Zeile; der Rang in der Klasse steht dann vorne, der Gesamtrang klein darunter.
   */
  function rankTables(entries, rankKey, head, row, empty) {
    return ResultGroup.split(entries, cat, rankKey).map((sec) => `${sec.title && cat === ResultGroup.SPLIT ? `<h4 style="margin:0.7rem 0 0.2rem">${esc(sec.title)}</h4>` : ''}
      <div class="tbl-scroll"><table class="results sticky"><thead><tr>${head}</tr></thead><tbody>
      ${sec.rows.map(row).join('') || empty}</tbody></table></div>`).join('');
  }
  const rankCell = (r, fallback) => `<td class="num rk"><b>${r.rank ?? fallback ?? ''}</b>${cat && r.overall != null ? `<div class="hint" title="Rang gesamt" style="white-space:nowrap">ges. ${r.overall}</div>` : ''}</td>`;

  // "Alle Fahrten" je Cup: Sortierung (Klick auf Spaltenkopf) und Filter (js/runtable.js); bleibt beim Neuladen alle 15 s erhalten
  const runView = {};
  document.addEventListener('click', (ev) => {
    const th = ev.target.closest && ev.target.closest('.th-sort');
    if (th) { runView[th.dataset.cup] = RunTable.toggle(runView[th.dataset.cup] || RunTable.DEFAULT, th.dataset.sort); render(); return; }
    const rs = ev.target.closest && ev.target.closest('.run-reset');
    if (rs) { runView[rs.dataset.cup] = { ...(runView[rs.dataset.cup] || RunTable.DEFAULT), f: { ...RunTable.DEFAULT.f } }; render(); }
  });
  document.addEventListener('change', (ev) => {
    const sel = ev.target.closest && ev.target.closest('.run-filter');
    if (!sel) return;
    const v = runView[sel.dataset.cup] || RunTable.DEFAULT;
    runView[sel.dataset.cup] = { ...v, f: { ...v.f, [sel.dataset.f]: sel.value } };
    render();
  });

  let last = null;   // zuletzt geladene Daten; Kategorie, Sortierung und Filter zeichnen nur neu, ohne neu zu laden
  async function load() {
    const regRes = await fetch('/api/regatta');
    if (regRes.status === 401) { location.replace('/login.html?next=/results.html'); return; }
    const reg = await regRes.json();
    EventPick.setReg(reg);
    EventPick.mount(document.getElementById('event-select'), () => load().catch(() => {}), document.getElementById('event-wrap'));
    const races = reg.races.filter((r) => r.startTs != null && EventPick.raceVisible(r)).reverse();
    const cups = (reg.cups || []).filter((x) => EventPick.raceVisible(x)).reverse();
    const cupRes = await Promise.all(cups.map(async (c) => (await fetch(`/api/cups/${c.id}/results`)).json()));
    const raceRes = await Promise.all(races.map(async (r) => (await fetch(`/api/races/${r.id}/results`)).json()));
    last = { cups, cupRes, races, raceRes };
    render();
  }

  function render() {
    if (!last) return;
    const { cups, cupRes, races, raceRes } = last;
    const out = [];
    fillCategories(ResultGroup.classNames([...cupRes, ...raceRes].flatMap((x) => x.entries || [])));
    const onlyCls = cat && cat !== ResultGroup.SPLIT ? cat : null;
    // Cups: zwei Ranglisten (schnellstes Boot nach gesegelter Zeit und nach Yardstick), je Boot die beste Fahrt im Zeitraum
    for (const [ci, c] of cups.entries()) {
      const res = cupRes[ci];
      const TZ = { timeZone: 'Europe/Zurich' };
      const day = (ts) => (ts ? new Date(ts).toLocaleDateString('de-CH', { ...TZ, day: '2-digit', month: '2-digit', year: 'numeric' }) : '');
      const clock = (ts) => (ts ? new Date(ts).toLocaleTimeString('de-CH', { ...TZ, hour12: false }) : '–');
      const STATE = { gueltig: 'gültig', gestrichen: 'gestrichen', ungueltig: 'ungültig', unterwegs: 'unterwegs' };
      const DIR = { vorwaerts: 'vorwärts', rueckwaerts: 'rückwärts' };
      // Alle Fahrten je Boot, nummeriert (1 = erste Fahrt), mit Start- und Zielzeit (Schweizer Zeit), Richtung und Status
      const allRuns = () => {
        const ents = res.entries.filter((e) => (e.attempts || []).length && (!onlyCls || ResultGroup.clsOf(e) === onlyCls));
        if (!ents.length) return '';
        const set = pickSet(c.id);
        const view = runView[c.id] || RunTable.DEFAULT;
        const total = RunTable.rows(ents, RunTable.DEFAULT.f, day).length;
        const list = RunTable.sort(RunTable.rows(ents, view.f, day), view.sort, view.dir);
        // Standard-Sortierung (Boot aufsteigend): Boot nur einmal je Gruppe (rowspan); sonst steht das Boot in jeder Zeile
        const grouped = view.sort === 'boot' && view.dir === 1;
        const span = (i) => { if (i > 0 && list[i - 1].e === list[i].e) return 0; let n = 1; while (list[i + n] && list[i + n].e === list[i].e) n++; return n; };
        const rows = list.map(({ e, a }, i) => {
          const key = `${e.trackerId}-${Math.round(a.startTs / 1000)}`;
          const sp = grouped ? span(i) : 1;
          return `<tr class="${a.state === 'gueltig' ? '' : 'hint'}">
            ${sp ? `<td ${sp > 1 ? `rowspan="${sp}"` : ''} class="bt-runs">${esc(boatLabel(e))}<div class="hint">${esc(e.helm)}</div></td>` : ''}
            <td style="white-space:nowrap">${c.archived ? '' : `<input type="checkbox" class="cup-pick" data-cup="${esc(c.id)}" data-key="${esc(key)}" ${set.has(key) ? 'checked' : ''} title="zum Vergleich ankreuzen" />
              <a href="${esc(mapUrl(c.id, [key]))}" title="Diese Fahrt auf der Karte abspielen" style="color:var(--accent);text-decoration:none">▶</a>`}</td>
            <td class="num">${a.nr}</td>
            <td style="white-space:nowrap">${esc(day(a.startTs))}</td>
            <td class="num">${esc(clock(a.startTs))}</td>
            <td class="num">${a.finishTs ? esc(clock(a.finishTs)) + (day(a.finishTs) !== day(a.startTs) ? `<div class="hint">${esc(day(a.finishTs))}</div>` : '') : '–'}</td>
            <td style="white-space:nowrap">${esc(DIR[a.direction] || a.direction)}</td>
            <td class="num">${a.best ? `<b>${fmt(a.elapsedSec)}</b>` : a.state === 'gestrichen' ? `<s>${fmt(a.elapsedSec)}</s>` : fmt(a.elapsedSec)}</td>
            <td class="num">${fmt(a.correctedSec)}</td>
            <td>${esc(STATE[a.state] || a.state)}${a.best ? ' · <b>Bestzeit</b>' : ''}${a.note ? `<div class="hint" style="white-space:normal;min-width:12rem">${esc(a.note)}</div>` : ''}</td></tr>`;
        }).join('');
        // Spaltenkopf als Knopf: Klick sortiert, nochmals Klick dreht die Richtung (▲ aufsteigend, ▼ absteigend)
        const th = (key, label, title = '') => `<th${title ? ` title="${esc(title)}"` : ''}><button type="button" class="th-sort" data-cup="${esc(c.id)}" data-sort="${key}"
            style="background:none;border:none;padding:0;margin:0;font:inherit;color:${view.sort === key ? 'var(--text)' : 'inherit'};text-transform:inherit;letter-spacing:inherit;cursor:pointer;white-space:nowrap"
            aria-label="${esc(label)} sortieren">${esc(label)}${view.sort === key ? (view.dir === 1 ? ' ▲' : ' ▼') : ' <span style="opacity:0.35">↕</span>'}</button></th>`;
        const opt = RunTable.options(ents, day);
        const sel = (f, label, all, items) => `<div class="field"><label>${label}</label><select class="run-filter" data-cup="${esc(c.id)}" data-f="${f}" style="width:auto">
            <option value="">${all}</option>${items.map(([v, t]) => `<option value="${esc(v)}" ${view.f[f] === v ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></div>`;
        const filtered = Object.values(view.f).some(Boolean);
        return `<div class="row" style="margin:0.8rem 0 0.3rem"><h3 style="margin:0">Alle Fahrten</h3>
            ${c.archived ? '' : `<button type="button" class="secondary cup-compare" data-cup="${esc(c.id)}"></button>`}</div>
          <div class="row run-filters">
            ${sel('boat', 'Boot', 'alle Boote', opt.boats.map((e) => [e.trackerId, boatLabel(e)]))}
            ${sel('day', 'Datum', 'alle Tage', opt.days.map((d) => [d, d]))}
            ${sel('direction', 'Richtung', 'beide', opt.directions.map((d) => [d, DIR[d] || d]))}
            ${sel('state', 'Status', 'alle', [['best', 'nur Bestzeiten'], ...opt.states.map((x) => [x, STATE[x] || x])])}
            ${filtered ? `<span class="hint">${list.length} von ${total} Fahrten · <button type="button" class="run-reset" data-cup="${esc(c.id)}" style="background:none;border:none;padding:0;color:var(--accent);cursor:pointer;font:inherit;text-decoration:underline">Filter löschen</button></span>` : ''}
          </div>
          <div class="tbl-scroll"><table class="results" style="white-space:nowrap"><thead><tr>${th('boot', 'Boot')}<th title="▶ abspielen, ankreuzen zum Vergleichen">Karte</th>${th('nr', 'Nr.')}${th('datum', 'Datum')}${th('start', 'Start', 'nach Startzeit')}${th('ziel', 'Ziel', 'nach Zielzeit')}${th('richtung', 'Richtung')}${th('gesegelt', 'Gesegelt')}${th('berechnet', 'Berechnet')}${th('status', 'Status', 'Bestzeiten zuerst')}</tr></thead>
          <tbody>${rows || '<tr><td colspan="10" class="hint">Keine Fahrt passt zum Filter.</td></tr>'}</tbody></table></div>`;
      };
      const table = (key, rankKey, title) => {
        const list = res.entries.filter((e) => e[rankKey] != null).sort((a, b) => a[rankKey] - b[rankKey]);
        return `<h3 style="margin:0.8rem 0 0.3rem">${title}</h3>
          ${rankTables(list, rankKey, '<th class="rk">Rang</th><th class="bt">Boot</th><th class="col-cls">Klasse</th><th>Gesegelt</th><th>Berechnet</th><th>Fahrten</th>', (r) => { const e = r.e; return `<tr>${rankCell(r)}
            <td class="bt">${esc(boatLabel(e))}<div class="hint">${esc(e.helm)}</div>${clsSub(e)}</td>
            <td class="col-cls">${clsTxt(e)}</td>
            <td class="num">${key === 'elapsedSec' ? `<b>${fmt(e.elapsedSec)}</b>` : fmt(e.elapsedSec)}<div class="hint">${e.bestNr ? `Fahrt ${e.bestNr} · ` : ''}${esc(day(e.bestStartTs))}</div></td>
            <td class="num">${key === 'correctedSec' ? `<b>${fmt(e.correctedSec)}</b>` : fmt(e.correctedSec)}</td>
            <td class="num">${e.attemptCount ?? e.runCount}${e.validCount != null && e.validCount !== e.attemptCount ? `<div class="hint">${e.validCount} gültig</div>` : ''}</td></tr>`; },
          '<tr><td colspan="6" class="hint">Noch keine gültige Fahrt.</td></tr>')}`;
      };
      const cup = res.cup || c;
      out.push(`<div class="card"><div class="row">
          <h2 style="margin:0">${esc(c.name)}</h2>
          ${c.official ? '<span class="badge official">OFFIZIELL</span>' : '<span class="badge warn">vorlaeufig</span>'}
          <span class="hint">Cup ${esc(new Date(`${c.fromDate}T12:00:00Z`).toLocaleDateString('de-CH'))} bis ${esc(new Date(`${c.toDate}T12:00:00Z`).toLocaleDateString('de-CH'))} · ${esc(c.courseName || '')} · beste Fahrt je Boot zählt</span>
          ${cup.handicap ? `<span class="badge ${cup.handicap.provisional ? 'warn' : ''}" title="${esc(cup.handicap.note || '')}">${esc(cup.handicap.label)}</span>` : ''}
          <a href="/api/cups/${c.id}/results.csv" style="color:var(--accent)">CSV</a></div>
        ${table('correctedSec', 'rank', 'Schnellstes Schiff nach Yardstick (berechnete Zeit)')}
        ${table('elapsedSec', 'rankElapsed', 'Schnellstes Schiff nach gesegelter Zeit')}
        ${allRuns()}
        </div>`);
    }
    for (const [ri, r] of races.entries()) {
      const res = raceRes[ri];
      out.push(`<div class="card"><div class="row">
          <h2 style="margin:0">${esc(r.name)}</h2>
          ${r.official ? '<span class="badge official">OFFIZIELL</span>' : '<span class="badge warn">vorlaeufig</span>'}
          <span class="hint">Start ${new Date(r.startTs).toLocaleTimeString('de-CH', { hour12: false })} · ${r.lapMode === 'distance' ? 'Langstrecke' : `${r.laps} Runden`}</span>
          ${res.race && res.race.handicap ? `<span class="badge ${res.race.handicap.provisional ? 'warn' : ''}" title="${esc(res.race.handicap.note || '')}">${esc(res.race.handicap.label)}</span>` : ''}
          <a href="/api/races/${r.id}/results.csv" style="color:var(--accent)">CSV</a></div>
        ${rankTables(res.entries, 'rank', '<th class="rk">Rang</th><th class="bt">Boot</th><th class="col-cls">Klasse</th><th>Gesegelt</th><th>Berechnet</th>', (r) => { const e = r.e; return `<tr>${rankCell(r, e.status)}
          <td class="bt">${esc(boatLabel(e))}${qDot(e.quality)}<div class="hint">${esc(e.helm)}</div>${e.marks ? `<div class="hint">Bojen: ${e.marks.map((m) => `${m.n}${m.ts ? (m.wrongSide ? ' ⚠' : ' ✓') : (m.closestM != null ? ` ✗<span class="hint">(${m.closestM} m)</span>` : ' ✗')}`).join(' · ')}</div>` : ''}${clsSub(e)}</td>
          <td class="col-cls">${clsTxt(e)}</td>
          <td class="num">${fmt(e.elapsedSec)}</td><td class="num"><b>${fmt(e.correctedSec)}</b></td></tr>`; },
          '<tr><td colspan="5" class="hint">Keine Boote in dieser Klasse.</td></tr>')}</div>`);
    }
    // Neu zeichnen (alle 15 s) ohne die seitlich gewischten Tabellen (Handy) wieder an den Anfang zu setzen
    const scrolled = [...document.querySelectorAll('#races .tbl-scroll')].map((el) => el.scrollLeft);
    document.getElementById('races').innerHTML = out.join('') || '<p class="hint">Noch keine gestartete Wettfahrt und kein Cup.</p>';
    document.querySelectorAll('#races .tbl-scroll').forEach((el, i) => { if (scrolled[i]) el.scrollLeft = scrolled[i]; });
    Object.keys(picked).forEach(syncCompare);
    document.querySelectorAll('.cup-compare').forEach((b) => syncCompare(b.dataset.cup));
  }
  load().catch(() => {});
  setInterval(() => load().catch(() => {}), 15000);
})();
