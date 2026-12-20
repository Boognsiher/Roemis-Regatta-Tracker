'use strict';
// Cup-Modus: Fahrten-Erkennung (Start, Bojen in Reihenfolge, Ziel), Bestzeit je Boot, zwei Ranglisten, Streichen, Freigabe, Loeschfrist
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-cup-'));
const store = require('../server/store');
const regatta = require('../server/regatta');
const timing = require('../server/timing');
const cup = require('../server/cup');
const { runRetention } = require('../server/retention');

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

// Start/Ziel-Linie bei y=0 (100 m breit, Kursseite Norden). Boje 1 bei (0, 1000), Boje 2 bei (600, 1000). Ziel = zurueck durch die Linie.
const LINE = { a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 400) };
const MARKS = [pt(0, 1000), pt(600, 1000)];
const ROUND = [[0, -150], [0, 1000], [600, 1000], [0, 300], [0, -150]];     // Start nach Norden, Boje 1, Boje 2, zurueck durchs Ziel
const DAY = Date.UTC(2027, 4, 1, 8, 0, 0);
const pl = timing.prepareLine(LINE);
const opts = { minRunSeconds: 120, radiusM: 100 };

test('Zwei Fahrten am selben Tag: beide erkannt, Zeiten von Start-Durchgang bis Ziel-Durchgang', () => {
  const fixes = [...drive(ROUND, DAY, 4), ...drive(ROUND, DAY + 3600000, 5)];
  const r = cup.findRuns({ pl, fixes, marks: MARKS, options: opts });
  assert.strictEqual(r.runs.length, 2);
  // Weg ab Linie: 1000 + 600 + Rueckweg (Boje 2 bis (0, 300), dann 300 m bis zur Linie)
  const expected = (speed) => (1000 + 600 + Math.hypot(600, 700) + 300) / speed;
  assert.ok(Math.abs(r.runs[0].elapsedSec - expected(4)) < 3, `Fahrt 1 ${r.runs[0].elapsedSec} statt ${expected(4)}`);
  assert.ok(Math.abs(r.runs[1].elapsedSec - expected(5)) < 3, `Fahrt 2 ${r.runs[1].elapsedSec}`);
  assert.deepStrictEqual(r.runs[0].marks.map((m) => m.n), [1, 2]);
  assert.strictEqual(r.incomplete.length, 0);
});

test('Neustart: Boot quert die Startlinie, kehrt um und startet neu - gewertet wird ab dem zweiten Start', () => {
  const fixes = drive([[0, -150], [0, 100], [20, -100], [0, -150], [0, 1000], [600, 1000], [0, 300], [0, -150]], DAY, 4);
  const r = cup.findRuns({ pl, fixes, marks: MARKS, options: opts });
  assert.strictEqual(r.runs.length, 1);
  const secondStart = drive([[0, -150], [0, 100], [20, -100], [0, -150], [0, 0]], DAY, 4).at(-1).ts;
  assert.ok(Math.abs(r.runs[0].startTs - secondStart) < 2000, `Start ${(r.runs[0].startTs - DAY) / 1000}`);
});

test('Boje ausgelassen: keine gueltige Fahrt, Versuch mit Grund gemeldet', () => {
  const fixes = drive([[0, -150], [0, 1000], [0, 300], [0, -150]], DAY, 4);
  const r = cup.findRuns({ pl, fixes, marks: MARKS, options: opts, now: DAY + 86400000 });
  assert.strictEqual(r.runs.length, 0);
  assert.strictEqual(r.incomplete.length, 1);
  assert.match(r.incomplete[0].reason, /Boje 2 nicht gerundet/);
});

test('Kurs rueckwaerts (Boje 2 vor Boje 1) zaehlt in derselben Rangliste; durcheinander (1, 3, 2) zaehlt nicht', () => {
  const rev = drive([[0, -150], [0, 100], [600, 1000], [0, 1000], [0, 300], [0, -150]], DAY, 4);
  const r = cup.findRuns({ pl, fixes: rev, marks: MARKS, options: opts, now: DAY + 86400000 });
  assert.strictEqual(r.runs.length, 1);
  assert.strictEqual(r.runs[0].direction, 'rueckwaerts');
  assert.deepStrictEqual(r.runs[0].marks.map((m) => m.n), [2, 1]);
  const three = [pt(0, 1000), pt(600, 1000), pt(600, 400)];
  const mixed = drive([[0, -150], [0, 1000], [600, 400], [600, 1000], [0, 300], [0, -150]], DAY, 4);
  const m = cup.findRuns({ pl, fixes: mixed, marks: three, options: opts, now: DAY + 86400000 });
  assert.strictEqual(m.runs.length, 0);
  const fwd = drive([[0, -150], [0, 1000], [600, 1000], [600, 400], [0, 300], [0, -150]], DAY, 4);
  assert.strictEqual(cup.findRuns({ pl, fixes: fwd, marks: three, options: opts }).runs[0].direction, 'vorwaerts');
});

