// @ts-check
'use strict';
/** MIG-46 tests: screens/ retention selection (server/retention_core.js). Usage: node tests/retention_core_test.js */
const assert = require('assert');
const RC = require('../server/retention_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}
const S = 'SCREENS';
/** @param {string} id @param {string|null|undefined} created @param {string[]=} parents */
const f = (id, created, parents) => ({ id, createdIso: created, parentIds: parents || [S] });
/** @param {any} files @param {any=} confirmations @param {string=} today @param {number=} days */
const run = (files, confirmations, today, days) => RC.selectExpired({ files, confirmations: confirmations || [], screensFolderId: S, todayIso: today || '2026-11-30', days });

test('retention period is 14 days (D108)', () => assert.strictEqual(RC.RETENTION_DAYS, 14));

test('acceptance: test folder with dated files, only expired ones selected', () => {
  const r = run([f('old', '2026-11-01'), f('young', '2026-11-25'), f('edge-before', '2026-11-17'), f('edge', '2026-11-16'), f('today', '2026-11-30')]);
  assert.deepStrictEqual(r.delete.slice().sort(), ['edge', 'old']);
  assert.deepStrictEqual(r.keep.map((k) => k.id).sort(), ['edge-before', 'today', 'young']);
});

test('boundary: due exactly on day anchor + 14, not the day before', () => {
  assert.deepStrictEqual(run([f('a', '2026-11-16')]).delete, ['a']);
  assert.deepStrictEqual(run([f('a', '2026-11-17')]).delete, []);
});

test('confirmed package: 14 days after confirmation, not after upload', () => {
  const conf = [{ fileId: 'c', confirmedIso: '2026-11-20' }];
  assert.deepStrictEqual(run([f('c', '2026-11-01')], conf).delete, []); // uploaded 29 days ago, confirmed 10 days ago
  assert.deepStrictEqual(run([f('c', '2026-11-01')], conf, '2026-12-04').delete, ['c']); // 14 days after confirmation
  assert.deepStrictEqual(run([f('c', '2026-11-01')], conf, '2026-12-03').delete, []);
});

test('confirmation date earlier than upload never shortens the period (anchor = later date)', () => {
  const conf = [{ fileId: 'c', confirmedIso: '2026-11-06' }]; // package Date = week start, file uploaded later
  assert.deepStrictEqual(run([f('c', '2026-11-25')], conf, '2026-11-30').delete, []);
});

test('several confirmations of one file: the latest counts', () => {
  const conf = [{ fileId: 'c', confirmedIso: '2026-11-01' }, { fileId: 'c', confirmedIso: '2026-11-25' }];
  assert.deepStrictEqual(run([f('c', '2026-10-01')], conf).delete, []);
});

test('unconfirmed upload: 14 days after upload', () => {
  assert.deepStrictEqual(run([f('u', '2026-11-10')], [{ fileId: 'other', confirmedIso: '2026-11-29' }]).delete, ['u']);
});

test('missing or invalid dates are kept, never deleted', () => {
  const r = run([f('n', null), f('u', undefined), f('bad', 'gestern'), f('cal', '2026-02-31'), f('empty', '')]);
  assert.deepStrictEqual(r.delete, []);
  assert.strictEqual(r.keep.length, 5);
  assert.ok(r.keep.every((k) => k.reason === 'no_date'));
});

test('confirmation with an unreadable date keeps the file (no fallback to the upload anchor)', () => {
  const r = run([f('c', '2020-01-01')], [{ fileId: 'c', confirmedIso: 'kaputt' }]);
  assert.deepStrictEqual(r.delete, []); // confirmed but unreadable date: kept even though the upload is years old
  assert.strictEqual(r.keep[0].reason, 'confirmation_date_invalid');
});

test('future-dated file is kept', () => {
  assert.deepStrictEqual(run([f('x', '2027-01-01')]).delete, []);
});

test('a file outside screens/ is never touched, even if ancient or confirmed', () => {
  const r = run([f('db', '2020-01-01', ['ROOT']), f('nop', '2020-01-01', []), { id: 'noparents', createdIso: '2020-01-01' }, f('ok', '2020-01-01')], [{ fileId: 'db', confirmedIso: '2020-01-02' }]);
  assert.deepStrictEqual(r.delete, ['ok']);
  assert.deepStrictEqual(r.keep.map((k) => k.reason), ['not_in_screens', 'not_in_screens', 'not_in_screens']);
});

test('a file with several parents is kept (trashing would remove it from the other folder too)', () => {
  const r = run([f('m', '2020-01-01', ['ROOT', S])]);
  assert.deepStrictEqual(r.delete, []);
  assert.strictEqual(r.keep[0].reason, 'shared');
});

test('timestamps are cut to their date', () => {
  assert.deepStrictEqual(run([f('t', '2026-11-16T23:59:59.000Z')]).delete, ['t']);
});

test('invalid input keeps everything and reports an error (no folder id, bad today, bad days)', () => {
  const files = [f('a', '2020-01-01')];
  for (const inp of [{ files, screensFolderId: '', todayIso: '2026-11-30' }, { files, screensFolderId: S, todayIso: 'x' }, { files, screensFolderId: S, todayIso: '2026-11-30', days: 0 }, { files, screensFolderId: S, todayIso: '2026-11-30', days: 1.5 }]) {
    const r = RC.selectExpired(inp);
    assert.deepStrictEqual(r.delete, []);
    assert.ok(r.error);
  }
});

test('one bad row does not abort the batch', () => {
  const r = run([null, { id: 5 }, { id: 'p', createdIso: '2020-01-01', parentIds: 'x' }, f('good', '2020-01-01')]);
  assert.deepStrictEqual(r.delete, ['good']);
});

test('prototype-like ids are plain ids', () => {
  const r = run([f('__proto__', '2020-01-01'), f('constructor', '2026-11-29')], [{ fileId: 'constructor', confirmedIso: '2020-01-01' }]);
  assert.deepStrictEqual(r.delete, ['__proto__']);
});

test('parseSourceFileIds: prefix (any case), multi-id list, bare id, empty, duplicates, whitespace', () => {
  const p = RC.parseSourceFileIds;
  const ok = (/** @type {string[]} */ ids) => ({ ids, malformed: false });
  const pick = (/** @type {any} */ v) => { const r = p(v); return { ids: r.ids, malformed: r.malformed }; };
  assert.deepStrictEqual(pick('drive:1AbC_-x'), ok(['1AbC_-x']));
  assert.deepStrictEqual(pick('Drive:A1'), ok(['A1']));
  assert.deepStrictEqual(pick('drive:A1,B2, C3'), ok(['A1', 'B2', 'C3']));
  assert.deepStrictEqual(pick('  drive:A1 , A1 '), ok(['A1']));
  assert.deepStrictEqual(pick('-leadingDash'), ok(['-leadingDash']));
  assert.deepStrictEqual(pick(''), ok([]));
  assert.deepStrictEqual(pick('   '), ok([]));
  assert.deepStrictEqual(pick(null), ok([]));
});

test('parseSourceFileIds: malformed values are flagged and hold every id-like substring', () => {
  const p = RC.parseSourceFileIds;
  for (const [v, held] of /** @type {Array<[string, string[]]>} */ ([
    ['drive:A1,,B2', ['A1', 'B2']], ['drive:A1 B2', ['A1', 'B2']], ['drive:A1;B2', ['A1', 'B2']], ['drive:A,drive:B', ['A', 'B']],
    ['drive:A1,bad id!', ['A1', 'bad', 'id']], ['https://drive.google.com/file/d/ABC123/view', ['https', 'google', 'com', 'file', 'd', 'ABC123', 'view']], ['drive:A1,', ['A1']]
  ])) {
    const r = p(v);
    assert.strictEqual(r.malformed, true, v);
    assert.deepStrictEqual(r.held, held, v);
  }
  assert.strictEqual(p('x'.repeat(130)).malformed, true);
  assert.strictEqual(p('drive:' + 'a,'.repeat(100)).truncated, true);
});

test('confirmationsFromBodyRows: only Source=screenshot, every listed id confirmed, malformed rows reported', () => {
  const r = RC.confirmationsFromBodyRows([
    { Source: 'screenshot', Source_File_ID: 'drive:F1,F2', Date: '2026-11-06' },
    { Source: 'screenshot', Source_File_ID: ' F4 ', Date: '2026-11-07' },
    { Source: 'manual', Source_File_ID: 'F9', Date: '2026-11-06' }, // id wins over Source: still a confirmation
    { Source: 'Screenshots', Source_File_ID: 'F8', Date: '2026-11-06' },
    { Source: 'screenshot', Source_File_ID: '', Date: '2026-11-06' },
    { Source: 'screenshot', Source_File_ID: 'drive:F3', Date: 12 },
    { Source: 'screenshot', Source_File_ID: 'drive:F5,bad id!', Date: '2026-11-06' },
    /** @type {any} */ (null)
  ]);
  assert.deepStrictEqual(r.confirmations, [
    { fileId: 'F1', confirmedIso: '2026-11-06' }, { fileId: 'F2', confirmedIso: '2026-11-06' }, { fileId: 'F4', confirmedIso: '2026-11-07' }, { fileId: 'F9', confirmedIso: '2026-11-06' }, { fileId: 'F8', confirmedIso: '2026-11-06' },
    { fileId: 'F3', confirmedIso: null }, { fileId: 'F5', confirmedIso: null }, { fileId: 'bad', confirmedIso: null }, { fileId: 'id', confirmedIso: null }]);
  assert.deepStrictEqual(r.malformedRows, [{ index: 5, date: '?' }, { index: 6, date: '2026-11-06' }]); // unreadable Date (row 5) is reported too, its ids stay held
  assert.strictEqual(r.blockAll, false);
});

test('fail closed: files named in malformed values are KEPT although uploaded long ago', () => {
  for (const v of ['drive:A1 B2', 'drive:A1;B2', 'drive:A,drive:B', 'https://drive.google.com/open?id=A&x=B', 'drive:A,B,']) {
    const { confirmations } = RC.confirmationsFromBodyRows([{ Source: 'screenshot', Source_File_ID: v, Date: '2026-11-29' }]);
    const named = confirmations.map((c) => c.fileId);
    assert.ok(named.length >= 1, v);
    const r = run(named.map((id) => f(id, '2020-01-01')).concat([f('orphan', '2020-01-01')]), confirmations);
    assert.deepStrictEqual(r.delete, ['orphan'], v);
  }
  const ok = RC.confirmationsFromBodyRows([{ Source: 'screenshot', Source_File_ID: 'Drive:A1', Date: '2026-11-29' }]).confirmations;
  assert.deepStrictEqual(run([f('A1', '2020-01-01')], ok).delete, []); // confirmed yesterday
});

test('truncated value (length at the writer cap): blockAll, the run deletes nothing', () => {
  const v = 'drive:' + 'A'.repeat(33) + ',' + 'B'.repeat(33) + ',' + 'C'.repeat(33) + ',' + 'D'.repeat(100);
  const r = RC.confirmationsFromBodyRows([{ Source: 'screenshot', Source_File_ID: v, Date: '2026-11-29' }]);
  assert.strictEqual(r.blockAll, true);
  const sel = RC.selectExpired({ files: [f('old', '2020-01-01')], screensFolderId: S, confirmations: r.confirmations, todayIso: '2026-11-30', blockAll: r.blockAll });
  assert.deepStrictEqual(sel.delete, []);
  assert.ok(sel.error);
  assert.strictEqual(sel.keep[0].reason, 'blocked');
});

test('numeric Source_File_ID cell loses its digits: blockAll', () => {
  assert.strictEqual(RC.confirmationsFromBodyRows([{ Source: 'screenshot', Source_File_ID: 1.2345e19, Date: '2026-11-29' }]).blockAll, true);
});

test('shared id in two packages: the later confirmation wins; a malformed holder wins over a good date', () => {
  const rows = [{ Source: 'screenshot', Source_File_ID: 'drive:S1', Date: '2026-11-01' }, { Source: 'screenshot', Source_File_ID: 'drive:S1,S2', Date: '2026-11-25' }];
  const { confirmations } = RC.confirmationsFromBodyRows(rows);
  assert.deepStrictEqual(run([f('S1', '2026-10-01'), f('S2', '2026-10-01')], confirmations).delete, []);
  const mixed = RC.confirmationsFromBodyRows([{ Source: 'screenshot', Source_File_ID: 'drive:S1', Date: '2026-10-01' }, { Source: 'screenshot', Source_File_ID: 'drive:S1;x', Date: '2026-10-01' }]).confirmations;
  assert.deepStrictEqual(run([f('S1', '2026-10-01')], mixed).delete, []);
});

test('end to end: multi-id package keeps all its images until confirmation + 14; orphan follows upload + 14', () => {
  const rows = [{ Source: 'screenshot', Source_File_ID: 'drive:I1,I2', Date: '2026-11-20' }];
  const { confirmations } = RC.confirmationsFromBodyRows(rows);
  const files = [f('I1', '2026-11-01'), f('I2', '2026-11-01'), f('orphan', '2026-11-01')];
  assert.deepStrictEqual(run(files, confirmations).delete, ['orphan']); // today 2026-11-30
  assert.strictEqual(run(files, confirmations, '2026-12-04').delete.sort().join(), 'I1,I2,orphan');
});

// ---- adapter wiring (stubbed Drive: proves the wiring only, not DriveApp behaviour -> user check MIG-46) ----
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '../server/Api_retention.gs'), 'utf8');

