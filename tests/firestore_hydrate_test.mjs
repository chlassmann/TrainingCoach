import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSeedResumeConflict, hydrateFirestoreWorkspace, listWorkspaceTables, loadSingleTableIfChanged, loadTableFromMetaDoc, upsertWorkspaceDoc, workspaceHasUserData } from '../firestore_store.mjs';
import { createWorkspaceCache } from '../workspace_cache.mjs';

function fsValue(value) {
  if (Array.isArray(value)) return { arrayValue: { values: value.map(fsValue) } };
  if (typeof value === 'number') return { integerValue: String(value) };
  if (value && typeof value === 'object') {
    return { mapValue: { fields: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fsValue(v)])) } };
  }
  return { stringValue: String(value) };
}

function doc(id, data) {
  return {
    name: `projects/p/databases/d/documents/users/u1/tables/AppLog/${id}`,
    fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])),
  };
}

function meta(updatedAt, chunkIndexes, rowCount = 4) {
  return {
    id: 'AppLog',
    data: {
      tableName: 'AppLog',
      headers: ['Id', 'Value'],
      rowCount,
      chunkCount: chunkIndexes.length,
      chunkIndexes,
      updatedAt,
    },
  };
}

function tableDoc(title, chunkIndexes) {
  const data = meta('2026-01-01T00:00:00.000Z', chunkIndexes).data;
  data.tableName = title;
  return {
    name: `projects/p/databases/d/documents/users/u1/tables/${title}`,
    fields: Object.fromEntries(Object.entries(data).map(([k, v]) => [k, fsValue(v)])),
  };
}

function chunk(chunkIndex, rows) {
  return doc(`c_${String(chunkIndex).padStart(4, '0')}`, {
    chunkIndex,
    rows: rows.map(([id, value]) => ({ c: { 0: id, 1: value } })),
  });
}

function mockQueries(handler) {
  const real = globalThis.fetch;
  const queries = [];
  globalThis.fetch = async (_url, init) => {
    const query = JSON.parse(init.body).structuredQuery;
    queries.push(query);
    const docs = handler(query, queries.length) || [];
    return { ok: true, status: 200, text: async () => JSON.stringify(docs.map((document) => ({ document }))) };
  };
  return { queries, restore: () => (globalThis.fetch = real) };
}

function mockWorkspace() {
  const real = globalThis.fetch;
  const chunkParents = [];
  const reply = (payload) => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) });
  globalThis.fetch = async (url, init) => {
    if (String(init.method || 'GET').toUpperCase() === 'GET') return reply(doc('workspace', { ownerId: 'u1' }));
    const query = JSON.parse(init.body).structuredQuery;
    const collection = query.from[0].collectionId;
    if (collection === 'tables') {
      return reply([
        { document: tableDoc('AppLog', [0]), readTime: '2026-01-01T00:00:00.000Z' },
        { document: tableDoc('Sets', [0]), readTime: '2026-01-01T00:00:00.000Z' },
      ]);
    }
    chunkParents.push(url);
    return reply([{ document: chunk(0, [['a', 'stored']]) }]);
  };
  return { chunkParents, restore: () => (globalThis.fetch = real) };
}

function updatedAtFilter(query) {
  return query.where.compositeFilter.filters.find((f) => f.fieldFilter.field.fieldPath === 'updatedAt');
}

test('workspace seed guard distinguishes an empty initialization from existing user data', () => {
  assert.equal(workspaceHasUserData(null), false);
  assert.equal(workspaceHasUserData(null, { tabs: [{ title: 'Sets' }] }), true);
  assert.equal(workspaceHasUserData({ tabCount: 0 }, { tabs: [] }), false);
  assert.equal(workspaceHasUserData({ tabCount: 1 }, { tabs: [] }), true);
  assert.equal(workspaceHasUserData({ tabCount: 0 }, { tabs: [{ title: 'Sets' }] }), true);
});

test('workspace seed guard detects surviving table metadata without a root document', async () => {
  const real = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify([{ document: tableDoc('Sets', [0]), readTime: '2026-01-01T00:00:00.000Z' }]),
    };
  };
  try {
    const tables = await listWorkspaceTables('tok', 'u1');
    assert.equal(tables.length, 1);
    assert.equal(tables[0].id, 'Sets');
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /users\/u1:runQuery$/);
    assert.equal(calls[0].init.method, 'POST');
    const query = JSON.parse(calls[0].init.body).structuredQuery;
    assert.equal(query.limit, 1000);
    assert.deepEqual(query.where.fieldFilter, {
      field: { fieldPath: 'ownerId' },
      op: 'EQUAL',
      value: { stringValue: 'u1' },
    });
  } finally {
    globalThis.fetch = real;
  }
});

