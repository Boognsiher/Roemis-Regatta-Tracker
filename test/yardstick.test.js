'use strict';
const test = require('node:test');
const assert = require('node:assert');
const os = require('os');
const fs = require('fs');
const path = require('path');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'regatta-yardstick-'));
const store = require('../server/store');
const regatta = require('../server/regatta');
const timing = require('../server/timing');
const handicap = require('../server/handicap');

const lat0 = 46.84, lon0 = 10.52;
const mLon = (Math.PI / 180) * 6371000 * Math.cos((lat0 * Math.PI) / 180);
const mLat = (Math.PI / 180) * 6371000;
const pt = (x, y) => ({ lat: lat0 + y / mLat, lon: lon0 + x / mLon });
const GUN = Date.UTC(2026, 6, 4, 9, 0, 0);

/** Hin zur Boje (y = 800) und zurueck durch die Linie, 1 Punkt pro Sekunde mit Tempo speed (m/s). */
function sail(t0, speed) {
  const out = [];
  let t = t0;
  for (const [y0, y1] of [[-200, 800], [800, -200]]) {
    const n = Math.round(Math.abs(y1 - y0) / speed);
    for (let k = 0; k < n; k += 1) { out.push({ ...pt(0, y0 + (y1 - y0) * (k / n)), ts: t, speed }); t += 1000; }
  }
  out.push({ ...pt(0, -200), ts: t, speed });
  return out;
}

// ---------- reine Funktionen ----------

test('correctedSeconds: Faktor 100 (DSV) und 600 (ÖSV); ohne Zahl null', () => {
  assert.ok(Math.abs(timing.correctedSeconds(380, 95) - 400) < 1e-9);              // Standard 100 wie bisher
  assert.ok(Math.abs(timing.correctedSeconds(380, 95, 100) - 400) < 1e-9);
  assert.ok(Math.abs(timing.correctedSeconds(3000, 600, 600) - 3000) < 1e-9);       // ÖSV: Zahl 600 = gesegelte Zeit
  assert.ok(Math.abs(timing.correctedSeconds(3000, 500, 600) - 3600) < 1e-9);
  assert.strictEqual(timing.correctedSeconds(3000, null, 600), null);
  assert.strictEqual(timing.correctedSeconds(3000, 0), null);
});

test('Rangfolge ist bei Faktor 100 und 600 identisch (gleiche Zahlenliste)', () => {
  const boats = [
    { id: 'a', elapsed: 3600, ys: 113 }, { id: 'b', elapsed: 3300, ys: 100 }, { id: 'c', elapsed: 3900, ys: 125 },
    { id: 'd', elapsed: 3500, ys: 106 }, { id: 'e', elapsed: 3480, ys: 106 }
  ];
  const ranks = (factor) => timing.rankEntries(boats.map((b) => ({ trackerId: b.id, correctedSec: timing.correctedSeconds(b.elapsed, b.ys, factor) })))
    .map((e) => `${e.trackerId}:${e.rank}`).sort().join(',');
  assert.strictEqual(ranks(100), ranks(600));
});

test('handicap: Standard ohne Feld = DSV/100, Vorbelegung je System, eigener Faktor, Bezeichnungen', () => {
  assert.deepStrictEqual(handicap.normalize(undefined), { system: 'dsv', factor: 100, list: 'dsv' });
  assert.deepStrictEqual(handicap.normalize({ system: 'oesv' }), { system: 'oesv', factor: 600, list: 'oesv' });
  assert.deepStrictEqual(handicap.normalize({ system: 'ch' }), { system: 'ch', factor: 100, list: 'ch' });
  assert.deepStrictEqual(handicap.normalize({ system: 'custom', factor: '250', list: 'oesv' }), { system: 'custom', factor: 250, list: 'oesv' });
  assert.strictEqual(handicap.normalize({ system: 'dsv', list: 'oesv' }).list, 'dsv');          // Liste nur bei "custom" waehlbar
  assert.throws(() => handicap.normalize({ system: 'custom' }), /Faktor/);                       // eigener Faktor ohne Zahl
  assert.throws(() => handicap.normalize({ system: 'custom', factor: -5 }), /Faktor/);
  assert.throws(() => handicap.normalize({ system: 'xyz' }), /Unbekanntes/);
  assert.strictEqual(handicap.label(undefined), 'Yardstick DSV, Faktor 100');
  assert.strictEqual(handicap.label({ system: 'oesv' }), 'Yardstick Österreich (ÖSV) Tiefwasser, Faktor 600');
  assert.strictEqual(handicap.label({ system: 'ch' }), 'Yardstick Schweiz (vorläufig), Faktor 100');
  assert.strictEqual(handicap.describe({ system: 'ch' }).provisional, true);
  assert.strictEqual(handicap.label({ system: 'custom', factor: 250 }), 'Yardstick eigener Faktor 250 (Zahlen: DSV)');
});

