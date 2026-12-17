'use strict';
// Geist (Ghost-Modus der Karte): schnellste Runde bzw. Cup-Bestzeit faehrt ab dem Linien-Durchgang des verfolgten Boots mit
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-ghost-'));
const store = require('../server/store');
const regatta = require('../server/regatta');
const ghost = require('../server/ghost');
const calc = require('../public/js/ghostcalc.js');

const lat0 = 46.84, lon0 = 10.52;
const mLon = (Math.PI / 180) * 6371000 * Math.cos((lat0 * Math.PI) / 180);
const mLat = (Math.PI / 180) * 6371000;
const pt = (x, y) => ({ lat: lat0 + y / mLat, lon: lon0 + x / mLon });

/** Fixes entlang eines Wegs (Punkte in m) mit konstantem Tempo, 1 Fix pro Sekunde ab t0. */
function drive(p, t0, speed = 4) {
  const out = [];
  let t = t0;
  for (let i = 0; i < p.length - 1; i += 1) {
    const [x0, y0] = p[i];
    const [x1, y1] = p[i + 1];
    const n = Math.max(1, Math.round(Math.hypot(x1 - x0, y1 - y0) / speed));
    for (let k = 0; k < n; k += 1) { out.push({ ...pt(x0 + ((x1 - x0) * k) / n, y0 + ((y1 - y0) * k) / n), ts: t, speed }); t += 1000; }
  }
  const [xl, yl] = p[p.length - 1];
  out.push({ ...pt(xl, yl), ts: t, speed });
  return out;
}

// Linie bei y=0 (Kursseite Norden), Boje 1 bei (0, 1000), Boje 2 bei (600, 1000)
const LINE = { a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 400) };
const MARKS = [pt(0, 1000), pt(600, 1000)];
const ROUND = [[0, -150], [0, 1000], [600, 1000], [0, 300], [0, -150]];

test('Rechnung im Browser: Position des Geists, Richtung und Abstand in Sekunden', () => {
  // Geist faehrt 1000 m nach Norden in 200 s (5 m/s)
  const p = Array.from({ length: 201 }, (_, i) => ({ t: i * 1000, ...pt(0, i * 5) }));
  const at = calc.posAt(p, 100500);
  assert.ok(Math.abs((at.lat - lat0) * mLat - 502.5) < 0.1);
  assert.strictEqual(calc.posAt(p, -1), null);
  assert.ok(calc.posAt(p, 999999).done);
  assert.ok(Math.abs(calc.headingAt(p, 50000)) < 1 || Math.abs(calc.headingAt(p, 50000) - 360) < 1);
  // Boot nach 100 s bei 400 m: der Geist war dort nach 80 s -> 20 s dahinter; bei 600 m -> 20 s davor
  assert.ok(Math.abs(calc.gapSec(p, pt(0, 400), 100000) - 20) < 0.01);
  assert.ok(Math.abs(calc.gapSec(p, pt(3, 600), 100000) + 20) < 0.01);
  assert.strictEqual(calc.gapSec(p, pt(800, 400), 100000), null);            // weit neben der Spur: kein Abstand
  assert.strictEqual(calc.gapText(20), '0:20 hinter dem Geist');
  assert.strictEqual(calc.gapText(-75), '1:15 vor dem Geist');
  // Kurs kreuzt sich (hin und zurueck auf derselben Bahn): es zaehlt die Stelle nahe der eigenen Zeit
  const back = [...p, ...Array.from({ length: 200 }, (_, i) => ({ t: (201 + i) * 1000, ...pt(0, 1000 - (i + 1) * 5) }))];
  assert.ok(Math.abs(calc.gapSec(back, pt(0, 400), 330000) - 10) < 0.01);    // Rueckweg: Geist war nach 320 s bei 400 m
});

