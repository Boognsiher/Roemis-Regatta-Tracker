'use strict';
// Datenschutz: Zustimmung, Event-Daten, automatische Loeschung nach dem Enddatum (29.11.2026)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-retention-'));
const store = require('../server/store');
const regatta = require('../server/regatta');
const signup = require('../server/signup');
const { runRetention } = require('../server/retention');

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
const cls = regatta.addClass('Ret Klasse', 100);
const sent = [];
signup.setMailer({ send: async (m) => { sent.push(m); } });
const ctx = { baseUrl: 'https://regattazeit.ch', ip: '3.3.3.3' };

test('Anmeldung ohne Zustimmung wird abgelehnt', async () => {
  const ev = regatta.createEvent({ name: 'Zustimmung' });
  await assert.rejects(signup.signup(ev.signupKey, { sailNo: 'Z1', classId: cls.id }, ctx), (e) => e.status === 400 && /Datenschutz/.test(e.message));
  await assert.rejects(signup.signup(ev.signupKey, { sailNo: 'Z1', classId: cls.id, consent: 'ja' }, ctx), (e) => e.status === 400);
  const r = await signup.signup(ev.signupKey, { sailNo: 'Z1', classId: cls.id, consent: true }, ctx);
  assert.ok(r.link);
  assert.ok(signup._data.entries.find((e) => e.trackerId === r.trackerId).consentAt > 0);
});

test('Event-Daten: pruefen, Loeschtermin = Enddatum + 90 Tage', () => {
  assert.throws(() => regatta.createEvent({ name: 'X', endDate: '29.11.2026' }), (e) => e.status === 400);
  assert.throws(() => regatta.createEvent({ name: 'X', startDate: '2026-12-02', endDate: '2026-12-01' }), (e) => e.status === 400);
  const ev = regatta.createEvent({ name: 'Mit Datum', startDate: '2026-12-01', endDate: '2026-12-03' });
  assert.strictEqual(regatta.purgeAt(ev), Date.parse('2026-12-03T23:59:59Z') + 90 * 86400000);
  assert.strictEqual(regatta.purgeAt(regatta.createEvent({ name: 'Ohne Datum' })), null);
  regatta.updateEvent(ev.id, { endDate: '2026-12-05' });
  assert.strictEqual(ev.endDate, '2026-12-05');
  assert.strictEqual(ev.startDate, '2026-12-01');
  assert.ok(regatta.publicState().events.some((e) => e.endDate === '2026-12-05'));
});

test('Loeschfrist: Ergebnisse bleiben, Tracker/Spuren/Mail-Adressen weg, andere Events und Bestand unberuehrt', async () => {
  const ev = regatta.createEvent({ name: 'Alt-Cup', startDate: '2026-07-04', endDate: '2026-07-04' });
  const keep = regatta.createEvent({ name: 'Neu-Cup', startDate: '2026-12-01', endDate: '2026-12-02' });
  const a = await signup.signup(ev.signupKey, { sailNo: 'A1', helm: 'Anna', classId: cls.id, email: 'anna@x.ch', consent: true }, { ...ctx, ip: '3.3.3.4' });
  const b = await signup.signup(ev.signupKey, { sailNo: 'B1', helm: 'Ben', classId: cls.id, consent: true }, { ...ctx, ip: '3.3.3.4' });
  const k = await signup.signup(keep.signupKey, { sailNo: 'K1', classId: cls.id, consent: true }, { ...ctx, ip: '3.3.3.4' });
  const old = store.createTracker('Bestand');
  regatta.registerBoat(old.id, { sailNo: 'OLD', helm: '', classId: cls.id });
  sail(GUN, 4).forEach((f) => store.recordPosition(a.trackerId, f));
  sail(GUN, 3.5).forEach((f) => store.recordPosition(b.trackerId, f));
  sail(GUN, 4).forEach((f) => store.recordPosition(old.id, f));
  const race = regatta.createRace({ name: 'Alt-Lauf', laps: 1, lapMode: 'bounce', startTs: GUN, eventId: ev.id });
  regatta.setOfficial(race.id, true);
  await signup.broadcast(ev.id, { subject: 'x', text: 'y' }, ctx);
  signup._data.messages.at(-1).failed = ['anna@x.ch'];       // Protokoll mit Adresse (nicht zugestellt)
  const before = regatta.computeResults(race, GUN + 3600000);
  assert.deepStrictEqual(before.entries.map((e) => e.sailNo).sort(), ['A1', 'B1']);

  // Vor der Frist: nichts
  const due = regatta.purgeAt(ev);
  assert.deepStrictEqual(runRetention(due - 1000, () => {}), []);
  assert.ok(store.getTracker(a.trackerId));

  const logs = [];
  const done = runRetention(due + 1000, (m) => logs.push(m));
  assert.deepStrictEqual(done, [{ eventId: ev.id, trackers: 2, signups: 2 }]);
  assert.ok(/2 Tracker samt Spuren und 2 Anmeldungen geloescht/.test(logs[0]));
  // Tracker samt Spuren weg
  assert.strictEqual(store.getTracker(a.trackerId), null);
  assert.strictEqual(store.getTracker(b.trackerId), null);
  assert.strictEqual(store.readHistory(a.trackerId).length, 0);
  assert.strictEqual(regatta.state.boats[a.trackerId], undefined);
  // Mail-Adressen weg (Anmeldungen und Protokoll)
  assert.ok(!JSON.stringify(signup._data).includes('anna@x.ch'));
  // Ergebnis bleibt unveraendert sichtbar, Live/Spuren leer
  const after = regatta.computeResults(race);
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, 'archive', `${race.id}.json`)));
  assert.deepStrictEqual(after.entries.map((e) => [e.sailNo, e.helm, e.rank, e.correctedSec]), before.entries.map((e) => [e.sailNo, e.helm, e.rank, e.correctedSec]));
  assert.ok(regatta.toCsv(after).includes('A1'));
  // Anonymisierte Spuren: nur Klasse + Nummer, nur Start bis kurz nach dem Ziel, kein Bezug zu Tracker/Segelnummer/Name
  const view = regatta.raceView(race.id);
  assert.ok(view.race.archived > 0 && view.race.anonymous);
  assert.deepStrictEqual(view.boats.map((b) => b.name).sort(), ['Ret Klasse 1', 'Ret Klasse 2']);
  const viewJson = JSON.stringify(view);
  for (const s of [a.trackerId, b.trackerId, 'A1', 'B1', 'Anna', 'Ben', 'anna@x.ch']) assert.ok(!viewJson.includes(s), `${s} in anonymer Spur`);
  const fin = Math.max(...before.entries.map((e) => e.finishTs));
  for (const bt of view.boats) {
    assert.ok(bt.points.length > 10);
    assert.ok(bt.points[0].ts >= GUN, 'keine Positionen vor dem Start');
    assert.ok(bt.points.at(-1).ts <= fin + 60000, 'keine Positionen lange nach dem Ziel');
    assert.deepStrictEqual(Object.keys(bt.points[0]).sort(), ['lat', 'lon', 'speed', 'ts']);
  }
  // Ergebnisse ohne alte Tracker-IDs (kein Bezug zu alten Links)
  assert.ok(!JSON.stringify(after).includes(a.trackerId));
  assert.deepStrictEqual(regatta.getLive(race.id).entries, []);
  // Event bleibt (geschlossen), Daten nicht mehr aenderbar
  assert.ok(ev.purgedAt > 0);
  assert.strictEqual(ev.signupOpen, false);
  assert.throws(() => regatta.updateEvent(ev.id, { endDate: '2027-01-01' }), (e) => e.status === 409);
  // Anderes Event und Bestand ohne Event unberuehrt
  assert.ok(store.getTracker(k.trackerId));
  assert.ok(store.getTracker(old.id));
  assert.ok(store.readHistory(old.id).length > 0);
  // Zweiter Lauf: nichts mehr zu tun
  assert.deepStrictEqual(runRetention(due + 5000, () => {}), []);
});

