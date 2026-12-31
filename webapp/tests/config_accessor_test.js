// @ts-check
'use strict';
/**
 * P3-1 (refactoring plan 2026-12-22): the ONE Config parser. Part A is the plan's grep gate: no server file except the
 * allowlist may reference the Config tab at all (Api_config.gs = the parser; Api_settings.gs = getSettings projection +
 * saveConfig/seed write paths; Admin_menu.gs = menuSetTarget write path). Part B: the drifted semantics are gone —
 * in particular the old ApiJobs_configValue_ uppercased every value, so safety_keywords JSON never round-tripped
 * byte-stable (the plan's acceptance gate). The REAL Api.gs / Api_config.gs / Api_jobs.gs run in a vm against
 * in-memory sheets. Usage: node tests/config_accessor_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

// ---------- Part A: static gate — exactly one Config parse implementation ----------
const SERVER = path.join(__dirname, '../server');
const ALLOWED = new Set(['Api_config.gs', 'Api_settings.gs', 'Admin_menu.gs', 'Api_params.gs']);
const offenders = fs.readdirSync(SERVER).filter((f) => f.endsWith('.gs') && !ALLOWED.has(f))
  .filter((f) => /['"]Config['"]/.test(fs.readFileSync(path.join(SERVER, f), 'utf8')));
test('static gate: no Config read outside Api_config.gs (allowlist: Api_config, Api_settings, Admin_menu, Api_params)', () => {
  assert.deepStrictEqual(offenders, [], 'files referencing the Config tab outside the allowlist: ' + offenders.join(', '));
});
// P3-2 review: a tabs.json/variable-driven reader could bypass the literal-'Config' regex — getSheets() iteration is the other
// way to reach the Config tab. Legitimate: the schema check (reads EVERY tab by design) and the menu (Start-tab gids).
const SHEETS_ALLOWED = new Set(['Api_schema_check.gs', 'Admin_menu.gs']);
const sheetsOffenders = fs.readdirSync(SERVER).filter((f) => f.endsWith('.gs') && !SHEETS_ALLOWED.has(f))
  .filter((f) => /getSheets\(\)/.test(fs.readFileSync(path.join(SERVER, f), 'utf8')));
test('static gate: no whole-spreadsheet iteration outside the schema check and the menu', () => {
  assert.deepStrictEqual(sheetsOffenders, [], 'files iterating ss.getSheets() outside the allowlist: ' + sheetsOffenders.join(', '));
});

// ---------- Part B: behavior ----------
const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
const headerOf = (/** @type {string} */ tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet (same shape as api_settings_test.js). @param {string[]} header */
function fakeSheet(header) {
  /** @type {any[][]} */ const data = [header.slice()];
  const sh = {
    data,
    getLastRow: () => data.length, getLastColumn: () => header.length, getMaxRows: () => 1e6, getMaxColumns: () => 1e3, insertRowsAfter() {}, insertColumnsAfter() {},
    getRange(/** @type {number} */ r, /** @type {number} */ c, /** @type {number=} */ nr, /** @type {number=} */ nc) {
      const n = nr || 1, m = nc || 1;
      return {
        getA1Notation: () => [r, c, n, m].join(','),
        getValues: () => Array.from({ length: n }, (_, i) => Array.from({ length: m }, (_, j) => { const v = (data[r - 1 + i] || [])[c - 1 + j]; return v === undefined ? '' : v; })),
        setValues(/** @type {any[][]} */ vals) { vals.forEach((row, i) => row.forEach((v, j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = v; })); },
        setNumberFormat() {}
      };
    },
    getRangeList(/** @type {string[]} */ list) { return { getRanges: () => list.map((a) => { const [r, c, n, m] = a.split(',').map(Number); return sh.getRange(r, c, n, m); }), setNumberFormat() {} }; }
  };
  return sh;
}

/**
 * @param {Record<string, any>=} rows key -> raw value (Key column default = the key)
 * @param {any[]=} rawRows full row arrays in Config header order (for corrupt-row cases)
 */
function harness(rows, rawRows) {
  /** @type {any[][]} */ const logs = [];
  /** @type {Record<string, any>} */ const cfg = rows || {};
  const sheets = /** @type {Record<string, any>} */ ({ Config: fakeSheet(headerOf('Config')) });
  Object.keys(cfg).forEach((k) => sheets.Config.data.push([k, cfg[k], 'text', '', '', 0]));
  (rawRows || []).forEach((r) => sheets.Config.data.push(r));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null };
  const sandbox = { console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ss, ApiCore: require(path.join(__dirname, '../server/api_core.js')) };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs']) vm.runInContext(fs.readFileSync(path.join(SERVER, f), 'utf8'), c, { filename: f });
  c.Api_log_ = (/** @type {any[]} */ ...a) => { logs.push(a); }; /* post-load override: Api.gs ships its own Api_log_ (BUILD_ID-dependent); defaultedNum warns through it */
  return { ctx: c, ss, logs };
}

test('requiredStr: present key trimmed, missing key throws CONFIG_MISSING with e.key', () => {
  const h = harness({ llm_budget_eur: ' 30 ', missing_key: '' });
  assert.strictEqual(vm.runInContext("ApiConfig_requiredStr_(ss, ApiConfig_read_(ss), 'llm_budget_eur')", h.ctx), '30');
  assert.throws(() => vm.runInContext("ApiConfig_requiredStr_(ss, ApiConfig_read_(ss), 'missing_key')", h.ctx), (/** @type {any} */ e) => e.code === 'CONFIG_MISSING' && e.key === 'missing_key');
});

