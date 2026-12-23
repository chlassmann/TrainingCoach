// @ts-check
'use strict';
/**
 * E-6 (D154): api_loadCheckWhy in Api_llm.gs — the REAL Api.gs / Api_jobs.gs / Api_llm.gs run in a vm against in-memory sheets
 * (headers from schema/tabs.json); ApiLlm_call_ is stubbed (no real proxy). Covers: config gate loadcheck_llm, opId/payload
 * validation, AG-01 call shape, fallback to reason_de on gateway failure, OpsDedup replay (no second call).
 * NOT proven here: real proxy call, real LlmUsage write. -> docs/webapp/handoff/E-6-user-checks.md.
 * Usage: node tests/api_llm_why_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ApiCore = require('../server/api_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet. @param {string[]} header */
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

/** @param {any} opts @returns {any} */
function harness(opts) {
  opts = opts || {};
  /** @type {Record<string, any>} */ const sheets = {};
  ['Config', 'OpsDedup', 'LlmUsage', 'ModelRouting', 'DataQuality'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const seed = (/** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Config', opts.config || []);
  seed('OpsDedup', opts.opsDedup || []);
  if (opts.finalizeFails) { /* the finalize setValues (single cell, non-pending JSON) throws; claim writes still succeed */
    const sh = sheets.OpsDedup;
    const origGetRange = sh.getRange.bind(sh);
    sh.getRange = (/** @type {number} */ r, /** @type {number} */ c, /** @type {number=} */ n, /** @type {number=} */ m) => {
      const rng = origGetRange(r, c, n, m);
      const origSet = rng.setValues.bind(rng);
      rng.setValues = (/** @type {any[][]} */ vals) => { if ((n || 1) === 1 && (m || 1) === 1 && !String(vals[0][0]).includes('pending')) throw new Error('simulated finalize failure'); return origSet(vals); };
      return rng;
    };
  }
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  /** @type {any[]} */ const llmCalls = [];
  /** @type {{level:string, fn:string, msg:string, ctx:any}[]} */ const logs = [];
  /** @type {number[]} */ const lockCalls = [];
  /** @type {any} */ let reenteredEnv = null;
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, ApiCore, SCHEMA_V: 1, BUILD_ID: 'b',
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { lockCalls.push(1); return !opts.lockBusy || (opts.lockFreeAfter !== undefined ? lockCalls.length > opts.lockFreeAfter : false); }, hasLock: () => false, releaseLock() {} }) },
    Utilities: { formatDate: (/** @type {Date} */ d) => d.toISOString().slice(0, 10) },
    Rules: { RULES_HASH: 'h', tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_jobs.gs', 'Api_llm.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, {
    Api_ss_: () => ss,
    Api_log_: (/** @type {string} */ level, /** @type {string} */ fn, /** @type {string} */ msg, /** @type {any=} */ ctx) => logs.push({ level: level, fn: fn, msg: msg, ctx: ctx }),
    Api_bumpVersion_: () => {},
    // stub the gateway: records the request, returns opts.llmRes; opts.reenter simulates the parallel race:
    // on the first call it re-invokes api_loadCheckWhy with the SAME opId while the first call is "in flight"
    ApiLlm_call_: (/** @type {any} */ req) => {
      llmCalls.push(req);
      if (opts.reenter && llmCalls.length === 1) { try { reenteredEnv = run('api_loadCheckWhy(' + JSON.stringify(req.opId) + ',' + JSON.stringify(opts.reenterPayload || PAYLOAD) + ')'); } catch (e) { reenteredEnv = { threw: String(e) }; } }
      return opts.llmRes !== undefined ? opts.llmRes : { ok: true, content: 'RIR 0 unter Ziel 1-2, eine Stufe runter.' };
    }
  });
  const run = (/** @type {string} */ code) => vm.runInContext(code, c);
  /** @param {string} op @param {any} payload */
  const why = (op, payload) => run('api_loadCheckWhy(' + JSON.stringify(op) + ',' + JSON.stringify(payload) + ')');
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { run, why, rows, llmCalls, sheets, logs, lockCalls: () => lockCalls.length, reenteredEnv: () => reenteredEnv };
}

const PAYLOAD = { exercise: 'Bankdrücken', weightKg: 62.5, reps: 6, rir: 0, targetRepMin: 8, targetRepMax: 10, targetRirMin: 1, targetRirMax: 2, suggestKg: 60, direction: 'down', reason_de: 'RIR 0 < Ziel 1-2 (Regel).' };

