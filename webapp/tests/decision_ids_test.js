// @ts-check
'use strict';

/**
 * Guard test (CLAUDE.md pitfall "Entscheidungs-ID doppelt vergeben"): every D-ID in docs/webapp/decided_rules.md
 * is vergeben exactly once. Only table rows (`| D123 | ...`) count as ID assignments; in-text references (D50 etc.)
 * are cross-references, not assignments. Usage: node tests/decision_ids_test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}

/** @param {string} src @returns {string[]} the D-IDs of all decision rows, in file order */
function decisionIds(src) {
  /** @type {string[]} */
  const ids = [];
  for (const line of src.split(/\r?\n/)) {
    const m = /^\|\s*(D\d+)\s*\|/.exec(line);
    if (m) ids.push(m[1]);
  }
  return ids;
}

test('test_decision_ids_are_unique: each D-ID appears exactly once as a table row in decided_rules.md', () => {
  const file = path.join(__dirname, '..', '..', 'docs', 'webapp', 'decided_rules.md');
  const ids = decisionIds(fs.readFileSync(file, 'utf8'));
  assert.ok(ids.length >= 100, 'expected at least 100 decision rows, parsed ' + ids.length + ' (parser broken?)');
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {string[]} */
  const dups = [];
  for (const id of ids) { if (seen.has(id)) dups.push(id); seen.add(id); }
  assert.deepStrictEqual(dups, [], 'duplicate D-ID(s) in decided_rules.md: ' + dups.join(', ') + ' — take the next free ID per grep, never reuse one');
});

test('test_decision_ids_test detects a duplicate (parser is not vacuous)', () => {
  const dup = decisionIds('| D1 | 01.01.2026 | a |\n| D2 | 02.01.2026 | b |\n| D1 | 03.01.2026 | c |\ntext mentioning D9 is no row |\n');
  assert.deepStrictEqual(dup, ['D1', 'D2', 'D1']);
  assert.strictEqual(new Set(dup).size, 2);
});

if (failed) { console.error(failed + ' decision_ids test(s) FAILED'); process.exit(1); }
console.log('all decision_ids tests passed');
