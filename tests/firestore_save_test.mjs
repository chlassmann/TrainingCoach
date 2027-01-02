// saveTablesToFirestore must keep the change check reliable and the writes cheap:
// - a row edit that leaves rowCount/headers unchanged still bumps the table's meta `updatedAt` (touch), committed AFTER the chunks;
// - the diff state only advances after every commit succeeded (a failed write is rewritten next time, never assumed done);
// - large batches fall back to rule-safe batches of 8 when old rules refuse them (403).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  chunkHash,
  headDeletedRows,
  layoutFromPrevious,
  matrixToTablePayload,
  saveTablesToFirestore,
  resetFsUsageStats,
} from '../firestore_store.mjs';

/** @param {(body: any, n: number) => { status?: number, body?: any } | void} handler */
function mockFetch(handler) {
  /** @type {any[]} */
  const commits = [];
  const real = globalThis.fetch;
  /** @type {any} */ (globalThis).fetch = async (/** @type {string} */ url, /** @type {any} */ init) => {
    assert.match(url, /documents:commit$/);
    const body = JSON.parse(init.body);
    commits.push(body.writes);
    const r = handler(body, commits.length) || {};
    const status = r.status || 200;
    const payload =
      r.body ??
      {
        writeResults: body.writes.map(() => ({
          updateTime: `U${commits.length}`,
          transformResults: [{ timestampValue: `TS${commits.length}` }, { timestampValue: `TS${commits.length}` }],
        })),
      };
    return { ok: status < 300, status, text: async () => JSON.stringify(payload) };
  };
  return { commits, restore: () => (globalThis.fetch = real) };
}

const HEADER = ['Id', 'Value'];
/** @param {number} n @param {string} [v] */
const table = (n, v = 'x') => [HEADER, ...Array.from({ length: n }, (_, i) => [`r${i}`, v])];

/** @param {any} w */
const kind = (w) => (w.delete ? 'delete' : w.update.name.includes('/chunks/') ? 'chunk' : 'meta');

test('a row edit without rowCount change touches the meta doc after the chunk write and records its updatedAt', async () => {
  resetFsUsageStats();
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3) }], state);
  m.restore();
  const firstUpdatedAt = state.get('Sets').metaUpdatedAt;
  assert.ok(firstUpdatedAt);

  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3, 'y') }], state);
  m.restore();
  const flat = m.commits.flat();
  assert.deepEqual(flat.map(kind), ['chunk', 'meta'], 'chunk first, then the touch');
  assert.deepEqual(flat[1].updateMask.fieldPaths, ['tableName'], 'the touch rewrites no data field');
  assert.equal(flat[1].updateTransforms[0].fieldPath, 'updatedAt');
  assert.notEqual(state.get('Sets').metaUpdatedAt, firstUpdatedAt, 'own write recognised by the returned updatedAt');
});

test('a local save preserves the conservative chunk read watermark', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3) }], state);
  m.restore();
  state.get('Sets').chunkReadAt = '2026-01-01T00:00:00.000Z';

  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3, 'y') }], state);
  m.restore();
  assert.equal(state.get('Sets').chunkReadAt, '2026-01-01T00:00:00.000Z');
  assert.notEqual(state.get('Sets').metaUpdatedAt, state.get('Sets').chunkReadAt);
});

test('nothing changed -> no write at all', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3) }], state);
  m.restore();
  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3) }], state);
  m.restore();
  assert.equal(m.commits.length, 0);
});

test('raw chunk copies are retained only for multi-chunk incremental reloads', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3) }], state);
  m.restore();
  assert.equal(state.get('Sets').chunks.size, 0);
  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: table(301) }], state);
  m.restore();
  assert.equal(state.get('AppLog').chunks.size, 3);
});