test('yardstickFor: altes Format (nur yardstick) = Liste DSV; fehlende Liste = null, kein Zurueckfallen', () => {
  const old = { id: 'x', name: 'Alt', yardstick: 113 };
  assert.strictEqual(handicap.yardstickFor(old, 'dsv'), 113);
  assert.strictEqual(handicap.yardstickFor(old, 'oesv'), null);
  const multi = { id: 'y', name: 'Neu', yardstick: 100, yardsticks: { dsv: 100, oesv: 590 } };
  assert.strictEqual(handicap.yardstickFor(multi, 'oesv'), 590);
  assert.strictEqual(handicap.yardstickFor(multi, 'ch'), null);
});

// ---------- Import ----------

test('importClasses: mehrere Listen, gleicher Name (Gross/Klein egal) wird ergaenzt statt verdoppelt, DSV bleibt in "yardstick"', () => {
  const r1 = regatta.importClasses('Laser Standard ILCA 7;113\nOptimist;173', false);              // ohne Angabe = DSV
  assert.strictEqual(r1.added, 2);
  const r2 = regatta.importClasses('laser standard ilca 7;640\nNur-ÖSV-Klasse;700', false, 'oesv'); // Phantasiezahlen, nur fuer den Test
  assert.strictEqual(r2.added, 2);
  const st = regatta.publicState();
  const laser = st.classes.filter((c) => c.name.toLowerCase() === 'laser standard ilca 7');
  assert.strictEqual(laser.length, 1, 'kein Duplikat');
  assert.strictEqual(laser[0].yardstick, 113);
  assert.deepStrictEqual(laser[0].yardsticks, { dsv: 113, oesv: 640 });
  const oesvOnly = st.classes.find((c) => c.name === 'Nur-ÖSV-Klasse');
  assert.strictEqual(oesvOnly.yardstick, undefined, 'ohne DSV-Zahl kein "yardstick"');
  assert.strictEqual(handicap.yardstickFor(oesvOnly, 'dsv'), null);
  // DSV-Bereich bleibt geprueft (30-400), andere Listen nur > 0
  assert.strictEqual(regatta.importClasses('Zu gross;700', false, 'dsv').skipped.length, 1);
  assert.throws(() => regatta.importClasses('X;1', false, 'xyz'), /Unbekannte Yardstick-Liste/);
});

test('importClasses mit replace: nur die Zahlen DIESER Liste werden ersetzt, andere Listen bleiben', () => {
  regatta.importClasses('Optimist;170', true, 'oesv');
  const st = regatta.publicState();
  const laser = st.classes.find((c) => c.name === 'Laser Standard ILCA 7');
  assert.ok(laser, 'Klasse mit DSV-Zahl bleibt');
  assert.strictEqual(handicap.yardstickFor(laser, 'dsv'), 113);
  assert.strictEqual(handicap.yardstickFor(laser, 'oesv'), null, 'alte ÖSV-Zahl ersetzt');
  assert.ok(!st.classes.some((c) => c.name === 'Nur-ÖSV-Klasse'), 'Klasse ganz ohne Zahl entfernt');
  assert.strictEqual(handicap.yardstickFor(st.classes.find((c) => c.name === 'Optimist'), 'oesv'), 170);
});

