'use strict';
const test = require('node:test');
const assert = require('node:assert');

// public/js/resultgroup.js ist ein Browser-Skript (haengt sich an window); hier mit einem minimalen window geprueft
global.window = global.window || {};
require('../public/js/resultgroup.js');
const { split, classNames } = global.window.ResultGroup;

const entries = [
  { name: 'A', className: 'Laser', rank: 1 },
  { name: 'B', className: 'Optimist', rank: 2 },
  { name: 'C', className: 'Laser', rank: 3 },
  { name: 'D', className: 'Optimist', rank: 4 },
  { name: 'E', className: 'Laser', rank: null, status: 'DNF' },
  { name: 'F', className: '', rank: 5 }
];

test('Kategorien: Klassennamen alphabetisch, ohne Doppelte, leere Klasse heisst "ohne Klasse"', () => {
  assert.deepStrictEqual(classNames(entries), ['Laser', 'ohne Klasse', 'Optimist']);
});

test('Kategorien: Gesamt laesst Reihenfolge und Rang unveraendert', () => {
  const [sec] = split(entries, '');
  assert.strictEqual(sec.title, null);
  assert.deepStrictEqual(sec.rows.map((r) => [r.e.name, r.rank]), [['A', 1], ['B', 2], ['C', 3], ['D', 4], ['E', null], ['F', 5]]);
});

test('Kategorien: nach Klasse getrennt nummeriert je Klasse neu, Gesamtrang bleibt erhalten, DNF ohne Klassenrang', () => {
  const secs = split(entries, '*');
  assert.deepStrictEqual(secs.map((s) => s.title), ['Laser', 'ohne Klasse', 'Optimist']);
  assert.deepStrictEqual(secs[0].rows.map((r) => [r.e.name, r.rank, r.overall]), [['A', 1, 1], ['C', 2, 3], ['E', null, null]]);
  assert.deepStrictEqual(secs[2].rows.map((r) => [r.e.name, r.rank, r.overall]), [['B', 1, 2], ['D', 2, 4]]);
});

test('Kategorien: eine Klasse zeigt nur deren Boote; Cup-Rangliste nach anderem Rangfeld', () => {
  const [sec] = split(entries, 'Optimist');
  assert.deepStrictEqual(sec.rows.map((r) => [r.e.name, r.rank]), [['B', 1], ['D', 2]]);
  const cup = [{ name: 'X', className: 'Laser', rankElapsed: 2 }, { name: 'Y', className: 'Laser', rankElapsed: 5 }];
  assert.deepStrictEqual(split(cup, 'Laser', 'rankElapsed')[0].rows.map((r) => [r.rank, r.overall]), [[1, 2], [2, 5]]);
  assert.deepStrictEqual(split(entries, 'Finn')[0].rows, []);
});