test('api_loadCheckWhy: refused when loadcheck_llm is not TRUE (default FALSE), no LLM call, no OpsDedup row', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'FALSE' }] });
  const env = h.why('why-op-0001', PAYLOAD);
  assert.ok(!env.ok); assert.strictEqual(env.err.code, 'VALIDATION');
  assert.strictEqual(h.llmCalls.length, 0);
  assert.strictEqual(h.rows('OpsDedup').length, 0);
});

test('api_loadCheckWhy: loadcheck_llm=TRUE -> one AG-01 sync call (6 s), German answer returned, OpsDedup row written; replay returns duplicate without a second call', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }] });
  const env = h.why('why-op-0002', PAYLOAD);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.why, 'RIR 0 unter Ziel 1-2, eine Stufe runter.');
  assert.strictEqual(env.data.llm, true);
  assert.strictEqual(h.llmCalls.length, 1);
  assert.strictEqual(h.llmCalls[0].task, 'AG-01');
  assert.strictEqual(h.llmCalls[0].sync, true);
  assert.strictEqual(h.llmCalls[0].maxTotalMs, 6000);
  assert.strictEqual(h.llmCalls[0].opId, 'why-op-0002');
  assert.ok(JSON.stringify(h.llmCalls[0].messages).includes('Bankdrücken'));
  assert.strictEqual(h.rows('OpsDedup').length, 1);
  assert.strictEqual(h.rows('OpsDedup')[0].Op_Type, 'loadcheck_why');
  const again = h.why('why-op-0002', PAYLOAD);
  assert.strictEqual(again.ok, true); assert.strictEqual(again.data.duplicate, true);
  assert.strictEqual(again.data.why, 'RIR 0 unter Ziel 1-2, eine Stufe runter.', 'replay returns the STORED answer');
  assert.strictEqual(again.data.llm, true);
  assert.strictEqual(h.llmCalls.length, 1, 'replay must not call the LLM again');
});

test('api_loadCheckWhy P1-1: pre-existing PENDING claim row (crashed prior execution) -> rule fallback, duplicate:true, 0 LLM calls, no second row', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], opsDedup: [{ Op_ID: 'why-op-0006', Op_Type: 'loadcheck_why', Result_Json: '{"state":"pending"}', Processed_At: '2026-12-22T10:00:00.000Z' }] });
  const env = h.why('why-op-0006', PAYLOAD);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.duplicate, true);
  assert.strictEqual(env.data.llm, false);
  assert.strictEqual(env.data.why, PAYLOAD.reason_de);
  assert.strictEqual(h.llmCalls.length, 0, 'a pending claim must never trigger a second billed call');
  assert.strictEqual(h.rows('OpsDedup').length, 1);
});

test('api_loadCheckWhy P1-1: CORRUPT Result_Json row -> rule fallback, duplicate:true, 0 LLM calls, no second row for the opId', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], opsDedup: [{ Op_ID: 'why-op-0007', Op_Type: 'loadcheck_why', Result_Json: 'nicht-parsebar{', Processed_At: '2026-12-22T10:00:00.000Z' }] });
  const env = h.why('why-op-0007', PAYLOAD);
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.duplicate, true);
  assert.strictEqual(env.data.llm, false);
  assert.strictEqual(h.llmCalls.length, 0);
  assert.strictEqual(h.rows('OpsDedup').filter((/** @type {any} */ r) => r.Op_ID === 'why-op-0007').length, 1, 'no second row appended for the corrupt opId');
});

test('api_loadCheckWhy P1-1: script lock busy on claim -> rule fallback, 0 LLM calls (never bill without owning the opId)', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], lockBusy: true });
  const env = h.why('why-op-0008', PAYLOAD);
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.llm, false);
  assert.strictEqual(env.data.why, PAYLOAD.reason_de);
  assert.strictEqual(h.llmCalls.length, 0);
  assert.strictEqual(h.rows('OpsDedup').length, 0);
});

test('api_loadCheckWhy P1-1: finalize write fails -> answer appended as fresh done row (never lost), caller still gets the LLM answer', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], finalizeFails: true });
  const env = h.why('why-op-0009', PAYLOAD);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.llm, true);
  assert.strictEqual(env.data.why, 'RIR 0 unter Ziel 1-2, eine Stufe runter.');
  const rows = h.rows('OpsDedup').filter((/** @type {any} */ r) => r.Op_ID === 'why-op-0009');
  assert.strictEqual(rows.length, 2, 'pending claim row + appended done row');
  assert.strictEqual(JSON.parse(rows[1].Result_Json).llm, true, 'the appended row holds the final answer');
});

