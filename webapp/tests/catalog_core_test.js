// @ts-check
'use strict';
/** P5 catalog core: metadata merge, EUR/USD rows, idempotent upsert plan, price drift, editor prefill. Usage: node tests/catalog_core_test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../server/catalog_core.js');
const L = require('../server/llm_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n' + (e && /** @type {any} */ (e).stack)); } }
/** @param {string} n */ function payload(n) { return fs.readFileSync(path.join(__dirname, 'payloads', n), 'utf8'); }
const NOW = '2026-12-23T10:00:00.000Z';
const lite = L.parseModelList('litellm', payload('litellm_model_info.json'), { max: 5000 });
const or = L.parseModelList('openrouter', payload('openrouter_models.json'), { max: 5000 });
const gem = L.parseModelList('gemini', payload('gemini_models.json'));

test('parseModelList max option: default cap 200 stays, catalog callers can lift it', () => {
  const big = JSON.stringify({ data: Array.from({ length: 350 }, (_, i) => ({ id: 'm' + i })) });
  assert.strictEqual(L.parseModelList('x', big).models.length, 200);
  assert.strictEqual(L.parseModelList('x', big, { max: 5000 }).models.length, 350);
});

test('findModel: exact id wins; vendor prefix is ignored (routing gemini-flash-lite = OpenRouter google/gemini-flash-lite)', () => {
  assert.strictEqual(C.findModel(or.models, 'gemini-flash-lite').id, 'google/gemini-flash-lite');
  assert.strictEqual(C.findModel(or.models, 'GOOGLE/gemini-flash-lite').id, 'google/gemini-flash-lite');
  assert.strictEqual(C.findModel(or.models, 'gpt-6.2-sol').id, 'openai/gpt-6.2-sol');
  assert.strictEqual(C.findModel(or.models, 'nope'), null);
  assert.strictEqual(C.findModel(or.models, ''), null);
});

test('mergeMeta: litellm first, openrouter fills only what is missing; gemini contributes limits, never prices', () => {
  const m = C.mergeMeta([{ source: 'litellm', models: lite.models }, { source: 'openrouter', models: or.models }], 'text-embed-x');
  assert.deepStrictEqual(m, { priceIn1M: 0.02, context: 8191, source: 'litellm' });
  const g = C.mergeMeta([{ source: 'gemini', models: gem.models }, { source: 'openrouter', models: or.models }], 'gemini-flash-lite');
  assert.deepStrictEqual(g, { context: 1048576, maxCompletion: 65536, priceIn1M: 0.03, priceOut1M: 0.3, source: 'gemini+openrouter' });
  const gOnly = C.mergeMeta([{ source: 'gemini', models: gem.models }], 'gemini-flash-lite');
  assert.ok(gOnly && gOnly.priceIn1M === undefined && gOnly.priceOut1M === undefined, 'no OpenRouter -> no price guessed');
  assert.strictEqual(C.mergeMeta([{ source: 'litellm', models: lite.models }], 'unknown-model'), null);
  const mystery = C.mergeMeta([{ source: 'litellm', models: lite.models }], 'mystery-model');
  assert.strictEqual(mystery, null, 'a model with no stated field is not a catalog hit');
});

test('toRow: EUR only with a usable usd_eur, else USD labelled - never a guessed rate', () => {
  const meta = { priceIn1M: 0.7, priceOut1M: 6, context: 400000, maxCompletion: 64000, source: 'litellm' };
  const eur = C.toRow('litellm', 'gpt-6.2-sol', meta, 0.9, NOW);
  assert.strictEqual(eur.Currency, 'EUR');
  assert.strictEqual(eur.Price_In_per_1M, 0.63);
  assert.strictEqual(eur.Price_Out_per_1M, 5.4);
  for (const bad of [undefined, '', 'x', 0, -1, null]) {
    const r = C.toRow('litellm', 'gpt-6.2-sol', meta, bad, NOW);
    assert.strictEqual(r.Currency, 'USD', 'usd_eur=' + String(bad));
    assert.strictEqual(r.Price_In_per_1M, 0.7);
  }
  const noPrice = C.toRow('gemini', 'gemini-flash-lite', { context: 1048576, maxCompletion: 65536, source: 'gemini' }, 0.9, NOW);
  assert.strictEqual(noPrice.Price_In_per_1M, '');
  assert.strictEqual(noPrice.Currency, '', 'no price -> no currency claim');
});

