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
    if (!data.mailReady) { fail('Die Anmeldung per Mail ist noch nicht eingerichtet. Bitte bei der Wettfahrtleitung melden.'); return; }
    classes = data.classes;
    refill();
    $('form').style.display = 'block';
  }

  $('cls-q').addEventListener('input', refill);
  $('form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const msg = $('msg');
    msg.style.display = 'none';
    const body = { email: $('email').value.trim(), sailNo: $('sail').value.trim(), helm: $('helm').value.trim(), classId: $('cls').value };
    if (!body.email || !body.sailNo || !body.classId) { msg.textContent = 'Bitte Mail-Adresse, Segelnummer und Klasse angeben.'; msg.style.display = 'block'; return; }
    $('send').disabled = true;
    $('send').textContent = 'Wird gesendet …';
    try {
      const res = await fetch(api, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Fehler (${res.status})`);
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
      $('send').textContent = 'Anmelden und Link per Mail erhalten';
    }
  });
  $('again').addEventListener('click', () => {
    $('sail').value = ''; $('helm').value = '';
    $('done').style.display = 'none';
    $('form').style.display = 'block';
  });
  init().catch(() => fail('Server nicht erreichbar - bitte später nochmal versuchen.'));
})();
