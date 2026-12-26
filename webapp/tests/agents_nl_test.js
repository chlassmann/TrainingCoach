// @ts-check
'use strict';

/**
 * E-2.2 server side (D130/D147): Apps Script adapter round trip for Api_nl.gs — the REAL Api.gs / Api_jobs.gs / Api_nl.gs run in a vm
 * against in-memory sheets (headers from schema/tabs.json), with the pure NlCore loaded as a module. Stubbed: SpreadsheetApp/LockService/
 * PropertiesService/CacheService, Rules.tableObjects, Api_log_, and the gateway (ApiNl_llmCall_ replaced per test, so the call counter
 * proves safety-first: a pain word never reaches the LLM). One test drives the REAL LlmCore.call with a fake fetch to prove the
 * schema-invalid answer gets exactly one repair, then fails. NOT proven here: real Sheets semantics, real proxy. Usage: node tests/agents_nl_test.js
 */
const assert = require('assert');

const fs = require('fs');

const path = require('path');

const vm = require('vm');

const ApiCore = require('../server/api_core.js');

const NlCore = require('../server/nl_core.js');

const LlmCore = require('../server/llm_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const TABS = JSON.parse(fs.readFileSync(path.join(__dirname, '../schema/tabs.json'), 'utf8')).tabs;
/** @param {string} tab @returns {string[]} */
const headerOf = (tab) => TABS.find((/** @type {any} */ t) => t.tab === tab).columns.map((/** @type {any} */ c) => c.name);

/** Minimal in-memory sheet: just what Api.gs / Api_jobs.gs / Api_nl.gs call. @param {string[]} header */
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

const KW = { stems_substring: ['schmerz'], stems_boundary: ['weh'], phrases: ['starke schmerzen'] };

const OLD_RULES = [
  { Rule_ID: 'PR_001', Priority: 'hard', Rule_Type: 'pairing', Scope_Type: 'superset', Scope_Value: 'Beinpresse/Kniebeuge', Rule_Json: { neverWith: ['Beinpresse', 'Kniebeuge'] }, Text_DE: 'Beinpresse und Kniebeuge nie im selben Supersatz', Active: true },
  { Rule_ID: 'PR_003', Priority: 'soft', Rule_Type: 'require', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Json: { requires: 'Kurzhantel' }, Text_DE: 'Kurzhantel im Supersatz', Active: true },
];

const ANSWERS = {
  'Seitheben künftig immer mit Kabel': {
    class: 'rule_preference', confidence: 0.95, diff: ['Neue Regel: Seitheben nur mit Kabel'], after: 'Seitheben nur mit Kabel',
    rule: { Rule_ID: 'PR_010', Priority: 'soft', Rule_Type: 'require', Scope_Type: 'exercise', Scope_Value: 'Seitheben', Rule_Json: { requires: 'Kabel' }, Text_DE: 'Seitheben künftig immer mit Kabel' },
  },
  'Kombiniere Bizeps mit Waden': {
    class: 'combination', confidence: 0.9, diff: ['Heute: Bizeps-Curl + Wadenheben als Supersatz'], after: 'Bizeps-Curl + Wadenheben als Supersatz',
  },
  'Regel: Beinpresse nie vor Kniebeuge': {
    class: 'rule_preference', confidence: 0.92, diff: ['Neue Regel: Beinpresse nie vor Kniebeuge'], after: 'Beinpresse nie vor Kniebeuge',
    rule: { Rule_ID: 'PR_011', Priority: 'soft', Rule_Type: 'order', Scope_Type: 'exercise', Scope_Value: 'Beinpresse', Rule_Json: { neverBefore: 'Kniebeuge' }, Text_DE: 'Beinpresse nie vor Kniebeuge' },
  },
};

/**
 * Harness: real Api.gs/Api_jobs.gs/Api_nl.gs in a vm over fake sheets. `llm` replaces ApiNl_llmCall_ (the gateway); it records every req.
 * @param {(req:any)=>any} llm @param {(any[]|null)=} [cfgRows] extra Config rows (e.g. nl_budget_ms); null = no Config rows at all (CONFIG_MISSING test)
 */
function harness(llm, cfgRows) {
  /** @type {Record<string, any>} */ const sheets = {};
  ['Config', 'Preferences', 'OpsDedup', 'ChatLog', 'Proposals'].forEach((t) => { sheets[t] = fakeSheet(headerOf(t)); });
  const seed = (/** @type {string} */ tab, /** @type {any[]} */ rows) => rows.forEach((r) => sheets[tab].data.push(headerOf(tab).map((h) => (r[h] === undefined ? '' : r[h]))));
  seed('Config', cfgRows === null ? [] : [{ Key: 'safety_keywords', Value: JSON.stringify(KW) }, { Key: 'nl_budget_ms', Value: '6000' }].concat(cfgRows || [])); /* P3-2: nl_budget_ms is strict now — the harness default seeds it; cfgRows === null = NO Config rows (CONFIG_MISSING test) */
  seed('Preferences', OLD_RULES.map((r) => Object.assign({ Active: 'TRUE', Source: 'user', Supersedes: '' }, r, { Rule_Json: typeof r.Rule_Json === 'string' ? r.Rule_Json : JSON.stringify(r.Rule_Json) })));
  const ss = { getSheetByName: (/** @type {string} */ n) => sheets[n] || null, getSpreadsheetTimeZone: () => 'Europe/Berlin' };
  const state = { locks: 0, busy: false };
  /** @type {any[]} */ const calls = [];
  const llmSpy = (/** @type {any} */ req) => { calls.push(req); return llm(req); };
  const sandbox = {
    console, Date, String, Math, JSON, Number, Object, Array, Error, isFinite, RegExp, Promise, ApiCore, NlCore, PromptCore: require('../server/prompt_core.js'), SCHEMA_V: 1, BUILD_ID: 'b', /* P4-3: ApiNl_messages_/ApiNl_llmSchema_ read PromptCore */
    Session: { getActiveUser: () => ({ getEmail: () => 'me@x' }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (/** @type {string} */ k) => (k === 'OWNER_EMAIL' ? 'me@x' : null) }) },
    CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
    LockService: { getScriptLock: () => ({ tryLock: () => { if (state.busy) return false; state.locks++; return true; }, releaseLock() {} }) },
    Rules: { RULES_HASH: 'h', tableObjects: (/** @type {any} */ t) => t.rows.map((/** @type {any[]} */ r) => Object.fromEntries(t.header.map((/** @type {string} */ h, /** @type {number} */ i) => [h, r[i]]))) }
  };
  const c = vm.createContext(sandbox);
  for (const f of ['Api.gs', 'Api_config.gs', 'Api_jobs.gs', 'Api_nl.gs']) vm.runInContext(fs.readFileSync(path.join(__dirname, '../server', f), 'utf8'), c, { filename: f });
  Object.assign(c, { Api_ss_: () => ss, Api_log_() {}, Api_bumpVersion_() {}, ApiNl_llmCall_: llmSpy });
  /** @param {string} opId @param {string} text @param {any} context @returns {any} */
  const nl = (opId, text, context) => vm.runInContext('api_nlInput(' + JSON.stringify(opId) + ',' + JSON.stringify(text) + ',' + JSON.stringify(context === undefined ? {} : context) + ')', c);
  /** @param {string} tab @returns {any[]} */
  const rows = (tab) => sheets[tab].data.slice(1).map((/** @type {any[]} */ r) => Object.fromEntries(headerOf(tab).map((h, i) => [h, r[i]])));
  return { nl, rows, calls, state, run: (/** @type {string} */ code) => vm.runInContext(code, c) };
}

