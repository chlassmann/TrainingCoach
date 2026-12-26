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

test('P3-2: cfg.maxTries caps the route retries (Config llm_max_tries); DEFAULTS exports the inert fallbacks', () => {
  const err500 = () => ({ status: 500, headers: {}, body: '' });
  const h1 = harness([err500, ok('antwort')]);
  h1.cfg.maxTries = 1; /* Config llm_max_tries = 1: a failed route row is NOT retried */
  const r1 = LlmCore.call(h1.deps, h1.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(r1.result.ok, true);
  assert.strictEqual(r1.result.fallbackUsed, true, 'maxTries=1: the 500 goes straight to the fallback route');
  const h2 = harness([err500, ok('antwort')]); /* default maxTries=3 */
  const r2 = LlmCore.call(h2.deps, h2.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(r2.result.ok, true);
  assert.strictEqual(r2.result.fallbackUsed, false, 'default: the primary route is retried and succeeds');
  assert.strictEqual(h2.fetches.length, 2, 'one failed attempt + the successful retry, both on the primary');
  assert.deepStrictEqual(LlmCore.DEFAULTS, { syncTotalMs: 8000, jobTotalMs: 200000, maxTries: 3 }, 'the adapter (ApiLlm_config_) falls back to these');
});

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

test('debug hook: every raw response arrives before parsing, including retries and fallback; hook failures never break the LLM call', () => {
  const h = harness([{ status: 500, body: '{"error":"raw-one"}' }, { status: 500, body: '{"error":"raw-two"}' }, { status: 500, body: '{"error":"raw-three"}' }, ok('antwort')]);
  /** @type {any[]} */
  const events = [];
  h.deps.onResponse = (/** @type {any} */ e) => events.push(e);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { maxTotalMs: 60000, messages: [{ role: 'user', content: 'geheimer-prompt' }] }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(events.length, 4);
  assert.strictEqual(events[0].body, '{"error":"raw-one"}');
  assert.strictEqual(events[3].body, ok('antwort').body);
  assert.deepStrictEqual(events.map((/** @type {any} */ e) => e.attempt), [1, 2, 3, 1]);
  assert.deepStrictEqual(events.map((/** @type {any} */ e) => e.fallback), [false, false, false, true]);
  assert.ok(events.every((/** @type {any} */ e) => e.task === 'AG-01' && e.opId === 'op1' && e.jobId === 'J1'));
  assert.ok(!JSON.stringify(events).includes('sk-secret'));
  assert.ok(!JSON.stringify(events).includes('geheimer-prompt'));
  const broken = harness([ok('trotzdem')]);
  broken.deps.onResponse = () => { throw new Error('logging failed'); };
  assert.strictEqual(LlmCore.call(broken.deps, broken.cfg, REQ).result.content, 'trotzdem');
});

test('debug hook: onSchemaFail reports validator paths (no values) for each invalid answer, repair flag set on the retry; hook errors are swallowed', () => {
  const h = harness([ok('{"text":5,"KEYSENTINEL-7":"VALSENTINEL-9"}'), ok('not json'), ok('{"text":"fertig"}')]);
  /** @type {any[]} */
  const events = [];
  h.deps.onSchemaFail = (/** @type {any} */ e) => events.push(e);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ, { schema: SCHEMA, maxTotalMs: 60000 }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(events.length, 2);
  assert.deepStrictEqual(events.map((/** @type {any} */ e) => [e.repair, e.fallback]), [[false, false], [true, false]]);
  assert.ok(events[0].errors.length >= 1 && events[0].errorCount === events[0].errors.length);
  assert.deepStrictEqual(events[1].errors, ['invalid JSON']);
  assert.ok(events.every((/** @type {any} */ e) => e.task === 'AG-01' && e.jobId === 'J1' && e.chars > 0));
  assert.deepStrictEqual(events[0].errors, ['$.text: type integer, expected string', '$.<extra key>: not allowed'], 'exact masked error list');
  assert.ok(!/SENTINEL/.test(JSON.stringify(events)), 'neither response values nor model-chosen keys reach the hook');
  const b = harness([ok('kaputt'), ok('kaputt'), ok('{"text":"ok"}')]);
  b.deps.onSchemaFail = () => { throw new Error('logging failed'); };
  assert.strictEqual(LlmCore.call(b.deps, b.cfg, Object.assign({}, REQ, { schema: SCHEMA, maxTotalMs: 60000 })).result.ok, true);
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
  // month in the sheet timezone: 23:30Z on 30.11. is already 1.12. in Berlin (UTC+1); the UTC prefix would book it to November
  const berlin = (/** @type {Date} */ d) => new Date(d.getTime() + 3600000).toISOString().slice(0, 7);
  const edge = [{ Ts: '2026-11-30T23:30:00.000Z', Cost_EUR: 3 }, { Ts: '2026-11-15T10:00:00.000Z', Cost_EUR: 1 }];
  assert.strictEqual(LlmCore.monthSpend(edge, '2026-12', berlin), 3, 'sheet-timezone December');
  assert.strictEqual(LlmCore.monthSpend(edge, '2026-11', berlin), 1);
  assert.strictEqual(LlmCore.monthSpend(edge, '2026-11'), 4, 'default stays the UTC prefix');
});

test('proxy 4xx other than 429 is not retried on the same row, but the next row is tried (like a direct-provider 4xx)', () => {
  const h = harness([{ status: 400, body: JSON.stringify({ error: { message: 'Invalid model name' } }) }, ok('x')]);
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.fallbackUsed, true);
  assert.strictEqual(h.fetches.length, 2, 'row 1 once (no retry), then row 2');
  assert.strictEqual(r.usageRows[0].Status, 'error');
});

test('4xx reason never echoes credentials or long opaque tokens (Jobs.Error / AppLog are retained)', () => {
  const msg = 'Invalid proxy server token passed. Received API Key = sk-abcdef1234567890WXYZ, Key Hash (Token) = 88dc28d0f030c55ed4ab77ed8faf098196cb1c05df778539800c9f1243fe6b4b; Authorization: Bearer eyJhbGciOi.payload.sig';
  const h = harness([{ status: 401, body: JSON.stringify({ error: { message: msg } }) }]);
  h.cfg.routing = [h.cfg.routing.filter((/** @type {any} */ x) => x.Task_Key === 'AG-01')[0]];
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.result.code, 'REJECTED');
  assert.ok(!/sk-abcdef|88dc28d0|eyJhbGci/.test(r.result.reason || ''), 'redacted: ' + r.result.reason);
  assert.ok(/Invalid proxy server token passed/.test(r.result.reason || ''), 'readable part kept');
});