test('a legacy diff state gets chunkIndexes with one meta-only migration write', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: table(3) }], state);
  m.restore();
  assert.deepEqual(state.get('AppLog').chunkIndexes, [0]);
  assert.equal(state.get('AppLog').chunks.size, 0);
  delete state.get('AppLog').metaLayoutStored;

  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: table(3) }], state);
  m.restore();
  const flat = m.commits.flat();
  assert.deepEqual(flat.map(kind), ['meta']);
  assert.ok(flat[0].updateMask.fieldPaths.includes('chunkIndexes'));
  assert.deepEqual(flat[0].update.fields.chunkIndexes.arrayValue.values, [{ integerValue: '0' }]);
  assert.equal(state.get('AppLog').metaLayoutStored, true);
});

test('a failed commit leaves the diff state unchanged, so the next save writes the chunk again', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3) }], state);
  m.restore();
  const before = state.get('Sets');

  m = mockFetch(() => ({ status: 500, body: { error: { message: 'boom' } } }));
  await assert.rejects(saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3, 'z') }], state));
  m.restore();
  assert.equal(state.get('Sets'), before);

  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'Sets', values: table(3, 'z') }], state);
  m.restore();
  assert.deepEqual(m.commits.flat().map(kind), ['chunk', 'meta']);
});

test('creates go in rule-safe batches of 8, updates in large batches with a 403 fallback to 8', async () => {
  // 20 tables at once: 20 meta creates + 20 chunk creates -> batches of 8
  const tabs = Array.from({ length: 20 }, (_, i) => ({ title: `T${i}`, values: table(2) }));
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', tabs, state);
  m.restore();
  const creates = m.commits.filter((b) => b.some((w) => w.updateTransforms?.some((/** @type {any} */ t) => t.fieldPath === 'createdAt')));
  assert.ok(creates.length && creates.every((b) => b.length <= 8), 'create batches stay rule-safe');
  const touches = m.commits.flat().filter((w) => kind(w) === 'meta' && w.updateMask?.fieldPaths?.[0] === 'tableName' && w.updateMask.fieldPaths.length === 1);
  assert.equal(touches.length, 20, 'every new table is touched after its chunks');

  // 20 chunk updates + 20 touches: one large batch each, refused once (old rules) -> split into 8s
  const edited = tabs.map((t) => ({ title: t.title, values: table(2, 'y') }));
  m = mockFetch((body, n) => (n === 1 && body.writes.length > 8 ? { status: 403, body: { error: { message: 'denied' } } } : undefined));
  await saveTablesToFirestore('tok', 'u1', edited, state);
  m.restore();
  assert.equal(m.commits[0].length, 20, 'first try: one large batch');
  assert.ok(m.commits.slice(1).every((b) => b.length <= 8), 'after the 403 only rule-safe batches');
  assert.equal(m.commits.slice(1).flat().length, 40, 'every write sent exactly once after the refused batch');
});

// Log retention deletes the oldest rows at the top (AppLog, OpsDedup). Before, every row shifted into another chunk (and each row
// stored its absolute row number), so every chunk of the table was rewritten on every retention run.
test('deleting rows at the top rewrites only the first chunk, later chunks keep index and content', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: table(450) }], state); // 3 full chunks
  m.restore();

  const after = [HEADER, ...table(450).slice(1 + 10)]; // retention removed the 10 oldest rows
  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: after, headDeleted: 10 }], state);
  m.restore();
  const chunkWrites = m.commits.flat().filter((w) => kind(w) === 'chunk');
  assert.equal(chunkWrites.length, 1, 'one chunk write instead of three');
  assert.match(chunkWrites[0].update.name, /chunks\/c_0000$/);
  assert.deepEqual([...state.get('AppLog').chunkSizes.entries()], [[0, 140], [1, 150], [2, 150]]);

  // a whole chunk expired: it is deleted, nothing else is written but the meta
  const after2 = [HEADER, ...after.slice(1 + 140)];
  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: after2, headDeleted: 140 }], state);
  m.restore();
  assert.deepEqual(m.commits.flat().map(kind), ['delete', 'meta']);

  // appending afterwards fills the last chunk, earlier chunks stay untouched
  const appended = [...after2, ['new1', 'x']];
  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: appended }], state);
  m.restore();
  const names = m.commits.flat().filter((w) => kind(w) === 'chunk').map((w) => w.update.name.slice(-6));
  assert.deepEqual(names, ['c_0003'], 'only the new chunk after the old last one');
});

