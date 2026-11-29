'use strict';
// Events (Boote und Wettfahrten getrennt) und Selbst-Anmeldung mit Mail (29.11.2026)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-events-'));
const store = require('../server/store');
const regatta = require('../server/regatta');
const signup = require('../server/signup');

const lat0 = 46.84, lon0 = 10.52;
const mLon = (Math.PI / 180) * 6371000 * Math.cos((lat0 * Math.PI) / 180);
const mLat = (Math.PI / 180) * 6371000;
const pt = (x, y) => ({ lat: lat0 + y / mLat, lon: lon0 + x / mLon });
const GUN = Date.UTC(2026, 6, 4, 9, 0, 0);
function sail(t0, speed) {
  const out = [];
  let t = t0;
  for (const [y0, y1] of [[-200, 800], [800, -200]]) {
    const n = Math.round(Math.abs(y1 - y0) / speed);
    for (let k = 0; k < n; k += 1) { out.push({ ...pt(0, y0 + (y1 - y0) * (k / n)), ts: t, speed }); t += 1000; }
  }
  out.push({ ...pt(0, -200), ts: t, speed });
  return out;
}

regatta.createCourse({ kind: 'bounce' });
regatta.setLine({ a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 400) });
regatta.setCourse([pt(0, 800)], 250, true);
const cls = regatta.addClass('Event Klasse', 100);

const sent = [];
let failNext = false;
const testMailer = { send: async (m) => { if (failNext) { failNext = false; throw new Error('SMTP down'); } sent.push(m); } };
signup.setMailer(testMailer);
const ctx = (extra = {}) => ({ baseUrl: 'https://regattazeit.ch', ip: '1.2.3.4', ...extra });

test('Wettfahrt wertet nur die Boote ihres Events; ohne Event = Boote ohne Event', () => {
  const evA = regatta.createEvent({ name: 'Herbst A' });
  const evB = regatta.createEvent({ name: 'Herbst B' });
  const mk = (n, eventId) => {
    const t = store.createTracker(n);
    regatta.registerBoat(t.id, { sailNo: n, helm: '', classId: cls.id }, { eventId });
    sail(GUN, 4).forEach((f) => store.recordPosition(t.id, f));
    return t;
  };
  const a = mk('A1', evA.id), b = mk('B1', evB.id), n = mk('N1', undefined);
  const ids = (race) => regatta.computeResults(race, GUN + 3600000).entries.map((e) => e.trackerId).sort();
  const rA = regatta.createRace({ name: 'A', laps: 1, lapMode: 'bounce', startTs: GUN, eventId: evA.id });
  const rB = regatta.createRace({ name: 'B', laps: 1, lapMode: 'bounce', startTs: GUN, eventId: evB.id });
  const rN = regatta.createRace({ name: 'N', laps: 1, lapMode: 'bounce', startTs: GUN });
  assert.deepStrictEqual(ids(rA), [a.id]);
  assert.deepStrictEqual(ids(rB), [b.id]);
  assert.deepStrictEqual(ids(rN), [n.id]);
  // Skipper aendert seine Angaben (ohne eventId): das Event bleibt
  regatta.registerBoat(a.id, { sailNo: 'A1x', helm: 'Anna', classId: cls.id });
  assert.strictEqual(regatta.state.boats[a.id].eventId, evA.id);
  // Freigeben friert nur die Boote des Events ein
  regatta.setOfficial(rA.id, true);
  assert.deepStrictEqual(Object.keys(rA.frozen.boats), [a.id]);
  // Oeffentlich: Events ohne Anmelde-Schluessel, Wettfahrten mit eventId
  const pub = regatta.publicState();
  assert.ok(pub.events.every((e) => !('signupKey' in e)));
  assert.strictEqual(pub.races.find((r) => r.id === rB.id).eventId, evB.id);
  assert.throws(() => regatta.createRace({ name: 'X', eventId: 'gibtsnicht' }), (e) => e.status === 404);
  // Event mit Booten/Wettfahrten laesst sich nicht loeschen, ein leeres schon
  assert.throws(() => regatta.deleteEvent(evB.id), (e) => e.status === 409);
  const empty = regatta.createEvent({ name: 'Leer' });
  regatta.deleteEvent(empty.id);
  assert.ok(!regatta.eventById(empty.id));
});