test('Abgebrochene Runde: nach Boje 1 zurueck durch die Linie und neu gestartet - gewertet wird die neue Runde', () => {
  const fixes = drive([[0, -150], [0, 1000], [10, -150], [0, -150], [0, 1000], [600, 1000], [0, 300], [0, -150]], DAY, 4);
  const r = cup.findRuns({ pl, fixes, marks: MARKS, options: opts, now: DAY + 86400000 });
  assert.strictEqual(r.runs.length, 1);
  const restart = drive([[0, -150], [0, 1000], [10, -150], [0, -150], [0, 0]], DAY, 4).at(-1).ts;
  assert.ok(Math.abs(r.runs[0].startTs - restart) < 2000, `Start ${(r.runs[0].startTs - DAY) / 1000}`);
  assert.strictEqual(r.incomplete.length, 0);
});

test('Abgebrochene Runde ohne Neustart: Tracker aus -> einmal als abgebrochen gemeldet, keine Fahrt', () => {
  const part = drive([[0, -150], [0, 1000], [10, -150], [0, -400]], DAY, 4);
  const r = cup.findRuns({ pl, fixes: part, marks: MARKS, options: opts, now: part.at(-1).ts + 2 * 3600000 });
  assert.strictEqual(r.runs.length, 0);
  assert.strictEqual(r.open, null);
  assert.strictEqual(r.incomplete.length, 1);
  assert.match(r.incomplete[0].reason, /Boje 2 nicht gerundet/);
  // Solange der Tracker noch sendet, gilt der Versuch als unterwegs
  const live = cup.findRuns({ pl, fixes: part, marks: MARKS, options: opts, now: part.at(-1).ts + 1000 });
  assert.strictEqual(live.open.marksDone, 1);
});

test('Keine Maximaldauer; Tracker aus (Funkluecke ueber 60 min) beendet die Fahrt; laufende Fahrt wird als unterwegs gemeldet', () => {
  const slow = cup.findRuns({ pl, fixes: drive(ROUND, DAY, 0.3), marks: MARKS, options: opts, now: DAY + 86400000 });   // gut 2.5 Stunden
  assert.strictEqual(slow.runs.length, 1);
  assert.ok(slow.runs[0].elapsedSec > 2 * 3600);
  const part1 = drive([[0, -150], [0, 1000], [600, 1000]], DAY, 4);
  const part2 = drive([[600, 1000], [0, 300], [0, -150]], part1.at(-1).ts + 2 * 3600000, 4);
  const off = cup.findRuns({ pl, fixes: [...part1, ...part2], marks: MARKS, options: opts, now: DAY + 86400000 });
  assert.strictEqual(off.runs.length, 0);
  assert.match(off.incomplete[0].reason, /kein Zieldurchgang/);
  const now = part1.at(-1).ts + 5000;
  const live = cup.findRuns({ pl, fixes: part1, marks: MARKS, options: opts, now });
  assert.strictEqual(live.runs.length, 0);
  assert.deepStrictEqual({ marksDone: live.open.marksDone, of: live.open.of }, { marksDone: 2, of: 2 });
});

test('Nur Fahrten im Zeitraum des Cups zaehlen', () => {
  const fixes = [...drive(ROUND, DAY, 4), ...drive(ROUND, DAY + 86400000, 5)];
  const r = cup.findRuns({ pl, fixes, marks: MARKS, options: opts, from: DAY + 3600000 });
  assert.strictEqual(r.runs.length, 1);
  assert.ok(r.runs[0].startTs > DAY + 86400000);
});

