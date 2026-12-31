// Regression: Script Properties lived only in the per-runtime Map, so LLM provider key/base URL ("api_setProviderConfig")
// vanished on every rehydrate (120 s TTL, restart, write error). They must round-trip through the _sys_props system table.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleDist } from '../webapp/build.mjs';
import { createGasRuntimeFromSnapshot, SYSTEM_PROPS_TABLE, propsFromMatrix } from '../gas_runtime.mjs';
import { buildDefaultSeedTabs } from '../firestore_store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const schemaTabs = JSON.parse(fs.readFileSync(path.join(ROOT, 'webapp', 'schema', 'tabs.json'), 'utf8')).tabs;
const dist = assembleDist();

/** @param {Record<string, any[][]>} system */
function snapshot(system) {
  const tabs = buildDefaultSeedTabs(schemaTabs).map((t, i) => ({
    sheetId: i + 1, title: t.title, rowCount: 1000, colCount: 40, values: t.values,
  }));
  return { meta: { spreadsheetId: 'firestore:u1', title: 'T', timeZone: 'Europe/Berlin' }, tabs, system };
}

test('provider key + base URL survive a rehydrate via _sys_props', () => {
  const rt1 = createGasRuntimeFromSnapshot(dist.files, snapshot({}), 'me@example.com');
  const set = rt1.context.api_setProviderConfig('litellm', 'sk-test-12345678', 'https://llm.example.com/v1');
  assert.ok(set && !set.err, JSON.stringify(set && set.err));
  const matrix = rt1.drainScriptPropsChange();
  assert.ok(matrix, 'setting a provider must mark the props dirty');
  assert.equal(rt1.drainScriptPropsChange(), null, 'drain resets the dirty flag');
  const keys = propsFromMatrix(matrix).map(([k]) => k);
  assert.ok(keys.includes('LITELLM_KEY') && keys.includes('LITELLM_BASE_URL'));
  assert.ok(!keys.includes('OWNER_EMAIL') && !keys.includes('SPREADSHEET_ID'), 'runtime-derived props never persist');

  const rt2 = createGasRuntimeFromSnapshot(dist.files, snapshot({ [SYSTEM_PROPS_TABLE]: matrix }), 'me@example.com');
  const list = rt2.context.api_listProviders();
  const prov = (list.data && list.data.providers) || [];
  assert.deepEqual(prov.map((p) => p.name), ['litellm']);
  assert.equal(prov[0].baseUrl, 'https://llm.example.com/v1');
  assert.ok(!JSON.stringify(list).includes('sk-test'), 'key value is never returned to the client');
  assert.equal(rt2.getScriptProperty('OWNER_EMAIL'), 'me@example.com');
});

test('removing a key persists the removal; unchanged set is not dirty', () => {
  const rt = createGasRuntimeFromSnapshot(dist.files, snapshot({ [SYSTEM_PROPS_TABLE]: [['Key', 'Value'], ['LITELLM_KEY', 'sk-old-12345678']] }), 'me@example.com');
  rt.setScriptProperty('LITELLM_KEY', 'sk-old-12345678');
  assert.equal(rt.drainScriptPropsChange(), null);
  rt.context.api_setProviderConfig('litellm', '', '');
  const m = rt.drainScriptPropsChange();
  assert.ok(m);
  assert.ok(!propsFromMatrix(m).some(([k]) => k === 'LITELLM_KEY'));
});

test('a persisted OWNER_EMAIL row cannot override the signed-in user', () => {
  const rt = createGasRuntimeFromSnapshot(dist.files, snapshot({ [SYSTEM_PROPS_TABLE]: [['Key', 'Value'], ['OWNER_EMAIL', 'evil@example.com']] }), 'me@example.com');
  assert.equal(rt.getScriptProperty('OWNER_EMAIL'), 'me@example.com');
});
