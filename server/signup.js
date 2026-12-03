'use strict';

/**
 * Selbst-Anmeldung zu einem Event: Der Skipper oeffnet den Anmelde-Link des Events (/anmelden.html?k=<signupKey>, auch als QR-Code),
 * gibt Segelnummer, Steuermann, Klasse und optional seine Mail-Adresse ein. Der Server legt einen Tracker an und registriert das Boot im Event.
 * Mit Mail: der persoenliche Tracker-Link kommt per Mail (nicht im Browser) - er laesst sich spaeter erneut schicken, und Rundmails erreichen ihn.
 * Ohne Mail (wenn das Event es erlaubt, allowNoEmail): der Link wird direkt zurueckgegeben und auf diesem Handy geoeffnet; verloren geht er
 * dann nur ueber die Wettfahrtleitung wieder (Uebersicht: "Link kopieren").
 * Gleiche Mail + gleiche Segelnummer im selben Event: kein neuer Tracker, der bestehende Link wird noch einmal geschickt (Mail verloren).
 * Mail-Adressen liegen nur hier (signup.json), nicht in den oeffentlichen Regatta-Daten.
 */

const path = require('path');
const store = require('./store');
const regatta = require('./regatta');

const FILE = path.join(store.DATA_DIR, 'signup.json');
const data = Object.assign({ entries: [], messages: [] }, store.loadJson(FILE, {}));
const save = () => store.saveJsonAtomic(FILE, data);

const EMAIL_RE = /^[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}$/i;
const RESEND_MS = 2 * 60000;          // denselben Link fruehestens nach 2 min noch einmal schicken
const MAX_PER_EMAIL = 3;              // Boote je Mail-Adresse und Event
const MAX_PER_EVENT = 500;
// Schutz gegen Missbrauch (Mail-Schleuder, Massen-Anlage) durch jemanden mit dem Anmelde-Link. Bewusst grosszuegig: am Steg melden sich oft
// viele Boote ueber dasselbe Vereins-WLAN (eine IP) an.
const MAX_MAILS_PER_IP_HOUR = 60;

let mailer = null;
const setMailer = (m) => { mailer = m || null; };
const ipLog = new Map();               // ip -> [ts]

const normSail = (s) => String(s || '').toLowerCase().replace(/[\s\-/_.]+/g, '');
const alive = (e) => !!store.getTracker(e.trackerId);
const err = (status, message) => regatta.httpError(status, message);

/** Eintraege geloeschter Tracker entfernen (Mail-Adressen nicht laenger aufheben als noetig). */
function purge() {
  const before = data.entries.length;
  data.entries = data.entries.filter(alive);
  if (data.entries.length !== before) save();
}

function eventOrThrow(key) {
  const ev = regatta.eventByKey(key);
  if (!ev) throw err(401, 'Anmelde-Link ungültig - bitte den aktuellen Link der Wettfahrtleitung verwenden');
  return ev;
}

/** Was die Anmeldeseite braucht: Event-Name, offen?, Mail eingerichtet?, Klassen fuer die Auswahl. */
const allowsNoEmail = (ev) => ev.allowNoEmail !== false;

function info(key) {
  const ev = eventOrThrow(key);
  return {
    event: { id: ev.id, name: ev.name, signupOpen: ev.signupOpen, allowNoEmail: allowsNoEmail(ev) },
    mailReady: !!mailer,
    classes: regatta.state.classes.map((c) => ({ id: c.id, name: c.name, aliases: c.aliases || undefined }))
  };
}

function buildMail({ to, ev, sailNo, helm, className, link, baseUrl, resent }) {
  const hello = helm ? `Hallo ${helm}` : 'Hallo';
  const text = [
    `${hello}`,
    '',
    resent
      ? `hier noch einmal dein persönlicher Tracker-Link für «${ev.name}» (Segelnummer ${sailNo}, ${className}):`
      : `dein Boot ${sailNo} (${className}) ist für «${ev.name}» angemeldet. Mit diesem persönlichen Link sendet dein Handy während der Wettfahrten die Position:`,
    '',
    link,
    '',
    'Android (empfohlen, sendet auch bei ausgeschaltetem Bildschirm):',
    `  1. Tracker-App installieren: ${baseUrl}/app.html`,
    '  2. Danach den Link oben antippen - er öffnet sich direkt in der App.',
    '  3. Vor dem Start in der App START drücken.',
    '',
    'iPhone oder ohne App:',
    '  Den Link im Browser öffnen und «Start» drücken. Die Seite muss während der Wettfahrt offen bleiben.',
    '',
    'Bitte den Link nicht weitergeben: Wer ihn hat, sendet als dein Boot.',
    '',
    `Diese Mail wurde automatisch verschickt, weil sich jemand mit dieser Adresse auf ${baseUrl.replace(/^https?:\/\//, '')} angemeldet hat.`,
    'Warst du das nicht, kannst du sie ignorieren.'
  ].join('\n');
  return { to, subject: `Tracker-Link: ${ev.name} - ${sailNo}`, text };
}