test('api_loadCheckWhy P1-1: parallel duplicate opId (race) -> exactly 1 LLM call, 1 OpsDedup row (no double claim), duplicate falls back to the rule answer', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], reenter: true });
  const env = h.why('why-op-0005', PAYLOAD);
  assert.strictEqual(env.ok, true, JSON.stringify(env));
  assert.strictEqual(env.data.llm, true, 'the first (claiming) call gets the LLM answer');
  assert.strictEqual(h.llmCalls.length, 1, 'the parallel duplicate must NOT trigger a second LLM call');
  const rows = h.rows('OpsDedup');
  assert.strictEqual(rows.length, 1, 'exactly one OpsDedup row (claim finalized in place, no second row)');
  assert.strictEqual(rows[0].Op_ID, 'why-op-0005');
  assert.strictEqual(JSON.parse(rows[0].Result_Json).llm, true, 'the claim row holds the final answer, not the pending marker');
  const dup = h.reenteredEnv();
  assert.ok(dup && dup.ok === true, 'the duplicate call is acked');
  assert.strictEqual(dup.data.duplicate, true);
  assert.strictEqual(dup.data.llm, false, 'duplicate falls back to the rule answer while the first call is pending');
  assert.strictEqual(dup.data.why, PAYLOAD.reason_de);
});

const USAGE_ROW = { Usage_ID: 'LU_test_1', Ts: '2026-12-22T10:00:00.000Z', Task_Key: 'AG-01', Model: 'main-model', Status: 'ok', Prompt_Version: 1 };

test('api_loadCheckWhy P1-3: ApiLlm_writeUsage_ retries the lock; final lock-busy parks the usage rows in DataQuality instead of losing them', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], lockBusy: true, lockFreeAfter: 3 }); /* 3 tries busy, the DQ fallback's own try gets the lock */
  const run = () => h.run('ApiLlm_writeUsage_(Api_ss_(), ' + JSON.stringify([USAGE_ROW]) + ')');
  assert.doesNotThrow(run, 'final lock-busy must not throw (the caller treats a throw as lost rows)');
  assert.strictEqual(h.rows('LlmUsage').length, 0);
  assert.strictEqual(h.lockCalls(), 4, '3 write tries + 1 DQ-fallback try');
  const dq = h.rows('DataQuality');
  assert.strictEqual(dq.length, 1);
  assert.strictEqual(dq[0].Tab, 'LlmUsage');
  assert.strictEqual(dq[0].Type, 'other');
  assert.strictEqual(dq[0].Status, 'open');
  assert.ok(String(dq[0].Raw_Value).indexOf('LU_test_1') >= 0, 'the lost row is recoverable from Raw_Value');
});

test('api_loadCheckWhy P1-3: TOTAL lock starvation (DQ try fails too) -> no DQ row, but the ERROR log carries the payload for manual recovery', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], lockBusy: true });
  h.run('ApiLlm_writeUsage_(Api_ss_(), ' + JSON.stringify([USAGE_ROW]) + ')');
  assert.strictEqual(h.rows('LlmUsage').length, 0);
  assert.strictEqual(h.rows('DataQuality').length, 0);
  assert.strictEqual(h.lockCalls(), 4);
  const errs = h.logs.filter((/** @type {any} */ l) => l.level === 'ERROR');
  assert.strictEqual(errs.length, 2, 'lock failure + verlorene-Zeilen log');
  assert.ok(JSON.stringify(errs[1]).indexOf('LU_test_1') >= 0, 'the payload is in the error log');
});

test('api_loadCheckWhy P1-3: lock free on retry -> usage rows appended to LlmUsage, DataQuality untouched', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], lockBusy: true, lockFreeAfter: 1 });
  h.run('ApiLlm_writeUsage_(Api_ss_(), ' + JSON.stringify([USAGE_ROW]) + ')');
  assert.strictEqual(h.rows('LlmUsage').length, 1);
  assert.strictEqual(h.rows('LlmUsage')[0].Usage_ID, 'LU_test_1');
  assert.strictEqual(h.rows('DataQuality').length, 0);
  assert.strictEqual(h.lockCalls(), 2);
});