test('planUpsert: first run inserts, same-day rerun changes nothing, a changed price bumps Rev, next day refreshes Fetched_At', () => {
  const rows = [C.toRow('litellm', 'a', { priceIn1M: 1, priceOut1M: 2, source: 's' }, 1, NOW), C.toRow('litellm', 'b', { priceIn1M: 3, priceOut1M: 4, source: 's' }, 1, NOW)];
  const p1 = C.planUpsert([], rows);
  assert.strictEqual(p1.inserts.length, 2);
  assert.strictEqual(p1.inserts[0].Rev, 1);
  const sheet = p1.inserts.map(r => Object.assign({}, r, { Rev: '1' })); /* sheet cells come back as strings/numbers */
  const p2 = C.planUpsert(sheet, rows);
  assert.deepStrictEqual([p2.inserts.length, p2.updates.length, p2.unchanged], [0, 0, 2]);
  const changed = [C.toRow('LiteLLM', 'A', { priceIn1M: 1.5, priceOut1M: 2, source: 's' }, 1, NOW), rows[1]];
  const p3 = C.planUpsert(sheet, changed);
  assert.strictEqual(p3.updates.length, 1);
  assert.strictEqual(p3.updates[0].values.Rev, 2);
  assert.strictEqual(p3.updates[0].values.Price_In_per_1M, 1.5);
  const nextDay = rows.map(r => Object.assign({}, r, { Fetched_At: '2026-12-24T10:00:00.000Z' }));
  assert.strictEqual(C.planUpsert(sheet, nextDay).updates.length, 2);
  assert.strictEqual(C.planUpsert([], [rows[0], rows[0]]).inserts.length, 1, 'duplicate in one batch inserts once');
});

/** catalog rows as the sync would store them (EUR rate 1 keeps the fixture numbers readable) */
const catalog = [
  C.toRow('litellm', 'gemini-flash-lite', C.mergeMeta([{ source: 'litellm', models: lite.models }], 'gemini-flash-lite'), 1, NOW),
  C.toRow('litellm', 'gpt-6.2-sol', C.mergeMeta([{ source: 'litellm', models: lite.models }], 'gpt-6.2-sol'), 1, NOW)
];
/** @param {string} task @param {string} model @param {number} pin @param {number} pout @param {any} [active] */
function route(task, model, pin, pout, active) { return { Task_Key: task, Order: '1', Alias: model, Model: model, Provider: '', Active: active === undefined ? 'TRUE' : active, Price_In_per_1M: pin, Price_Out_per_1M: pout }; }

test('drift: the real 10x gemini-flash-lite row (0.3/2.5 vs catalog 0.03/0.3) is flagged on both prices', () => {
  const d = C.detectDrift([route('AG-12', 'gemini-flash-lite', 0.3, 2.5)], catalog);
  assert.deepStrictEqual(d.findings.map(f => [f.field, f.routing, f.catalog]), [['Price_In_per_1M', 0.3, 0.03], ['Price_Out_per_1M', 2.5, 0.3]]);
  assert.strictEqual(d.findings[0].ratio, 9);
});

test('drift: threshold is 20 percent in both directions; exactly-on-threshold and below are not flagged', () => {
  const at = (/** @type {number} */ pin) => C.detectDrift([route('AG-01', 'gpt-6.2-sol', pin, 6)], catalog).findings.length;
  assert.strictEqual(at(0.7), 0);
  assert.strictEqual(at(0.7 * 1.19), 0);
  assert.strictEqual(at(0.7 * 0.81), 0);
  assert.strictEqual(at(0.7 * 1.25), 1, '+25 %');
  assert.strictEqual(at(0.7 * 0.5), 1, '-50 %');
});

test('drift: inactive rows, blank prices, unknown models and USD catalog rows are not compared', () => {
  assert.strictEqual(C.detectDrift([route('AG-12', 'gemini-flash-lite', 0.3, 2.5, 'FALSE')], catalog).findings.length, 0);
  assert.strictEqual(C.detectDrift([route('AG-12', 'gemini-flash-lite', 0.3, 2.5, false)], catalog).findings.length, 0);
  assert.strictEqual(C.detectDrift([route('AG-12', 'no-such-model', 9, 9)], catalog).findings.length, 0);
  assert.strictEqual(C.detectDrift([{ Task_Key: 'AG-12', Order: '1', Model: 'gemini-flash-lite', Active: 'TRUE', Price_In_per_1M: '', Price_Out_per_1M: '' }], catalog).findings.length, 0);
  const usd = [C.toRow('litellm', 'gemini-flash-lite', C.mergeMeta([{ source: 'litellm', models: lite.models }], 'gemini-flash-lite'), undefined, NOW)];
  const d = C.detectDrift([route('AG-12', 'gemini-flash-lite', 0.3, 2.5)], usd);
  assert.strictEqual(d.findings.length, 0);
  assert.strictEqual(d.skipped.length, 1);
  assert.ok(/usd_eur/.test(d.skipped[0].reason));
});

