import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { assembleDist } from '../webapp/build.mjs';
import { createGasRuntimeFromSnapshot } from '../gas_runtime.mjs';
import { buildDefaultSeedTabs } from '../firestore_store.mjs';
import { createWorkspaceCache } from '../workspace_cache.mjs';
import { lazyTablesForRpc } from '../rpc_lazy_tables.mjs';

const dist = assembleDist();
const schema = JSON.parse(fs.readFileSync(new URL('../webapp/schema/tabs.json', import.meta.url), 'utf8'));
const headers = (title) => schema.tabs.find((tab) => tab.tab === title).columns.map((column) => column.name);

function snapshot() {
  const titles = ['Config', 'Sessions', 'AppLog', 'OpsDedup', 'LlmUsage', 'ChangeLog'];
  const lazyTitles = new Set(['AppLog', 'OpsDedup', 'LlmUsage', 'ChangeLog']);
  return {
    meta: { spreadsheetId: 'firestore:u1', title: 'Test', timeZone: 'Europe/Berlin', tabs: [] },
    tabs: titles.map((title, index) => {
      const header = headers(title);
      const lazy = lazyTitles.has(title);
      return {
        sheetId: index + 1,
        title,
        tableId: title,
        values: [header],
        storedRowCount: lazy ? 2 : 1,
        rowCount: 1000,
        colCount: Math.max(26, header.length + 5),
        lazy,
        metaDoc: { id: title, data: { tableName: title, headers: header, rowCount: lazy ? 1 : 0, updatedAt: 'T1' } },
      };
    }),
    system: {},
    persistedState: new Map(),
    syncCursor: 'C1',
  };
}

test('real RPC runtime keeps read polls lazy and replays error logs onto the full AppLog', async () => {
  /** @type {string[]} */ const loads = [];
  const cache = createWorkspaceCache({
    hydrate: async () => snapshot(),
    listChanged: async () => ({ docs: [], readTime: 'C2' }),
    loadTableFromMetaDoc: async (_token, _uid, doc) => {
      loads.push(doc.id);
      const header = headers(doc.id);
      const existing = header.map(() => '');
      existing[0] = 'old-row';
      return {
        tableId: doc.id,
        title: doc.id,
        values: [header, existing],
        persisted: { metaUpdatedAt: 'T2' },
      };
    },
    loadTableFresh: async (_token, _uid, title) => {
      loads.push(title);
      const header = headers(title);
      const existing = header.map(() => '');
      existing[0] = 'old-row';
      return {
        values: [header, existing],
        persistedState: new Map([[title, { metaUpdatedAt: 'T2' }]]),
      };
    },
    saveTables: async () => {},
    createRuntime: (snap, ownerEmail) => createGasRuntimeFromSnapshot(dist.files, snap, ownerEmail),
    isSystemTable: (title) => title.startsWith('_sys_'),
    systemPropsTable: '_sys_props',
    notInitialized: () => new Error('not initialized'),
    log: { warn: () => {} },
  });
  const entry = cache.adopt('u1', snapshot(), 'owner@example.com');
  await cache.ensureTables('u1', 'tok', lazyTablesForRpc('api_getSettings'));
  const out = entry.runtime.context.api_getSettings();
  assert.equal(out.ok, true);
  assert.deepEqual(loads, []);
  assert.throws(() => entry.runtime.context.ApiScale_load_(entry.runtime.spreadsheet), /Lazy table ChangeLog is not loaded/);

  entry.runtime.context.Api_log_('ERROR', 'lazy_test', 'boom', {});
  entry.runtime.context.Api_flushErrorLog_();
  assert.equal(entry.runtime.getLazyAppends().length, 1);
  assert.deepEqual(entry.runtime.drainMutations(), []);
  const mutations = await cache.applyLazyAppends('u1', 'tok');
  assert.deepEqual(loads, ['AppLog']);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].tab, 'AppLog');
  assert.equal(mutations[0].row, 3);
  const values = entry.runtime.spreadsheet.getSheetByName('AppLog')._getRawMatrix();
  assert.equal(values.length, 3);
  assert.equal(values[1][0], 'old-row');
  assert.equal(entry.runtime.getLazyAppends().length, 0);
  assert.equal(entry.lazyTables.get('OpsDedup').loaded, false);
  assert.equal(entry.lazyTables.get('LlmUsage').loaded, false);
  assert.equal(entry.lazyTables.get('ChangeLog').loaded, false);
});