test('Selbst-Anmeldung: Tracker im Event, Link nur per Mail; gleiche Mail + Segelnummer schickt den Link noch einmal', async () => {
  const ev = regatta.createEvent({ name: 'Anmelde-Cup' });
  assert.throws(() => signup.info('falsch'), (e) => e.status === 401);
  const inf = signup.info(ev.signupKey);
  assert.strictEqual(inf.event.name, 'Anmelde-Cup');
  assert.strictEqual(inf.mailReady, true);
  assert.ok(inf.classes.some((c) => c.id === cls.id));

  const t0 = Date.now();
  const r = await signup.signup(ev.signupKey, { consent: true, email: ' Skipper@Example.ch ', sailNo: 'SUI 7', helm: 'Bea', classId: cls.id }, ctx({ now: t0 }));
  assert.strictEqual(r.created, true);
  assert.strictEqual(r.email, 'skipper@example.ch');
  const tr = store.getTracker(r.trackerId);
  assert.strictEqual(tr.name, 'SUI 7 Bea');
  assert.deepStrictEqual(regatta.state.boats[tr.id], { sailNo: 'SUI 7', helm: 'Bea', classId: cls.id, eventId: ev.id });
  const m = sent.at(-1);
  assert.strictEqual(m.to, 'skipper@example.ch');
  assert.ok(m.text.includes(`https://regattazeit.ch/t/${tr.id}?token=${tr.token}`));
  assert.ok(m.text.includes('https://regattazeit.ch/app.html'));
  assert.ok(m.text.includes('Anmelde-Cup'));

  // Gleich danach noch einmal: zu frueh
  await assert.rejects(signup.signup(ev.signupKey, { consent: true, email: 'skipper@example.ch', sailNo: 'sui7', helm: 'Bea', classId: cls.id }, ctx({ now: t0 + 1000 })), (e) => e.status === 429);
  // Nach 3 min: kein neuer Tracker, gleicher Link
  const n = store.listTrackers().length;
  const r2 = await signup.signup(ev.signupKey, { consent: true, email: 'skipper@example.ch', sailNo: 'sui7', helm: 'Bea', classId: cls.id }, ctx({ now: t0 + 180000 }));
  assert.strictEqual(r2.created, false);
  assert.strictEqual(r2.trackerId, tr.id);
  assert.strictEqual(store.listTrackers().length, n);
  assert.ok(sent.at(-1).text.includes(`/t/${tr.id}?token=${tr.token}`));

  // Gleiche Segelnummer mit anderer Mail: abgelehnt
  await assert.rejects(signup.signup(ev.signupKey, { consent: true, email: 'anders@example.ch', sailNo: 'SUI-7', helm: '', classId: cls.id }, ctx()), (e) => e.status === 409);
  // Mail-Adressen nicht in den oeffentlichen Daten, aber fuer die Wettfahrtleitung
  assert.ok(!JSON.stringify(regatta.publicState()).includes('skipper@example.ch'));
  assert.strictEqual(signup.listForEvent(ev.id)[0].email, 'skipper@example.ch');
});

test('Selbst-Anmeldung: Eingaben pruefen, geschlossen, Mail-Fehler raeumt auf', async () => {
  const ev = regatta.createEvent({ name: 'Pruef-Cup' });
  const k = ev.signupKey;
  await assert.rejects(signup.signup(k, { consent: true, email: 'kein-mail', sailNo: '1', classId: cls.id }, ctx()), (e) => e.status === 400);
  await assert.rejects(signup.signup(k, { consent: true, email: 'a@b.ch', sailNo: '', classId: cls.id }, ctx()), (e) => e.status === 400);
  await assert.rejects(signup.signup(k, { consent: true, email: 'a@b.ch', sailNo: '1', classId: 'x' }, ctx()), (e) => e.status === 400);

  const n = store.listTrackers().length;
  failNext = true;
  await assert.rejects(signup.signup(k, { consent: true, email: 'a@b.ch', sailNo: 'F1', classId: cls.id }, ctx()), (e) => e.status === 502);
  assert.strictEqual(store.listTrackers().length, n, 'kein Tracker ohne verschickte Mail');
  assert.strictEqual(signup.listForEvent(ev.id).length, 0);

  regatta.updateEvent(ev.id, { signupOpen: false });
  await assert.rejects(signup.signup(k, { consent: true, email: 'a@b.ch', sailNo: 'F1', classId: cls.id }, ctx()), (e) => e.status === 403);
  regatta.updateEvent(ev.id, { signupOpen: true, newKey: true });
  await assert.rejects(signup.signup(k, { consent: true, email: 'a@b.ch', sailNo: 'F1', classId: cls.id }, ctx()), (e) => e.status === 401, 'alter Link gilt nicht mehr');

  signup.setMailer(null);
  await assert.rejects(signup.signup(ev.signupKey, { consent: true, email: 'a@b.ch', sailNo: 'F1', classId: cls.id }, ctx()), (e) => e.status === 503);
  signup.setMailer(testMailer);

  // Geloeschter Tracker: Anmeldung (mit Mail-Adresse) verschwindet
  const r = await signup.signup(ev.signupKey, { consent: true, email: 'weg@b.ch', sailNo: 'W1', classId: cls.id }, ctx({ ip: '9.9.9.9' }));
  store.deleteTracker(r.trackerId);
  assert.strictEqual(signup.listForEvent(ev.id).length, 0);
});

