'use strict';
// Eingefrorene Zahlen beim Freigeben und Klassen zusammenlegen (28.11.2026)
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-freeze-'));
const store = require('../server/store');
const regatta = require('../server/regatta');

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

test('Freigeben friert Zahlen, Klasse und Registrierung ein; Zuruecknehmen gibt sie frei', () => {
  const A = regatta.addClass('Frost A', 100);
  const ta = store.createTracker('Frost Boot');
  regatta.registerBoat(ta.id, { sailNo: 'F1', helm: 'Anna', classId: A.id });
  sail(GUN, 4).forEach((f) => store.recordPosition(ta.id, f));
  const race = regatta.createRace({ name: 'Frost', laps: 1, lapMode: 'bounce', startTs: GUN });
  const at = GUN + 3600000;
  const before = regatta.computeResults(race, at).entries.find((e) => e.trackerId === ta.id);
  assert.strictEqual(before.yardstick, 100);

  regatta.setOfficial(race.id, true);
  assert.ok(race.frozen && race.frozen.boats[ta.id]);
  // Nach der Freigabe: Zahl geaendert, Boot umregistriert - das freigegebene Ergebnis bleibt
  regatta.setClassYardstick(A.id, 'dsv', 110);
  const B = regatta.addClass('Frost B', 90);
  regatta.registerBoat(ta.id, { sailNo: 'F9', helm: 'Bea', classId: B.id });
  const res = regatta.computeResults(race, at);
  const e = res.entries.find((x) => x.trackerId === ta.id);
  assert.strictEqual(e.yardstick, 100);
  assert.strictEqual(e.className, 'Frost A');
  assert.strictEqual(e.sailNo, 'F1');
  assert.ok(Math.abs(e.correctedSec - before.correctedSec) < 1e-9);
  assert.ok(res.race.frozenAt > 0);
  assert.ok(e.warnings.some((w) => w === 'Yardstickzahl beim Freigeben eingefroren: 100 (heute in der Liste: 110)'), e.warnings.join(' | '));

  // Zuruecknehmen: wieder der aktuelle Stand (Klasse B, Zahl 90)
  regatta.setOfficial(race.id, false);
  assert.strictEqual(race.frozen, undefined);
  const open = regatta.computeResults(race, at).entries.find((x) => x.trackerId === ta.id);
  assert.strictEqual(open.yardstick, 90);
  assert.strictEqual(open.className, 'Frost B');
  assert.ok(!open.warnings.some((w) => /eingefroren/.test(w)));
});

test('mergeClasses: Zahlen der anderen Listen, Namen als Alias, Boote wandern; Import trifft den Alias', () => {
  const dsv = regatta.addClass('J 70 OD', 95);
  const oe = regatta.addClass('J/70', 570, 'oesv');
  const ch = regatta.addClass('J70', 96, 'ch');
  const t = store.createTracker('J Boot');
  regatta.registerBoat(t.id, { sailNo: 'J1', helm: '', classId: oe.id });

  const r = regatta.mergeClasses(dsv.id, [oe.id, ch.id]);
  assert.strictEqual(r.boatsMoved, 1);
  assert.deepStrictEqual(r.merged, ['J/70', 'J70']);
  const c = regatta.state.classes.find((x) => x.id === dsv.id);
  assert.deepStrictEqual(c.yardsticks, { dsv: 95, oesv: 570, ch: 96 });
  assert.strictEqual(c.yardstick, 95);
  assert.deepStrictEqual(c.aliases, ['J/70', 'J70']);
  assert.ok(!regatta.state.classes.some((x) => x.id === oe.id || x.id === ch.id));
  assert.strictEqual(regatta.state.boats[t.id].classId, dsv.id);

  // Neuer Import der ÖSV-Liste legt "J/70" nicht wieder an, sondern aktualisiert die zusammengelegte Klasse
  const n = regatta.state.classes.length;
  regatta.importClasses('J/70;575', false, 'oesv');
  assert.strictEqual(regatta.state.classes.length, n);
  assert.strictEqual(c.yardsticks.oesv, 575);
});

test('mergeClasses: widerspruechliche Zahlen derselben Liste brechen ab, nichts wird veraendert', () => {
  const a = regatta.addClass('Wider A', 100);
  const b = regatta.addClass('Wider B', 101);
  assert.throws(() => regatta.mergeClasses(a.id, [b.id]), (err) => err.status === 409 && /DSV: Wider A 100, Wider B 101/.test(err.message));
  assert.ok(regatta.state.classes.some((x) => x.id === b.id));
  assert.strictEqual(a.aliases, undefined);
  assert.throws(() => regatta.mergeClasses(a.id, [a.id]), (err) => err.status === 400);
  assert.throws(() => regatta.mergeClasses(a.id, ['gibtsnicht']), (err) => err.status === 404);
});

test('mergeClasses aendert eine freigegebene Wettfahrt nicht', () => {
  const x = regatta.addClass('Merge X', 100);
  const y = regatta.addClass('Merge Y', 120, 'ch');
  const t = store.createTracker('Merge Boot');
  regatta.registerBoat(t.id, { sailNo: 'M1', helm: '', classId: x.id });
  sail(GUN, 4.2).forEach((f) => store.recordPosition(t.id, f));
  const race = regatta.createRace({ name: 'Merge', laps: 1, lapMode: 'bounce', startTs: GUN });
  regatta.setOfficial(race.id, true);
  const before = regatta.computeResults(race, GUN + 3600000).entries.find((e) => e.trackerId === t.id);
  regatta.mergeClasses(y.id, [x.id]);                     // Klasse X geht in Y auf (Y behaelt Namen)
  const after = regatta.computeResults(race, GUN + 3600000).entries.find((e) => e.trackerId === t.id);
  assert.strictEqual(after.className, 'Merge X');
  assert.strictEqual(after.yardstick, before.yardstick);
  assert.strictEqual(after.correctedSec, before.correctedSec);
  assert.strictEqual(after.rank, before.rank);
});
