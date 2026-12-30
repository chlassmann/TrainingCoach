// @ts-check
// Live-sheet migration (D114/D115): pure planners, plus liveMigrate_ against an in-memory fake sheet. A second run must plan nothing; hand edits are never overwritten.
const assert = require('assert');
const M = /** @type {any} */ (require('../schema/migrateLive'));
const { planLiveColumns_, liveExercisesSpec_, livePlanSessionsSpec_, planLiveHeaders_, runs_ } = M;
const { liveMigrationData } = require('../schema/build_kit');
const data = liveMigrationData();
const ids = Object.keys(data.movement);
const cueIds = Object.keys(data.cue);
const BM_COLS = ['ID', 'Date', 'Weight', 'BodyFat', 'Waist', 'Arm', 'Thigh', 'Kcal', 'Protein', 'Fat', 'Carbs', 'Muscle_Mass', 'Steps', 'Chest', 'Note', 'Sleep', 'SleepQuality'];
assert.ok(ids.length > 2 && cueIds.length > 2, 'embedded data present');
assert.deepStrictEqual(data.bodyHeaders, BM_COLS, 'bodyHeaders = the full reduced BodyMetrics header (one row per day)');
const withCue = /** @type {string} */ (cueIds.find(k => data.cue[k].cue !== ''));
const plain = /** @type {string} */ (cueIds.find(k => data.cue[k].cue === ''));
assert.ok(withCue && plain, 'seed has rows with and without a cue');

// ---- runs_
assert.deepStrictEqual(runs_([5, 0, 1, 2]), [[0, 3], [5, 1]]);
assert.deepStrictEqual(runs_([]), []);

// ---- fake sheet (just what liveMigrate_ uses)
/** @param {any[][]} grid @param {number} maxRows */
function fakeSheet(grid, maxRows) {
  const fmt = /** @type {Record<string,string>} */ ({});
  const sh = {
    grid, fmt, writes: 0,
    getLastColumn: () => Math.max(0, ...grid.map(r => r.length)),
    getLastRow: () => grid.length,
    getMaxRows: () => Math.max(maxRows, grid.length),
    getMaxColumns: () => 26,
    insertColumnsAfter() {},
    deleteColumn(/** @type {number} */ c) { grid.forEach(r => r.splice(c - 1, 1)); },
    insertColumnBefore(/** @type {number} */ c) { grid.forEach(r => r.splice(c - 1, 0, '')); },
    getRange(/** @type {number} */ r, /** @type {number} */ c, nr = 1, nc = 1) {
      return {
        getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (grid[r - 1 + i] && grid[r - 1 + i][c - 1 + j] !== undefined) ? grid[r - 1 + i][c - 1 + j] : '')),
        setValues(/** @type {any[][]} */ v) { sh.writes++; v.forEach((row, i) => row.forEach((x, j) => { while (grid.length < r + i) grid.push([]); grid[r - 1 + i][c - 1 + j] = x; })); return this; },
        setValue(/** @type {any} */ x) { sh.writes++; while (grid.length < r) grid.push([]); grid[r - 1][c - 1] = x; return this; },
        setNumberFormat(/** @type {string} */ f) { fmt[r + ':' + c + ':' + nr] = f; return this; },
      };
    },
  };
  return sh;
}
/** @param {Record<string, any>} sheets */
function installGlobals(sheets) {
  const g = /** @type {any} */ (global);
  g.LIVE_MIGRATION_JSON = JSON.stringify(data);
  g.SCHEMA_JSON = '{}';
  g.PropertiesService = { getScriptProperties: () => ({ getProperty: () => 'SS' }) };
  g.LockService = { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) };
  g.SpreadsheetApp = { openById: () => ({ getSheetByName: (/** @type {string} */ n) => sheets[n] || null }), flush() {} };
  g.Logger = { log() {} };
  g.ensureSchema = () => ({ planned: 0, errors: [], diffs: [] });
}