test('Selbst-Anmeldung: hoechstens 60 Anmeldungen pro Stunde und Geraet', async () => {
  const ev = regatta.createEvent({ name: 'Flut-Cup' });
  for (let i = 0; i < 60; i += 1) {
    await signup.signup(ev.signupKey, { consent: true, email: `p${i}@x.ch`, sailNo: `X${i}`, classId: cls.id }, ctx({ ip: '5.5.5.5' }));
  }
  await assert.rejects(signup.signup(ev.signupKey, { consent: true, email: 'p99@x.ch', sailNo: 'X99', classId: cls.id }, ctx({ ip: '5.5.5.5' })), (e) => e.status === 429);
});

test('Uebersicht: alle Boote des Events (auch ohne Mail), Link erneut senden, Rundmail an alle einzeln', async () => {
  const ev = regatta.createEvent({ name: 'Rund-Cup' });
  const k = ev.signupKey;
  const a = await signup.signup(k, { consent: true, email: 'eins@x.ch', sailNo: 'R1', helm: 'Eva', classId: cls.id }, ctx({ ip: '7.7.7.1' }));
  const b = await signup.signup(k, { consent: true, email: 'eins@x.ch', sailNo: 'R2', helm: 'Eva', classId: cls.id }, ctx({ ip: '7.7.7.1' }));
  const c = await signup.signup(k, { consent: true, email: 'zwei@x.ch', sailNo: 'R3', helm: 'Max', classId: cls.id }, ctx({ ip: '7.7.7.2' }));
  // Von der Wettfahrtleitung eingetragen (ohne Mail)
  const manual = store.createTracker('Hand');
  regatta.registerBoat(manual.id, { sailNo: 'R0', helm: 'Hand', classId: cls.id }, { eventId: ev.id });

  const ov = signup.overview(ev.id);
  assert.deepStrictEqual(ov.map((x) => x.sailNo), ['R0', 'R1', 'R2', 'R3']);
  assert.strictEqual(ov[0].email, null);
  assert.strictEqual(ov[0].selfSignup, false);
  assert.strictEqual(ov[1].email, 'eins@x.ch');
  assert.strictEqual(ov[1].className, 'Event Klasse');
  assert.strictEqual(ov[1].online, false);

  // Link erneut senden (Wettfahrtleitung, ohne Sperrfrist)
  const n0 = sent.length;
  await signup.resendLink(ev.id, a.trackerId, { baseUrl: 'https://regattazeit.ch' });
  assert.strictEqual(sent.length, n0 + 1);
  const ta = store.getTracker(a.trackerId);
  assert.ok(sent.at(-1).text.includes(`/t/${ta.id}?token=${ta.token}`));
  await assert.rejects(signup.resendLink(ev.id, manual.id, {}), (e) => e.status === 404);

  // Rundmail: je Adresse genau eine Mail, keine fremden Adressen, Links nur auf Wunsch
  await assert.rejects(signup.broadcast(ev.id, { subject: '', text: 'x' }, {}), (e) => e.status === 400);
  await assert.rejects(signup.broadcast(ev.id, { subject: 'x', text: 'y'.repeat(5001) }, {}), (e) => e.status === 400);
  const n1 = sent.length;
  const r = await signup.broadcast(ev.id, { subject: 'Start\r\nBcc: boese@x.ch', text: 'Start 14:00' }, { baseUrl: 'https://regattazeit.ch' });
  assert.deepStrictEqual({ sent: r.sent, recipients: r.recipients, failed: r.failed }, { sent: 2, recipients: 2, failed: [] });
  const mails = sent.slice(n1);
  assert.deepStrictEqual(mails.map((m) => m.to).sort(), ['eins@x.ch', 'zwei@x.ch']);
  assert.ok(mails.every((m) => m.subject === 'Rund-Cup: Start Bcc: boese@x.ch'), 'Zeilenumbrueche im Betreff entfernt');
  assert.ok(mails.every((m) => m.text.startsWith('Start 14:00') && !m.text.includes('/t/')));
  // Mit Tracker-Links: die Adresse mit zwei Booten bekommt beide Links, die andere nur ihren
  const n2 = sent.length;
  await signup.broadcast(ev.id, { subject: 'Erinnerung', text: 'Bitte vor dem Start Tracker einschalten', attachLinks: true }, { baseUrl: 'https://regattazeit.ch' });
  const m1 = sent.slice(n2).find((m) => m.to === 'eins@x.ch');
  const m2 = sent.slice(n2).find((m) => m.to === 'zwei@x.ch');
  const link = (id) => { const t = store.getTracker(id); return `/t/${t.id}?token=${t.token}`; };
  assert.ok(m1.text.includes(link(a.trackerId)) && m1.text.includes(link(b.trackerId)) && !m1.text.includes(link(c.trackerId)));
  assert.ok(m2.text.includes(link(c.trackerId)) && !m2.text.includes(link(a.trackerId)));
  // Teilzustellung wird protokolliert
  failNext = true;
  const r3 = await signup.broadcast(ev.id, { subject: 'Teil', text: 'x' }, {});
  assert.strictEqual(r3.sent, 1);
  assert.strictEqual(r3.failed.length, 1);
  const log = signup.messagesFor(ev.id);
  assert.deepStrictEqual(log.map((m) => m.subject), ['Teil', 'Erinnerung', 'Start Bcc: boese@x.ch']);
  assert.strictEqual(log[0].failed.length, 1);
  // Andere Events bekommen nichts
  assert.ok(!sent.slice(n1).some((m) => m.to === 'skipper@example.ch'));
});

