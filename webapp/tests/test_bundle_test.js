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

test('Crosscheck.gs runs in an Apps Script-like context against synthetic sheet rows', () => {
  /** @type {Record<string, any[][]>} */
  const tables = {
    Sets: [['Set_ID', 'Granularity', 'Date', 'Exercise_ID', 'Exercise_Typed', 'Sets_Count', 'Role', 'Status', 'RIR', 'Supersedes_ID', 'Week_Start'],
      ['S1', 'set', '2026-11-06', 'EX_bench', '', 3, 'work', 'done', 2, '', '']],
    ExerciseAlias: [['Alias_Norm', 'Exercise_ID'], ['bench', 'EX_bench']],
    ExerciseMuscle: [['Exercise_ID', 'Muscle', 'Role'], ['EX_bench', 'Chest', 'direct'], ['EX_bench', 'Triceps', 'indirect']],
    RuleParams: [['Param_ID', 'Value', 'Status'], ['hard_set.max_rir', 4, 'active'], ['indirect.weight', 0.5, 'active']]
  };
  /** @param {string} name */
  const sheet = (name) => ({ getDataRange: () => ({ getValues: () => tables[name] }) });
  /** @type {string[]} */
  const logged = [];
  const c = vm.createContext({
    SpreadsheetApp: { openById: () => ({ getSpreadsheetTimeZone: () => 'Europe/Berlin', getSheetByName: sheet }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'TEST_SHEET' }) },
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) },
    Logger: { log: (/** @type {string} */ s) => logged.push(s) }
  });
  vm.runInContext(gs, c);
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'dist', 'Crosscheck.gs'), 'utf8'), c);
  vm.runInContext('crosscheckVolume()', c);
  assert.strictEqual(logged.length, 1);
  const result = JSON.parse(logged[0]);
  assert.strictEqual(result.kind, 'volume_crosscheck');
  assert.strictEqual(result.rules_hash, hashOf(gs));
  assert.deepStrictEqual(result.weeks, JSON.parse(JSON.stringify(c.Rules.volumeAllWeeks(tables).weeks)));
  assert.strictEqual(result.n_weeks, 1);
});

process.exitCode = failed ? 1 : 0;