test('Linie in der Mitte (Skizze): Bahn kreuzt die Linie mitten im Kurs, Fahrt laeuft weiter; Start in beide Richtungen; eigene Ziellinie', () => {
  // Linie bei y=0, Boje 1 oben (0, 800), Boje 2 unten (0, -800). Start nach Norden, Boje 1, zurueck nach Sueden quer durch die Linie (Mitte des Kurses),
  // Boje 2, wieder nach Norden durch die Linie = Ziel und zugleich Start der 2. Runde.
  const loopMarks = [pt(0, 800), pt(0, -800)];
  const lap = [[0, 800], [-30, 0], [0, -800], [20, 0]];
  const fixes = drive([[0, -100], ...lap, ...lap, [20, 100]], DAY, 4);
  const r = cup.findRuns({ pl, fixes, marks: loopMarks, options: opts });
  // 2 Runden vorwaerts; die versetzte Rueckwaerts-Runde (Mitte der 1. bis Mitte der 2. Runde) ueberlappt beide und wird ausgeblendet
  assert.deepStrictEqual(r.runs.map((x) => x.direction), ['vorwaerts', 'vorwaerts']);
  assert.ok(Math.abs(r.runs[0].startTs - (DAY + 25000)) < 2000, `Start ${(r.runs[0].startTs - DAY) / 1000}`);
  assert.strictEqual(r.runs[1].startTs, r.runs[0].finishTs);                   // Ziel-Durchgang = Start der naechsten Runde
  const lapM = 800 + Math.hypot(30, 800) * 2 + Math.hypot(20, 800);
  assert.ok(Math.abs(r.runs[0].elapsedSec - lapM / 4) < 3, `Runde ${r.runs[0].elapsedSec} statt ${lapM / 4}`);
  // Start in Gegenrichtung (von Norden nach Sueden) zaehlt genauso
  const rev = drive([[0, 100], [0, -800], [30, 0], [0, 800], [0, -100]], DAY, 4);
  const r2 = cup.findRuns({ pl, fixes: rev, marks: [pt(0, -800), pt(0, 800)], options: opts });
  assert.strictEqual(r2.runs.length, 1);
  // Eigene Ziellinie bei (600, 500), ohne Referenzpunkt: Richtung egal
  const fpl = timing.prepareLine({ a: pt(550, 500), b: pt(650, 500), mark: pt(600, 0) });
  const f2 = drive([[0, -150], [0, 1000], [600, 1000], [600, 300]], DAY, 4);
  const sep = cup.findRuns({ pl, finishPl: fpl, fixes: f2, marks: MARKS, options: opts });
  assert.strictEqual(sep.runs.length, 1);
  assert.ok(Math.abs(sep.runs[0].elapsedSec - (1000 + 600 + 500) / 4) < 3);
});

test('rankBy: gleiche Zeit gleicher Rang, ohne Zeit kein Rang', () => {
  const e = [{ t: 100.2 }, { t: null }, { t: 99.8 }, { t: 120 }];
  cup.rankBy(e, 't', 'r');
  assert.deepStrictEqual(e.map((x) => x.r), [1, null, 1, 3]);
});

