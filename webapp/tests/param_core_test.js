// @ts-check
'use strict';
/** Parameter editors core (param_core.js): Config for ALL keys (type check + clamp), RuleParams, Principles versioning. Usage: node tests/param_core_test.js */
const assert = require('assert');
const P = require('../server/param_core.js');
const SC = require('../server/settings_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const NOW = '2026-12-31T10:00:00.000Z';
const CH = ['Key', 'Value', 'Type', 'Description', 'Updated_At', 'Rev'];
const val = (/** @type {string} */ k, /** @type {string} */ t, /** @type {any} */ v) => P.validateConfigValue(k, t, v);

test('config: int type check — text, decimals and date-like values are rejected', () => {
  for (const bad of ['abc', '1.5', '1.2', '31.12', '2026-12-31', new Date()]) assert.strictEqual(val('some_free_key', 'int', bad).ok, false, String(bad));
  const ok = val('some_free_key', 'int', ' 42 ');
  assert.ok(ok.ok && ok.value === '42');
});

test('config: num accepts de-locale comma, normalises to dot, rejects dates', () => {
  const r = val('free_num', 'num', '0,5');
  assert.ok(r.ok && r.value === '0.5');
  assert.strictEqual(val('free_num', 'num', '1/2').ok, false);
});

test('config: known bounds CLAMP instead of rejecting (retention, timings), clamped flag set', () => {
  const lo = val('applog_retention_days', 'int', '0'); assert.ok(lo.ok && lo.value === '1' && lo.clamped);
  const hi = val('applog_retention_days', 'int', '9999'); assert.ok(hi.ok && hi.value === '365' && hi.clamped);
  const nl = val('nl_budget_ms', 'int', '50'); assert.ok(nl.ok && nl.value === '1000' && nl.clamped);
  const ops = val('ops_retention_days', 'int', '10'); assert.ok(ops.ok && ops.value === '30', 'replay window must exceed the Sets window');
  const poll = val('followup_poll_ms', 'int', '100000'); assert.ok(poll.ok && poll.value === '60000');
  const inb = val('llm_max_tries', 'int', '3'); assert.ok(inb.ok && inb.value === '3' && !inb.clamped);
});

test('config: chatlog_retention_days keeps 0 (= off), clamps 1..6 up to 7', () => {
  const off = val('chatlog_retention_days', 'int', '0'); assert.ok(off.ok && off.value === '0' && !off.clamped);
  const low = val('chatlog_retention_days', 'int', '3'); assert.ok(low.ok && low.value === '7' && low.clamped);
});

test('config: known key type wins over a caller-supplied type (num key cannot be written as text)', () => {
  assert.strictEqual(val('llm_budget_eur', 'text', 'abc').ok, false);
  const r = val('llm_budget_eur', 'text', '30'); assert.ok(r.ok && r.type === 'num');
});

test('config: bool / json / text / url checks', () => {
  assert.ok(val('outlook_enabled', 'bool', 'ja').ok);
  assert.strictEqual(val('outlook_enabled', 'bool', 'vielleicht').ok, false);
  assert.strictEqual(val('x_json', 'json', '{oops').ok, false);
  const j = val('x_json', 'json', '{ "a": 1 }'); assert.ok(j.ok && j.value === '{"a":1}');
  assert.strictEqual(val('x_text', 'text', 'a'.repeat(2001)).ok, false);
  assert.strictEqual(val('gemini_base_url', 'text', 'http://evil').ok, false);
  assert.ok(val('gemini_base_url', 'text', 'https://generativelanguage.googleapis.com/v1beta').ok);
  assert.strictEqual(val('x', 'blob', 'a').ok, false, 'unknown Type');
});

test('config: trigger keys keep the strict validator (enum, no clamping)', () => {
  assert.strictEqual(val('learning_mode', 'text', 'turbo').ok, false);
  assert.strictEqual(val('research_day', 'int', '40').ok, false);
  const a = val('addtype_std_reps', 'text', '10-15'); assert.ok(a.ok && a.value === '10 bis 15');
});

test('configSave: new free key needs a valid shape + type; baseRev must be 0; existing row keeps its Type and bumps Rev', () => {
  const rows = [['llm_max_tries', '3', 'int', 'd', '', '2']];
  assert.strictEqual(P.validateConfigSave(CH, rows, { key: 'Bad Key', value: '1', baseRev: 0, type: 'int' }, NOW).ok, false);
  assert.strictEqual(P.validateConfigSave(CH, rows, { key: 'my_key', value: '1', baseRev: 0 }, NOW).ok, false, 'type missing');
  const c = P.validateConfigSave(CH, rows, { key: 'my_key', value: '1', baseRev: 0, type: 'int' }, NOW);
  assert.ok(c.ok && c.action === 'create' && c.row[2] === 'int' && c.row[5] === 1);
  const st = P.validateConfigSave(CH, rows, { key: 'llm_max_tries', value: '4', baseRev: 1 }, NOW);
  assert.ok(!st.ok && st.err.code === 'STALE_REV');
  const u = P.validateConfigSave(CH, rows, { key: 'llm_max_tries', value: '99', baseRev: 2, type: 'text' }, NOW);
  assert.ok(u.ok && u.row[1] === '6' && u.row[2] === 'int' && u.row[5] === 3 && u.clamped);
  assert.strictEqual(P.validateConfigSave(CH, rows, { key: 'llm_max_tries', value: '4', baseRev: 'x' }, NOW).ok, false);
});

test('configCatalog: sheet keys + unseeded known keys; trigger keys not advanced, everything else advanced; bounds exposed', () => {
  const rows = [['nl_budget_ms', '6000', 'int', 'd', '', '1'], ['research_enabled', 'TRUE', 'bool', '', '', '1'], ['custom_flag', 'x', 'text', '', '', '']];
  const cat = P.configCatalog(CH, rows);
  const by = (/** @type {string} */ k) => cat.find((e) => e.key === k);
  assert.ok(by('nl_budget_ms') && by('nl_budget_ms')?.advanced && by('nl_budget_ms')?.min === 1000);
  assert.strictEqual(by('research_enabled')?.advanced, false);
  assert.ok(by('custom_flag') && by('custom_flag')?.known === false);
  assert.ok(by('usd_eur') && by('usd_eur')?.inSheet === false, 'unseeded known key is offered');
  assert.strictEqual(cat.filter((e) => e.key === 'nl_budget_ms').length, 1);
  assert.ok(Object.keys(SC.TRIGGER_KEYS).every((k) => by(k)));
});

const RH = ['Param_ID', 'Scope', 'Value', 'Unit', 'Principle_ID', 'Valid_From', 'Status', 'Rev'];
const RROWS = [['corridor.target.min', 'global', '10', 'sets', 'P1', '2026-01-01', 'active', '2']];
const base = { paramId: 'corridor.target.min', scope: 'global', value: '12', unit: 'sets', principleId: 'P1', baseRev: 2 };

test('ruleParam: update in place -> Rev+1, Valid_From defaults to today; stale rev rejected', () => {
  const r = P.validateParamSave(RH, RROWS, base, NOW);
  assert.ok(r.ok && r.action === 'update' && r.row[2] === '12' && r.row[7] === 3 && r.row[5] === '2026-12-31');
  const s = P.validateParamSave(RH, RROWS, { ...base, baseRev: 1 }, NOW);
  assert.ok(!s.ok && s.err.code === 'STALE_REV');
});

test('ruleParam: value must be a number — dates, text, huge values rejected (pitfall: Zahlenfeld wird Datum)', () => {
  for (const v of ['31.12.2026', '1/2', '2026-01-01', 'abc', '', '1e9', '99999999']) assert.strictEqual(P.validateParamSave(RH, RROWS, { ...base, value: v }, NOW).ok, false, v);
  const c = P.validateParamSave(RH, RROWS, { ...base, value: '2,5' }, NOW); assert.ok(c.ok && c.row[2] === '2.5');
});

test('ruleParam: create needs a new Param_ID+Scope and baseRev 0; unknown id on update -> NOT_FOUND; formula-leading unit rejected', () => {
  assert.strictEqual(P.validateParamSave(RH, RROWS, { ...base, create: true, baseRev: 0 }, NOW).ok, false, 'duplicate key');
  const n = P.validateParamSave(RH, RROWS, { ...base, scope: 'weekend', create: true, baseRev: 0 }, NOW);
  assert.ok(n.ok && n.action === 'create' && n.row[7] === 1 && n.row[6] === 'active');
  const nf = P.validateParamSave(RH, RROWS, { ...base, scope: 'zzz' }, NOW); assert.ok(!nf.ok && nf.err.code === 'NOT_FOUND');
  assert.strictEqual(P.validateParamSave(RH, RROWS, { ...base, unit: '=SUM(A1)' }, NOW).ok, false);
  assert.strictEqual(P.validateParamSave(RH, RROWS, { ...base, status: 'deleted' }, NOW).ok, false);
  assert.strictEqual(P.validateParamSave(RH, RROWS, { ...base, validFrom: '31.12.2026' }, NOW).ok, false);
});

const PH = ['Principle_ID', 'Version', 'Title', 'Text_DE', 'Evidence_Refs', 'Valid_From', 'Status', 'Drive_File_ID', 'Rev'];
const PROWS = [['P1', '1', 'Alt', 'alter Text', '', '2026-01-01', 'superseded', '', '2'], ['P1', '2', 'Titel', 'Text', '["a"]', '2026-06-01', 'current', '', '1']];
const pbase = { principleId: 'P1', title: 'Neu', text: 'Neuer Text', evidenceRefs: ['Quelle A', ' '], baseRev: 1 };

test('principle: edit = new row Version max+1 (current), previous current row superseded with Rev+1, history rows untouched', () => {
  const r = P.validatePrincipleSave(PH, PROWS, pbase, NOW);
  assert.ok(r.ok && r.action === 'update');
  assert.strictEqual(r.newRow[1], 3); assert.strictEqual(r.newRow[6], 'current'); assert.strictEqual(r.newRow[8], 2, 'new version continues the Rev line (stale editors conflict)');
  assert.strictEqual(r.newRow[4], '["Quelle A"]'); assert.strictEqual(r.newRow[5], '2026-12-31');
  assert.ok(r.oldRow && r.oldRow[1] === '2' && r.oldRow[6] === 'superseded' && r.oldRow[8] === 2);
  assert.strictEqual(PROWS[1][6], 'current', 'input rows are not mutated');
});

test('principle: stale baseRev -> STALE_REV; create of an existing id refused; unknown id on edit -> NOT_FOUND; first version is 1', () => {
  const s = P.validatePrincipleSave(PH, PROWS, { ...pbase, baseRev: 0 }, NOW); assert.ok(!s.ok && s.err.code === 'STALE_REV');
  assert.strictEqual(P.validatePrincipleSave(PH, PROWS, { ...pbase, create: true, baseRev: 0 }, NOW).ok, false);
  const nf = P.validatePrincipleSave(PH, PROWS, { ...pbase, principleId: 'P9' }, NOW); assert.ok(!nf.ok && nf.err.code === 'NOT_FOUND');
  const c = P.validatePrincipleSave(PH, PROWS, { ...pbase, principleId: 'P9', create: true, baseRev: 0 }, NOW);
  assert.ok(c.ok && c.action === 'create' && c.newRow[1] === 1 && c.oldRow === null);
});

test('principle: field checks (title/text/evidence/drive id) and evidence normalisation', () => {
  assert.strictEqual(P.validatePrincipleSave(PH, PROWS, { ...pbase, title: '' }, NOW).ok, false);
  assert.strictEqual(P.validatePrincipleSave(PH, PROWS, { ...pbase, text: 'x'.repeat(4001) }, NOW).ok, false);
  assert.strictEqual(P.validatePrincipleSave(PH, PROWS, { ...pbase, evidenceRefs: '{not json' }, NOW).ok, false);
  assert.strictEqual(P.validatePrincipleSave(PH, PROWS, { ...pbase, evidenceRefs: '{"a":1}' }, NOW).ok, false);
  assert.strictEqual(P.validatePrincipleSave(PH, PROWS, { ...pbase, driveFileId: 'a b/c' }, NOW).ok, false);
  const e = P.evidenceValue(''); assert.ok(e.ok && e.value === '');
});

test('principle: Version numbers continue from the highest row even when the current row is not the highest (legacy sheet)', () => {
  const rows = [['P1', '3', 'X', 'x', '', '2026-01-01', 'superseded', '', '1'], ['P1', '1', 'Y', 'y', '', '2026-01-01', 'current', '', '4']];
  const r = P.validatePrincipleSave(PH, rows, { ...pbase, baseRev: 4 }, NOW);
  assert.ok(r.ok && r.newRow[1] === 4 && r.oldRow && r.oldRow[1] === '1');
});

test('ruleParam: optional empty Principle_ID and negative values (weight.range.min) are accepted', () => {
  const emptyP = P.validateParamSave(RH, RROWS, { ...base, principleId: '' }, NOW);
  assert.ok(emptyP.ok && emptyP.row[4] === '');
  const neg = P.validateParamSave(RH, RROWS, { paramId: 'weight.range.min', scope: 'global', value: '-100', unit: 'kg', principleId: '', baseRev: 0, create: true }, NOW);
  assert.ok(neg.ok && neg.row[2] === '-100');
  const badNeg = P.validateParamSave(RH, RROWS, { ...base, value: '-99999999' }, NOW);
  assert.strictEqual(badNeg.ok, false);
});

test('catalogs: KNOWN_CONFIG covers planning/safety keys; KNOWN_PARAMS and missingParams track unseeded params', () => {
  assert.ok(P.isKnownKey('plan.lower_muscles') && P.isKnownKey('safety_keywords') && P.isKnownKey('plan.review_budget_ms') && P.isKnownKey('plan.revision_budget_ms'));
  for (const id of ['time.util.min_ratio', 'plan.max_sets', 'est.multi.min', 'deload.load.pct', 'nutrition.protein_g_per_kg.min']) {
    assert.ok(Object.prototype.hasOwnProperty.call(P.KNOWN_PARAMS, id), 'missing in KNOWN_PARAMS: ' + id);
  }
  const miss = P.missingParams([{ Param_ID: 'time.util.min_ratio', Status: 'active' }, { Param_ID: 'plan.max_sets', Status: 'superseded' }]);
  assert.ok(!miss.some((m) => m.paramId === 'time.util.min_ratio'));
  assert.ok(miss.some((m) => m.paramId === 'plan.max_sets'));
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('param_core_test: all passed');

// ---- regression (code review 31.12.2026): decimals are not dates; no negatives; zeroOff + prototype-named keys reach the catalog ----
{
  const PC = require('../server/param_core.js');
  const r1 = PC.validateConfigValue('llm_budget_eur', 'num', '2.5'); assert.ok(r1.ok && r1.value === '2.5', 'decimal point accepted: ' + JSON.stringify(r1));
  assert.ok(PC.validateConfigValue('some_free_key', 'num', '0.5').ok, 'free num key accepts 0.5');
  assert.ok(!PC.validateConfigValue('some_free_key', 'num', '31.12.2026').ok, 'dd.mm.yyyy still refused');
  assert.ok(!PC.validateConfigValue('some_free_key', 'num', '2026-12-31').ok, 'ISO date still refused');
  assert.ok(!PC.validateConfigValue('some_free_key', 'int', '-5').ok, 'negative refused (safeText would quote it)');
  const cat = PC.configCatalog(['Key', 'Value', 'Type', 'Description', 'Updated_At', 'Rev'], [['constructor', 'x', 'text', '', '', 1]]);
  assert.ok(cat.some((/** @type {any} */ e) => e.key === 'constructor'), 'prototype-named key listed');
  assert.strictEqual((cat.find((/** @type {any} */ e) => e.key === 'chatlog_retention_days') || {}).zeroOff, true, 'zeroOff reaches the client');
}