/**
 * Anmeldung ausfuehren. ctx: { baseUrl, ip, now }. Liefert { email, resent }.
 * Fehler (httpError): 401 Link ungueltig, 403 geschlossen/voll, 400 Eingaben, 409 Segelnummer schon vergeben, 429 zu oft, 502/503 Mail.
 */
async function signup(key, body = {}, ctx = {}) {
  const now = ctx.now || Date.now();
  const ev = eventOrThrow(key);
  if (!ev.signupOpen) throw err(403, 'Die Anmeldung für dieses Event ist geschlossen');
  const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
  const sailNo = String(body.sailNo || '').trim().slice(0, 20);
  const helm = String(body.helm || '').trim().slice(0, 60);
  const cls = regatta.state.classes.find((c) => c.id === body.classId);
  // (29.11.2026, Datenschutz) Zustimmung ist Pflicht: Positionen (Standortdaten) werden gespeichert und angezeigt
  if (body.consent !== true) throw err(400, 'Bitte der Datenschutzerklärung zustimmen (Häkchen)');
  const consentAt = now;
  if (!email) {
    if (!allowsNoEmail(ev)) throw err(400, 'Für dieses Event ist eine Mail-Adresse nötig');
    if (!sailNo) throw err(400, 'Segelnummer fehlt');
    if (!cls) throw err(400, 'Bitte eine Klasse wählen');
    return signupNoEmail(ev, { sailNo, helm, cls, consentAt }, ctx, now);
  }
  if (!mailer) throw err(503, 'Der Mailversand ist noch nicht eingerichtet - bitte ohne Mail anmelden oder bei der Wettfahrtleitung melden');
  if (!EMAIL_RE.test(email)) throw err(400, 'Bitte eine gültige Mail-Adresse eingeben');
  if (!sailNo) throw err(400, 'Segelnummer fehlt');
  if (!cls) throw err(400, 'Bitte eine Klasse wählen');

  purge();
  const mine = data.entries.filter((e) => e.eventId === ev.id && e.email === email);
  let entry = mine.find((e) => normSail(e.sailNo) === normSail(sailNo)) || null;
  // Segelnummer im Event schon vergeben (andere Mail oder von der Wettfahrtleitung eingetragen)?
  const taken = Object.entries(regatta.state.boats).some(([tid, b]) => b.eventId === ev.id && normSail(b.sailNo) === normSail(sailNo)
    && store.getTracker(tid) && !(entry && entry.trackerId === tid));
  if (taken) throw err(409, `Die Segelnummer ${sailNo} ist in diesem Event schon angemeldet. Bitte bei der Wettfahrtleitung melden.`);
  if (entry && now - (entry.lastMailAt || 0) < RESEND_MS) {
    throw err(429, 'Die Mail wurde gerade erst verschickt - bitte ein paar Minuten warten und auch im Spam-Ordner nachsehen.');
  }
  if (!entry && mine.length >= MAX_PER_EMAIL) throw err(429, `Mit dieser Mail-Adresse sind schon ${mine.length} Boote angemeldet`);
  if (!entry && data.entries.filter((e) => e.eventId === ev.id).length >= MAX_PER_EVENT) throw err(403, 'Das Event ist voll');
  const ip = ctx.ip || 'unknown';
  const recent = (ipLog.get(ip) || []).filter((t) => now - t < 3600000);
  if (recent.length >= MAX_MAILS_PER_IP_HOUR) throw err(429, 'Zu viele Anmeldungen von diesem Gerät - bitte später nochmal versuchen');

  const name = `${sailNo} ${helm}`.trim();
  const created = !entry;
  const tracker = created ? store.createTracker(name) : store.getTracker(entry.trackerId);
  const prevBoat = regatta.state.boats[tracker.id] ? { ...regatta.state.boats[tracker.id] } : null;
  try {
    regatta.registerBoat(tracker.id, { sailNo, helm, classId: cls.id }, { eventId: ev.id });
    if (!created) store.renameTracker(tracker.id, name);
  } catch (e) {
    if (created) store.deleteTracker(tracker.id);
    throw e;
  }
  const baseUrl = String(ctx.baseUrl || '').replace(/\/+$/, '');
  const link = `${baseUrl}/t/${tracker.id}?token=${tracker.token}`;
  try {
    await mailer.send(buildMail({ to: email, ev, sailNo, helm, className: cls.name, link, baseUrl, resent: !created }));
  } catch (e) {
    console.warn(`[mail] Versand fehlgeschlagen (Event ${ev.id}): ${e && e.message}`);
    if (created) { regatta.unregisterBoat(tracker.id); store.deleteTracker(tracker.id); }
    else if (prevBoat) regatta.registerBoat(tracker.id, prevBoat, { eventId: prevBoat.eventId || null });
    throw err(502, 'Die Mail konnte nicht verschickt werden. Bitte die Adresse prüfen oder später nochmal versuchen.');
  }
  recent.push(now);
  ipLog.set(ip, recent);
  if (created) data.entries.push({ trackerId: tracker.id, eventId: ev.id, email, sailNo, at: now, consentAt, lastMailAt: now, mails: 1 });
  else Object.assign(entry, { sailNo, consentAt, lastMailAt: now, mails: (entry.mails || 1) + 1 });
  save();
  // Neu angelegt und das Event erlaubt die Anmeldung ohne Mail: Link auch direkt zurueckgeben (die App verbindet sofort, die Webseite
  // bietet "Tracker oeffnen"). Die Mail ist dann nicht der einzige Weg zum Link - das ist sie ohne Mail-Pflicht ohnehin nicht.
  // Nie beim erneuten Anfordern: sonst bekaeme jeder, der Mail-Adresse und Segelnummer kennt, den Link eines fremden Boots.
  return { email, resent: !created, trackerId: tracker.id, created, ...(created && allowsNoEmail(ev) ? { link: trackerLink(baseUrl, tracker) } : {}) };
}