test('Cup in der Wettfahrtleitung: Bestzeit je Boot, Rangliste gesegelt und Yardstick, Streichen, Ausschluss, Freigabe, Loeschfrist', () => {
  const course = regatta.createCourse({ kind: 'distance' });
  regatta.setLine(LINE);
  regatta.setCourse(MARKS, 100, true);
  const fast = regatta.addClass('Cup Schnell', 90);
  const slow = regatta.addClass('Cup Langsam', 120);
  const ev = regatta.createEvent({ name: 'Mai-Cup', startDate: '2027-05-01', endDate: '2027-05-31' });
  const c = regatta.createCup({ name: 'Mai-Cup', eventId: ev.id, courseId: course.id, fromDate: '2027-05-01', toDate: '2027-05-31' });
  assert.throws(() => regatta.createCup({ eventId: ev.id, courseId: course.id, fromDate: '2027-05-10', toDate: '2027-05-01' }), (e) => e.status === 400);

  const a = store.createTracker('Anna');
  const b = store.createTracker('Ben');
  const x = store.createTracker('Ohne Fahrt');
  regatta.registerBoat(a.id, { sailNo: 'SUI 1', helm: 'Anna', classId: fast.id }, { eventId: ev.id });
  regatta.registerBoat(b.id, { sailNo: 'SUI 2', helm: 'Ben', classId: slow.id }, { eventId: ev.id });
  regatta.registerBoat(x.id, { sailNo: 'SUI 3', helm: '', classId: slow.id }, { eventId: ev.id });
  // Anna (YS 90): 2 Fahrten, beste mit 5 m/s. Ben (YS 120): 1 Fahrt mit 4.5 m/s -> gesegelt langsamer, berechnet schneller
  [...drive(ROUND, DAY, 4), ...drive(ROUND, DAY + 7 * 86400000, 5)].forEach((f) => store.recordPosition(a.id, f));
  drive(ROUND, DAY + 2 * 86400000, 4.5).forEach((f) => store.recordPosition(b.id, f));
  // Fahrt nach dem Cup-Ende zaehlt nicht
  drive(ROUND, Date.UTC(2027, 5, 2, 8), 9).forEach((f) => store.recordPosition(b.id, f));

  const now = Date.UTC(2027, 5, 10);
  const res = regatta.computeCupResults(c, now);
  const byName = Object.fromEntries(res.entries.map((e) => [e.name, e]));
  assert.strictEqual(byName.Anna.runCount, 2);
  assert.strictEqual(byName.Ben.runCount, 1);
  assert.strictEqual(byName['Ohne Fahrt'].status, 'NORUN');
  assert.strictEqual(byName['Ohne Fahrt'].rank, null);
  assert.strictEqual(byName.Anna.rankElapsed, 1);
  assert.strictEqual(byName.Ben.rankElapsed, 2);
  assert.strictEqual(byName.Ben.rank, 1);                                       // 4.5 m/s * 120 schlaegt 5 m/s * 90
  assert.strictEqual(byName.Anna.rank, 2);
  assert.ok(Math.abs(byName.Anna.correctedSec - (byName.Anna.elapsedSec * 100) / 90) < 1e-6);
  assert.strictEqual(res.entries[0].name, 'Ben');
  const best = byName.Anna.runs.find((r) => r.best);
  assert.strictEqual(best.id, byName.Anna.bestRunId);
  assert.ok(regatta.publicState().cups.some((p) => p.id === c.id));
  assert.match(regatta.cupCsv(res), /Mai-Cup[\s\S]*SUI 2/);
  // Alle Fahrten nummeriert (aelteste = 1), mit Start-/Zielzeit in Schweizer Zeit (Mai: UTC+2), Richtung und Status
  assert.deepStrictEqual(byName.Anna.attempts.map((x) => [x.nr, x.state, x.direction]), [[1, 'gueltig', 'vorwaerts'], [2, 'gueltig', 'vorwaerts']]);
  assert.strictEqual(byName.Anna.attemptCount, 2);
  assert.strictEqual(byName.Anna.bestNr, 2);
  assert.ok(byName.Anna.attempts[1].best);
  const csv = regatta.cupCsv(res);
  assert.match(csv, /"Alle Fahrten"/);
  const st = regatta.swissTime(byName.Anna.attempts[0].startTs);
  assert.strictEqual(st.day, '01.05.2027');
  assert.match(st.time, /^10:0\d:\d\d$/);                                  // 08:0x UTC = 10:0x Sommerzeit
  assert.ok(csv.includes(`"SUI 1";"Anna";"Anna";"1";"01.05.2027";"${st.time}";"${regatta.swissTime(byName.Anna.attempts[0].finishTs).time}";"vorwärts";"gültig"`));
  assert.ok(!csv.includes('UTC'));
  assert.strictEqual(regatta.swissTime(Date.UTC(2026, 11, 16, 13, 5, 9)).time, '14:05:09');    // Winterzeit UTC+1
  // Abspielen/Vergleichen: zwei Fahrten von verschiedenen Tagen auf denselben Start gelegt
  const keys = byName.Anna.attempts.map((x) => `${a.id}-${Math.round(x.startTs / 1000)}`);
  const view = regatta.cupView(c.id, keys, { now });
  assert.strictEqual(view.boats.length, 2);
  assert.ok(view.race.cup && view.race.aligned);
  assert.ok(Math.abs(view.boats[0].points[0].ts - view.boats[1].points[0].ts) < 1500);   // beide ab ca. 30 s vor dem eigenen Start (1 Fix/s)
  assert.strictEqual(view.boats[1].realStartTs, byName.Anna.attempts[1].startTs);
  assert.notStrictEqual(view.boats[0].color, view.boats[1].color);
  assert.throws(() => regatta.cupView(c.id, ['nix'], { now }), (e) => e.status === 400);
  assert.throws(() => regatta.cupView(c.id, [`${a.id}-1`], { now }), (e) => e.status === 404);

  // Beste Fahrt streichen: die andere zaehlt
  regatta.strikeCupRun(c.id, best.id, { struck: true, note: 'Boje 2 nicht korrekt' });
  const r2 = regatta.computeCupResults(c, now);
  const anna2 = r2.entries.find((e) => e.name === 'Anna');
  assert.ok(anna2.elapsedSec > byName.Anna.elapsedSec + 10);
  assert.strictEqual(anna2.runs.find((r) => r.id === best.id).strikeNote, 'Boje 2 nicht korrekt');
  regatta.strikeCupRun(c.id, best.id, { struck: false });
  // Ausschluss
  regatta.setCupOverride(c.id, b.id, { status: 'DSQ', note: 'Test' });
  const r3 = regatta.computeCupResults(c, now);
  assert.strictEqual(r3.entries.find((e) => e.name === 'Ben').rank, null);
  assert.strictEqual(r3.entries.find((e) => e.name === 'Anna').rank, 1);
  regatta.setCupOverride(c.id, b.id, {});

  // Freigabe friert ein: weitere Spuren aendern nichts, Bearbeiten gesperrt
  regatta.setCupOfficial(c.id, true, now);
  drive(ROUND, DAY + 10 * 86400000, 8).forEach((f) => store.recordPosition(x.id, f));
  const frozen = regatta.computeCupResults(c, now + 1000);
  assert.strictEqual(frozen.entries.find((e) => e.name === 'Ohne Fahrt').status, 'NORUN');
  assert.throws(() => regatta.strikeCupRun(c.id, best.id, {}), (e) => e.status === 409);
  regatta.setCupOfficial(c.id, false);
  assert.strictEqual(regatta.computeCupResults(c, now + 60000).entries.find((e) => e.name === 'Ohne Fahrt').rankElapsed, 1);

  // Loeschfrist: Spuren weg, Rangliste bleibt ohne Tracker-IDs
  regatta.setCupOfficial(c.id, true, now);
  runRetention(regatta.purgeAt(ev) + 1000, () => {});
  assert.strictEqual(store.getTracker(a.id), null);
  const arch = regatta.computeCupResults(c, regatta.purgeAt(ev) + 2000);
  assert.deepStrictEqual(arch.entries.map((e) => e.sailNo).sort(), ['SUI 1', 'SUI 2', 'SUI 3']);
  assert.ok(!JSON.stringify(arch).includes(a.id));
  // Datenschutz: Name nachtraeglich entfernen
  const annaArch = arch.entries.find((e) => e.sailNo === 'SUI 1');
  regatta.removeName(null, annaArch.trackerId, { cupId: c.id });
  assert.strictEqual(regatta.computeCupResults(c).entries.find((e) => e.sailNo === 'SUI 1').helm, '');
});