test('Anmeldung ohne Mail: Link direkt zurueck, Segelnummer einmal, abschaltbar, Rundmail/erneut senden ueberspringen', async () => {
  const ev = regatta.createEvent({ name: 'QR-Cup' });
  assert.strictEqual(signup.info(ev.signupKey).event.allowNoEmail, true);
  const n0 = sent.length;
  const r = await signup.signup(ev.signupKey, { consent: true, email: '', sailNo: 'Q1', helm: 'Ida', classId: cls.id }, ctx({ ip: '8.8.8.1' }));
  const tr = store.getTracker(r.trackerId);
  assert.strictEqual(r.created, true);
  assert.strictEqual(r.email, null);
  assert.strictEqual(r.link, `https://regattazeit.ch/t/${tr.id}?token=${tr.token}`);
  assert.strictEqual(sent.length, n0, 'keine Mail');
  assert.strictEqual(regatta.state.boats[tr.id].eventId, ev.id);
  // Gleiche Segelnummer nochmal ohne Mail: abgelehnt (kein zweiter Tracker)
  await assert.rejects(signup.signup(ev.signupKey, { consent: true, sailNo: 'q-1', classId: cls.id }, ctx({ ip: '8.8.8.1' })), (e) => e.status === 409);
  // Geht auch, wenn der Mailversand nicht eingerichtet ist
  signup.setMailer(null);
  const r2 = await signup.signup(ev.signupKey, { consent: true, sailNo: 'Q2', classId: cls.id }, ctx({ ip: '8.8.8.1' }));
  assert.ok(r2.link);
  signup.setMailer(testMailer);
  // Uebersicht: ohne Mail angemeldet, Link fuer die Wettfahrtleitung
  const ov = signup.overview(ev.id, { baseUrl: 'https://regattazeit.ch' });
  const row = ov.find((x) => x.trackerId === tr.id);
  assert.deepStrictEqual([row.email, row.selfSignup, row.mails, row.link], [null, true, 0, r.link]);
  // Erneut senden geht nicht, Rundmail hat ohne Mail-Adressen keine Empfaenger
  await assert.rejects(signup.resendLink(ev.id, tr.id, {}), (e) => e.status === 404);
  await assert.rejects(signup.broadcast(ev.id, { subject: 'x', text: 'y' }, {}), (e) => e.status === 400);
  // Mit Mail im selben Event: Rundmail erreicht nur diese Adresse
  await signup.signup(ev.signupKey, { consent: true, email: 'mit@x.ch', sailNo: 'Q3', classId: cls.id }, ctx({ ip: '8.8.8.2' }));
  const n1 = sent.length;
  const b = await signup.broadcast(ev.id, { subject: 'x', text: 'y' }, {});
  assert.deepStrictEqual([b.recipients, sent.slice(n1).map((m) => m.to)], [1, ['mit@x.ch']]);
  // Abgeschaltet: Mail ist Pflicht
  regatta.updateEvent(ev.id, { allowNoEmail: false });
  assert.strictEqual(signup.info(ev.signupKey).event.allowNoEmail, false);
  await assert.rejects(signup.signup(ev.signupKey, { consent: true, sailNo: 'Q4', classId: cls.id }, ctx({ ip: '8.8.8.3' })), (e) => e.status === 400 && /Mail-Adresse/.test(e.message));
  // Mit Mail-Pflicht kommt der Link nur per Mail, nie in der Antwort
  const pf = await signup.signup(ev.signupKey, { consent: true, email: 'pflicht@x.ch', sailNo: 'Q5', classId: cls.id }, ctx({ ip: '8.8.8.3' }));
  assert.strictEqual(pf.link, undefined);
  // Ohne Mail-Pflicht: neue Anmeldung mit Mail gibt den Link auch direkt zurueck, das erneute Anfordern nie
  regatta.updateEvent(ev.id, { allowNoEmail: true });
  const both = await signup.signup(ev.signupKey, { consent: true, email: 'beides@x.ch', sailNo: 'Q6', classId: cls.id }, ctx({ ip: '8.8.8.4', now: Date.now() }));
  assert.ok(both.link && both.link.includes(`/t/${both.trackerId}?token=`));
  const again = await signup.signup(ev.signupKey, { consent: true, email: 'beides@x.ch', sailNo: 'Q6', classId: cls.id }, ctx({ ip: '8.8.8.4', now: Date.now() + 180000 }));
  assert.strictEqual(again.resent, true);
  assert.strictEqual(again.link, undefined);
});

