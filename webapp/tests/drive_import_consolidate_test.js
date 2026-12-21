// @ts-nocheck
'use strict';
// D195 (21.12.2026): Health Sync consolidation across overlapping exports. Synthetic fixtures that reproduce the patterns of the real
// Drive files (GDPR Art. 9: no real health rows in the repo). Each case failed on the per-file parsers before D195.
const assert = require('assert');
const D = require('../server/drive_import_core.js');
const ScreensCore = require('../server/screens_core.js');
const ShotCore = require('../server/shot_core.js');
const { weekOf } = require('../rules/volumeWeek.js');

let failed = 0;
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); } }
const F = (folder, fileName, text, id) => ({ folder: 'Health Sync ' + folder, fileId: id, fileName: fileName, text: text });

const STEPS_MONTH = 'Datum,Zeit,Schritte,Datenquelle\n'
  + '2026.12.14 08:00:00,08:00:00,100,nl.appyhapps.healthsync\n2026.12.14 08:01:00,08:01:00,50,nl.appyhapps.healthsync\n'
  + '2026.12.14 08:01:00,08:01:00,40,com.android.healthconnect.phone\n'; // same minute, second source
const STEPS_WEEK = 'Datum,Zeit,Schritte\n2026.12.14 08:00:00,08:00:00,100\n2026.12.14 08:01:00,08:01:00,50\n2026.12.14 09:00:00,09:00:00,10\n';

test('Schritte: monthly (with Datenquelle) + weekly export of the same day count once; same minute from two sources = max', () => {
  const c = D.collect([F('Schritte', 'Schritte 2026 11 20-2026 12 20 Health Connect.csv', STEPS_MONTH, 'm'), F('Schritte', 'Schritte 51-2026 Health Connect.csv', STEPS_WEEK, 'w')]);
  assert.strictEqual(c.days['2026-12-14'].steps, 160); // 100 + max(50,40) + 10; per-file sums gave 350
});
test('Schritte: a re-synced partial minute (50 -> 82) takes the larger value, not the sum', () => {
  const a = 'Datum,Zeit,Schritte\n2026.12.21 07:32:00,07:32:00,50\n', b = 'Datum,Zeit,Schritte\n2026.12.21 07:32:00,07:32:00,82\n';
  assert.strictEqual(D.parseCategory('schritte', [{ fileId: 'a', text: a }, { fileId: 'b', text: b }]).days['2026-12-21'].steps, 82);
});

const NUT_H = 'Datum,Zeit,Mahlzeit,Name,Beschreibung,kcal,Kohlenhydrate (Gramm),Cholesterin (mg),Fett (Gramm),Ballaststoffe (Gramm),Zucker (Gramm),Protein (g)\n';
const row = (ts, meal, name, kcal, c, f, p) => ts + ',' + ts.slice(11) + ',' + meal + ',' + name + ',,' + kcal + ',' + c + ',0.0,' + f + ',0.0,0.0,' + p + '\n';
const DAY1 = row('2026.12.14 08:18:00', 1, 'Hummus', 53.1, 6, 2.6, 1.5) + row('2026.12.14 08:19:00', 1, 'Oats', 256.7, 18.9, 6.5, 29.7)
  + row('2026.12.14 18:53:00', 3, 'Rinderbäckchen', 447, 30, 20, 35) + row('2026.12.14 19:15:00', 3, 'Rinderbäckchen', 447, 30, 20, 35) // re-sync, new minute
  + row('2026.12.14 23:19:38', 1, 'Hummus', 53.1, 6, 2.6, 1.5) + row('2026.12.14 23:19:38', 1, 'Oats', 256.7, 18.9, 6.5, 29.7)
  + row('2026.12.14 23:19:38', 3, 'Rinderbäckchen', 447, 30, 20, 35); // day snapshot
const DAY2 = row('2026.12.15 07:00:00', 1, 'Oats', 256.7, 18.9, 6.5, 29.7) + row('2026.12.15 12:00:00', 2, 'Salat', 300, 20, 10, 25); // the same food as yesterday