test('Runden-Segmente und laufende Runde', () => {
  const entries = [
    { trackerId: 'a', status: 'FIN', startCrossingTs: 1000, laps: [{ n: 1, ts: 601000 }, { n: 2, ts: 1101000 }], finishTs: 1101000 },
    { trackerId: 'b', status: 'DNF', startCrossingTs: 5000, laps: [{ n: 1, ts: 455000 }] },
    { trackerId: 'c', status: 'DSQ', startCrossingTs: 1000, laps: [{ n: 1, ts: 101000 }] }
  ];
  const segs = ghost.raceSegments(entries);
  assert.deepStrictEqual(segs.map((s) => [s.trackerId, s.lap, s.sec]), [['a', 1, 600], ['a', 2, 500], ['b', 1, 450]]);
  assert.strictEqual(ghost.fastest(segs).trackerId, 'b');
  assert.strictEqual(ghost.fastest(segs, { trackerId: 'b', startTs: 5000 }).lap, 2);      // eigene laufende Runde nie als Geist
  assert.strictEqual(ghost.raceTrigger(entries[1], 4000, 2), null);                     // noch nicht ueber die Linie
  assert.deepStrictEqual(ghost.raceTrigger(entries[1], 100000, 2), { lap: 1, startTs: 5000, untilTs: 455000 });
  assert.deepStrictEqual(ghost.raceTrigger(entries[1], 500000, 2), { lap: 2, startTs: 455000, untilTs: null });
  assert.strictEqual(ghost.raceTrigger(entries[0], 1200000, 2), null);                  // im Ziel
  // Cup: rueckwaerts gefahren -> zuerst die schnellste Rueckwaerts-Fahrt
  const cupEntries = [
    { trackerId: 'a', status: 'OK', runs: [{ startTs: 1, finishTs: 2, elapsedSec: 500, direction: 'vorwaerts' }, { startTs: 3, finishTs: 4, elapsedSec: 400, direction: 'vorwaerts', struck: true }] },
    { trackerId: 'b', status: 'OK', runs: [{ startTs: 5, finishTs: 6, elapsedSec: 550, direction: 'rueckwaerts' }] },
    { trackerId: 'x', status: 'DSQ', runs: [{ startTs: 7, finishTs: 8, elapsedSec: 100, direction: 'vorwaerts' }] }
  ];
  assert.strictEqual(ghost.cupBest(cupEntries, { direction: 'vorwaerts' }).sec, 500);   // gestrichene und ausgeschlossene zaehlen nicht
  assert.strictEqual(ghost.cupBest(cupEntries, { direction: 'rueckwaerts' }).trackerId, 'b');
  assert.strictEqual(ghost.cupTrigger([{ startTs: 10, finishTs: 20 }, { startTs: 30, direction: 'rueckwaerts' }], 35).direction, 'rueckwaerts');
  assert.strictEqual(ghost.cupTrigger([{ startTs: 10, finishTs: 20 }], 25), null);
});

test('Wettfahrt: Geist der schnellsten Runde startet am eigenen Linien-Durchgang, ohne Spur wenn schon vorhanden', () => {
  regatta.createCourse({ kind: 'bounce' });
  regatta.setLine(LINE);
  const cls = regatta.addClass('Ghost-Klasse', 100);
  const fast = store.createTracker('Schnell');
  const slow = store.createTracker('Langsam');
  regatta.registerBoat(fast.id, { sailNo: 'SUI 1', helm: 'A', classId: cls.id });
  regatta.registerBoat(slow.id, { sailNo: 'SUI 2', helm: 'B', classId: cls.id });
  const GUN = Date.UTC(2027, 3, 1, 10, 0, 0);
  // Hin und zurueck durch die Linie, 2 Runden: schnell mit 5 m/s, langsam mit 3 m/s und 60 s spaeter
  const LAPS = [[0, -150], [0, 1000], [0, -150], [0, 1000], [0, -150]];
  const fFix = drive(LAPS, GUN + 30000, 5);
  const sFix = drive(LAPS, GUN + 60000, 3);
  fFix.forEach((f) => store.recordPosition(fast.id, f));
  sFix.forEach((f) => store.recordPosition(slow.id, f));
  const race = regatta.createRace({ name: 'Ghost-Lauf', startTs: GUN, laps: 2, lapMode: 'bounce', cutoffMinutes: 120 });
  const now = GUN + 3 * 3600000;
  const res = regatta.computeResults(race, now);
  const ef = res.entries.find((e) => e.trackerId === fast.id);
  const es = res.entries.find((e) => e.trackerId === slow.id);
  assert.strictEqual(ef.status, 'FIN');
  assert.strictEqual(es.status, 'FIN');

  // Vor dem Linien-Durchgang: noch kein Geist
  const before = regatta.ghostFor({ trackerId: slow.id, raceId: race.id, at: GUN + 61000, now });
  assert.strictEqual(before.trigger, null);
  assert.match(before.reason, /Linie/);
  // Mitten in der 1. Runde des langsamen Boots: Geist = schnellste Runde des schnellen Boots, startet am eigenen Linien-Durchgang
  const at = es.startCrossingTs + 100000;
  const g = regatta.ghostFor({ trackerId: slow.id, raceId: race.id, at, now });
  assert.strictEqual(g.kind, 'race');
  assert.strictEqual(g.trigger.lap, 1);
  assert.strictEqual(g.trigger.startTs, es.startCrossingTs);
  assert.strictEqual(g.ghost.trackerId, fast.id);
  assert.ok(!g.ghost.self);
  assert.ok(g.ghost.sec < 500, `schnellste Runde ${g.ghost.sec} s`);
  assert.ok(g.ghost.path.length > 100 && g.ghost.path[0].t <= 0 && g.ghost.path.at(-1).t >= g.ghost.sec * 1000 - 1000);
  // Nach 100 s: langsames Boot 300 m nach der Linie, Geist 500 m -> etwa 40 s dahinter
  const own = sFix.find((f) => f.ts >= at);
  const gap = calc.gapSec(g.ghost.path, own, at - g.trigger.startTs);
  assert.ok(gap > 30 && gap < 50, `Abstand ${gap}`);
  // Spur schon vorhanden: ohne Spur
  assert.strictEqual(regatta.ghostFor({ trackerId: slow.id, raceId: race.id, at, now, have: g.ghost.key }).ghost.path, null);
  // Das schnelle Boot selbst bekommt in seiner 1. Runde seine eigene 2. Runde als Geist (schneller als jede des langsamen), nie die laufende
  const gf = regatta.ghostFor({ trackerId: fast.id, raceId: race.id, at: ef.startCrossingTs + 5000, now });
  assert.ok(gf.ghost.self);
  assert.notStrictEqual(gf.ghost.startTs, gf.trigger.startTs);
  // Im Ziel: kein Geist mehr; ohne Wettfahrt-Angabe wird die Wettfahrt des Boots zur Zeit gefunden
  assert.strictEqual(regatta.ghostFor({ trackerId: slow.id, at: sFix.at(-1).ts + 60000, now }).reason, 'Im Ziel');
  assert.strictEqual(regatta.ghostFor({ trackerId: slow.id, at, now }).ghost.trackerId, fast.id);
  assert.throws(() => regatta.ghostFor({ trackerId: 'nix', now }), (e) => e.status === 404);
});