/**
 * Anmeldung ohne Mail: Tracker anlegen, Boot im Event registrieren, Link direkt zurueckgeben (die Anmeldeseite oeffnet ihn).
 * Eine schon vergebene Segelnummer wird abgelehnt (ohne Mail laesst sich nicht pruefen, ob es derselbe Skipper ist).
 */
function signupNoEmail(ev, { sailNo, helm, cls, consentAt }, ctx, now) {
  purge();
  const taken = Object.entries(regatta.state.boats).some(([tid, b]) => b.eventId === ev.id && normSail(b.sailNo) === normSail(sailNo) && store.getTracker(tid));
  if (taken) throw err(409, `Die Segelnummer ${sailNo} ist in diesem Event schon angemeldet. Link verloren? Bitte bei der Wettfahrtleitung melden.`);
  if (data.entries.filter((e) => e.eventId === ev.id).length >= MAX_PER_EVENT) throw err(403, 'Das Event ist voll');
  const ip = ctx.ip || 'unknown';
  const recent = (ipLog.get(ip) || []).filter((t) => now - t < 3600000);
  if (recent.length >= MAX_MAILS_PER_IP_HOUR) throw err(429, 'Zu viele Anmeldungen von diesem Gerät - bitte später nochmal versuchen');
  const tracker = store.createTracker(`${sailNo} ${helm}`.trim());
  try {
    regatta.registerBoat(tracker.id, { sailNo, helm, classId: cls.id }, { eventId: ev.id });
  } catch (e) {
    store.deleteTracker(tracker.id);
    throw e;
  }
  recent.push(now);
  ipLog.set(ip, recent);
  data.entries.push({ trackerId: tracker.id, eventId: ev.id, email: null, sailNo, at: now, consentAt, lastMailAt: null, mails: 0 });
  save();
  return { email: null, resent: false, trackerId: tracker.id, created: true, link: trackerLink(ctx.baseUrl || '', tracker) };
}

/** Fuer die Wettfahrtleitung: Anmeldungen eines Events (mit Mail-Adresse). */
function listForEvent(eventId) {
  purge();
  return data.entries.filter((e) => e.eventId === eventId).map((e) => ({ trackerId: e.trackerId, email: e.email, sailNo: e.sailNo, at: e.at, lastMailAt: e.lastMailAt, mails: e.mails || 1 }));
}

/**
 * Uebersicht fuer die Wettfahrtleitung: ALLE Boote des Events (selbst angemeldet oder von der Wettfahrtleitung eingetragen),
 * je Boot Segelnummer, Steuermann, Klasse, Mail (falls selbst angemeldet), Anmeldezeit und ob der Tracker gerade sendet.
 */