/** Fake gateway answering per input text (extracted from the user message JSON); records calls. @param {Record<string,any>} answers */
function fakeLlm(answers) {
  return (/** @type {any} */ req) => {
    const user = req.messages[req.messages.length - 1].content;
    const text = JSON.parse(user.slice(user.indexOf('{'))).eingabe;
    const a = answers[text];
    if (!a) return { ok: false, code: 'ERROR' };
    return { ok: true, parsed: a, content: JSON.stringify(a), modelUsed: 'nl-fake', costEur: 0.001 };
  };
}

const CTX = { sessionId: 'S_1', exerciseId: 'EX_lat', gymId: 'GYM_elz', date: '2026-11-15' };

test('the 3 example sentences -> class + German diff + ChatLog entry + proposal row (D147 Kind mapping)', () => {
  const h = harness(fakeLlm(ANSWERS));
  const r1 = h.nl('op-aaaaaaaaaa', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  assert.strictEqual(r1.data.class, 'rule_preference');
  assert.deepStrictEqual(r1.data.diff, ['Neue Regel: Seitheben nur mit Kabel, ersetzt PR_003 [Kurzhantel im Supersatz]']);
  assert.strictEqual(r1.data.proposalId, 'PR_NL_op-aaaaaaaaaa');
  assert.strictEqual(h.calls.length, 1);
  assert.strictEqual(h.calls[0].task, 'AG-10');
  assert.strictEqual(h.calls[0].sync, true);
  assert.ok(h.calls[0].maxTotalMs <= 6000, 'sync budget max 6 s');
  assert.deepStrictEqual([...h.calls[0].schema.schema.required], ['class', 'confidence', 'question', 'diff', 'rule', 'before', 'after']); // Azure-strict: required lists every properties key (spread: array comes from the .gs realm)
  assert.ok(h.calls[0].schema.schema.properties.rule, 'rule pass-through allowed in the gateway schema');

  const r2 = h.nl('op-bbbbbbbbbb', 'Kombiniere Bizeps mit Waden', CTX);
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.strictEqual(r2.data.class, 'combination');
  assert.deepStrictEqual(r2.data.diff, ['Heute: Bizeps-Curl + Wadenheben als Supersatz']);

  const r3 = h.nl('op-ccccccccc', 'Regel: Beinpresse nie vor Kniebeuge', CTX);
  assert.strictEqual(r3.ok, true, JSON.stringify(r3));
  assert.strictEqual(r3.data.class, 'rule_preference');
  assert.deepStrictEqual(r3.data.diff, ['Neue Regel: Beinpresse nie vor Kniebeuge']);

  const cl = h.rows('ChatLog');
  assert.strictEqual(cl.length, 6, 'user+assistant row per call');
  assert.deepStrictEqual([cl[0].Role, cl[0].Agent, cl[0].Text, cl[0].Session_ID], ['user', 'nl_input', 'Seitheben künftig immer mit Kabel', 'S_1']);
  assert.strictEqual(cl[1].Role, 'assistant');
  assert.ok(/rule_preference/.test(cl[1].Text) && /Neue Regel/.test(cl[1].Text));

  const props = h.rows('Proposals');
  assert.strictEqual(props.length, 3);
  assert.deepStrictEqual([props[0].Kind, props[0].Status, props[0].Proposal_ID], ['preference', 'pending', 'PR_NL_op-aaaaaaaaaa']);
  assert.strictEqual(props[1].Kind, 'session_edit', 'combination -> session_edit (D147)');
  assert.ok(/Neue Regel: Seitheben nur mit Kabel/.test(props[0].Summary_DE));
  const payload = JSON.parse(props[0].Payload_Json);
  assert.strictEqual(payload.class, 'rule_preference');
  assert.strictEqual(payload.rule.Rule_Type, 'require');
  assert.deepStrictEqual(payload.supersedes, ['PR_003']);
});

test('garbage / empty / over-length input and bad opId/context -> VALIDATION, gateway never called', () => {
  const h = harness(fakeLlm(ANSWERS));
  for (const t of ['', '   ', '!!!', 'x'.repeat(501)]) {
    const r = h.nl('op-dddddddddd', t, CTX);
    assert.strictEqual(r.ok, false, JSON.stringify(t.slice(0, 8)));
    assert.strictEqual(r.err.code, 'VALIDATION');
  }
  assert.strictEqual(h.nl('-kurzkurz', 'Seitheben künftig immer mit Kabel', CTX).err.code, 'VALIDATION', 'opId leading dash (ApiCore.idOk)');
  assert.strictEqual(h.nl('op-eeeeeeeeee', 'Seitheben künftig immer mit Kabel', { date: '15.11.2026' }).err.code, 'VALIDATION', 'date must be ISO');
  assert.strictEqual(h.nl('op-eeeeeeeeee', 'Seitheben künftig immer mit Kabel', { date: '2026-13-99' }).err.code, 'VALIDATION');
  assert.strictEqual(h.nl('op-eeeeeeeeee', 'Seitheben künftig immer mit Kabel', { sessionId: 'bad id!' }).err.code, 'VALIDATION');
  assert.strictEqual(h.calls.length, 0, 'no LLM call for invalid input');
  assert.strictEqual(h.rows('ChatLog').length, 0);
});

test('nl context: an umlaut exerciseId (EX_...körper) is accepted; formula chars in exerciseId still rejected', () => {
  const h = harness(fakeLlm(ANSWERS));
  const UML = 'EX_kurzhantel_seitheben_hinter_dem_körper';
  const r = h.nl('op-ffffffffff', 'Seitheben künftig immer mit Kabel', Object.assign({}, CTX, { exerciseId: UML }));
  assert.strictEqual(r.ok, true, 'umlaut exerciseId passes context validation: ' + JSON.stringify(r));
  assert.strictEqual(h.calls.length, 1, 'gateway called');
  const bad = h.nl('op-gggggggggg', 'Seitheben künftig immer mit Kabel', Object.assign({}, CTX, { exerciseId: '=EVIL()' }));
  assert.strictEqual(bad.ok, false);
  assert.strictEqual(bad.err.code, 'VALIDATION', 'formula exerciseId rejected');
  assert.strictEqual(h.calls.length, 1, 'no further LLM call');
});

test('pain word -> safety gate code-only: safety answer, Gateway-Call-Counter = 0, ChatLog written, no proposal', () => {
  const h = harness(fakeLlm(ANSWERS));
  const r = h.nl('op-ffffffffff', 'Schmerzen im Knie beim Beugen', CTX);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.safety, true);
  assert.strictEqual(r.data.proposalId, '');
  assert.ok(/Schmerz|Sicherheit/i.test(r.data.msg), 'German safety message');
  assert.strictEqual(h.calls.length, 0, 'the LLM is never called for pain input (Prinzip 7)');
  assert.strictEqual(h.rows('Proposals').length, 0);
  const cl = h.rows('ChatLog');
  assert.strictEqual(cl.length, 2, 'the input is still logged');
  assert.strictEqual(cl[0].Text, 'Schmerzen im Knie beim Beugen');
});

