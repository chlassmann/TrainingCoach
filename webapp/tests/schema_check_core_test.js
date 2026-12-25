// @ts-check
'use strict';
/** WP7/M8 schema check core tests. Usage: node tests/schema_check_core_test.js (also part of `npm test` via run_all.js) */
const assert = require('assert');
const SchemaCheckCore = require('../server/schema_check_core.js');
const ApiCore = require('../server/api_core.js');
const tabsJson = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); } }

/** Builds a sheet snapshot that fully conforms to tabs.json: every tab present, header = column names, one valid data row. */
function conformingSheet() {
  /** @type {Record<string, {header: string[], rows: any[][]}>} */ const tabs = {};
  const tabNames = tabsJson.tabs.map((t) => t.tab);
  for (const t of tabsJson.tabs) {
    const header = t.columns.map((c) => c.name);
    const row = t.columns.map((c) => (Array.isArray(c.enum) && c.enum.length ? c.enum[0] : c.req ? 'x' : ''));
    tabs[t.tab] = { header, rows: [row] };
  }
  return { tabNames, tabs };
}

test('self-consistency: a sheet built from tabs.json produces zero findings (all 37 tabs)', () => {
  const res = SchemaCheckCore.checkSchema(tabsJson.tabs, conformingSheet());
  assert.deepStrictEqual(res.findings, [], JSON.stringify(res.findings.slice(0, 3)));
  assert.strictEqual(res.total, 0);
  assert.strictEqual(res.capped, false);
});

test('every SchemaCheckCore.TYPES value exists in the tabs.json TAB-27 DataQuality Type enum', () => {
  const dq = /** @type {any} */ (tabsJson.tabs.find((t) => t.tab === 'DataQuality'));
  const typeCol = /** @type {any} */ (dq.columns.find((/** @type {any} */ c) => c.name === 'Type'));
  for (const t of SchemaCheckCore.TYPES) assert.ok(typeCol.enum.includes(t), t + ' missing in TAB-27 Type enum');
});

test('missing tab is reported once; orphan tab is reported; conforming tabs stay clean', () => {
  const sheet = conformingSheet();
  delete sheet.tabs['Config'];
  sheet.tabNames = sheet.tabNames.filter((n) => n !== 'Config');
  sheet.tabNames.push('AltTab');
  sheet.tabs['AltTab'] = { header: ['X'], rows: [['1']] };
  const res = SchemaCheckCore.checkSchema(tabsJson.tabs, sheet);
  const types = res.findings.map((f) => f.type + ':' + f.tab);
  assert.ok(types.includes('schema_missing_tab:Config'), JSON.stringify(types));
  assert.ok(types.includes('schema_orphan_tab:AltTab'), JSON.stringify(types));
  assert.strictEqual(res.findings.filter((f) => f.type === 'schema_missing_tab').length, 1);
  assert.strictEqual(res.findings.filter((f) => f.type === 'schema_orphan_tab').length, 1);
  const orphan = res.findings.find((f) => f.type === 'schema_orphan_tab');
  assert.strictEqual(orphan.rowKey, '-');
  assert.ok(orphan.rawValue.length > 0 && orphan.handling.length > 0, 'DataQuality req fields non-empty');
});

test('missing column is reported once per column (not per row); rows still checked on present columns', () => {
  const sheet = conformingSheet();
  const gyms = sheet.tabs['Gyms'];
  const nameIdx = gyms.header.indexOf('Name');
  gyms.header.splice(nameIdx, 1);
  gyms.rows.forEach((r) => r.splice(nameIdx, 1));
  gyms.rows.push(gyms.rows[0].slice()); // second data row: must NOT double the missing-column finding
  const res = SchemaCheckCore.checkSchema(tabsJson.tabs, sheet);
  const missing = res.findings.filter((f) => f.type === 'schema_missing_column' && f.tab === 'Gyms');
  assert.strictEqual(missing.length, 1, JSON.stringify(missing));
  assert.strictEqual(missing[0].field, 'Name');
});

test('enum violation flags the bad value; valid and empty optional enum cells stay clean', () => {
  const sheet = conformingSheet();
  const cfg = sheet.tabs['Config'];
  const typeIdx = cfg.header.indexOf('Type');
  cfg.rows[0][typeIdx] = 'bogus';
  cfg.rows.push(cfg.rows[0].slice());
  cfg.rows[1][typeIdx] = 'int'; // valid again
  const res = SchemaCheckCore.checkSchema(tabsJson.tabs, sheet);
  const viol = res.findings.filter((f) => f.type === 'schema_enum_violation');
  assert.strictEqual(viol.length, 1, JSON.stringify(viol));
  assert.strictEqual(viol[0].tab, 'Config');
  assert.strictEqual(viol[0].field, 'Type');
  assert.strictEqual(viol[0].rawValue, 'bogus');
  assert.strictEqual(viol[0].rowKey, cfg.rows[0][cfg.header.indexOf('Key')]);
});