test('workspace metadata records and clears the default seed start marker', async () => {
  const real = globalThis.fetch;
  const commits = [];
  let rootExists = false;
  globalThis.fetch = async (url, init) => {
    if (String(init.method || 'GET').toUpperCase() === 'GET') {
      if (!rootExists) return { ok: false, status: 404, text: async () => JSON.stringify({ error: { message: 'missing' } }) };
      return { ok: true, status: 200, text: async () => JSON.stringify(doc('workspace', { ownerId: 'u1', tabCount: 0 })) };
    }
    commits.push(JSON.parse(init.body));
    rootExists = true;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ writeResults: [{ updateTime: '2027-01-01T00:00:00.000Z', transformResults: [{ timestampValue: '2027-01-01T00:00:00.000Z' }] }] }),
    };
  };
  try {
    const user = { uid: 'u1', email: 'owner@example.com', name: 'Owner' };
    await upsertWorkspaceDoc('tok', user, { tabCount: 0, schemaVersion: 1, defaultSeedStartedAt: '2027-01-01T00:00:00.000Z' });
    await upsertWorkspaceDoc('tok', user, { sourceSheetId: '', sourceSheetTitle: '', tabCount: 2, schemaVersion: 1, defaultSeedStartedAt: '' });
    assert.equal(commits.length, 2);
    assert.equal(commits[0].writes[0].update.fields.defaultSeedStartedAt.stringValue, '2027-01-01T00:00:00.000Z');
    assert.equal(commits[1].writes[0].update.fields.defaultSeedStartedAt.stringValue, '');
    assert.equal(commits[1].writes[0].update.fields.tabCount.integerValue, '2');
    assert.ok(commits[1].writes[0].updateMask.fieldPaths.includes('defaultSeedStartedAt'));
  } finally {
    globalThis.fetch = real;
  }
});

test('default seed resume accepts only untouched partial default tables', () => {
  const seedTabs = [
    { title: 'Sets', values: [['Id', 'Value'], ['a', '1'], ['b', '2']] },
    { title: 'Config', values: [['Key', 'Value'], ['seeded_at', '2027-01-01T00:00:00.000Z']] },
  ];
  const tableDocs = [
    { id: 'Sets', data: { tableName: 'Sets', rowCount: 2 } },
    { id: 'Config', data: { tableName: 'Config', rowCount: 1 } },
  ];
  const snapshot = {
    tabs: [
      { tableId: 'Sets', title: 'Sets', values: [['Id', 'Value'], ['a', '1']] },
      { tableId: 'Config', title: 'Config', values: [['Key', 'Value'], ['seeded_at', '2027-01-01T00:00:00.000Z']] },
    ],
    system: {},
  };
  assert.equal(defaultSeedResumeConflict(seedTabs, tableDocs, snapshot), false);
  const edited = structuredClone(snapshot);
  edited.tabs[0].values[1][1] = 'changed';
  assert.equal(defaultSeedResumeConflict(seedTabs, tableDocs, edited), true);
  assert.equal(defaultSeedResumeConflict(seedTabs, [...tableDocs, { id: 'Other', data: { tableName: 'Other', rowCount: 0 } }], snapshot), true);
  const wrongRowCount = structuredClone(tableDocs);
  wrongRowCount[0].data.rowCount = 1;
  assert.equal(defaultSeedResumeConflict(seedTabs, wrongRowCount, snapshot), true);
  const renamed = structuredClone(tableDocs);
  renamed[0].data.tableName = 'Renamed';
  assert.equal(defaultSeedResumeConflict(seedTabs, renamed, snapshot), true);
});

test('workspace hydrate reads lazy table meta without reading its chunks', async () => {
  const m = mockWorkspace();
  try {
    const snapshot = await hydrateFirestoreWorkspace('tok', 'u1');
    assert.equal(m.chunkParents.length, 1);
    assert.match(m.chunkParents[0], /tables\/Sets:runQuery$/);
    const appLog = snapshot.tabs.find((tab) => tab.title === 'AppLog');
    const sets = snapshot.tabs.find((tab) => tab.title === 'Sets');
    assert.equal(appLog.lazy, true);
    assert.deepEqual(appLog.values, [['Id', 'Value']]);
    assert.equal(appLog.storedRowCount, 5);
    assert.equal(snapshot.persistedState.has('AppLog'), false);
    assert.equal(sets.lazy, undefined);
    assert.deepEqual(sets.values, [['Id', 'Value'], ['a', 'stored']]);
    assert.equal(snapshot.persistedState.has('Sets'), true);
  } finally {
    m.restore();
  }
});

