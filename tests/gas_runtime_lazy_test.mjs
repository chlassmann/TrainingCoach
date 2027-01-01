import test from 'node:test';
import assert from 'node:assert/strict';
import { createGasRuntimeFromSnapshot } from '../gas_runtime.mjs';
import { createWorkspaceCache } from '../workspace_cache.mjs';

function lazySnapshot() {
  return {
    meta: { spreadsheetId: 'firestore:u1', title: 'Test', timeZone: 'Europe/Berlin', tabs: [] },
    tabs: [
      {
        sheetId: 1,
        title: 'AppLog',
        tableId: 'AppLog',
        values: [['Id', 'Value']],
        storedRowCount: 3,
        rowCount: 1000,
        colCount: 26,
        lazy: true,
        metaDoc: { id: 'AppLog', data: { tableName: 'AppLog', headers: ['Id', 'Value'], updatedAt: 'T1' } },
      },
    ],
    system: {},
    persistedState: new Map(),
    syncCursor: 'C1',
  };
}

function lazyRuntime() {
  return createGasRuntimeFromSnapshot([], lazySnapshot(), 'owner@example.com');
}

test('a lazy sheet reads its header but never presents missing rows as empty data', () => {
  const runtime = lazyRuntime();
  const sh = runtime.spreadsheet.getSheetByName('AppLog');
  assert.equal(sh.getLastRow(), 3);
  assert.deepEqual(sh.getRange(1, 1, 1, 2).getValues(), [['Id', 'Value']]);
  assert.throws(() => sh.getRange(2, 1, 1, 2).getValues(), /not loaded/);
  assert.throws(() => sh.getRange(2, 1).getValue(), /not loaded/);
  assert.throws(() => sh._getRawMatrix(), /not loaded/);
});

test('lazy appends are queued with their original positions and do not become partial mutations', () => {
  const runtime = lazyRuntime();
  const sh = runtime.spreadsheet.getSheetByName('AppLog');
  sh.getRange(4, 1, 1, 2).setValues([['c', '3']]);
  sh.appendRow(['d', '4']);
  assert.equal(sh.getLastRow(), 5);
  assert.deepEqual(runtime.drainMutations(), []);
  const appends = runtime.getLazyAppends();
  assert.deepEqual(appends.map((append) => append.row), [4, 5]);
  assert.deepEqual(appends.map((append) => append.baseRowCount), [3, 3]);
  assert.deepEqual(appends.map((append) => append.values), [[['c', '3']], [['d', '4']]]);
  assert.throws(() => sh.getRange(2, 1, 1, 2).setValues([['x', 'y']]), /must be loaded/);
  assert.throws(() => sh.deleteRows(2, 1), /must be loaded/);
  assert.throws(() => sh.clearContent(), /must be loaded/);
  assert.equal(runtime.getLazyAppends().length, 2);
});

test('loading a lazy sheet preserves queued appends and enables full reads', () => {
  const runtime = lazyRuntime();
  const sh = runtime.spreadsheet.getSheetByName('AppLog');
  sh.getRange(4, 1, 1, 2).setValues([['c', '3']]);
  runtime.replaceSheetData('AppLog', [['Id', 'Value'], ['a', '1'], ['b', '2'], ['x', 'latest']]);
  assert.equal(sh.getLastRow(), 4);
  assert.deepEqual(sh.getRange(4, 1, 1, 2).getValues(), [['x', 'latest']]);
  assert.equal(sh._getRawMatrix().length, 4);
  assert.equal(runtime.getLazyAppends().length, 1);
  assert.equal(runtime.drainLazyAppends().length, 1);
  assert.deepEqual(runtime.getLazyAppends(), []);
});

test('cache replay appends queued rows after the latest full table instead of overwriting old rows', async () => {
  const loads = [];
  const cache = createWorkspaceCache({
    hydrate: async () => lazySnapshot(),
    listChanged: async () => ({ docs: [], readTime: 'C2' }),
    loadTableFromMetaDoc: async (_token, _uid, doc) => {
      loads.push(doc);
      return {
        tableId: 'AppLog',
        title: 'AppLog',
        values: [['Id', 'Value'], ['a', '1'], ['b', '2'], ['x', 'latest']],
        persisted: { metaUpdatedAt: 'T2' },
      };
    },
    loadTableFresh: async (_token, _uid, title) => {
      loads.push(title);
      return {
        values: [['Id', 'Value'], ['a', '1'], ['b', '2'], ['x', 'latest']],
        persistedState: new Map([['AppLog', { metaUpdatedAt: 'T2' }]]),
      };
    },
    saveTables: async () => {},
    createRuntime: (snapshot, ownerEmail) => createGasRuntimeFromSnapshot([], snapshot, ownerEmail),
    isSystemTable: (title) => title.startsWith('_sys_'),
    systemPropsTable: '_sys_props',
    notInitialized: () => new Error('not initialized'),
    log: { warn: () => {} },
  });
  const entry = cache.adopt('u1', lazySnapshot(), 'owner@example.com');
  const sh = entry.runtime.spreadsheet.getSheetByName('AppLog');
  sh.getRange(4, 1, 1, 2).setValues([['c', '3']]);
  const mutations = await cache.applyLazyAppends('u1', 'tok');
  assert.equal(loads.length, 1);
  assert.deepEqual(sh._getRawMatrix(), [
    ['Id', 'Value'],
    ['a', '1'],
    ['b', '2'],
    ['x', 'latest'],
    ['c', '3'],
  ]);
  assert.equal(mutations.length, 1);
  assert.equal(mutations[0].row, 5);
  assert.deepEqual(entry.runtime.getLazyAppends(), []);
  assert.equal(entry.persistedState.get('AppLog').metaUpdatedAt, 'T2');
});

