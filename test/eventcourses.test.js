'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-evc-'));
const store = require('../server/store');
const regatta = require('../server/regatta');

const pt = (x, y) => ({ lat: 46.84 + y / 111320, lon: 10.52 + x / 76000 });
function course(kind, markY) {
  const c = regatta.createCourse({ kind });
  regatta.setLine({ a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 400) });
  regatta.setCourse([pt(0, markY)], 250, true);
  return c;
}

test('Kurs pro Event: Live-Karte zeigt den Kurs des Events, Events ohne eigenen Kurs den frueheren globalen', () => {
  const a = course('loop', 800);
  const b = course('loop', 1200);
  const e1 = regatta.createEvent({ name: 'E1' });
  const e2 = regatta.createEvent({ name: 'E2' });
  regatta.setLiveCourse(a.id);                                         // frueher: ein globaler Kurs
  let ec = regatta.publicState().eventCourses;
  assert.strictEqual(ec[e1.id][0].course.id, a.id);                    // Rueckfall
  regatta.setEventCourse(e1.id, b.id);
  ec = regatta.publicState().eventCourses;
  assert.strictEqual(ec[e1.id].length, 1);
  assert.strictEqual(ec[e1.id][0].course.id, b.id);
  assert.strictEqual(ec[e2.id][0].course.id, a.id);                    // anderes Event bleibt beim globalen Kurs
  assert.throws(() => regatta.setEventCourse(e1.id, 'x'), /unbekannt/);
  assert.throws(() => regatta.setEventCourse('x', b.id), /unbekannt/);
  regatta.deleteCourse(b.id);                                          // geloeschter Kurs faellt weg
  assert.strictEqual(regatta.publicState().eventCourses[e1.id][0].course.id, a.id);
});

test('Startgruppen: Klassen mit eigenem Kurs, Wettfahrt wertet nur die Boote der Gruppe', () => {
  const k1 = course('loop', 700);
  const k2 = course('loop', 1500);
  const ev = regatta.createEvent({ name: 'Gruppen' });
  const A = regatta.addClass('Klasse A', 100);
  const B = regatta.addClass('Klasse B', 110);
  const t1 = store.createTracker('Boot A');
  const t2 = store.createTracker('Boot B');
  regatta.registerBoat(t1.id, { sailNo: '1', helm: 'a', classId: A.id }, { eventId: ev.id });
  regatta.registerBoat(t2.id, { sailNo: '2', helm: 'b', classId: B.id }, { eventId: ev.id });

  assert.throws(() => regatta.updateEvent(ev.id, { groups: [{ name: '', classIds: [] }] }), /Name fehlt/);
  assert.throws(() => regatta.updateEvent(ev.id, { groups: [{ name: 'X', courseId: 'nix' }] }), /Kurs unbekannt/);
  regatta.updateEvent(ev.id, {
    courseId: k1.id,
    groups: [{ name: 'Gruppe 1', classIds: [A.id, 'unbekannt'], courseId: k1.id }, { name: 'Gruppe 2', classIds: [A.id, B.id], courseId: k2.id }]
  });
  const g = regatta.eventById(ev.id).groups;
  assert.deepStrictEqual(g[0].classIds, [A.id]);                       // unbekannte Klasse entfernt
  assert.deepStrictEqual(g[1].classIds, [B.id]);                       // eine Klasse nur in einer Gruppe
  const ec = regatta.publicState().eventCourses[ev.id];
  assert.deepStrictEqual(ec.map((x) => [x.groupName, x.course.id]), [[null, k1.id], ['Gruppe 1', k1.id], ['Gruppe 2', k2.id]]);

  const r = regatta.createRace({ name: 'Lauf Gruppe 2', eventId: ev.id, groupId: g[1].id });
  assert.strictEqual(r.courseId, k2.id);                               // Kurs der Gruppe
  assert.strictEqual(r.groupId, g[1].id);
  assert.deepStrictEqual(regatta.raceBoats(r).map((b) => b.trackerId), [t2.id]);
  const r0 = regatta.createRace({ name: 'Alle', eventId: ev.id });
  assert.strictEqual(r0.groupId, null);
  assert.strictEqual(regatta.raceBoats(r0).length, 2);
  assert.throws(() => regatta.createRace({ name: 'x', eventId: ev.id, groupId: 'nix' }), /Startgruppe unbekannt/);
  assert.throws(() => regatta.updateEvent(ev.id, { groups: new Array(9).fill({ name: 'g' }) }), /Hoechstens 8/);
});
