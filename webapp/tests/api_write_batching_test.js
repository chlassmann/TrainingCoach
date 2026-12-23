'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');

/** @param {string[]} header @param {any[][]} rows */
function harness(header, rows) {
  const data = [header.slice()].concat(rows.map((row) => row.slice()));
  /** @type {any[]} */ const writes = [];
  /** @type {any[]} */ const formats = [];
  /** @type {any[]} */ const reads = [];
  const sheet = {
    getLastRow: () => data.length,
    getLastColumn: () => header.length,
    getMaxRows: () => 1000,
    getMaxColumns: () => Math.max(20, header.length),
    insertRowsAfter() {},
    insertColumnsAfter() {},
    /** @param {number} r @param {number} c @param {number=} nr @param {number=} nc */
    getRange(r, c, nr, nc) {
      const rowCount = nr || 1, columnCount = nc || 1;
      const range = {
        getA1Notation: () => [r, c, rowCount, columnCount].join(','),
        getValues: () => {
          reads.push([r, c, rowCount, columnCount]);
          return Array.from({ length: rowCount }, (_, i) => Array.from({ length: columnCount }, (_, j) => {
            const value = (data[r - 1 + i] || [])[c - 1 + j];
            return value === undefined ? '' : value;
          }));
        },
        /** @param {any[][]} values */
        setValues(values) {
          writes.push({ row: r, column: c, values });
          values.forEach((valueRow, i) => valueRow.forEach((value, j) => {
            (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = value;
          }));
        }
      };
      return range;
    },
    /** @param {string[]} a1 */
    getRangeList(a1) {
      return {
        getRanges: () => a1.map((notation) => {
          const parts = notation.split(',').map(Number);
          return sheet.getRange(parts[0], parts[1], parts[2], parts[3]);
        }),
        setNumberFormat: () => formats.push(a1.slice())
      };
    }
  };
  const ss = { getSheetByName: (/** @type {string} */ name) => name === 'Sessions' || name === 'Jobs' ? sheet : null };
  const context = vm.createContext({
    ApiCore, console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, isNaN,
    ApiJobs_cell_: (/** @type {any} */ value) => value instanceof Date ? value.toISOString() : value === undefined || value === null ? '' : String(value)
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../server/Api.gs'), 'utf8'), context, { filename: 'Api.gs' });
  return { context, ss, sheet, data, writes, formats, reads };
}

{
  const h = harness(['Session_ID', 'Status', 'Ended_At', 'Rev'], [
    ['SES1', 'open', '', 1],
    ['SES2', 'open', '', 1],
    ['SES1', 'open', '', 1],
    ['SES3', 'open', '', 1]
  ]);
  const updates = [
    { tab: 'Sessions', keyCol: 'Session_ID', key: 'SES1', values: { Status: 'finished' } },
    { tab: 'Sessions', keyCol: 'Session_ID', key: 'SES2', values: { Status: 'finished' } },
    { tab: 'Sessions', keyCol: 'Session_ID', key: 'SES2', values: { Rev: 2 } },
    { tab: 'Sessions', keyCol: 'Session_ID', key: 'SES3', values: { Status: 'open' } },
    { tab: 'Sessions', keyCol: 'Session_ID', key: 'MISSING', values: { Status: 'finished' } }
  ];
  const columns = { Sessions: ['Session_ID', 'Status', 'Ended_At', 'Rev'] };
  assert.strictEqual(h.context.Api_applyUpdates_(h.ss, updates, columns), true);
  assert.strictEqual(h.writes.length, 1);
  assert.strictEqual(h.writes[0].row, 3);
  assert.strictEqual(h.writes[0].values.length, 2);
  assert.strictEqual(JSON.stringify(h.data[2]), JSON.stringify(['SES2', 'finished', '', 2]));
  assert.strictEqual(JSON.stringify(h.data[3]), JSON.stringify(['SES1', 'finished', '', 1]));
  assert.strictEqual(JSON.stringify(h.data[1]), JSON.stringify(['SES1', 'open', '', 1]));
  assert.strictEqual(JSON.stringify(h.data[4]), JSON.stringify(['SES3', 'open', '', 1]));
  assert.strictEqual(h.formats.length, 1);
  assert.ok(h.formats[0].every((/** @type {string} */ notation) => Number(notation.split(',')[0]) === 3 && Number(notation.split(',')[2]) === 2));
  assert.strictEqual(h.context.Api_applyUpdates_(h.ss, updates, columns), false);
  assert.strictEqual(h.writes.length, 1);
  assert.strictEqual(h.formats.length, 1);
}

{
  // P2-3: the key map keeps the scan semantics — an ISO datetime key cell matches its plain date, the last matching row wins
  const h = harness(['Session_ID', 'Status'], [
    ['2026-12-20T18:00:00.000Z', 'open'],
    ['2026-12-21', 'open']
  ]);
  const columns = { Sessions: ['Session_ID', 'Status'] };
  assert.strictEqual(h.context.Api_applyUpdates_(h.ss, [
    { tab: 'Sessions', keyCol: 'Session_ID', key: '2026-12-20', values: { Status: 'finished' } }
  ], columns), true);
  assert.strictEqual(JSON.stringify(h.data[1]), JSON.stringify(['2026-12-20T18:00:00.000Z', 'finished']), 'datetime cell matched by date');
  assert.strictEqual(JSON.stringify(h.data[2]), JSON.stringify(['2026-12-21', 'open']), 'plain date cell untouched');
}

{
  const h = harness(['ID', 'Value'], []);
  const header = ['ID', 'Value'];
  h.context.Api_append_(h.sheet, [['A', '1']], 'Jobs', header);
  h.context.Api_append_(h.sheet, [['B', '2'], ['C', '3']], 'Jobs', header);
  h.context.Api_writeRowValues_(h.sheet, 'Jobs', header, 3, ['B', 'changed']);
  assert.strictEqual(h.writes.length, 3);
  assert.strictEqual(h.formats.length, 2);
  assert.ok(h.formats.flat().every((/** @type {string} */ notation) => {
    const parts = notation.split(',').map(Number);
    return parts[0] >= 2 && parts[0] + parts[2] - 1 <= 4;
  }));
  assert.strictEqual(JSON.stringify(h.data[2]), JSON.stringify(['B', 'changed']));
}

{
  const h = harness(['ID', 'Value'], [['A', '1'], ['B', '2'], ['C', '3'], ['D', '4'], ['E', '5']]);
  const header = ['ID', 'Value'];
  const changed = h.context.Api_writeRowBlocks_(h.sheet, 'Jobs', header, {
    2: ['A', 'changed'],
    5: ['D', 'changed']
  });
  assert.strictEqual(changed, true);
  assert.strictEqual(h.writes.length, 2);
  assert.strictEqual(h.formats.length, 1);
  assert.strictEqual(JSON.stringify(h.formats[0].map((/** @type {string} */ notation) => notation.split(',').slice(0, 3).join(',')).sort()), JSON.stringify(['2,1,1', '2,2,1', '5,1,1', '5,2,1']));
}

{
  const h = harness(['Session_ID', 'Status'], []);
  const wait = h.context.Api_batchLockWaitMs_;
  assert.strictEqual(wait([{ type: 'set_log' }], undefined), 250);
  assert.strictEqual(wait([{ type: 'body_week' }], undefined), 250);
  for (const type of ['session_start', 'session_finish', 'session_reopen', 'readiness', 'health_flag_discard']) {
    assert.strictEqual(wait([{ type }], undefined), 8000, type);
  }
  assert.strictEqual(wait([{ type: 'set_log' }, { type: 'readiness' }], undefined), 8000);
  assert.strictEqual(wait([{ type: 'readiness' }], 1234), 1234);
  assert.strictEqual(wait([{ type: 'set_log' }], 1234), 1234);
}

{
  const h = harness(['Session_ID', 'Date', 'Status', 'Rev'], [['SES1', '2026-12-22', 'open', 1]]);
  const header = ['Session_ID', 'Date', 'Status', 'Rev'];
  h.context.Api_writeRowValues_(h.sheet, 'Sessions', header, 2, ['SES1', '2026-12-22', 'finished', 2]);
  assert.strictEqual(h.formats.length, 1);
  assert.strictEqual(JSON.stringify(h.formats[0].map((/** @type {string} */ notation) => Number(notation.split(',')[1]))), JSON.stringify([1, 3]));
  h.context.Api_writeRowValues_(h.sheet, 'Sessions', header, 2, ['SES1', '2026-12-22', 'reopened', 3]);
  assert.strictEqual(h.formats.length, 1, 'text formats are cached per sheet, tab, header and row for the rest of the execution');
  assert.strictEqual(h.writes.length, 2);
}

console.log('api_write_batching_test: ok');