test('Gespeicherte Spiel-Fahrt (15.12.2026, Linie in der Mitte): 3 Runden vorwaerts, versetzte Rueckwaerts-Runde ausgeblendet', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cupspiel-2026-12-15.json'), 'utf8'));
  const { lat, lon, t0 } = fx.origin;
  const kLat = (Math.PI / 180) * 6371000;
  const kLon = kLat * Math.cos((lat * Math.PI) / 180);
  const ll = (p) => ({ lat: lat + p.y / kLat, lon: lon + p.x / kLon });
  const fixes = fx.track.map(([t, x, y]) => ({ ...ll({ x, y }), ts: t0 + t * 1000, speed: 5, accuracy: 3 }));
  const [A, B] = fx.course.line;
  const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
  const linePl = timing.prepareLine({ a: ll(A), b: ll(B), mark: ll({ x: mid.x - (B.y - A.y), y: mid.y + (B.x - A.x) }) });
  const r = cup.findRuns({ pl: linePl, fixes, marks: fx.course.marks.map(ll), options: fx.settings, now: fixes.at(-1).ts });
  const sec = (ts) => Math.round((ts - t0) / 1000);
  assert.deepStrictEqual(r.runs.map((x) => [x.direction, sec(x.startTs), sec(x.finishTs)]), [
    ['vorwaerts', 393, 1133], ['vorwaerts', 1133, 1967], ['vorwaerts', 2641, 3386]
  ]);
  assert.strictEqual(Math.min(...r.runs.map((x) => Math.round(x.elapsedSec))), 740);
  assert.strictEqual(r.incomplete.length, 0);
});