test('Api_retention.gs: no client-callable api_ function, trigger handler takes no arguments, no permanent delete', () => {
  assert.ok(!/function\s+api_/.test(src));
  assert.ok(/function screensRetentionTick\(\)/.test(src));
  assert.ok(!/\.deleteFile|Drive\.Files\.(remove|delete)/.test(src));
  assert.ok(/setTrashed\(true\)/.test(src));
});

test('adapter with a stub Drive: trashes only the due file of the folder, one failing trash does not abort the rest', () => {
  /** @type {string[]} */ const trashed = [];
  const mk = (/** @type {string} */ id, /** @type {string} */ created, /** @type {string[]} */ parents) => ({
    getId: () => id, getDateCreated: () => new Date(created + 'T12:00:00Z'), getParents: () => iter(parents.map((p) => ({ getId: () => p }))),
    setTrashed: () => { if (id === 'boom') throw new Error('x'); trashed.push(id); } });
  const iter = (/** @type {any[]} */ a) => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
  const all = [mk('old', '2020-01-01', [S]), mk('boom', '2020-01-01', [S]), mk('new', '2999-01-01', [S]), mk('old2', '2020-01-01', [S])];
  const ctx = vm.createContext({ RetentionCore: RC, console, Session: { getScriptTimeZone: () => 'UTC' }, Api_ss_: () => ({ getSpreadsheetTimeZone: () => 'UTC' }), Api_todayIso_: () => '2026-11-30',
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) },
    DriveApp: { getFileById: (/** @type {string} */ id) => all.find((x) => x.getId() === id) } });
  vm.runInContext(src, ctx);
  const folder = { getId: () => S, getFiles: () => iter(all), getName: () => 'screens' };
  const res = ctx.ApiRetention_apply_(folder, [], '2026-11-30', false);
  assert.deepStrictEqual(trashed.sort(), ['old', 'old2']);
  assert.strictEqual(res.failed, 1);
  assert.strictEqual(res.trashed, 2);
  trashed.length = 0;
  const dry = ctx.ApiRetention_apply_(folder, [], '2026-11-30', true);
  assert.strictEqual(dry.due, 3);
  assert.deepStrictEqual(trashed, []);
});

