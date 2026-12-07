// @ts-check
'use strict';
/** Pure parts of MIG-23: Sheet tables -> volumeWeek input -> all-weeks result (rules/volumeAdapter.js). Usage: node tests/test_volume_adapter.js */
const assert = require('assert');
const { tableObjects, isoDateCell, buildVolumeInput, volumeAllWeeks } = require('../rules/volumeAdapter.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

const SETS_H = ['Set_ID', 'Granularity', 'Date', 'Week_Start', 'Exercise_ID', 'Exercise_Typed', 'Sets_Count', 'Role', 'Status', 'RIR', 'Supersedes_ID'];
const tables = {
  Sets: [SETS_H,
    ['S1', 'set', '2026-11-06', '2026-11-06', 'EX_bench', 'Bench', '', 'work', 'done', 2, ''],
    ['S2', 'set', '2026-11-06', '2026-11-06', 'EX_bench', 'Bench', '', 'work', 'done', 5, ''], // RIR 5 -> not hard
    ['S3', 'legacy_exercise', '2026-11-07', '2026-11-06', 'EX_bench', 'Bench', 3, 'work', 'done', '', ''],
    ['S4', 'set', '2026-11-07', '2026-11-06', 'EX_bench', 'Bench', '', 'warmup', 'done', '', ''],
    ['S5', 'set', '2026-11-07', '2026-11-06', 'EX_bench', 'Bench', '', 'work', 'done', '', 'S1'], // supersedes S1 (counts once)
    ['S6', 'set', '2026-11-13', '2026-11-06', '', 'Curl', '', 'work', 'done', '', ''], // override week; alias path
    ['', '', '', '', '', '', '', '', '', '', '']],
  ExerciseAlias: [['Alias_Norm', 'Exercise_ID'], ['curl', 'EX_curl']],
  ExerciseMuscle: [['Exercise_ID', 'Muscle', 'Role'], ['EX_bench', 'Chest', 'direct'], ['EX_bench', 'Triceps', 'indirect'], ['EX_curl', 'Biceps', 'direct']],
  RuleParams: [['Param_ID', 'Scope', 'Value', 'Status'], ['hard_set.max_rir', 'global', 4, 'active'], ['indirect.weight', 'global', 0.5, 'active'],
    ['session.group_cap', 'global', 11, 'active'], ['indirect.weight', 'global', 0.9, 'superseded']],
};

test('tableObjects: header keys, blank rows dropped, {header, rows} form', () => {
  assert.deepStrictEqual(tableObjects([['a', 'b'], [1, 2], ['', '']]), [{ a: 1, b: 2 }]);
  assert.deepStrictEqual(tableObjects({ header: ['a'], rows: [[3]] }), [{ a: 3 }]);
});
test('isoDateCell: ISO string, Date object via formatDate, German text dates, error cases', () => {
  assert.strictEqual(isoDateCell('2026-06-19T00:00:00'), '2026-06-19');
  assert.strictEqual(isoDateCell('2026-6-9'), '2026-06-09');
  assert.strictEqual(isoDateCell(new Date(0), () => '1970-01-01'), '1970-01-01');
  assert.strictEqual(isoDateCell('19.06.2026'), '2026-06-19');
  assert.strictEqual(isoDateCell('4.12.2026'), '2026-12-04');
  assert.throws(() => isoDateCell(new Date(0)), /time zone/);
  assert.throws(() => isoDateCell('31.02.2026'), /not a real date/);
  assert.throws(() => isoDateCell('hello'), /not an ISO date/);
  assert.throws(() => isoDateCell(''), /not an ISO date/);
});
test('buildVolumeInput: params only active, empty RIR null, Week_Start ignored by default', () => {
  const b = buildVolumeInput(tables);
  assert.strictEqual(b.params['indirect.weight'], 0.5);
  assert.strictEqual(b.rows[2].RIR, null);
  assert.strictEqual(b.rows[0].RIR, 2);
  assert.strictEqual(b.rows[4].Supersedes_ID, 'S1');
  assert.strictEqual(b.rows[5].Week_Start, null);
  assert.strictEqual(b.weekStartMismatch, 1);
  assert.deepStrictEqual(b.exerciseMap.EX_bench, { direct: ['Chest'], indirect: ['Triceps'] });
});
test('volumeAllWeeks: weeks, hard-set filter, legacy count, warmup, supersede, alias, natural week', () => {
  let t = 0;
  const r = volumeAllWeeks(tables, { now: () => t++ });
  // week 2026-11-06: S2 (RIR 5) out, S1 superseded by S5 (counts), S3 legacy 3, S4 warmup out -> Chest 1 + 3 = 4
  assert.deepStrictEqual(r.weeks['2026-11-06'], { Chest: 4, Triceps: 2 });
  assert.deepStrictEqual(r.weeks['2026-11-13'], { Biceps: 1 });
  assert.deepStrictEqual(Object.keys(r.weeks), ['2026-11-06', '2026-11-13']);
  assert.strictEqual(r.callMs['2026-11-06'], 1);
  assert.deepStrictEqual(r.unmapped, []);
});
test('volumeAllWeeks: useSheetWeekStart books the override week; unmapped exercise listed, counts 0', () => {
  const t2 = { ...tables, Sets: [...tables.Sets, ['S7', 'set', '2026-11-08', '2026-11-06', 'EX_x', 'Mystery', '', 'work', 'done', '', '']] };
  const r = volumeAllWeeks(t2, { useSheetWeekStart: true });
  assert.strictEqual(r.weeks['2026-11-06'].Biceps, 1);
  assert.strictEqual(r.weeks['2026-11-13'], undefined);
  assert.deepStrictEqual(r.unmapped, ['Mystery']);
});

process.exitCode = failed ? 1 : 0;
