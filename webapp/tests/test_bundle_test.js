// @ts-check
'use strict';
/**
 * Bundle gate (ARCH-04 step 3): dist/rules.gs and dist/js/rules.html carry the same RULES_HASH, the bundle evaluates
 * in a bare context (no Node globals) and defines only `Rules`, exposes every rule function, and passes the goldens.
 * Rebuilds first, so it can never pass against a stale dist. Usage: node tests/test_bundle.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const GS = path.join(ROOT, 'dist', 'rules.gs');
const HTML = path.join(ROOT, 'dist', 'js', 'rules.html');
const FUNCTIONS = ['volumeWeek', 'lastLoad', 'nextLoad', 'topSetBackoff', 'applyReadiness', 'estimateMinutes',
  'deloadSets', 'checkDeload', 'volumeAllWeeks', 'e1rm', 'validatePlan', 'safetyGate', 'parseWeight'];

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

/* D196/H1: migration/out sind lokale Daten — der Crosscheck-End-to-End-Test wird ohne CSVs sichtbar uebersprungen. */
const HAS_OUT = fs.existsSync(path.join(ROOT, '..', 'migration', 'out'));
/** @param {string} name @param {() => void} fn */
function testOut(name, fn) {
  if (!HAS_OUT) { console.log('skip   ' + name + ' (migration/out fehlt — lokale Daten, nicht im Checkout)'); return; }
  return test(name, fn);
}

const build = spawnSync(process.execPath, [path.join(ROOT, 'build.mjs')], { encoding: 'utf8' });
if (build.status !== 0 || !fs.existsSync(GS)) { console.log('FAIL build'+String.fromCharCode(10) + build.stdout + build.stderr); process.exit(1); }
const gs = fs.readFileSync(GS, 'utf8');
const html = fs.readFileSync(HTML, 'utf8');
const hashOf = (/** @type {string} */ s) => (/RULES_HASH: '([0-9a-f]{64})'/.exec(s) || [])[1];
const ctx = vm.createContext({});
vm.runInContext(gs, ctx);

test('RULES_HASH equal in rules.gs and rules.html', () => {
  assert.ok(hashOf(gs), 'no hash in rules.gs');
  assert.strictEqual(hashOf(gs), hashOf(html));
  assert.strictEqual(ctx.Rules.RULES_HASH, hashOf(gs));
});
test('rules.html is rules.gs wrapped in one script tag', () => {
  assert.strictEqual(html, '<script>\n' + gs + '</script>\n');
});
test('bare context: only `Rules` becomes a global (no collisions, no leaks)', () => {
  assert.deepStrictEqual(Object.keys(ctx), ['Rules']);
});
test('every rule function is exposed', () => {
  for (const f of FUNCTIONS) assert.strictEqual(typeof ctx.Rules[f], 'function', f);
});
test('goldens pass against the bundle', () => {
  const r = spawnSync(process.execPath, [path.join(__dirname, 'run_goldens.js')], {
    env: { ...process.env, RULES_BUNDLE: GS }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stdout.split('\n').slice(-12).join('\n'));
  assert.ok(/\d+ passed, 0 failed/.test(r.stdout), r.stdout.slice(-200));
});

testOut('Crosscheck.gs entry runs in a bare Apps Script-like context and matches the offline CSV result', () => {
  const { sheetJsonFromCsv, parseCsv } = require('./crosscheck_csv.js');
  const out = path.join(ROOT, '..', 'migration', 'out');
  const sheet = (/** @type {string} */ n) => ({ getDataRange: () => ({ getValues: () => parseCsv(fs.readFileSync(path.join(out, n + '.csv'), 'utf8')) }) });
  /** @type {string[]} */ const logged = [];
  const c = vm.createContext({
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'Europe/Berlin', getSheetByName: sheet }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'X' }) },
    Utilities: { formatDate: () => '1970-01-01' }, Logger: { log: (/** @type {string} */ s) => logged.push(s) },
  });
  vm.runInContext(gs, c);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'dist', 'Crosscheck.gs'), 'utf8'), c);
  vm.runInContext('crosscheckVolume()', c);
  assert.strictEqual(logged.length, 1, 'exactly one log line');
  const j = JSON.parse(logged[0]);
  assert.strictEqual(j.kind, 'volume_crosscheck');
  assert.strictEqual(j.rules_hash, hashOf(gs));
  assert.deepStrictEqual(j.weeks, sheetJsonFromCsv().weeks);
  assert.strictEqual(j.n_weeks, Object.keys(j.weeks).length);
  assert.strictEqual(typeof j.volume_ms_total, 'number');
});

process.exitCode = failed ? 1 : 0;
