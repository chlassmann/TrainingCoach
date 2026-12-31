// @ts-check
'use strict';
/**
 * E-8 part 1 (D146): SettingsCore pure rules — Trigger Config-key validation (incl. the numeric-vs-date guard, pitfall
 * "Zahlenfeld wird Datum") and the active routing validator (E-8b, D144: used by api_saveRouting).
 * Usage: node tests/settings_core_test.js
 */
const assert = require('assert');
const SettingsCore = require('../server/settings_core.js');
const vv = (/** @type {string} */ k, /** @type {any} */ raw) => /** @type {any} */ (SettingsCore.validateValue(k, raw)); // any-cast: union narrowing is not needed in a test

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}

const NOW = '2026-11-23T10:00:00.000Z';
const HEADER = ['Key', 'Value', 'Type', 'Description', 'Updated_At', 'Rev'];
/** @param {string} k @param {string} v @param {string=} rev @returns {any[]} */
const cfgRow = (k, v, rev) => [k, v, 'bool', '', '', rev || '1'];

test('TRIGGER_KEYS: all E-8/E-7/D189 + week_start_day keys with their Config.Type enum values (int|num|text|bool|json from TAB-01)', () => {
  const tabs = /** @type {any} */ (require('../schema/tabs.json')).tabs.find((/** @type {any} */ t) => t.tab === 'Config');
  const typeEnum = /** @type {any} */ (tabs.columns.find((/** @type {any} */ c) => c.name === 'Type')).enum;
  assert.deepStrictEqual(Object.keys(SettingsCore.TRIGGER_KEYS).sort(), ['addtype_backoff_reps', 'addtype_hyp_reps', 'addtype_hyp_rir', 'addtype_max_reps', 'addtype_std_reps', 'addtype_top_reps', 'learning_mode', 'llm_debug', 'loadcheck_llm', 'plan_check_scopes', 'post_review_enabled', 'post_review_notify', 'research_day', 'research_enabled', 'review_reminder', 'week_start_day']);
  for (const k of Object.keys(SettingsCore.TRIGGER_KEYS)) assert.ok(typeEnum.includes(SettingsCore.TRIGGER_KEYS[k].type), k + ': Type ' + SettingsCore.TRIGGER_KEYS[k].type + ' not in TAB-01 enum');
});

test('validateValue: bool keys normalise to TRUE/FALSE and reject junk; research_day is int 1-31', () => {
  for (const k of ['research_enabled', 'post_review_enabled', 'loadcheck_llm', 'llm_debug', 'review_reminder']) {
    assert.strictEqual(vv(k, true).value, 'TRUE');
    assert.strictEqual(vv(k, 'false').value, 'FALSE');
    assert.strictEqual(vv(k, '0').value, 'FALSE');
    assert.ok(!vv(k, 'vielleicht').ok, k);
  }
  assert.strictEqual(vv('research_day', 15).value, '15');
  assert.strictEqual(vv('research_day', '7').value, '7');
  for (const bad of [0, 32, -1, 2.5, 'abc', '']) assert.ok(!vv('research_day', bad).ok, JSON.stringify(bad));
  assert.ok(!vv('unbekannt', 'x').ok, 'unknown key rejected');
  assert.strictEqual(vv('learning_mode', 'shadow').value, 'shadow');
  assert.strictEqual(vv('learning_mode', 'active').value, 'active');
  assert.strictEqual(vv('learning_mode', 'off').value, 'off');
  assert.ok(!vv('learning_mode', 'AUTO').ok, 'learning mode is an explicit whitelist');
});

test('numeric-vs-date guard (pitfall "Zahlenfeld wird Datum"): a Date object or a date-like string in a numeric Config field is rejected, never stored as a huge serial', () => {
  for (const bad of [new Date('2026-01-31T23:00:00Z'), '1.2', '31.12', '1/2', '2026-11-23', 46000]) {
    const r = vv('research_day', bad);
    assert.ok(!r.ok, 'must reject ' + String(bad) + ' (would be coerced to a date serial in the de locale)');
  }
  // a plain int string still passes
  assert.ok(vv('research_day', '28').ok);
});