test('formula text =HYPERLINK(...) is neutralised in ChatLog and Proposal (safeText)', () => {
  const evil = '=HYPERLINK("http://evil.example","klick")';
  const h = harness(fakeLlm({ [evil]: { class: 'combination', confidence: 0.9, diff: [evil], after: evil } }));
  const r = h.nl('op-gggggggggg', evil, CTX);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.class, 'combination');
  assert.ok(r.data.diff[0].includes("'") && !/^[=+\-@\t\r]/.test(r.data.diff[0]), 'returned diff is neutralised: ' + r.data.diff[0]);
  const cl = h.rows('ChatLog');
  assert.ok(cl[0].Text.startsWith("'"), 'ChatLog user text got the apostrophe: ' + cl[0].Text);
  assert.ok(cl[1].Text.includes("'"), 'assistant text neutralised: ' + cl[1].Text);
  const props = h.rows('Proposals');
  assert.strictEqual(props.length, 1);
  assert.ok(props[0].Summary_DE.includes("'") && !/^[=+\-@\t\r]/.test(props[0].Summary_DE), 'proposal Summary_DE neutralised: ' + props[0].Summary_DE);
  for (const row of cl.concat(props)) for (const k of Object.keys(row)) assert.ok(!/^[=+\-@\t\r]/.test(String(row[k])), 'no cell starts with a formula char: ' + k);
});

