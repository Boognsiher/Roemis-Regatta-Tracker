'use strict';
const test = require('node:test');
const assert = require('node:assert');

global.window = global.window || {};
require('../public/js/runtable.js');
const { rows, sort, toggle, options, DEFAULT } = global.window.RunTable;

const D = (d, h) => Date.UTC(2026, 11, d, h);
const entries = [
  { trackerId: 'b', sailNo: 'SUI 9', name: 'Bravo', attempts: [
    { nr: 1, startTs: D(16, 5), finishTs: D(16, 6), direction: 'vorwaerts', elapsedSec: 1800, correctedSec: 1900, state: 'gueltig', best: true },
    { nr: 2, startTs: D(17, 5), finishTs: null, direction: 'rueckwaerts', elapsedSec: null, correctedSec: null, state: 'ungueltig' }] },
  { trackerId: 'a', sailNo: 'SUI 10', name: 'Alpha', attempts: [
    { nr: 1, startTs: D(16, 16), finishTs: D(16, 17), direction: 'rueckwaerts', elapsedSec: 2700, correctedSec: 2600, state: 'gueltig', best: true },
    { nr: 2, startTs: D(18, 5), finishTs: D(18, 6), direction: 'vorwaerts', elapsedSec: 1700, correctedSec: 1650, state: 'gestrichen' }] }
];
const ids = (list) => list.map((r) => `${r.e.trackerId}${r.a.nr}`);

test('Alle Fahrten: Standard nach Boot (Segelnummer natuerlich sortiert) und Fahrt-Nr.', () => {
  assert.deepStrictEqual(ids(sort(rows(entries))), ['b1', 'b2', 'a1', 'a2']);   // SUI 9 vor SUI 10
});

test('Alle Fahrten: nach Zeit sortieren, fehlende Zeiten immer am Schluss', () => {
  assert.deepStrictEqual(ids(sort(rows(entries), 'gesegelt', 1)), ['a2', 'b1', 'a1', 'b2']);
  assert.deepStrictEqual(ids(sort(rows(entries), 'gesegelt', -1)), ['a1', 'b1', 'a2', 'b2']);
  assert.deepStrictEqual(ids(sort(rows(entries), 'start', -1)), ['a2', 'b2', 'a1', 'b1']);
  assert.deepStrictEqual(ids(sort(rows(entries), 'status', 1)).slice(0, 2), ['b1', 'a1']);   // Bestzeiten zuerst
});

test('Alle Fahrten: filtern nach Boot, Tag, Richtung und Status', () => {
  assert.deepStrictEqual(ids(rows(entries, { ...DEFAULT.f, boat: 'a' })), ['a1', 'a2']);
  assert.deepStrictEqual(ids(rows(entries, { ...DEFAULT.f, day: '2026-12-16' })), ['b1', 'a1']);
  assert.deepStrictEqual(ids(rows(entries, { ...DEFAULT.f, direction: 'vorwaerts' })), ['b1', 'a2']);
  assert.deepStrictEqual(ids(rows(entries, { ...DEFAULT.f, state: 'gueltig' })), ['b1', 'a1']);
  assert.deepStrictEqual(ids(rows(entries, { ...DEFAULT.f, state: 'best', direction: 'rueckwaerts' })), ['a1']);
});

test('Alle Fahrten: Spaltenkopf-Klick dreht die Richtung, Filter-Auswahl kennt nur vorhandene Werte', () => {
  const v1 = toggle(DEFAULT, 'gesegelt');
  assert.deepStrictEqual([v1.sort, v1.dir], ['gesegelt', 1]);
  assert.strictEqual(toggle(v1, 'gesegelt').dir, -1);
  const o = options(entries, (ts) => new Date(ts).toISOString().slice(0, 10));
  assert.deepStrictEqual(o.boats.map((e) => e.trackerId), ['b', 'a']);
  assert.deepStrictEqual(o.days, ['2026-12-18', '2026-12-17', '2026-12-16']);
  assert.deepStrictEqual(o.directions.sort(), ['rueckwaerts', 'vorwaerts']);
  assert.deepStrictEqual(o.states.sort(), ['gestrichen', 'gueltig', 'ungueltig']);
});
