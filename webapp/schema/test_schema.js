'use strict';
// Run: node webapp/schema/test_schema.js  (no dependencies)
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { ensureGrid_, planSchema, TEXT_FORMAT_TYPES, HEADER_PROTECTION_DESC } = require('./createSchema.js');

const schema = JSON.parse(fs.readFileSync(path.join(__dirname, 'tabs.json'), 'utf8'));
const doc = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'webapp', '02-data-model.md'), 'utf8').split(/\r?\n/);

let failed = 0;
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + e.message); }
}

// ---- parse 02 ----
function splitTopLevel(s, sep) {
  const parts = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === sep && depth === 0) { parts.push(cur); cur = ''; } else cur += ch;
  }
  parts.push(cur);
  return parts;
}
const TYPE_WORDS = ['int', 'text', 'num', 'bool', 'date', 'ts', 'id', 'json', 'enum'];

function parseDoc() {
  const overview = {};
  for (const l of doc) {
    const m = /^\|\s*(TAB-\d+)\s*\|\s*([A-Za-z0-9_-]+)\s*\|\s*([ESUV])\s*\|\s*([^|]+?)\s*\|/.exec(l);
    if (m) overview[m[1]] = { tab: m[2], kind: m[3], key: m[4] };
  }
  const tabs = {};
  let cur = null;
  for (const l of doc) {
    const h = /^### (TAB-\d+) ([A-Za-z0-9_-]+)/.exec(l);
    if (h) { cur = { id: h[1], tab: h[2], names: [], enums: {}, tableMode: false, inlineDone: false }; tabs[h[1]] = cur; continue; }
    if (/^## /.test(l) || /^### /.test(l)) { cur = null; continue; }
    if (!cur) continue;
    if (l.startsWith('|')) {
      const cells = l.split(/(?<!\\)\|/).slice(1, -1).map((c) => c.trim());
      if (cells[0] === 'Column') { cur.tableMode = true; continue; }
      if (/^-+$/.test(cells[0].replace(/\s/g, '')) || !cur.tableMode) continue;
      const names = cells[0].replace(/`/g, '').split(' / ').map((s) => s.trim());
      cur.names.push(...names);
      const types = cells[1].replace(/\\\|/g, '|').split(' / ').map((s) => s.trim());
      if (types.length === names.length) {
        names.forEach((n, i) => { const m = /^enum\((.*)\)$/.exec(types[i]); if (m) cur.enums[n] = m[1].split('|'); });
      } else if (types.length === 1) {
        names.forEach((n) => { const m = /^enum\((.*)\)$/.exec(types[0]); if (m) cur.enums[n] = m[1].split('|'); });
      }
      continue;
    }
    if (!cur.tableMode && !cur.inlineDone) {
      const m = /Columns(\s*\([^)]*\))?\s*:/.exec(l);
      if (!m) continue;
      cur.inlineDone = true;
      const rest = l.slice(m.index + m[0].length);
      for (const seg0 of splitTopLevel(rest, ';')) {
        const seg = seg0.trim();
        const nm = /^`([^`]+)`((?:\s*\/\s*`[^`]+`)*)/.exec(seg);
        if (!nm) break;
        const names = [nm[1]];
        (nm[2].match(/`([^`]+)`/g) || []).forEach((x) => names.push(x.replace(/`/g, '')));
        cur.names.push(...names);
        // extra "`Name` type" pairs inside one segment (e.g. "`Source_Ref`/`Title` text, `Year` int, req")
        const tail = seg.slice(nm[0].length);
        for (const part of splitTopLevel(tail, ',').slice(1)) {
          const pm = /^\s*`([A-Za-z_]\w*)`\s+(\w+)/.exec(part);
          if (pm && TYPE_WORDS.indexOf(pm[2].replace(/\(.*/, '')) >= 0) cur.names.push(pm[1]);
        }
        // enums of the first name(s)
        const em = /\benum\(([^)]*)\)/.exec(tail);
        if (em && names.length === 1) cur.enums[names[0]] = em[1].split('|');
      }
    }
  }
  return { overview, tabs };
}

const parsed = parseDoc();
const byId = {};
schema.tabs.forEach((t) => { byId[t.id] = t; });

test('tab count is 36 in tabs.json and in 02 (34 schema tabs, D209: WeekPlan added; + 2 ui tabs; P4: Profile/WeekOverride/PlanHorizon removed, P5: ModelCatalog added, LLM-Modelle retired, D206: HorizonTargets removed)', () => {
  assert.strictEqual(schema.tabs.length, 36);
  assert.strictEqual(schema.tabs.filter((t) => t.kind === 'S' || t.kind === 'E').length, 34);
  assert.strictEqual(schema.tabs.filter((t) => t.kind === 'U' || t.kind === 'V').length, 2);
  assert.strictEqual(Object.keys(parsed.tabs).length, 36);
  assert.strictEqual(Object.keys(parsed.overview).length, 36);
});

test('tab ids are unique, ascending TAB-xx; removed ids TAB-02/09/10/34/39 stay retired (never reused); names unique', () => {
  schema.tabs.forEach((t, i) => {
    assert.ok(/^TAB-\d\d$/.test(t.id), t.id + ' format');
    if (i) assert.ok(t.id > schema.tabs[i - 1].id, t.id + ' ascending');
  });
  assert.ok(!schema.tabs.some((t) => ['TAB-02', 'TAB-09', 'TAB-10', 'TAB-34', 'TAB-39'].includes(t.id)), 'retired ids must not come back');
  assert.strictEqual(new Set(schema.tabs.map((t) => t.tab)).size, 36);
});

test('tab name, kind and key equal the overview table of 02', () => {
  for (const t of schema.tabs) {
    const o = parsed.overview[t.id];
    assert.ok(o, t.id + ' missing in overview');
    assert.strictEqual(t.tab, o.tab, t.id + ' name');
    assert.strictEqual(t.kind, o.kind, t.id + ' kind');
    assert.strictEqual(t.key.replace(/`/g, ''), o.key.replace(/`/g, ''), t.id + ' key');
    assert.strictEqual(parsed.tabs[t.id].tab, t.tab, t.id + ' section title');
  }
});

test('header names per tab equal the doc (Rev appended on S tabs; ui/view tabs carry no columns)', () => {
  for (const t of schema.tabs) {
    if (t.kind === 'U' || t.kind === 'V') { // P4: app/user-managed, no schema columns
      assert.deepStrictEqual(t.columns, [], t.id + ' ' + t.tab + ' must stay column-free');
      continue;
    }
    const docNames = parsed.tabs[t.id].names.slice();
    assert.ok(docNames.length > 0, t.id + ' no columns parsed from doc');
    if (t.kind === 'S') docNames.push('Rev');
    assert.deepStrictEqual(t.columns.map((c) => c.name), docNames, t.id + ' ' + t.tab);
  }
});

test('Rev rule: last column on every S tab (int, req), absent on E tabs', () => {
  for (const t of schema.tabs) {
    const names = t.columns.map((c) => c.name);
    if (t.kind === 'S') {
      assert.strictEqual(names[names.length - 1], 'Rev', t.tab);
      assert.strictEqual(names.filter((n) => n === 'Rev').length, 1, t.tab);
      assert.strictEqual(t.columns[names.length - 1].type, 'int');
      assert.strictEqual(t.columns[names.length - 1].req, true);
    } else assert.ok(!names.includes('Rev'), t.tab + ' must not have Rev');
  }
});

test('no duplicate column names, ASCII Snake_Case, every column has a known type', () => {
  const types = ['text', 'int', 'num', 'bool', 'date', 'ts', 'enum', 'json', 'id'];
  for (const t of schema.tabs) {
    const names = t.columns.map((c) => c.name);
    assert.strictEqual(new Set(names).size, names.length, t.tab + ' duplicate column');
    t.columns.forEach((c) => {
      assert.ok(/^[A-Za-z][A-Za-z0-9_]*$/.test(c.name), t.tab + '.' + c.name);
      assert.ok(types.includes(c.type), t.tab + '.' + c.name + ' type ' + c.type);
      assert.strictEqual(typeof c.req, 'boolean');
      assert.strictEqual(c.type === 'enum', Array.isArray(c.enum), t.tab + '.' + c.name + ' enum list');
    });
  }
});

test('enum values equal the doc where the doc states them', () => {
  let checked = 0;
  for (const t of schema.tabs) {
    const d = parsed.tabs[t.id].enums;
    for (const [n, vals] of Object.entries(d)) {
      const c = t.columns.find((x) => x.name === n);
      if (!c) continue;
      assert.deepStrictEqual(c.enum, vals, t.tab + '.' + n);
      checked++;
    }
  }
  assert.ok(checked >= 40, 'only ' + checked + ' enums compared');
});

test('required enum columns named in MIG-05 exist with the expected tabs', () => {
  const find = (tab, col) => byId[tab].columns.find((c) => c.name === col);
  assert.deepStrictEqual(find('TAB-13', 'Granularity').enum, ['set', 'legacy_exercise']);
  assert.deepStrictEqual(find('TAB-06', 'Role').enum, ['direct', 'indirect']);
  assert.ok(find('TAB-05', 'Equipment_Type').enum.includes('kettlebell'));
  ['TAB-11', 'TAB-12'].forEach((id) => assert.ok(find(id, 'Session_Type').enum.includes('FullBody')));
  assert.deepStrictEqual(find('TAB-13', 'Weight_Parse').enum, ['ok', 'text', 'multi', 'empty', 'negative']);
});

// ---- fake sheet model: planner idempotency ----
function emptyModel() { return {}; }
function applyOps(model, ops) {
  for (const o of ops) {
    let s = model[o.tab];
    if (o.op === 'create_tab') { model[o.tab] = { exists: true, headers: [], frozenRows: 0, validations: {}, textCols: [], headerProtected: false }; continue; }
    if (!s) throw new Error('op on missing tab ' + o.tab);
    if (o.op === 'write_headers') s.headers = o.headers.slice();
    else if (o.op === 'freeze') s.frozenRows = o.rows;
    else if (o.op === 'validation') s.validations[o.column] = o.values.slice();
    else if (o.op === 'text_format') s.textCols.push(o.column);
    else if (o.op === 'protect_header') s.headerProtected = true;
    else throw new Error('unknown op ' + o.op);
  }
}

test('first run on an empty spreadsheet creates all 34 schema tabs (ui/view tabs are never created)', () => {
  const m = emptyModel();
  const p = planSchema(schema, m);
  assert.strictEqual(p.errors.length, 0);
  assert.strictEqual(p.ops.filter((o) => o.op === 'create_tab').length, 34);
  assert.strictEqual(p.ops.filter((o) => o.op === 'write_headers').length, 34);
  assert.strictEqual(p.ops.filter((o) => o.op === 'freeze').length, 34);
  assert.strictEqual(p.ops.filter((o) => o.op === 'protect_header').length, 34);
  assert.ok(!p.ops.some((o) => ['Start', 'Wochenstatus', 'LLM-Modelle'].includes(o.tab)), 'ui/view tabs must stay untouched');
  const enumCols = schema.tabs.reduce((n, t) => n + t.columns.filter((c) => c.type === 'enum').length, 0);
  assert.strictEqual(p.ops.filter((o) => o.op === 'validation').length, enumCols);
  assert.ok(p.ops.some((o) => o.op === 'text_format' && o.tab === 'Sets' && o.column === 'Weight_Raw'));
});

test('second run plans zero operations (idempotent)', () => {
  const m = emptyModel();
  applyOps(m, planSchema(schema, m).ops);
  const p2 = planSchema(schema, m);
  assert.deepStrictEqual(p2.ops, []);
  assert.deepStrictEqual(p2.errors, []);
  assert.deepStrictEqual(p2.diffs, []);
  assert.strictEqual(HEADER_PROTECTION_DESC.length > 0 && TEXT_FORMAT_TYPES.includes('text'), true);
});

test('header mismatch is an error and the tab is not touched', () => {
  const m = emptyModel();
  applyOps(m, planSchema(schema, m).ops);
  m.Sets.headers[3] = 'Wrong_Name';
  m.Sets.frozenRows = 0; // would normally be repaired, but the tab must stay untouched
  const p = planSchema(schema, m);
  assert.strictEqual(p.errors.length, 1);
  assert.strictEqual(p.errors[0].type, 'header_mismatch');
  assert.strictEqual(p.errors[0].tab, 'Sets');
  assert.ok(!p.ops.some((o) => o.tab === 'Sets'), 'no op may target the mismatching tab');
  assert.ok(!p.ops.some((o) => o.op === 'write_headers'), 'headers never overwritten');
});

test('extra trailing columns are a diff, not an error and not an op', () => {
  const m = emptyModel();
  applyOps(m, planSchema(schema, m).ops);
  m.Config.headers.push('Hand_Added');
  const p = planSchema(schema, m);
  assert.deepStrictEqual(p.ops, []);
  assert.deepStrictEqual(p.errors, []);
  assert.deepStrictEqual(p.diffs, [{ tab: 'Config', type: 'extra_columns', columns: ['Hand_Added'] }]);
});

test('partial drift is repaired with only the missing ops, then stable', () => {
  const m = emptyModel();
  applyOps(m, planSchema(schema, m).ops);
  delete m.Sets.validations.Granularity;
  m.Sets.headerProtected = false;
  m.Gyms.frozenRows = 0;
  m.Sessions.textCols = m.Sessions.textCols.filter((c) => c !== 'Session_Type_Raw');
  const p = planSchema(schema, m);
  assert.deepStrictEqual(p.ops.map((o) => o.op + ':' + o.tab + ':' + (o.column || '')).sort(), [
    'freeze:Gyms:', 'protect_header:Sets:', 'text_format:Sessions:Session_Type_Raw', 'validation:Sets:Granularity'
  ]);
  applyOps(m, p.ops);
  assert.deepStrictEqual(planSchema(schema, m).ops, []);
});

test('a blank row 1 on an existing tab gets headers written', () => {
  const m = { Config: { exists: true, headers: ['', ''], frozenRows: 1, validations: {}, textCols: [], headerProtected: true } };
  const p = planSchema(schema, m);
  assert.ok(p.ops.some((o) => o.op === 'write_headers' && o.tab === 'Config'));
  assert.ok(!p.ops.some((o) => o.op === 'create_tab' && o.tab === 'Config'));
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); }
test('ensureGrid_ grows a 26-column, 1-row grid to fit the 42-column Sets tab', () => {
  const g = { c: 26, r: 1 };
  const sh = { getMaxColumns: () => g.c, getMaxRows: () => g.r,
    insertColumnsAfter: (a, n) => { assert.strictEqual(a, g.c); g.c += n; },
    insertRowsAfter: (a, n) => { assert.strictEqual(a, g.r); g.r += n; } };
  ensureGrid_(sh, 42, 2);
  assert.strictEqual(g.c, 42); assert.strictEqual(g.r, 2);
  ensureGrid_(sh, 42, 2); assert.strictEqual(g.c, 42);
});

test('colLetter_ builds A1 column letters', () => {
  const { colLetter_ } = require('./createSchema.js');
  assert.deepStrictEqual([1, 26, 27, 39, 41, 42, 52, 53].map(colLetter_), ['A', 'Z', 'AA', 'AM', 'AO', 'AP', 'AZ', 'BA']);
});

test('spotCheck_ skips app-managed U/V tabs (verifySchema must not flag Start/Wochenstatus as missing)', () => {
  const { spotCheck_ } = require('./createSchema.js');
  const sch = { tabs: [
    { tab: 'A', kind: 'E', columns: [{ name: 'X' }, { name: 'Y' }] },
    { tab: 'Start', kind: 'U', columns: [] },
    { tab: 'Wochenstatus', kind: 'U', columns: [] },
    { tab: 'View1', kind: 'V', columns: [] }] };
  const sheet = (hdr, frozen) => ({ getRange: () => ({ getValues: () => [hdr] }), getFrozenRows: () => frozen });
  let r = spotCheck_(sch, (n) => (n === 'A' ? sheet(['X', 'Y'], 1) : null));
  assert.deepStrictEqual(r.bad, []);
  assert.strictEqual(r.tabsInSchema, 1);
  r = spotCheck_(sch, (n) => (n === 'A' ? sheet(['X', 'Z'], 0) : null));
  assert.deepStrictEqual(r.bad, ['A: header differs', 'A: row 1 not frozen']);
  r = spotCheck_(sch, () => null);
  assert.deepStrictEqual(r.bad, ['A: missing']);
});

test('docs/webapp/sheet_schema_for_gemini.md is up to date (run node webapp/schema/export_for_gemini.js)', () => {
  const { render, OUT } = require('./export_for_gemini.js');
  const have = fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
  assert.strictEqual(have, render(schema) + '\n', 'stale: regenerate the Gemini schema export');
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); } // final gate: tests added after the first gate must fail the run too
console.log('\nall tests passed');
