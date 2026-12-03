'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-lib-'));
const regatta = require('../server/regatta');

const pt = (x, y) => ({ lat: 46.84 + y / 111320, lon: 10.52 + x / 76000 });
const file = (extra = {}) => ({ format: 'regattazeit-kurs', course: { name: 'Dreieck', region: 'bodensee', lapMode: 'loop', laps: 3,
  line: { a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 600) }, course: { marks: [{ ...pt(0, 600), rounding: 'port' }, pt(400, 300)], radiusM: 100, exact: true }, ...extra } });

test('Regionen: feste Liste, nur bekannte Tags, eigene Tags ohne Doppelte', () => {
  const ids = regatta.allRegions().map((r) => r.id);
  assert.ok(ids.includes('bodensee') && ids.includes('zuerichsee'));
  assert.strictEqual(new Set(ids).size, ids.length);
  const a = regatta.addRegion({ name: 'Lago Test', country: 'CH' });
  assert.strictEqual(regatta.addRegion({ name: '  lago   TEST ' }).id, a.id);   // gleiche Schreibweise = gleiches Tag
  assert.throws(() => regatta.addRegion({ name: 'x' }), /fehlt/);
  const c = regatta.importCourse(file({ region: 'erfunden' }));
  assert.strictEqual(c.region, '');                                              // unbekanntes Tag wird nicht uebernommen
});

test('Kurs speichern/ersetzen mit Region, Zusammenfassung mit Laenge', () => {
  const c = regatta.importCourse(file());
  assert.strictEqual(c.region, 'bodensee');
  const s = regatta.courseSummary(c);
  assert.strictEqual(s.regionName, 'Bodensee');
  assert.strictEqual(s.marks, 2);
  assert.ok(s.lengthM > 1000 && s.lengthM < 3000, String(s.lengthM));
  const r = regatta.importCourse(file({ name: 'Dreieck neu', region: 'zuerichsee' }), c.id);
  assert.strictEqual(r.id, c.id);
  assert.strictEqual(regatta.courseById(c.id).name, 'Dreieck neu');
  assert.strictEqual(regatta.courseById(c.id).region, 'zuerichsee');
  assert.throws(() => regatta.importCourse(file(), 'gibtsnicht'), /unbekannt/);
  assert.strictEqual(regatta.exportCourse(c.id).course.region, 'zuerichsee');
});
