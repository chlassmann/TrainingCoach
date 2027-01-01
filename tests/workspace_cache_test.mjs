// The runtime cache must not re-read the whole workspace periodically or after a write error (tens of thousands of Firestore reads,
// 2026-12-31): a cheap change check reloads only tables another writer changed; a failed flush reloads only its tables.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorkspaceCache,
  CHECK_INTERVAL_MS,
  CURSOR_OVERLAP_MS,
  FULL_REFRESH_MS,
  MAX_SAVE_RETRIES,
  SAFETY_HYDRATE_MS,
} from '../workspace_cache.mjs';

/** @param {{ listChanged?: any, saveTables?: any, hydrate?: any, loadTableFresh?: any }} [over] */
function setup(over = {}) {
  let t = 1_000_000;
  const calls = { hydrate: 0, listChanged: 0, loadMeta: /** @type {string[]} */ ([]), freshMeta: /** @type {string[]} */ ([]), previous: /** @type {any[]} */ ([]), saved: /** @type {string[][]} */ ([]), since: /** @type {string[]} */ ([]) };
  /** @type {Array<[string, any[][]]>} */
  const replaced = [];
  const metaUpdates = [];
  const runtime = {
    replaceSheetData: (/** @type {string} */ n, /** @type {any[][]} */ m) => replaced.push([n, m]),
    updateLazySheetMeta: (/** @type {string} */ n, /** @type {any[][]} */ m, /** @type {number} */ rows, /** @type {number} */ cols) => metaUpdates.push([n, m, rows, cols]),
    spreadsheet: { getSheetByName: (/** @type {string} */ n) => ({ _getRawMatrix: () => [['edited', n]] }) },
  };
  const cache = createWorkspaceCache({
    hydrate: async () => {
      calls.hydrate++;
      if (over.hydrate) return over.hydrate();
      return {
        meta: { tabs: [] },
        tabs: [{ title: 'Sets', values: [['a']] }],
        system: {},
        persistedState: new Map([['Sets', { metaUpdatedAt: 'T1' }]]),
        syncCursor: 'C0',
      };
    },
    listChanged:
      over.listChanged ||
      (async (_i, _u, since) => {
        calls.listChanged++;
        calls.since.push(since);
        return { docs: [], readTime: '2026-12-31T10:00:00.000Z' };
      }),
    loadTableFromMetaDoc: async (_i, _u, doc, previous) => {
      calls.loadMeta.push(doc.id);
      calls.previous.push(previous);
      return { tableId: doc.id, title: doc.data.tableName, values: [['new']], persisted: { metaUpdatedAt: doc.data.updatedAt } };
    },
    loadTableFresh:
      over.loadTableFresh ||
      (async (_i, _u, title) => {
        calls.freshMeta.push(title);
        calls.loadMeta.push(title);
        return { values: [['new']], persistedState: new Map([[title, { metaUpdatedAt: 'T1' }]]) };
      }),
    saveTables:
      over.saveTables ||
      (async (_i, _u, tables) => {
        calls.saved.push(tables.map((/** @type {any} */ t) => t.title));
      }),
    createRuntime: () => runtime,
    isSystemTable: (title) => title.startsWith('_sys_'),
    systemPropsTable: '_sys_props',
    notInitialized: () => new Error('not initialized'),
    now: () => t,
    log: { warn: () => {} },
  });
  return { cache, calls, replaced, metaUpdates, advance: (/** @type {number} */ ms) => (t += ms) };
}

function lazySetup(over = {}) {
  return setup({
    ...over,
    hydrate: () => ({
      meta: { tabs: [{ title: 'AppLog', rowCount: 1000, colCount: 26 }] },
      tabs: [
        {
          title: 'AppLog',
          tableId: 'AppLog',
          values: [['Id']],
          storedRowCount: 51,
          rowCount: 1000,
          colCount: 26,
          lazy: true,
          metaDoc: { id: 'AppLog', data: { tableName: 'AppLog', headers: ['Id'], rowCount: 50, updatedAt: 'T1' } },
        },
      ],
      system: {},
      persistedState: new Map(),
      syncCursor: 'C0',
    }),
  });
}

test('within the check interval the cache answers without any Firestore call', async () => {
  const s = setup();
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS - 1);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 1);
  assert.equal(s.calls.listChanged, 0);
});