test("empty required flags '(leer)'; optional empty, 0 and FALSE are not empty", () => {
  const sheet = conformingSheet();
  const cfg = sheet.tabs['Config'];
  const valueIdx = cfg.header.indexOf('Value'); // req=true
  const descIdx = cfg.header.indexOf('Description'); // req=false
  cfg.rows[0][valueIdx] = '';
  cfg.rows[0][descIdx] = '';
  cfg.rows.push(cfg.rows[0].slice());
  cfg.rows[1][valueIdx] = 0; // number zero is a value
  cfg.rows.push(cfg.rows[0].slice());
  cfg.rows[2][valueIdx] = false; // FALSE is a value
  const res = SchemaCheckCore.checkSchema(tabsJson.tabs, sheet);
  const empty = res.findings.filter((f) => f.type === 'schema_empty_required' && f.tab === 'Config' && f.field === 'Value');
  assert.strictEqual(empty.length, 1, JSON.stringify(empty));
  assert.strictEqual(empty[0].rawValue, '(leer)');
  assert.ok(!res.findings.some((f) => f.field === 'Description'), 'optional empty must not flag');
});

test('fully empty rows are skipped (formatting below the data flags nothing)', () => {
  const sheet = conformingSheet();
  const cfg = sheet.tabs['Config'];
  cfg.rows.push(new Array(cfg.header.length).fill(''));
  cfg.rows.push(new Array(cfg.header.length).fill(null));
  const res = SchemaCheckCore.checkSchema(tabsJson.tabs, sheet);
  assert.deepStrictEqual(res.findings, [], JSON.stringify(res.findings.slice(0, 3)));
});

test('composite keys join with +; parenthetical key specs are stripped; missing key column falls back to #row', () => {
  assert.deepStrictEqual(SchemaCheckCore.keyColumns('Exercise_ID+Muscle'), ['Exercise_ID', 'Muscle']);
  assert.deepStrictEqual(SchemaCheckCore.keyColumns('Set_ID (dedup Op_ID)'), ['Set_ID']);
  const tabs = [{ id: 'T1', tab: 'T', kind: 'S', key: 'A+B', columns: [
    { name: 'A', type: 'text', req: true }, { name: 'B', type: 'text', req: true }, { name: 'C', type: 'enum', req: true, enum: ['x'] }
  ] }];
  const sheet = { tabNames: ['T'], tabs: { T: { header: ['A', 'B', 'C'], rows: [['a1', 'b1', 'bad'], ['a2', '', 'x']] } } };
  const res = SchemaCheckCore.checkSchema(tabs, sheet);
  const viol = res.findings.find((f) => f.type === 'schema_enum_violation');
  assert.strictEqual(viol.rowKey, 'a1+b1');
  const empty = res.findings.find((f) => f.type === 'schema_empty_required');
  assert.strictEqual(empty.rowKey, '#3'); // B empty -> fallback sheet row number
  // key column missing from header entirely
  const sheet2 = { tabNames: ['T'], tabs: { T: { header: ['A', 'C'], rows: [['a1', 'bad']] } } };
  const res2 = SchemaCheckCore.checkSchema(tabs, sheet2);
  assert.ok(res2.findings.some((f) => f.type === 'schema_missing_column' && f.field === 'B'));
  assert.strictEqual(res2.findings.find((f) => f.type === 'schema_enum_violation').rowKey, '#2');
});