test('setClassYardstick: Zahl je Liste setzen und entfernen', () => {
  const opti = regatta.publicState().classes.find((c) => c.name === 'Optimist');
  regatta.setClassYardstick(opti.id, 'ch', '165,5');
  assert.strictEqual(handicap.yardstickFor(opti, 'ch'), 165.5);
  regatta.setClassYardstick(opti.id, 'ch', '');
  assert.strictEqual(handicap.yardstickFor(opti, 'ch'), null);
  assert.throws(() => regatta.setClassYardstick(opti.id, 'dsv', 999), /30-400/);
});

// ---------- Auswertung ----------

test('computeResults: ÖSV/600 = gesegelte Zeit x 600 / Zahl, gleiche Rangfolge wie DSV/100; Klasse ohne Zahl ohne Zeit + Warnung', () => {
  // Gleiche Zahlen in DSV und ÖSV, damit sich nur der Faktor unterscheidet; "Nur DSV" hat keine ÖSV-Zahl
  const A = regatta.addClass('Test A', 100); regatta.setClassYardstick(A.id, 'oesv', 100);
  const B = regatta.addClass('Test B', 90); regatta.setClassYardstick(B.id, 'oesv', 90);
  const C = regatta.addClass('Nur DSV', 110);
  const ta = store.createTracker('Boot A'); const tb = store.createTracker('Boot B'); const tc = store.createTracker('Boot C');
  regatta.registerBoat(ta.id, { sailNo: 'A1', helm: '', classId: A.id });
  regatta.registerBoat(tb.id, { sailNo: 'B1', helm: '', classId: B.id });
  regatta.registerBoat(tc.id, { sailNo: 'C1', helm: '', classId: C.id });
  sail(GUN, 4).forEach((f) => store.recordPosition(ta.id, f));
  sail(GUN, 3.8).forEach((f) => store.recordPosition(tb.id, f));
  sail(GUN, 5).forEach((f) => store.recordPosition(tc.id, f));
  regatta.createCourse({ kind: 'bounce' });
  regatta.setLine({ a: pt(-50, 0), b: pt(50, 0), mark: pt(0, 400) });
  regatta.setCourse([pt(0, 800)], 250, true);

  const plain = regatta.createRace({ name: 'Ohne Feld', laps: 1, lapMode: 'bounce', startTs: GUN });
  delete plain.handicap;                                                  // wie eine bestehende Wettfahrt von frueher
  const dsv = regatta.computeResults(plain, GUN + 3600000);
  const oesvRace = regatta.createRace({ name: 'ÖSV', laps: 1, lapMode: 'bounce', startTs: GUN, handicap: { system: 'oesv' } });
  const oesv = regatta.computeResults(oesvRace, GUN + 3600000);

  assert.strictEqual(dsv.race.handicap.label, 'Yardstick DSV, Faktor 100');
  assert.strictEqual(oesv.race.handicap.label, 'Yardstick Österreich (ÖSV) Tiefwasser, Faktor 600');
  const get = (res, id) => res.entries.find((e) => e.trackerId === id);
  for (const t of [ta, tb]) {
    const d = get(dsv, t.id); const o = get(oesv, t.id);
    assert.strictEqual(o.status, 'FIN');
    assert.ok(Math.abs(o.correctedSec - (o.elapsedSec * 600) / o.yardstick) < 1e-6);
    assert.ok(Math.abs(d.correctedSec - (d.elapsedSec * 100) / d.yardstick) < 1e-6);
    assert.ok(Math.abs(o.correctedSec - 6 * d.correctedSec) < 1e-6);
  }
  // Gleiche Reihenfolge von A und B (absolute Plaetze koennen abweichen: in der DSV-Wertung hat auch das Nur-DSV-Boot einen Rang)
  assert.strictEqual(Math.sign(get(oesv, ta.id).rank - get(oesv, tb.id).rank), Math.sign(get(dsv, ta.id).rank - get(dsv, tb.id).rank), 'gleiche Rangfolge');
  // Nur-DSV-Boot: in der DSV-Wertung normal, in der ÖSV-Wertung ohne Zeit, ohne Rang, mit Warnung; die anderen bleiben 1 und 2
  assert.ok(get(dsv, tc.id).rank != null);
  const oc = get(oesv, tc.id);
  assert.strictEqual(oc.status, 'FIN');
  assert.strictEqual(oc.correctedSec, null);
  assert.strictEqual(oc.rank, null);
  assert.strictEqual(oc.yardstick, null);
  assert.ok(oc.warnings.some((w) => w === 'Klasse Nur DSV hat keine Yardstickzahl für Österreich Tiefwasser - keine berechnete Zeit, bitte Zahl in der Yardstick-Liste ergänzen'), oc.warnings.join(' | '));
  assert.deepStrictEqual([get(oesv, ta.id).rank, get(oesv, tb.id).rank].sort(), [1, 2]);
  assert.ok(!get(dsv, ta.id).warnings.some((w) => /keine Yardstickzahl/.test(w)));

  // CSV nennt das System und markiert die fehlende Zahl
  const csv = regatta.toCsv(oesv);
  assert.ok(csv.includes('"Wertung";"Yardstick Österreich (ÖSV) Tiefwasser, Faktor 600"'));
  assert.ok(csv.includes('"YS (Österreich Tiefwasser)"'));
  assert.ok(csv.includes('"fehlt"'));

  // Wertungssystem nachtraeglich aendern rechnet neu
  regatta.updateRace(oesvRace.id, { handicap: { system: 'custom', factor: 1000 } });
  const custom = regatta.computeResults(oesvRace, GUN + 3600000);
  const ca = get(custom, ta.id);
  assert.ok(Math.abs(ca.correctedSec - (ca.elapsedSec * 1000) / 100) < 1e-6);          // eigener Faktor, Zahlen aus der DSV-Liste
  assert.ok(get(custom, tc.id).correctedSec != null);
});