test('validateValue: plan_check_scopes accepts a json list of known scopes only (deduped, canonical order of the spec list)', () => {
  const ok1 = vv('plan_check_scopes', '["sense","consistency"]');
  assert.ok(ok1.ok); assert.strictEqual(ok1.value, '["consistency","sense"]');
  assert.ok(vv('plan_check_scopes', ['rule_conformity']).ok);
  assert.strictEqual(vv('plan_check_scopes', '[]').value, '[]');
  for (const bad of ['{not json', '"consistency"', '["hacking"]', '[1]', 'null']) assert.ok(!vv('plan_check_scopes', bad).ok, JSON.stringify(bad));
});

test('validateConfigWrite: new key -> append row Rev 1 with Type/Updated_At set; existing key -> Rev+1 in place; stale baseRev -> STALE_REV, nothing built', () => {
  const rows = [cfgRow('research_enabled', 'FALSE', '3')];
  const nu = /** @type {any} */ (SettingsCore.validateConfigWrite(HEADER, [], { key: 'loadcheck_llm', value: true, baseRev: 0 }, NOW));
  assert.ok(nu.ok); assert.strictEqual(nu.rowIndex, null); assert.strictEqual(nu.action, 'create');
  const nr = nu.row; assert.strictEqual(nr[0], 'loadcheck_llm'); assert.strictEqual(nr[1], 'TRUE'); assert.strictEqual(nr[2], 'bool'); assert.strictEqual(nr[4], NOW); assert.strictEqual(nr[5], 1);
  const up = /** @type {any} */ (SettingsCore.validateConfigWrite(HEADER, rows, { key: 'research_enabled', value: 'ja', baseRev: 3 }, NOW));
  assert.ok(up.ok); assert.strictEqual(up.rowIndex, 0); assert.strictEqual(up.action, 'update');
  assert.strictEqual(up.row[1], 'TRUE'); assert.strictEqual(up.row[5], 4); assert.strictEqual(up.row[4], NOW);
  assert.strictEqual(up.before[1], 'FALSE', 'the old row is kept as before (ChangeLog Before_Json)');
  const stale = /** @type {any} */ (SettingsCore.validateConfigWrite(HEADER, rows, { key: 'research_enabled', value: true, baseRev: 2 }, NOW));
  assert.strictEqual(stale.err.code, 'STALE_REV');
  const staleNew = /** @type {any} */ (SettingsCore.validateConfigWrite(HEADER, rows, { key: 'loadcheck_llm', value: true, baseRev: 5 }, NOW));
  assert.strictEqual(staleNew.err.code, 'STALE_REV', 'a missing row is Rev 0: any other baseRev conflicts');
  assert.ok(!SettingsCore.validateConfigWrite(HEADER, rows, { key: 'research_enabled', value: '1.2', baseRev: 3 }, NOW).ok, 'value validation runs before the Rev check result is used');
});

