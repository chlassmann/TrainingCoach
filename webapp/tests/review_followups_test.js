// @ts-check
'use strict';
/**
 * Regression tests for the 2026-12-30 review follow-ups:
 *  - Api_knownOps_ reads OpsDedup by header name (Op_ID, Result_Json), surviving reordered columns and missing headers.
 *  - Legacy readiness path (LS_READY / tc:start-session) removed from client/screens.js.
 *  - Stale D144 "deferred / no endpoint" comments updated in server/settings_core.js.
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : String(e))); }
}

/** @param {string} rel */
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

/** @param {{ header: string[], rows: any[][] }} table */
function runKnownOps(table) {
  const matrix = [table.header].concat(table.rows);
  /** @type {Record<string, any[][]>} */
  const rangesByA1 = {};
  const sh = {
    getLastRow: () => matrix.length,
    getLastColumn: () => table.header.length,
    getRange: (/** @type {number} */ r, /** @type {number} */ c, /** @type {number} */ nr, /** @type {number} */ nc) => {
      const vals = matrix.slice(r - 1, r - 1 + nr).map((row) => row.slice(c - 1, c - 1 + nc));
      const a1 = 'R' + r + 'C' + c + ':R' + (r + nr - 1) + 'C' + (c + nc - 1);
      rangesByA1[a1] = vals;
      return { getValues: () => vals, getA1Notation: () => a1 };
    },
    getRangeList: (/** @type {string[]} */ a1s) => ({
      getRanges: () => a1s.map((a1) => ({ getValues: () => rangesByA1[a1] || [] })),
    }),
  };
  /** @type {any} */
  const context = vm.createContext({ console });
  vm.runInContext(read('server/Api.gs'), context);
  return Object.assign({}, context.Api_knownOps_(sh));
}

test('Api_knownOps_: reads Op_ID and Result_Json by header name even when OpsDedup columns are reordered', () => {
  const known = runKnownOps({
    header: ['Result_Json', 'Op_Type', 'Processed_At', 'Op_ID'],
    rows: [
      ['{"ok":true,"n":1}', 'set_log', '2026-12-30T10:00:00Z', 'op-reordered-1'],
      ['', 'set_log', '2026-12-30T10:01:00Z', 'op-pending-no-result'],
      ['{"ok":true}', 'set_log', '2026-12-30T10:02:00Z', ''],
      ['{"ok":true,"n":2}', 'note', '2026-12-30T10:03:00Z', 'op-reordered-2'],
    ],
  });
  assert.deepStrictEqual(known, {
    'op-reordered-1': '{"ok":true,"n":1}',
    'op-reordered-2': '{"ok":true,"n":2}',
  });
});

test('Api_knownOps_: returns empty object when Op_ID or Result_Json header is missing', () => {
  assert.deepStrictEqual(runKnownOps({ header: ['Op_Type', 'Result_Json'], rows: [['set_log', '{"ok":true}']] }), {});
  assert.deepStrictEqual(runKnownOps({ header: ['Op_ID', 'Op_Type'], rows: [['op-1', 'set_log']] }), {});
});

test('legacy readiness path removed from screens.js and stale D144 note updated in settings_core.js', () => {
  const screensSrc = read('client/screens.js');
  assert.ok(!screensSrc.includes('LS_READY'), 'LS_READY removed from screens.js');
  assert.ok(!screensSrc.includes('tc:start-session'), 'tc:start-session event removed from screens.js');

  const settingsSrc = read('server/settings_core.js');
  assert.ok(!/DEFERRED per D144|deferred per D144|no endpoint yet/i.test(settingsSrc), 'stale D144 deferred marker removed');
  assert.ok(settingsSrc.includes('api_saveRouting'), 'settings_core.js documents active api_saveRouting caller');
});

if (failed) { console.log(failed + ' review_followups test(s) failed'); process.exit(1); }
console.log('review_followups tests passed');