test('Weit aussen gerundet (80 m bei Radius 60) zaehlt mit Hinweis; vor der Boje abgedreht zaehlt nicht', () => {
  const loopMarks = [pt(0, 800), pt(0, -800)];
  // Lee-Boje unten in 80 m Abstand aussen herum (suedlich vorbei), sonst wie die Skizze
  const wide = drive([[0, -100], [0, 800], [-30, 0], [-80, -800], [0, -880], [80, -800], [20, 0], [20, 100]], DAY, 4);
  const r = cup.findRuns({ pl, fixes: wide, marks: loopMarks, options: { minRunSeconds: 120, radiusM: 60 } });
  assert.strictEqual(r.runs.length, 1);
  assert.ok(r.runs[0].warnings.some((w) => /Boje 2 weit aussen gerundet/.test(w)), r.runs[0].warnings.join(' / '));
  assert.ok(r.runs[0].marks[1].wideM >= 70 && r.runs[0].marks[1].wideM <= 90);
  // 100 m vor der Boje umgedreht: Strahl hinter der Boje nie gekreuzt, ausserhalb des Radius -> keine Runde
  const short = drive([[0, -100], [0, 800], [-30, 0], [-30, -700], [20, -690], [20, 0], [20, 100]], DAY, 4);
  assert.strictEqual(cup.findRuns({ pl, fixes: short, marks: loopMarks, options: { minRunSeconds: 120, radiusM: 60 } }).runs.length, 0);
});

test('Weit aussen gerundet (Spiel 20.12.2026: rund 350 m hinter der Boje bei Radius 250 m) zaehlt mit Hinweis', () => {
  const loopMarks = [pt(0, 800), pt(0, -800)];
  // Lee-Boje unten in 400 m Abstand aussen herum: ausserhalb des Radius, aber Rundungsstrahl gekreuzt
  const wide = drive([[0, -100], [0, 800], [-30, 0], [-400, -800], [0, -1200], [400, -800], [20, 0], [20, 100]], DAY, 4);
  const r = cup.findRuns({ pl, fixes: wide, marks: loopMarks, options: { minRunSeconds: 120, radiusM: 250 } });
  assert.strictEqual(r.runs.length, 1);
  assert.ok(r.runs[0].marks[1].wideM >= 390 && r.runs[0].marks[1].wideM <= 410, String(r.runs[0].marks[1].wideM));
  assert.ok(r.runs[0].warnings.some((w) => /Boje 2 weit aussen gerundet/.test(w)));
});

test('roundingRay: zeigt von der Boje weg vom Kurs; bei gerader Durchfahrt keiner', () => {
  const d = cup.roundingRay({ x: 0, y: 0 }, { x: 0, y: -800 }, { x: 0, y: 800 });
  assert.ok(Math.abs(d.x) < 1e-9 && Math.abs(d.y + 1) < 1e-9);
  assert.strictEqual(cup.roundingRay({ x: 0, y: 0 }, { x: 0, y: 500 }, { x: 0, y: 1000 }), null);
});

test('Gespeicherte Spiel-Fahrt (15.12.2026, Lee-Boje 80 m aussen gerundet): beide Runden zaehlen, Runde 1 mit Hinweis', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'cupspiel-2026-12-15-weit.json'), 'utf8'));
  const { lat, lon, t0 } = fx.origin;
  const kLat = (Math.PI / 180) * 6371000;
  const kLon = kLat * Math.cos((lat * Math.PI) / 180);
  const ll = (p) => ({ lat: lat + p.y / kLat, lon: lon + p.x / kLon });
  const fixes = fx.track.map(([t, x, y]) => ({ ...ll({ x, y }), ts: t0 + t * 1000, speed: 5, accuracy: 3 }));
  const [A, B] = fx.course.line;
  const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
  const linePl = timing.prepareLine({ a: ll(A), b: ll(B), mark: ll({ x: mid.x - (B.y - A.y), y: mid.y + (B.x - A.x) }) });
  const r = cup.findRuns({ pl: linePl, fixes, marks: fx.course.marks.map(ll), options: fx.settings, now: fixes.at(-1).ts });
  const sec = (ts) => Math.round((ts - t0) / 1000);
  assert.deepStrictEqual(r.runs.map((x) => [sec(x.startTs), sec(x.finishTs)]), [[247, 1113], [1113, 1963]]);
  assert.ok(r.runs[0].warnings.some((w) => /Boje 2 weit aussen gerundet/.test(w)));
  assert.ok(!r.runs[1].warnings.some((w) => /weit aussen/.test(w)));
});

