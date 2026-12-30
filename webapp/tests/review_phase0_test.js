// @ts-nocheck
'use strict';
// D194 review Phase 0 (21.12.2026): regression tests for H2 (post-review safety keywords), H3 (api_enqueueJob argument
// order + session_assess allow-list), H6 (Health Sync import hygiene) and M1 (OpsDedup remember under lock).
// Each test fails on the pre-D194 code.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ReviewFactsCore = require('../server/review_facts_core.js');
const ReviewCore = require('../server/review_core.js');
const DriveImportCore = require('../server/drive_import_core.js');
const ScreensCore = require('../server/screens_core.js');
const ShotCore = require('../server/shot_core.js');
const { weekOf } = require('../rules/volumeWeek.js');

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e && e.message)); }
}
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

// ---------- H2 ----------
test('H2 keywordList: the real Config seed (safetyGate object from import_history.py) yields every stem and phrase', () => {
  const py = fs.readFileSync(path.join(__dirname, '..', '..', 'migration', 'import_history.py'), 'utf8');
  const m = py.match(/\("safety_keywords", '([^']+)'/);
  assert.ok(m, 'safety_keywords seed literal found');
  const list = ReviewFactsCore.keywordList(JSON.parse(m[1].toLowerCase()));
  ['schmerz', 'stechend', 'brenn', 'kribbel', 'taub', 'schmerzen in der brust'].forEach((k) => assert.ok(list.includes(k), k));
});
test('H2 keywordList: legacy array, dedup + lower case, junk -> []', () => {
  assert.deepStrictEqual(ReviewFactsCore.keywordList(['Schmerz', 'schmerz', ' Taub ']), ['schmerz', 'taub']);
  assert.deepStrictEqual(ReviewFactsCore.keywordList(null), []);
  assert.deepStrictEqual(ReviewFactsCore.keywordList('schmerz'), []);
  assert.deepStrictEqual(ReviewFactsCore.keywordList({ stems_substring: [null, ''] }), []);
});
test('H2 adapter: ApiJobs_loadPostReviewInput_ flattens via keywordList and no longer requires an array', () => {
  const src = read('server/Api_jobs.gs');
  assert.ok(/safetyKeywords = ReviewFactsCore\.keywordList\(/.test(src));
  assert.ok(!/if \(Array\.isArray\(arr\)\) safetyKeywords/.test(src), 'old array-only parse removed');
});
test('post-review reads Sets and RuleParams only once and reuses the same snapshot', () => {
  const reads = {};
  const tables = {
    Sessions: { header: ['Session_ID', 'Date', 'Session_Type'], rows: [['S1', '2026-11-10', 'Push']] },
    Sets: { header: ['Session_ID'], rows: [['S1']] },
    RuleParams: { header: ['Param_ID', 'Value'], rows: [['corridor.ok.min', 10]] },
    ExerciseAlias: { header: ['Alias'], rows: [] },
    ExerciseMuscle: { header: ['Exercise_ID'], rows: [] }
  };
  const ss = { getSpreadsheetTimeZone: () => 'UTC', getSheetByName: (name) => tables[name] ? { name } : null };
  const context = vm.createContext({
    console, ReviewFactsCore, API_SESSIONS_WINDOW_ROWS: 200, API_SETS_WINDOW_ROWS: 800, Utilities: { formatDate: () => '2026-11-10' },
    Rules: {
      tableObjects: (t) => t.rows.map((r) => Object.fromEntries(t.header.map((h, i) => [h, r[i]]))),
      isoDateCell: (date) => date,
      buildVolumeInput: (input) => { assert.strictEqual(input.Sets, tables.Sets); assert.strictEqual(input.RuleParams, tables.RuleParams); return { rows: [], aliasMap: {}, exerciseMap: {}, params: {} }; },
      weekOf: () => '2026-11-06', volumeWeek: () => ({ byGroup: {} })
    },
    Api_readTail_: (sheet) => { reads[sheet.name] = (reads[sheet.name] || 0) + 1; return tables[sheet.name]; },
    Api_params_: () => ({ 'corridor.ok.min': 10 }),
    ApiPlan_readPlanInputs_: () => ({ templates: [] }),
    ApiConfig_read_: () => ({}), ApiConfig_str_: () => ''
  });
  vm.runInContext(read('server/Api_jobs.gs'), context);
  const result = context.ApiJobs_loadPostReviewInput_(ss, { sessionId: 'S1' });
  assert.strictEqual(result.sets.length, 1);
  assert.strictEqual(result.weekVolume.min, 10);
  assert.strictEqual(reads.Sets, 1);
  assert.strictEqual(reads.RuleParams, 1);
});
test('job feedback logs a read failure while leaving optional feedback empty', () => {
  const logs = [];
  const context = vm.createContext({
    console, API_LLM_USAGE_WINDOW_ROWS: 3000,
    Api_sheet_: () => { throw new Error('LlmUsage unavailable'); },
    Api_log_: (level, fn, msg, data) => logs.push({ level, fn, msg, data })
  });
  vm.runInContext(read('server/Api_jobs.gs'), context);
  assert.strictEqual(context.ApiJobs_llmForJob_({}, 'JOB_1').length, 0);
  assert.strictEqual(logs.length, 1);
  assert.strictEqual(logs[0].level, 'WARN');
  assert.strictEqual(logs[0].data.jobId, 'JOB_1');
});

// ---------- H3 ----------
test('H3 contract: every client api_enqueueJob call passes (type, params, opId) with an allow-listed literal type', () => {
  const dir = path.join(__dirname, '..', 'client');
  const sites = [];
  fs.readdirSync(dir).filter((f) => f.endsWith('.js')).forEach((f) => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const re = /call\('api_enqueueJob',\s*([^,]+),/g;
    let m;
    while ((m = re.exec(src))) sites.push({ f, first: m[1].trim() });
  });
  assert.ok(sites.length >= 6, 'found ' + sites.length + ' call sites');
  sites.forEach((s) => {
    const lit = s.first.match(/^'([a-z_]+)'$/);
    assert.ok(lit, s.f + ': first argument must be a job-type literal, got ' + s.first);
    const chk = ReviewCore.sanitizeEnqueue(lit[1], {}, null);
    assert.ok(chk.ok || chk.msg !== 'Job-Typ nicht erlaubt.', s.f + ': ' + lit[1] + ' is not in CLIENT_JOB_TYPES');
  });
});
test('H3 session_assess: allow-listed, sanitised params only, bad ids rejected', () => {
  const ok = ReviewCore.sanitizeEnqueue('session_assess', { sessionId: 'SES-2026-12-21-ab1', diff: 'Bankdrücken\r\ngetauscht', evil: 1 }, null);
  assert.deepStrictEqual(ok, { ok: true, type: 'session_assess', params: { sessionId: 'SES-2026-12-21-ab1', diff: 'Bankdrücken getauscht' } });
  assert.strictEqual(ReviewCore.sanitizeEnqueue('session_assess', { sessionId: 'a b', diff: 'x' }, null).ok, false);
  assert.strictEqual(ReviewCore.sanitizeEnqueue('session_assess', { sessionId: 'S1', diff: '   ' }, null).ok, false);
  assert.strictEqual(ReviewCore.sanitizeEnqueue('session_assess', { sessionId: 'S1', diff: 'x'.repeat(500) }, null).params.diff.length, 300);
});

// ---------- H6 ----------
const RANGES = {};
ScreensCore.DAY_KEYS.forEach((k) => { const rk = ScreensCore.DAY_RANGE_KEY[k]; if (rk && ShotCore.RANGE[rk]) RANGES[k] = ShotCore.RANGE[rk]; });

test('H6 prepareDays: today\'s cumulative values are dropped, weight stays; out-of-range field dropped, the rest of the day stays', () => {
  const days = { '2026-12-18': { kcal: 545, weight: 69.4, steps: 3000 }, '2026-12-11': { kcal: 300, protein: 120 } };
  const r = DriveImportCore.prepareDays(days, '2026-12-18', RANGES);
  assert.deepStrictEqual(r.days, { '2026-12-11': { protein: 120 }, '2026-12-18': { weight: 69.4 } });
  assert.strictEqual(r.dropped.length, 3);
  assert.strictEqual(days['2026-12-18'].kcal, 545, 'input not mutated');
});
test('D197 (replaces H6 auto-confirm): a week with soft hints is rejected as confirmable; split per day, clean days land, hinted days stay held', () => {
  const days = { '2026-11-20': { kcal: 1390, protein: 95 }, '2026-11-21': { kcal: 2400, protein: 150 }, '2026-11-24': { kcal: 904 } };
  const prep = DriveImportCore.prepareDays(days, '2026-12-21', RANGES);
  const ops = DriveImportCore.buildOps(prep.days, {}, weekOf, '2026-12-21');
  assert.strictEqual(ops.length, 1);
  assert.strictEqual(ops[0].payload.confirm, undefined, 'no automatic confirm (grilling Q5.3)');
  const ctx = { prev: null, weekOf, todayIso: '2026-12-21' };
  const week = ScreensCore.validateBodyWeek(ops[0].payload, ctx);
  assert.strictEqual(week.ok, false); assert.strictEqual(week.err.confirmable, true);
  const dayOps = DriveImportCore.splitWeekOp(ops[0]);
  assert.deepStrictEqual(dayOps.map((o) => Object.keys(o.payload.days)[0]), ['2026-11-20', '2026-11-21', '2026-11-24']);
  assert.ok(dayOps.every((o) => /^OP_drivehs-d-\d{4}-\d{2}-\d{2}-[0-9a-f]{8}$/.test(o.opId)));
  const verdict = dayOps.map((o) => ScreensCore.validateBodyWeek(o.payload, ctx));
  assert.deepStrictEqual(verdict.map((v) => v.ok), [false, true, false]);
  assert.ok(verdict[0].err.confirmable && verdict[2].err.confirmable);
});
test('D197 isConfirmable: object or JSON-string err; hard rejections and acks are not confirmable', () => {
  assert.strictEqual(DriveImportCore.isConfirmable({ status: 'rejected', err: { code: 'VALIDATION', confirmable: true } }), true);
  assert.strictEqual(DriveImportCore.isConfirmable({ status: 'rejected', err: '{"code":"VALIDATION","confirmable":true}' }), true);
  assert.strictEqual(DriveImportCore.isConfirmable({ status: 'rejected', err: { code: 'VALIDATION', msg: 'kcal muss zwischen 500 und 8000 liegen.' } }), false);
  assert.strictEqual(DriveImportCore.isConfirmable({ status: 'acked' }), false);
});
test('D197 adapter (vm): ApiDriveImport_writeWithSplit_ re-sends a soft-rejected week day by day and logs the held days', () => {
  const ApiCore = require('../server/api_core.js');
  const writes = []; const logs = [];
  const batch = (ops) => ({ data: { results: ops.map((o) => {
    writes.push(o.opId);
    const v = ScreensCore.validateBodyWeek(o.payload, { prev: null, weekOf, todayIso: '2026-12-21' });
    return v.ok ? { opId: o.opId, status: 'acked' } : { opId: o.opId, status: 'rejected', err: { code: v.err.code, msg: v.err.msg, retryable: false, confirmable: v.err.confirmable === true ? true : undefined } };
  }) } });
  const ctx = vm.createContext({ DriveImportCore, ScreensCore, ShotCore, Rules: { weekOf }, ApiCore, API_DRIVE_IMPORT_BUDGET_MS: 300000, Api_batchWriteImpl_: batch,
    Api_log_: (lvl, fn, msg, c) => logs.push({ lvl, msg, c }), Date, JSON, Object, String });
  vm.runInContext(read('server/Api_drive_import.gs'), ctx);
  const op = DriveImportCore.buildOps({ '2026-11-20': { kcal: 1390 }, '2026-11-21': { kcal: 2400 } }, {}, weekOf, '2026-12-21')[0];
  const res = vm.runInContext('ApiDriveImport_writeWithSplit_', ctx)([op], 'driveImport', Date.now(), 300000);
  assert.strictEqual(JSON.stringify(Array.from(res, (r) => r.status)), JSON.stringify(['rejected', 'acked'])); // vm realm: compare by content
  assert.strictEqual(writes.length, 3, 'week once, then two days');
  const held = logs.find((l) => /zurückgehalten/.test(l.msg));
  assert.ok(held, 'held days logged'); assert.strictEqual(JSON.stringify(Array.from(held.c.held, (h) => h.day)), JSON.stringify(['2026-11-20']));
});
test('D197 the body_week handler (api_ops_core) passes the confirmable flag of a soft body_week rejection through to the client and the importer', () => {
  assert.ok(/confirmable: bw\.err && bw\.err\.confirmable === true \? true : undefined/.test(read('server/api_ops_core.js')));
});
test('H6 the original rejection is real: the same week WITHOUT confirm is rejected as "Bitte prüfen"', () => {
  const pl = { weekStart: '2026-11-20', days: { '2026-11-20': { kcal: 1390 } }, source: 'healthsync' };
  const v = ScreensCore.validateBodyWeek(pl, { prev: null, weekOf, todayIso: '2026-12-21' });
  assert.strictEqual(v.ok, false);
  assert.ok(/Bitte prüfen/.test(v.err.msg));
});

// ---------- M1 ----------
function loadDedup(state) {
  const src = read('server/Api_plan.gs').replace(/\r\n/g, '\n');
  const pick = (name) => { const m = src.match(new RegExp('function ' + name + '\\([\\s\\S]*?\\n\\}\\n')); assert.ok(m, name); return m[0]; };
  const ctx = {
    API_OPS_WINDOW_ROWS: 2000,
    LockService: { getScriptLock: () => ({ hasLock: () => state.held, tryLock: () => { state.locks++; state.held = true; return true; }, releaseLock: () => { state.held = false; } }) },
    Api_readTail_: () => ({ header: ['Op_ID', 'Op_Type', 'Result_Json', 'Processed_At'], rows: state.rows.slice() }),
    Api_sheet_: () => ({}), Api_header_: () => ['Op_ID', 'Op_Type', 'Result_Json', 'Processed_At'],
    Api_append_: (_sh, rows) => { state.appends++; rows.forEach((r) => state.rows.push(r)); },
    Api_log_: () => {},
    ApiCore: { toRow: (o, h) => h.map((k) => o[k]), safeText: (s) => s },
    JSON, String, Date, Object
  };
  vm.createContext(ctx);
  vm.runInContext(pick('ApiPlan_dedupCached_') + pick('ApiPlan_dedupRemember_'), ctx);
  return ctx;
}
test('M1 dedup remember: takes the script lock, re-checks inside it, and never writes a second row for the same op', () => {
  const state = { rows: [], appends: 0, locks: 0, held: false };
  const ctx = loadDedup(state);
  const ss = { getSheetByName: () => ({}) };
  assert.strictEqual(ctx.ApiPlan_dedupRemember_(ss, 'OP_pc-1', 'plan_day_review', { state: 'done' }), true);
  // a parallel call stored the same op between its own cache miss and its remember: the second remember is a no-op
  assert.strictEqual(ctx.ApiPlan_dedupRemember_(ss, 'OP_pc-1', 'plan_day_review', { state: 'done' }), true);
  assert.strictEqual(state.appends, 1);
  assert.strictEqual(state.locks, 2);
  assert.strictEqual(state.held, false, 'lock released');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