test('invalid answer schema -> exactly one repair at the gateway, then SCHEMA_FAIL error (real LlmCore, fake fetch)', () => {
  const routing = [{ Task_Key: 'AG-10', Order: 1, Alias: 'nl', Model: 'nl', Timeout_s: 5, Max_Tokens: 1000, Temperature: 0.2, Price_In_per_1M: 0.5, Price_Out_per_1M: 1.5, Active: true }];
  const badBody = JSON.stringify({ model: 'nl', choices: [{ message: { content: JSON.stringify({ class: 'banana', confidence: 0.5, diff: ['x'] }) } }], usage: { prompt_tokens: 10, completion_tokens: 10 } });
  let t = 1000000, fetches = 0;
  const deps = { now: () => t, sleep: (/** @type {number} */ ms) => { t += ms; }, random: () => 0.5, fetch: () => { fetches++; t += 100; return { status: 200, headers: {}, body: badBody }; } };
  const cfg = { baseUrl: 'https://proxy.example/', key: 'k', usdEur: 0.9, routing, budgetEur: 30, spendEur: 0, warnPct: 80 };
  const h = harness((/** @type {any} */ req) => LlmCore.call(deps, cfg, req).result);
  const r = h.nl('op-hhhhhhhhhh', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.err.code, 'SCHEMA_FAIL', JSON.stringify(r));
  assert.strictEqual(fetches, 2, 'initial call + exactly one repair, then failure: ' + fetches);
  assert.strictEqual(h.rows('ChatLog').length, 0, 'a failed classification is not logged as a result');
});

