// @ts-check
'use strict';
/**
 * P4-3: the PromptCore registry is the audit-trail source for the Prompts tab (key Prompt_ID+Version) — every prompt the
 * server can bill must appear with the EXACT system text its builder sends (the constants are hoisted into the owning
 * modules, so a drift here means a module export broke).
 * Usage: node tests/prompt_catalog_test.js
 */
const assert = require('assert');
const PromptCore = require('../server/prompt_core.js');
const AgentsCore = require('../server/agents_core.js');

/** Registry lookup by id+version (cast: the tests below assert presence first). @param {string} id @param {number} v @returns {any} */
const byId = (id, v) => /** @type {any} */ (PromptCore.rows().find((r) => r.Prompt_ID === id && r.Version === v));

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

test('rows(): the full registry — every billed prompt id/version with a non-empty German system text', () => {
  const rows = PromptCore.rows();
  const ids = rows.map((r) => r.Prompt_ID + '@' + r.Version);
  assert.deepStrictEqual(ids.sort(), [
    'ag02_daily@1', 'ag03_review@1', 'ag03_review@3', 'ag04_weekly@1',
    'ag05_screen@1', 'ag05_synth@1', 'ag09_screenshot@2', 'ag10_nl@1',
    'ag11_post_review@2', 'ag12_session_assess@1', 'loadcheck_why@1'
  ].sort(), 'ids/versions of every prompt the server can bill (LlmUsage cites these)');
  rows.forEach((r) => {
    assert.ok(/^(Du bist|Du liest)/.test(r.System_Text), r.Prompt_ID + ' system text starts like a role definition');
    assert.ok(r.System_Text.includes('\n') || ['loadcheck_why', 'ag11_post_review', 'ag12_session_assess'].indexOf(r.Prompt_ID) >= 0, r.Prompt_ID + ' multi-line system text (single-paragraph prompts are ok)');
    assert.ok(!/[\t\r]/.test(r.System_Text), r.Prompt_ID + ' no tab/CR in the cell');
    assert.ok(r.System_Text.length < 50000, r.Prompt_ID + ' fits the 50000 safeText cap');
    assert.ok(r.User_Template.length > 10, r.Prompt_ID + ' documents the user-message shape');
  });
});

test('rows(): system texts are byte-identical to the module constants (single source of truth, no drift)', () => {
  // byId is the module-level helper above
  assert.strictEqual(byId('ag02_daily', 1).System_Text, AgentsCore.PROMPT_SYSTEM_DAILY);
  assert.strictEqual(byId('ag10_nl', 1).System_Text, PromptCore.NL_SYSTEM);
  assert.strictEqual(byId('loadcheck_why', 1).System_Text, PromptCore.LOADCHECK_SYSTEM);
  assert.strictEqual(byId('ag03_review', 3).System_Text, byId('ag03_review', 1).System_Text + '\n' + require('../server/plan_review_core.js').REVIEW_EXTRA,
    'v3 = v1 plus the fixed D165 extra paragraph');
});

test('rows(): output schemas parse where present; loadcheck_why is free text', () => {
  PromptCore.rows().forEach((r) => {
    if (r.Output_Schema_Json === '') { assert.strictEqual(r.Prompt_ID, 'loadcheck_why'); return; }
    const parsed = JSON.parse(r.Output_Schema_Json);
    assert.ok(parsed && (parsed.name || parsed.type || parsed.properties), r.Prompt_ID + ' schema is an object');
  });
  const nl = JSON.parse(String(byId('ag10_nl', 1).Output_Schema_Json));
  assert.ok(nl.schema.properties.rule.properties.Rule_Json.properties.rest_h, 'the moved AG-10 schema kept the closed rule shape');
  assert.strictEqual(PromptCore.nlSchema().name, require('../server/nl_core.js').NL_SCHEMA.name);
});

test('a seeded prompt may have an empty Output_Schema_Json (free-text answer), so the tab must not declare the column required', () => {
  const tabs = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', 'schema', 'tabs.json'), 'utf8'));
  const tab = (tabs.tabs || tabs).filter((/** @type {any} */ t) => t.tab === 'Prompts')[0];
  const col = tab.columns.filter((/** @type {any} */ c) => c.name === 'Output_Schema_Json')[0];
  const emptySeeded = PromptCore.rows().filter((/** @type {any} */ c) => c.Output_Schema_Json === '').map((/** @type {any} */ c) => c.Prompt_ID);
  assert.ok(emptySeeded.indexOf('loadcheck_why') >= 0, 'loadcheck_why is seeded without a schema');
  assert.strictEqual(col.req, false, 'req:true made the schema check flag loadcheck_why as schema_empty_required');
});

if (failed) { console.log('\n' + failed + ' test(s) failed'); process.exit(1); }
console.log('\nprompt_catalog_test: all tests passed');
