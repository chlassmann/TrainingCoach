// @ts-check
'use strict';
/** MIG-40 gateway core (server/llm_core.js): acceptance tests with injected fetch/clock. Usage: node tests/llm_core_test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const LlmCore = require('../server/llm_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).message)); }
}

const ROUTING = [
  { Task_Key: 'AG-01', Order: 2, Alias: 'fb-model', Model: 'fb-model', Timeout_s: 6, Max_Tokens: 400, Temperature: 0.3, Price_In_per_1M: 0.3, Price_Out_per_1M: 1.2, Active: true },
  { Task_Key: 'AG-01', Order: 1, Alias: 'main-model', Model: 'main-model', Timeout_s: 6, Max_Tokens: 400, Temperature: 0.3, Price_In_per_1M: 0.4, Price_Out_per_1M: 2, Active: true },
  { Task_Key: 'AG-01', Order: 3, Alias: 'off-model', Model: 'off-model', Timeout_s: 6, Active: false },
  { Task_Key: 'AG-02', Order: 1, Alias: 'plan', Model: 'plan', Timeout_s: 50, Max_Tokens: 4000, Temperature: 0.2, Price_In_per_1M: 0.5, Price_Out_per_1M: 1.5, Active: 'TRUE' }
];
const SCHEMA = { name: 'answer', schema: { type: 'object', required: ['text'], properties: { text: { type: 'string' } }, additionalProperties: false } };

/** @param {string} content @param {Record<string,string>=} headers */
const ok = (content, headers) => ({ status: 200, headers: headers || {}, body: JSON.stringify({ model: 'x', choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 50 } } }) });

/** Harness: script = list of responses (or functions) consumed in order; clock advances by `ms` per fetch and by sleeps. */
/** @param {any[]} script @param {{fetchMs?:number, spend?:number}=} opts @returns {{deps:any, cfg:any, sleeps:number[], fetches:any[]}} */
function harness(script, opts) {
  const o = opts || {};
  let t = 1000000;
  /** @type {number[]} */
  const sleeps = [];
  /** @type {any[]} */
  const fetches = [];
  const deps = {
    now: () => t,
    sleep: (/** @type {number} */ ms) => { sleeps.push(ms); t += ms; },
    random: () => 0.5,
    fetch: (/** @type {string} */ url, /** @type {any} */ f) => { fetches.push({ url, f }); t += o.fetchMs || 100; const r = script.shift(); return typeof r === 'function' ? r() : r; }
  };
  const cfg = { baseUrl: 'https://proxy.example/', key: 'sk-secret', usdEur: 0.9, routing: ROUTING, budgetEur: 30, spendEur: o.spend || 0, warnPct: 80 };
  return { deps, cfg, sleeps, fetches };
}
const REQ = { task: 'AG-01', messages: [{ role: 'user', content: 'hi' }], sync: true, opId: 'op1', jobId: 'J1' };

