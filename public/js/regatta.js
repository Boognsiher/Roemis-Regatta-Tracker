(() => {
  'use strict';

  const adminToken = localStorage.getItem('regatta-tracker:admin-token') || '';
  const $ = (id) => document.getElementById(id);
  if (!adminToken) { $('no-login').style.display = 'block'; return; }
  $('main').style.display = 'block';
  // Zusaetzlich per Cookie anmelden, damit Downloads (CSV) ohne Header funktionieren
  fetch('/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: adminToken }) }).catch(() => {});

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const STATUS = ['DNS', 'DNF', 'DSQ', 'OCS', 'RET', 'DNC'];

  async function api(path, method = 'GET', body) {
    const res = await fetch(path, {
      method,
      headers: { 'x-admin-token': adminToken, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  }
  const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { alert(e.message); } };

  const fmtDur = (s) => {
    if (s == null) return '–';
    const t = Math.round(s);
    return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  };
  const fmtClock = (ts) => (ts ? new Date(ts).toLocaleTimeString('de-CH', { hour12: false }) : '–');
  // datetime-local <-> ms (lokale Zeit, sekundengenau)
  const toLocalInput = (ts) => {
    const d = new Date(ts - new Date(ts).getTimezoneOffset() * 60000);
    return d.toISOString().slice(0, 19);
  };
  const fromLocalInput = (v) => (v ? new Date(v).getTime() : null);

  let trackers = [];
  let regatta = { classes: [], boats: {}, line: null, races: [] };

  // ---------- Events ----------
  // Gewaehltes Event ('' = ohne Event: Boote und Wettfahrten von vor den Events). Bleibt im Browser gespeichert.
  const EV_KEY = 'regatta-tracker:admin-event';
  let events = [];          // mit Anmelde-Schluessel (nur Admin)
  let mailReady = false;
  let retentionDays = 90;
  let signupsOpen = null;   // Anmeldeliste auf-/zugeklappt (bleibt beim Auto-Refresh)
  const msgDraft = { subject: '', text: '', attach: false };
  let qrCache = {};          // QR-Code des Anmelde-Links { key: eventId:signupKey, url }   // Rundmail-Entwurf (bleibt beim Auto-Refresh erhalten)
  let curEvent = (() => { try { return localStorage.getItem(EV_KEY) || ''; } catch { return ''; } })();
  const boatEvent = (tid) => (regatta.boats[tid] && regatta.boats[tid].eventId) || '';
  const inCur = (eventId) => (eventId || '') === curEvent;
  const signupUrl = (ev) => `${location.origin}/anmelden.html?k=${encodeURIComponent(ev.signupKey)}`;
  const evOptions = (sel) => [...events.map((e) => `<option value="${esc(e.id)}"${e.id === sel ? ' selected' : ''}>${esc(e.name)}</option>`),
    `<option value=""${sel ? '' : ' selected'}>Ohne Event (bisherige Boote und Wettfahrten)</option>`].join('');

  // ---------- Ansicht: einfach (nur was zur Art des Events passt) oder Experten-Modus (alles) ----------
  const EXPERT_KEY = 'regatta-tracker:admin-expert';
  let expert = (() => { try { return localStorage.getItem(EXPERT_KEY) === '1'; } catch { return false; } })();
  const KIND_LABEL = { regatta: 'Normale Wettfahrt', cup: 'Cup' };
  // Kartensymbol der Teilnehmer je Event (Live-Karte und Wiedergabe); bestehende Events bleiben beim Schiff
  const ICON_LABEL = { boat: '⛵ Schiff', car: '🚗 Auto', bike: '🚲 Velo', walk: '🚶 zu Fuss' };
  const curKind = () => { const ev = events.find((e) => e.id === curEvent); return (ev && ev.kind) || 'regatta'; };
  function applyMode() {
    document.body.classList.toggle('expert', expert);
    document.body.classList.toggle('kind-cup', curKind() === 'cup');
    document.body.classList.toggle('kind-regatta', curKind() !== 'cup');
    $('expert-toggle').checked = expert;
    const ev = events.find((e) => e.id === curEvent);
    $('ev-kind-badge').textContent = ev ? KIND_LABEL[curKind()] : '';
    $('ev-kind-badge').className = `badge${curKind() === 'cup' ? ' official' : ''}`;
  }
  $('expert-toggle').addEventListener('change', () => {
    expert = $('expert-toggle').checked;
    try { localStorage.setItem(EXPERT_KEY, expert ? '1' : '0'); } catch { /* nur Komfort */ }
    applyMode();
    if (moreOpen === null && $('ev-more')) $('ev-more').open = expert;
  });
  let moreOpen = null;      // "Weitere Einstellungen" auf-/zugeklappt (null = nach Modus)
  applyMode();

  function setEvent(id) {
    if ((id || '') !== curEvent) groupDraft = null;
    curEvent = id || '';
    try { localStorage.setItem(EV_KEY, curEvent); } catch { /* nur Komfort */ }
  }

  async function renderEvents() {
    // Noch nie ein Event gewaehlt (neuer Browser): das zuletzt eroeffnete, statt "ohne Event"
    let chosen = true;
    try { chosen = localStorage.getItem(EV_KEY) !== null; } catch { /* egal */ }
    if (!chosen && events.length) setEvent(events.slice().sort((a, b) => b.createdAt - a.createdAt)[0].id);
    if (curEvent && !events.some((e) => e.id === curEvent)) setEvent(events.length ? events[events.length - 1].id : '');
    $('ev-sel').innerHTML = evOptions(curEvent);
    const ev = events.find((e) => e.id === curEvent);
    applyMode();
    if (!ev) { $('ev-detail').innerHTML = '<p class="hint">Ohne Event: hier gibt es keine Selbst-Anmeldung. Für eine neue Regatta oder einen Cup oben „＋ Neues Event“ wählen.</p>'; return; }
    let boats = [];
    let messages = [];
    try { ({ boats, messages } = await api(`/api/admin/events/${ev.id}/signups`)); } catch { /* Liste optional */ }
    const fmt = (ts) => (ts ? new Date(ts).toLocaleString('de-CH', { hour12: false }) : '–');
    const withMail = boats.filter((b) => b.email);
    const recipients = new Set(withMail.map((b) => b.email)).size;
    const online = boats.filter((b) => b.online).length;
    const trCell = (b) => (b.online ? '<span class="badge official">sendet</span>' : (b.lastTs ? `<span class="hint">zuletzt ${fmt(b.lastTs)}</span>` : '<span class="hint">noch nie</span>'));
    $('ev-detail').innerHTML = `
      ${mailReady ? '' : '<p class="warn-text">Mailversand ist auf dem Server nicht eingerichtet (SMTP_HOST / MAIL_FROM in der .env) - die Anmeldung meldet sonst einen Fehler.</p>'}
      <div class="row">
        <div class="field"><label for="ev-d-start">Von</label><input type="date" id="ev-d-start" value="${esc(ev.startDate || '')}"${ev.purgedAt ? ' disabled' : ''} /></div>
        <div class="field"><label for="ev-d-end">Bis</label><input type="date" id="ev-d-end" value="${esc(ev.endDate || '')}"${ev.purgedAt ? ' disabled' : ''} /></div>
        ${ev.purgedAt ? '' : '<button class="secondary" id="ev-dates-save">Daten speichern</button>'}
        <span class="hint" style="max-width:520px">${ev.purgedAt
          ? `<b>Tracker und Mail-Adressen wurden am ${fmt(ev.purgedAt)} gelöscht</b> (Datenschutz). Ergebnisse bleiben, Spuren der Wettfahrten nur noch ohne Namen.`
          : ev.purgeAt ? `Datenschutz: Tracker, Mail-Adressen und Positionen ausserhalb der Wettfahrten werden am <b>${new Date(ev.purgeAt).toLocaleDateString('de-CH', { timeZone: 'UTC' })}</b> automatisch gelöscht (${retentionDays} Tage nach dem Ende). Ergebnisse bleiben, Wettfahrt-Spuren ohne Namen.`
            : '<span class="warn-text">Kein Enddatum: Spuren und Mail-Adressen werden nicht automatisch gelöscht. Bitte das Enddatum eintragen.</span>'}</span>
      </div>
      <div class="row">
        <div class="field grow"><label>Anmelde-Link (in die Gruppe der Teilnehmer schicken)</label><input type="text" readonly id="ev-link" value="${esc(signupUrl(ev))}" /></div>
        <button class="secondary" id="ev-copy">Link kopieren</button>
      </div>
      <div class="row">
        <div class="field grow"><label>Zuschauer-Link (Live-Karte mit diesem Event)</label><input type="text" readonly id="ev-view-link" value="${esc(`${location.origin}/index.html?event=${ev.id}`)}" /></div>
        <button class="secondary" id="ev-view-copy">Zuschauer-Link kopieren</button>
      </div>
      <div class="row" style="align-items:flex-start">
        <img id="ev-qr" alt="QR-Code der Anmeldung" style="width:160px;height:160px;background:#fff;border-radius:6px" />
        <div class="hint" style="max-width:420px">QR-Code zum Ausdrucken oder Zeigen am Steg: Scannen öffnet die Anmeldeseite.
          <br /><a href="#" id="ev-qr-dl">QR-Code als Bild speichern</a>
          <br /><label style="margin-top:0.5rem"><input type="checkbox" id="ev-nomail"${ev.allowNoEmail !== false ? ' checked' : ''} /> Anmeldung auch ohne Mail-Adresse erlauben
          (der Tracker öffnet sich dann direkt auf dem Handy; Rundmails erreichen diese Boote nicht)</label></div>
      </div>
      <div class="row">
        <span class="badge ${ev.signupOpen ? 'official' : 'warn'}">${ev.signupOpen ? 'Anmeldung offen' : 'Anmeldung geschlossen'}</span>
        <button class="secondary" id="ev-toggle">${ev.signupOpen ? 'Anmeldung schliessen' : 'Anmeldung öffnen'}</button>
      </div>
      <details id="ev-more"${(moreOpen ?? expert) ? ' open' : ''}><summary><b>Weitere Einstellungen</b> <span class="hint">Art, Symbol, Wind, Tracker stoppen, Anmelde-Link erneuern, Umbenennen, Löschen</span></summary>
      <div class="row" style="margin-top:0.6rem">
        <div class="field"><label for="ev-kind-sel">Art des Events</label><select id="ev-kind-sel" style="width:auto">${Object.entries(KIND_LABEL).map(([k, l]) => `<option value="${k}"${(ev.kind || 'regatta') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <span class="hint" style="max-width:420px">Bestimmt, was die einfache Ansicht zeigt: Kurs und Wettfahrten oder die Cup-Rangliste. Daten gehen dabei nicht verloren.</span>
      </div>
      <div class="row">
        <div class="field"><label for="ev-icon-sel">Symbol auf der Karte</label><select id="ev-icon-sel" style="width:auto">${Object.entries(ICON_LABEL).map(([k, l]) => `<option value="${k}"${(ev.icon || 'boat') === k ? ' selected' : ''}>${l}</option>`).join('')}</select></div>
        <span class="hint" style="max-width:420px">So erscheinen die Teilnehmer dieses Events auf der Live-Karte und beim Abspielen.</span>
      </div>
      <div class="row">
        <button class="secondary" id="ev-newkey" title="Der bisherige Anmelde-Link gilt danach nicht mehr (z. B. wenn er in falsche Hände geraten ist). Bereits verschickte Tracker-Links bleiben gültig.">Neuen Anmelde-Link erzeugen</button>
        <button class="secondary" id="ev-rename">Umbenennen</button>
        <button class="danger" id="ev-del">Event löschen</button>
      </div>
      <div class="row" style="margin-top:0.6rem">
        <div class="field"><label for="ev-wind">Windrichtung (Grad, woher der Wind weht)</label>
          <input type="number" id="ev-wind" min="0" max="360" step="1" placeholder="z. B. 225 (SW)" value="${ev.windDeg == null ? '' : ev.windDeg}" style="width:9rem" />
          <span class="hint">Auf der Karte steht das Grosssegel der Boot-Icons passend zum Wind (weit ausgefiert vor dem Wind). Leer = automatisch aus dem Kurs geschätzt.</span></div>
        <button class="secondary" id="ev-wind-save">Wind speichern</button>
      </div>
      <div class="row" style="margin-top:0.6rem">
        <div class="field"><label>Tracker stoppen</label>
          <span class="hint">${ev.stopAt ? (ev.stopAt <= Date.now() ? `<b>Gestoppt seit ${fmt(ev.stopAt)}</b> – Tracker, die vorher gestartet wurden, beenden sich bei der nächsten Meldung (App ab 1.5, Tracker-Webseite).` : `<b>Automatischer Stopp geplant: ${fmt(ev.stopAt)}</b>`) : 'Kein Stopp gesetzt.'}</span></div>
      </div>
      <div class="row">
        <button class="danger" id="ev-stop-now" title="Alle Tracker dieses Events beenden sich bei ihrer nächsten Meldung (meist innerhalb weniger Sekunden). Wer danach neu START drückt, sendet wieder.">Alle Tracker jetzt stoppen</button>
        <div class="field"><label for="ev-stop-at">oder automatisch stoppen am</label><input type="datetime-local" id="ev-stop-at" value="${ev.stopAt && ev.stopAt > Date.now() ? toLocalInput(ev.stopAt).slice(0, 16) : ''}" /></div>
        <button class="secondary" id="ev-stop-plan">Stopp planen</button>
        ${ev.stopAt ? '<button class="secondary" id="ev-stop-clear">Stopp aufheben</button>' : ''}
      </div>
      </details>
      <details id="ev-signups"${(signupsOpen ?? true) ? ' open' : ''}><summary><b>Anmeldungen: ${boats.length} Boot${boats.length === 1 ? '' : 'e'}</b> · ${withMail.length} mit Mail · ${online} sendet gerade</summary>
        ${boats.length ? `<div class="tbl-scroll"><table class="results"><thead><tr><th>Segelnr.</th><th>Steuermann</th><th>Klasse</th><th>Mail</th><th>Angemeldet</th><th>Tracker</th><th></th></tr></thead><tbody>
          ${boats.map((b) => `<tr data-t="${esc(b.trackerId)}"><td><b>${esc(b.sailNo)}</b></td><td>${esc(b.helm)}</td><td>${esc(b.className)}</td>
            <td>${b.email ? esc(b.email) : `<span class="hint">${b.selfSignup ? 'ohne Mail angemeldet' : 'von der Wettfahrtleitung eingetragen'}</span>`}</td>
            <td>${fmt(b.at)}${b.mails ? `<div class="hint">${b.mails} Mail${b.mails === 1 ? '' : 's'}, zuletzt ${fmt(b.lastMailAt)}</div>` : ''}</td>
            <td>${trCell(b)}</td>
            <td>${b.email ? '<button class="secondary ev-resend" title="Persönlichen Tracker-Link noch einmal an diese Adresse schicken">Link erneut senden</button>' : '<button class="secondary ev-copylink" title="Tracker-Link kopieren, z. B. für einen Skipper ohne Mail, der ihn verloren hat">Link kopieren</button>'}</td></tr>`).join('')}
          </tbody></table></div>
          <button class="secondary" id="ev-csv">Liste als CSV</button>`
          : '<p class="hint">Noch niemand angemeldet.</p>'}
      </details>
      <h3 style="margin:1rem 0 0.4rem">Nachricht an alle Teilnehmer</h3>
      <p class="hint">Geht an alle ${recipients} Mail-Adresse${recipients === 1 ? '' : 'n'} dieses Events (selbst angemeldete Boote), jede Adresse einzeln – niemand sieht die anderen Adressen.
        Boote, die die Wettfahrtleitung ohne Mail eingetragen hat, erreicht die Nachricht nicht.</p>
      <div class="field"><label for="ev-msg-subj">Betreff</label><input type="text" id="ev-msg-subj" maxlength="150" placeholder="z. B. Startverschiebung auf 14:00" value="${esc(msgDraft.subject)}" /></div>
      <div class="field"><label for="ev-msg-text">Text</label><textarea id="ev-msg-text" maxlength="5000" rows="6" placeholder="Liebe Seglerinnen und Segler …">${esc(msgDraft.text)}</textarea></div>
      <div class="row">
        <label style="margin:0"><input type="checkbox" id="ev-msg-links"${msgDraft.attach ? ' checked' : ''} /> Persönlichen Tracker-Link anhängen (z. B. als Erinnerung vor dem Start)</label>
        <button id="ev-msg-send"${recipients && mailReady ? '' : ' disabled'}>An ${recipients} Empfänger senden</button>
        <span id="ev-msg-result" class="hint"></span>
      </div>
      ${messages.length ? `<details><summary>${messages.length} verschickte Nachricht${messages.length === 1 ? '' : 'en'}</summary>
        ${messages.map((m) => `<div class="card" style="margin:0.4rem 0;padding:0.6rem"><div class="row" style="margin:0"><b>${esc(m.subject)}</b><span class="hint">${fmt(m.at)} · ${m.sent} von ${m.recipients} verschickt${m.attachLinks ? ' · mit Tracker-Link' : ''}</span>
          ${m.failed.length ? `<span class="warn-text">nicht zugestellt: ${m.failed.map(esc).join(', ')}</span>` : ''}</div>
          <div class="hint" style="white-space:pre-wrap;margin-top:0.3rem">${esc(m.text)}</div></div>`).join('')}</details>` : ''}`;
    $('ev-signups').addEventListener('toggle', () => { signupsOpen = $('ev-signups').open; });
    $('ev-more').addEventListener('toggle', () => { moreOpen = $('ev-more').open; });
    $('ev-kind-sel').addEventListener('change', guard(async () => { await api(`/api/admin/events/${ev.id}`, 'PATCH', { kind: $('ev-kind-sel').value }); await load(); }));
    $('ev-icon-sel').addEventListener('change', guard(async () => { await api(`/api/admin/events/${ev.id}`, 'PATCH', { icon: $('ev-icon-sel').value }); await load(); }));
    const keep = () => { msgDraft.subject = $('ev-msg-subj').value; msgDraft.text = $('ev-msg-text').value; msgDraft.attach = $('ev-msg-links').checked; };
    ['ev-msg-subj', 'ev-msg-text', 'ev-msg-links'].forEach((i) => { $(i).addEventListener('input', keep); $(i).addEventListener('change', keep); });
    $('ev-msg-send').addEventListener('click', guard(async () => {
      keep();
      if (!msgDraft.subject.trim() || !msgDraft.text.trim()) throw new Error('Betreff und Text eingeben');
      if (!confirm(`Nachricht "${msgDraft.subject.trim()}" jetzt an ${recipients} Empfänger senden?`)) return;
      const btn = $('ev-msg-send');
      btn.disabled = true; btn.textContent = 'Wird gesendet …';
      try {
        const r = await api(`/api/admin/events/${ev.id}/message`, 'POST', { subject: msgDraft.subject, text: msgDraft.text, attachLinks: msgDraft.attach });
        Object.assign(msgDraft, { subject: '', text: '', attach: false });
        await load();
        $('ev-msg-result').textContent = `${r.sent} von ${r.recipients} verschickt${r.failed.length ? ` – nicht zugestellt: ${r.failed.join(', ')}` : ''}`;
      } finally { btn.disabled = false; }
    }));
    document.querySelectorAll('#ev-signups .ev-resend').forEach((btn) => btn.addEventListener('click', guard(async () => {
      const b = boats.find((x) => x.trackerId === btn.closest('tr').dataset.t);
      if (!confirm(`Tracker-Link von ${b.sailNo} noch einmal an ${b.email} schicken?`)) return;
      btn.disabled = true;
      await api(`/api/admin/events/${ev.id}/signups/${b.trackerId}/resend`, 'POST', {});
      btn.textContent = 'Gesendet ✓';
    })));
    document.querySelectorAll('#ev-signups .ev-copylink').forEach((btn) => btn.addEventListener('click', () => {
      const b = boats.find((x) => x.trackerId === btn.closest('tr').dataset.t);
      navigator.clipboard.writeText(b.link).then(() => { btn.textContent = 'Kopiert!'; });
    }));
    if ($('ev-dates-save')) $('ev-dates-save').addEventListener('click', guard(async () => {
      if (!$('ev-d-end').value) throw new Error('Bitte das Enddatum eingeben');
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { startDate: $('ev-d-start').value || null, endDate: $('ev-d-end').value }); await load();
    }));
    $('ev-wind-save').addEventListener('click', guard(async () => {
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { windDeg: $('ev-wind').value === '' ? null : Number($('ev-wind').value) }); await load();
    }));
    $('ev-stop-now').addEventListener('click', guard(async () => {
      if (!confirm(`Alle Tracker von "${ev.name}" jetzt stoppen? Sie beenden sich bei ihrer nächsten Meldung. Wer danach neu START drückt, sendet wieder.`)) return;
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { stopAt: 'now' }); await load();
    }));
    $('ev-stop-plan').addEventListener('click', guard(async () => {
      const ts = fromLocalInput($('ev-stop-at').value);
      if (!ts) throw new Error('Datum und Uhrzeit für den Stopp wählen');
      if (ts <= Date.now()) throw new Error('Der Zeitpunkt liegt in der Vergangenheit - für sofort „Alle Tracker jetzt stoppen“ verwenden');
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { stopAt: ts }); await load();
    }));
    if ($('ev-stop-clear')) $('ev-stop-clear').addEventListener('click', guard(async () => { await api(`/api/admin/events/${ev.id}`, 'PATCH', { stopAt: null }); await load(); }));
    $('ev-nomail').addEventListener('change', guard(async () => { await api(`/api/admin/events/${ev.id}`, 'PATCH', { allowNoEmail: $('ev-nomail').checked }); await load(); }));
    // QR-Code mit dem Admin-Token im Header laden (nicht in der Adresse) und als lokales Bild anzeigen
    // Nur neu laden, wenn Event oder Anmelde-Schluessel wechseln (der Auto-Refresh baut die Karte alle 10 s neu)
    const qrKey = `${ev.id}:${ev.signupKey}`;
    const showQr = (url) => {
      if (!$('ev-qr')) return;
      $('ev-qr').src = url;
      $('ev-qr-dl').href = url;
      $('ev-qr-dl').download = `anmeldung-${ev.name.replace(/[^w-]+/g, '_')}.png`;
    };
    if (qrCache.key === qrKey) showQr(qrCache.url);
    else fetch(`/api/admin/events/${ev.id}/qrcode.png`, { headers: { 'x-admin-token': adminToken } }).then((r) => (r.ok ? r.blob() : null)).then((blob) => {
      if (!blob) return;
      if (qrCache.url) URL.revokeObjectURL(qrCache.url);
      const url = URL.createObjectURL(blob);
      qrCache = { key: qrKey, url };
      showQr(url);
    }).catch(() => {});
    const csvBtn = $('ev-csv');
    if (csvBtn) csvBtn.addEventListener('click', () => {
      const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
      const lines = [['Segelnummer', 'Steuermann', 'Klasse', 'Mail', 'Angemeldet', 'Tracker'].map(q).join(';'),
        ...boats.map((b) => [b.sailNo, b.helm, b.className, b.email || '', fmt(b.at), b.online ? 'sendet' : (b.lastTs ? `zuletzt ${fmt(b.lastTs)}` : 'noch nie')].map(q).join(';'))];
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
      a.download = `anmeldungen-${ev.name.replace(/[^\w-]+/g, '_')}.csv`;
      a.click();
    });
    $('ev-view-copy').addEventListener('click', () => navigator.clipboard.writeText($('ev-view-link').value).then(() => { $('ev-view-copy').textContent = 'Kopiert!'; setTimeout(() => { $('ev-view-copy').textContent = 'Zuschauer-Link kopieren'; }, 1500); }));
    $('ev-copy').addEventListener('click', () => navigator.clipboard.writeText(signupUrl(ev)).then(() => { $('ev-copy').textContent = 'Kopiert!'; setTimeout(() => { $('ev-copy').textContent = 'Link kopieren'; }, 1500); }));
    $('ev-toggle').addEventListener('click', guard(async () => { await api(`/api/admin/events/${ev.id}`, 'PATCH', { signupOpen: !ev.signupOpen }); await load(); }));
    $('ev-newkey').addEventListener('click', guard(async () => {
      if (!confirm('Neuen Anmelde-Link erzeugen? Der bisherige Link funktioniert danach nicht mehr.')) return;
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { newKey: true }); await load();
    }));
    $('ev-rename').addEventListener('click', guard(async () => {
      const n = prompt('Neuer Name des Events', ev.name);
      if (n && n.trim()) { await api(`/api/admin/events/${ev.id}`, 'PATCH', { name: n.trim() }); await load(); }
    }));
    $('ev-del').addEventListener('click', guard(async () => {
      if (!confirm(`Event "${ev.name}" löschen? Geht nur, wenn es keine Boote und Wettfahrten mehr hat.`)) return;
      await api(`/api/admin/events/${ev.id}`, 'DELETE'); setEvent(''); await load();
    }));
  }
  $('ev-sel').addEventListener('change', guard(async () => { setEvent($('ev-sel').value); await load(); }));
  $('ev-create').addEventListener('click', guard(async () => {
    const name = $('ev-name').value.trim();
    if (!name) throw new Error('Name des Events eingeben');
    // Enddatum: ab ihm laeuft die Loeschfrist (Datenschutz) - ohne Enddatum wird nichts automatisch geloescht
    if (!$('ev-end').value) throw new Error('Bitte das Enddatum des Events eingeben (ab ihm läuft die Löschfrist für Spuren und Mail-Adressen)');
    const r = await api('/api/admin/events', 'POST', { name, kind: $('ev-kind').value, startDate: $('ev-start').value || $('ev-end').value, endDate: $('ev-end').value });
    $('ev-name').value = ''; $('ev-start').value = ''; $('ev-end').value = '';
    setEvent(r.event.id);
    await load();
  }));
  const lineDraft = { a: null, b: null, mark: null };
  const courseDraft = { marks: [], radiusM: 250, exact: false };
  let detectedMarks = [];   // von der Auswertung gefundene Bojen (blau)

  // ---------- Yardstick ----------
  // Listen und Wertungssysteme kommen vom Server (publicState: yardstickLists, handicapSystems) - eine Quelle fuer Faktor-Vorbelegung und Hinweise.
  const LISTS_FALLBACK = [{ id: 'dsv', label: 'DSV', short: 'DSV' }];
  const lists = () => regatta.yardstickLists || LISTS_FALLBACK;
  const systems = () => regatta.handicapSystems || [{ id: 'dsv', label: 'DSV', factor: 100, list: 'dsv', lists: ['dsv'] }];
  /** Zahl einer Klasse in einer Liste (wie server/handicap.yardstickFor: altes Feld "yardstick" = DSV, sonst null). */
  const ysOf = (c, list) => {
    const v = c.yardsticks && c.yardsticks[list] != null ? c.yardsticks[list] : (list === 'dsv' ? c.yardstick : null);
    return v != null && Number(v) > 0 ? Number(v) : null;
  };
  const listLabel = (id) => (lists().find((l) => l.id === id) || { label: id }).label + (id === 'ch' ? ' (vorläufig)' : '');
  /** Kurzanzeige der Zahlen einer Klasse fuer Auswahllisten, z. B. "DSV 113 · ÖSV-TW 678". */
  const ysSummary = (c) => lists().map((l) => (ysOf(c, l.id) != null ? `${l.short || l.id} ${ysOf(c, l.id)}` : null)).filter(Boolean).join(' · ') || 'keine Zahl';

  function renderClasses() {
    const sel = $('ys-sys');
    const keep = sel.value || 'dsv';
    sel.innerHTML = lists().map((l) => `<option value="${esc(l.id)}">${esc(listLabel(l.id))}</option>`).join('');
    sel.value = keep;
    const ch = systems().find((s) => s.id === 'ch');
    $('ys-ch-note').style.display = keep === 'ch' && ch && ch.note ? 'block' : 'none';
    $('ys-ch-note').textContent = ch && ch.note ? `Schweiz: ${ch.note}` : '';
    if (!regatta.classes.length) { $('ys-list').innerHTML = 'Noch keine Klassen.'; $('ys-count').textContent = ''; return; }
    // Suchfeld ueber der Tabelle: bei vollstaendigen Listen (Tausende Klassen) hoechstens 200 Zeilen zeigen, sonst wird die Seite traege
    const query = $('ys-filter').value;
    const hits = regatta.classes.filter((c) => ClassFilter.matchesClass(c, query));
    const rows = hits.slice(0, 200);
    $('ys-count').textContent = `${regatta.classes.length} Klassen` + (query ? `, ${hits.length} Treffer` : '') + (hits.length > rows.length ? ` - ${rows.length} angezeigt, genauer suchen` : '');
    // Tabelle: je Liste eine Spalte; Zahl direkt aendern (Enter/Verlassen speichert, leer = entfernen)
    $('ys-list').innerHTML = `<div class="tbl-scroll"><table class="results"><thead><tr><th>Klasse</th>${lists().map((l) => `<th>${esc(listLabel(l.id))}</th>`).join('')}<th></th></tr></thead><tbody>
      ${rows.map((c) => `<tr data-cls="${esc(c.id)}"><td><label style="margin:0;font-weight:normal"><input type="checkbox" class="ys-pick" ${picked.has(c.id) ? 'checked' : ''} /> ${esc(c.name)}</label>${(c.aliases || []).length ? `<div class="hint">auch: ${esc(c.aliases.join(', '))}</div>` : ''}</td>
        ${lists().map((l) => `<td><input type="number" step="any" class="ys-cell" data-list="${esc(l.id)}" value="${ysOf(c, l.id) ?? ''}" placeholder="–" style="width:80px" /></td>`).join('')}
        <td><a href="#" data-del="${esc(c.id)}" title="Klasse loeschen" style="color:var(--danger);text-decoration:none">✕</a></td></tr>`).join('')}
      </tbody></table></div>`;
    $('ys-list').querySelectorAll('.ys-pick').forEach((cb) => cb.addEventListener('change', () => {
      const id = cb.closest('tr').dataset.cls;
      if (cb.checked) picked.add(id); else picked.delete(id);
      renderMerge();
    }));
    renderMerge();
    $('ys-list').querySelectorAll('[data-del]').forEach((a) => a.addEventListener('click', guard(async (e) => {
      e.preventDefault();
      await api(`/api/admin/classes/${a.dataset.del}`, 'DELETE');
      await load();
    })));
    $('ys-list').querySelectorAll('.ys-cell').forEach((inp) => inp.addEventListener('change', guard(async () => {
      const id = inp.closest('tr').dataset.cls;
      try {
        await api(`/api/admin/classes/${id}`, 'PATCH', { system: inp.dataset.list, yardstick: inp.value });
        inp.style.outline = '';
      } catch (err) {
        inp.style.outline = '2px solid var(--danger)';
        throw err;
      }
      const cls = regatta.classes.find((c) => c.id === id);
      if (cls) { cls.yardsticks = { ...(cls.yardsticks || {}) }; if (inp.value === '') delete cls.yardsticks[inp.dataset.list]; else cls.yardsticks[inp.dataset.list] = Number(inp.value); }
    })));
  }
  // ---------- Klassen zusammenlegen (gleiche Klasse, verschiedene Namen in den Listen) ----------
  // Bewusst von Hand: die Wettfahrtleitung markiert die Klassen (auch ueber mehrere Suchen hinweg) und waehlt, welcher Name bleibt.
  const picked = new Set();
  function renderMerge() {
    for (const id of [...picked]) if (!regatta.classes.some((c) => c.id === id)) picked.delete(id);
    const box = $('ys-merge');
    if (picked.size < 2) {
      box.innerHTML = picked.size ? '<span class="hint">1 Klasse markiert - mindestens eine weitere markieren, um sie zusammenzulegen.</span>' : '';
      return;
    }
    const cls = [...picked].map((id) => regatta.classes.find((c) => c.id === id));
    box.innerHTML = `<div class="row"><span>${cls.length} Klassen markiert. Name behalten:</span>
      <select id="ys-merge-target">${cls.map((c) => `<option value="${esc(c.id)}">${esc(c.name)} (${esc(ysSummary(c))})</option>`).join('')}</select>
      <button id="ys-merge-go" class="secondary">Zusammenlegen</button> <a href="#" id="ys-merge-clear">Markierung aufheben</a></div>
      <p class="hint">Die anderen Namen bleiben als Alias erhalten (ein erneuter Import trifft sie). Zahlen derselben Liste muessen gleich sein; Boote wechseln mit. Freigegebene Wettfahrten bleiben unveraendert.</p>`;
    $('ys-merge-clear').addEventListener('click', (e) => { e.preventDefault(); picked.clear(); renderClasses(); });
    $('ys-merge-go').addEventListener('click', guard(async () => {
      const target = $('ys-merge-target').value;
      const r = await api(`/api/admin/classes/${target}/merge`, 'POST', { from: [...picked].filter((id) => id !== target) });
      $('ys-msg').textContent = `${r.merged.join(', ')} in ${r.class.name} zusammengelegt` + (r.boatsMoved ? `, ${r.boatsMoved} Boot(e) umgestellt` : '');
      picked.clear();
      await load();
    }));
  }
  $('ys-sys').addEventListener('change', renderClasses);
  $('ys-filter').addEventListener('input', renderClasses);
  $('ys-import').addEventListener('click', guard(async () => {
    const system = $('ys-sys').value || 'dsv';
    const r = await api('/api/admin/classes/import', 'POST', { text: $('ys-text').value, replace: $('ys-replace').checked, system });
    $('ys-msg').textContent = `${r.added} in Liste ${listLabel(system)} importiert` + (r.skipped.length ? `, ${r.skipped.length} uebersprungen (${r.skipped.slice(0, 3).join(' | ')})` : '');
    $('ys-text').value = '';
    await load();
  }));
  $('ys-add').addEventListener('click', guard(async () => {
    await api('/api/admin/classes', 'POST', { name: $('ys-name').value, yardstick: $('ys-num').value, system: $('ys-sys').value || 'dsv' });
    $('ys-name').value = ''; $('ys-num').value = '';
    await load();
  }));

  // ---------- Wertungssystem je Wettfahrt (Auswahl beim Anlegen und in jeder Wettfahrt-Karte) ----------
  const sysOptions = (sel) => systems().map((s) => `<option value="${esc(s.id)}" ${s.id === sel ? 'selected' : ''}>${esc(s.label)}${s.provisional ? ' (vorläufig)' : ''}</option>`).join('');
  /** Auswahl der Zahlenliste; allowed = erlaubte Listen des Systems (z. B. ÖSV: Tiefwasser/Neusiedlersee). */
  const listOptions = (sel, allowed) => lists().filter((l) => !allowed || allowed.includes(l.id))
    .map((l) => `<option value="${esc(l.id)}" ${l.id === sel ? 'selected' : ''}>${esc(listLabel(l.id))}</option>`).join('');
  /**
   * Verdrahtet Systemauswahl, Faktor und Listenauswahl in einem Container. Systemwechsel belegt den Faktor vor (DSV 100, ÖSV 600,
   * Schweiz 100 vorlaeufig); der Faktor bleibt danach aenderbar. Die Listenauswahl erscheint nur, wenn das System mehrere Listen erlaubt
   * (ÖSV: Revier; eigener Faktor: jede Liste). noteEl zeigt Hinweise (Schweiz vorlaeufig, ÖSV ungeprueft).
   */
  function bindHandicap(box, noteEl) {
    const sys = box.querySelector('.hc-sys');
    const fac = box.querySelector('.hc-factor');
    const listField = box.querySelector('.hc-list-field');
    const listSel = box.querySelector('.hc-list');
    const update = (prefill) => {
      const s = systems().find((x) => x.id === sys.value) || systems()[0];
      if (prefill && s.factor != null) fac.value = s.factor;
      if (prefill && s.factor == null) fac.value = '';
      const allowed = s.lists || [s.list];
      if (listSel) {
        const keep = allowed.includes(listSel.value) ? listSel.value : allowed[0];
        listSel.innerHTML = listOptions(keep, allowed);
        listSel.value = keep;
      }
      if (listField) {
        listField.style.display = allowed.length > 1 ? '' : 'none';
        const lab = listField.querySelector('label');
        if (lab) lab.textContent = s.id === 'oesv' ? 'Revier (Liste)' : 'Zahlen aus Liste';
      }
      if (noteEl) { noteEl.textContent = s.note ? `${s.label}: ${s.note}` : ''; noteEl.style.display = s.note ? 'block' : 'none'; }
    };
    sys.addEventListener('change', () => update(true));
    update(false);
  }
  const readHandicap = (box) => ({
    system: box.querySelector('.hc-sys').value,
    factor: box.querySelector('.hc-factor').value,
    list: box.querySelector('.hc-list') ? box.querySelector('.hc-list').value : undefined
  });

  // ---------- Boote ----------
  // Noch nicht gespeicherte Eingaben je Tracker: bleiben beim Auto-Refresh und bei jedem Neuaufbau der Liste erhalten.
  const boatDraft = {};
  function renderBoats() {
    // Nur Tracker des gewaehlten Events (Tracker ohne Registrierung gehoeren zu "ohne Event")
    const shown = trackers.filter((t) => inCur(boatEvent(t.id)));
    if (!shown.length) { $('boats').innerHTML = `<p class="hint">${curEvent ? 'Noch keine Boote in diesem Event - Skipper melden sich über den Anmelde-Link an.' : 'Keine Tracker ohne Event.'}</p>`; return; }
    // Klassenauswahl mit Suchfeld je Boot (siehe js/classfilter.js): bei vollstaendigen Listen sind es Tausende Klassen
    const clsLabel = (c) => `${c.name} (${ysSummary(c)})`;
    $('boats').innerHTML = shown.map((t) => {
      const b = { ...(regatta.boats[t.id] || {}), ...(boatDraft[t.id] || {}) };
      return `<div class="row" data-id="${t.id}">
        <div style="min-width:130px;font-weight:600"><span class="boat-dot" style="display:inline-block;width:10px;height:10px;background:${t.color};margin-right:6px"></span>${esc(t.name)}</div>
        <div class="field"><label>Segelnr.</label><input type="text" class="sail" value="${esc(b.sailNo)}" style="width:90px" /></div>
        <div class="field"><label>Steuermann</label><input type="text" class="helm" value="${esc(b.helm)}" style="width:150px" /></div>
        <div class="field"><label>Klasse suchen</label><input type="search" class="cls-q" placeholder="z. B. ilca 7" autocomplete="off" style="width:130px" /><span class="hint cls-hint"></span></div>
        <div class="field"><label>Klasse</label><select class="cls" data-sel="${esc(b.classId || '')}"></select></div>
        ${events.length ? `<div class="field"><label>Event</label><select class="evsel" style="width:auto">${evOptions(b.eventId === undefined ? boatEvent(t.id) : b.eventId)}</select></div>` : ''}
        <button class="secondary save">Speichern</button>
        ${b.classId ? '<button class="danger unreg">Abmelden</button>' : ''}
      </div>`;
    }).join('');
    $('boats').querySelectorAll('.row').forEach((row) => {
      const id = row.dataset.id;
      const sel = row.querySelector('.cls');
      const q = row.querySelector('.cls-q');
      const refill = (selectedId) => { row.querySelector('.cls-hint').textContent = ClassFilter.hint(ClassFilter.fill(sel, regatta.classes, { query: q.value, selectedId, label: clsLabel, placeholder: '–' }), q.value); };
      refill(sel.dataset.sel);
      q.addEventListener('input', () => refill(sel.value));
      const evSel = row.querySelector('.evsel');
      const remember = () => { boatDraft[id] = { sailNo: row.querySelector('.sail').value, helm: row.querySelector('.helm').value, classId: row.querySelector('.cls').value, ...(evSel ? { eventId: evSel.value } : {}) }; };
      row.querySelectorAll('input,select').forEach((el) => { el.addEventListener('input', remember); el.addEventListener('change', remember); });
      row.querySelector('.save').addEventListener('click', guard(async () => {
        await api(`/api/admin/trackers/${id}/registration`, 'PUT', {
          sailNo: row.querySelector('.sail').value, helm: row.querySelector('.helm').value, classId: row.querySelector('.cls').value,
          ...(evSel ? { eventId: evSel.value || null } : {})
        });
        delete boatDraft[id];
        await load();
      }));
      const un = row.querySelector('.unreg');
      if (un) un.addEventListener('click', guard(async () => { await api(`/api/admin/trackers/${id}/registration`, 'DELETE'); delete boatDraft[id]; await load(); }));
    });
  }

  // ---------- Linie ----------
  const HAS_MAP = typeof L !== 'undefined';
  if (!HAS_MAP) $('line-map').innerHTML = '<p class="hint" style="padding:1rem">Karte nicht ladbar (kein Internet?). Linie kann trotzdem ueber Tracker-Positionen gesetzt werden.</p>';
  const map = HAS_MAP ? L.map('line-map') : { setView() { return this; }, on() {}, fitBounds() {} };
  const layer = HAS_MAP ? L.layerGroup() : { clearLayers() {} };
  if (HAS_MAP) {
    map.setView([47.0, 8.3], 9);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
    layer.addTo(map);
  }
  let picking = null;
  /** Beim Start eines Karten-Klick-Modus zur Karte scrollen, damit man direkt klicken kann. */
  function focusMap() { const el = document.getElementById('line-map'); if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  let flDirty = false;   // Ziellinien-Felder wurden geaendert und noch nicht gespeichert (kein Ueberschreiben durch den Auto-Refresh)
  const LABEL = { a: 'Linie A (Startschiff)', b: 'Linie B (Pin)', mark: 'Referenz-Tonne (Kursseite)' };

  function drawLine() {
    layer.clearLayers();
    const pts = ['a', 'b', 'mark'].filter((k) => lineDraft[k]);
    if (!HAS_MAP) return;
    pts.forEach((k) => L.marker([lineDraft[k].lat, lineDraft[k].lon]).bindTooltip(LABEL[k], { permanent: RouteLine.labelsOn(), className: 'tip-mini' }).addTo(layer));
    if (lineDraft.a && lineDraft.b) {
      L.polyline([[lineDraft.a.lat, lineDraft.a.lon], [lineDraft.b.lat, lineDraft.b.lon]], { color: '#e6194b', weight: 4 }).addTo(layer);
    }
    // Ziellinie: Entwurf aus den Eingabefeldern (solange nicht gespeichert), sonst die gespeicherte
    const fa = Coords.parse($('fl-a').value || ''); const fb = Coords.parse($('fl-b').value || ''); const fm = Coords.parse($('fl-mark').value || '');
    const f = flDirty ? { a: fa, b: fb, mark: fm } : (regatta && regatta.finishLine);
    if (f) {
      if (f.a && f.b) L.polyline([[f.a.lat, f.a.lon], [f.b.lat, f.b.lon]], { color: '#3cb44b', weight: 4 }).bindTooltip('Ziellinie', { permanent: true, direction: 'bottom', className: 'tip-mini' }).addTo(layer);
      else [f.a, f.b].filter(Boolean).forEach((q) => L.circleMarker([q.lat, q.lon], { radius: 7, color: '#3cb44b', fillOpacity: 0.8 }).addTo(layer));
      if (f.mark) L.circleMarker([f.mark.lat, f.mark.lon], { radius: 6, color: '#3cb44b', fillOpacity: 0.3 }).bindTooltip('Referenz Kursseite', { direction: 'top' }).addTo(layer);
    }
    courseDraft.marks.forEach((m, i) => {
      if (m.a) {
        L.polyline([[m.a.lat, m.a.lon], [m.b.lat, m.b.lon]], { color: '#f58231', weight: 4 }).addTo(layer);
        [m.a, m.b].forEach((q, j) => (j === 0
          ? RouteLine.markMarker([q.lat, q.lon], { text: `T${i + 1}`, kind: 'gate', name: `Tor ${i + 1} (A)`, labels: RouteLine.labelsOn() })
          : L.circleMarker([q.lat, q.lon], { radius: 7, color: '#f58231', fillOpacity: 0.8 }).bindTooltip(`Tor ${i + 1} (B)`, { direction: 'top' })).addTo(layer));
      } else {
        RouteLine.markMarker([m.lat, m.lon], { text: String(i + 1), kind: 'mark', rounding: m.rounding, name: `Boje ${i + 1}${m.rounding === 'port' ? ' (Backbord)' : m.rounding === 'starboard' ? ' (Steuerbord)' : ''}${courseDraft.exact ? '' : ' (grob)'}`, labels: RouteLine.labelsOn() }).addTo(layer);
      }
    });
    // Entwurf eines Tors (Eingabefelder, noch nicht hinzugefuegt)
    const ga = Coords.parse($('gate-a').value || ''); const gb = Coords.parse($('gate-b').value || '');
    [ga, gb].filter(Boolean).forEach((q) => L.circleMarker([q.lat, q.lon], { radius: 7, color: '#f58231', dashArray: '3 3', fillOpacity: 0.2 }).addTo(layer));
    if (ga && gb) L.polyline([[ga.lat, ga.lon], [gb.lat, gb.lon]], { color: '#f58231', weight: 3, dashArray: '6 6' }).bindTooltip('Tor (Entwurf)', { direction: 'top' }).addTo(layer);
    // Fahrtlinie mit Richtungspfeilen: Start -> Bojen/Tore -> Ziel (Ziellinie oder zurueck zur Startlinie)
    if (window.RouteLine) RouteLine.draw(layer, { line: lineDraft.a && lineDraft.b ? lineDraft : null, finishLine: f && f.a && f.b ? f : null, marks: courseDraft.marks, laps: $('cs-laps').value, lapMode: $('cs-mode').value });
    detectedMarks.filter((m) => !m.approx && !m.exact).forEach((m, i) => {
      L.circleMarker([m.lat, m.lon], { radius: 6, color: '#3ba7ff', fillOpacity: 0.9 }).bindTooltip(`erkannt (${m.n} Rundungen)`, { direction: 'bottom' }).addTo(layer);
    });
    const all = pts.map((k) => [lineDraft[k].lat, lineDraft[k].lon]).concat(courseDraft.marks.map((m) => (m.a ? [m.a.lat, m.a.lon] : [m.lat, m.lon])));
    if (all.length && !drawLine.fitted) { drawLine.fitted = true; map.fitBounds(all, { maxZoom: 17, padding: [30, 30] }); }
  }
  $('lbl-toggle').checked = RouteLine.labelsOn();
  $('lbl-toggle').addEventListener('change', () => { RouteLine.setLabels($('lbl-toggle').checked); drawLine(); });
  ['cs-laps', 'cs-mode'].forEach((id) => $(id).addEventListener('input', () => drawLine()));
  function renderLineControls() {
    const opts = '<option value="">Tracker-Position...</option>' + trackers
      .filter((t) => t.latest).map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
    $('line-controls').innerHTML = ['a', 'b', 'mark'].map((k) => `
      <div class="row" data-k="${k}">
        <div style="min-width:190px">${LABEL[k]}</div>
        <input type="text" class="coord line-c" value="${lineDraft[k] ? esc(Coords.format(lineDraft[k])) : ''}"
          placeholder="${k === 'mark' ? 'leer = erste Boje des Kurses' : '46.8419, 10.5130'}" style="min-width:250px;flex:1" />
        <button class="secondary pick">Auf Karte klicken</button>
        <select class="from-tracker">${opts}</select>
      </div>`).join('');
    $('line-controls').querySelectorAll('.row').forEach((row) => {
      const k = row.dataset.k;
      const input = row.querySelector('.line-c');
      input.addEventListener('change', () => {
        if (!input.value.trim()) { lineDraft[k] = null; input.style.borderColor = ''; drawLine(); return; }
        const c = Coords.parse(input.value);
        if (!c) { input.style.borderColor = 'var(--danger)'; $('line-msg').textContent = 'Koordinate nicht lesbar - Beispiele: 46.8419, 10.5130 oder 46°50.514\' N, 10°30.780\' E'; return; }
        input.style.borderColor = '';
        $('line-msg').textContent = '';
        lineDraft[k] = c;
        input.value = Coords.format(c);
        drawLine();
      });
      row.querySelector('.pick').addEventListener('click', () => { picking = k; $('line-msg').textContent = `Klick auf die Karte setzt: ${LABEL[k]}`; focusMap(); });
      row.querySelector('.from-tracker').addEventListener('change', (e) => {
        const t = trackers.find((x) => x.id === e.target.value);
        if (t && t.latest) { lineDraft[k] = { lat: t.latest.lat, lon: t.latest.lon }; renderLineControls(); drawLine(); }
      });
    });
  }
  map.on('click', (e) => {
    if (picking === 'course') {
      courseDraft.marks.push({ lat: e.latlng.lat, lon: e.latlng.lng });
      renderCourse(); drawLine();   // Modus bleibt aktiv: weitere Boje setzen, "Boje auf Karte setzen" nochmals klicken beendet ihn
      return;
    }
    if (picking && picking.startsWith('gate-')) {               // Tor als Bahnmarke: Marke A oder B per Klick
      $(picking).value = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`;
      const next = picking === 'gate-a' ? 'gate-b' : null;     // nach A gleich B anbieten
      picking = next;
      $('course-msg').textContent = next ? 'A gesetzt - jetzt Marke B auf die Karte klicken.' : 'Beide Marken gesetzt - "Tor hinzufuegen" druecken.';
      drawLine();
      return;
    }
    if (picking && picking.startsWith('fl-')) {                 // Ziellinie (Langstrecke): Marke A, B oder Referenz per Klick
      $(picking).value = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`;
      picking = null; flDirty = true;
      $('fl-msg').textContent = 'Gesetzt. Noch "Ziellinie speichern" druecken.';
      drawLine();
      return;
    }
    if (!picking) return;
    lineDraft[picking] = { lat: e.latlng.lat, lon: e.latlng.lng };
    picking = null;
    $('line-msg').textContent = '';
    renderLineControls(); drawLine();
  });

  // ---------- Kurs (Bojen) ----------
  function renderCourse() {
    const list = $('course-list');
    const n = courseDraft.marks.length;
    const ctl = (i) => `
          <button class="secondary up" ${i === 0 ? 'disabled' : ''}>&uarr;</button>
          <button class="secondary down" ${i === n - 1 ? 'disabled' : ''}>&darr;</button>
          <button class="danger del">&times;</button>`;
    list.innerHTML = n
      ? courseDraft.marks.map((m, i) => (m.a ? `
        <div class="row" data-i="${i}">
          <div style="min-width:70px"><b>Tor ${i + 1}</b></div>
          <input type="text" class="coord gate-c" data-end="a" value="${esc(Coords.format(m.a))}" style="min-width:210px;flex:1" />
          <input type="text" class="coord gate-c" data-end="b" value="${esc(Coords.format(m.b))}" style="min-width:210px;flex:1" />
          ${ctl(i)}
          <span class="hint">Durchfahrt zwischen A und B zaehlt</span>
        </div>` : `
        <div class="row" data-i="${i}">
          <div style="min-width:70px"><b>Boje ${i + 1}</b></div>
          <input type="text" class="coord course-c" value="${esc(Coords.format(m))}" style="min-width:250px;flex:1" />
          <select class="mark-rounding" style="width:auto" title="Auf welcher Seite die Boje gelassen werden muss (Langstrecke: wird geprueft, Abweichung = Warnung)">
            <option value="" ${m.rounding ? '' : 'selected'}>Seite: beliebig</option>
            <option value="port" ${m.rounding === 'port' ? 'selected' : ''}>an Backbord lassen (gegen den Uhrzeigersinn)</option>
            <option value="starboard" ${m.rounding === 'starboard' ? 'selected' : ''}>an Steuerbord lassen (im Uhrzeigersinn)</option>
          </select>
          ${ctl(i)}
          <span class="hint">${esc(Coords.formatDM(m))}</span>
        </div>`)).join('')
      : '<p class="hint">Noch keine Boje.</p>';
    list.querySelectorAll('.row').forEach((row) => {
      const i = Number(row.dataset.i);
      const bad = (input, label) => { input.style.borderColor = 'var(--danger)'; $('course-msg').textContent = `${label}: Koordinate nicht lesbar.`; };
      const single = row.querySelector('.course-c');
      if (single) {
        single.addEventListener('change', () => {
          const c = Coords.parse(single.value);
          if (!c) return bad(single, `Boje ${i + 1}`);
          courseDraft.marks[i] = courseDraft.marks[i].rounding ? { ...c, rounding: courseDraft.marks[i].rounding } : c; courseDraft.exact = true;
          $('course-msg').textContent = '';
          renderCourse(); drawLine();
        });
        row.querySelector('.mark-rounding').addEventListener('change', (e) => {
          const { rounding, ...rest } = courseDraft.marks[i];
          courseDraft.marks[i] = e.target.value ? { ...rest, rounding: e.target.value } : rest;
          drawLine();
        });
      }
      row.querySelectorAll('.gate-c').forEach((input) => {
        input.addEventListener('change', () => {
          const c = Coords.parse(input.value);
          if (!c) return bad(input, `Tor ${i + 1}`);
          courseDraft.marks[i] = { ...courseDraft.marks[i], [input.dataset.end]: c }; courseDraft.exact = true;
          $('course-msg').textContent = '';
          renderCourse(); drawLine();
        });
      });
      row.querySelector('.up').addEventListener('click', () => { [courseDraft.marks[i - 1], courseDraft.marks[i]] = [courseDraft.marks[i], courseDraft.marks[i - 1]]; renderCourse(); drawLine(); });
      row.querySelector('.down').addEventListener('click', () => { [courseDraft.marks[i + 1], courseDraft.marks[i]] = [courseDraft.marks[i], courseDraft.marks[i + 1]]; renderCourse(); drawLine(); });
      row.querySelector('.del').addEventListener('click', () => { courseDraft.marks.splice(i, 1); renderCourse(); drawLine(); });
    });
    $('course-radius').value = courseDraft.radiusM;
    $('course-exact').checked = courseDraft.exact;
    // Erkannte Bojen koennen uebernommen werden, wenn es genau so viele gibt wie gezeichnete (und kein Tor dabei ist)
    const found = detectedMarks.filter((m) => !m.approx && !m.exact);
    $('course-adopt').style.display = found.length && found.length === n && !courseDraft.marks.some((m) => m.a) ? '' : 'none';
  }
  ['gate-a', 'gate-b'].forEach((id) => $(id).addEventListener('input', () => drawLine()));
  document.querySelectorAll('.gate-pick').forEach((btn) => btn.addEventListener('click', () => {
    picking = btn.dataset.k;
    focusMap();
    $('course-msg').textContent = `Klick auf die Karte setzt: Tor Marke ${picking === 'gate-a' ? 'A' : 'B'}.`;
  }));
  $('gate-add').addEventListener('click', () => {
    const a = Coords.parse($('gate-a').value);
    const b = Coords.parse($('gate-b').value);
    if (!a || !b) { $('course-msg').textContent = 'Tor: beide Koordinaten (Marke A und B) eingeben - Beispiel: 46.8419, 10.5130'; return; }
    if (courseDraft.marks.length >= 20) { $('course-msg').textContent = 'Hoechstens 20 Eintraege.'; return; }
    courseDraft.marks.push({ a, b });
    courseDraft.exact = true;
    $('gate-a').value = ''; $('gate-b').value = '';
    $('course-msg').textContent = '';
    renderCourse(); drawLine();
  });
  $('course-coord-add').addEventListener('click', () => {
    const c = Coords.parse($('course-coord').value);
    if (!c) { $('course-msg').textContent = 'Koordinate nicht lesbar - Beispiele: 46.8419, 10.5130 oder 46°50.514\' N, 10°30.780\' E'; return; }
    if (courseDraft.marks.length >= 20) { $('course-msg').textContent = 'Hoechstens 20 Bojen.'; return; }
    courseDraft.marks.push(c);
    courseDraft.exact = true;         // von Hand eingegebene Koordinaten gelten als exakt (Haekchen kann entfernt werden)
    $('course-coord').value = '';
    $('course-msg').textContent = '';
    renderCourse(); drawLine();
  });
  $('course-coord').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('course-coord-add').click(); });
  $('course-bulk-btn').addEventListener('click', () => {
    const marks = [];
    const errors = [];
    $('course-bulk').value.split(/\r?\n/).forEach((line, i) => {
      if (!line.trim()) return;
      if (line.includes('|')) {                       // Tor: "Marke A | Marke B"
        const [pa, pb] = line.split('|').map((x) => Coords.parse(x));
        if (pa && pb) marks.push({ a: pa, b: pb }); else errors.push(i + 1);
      } else {
        // Umrundungsrichtung am Zeilenende: "@P" = an Backbord lassen, "@S" = an Steuerbord lassen
        const m = line.match(/\s*@([PS])\s*$/i);
        const c = Coords.parse(m ? line.slice(0, m.index) : line);
        if (c) marks.push(m ? { ...c, rounding: m[1].toUpperCase() === 'P' ? 'port' : 'starboard' } : c); else errors.push(i + 1);
      }
    });
    if (errors.length) { $('course-msg').textContent = `Zeile(n) nicht lesbar: ${errors.join(', ')}`; return; }
    if (!marks.length) { $('course-msg').textContent = 'Keine Koordinaten gefunden.'; return; }
    courseDraft.marks = marks.slice(0, 20);
    courseDraft.exact = true;
    $('course-bulk').value = '';
    $('course-msg').textContent = `${courseDraft.marks.length} Eintrag/Eintraege uebernommen - bitte pruefen und "Kurs speichern" klicken.`;
    renderCourse(); drawLine();
  });
  $('course-exact').addEventListener('change', () => { courseDraft.exact = $('course-exact').checked; });
  $('course-adopt').addEventListener('click', () => {
    const found = detectedMarks.filter((m) => !m.approx && !m.exact);
    courseDraft.marks = found.map((m) => ({ lat: m.lat, lon: m.lon }));
    courseDraft.exact = true;
    $('course-msg').textContent = 'Erkannte Positionen uebernommen - bitte pruefen und "Kurs speichern" klicken.';
    renderCourse(); drawLine();
  });
  $('course-add').addEventListener('click', () => {
    picking = picking === 'course' ? null : 'course';
    if (picking) focusMap();
    $('course-msg').textContent = picking === 'course' ? 'Klicke nacheinander auf die Karte: eine Boje pro Klick (Fahrtreihenfolge). Nochmals klicken beendet.' : '';
  });
  $('course-undo').addEventListener('click', () => { courseDraft.marks.pop(); renderCourse(); drawLine(); });
  $('course-clear').addEventListener('click', () => { courseDraft.marks = []; renderCourse(); drawLine(); });
  $('course-radius').addEventListener('change', () => { courseDraft.radiusM = parseFloat($('course-radius').value) || 250; });
  $('course-save').addEventListener('click', guard(async () => {
    courseDraft.radiusM = parseFloat($('course-radius').value) || 250;
    await api('/api/admin/course', 'PUT', { marks: courseDraft.marks.length ? courseDraft.marks : null, radiusM: courseDraft.radiusM, exact: courseDraft.exact });
    $('course-msg').textContent = courseDraft.marks.length ? 'Kurs gespeichert. Gilt fuer neue Wettfahrten bzw. nach "Linie & Kurs uebernehmen".' : 'Kurs geloescht.';
    await load();
  }));

  // Import: GPX oder GeoJSON -> Punkte; Strecken werden auf die Eckpunkte vereinfacht (Douglas-Peucker, 20 m)
  function simplify(points, epsM) {
    if (points.length < 3) return points;
    const k = Math.cos((points[0].lat * Math.PI) / 180);
    const xy = points.map((p) => ({ x: p.lon * 111320 * k, y: p.lat * 110574 }));
    const keep = new Array(points.length).fill(false);
    keep[0] = keep[points.length - 1] = true;
    const stack = [[0, points.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      let maxD = 0; let idx = -1;
      for (let i = a + 1; i < b; i += 1) {
        const dx = xy[b].x - xy[a].x; const dy = xy[b].y - xy[a].y;
        const len = Math.hypot(dx, dy) || 1;
        const d = Math.abs(dx * (xy[a].y - xy[i].y) - (xy[a].x - xy[i].x) * dy) / len;
        if (d > maxD) { maxD = d; idx = i; }
      }
      if (maxD > epsM && idx > 0) { keep[idx] = true; stack.push([a, idx], [idx, b]); }
    }
    return points.filter((_, i) => keep[i]);
  }
  function parsePoints(text, name) {
    const lower = name.toLowerCase();
    if (lower.endsWith('.gpx') || text.trim().startsWith('<')) {
      const doc = new DOMParser().parseFromString(text, 'application/xml');
      const pick = (sel) => [...doc.querySelectorAll(sel)].map((n) => ({ lat: parseFloat(n.getAttribute('lat')), lon: parseFloat(n.getAttribute('lon')) }));
      const rte = pick('rtept'); if (rte.length) return { points: rte, path: true };
      const trk = pick('trkpt'); if (trk.length) return { points: trk, path: true };
      return { points: pick('wpt'), path: false };
    }
    const gj = JSON.parse(text);
    const feats = gj.type === 'FeatureCollection' ? gj.features : gj.type === 'Feature' ? [gj] : [{ geometry: gj }];
    const line = []; const pts = [];
    for (const f of feats) {
      const g = f.geometry || {};
      if (g.type === 'LineString') g.coordinates.forEach((c) => line.push({ lat: c[1], lon: c[0] }));
      else if (g.type === 'MultiLineString') g.coordinates.forEach((l) => l.forEach((c) => line.push({ lat: c[1], lon: c[0] })));
      else if (g.type === 'Point') pts.push({ lat: g.coordinates[1], lon: g.coordinates[0] });
      else if (g.type === 'MultiPoint') g.coordinates.forEach((c) => pts.push({ lat: c[1], lon: c[0] }));
    }
    return line.length ? { points: line, path: true } : { points: pts, path: false };
  }
  $('course-file').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const { points, path } = parsePoints(await file.text(), file.name);
      let marks = points.filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon));
      if (path) {
        marks = simplify(marks, 20);
        if ($('course-trim').checked && marks.length > 2) marks = marks.slice(1, -1);
      }
      if (!marks.length) throw new Error('Keine Punkte gefunden');
      courseDraft.marks = marks.slice(0, 20);
      renderCourse(); drawLine();
      $('course-msg').textContent = `${courseDraft.marks.length} Boje(n) aus der Datei uebernommen - bitte pruefen und "Kurs speichern" klicken.`;
    } catch (err) {
      $('course-msg').textContent = `Import fehlgeschlagen: ${err.message}`;
    }
    e.target.value = '';
  });
  $('line-save').addEventListener('click', guard(async () => {
    // Ohne eigene Referenz-Tonne bestimmt die erste Boje des Kurses die Kursseite
    const payload = { a: lineDraft.a, b: lineDraft.b, mark: lineDraft.mark || courseDraft.marks[0] };
    await api('/api/admin/line', 'PUT', payload);
    $('line-msg').textContent = 'Gespeichert. Gilt fuer Wettfahrten ab dem naechsten Start.' + (lineDraft.mark ? '' : ' (Kursseite = erste Boje des Kurses)');
    await load();
  }));

  // ---------- Wettfahrten ----------
  let handicapFormBound = false;
  /** Auswahl "Wertungssystem" im Formular "Wettfahrt anlegen" fuellen (einmal verdrahten; eine getroffene Auswahl bleibt beim Nachladen). */
  function renderHandicapForm() {
    const keepSys = $('race-hc').value || 'dsv';
    const keepList = $('race-hclist').value || 'dsv';
    $('race-hc').innerHTML = sysOptions(keepSys);
    $('race-hclist').innerHTML = listOptions(keepList);
    if (!handicapFormBound) { bindHandicap($('race-hc').closest('.row'), $('race-hc-note')); handicapFormBound = true; }
  }

  function renderRaceGroups() {
    const ev = curEv();
    const gs = (ev && ev.groups) || [];
    $('race-group-field').style.display = gs.length ? '' : 'none';
    const keep = $('race-group').value;
    $('race-group').innerHTML = `<option value="">alle Boote des Events</option>${gs.map((g) => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('')}`;
    if (gs.some((g) => g.id === keep)) $('race-group').value = keep;
  }
  $('race-group').addEventListener('change', () => {
    const ev = curEv();
    const g = ev && (ev.groups || []).find((x) => x.id === $('race-group').value);
    if (g && g.courseId) $('race-course').value = g.courseId;
  });
  $('race-create').addEventListener('click', guard(async () => {
    const startTs = fromLocalInput($('race-start').value);
    await api('/api/admin/races', 'POST', {
      name: $('race-name').value, courseId: $('race-course').value || undefined, laps: $('race-laps').value, cutoffMinutes: $('race-cutoff').value, lapMode: $('race-mode').value, startOnExtension: $('race-ext').checked, auto: $('race-auto').checked, startTs: $('race-auto').checked ? undefined : (startTs || undefined),
      handicap: readHandicap($('race-hc').closest('.row')),
      eventId: curEvent || null,
      groupId: $('race-group').value || undefined
    });
    $('race-name').value = '';
    $('race-start').value = '';
    await load();
  }));

  let results = {};
  const openRows = new Set(); // aufgeklappte Korrektur-Formulare bleiben beim Auto-Refresh offen

  const PHASE = { WAIT: 'wartet auf Start', STARTING: 'Start erkannt (noch nicht endgueltig)', RACING: 'laeuft', DONE: 'beendet' };
  /** Automatisch erkannte Startzeit und Ende je Klasse (aus dem Spielstand der Wettfahrt). */
  function autoClassRows(r) {
    const rows = (r.classes || []).map((c) => `<div class="hint">${esc(c.name)}: ${esc(PHASE[c.phase] || c.phase)}${c.startTs ? ` · Start ${fmtClock(c.startTs)} (${c.startBoats} Boot${c.startBoats === 1 ? '' : 'e'} im Pulk${c.early ? `, ${c.early} frueher gequert` : ''})` : ''}${c.endTs ? ` · Ende ${fmtClock(c.endTs)} (${esc(c.endReason)})` : ''}</div>`);
    return rows.join('') || '<div class="hint">Keine Boote registriert.</div>';
  }

  function raceCard(r) {
    const res = results[r.id];
    const started = r.startTs != null;
    const head = `
      <div class="row">
        <div style="font-weight:700;font-size:1.05rem">${esc(r.name)}</div>
        <span class="badge">${r.laps} Runden</span>
        ${r.courseName ? `<span class="badge">${esc(r.courseName)}</span>` : ''}${r.groupId && curEv() && (curEv().groups || []).find((g) => g.id === r.groupId) ? ` <span class="badge">${esc(curEv().groups.find((g) => g.id === r.groupId).name)}</span>` : ''}
        ${r.official ? '<span class="badge official">OFFIZIELL</span>' : '<span class="badge warn">vorlaeufig</span>'}
        ${r.auto ? '<span class="badge">automatischer Start</span>' : ''}
        ${r.handicap ? `<span class="badge ${r.handicap.provisional ? 'warn' : ''}" title="${esc(r.handicap.note || '')}">${esc(r.handicap.label)}</span>` : ''}
        ${started ? `<span class="badge">Start ${fmtClock(r.startTs)}</span>` : `<span class="badge">${r.auto ? 'wartet auf Start' : 'nicht gestartet'}</span>`}
      </div>
      ${r.auto ? autoClassRows(r) : ''}`;
    const controls = r.official ? '' : `
      <div class="row">
        <button class="start-now">Startsignal JETZT</button>
        <div class="field"><label>oder Startzeit (sekundengenau)</label>
          <input type="datetime-local" step="1" class="start-at" value="${started ? toLocalInput(r.startTs) : ''}" /></div>
        <button class="secondary start-set">Startzeit setzen</button>
        ${started ? '<button class="secondary start-clear">Start loeschen</button>' : ''}
        <button class="danger race-del">Wettfahrt loeschen</button>
      </div>`;
    const settings = r.official ? '' : `
      <div class="row">
        <div class="field"><label>Runden</label><input type="number" class="rc-laps" min="1" max="10" value="${r.laps}" style="width:70px" ${r.lapMode === 'distance' ? 'disabled' : ''} /></div>
        <div class="field"><label>Zielschluss (Min. nach Start)</label><input type="number" class="rc-cutoff" min="10" max="1440" value="${r.cutoffMinutes}" style="width:90px" /></div>
        <div class="field"><label>Linie pro Runde</label>
          <select class="rc-mode" style="width:auto"><option value="loop" ${r.lapMode === 'loop' ? 'selected' : ''}>immer gleiche Richtung (Rundkurs)</option>
            <option value="bounce" ${r.lapMode === 'bounce' ? 'selected' : ''}>hin und zurueck (gegenlaeufig)</option>
            <option value="distance" ${r.lapMode === 'distance' ? 'selected' : ''}>Langstrecke: Start - Bojen - Ziel</option></select></div>
        <label style="margin:0"><input type="checkbox" class="rc-ext" ${r.startOnExtension === true ? 'checked' : ''} /> Erster Start darf in der Verlaengerung der Linie liegen</label>
        <span class="rc-hc row" style="margin:0">
          <span class="field"><label>Wertungssystem</label><select class="hc-sys" style="width:auto">${sysOptions((r.handicap || {}).system || 'dsv')}</select></span>
          <span class="field"><label>Faktor</label><input type="number" class="hc-factor" min="0.01" step="any" value="${(r.handicap || {}).factor ?? 100}" style="width:80px" /></span>
          <span class="field hc-list-field" style="display:none"><label>Zahlen aus Liste</label><select class="hc-list" style="width:auto">${listOptions((r.handicap || {}).list || 'dsv')}</select></span>
        </span>
        <button class="secondary rc-save">Speichern</button>
        <button class="secondary rc-geo" title="Setzt Linie und Kurs dieser Wettfahrt auf die aktuell gespeicherten Werte">Linie &amp; Kurs aktuell uebernehmen</button>
        ${r.hasLine ? '' : '<span class="warn-text">keine Linie gespeichert</span>'}
        ${r.hasCourse ? '' : '<span class="warn-text">kein Kurs: keine Live-Rangliste</span>'}
      </div>`;
    const links = started ? `<div class="row" style="margin-top:0.4rem"><span class="hint">Positionen dieser Wettfahrt:</span>
        <a href="/api/admin/export/tracks.csv?race=${r.id}" style="color:var(--accent)">CSV</a>
        <a href="/api/admin/export/tracks.gpx?race=${r.id}" style="color:var(--accent)">GPX</a>
        <a href="/live.html?race=${r.id}" style="color:var(--accent)">Live-Rangliste</a></div>` : '';
    let table = '';
    if (res && res.entries.length) {
      table = `<div class="tbl-scroll"><table class="results"><thead><tr><th>Rang</th><th>Boot</th><th>Klasse / YS</th><th>Status</th>
        <th>Runden</th><th>Gesegelt</th><th>Berechnet</th><th></th></tr></thead><tbody>
        ${res.entries.map((e) => entryRows(r, e)).join('')}</tbody></table></div>`;
    } else if (started) {
      table = '<p class="hint">Keine registrierten Boote.</p>';
    }
    const footer = `<div class="row" style="margin-top:0.6rem">
        ${started ? `<button class="${r.official ? 'secondary' : ''} official-toggle">${r.official ? 'Freigabe zuruecknehmen' : 'Ergebnis offiziell freigeben'}</button>
        <a href="/api/races/${r.id}/results.csv" style="color:var(--accent)">CSV</a>` : ''}
        ${res && res.race && res.race.frozenAt ? `<span class="hint">Teilnehmer und Yardstickzahlen eingefroren seit ${esc(new Date(res.race.frozenAt).toLocaleString('de-CH'))}</span>` : ''}
      </div>`;
    return `<div class="card" data-race="${r.id}" style="background:var(--panel-2)">${head}${controls}${settings}${table}${footer}${links}</div>`;
  }

  // Datenqualitaet (server/quality.js): Ampel + Kennzahlen fuer die Wettfahrtleitung. Die Gruende stehen bei gelb/rot schon als Satz
  // in den Warnungen; hier zusaetzlich im Tooltip und die nackten Zahlen, damit man selbst beurteilen kann. Nur Hinweis, keine Streichung.
  const Q_TXT = { ok: 'gruen', warn: 'gelb', bad: 'rot' };
  const Q_SRC = { tracker: 'LoRa/T-Beam', handy: 'Handy', gemischt: 'gemischt' };
  function qualityHtml(q) {
    if (!q) return '';
    const m = q.metrics || {};
    const n1 = (v, unit) => (v == null ? '–' : `${String(Math.round(v * 10) / 10).replace('.', ',')} ${unit}`);
    const facts = [
      q.source ? `Quelle ${Q_SRC[q.source] || q.source}` : null,
      `Takt ${n1(m.rateSec, 's')}`,
      `Luecke max ${n1(m.maxGapSec, 's')}`,
      m.gapAtEventsSec != null ? `an Ereignissen ${n1(m.gapAtEventsSec, 's')}${m.gapAtEventLabel ? ` (${m.gapAtEventLabel})` : ''}` : null,
      `Genauigkeit ${n1(m.medianAccuracyM, 'm')}`,
      m.droppedShare != null ? `verworfen ${Math.round(m.droppedShare * 100)} %${m.dropped && m.dropped.shadow ? ` (davon Zweitquelle ${m.dropped.shadow})` : ''}` : null
    ].filter(Boolean).join(' · ');
    const tip = `Datenqualitaet ${Q_TXT[q.level]}${q.reasons.length ? `\n${q.reasons.join('\n')}` : ''}`;
    return `<div class="hint"><span class="q-dot q-${q.level}" title="${esc(tip)}"></span>Daten ${Q_TXT[q.level]}: ${esc(facts)}</div>`;
  }

  // Bootsbezeichnung ohne doppelte Segelnummer (selbst angemeldete Tracker heissen schon "SUI 7 Anna")
  const boatLabel = (e) => { const n = String(e.name || ''), s = String(e.sailNo || ''); return !s ? n : n.startsWith(s) ? n : `${s} ${n}`.trim(); };

  function entryRows(r, e) {
    const unc = e.uncertaintyMs != null ? ` ±${(e.uncertaintyMs / 2000).toFixed(1)}s` : '';
    const key = `${r.id}:${e.trackerId}`;
    const lapTxt = e.laps.length ? e.laps.map((l) => fmtDur(l.lapSeconds)).join(' / ') : '–';
    const warn = e.warnings.length ? `<div class="warn-text">${e.warnings.map(esc).join('<br>')}</div>` : '';
    const note = e.note ? `<div class="hint">${esc(e.note)}</div>` : '';
    const edit = r.official ? '' : `<a href="#" class="edit" data-key="${key}" style="color:var(--accent)">korrigieren</a>`;
    const ov = r.overrides[e.trackerId] || {};
    const form = openRows.has(key) && !r.official ? `<tr><td colspan="8"><div class="row" data-t="${e.trackerId}">
        <div class="field"><label>Status</label><select class="ov-status"><option value="">(automatisch)</option>
          ${STATUS.map((s) => `<option ${ov.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Zielzeit manuell</label><input type="datetime-local" step="1" class="ov-finish" value="${ov.finishTs ? toLocalInput(ov.finishTs) : ''}" /></div>
        <div class="field"><label>Zeitstrafe (s, auf berechnete Zeit)</label><input type="number" class="ov-pen" min="0" value="${ov.penaltySec || ''}" style="width:90px" /></div>
        <div class="field"><label>Bemerkung</label><input type="text" class="ov-note" value="${esc(ov.note)}" /></div>
        <button class="ov-save">Speichern</button></div></td></tr>` : '';
    return `<tr>
      <td class="num"><b>${e.rank ?? ''}</b></td>
      <td>${esc(boatLabel(e))}<div class="hint">${esc(e.helm)}${(e.helm || (e.name && e.name !== e.sailNo)) ? ` <a href="#" class="rm-name" data-t="${esc(e.trackerId)}" title="Datenschutz: Namen der Steuerperson auf Wunsch aus allen Ergebnissen dieses Boots entfernen (Segelnummer, Rang und Zeiten bleiben)" style="color:var(--muted)">Name entfernen</a>` : ''}</div>${e.marks ? `<div class="hint">Bojen: ${e.marks.map((m) => `${m.n}${m.ts ? (m.wrongSide ? ' ⚠' : ' ✓') : ' ✗'}`).join(' · ')}</div>` : ''}${qualityHtml(e.quality)}${warn}${note}</td>
      <td>${esc(e.className)} / ${e.yardstick != null ? e.yardstick : '<span class="warn-text">fehlt</span>'}</td>
      <td><span class="badge">${e.status}</span></td>
      <td class="num hint">${lapTxt}</td>
      <td class="num">${fmtDur(e.elapsedSec)}<span class="hint">${unc}</span></td>
      <td class="num"><b>${fmtDur(e.correctedSec)}</b>${e.penaltySec ? `<div class="hint">+${e.penaltySec}s Strafe</div>` : ''}</td>
      <td>${edit}</td></tr>${form}`;
  }

  function renderRaces() {
    const mine = regatta.races.filter((r) => inCur(r.eventId));
    $('races').innerHTML = mine.length ? mine.slice().reverse().map(raceCard).join('') : `<p class="hint">Noch keine Wettfahrt${curEvent ? ' in diesem Event' : ' ohne Event'}.</p>`;
    $('races').querySelectorAll('[data-race]').forEach((card) => {
      const id = card.dataset.race;
      const on = (sel, fn) => { const el = card.querySelector(sel); if (el) el.addEventListener('click', guard(fn)); };
      const hcBox = card.querySelector('.rc-hc');
      if (hcBox) bindHandicap(hcBox, null);
      on('.start-now', async () => { await api(`/api/admin/races/${id}/start`, 'POST', {}); await load(); });
      on('.start-set', async () => {
        const ts = fromLocalInput(card.querySelector('.start-at').value);
        if (!ts) throw new Error('Startzeit waehlen');
        await api(`/api/admin/races/${id}/start`, 'POST', { ts }); await load();
      });
      on('.start-clear', async () => { await api(`/api/admin/races/${id}/clear-start`, 'POST'); await load(); });
      on('.rc-save', async () => {
        await api(`/api/admin/races/${id}`, 'PATCH', { laps: card.querySelector('.rc-laps').value, cutoffMinutes: card.querySelector('.rc-cutoff').value, lapMode: card.querySelector('.rc-mode').value, startOnExtension: card.querySelector('.rc-ext').checked, handicap: readHandicap(card.querySelector('.rc-hc')) });
        await load();
      });
      on('.rc-geo', async () => {
        if (!confirm('Linie und Kurs dieser Wettfahrt auf die aktuell gespeicherten Werte setzen?')) return;
        await api(`/api/admin/races/${id}/apply-geometry`, 'POST', {});
        await load();
      });
      on('.race-del', async () => { if (confirm('Wettfahrt wirklich loeschen?')) { await api(`/api/admin/races/${id}`, 'DELETE'); await load(); } });
      on('.official-toggle', async () => {
        const r = regatta.races.find((x) => x.id === id);
        if (!r.official && !confirm('Ergebnis offiziell freigeben? Danach ist es gesperrt; Teilnehmer, Klassen und Yardstickzahlen werden eingefroren (spaetere Aenderungen an der Liste wirken nicht mehr auf diese Wettfahrt).')) return;
        if (r.official && !confirm('Freigabe zuruecknehmen? Die eingefrorenen Zahlen werden verworfen; danach rechnet die Wettfahrt wieder mit dem aktuellen Stand der Klassen-Liste.')) return;
        await api(`/api/admin/races/${id}/official`, 'POST', { official: !r.official }); await load();
      });
      card.querySelectorAll('.edit').forEach((a) => a.addEventListener('click', (e) => {
        e.preventDefault();
        openRows.has(a.dataset.key) ? openRows.delete(a.dataset.key) : openRows.add(a.dataset.key);
        renderRaces();
      }));
      card.querySelectorAll('.rm-name').forEach((a) => a.addEventListener('click', guard(async (ev) => {
        ev.preventDefault();
        if (!confirm('Namen der Steuerperson aus allen Ergebnissen dieses Boots entfernen? Segelnummer, Klasse, Rang und Zeiten bleiben. Das lässt sich nicht rückgängig machen.')) return;
        await api(`/api/admin/races/${id}/remove-name`, 'POST', { trackerId: a.dataset.t });
        await load();
      })));
      card.querySelectorAll('.ov-save').forEach((b) => b.addEventListener('click', guard(async () => {
        const row = b.closest('.row');
        await api(`/api/admin/races/${id}/override/${row.dataset.t}`, 'PUT', {
          status: row.querySelector('.ov-status').value || undefined,
          finishTs: fromLocalInput(row.querySelector('.ov-finish').value) || undefined,
          penaltySec: parseFloat(row.querySelector('.ov-pen').value) || undefined,
          note: row.querySelector('.ov-note').value || undefined
        });
        openRows.delete(`${id}:${row.dataset.t}`);
        await load();
      })));
    });
  }

  // ---------- Cup (Bestzeit ueber Wochen auf festem Kurs) ----------
  let cupResults = {};
  const openCupBoats = new Set();   // aufgeklappte Fahrtenlisten (bleiben beim Auto-Refresh offen)
  let cupFormBound = false;
  const fmtDay = (ts) => (ts ? new Date(ts).toLocaleString('de-CH', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : '–');
  const CUP_STATUS = ['DSQ', 'RET', 'DNC'];

  function renderCupForm() {
    const keepSys = $('cup-hc').value || 'dsv';
    const keepList = $('cup-hclist').value || 'dsv';
    $('cup-hc').innerHTML = sysOptions(keepSys);
    $('cup-hclist').innerHTML = listOptions(keepList);
    if (!cupFormBound) { bindHandicap($('cup-form'), $('cup-hc-note')); cupFormBound = true; }
    const list = regatta.courses || [];
    const keep = $('cup-course').value;
    $('cup-course').innerHTML = list.map((c) => `<option value="${esc(c.id)}">${esc(courseLabel(c))}</option>`).join('');
    $('cup-course').value = list.some((c) => c.id === keep) ? keep : regatta.activeCourseId;
    setCupTestLink();
    document.querySelectorAll('.ret-days').forEach((el) => { el.textContent = retentionDays; });
    const ev = curEv();
    if (ev && !$('cup-from').value && ev.startDate) $('cup-from').value = ev.startDate;
    if (ev && !$('cup-to').value && ev.endDate) $('cup-to').value = ev.endDate;
  }
  // Link zum Testspiel zeigt immer auf den gerade gewaehlten Kurs
  function setCupTestLink() {
    const id = $('cup-course').value || regatta.activeCourseId;
    $('cup-test').href = id ? `/cupspiel.html?course=${encodeURIComponent(id)}` : '/cupspiel.html';
  }
  $('cup-course').addEventListener('change', () => {
    const c = (regatta.courses || []).find((x) => x.id === $('cup-course').value);
    if (c) $('cup-minrun').value = c.minLapSeconds || 120;
    setCupTestLink();
  });
  $('cup-create').addEventListener('click', guard(async () => {
    await api('/api/admin/cups', 'POST', {
      name: $('cup-name').value, courseId: $('cup-course').value || undefined, fromDate: $('cup-from').value, toDate: $('cup-to').value,
      minRunSeconds: $('cup-minrun').value,
      handicap: readHandicap($('cup-form')), eventId: curEvent || null
    });
    $('cup-name').value = '';
    await load();
  }));

  function cupRunRows(c, e) {
    const key = `${c.id}:${e.trackerId}`;
    if (!openCupBoats.has(key)) return '';
    const runs = e.runs.map((r) => `<tr class="${r.struck ? 'hint' : ''}">
        <td>${r.nr ? `<b>Fahrt ${r.nr}</b> ` : ''}${r.best ? '<b>beste</b>' : ''}${r.struck ? 'gestrichen' : ''}<div class="hint">${r.direction === 'rueckwaerts' ? 'rückwärts' : 'vorwärts'}</div></td>
        <td>${esc(fmtDay(r.startTs))}<div class="hint">Ziel ${esc(fmtClock(r.finishTs))}</div></td>
        <td class="num">${r.struck ? `<s>${fmtDur(r.elapsedSec)}</s>` : fmtDur(r.elapsedSec)}<span class="hint"> ±${(r.uncertaintyMs / 2000).toFixed(1)}s</span></td>
        <td class="num">${fmtDur(r.correctedSec)}</td>
        <td>${r.warnings.length ? `<div class="warn-text">${r.warnings.map(esc).join('<br>')}</div>` : ''}${r.strikeNote ? `<div class="hint">${esc(r.strikeNote)}</div>` : ''}</td>
        <td>${c.official ? '' : r.struck
          ? `<button class="secondary cup-unstrike" data-run="${esc(r.id)}">wieder zählen</button>`
          : `<input type="text" class="cup-note" placeholder="Grund" style="width:140px" /> <button class="secondary cup-strike" data-run="${esc(r.id)}">streichen</button>`}</td></tr>`).join('');
    const inc = (e.incomplete || []).map((x) => `<tr class="hint"><td>ungültig<div class="hint">${x.direction === 'rueckwaerts' ? 'rückwärts' : 'vorwärts'}</div></td><td>${esc(fmtDay(x.startTs))}</td><td colspan="4">${esc(x.reason)} (${x.marksDone} von ${x.of} Bojen)</td></tr>`).join('');
    const ov = c.overrides[e.trackerId] || {};
    const form = c.official ? '' : `<div class="row" data-t="${esc(e.trackerId)}">
        <div class="field"><label>Boot ausschliessen</label><select class="cup-ov-status"><option value="">(nein)</option>
          ${CUP_STATUS.map((s) => `<option ${ov.status === s ? 'selected' : ''}>${s}</option>`).join('')}</select></div>
        <div class="field"><label>Bemerkung</label><input type="text" class="cup-ov-note" value="${esc(ov.note)}" /></div>
        <button class="secondary cup-ov-save">Speichern</button></div>`;
    return `<tr><td colspan="8" style="background:var(--panel)">
        ${runs || inc ? `<div class="tbl-scroll"><table class="results"><thead><tr><th></th><th>Start</th><th>Gesegelt</th><th>Berechnet</th><th>Hinweise</th><th></th></tr></thead><tbody>${runs}${inc}</tbody></table></div>` : '<p class="hint">Noch keine Fahrt erkannt.</p>'}
        ${form}</td></tr>`;
  }

  function cupCard(c) {
    const res = cupResults[c.id];
    const head = `<div class="row">
        <div style="font-weight:700;font-size:1.05rem">${esc(c.name)}</div>
        <span class="badge">Cup ${esc(c.fromDate)} bis ${esc(c.toDate)}</span>
        ${c.courseName ? `<span class="badge">${esc(c.courseName)}</span>` : ''}
        <span class="badge">${c.marks} Boje${c.marks === 1 ? '' : 'n'} · Ziel ${c.hasFinishLine ? 'eigene Ziellinie' : 'Start-Linie'}</span>
        ${c.official ? '<span class="badge official">OFFIZIELL</span>' : '<span class="badge warn">vorläufig</span>'}
        ${c.archived ? '<span class="badge">archiviert (Spuren gelöscht)</span>' : ''}
        ${c.handicap ? `<span class="badge ${c.handicap.provisional ? 'warn' : ''}" title="${esc(c.handicap.note || '')}">${esc(c.handicap.label)}</span>` : ''}
      </div>
      ${res && res.cup && res.cup.warnings && res.cup.warnings.length ? `<p class="warn-text">${res.cup.warnings.map(esc).join('<br>')}</p>` : ''}`;
    const settings = c.official || c.archived ? '' : `<div class="row">
        <div class="field"><label>Von</label><input type="date" class="cc-from" value="${esc(c.fromDate)}" /></div>
        <div class="field"><label>Bis</label><input type="date" class="cc-to" value="${esc(c.toDate)}" /></div>
        <div class="field"><label>Min. Dauer (s)</label><input type="number" class="cc-minrun" min="10" value="${c.minRunSeconds}" style="width:80px" /></div>
        <span class="cc-hc row" style="margin:0">
          <span class="field"><label>Wertungssystem</label><select class="hc-sys" style="width:auto">${sysOptions((c.handicap || {}).system || 'dsv')}</select></span>
          <span class="field"><label>Faktor</label><input type="number" class="hc-factor" min="0.01" step="any" value="${(c.handicap || {}).factor ?? 100}" style="width:80px" /></span>
          <span class="field hc-list-field" style="display:none"><label>Zahlen aus Liste</label><select class="hc-list" style="width:auto">${listOptions((c.handicap || {}).list || 'dsv')}</select></span>
        </span>
        <button class="secondary cc-save">Speichern</button>
        <button class="secondary cc-geo" title="Linie, Ziellinie und Bojen neu aus dem Kurs übernehmen; alle Fahrten werden neu erkannt">Kurs neu übernehmen</button>
        <button class="danger cc-del">Cup löschen</button>
      </div>`;
    let table = '';
    if (res && res.entries.length) {
      table = `<div class="tbl-scroll"><table class="results"><thead><tr><th>Rang YS</th><th>Rang gesegelt</th><th>Boot</th><th>Klasse / YS</th><th>Fahrten</th><th>Beste gesegelt</th><th>Beste berechnet</th><th></th></tr></thead><tbody>
        ${res.entries.map((e) => `<tr>
          <td class="num"><b>${e.rank ?? (e.status === 'OK' ? '' : esc(e.status))}</b></td>
          <td class="num">${e.rankElapsed ?? ''}</td>
          <td>${esc(boatLabel(e))}<div class="hint">${esc(e.helm)}${!c.archived && (e.helm || (e.name && e.name !== e.sailNo)) ? ` <a href="#" class="cup-rm-name" data-t="${esc(e.trackerId)}" style="color:var(--muted)">Name entfernen</a>` : ''}</div>
            ${e.open ? `<div class="hint">unterwegs seit ${esc(fmtClock(e.open.startTs))} · ${e.open.marksDone} von ${e.open.of} Bojen</div>` : ''}
            ${e.warnings.length ? `<div class="warn-text">${e.warnings.map(esc).join('<br>')}</div>` : ''}${e.note ? `<div class="hint">${esc(e.note)}</div>` : ''}</td>
          <td>${esc(e.className)} / ${e.yardstick != null ? e.yardstick : '<span class="warn-text">fehlt</span>'}</td>
          <td class="num">${e.attemptCount ?? e.runCount}${e.validCount != null && e.validCount !== e.attemptCount ? `<span class="hint"> (${e.validCount} gültig)</span>` : ''}</td>
          <td class="num">${fmtDur(e.elapsedSec)}${e.bestStartTs ? `<div class="hint">${esc(fmtDay(e.bestStartTs))}</div>` : ''}</td>
          <td class="num"><b>${fmtDur(e.correctedSec)}</b></td>
          <td><a href="#" class="cup-open" data-key="${esc(`${c.id}:${e.trackerId}`)}" style="color:var(--accent)">${openCupBoats.has(`${c.id}:${e.trackerId}`) ? 'zuklappen' : 'Fahrten'}</a></td></tr>
          ${cupRunRows(c, e)}`).join('')}</tbody></table></div>`;
    } else {
      table = '<p class="hint">Keine angemeldeten Boote.</p>';
    }
    const footer = `<div class="row" style="margin-top:0.6rem">
        ${c.archived ? '' : `<button class="${c.official ? 'secondary' : ''} cc-official">${c.official ? 'Freigabe zurücknehmen' : 'Cup-Rangliste offiziell freigeben'}</button>`}
        <a href="/api/cups/${c.id}/results.csv" style="color:var(--accent)">CSV</a>
        ${c.courseId ? `<a href="/cupspiel.html?course=${encodeURIComponent(c.courseId)}" style="color:var(--accent)" title="Kurs des Cups im Segelspiel abfahren (Kursbibliothek, aktueller Stand)">Kurs im Testspiel ausprobieren</a>` : ''}
        ${res && res.cup && res.cup.updatedAt ? `<span class="hint">Stand ${esc(fmtDay(res.cup.updatedAt))}</span>` : ''}
      </div>`;
    return `<div class="card" data-cup="${c.id}" style="background:var(--panel-2)">${head}${settings}${table}${footer}</div>`;
  }

  function renderCups() {
    const mine = (regatta.cups || []).filter((c) => inCur(c.eventId));
    $('cups-sum').textContent = mine.length ? `${mine.length} Cup${mine.length === 1 ? '' : 's'}` : '';
    $('cup-form').toggleAttribute('data-expert', mine.length > 0);
    $('cups').innerHTML = mine.length ? mine.slice().reverse().map(cupCard).join('') : `<p class="hint">Noch kein Cup${curEvent ? ' in diesem Event' : ' ohne Event'}.</p>`;
    $('cups').querySelectorAll('[data-cup]').forEach((card) => {
      const id = card.dataset.cup;
      const c = regatta.cups.find((x) => x.id === id);
      const on = (sel, fn) => { const el = card.querySelector(sel); if (el) el.addEventListener('click', guard(fn)); };
      const hcBox = card.querySelector('.cc-hc');
      if (hcBox) bindHandicap(hcBox, null);
      on('.cc-save', async () => {
        await api(`/api/admin/cups/${id}`, 'PATCH', {
          fromDate: card.querySelector('.cc-from').value, toDate: card.querySelector('.cc-to').value,
          minRunSeconds: card.querySelector('.cc-minrun').value, handicap: readHandicap(hcBox)
        });
        await load();
      });
      on('.cc-geo', async () => {
        if (!confirm(`Linie, Ziellinie und Bojen neu aus dem Kurs "${c.courseName}" übernehmen? Alle Fahrten werden mit der neuen Geometrie neu erkannt.`)) return;
        await api(`/api/admin/cups/${id}`, 'PATCH', { courseId: c.courseId });
        await load();
      });
      on('.cc-del', async () => { if (confirm('Cup wirklich löschen? Die Spuren bleiben, die Rangliste und gestrichene Fahrten gehen verloren.')) { await api(`/api/admin/cups/${id}`, 'DELETE'); await load(); } });
      on('.cc-official', async () => {
        if (!c.official && !confirm('Cup-Rangliste offiziell freigeben? Danach ist sie eingefroren: neue Fahrten zählen nicht mehr.')) return;
        if (c.official && !confirm('Freigabe zurücknehmen? Die Rangliste rechnet danach wieder mit allen Fahrten im Zeitraum.')) return;
        await api(`/api/admin/cups/${id}/official`, 'POST', { official: !c.official }); await load();
      });
      card.querySelectorAll('.cup-open').forEach((a) => a.addEventListener('click', (ev) => {
        ev.preventDefault();
        openCupBoats.has(a.dataset.key) ? openCupBoats.delete(a.dataset.key) : openCupBoats.add(a.dataset.key);
        renderCups();
      }));
      card.querySelectorAll('.cup-strike').forEach((b) => b.addEventListener('click', guard(async () => {
        const note = b.parentElement.querySelector('.cup-note').value;
        await api(`/api/admin/cups/${id}/runs/${encodeURIComponent(b.dataset.run)}`, 'PUT', { struck: true, note });
        await load();
      })));
      card.querySelectorAll('.cup-unstrike').forEach((b) => b.addEventListener('click', guard(async () => {
        await api(`/api/admin/cups/${id}/runs/${encodeURIComponent(b.dataset.run)}`, 'PUT', { struck: false });
        await load();
      })));
      card.querySelectorAll('.cup-ov-save').forEach((b) => b.addEventListener('click', guard(async () => {
        const row = b.closest('.row');
        await api(`/api/admin/cups/${id}/override/${row.dataset.t}`, 'PUT', { status: row.querySelector('.cup-ov-status').value || undefined, note: row.querySelector('.cup-ov-note').value || undefined });
        await load();
      })));
      card.querySelectorAll('.cup-rm-name').forEach((a) => a.addEventListener('click', guard(async (ev) => {
        ev.preventDefault();
        if (!confirm('Namen der Steuerperson aus allen Ergebnissen dieses Boots entfernen? Segelnummer, Klasse, Rang und Zeiten bleiben. Das lässt sich nicht rückgängig machen.')) return;
        await api(`/api/admin/cups/${id}/remove-name`, 'POST', { trackerId: a.dataset.t });
        await load();
      })));
    });
  }

  /** Kurzinfo in der Titelzeile der einklappbaren Abschnitte (sichtbar auch zugeklappt) */
  function renderSummaries() {
    const ev = events.find((e) => e.id === curEvent);
    $('ev-sum').textContent = ev ? ev.name : 'ohne Event';
    const withNum = (regatta.classes || []).length;
    $('ys-sum').textContent = `${withNum} Klasse${withNum === 1 ? "" : "n"}`;
    const shown = trackers.filter((t) => inCur(boatEvent(t.id)));
    const reg = shown.filter((t) => (regatta.boats[t.id] || {}).classId).length;
    $('boats-sum').textContent = `${reg} von ${shown.length} angemeldet`;
    const races = (regatta.races || []).filter((r) => inCur(r.eventId));
    $('races-sum').textContent = `${races.length} Wettfahrt${races.length === 1 ? '' : 'en'}`;
  }
  async function load() {
    const [tr, rg, ev] = await Promise.all([api('/api/trackers'), api('/api/regatta'), api('/api/admin/events')]);
    trackers = tr.trackers;
    regatta = rg;
    events = ev.events;
    mailReady = ev.mailReady;
    retentionDays = ev.retentionDays || 90;
    await renderEvents();
    results = {};
    await Promise.all(regatta.races.filter((r) => inCur(r.eventId) && (r.startTs != null || r.auto)).map(async (r) => {
      results[r.id] = await api(`/api/races/${r.id}/results`);
    }));
    cupResults = {};
    await Promise.all((regatta.cups || []).filter((c) => inCur(c.eventId)).map(async (c) => {
      cupResults[c.id] = await api(`/api/cups/${c.id}/results`).catch(() => null);
    }));
    renderClasses(); renderBoats(); renderRaces(); renderCourseSelect(); renderFinishPanel(); renderLiveButton(); renderHandicapForm();
    renderEventCourses(); renderRaceGroups(); renderCupForm(); renderCups();
    renderSummaries();
    if (!firstLoad) prefillRaceForm();
    await loadHistory();
    await loadDetectedMarks();
  }

  // ---------- Aufzeichnungen und Export ----------
  const fmtDateTime = (ts) => (ts ? new Date(ts).toLocaleString('de-CH', { hour12: false }) : '–');
  async function loadHistory() {
    const h = await api('/api/admin/history/summary');
    $('history').innerHTML = h.trackers.length
      ? `<div class="tbl-scroll"><table class="results"><thead><tr><th>Boot</th><th>LoRa-Nr</th><th>Positionen</th><th>Erste</th><th>Letzte</th></tr></thead><tbody>
          ${h.trackers.map((t) => `<tr><td>${esc(t.name)}</td><td>${t.loraId ?? ''}</td><td class="num">${t.count}</td>
            <td class="num">${fmtDateTime(t.firstTs)}</td><td class="num">${fmtDateTime(t.lastTs)}</td></tr>`).join('')}</tbody></table></div>`
      : '<p class="hint">Noch keine Tracker.</p>';
  }
  function exportLinks() {
    const q = new URLSearchParams();
    const f = fromLocalInput($('ex-from').value);
    const t = fromLocalInput($('ex-to').value);
    if (f) q.set('from', f);
    if (t) q.set('to', t);
    const qs = q.toString() ? `?${q}` : '';
    $('ex-csv').href = `/api/admin/export/tracks.csv${qs}`;
    $('ex-gpx').href = `/api/admin/export/tracks.gpx${qs}`;
    $('ex-course').href = '/api/admin/export/course.gpx';
  }
  $('ex-from').addEventListener('change', exportLinks);
  $('ex-to').addEventListener('change', exportLinks);
  exportLinks();

  // Bojen, die das System aus den Logs der zuletzt gestarteten Wettfahrt mit Kurs erkannt hat (blau auf der Karte)
  async function loadDetectedMarks() {
    const race = regatta.races.filter((r) => r.startTs != null && r.hasCourse).sort((a, b) => b.startTs - a.startTs)[0];
    detectedMarks = [];
    if (race) {
      try { detectedMarks = (await api(`/api/races/${race.id}/live`)).marks || []; } catch { /* keine Daten */ }
    }
    drawLine();
  }

  // ---------- Kurs und Startgruppen des Events ----------
  let groupDraft = null;   // [{id, name, classIds, courseId}] solange nicht gespeichert
  const curEv = () => events.find((e) => e.id === curEvent);
  function renderEventCourses() {
    const box = $('ev-courses');
    const ev = curEv();
    if (!ev || ev.purgedAt) { box.innerHTML = ''; return; }
    if (document.activeElement && document.activeElement.closest('#ev-courses') && groupDraft) return;   // nichts ueberschreiben, solange getippt wird
    if (!groupDraft) groupDraft = (ev.groups || []).map((g) => ({ ...g, classIds: [...(g.classIds || [])] }));
    const courses = regatta.courses || [];
    const courseOpts = (sel) => `<option value="">– kein Kurs –</option>${courses.map((c) => `<option value="${esc(c.id)}"${c.id === sel ? ' selected' : ''}>${esc(courseLabel(c))}</option>`).join('')}`;
    // Klassen, die in diesem Event vorkommen (Boote), sonst alle
    const used = new Set(Object.entries(regatta.boats || {}).filter(([, b]) => (b.eventId || '') === curEvent && b.classId).map(([, b]) => b.classId));
    const classes = (regatta.classes || []).filter((c) => used.has(c.id) || groupDraft.some((g) => g.classIds.includes(c.id)));
    const taken = (cid, except) => groupDraft.some((g, i) => i !== except && g.classIds.includes(cid));
    box.innerHTML = `<hr style="border:none;border-top:1px solid var(--border);margin:0.8rem 0" />
      <div data-expert><h3 style="margin:0 0 0.3rem">Kurs dieses Events</h3>
      <p class="hint" style="margin-top:0">Der Kurs, den Zuschauer auf der Live-Karte dieses Events sehen. Hat das Event mehrere Startgruppen mit eigenem Kurs, legst du sie unten an.</p>
      <div class="row"><div class="field" style="flex:1 1 280px"><label for="evc-course">Kurs</label><select id="evc-course" style="width:100%">${courseOpts(ev.courseId)}</select></div>
        <button id="evc-save-main" class="secondary">Kurs übernehmen</button></div></div>
      <h3 style="margin:0.8rem 0 0.3rem">Startgruppen <span class="hint">(optional)</span></h3>
      <p class="hint" style="margin-top:0">Wenn verschiedene Klassen verschiedene Kurse segeln: Gruppe anlegen, Klassen ankreuzen, Kurs wählen. Eine Wettfahrt „für eine Startgruppe“ wertet nur deren Klassen und nutzt deren Kurs.</p>
      <div id="evc-groups">${groupDraft.map((g, i) => `<div class="course-card" data-i="${i}" style="display:block;margin-bottom:0.5rem">
        <div class="row"><div class="field" style="flex:1 1 200px"><label>Name</label><input type="text" class="g-name" value="${esc(g.name)}" maxlength="40" /></div>
          <div class="field" style="flex:1 1 240px"><label>Kurs</label><select class="g-course" style="width:100%">${courseOpts(g.courseId)}</select></div>
          <button class="danger g-del">Entfernen</button></div>
        <div class="hint" style="margin:0.2rem 0">Klassen:</div>
        <div class="g-classes" style="display:flex;flex-wrap:wrap;gap:0.3rem 0.8rem">${classes.length ? classes.map((c) => `<label style="margin:0;display:inline-flex;gap:0.3rem;align-items:center${taken(c.id, i) ? ';opacity:0.45' : ''}"><input type="checkbox" class="g-cls" value="${esc(c.id)}"${g.classIds.includes(c.id) ? ' checked' : ''}${taken(c.id, i) ? ' disabled' : ''} /> ${esc(c.name)}</label>`).join('') : '<span class="hint">Noch keine Boote mit Klasse in diesem Event.</span>'}</div>
      </div>`).join('') || '<p class="hint">Keine Startgruppen: alle Boote segeln den Kurs des Events.</p>'}</div>
      <div class="row"><button id="evc-add" class="secondary"${groupDraft.length >= 8 ? ' disabled' : ''}>+ Startgruppe</button>
        <button id="evc-save">Startgruppen speichern</button><span id="evc-msg" class="hint"></span></div>`;
    const read = () => box.querySelectorAll('#evc-groups .course-card').forEach((card) => {
      const g = groupDraft[Number(card.dataset.i)];
      g.name = card.querySelector('.g-name').value;
      g.courseId = card.querySelector('.g-course').value || null;
      g.classIds = [...card.querySelectorAll('.g-cls:checked')].map((x) => x.value);
    });
    box.querySelectorAll('.g-cls').forEach((x) => x.addEventListener('change', () => { read(); renderEventCourses(); }));
    box.querySelectorAll('.g-del').forEach((b) => b.addEventListener('click', () => { read(); groupDraft.splice(Number(b.closest('.course-card').dataset.i), 1); renderEventCourses(); }));
    $('evc-add').addEventListener('click', () => { read(); groupDraft.push({ id: null, name: `Gruppe ${groupDraft.length + 1}`, classIds: [], courseId: ev.courseId || null }); renderEventCourses(); });
    $('evc-save-main').addEventListener('click', guard(async () => {
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { courseId: $('evc-course').value || null });
      await load();
    }));
    $('evc-save').addEventListener('click', guard(async () => {
      read();
      await api(`/api/admin/events/${ev.id}`, 'PATCH', { groups: groupDraft.map((g) => ({ id: g.id || undefined, name: g.name, classIds: g.classIds, courseId: g.courseId })) });
      groupDraft = null;
      await load();
      $('evc-msg').textContent = 'Gespeichert.';
    }));
  }

  // ---------- Kurs-Auswahl ----------
  const activeCourse = () => (regatta.courses || []).find((c) => c.id === regatta.activeCourseId);
  // ---------- Kursbibliothek: gespeicherte Kurse mit Distanz, per Klick waehlbar ----------
  const mDist = (a, b) => { const k = Math.PI / 180; const x = (b.lon - a.lon) * k * Math.cos(((a.lat + b.lat) / 2) * k); const y = (b.lat - a.lat) * k; return Math.hypot(x, y) * 6371000; };
  const mid = (l) => ({ lat: (l.a.lat + l.b.lat) / 2, lon: (l.a.lon + l.b.lon) / 2 });
  const pointOf = (m) => (m.a && m.b ? mid(m) : m);
  /** Strecke einer Runde in Metern (Linie -> Bojen -> Linie bzw. Ziellinie); null, wenn Linie oder Bojen fehlen. */
  function courseLenM(c) {
    const marks = ((c.course && c.course.marks) || []).map(pointOf).filter((p) => p && Number.isFinite(p.lat));
    if (!c.line || !c.line.a || !marks.length) return null;
    const start = mid(c.line);
    const end = c.lapMode === 'distance' && c.finishLine && c.finishLine.a ? mid(c.finishLine) : start;
    const pts = [start, ...marks, end];
    let m = 0;
    for (let i = 1; i < pts.length; i++) m += mDist(pts[i - 1], pts[i]);
    return m;
  }
  const fmtKm = (m) => (m == null ? 'Distanz offen' : `${(m / 1000).toFixed(1)} km (${(m / 1852).toFixed(1)} sm)`);
  const MODE_LABEL = { loop: 'Rundkurs', bounce: 'hin und zurück', distance: 'Langstrecke' };
  function courseInfo(c) {
    const n = ((c.course && c.course.marks) || []).length;
    const len = courseLenM(c);
    const laps = c.lapMode === 'distance' ? '' : `, ${c.laps} Runde${c.laps === 1 ? '' : 'n'}`;
    return `${MODE_LABEL[c.lapMode] || c.lapMode}${laps} · ${n} Boje${n === 1 ? '' : 'n'} · ${fmtKm(len)}${c.lapMode === 'distance' ? '' : ' je Runde'}`;
  }
  const regionName = (c) => { const r = (regatta.regions || []).find((x) => x.id === c.region); return r ? r.name : ''; };
  const courseLabel = (c) => `${regionName(c) ? `${regionName(c)} · ` : ''}${c.name} – ${fmtKm(courseLenM(c))}`;
  let libFilterInit = false;
  function renderCourseLibrary() {
    const regs = (regatta.regions || []).filter((r) => (regatta.courses || []).some((c) => c.region === r.id)).sort((a, b) => a.name.localeCompare(b.name, 'de'));
    const sel = $('cs-region').value;
    $('cs-region').innerHTML = `<option value="">Alle Regionen</option>${regs.map((r) => `<option value="${esc(r.id)}">${esc(r.name)}</option>`).join('')}`;
    $('cs-region').value = regs.some((r) => r.id === sel) ? sel : '';
    if (!libFilterInit) { libFilterInit = true; $('cs-q').addEventListener('input', renderCourseLibrary); $('cs-region').addEventListener('change', renderCourseLibrary); }
    const q = $('cs-q').value.trim().toLowerCase();
    const reg = $('cs-region').value;
    const list = (regatta.courses || []).filter((c) => (!reg || c.region === reg) && (!q || `${c.name} ${regionName(c)} ${c.description || ''}`.toLowerCase().includes(q)))
      .sort((a, b) => (regionName(a) || '~').localeCompare(regionName(b) || '~', 'de') || String(a.name).localeCompare(String(b.name), 'de'));
    let last = null;
    $('cs-library').innerHTML = list.length ? list.map((c) => {
      const head = regionName(c) !== last ? `<h4 class="lib-region">${esc(regionName(c) || 'Ohne Region')}</h4>` : '';
      last = regionName(c);
      return `${head}<div class="course-card${c.id === regatta.activeCourseId ? ' active' : ''}" data-id="${esc(c.id)}">
        <div class="cc-main"><b>${esc(c.name)}</b>${(curEv() ? curEv().courseId === c.id : c.id === regatta.liveCourseId) ? ` <span class="badge official">live${curEv() ? ' in diesem Event' : ''}</span>` : ''}${(curEv() && (curEv().groups || []).some((g) => g.courseId === c.id)) ? ' <span class="badge">Startgruppe</span>' : ''}<div class="hint">${esc(courseInfo(c))}</div></div>
        <div class="cc-actions">${c.line && c.line.a && c.line.b ? `<a class="cc-test" href="/cupspiel.html?course=${encodeURIComponent(c.id)}" target="_blank" rel="noopener" title="Diesen Kurs im Segelspiel abfahren">⛵ Testen</a>` : ''}
        ${c.id === regatta.activeCourseId ? '<span class="badge" style="white-space:nowrap">gewählt</span>' : '<button type="button" class="secondary cc-pick">Wählen</button>'}</div>
      </div>`;
    }).join('') : '<p class="hint">Keine Kurse gefunden. Im Kurs-Editor einen Kurs zeichnen und speichern.</p>';
    $('cs-library').querySelectorAll('.cc-pick').forEach((b) => b.addEventListener('click', guard(async () => {
      const id = b.closest('.course-card').dataset.id;
      // Einfache Ansicht: der gewaehlte Kurs ist auch der Kurs des Events (Live-Karte, Vorgabe fuer neue Wettfahrten)
      if (!expert && curEv()) { await api(`/api/admin/events/${curEvent}`, 'PATCH', { courseId: id }); prefilledFor = null; }
      await courseAction(`/api/admin/courses/${id}/activate`, 'POST', {}, 'Kurs gewechselt.');
    })));
  }
  function renderCourseSelect() {
    const list = regatta.courses || [];
    renderCourseLibrary();
    $('cs-sum').textContent = activeCourse() ? `${activeCourse().name} · ${courseInfo(activeCourse())}` : '';
    $('cs-select').innerHTML = list.map((c) => `<option value="${esc(c.id)}"${c.id === regatta.activeCourseId ? ' selected' : ''}>${esc(courseLabel(c))}</option>`).join('');
    const keep = $('race-course').value;
    $('race-course').innerHTML = list.map((c) => `<option value="${esc(c.id)}">${esc(courseLabel(c))}</option>`).join('');
    $('race-course').value = list.some((c) => c.id === keep) ? keep : regatta.activeCourseId;
    const c = activeCourse();
    if (c) $('cs-test').href = `/cupspiel.html?course=${encodeURIComponent(c.id)}`;
    if (!c || document.activeElement.closest('#cs-name,#cs-desc,#cs-laps,#cs-minlap,#cs-cutoff')) return;
    $('cs-name').value = c.name; $('cs-desc').value = c.description || '';
    $('cs-mode').value = c.lapMode; $('cs-laps').value = c.laps; $('cs-minlap').value = c.minLapSeconds;
    $('cs-cutoff').value = c.cutoffMinutes; $('cs-ext').checked = !!c.startOnExtension;
  }
  function renderFinishPanel() {
    const c = activeCourse();
    const isDist = !!c && c.lapMode === 'distance';
    $('finish-panel').style.display = 'block';
    $('cs-laps').disabled = isDist;
    if (flDirty || document.activeElement.closest('#fl-a,#fl-b,#fl-mark')) return;
    const f = regatta.finishLine;
    const txt = (p) => (p ? `${p.lat.toFixed(6)}, ${p.lon.toFixed(6)}` : '');
    $('fl-a').value = txt(f && f.a); $('fl-b').value = txt(f && f.b); $('fl-mark').value = txt(f && f.mark);
  }
  function applyRaceDefaults() {
    const c = (regatta.courses || []).find((x) => x.id === $('race-course').value);
    if (!c) return;
    $('race-laps').value = c.laps; $('race-cutoff').value = c.cutoffMinutes;
    $('race-mode').value = c.lapMode; $('race-ext').checked = !!c.startOnExtension;
  }
  $('race-course').addEventListener('change', applyRaceDefaults);
  // Einmal je Event: Kurs des Events und die Vorgaben aus dem Assistenten (Runden, Zielschluss, Wertung) ins Formular "Wettfahrt anlegen"
  let prefilledFor = null;
  function prefillRaceForm() {
    if (prefilledFor === curEvent || !(regatta.courses || []).length) return;
    prefilledFor = curEvent;
    const ev = curEv();
    const cid = ev && ev.courseId && (regatta.courses || []).some((c) => c.id === ev.courseId) ? ev.courseId : regatta.activeCourseId;
    if (cid) { $('race-course').value = cid; applyRaceDefaults(); }
    const d = ev && ev.raceDefaults;
    if (!d) return;
    if (d.laps) $('race-laps').value = d.laps;
    if (d.cutoffMin) $('race-cutoff').value = d.cutoffMin;
    if (d.handicap) {
      $('race-hc').value = d.handicap.system;
      $('race-hc').dispatchEvent(new Event('change'));
      $('race-factor').value = d.handicap.factor;
      if (d.handicap.list && [...$('race-hclist').options].some((o) => o.value === d.handicap.list)) $('race-hclist').value = d.handicap.list;
    }
  }
  function loadDrafts() {
    lineDraft.a = lineDraft.b = lineDraft.mark = null;
    courseDraft.marks = []; courseDraft.radiusM = 250; courseDraft.exact = false;
    if (regatta.line) Object.assign(lineDraft, regatta.line);
    if (regatta.course) { courseDraft.marks = regatta.course.marks.slice(); courseDraft.radiusM = regatta.course.radiusM; courseDraft.exact = !!regatta.course.exact; }
    $('course-radius').value = courseDraft.radiusM;
    renderCourseSelect(); renderFinishPanel(); prefilledFor = null; prefillRaceForm();
    renderLineControls(); renderCourse(); drawLine();
  }
  async function courseAction(path, method, body, msg) {
    await api(path, method, body);
    await load();
    loadDrafts();
    $('cs-msg').textContent = msg || '';
  }
  // Aufschalten: Nur der hier aufgeschaltete Kurs erscheint fuer alle auf der Live-Karte (unabhaengig davon, welchen Kurs du gerade bearbeitest)
  function renderLiveButton() {
    const c = activeCourse();
    const ev = curEv();
    const liveId = ev ? ev.courseId : regatta.liveCourseId;
    const live = regatta.courses.find((x) => x.id === liveId);
    const isLive = !!c && liveId === c.id;
    $('cs-live').textContent = ev ? (isLive ? 'Kurs von der Live-Karte dieses Events nehmen' : 'Kurs für dieses Event aufschalten') : (isLive ? 'Kurs von der Live-Karte nehmen' : 'Kurs auf Live-Karte aufschalten');
    $('cs-export').href = c ? `/api/admin/courses/${encodeURIComponent(c.id)}/export` : '#';
    $('cs-live-msg').textContent = live ? `Auf der Live-Karte${ev ? ` von „${ev.name}“` : ''} aufgeschaltet: ${live.name}` : `Auf der Live-Karte${ev ? ` von „${ev.name}“` : ''} ist kein Kurs aufgeschaltet.`;
  }
  $('cs-import').addEventListener('change', guard(async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    let data;
    try { data = JSON.parse(await file.text()); } catch (err) { $('cs-live-msg').textContent = 'Datei ist keine gueltige Kurs-Datei.'; return; }
    await api('/api/admin/courses/import', 'POST', data);
    await load();
    loadDrafts();
    $('cs-live-msg').textContent = 'Kurs importiert und aktiviert.';
  }));
  $('cs-live').addEventListener('click', guard(async () => {
    const c = activeCourse();
    if (!c) return;
    const ev = curEv();
    const liveId = ev ? ev.courseId : regatta.liveCourseId;
    await api('/api/admin/live-course', 'PUT', { courseId: liveId === c.id ? null : c.id, eventId: ev ? ev.id : undefined });
    await load();
  }));
  $('cs-select').addEventListener('change', guard(() => courseAction(`/api/admin/courses/${$('cs-select').value}/activate`, 'POST', {}, 'Kurs gewechselt.')));
  $('cs-copy').addEventListener('click', guard(() => courseAction('/api/admin/courses', 'POST', { copyFrom: regatta.activeCourseId }, 'Kopie angelegt.')));
  $('cs-new-loop').addEventListener('click', guard(() => courseAction('/api/admin/courses', 'POST', { kind: 'loop' }, 'Neuer Rundkurs angelegt - Linie und Bojen eintragen.')));
  $('cs-new-bounce').addEventListener('click', guard(() => courseAction('/api/admin/courses', 'POST', { kind: 'bounce' }, 'Neuer Kurs angelegt - Linie und Bojen eintragen.')));
  $('cs-new-distance').addEventListener('click', guard(() => courseAction('/api/admin/courses', 'POST', { kind: 'distance' }, 'Neue Langstrecke angelegt - Start-Linie, Bojen und (falls getrennt) Ziellinie eintragen.')));
  ['fl-a', 'fl-b', 'fl-mark'].forEach((id) => $(id).addEventListener('input', () => { flDirty = true; drawLine(); }));
  document.querySelectorAll('.fl-pick').forEach((btn) => btn.addEventListener('click', () => {
    picking = btn.dataset.k;
    focusMap();
    $('fl-msg').textContent = `Klick auf die Karte setzt: ${{ 'fl-a': 'Ziellinie Marke A', 'fl-b': 'Ziellinie Marke B', 'fl-mark': 'Referenz Kursseite' }[picking]}.`;
  }));
  $('fl-save').addEventListener('click', guard(async () => {
    const a = Coords.parse($('fl-a').value); const b = Coords.parse($('fl-b').value);
    const mk = $('fl-mark').value.trim() ? Coords.parse($('fl-mark').value) : null;
    if (!a || !b) { $('fl-msg').textContent = 'Marke A und B als Koordinaten eingeben.'; return; }
    if ($('fl-mark').value.trim() && !mk) { $('fl-msg').textContent = 'Referenz nicht lesbar.'; return; }
    await api('/api/admin/finish-line', 'PUT', mk ? { a, b, mark: mk } : { a, b });
    flDirty = false;
    $('fl-msg').textContent = 'Ziellinie gespeichert. Gilt fuer neue Wettfahrten bzw. nach "Linie & Kurs aktuell uebernehmen".';
    await load(); renderFinishPanel(); drawLine();
  }));
  $('fl-clear').addEventListener('click', guard(async () => {
    await api('/api/admin/finish-line', 'PUT', { clear: true });
    flDirty = false;
    $('fl-msg').textContent = 'Ziellinie entfernt: Das Ziel liegt an der Start-Linie.';
    await load(); renderFinishPanel(); drawLine();
  }));
  $('cs-del').addEventListener('click', guard(async () => {
    const c = activeCourse();
    if (c && confirm(`Kurs "${c.name}" loeschen? Bereits angelegte Wettfahrten behalten ihre Kopie.`)) await courseAction(`/api/admin/courses/${c.id}`, 'DELETE', undefined, 'Kurs geloescht.');
  }));
  $('cs-save').addEventListener('click', guard(() => courseAction(`/api/admin/courses/${regatta.activeCourseId}`, 'PATCH', {
    name: $('cs-name').value, description: $('cs-desc').value, lapMode: $('cs-mode').value, laps: $('cs-laps').value,
    minLapSeconds: $('cs-minlap').value, cutoffMinutes: $('cs-cutoff').value, startOnExtension: $('cs-ext').checked
  }, 'Regeln gespeichert.')));

  // ---------- Logs importieren ----------
  const impGroups = [];   // { file, format, g, targetSel }
  const fmtLocal = (ts) => new Date(ts).toLocaleString('de-CH', { hour12: false });

  async function renderImportList() {
    const list = $('imp-list');
    if (!impGroups.length) { list.innerHTML = ''; $('imp-run').style.display = 'none'; return; }
    const adminTrackers = (await api('/api/admin/trackers')).trackers || [];
    const opts = '<option value="">nicht importieren</option>' + adminTrackers.map((t) => `<option value="${esc(t.id)}">${esc(t.name)}${t.loraId ? ` (LoRa-Nr ${t.loraId})` : ''}</option>`).join('');
    list.innerHTML = `<div class="tbl-scroll"><table class="results"><thead><tr><th>Datei</th><th>Strecke</th><th>Punkte</th><th>Zeitraum</th><th>Importieren als</th><th title="Alle Zeitstempel dieser Strecke um so viele Sekunden verschieben (negativ = frueher). Fuer Simulationen.">Zeitversatz (s)</th></tr></thead><tbody>${
      impGroups.map((x, i) => `<tr><td>${esc(x.file)}<div class="hint">${esc(x.format)}</div></td><td>${esc(x.g.label)}</td><td class="num">${x.g.points.length}</td>
        <td class="num">${fmtLocal(x.g.points[0].ts)}<br>bis ${fmtLocal(x.g.points[x.g.points.length - 1].ts)}</td>
        <td><select data-i="${i}" class="imp-target" style="width:auto">${opts}</select></td>
        <td><input type="number" step="0.1" value="0" data-i="${i}" class="imp-offset" style="width:80px" /></td></tr>`).join('')}</tbody></table></div>`;
    list.querySelectorAll('.imp-target').forEach((sel) => {
      const x = impGroups[Number(sel.dataset.i)];
      // Vorauswahl: gleiche LoRa-Nr, sonst gleicher Name
      const byLora = x.g.loraId ? adminTrackers.find((t) => t.loraId === x.g.loraId) : null;
      const byName = x.g.boatName ? adminTrackers.find((t) => t.name.toLowerCase() === x.g.boatName.toLowerCase()) : null;
      const pre = byLora || byName;
      if (pre) sel.value = pre.id;
    });
    $('imp-run').style.display = 'inline-block';
  }

  $('imp-files').addEventListener('change', guard(async (e) => {
    impGroups.length = 0;
    const notes = [];
    for (const file of e.target.files) {
      const r = ImportLog.parse(await file.text(), file.name);
      if (!r.format) { notes.push(`${file.name}: ${r.notes[0]}`); continue; }
      r.notes.forEach((n) => notes.push(`${file.name}: ${n}`));
      if (r.skipped) notes.push(`${file.name}: ${r.skipped} Zeile(n) ohne gueltige Position uebersprungen (z.B. Lebenszeichen ohne Fix).`);
      r.groups.forEach((g) => impGroups.push({ file: file.name, format: r.format, g }));
    }
    $('imp-msg').textContent = notes.join(' ');
    await renderImportList();
  }));

  $('imp-run').addEventListener('click', guard(async () => {
    const offsets = {};
    document.querySelectorAll('.imp-offset').forEach((inp) => { offsets[inp.dataset.i] = Math.round((parseFloat(String(inp.value).replace(',', '.')) || 0) * 1000); });
    const jobs = [...document.querySelectorAll('.imp-target')].map((sel) => ({ x: impGroups[Number(sel.dataset.i)], id: sel.value, offMs: offsets[sel.dataset.i] || 0 })).filter((j) => j.id);
    if (!jobs.length) { $('imp-msg').textContent = 'Bitte mindestens einer Strecke einen Tracker zuordnen.'; return; }
    $('imp-run').disabled = true;
    const lines = [];
    try {
      for (const { x, id, offMs } of jobs) {
        const pts = offMs ? x.g.points.map((q) => ({ ...q, ts: q.ts + offMs })) : x.g.points;
        const sum = { imported: 0, duplicates: 0, invalid: 0 };
        for (let i = 0; i < pts.length; i += 2000) {
          $('imp-msg').textContent = `Importiere ${x.g.label} ... ${Math.min(i + 2000, pts.length)} / ${pts.length}`;
          const r = await api('/api/admin/import', 'POST', { trackerId: id, positions: pts.slice(i, i + 2000) });
          sum.imported += r.imported; sum.duplicates += r.duplicates; sum.invalid += r.invalid;
        }
        const name = ((await api('/api/admin/trackers')).trackers.find((t) => t.id === id) || {}).name || id;
        lines.push(`${x.g.label} -> ${name}${offMs ? ` (Zeitversatz ${offMs / 1000} s)` : ''}: ${sum.imported} importiert, ${sum.duplicates} schon vorhanden, ${sum.invalid} ungueltig`);
      }
    } finally {
      $('imp-run').disabled = false;
    }
    $('imp-msg').textContent = lines.join(' | ');
    await loadHistory();
  }));

  // ---------- Einrichtungs-Assistent: neues Event Schritt fuer Schritt (normale Wettfahrt oder Cup) ----------
  let wz = null;
  const todayStr = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  function wzSteps() {
    return ['Art', 'Name und Daten', 'Kurs', 'Wertung', 'Anmeldung', 'Fertig'];
  }
  function openWizard() {
    wz = { step: 0, kind: null, icon: 'boat', name: '', start: todayStr(), end: '', courseId: null, q: '', laps: null, cutoff: null, minRun: null,
      hc: { system: 'dsv', factor: '', list: '' }, signupOpen: true, allowNoEmail: true, created: null };
    document.body.classList.add('wz-open');
    $('wizard').style.display = '';
    renderWizard();
    $('wizard').scrollIntoView({ block: 'start' });
  }
  function closeWizard() {
    wz = null;
    document.body.classList.remove('wz-open');
    $('wizard').style.display = 'none';
    $('wizard').innerHTML = '';
  }
  $('wz-open').addEventListener('click', () => (wz ? closeWizard() : openWizard()));
  const wzCourse = () => (regatta.courses || []).find((c) => c.id === wz.courseId);
  const wzHasLine = (c) => !!(c && c.line && c.line.a && c.line.b);
  /** Eingaben des aktuellen Schritts in wz uebernehmen (vor Weiter/Zurueck) */
  function wzRead() {
    const v = (id) => ($(id) ? $(id).value : undefined);
    if (wz.step === 1) { wz.name = v('wz-name').trim(); wz.start = v('wz-start'); wz.end = v('wz-end'); }
    if (wz.step === 3) {
      wz.hc = readHandicap($('wz-hc'));
      if (wz.kind === 'cup') wz.minRun = v('wz-minrun');
      else { wz.laps = v('wz-laps'); wz.cutoff = v('wz-cutoff'); }
    }
    if (wz.step === 4) { wz.signupOpen = $('wz-open-signup').checked; wz.allowNoEmail = $('wz-nomail').checked; }
  }
  /** Prueft den aktuellen Schritt; Fehlermeldung oder '' */
  function wzCheck() {
    if (wz.step === 0 && !wz.kind) return 'Bitte „Normale Wettfahrt“ oder „Cup“ wählen.';
    if (wz.step === 1) {
      if (!wz.name) return 'Bitte einen Namen eingeben.';
      if (!wz.end) return 'Bitte das Enddatum eingeben: ab ihm läuft die Löschfrist für Spuren und Mail-Adressen.';
      if (wz.kind === 'cup' && !wz.start) return 'Bitte das Startdatum des Cups eingeben.';
      if (wz.start && wz.end < wz.start) return 'Das Enddatum liegt vor dem Startdatum.';
    }
    if (wz.step === 2 && wz.kind === 'cup' && !wz.courseId) return 'Ein Cup braucht einen Kurs: bitte einen Kurs wählen.';
    if (wz.step === 2 && wz.kind === 'cup' && !wzHasLine(wzCourse())) return 'Dieser Kurs hat noch keine Start-Linie. Bitte im Kurs-Editor ergänzen oder einen anderen Kurs wählen.';
    if (wz.step === 3) {
      if (!(Number(wz.hc.factor) > 0) && systems().find((s) => s.id === wz.hc.system && s.factor != null)) return 'Faktor muss eine Zahl grösser als 0 sein.';
      if (wz.kind === 'cup' && !(Number(wz.minRun) >= 10)) return 'Mindestdauer: mindestens 10 Sekunden.';
      if (wz.kind !== 'cup' && !(Number(wz.laps) >= 1 && Number(wz.laps) <= 10)) return 'Runden: 1 bis 10.';
      if (wz.kind !== 'cup' && !(Number(wz.cutoff) >= 10 && Number(wz.cutoff) <= 1440)) return 'Zielschluss: 10 bis 1440 Minuten.';
    }
    return '';
  }
  function wzStepBody() {
    const cup = wz.kind === 'cup';
    const c = wzCourse();
    switch (wz.step) {
      case 0: return `<h2 style="margin-top:0">Was möchtest du eröffnen?</h2>
        <div class="wz-kinds">
          <button type="button" class="wz-kind${wz.kind === 'regatta' ? ' sel' : ''}" data-wzkind="regatta"><b>Normale Wettfahrt</b>
            <p class="hint">Eine Regatta an einem oder mehreren Tagen: gemeinsamer Start, Zeitmessung an Bojen und im Ziel, Rangliste je Wettfahrt.</p></button>
          <button type="button" class="wz-kind${wz.kind === 'cup' ? ' sel' : ''}" data-wzkind="cup"><b>Cup (Bestzeit über Wochen)</b>
            <p class="hint">Ein fester Kurs über einen längeren Zeitraum: Jedes Boot fährt, wann es will, so oft es will. Es zählt die schnellste Fahrt.</p></button>
        </div>`;
      case 1: return `<h2 style="margin-top:0">Name und Daten</h2>
        <div class="row">
          <div class="field" style="flex:1 1 240px"><label for="wz-name">Name</label><input type="text" id="wz-name" maxlength="80" value="${esc(wz.name)}" placeholder="${cup ? 'z. B. Sommer-Cup 2027' : 'z. B. Herbstregatta 2026'}" style="width:100%" /></div>
          <div class="field"><label for="wz-start">Von</label><input type="date" id="wz-start" value="${esc(wz.start)}" /></div>
          <div class="field"><label for="wz-end">Bis</label><input type="date" id="wz-end" value="${esc(wz.end)}" /></div>
        </div>
        <div class="field"><label>Teilnehmer auf der Karte als</label>
          <div class="wz-icons">${Object.entries(ICON_LABEL).map(([k, l]) => `<button type="button" class="secondary wz-icon${wz.icon === k ? ' sel' : ''}" data-wzicon="${k}" aria-pressed="${wz.icon === k}">${l}</button>`).join(' ')}</div></div>
        <p class="hint">${cup ? 'Der Cup läuft genau über diese Tage: Fahrten ausserhalb zählen nicht. ' : ''}Datenschutz: Spuren und Mail-Adressen werden ${retentionDays} Tage nach dem Enddatum automatisch gelöscht${cup ? ', die Cup-Rangliste bleibt' : ', die Ergebnisse bleiben'}.</p>`;
      case 2: {
        const q = wz.q.trim().toLowerCase();
        const list = (regatta.courses || []).filter((x) => !q || `${x.name} ${regionName(x)} ${x.description || ''}`.toLowerCase().includes(q))
          .sort((a, b) => (regionName(a) || '~').localeCompare(regionName(b) || '~', 'de') || String(a.name).localeCompare(String(b.name), 'de'));
        return `<h2 style="margin-top:0">Kurs wählen</h2>
          <p class="hint" style="margin-top:0">${cup ? 'Der Cup wird auf diesem Kurs gewertet (Start-Linie, Bojen, Ziel).' : 'Diesen Kurs sehen die Zuschauer auf der Live-Karte; er ist die Vorgabe für neue Wettfahrten. Du kannst ihn später ändern oder ohne Kurs weitermachen.'}
            Fehlt ein Kurs? Im <a href="kurse.html" target="_blank" rel="noopener">Kurs-Editor</a> zeichnen und speichern, dann hier <a href="#" id="wz-reload">Liste neu laden</a>.</p>
          <div class="field"><label for="wz-q">Suchen</label><input type="search" id="wz-q" value="${esc(wz.q)}" placeholder="Name oder Gewässer" style="width:100%" /></div>
          <div class="wz-courses">${list.length ? list.map((x) => `<div class="course-card${x.id === wz.courseId ? ' active' : ''}" data-id="${esc(x.id)}">
              <div class="cc-main"><b>${esc(x.name)}</b>${regionName(x) ? ` <span class="hint">· ${esc(regionName(x))}</span>` : ''}<div class="hint">${esc(courseInfo(x))}${cup && !wzHasLine(x) ? ' · <span class="warn-text">ohne Start-Linie</span>' : ''}</div></div>
              ${x.id === wz.courseId ? '<span class="badge official" style="white-space:nowrap">gewählt</span>' : '<button type="button" class="secondary wz-pick">Wählen</button>'}
            </div>`).join('') : '<p class="hint">Keine Kurse gefunden.</p>'}</div>
          ${c ? `<p>Gewählt: <b>${esc(c.name)}</b>${wzHasLine(c) ? ` · <a href="/cupspiel.html?course=${encodeURIComponent(c.id)}" target="_blank" rel="noopener">im Segelspiel testen</a>` : ''}${cup ? '' : ' · <a href="#" id="wz-nocourse">ohne Kurs weiter</a>'}</p>` : ''}`;
      }
      case 3: return `<h2 style="margin-top:0">Wertung</h2>
        <div class="row" id="wz-hc">
          <div class="field"><label for="wz-hcsys">Wertungssystem</label><select id="wz-hcsys" class="hc-sys" style="width:auto">${sysOptions(wz.hc.system)}</select></div>
          <div class="field"><label for="wz-factor">Faktor</label><input type="number" id="wz-factor" class="hc-factor" min="0.01" step="any" value="${esc(wz.hc.factor)}" style="width:90px" /></div>
          <div class="field hc-list-field" style="display:none"><label for="wz-hclist">Zahlen aus Liste</label><select id="wz-hclist" class="hc-list" style="width:auto"></select></div>
        </div>
        <p id="wz-hc-note" class="warn-text" style="display:none"></p>
        <div class="row">${cup
          ? `<div class="field"><label for="wz-minrun" title="Kürzere Durchgänge gelten als GPS-Zittern an der Linie">Mindestdauer einer Fahrt (s)</label><input type="number" id="wz-minrun" min="10" value="${esc(wz.minRun)}" style="width:100px" /></div>`
          : `<div class="field"><label for="wz-laps">Runden</label><input type="number" id="wz-laps" min="1" max="10" value="${esc(wz.laps)}" style="width:80px" /></div>
             <div class="field"><label for="wz-cutoff">Zielschluss (Min.)</label><input type="number" id="wz-cutoff" min="10" max="1440" value="${esc(wz.cutoff)}" style="width:90px" /></div>`}</div>
        <p class="hint">${(regatta.classes || []).length} Bootsklassen mit Yardstick-Zahlen sind gespeichert. Die Liste pflegst du im Experten-Modus unter „Yardstick-Liste“.
          ${cup ? '' : 'Runden und Zielschluss sind Vorgaben: du kannst sie bei jeder Wettfahrt noch ändern.'}</p>`;
      case 4: {
        const hcSys = systems().find((s) => s.id === wz.hc.system);
        return `<h2 style="margin-top:0">Anmeldung und Zusammenfassung</h2>
        <label><input type="checkbox" id="wz-open-signup"${wz.signupOpen ? ' checked' : ''} /> Anmeldung sofort öffnen (Skipper melden sich per Link oder QR-Code selbst an)</label>
        <label><input type="checkbox" id="wz-nomail"${wz.allowNoEmail ? ' checked' : ''} /> Anmeldung auch ohne Mail-Adresse erlauben (der Tracker öffnet sich direkt auf dem Handy)</label>
        <table class="wz-sum"><tbody>
          <tr><th>Art</th><td>${KIND_LABEL[wz.kind]}</td></tr>
          <tr><th>Name</th><td>${esc(wz.name)}</td></tr>
          <tr><th>Symbol</th><td>${ICON_LABEL[wz.icon] || ICON_LABEL.boat}</td></tr>
          <tr><th>Daten</th><td>${esc(wz.start || wz.end)} bis ${esc(wz.end)}</td></tr>
          <tr><th>Kurs</th><td>${c ? esc(c.name) : '<span class="hint">noch keiner</span>'}</td></tr>
          <tr><th>Wertung</th><td>${esc(hcSys ? hcSys.label : wz.hc.system)}${wz.hc.factor !== '' ? `, Faktor ${esc(wz.hc.factor)}` : ''}${cup ? `, Mindestdauer ${esc(wz.minRun)} s` : `, ${esc(wz.laps)} Runde${Number(wz.laps) === 1 ? '' : 'n'}, Zielschluss ${esc(wz.cutoff)} Min.`}</td></tr>
        </tbody></table>
        ${mailReady ? '' : '<p class="warn-text">Mailversand ist auf dem Server nicht eingerichtet: Anmeldungen mit Mail-Adresse melden sonst einen Fehler.</p>'}`;
      }
      default: {
        const ev = events.find((e) => e.id === wz.created) || {};
        return `<h2 style="margin-top:0">✓ ${esc(ev.name || wz.name)} ist eröffnet</h2>
        <div class="row"><div class="field grow"><label>Anmelde-Link (in die Gruppe der Teilnehmer schicken)</label><input type="text" readonly id="wz-link" value="${esc(ev.signupKey ? signupUrl(ev) : '')}" /></div>
          <button class="secondary" id="wz-copy">Link kopieren</button></div>
        <div class="row"><div class="field grow"><label>Zuschauer-Link</label><input type="text" readonly value="${esc(`${location.origin}/index.html?event=${ev.id || ''}`)}" /></div></div>
        <p class="hint">Den QR-Code zum Ausdrucken findest du in der Übersicht des Events.
          Nächster Schritt: ${cup ? 'Boote melden sich an und fahren los. Die Cup-Rangliste füllt sich von selbst.' : 'Wenn die Boote angemeldet sind, die erste Wettfahrt anlegen (Abschnitt „Wettfahrten“).'}</p>`;
      }
    }
  }
  function renderWizard() {
    if (!wz) return;
    const steps = wzSteps();
    const last = wz.step === steps.length - 1;
    $('wizard').innerHTML = `
      <div class="row" style="justify-content:space-between;margin:0 0 0.4rem"><b>Neues Event einrichten</b>${last ? '' : '<button type="button" class="secondary" id="wz-cancel">Abbrechen</button>'}</div>
      <ol class="wz-steps">${steps.map((t, i) => `<li class="${i === wz.step ? 'now' : i < wz.step ? 'done' : ''}">${i + 1}. ${t}</li>`).join('')}</ol>
      ${wzStepBody()}
      <p id="wz-err" class="error-msg" style="display:none"></p>
      <div class="wz-nav">
        ${wz.step > 0 && !last ? '<button type="button" class="secondary" id="wz-back">Zurück</button>' : ''}
        <div class="wz-right">${last ? '<button type="button" id="wz-done">Zur Übersicht des Events</button>'
          : wz.step === steps.length - 2 ? '<button type="button" id="wz-create">Event eröffnen</button>'
          : '<button type="button" id="wz-next">Weiter</button>'}</div>
      </div>`;
    const on = (id, ev, fn) => { if ($(id)) $(id).addEventListener(ev, fn); };
    const err = (m) => { $('wz-err').textContent = m; $('wz-err').style.display = m ? 'block' : 'none'; };
    on('wz-cancel', 'click', closeWizard);
    on('wz-done', 'click', closeWizard);
    on('wz-back', 'click', () => { wzRead(); wz.step -= 1; renderWizard(); });
    on('wz-next', 'click', () => {
      wzRead();
      const m = wzCheck();
      if (m) { err(m); return; }
      if (wz.step === 2) {     // Vorgaben aus dem Kurs, solange noch nichts eingegeben ist
        const c = wzCourse();
        if (wz.laps == null) wz.laps = c && c.lapMode !== 'distance' ? c.laps : (c ? 1 : 2);
        if (wz.cutoff == null) wz.cutoff = (c && c.cutoffMinutes) || 180;
        if (wz.minRun == null) wz.minRun = (c && c.minLapSeconds) || 120;
      }
      wz.step += 1;
      renderWizard();
    });
    $('wizard').querySelectorAll('.wz-kind').forEach((b) => b.addEventListener('click', () => {
      if (wz.kind !== b.dataset.wzkind) { wz.laps = wz.cutoff = wz.minRun = null; }
      wz.kind = b.dataset.wzkind;
      wz.step = 1;
      renderWizard();
    }));
    $('wizard').querySelectorAll('.wz-icon').forEach((b) => b.addEventListener('click', () => {
      wzRead();
      wz.icon = b.dataset.wzicon;
      renderWizard();
    }));
    $('wizard').querySelectorAll('.wz-pick').forEach((b) => b.addEventListener('click', () => {
      wz.courseId = b.closest('.course-card').dataset.id;
      wz.laps = wz.cutoff = wz.minRun = null;
      renderWizard();
    }));
    on('wz-q', 'input', () => { wz.q = $('wz-q').value; const pos = $('wz-q').selectionStart; renderWizard(); $('wz-q').focus(); $('wz-q').setSelectionRange(pos, pos); });
    on('wz-reload', 'click', guard(async (e) => { e.preventDefault(); regatta = await api('/api/regatta'); renderWizard(); }));
    on('wz-nocourse', 'click', (e) => { e.preventDefault(); wz.courseId = null; wz.laps = wz.cutoff = null; wz.step = 3; wz.laps = 2; wz.cutoff = 180; renderWizard(); });
    if ($('wz-hc')) {
      bindHandicap($('wz-hc'), $('wz-hc-note'));
      if (wz.hc.factor === '') $('wz-hcsys').dispatchEvent(new Event('change'));     // Faktor des Systems vorbelegen
      else if (wz.hc.list && [...$('wz-hclist').options].some((o) => o.value === wz.hc.list)) $('wz-hclist').value = wz.hc.list;
    }
    on('wz-create', 'click', guard(async () => {
      wzRead();
      const body = {
        name: wz.name, kind: wz.kind, startDate: wz.start || wz.end, endDate: wz.end, courseId: wz.courseId || undefined,
        signupOpen: wz.signupOpen, allowNoEmail: wz.allowNoEmail, icon: wz.icon
      };
      if (wz.kind === 'cup') body.cup = { minRunSeconds: wz.minRun, handicap: wz.hc };
      else body.raceDefaults = { laps: wz.laps, cutoffMin: wz.cutoff, handicap: wz.hc };
      $('wz-create').disabled = true;
      try {
        const r = await api('/api/admin/events', 'POST', body);
        wz.created = r.event.id;
        setEvent(r.event.id);
        prefilledFor = null;
        await load();
        wz.step += 1;
        renderWizard();
      } finally { if ($('wz-create')) $('wz-create').disabled = false; }
    }));
    on('wz-copy', 'click', () => navigator.clipboard.writeText($('wz-link').value).then(() => { $('wz-copy').textContent = 'Kopiert!'; }));
    const first = $('wizard').querySelector('#wz-name');
    if (first && !first.value) first.focus();
  }

  let firstLoad = true;
  load().then(() => { loadDrafts(); firstLoad = false; }).catch((e) => alert(e.message));
  // Auto-Refresh der Ergebnisse (nicht waehrend ein Korrektur-Formular offen ist)
  // Kein Auto-Refresh, solange in ein Feld getippt wird (Fokus in Eingabefeld/Auswahl) oder ungespeicherte Boots-Eingaben existieren.
  const typing = () => { const a = document.activeElement; return !!a && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName); };
  setInterval(() => { if (!firstLoad && !wz && !openRows.size && !typing() && !Object.keys(boatDraft).length && !document.activeElement.closest('#races,#cups')) load().catch(() => {}); }, 10000);
})();
