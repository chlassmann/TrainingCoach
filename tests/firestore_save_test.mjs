// saveTablesToFirestore must keep the change check reliable and the writes cheap:
// - a row edit that leaves rowCount/headers unchanged still bumps the table's meta `updatedAt` (touch), committed AFTER the chunks;
// - the diff state only advances after every commit succeeded (a failed write is rewritten next time, never assumed done);
// - large batches fall back to rule-safe batches of 8 when old rules refuse them (403).
import test from 'node:test';
import assert from 'node:assert/strict';
import { saveTablesToFirestore, resetFsUsageStats } from '../firestore_store.mjs';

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
  assert.ok(m.commits.every((b) => b.length <= 8), 'create batches stay rule-safe');

  // 20 chunk updates + 20 touches: one large batch each, refused once (old rules) -> split into 8s
  const edited = tabs.map((t) => ({ title: t.title, values: table(2, 'y') }));
  m = mockFetch((body, n) => (n === 1 && body.writes.length > 8 ? { status: 403, body: { error: { message: 'denied' } } } : undefined));
  await saveTablesToFirestore('tok', 'u1', edited, state);
  m.restore();
  assert.equal(m.commits[0].length, 20, 'first try: one large batch');
  assert.ok(m.commits.slice(1).every((b) => b.length <= 8), 'after the 403 only rule-safe batches');
  assert.equal(m.commits.slice(1).flat().length, 40, 'every write sent exactly once after the refused batch');
});