test('planAppends dedups still-open findings, re-flags resolved ones, builds valid DataQuality rows', () => {
  const tabs = [{ id: 'T1', tab: 'T', kind: 'S', key: 'A', columns: [
    { name: 'A', type: 'text', req: true }, { name: 'C', type: 'enum', req: true, enum: ['x'] }
  ] }];
  const sheet = { tabNames: ['T'], tabs: { T: { header: ['A', 'C'], rows: [['a1', 'bad'], ['a2', 'worse']] } } };
  const res = SchemaCheckCore.checkSchema(tabs, sheet);
  assert.strictEqual(res.findings.length, 2);
  const k0 = res.findings[0].key;
  const plan = SchemaCheckCore.planAppends(res.findings, [k0], '2026-12-21T10:00:00');
  assert.strictEqual(plan.skipped, 1);
  assert.strictEqual(plan.rows.length, 1);
  const row = plan.rows[0];
  assert.strictEqual(row.Tab, 'T');
  assert.strictEqual(row.Row_Key, 'a2');
  assert.strictEqual(row.Field, 'C');
  assert.strictEqual(row.Type, 'schema_enum_violation');
  assert.strictEqual(row.Raw_Value, 'worse');
  assert.strictEqual(row.Status, 'open');
  assert.strictEqual(row.Ts, '2026-12-21T10:00:00');
  assert.ok(/^DQ-[0-9a-f]{12}$/.test(row.DQ_ID), row.DQ_ID);
  assert.ok(row.Handling.length > 0);
  // re-run with nothing open: both appended, distinct DQ_IDs, stable keys
  const plan2 = SchemaCheckCore.planAppends(res.findings, [], '2026-12-21T10:05:00');
  assert.strictEqual(plan2.rows.length, 2);
  assert.notStrictEqual(plan2.rows[0].DQ_ID, plan2.rows[1].DQ_ID);
  assert.strictEqual(SchemaCheckCore.findingKey(row.Type, row.Tab, row.Row_Key, row.Field, row.Raw_Value), res.findings[1].key);
});

test('planAppends never re-flags a finding whose DataQuality row is Status ignored (live bug 24.12.2026: 244 legacy ChangeLog rows were resolved, then re-opened by the next check, every run)', () => {
  const tabs = [{ id: 'T1', tab: 'T', kind: 'S', key: 'A', columns: [
    { name: 'A', type: 'text', req: true }, { name: 'C', type: 'enum', req: true, enum: ['x'] }
  ] }];
  const sheet = { tabNames: ['T'], tabs: { T: { header: ['A', 'C'], rows: [['a1', 'bad'], ['a2', 'worse']] } } };
  const res = SchemaCheckCore.checkSchema(tabs, sheet);
  const plan = SchemaCheckCore.planAppends(res.findings, [], '2026-12-21T10:00:00', [res.findings[0].key]);
  assert.strictEqual(plan.rows.length, 1, 'the ignored finding is not appended');
  assert.strictEqual(plan.rows[0].Row_Key, 'a2');
  assert.strictEqual(plan.skipped, 1);
  assert.strictEqual(SchemaCheckCore.planAppends(res.findings, [], '2026-12-21T10:00:00').rows.length, 2, 'no ignored keys: unchanged behaviour (a resolved finding may be flagged again)');
  assert.strictEqual(SchemaCheckCore.planAppends(res.findings, [res.findings[0].key], '2026-12-21T10:00:00', [res.findings[0].key]).skipped, 1, 'open + ignored key counts once');
});

test('findings are capped at MAX_FINDINGS while total counts everything', () => {
  const tabs = [{ id: 'T1', tab: 'T', kind: 'S', key: 'A', columns: [
    { name: 'A', type: 'text', req: true }, { name: 'C', type: 'enum', req: true, enum: ['x'] }
  ] }];
  const rows = [];
  for (let i = 0; i < SchemaCheckCore.MAX_FINDINGS + 50; i++) rows.push(['k' + i, 'bad' + i]);
  const res = SchemaCheckCore.checkSchema(tabs, { tabNames: ['T'], tabs: { T: { header: ['A', 'C'], rows } } });
  assert.strictEqual(res.findings.length, SchemaCheckCore.MAX_FINDINGS);
  assert.strictEqual(res.total, SchemaCheckCore.MAX_FINDINGS + 50);
  assert.strictEqual(res.capped, true);
});

test('cellText: null/undefined empty, Date as ISO, 0 and FALSE are values, trimming', () => {
  assert.strictEqual(SchemaCheckCore.cellText(null), '');
  assert.strictEqual(SchemaCheckCore.cellText(undefined), '');
  assert.strictEqual(SchemaCheckCore.cellText(0), '0');
  assert.strictEqual(SchemaCheckCore.cellText(false), 'false');
  assert.strictEqual(SchemaCheckCore.cellText('  x  '), 'x');
  assert.strictEqual(SchemaCheckCore.cellText(new Date(Date.UTC(2026, 11, 21))), '2026-12-21T00:00:00.000Z');
});

