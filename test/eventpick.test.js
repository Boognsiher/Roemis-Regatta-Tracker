'use strict';
// Vorwahl des Events fuer Zuschauer (public/js/eventpick.js) ohne Browser: window/location/localStorage nachgebildet (29.11.2026)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'eventpick.js'), 'utf8');
function pick(reg, { search = '', stored = null } = {}) {
  const window = {};
  const location = { search, href: `http://x/${search}` };
  const localStorage = { getItem: () => stored, setItem() {} };
  new Function('window', 'location', 'localStorage', 'history', 'URL', 'URLSearchParams', src)(window, location, localStorage, {}, URL, URLSearchParams);
  window.EventPick.setReg(reg);
  return window.EventPick;
}
const ev = (id, createdAt) => ({ id, name: id, createdAt });
const T = Date.UTC(2026, 10, 26);

test('Vorwahl: Gruppe mit der zuletzt gestarteten Wettfahrt, auch "ohne Event"', () => {
  // Frisch eroeffnetes Event ohne Wettfahrt darf die letzte Wettfahrt ohne Event nicht verdraengen (leere Karte)
  assert.strictEqual(pick({ events: [ev('neu', T + 5)], races: [{ eventId: null, startTs: T }], boats: { a: {}, b: { eventId: 'neu' } } }).current(), '');
  assert.strictEqual(pick({ events: [ev('neu', T)], races: [{ eventId: null, startTs: T }, { eventId: 'neu', startTs: T + 1000 }], boats: {} }).current(), 'neu');
  assert.strictEqual(pick({ events: [ev('a', 1), ev('b', 2)], races: [], boats: { x: {} } }).current(), 'b');
  assert.strictEqual(pick({ events: [ev('a', 1)], races: [], boats: { x: { eventId: 'a' } } }).current(), 'a');
});

test('Vorwahl: ?event= und gemerkte Wahl gehen vor; ohne Events alles sichtbar', () => {
  const reg = { events: [ev('neu', T + 5)], races: [{ eventId: null, startTs: T }], boats: { a: {} } };
  assert.strictEqual(pick(reg, { stored: 'neu' }).current(), 'neu');
  assert.strictEqual(pick(reg, { search: '?event=neu' }).current(), 'neu');
  assert.strictEqual(pick(reg, { stored: 'geloescht' }).current(), '');
  const none = pick({ events: [], races: [{ eventId: null, startTs: T }], boats: { a: {} } });
  assert.strictEqual(none.hasEvents(), false);
  assert.strictEqual(none.raceVisible({ eventId: null }), true);
  assert.strictEqual(none.trackerVisible('a'), true);
});
