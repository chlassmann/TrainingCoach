// @ts-check
'use strict';
/**
 * Enum consistency guard — duplicated enumerations pinned together, so a change in one copy
 * fails `npm test` until every copy is updated (drift audit 30.11.2026: same failure class as the
 * unreachable Ausblick tab — code exists, a stale parallel copy silently drops it).
 * Pinned today:
 * - SESSION_TYPES values across 7 copies under 3 different names: server/api_core.js + server/proposal_core.js +
 *   client/runner.js + client/outlook.js (SESSION_TYPES), server/Api_outlook.gs (API_OUT_SESSION_TYPES),
 *   server/agents_core.js (PLAN_TYPES), client/screens.js (RETRO_TYPES, [value,label] pairs).
 * - client/screens.js KIND_DE covers exactly server/proposal_core.js KINDS: every proposal kind has a German
 *   label (a new kind without label falls back to the generic 'Vorschlag' — that gap is how drift starts).
 * Usage: node tests/enum_consistency_guard_test.js (also part of `npm test`)
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

/** @param {string} at @returns {string} */
const read = (at) => fs.readFileSync(path.join(__dirname, '..', at), 'utf8');

/** @param {string} src @param {string} name @param {string} file @returns {string[]} the values of the `var <name> = ['a', 'b']` literal */
function list(src, name, file) {
  const m = new RegExp('var ' + name + ' = \\[([^\\]]*)\\];').exec(src);
  assert.ok(m, file + ': var ' + name + ' literal found');
  /** @type {string[]} */ const vals = [];
  let v; const re = /'([^']*)'/g;
  while ((v = re.exec(m[1]))) vals.push(v[1]);
  assert.ok(vals.length, file + ': ' + name + ' has entries');
  return vals;
}

/** @param {string} src @param {string} name @param {string} file @returns {string[]} the first element of each ['value', 'label'] pair */
function pairFirsts(src, name, file) {
  const m = new RegExp('var ' + name + ' = \\[([\\s\\S]*?)\\];').exec(src);
  assert.ok(m, file + ': var ' + name + ' literal found');
  /** @type {string[]} */ const vals = [];
  let v; const re = /\['([^']+)',\s*'([^']+)'\]/g;
  while ((v = re.exec(m[1]))) vals.push(v[1]);
  assert.ok(vals.length, file + ': ' + name + ' has entries');
  return vals;
}

/** @param {string} src @param {string} name @param {string} file @returns {string[]} the keys of the `var <name> = { k: 'v', ... }` literal */
function keys(src, name, file) {
  const m = new RegExp('var ' + name + ' = \\{([^\\}]*)\\};').exec(src);
  assert.ok(m, file + ': var ' + name + ' literal found');
  /** @type {string[]} */ const ks = [];
  let k; const re = /([a-z_]+):/g;
  while ((k = re.exec(m[1]))) ks.push(k[1]);
  assert.ok(ks.length, file + ': ' + name + ' has entries');
  return ks;
}

const apiCore = read('server/api_core.js');
const proposalCore = read('server/proposal_core.js');
const agentsCore = read('server/agents_core.js');
const apiOutlook = read('server/Api_outlook.gs');
const runner = read('client/runner.js');
const outlook = read('client/outlook.js');
const screens = read('client/screens.js');

const SESSION_COPIES = [
  ['server/api_core.js', list(apiCore, 'SESSION_TYPES', 'server/api_core.js')],
  ['server/proposal_core.js', list(proposalCore, 'SESSION_TYPES', 'server/proposal_core.js')],
  ['server/agents_core.js', list(agentsCore, 'PLAN_TYPES', 'server/agents_core.js')],
  ['server/Api_outlook.gs', list(apiOutlook, 'API_OUT_SESSION_TYPES', 'server/Api_outlook.gs')],
  ['client/runner.js', list(runner, 'SESSION_TYPES', 'client/runner.js')],
  ['client/outlook.js', list(outlook, 'SESSION_TYPES', 'client/outlook.js')],
  ['client/screens.js', pairFirsts(screens, 'RETRO_TYPES', 'client/screens.js')]
];

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (err) { failed++; console.log('FAIL ' + name + '\n  ' + (err && (/** @type {Error} */ (err)).stack || err)); } }

test('SESSION_TYPES: all 7 copies carry the same values in the same order (names differ: SESSION_TYPES / PLAN_TYPES / API_OUT_SESSION_TYPES / RETRO_TYPES)', () => {
  const ref = SESSION_COPIES[0][1];
  assert.ok(ref.length >= 2, 'reference copy has entries');
  SESSION_COPIES.slice(1).forEach(([file, vals]) => assert.deepStrictEqual(vals, ref, file + ' drifts from ' + SESSION_COPIES[0][0]));
});

test('KIND_DE: client labels cover exactly the server KINDS — every proposal kind has a German inbox label', () => {
  assert.deepStrictEqual(keys(screens, 'KIND_DE', 'client/screens.js').sort(), list(proposalCore, 'KINDS', 'server/proposal_core.js').sort());
});

if (failed) { console.log(failed + ' guard check(s) failed'); process.exit(1); }
console.log('enum_consistency_guard: all passed');
