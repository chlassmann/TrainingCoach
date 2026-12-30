// @ts-check
'use strict';
/**
 * D208 regression (26.12.2026): the Config seed `plan.unit_groups` (migration/import_history.py, same value as the live sheet)
 * must name the muscles the catalogue really uses. The first seed said "Back" while the live MuscleGroups tab has Lats/Upper Back,
 * and the catalogue snapshot (catalog_data.gs) tags rows/pulldowns with direct "Back": a unit list missing a catalogue name
 * silently drops every exercise of that muscle from template-free days of the unit.
 * Property: every direct muscle of a mapped catalogue exercise is in at least one unit's explicit list (not only "*").
 * Usage: node tests/config_unit_groups_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); } }

const seed = fs.readFileSync(path.join(__dirname, '..', '..', 'migration', 'import_history.py'), 'utf8');
// the JSON sits in a single-quoted Python literal (no ' or \ inside); if that ever changes this match fails loudly in the first test
const m = /\("plan\.unit_groups", '([^']*)'/.exec(seed);
const catSrc = fs.readFileSync(path.join(__dirname, '..', 'catalog_data.gs'), 'utf8');
const cat = JSON.parse(catSrc.slice(catSrc.indexOf('{'), catSrc.lastIndexOf('}') + 1));

test('seed has plan.unit_groups as JSON', () => { assert.ok(m, 'plan.unit_groups row in import_history.py'); JSON.parse(/** @type {RegExpExecArray} */ (m)[1]); });
test('every direct catalogue muscle belongs to at least one explicit unit list (no muscle only reachable through "*")', () => {
  const ug = JSON.parse(/** @type {RegExpExecArray} */ (m)[1]);
  /** @type {Set<string>} */ const listed = new Set();
  Object.values(ug).forEach((v) => { if (Array.isArray(v)) v.forEach((x) => listed.add(String(x))); });
  /** @type {Set<string>} */ const direct = new Set();
  (cat.muscles || []).forEach((/** @type {any[]} */ r) => { if (r[2] === 'direct') direct.add(String(r[1])); });
  assert.ok(direct.size > 5, 'catalogue muscles read: ' + direct.size);
  const ALL_ONLY = ['Abs']; // user decision 26.12.2026: Abs only on Full Body / Gaps days ("*")
  const missing = [...direct].filter((x) => !listed.has(x) && !ALL_ONLY.includes(x)).sort();
  assert.deepStrictEqual(missing, [], 'catalogue muscles in no unit list: ' + missing.join(', '));
});

test('the Gemini prompt carries the same plan.unit_groups JSON as the seed (doc cannot drift)', () => {
  const doc = fs.readFileSync(path.join(__dirname, '..', '..', 'docs', 'webapp', 'sheet-prompts', 'gemini-d207-d208-split-2026-12-26.md'), 'utf8');
  const json = /** @type {RegExpExecArray} */ (m)[1];
  assert.ok(doc.split('`' + json + '`').length - 1 >= 2, 'seed JSON appears in the correction block and in Part 2');
});

if (failed) { console.log(failed + ' failed'); process.exit(1); } else console.log('config_unit_groups_test: ok');