test('the content hash ignores the legacy row number, so old chunks are not rewritten once', () => {
  assert.equal(chunkHash([{ r: 7, c: { 0: 'a' } }]), chunkHash([{ c: { 0: 'a' } }]));
  assert.notEqual(chunkHash([{ c: { 0: 'a' } }]), chunkHash([{ c: { 0: 'b' } }]));
});

test('head-deletion hint: only deletes starting at row 2 count, anything else keeps the plain layout', () => {
  const del = (/** @type {number} */ startRow, /** @type {number} */ howMany) => ({ op: 'deleteRows', tab: 'AppLog', startRow, howMany });
  assert.equal(headDeletedRows([del(2, 5), del(2, 3), { op: 'setValues', tab: 'AppLog' }], 'AppLog'), 8);
  assert.equal(headDeletedRows([del(2, 5), del(9, 1)], 'AppLog'), 0);
  assert.equal(headDeletedRows([del(2, 5), { op: 'clearSheet', tab: 'AppLog' }], 'AppLog'), 0);
  assert.equal(headDeletedRows([del(2, 5)], 'Sets'), 0);
});

test('far-advanced chunk indices are renumbered from 0 (rules allow chunkIndex <= 1000)', () => {
  assert.equal(layoutFromPrevious({ chunkSizes: new Map([[501, 10], [502, 150]]) }), null);
  assert.deepEqual(layoutFromPrevious({ chunkSizes: new Map([[3, 10], [4, 150], [5, 20]]) }), { start: 3, sizes: [10, 150] });
  assert.deepEqual(layoutFromPrevious({ chunkSizes: new Map([[0, 150], [1, 150]]) }, 160), { start: 1, sizes: [] });
});

test('renumbering a hydrated chunk layout updates chunkIndexes even when the meta hash is unchanged', async () => {
  const values = table(3);
  const payload = matrixToTablePayload('AppLog', values, null);
  const rows = payload.chunks[0].rows;
  const state = new Map([['AppLog', {
    exists: true,
    tableName: 'AppLog',
    metaHash: payload.metaHash,
    metaLayoutStored: true,
    metaUpdatedAt: '2026-01-02T00:00:00.000Z',
    chunkReadAt: '2026-01-01T00:00:00.000Z',
    chunkHashes: new Map([[501, chunkHash(rows)]]),
    existingChunks: new Set([501]),
    chunkSizes: new Map([[501, rows.length]]),
    chunkIndexes: [501],
    chunks: new Map([[501, { chunkIndex: 501, rows }]]),
  }]]);
  const m = mockFetch(() => {});
  try {
    await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values }], state);
    const metaWrite = m.commits.flat().find((w) => kind(w) === 'meta');
    assert.ok(metaWrite.updateMask.fieldPaths.includes('chunkIndexes'));
    assert.deepEqual(metaWrite.update.fields.chunkIndexes.arrayValue.values, [{ integerValue: '0' }]);
    assert.deepEqual(/** @type {any} */ (state.get('AppLog')).chunkIndexes, [0]);
  } finally {
    m.restore();
  }
});

test('a layout that would push chunkIndex past 1000 is renumbered from 0 instead of failing in the rules', () => {
  const layout = { start: 480, sizes: Array.from({ length: 600 }, () => 150) };
  const rows = [HEADER, ...Array.from({ length: 600 * 150 + 1 }, (_, i) => [`r${i}`, 'x'])];
  const p = matrixToTablePayload('AppLog', rows, layout);
  assert.equal(p.chunks[0].chunkIndex, 0);
  assert.ok(p.chunks.every((c) => c.chunkIndex <= 1000));
});

