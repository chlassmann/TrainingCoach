'use strict';
// Run: node webapp/schema/test_schema.js  (no dependencies)
const fs = require('fs');
const path = require('path');
const assert = require('assert');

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

test('docs/webapp/sheet_schema_for_gemini.md is up to date (run node webapp/schema/export_for_gemini.js)', () => {
  const { render, OUT } = require('./export_for_gemini.js');
  const have = fs.readFileSync(OUT, 'utf8').replace(/\r\n/g, '\n');
  assert.strictEqual(have, render(schema) + '\n', 'stale: regenerate the Gemini schema export');
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); } // final gate: tests added after the first gate must fail the run too
console.log('\nall tests passed');