test('Tracker-Stopp je Event: sofort, geplant, aufheben; nur Tracker des Events', () => {
  const ev = regatta.createEvent({ name: 'Stopp-Cup' });
  const other = regatta.createEvent({ name: 'Anderes' });
  const t = store.createTracker('S');
  regatta.registerBoat(t.id, { sailNo: 'ST1', helm: '', classId: cls.id }, { eventId: ev.id });
  const u = store.createTracker('U');
  regatta.registerBoat(u.id, { sailNo: 'ST2', helm: '', classId: cls.id }, { eventId: other.id });
  const free = store.createTracker('ohne Boot');
  assert.deepStrictEqual(regatta.trackerStop(t.id), {});
  // Geplant: erst ab dem Zeitpunkt
  const at = Date.now() + 3600000;
  regatta.updateEvent(ev.id, { stopAt: at });
  assert.deepStrictEqual(regatta.trackerStop(t.id), {});
  const s = regatta.trackerStop(t.id, at + 1);
  assert.strictEqual(s.stopAt, at);
  assert.ok(s.stopReason.includes('Stopp-Cup'));
  // Sofort
  regatta.updateEvent(ev.id, { stopAt: 'now' });
  assert.ok(regatta.trackerStop(t.id).stopAt <= Date.now());
  assert.deepStrictEqual(regatta.trackerStop(u.id), {}, 'anderes Event nicht betroffen');
  assert.deepStrictEqual(regatta.trackerStop(free.id), {}, 'Tracker ohne Boot nicht betroffen');
  assert.throws(() => regatta.updateEvent(ev.id, { stopAt: 'morgen' }), (e) => e.status === 400);
  regatta.updateEvent(ev.id, { stopAt: null });
  assert.deepStrictEqual(regatta.trackerStop(t.id), {});
});
