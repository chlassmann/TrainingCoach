// @ts-check
'use strict';
/**
 * MIG-22 golden runner. Runs every case in golden/hand_written/*.json against webapp/rules/<function>.js.
 * tests/dispatch.js holds the test-only dispatcher per function (case format -> output shape);
 * rule logic itself has the signature fn(input, params) (D67) and ships no test code.
 * Assertion conventions: see "conventions" in each golden file.
 * Usage: node webapp/tests/run_goldens.js [function ...]
 */
const fs = require('fs');
const path = require('path');
const dispatch = require('./dispatch.js');

const DIR = path.join(__dirname, 'golden', 'hand_written');
const EPS = 1e-6;
const SKIP = new Set(['blocked', 'deferred_v2']);

/** @param {any} v @returns {boolean} */
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Exact deep equality, numbers compared with an absolute tolerance. @param {any} a @param {any} b @param {number} tol @returns {boolean} */
function equal(a, b, tol) {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= tol;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => equal(x, b[i], tol));
  if (isObj(a) && isObj(b)) {
    const ka = Object.keys(a), kb = Object.keys(b);
    return ka.length === kb.length && ka.every((k) => k in b && equal(a[k], b[k], tol));
  }
  return a === b;
}

/**
 * Partial match: objects: every key in `want` matches in `got`, extra keys in `got` allowed, recursive;
 * arrays: same length, elementwise partial; everything else exact.
 * @param {any} got @param {any} want @param {number} tol @returns {boolean}
 */
function partial(got, want, tol) {
  if (isObj(want)) return isObj(got) && Object.keys(want).every((k) => k in got && partial(got[k], want[k], tol));
  if (Array.isArray(want)) return Array.isArray(got) && got.length === want.length && want.every((w, i) => partial(got[i], w, tol));
  return equal(got, want, tol);
}

/** Default is exact; `<key>_partial` is the opt-in partial form; `_include`/`_exclude` test list membership. @returns {string[]} failure messages @param {any} out @param {any} expected */
function check(out, expected) {
  const fails = [];
  const tol = typeof expected.tolerance === 'number' ? expected.tolerance : EPS;
  for (const [key, want] of Object.entries(expected)) {
    if (key === 'tolerance') continue;
    let m = /^(.*)_(include|exclude)$/.exec(key);
    if (m) {
      const list = out == null ? undefined : out[m[1]];
      if (!Array.isArray(list)) { fails.push(`${m[1]} is not a list`); continue; }
      for (const w of want) {
        const hit = list.some((el) => partial(el, w, tol));
        if (m[2] === 'include' && !hit) fails.push(`${m[1]} lacks ${JSON.stringify(w)}; got ${JSON.stringify(list)}`);
        if (m[2] === 'exclude' && hit) fails.push(`${m[1]} must not contain ${JSON.stringify(w)}`);
      }
      continue;
    }
    m = /^(.*)_partial$/.exec(key);
    if (m) {
      const got = out == null ? undefined : out[m[1]];
      if (!partial(got, want, tol)) fails.push(`${m[1]}: expected (partial) ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
      continue;
    }
    const got = out == null ? undefined : out[key];
    if (!equal(got, want, tol)) fails.push(`${key}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
  return fails;
}

function main() {
  const only = process.argv.slice(2);
  let pass = 0, fail = 0, skipped = 0;
  for (const file of fs.readdirSync(DIR).filter((f) => f.endsWith('.json')).sort()) {
    const g = JSON.parse(fs.readFileSync(path.join(DIR, file), 'utf8'));
    if (only.length && !only.includes(g.function)) continue;
    const run = dispatch[g.function];
    if (!run) { console.log(`FAIL no dispatcher for ${g.function}`); fail++; continue; }
    for (const c of g.cases) {
      if (SKIP.has(c.status)) { skipped++; continue; }
      let fails;
      try {
        const { params, ...input } = c.input;
        fails = check(run(input, params || {}), c.expected);
      } catch (e) {
        fails = ['threw: ' + (e instanceof Error && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : String(e))];
      }
      if (fails.length) { fail++; console.log(`FAIL ${c.id}: ${c.description}\n  ` + fails.join('\n  ')); } else pass++;
    }
  }
  console.log(`\n${pass} passed, ${fail} failed, ${skipped} skipped`);
  process.exitCode = fail ? 1 : 0;
}

main();