test('after the interval one change check, no reload when nothing changed, and never a periodic full hydrate', async () => {
  const s = setup();
  await s.cache.get('u', 'tok', 'e');
  for (let i = 0; i < 20; i++) {
    s.advance(CHECK_INTERVAL_MS);
    await s.cache.get('u', 'tok', 'e');
  }
  assert.equal(s.calls.hydrate, 1, 'no full hydrate over 5 minutes');
  assert.equal(s.calls.listChanged, 20);
  assert.equal(s.cache.peek('u')?.syncCursor, '2026-12-31T10:00:00.000Z');
  assert.equal(s.calls.since[1], new Date(Date.parse('2026-12-31T10:00:00.000Z') - CURSOR_OVERLAP_MS).toISOString(), 'query overlaps the cursor');
});

test('own writes are skipped, a foreign change reloads only that table', async () => {
  const docs = [
    { id: 'Sets', data: { tableName: 'Sets', updatedAt: 'T1' } }, // our own write (same updatedAt as known)
    { id: 'Sessions', data: { tableName: 'Sessions', updatedAt: 'T5' } },
    { id: '_sys_client_state', data: { tableName: '_sys_client_state', updatedAt: 'T6' } },
  ];
  const s = setup({ listChanged: async () => ({ docs, readTime: 'C2' }) });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.deepEqual(s.calls.loadMeta, ['Sessions']);
  assert.deepEqual(s.replaced, [['Sessions', [['new']]]]);
  assert.equal(s.cache.peek('u')?.persistedState.get('Sessions').metaUpdatedAt, 'T5');
  assert.equal(s.calls.hydrate, 1);
});

test('a changed table receives its previous diff state for an incremental chunk reload', async () => {
  const s = setup({
    listChanged: async () => ({ docs: [{ id: 'Sets', data: { tableName: 'Sets', updatedAt: 'T2' } }], readTime: 'C2' }),
  });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.previous.length, 1);
  assert.equal(s.calls.previous[0].metaUpdatedAt, 'T1');
});

test('a changed Script Properties table forces a full hydrate', async () => {
  const s = setup({
    listChanged: async () => ({ docs: [{ id: '_sys_props', data: { tableName: '_sys_props', updatedAt: 'T7' } }], readTime: 'C3' }),
  });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 2);
});

test('without the index (400/412) the cache falls back to the old 120 s full hydrate', async () => {
  const s = setup({
    listChanged: async () => {
      throw Object.assign(new Error('FAILED_PRECONDITION'), { status: 400 });
    },
  });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 1);
  s.advance(FULL_REFRESH_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 2);
});

test('an expired token (401) in the check surfaces instead of serving the cache', async () => {
  const s = setup({
    listChanged: async () => {
      throw Object.assign(new Error('expired'), { status: 401 });
    },
  });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await assert.rejects(s.cache.get('u', 'tok', 'e'), /expired/);
});

test('a failed flush is saved again from memory before the next request, not reloaded', async () => {
  const s = setup();
  await s.cache.get('u', 'tok', 'e');
  s.cache.markUnsaved('u', ['Sets']);
  await s.cache.get('u', 'tok', 'e');
  await s.cache.get('u', 'tok', 'e');
  assert.deepEqual(s.calls.saved, [['Sets']], 'saved once, then clean');
  assert.equal(s.calls.hydrate, 1);
  assert.deepEqual(s.replaced, [], 'in-memory edits are not overwritten by a reload');
});

test('a save that keeps failing fails the requests, then rebuilds the cache after the retry limit', async () => {
  const s = setup({
    saveTables: async () => {
      throw new Error('down');
    },
  });
  await s.cache.get('u', 'tok', 'e');
  s.cache.markUnsaved('u', ['Sets']);
  for (let i = 1; i < MAX_SAVE_RETRIES; i++) await assert.rejects(s.cache.get('u', 'tok', 'e'), /down/);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 2);
});

test('more changed tables than one query returns -> full hydrate instead of skipping the rest', async () => {
  const docs = Array.from({ length: 200 }, (_, i) => ({ id: `T${i}`, data: { tableName: `T${i}`, updatedAt: 'X' } }));
  const s = setup({ listChanged: async () => ({ docs, readTime: 'C9' }) });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 2);
  assert.deepEqual(s.calls.loadMeta, []);
});