test('workspace hydrate can disable lazy tables for bulk operations', async () => {
  const m = mockWorkspace();
  try {
    const snapshot = await hydrateFirestoreWorkspace('tok', 'u1', { lazyTables: [] });
    assert.equal(m.chunkParents.length, 2);
    assert.equal(snapshot.tabs.every((tab) => !tab.lazy), true);
    assert.equal(snapshot.persistedState.has('AppLog'), true);
    assert.equal(snapshot.persistedState.has('Sets'), true);
  } finally {
    m.restore();
  }
});

test('lazy hydration refreshes a renamed table by its retained document ID', async () => {
  const real = globalThis.fetch;
  const requests = [];
  const renamed = tableDoc('AppLog', [0]);
  renamed.name = renamed.name.replace('/AppLog', '/OldLog');
  globalThis.fetch = async (url, init) => {
    requests.push({ url: String(url), method: init.method, body: init.body });
    const payload = init.method === 'GET' ? renamed : [{ document: chunk(0, [['a', 'fresh']]) }];
    return { ok: true, status: 200, text: async () => JSON.stringify(payload) };
  };
  try {
    const replaced = [];
    const cache = createWorkspaceCache({
      hydrate: async () => ({
        meta: { tabs: [] },
        tabs: [{ title: 'AppLog', lazy: true, values: [['Id']], metaDoc: { id: 'OldLog', data: {} } }],
        persistedState: new Map(),
      }),
      listChanged: async () => ({ docs: [], readTime: '' }),
      loadTableFromMetaDoc,
      loadTableFresh: loadSingleTableIfChanged,
      saveTables: async () => {},
      createRuntime: () => ({ replaceSheetData: (title, values) => replaced.push([title, values]) }),
      isSystemTable: () => false,
      systemPropsTable: '_sys_props',
      notInitialized: () => new Error('not initialized'),
    });
    const entry = await cache.get('u1', 'tok', 'owner');
    await cache.ensureTables('u1', 'tok', ['AppLog']);
    assert.match(requests[0].url, /tables\/OldLog$/);
    assert.match(requests[1].url, /tables\/OldLog:runQuery$/);
    const filters = JSON.parse(requests[1].body).structuredQuery.where.compositeFilter.filters;
    assert.equal(filters.find((f) => f.fieldFilter.field.fieldPath === 'tableId').fieldFilter.value.stringValue, 'OldLog');
    assert.deepEqual(replaced, [['AppLog', [['Id', 'Value'], ['a', 'fresh']]]]);
    assert.equal(entry.persistedState.get('OldLog').metaUpdatedAt, '2026-01-01T00:00:00.000Z');
    assert.equal(entry.persistedState.has('AppLog'), false);
  } finally {
    globalThis.fetch = real;
  }
});

async function initialState() {
  const m = mockQueries(() => [chunk(0, [['a', 'old-a'], ['b', 'old-b']]), chunk(1, [['c', 'old-c'], ['d', 'old-d']])]);
  try {
    return await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-01T00:00:00.000Z', [0, 1]));
  } finally {
    m.restore();
  }
}

test('a changed table reloads only chunks newer than the previous meta timestamp', async () => {
  const first = await initialState();
  const m = mockQueries(() => [chunk(1, [['c', 'new-c'], ['d', 'new-d']])]);
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-02T00:00:00.000Z', [0, 1]), first.persisted);
    assert.equal(m.queries.length, 1);
    assert.deepEqual(updatedAtFilter(m.queries[0]).fieldFilter.value, { timestampValue: '2026-01-01T00:00:00.000Z' });
    assert.deepEqual(second.values, [
      ['Id', 'Value'],
      ['a', 'old-a'],
      ['b', 'old-b'],
      ['c', 'new-c'],
      ['d', 'new-d'],
    ]);
    assert.equal(second.persisted.chunks.size, 2);
    assert.equal(second.persisted.metaUpdatedAt, '2026-01-02T00:00:00.000Z');
  } finally {
    m.restore();
  }
});

test('a newer local meta timestamp does not hide chunk writes behind the last chunk read watermark', async () => {
  const first = await initialState();
  assert.equal(first.persisted.chunkReadAt, '2026-01-01T00:00:00.000Z');
  const locallySaved = { ...first.persisted, metaUpdatedAt: '2026-01-03T00:00:00.000Z' };
  const m = mockQueries(() => [chunk(1, [['c', 'new-c'], ['d', 'new-d']])]);
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-04T00:00:00.000Z', [0, 1]), locallySaved);
    assert.deepEqual(updatedAtFilter(m.queries[0]).fieldFilter.value, { timestampValue: '2026-01-01T00:00:00.000Z' });
    assert.deepEqual(second.values.slice(1).map((r) => r[1]), ['old-a', 'old-b', 'new-c', 'new-d']);
    assert.equal(second.persisted.chunkReadAt, '2026-01-04T00:00:00.000Z');
  } finally {
    m.restore();
  }
});

