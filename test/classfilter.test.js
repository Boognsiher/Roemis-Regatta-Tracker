'use strict';
const test = require('node:test');
const assert = require('node:assert');

// public/js/classfilter.js ist ein Browser-Skript (haengt sich an window); hier mit einem minimalen window und select-Ersatz geprueft
global.window = {};
require('../public/js/classfilter.js');
const { matches, fill, hint } = global.window.ClassFilter;

test('Klassensuche: Gross/Klein, Leer- und Bindestriche egal, alle Woerter muessen vorkommen', () => {
  assert.ok(matches('Laser Standard ILCA 7', 'ilca7'));
  assert.ok(matches('Laser Standard ILCA 7', 'LASER 7'));
  assert.ok(matches('J 70 OD', 'j70'));
  assert.ok(matches('Folkeboot, Nordisch', 'folke'));
  assert.ok(matches('Optimist', ''));
  assert.ok(!matches('Optimist', 'laser'));
  assert.ok(!matches('Laser Pico', 'laser 7'));
});

test('Klassensuche fuellt die Auswahl, behaelt die gewaehlte Klasse und begrenzt auf 200 Treffer', () => {
  const select = { innerHTML: '', value: '' };
  const classes = Array.from({ length: 500 }, (_, i) => ({ id: `k${i}`, name: `Boot ${i}` })).concat({ id: 'opt', name: 'Optimist' });
  let r = fill(select, classes, { query: 'optim', selectedId: '' });
  assert.deepStrictEqual(r, { shown: 1, total: 1, truncated: false });
  assert.ok(select.innerHTML.includes('Optimist'));
  r = fill(select, classes, { query: '', selectedId: 'opt' });
  assert.strictEqual(r.truncated, true);
  assert.strictEqual((select.innerHTML.match(/<option/g) || []).length, 1 + 200 + 1);   // Platzhalter + 200 + gewaehlte (nicht unter den ersten 200)
  assert.ok(select.innerHTML.includes('value="opt"'), 'gewaehlte Klasse bleibt in der Liste');
  r = fill(select, classes, { query: 'boot 4', selectedId: 'opt' });
  assert.ok(select.innerHTML.includes('value="opt"'), 'auch wenn sie nicht zur Suche passt');
  assert.strictEqual(hint({ total: 0, truncated: false }, 'xyz'), 'Keine Klasse gefunden - anders schreiben oder bei der Wettfahrtleitung melden');
  assert.ok(fill(select, [{ id: 'x', name: '<b>' }], {}).shown === 1 && select.innerHTML.includes('&lt;b&gt;'), 'Namen werden escaped');
});

test('Klassensuche trifft auch Alias-Namen zusammengelegter Klassen', () => {
  const { matchesClass } = global.window.ClassFilter;
  const c = { id: 'j', name: 'J 70 OD', aliases: ['J/70', 'J70 Sportboot'] };
  assert.ok(matchesClass(c, 'sportboot'));
  assert.ok(matchesClass({ id: 'o', name: 'Optimist' }, 'opti'));
  const select = { innerHTML: '', value: '' };
  assert.strictEqual(fill(select, [c, { id: 'x', name: 'Laser' }], { query: 'sportboot', selectedId: '' }).total, 1);
});
