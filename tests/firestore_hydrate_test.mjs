import test from 'node:test';
import assert from 'node:assert/strict';
import { loadTableFromMetaDoc } from '../firestore_store.mjs';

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

function updatedAtFilter(query) {
  return query.where.compositeFilter.filters.find((f) => f.fieldFilter.field.fieldPath === 'updatedAt');
}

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
