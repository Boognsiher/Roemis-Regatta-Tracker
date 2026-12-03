'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-wind-'));
const regatta = require('../server/regatta');

test('Windrichtung eines Events: setzen, runden, leeren, pruefen', () => {
  const ev = regatta.createEvent({ name: 'Wind' });
  const pub = () => regatta.publicState().events.find((e) => e.id === ev.id);
  assert.strictEqual(pub().windDeg, null);
  regatta.updateEvent(ev.id, { windDeg: '225' });
  assert.strictEqual(pub().windDeg, 225);
  regatta.updateEvent(ev.id, { windDeg: 360 });
  assert.strictEqual(pub().windDeg, 0);
  assert.throws(() => regatta.updateEvent(ev.id, { windDeg: 400 }), /Windrichtung/);
  assert.throws(() => regatta.updateEvent(ev.id, { windDeg: 'abc' }), /Windrichtung/);
  regatta.updateEvent(ev.id, { windDeg: '' });
  assert.strictEqual(pub().windDeg, null);
});