test('empty stored chunks do not shift the layout', () => {
  assert.deepEqual(layoutFromPrevious({ chunkSizes: new Map([[0, 0], [1, 150], [2, 20]]) }), { start: 1, sizes: [150] });
});

test('a retry after a meta failure does not write to a chunk whose delete already committed', async () => {
  const state = new Map();
  const existing = new Set();
  let failNextMeta = false;
  const m = mockFetch((body) => {
    for (const w of body.writes) {
      const name = w.update?.name || w.delete || '';
      if (!name.includes('/chunks/')) continue;
      const creates = w.updateTransforms?.some((t) => t.fieldPath === 'createdAt');
      if (!creates && !existing.has(name)) return { status: 403, body: { error: { message: 'Missing or insufficient permissions' } } };
      if (w.delete) existing.delete(name);
      else existing.add(name);
    }
    if (failNextMeta && body.writes.some((w) => w.update && !w.update.name.includes('/chunks/'))) {
      failNextMeta = false;
      return { status: 500, body: { error: { message: 'meta unavailable' } } };
    }
    return {};
  });
  try {
    await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: table(450) }], state);
    const after = [HEADER, ...table(450).slice(1 + 150)];
    failNextMeta = true;
    await assert.rejects(saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: after, headDeleted: 150 }], state));
    await saveTablesToFirestore('tok', 'u1', [{ title: 'AppLog', values: after }], state);
    assert.deepEqual(state.get('AppLog').chunkIndexes, [1, 2]);
  } finally {
    m.restore();
  }
});

test('a chunk permission error names the operation and target without exposing the user path', async () => {
  const state = new Map();
  let m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'WeekPlan', values: table(3) }], state);
  m.restore();
  m = mockFetch(() => ({ status: 403, body: { error: { message: 'Missing or insufficient permissions' } } }));
  try {
    await assert.rejects(
      saveTablesToFirestore('tok', 'u1', [{ title: 'WeekPlan', values: table(3, 'y') }], state),
      (err) => {
        assert.match(err.message, /update WeekPlan\/c_0000/);
        assert.doesNotMatch(err.message, /users\/u1/);
        return true;
      }
    );
  } finally {
    m.restore();
  }
});

// A save that failed after some creates were committed must not "create" those docs again on the retry: the update rule refuses a
// new createdAt, so the retry failed forever and the edits were dropped after 3 attempts.
test('a retry after a partly committed save updates the already created docs instead of re-creating them', async () => {
  const state = new Map();
  // stage 1 (meta create) and stage 2 (chunk create) succeed, the touch fails
  let m = mockFetch((body) => (body.writes.some((/** @type {any} */ w) => w.updateMask?.fieldPaths?.[0] === 'tableName') ? { status: 503, body: { error: { message: 'unavailable' } } } : undefined));
  await assert.rejects(saveTablesToFirestore('tok', 'u1', [{ title: 'NewTab', values: table(3) }], state));
  m.restore();
  assert.equal(state.get('NewTab').exists, true, 'the committed meta create is recorded');
  assert.ok(state.get('NewTab').existingChunks.has(0), 'the committed chunk create is recorded');

  m = mockFetch(() => {});
  await saveTablesToFirestore('tok', 'u1', [{ title: 'NewTab', values: table(3) }], state);
  m.restore();
  const flat = m.commits.flat();
  assert.ok(flat.every((w) => !w.updateTransforms?.some((/** @type {any} */ t) => t.fieldPath === 'createdAt')), 'no create is sent again');
  assert.deepEqual(flat.map(kind), ['chunk', 'meta']);
  assert.equal(state.get('NewTab').metaHash.length > 0, true);
});