test('lazy meta updates keep the sheet lazy and advance its virtual row count', () => {
  const runtime = lazyRuntime();
  const sh = runtime.spreadsheet.getSheetByName('AppLog');
  runtime.updateLazySheetMeta('AppLog', [['Id', 'Value', 'Extra']], 8, 28);
  assert.equal(sh.getLastRow(), 8);
  assert.deepEqual(sh.getRange(1, 1, 1, 3).getValues(), [['Id', 'Value', 'Extra']]);
  assert.throws(() => sh.getRange(2, 1, 1, 3).getValues(), /not loaded/);
  sh.getRange(9, 1, 1, 3).setValues([['n', '8', 'x']]);
  assert.equal(runtime.getLazyAppends()[0].baseRowCount, 8);
});

test('a transient lazy load failure preserves the cache entry and queued appends for retry', async () => {
  let attempts = 0;
  const failFirst = () => {
    attempts++;
    if (attempts === 1) throw new Error('temporarily unavailable');
  };
  const cache = createWorkspaceCache({
    hydrate: async () => lazySnapshot(),
    listChanged: async () => ({ docs: [], readTime: 'C2' }),
    loadTableFromMetaDoc: async () => {
      failFirst();
      return {
        tableId: 'AppLog',
        title: 'AppLog',
        values: [['Id', 'Value'], ['a', '1']],
        persisted: { metaUpdatedAt: 'T2' },
      };
    },
    loadTableFresh: async () => {
      failFirst();
      return {
        values: [['Id', 'Value'], ['a', '1']],
        persistedState: new Map([['AppLog', { metaUpdatedAt: 'T2' }]]),
      };
    },
    saveTables: async () => {},
    createRuntime: (snapshot, ownerEmail) => createGasRuntimeFromSnapshot([], snapshot, ownerEmail),
    isSystemTable: (title) => title.startsWith('_sys_'),
    systemPropsTable: '_sys_props',
    notInitialized: () => new Error('not initialized'),
    log: { warn: () => {} },
  });
  const entry = cache.adopt('u1', lazySnapshot(), 'owner@example.com');
  const sh = entry.runtime.spreadsheet.getSheetByName('AppLog');
  sh.getRange(4, 1, 1, 2).setValues([['c', '3']]);
  await assert.rejects(cache.applyLazyAppends('u1', 'tok'), /temporarily unavailable/);
  assert.equal(cache.peek('u1'), entry);
  assert.equal(entry.runtime.getLazyAppends().length, 1);
  const mutations = await cache.applyLazyAppends('u1', 'tok');
  assert.equal(mutations.length, 1);
  assert.deepEqual(sh._getRawMatrix(), [['Id', 'Value'], ['a', '1'], ['c', '3']]);
  assert.equal(entry.runtime.getLazyAppends().length, 0);
});

test('a forced refresh saves queued lazy appends before replacing the cache entry', async () => {
  /** @type {any[]} */ const saves = [];
  let hydrates = 0;
  const cache = createWorkspaceCache({
    hydrate: async () => {
      hydrates++;
      return lazySnapshot();
    },
    listChanged: async () => ({ docs: [], readTime: 'C2' }),
    loadTableFromMetaDoc: async () => {
      throw new Error('stale meta path must not be used');
    },
    loadTableFresh: async () => ({
      values: [['Id', 'Value'], ['a', '1']],
      persistedState: new Map([['AppLog', { metaUpdatedAt: '2026-01-02T00:00:00.000Z' }]]),
    }),
    saveTables: async (_token, _uid, tables) => {
      saves.push(tables.map((tab) => ({ title: tab.title, values: tab.values })));
    },
    createRuntime: (snapshot, ownerEmail) => createGasRuntimeFromSnapshot([], snapshot, ownerEmail),
    isSystemTable: (title) => title.startsWith('_sys_'),
    systemPropsTable: '_sys_props',
    notInitialized: () => new Error('not initialized'),
    log: { warn: () => {} },
  });
  const entry = cache.adopt('u1', lazySnapshot(), 'owner@example.com');
  entry.syncCursor = '2026-01-01T00:00:00.000Z';
  const sh = entry.runtime.spreadsheet.getSheetByName('AppLog');
  sh.getRange(4, 1, 1, 2).setValues([['c', '3']]);
  await cache.get('u1', 'tok', 'owner@example.com', { force: true });
  assert.equal(entry.syncCursor, '2026-01-01T00:00:00.000Z');
  assert.equal(hydrates, 1);
  assert.equal(saves.length, 1);
  assert.equal(saves[0][0].title, 'AppLog');
  assert.deepEqual(saves[0][0].values, [['Id', 'Value'], ['a', '1'], ['c', '3']]);
});