test('adapter: blockAll reaches the core, nothing is trashed, error is surfaced', () => {
  /** @type {string[]} */ const trashed = [];
  let listed = false;
  let parentGiven = false;
  const file = {
    getId: () => 'old', getDateCreated: () => new Date('2020-01-01T12:00:00Z'), setTrashed: () => { trashed.push('old'); },
    getParents: () => ({ hasNext: () => !parentGiven, next: () => { parentGiven = true; return { getId: () => S }; } })
  };
  const ctx = vm.createContext({ RetentionCore: RC, console, Session: { getScriptTimeZone: () => 'UTC' }, Api_ss_: () => ({ getSpreadsheetTimeZone: () => 'UTC' }), Api_todayIso_: () => '2026-11-30',
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) }, DriveApp: { getFileById: () => file } });
  vm.runInContext(src, ctx);
  const folder = { getId: () => S, getName: () => 'screens', getFiles: () => ({ hasNext: () => !listed, next: () => { listed = true; return file; } }) };
  const res = ctx.ApiRetention_apply_(folder, [], '2026-11-30', false, true);
  assert.deepStrictEqual(trashed, []);
  assert.ok(res.error);
});

test('RetentionCore ships as RetentionCore.gs in the build', () => {
  assert.ok(/_core\.js/.test(fs.readFileSync(path.join(__dirname, '../build.mjs'), 'utf8')));
});