test('requiredNum: de decimal comma works, garbage throws CONFIG_MISSING', () => {
  const h = harness({ a: '7,5', b: 'abc' });
  assert.strictEqual(vm.runInContext("ApiConfig_requiredNum_(ss, ApiConfig_read_(ss), 'a')", h.ctx), 7.5);
  assert.throws(() => vm.runInContext("ApiConfig_requiredNum_(ss, ApiConfig_read_(ss), 'b')", h.ctx), (/** @type {any} */ e) => e.code === 'CONFIG_MISSING' && e.key === 'b');
});

test('bool: TRUE/true are true, FALSE/empty/absent are false (Api_isTrue_ spellings — like the old === "TRUE" consumers)', () => {
  const h = harness({ on1: 'TRUE', on2: 'true', on3: 'True', off1: 'FALSE', off2: '' });
  const vmq = (/** @type {string} */ k) => vm.runInContext("ApiConfig_bool_(ApiConfig_read_(ss), '" + k + "')", h.ctx);
  assert.strictEqual(vmq('on1'), true); assert.strictEqual(vmq('on2'), true); assert.strictEqual(vmq('on3'), true);
  assert.strictEqual(vmq('off1'), false); assert.strictEqual(vmq('off2'), false); assert.strictEqual(vmq('absent'), false);
});

test('P3-1 acceptance: safety_keywords is byte-stable through the parser (old ApiJobs_configValue_ uppercased)', () => {
  const json = '{"stems_boundary":["Knie"],"Phrases":["AUFWÄRMEN"]}';
  const h = harness({ safety_keywords: json });
  const raw = vm.runInContext("ApiJobs_configValue_(ss, 'safety_keywords')", h.ctx);
  assert.strictEqual(raw, json, 'the parser must not case-fold');
  assert.deepStrictEqual(vm.runInContext("ApiConfig_json_(ApiConfig_read_(ss), 'safety_keywords')", h.ctx), { stems_boundary: ['Knie'], Phrases: ['AUFWÄRMEN'] });
});

test('json getter: CONFIG_INVALID on garbage, null on missing', () => {
  const h = harness({ bad_json: '{not json' });
  assert.throws(() => vm.runInContext("ApiConfig_json_(ApiConfig_read_(ss), 'bad_json')", h.ctx), (/** @type {any} */ e) => e.code === 'CONFIG_INVALID' && e.key === 'bad_json');
  assert.strictEqual(vm.runInContext("ApiConfig_json_(ApiConfig_read_(ss), 'absent')", h.ctx), null);
});

test('later rows win; a corrupt row with an EMPTY Key (live sheet 2026-12-22) is ignored, not a key', () => {
  const hdr = headerOf('Config');
  const h = harness({ dup: 'first' }, [
    hdr.map((/** @type {any} */ c, /** @type {number} */ i) => (i === 0 ? 'dup' : i === 1 ? 'second' : '')),
    ['', '{"multiline":', 'json', '', '', 0].map((/** @type {any} */ v, /** @type {number} */ i) => (i < hdr.length ? v : ''))
  ]);
  assert.strictEqual(vm.runInContext("ApiConfig_str_(ApiConfig_read_(ss), 'dup')", h.ctx), 'second');
  assert.strictEqual(vm.runInContext("ApiConfig_str_(ApiConfig_read_(ss), '')", h.ctx), '', 'empty key must not enter the map');
  assert.strictEqual(vm.runInContext("JSON.stringify(ApiConfig_read_(ss))", h.ctx), JSON.stringify({ dup: 'second' }));
});

test('P3-2 defaultedNum: present value wins, missing key WARNs and falls back (never an outage before seeding)', () => {
  const h = harness({ ops_retention_days: '90', nl_budget_ms: '30000' });
  assert.strictEqual(vm.runInContext("ApiConfig_defaultedNum_(ApiConfig_read_(ss), 'ops_retention_days', 60)", h.ctx), 90, 'seeded Config value is authoritative');
  assert.strictEqual(vm.runInContext("ApiConfig_defaultedNum_(ApiConfig_read_(ss), 'screens_retention_days', 14)", h.ctx), 14, 'missing key: inert fallback');
  assert.ok(h.logs.some((/** @type {any[]} */ l) => l[1] === 'config_defaults' && /screens_retention_days/.test(String(l[2]))), 'the fallback is WARN-logged, never silent');
  assert.strictEqual(h.logs.length, 1, 'no warning for the present key');
});

test('consumers use Api_isTrue_ / toLowerCase instead of relying on parser case-folding (P3-1 drift fix)', () => {
  const h = harness({ post_review_enabled: 'true', learning_mode: 'Active', post_review_notify: 'Banner+Mail' });
  const vals = vm.runInContext("ApiJobs_configValues_(ss, ['post_review_enabled', 'learning_mode'])", h.ctx);
  assert.strictEqual(vals.post_review_enabled, 'true', 'raw value, no case folding');
  assert.strictEqual(vals.learning_mode, 'Active', 'raw value, no case folding');
  assert.strictEqual(vm.runInContext("Api_isTrue_(" + JSON.stringify(vals.post_review_enabled) + ")", h.ctx), true, 'hand-typed lowercase TRUE spellings must count as enabled');
  assert.strictEqual(String(vm.runInContext("ApiJobs_configValue_(ss, 'post_review_notify')", h.ctx)).toLowerCase().indexOf('mail') >= 0, true);
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('config_accessor_test passed');
