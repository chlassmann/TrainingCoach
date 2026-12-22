'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const DriveImportCore = require('../server/drive_import_core.js');
const HealthSyncCore = require('../server/health_sync_core.js');
const ScreensCore = require('../server/screens_core.js');
const ShotCore = require('../server/shot_core.js');
const ApiCore = require('../server/api_core.js');
const { weekOf } = require('../rules/volumeWeek.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}
const read = (/** @type {string} */ file) => fs.readFileSync(path.join(__dirname, '../server', file), 'utf8');

test('writeWithSplit parks every held day with full values and marks its result as held', () => {
  /** @type {any[]} */
  const logs = [];
  const batch = (/** @type {any[]} */ ops) => ({ data: { results: ops.map((op) => {
    const verdict = ScreensCore.validateBodyWeek(op.payload, { prev: null, weekOf, todayIso: '2026-12-21' });
    return verdict.ok ? { opId: op.opId, status: 'acked' } : { opId: op.opId, status: 'rejected', err: { code: verdict.err.code, msg: verdict.err.msg, confirmable: verdict.err.confirmable === true ? true : undefined } };
  }) } });
  const ctx = vm.createContext({ DriveImportCore, HealthSyncCore, ScreensCore, ShotCore, ApiCore, Rules: { weekOf }, Api_batchWriteImpl_: batch,
    Api_log_: (/** @type {string} */ level, /** @type {string} */ fn, /** @type {string} */ msg, /** @type {any} */ data) => logs.push({ level, fn, msg, data }), Date, JSON, Object, String });
  vm.runInContext(read('Api_drive_import.gs'), ctx);
  const op = DriveImportCore.buildOps({ '2026-11-20': { kcal: 1390, protein: 95 }, '2026-11-21': { kcal: 2400, protein: 150 } }, {}, weekOf, '2026-12-21')[0];
  /** @type {any[]} */
  let heldInput = [];
  const results = vm.runInContext('ApiDriveImport_writeWithSplit_', ctx)([op], 'driveImport', Date.now(), 300000, (/** @type {any[]} */ held) => {
    heldInput = held;
    return HealthSyncCore.planAppends(held, [], '2026-12-21T10:00:00.000Z');
  });
  assert.strictEqual(heldInput.length, 1);
  assert.strictEqual(heldInput[0].day, '2026-11-20');
  assert.strictEqual(JSON.stringify(heldInput[0].values), JSON.stringify({ kcal: 1390, protein: 95 }));
  assert.match(heldInput[0].hint, /Bitte prüfen/);
  assert.strictEqual(results.filter((/** @type {any} */ result) => result.held).length, 1);
  assert.strictEqual(results.filter((/** @type {any} */ result) => result.status === 'acked').length, 1);
  const log = logs.find((entry) => /DataQuality/.test(entry.msg));
  assert.ok(log);
  assert.strictEqual(log.data.parked, 1);
});

test('parkHeld appends canonical DataQuality rows through the guarded writer', () => {
  /** @type {any[]} */
  const writes = [];
  const ctx = vm.createContext({ HealthSyncCore, Api_ss_: () => ({}), ApiJobs_appendRows_: (/** @type {any} */ ss, /** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((/** @type {any} */ row) => writes.push({ ss, tab, row })) });
  vm.runInContext(read('Api_drive_import.gs'), ctx);
  const plan = vm.runInContext('ApiDriveImport_parkHeld_', ctx)([{ day: '2026-12-10', values: { protein: 140, weight: 69.65 }, hint: 'Bitte prüfen' }], [], '2026-12-21T10:00:00.000Z');
  assert.strictEqual(plan.rows.length, 1);
  assert.strictEqual(writes.length, 1);
  assert.strictEqual(writes[0].tab, 'DataQuality');
  assert.strictEqual(writes[0].row.Raw_Value, '{"protein":140,"weight":69.65}');
  assert.strictEqual(writes[0].row.Status, 'open');
});

test('withoutDecided filters identical hashes and keeps changed values', () => {
  const ctx = vm.createContext({ HealthSyncCore, Api_log_: () => {} });
  vm.runInContext(read('Api_drive_import.gs'), ctx);
  const existing = HealthSyncCore.planAppends([{ day: '2026-12-10', values: { weight: 69.65 }, hint: 'hint' }], [], '2026-12-21T10:00:00.000Z').rows;
  const filtered = vm.runInContext('ApiDriveImport_withoutDecided_', ctx)({ '2026-12-10': { weight: 69.65 }, '2026-12-11': { weight: 70 } }, existing, 'test');
  assert.deepStrictEqual(Object.keys(filtered.days), ['2026-12-11']);
  assert.strictEqual(filtered.skipped.length, 1);
  const changed = vm.runInContext('ApiDriveImport_withoutDecided_', ctx)({ '2026-12-10': { weight: 69.66 } }, existing, 'test');
  assert.deepStrictEqual(Object.keys(changed.days), ['2026-12-10']);
});