// ---------- sheet-row retention (AppLog / OpsDedup), Gemini feedback 26.11.2026 ----------

test('sheet retention periods: AppLog 14 days, OpsDedup 60 days (60 d > Sets window 800 rows ~ 6-7 weeks, replay-safe)', () => {
  assert.strictEqual(RC.LOG_RETENTION_DAYS, 14);
  assert.strictEqual(RC.OPS_RETENTION_DAYS, 60);
});

test('selectExpiredRows: due rows are deleted (boundary inclusive), younger/future/unreadable dates are kept (fail closed)', () => {
  const rows = [
    { Ts: '2026-11-16T10:00:00Z' }, // exactly 14 days before 2026-11-30 -> due
    { Ts: '2026-11-17' }, // 13 days -> keep
    { Ts: '2026-12-05' }, // future -> keep
    { Ts: 'kaputt' }, // unreadable -> keep
    { Ts: '', Log_ID: 'missing-ts' }, // missing -> keep
    { Other: '2026-01-01' }, // date column absent on this row -> keep
  ];
  const r = RC.selectExpiredRows({ rows, dateHeader: 'Ts', todayIso: '2026-11-30', days: 14 });
  assert.deepStrictEqual(r.deleteIdx, [0]);
  assert.strictEqual(r.keepCount, 5);
  assert.ok(!r.error);
});