test('driftRows: deterministic DQ_ID, a still-open row is not duplicated, a resolved one allows a dated re-flag', () => {
  const f = C.detectDrift([route('AG-12', 'gemini-flash-lite', 0.3, 2.5)], catalog).findings;
  const r1 = C.driftRows(f, [], NOW);
  const base = r1.map(r => r.DQ_ID);
  assert.ok(/^DQ_price_drift_AG-12_1_[0-9a-z]+_in$/.test(base[0]) && /_out$/.test(base[1]), base.join());
  assert.strictEqual(r1[0].Type, 'price_drift');
  assert.strictEqual(r1[0].Tab, 'ModelRouting');
  assert.strictEqual(r1[0].Status, 'open');
  assert.deepStrictEqual(JSON.parse(r1[0].Raw_Value), { routing: 0.3, catalog: 0.03, deviation: 9, model: 'gemini-flash-lite', provider: 'litellm', source: 'litellm' });
  assert.strictEqual(C.driftRows(f, r1, NOW).length, 0, 'second save/sync: nothing new');
  const resolved = r1.map(r => Object.assign({}, r, { Status: 'resolved' }));
  const r3 = C.driftRows(f, resolved, NOW);
  assert.deepStrictEqual(r3.map(r => r.DQ_ID), base.map(b => b + '_20261223'));
  assert.strictEqual(C.driftRows(f, /** @type {any[]} */ (resolved).concat(r3), NOW).length, 0, 'the dated successor is open now');
});

test('driftRows: another model on the same Task|Order is a NEW finding even while the old one is still open (review: dedupe per row hid it)', () => {
  const f1 = C.detectDrift([route('AG-12', 'gemini-flash-lite', 0.3, 2.5)], catalog).findings;
  const open = C.driftRows(f1, [], NOW);
  const f2 = C.detectDrift([route('AG-12', 'gpt-6.2-sol', 7, 60)], catalog).findings;
  const r = C.driftRows(f2, open, NOW);
  assert.strictEqual(r.length, 2);
  assert.ok(r.every(x => open.every(o => o.DQ_ID !== x.DQ_ID)));
});

test('planUpsert: a blank incoming price/limit (failed or silent source) never wipes a stored value (review: transient OpenRouter failure blanked prices)', () => {
  const priced = C.toRow('litellm', 'm', { priceIn1M: 1, priceOut1M: 2, maxCompletion: 8000, source: 'litellm+openrouter' }, 1, NOW);
  const sheet = [Object.assign({}, priced, { Rev: '3' })];
  const blank = C.toRow('litellm', 'm', { maxCompletion: 8000, source: 'litellm' }, 1, '2026-12-24T10:00:00.000Z');
  const p = C.planUpsert(sheet, [blank]);
  assert.strictEqual(p.updates.length, 1, 'only Fetched_At changed');
  const v = p.updates[0].values;
  assert.strictEqual(v.Price_In_per_1M, 1);
  assert.strictEqual(v.Price_Out_per_1M, 2);
  assert.strictEqual(v.Currency, 'EUR');
  assert.strictEqual(v.Source, 'litellm+openrouter');
  assert.strictEqual(v.Rev, 4);
  const better = C.toRow('litellm', 'm', { priceIn1M: 1.5, priceOut1M: 2, maxCompletion: 8000, source: 'litellm' }, 1, NOW);
  assert.strictEqual(C.planUpsert(sheet, [better]).updates[0].values.Price_In_per_1M, 1.5, 'a real new value still wins');
});

test('prefill: min(task default, maxCompletion), timeout = clamp(maxTokens/50, 30, 120); unknown fields stay absent', () => {
  assert.deepStrictEqual(C.prefill({ priceIn1M: 0.7, priceOut1M: 6, maxCompletion: 64000 }, 4096), { priceIn: 0.7, priceOut: 6, maxTokens: 4096, timeoutS: 82 });
  assert.deepStrictEqual(C.prefill({ maxCompletion: 2000 }, 4096), { maxTokens: 2000, timeoutS: 40 });
  assert.strictEqual(C.prefill({ maxCompletion: 1000 }, 4096).timeoutS, 30, 'floor 30 s');
  assert.strictEqual(C.prefill({}, 4000).timeoutS, 80, 'the live AG-02 case: 4000 tokens = 80 s, not 16 s (a Sonnet planner call takes 12-26 s)');
  assert.strictEqual(C.prefill({ maxCompletion: 64000 }, 64000).timeoutS, 120);
  assert.deepStrictEqual(C.prefill({ priceIn1M: 1 }, undefined), { priceIn: 1 });
  assert.deepStrictEqual(C.prefill({}, 4096), { maxTokens: 4096, timeoutS: 82 });
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
