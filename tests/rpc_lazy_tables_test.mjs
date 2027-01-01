import test from 'node:test';
import assert from 'node:assert/strict';
import { LAZY_HYDRATE_TABLES } from '../firestore_store.mjs';
import { lazyTablesForRpc } from '../rpc_lazy_tables.mjs';

test('known read-only RPCs declare their lazy table subset', () => {
  assert.deepEqual(lazyTablesForRpc('api_getSettings'), []);
  assert.deepEqual(lazyTablesForRpc('api_bootstrap'), ['ChangeLog', 'OpsDedup']);
  assert.deepEqual(lazyTablesForRpc('api_deviceContext'), ['ChangeLog']);
  assert.deepEqual(lazyTablesForRpc('api_getJob'), ['LlmUsage']);
});

test('unknown and write RPCs keep the conservative load-all default', () => {
  assert.equal(lazyTablesForRpc('api_batchWrite'), null);
  assert.equal(lazyTablesForRpc('api_processJobs'), null);
  assert.equal(lazyTablesForRpc('api_futureEndpoint'), null);
});

test('RPC table lists stay within the lazy hydrate set and cannot be mutated by callers', () => {
  const first = lazyTablesForRpc('api_bootstrap');
  first.push('NotATable');
  assert.deepEqual(lazyTablesForRpc('api_bootstrap'), ['ChangeLog', 'OpsDedup']);
  for (const name of ['api_bootstrap', 'api_deviceContext', 'api_e1rmTrend', 'api_getJob']) {
    for (const table of lazyTablesForRpc(name)) assert.equal(LAZY_HYDRATE_TABLES.has(table), true);
  }
});