test('computeLive: ÖSV/600 - Prognose und Rangfolge wie DSV/100, Boot ohne Zahl ohne Prognose und ohne Rang', () => {
  const st = regatta.publicState();
  const [dsvRace, oesvRace] = ['Ohne Feld', 'ÖSV'].map((n) => regatta.getRace(st.races.find((r) => r.name === n).id));
  regatta.updateRace(oesvRace.id, { handicap: { system: 'oesv' } });
  const at = GUN + 200000;                                                // mitten im Rennen: alle unterwegs zur Boje
  const ld = regatta.computeLive(dsvRace, at);
  const lo = regatta.computeLive(oesvRace, at);
  assert.strictEqual(lo.race.handicap.factor, 600);
  const byId = (l) => Object.fromEntries(l.entries.map((e) => [e.trackerId, e]));
  const d = byId(ld); const o = byId(lo);
  const ranked = lo.entries.filter((e) => e.rank != null);
  assert.ok(ranked.length >= 2, 'mindestens zwei Boote mit Prognose');
  for (const e of ranked) {
    assert.ok(Math.abs(e.projectedCorrectedSec - 6 * d[e.trackerId].projectedCorrectedSec) < 1e-6);
  }
  // Rangfolge der Boote mit Zahl in beiden Listen identisch
  const order = (l, ids) => l.entries.filter((e) => ids.has(e.trackerId) && e.rank != null).map((e) => e.trackerId).join(',');
  const both = new Set(ranked.map((e) => e.trackerId));
  assert.strictEqual(order(lo, both), order(ld, both));
  const noNum = lo.entries.find((e) => e.className === 'Nur DSV');
  assert.strictEqual(noNum.noYardstick, true);
  assert.strictEqual(noNum.projectedCorrectedSec, null);
  assert.strictEqual(noNum.rank, null);
  assert.ok(d[noNum.trackerId].projectedCorrectedSec != null, 'in der DSV-Wertung hat es eine Prognose');
});