test('Config nl_budget_ms overrides the AG-10 sync budget (clamped 1000..30000; MISSING key = CONFIG_MISSING, P3-2)', () => {
  const h0 = harness(fakeLlm(ANSWERS), null); /* no Config rows at all */
  const r0 = h0.nl('op-cccccccccc', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(h0.calls.length, 0, 'missing key: no LLM call');
  assert.strictEqual(r0.err && r0.err.code, 'CONFIG_MISSING', 'missing key is an error, not a silent 6 s default (seed via menuSeedConfigDefaults)');
  const h1 = harness(fakeLlm(ANSWERS), [{ Key: 'nl_budget_ms', Value: '15000' }]);
  h1.nl('op-dddddddddd', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(h1.calls[0].maxTotalMs, 15000, 'configured budget wins');
  const h2 = harness(fakeLlm(ANSWERS), [{ Key: 'nl_budget_ms', Value: '120000' }]);
  h2.nl('op-eeeeeeeeee', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(h2.calls[0].maxTotalMs, 30000, 'above the 30 s ceiling: clamped, never silently back to the default');
  const h3 = harness(fakeLlm(ANSWERS), [{ Key: 'nl_budget_ms', Value: '200' }]);
  h3.nl('op-nnnnnnnnnn', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(h3.calls[0].maxTotalMs, 1000, 'below the 1 s floor: clamped up');
});
test('gateway TIMEOUT -> "Gerade nicht verfügbar" envelope, retryable, nothing stored', () => {
  const h = harness(() => ({ ok: false, code: 'TIMEOUT' }));
  const r = h.nl('op-iiiiiiiiii', 'Seitheben künftig immer mit Kabel', CTX);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.err.code, 'TIMEOUT');
  assert.ok(/Gerade nicht verfügbar/.test(r.err.msg), r.err.msg);
  assert.strictEqual(r.retryable, true);
  assert.strictEqual(h.rows('ChatLog').length, 0);
  assert.strictEqual(h.rows('Proposals').length, 0);
});

test('idempotent by opId: a second identical call returns the same proposalId, no second ChatLog row, no second LLM call', () => {
  const h = harness(fakeLlm(ANSWERS));
  const r1 = h.nl('op-jjjjjjjjjj', 'Kombiniere Bizeps mit Waden', CTX);
  assert.strictEqual(r1.ok, true, JSON.stringify(r1));
  const r2 = h.nl('op-jjjjjjjjjj', 'Kombiniere Bizeps mit Waden', CTX);
  assert.strictEqual(r2.ok, true, JSON.stringify(r2));
  assert.strictEqual(r2.data.duplicate, true);
  assert.strictEqual(r2.data.proposalId, r1.data.proposalId);
  assert.deepStrictEqual(r2.data.diff, r1.data.diff);
  assert.strictEqual(h.calls.length, 1, 'no second LLM call');
  assert.strictEqual(h.rows('ChatLog').length, 2, 'no second ChatLog pair');
  assert.strictEqual(h.rows('Proposals').length, 1, 'no second proposal row');
  assert.strictEqual(h.rows('OpsDedup').length, 1);
});

test('live AG-10 tolerance: class question WITHOUT a question field falls back to diff[0] as the Rückfrage (no SCHEMA_FAIL)', () => {
  const h = harness(fakeLlm({ 'Etwas unklar': { class: 'question', confidence: 0.6, diff: ['Meintest du heute oder morgen?'] } }));
  const r = h.nl('op-mmmmmmmmmm', 'Etwas unklar', CTX);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.class, 'question');
  assert.strictEqual(r.data.question, 'Meintest du heute oder morgen?', 'diff[0] becomes the Rückfrage');
  assert.strictEqual(r.data.proposalId, '', 'a question stores no proposal');
});
test('max 1 clarifying question: class question returns the question and stores no proposal; a question on another class is rejected', () => {
  const h = harness(fakeLlm({
    'Was genau meinst du?': { class: 'question', confidence: 0.4, diff: ['Rückfrage'], question: 'Meintest du heute oder morgen?' },
    'Bizeps und Waden?': { class: 'combination', confidence: 0.9, diff: ['Heute: x'], question: 'soll das nicht erlaubt sein?' },
  }));
  const r = h.nl('op-kkkkkkkkkk', 'Was genau meinst du?', CTX);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.data.class, 'question');
  assert.strictEqual(r.data.question, 'Meintest du heute oder morgen?');
  assert.deepStrictEqual(r.data.diff, ['Meintest du heute oder morgen?'], 'the diff carries the single question');
  assert.strictEqual(r.data.proposalId, '');
  const bad = h.nl('op-llllllllll', 'Bizeps und Waden?', CTX);
  assert.strictEqual(bad.ok, false, 'question field on a non-question class is schema-invalid');
});

test('rule conflicting with an active hard rule -> RULE_CONFLICT error, no proposal, gateway was called once', () => {
  const bad = { Rule_ID: 'PR_020', Priority: 'soft', Rule_Type: 'pairing', Scope_Type: 'superset', Scope_Value: 'Beinpresse/Kniebeuge', Rule_Json: { pair: ['Kniebeuge', 'Beinpresse'] }, Text_DE: 'Kombinieren' };
  const h = harness(fakeLlm({ 'Kombiniere Beinpresse mit Kniebeuge': { class: 'rule_preference', confidence: 0.9, diff: ['x'], after: 'Beinpresse + Kniebeuge', rule: bad } }));
  const r = h.nl('op-mmmmmmmmmm', 'Kombiniere Beinpresse mit Kniebeuge', CTX);
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.err.code, 'RULE_CONFLICT');
  assert.ok(/PR_001/.test(r.err.msg));
  assert.strictEqual(h.calls.length, 1);
  assert.strictEqual(h.rows('Proposals').length, 0);
});

