// @ts-check
'use strict';
/** D174 one-shot repair: RepairCore.planReadinessRepair chains per-day duplicates (sheet order = oldest first) and backfills Session_IDs. Usage: node tests/repair_readiness_test.js */
const assert = require('assert');
const RepairCore = require('../server/repair_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

test('per-day chain in sheet order: each newer row supersedes the previous of its date; singles and imported rows untouched', () => {
  const rows = [
    { id: 'R_1', date: '2026-11-10', sessionId: 'SES_old', sup: '' },
    { id: 'R_2', date: '2026-11-11', sessionId: '', sup: '' },
    { id: 'R_3', date: '2026-11-11', sessionId: '', sup: '' },
    { id: 'R_4', date: '2026-11-11', sessionId: '', sup: '' },
    { id: 'R_5', date: '2026-11-16', sessionId: '', sup: '' },
    { id: 'R_6', date: '2026-11-16', sessionId: '', sup: '' },
    { id: 'R_7', date: '2026-11-17', sessionId: '', sup: '' },
  ];
  const p = RepairCore.planReadinessRepair(rows, []);
  assert.strictEqual(p.byId['R_2'], undefined, 'first row of a day has no predecessor');
  assert.strictEqual(p.byId['R_3'].sup, 'R_2', 'second row of 11.11. supersedes the first');
  assert.strictEqual(p.byId['R_4'].sup, 'R_3', 'third row supersedes the second');
  assert.strictEqual(p.byId['R_6'].sup, 'R_5', 'second row of 16.11. supersedes the first');
  assert.strictEqual(p.byId['R_1'], undefined, 'imported row with Session_ID stays untouched');
  assert.strictEqual(p.byId['R_7'], undefined, 'single row of a day never chains');
  assert.strictEqual(p.chained, 3);
  assert.strictEqual(p.backfilled, 0, 'no session: nothing backfilled');
});

test('existing Supersedes_ID is never overwritten; unreadable date (date "") never chains', () => {
  const p = RepairCore.planReadinessRepair([
    { id: 'R_a', date: '2026-11-11', sessionId: '', sup: '' },
    { id: 'R_b', date: '2026-11-11', sessionId: '', sup: 'R_manual' },
    { id: 'R_c', date: '', sessionId: '', sup: '' },
    { id: 'R_d', date: '', sessionId: '', sup: '' },
  ], []);
  assert.strictEqual(p.byId['R_b'], undefined, 'already chained row stays as it is');
  assert.strictEqual(p.byId['R_c'], undefined, 'rows without a readable date never chain');
  assert.strictEqual(p.byId['R_d'], undefined, 'rows without a readable date never chain');
  assert.strictEqual(p.chained, 0);
});

test('Session_ID backfill: first session of the date, only into empty cells (chaining is independent of it)', () => {
  const rows = [
    { id: 'R_1', date: '2026-11-11', sessionId: '', sup: '' },
    { id: 'R_2', date: '2026-11-11', sessionId: 'SES_early', sup: '' },
    { id: 'R_3', date: '2026-12-01', sessionId: '', sup: '' },
  ];
  const p = RepairCore.planReadinessRepair(rows, [
    { id: 'SES_x', date: '2026-11-11' }, { id: 'SES_y', date: '2026-11-11' }, { id: 'SES_z', date: '2026-12-04' },
  ]);
  assert.strictEqual(p.byId['R_1'].sessionId, 'SES_x', 'empty cell gets the FIRST session of that date');
  assert.strictEqual(p.byId['R_2'].sessionId, undefined, 'filled session cell stays untouched (it still chains)');
  assert.strictEqual(p.byId['R_2'].sup, 'R_1', 'chaining also applies to a session-filled row');
  assert.strictEqual(p.byId['R_3'], undefined, 'date without a session stays empty');
  assert.strictEqual(p.backfilled, 1);
});

test('repair is idempotent: a second run over its own output plans nothing', () => {
  const rows = [
    { id: 'R_1', date: '2026-11-11', sessionId: '', sup: '' },
    { id: 'R_2', date: '2026-11-11', sessionId: '', sup: '' },
  ];
  const first = RepairCore.planReadinessRepair(rows, [{ id: 'SES_x', date: '2026-11-11' }]);
  const after = rows.map((r) => Object.assign({}, r, first.byId[r.id] || {}));
  const second = RepairCore.planReadinessRepair(after, [{ id: 'SES_x', date: '2026-11-11' }]);
  assert.strictEqual(second.chained, 0);
  assert.strictEqual(second.backfilled, 0);
  assert.deepStrictEqual(second.byId, {});
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('repair_readiness tests passed');