const exSheet = () => fakeSheet([['Exercise_ID', 'Pull_Pattern', 'Overhead_Triceps', 'Rev'], [ids[0], 'x', '', 1], [ids[1], '', '', 1], ['EX_unknown', '', '', 1]], 50);
const edited = cueIds.find(k => k !== withCue && k !== plain) || '';
const psSheet = () => fakeSheet([['Plan_Item_ID', 'Notes', 'Rev'], [withCue, data.cue[withCue].orig, 1], [plain, data.cue[plain].orig, 1], [edited, 'hand written note', 1]], 50);
const bmSheet = () => fakeSheet([BM_COLS, ['B1', '2026-11-01', 70, '', '', '', '', '', '', '', '', '', '', '', '', '', ''], ['B2', '2026-11-02', 70.5, '', '', '', '', '', '', '', '', '', '', '', '']], 10);

const sheets = { Exercises: exSheet(), PlanSessions: psSheet(), BodyMetrics: bmSheet(), Sessions: fakeSheet([['Session_ID', 'Rev'], ['S1', 1]], 5) };
installGlobals(sheets);
const before = JSON.stringify(Object.values(sheets).map(s => s.grid));
const dry = M.liveMigrate_({ dryRun: true, allowDrop: true });
assert.deepStrictEqual(dry.errors, []);
assert.strictEqual(JSON.stringify(Object.values(sheets).map(s => s.grid)), before, 'dry run writes nothing');
assert.strictEqual(dry.tabs.Exercises.dropped_values, 1);
assert.deepStrictEqual(dry.tabs.PlanSessions.edited_rows_kept, [edited]);
assert.ok(dry.tabs.Exercises.seed_ids_not_in_sheet_count === ids.length - 2, 'seed ids missing in the sheet are reported');

const gated = M.liveMigrate_({});
assert.ok(gated.errors.some((/** @type {string} */ e) => /would be deleted/.test(e)), 'old-column values gate the apply');
assert.strictEqual(JSON.stringify(Object.values(sheets).map(s => s.grid)), before, 'gated apply writes nothing');
const r1 = M.liveMigrate_({ allowDrop: true });
assert.deepStrictEqual(r1.errors, []);
assert.deepStrictEqual(sheets.Sessions.grid, [['Session_ID', 'Plan_Snapshot_Json', 'Rev'], ['S1', '', 1]]);
const ex = sheets.Exercises.grid;
assert.deepStrictEqual(ex[0], ['Exercise_ID', 'Movement_Pattern', 'Rev'], 'old columns dropped, new one before Rev');
assert.deepStrictEqual(ex.slice(1).map(r => r[1]), [data.movement[ids[0]], data.movement[ids[1]], ''], 'filled by id, unknown id untouched');
assert.deepStrictEqual(ex.map(r => r[2]), ['Rev', 1, 1, 1], 'Rev keeps its values');
const ps = sheets.PlanSessions.grid;
assert.deepStrictEqual(ps[0], ['Plan_Item_ID', 'Notes', 'Cue', 'Rev']);
assert.strictEqual(ps[1][2], data.cue[withCue].cue); assert.strictEqual(ps[1][1], data.cue[withCue].notes);
assert.strictEqual(ps[plain === edited ? 0 : 2][1], data.cue[plain].notes);
assert.strictEqual(ps[3][1], 'hand written note', 'edited notes untouched'); assert.strictEqual(ps[3][2] || '', '');
const bm = sheets.BodyMetrics.grid;
assert.deepStrictEqual(bm[0], data.bodyHeaders, 'BodyMetrics header already matches the reduced schema');
assert.strictEqual(sheets.BodyMetrics.grid[1][1], '2026-11-01', 'existing BodyMetrics cells untouched');
assert.ok(Object.keys(sheets.BodyMetrics.fmt).every(k => Number(k.split(':')[0]) >= 2), 'plain text only below the header row');