test('selectExpiredRows: completely empty rows are deleted while partially filled rows stay fail closed', () => {
  const rows = [
    { Log_ID: '', Ts: '', Level: '' },
    { Log_ID: '', Ts: '', Level: 'info' },
    { Log_ID: 'broken', Ts: 'kaputt', Level: '' },
    { Log_ID: '', Ts: '2026-11-20', Level: '' },
    {},
  ];
  const r = RC.selectExpiredRows({ rows, dateHeader: 'Ts', todayIso: '2026-11-30', days: 14 });
  assert.deepStrictEqual(r.deleteIdx, [0]);
  assert.strictEqual(r.keepCount, 4);
  assert.ok(!r.error);
});

test('selectExpiredRows: invalid input (bad today, missing header, bad days) keeps everything and reports an error', () => {
  assert.ok(RC.selectExpiredRows({ rows: [{ Ts: '2020-01-01' }], dateHeader: 'Ts', todayIso: 'kaputt', days: 14 }).error);
  assert.deepStrictEqual(RC.selectExpiredRows({ rows: [{ Ts: '2020-01-01' }], dateHeader: 'Ts', todayIso: '2026-11-30', days: 0 }).deleteIdx, []);
  // rows without the date column are kept (fail closed, no error): the adapter checks the header before calling
  const r2 = RC.selectExpiredRows({ rows: [{ X: '2020-01-01' }], dateHeader: 'Ts', todayIso: '2026-11-30', days: 14 });
  assert.deepStrictEqual(r2.deleteIdx, []);
  assert.strictEqual(r2.keepCount, 1);
  assert.ok(RC.selectExpiredRows({ rows: [{ Ts: '2020-01-01' }], dateHeader: '', todayIso: '2026-11-30', days: 14 }).error);
});