test('review #1/#8: dedup key survives the safeText apostrophe round-trip (either read-back world)', () => {
  // Every DataQuality cell is written through ApiCore.safeText (formula guard: leading = + - @ TAB CR get an
  // apostrophe). Depending on Sheets, the read-back Raw_Value either equals the original value (escape consumed)
  // or safeText(value) (apostrophe returned). findingKey normalizes leading apostrophes on both sides, so the
  // rebuilt key must equal the original key in both worlds — otherwise every such finding re-reports each run.
  const vals = ['-5', '=x', '+1', '@y', '\tTab', '\rCR', 'normal', "'genuine", "''double"];
  for (const v of vals) {
    const kOrig = SchemaCheckCore.findingKey('schema_enum_violation', 'T', 'r1', 'C', v);
    const kSafe = SchemaCheckCore.findingKey('schema_enum_violation', 'T', 'r1', 'C', ApiCore.safeText(v));
    assert.strictEqual(kSafe, kOrig, 'key mismatch for ' + JSON.stringify(v) + ' vs safeText ' + JSON.stringify(ApiCore.safeText(v)));
  }
  // end-to-end: finding -> safeText write -> read-back -> rebuilt key must match the finding key
  const res = SchemaCheckCore.checkSchema([{ id: 'T1', tab: 'T', kind: 'S', key: 'A', columns: [
    { name: 'A', type: 'text', req: true }, { name: 'C', type: 'enum', req: true, enum: ['x'] }
  ] }], { tabNames: ['T'], tabs: { T: { header: ['A', 'C'], rows: [['a1', '-5']] } } });
  assert.strictEqual(res.findings.length, 1);
  const f = res.findings[0];
  assert.strictEqual(f.rawValue, '-5');
  const written = ApiCore.safeText(f.rawValue); // what the Raw_Value cell receives
  assert.strictEqual(written, "'-5");
  const rebuilt = SchemaCheckCore.findingKey(f.type, f.tab, f.rowKey, f.field, written); // adapter rebuilds from the read cell
  assert.strictEqual(rebuilt, f.key, 'dedup key must survive write + read-back');
});

test('review #4: #-fallback row key honors the snapshot firstRow (tail window need not start at row 2)', () => {
  const tabs = [{ id: 'T1', tab: 'T', kind: 'S', key: 'A', columns: [
    { name: 'A', type: 'text', req: true }, { name: 'C', type: 'enum', req: true, enum: ['x'] }
  ] }];
  // key column A missing from the header; read window starts at sheet row 50001 (huge tab, tail window)
  const res = SchemaCheckCore.checkSchema(tabs, { tabNames: ['T'], tabs: { T: { header: ['C'], rows: [['bad']], firstRow: 50001 } } });
  assert.strictEqual(res.findings.find((f) => f.type === 'schema_enum_violation').rowKey, '#50001');
  // without firstRow the default stays sheet row 2 (window from the top)
  const res2 = SchemaCheckCore.checkSchema(tabs, { tabNames: ['T'], tabs: { T: { header: ['C'], rows: [['bad']] } } });
  assert.strictEqual(res2.findings.find((f) => f.type === 'schema_enum_violation').rowKey, '#2');
});

test('P4 planResolutions resolves exactly the open schema_* rows whose finding no longer reproduces', () => {
  // fresh run reproduces ONLY the finding of DQ-2 (Row_Key 'y'); the caller contract: capped runs are not passed in at all
  const fkY = SchemaCheckCore.findingKey('schema_empty_required', 'T', 'y', 'A', '(leer)');
  const fresh = [{ key: fkY, type: 'schema_empty_required', tab: 'T', rowKey: 'y', field: 'A', rawValue: '(leer)' }];
  const openRows = [
    { DQ_ID: 'DQ-1', Status: 'open', Type: 'schema_empty_required', Tab: 'T', Row_Key: 'x', Field: 'A', Raw_Value: '(leer)' }, // stale (fixed) -> resolved
    { DQ_ID: 'DQ-2', Status: 'open', Type: 'schema_empty_required', Tab: 'T', Row_Key: 'y', Field: 'A', Raw_Value: '(leer)' }, // still reproduces -> stays open
    { DQ_ID: 'DQ-3', Status: 'resolved', Type: 'schema_orphan_tab', Tab: 'X', Row_Key: '-', Field: '-', Raw_Value: '(Tab nicht in tabs.json)' }, // not open -> untouched
    { DQ_ID: 'DQ-4', Status: 'open', Type: 'weight_unparsed', Tab: 'Sets', Row_Key: 's', Field: 'Weight_Raw', Raw_Value: 'x' } // not a schema_* finding -> untouched
  ];
  const out = SchemaCheckCore.planResolutions(fresh, openRows, 'note');
  assert.deepStrictEqual(out, [{ DQ_ID: 'DQ-1', Handling: 'note' }]);
  // empty findings = nothing reproduces = everything open resolves (an uncapped clean sheet); the capped-run guard is the caller's
  assert.deepStrictEqual(SchemaCheckCore.planResolutions([], [openRows[0]], 'note'), [{ DQ_ID: 'DQ-1', Handling: 'note' }]);
});

if (failed) { console.log(failed + ' schema_check_core test(s) failed'); process.exit(1); }
console.log('schema_check_core_test: all passed');
