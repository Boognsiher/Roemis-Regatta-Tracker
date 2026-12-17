'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-icon-'));
const regatta = require('../server/regatta');

test('Kartensymbol eines Events: Standard Schiff, waehlbar, pruefen', () => {
  const alt = regatta.createEvent({ name: 'Bestehend' });
  const pub = (id) => regatta.publicState().events.find((e) => e.id === id);
  assert.strictEqual(pub(alt.id).icon, 'boat');
  assert.strictEqual(alt.icon, undefined);

  const velo = regatta.createEvent({ name: 'Velotour', icon: 'bike' });
  assert.strictEqual(pub(velo.id).icon, 'bike');
  assert.throws(() => regatta.createEvent({ name: 'X', icon: 'ufo' }), /Symbol/);

  regatta.updateEvent(alt.id, { icon: 'car' });
  assert.strictEqual(pub(alt.id).icon, 'car');
  regatta.updateEvent(alt.id, { icon: 'walk' });
  assert.strictEqual(pub(alt.id).icon, 'walk');
  regatta.updateEvent(alt.id, { icon: 'boat' });
  assert.strictEqual(pub(alt.id).icon, 'boat');
  assert.strictEqual(regatta.state.events.find((e) => e.id === alt.id).icon, undefined);
  assert.throws(() => regatta.updateEvent(alt.id, { icon: 'zug' }), /Symbol/);
  regatta.updateEvent(alt.id, { name: 'Umbenannt' });
  assert.strictEqual(pub(alt.id).icon, 'boat');
});