test('Api_nl.gs: compiles; public surface is api_nlInput + ApiNl_ helpers only; every sheet write goes through guarded batch/single append helpers', () => {
  const src = fs.readFileSync(path.join(__dirname, '../server', 'Api_nl.gs'), 'utf8');
  new (require('vm').Script)(src, { filename: 'Api_nl.gs' });
  assert.ok((src.match(/^function (?!ApiNl_|api_nlInput)/gm) || []).length === 0, 'only ApiNl_ helpers + api_nlInput in the shared global scope');
  assert.ok(!/\.setValues?\(/.test(src), 'no raw sheet writes');
  assert.ok(src.includes('ApiJobs_appendRows_') && src.includes('ApiJobs_appendRow_'), 'batch and single appends use guarded helpers');
  assert.ok(src.includes('ApiJobs_appendProposalOnce_'), 'proposal via the once-only append');
  assert.ok(src.includes('NlCore.safeText') || src.includes('ApiCore.safeText'), 'safeText referenced');
  assert.ok(/Api_guardCall_\(function/.test(src.slice(src.indexOf('function api_nlInput'))), 'public endpoint guarded');
  assert.ok(!/agents_core|AgentsCore/.test(src), 'agents_core.js stays untouched: the call is encapsulated here');
});

if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
console.log('all agents_nl tests passed');