test('sheet log retention holds the script lock and falls back to single rows when block deletion fails', () => {
  const ctx = vm.createContext({ RetentionCore: RC, console });
  vm.runInContext(src, ctx);
  vm.runInContext(`
    var lockState = { held: false, busy: false, acquisitions: 0, releases: 0, reads: [], deletes: [], blocks: [], waits: [], failBlocks: false };
    var LockService = { getScriptLock: function () { return {
      tryLock: function (waitMs) {
        lockState.waits.push(waitMs);
        if (lockState.busy || lockState.held) return false;
        lockState.held = true; lockState.acquisitions++; return true;
      },
      releaseLock: function () { lockState.held = false; lockState.releases++; }
    }; } };
    function retentionSheet(header) {
      var data = [header].concat(Array.prototype.slice.call(arguments, 1));
      return {
        getLastRow: function () { return data.length; },
        getLastColumn: function () { return header.length; },
        getRange: function (r, c, nr, nc) { return { getValues: function () {
          lockState.reads.push(lockState.held);
          return Array.from({ length: nr }, function (_, i) {
            return Array.from({ length: nc }, function (__, j) {
              var value = (data[r - 1 + i] || [])[c - 1 + j];
              return value === undefined ? '' : value;
            });
          });
        } }; },
        deleteRows: function (r, n) {
          lockState.deletes.push(lockState.held); lockState.blocks.push([r, n]);
          if (lockState.failBlocks && n > 1) throw new Error('block delete failed');
          data.splice(r - 1, n);
        }
      };
    }
    var sheets = {
      AppLog: retentionSheet(['Log_ID', 'Ts'], ['old-log', '2020-01-01'], ['', '']),
      OpsDedup: retentionSheet(['Op_ID', 'Processed_At'], ['old-op', '2020-01-01'])
    };
    var Api_ss_ = function () { return { getSheetByName: function (name) { return sheets[name] || null; }, getSpreadsheetTimeZone: function () { return 'UTC'; } }; };
    var Api_todayIso_ = function () { return new Date().toISOString().slice(0, 10); };
    var CFG = { applog_retention_days: '14', ops_retention_days: '60', screens_retention_days: '14' }; /* P3-2: strict/defaulted Config reads */
    var ApiConfig_read_ = function () { return CFG; };
    var ApiConfig_str_ = function (m, k) { return (m && m[k] !== undefined) ? String(m[k]).trim() : ''; };
    var ApiConfig_requiredNum_ = function (ss, m, k) { var n = Number(ApiConfig_str_(m, k).replace(',', '.')); if (!isFinite(n)) throw new Error('CONFIG_MISSING ' + k); return n; };
    var ApiConfig_defaultedNum_ = function (m, k, dflt) { var n = Number(ApiConfig_str_(m, k).replace(',', '.')); return isFinite(n) && n > 0 ? n : dflt; };
    var ApiJobs_configValue_ = function () { return '14'; };
    var Api_log_ = function () {};
    var Session = { getScriptTimeZone: function () { return 'UTC'; } };
    var Utilities = { formatDate: function (d) { return d.toISOString().slice(0, 10); } };
  `, ctx);
  const out = ctx.ApiRetention_logRun_(false);
  assert.strictEqual(out.tabs.AppLog.deleted, 2);
  assert.strictEqual(out.tabs.OpsDedup.deleted, 1);
  assert.ok(ctx.lockState.reads.length >= 4);
  assert.ok(ctx.lockState.reads.every(Boolean));
  assert.strictEqual(ctx.lockState.deletes.length, 2);
  assert.strictEqual(JSON.stringify(ctx.lockState.blocks), JSON.stringify([[2, 2], [2, 1]]));
  assert.ok(ctx.lockState.deletes.every(Boolean));
  assert.strictEqual(ctx.lockState.acquisitions, 2);
  assert.strictEqual(ctx.lockState.releases, 2);
  assert.strictEqual(ctx.lockState.held, false);
  assert.strictEqual(JSON.stringify(ctx.lockState.waits), JSON.stringify([8000, 8000]));

  ctx.lockState.reads = [];
  ctx.lockState.deletes = [];
  ctx.lockState.blocks = [];
  ctx.lockState.acquisitions = 0;
  ctx.lockState.releases = 0;
  ctx.lockState.waits = [];
  ctx.lockState.failBlocks = true;
  ctx.sheets.AppLog = ctx.retentionSheet(['Log_ID', 'Ts'], ['old-log', '2020-01-01'], ['', '']);
  ctx.sheets.OpsDedup = ctx.retentionSheet(['Op_ID', 'Processed_At'], ['old-op', '2020-01-01']);
  const fallback = ctx.ApiRetention_logRun_(false);
  assert.strictEqual(fallback.tabs.AppLog.deleted, 2);
  assert.strictEqual(fallback.tabs.OpsDedup.deleted, 1);
  assert.strictEqual(JSON.stringify(ctx.lockState.blocks), JSON.stringify([[2, 2], [3, 1], [2, 1], [2, 1]]));
  assert.strictEqual(ctx.lockState.deletes.length, 4);
  assert.ok(ctx.lockState.deletes.every(Boolean));
  assert.strictEqual(ctx.lockState.acquisitions, 2);
  assert.strictEqual(ctx.lockState.releases, 2);
  assert.strictEqual(ctx.lockState.held, false);
  assert.strictEqual(JSON.stringify(ctx.lockState.waits), JSON.stringify([8000, 8000]));
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