test('real bootstrap loads only ChangeLog and OpsDedup from the lazy set', async () => {
  const seed = buildDefaultSeedTabs(schema.tabs);
  const lazyTitles = new Set(['AppLog', 'OpsDedup', 'LlmUsage', 'ChangeLog']);
  const snap = {
    meta: { spreadsheetId: 'firestore:u1', title: 'Test', timeZone: 'Europe/Berlin', tabs: [] },
    tabs: seed.map((tab, index) => {
      const lazy = lazyTitles.has(tab.title);
      const header = tab.values[0] || [];
      return {
        ...tab,
        sheetId: index + 1,
        tableId: tab.title,
        values: lazy ? [header] : tab.values,
        storedRowCount: tab.values.length,
        rowCount: Math.max(1000, tab.values.length + 50),
        colCount: Math.max(26, header.length + 5),
        lazy,
        metaDoc: {
          id: tab.title,
          data: { tableName: tab.title, headers: header, rowCount: Math.max(0, tab.values.length - 1), updatedAt: 'T1' },
        },
      };
    }),
    system: {},
    persistedState: new Map(),
    syncCursor: 'C1',
  };
  /** @type {string[]} */ const loads = [];
  const cache = createWorkspaceCache({
    hydrate: async () => snap,
    listChanged: async () => ({ docs: [], readTime: 'C2' }),
    loadTableFromMetaDoc: async (_token, _uid, doc) => {
      loads.push(doc.id);
      const tab = /** @type {any} */ (seed.find((candidate) => candidate.title === doc.id));
      return { tableId: doc.id, title: doc.id, values: tab.values, persisted: { metaUpdatedAt: 'T2' } };
    },
    loadTableFresh: async (_token, _uid, title) => {
      loads.push(title);
      const tab = /** @type {any} */ (seed.find((candidate) => candidate.title === title));
      return { values: tab.values, persistedState: new Map([[title, { metaUpdatedAt: 'T2' }]]) };
    },
    saveTables: async () => {},
    createRuntime: (input, ownerEmail) => createGasRuntimeFromSnapshot(dist.files, input, ownerEmail),
    isSystemTable: (title) => title.startsWith('_sys_'),
    systemPropsTable: '_sys_props',
    notInitialized: () => new Error('not initialized'),
    log: { warn: () => {} },
  });
  const entry = cache.adopt('u1', snap, 'owner@example.com');
  await cache.ensureTables('u1', 'tok', lazyTablesForRpc('api_bootstrap'));
  const out = entry.runtime.context.api_bootstrap('2027-01-01', { buildId: dist.buildId, schemaV: 1 });
  assert.equal(out.ok, true);
  assert.ok(out.data.session, 'the default catalog can produce a base plan');
  assert.deepEqual(loads.slice().sort(), ['ChangeLog', 'OpsDedup']);
  assert.equal(entry.lazyTables.get('AppLog').loaded, false);
  assert.equal(entry.lazyTables.get('LlmUsage').loaded, false);
  assert.equal(entry.runtime.getLazyAppends().length, 0);
  const catalog = entry.runtime.context.api_catalogSearch('', '');
  assert.equal(catalog.ok, true);
  assert.equal(catalog.data.devices.length, 279);
  const equipmentId = catalog.data.devices[0].equipmentId;
  const linked = entry.runtime.context.api_linkDevices('GYM_studio', [equipmentId]);
  assert.equal(linked.ok, true, JSON.stringify(linked));
  assert.equal(linked.data.saved, 1);
});