test('api_healthFlags returns open flags and a distinct-day count', () => {
  const first = HealthSyncCore.planAppends([{ day: '2026-12-10', values: { weight: 69.65 }, hint: 'one' }], [], '2026-12-21T10:00:00.000Z').rows[0];
  const second = HealthSyncCore.planAppends([{ day: '2026-12-10', values: { weight: 69.66 }, hint: 'two' }], [], '2026-12-21T11:00:00.000Z').rows[0];
  const ctx = vm.createContext({ HealthSyncCore, Api_ss_: () => ({ getSheetByName: () => ({}) }), ApiHealthSync_rows_: null,
    ApiJobs_readTable_: () => ({ rows: [first, second, { ...first, DQ_ID: 'DQ-HS-old', Status: 'ignored' }] }),
    ApiJobs_readJobs_: () => [{ Job_ID: 'JOB_hs1', Type: 'health_sync', Status: 'done', Result_Ref: '{"days":3,"held":1}', Error: '', Finished_At: '2026-12-21T12:00:00.000Z' }],
    Api_guardCall_: (/** @type {Function} */ fn) => { const result = fn(); return result.err ? { ok: false, err: result.err } : { ok: true, data: result.data }; } });
  vm.runInContext(read('Api_health_sync.gs'), ctx);
  ctx.ApiHealthSync_rows_ = () => [first, second, { ...first, DQ_ID: 'DQ-HS-old', Status: 'ignored' }];
  const env = vm.runInContext('api_healthFlags', ctx)();
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.count, 1);
  assert.strictEqual(env.data.flags.length, 2);
  assert.strictEqual(env.data.sync.jobId, 'JOB_hs1');
  assert.deepStrictEqual(env.data.sync.result, { days: 3, held: 1 });
});

test('health flag lookup finds decided and open keys beyond the old 2000-row tail', () => {
  const ignored = { ...HealthSyncCore.planAppends([{ day: '2026-12-10', values: { weight: 69.65 }, hint: 'old' }], [], '2026-12-21T10:00:00.000Z').rows[0], Status: 'ignored' };
  const open = { ...HealthSyncCore.planAppends([{ day: '2026-12-09', values: { weight: 70 }, hint: 'open' }], [], '2026-12-21T10:00:00.000Z').rows[0], Status: 'open' };
  const records = [ignored, open];
  const header = Object.keys(ignored);
  const valuesFor = (/** @type {any} */ row) => header.map((key) => row[key]);
  const sheet = {
    getLastRow: () => 2003, getLastColumn: () => header.length,
    getRange: (/** @type {number} */ row, /** @type {number} */ _col, /** @type {number} */ _height, /** @type {number} */ _width) => ({ getValues: () => [row === 1 ? header : valuesFor(records[row - 2])] }),
    createTextFinder: () => {
      const finder = { matchEntireCell: () => finder, findAll: () => records.map((_row, index) => ({ getRow: () => index + 2, getColumn: () => header.indexOf('DQ_ID') + 1 })) };
      return finder;
    }
  };
  let tailReads = 0;
  const ctx = vm.createContext({ HealthSyncCore, ApiJobs_cell_: (/** @type {any} */ value) => String(value == null ? '' : value),
    ApiJobs_readTable_: () => { tailReads++; return { rows: [] }; }, Api_header_: () => header });
  vm.runInContext(read('Api_health_sync.gs'), ctx);
  const rows = vm.runInContext('ApiHealthSync_rows_', ctx)({ getSheetByName: () => sheet });
  const filtered = HealthSyncCore.filterDays({ '2026-12-10': { weight: 69.65 }, '2026-12-11': { weight: 71 } }, rows);
  assert.deepStrictEqual(Object.keys(filtered.days), ['2026-12-11']);
  assert.strictEqual(filtered.skipped.length, 1);
  assert.strictEqual(filtered.skipped[0].status, 'ignored');
  assert.deepStrictEqual(Array.from(HealthSyncCore.openFlags(rows), (/** @type {any} */ flag) => flag.id), [open.DQ_ID]);
  assert.strictEqual(tailReads, 0, 'the lookup must not fall back to a tail window');
});

if (failed) { console.error(failed + ' health_sync_adapter tests FAILED'); process.exit(1); }
console.log('all health_sync_adapter tests passed');
