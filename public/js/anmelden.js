/**
 * Selbst-Anmeldung zu einem Event (/anmelden.html?k=<Anmelde-Schluessel>). Der Server schickt den Tracker-Link per Mail;
 * diese Seite zeigt ihn nie an.
 */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const key = new URLSearchParams(location.search).get('k') || '';
  const api = `/api/signup/${encodeURIComponent(key)}`;
  let classes = [];
  let mailReady = false;
  let allowNoEmail = false;

  const fail = (text) => { $('load-error').textContent = text; $('load-error').style.display = 'block'; };
  const refill = () => {
    const r = ClassFilter.fill($('cls'), classes, { query: $('cls-q').value, selectedId: $('cls').value });
    $('cls-hint').textContent = ClassFilter.hint(r, $('cls-q').value);
  };

  async function init() {
    if (!key) { fail('Kein Anmelde-Link. Bitte den Link der Wettfahrtleitung verwenden.'); return; }
    const res = await fetch(api);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { fail(data.error || 'Anmeldung nicht verfügbar'); return; }
    $('ev-title').textContent = `Anmeldung: ${data.event.name}`;
    document.title = `Anmeldung - ${data.event.name}`;
    if (!data.event.signupOpen) { fail('Die Anmeldung für dieses Event ist geschlossen.'); return; }
    mailReady = data.mailReady;
    allowNoEmail = data.event.allowNoEmail;
    if (!mailReady && !allowNoEmail) { fail('Die Anmeldung per Mail ist noch nicht eingerichtet. Bitte bei der Wettfahrtleitung melden.'); return; }
    // Mail ist Pflicht (nur Mail), optional (beides) oder nicht moeglich (Versand nicht eingerichtet -> Feld ausblenden)
    if (!mailReady) $('email-field').style.display = 'none';
    if (allowNoEmail) { $('intro-mail').style.display = 'none'; $('intro-both').style.display = 'block'; }
    if (allowNoEmail && mailReady) $('email-label').textContent = 'Mail-Adresse (optional)';
    if (allowNoEmail && !mailReady) $('intro-both').innerHTML = 'Melde dein Boot an – <b>am besten auf dem Handy, das während der Wettfahrten mit an Bord ist.</b> Der Tracker öffnet sich danach direkt hier.';
    classes = data.classes;
    refill();
    $('form').style.display = 'block';
  }

  $('cls-q').addEventListener('input', refill);
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('msg');
    msg.style.display = 'none';
    const body = { email: $('email').value.trim(), sailNo: $('sail').value.trim(), helm: $('helm').value.trim(), classId: $('cls').value, consent: $('consent').checked };
    if ((!body.email && !allowNoEmail) || !body.sailNo || !body.classId) { msg.textContent = `Bitte ${allowNoEmail ? '' : 'Mail-Adresse, '}Segelnummer und Klasse angeben.`; msg.style.display = 'block'; return; }
    if (!body.consent) { msg.textContent = 'Bitte der Datenschutzerklärung zustimmen (Häkchen).'; msg.style.display = 'block'; return; }
    $('send').disabled = true;
    $('send').textContent = 'Wird gesendet …';
    try {
      const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
      if (data.link) {
        // Ohne Mail: Tracker direkt oeffnen (Antippen -> Android oeffnet den Link in der App, falls installiert)
        $('direct-text').textContent = `Dein Boot ${body.sailNo} ist angemeldet${data.email ? ` – der Link ging zusätzlich an ${data.email}` : ''}. Jetzt den Tracker öffnen und vor dem Start „Start“ drücken.`;
        $('nomail-warn').style.display = data.email ? 'none' : '';
        $('open-tracker').href = data.link;
        $('copy-link').onclick = () => navigator.clipboard.writeText(data.link).then(() => { $('copy-link').textContent = 'Kopiert!'; });
        $('form').style.display = 'none';
        $('done-direct').style.display = 'block';
        return;
      }
      $('done-text').textContent = data.resent
        ? `Du warst schon angemeldet. Wir haben deinen Tracker-Link noch einmal an ${data.email} geschickt.`
        : `Dein Boot ${body.sailNo} ist angemeldet. Der Tracker-Link geht an ${data.email}.`;
      $('form').style.display = 'none';
      $('done').style.display = 'block';
    } catch (err) {
      msg.textContent = err.message;
      msg.style.display = 'block';
    } finally {
      $('send').disabled = false;
      $('send').textContent = 'Anmelden';
    }
  });
  $('again').addEventListener('click', () => {
    $('sail').value = ''; $('helm').value = '';
    $('done').style.display = 'none';
    $('form').style.display = 'block';
  });
  init().catch(() => fail('Server nicht erreichbar - bitte später nochmal versuchen.'));
})();
