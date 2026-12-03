'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-switch-'));
const store = require('../server/store');
const regatta = require('../server/regatta');
const signup = require('../server/signup');

test('Event wechseln mit demselben Tracker: Link oder Schluessel, Sperren', () => {
  const cls = regatta.addClass('Wechsel Klasse', 100);
  const a = regatta.createEvent({ name: 'Event A' });
  const b = regatta.createEvent({ name: 'Event B' });
  const t = store.createTracker('T1');
  assert.throws(() => signup.switchEvent(t.id, b.signupKey), /zuerst das Boot registrieren/);
  regatta.registerBoat(t.id, { sailNo: 'SUI 7', helm: 'Anna', classId: cls.id }, { eventId: a.id });

  assert.throws(() => signup.switchEvent(t.id, 'falsch'), /ungültig/);
  const r = signup.switchEvent(t.id, `https://regattazeit.ch/anmelden.html?k=${encodeURIComponent(b.signupKey)}`);   // ganzer Link
  assert.strictEqual(r.changed, true);
  assert.strictEqual(regatta.state.boats[t.id].eventId, b.id);
  assert.strictEqual(regatta.state.boats[t.id].sailNo, 'SUI 7');                  // Boot bleibt gleich
  assert.strictEqual(signup.switchEvent(t.id, b.signupKey).changed, false);       // schon dort (nur Schluessel)

  // Segelnummer im Zielevent schon vergeben
  const t2 = store.createTracker('T2');
  regatta.registerBoat(t2.id, { sailNo: 'sui-7', helm: 'Bea', classId: cls.id }, { eventId: a.id });
  assert.throws(() => signup.switchEvent(t2.id, b.signupKey), /schon angemeldet/);

  // geschlossene Anmeldung
  regatta.updateEvent(a.id, { signupOpen: false });
  const t3 = store.createTracker('T3');
  regatta.registerBoat(t3.id, { sailNo: 'SUI 9', helm: 'Cy', classId: cls.id }, { eventId: b.id });
  assert.throws(() => signup.switchEvent(t3.id, a.signupKey), /geschlossen/);
});