test('Name entfernen: laufender Tracker (inkl. freigegebener Wettfahrt) und gespeicherte Ergebnisse', async () => {
  const ev = regatta.createEvent({ name: 'Namen-Cup', startDate: '2026-07-04', endDate: '2026-07-04' });
  const a = await signup.signup(ev.signupKey, { sailNo: 'N1', helm: 'Nora Name', classId: cls.id, consent: true }, { ...ctx, ip: '3.3.3.9' });
  const b = await signup.signup(ev.signupKey, { sailNo: 'N2', helm: 'Bleibt', classId: cls.id, consent: true }, { ...ctx, ip: '3.3.3.9' });
  sail(GUN, 4).forEach((f) => store.recordPosition(a.trackerId, f));
  sail(GUN, 3.6).forEach((f) => store.recordPosition(b.trackerId, f));
  const r1 = regatta.createRace({ name: 'N-Lauf 1', laps: 1, lapMode: 'bounce', startTs: GUN, eventId: ev.id });
  regatta.setOfficial(r1.id, true);                                  // eingefroren mit Namen
  const has = (race, s) => JSON.stringify(regatta.computeResults(race, GUN + 3600000)).includes(s);
  assert.ok(has(r1, 'Nora Name'));
  assert.strictEqual(regatta.removeName(r1.id, a.trackerId), 1);
  assert.ok(!has(r1, 'Nora Name'), 'Name weg (auch aus der eingefrorenen Liste und dem Trackernamen)');
  assert.ok(has(r1, 'Bleibt'), 'andere Boote unveraendert');
  assert.strictEqual(store.getTracker(a.trackerId).name, 'N1');
  const e1 = regatta.computeResults(r1, GUN + 3600000).entries.find((e) => e.sailNo === 'N1');
  assert.ok(e1.rank > 0 && e1.correctedSec > 0, 'Rang und Zeit bleiben');

  // Gespeicherte Ergebnisse nach der Frist
  const r2 = regatta.createRace({ name: 'N-Lauf 2', laps: 1, lapMode: 'bounce', startTs: GUN, eventId: ev.id });
  regatta.setOfficial(r2.id, true);
  runRetention(regatta.purgeAt(ev) + 1000, () => {});
  assert.ok(has(r2, 'Bleibt'));
  const x = regatta.computeResults(r2).entries.find((e) => e.sailNo === 'N2').trackerId;
  assert.ok(/^x\d+$/.test(x));
  assert.strictEqual(regatta.removeName(r2.id, x), 2, 'beide gespeicherten Wettfahrten des Events');
  assert.ok(!has(r1, 'Bleibt') && !has(r2, 'Bleibt'));
  assert.ok(!JSON.stringify(regatta.raceStats(r2.id)).includes('Bleibt'), 'auch im Best-of');
  assert.throws(() => regatta.removeName(r2.id, 'x999'), (e) => e.status === 404);
});