test('api_loadCheckWhy: gateway failure -> fallback reason_de with llm:false, still acked (user never sees an error)', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }], llmRes: { ok: false, code: 'NO_ROUTE' } });
  const env = h.why('why-op-0003', PAYLOAD);
  assert.strictEqual(env.ok, true);
  assert.strictEqual(env.data.why, PAYLOAD.reason_de);
  assert.strictEqual(env.data.llm, false);
});

test('api_loadCheckWhy: opId validation; formula-like exercise text is guarded in the prompt facts', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }] });
  assert.ok(!h.why('=bad', PAYLOAD).ok);
  assert.ok(!h.why('short', PAYLOAD).ok);
  const env = h.why('why-op-0004', Object.assign({}, PAYLOAD, { exercise: '=HYPERLINK("x")' }));
  assert.strictEqual(env.ok, true);
  assert.ok(JSON.stringify(h.llmCalls[0].messages).includes("'=HYPERLINK"), 'formula char escaped in facts');
});

test('ApiLlm_config_: Config ohne llm_budget_eur -> Error code CONFIG_MISSING (kein num(...,30)-Fallback mehr); llm_warn_pct ebenso Pflicht, usd_eur optional', () => {
  const h = harness({ config: [{ Key: 'loadcheck_llm', Value: 'TRUE' }] }); /* no llm_budget_eur / llm_warn_pct */
  const cfgCall = (/** @type {string} */ code) => { try { return { val: h.run(code) }; } catch (e) { return { err: /** @type {any} */ (e) }; } };
  const missing = cfgCall('ApiLlm_config_(Api_ss_())');
  assert.ok(missing.err, 'must throw');
  assert.strictEqual(missing.err.code, 'CONFIG_MISSING');
  assert.strictEqual(missing.err.key, 'llm_budget_eur');
  // both keys present, usd_eur absent -> ok, usdEur undefined
  const h2 = harness({ config: [{ Key: 'llm_budget_eur', Value: '30' }, { Key: 'llm_warn_pct', Value: '80' }] });
  const cfg = h2.run('ApiLlm_config_(Api_ss_())');
  assert.strictEqual(cfg.budgetEur, 30);
  assert.strictEqual(cfg.warnPct, 80);
  assert.strictEqual(cfg.usdEur, undefined);
  assert.strictEqual(cfg.timeoutDefaultS, undefined, 'llm_timeout_default_s is optional (P1-2): absent -> LlmCore falls back to 50 s');
  const h7 = harness({ config: [{ Key: 'llm_budget_eur', Value: '30' }, { Key: 'llm_warn_pct', Value: '80' }, { Key: 'llm_timeout_default_s', Value: '45' }] });
  assert.strictEqual(h7.run('ApiLlm_config_(Api_ss_())').timeoutDefaultS, 45);
  assert.strictEqual(cfg.debug, false, 'raw response logging is opt-in');
  const h4 = harness({ config: [{ Key: 'llm_budget_eur', Value: '30' }, { Key: 'llm_warn_pct', Value: '80' }, { Key: 'llm_debug', Value: 'TRUE' }] });
  assert.strictEqual(h4.run('ApiLlm_config_(Api_ss_())').debug, true);
  const h5 = harness({ config: [{ Key: 'llm_budget_eur', Value: '30,5' }, { Key: 'llm_warn_pct', Value: '80' }, { Key: 'usd_eur', Value: '0,92' }] });
  const comma = h5.run('ApiLlm_config_(Api_ss_())');
  assert.strictEqual(comma.budgetEur, 30.5);
  assert.strictEqual(comma.usdEur, 0.92);
  const h6 = harness({ config: [{ Key: 'llm_budget_eur', Value: '30' }, { Key: 'llm_warn_pct', Value: '80' }, { Key: 'usd_eur', Value: 'ungueltig' }] });
  assert.strictEqual(h6.run('ApiLlm_config_(Api_ss_())').usdEur, undefined);
  // non-numeric value -> CONFIG_MISSING too
  const h3 = harness({ config: [{ Key: 'llm_budget_eur', Value: 'viel' }, { Key: 'llm_warn_pct', Value: '80' }] });
  const bad = (() => { try { h3.run('ApiLlm_config_(Api_ss_())'); return null; } catch (e) { return /** @type {any} */ (e); } })();
  assert.ok(bad && bad.code === 'CONFIG_MISSING' && bad.key === 'llm_budget_eur');
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('api_llm_why_test: ok');