test('Cup: Bestzeit faehrt als Geist mit, sobald das Boot live die Start-Linie quert', () => {
  const course = regatta.createCourse({ kind: 'distance' });
  regatta.setLine(LINE);
  regatta.setCourse(MARKS, 100, true);
  const cls = regatta.addClass('Cup-Ghost', 100);
  const ev = regatta.createEvent({ name: 'Ghost-Cup', startDate: '2027-05-01', endDate: '2027-05-31' });
  const c = regatta.createCup({ name: 'Ghost-Cup', eventId: ev.id, courseId: course.id, fromDate: '2027-05-01', toDate: '2027-05-31' });
  const anna = store.createTracker('Anna');
  const ben = store.createTracker('Ben');
  regatta.registerBoat(anna.id, { sailNo: 'SUI 7', helm: 'Anna', classId: cls.id }, { eventId: ev.id });
  regatta.registerBoat(ben.id, { sailNo: 'SUI 8', helm: 'Ben', classId: cls.id }, { eventId: ev.id });
  const DAY = Date.UTC(2027, 4, 3, 8, 0, 0);
  drive(ROUND, DAY, 5).forEach((f) => store.recordPosition(anna.id, f));
  // Ben ist gerade unterwegs: ueber die Linie und 200 s gefahren
  const benFix = drive(ROUND, DAY + 86400000, 4);
  const crossIdx = benFix.findIndex((f) => (f.lat - lat0) * mLat >= 0);
  const live = benFix.slice(0, crossIdx + 200);
  live.forEach((f) => store.recordPosition(ben.id, f));
  const now = live.at(-1).ts + 2000;

  const g = regatta.ghostFor({ trackerId: ben.id, now });                  // live, Cup ueber das Event gefunden
  assert.strictEqual(g.kind, 'cup');
  assert.ok(Math.abs(g.trigger.startTs - live[crossIdx].ts) < 1500, `Start ${g.trigger.startTs - live[crossIdx].ts}`);
  assert.strictEqual(g.ghost.trackerId, anna.id);
  assert.strictEqual(g.ghost.nr, 1);
  const gap = calc.gapSec(g.ghost.path, live.at(-1), live.at(-1).ts - g.trigger.startTs);
  assert.ok(gap > 20 && gap < 60, `Abstand ${gap}`);                       // 4 statt 5 m/s: nach 800 m etwa 40 s dahinter
  // Vor dem Durchgang: wartet
  const early = regatta.ghostFor({ trackerId: ben.id, at: live[crossIdx].ts - 10000, now });
  assert.strictEqual(early.trigger, null);
  // Anna selbst: ihre einzige Fahrt ist die laufende -> kein Geist
  const own = regatta.ghostFor({ trackerId: anna.id, cupId: c.id, at: DAY + 100000, now });
  assert.ok(own.trigger && !own.ghost);
});