test('a safety full hydrate catches what the change check cannot see', async () => {
  const s = setup();
  await s.cache.get('u', 'tok', 'e');
  s.advance(SAFETY_HYDRATE_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.equal(s.calls.hydrate, 2);
});

test('a failing change check is retried after the interval, not on every request', async () => {
  let n = 0;
  const s = setup({
    listChanged: async () => {
      n++;
      throw Object.assign(new Error('unavailable'), { status: 503 });
    },
  });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  await s.cache.get('u', 'tok', 'e');
  await s.cache.get('u', 'tok', 'e');
  assert.equal(n, 1);
});

test('lazy tables load only on demand and only once', async () => {
  const s = lazySetup();
  await s.cache.get('u', 'tok', 'e');
  assert.deepEqual(s.calls.loadMeta, []);
  await s.cache.ensureTables('u', 'tok', []);
  assert.deepEqual(s.calls.loadMeta, []);
  await s.cache.ensureTables('u', 'tok', ['AppLog']);
  await s.cache.ensureTables('u', 'tok', null);
  assert.deepEqual(s.calls.loadMeta, ['AppLog']);
  assert.deepEqual(s.replaced, [['AppLog', [['new']]]]);
  assert.equal(s.cache.peek('u').persistedState.get('AppLog').metaUpdatedAt, 'T1');
  assert.equal(s.cache.peek('u').lazyTables.get('AppLog').loaded, true);
});

test('a lazy load fetches current table metadata before reading chunks', async () => {
  let freshCalls = 0;
  const s = lazySetup({
    loadTableFresh: async () => {
      freshCalls++;
      return {
        values: [['Id'], ['stored-after-hydrate']],
        persistedState: new Map([['AppLog', { metaUpdatedAt: 'T2' }]]),
      };
    },
  });
  await s.cache.get('u', 'tok', 'e');
  await s.cache.ensureTables('u', 'tok', ['AppLog']);
  assert.equal(freshCalls, 1);
  assert.deepEqual(s.replaced, [['AppLog', [['Id'], ['stored-after-hydrate']]]]);
  assert.equal(s.cache.peek('u').persistedState.get('AppLog').metaUpdatedAt, 'T2');
});

test('a missing lazy table remains unloaded instead of being replaced by its header', async () => {
  const s = lazySetup({
    loadTableFresh: async () => ({ values: [], persistedState: new Map() }),
  });
  const entry = await s.cache.get('u', 'tok', 'e');
  await assert.rejects(s.cache.ensureTables('u', 'tok', ['AppLog']), /no longer exists/);
  assert.deepEqual(s.replaced, []);
  assert.equal(entry.lazyTables.get('AppLog').loaded, false);
  assert.equal(entry.lazyTables.get('AppLog').doc.id, 'AppLog');
});

test('a cleared lazy table uses the current empty matrix rather than stale headers', async () => {
  const s = lazySetup({
    loadTableFresh: async () => ({ values: [], persistedState: new Map([['AppLog', { metaUpdatedAt: 'T2' }]]) }),
  });
  await s.cache.get('u', 'tok', 'e');
  await s.cache.ensureTables('u', 'tok', ['AppLog']);
  assert.deepEqual(s.replaced, [['AppLog', []]]);
});

test('a foreign change updates an unloaded lazy table meta without reading its chunks', async () => {
  const s = lazySetup({
    loadTableFresh: async () => ({ values: [['new']], persistedState: new Map([['AppLog', { metaUpdatedAt: 'T2' }]]) }),
    listChanged: async () => ({
      docs: [{ id: 'AppLog', data: { tableName: 'AppLog', headers: ['Id', 'Value'], rowCount: 75, updatedAt: 'T2' } }],
      readTime: 'C2',
    }),
  });
  await s.cache.get('u', 'tok', 'e');
  s.advance(CHECK_INTERVAL_MS);
  await s.cache.get('u', 'tok', 'e');
  assert.deepEqual(s.calls.loadMeta, []);
  assert.deepEqual(s.metaUpdates, [['AppLog', [['Id', 'Value']], 76, 26]]);
  await s.cache.ensureTables('u', 'tok', ['AppLog']);
  assert.deepEqual(s.replaced, [['AppLog', [['new']]]]);
  assert.equal(s.cache.peek('u').persistedState.get('AppLog').metaUpdatedAt, 'T2');
});

test('touch leaves the change cursor tied to completed change queries', async () => {
  const s = setup();
  await s.cache.get('u', 'tok', 'e');
  const entry = /** @type {any} */ (s.cache.peek('u'));
  entry.syncCursor = '2026-01-01T00:00:00.000Z';
  entry.persistedState.get('Sets').metaUpdatedAt = '2026-01-02T00:00:00.000Z';
  s.cache.touch('u');
  assert.equal(entry.syncCursor, '2026-01-01T00:00:00.000Z');
});

test('a forced reload saves pending unsaved tables first instead of dropping them', async () => {
  const s = setup();
  await s.cache.get('u', 'tok', 'e');
  s.cache.markUnsaved('u', ['Sets']);
  await s.cache.get('u', 'tok', 'e', { force: true });
  assert.deepEqual(s.calls.saved, [['Sets']]);
  assert.equal(s.calls.hydrate, 2);
});