const writesAfter1 = Object.values(sheets).reduce((n, s) => n + s.writes, 0);
const r2 = M.liveMigrate_({});
assert.strictEqual(Object.values(sheets).reduce((n, s) => n + s.writes, 0), writesAfter1, 'second run writes nothing');
assert.deepStrictEqual([r2.tabs.Exercises.insert_column, r2.tabs.Exercises.rows_changed, r2.tabs.PlanSessions.insert_column, r2.tabs.PlanSessions.rows_changed, r2.tabs.BodyMetrics.header_cells_to_write], [null, 0, null, 0, []]);

// a structural error stops before any write
const bad = { Exercises: fakeSheet([['Exercise_ID']], 5), PlanSessions: psSheet(), BodyMetrics: bmSheet() };
installGlobals(bad);
const rb = M.liveMigrate_({});
assert.ok(rb.errors.length, 'Exercises without Rev is an error');
assert.deepStrictEqual(bad.PlanSessions.grid[0], ['Plan_Item_ID', 'Notes', 'Rev'], 'nothing written on error');

// ---- planners
/** Exercises: hand edit kept, empty old tabs fine */
const exH = ['Exercise_ID', 'Movement_Pattern', 'Rev'];
const p3 = planLiveColumns_(exH, [[ids[0], 'brachialis', 1]], liveExercisesSpec_(data.movement));
assert.deepStrictEqual(p3.skipped_edited, data.movement[ids[0]] === 'brachialis' ? [] : [ids[0]]); assert.strictEqual(p3.changed_rows, 0);

// PlanSessions: Notes already migrated but Cue empty -> Cue is filled (not skipped)
const q = planLiveColumns_(['Plan_Item_ID', 'Notes', 'Cue', 'Rev'], [[withCue, data.cue[withCue].notes, '', 1]], livePlanSessionsSpec_(data.cue));
assert.deepStrictEqual(q.changes.Cue, [{ row: 0, value: data.cue[withCue].cue }]); assert.strictEqual(q.changes.Notes, undefined);
// a Cue that is already set is never overwritten
const q2 = planLiveColumns_(['Plan_Item_ID', 'Notes', 'Cue', 'Rev'], [[withCue, data.cue[withCue].orig, 'mine', 1]], livePlanSessionsSpec_(data.cue));
assert.strictEqual(q2.changes.Cue, undefined);

// formula characters are refused, never written
const fx = planLiveColumns_(['Plan_Item_ID', 'Notes', 'Rev'], [['K', 'a', 1]], livePlanSessionsSpec_({ K: { orig: 'a', cue: '=1+1', notes: 'a' } }));
assert.ok(fx.errors.length && /formula/.test(fx.errors[0]));

// BodyMetrics headers (anchored on ID; the reduced tab has a fixed header ID..Note)
assert.deepStrictEqual(planLiveHeaders_(BM_COLS, data.bodyHeaders).write, [], 'header already correct: nothing to write');
assert.deepStrictEqual(planLiveHeaders_(['ID'], data.bodyHeaders).write.map((/** @type {any} */ w) => w.name), BM_COLS.slice(1), 'empty cells after ID are filled');
assert.deepStrictEqual(planLiveHeaders_(['Date', 'Op_ID', 'Foreign'], data.bodyHeaders), { errors: ['BodyMetrics: ID missing'], write: [] });

// TSV guard in build_kit: a row with a wrong field count / duplicate key throws (planted file)
const fs = require('fs'), path = require('path');
const up = path.join(__dirname, '..', '..', 'docs', 'webapp', 'handoff', 'upload');
for (const f of ['exercises_movement_pattern.tsv', 'plansessions_cue.tsv']) {
  const want = f.startsWith('exercises') ? 2 : 4;
  const lines = fs.readFileSync(path.join(up, f), 'utf8').split('\n').filter(l => l !== '').slice(1);
  assert.ok(lines.every(l => l.split('\t').length === want), f + ': every row has ' + want + ' fields');
}
console.log('migrate_live_test: ok');