test('review: empty 200 (no content, no tool calls) without schema is retried / falls back, not ok', () => {
  const h = harness([ok(''), ok(''), ok(''), ok('antwort')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.strictEqual(r.result.content, 'antwort');
});

test('review F1: skipPrimary marks the fallback honestly: Fallback_Used=true on the usage row and fallbackUsed=true in the result', () => {
  const h = harness([ok('antwort')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { maxTotalMs: 60000, skipPrimary: true }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.modelUsed, 'x');
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.deepStrictEqual(r.usageRows.map((u) => u.Fallback_Used), [true]);
  assert.ok(/fb-model/.test(JSON.stringify(h.fetches[0].f)), 'the fallback row was called');
  const n = LlmCore.call(harness([ok('a')]).deps, harness([]).cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.deepStrictEqual([n.result.fallbackUsed, n.usageRows[0].Fallback_Used], [false, false], 'without skipPrimary the primary stays unflagged');
});

test('review: schema validator enforces minimum/maximum/minItems/maxItems/const/anyOf and rejects unsupported keywords', () => {
  const v = (/** @type {any} */ sc, /** @type {any} */ val) => LlmCore.validate(sc, val);
  assert.ok(v({ type: 'number', minimum: 1 }, 0).length);
  assert.ok(v({ type: 'number', maximum: 5 }, 6).length);
  assert.ok(v({ type: 'array', minItems: 2 }, [1]).length);
  assert.ok(v({ type: 'array', maxItems: 1 }, [1, 2]).length);
  assert.ok(v({ const: 'a' }, 'b').length);
  assert.strictEqual(v({ anyOf: [{ type: 'null' }, { type: 'number' }] }, null).length, 0);
  assert.ok(v({ anyOf: [{ type: 'null' }, { type: 'number' }] }, 'x').length);
  assert.ok(v({ $ref: '#/x' }, 1).some((/** @type {string} */ e) => /unsupported/.test(e)));
  assert.ok(v({ pattern: '^a' }, 'a').some((/** @type {string} */ e) => /unsupported/.test(e)));
});

test('acceptance: forced primary failure returns the fallback result, one usage row per attempt', () => {
  const h = harness([{ status: 500, body: 'x' }, { status: 500, body: 'x' }, { status: 500, body: 'x' }, ok('antwort')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.strictEqual(r.result.content, 'antwort');
  assert.strictEqual(r.usageRows.length, 4);
  assert.deepStrictEqual(r.usageRows.map((u) => u.Status), ['error', 'error', 'error', 'ok']);
  assert.deepStrictEqual(r.usageRows.map((u) => u.Fallback_Used), [false, false, false, true]);
  assert.strictEqual(h.fetches[3].f.payload.model, 'fb-model');
});

test('acceptance: invalid JSON -> one repair on the same model, then schema_fail and fallback', () => {
  const h = harness([ok('kein json'), ok('{"nope":1}'), ok('{"text":"gut"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { schema: SCHEMA }));
  assert.strictEqual(r.result.ok, true);
  assert.deepStrictEqual(r.result.parsed, { text: 'gut' });
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.strictEqual(h.fetches[0].f.payload.model, 'main-model');
  assert.strictEqual(h.fetches[1].f.payload.model, 'main-model', 'repair uses the same model');
  assert.strictEqual(h.fetches[1].f.payload.messages.length, 3, 'repair appends the error message');
  assert.strictEqual(h.fetches[2].f.payload.model, 'fb-model');
  assert.deepStrictEqual(r.usageRows.map((u) => u.Status), ['schema_fail', 'schema_fail', 'ok']);
  assert.deepStrictEqual(r.usageRows.map((u) => u.Repair_Used), [true, true, false], 'the fallback model needed no repair');
  assert.deepStrictEqual(r.usageRows.map((u) => u.Schema_Valid), [false, false, true]);
});

test('repair succeeds on the same model: no fallback, Repair_Used true, Schema_Valid true', () => {
  const h = harness([ok('{"text":1}'), ok('{"text":"ok"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { schema: SCHEMA }));
  assert.strictEqual(r.result.fallbackUsed, false);
  assert.strictEqual(r.result.repairUsed, true);
  assert.deepStrictEqual(r.usageRows.map((u) => [u.Status, u.Schema_Valid]), [['schema_fail', false], ['ok', true]]);
});

test('schema invalid on every model: ok=false SCHEMA_FAIL, never a parsed result', () => {
  const h = harness([ok('x'), ok('x'), ok('x'), ok('x')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { schema: SCHEMA }));
  assert.strictEqual(r.result.ok, false);
  assert.strictEqual(r.result.code, 'SCHEMA_FAIL');
  assert.strictEqual(r.usageRows.length, 4);
});

test('JSON in a code fence parses; additionalProperties:false is enforced', () => {
  assert.deepStrictEqual(LlmCore.parseJson('```json\n{"a":1}\n```'), { a: 1 });
  assert.deepStrictEqual(LlmCore.validate(SCHEMA.schema, { text: 'a', extra: 1 }), ['$.extra: not allowed']);
  assert.deepStrictEqual(LlmCore.validate({ type: 'array', items: { type: 'integer' } }, [1, 2.5]), ['$[1]: type number, expected integer']);
  assert.deepStrictEqual(LlmCore.validate({ enum: ['a'] }, 'b'), ['$: value not in enum']);
});

test('budget: 429 whose body names the budget is BUDGET (no retry, no fallback, no usage row); a plain 429 is retried with Retry-After', () => {
  const h = harness([{ status: 429, body: '{"error":{"type":"budget_exceeded","message":"Budget has been exceeded"}}' }]);
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.result.code, 'BUDGET');
  assert.strictEqual(h.fetches.length, 1);
  assert.strictEqual(r.usageRows.length, 0);
  const h2 = harness([{ status: 429, headers: { 'Retry-After': '1' }, body: 'rate limit' }, ok('danach')]);
  const r2 = LlmCore.call(h2.deps, h2.cfg, REQ);
  assert.strictEqual(r2.result.ok, true);
  assert.deepStrictEqual(h2.sleeps, [1000], 'Retry-After honoured');
  assert.strictEqual(r2.usageRows[0].Status, 'error');
});

test('budget classifier: only LiteLLM markers; a 429 echoing the word Zeitbudget is a rate limit', () => {
  assert.strictEqual(LlmCore.classify({ status: 408, body: 'Request timed out' }), 'timeout');
  assert.strictEqual(LlmCore.classify({ status: 429, body: 'Rate limit for prompt: Zeitbudget 60 Minuten' }), 'rate_limit');
  assert.strictEqual(LlmCore.classify({ status: 400, body: '{"error":{"type":"budget_exceeded"}}' }), 'budget');
  assert.strictEqual(LlmCore.classify({ status: 401, body: 'ExceededBudget: Key over budget' }), 'budget');
});

test('budget guard: month-to-date >= budget returns BUDGET without any fetch; warn state at 80 %', () => {
  const h = harness([], { spend: 30 });
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.result.code, 'BUDGET');
  assert.strictEqual(h.fetches.length, 0);
  assert.deepStrictEqual(LlmCore.budgetState(24, 30, 80), { state: 'warn', pct: 80 });
  assert.strictEqual(LlmCore.budgetState(23.9, 30, 80).state, 'ok');
  assert.strictEqual(LlmCore.monthSpend([{ Ts: '2026-11-03T10:00:00Z', Cost_EUR: 1.5 }, { Ts: '2026-10-30T10:00:00Z', Cost_EUR: 9 }, { Ts: '2026-11-04T10:00:00Z', Cost_EUR: '0.25' }], '2026-11'), 1.75);
  assert.strictEqual(LlmCore.monthSpend([{ Ts: new Date('2026-11-05T08:00:00Z'), Cost_EUR: 2 }], '2026-11'), 2, 'Ts as a Date cell');
});

test('4xx other than 429 is not retried and does not fall back', () => {
  const h = harness([{ status: 400, body: 'bad request' }, ok('x')]);
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.result.ok, false);
  assert.strictEqual(r.result.code, 'REJECTED');
  assert.strictEqual(h.fetches.length, 1);
});

test('sync budget: 6 s timeout sent to the proxy; fallback skipped when < 2 s of the 8 s remain', () => {
  const h = harness([{ status: 0, error: 'timeout' }, ok('zu spaet')], { fetchMs: 6500 });
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(h.fetches[0].f.payload.timeout, 6);
  assert.strictEqual(h.fetches[0].f.timeoutS, 6);
  assert.strictEqual(r.result.ok, false);
  assert.strictEqual(r.result.code, 'TIMEOUT');
  assert.strictEqual(h.fetches.length, 1, 'only 1.5 s left: no retry, no fallback');
  assert.strictEqual(r.usageRows[0].Status, 'timeout');
});

test('sync budget: fallback is used when >= 2 s remain after a fast timeout/server error', () => {
  const h = harness([{ status: 503, body: 'x' }, { status: 503, body: 'x' }, { status: 503, body: 'x' }, ok('fb')], { fetchMs: 100 });
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  // 8 s total: attempts at ~100 ms each, backoff 1 s + 2 s, then fallback with ~4.6 s left
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.deepStrictEqual(h.sleeps, [1000, 2000]);
  const fbTimeout = h.fetches[3].f.payload.timeout; // left ~4.7 s of 8 s: the fallback must not be allowed its full 6 s
  assert.ok(fbTimeout <= 4 && fbTimeout >= 1, 'fallback timeout capped by the time left, got ' + fbTimeout);
  assert.strictEqual(h.fetches[3].f.timeoutS, fbTimeout);
});

test('cost: priced route, header 100x+ above the token estimate is rejected (MIG-40 live: 7079601 EUR for 15+4 tokens)', () => {
  const route = { Price_In_per_1M: 0.3, Price_Out_per_1M: 1.2 };
  const c = LlmCore.cost({ 'x-litellm-response-cost': '7695219.13' }, { promptTokens: 15, completionTokens: 4 }, route, 0.92);
  assert.strictEqual(c.source, 'price_table_header_rejected');
  assert.ok(c.costEur < 0.001, 'cost must be the token estimate, got ' + c.costEur);
});

test('cost: header <= 1 EUR but > 100x the priced token estimate is rejected', () => {
  const route = { Price_In_per_1M: 0.3, Price_Out_per_1M: 1.2 };
  const c = LlmCore.cost({ 'x-litellm-response-cost': '0.5' }, { promptTokens: 15, completionTokens: 4 }, route, 0.92);
  assert.strictEqual(c.source, 'price_table_header_rejected');
});

test('cost: unpriced route (blank prices) still uses a plausible header', () => {
  const c = LlmCore.cost({ 'x-litellm-response-cost': '0.05' }, { promptTokens: 1000, completionTokens: 100 }, {}, 0.92);
  assert.strictEqual(c.source, 'proxy_header', 'no price row means the header is the only cost signal');
  assert.strictEqual(c.costEur, 0.046);
});

test('cost: plausible priced header is used', () => {
  const route = { Price_In_per_1M: 0.3, Price_Out_per_1M: 1.2 };
  const plausible = LlmCore.cost({ 'x-litellm-response-cost': '0.01' }, { promptTokens: 1000, completionTokens: 0 }, route, 0.92);
  assert.strictEqual(plausible.source, 'proxy_header', 'a plausible header is still used');
});

test('cost: unpriced route keeps a legitimate header > 1 EUR (no silent 0 in the budget sum)', () => {
  const c = LlmCore.cost({ 'x-litellm-response-cost': '1.5' }, { promptTokens: 200000, completionTokens: 4000 }, {}, 1);
  assert.strictEqual(c.source, 'proxy_header');
  assert.strictEqual(c.costEur, 1.5);
});

test('cost: priced route with no usage (0 tokens) rejects a bogus header and books 0, logged as rejected', () => {
  const route = { Price_In_per_1M: 0.3, Price_Out_per_1M: 1.2 };
  const c = LlmCore.cost({ 'x-litellm-response-cost': '7695219' }, { promptTokens: 0, completionTokens: 0 }, route, 0.92);
  assert.strictEqual(c.source, 'price_table_header_rejected');
  assert.strictEqual(c.costEur, 0);
});

test('call: unpriced route with a 1.5 EUR header counts 1.5 EUR in month-to-date spend', () => {
  const h = harness([ok('a', { 'x-litellm-response-cost': '1.5' })]);
  h.cfg.usdEur = 1;
  h.cfg.routing = [{ Task_Key: 'AG-01', Order: 1, Alias: 'm', Model: 'm', Timeout_s: 6, Active: true }];
  const rows = LlmCore.call(h.deps, h.cfg, REQ).usageRows;
  assert.strictEqual(rows[0].Cost_EUR, 1.5);
  assert.strictEqual(LlmCore.monthSpend(rows, new Date(h.deps.now()).toISOString().slice(0, 7)), 1.5);
});

test('call: priced route with a rejected header records the token estimate in usageRows', () => {
  const h = harness([ok('a', { 'x-litellm-response-cost': '7695219.13' })]);
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.usageRows[0].Cost_Source, 'price_table_header_rejected');
  assert.strictEqual(r.usageRows[0].Cost_EUR, 0.0006); // 1000*0.4/1e6 + 100*2/1e6 (AG-01 main-model)
});

test('cost sources are exactly the LlmUsage.Cost_Source enum in tabs.json', () => {
  const tabs = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8'));
  const enumVals = tabs.tabs.find((/** @type {any} */ t) => t.tab === 'LlmUsage').columns.find((/** @type {any} */ c) => c.name === 'Cost_Source').enum;
  const seen = new Set([
    LlmCore.cost({ 'x-litellm-response-cost': '0.01' }, { promptTokens: 1000, completionTokens: 0 }, { Price_In_per_1M: 0.3 }, 0.92).source,
    LlmCore.cost({}, { promptTokens: 1000, completionTokens: 0 }, { Price_In_per_1M: 0.3 }, 0.92).source,
    LlmCore.cost({ 'x-litellm-response-cost': '7695219' }, { promptTokens: 15, completionTokens: 4 }, { Price_In_per_1M: 0.3 }, 0.92).source
  ]);
  assert.deepStrictEqual([...seen].filter((s) => !enumVals.includes(s)), [], 'source not in tabs.json enum');
  assert.ok(seen.has('price_table_header_rejected') && seen.has('proxy_header') && seen.has('price_table'));
});

test('job mode: default total limit < 4 min, per-call timeout capped by it', () => {
  const h = harness([{ status: 0, error: 'timeout' }, { status: 0, error: 'timeout' }, { status: 0, error: 'timeout' }, { status: 0, error: 'timeout' }], { fetchMs: 50000 });
  const r = LlmCore.call(h.deps, h.cfg, { task: 'AG-02', messages: [{ role: 'user', content: 'x' }], opId: 'o' });
  assert.strictEqual(r.result.ok, false);
  assert.ok(r.result.latencyMs < 240000, 'job call stays under 4 min, got ' + r.result.latencyMs);
  assert.ok(h.fetches.every((/** @type {any} */ f) => f.f.payload.timeout <= 50));
});

test('cost: header (USD) x rate when > 0, price table when 0.0 or no rate; usage tokens recorded', () => {
  const h = harness([ok('a', { 'X-LiteLLM-Response-Cost': '0.01' })]);
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.usageRows[0].Cost_Source, 'proxy_header');
  assert.strictEqual(r.usageRows[0].Cost_EUR, 0.009);
  assert.strictEqual(r.usageRows[0].Tokens_In, 1000);
  assert.strictEqual(r.usageRows[0].Cached_Tokens, 50);
  const h2 = harness([ok('a', { 'x-litellm-response-cost': '0.0' })]);
  const r2 = LlmCore.call(h2.deps, h2.cfg, REQ);
  assert.strictEqual(r2.usageRows[0].Cost_Source, 'price_table');
  assert.strictEqual(r2.usageRows[0].Cost_EUR, 0.0006); // 1000*0.4/1e6 + 100*2/1e6
  const h3 = harness([ok('a', { 'x-litellm-response-cost': '0.01' })]);
  delete h3.cfg.usdEur;
  assert.strictEqual(LlmCore.call(h3.deps, h3.cfg, REQ).usageRows[0].Cost_Source, 'price_table', 'no FX rate: never mix USD into EUR');
});

test('price guard: a date in a price cell (German-locale "1.2" typed as date) drops the route and names the alias', () => {
  const rows = [
    { Task_Key: 'AG-03', Order: 1, Alias: 'bad-date', Model: 'm1', Timeout_s: 6, Max_Tokens: 400, Temperature: 0.3, Price_In_per_1M: 0.4, Price_Out_per_1M: new Date('2026-01-31T23:00:00Z'), Active: true },
    { Task_Key: 'AG-03', Order: 2, Alias: 'bad-text', Model: 'm2', Timeout_s: 6, Max_Tokens: 400, Temperature: 0.3, Price_In_per_1M: '2026-01-31T23:00:00Z', Price_Out_per_1M: 1.2, Active: true },
    { Task_Key: 'AG-03', Order: 3, Alias: 'good', Model: 'm3', Timeout_s: 6, Max_Tokens: 400, Temperature: 0.3, Price_In_per_1M: 0.4, Price_Out_per_1M: 2, Active: true }
  ];
  assert.deepStrictEqual(LlmCore.routesFor(rows, 'AG-03').map((r) => r.Alias), ['good']);
  assert.deepStrictEqual(LlmCore.invalidPriceAliases(rows, 'AG-03'), ['bad-date', 'bad-text']);
  const h = harness([ok('a')]);
  const r = LlmCore.call(h.deps, Object.assign({}, h.cfg, { routing: rows }), Object.assign({}, REQ, { task: 'AG-03' }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h.fetches[0].f.payload.model, 'good', 'the date-priced route is never called');
});

test('routing: inactive rows skipped, Order respected, unknown task = NO_ROUTE, request shape from the sheet row', () => {
  assert.deepStrictEqual(LlmCore.routesFor(ROUTING, 'AG-01').map((r) => r.Alias), ['main-model', 'fb-model']);
  assert.strictEqual(LlmCore.routesFor(ROUTING, 'AG-02').length, 1, "Active 'TRUE' string counts");
  const h = harness([]);
  assert.strictEqual(LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { task: 'AG-99' })).result.code, 'NO_ROUTE');
  const h2 = harness([ok('{"text":"a"}')]);
  LlmCore.call(h2.deps, h2.cfg, Object.assign({}, REQ, { schema: SCHEMA }));
  const p = h2.fetches[0].f.payload;
  assert.strictEqual(p.max_tokens, 400);
  assert.strictEqual(p.temperature, 0.3);
  assert.strictEqual(p.stream, false);
  assert.strictEqual(p.response_format.type, 'json_schema');
  assert.strictEqual(h2.fetches[0].url, 'https://proxy.example/v1/chat/completions');
  assert.strictEqual(h2.fetches[0].f.headers['x-request-id'], 'op1');
});

test('usage rows carry only TAB-24 columns (schema contract) and no secret or prompt text', () => {
  const tabs = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
  const cols = tabs.find((/** @type {any} */ t) => t.tab === 'LlmUsage').columns.map((/** @type {any} */ c) => c.name);
  const h = harness([ok('geheim-antwort')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { messages: [{ role: 'user', content: 'geheimer-prompt' }] }));
  assert.deepStrictEqual(Object.keys(r.usageRows[0]).filter((k) => cols.indexOf(k) < 0), []);
  const dump = JSON.stringify(r.usageRows);
  assert.ok(dump.indexOf('sk-secret') < 0 && dump.indexOf('geheimer-prompt') < 0 && dump.indexOf('geheim-antwort') < 0);
  const enums = tabs.find((/** @type {any} */ t) => t.tab === 'LlmUsage').columns.filter((/** @type {any} */ c) => c.enum);
  enums.forEach((/** @type {any} */ c) => assert.ok(c.enum.indexOf(r.usageRows[0][c.name]) >= 0, c.name + ' enum'));
});

// ---------- per-route provider (Gemini direct, OpenAI-compatible endpoint) ----------
const GEM_URL = 'https://gemini.example/v1beta/openai';
/** @param {any[]} script @returns {any} harness whose AG-09 routing is a Gemini primary and a proxy fallback */
function gemHarness(script) {
  const h = harness(script);
  h.cfg.routing = [
    { Task_Key: 'AG-09', Order: 1, Alias: 'gemini-3.6-flash', Model: 'gemini-3.6-flash', Timeout_s: 50, Max_Tokens: 1500, Temperature: 0, Price_In_per_1M: 0.5, Price_Out_per_1M: 3, Active: true, Provider: 'gemini' },
    { Task_Key: 'AG-09', Order: 2, Alias: 'mistral-medium-3', Model: 'mistral-medium-3', Timeout_s: 50, Max_Tokens: 1500, Temperature: 0, Price_In_per_1M: 0.4, Price_Out_per_1M: 2, Active: true }
  ];
  h.cfg.providers = { gemini: { baseUrl: GEM_URL, key: 'gem-secret' } };
  return h;
}
const REQ9 = { task: 'AG-09', messages: [{ role: 'user', content: 'x' }], schema: SCHEMA, maxTotalMs: 60000, opId: 'op9', jobId: 'J9' };

test('provider gemini: own URL and key, no LiteLLM-only payload fields, no strict, cost from the price table', () => {
  const h = gemHarness([ok('{"text":"a"}', { 'x-litellm-response-cost': '9' })]);
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  const f = h.fetches[0];
  assert.strictEqual(f.url, GEM_URL + '/chat/completions');
  assert.strictEqual(f.f.headers.Authorization, 'Bearer gem-secret');
  const p = f.f.payload;
  assert.strictEqual(p.model, 'gemini-3.6-flash');
  ['timeout', 'metadata', 'user'].forEach((k) => assert.ok(!(k in p), k + ' must not go to Gemini'));
  assert.strictEqual(p.response_format.type, 'json_schema');
  assert.ok(!('strict' in p.response_format.json_schema), 'no strict flag');
  assert.strictEqual(r.usageRows[0].Cost_Source, 'price_table', 'a foreign cost header is ignored');
  assert.ok(JSON.stringify(r.usageRows).indexOf('gem-secret') < 0);
});

test('provider gemini: the proxy fallback still uses the proxy URL, key and payload', () => {
  const h = gemHarness([{ status: 503, body: 'x' }, { status: 503, body: 'x' }, { status: 503, body: 'x' }, ok('{"text":"b"}')]);
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.fallbackUsed, true);
  const last = h.fetches[h.fetches.length - 1];
  assert.strictEqual(last.url, 'https://proxy.example/v1/chat/completions');
  assert.strictEqual(last.f.headers.Authorization, 'Bearer sk-secret');
  assert.strictEqual(last.f.payload.user, 'owner');
});

test('provider gemini without a configured key: that route is skipped, the proxy fallback runs; only gemini routes = NOT_CONFIGURED', () => {
  const h = gemHarness([ok('{"text":"c"}')]);
  h.cfg.providers = {};
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h.fetches[0].url, 'https://proxy.example/v1/chat/completions');
  assert.strictEqual(r.result.fallbackUsed, true, 'it ran on the second row, so it is flagged as fallback');
  const h2 = gemHarness([]);
  h2.cfg.providers = {};
  h2.cfg.routing = h2.cfg.routing.slice(0, 1);
  const n = LlmCore.call(h2.deps, h2.cfg, REQ9);
  assert.strictEqual(n.result.code, 'NOT_CONFIGURED');
  assert.strictEqual(h2.fetches.length, 0, 'no call was made');
});

test('review: a Gemini 4xx (bad schema, retired model) falls back to the next row without retries; the last row ends REJECTED', () => {
  const h = gemHarness([{ status: 400, body: 'invalid argument' }, ok('{"text":"d"}')]);
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.strictEqual(h.fetches.length, 2, 'one Gemini attempt, then the proxy row');
  const h2 = gemHarness([{ status: 404, body: 'model not found' }]);
  h2.cfg.routing = h2.cfg.routing.slice(0, 1);
  const n = LlmCore.call(h2.deps, h2.cfg, REQ9);
  assert.deepStrictEqual([n.result.ok, n.result.code], [false, 'REJECTED']);
  const p = gemHarness([{ status: 400, body: 'bad' }]); // proxy 4xx stays final (D80 5)
  p.cfg.routing = [Object.assign({}, p.cfg.routing[1], { Order: 1 }), Object.assign({}, p.cfg.routing[1], { Order: 2, Alias: 'other' })];
  assert.strictEqual(LlmCore.call(p.deps, p.cfg, REQ9).result.code, 'REJECTED');
  assert.strictEqual(p.fetches.length, 1);
});

test('review: a Gemini row with a blank price cell is not used (cost would book 0 and hide the spend): BAD_PRICE or the proxy row', () => {
  const h = gemHarness([ok('{"text":"e"}')]);
  h.cfg.routing[0].Price_In_per_1M = ''; h.cfg.routing[0].Price_Out_per_1M = '';
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h.fetches[0].url, 'https://proxy.example/v1/chat/completions');
  const h2 = gemHarness([]);
  h2.cfg.routing = h2.cfg.routing.slice(0, 1); h2.cfg.routing[0].Price_In_per_1M = '';
  assert.strictEqual(LlmCore.call(h2.deps, h2.cfg, REQ9).result.code, 'BAD_PRICE');
});

test('review: only GEMINI configured (no proxy URL/key): a Gemini row works, a proxy row is skipped, never "undefined/v1/..."', () => {
  const h = gemHarness([ok('{"text":"f"}')]);
  h.cfg.baseUrl = ''; h.cfg.key = '';
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h.fetches[0].url, GEM_URL + '/chat/completions');
  const h2 = gemHarness([]);
  h2.cfg.baseUrl = ''; h2.cfg.key = ''; h2.cfg.routing = h2.cfg.routing.slice(1);
  assert.strictEqual(LlmCore.call(h2.deps, h2.cfg, REQ9).result.code, 'NOT_CONFIGURED');
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