function overview(eventId, ctx = {}) {
  purge();
  const byTracker = new Map(data.entries.filter((e) => e.eventId === eventId).map((e) => [e.trackerId, e]));
  const rows = [];
  for (const [trackerId, b] of Object.entries(regatta.state.boats)) {
    if (b.eventId !== eventId) continue;
    const tr = store.getTracker(trackerId);
    if (!tr) continue;
    const e = byTracker.get(trackerId);
    const pub = store.getPublicTracker(trackerId, { trail: false }) || {};
    const cls = regatta.state.classes.find((c) => c.id === b.classId);
    rows.push({
      trackerId, sailNo: b.sailNo, helm: b.helm, className: cls ? cls.name : '', email: e ? e.email : null,
      at: e ? e.at : tr.createdAt, selfSignup: !!e, mails: e && e.email ? e.mails || 1 : 0, lastMailAt: e ? e.lastMailAt : null,
      link: trackerLink(ctx.baseUrl || '', tr),           // nur fuer die Wettfahrtleitung (z. B. wenn ein Skipper ohne Mail seinen Link verloren hat)
      online: !!pub.online, lastTs: pub.latest ? pub.latest.ts : null
    });
  }
  return rows.sort((a, b) => String(a.sailNo).localeCompare(String(b.sailNo), 'de', { numeric: true }));
}

const trackerLink = (baseUrl, tr) => `${String(baseUrl).replace(/\/+$/, '')}/t/${tr.id}?token=${tr.token}`;

/** Wettfahrtleitung schickt einem selbst angemeldeten Boot den Tracker-Link noch einmal (ohne Sperrfrist). */
async function resendLink(eventId, trackerId, ctx = {}) {
  const ev = regatta.eventById(eventId);
  if (!ev) throw err(404, 'Event unbekannt');
  if (!mailer) throw err(503, 'Der Mailversand ist nicht eingerichtet');
  purge();
  const e = data.entries.find((x) => x.eventId === eventId && x.trackerId === trackerId && x.email);
  if (!e) throw err(404, 'Für dieses Boot gibt es keine Mail-Adresse (nicht selbst angemeldet)');
  const tr = store.getTracker(trackerId);
  const b = regatta.state.boats[trackerId] || {};
  const cls = regatta.state.classes.find((c) => c.id === b.classId);
  const baseUrl = String(ctx.baseUrl || '').replace(/\/+$/, '');
  try {
    await mailer.send(buildMail({ to: e.email, ev, sailNo: b.sailNo || e.sailNo, helm: b.helm || '', className: cls ? cls.name : '', link: trackerLink(baseUrl, tr), baseUrl, resent: true }));
  } catch (x) {
    console.warn(`[mail] Versand fehlgeschlagen (Event ${ev.id}): ${x && x.message}`);
    throw err(502, 'Die Mail konnte nicht verschickt werden');
  }
  Object.assign(e, { lastMailAt: ctx.now || Date.now(), mails: (e.mails || 1) + 1 });
  save();
  return { email: e.email };
}

const MAX_SUBJECT = 150;
const MAX_TEXT = 5000;

/**
 * Nachricht der Wettfahrtleitung an alle selbst angemeldeten Teilnehmer des Events. Jede Adresse bekommt eine eigene Mail
 * (niemand sieht die Adressen der anderen); hat eine Adresse mehrere Boote, kommt sie einmal. attachLinks: den persoenlichen
 * Tracker-Link (bzw. die Links) unten anhaengen, z. B. als Erinnerung vor dem Start.
 * Liefert { sent, failed: [email] }; die Nachricht wird mit Ergebnis protokolliert (messagesFor).
 */