test('Ernährung: singles + re-syncs + day snapshot -> each food once (snapshot is the base)', () => {
  const d = D.parseCategory('ernaehrung', [{ fileId: 'e', text: NUT_H + DAY1 + DAY2 }]).days;
  assert.strictEqual(d['2026-12-14'].kcal, 757); // 53.1 + 256.7 + 447; old: re-sync summed / snapshot summed
});
test('Ernährung: a food eaten again on another day is counted on that day (old global dedupe dropped it)', () => {
  const d = D.parseCategory('ernaehrung', [{ fileId: 'e', text: NUT_H + DAY1 + DAY2 }]).days;
  assert.deepStrictEqual(d['2026-12-15'], { kcal: 557, protein: 55, carbs: 39, fat: 17 }); // 256.7 + 300
});
test('Ernährung: an early-stamped snapshot (03:39) is still the whole day; singles stamped later are re-syncs, not additions; overlapping files count once', () => {
  const early = row('2026.11.28 03:39:54', 1, 'Oats', 256.7, 18.9, 6.5, 29.7) + row('2026.11.28 03:39:54', 2, 'Salat', 300, 20, 10, 25) + row('2026.11.28 03:39:54', 3, 'Pasta', 700, 90, 20, 30);
  const singles = row('2026.11.28 07:39:00', 1, 'Oats', 256.7, 18.9, 6.5, 29.7) + row('2026.11.28 12:26:00', 2, 'Oats', 256.7, 18.9, 6.5, 29.7) + row('2026.11.28 12:30:00', 2, 'Salat', 300, 20, 10, 25);
  const text = NUT_H + early + singles;
  const d = D.parseCategory('ernaehrung', [{ fileId: 'a', text: text }, { fileId: 'b', text: text }]).days;
  assert.strictEqual(d['2026-11-28'].kcal, 1257); // snapshot only; the previous rule added the re-synced Oats (Mahlzeit 2) on top
});
test('Ernährung: a food twice INSIDE one snapshot stays twice (multiplicity kept, also across overlapping files)', () => {
  const snap = row('2026.12.16 21:00:00', 2, 'Cappuccino', 100, 8, 5, 6) + row('2026.12.16 21:00:00', 2, 'Cappuccino', 100, 8, 5, 6) + row('2026.12.16 21:00:00', 1, 'Oats', 256.7, 18.9, 6.5, 29.7);
  const d = D.parseCategory('ernaehrung', [{ fileId: 'a', text: NUT_H + snap }, { fileId: 'b', text: NUT_H + snap }]).days;
  assert.strictEqual(d['2026-12-16'].kcal, 457);
});

const SLEEP = 'Datum,Zeit,Durée en secondes,Schlafstadium\n'
  + '2026.12.13 23:30:00,23:30:00,1800,light\n2026.12.14 00:00:00,00:00:00,3600,deep\n2026.12.14 01:00:00,01:00:00,600,awake\n2026.12.14 01:10:00,01:10:00,1800,rem\n'
  + '2026.12.14 23:00:00,23:00:00,3600,light\n2026.12.15 00:00:00,00:00:00,1800,deep\n';
test('Schlaf: one night across midnight lands on the wake-up day; the next night does not leak into it; awake excluded', () => {
  const d = D.parseCategory('schlaf', [{ fileId: 's', text: SLEEP }, { fileId: 's2', text: SLEEP }]).days; // overlapping copy
  assert.deepStrictEqual(d['2026-12-14'], { sleep: 120, sleepQuality: 75 }); // light 30 + deep 60 + rem 30; (60+30)/120
  assert.deepStrictEqual(d['2026-12-15'], { sleep: 90, sleepQuality: 33 }); // 23:00 on 14.12. belongs to the night ending 15.12.
  assert.strictEqual(d['2026-12-13'], undefined);
});

test('Gewicht: weekly + monthly export of the same mornings -> one value per day (latest Zeit)', () => {
  const g = 'Datum,Zeit,Gewicht,Körperfettanteil,Muskelmasse\n2026.12.18 06:04:05,06:04:05,"68.7","7.3","0.0"\n2026.12.18 07:10:00,07:10:00,"68.9","7.4","0.0"\n';
  const d = D.parseCategory('gewicht', [{ fileId: 'w', text: g }, { fileId: 'm', text: g }]).days;
  assert.deepStrictEqual(d, { '2026-12-18': { weight: 68.9, bodyFat: 7.4 } });
});

test('Transfer: consolidated week -> prepareDays -> buildOps; a soft hint holds back only its day (D197 split), the clean day is accepted', () => {
  const c = D.collect([F('Schritte', 'Schritte 51-2026 Health Connect.csv', STEPS_WEEK, 'w'), F('Ernährung', 'Ernährung x Health Connect.csv', NUT_H + DAY1 + DAY2, 'e'), F('Schlaf', 'Schlaf 51-2026 Huawei Health.csv', SLEEP, 's')]);
  const ranges = {};
  ScreensCore.DAY_KEYS.forEach((k) => { const rk = ScreensCore.DAY_RANGE_KEY[k]; if (rk && ShotCore.RANGE[rk]) ranges[k] = ShotCore.RANGE[rk]; });
  const prep = D.prepareDays(c.days, '2026-12-15', ranges);
  assert.strictEqual(prep.days['2026-12-15'].kcal, undefined, 'today\'s nutrition is incomplete and dropped');
  assert.strictEqual(prep.days['2026-12-15'].sleep, 90, 'last night\'s sleep stays (readiness prefill)');
  const ops = D.buildOps(prep.days, c.fileIdsByIso, weekOf, '2026-12-15');
  assert.strictEqual(ops.length, 1);
  const ctx = { prev: null, weekOf, todayIso: '2026-12-15' };
  assert.strictEqual(ScreensCore.validateBodyWeek(ops[0].payload, ctx).err.confirmable, true); // synthetic 757 kcal on 14.12. is a soft hint
  const verdict = D.splitWeekOp(ops[0]).map((o) => [Object.keys(o.payload.days)[0], ScreensCore.validateBodyWeek(o.payload, ctx).ok]);
  assert.deepStrictEqual(verdict, [['2026-12-14', false], ['2026-12-15', true]]);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all drive_import_consolidate tests passed');