test('a single-chunk table keeps no raw chunk copy and uses the full one-chunk read on change', async () => {
  const initialFetch = mockQueries(() => [chunk(0, [['a', 'old']])]);
  let first;
  try {
    first = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-01T00:00:00.000Z', [0], 1));
  } finally {
    initialFetch.restore();
  }
  assert.equal(first.persisted.chunks.size, 0);
  const m = mockQueries(() => [chunk(0, [['a', 'new']])]);
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-02T00:00:00.000Z', [0], 1), first.persisted);
    assert.equal(m.queries.length, 1);
    assert.equal(updatedAtFilter(m.queries[0]), undefined);
    assert.deepEqual(second.values, [['Id', 'Value'], ['a', 'new']]);
  } finally {
    m.restore();
  }
});

test('delete plus create with the same chunk count drops the deleted chunk without reading unchanged chunks', async () => {
  const first = await initialState();
  const m = mockQueries(() => [chunk(2, [['e', 'new-e'], ['f', 'new-f']])]);
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-02T00:00:00.000Z', [1, 2]), first.persisted);
    assert.equal(m.queries.length, 1);
    assert.deepEqual(second.values, [
      ['Id', 'Value'],
      ['c', 'old-c'],
      ['d', 'old-d'],
      ['e', 'new-e'],
      ['f', 'new-f'],
    ]);
    assert.deepEqual(second.persisted.chunkIndexes, [1, 2]);
    assert.deepEqual([...second.persisted.chunks.keys()], [1, 2]);
  } finally {
    m.restore();
  }
});

test('a missing declared chunk falls back to a full chunk query', async () => {
  const first = await initialState();
  const m = mockQueries((_query, n) => {
    if (n === 1) return [];
    return [chunk(0, [['a', 'old-a'], ['b', 'old-b']]), chunk(2, [['e', 'new-e'], ['f', 'new-f']])];
  });
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-02T00:00:00.000Z', [0, 2]), first.persisted);
    assert.equal(m.queries.length, 2);
    assert.equal(updatedAtFilter(m.queries[0]).fieldFilter.op, 'GREATER_THAN');
    assert.equal(updatedAtFilter(m.queries[1]), undefined);
    assert.deepEqual(second.persisted.chunkIndexes, [0, 2]);
    assert.deepEqual(second.values.slice(1).map((r) => r[0]), ['a', 'b', 'e', 'f']);
  } finally {
    m.restore();
  }
});

test('a missing changed-chunk index falls back to a full read for that table only', async () => {
  const first = await initialState();
  const real = globalThis.fetch;
  const queries = [];
  globalThis.fetch = async (_url, init) => {
    const query = JSON.parse(init.body).structuredQuery;
    queries.push(query);
    if (queries.length === 1) {
      return { ok: false, status: 400, text: async () => JSON.stringify({ error: { message: 'index missing' } }) };
    }
    const docs = [chunk(0, [['a', 'old-a'], ['b', 'old-b']]), chunk(1, [['c', 'new-c'], ['d', 'new-d']])];
    return { ok: true, status: 200, text: async () => JSON.stringify(docs.map((document) => ({ document }))) };
  };
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', meta('2026-01-02T00:00:00.000Z', [0, 1]), first.persisted);
    assert.equal(queries.length, 2);
    assert.equal(updatedAtFilter(queries[0]).fieldFilter.op, 'GREATER_THAN');
    assert.equal(updatedAtFilter(queries[1]), undefined);
    assert.deepEqual(second.values.slice(1).map((r) => r[1]), ['old-a', 'old-b', 'new-c', 'new-d']);
  } finally {
    globalThis.fetch = real;
  }
});

test('legacy meta without chunkIndexes keeps the full reload fallback', async () => {
  const first = await initialState();
  const legacy = meta('2026-01-02T00:00:00.000Z', [0, 1]);
  delete legacy.data.chunkIndexes;
  const m = mockQueries(() => [chunk(0, [['a', 'old-a'], ['b', 'old-b']]), chunk(1, [['c', 'old-c'], ['d', 'old-d']])]);
  try {
    const second = await loadTableFromMetaDoc('tok', 'u1', legacy, first.persisted);
    assert.equal(m.queries.length, 1);
    assert.equal(updatedAtFilter(m.queries[0]), undefined);
    assert.equal(second.persisted.metaLayoutStored, false);
  } finally {
    m.restore();
  }
});
