'use strict';
// Bestand: vor dem Einfrieren freigegebene Wettfahrten bekommen beim Laden eine eingefrorene Liste mit dem aktuellen Stand
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-backfill-'));
const store = require('../server/store');
const t = store.createTracker('Altes Boot');
fs.writeFileSync(path.join(process.env.DATA_DIR, 'regatta.json'), JSON.stringify({
  classes: [{ id: 'k1', name: 'Alt', yardstick: 105 }],
  boats: { [t.id]: { sailNo: 'A7', helm: '', classId: 'k1' } },
  races: [
    { id: 'r1', name: 'Freigegeben', startTs: 1, official: true, overrides: {} },
    { id: 'r2', name: 'Offen', startTs: 1, official: false, overrides: {} }
  ]
}));
const regatta = require('../server/regatta');

test('Laden: freigegebene Wettfahrt ohne eingefrorene Liste wird mit dem aktuellen Stand eingefroren, offene nicht', () => {
  const r1 = regatta.getRace('r1');
  assert.deepStrictEqual(r1.frozen.boats[t.id], { sailNo: 'A7', helm: '', classId: 'k1', className: 'Alt', yardstick: 105 });
  assert.strictEqual(regatta.getRace('r2').frozen, undefined);
  regatta.setClassYardstick('k1', 'dsv', 111);
  assert.strictEqual(r1.frozen.boats[t.id].yardstick, 105);
});