test('ÖSV-Revier: Tiefwasser (Standard) oder Neusiedlersee waehlbar; Liste muss zum System passen', () => {
  assert.deepStrictEqual(handicap.normalize({ system: 'oesv' }), { system: 'oesv', factor: 600, list: 'oesv' });
  assert.deepStrictEqual(handicap.normalize({ system: 'oesv', list: 'oesv_ns' }), { system: 'oesv', factor: 600, list: 'oesv_ns' });
  assert.strictEqual(handicap.normalize({ system: 'oesv', list: 'dsv' }).list, 'oesv');           // DSV-Liste ist kein ÖSV-Revier
  assert.strictEqual(handicap.normalize({ system: 'ch', list: 'oesv' }).list, 'ch');
  assert.strictEqual(handicap.normalize({ system: 'custom', factor: 600, list: 'oesv_ns' }).list, 'oesv_ns');
  assert.strictEqual(handicap.label({ system: 'oesv', list: 'oesv_ns' }), 'Yardstick Österreich (ÖSV) Neusiedlersee, Faktor 600');
  assert.ok(/nicht gegen die Quelle geprüft/.test(handicap.describe({ system: 'oesv' }).note));
  assert.ok(/vorläufig/.test(handicap.describe({ system: 'ch' }).note));

  // Wettfahrt mit Revier Neusiedlersee nimmt die Zahl aus dieser Liste, nicht aus Tiefwasser
  const A = regatta.publicState().classes.find((c) => c.name === 'Test A');
  regatta.setClassYardstick(A.id, 'oesv_ns', 650);
  const st = regatta.publicState();
  const race = regatta.getRace(st.races.find((r) => r.name === 'ÖSV').id);
  regatta.updateRace(race.id, { handicap: { system: 'oesv', list: 'oesv_ns' } });
  const res = regatta.computeResults(race, GUN + 3600000);
  assert.strictEqual(res.race.handicap.label, 'Yardstick Österreich (ÖSV) Neusiedlersee, Faktor 600');
  const ea = res.entries.find((e) => e.className === 'Test A');
  assert.strictEqual(ea.yardstick, 650);
  assert.ok(Math.abs(ea.correctedSec - (ea.elapsedSec * 600) / 650) < 1e-6);
  const eb = res.entries.find((e) => e.className === 'Test B');                               // hat nur eine Tiefwasser-Zahl
  assert.strictEqual(eb.correctedSec, null);
  assert.ok(eb.warnings.some((w) => /keine Yardstickzahl für Österreich Neusiedlersee/.test(w)));
});

test('Import der Listen in docs/yardstick: jede Zeile kommt mit genau ihrer Zahl an (auch Namen mit Komma)', () => {
  const dir = path.join(__dirname, '..', 'docs', 'yardstick');
  const files = [
    ['yardstick-dsv-2026-komplett.txt', 'dsv'],
    ['yardstick-ch-2026.txt', 'ch'],
    ['yardstick-oesv-tiefwasser-2025.txt', 'oesv'],
    ['yardstick-oesv-neusiedlersee-2025.txt', 'oesv_ns']
  ];
  for (const [file, list] of files) {
    const lines = fs.readFileSync(path.join(dir, file), 'utf8').split(/\r?\n/).filter((l) => l.includes(';'));
    const r = regatta.importClasses(lines.join('\n'), false, list);
    assert.deepStrictEqual(r.skipped, [], `${file}: uebersprungen`);
    assert.strictEqual(r.added, lines.length, file);
    const byName = new Map(regatta.publicState().classes.map((c) => [c.name.toLowerCase(), c]));
    for (const l of lines) {
      const i = l.lastIndexOf(';');
      const c = byName.get(l.slice(0, i).trim().toLowerCase());
      assert.ok(c, `${file}: Klasse fehlt: ${l}`);
      assert.strictEqual(handicap.yardstickFor(c, list), Number(l.slice(i + 1)), `${file}: ${l}`);
    }
  }
});

test('createRace/updateRace: ungueltiges Wertungssystem wird abgelehnt', () => {
  assert.throws(() => regatta.createRace({ name: 'X', handicap: { system: 'custom', factor: 0 } }), (e) => e.status === 400);
  const r = regatta.createRace({ name: 'Y' });
  assert.deepStrictEqual(r.handicap, { system: 'dsv', factor: 100, list: 'dsv' });
  assert.throws(() => regatta.updateRace(r.id, { handicap: { system: 'nope' } }), (e) => e.status === 400);
});