async function broadcast(eventId, { subject, text, attachLinks } = {}, ctx = {}) {
  const ev = regatta.eventById(eventId);
  if (!ev) throw err(404, 'Event unbekannt');
  if (!mailer) throw err(503, 'Der Mailversand ist nicht eingerichtet');
  const subj = String(subject || '').replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_SUBJECT);
  const body = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!subj) throw err(400, 'Betreff fehlt');
  if (!body) throw err(400, 'Text fehlt');
  if (body.length > MAX_TEXT) throw err(400, `Text zu lang (höchstens ${MAX_TEXT} Zeichen)`);
  purge();
  const baseUrl = String(ctx.baseUrl || '').replace(/\/+$/, '');
  const byEmail = new Map();
  for (const e of data.entries.filter((x) => x.eventId === eventId && x.email)) {
    const b = regatta.state.boats[e.trackerId];
    if (!b || b.eventId !== eventId) continue;         // Boot inzwischen in ein anderes Event verschoben
    if (!byEmail.has(e.email)) byEmail.set(e.email, []);
    byEmail.get(e.email).push({ sailNo: b.sailNo || e.sailNo, tr: store.getTracker(e.trackerId) });
  }
  if (!byEmail.size) throw err(400, 'Keine Empfänger: in diesem Event hat sich noch niemand mit Mail-Adresse angemeldet');
  const host = baseUrl.replace(/^https?:\/\//, '');
  const failed = [];
  let sent = 0;
  const jobs = [...byEmail.entries()];
  const worker = async () => {
    for (let j = jobs.shift(); j; j = jobs.shift()) {
      const [to, boats] = j;
      const links = attachLinks ? ['', '', boats.length > 1 ? 'Deine Tracker-Links:' : 'Dein Tracker-Link:', ...boats.map((x) => `  ${x.sailNo}: ${trackerLink(baseUrl, x.tr)}`)] : [];
      const footer = ['', '', '--', `Nachricht der Wettfahrtleitung zu «${ev.name}», verschickt über ${host} an alle angemeldeten Teilnehmer.`];
      try {
        await mailer.send({ to, subject: `${ev.name}: ${subj}`, text: [body, ...links, ...footer].join('\n') });
        sent += 1;
      } catch (x) {
        failed.push(to);
        console.warn(`[mail] Rundmail an einen Empfaenger fehlgeschlagen (Event ${ev.id}): ${x && x.message}`);
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);   // hoechstens 3 Mails gleichzeitig
  const msg = { eventId, at: ctx.now || Date.now(), subject: subj, text: body, attachLinks: !!attachLinks, recipients: byEmail.size, sent, failed };
  data.messages.push(msg);
  save();
  return { sent, failed, recipients: byEmail.size };
}

/**
 * Loeschfrist erreicht (server/retention.js): alle Anmeldungen des Events (Mail-Adressen) entfernen und die Adressen nicht
 * zugestellter Rundmails aus dem Protokoll streichen. Betreff/Text der Rundmails bleiben (enthalten keine Adressen).
 */
function forgetEvent(eventId) {
  const before = data.entries.length;
  data.entries = data.entries.filter((e) => e.eventId !== eventId);
  for (const m of data.messages) if (m.eventId === eventId && m.failed && m.failed.length) m.failed = m.failed.map(() => '(gelöscht)');
  save();
  return before - data.entries.length;
}

/** Verschickte Rundmails eines Events (neueste zuerst). */
const messagesFor = (eventId) => data.messages.filter((m) => m.eventId === eventId).slice().reverse();


/**
 * Event wechseln mit demselben Tracker (Tracker-Seite/App): Anmelde-Link oder -Schluessel des neuen Events. Das Boot (Segelnummer, Steuermann, Klasse)
 * wird ins neue Event verschoben; der Tracker-Link bleibt gleich. Geschlossene Anmeldung und schon vergebene Segelnummer lehnen ab.
 * key darf der ganze Link (.../anmelden.html?k=...) oder nur der Schluessel sein.
 */
function switchEvent(trackerId, keyOrLink) {
  let key = String(keyOrLink || '').trim();
  const m = key.match(/[?&]k=([^&#\s]+)/);
  if (m) { try { key = decodeURIComponent(m[1]); } catch { key = m[1]; } }
  const ev = eventOrThrow(key);
  if (!ev.signupOpen) throw err(403, 'Die Anmeldung für dieses Event ist geschlossen');
  const boat = regatta.state.boats[trackerId];
  if (!boat) throw err(400, 'Bitte zuerst das Boot registrieren (Segelnummer und Klasse speichern)');
  if (boat.eventId === ev.id) return { boat, event: { id: ev.id, name: ev.name }, changed: false };
  const taken = Object.entries(regatta.state.boats).some(([tid, b]) => tid !== trackerId && b.eventId === ev.id && normSail(b.sailNo) === normSail(boat.sailNo) && store.getTracker(tid));
  if (taken) throw err(409, `Die Segelnummer ${boat.sailNo} ist in diesem Event schon angemeldet. Bitte bei der Wettfahrtleitung melden.`);
  const moved = regatta.registerBoat(trackerId, boat, { eventId: ev.id });
  return { boat: moved, event: { id: ev.id, name: ev.name }, changed: true };
}

module.exports = { switchEvent, info, signup, listForEvent, overview, resendLink, broadcast, messagesFor, forgetEvent, setMailer, buildMail, _data: data, _ipLog: ipLog };