test('proxy 4xx on every row: REJECTED carries the HTTP status and the provider reason (short, no retry)', () => {
  const long = 'x'.repeat(400);
  const h = harness([{ status: 400, body: JSON.stringify({ error: { message: 'Invalid model name' } }) }, { status: 404, body: JSON.stringify({ error: { message: long } }) }]);
  const r = LlmCore.call(h.deps, h.cfg, REQ);
  assert.strictEqual(r.result.ok, false);
  assert.strictEqual(r.result.code, 'REJECTED');
  assert.strictEqual(h.fetches.length, 2);
  assert.strictEqual(r.result.status, 404, 'status of the last row');
  assert.ok(r.result.reason && r.result.reason.length <= 160, 'reason is short: ' + (r.result.reason || '').length);
  const h2 = harness([{ status: 400, body: JSON.stringify({ error: { message: 'Invalid model name' } }) }]);
  h2.cfg.routing = [h2.cfg.routing.filter((/** @type {any} */ x) => x.Task_Key === 'AG-01')[0]];
  const r2 = LlmCore.call(h2.deps, h2.cfg, REQ);
  assert.strictEqual(r2.result.reason, 'Invalid model name');
  const h3 = harness([{ status: 400, body: 'plain text body' }]);
  h3.cfg.routing = [h3.cfg.routing.filter((/** @type {any} */ x) => x.Task_Key === 'AG-01')[0]];
  assert.strictEqual(LlmCore.call(h3.deps, h3.cfg, REQ).result.reason, 'http 400', 'only a JSON error.message is quoted; a plain body never is');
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

test('P1-2: blank, 0 or non-numeric Timeout_s no longer means a silent 1 s timeout — cfg.timeoutDefaultS (else 50) applies and is surfaced as a warning', () => {
  const mk = (/** @type {any} */ timeoutCell, /** @type {number=} */ cfgDefault = undefined) => {
    const h = harness([ok('antwort')]);
    h.cfg.routing = [{ Task_Key: 'AG-01', Order: 1, Alias: 'm', Model: 'm', Timeout_s: timeoutCell, Active: true }];
    if (cfgDefault !== undefined) h.cfg.timeoutDefaultS = cfgDefault;
    return h;
  };
  const h45 = mk('', 45);
  const r = LlmCore.call(h45.deps, h45.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h45.fetches[0].f.timeoutS, 45, 'cfg.timeoutDefaultS wins over the code fallback');
  assert.ok(r.warnings && r.warnings.some((/** @type {string} */ w) => w.indexOf('timeout_defaulted') === 0), 'defaulting is surfaced in warnings: ' + JSON.stringify(r.warnings));
  const h50 = mk('');
  LlmCore.call(h50.deps, h50.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(h50.fetches[0].f.timeoutS, 50, 'no cfg default -> 50 s, not the old 1 s');
  const h0 = mk(0, 30);
  LlmCore.call(h0.deps, h0.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(h0.fetches[0].f.timeoutS, 30, 'Timeout_s 0 is treated as blank');
  const hTxt = mk('bald', undefined);
  LlmCore.call(hTxt.deps, hTxt.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(hTxt.fetches[0].f.timeoutS, 50, 'a text cell (German-locale date trap) is treated as blank');
  const hNeg = mk(-5, 30);
  LlmCore.call(hNeg.deps, hNeg.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(hNeg.fetches[0].f.timeoutS, 30, 'a negative Timeout_s is treated as blank');
  const hDate = mk(new Date('2026-01-31T23:00:00Z'), undefined);
  const rDate = LlmCore.call(hDate.deps, hDate.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(hDate.fetches[0].f.timeoutS, 50, 'a Date cell (locale trap) is treated as blank, not as epoch ms');
  assert.ok(rDate.warnings && rDate.warnings.some((/** @type {string} */ w) => w.indexOf('timeout_defaulted') === 0));
  const hValid = mk(6, undefined);
  const rValid = LlmCore.call(hValid.deps, hValid.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.ok(rValid.warnings && rValid.warnings.length === 0, 'all timeouts valid -> no warnings');
  const hFail = harness([{ status: 500, body: 'x' }, { status: 500, body: 'x' }, { status: 500, body: 'x' }, { status: 500, body: 'x' }]);
  hFail.cfg.routing = [{ Task_Key: 'AG-01', Order: 1, Alias: 'm', Model: 'm', Timeout_s: '', Active: true }];
  const rFail = LlmCore.call(hFail.deps, hFail.cfg, Object.assign({}, REQ, { maxTotalMs: 60000 }));
  assert.strictEqual(rFail.result.ok, false);
  assert.ok(Array.isArray(rFail.warnings) && rFail.warnings.filter((/** @type {string} */ w) => w.indexOf('timeout_defaulted') === 0).length === 3, 'the failure-path return carries the timeout warning (one per attempt)');
  const hOk = mk(6, 45);
  LlmCore.call(hOk.deps, hOk.cfg, REQ);
  assert.strictEqual(hOk.fetches[0].f.timeoutS, 6, 'a valid route Timeout_s is untouched');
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

// ---------- per-route provider (Gemini direct, NATIVE generateContent) ----------
const GEM_URL = 'https://gemini.example/v1beta';
/** @param {string} text @param {any} [um] @returns {any} a native generateContent answer */
function gok(text, um) { return { status: 200, headers: {}, body: JSON.stringify({ candidates: [{ content: { parts: [{ text: 'denke', thought: true }, { text: text }] } }], modelVersion: 'gemini-3.6-flash', usageMetadata: um || { promptTokenCount: 100, candidatesTokenCount: 20, thoughtsTokenCount: 30 } }) }; }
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

test('provider gemini: native URL, x-goog-api-key, native payload without LiteLLM fields, cost from the price table', () => {
  const h = gemHarness([gok('{"text":"a"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ9, { messages: [{ role: 'system', content: 'sys' }, { role: 'user', content: [{ type: 'text', text: 'lies' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] }] }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.content, '{"text":"a"}', 'thought parts are dropped');
  const f = h.fetches[0];
  assert.strictEqual(f.url, GEM_URL + '/models/gemini-3.6-flash:generateContent');
  assert.strictEqual(f.f.headers['x-goog-api-key'], 'gem-secret');
  assert.ok(!('Authorization' in f.f.headers), 'AQ. keys: no Bearer');
  const p = f.f.payload;
  ['model', 'timeout', 'metadata', 'user', 'messages', 'response_format'].forEach((k) => assert.ok(!(k in p), k + ' must not go to Gemini'));
  assert.deepStrictEqual(p.systemInstruction, { parts: [{ text: 'sys' }] });
  assert.deepStrictEqual(p.contents, [{ role: 'user', parts: [{ text: 'lies' }, { inlineData: { mimeType: 'image/png', data: 'QUJD' } }] }]);
  assert.deepStrictEqual([p.generationConfig.responseMimeType, p.generationConfig.maxOutputTokens, p.generationConfig.temperature], ['application/json', 1500, 0]);
  assert.deepStrictEqual(p.generationConfig.responseJsonSchema, SCHEMA.schema);
  assert.deepStrictEqual([r.usageRows[0].Tokens_In, r.usageRows[0].Tokens_Out], [100, 50], 'thinking tokens count as output');
  assert.strictEqual(r.usageRows[0].Cost_Source, 'price_table');
  assert.ok(JSON.stringify(r.usageRows).indexOf('gem-secret') < 0);
});

test('regression (AG-02 fallback 400 "too many states"): Gemini gets the schema without bounds/length limits; the proxy keeps it whole; the answer is still validated against the full schema', () => {
  const AgentsCore = require('../server/agents_core.js');
  const BOUNDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'minLength', 'maxLength', 'minItems', 'maxItems', 'format', 'pattern', 'multipleOf', 'uniqueItems'];
  /** @param {any} s @returns {string[]} */
  const boundsIn = (s) => (s && typeof s === 'object') ? Object.keys(s).reduce((/** @type {string[]} */ acc, k) => acc.concat(BOUNDS.indexOf(k) >= 0 && !Array.isArray(s) ? [k] : [], boundsIn(s[k])), []) : [];
  const full = { name: 'horizon_plan', schema: AgentsCore.HORIZON_SCHEMA };
  const before = JSON.stringify(full.schema);
  const filler = () => [1, 2, 3, 4, 5, 6].map(() => gok('{"text":"a"}')); // answers do not fit the horizon schema; only the first request body matters here
  const h = gemHarness(filler());
  h.cfg.routing = h.cfg.routing.slice(0, 1);
  LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ9, { schema: full }));
  const sent = h.fetches[0].f.payload.generationConfig.responseJsonSchema;
  assert.deepStrictEqual(boundsIn(sent), [], 'no state-heavy keywords reach Gemini');
  assert.deepStrictEqual(sent.required, full.schema.required, 'structure (required) is kept');
  assert.deepStrictEqual(sent.properties.sessions.items.properties.type.enum, full.schema.properties.sessions.items.properties.type.enum, 'enums are kept');
  assert.strictEqual(sent.additionalProperties, false);
  assert.strictEqual(JSON.stringify(full.schema), before, 'the caller schema is not mutated');
  // proxy route: unchanged strict schema
  const p = gemHarness([1, 2, 3, 4, 5, 6].map(() => ok('{"text":"a"}')));
  p.cfg.routing = p.cfg.routing.slice(1);
  LlmCore.call(p.deps, p.cfg, Object.assign({}, REQ9, { schema: full }));
  assert.ok(boundsIn(p.fetches[0].f.payload.response_format.json_schema.schema).length > 0, 'proxy keeps bounds');
  // validation still uses the full schema: a too-long answer from Gemini triggers the repair turn
  const short = { name: 'answer', schema: { type: 'object', required: ['text'], additionalProperties: false, properties: { text: { type: 'string', maxLength: 3 } } } };
  const v = gemHarness([gok('{"text":"zu lang"}'), gok('{"text":"ok"}')]);
  const r = LlmCore.call(v.deps, v.cfg, Object.assign({}, REQ9, { schema: short }));
  assert.deepStrictEqual([r.result.ok, r.result.repairUsed], [true, true]);
});

test('regression (AG-02 thinking ate max_tokens): proxy finish_reason "length" is no repair and no retry: next row runs, billed tokens stay booked; a cut free-text answer with text stays usable', () => {
  const cutBody = (/** @type {any} */ content) => ({ status: 200, headers: {}, body: JSON.stringify({ model: 'claude', choices: [{ finish_reason: 'length', message: { content: content } }], usage: { prompt_tokens: 14695, completion_tokens: 4000 } }) });
  [null, '{"te'].forEach((c) => {
    const h = gemHarness([cutBody(c), gok('{"text":"g"}'), gok('{"text":"g"}'), gok('{"text":"g"}')]); // spare answers so the old behaviour fails on the assertion, not on an empty script
    h.cfg.routing = [Object.assign({}, h.cfg.routing[1], { Order: 1 }), Object.assign({}, h.cfg.routing[0], { Order: 2 })]; // proxy first, Gemini as fallback
    const r = LlmCore.call(h.deps, h.cfg, REQ9);
    assert.strictEqual(h.fetches[1].url, GEM_URL + '/models/gemini-3.6-flash:generateContent', 'one proxy attempt (no repair turn, no retry), then the fallback row');
    assert.strictEqual(h.fetches.length, 2);
    assert.deepStrictEqual([r.result.ok, r.result.fallbackUsed], [true, true], JSON.stringify(r.result));
    assert.deepStrictEqual([r.usageRows[0].Status, r.usageRows[0].Tokens_Out], ['error', 4000]);
  });
  const only = gemHarness([cutBody(null)]);
  only.cfg.routing = only.cfg.routing.slice(1);
  const o = LlmCore.call(only.deps, only.cfg, REQ9);
  assert.deepStrictEqual([o.result.code, o.result.reason, only.fetches.length], ['REJECTED', 'blocked:length', 1]);
  const free = gemHarness([cutBody('halber Satz')]);
  free.cfg.routing = free.cfg.routing.slice(1);
  const f = LlmCore.call(free.deps, free.cfg, Object.assign({}, REQ9, { schema: undefined }));
  assert.deepStrictEqual([f.result.ok, f.result.content], [true, 'halber Satz']);
});

test('provider gemini: tools are not supported on a direct route (no HTTP call), the next row runs', () => {
  const h = gemHarness([ok('{"text":"t"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ9, { tools: [{ type: 'function', function: { name: 'f' } }] }));
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h.fetches.length, 1);
  assert.strictEqual(h.fetches[0].url, 'https://proxy.example/v1/chat/completions');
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
  const p = gemHarness([{ status: 400, body: 'bad' }, { status: 400, body: 'bad' }]); // proxy 4xx: once per row, next row tried (2026-12-24 change of D80 5; was final)
  p.cfg.routing = [Object.assign({}, p.cfg.routing[1], { Order: 1 }), Object.assign({}, p.cfg.routing[1], { Order: 2, Alias: 'other' })];
  assert.strictEqual(LlmCore.call(p.deps, p.cfg, REQ9).result.code, 'REJECTED');
  assert.strictEqual(p.fetches.length, 2);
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
  const h = gemHarness([gok('{"text":"f"}')]);
  h.cfg.baseUrl = ''; h.cfg.key = '';
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(h.fetches[0].url, GEM_URL + '/models/gemini-3.6-flash:generateContent');
  const h2 = gemHarness([]);
  h2.cfg.baseUrl = ''; h2.cfg.key = ''; h2.cfg.routing = h2.cfg.routing.slice(1);
  assert.strictEqual(LlmCore.call(h2.deps, h2.cfg, REQ9).result.code, 'NOT_CONFIGURED');
});

test('review: schema repair turn on Gemini maps assistant -> model; usage maps prompt/cached/thinking tokens', () => {
  const h = gemHarness([gok('kaputt', { promptTokenCount: 100, candidatesTokenCount: 5, cachedContentTokenCount: 40 }), gok('{"text":"r"}')]);
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  assert.strictEqual(r.result.repairUsed, true);
  const roles = h.fetches[1].f.payload.contents.map((/** @type {any} */ c) => c.role);
  assert.deepStrictEqual(roles, ['user', 'model', 'user']);
  assert.ok(h.fetches[1].f.payload.contents.every((/** @type {any} */ c) => c.parts.every((/** @type {any} */ p) => p.text !== '')), 'no empty text part');
  assert.deepStrictEqual([r.usageRows[0].Tokens_In, r.usageRows[0].Cached_Tokens], [100, 40]);
});

test('review: a blocked (no candidate) or truncated (MAX_TOKENS) Gemini answer is no repair and no retry: next row runs, billed tokens stay booked', () => {
  const blocked = { status: 200, headers: {}, body: JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' }, usageMetadata: { promptTokenCount: 10 } }) };
  const cut = { status: 200, headers: {}, body: JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: '{"te' }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 1500 } }) };
  [blocked, cut].forEach((bad) => {
    const h = gemHarness([bad, ok('{"text":"n"}')]);
    const r = LlmCore.call(h.deps, h.cfg, REQ9);
    assert.strictEqual(r.result.ok, true);
    assert.strictEqual(r.result.fallbackUsed, true);
    assert.strictEqual(h.fetches.length, 2, 'one Gemini attempt (no repair, no retry), then the proxy row');
    assert.strictEqual(r.usageRows[0].Status, 'error');
  });
  const only = gemHarness([cut]);
  only.cfg.routing = only.cfg.routing.slice(0, 1);
  assert.strictEqual(LlmCore.call(only.deps, only.cfg, REQ9).result.code, 'REJECTED');
});

test('review: an image that is not a base64 data URL is never sent to Gemini (would be dropped silently): proxy row or UNSUPPORTED, no usage row', () => {
  const msgs = [{ role: 'user', content: [{ type: 'text', text: 'lies' }, { type: 'image_url', image_url: { url: 'https://x.example/a.png' } }] }];
  const h = gemHarness([ok('{"text":"p"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ9, { messages: msgs }));
  assert.strictEqual(h.fetches.length, 1);
  assert.strictEqual(h.fetches[0].url, 'https://proxy.example/v1/chat/completions');
  assert.strictEqual(r.usageRows.length, 1);
  const g = gemHarness([]);
  g.cfg.routing = g.cfg.routing.slice(0, 1);
  const n = LlmCore.call(g.deps, g.cfg, Object.assign({}, REQ9, { messages: msgs }));
  assert.deepStrictEqual([n.result.code, g.fetches.length, n.usageRows.length], ['UNSUPPORTED', 0, 0]);
  const t = gemHarness([]);
  t.cfg.routing = t.cfg.routing.slice(0, 1);
  const nt = LlmCore.call(t.deps, t.cfg, Object.assign({}, REQ9, { tools: [{ type: 'function', function: { name: 'f' } }] }));
  assert.deepStrictEqual([nt.result.code, t.fetches.length, nt.usageRows.length], ['UNSUPPORTED', 0, 0], 'tools: no attempt, no usage row');
});

test('review: capability skip flags the proxy row as fallback (UNSUPPORTED only when every configured row is skipped); NOT_CONFIGURED when nothing is configured', () => {
  const tools = [{ type: 'function', function: { name: 'f' } }];
  const h = gemHarness([ok('{"text":"p"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ9, { tools: tools }));
  assert.deepStrictEqual([r.result.ok, r.result.fallbackUsed, r.usageRows[0].Fallback_Used], [true, true, true], 'primary skipped for capability: the proxy row is a fallback');
  const g = gemHarness([]);
  g.cfg.routing = g.cfg.routing.slice(0, 1);
  assert.strictEqual(LlmCore.call(g.deps, g.cfg, Object.assign({}, REQ9, { tools: tools })).result.code, 'UNSUPPORTED');
  const n = gemHarness([]);
  n.cfg.providers = {}; n.cfg.baseUrl = ''; n.cfg.key = '';
  assert.strictEqual(LlmCore.call(n.deps, n.cfg, REQ9).result.code, 'NOT_CONFIGURED');
});

test('review: a direct 4xx or a block carries status and reason in the result (no body text)', () => {
  const h = gemHarness([{ status: 404, body: 'secret-body' }]);
  h.cfg.routing = h.cfg.routing.slice(0, 1);
  const r = LlmCore.call(h.deps, h.cfg, REQ9).result;
  assert.deepStrictEqual([r.code, r.status, r.reason], ['REJECTED', 404, 'http 404']);
  const b = gemHarness([{ status: 200, headers: {}, body: JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }) }]);
  b.cfg.routing = b.cfg.routing.slice(0, 1);
  const rb = LlmCore.call(b.deps, b.cfg, REQ9).result;
  assert.deepStrictEqual([rb.code, rb.status, rb.reason], ['REJECTED', 200, 'blocked:no candidate']);
  assert.ok(JSON.stringify([r, rb]).indexOf('secret-body') < 0);
});

test('review: MAX_TOKENS with visible text and no schema is accepted; with a schema (cut JSON) or without text it is rejected', () => {
  const cut = (/** @type {string} */ t) => ({ status: 200, headers: {}, body: JSON.stringify({ candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: t ? [{ text: t }] : [] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }) });
  const free = Object.assign({}, REQ9, { schema: undefined });
  const a = gemHarness([cut('halber Satz')]);
  a.cfg.routing = a.cfg.routing.slice(0, 1);
  assert.deepStrictEqual([LlmCore.call(a.deps, a.cfg, free).result.ok, a.fetches.length], [true, 1]);
  const b = gemHarness([cut('')]);
  b.cfg.routing = b.cfg.routing.slice(0, 1);
  assert.strictEqual(LlmCore.call(b.deps, b.cfg, free).result.code, 'REJECTED');
  const c = gemHarness([cut('{"te')]);
  c.cfg.routing = c.cfg.routing.slice(0, 1);
  assert.strictEqual(LlmCore.call(c.deps, c.cfg, REQ9).result.code, 'REJECTED');
});

test('review: LlmCore exposes the PROVIDERS marker that Api_llm.gs checks against a stale bundle', () => {
  assert.strictEqual(LlmCore.PROVIDERS, true);
  assert.ok(fs.readFileSync(path.join(__dirname, '../server/Api_llm.gs'), 'utf8').indexOf('LlmCore.PROVIDERS') >= 0);
});

test('review2: an empty answer on Gemini is repaired without sending an empty text part', () => {
  const h = gemHarness([gok(''), gok('{"text":"r"}')]);
  const r = LlmCore.call(h.deps, h.cfg, REQ9);
  assert.strictEqual(r.result.ok, true);
  const parts = h.fetches[1].f.payload.contents.flatMap((/** @type {any} */ c) => c.parts);
  assert.ok(parts.every((/** @type {any} */ p) => p.text === undefined || p.text !== ''), 'no empty text part on the repair turn');
});

test('review2: an image in a system message cannot go to Gemini (systemInstruction is text only): no direct call, no silent drop', () => {
  const msgs = [{ role: 'system', content: [{ type: 'text', text: 'sys' }, { type: 'image_url', image_url: { url: 'data:image/png;base64,QUJD' } }] }, { role: 'user', content: 'x' }];
  const h = gemHarness([ok('{"text":"s"}')]);
  const r = LlmCore.call(h.deps, h.cfg, Object.assign({}, REQ9, { messages: msgs }));
  assert.strictEqual(h.fetches.length, 1);
  assert.strictEqual(h.fetches[0].url, 'https://proxy.example/v1/chat/completions');
  assert.strictEqual(r.result.ok, true);
});

test('review2: Api_llm.gs header lists llmGeminiProbe as an editor entry', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_llm.gs'), 'utf8').split('\n').slice(0, 6).join('\n');
  assert.ok(src.indexOf('llmGeminiProbe') >= 0, 'header comment must name llmGeminiProbe');
});

test('review2: llmGeminiProbe enforces the month spend (no hard-coded 0 spend)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server/Api_llm.gs'), 'utf8');
  const probe = src.slice(src.indexOf('function llmGeminiProbe'), src.indexOf('function llmBudgetLog'));
  assert.ok(probe.indexOf('LlmCore.monthSpend') >= 0, 'probe must compute month spend');
  assert.ok(probe.indexOf('ApiLlm_run_(cfg, only, 0,') < 0, 'probe must not pass spend 0');
});

test('parseModelList: LiteLLM data[] dedupes, Gemini models[] strips prefix, junk fails', function () {
  const L = require('../server/llm_core.js');
  const lit = L.parseModelList('litellm', JSON.stringify({ data: [{ id: 'gpt-x', owned_by: 'openai' }, { id: 'claude-y' }, { id: 'gpt-x' }] }));
  assert.deepStrictEqual(lit.models, [{ id: 'gpt-x', ownedBy: 'openai' }, { id: 'claude-y', ownedBy: '' }]);
  const gem = L.parseModelList('gemini', JSON.stringify({ models: [{ name: 'models/gemini-2.5-pro' }] }));
  assert.deepStrictEqual(gem.models, [{ id: 'gemini-2.5-pro', ownedBy: '' }]);
  assert.strictEqual(L.parseModelList('x', 'not json').ok, false);
  assert.strictEqual(L.parseModelList('x', '{"other":1}').ok, false);
  assert.strictEqual(L.parseModelList('x', 'null').ok, false);
});

/** @param {string} name */ function payload(name) { return fs.readFileSync(path.join(__dirname, 'payloads', name), 'utf8'); }
/** @param {any} r @param {string} id */ function pick(r, id) { return r.models.find(function (/** @type {any} */ m) { return m.id === id; }); }

test('P5-1 parseModelList: LiteLLM /model/info yields USD per 1M, limits; null/0 prices stay absent; first duplicate wins', function () {
  const L = require('../server/llm_core.js');
  const r = L.parseModelList('litellm', payload('litellm_model_info.json'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(pick(r, 'gpt-6.2-sol'), { id: 'gpt-6.2-sol', ownedBy: '', priceIn1M: 0.7, priceOut1M: 6, context: 400000, maxCompletion: 64000 });
  assert.deepStrictEqual(pick(r, 'gemini-flash-lite'), { id: 'gemini-flash-lite', ownedBy: '', priceIn1M: 0.03, priceOut1M: 0.3, context: 1048576, maxCompletion: 65536 });
  assert.deepStrictEqual(pick(r, 'claude-haiku-5-5'), { id: 'claude-haiku-5-5', ownedBy: '', priceIn1M: 1, priceOut1M: 5, maxCompletion: 32000 });
  assert.deepStrictEqual(pick(r, 'text-embed-x'), { id: 'text-embed-x', ownedBy: '', priceIn1M: 0.02, context: 8191 }); /* output 0 = unknown, not free */
  assert.deepStrictEqual(pick(r, 'mystery-model'), { id: 'mystery-model', ownedBy: '' });
  assert.strictEqual(r.models.filter(function (/** @type {any} */ m) { return m.id === 'gpt-6.2-sol'; }).length, 1);
});

test('P5-1 parseModelList: OpenRouter string prices, dynamic -1 and 0 are not prices, max_completion from top_provider', function () {
  const L = require('../server/llm_core.js');
  const r = L.parseModelList('openrouter', payload('openrouter_models.json'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(pick(r, 'openai/gpt-6.2-sol'), { id: 'openai/gpt-6.2-sol', ownedBy: '', priceIn1M: 0.7, priceOut1M: 6, context: 400000, maxCompletion: 64000 });
  assert.deepStrictEqual(pick(r, 'google/gemini-flash-lite'), { id: 'google/gemini-flash-lite', ownedBy: '', priceIn1M: 0.03, priceOut1M: 0.3, context: 1048576, maxCompletion: 65536 });
  assert.deepStrictEqual(pick(r, 'openrouter/auto'), { id: 'openrouter/auto', ownedBy: '', context: 2000000 });
  assert.deepStrictEqual(pick(r, 'meta/free-model:free'), { id: 'meta/free-model:free', ownedBy: '', context: 32768 });
});

test('P5-1 parseModelList: Gemini gives limits only - never a price', function () {
  const L = require('../server/llm_core.js');
  const r = L.parseModelList('gemini', payload('gemini_models.json'));
  assert.strictEqual(r.ok, true);
  assert.deepStrictEqual(pick(r, 'gemini-flash-lite'), { id: 'gemini-flash-lite', ownedBy: '', context: 1048576, maxCompletion: 65536 });
  r.models.forEach(function (/** @type {any} */ m) { assert.ok(!('priceIn1M' in m) && !('priceOut1M' in m), m.id + ' must carry no price'); });
});

if (failed) { console.log(failed + ' failed'); process.exit(1); }
console.log('all passed');
