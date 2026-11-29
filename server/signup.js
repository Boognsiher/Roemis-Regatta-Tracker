'use strict';

/**
 * Selbst-Anmeldung zu einem Event: Der Skipper oeffnet den Anmelde-Link des Events (/anmelden.html?k=<signupKey>), gibt Mail-Adresse,
 * Segelnummer, Steuermann und Klasse ein. Der Server legt einen Tracker an, registriert das Boot im Event und schickt den persoenlichen
 * Tracker-Link per Mail. Der Link wird nie im Browser angezeigt, nur gemailt (so kommt er auf das Handy des Skippers, und eine falsche
 * Adresse faellt auf).
 * Gleiche Mail + gleiche Segelnummer im selben Event: kein neuer Tracker, der bestehende Link wird noch einmal geschickt (Mail verloren).
 * Mail-Adressen liegen nur hier (signup.json), nicht in den oeffentlichen Regatta-Daten.
 */

const path = require('path');
const store = require('./store');
const regatta = require('./regatta');

const FILE = path.join(store.DATA_DIR, 'signup.json');
const data = Object.assign({ entries: [] }, store.loadJson(FILE, {}));
const save = () => store.saveJsonAtomic(FILE, data);

const EMAIL_RE = /^[^\s@<>"'(),;:]+@[^\s@<>"'(),;:]+\.[a-z]{2,}$/i;
const RESEND_MS = 2 * 60000;          // denselben Link fruehestens nach 2 min noch einmal schicken
const MAX_PER_EMAIL = 3;              // Boote je Mail-Adresse und Event
const MAX_PER_EVENT = 500;
const MAX_MAILS_PER_IP_HOUR = 10;     // Schutz gegen Missbrauch als Mail-Schleuder (wer den Anmelde-Link hat)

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
function info(key) {
  const ev = eventOrThrow(key);
  return {
    event: { id: ev.id, name: ev.name, signupOpen: ev.signupOpen },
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
  if (!mailer) throw err(503, 'Der Mailversand ist noch nicht eingerichtet - bitte bei der Wettfahrtleitung melden');
  const email = String(body.email || '').trim().toLowerCase().slice(0, 200);
  const sailNo = String(body.sailNo || '').trim().slice(0, 20);
  const helm = String(body.helm || '').trim().slice(0, 60);
  const cls = regatta.state.classes.find((c) => c.id === body.classId);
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
  if (created) data.entries.push({ trackerId: tracker.id, eventId: ev.id, email, sailNo, at: now, lastMailAt: now, mails: 1 });
  else Object.assign(entry, { sailNo, lastMailAt: now, mails: (entry.mails || 1) + 1 });
  save();
  return { email, resent: !created, trackerId: tracker.id, created };
}

/** Fuer die Wettfahrtleitung: Anmeldungen eines Events (mit Mail-Adresse). */
function listForEvent(eventId) {
  purge();
  return data.entries.filter((e) => e.eventId === eventId).map((e) => ({ trackerId: e.trackerId, email: e.email, sailNo: e.sailNo, at: e.at, lastMailAt: e.lastMailAt, mails: e.mails || 1 }));
}

module.exports = { info, signup, listForEvent, setMailer, buildMail, _data: data, _ipLog: ipLog };