test('validateRoutingEdit (E-8b, D144 — active rule used by api_saveRouting): reject empty/unknown task, duplicate Order, unknown alias, formula alias, missing price, last active row off; accept reorder', () => {
  const env = { allowedTasks: ['AG-01', 'AG-03'], knownAliases: ['mistral-large-3', 'gpt-5.4-mini', 'openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5'] };
  const rows = [
    { alias: 'mistral-large-3', order: 1, active: true, price: 0.5 },
    { alias: 'gpt-5.4-mini', order: 2, active: true, price: 0.2 },
  ];
  assert.ok(SettingsCore.validateRoutingEdit({ task: 'AG-01', rows }, env).ok, 'valid edit accepted');
  // LiteLLM model-list ids carry '/' and must be accepted (only P21 formula-leading chars stay out)
  assert.ok(SettingsCore.validateRoutingEdit({ task: 'AG-01', rows: [{ alias: 'openai/gpt-4o-mini', order: 1, active: true, price: 0.3 }, { alias: 'anthropic/claude-sonnet-4.5', order: 2, active: true, price: 3 }] }, env).ok, 'provider-prefixed LiteLLM ids accepted');
  const reorder = SettingsCore.validateRoutingEdit({ task: 'AG-01', rows: [rows[1], rows[0]] }, env);
  assert.ok(reorder.ok, 'reorder accepted');
  const rej = (/** @type {any} */ edit) => { const r = SettingsCore.validateRoutingEdit(edit, env); assert.ok(!r.ok, JSON.stringify(edit)); return r.err.code; };
  assert.strictEqual(rej({ task: '', rows }), 'VALIDATION', 'empty task');
  assert.strictEqual(rej({ task: 'AG-99', rows }), 'VALIDATION', 'unknown task');
  assert.strictEqual(rej({ task: 'AG-01', rows: [] }), 'VALIDATION', 'no rows');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { order: 2 }), rows[1]] }), 'VALIDATION', 'duplicate Order');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { alias: 'gpt-9-ultra' }), rows[1]] }), 'VALIDATION', 'unknown alias (only aliases already in ModelRouting)');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { alias: '=HYPERLINK("x")' }), rows[1]] }), 'VALIDATION', 'formula alias');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { alias: '-evil' }), rows[1]] }), 'VALIDATION', 'leading - still refused (P21 formula char)');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { alias: 'x'.repeat(129) }), rows[1]] }), 'VALIDATION', 'alias over 128 chars refused');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { price: '' }), rows[1]] }), 'VALIDATION', 'price missing on an active row');
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { active: false }), Object.assign({}, rows[1], { active: false })] }), 'VALIDATION', 'last active row switched off (D29: never code-only silently)');
  // one active row is fine, order must be a positive integer
  assert.ok(SettingsCore.validateRoutingEdit({ task: 'AG-01', rows: [Object.assign({}, rows[0], { active: false }), rows[1]] }, env).ok);
  assert.strictEqual(rej({ task: 'AG-01', rows: [Object.assign({}, rows[0], { order: 1.5 }), rows[1]] }), 'VALIDATION', 'non-integer order');
});

test('31.12.2026 add-dialog ranges: "a bis b" / "a-b" accepted and normalised, reversed or out of range refused, defaults fill gaps', () => {
  assert.deepStrictEqual(SettingsCore.validateValue('addtype_std_reps', '10-15'), { ok: true, value: '10 bis 15' });
  assert.deepStrictEqual(SettingsCore.validateValue('addtype_std_reps', ' 8 bis 12 '), { ok: true, value: '8 bis 12' });
  assert.deepStrictEqual(SettingsCore.validateValue('addtype_max_reps', '1'), { ok: true, value: '1' });
  assert.strictEqual(SettingsCore.validateValue('addtype_std_reps', '15-10').ok, false, 'from > to');
  assert.strictEqual(SettingsCore.validateValue('addtype_hyp_rir', '1 bis 9').ok, false, 'RIR above 5');
  assert.strictEqual(SettingsCore.validateValue('addtype_std_reps', '10.15').ok, false, 'date-like');
  const t = SettingsCore.addTypesFrom({ addtype_std_reps: '12 bis 20', addtype_hyp_rir: 'kaputt' });
  assert.deepStrictEqual(t.std.reps, { min: 12, max: 20 }, 'Config wins');
  assert.deepStrictEqual(t.hyp.rir, { min: 1, max: 2 }, 'invalid cell -> default');
  assert.deepStrictEqual(t.max.reps, { min: 1, max: 3 }, 'missing key -> default');
  assert.deepStrictEqual(t.top.reps, { min: 4, max: 6 }); assert.deepStrictEqual(t.backoff.reps, { min: 8, max: 10 });
});

if (failed) { console.log(failed + ' settings_core test(s) failed'); process.exit(1); }
console.log('settings_core tests passed');