function replayFixture(file) {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', file), 'utf8'));
  const { lat, lon, t0 } = fx.origin;
  const kLat = (Math.PI / 180) * 6371000;
  const kLon = kLat * Math.cos((lat * Math.PI) / 180);
  const ll = (p) => ({ lat: lat + p.y / kLat, lon: lon + p.x / kLon });
  const fixes = fx.track.map(([t, x, y]) => ({ ...ll({ x, y }), ts: t0 + t * 1000, speed: 5, accuracy: 3 }));
  const [A, B] = fx.course.line;
  const mid = { x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 };
  const linePl = timing.prepareLine({ a: ll(A), b: ll(B), mark: ll({ x: mid.x - (B.y - A.y), y: mid.y + (B.x - A.x) }) });
  let finishPl = null;
  if (fx.course.finish) {
    const [C, D] = fx.course.finish;
    const fm = { x: (C.x + D.x) / 2, y: (C.y + D.y) / 2 };
    finishPl = timing.prepareLine({ a: ll(C), b: ll(D), mark: ll({ x: fm.x - (D.y - C.y), y: fm.y + (D.x - C.x) }) });
  }
  const r = cup.findRuns({ pl: linePl, finishPl, fixes, marks: fx.course.marks.map(ll), options: fx.settings, now: fixes.at(-1).ts });
  return { r, sec: (ts) => Math.round((ts - t0) / 1000), fixes };
}

test('Gespeicherte Spiel-Fahrt (15.12.2026, gemischt): vorwaerts und rueckwaerts, Manoever an der Linie und abgebrochene Runde zaehlen nicht', () => {
  const { r, sec } = replayFixture('cupspiel-2026-12-15-gemischt.json');
  assert.deepStrictEqual(r.runs.map((x) => [x.direction, sec(x.startTs), sec(x.finishTs)]), [
    ['vorwaerts', 79, 885], ['rueckwaerts', 929, 1849], ['rueckwaerts', 1849, 2638], ['vorwaerts', 2928, 3700], ['vorwaerts', 4139, 4866]
  ]);
  assert.strictEqual(Math.min(...r.runs.map((x) => Math.round(x.elapsedSec))), 727);
});

test('Eigene Start- und Ziellinie: Kurs beidseitig fahrbar (Ziellinie als Start, Start-Linie als Ziel)', () => {
  const fpl = timing.prepareLine({ a: pt(550, 500), b: pt(650, 500), mark: pt(600, 0) });
  // ohne Bojen: hin (Start -> Ziel) und zurueck (Ziel -> Start)
  const fixes = drive([[0, -150], [0, 200], [600, 300], [600, 700], [600, 300], [0, 200], [0, -150]], DAY, 4);
  const r = cup.findRuns({ pl, finishPl: fpl, fixes, marks: [], options: opts });
  assert.deepStrictEqual(r.runs.map((x) => x.direction), ['vorwaerts', 'rueckwaerts']);
  // mit Bojen: rueckwaerts = Ziellinie, Boje 2, Boje 1, Start-Linie
  const back = drive([[600, 700], [600, 300], [600, 1000], [0, 1000], [0, 300], [0, -150]], DAY, 4);
  const r2 = cup.findRuns({ pl, finishPl: fpl, fixes: back, marks: MARKS, options: opts });
  assert.strictEqual(r2.runs.length, 1);
  assert.strictEqual(r2.runs[0].direction, 'rueckwaerts');
  assert.deepStrictEqual(r2.runs[0].marks.map((m) => m.n), [2, 1]);
});

test('Gespeicherte Spiel-Fahrt (15.12.2026, zwei Linien ohne Bojen): Hin- und Rueckwege zaehlen alle', () => {
  const { r } = replayFixture('cupspiel-2026-12-15-zwei-linien.json');
  assert.deepStrictEqual(r.runs.map((x) => [x.direction, Math.round(x.elapsedSec)]), [['vorwaerts', 189], ['rueckwaerts', 221], ['vorwaerts', 180], ['rueckwaerts', 165]]);
});
