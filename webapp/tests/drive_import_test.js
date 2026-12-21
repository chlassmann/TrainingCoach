// @ts-check
'use strict';
/**
 * D177 Drive-CSV import (Health Sync exports -> flat per-day BodyMetrics columns via body_week ops). Tests for the pure
 * DriveImportCore (parse, category mapping, week grouping, opId content hash) and the source enum extension in
 * ScreensCore.validateBodyWeek. Usage: node tests/drive_import_test.js
 */
const assert = require('assert');
const DriveImportCore = require('../server/drive_import_core.js');
const ScreensCore = require('../server/screens_core.js');
const { weekOf } = require('../rules/volumeWeek.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const ID = (/** @type {string} */ s) => s + '-'.repeat(Math.max(0, 33 - s.length)); // validFileId needs Drive-id length

// real samples from the Drive folder (Health Sync / Health Connect exports)
const GEWICHT_CSV = 'Datum,Zeit,Gewicht,Körperfettanteil,Körperfettmasse,Fettfreier Prozentsatz,Fettfreie Masse,Skelettmuskelanteil,Skelettmuskelmasse,Muskelmasse-Prozentsatz,Muskelmasse,Knochenmasse,Gesamtkörperwasser,Grundumsatz\n2026.12.10 05:54:50,05:54:50,"69.65","7.8","0.0","0.0","0.0","0.0","0.0","0.0","0.0","3.38","46.47","1792"\n';
const ERNAEHRUNG_CSV = 'Datum,Zeit,Mahlzeit,Name,Beschreibung,kcal,Kohlenhydrate (Gramm),Cholesterin (mg),Fett (Gramm),Ballaststoffe (Gramm),Zucker (Gramm),Protein (g),Vitamin A (mcg),Vitamin C (mg),Vitamin D (mcg)\n'
  + '2026.12.09 07:03:00,07:03:00,1,Schokolade 70%,null,63.8,4.95,0.0,4.51,0.253,3.52,0.781,0.0,0.0,0.0\n'
  + '2026.12.09 12:07:00,12:07:00,2,Mittagessen ,null,323.72,32.88718,0.0,7.0625,23.4656,11.4065,31.00833,0.0,0.0,0.0\n'
  + '2026.12.09 20:35:09,20:35:09,2,Mittagessen ,null,323.72,32.88718,0.0,7.0625,23.4656,11.4065,31.00833,0.0,0.0,0.0\n'; // duplicated re-sync row
const SCHLAF_CSV = 'Datum,Zeit,Durée en secondes,Schlafstadium\n'
  + '2026.12.08 23:07:00,23:07:00,420,awake\n2026.12.08 23:14:00,23:14:00,600,light\n2026.12.08 23:24:00,23:24:00,1680,deep\n2026.12.08 23:52:00,23:52:00,720,rem\n';
const SCHRITTE_HC = 'Datum,Zeit,Schritte\n2026.12.10 06:15:00,06:15:00,124\n2026.12.10 06:16:00,06:16:00,118\n';


test('parseCsv: quotes, embedded commas, CRLF, BOM', () => {
  assert.deepStrictEqual(DriveImportCore.parseCsv('a,b\r\n"1,5",x\n'), [['a', 'b'], ['1,5', 'x']]);
  assert.deepStrictEqual(DriveImportCore.parseCsv('﻿a\n"say ""hi"""\n'), [['a'], ['say "hi"']]);
});

test('dateIso/num: Health Sync formats', () => {
  assert.strictEqual(DriveImportCore.dateIso('2026.12.10 05:54:50'), '2026-12-10');
  assert.strictEqual(DriveImportCore.dateIso('2026.12.10 00.00'), '2026-12-10');
  assert.strictEqual(DriveImportCore.dateIso('kein datum'), '');
  assert.strictEqual(DriveImportCore.num('"69.65"'.replace(/"/g, '')), 69.65);
  assert.strictEqual(DriveImportCore.num('293.2799987792969'), 293.2799987792969);
  assert.strictEqual(DriveImportCore.num('7,8'), 7.8);
  assert.strictEqual(DriveImportCore.num('null'), null);
  assert.strictEqual(DriveImportCore.num(''), null);
});

test('categoryOfFolder: importable categories mapped, Puls/SpO2/verbrannte Energie skipped', () => {
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Gewicht'), 'gewicht');
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Ernährung'), 'ernaehrung');
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Schlaf'), 'schlaf');
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Schritte'), 'schritte');
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Puls'), null);
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Sauerstoffsättigung'), null);
  assert.strictEqual(DriveImportCore.categoryOfFolder('Health Sync Verbrannte Energie'), null);
});

test('Gewicht CSV -> weight + bodyFat per day (bodyFat 0.0 = no reading, skipped)', () => {
  const r = DriveImportCore.parseCategory('gewicht', [{ fileId: ID('g1'), text: GEWICHT_CSV + '2026.12.11 06:00:00,06:00:00,"69.9","0.0","0.0","0.0","0.0","0.0","0.0","0.0","0.0","3.4","46.5","1795"\n' }]);
  assert.deepStrictEqual(r.days, { '2026-12-10': { weight: 69.65, bodyFat: 7.8 }, '2026-12-11': { weight: 69.9 } });
  assert.deepStrictEqual(r.fileIds, [ID('g1')]);
});

test('Ernährung CSV: re-synced rows (same meal, new Zeit) are dropped, macros summed per day', () => {
  const r = DriveImportCore.parseCategory('ernaehrung', [{ fileId: ID('e1'), text: ERNAEHRUNG_CSV }]);
  assert.deepStrictEqual(r.days['2026-12-09'], { kcal: 388, protein: 32, carbs: 38, fat: 12 }); // 63.8+323.72=387.52 -> 388; 0.781+31.00833 -> 32; 4.95+32.88718 -> 38; 4.51+7.0625 -> 12
});

test('Schlaf CSV -> asleep minutes + quality (deep+REM share of asleep) on the WAKE-UP day; single stages have no columns', () => {
  const r = DriveImportCore.parseCategory('schlaf', [{ fileId: ID('s1'), text: SCHLAF_CSV }]);
  assert.deepStrictEqual(r.days, { '2026-12-09': { sleep: 50, sleepQuality: 80 } }); // D195: night from 23:07 -> wake-up day 09.12.; 3000 s asleep (awake 420 s excluded); (28+12)/(28+12+10) = 80
});

test('collect: Schritte summed (Health Connect copy preferred), Schlaf imported (sleep+sleepQuality), Puls skipped', () => {
  const col = DriveImportCore.collect([
    { folder: 'Health Sync Schritte', fileId: ID('shc'), fileName: 'Schritte 2026.12.10 Health Connect.csv', text: SCHRITTE_HC },
    { folder: 'Health Sync Schritte', fileId: ID('shw'), fileName: 'Schritte 2026.12.10 Huawei Health.csv', text: SCHRITTE_HC },
    { folder: 'Health Sync Schlaf', fileId: ID('sl'), fileName: 'Schlaf 2026.12.10.csv', text: SCHLAF_CSV },
    { folder: 'Health Sync Puls', fileId: ID('p1'), fileName: 'Puls 2026.12.10 Health Connect.csv', text: 'Datum,Zeit,Puls,Datenquelle\n2026.12.10 02:29:00,02:29:00,53,x\n' },
  ]);
  assert.deepStrictEqual(col.days, { '2026-12-10': { steps: 242 }, '2026-12-09': { sleep: 50, sleepQuality: 80 } }); // D195: wake-up day, asleep minutes
  assert.deepStrictEqual(col.skippedFolders, ['Health Sync Puls']);
  assert.deepStrictEqual(col.fileIdsByIso['2026-12-10'], [ID('shc')]);
  assert.deepStrictEqual(col.fileIdsByIso['2026-12-09'], [ID('sl')]);
});

test('buildOps: days grouped into Friday weeks, future days dropped, opId is a stable content hash, source=healthsync', () => {
  const days = { '2026-12-04': { kcal: 2400 }, '2026-12-10': { weight: 69.7, kcal: 2500 }, '2026-12-20': { kcal: 1 } }; // 2026-12-20 is in the future vs today
  const fileIds = { '2026-12-04': [ID('a')], '2026-12-10': [ID('b')], '2026-12-20': [ID('c')] };
  const ops = DriveImportCore.buildOps(days, fileIds, weekOf, '2026-12-15');
  assert.strictEqual(ops.length, 1); // 04.12. and 10.12. both in the week of Fr 2026-12-04; 2026-12-20 is future -> dropped
  assert.strictEqual(ops[0].type, 'body_week');
  assert.strictEqual(ops[0].payload.weekStart, '2026-12-04');
  assert.deepStrictEqual(Object.keys(ops[0].payload.days).sort(), ['2026-12-04', '2026-12-10']);
  assert.strictEqual(ops[0].payload.source, 'healthsync');
  assert.strictEqual(ops[0].payload.note, 'Health Sync CSV-Import aus Google Drive');
  assert.strictEqual(ops[0].payload.sourceFileId, 'drive:' + ID('a') + ',' + ID('b')); // ids sorted by iso day
  assert.ok(/^OP_drivehs-2026-12-04-[0-9a-f]{8}$/.test(ops[0].opId), ops[0].opId);
  const ops2 = DriveImportCore.buildOps(days, fileIds, weekOf, '2026-12-15');
  assert.strictEqual(ops2[0].opId, ops[0].opId); // unchanged input -> same opId -> OpsDedup duplicate on re-run
  const ops3 = DriveImportCore.buildOps({ '2026-12-10': { kcal: 999 } }, { '2026-12-10': [ID('a')] }, weekOf, '2026-12-15');
  assert.notStrictEqual(ops3[0].opId, ops[0].opId); // changed CSV -> new op -> D121 merge
});

test('buildOps: at most 5 Drive ids per op (ShotCore.MAX_SOURCE_IDS)', () => {
  /** @type {Record<string, string[]>} */ const ids = {}; const days = { '2026-12-10': { kcal: 1 } };
  for (let i = 0; i < 8; i++) ids['2026-12-10'] = (ids['2026-12-10'] || []).concat(ID('f' + i));
  const ops = DriveImportCore.buildOps(days, ids, weekOf, '2026-12-15');
  assert.strictEqual(ops[0].payload.sourceFileId.split(',').length, 5);
});

test('ScreensCore.validateBodyWeek accepts source=healthsync and cleans the drive: Source_File_ID', () => {
  const ok = ScreensCore.validateBodyWeek({ weekStart: '2026-12-04', days: { '2026-12-10': { kcal: 2500 } }, source: 'healthsync', sourceFileId: 'drive:' + ID('a') + ',' + ID('b') }, { weekOf, todayIso: '2026-12-15' });
  assert.strictEqual(ok.ok, true, JSON.stringify(ok.ok ? null : ok.err));
  assert.strictEqual(ok.p.source, 'healthsync');
  assert.strictEqual(ok.p.sourceFileId, 'drive:' + ID('a') + ',' + ID('b'));
  const evil = ScreensCore.validateBodyWeek({ weekStart: '2026-12-04', days: { '2026-12-10': { kcal: 2000 } }, source: 'healthsync', sourceFileId: 'drive:abc;DROP' }, { weekOf, todayIso: '2026-12-15' });
  assert.strictEqual(evil.ok, true);
  assert.strictEqual(evil.p.sourceFileId, ''); // not a valid drive: id list -> dropped, never free text
  const bad = ScreensCore.validateBodyWeek({ weekStart: '2026-12-04', days: { '2026-12-10': { kcal: 2000 } }, source: 'evil' }, { weekOf, todayIso: '2026-12-15' });
  assert.strictEqual(bad.ok, false);
});


test('dateIso: dash format (newer Health Connect exports) is accepted too, garbage still rejected', () => {
  assert.strictEqual(DriveImportCore.dateIso('2026-12-10 05:54:50'), '2026-12-10');
  assert.strictEqual(DriveImportCore.dateIso('2026.12.10 05:54:50'), '2026-12-10');
  assert.strictEqual(DriveImportCore.dateIso('10.12.2026'), '');
  assert.strictEqual(DriveImportCore.dateIso(''), '');
});

test('Gewicht CSV: out-of-order rows -> latest Zeit wins, not last row; Muskelmasse is imported from the same latest row', () => {
  const csv = 'Datum,Zeit,Gewicht,K\u00f6rperfettanteil,Muskelmasse\n'
    + '2026.12.10 07:30:00,07:30:00,"70.1","8.0","33.1"\n'
    + '2026.12.10 05:54:50,05:54:50,"69.65","7.8","32.9"\n' // earlier Zeit, later row in the file
    + '2026.12.11 06:00:00,06:00:00,"69.9","0.0","0.0"\n';
  const r = DriveImportCore.parseCategory('gewicht', [{ fileId: ID('g2'), text: csv }]);
  assert.deepStrictEqual(r.days, { '2026-12-10': { weight: 70.1, bodyFat: 8.0, muscleMass: 33.1 }, '2026-12-11': { weight: 69.9 } });
});

test('Gewicht CSV: Skelettmuskelmasse is the fallback when Muskelmasse is empty or zero', () => {
  const csv = 'Datum,Zeit,Gewicht,Muskelmasse,Skelettmuskelmasse\n2026.12.10 07:30:00,07:30:00,70.1,0,32.4\n';
  const r = DriveImportCore.parseCategory('gewicht', [{ fileId: ID('g3'), text: csv }]);
  assert.deepStrictEqual(r.days, { '2026-12-10': { weight: 70.1, muscleMass: 32.4 } });
});

test('Ern\u00e4hrung CSV: dedupe ignores Datum/Zeit by column NAME (reordered columns still dedupe re-synced rows)', () => {
  const csv = 'kcal,Datum,Protein (g),Zeit,Name\n' // different column order: slice(2) would have broken the dedupe
    + '63.8,2026.12.09 07:03:00,0.781,07:03:00,Schokolade\n'
    + '63.8,2026.12.09 09:99:00,0.781,09:99:00,Schokolade\n'; // re-sync with new Zeit
  const r = DriveImportCore.parseCategory('ernaehrung', [{ fileId: ID('e2'), text: csv }]);
  assert.deepStrictEqual(r.days['2026-12-09'], { kcal: 64, protein: 1 }); // counted once, not twice
});

test('buildOps: onlyIsos restricts the manual sync to the selected days (other days in the CSVs are ignored)', () => {
  const days = { '2026-12-09': { kcal: 2000 }, '2026-12-10': { weight: 69.7 }, '2026-12-11': { kcal: 2400 } }; // all in week Fr 2026-12-04
  const fileIds = { '2026-12-09': [ID('a')], '2026-12-10': [ID('b')], '2026-12-11': [ID('c')] };
  const ops = DriveImportCore.buildOps(days, fileIds, weekOf, '2026-12-15', ['2026-12-10']);
  assert.strictEqual(ops.length, 1);
  assert.deepStrictEqual(ops[0].payload.days, { '2026-12-10': { weight: 69.7 } });
  assert.strictEqual(ops[0].payload.sourceFileId, 'drive:' + ID('b'));
  assert.deepStrictEqual(DriveImportCore.buildOps(days, fileIds, weekOf, '2026-12-15'), DriveImportCore.buildOps(days, fileIds, weekOf, '2026-12-15', undefined));
});

test('ScreensCore.validateBodyDays accepts muscleMass and range-checks muscleMass and kcal', () => {
  const out = ScreensCore.validateBodyWeek({ weekStart: '2026-12-04', days: { '2026-12-10': { muscleMass: 33.1 } }, source: 'healthsync' }, { weekOf, todayIso: '2026-12-15' });
  assert.strictEqual(out.ok, true, JSON.stringify(out.ok ? null : out.err));
  assert.strictEqual(out.p.days['2026-12-10'].muscleMass, 33.1);
  const badMass = ScreensCore.validateBodyWeek({ weekStart: '2026-12-04', days: { '2026-12-10': { muscleMass: 200 } }, source: 'healthsync' }, { weekOf, todayIso: '2026-12-15' });
  assert.strictEqual(badMass.ok, false);
  assert.ok(/Muskelmasse/.test(badMass.err.msg), badMass.err.msg);
  const bad = ScreensCore.validateBodyWeek({ weekStart: '2026-12-04', days: { '2026-12-10': { kcal: 100 } }, source: 'healthsync' }, { weekOf, todayIso: '2026-12-15' });
  assert.strictEqual(bad.ok, false);
  assert.ok(/kcal/.test(bad.err.msg), bad.err.msg);
});

test('api_healthSyncDays (vm, stubs): validates the day list, filters to the selection, feeds batchWrite, reports the summary', () => {
  const fs = require('fs'); const path = require('path'); const vm = require('vm');
  /** @type {any[]} */ const batch = [];
  /** @param {string} name @param {string} id @param {string} text */ const mkFile = (name, id, text) => ({ getName: () => name, getId: () => id, getLastUpdated: () => new Date(), getBlob: () => ({ getDataAsString: () => text }) });
  /** @param {any[]} items */ const mkIter = (items) => { let i = 0; return { hasNext: () => i < items.length, next: () => items[i++] }; };
  /** @param {string} name @param {any[]} files @param {any[]} subs */ const mkFolder = (name, files, subs) => ({ getName: () => name, getFiles: () => mkIter(files), getFolders: () => mkIter(subs) });
  const folder = mkFolder('Health Sync', [], [
    mkFolder('Health Sync Gewicht', [mkFile('Gewicht 2026.12.10.csv', ID('g1'), GEWICHT_CSV)], []),
    mkFolder('Health Sync Schritte', [mkFile('Schritte 2026.12.10 Health Connect.csv', ID('s1'), SCHRITTE_HC)], []),
  ]);
  const ctx = vm.createContext({
    DriveImportCore, HealthSyncCore: require('../server/health_sync_core.js'), Rules: { weekOf }, ScreensCore, ShotCore: require('../server/shot_core.js'), // D194/H6: ApiDriveImport_prepare_ reads the shared range table
    Api_ss_: () => ({}), ApiHealthSync_rows_: () => [],
    DriveApp: { getFolderById: () => folder },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'HEALTHSYNC_DRIVE_FOLDER_ID' ? 'FOLDER1' : null), setProperty: () => undefined, deleteProperty: () => undefined }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => undefined }) },
    ApiJobs_todayIso_: () => '2026-12-15',
    Api_batchWriteImpl_: (/** @type {any[]} */ ops) => { batch.push(...ops); return { data: { results: ops.map((/** @type {any} */ o) => ({ opId: o.opId, status: 'ok' })) } }; },
    Api_log_: () => {},
    Api_guardCall_: (/** @type {Function} */ fn) => { const r = fn(); return r.err ? { ok: false, data: null, err: r.err } : { ok: true, data: r.data, err: null }; },
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_drive_import.gs'), 'utf8'), ctx);
  const run = vm.runInContext('api_healthSyncDays', ctx);
  assert.strictEqual(run('').err.code, 'VALIDATION');
  assert.strictEqual(run('2026-12-10,nix,2026-12-10').ok, true, 'invalid entries dropped, dupes deduped');
  assert.strictEqual(run(['2026-12-10', '2026-12-11']).data.requested, 2);
  assert.strictEqual(run(['2026-12-10', '2026-12-11']).data.found, 1, 'only 2026-12-10 has CSV data');
  assert.strictEqual(run(['2026-12-10']).data.ops, 1);
  assert.strictEqual(batch.length >= 1, true);
  assert.strictEqual(batch[0].type, 'body_week');
  assert.deepStrictEqual(batch[0].payload.days, { '2026-12-10': { weight: 69.65, bodyFat: 7.8, steps: 242 } });
  assert.strictEqual(run(['2027-01-01']).err.code, 'VALIDATION', 'future day rejected');
});


test('editor entries (P22): backfill + installTrigger are parameterless WITHOUT trailing underscore (Apps Script dropdown rule); trigger handler keeps ApiDriveImport_run_', () => {
  const fs = require('fs'); const path = require('path');
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_drive_import.gs'), 'utf8');
  assert.ok(/^function ApiDriveImport_backfill\(\)/m.test(src), 'backfill editor entry: no underscore, no params');
  assert.ok(/^function ApiDriveImport_installTrigger\(\)/m.test(src), 'installTrigger editor entry: no underscore, no params');
  assert.ok(!/function ApiDriveImport_(backfill|installTrigger)_\(/.test(src), 'no underscore editor entries left');
  assert.ok(src.includes("API_DRIVE_IMPORT_FN = 'ApiDriveImport_run_'"), 'trigger handler name unchanged (triggers may call underscore functions)');
});


/**
 * Loads Api_drive_import.gs into a fresh vm context. The file declares its own API_DRIVE_IMPORT_* vars, so constants must be applied
 * AFTER the script ran: a value put into the context beforehand is simply assigned over by the `var` declaration.
 * @param {Record<string, any>} consts @param {Record<string, any>} stubs @returns {{ctx:any, write:any}}
 */
function loadDriveImport(consts, stubs) {
  const fs = require('fs'); const path = require('path'); const vm = require('vm');
  const ctx = vm.createContext(Object.assign({}, stubs));
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api_drive_import.gs'), 'utf8'), ctx);
  Object.keys(consts).forEach((k) => { ctx[k] = consts[k]; });
  return { ctx: ctx, write: vm.runInContext('ApiDriveImport_writeOpsChunked_', ctx) };
}

test('writeOpsChunked (vm): ops go out in small chunks per batchWrite; a throwing chunk is reported as error and never aborts the rest', () => {
  /** @type {any[]} */ const calls = [];
  const write = loadDriveImport({ API_DRIVE_IMPORT_OPS_PER_BATCH: 2, API_DRIVE_IMPORT_BUDGET_MS: 180000 }, {
    Api_batchWriteImpl_: (/** @type {any[]} */ ops) => { calls.push(ops.length); if (calls.length === 2) throw new Error('simulierter Timeout'); return { data: { results: ops.map((/** @type {any} */ o) => ({ opId: o.opId, status: 'ok' })) } }; },
    Api_log_: () => {},
  }).write;
  const ops = []; for (let i = 0; i < 6; i++) ops.push({ opId: 'drivehs-w' + i, type: 'body_week', payload: {} });
  const results = write(ops, 'test', Date.now(), 180000);
  assert.deepStrictEqual(calls, [2, 2, 2], 'chunked into 2/2/2');
  assert.strictEqual(results.length, 6, 'every op gets a result');
  assert.strictEqual(results.filter((/** @type {any} */ r) => r.status === 'ok').length, 4, 'chunks 1+3 ok');
  assert.strictEqual(results.filter((/** @type {any} */ r) => r.status === 'error').length, 2, 'thrown chunk reported as error');
});

test('writeOpsChunked (vm): preserves operation errors in results and warning logs', () => {
  const vm = require('vm');
  const loaded = loadDriveImport({ API_DRIVE_IMPORT_OPS_PER_BATCH: 2, API_DRIVE_IMPORT_BUDGET_MS: 180000 }, {});
  vm.runInContext(`
    var logRows = [];
    Api_batchWriteImpl_ = function (ops) {
      return { data: { results: ops.map(function (o) {
        return { opId: o.opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Schema mismatch' } };
      }) } };
    };
    Api_log_ = function (level, fn, message, ctx) { logRows.push({ level: level, fn: fn, message: message, ctx: ctx }); };
  `, loaded.ctx);
  const results = loaded.write([{ opId: 'o1' }, { opId: 'o2' }], 'test', Date.now(), 180000);
  assert.strictEqual(results.length, 2);
  assert.strictEqual(results[0].status, 'rejected');
  assert.ok(results[0].err.includes('VALIDATION'));
  assert.ok(results[0].err.includes('Schema mismatch'));
  assert.strictEqual(loaded.ctx.logRows.length, 1);
  assert.strictEqual(loaded.ctx.logRows[0].message, 'chunk had failed ops');
  assert.strictEqual(loaded.ctx.logRows[0].ctx.failed.length, 2);
  assert.ok(loaded.ctx.logRows[0].ctx.failed[0].err.includes('Schema mismatch'));
});

test('writeOpsChunked (vm): respects time budget and marks remaining ops as deferred', () => {
  /** @type {any[]} */ const calls = [];
  const write = loadDriveImport({ API_DRIVE_IMPORT_OPS_PER_BATCH: 1, API_DRIVE_IMPORT_BUDGET_MS: 1000 }, {
    Api_batchWriteImpl_: (/** @type {any[]} */ ops) => { calls.push(ops.length); return { data: { results: ops.map((/** @type {any} */ o) => ({ opId: o.opId, status: 'ok' })) } }; },
    Api_log_: () => {},
  }).write;
  const ops = [{ opId: 'o1', type: 'body_week', payload: {} }, { opId: 'o2', type: 'body_week', payload: {} }];
  const results = write(ops, 'test', Date.now() - 5000, 1000);
  assert.deepStrictEqual(calls, [1]);
  assert.strictEqual(results[0].status, 'ok');
  assert.strictEqual(results[1].status, 'deferred');
});

if (failed) { console.error(failed + ' drive_import tests FAILED'); process.exit(1); }
console.log('all drive_import tests passed');
