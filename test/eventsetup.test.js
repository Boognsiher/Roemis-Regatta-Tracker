'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-evsetup-'));
const regatta = require('../server/regatta');

const pt = (x, y) => ({ lat: 46.84 + y / 111320, lon: 10.52 + x / 76000 });
function course() {
  const c = regatta.createCourse({ kind: 'loop' });
  regatta.setLine({ a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 400) });
  regatta.setCourse([pt(0, 800)], 250, true);
  return c;
}

test('Event-Art: ohne Angabe normale Wettfahrt, aeltere Events mit Cup gelten als Cup', () => {
  const ev = regatta.createEvent({ name: 'Alt', startDate: '2027-05-01', endDate: '2027-05-02' });
  assert.strictEqual(ev.kind, undefined);
  assert.strictEqual(regatta.eventKind(ev), 'regatta');
  const c = course();
  regatta.createCup({ name: 'Alt-Cup', eventId: ev.id, courseId: c.id, fromDate: '2027-05-01', toDate: '2027-05-02' });
  assert.strictEqual(regatta.eventKind(ev), 'cup');
  regatta.updateEvent(ev.id, { kind: 'regatta' });                     // gespeicherte Art hat Vorrang
  assert.strictEqual(regatta.eventKind(ev), 'regatta');
  assert.throws(() => regatta.updateEvent(ev.id, { kind: 'x' }), /Art/);
});

test('Assistent: normale Wettfahrt mit Kurs, Anmeldung und Vorgaben fuer Wettfahrten', () => {
  const c = course();
  const ev = regatta.createEvent({ name: 'Herbst', startDate: '2027-09-01', endDate: '2027-09-02', kind: 'regatta', courseId: c.id,
    signupOpen: false, allowNoEmail: false, raceDefaults: { laps: 3, cutoffMin: 120, handicap: { system: 'dsv', factor: 100 } } });
  assert.strictEqual(ev.kind, 'regatta');
  assert.strictEqual(ev.courseId, c.id);
  assert.strictEqual(ev.signupOpen, false);
  assert.strictEqual(ev.allowNoEmail, false);
  assert.deepStrictEqual({ laps: ev.raceDefaults.laps, cutoffMin: ev.raceDefaults.cutoffMin }, { laps: 3, cutoffMin: 120 });
  assert.throws(() => regatta.createEvent({ name: 'X', kind: 'regatta', raceDefaults: { laps: 99 } }), /Runden/);
  assert.throws(() => regatta.createEvent({ name: 'X', kind: 'regatta', courseId: 'gibtsnicht' }), /Kurs unbekannt/);
});

test('Assistent: Cup-Event legt den Cup ueber die Event-Daten gleich mit an', () => {
  const c = course();
  const before = regatta.state.events.length;
  const ev = regatta.createEvent({ name: 'Sommer-Cup', startDate: '2027-06-01', endDate: '2027-08-31', kind: 'cup', courseId: c.id,
    cup: { minRunSeconds: 180, handicap: { system: 'dsv', factor: 100 } } });
  assert.ok(ev.cupId);
  const cup = regatta.getCup(ev.cupId);
  assert.strictEqual(cup.eventId, ev.id);
  assert.strictEqual(cup.fromDate, '2027-06-01');
  assert.strictEqual(cup.toDate, '2027-08-31');
  assert.strictEqual(cup.minRunSeconds, 180);
  assert.strictEqual(cup.name, 'Sommer-Cup');
  assert.strictEqual(regatta.eventKind(regatta.eventById(ev.id)), 'cup');
  assert.strictEqual(regatta.state.events.length, before + 1);
  // Fehler: kein halbes Event uebrig
  assert.throws(() => regatta.createEvent({ name: 'Ohne Kurs', startDate: '2027-06-01', endDate: '2027-06-02', kind: 'cup', cup: {} }), /Kurs/);
  assert.throws(() => regatta.createEvent({ name: 'Ohne Daten', kind: 'cup', courseId: c.id, cup: {} }), /Zeitraum/);
  assert.throws(() => regatta.createEvent({ name: 'Falsch', kind: 'regatta', cup: {} }), /Cup-Event/);
  assert.strictEqual(regatta.state.events.length, before + 1);
});
