// @ts-check
'use strict';
/** MIG-30 client queue tests (persistence, batching, dedup, rejected, backoff, single-flight, CLIENT_STALE, rulesHash, quota). Usage: node tests/client_queue.js */
const assert = require('assert');
const TcQueue = require('../client/queue.js');

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

function fakeStorage() {
  /** @type {Map<string,string>} */
  const m = new Map();
  return { m, failWrites: false,
    getItem(/** @type {string} */ k) { return m.has(k) ? /** @type {string} */ (m.get(k)) : null; },
    setItem(/** @type {string} */ k, /** @type {string} */ v) { if (this.failWrites) throw new Error('QuotaExceededError'); m.set(k, v); },
    removeItem(/** @type {string} */ k) { m.delete(k); } };
}
let seed = 1;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const env = (/** @type {any} */ extra) => Object.assign({ ok: true, data: null, err: null, retryable: false, schemaV: 1, rulesHash: 'h1', serverTs: '2026-11-10T10:00:00Z' }, extra);
/** Server mock: acks everything unless `statusOf` says otherwise. @param {(op:any)=>string} [statusOf] */
function server(statusOf) {
  /** @type {any[][]} */
  const calls = [];
  const seen = new Set();
  const fn = async (/** @type {any[]} */ ops) => {
    calls.push(ops.map((o) => o.opId));
    return env({ data: { results: ops.map((o) => {
      const st = statusOf ? statusOf(o) : (seen.has(o.opId) ? 'duplicate' : 'acked');
      seen.add(o.opId);
      return st === 'rejected' ? { opId: o.opId, status: st, err: { code: 'VALIDATION', msg: 'Ungültig.' } } : { opId: o.opId, status: st };
    }) } });
  };
  return { fn, calls };
}
const mk = (/** @type {any} */ opts) => TcQueue.create(Object.assign({ storage: fakeStorage(), random: rnd, minSchemaV: 1 }, opts));

(async () => {
  await test('uuid v4 format', () => {
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    for (let i = 0; i < 50; i++) assert.match(TcQueue.uuidV4(rnd), re);
    assert.match(mk({ random: undefined }).enqueue('note', {}).opId, /^OP_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/); // enqueue adds the OP_ prefix
  });

  await test('enqueue persists immediately and survives a reload (new instance, same storage)', () => {
    const storage = fakeStorage();
    const q1 = TcQueue.create({ storage, random: rnd });
    const a = q1.enqueue('set_log', { Set_No: 1 });
    q1.enqueue('set_log', { Set_No: 2 });
    assert.ok(storage.getItem('tc.queue.v1'));
    const q2 = TcQueue.create({ storage, random: rnd });
    assert.strictEqual(q2.pending(), 2);
    assert.strictEqual(q2.peek()[0].opId, a.opId);
    assert.deepStrictEqual(Object.keys(a).sort(), ['createdAt', 'opId', 'payload', 'type']);
  });

  await test('45 ops go out in batches 20/20/5, oldest first, and the queue is empty afterwards', async () => {
    const q = mk({});
    const ids = []; for (let i = 0; i < 45; i++) ids.push(q.enqueue('set_log', { n: i }).opId);
    const s = server();
    const r = await q.flush(s.fn);
    assert.deepStrictEqual(s.calls.map((c) => c.length), [20, 20, 5]);
    assert.deepStrictEqual(s.calls.flat(), ids);
    assert.strictEqual(r.status, 'ok'); assert.strictEqual(q.pending(), 0);
  });

  await test('duplicate results remove ops; replay with the same opIds adds nothing new locally and the server says duplicate', async () => {
    const q = mk({}); const s = server();
    const ops = [q.enqueue('set_log', {}), q.enqueue('set_log', {})];
    await q.flush(s.fn);
    assert.strictEqual(q.replay(ops), 2);
    assert.strictEqual(q.replay(ops), 0); // already queued: no double entries
    const seenIds = s.calls.flat();
    await q.flush(s.fn);
    assert.deepStrictEqual(s.calls[1], seenIds);
    assert.strictEqual(q.pending(), 0);
  });

  await test('rejected op moves to the rejected list, queue continues, rejection persists', async () => {
    const storage = fakeStorage();
    const rejectedSeen = [];
    const q = TcQueue.create({ storage, random: rnd, onRejected: (/** @type {any} */ e) => rejectedSeen.push(e) });
    const bad = q.enqueue('set_log', { bad: true }); const good = q.enqueue('set_log', {});
    const s = server((o) => (o.payload.bad ? 'rejected' : 'acked'));
    const r = await q.flush(s.fn);
    assert.strictEqual(r.status, 'ok'); assert.strictEqual(q.pending(), 0);
    assert.strictEqual(q.rejected().length, 1); assert.strictEqual(q.rejected()[0].op.opId, bad.opId);
    assert.strictEqual(rejectedSeen.length, 1); assert.notStrictEqual(good.opId, bad.opId);
    assert.strictEqual(TcQueue.create({ storage }).rejected().length, 1);
  });

  await test('failed and missing results stay queued, order preserved, retry result carries backoff', async () => {
    const q = mk({});
    const a = q.enqueue('set_log', { f: true }); const b = q.enqueue('set_log', {}); const c = q.enqueue('set_log', {});
    const fn = async (/** @type {any[]} */ ops) => env({ data: { results: ops.filter((o) => o.opId !== c.opId).map((o) => ({ opId: o.opId, status: o.payload.f ? 'failed' : 'acked' })) } });
    const r = await q.flush(fn);
    assert.strictEqual(r.status, 'retry');
    assert.deepStrictEqual(q.peek().map((o) => o.opId), [a.opId, c.opId]);
    assert.ok(b);
  });

  await test('whole-call LOCK_BUSY / TIMEOUT / network error keep ops; backoff 2-4-8-16-30-30 s with jitter in [0,20%)', async () => {
    const q = mk({ random: () => 0 });
    q.enqueue('set_log', {});
    const delays = [];
    /** @type {Array<()=>Promise<any>>} */
    const modes = [
      async () => env({ ok: false, err: { code: 'LOCK_BUSY', msg: 'Gerade beschäftigt' }, retryable: true }),
      async () => env({ ok: false, err: { code: 'TIMEOUT', msg: 'x' }, retryable: true }),
      async () => { throw new Error('offline'); },
      async () => env({ ok: false, err: { code: 'LOCK_BUSY', msg: 'x' }, retryable: true }),
      async () => env({ ok: false, err: { code: 'LOCK_BUSY', msg: 'x' }, retryable: true }),
      async () => env({ ok: false, err: { code: 'LOCK_BUSY', msg: 'x' }, retryable: true })
    ];
    for (const m of modes) { const r = await q.flush(m); assert.strictEqual(r.status, 'retry'); delays.push(r.delayMs); assert.strictEqual(q.pending(), 1); }
    assert.deepStrictEqual(delays, [2000, 4000, 8000, 16000, 30000, 30000]);
    const q2 = mk({ random: () => 0.999999 });
    q2.enqueue('x', {}); await q2.flush(async () => { throw new Error('offline'); });
    assert.ok(q2.nextDelayMs() >= 2000 && q2.nextDelayMs() < 2400);
    const ok = await q.flush(server().fn);
    assert.strictEqual(ok.status, 'ok'); assert.strictEqual(q.failures(), 0);
  });

  await test('single-flight: parallel flush calls share one transport call', async () => {
    const q = mk({}); q.enqueue('set_log', {});
    let calls = 0; /** @type {()=>void} */ let release = () => {};
    const gate = new Promise((res) => { release = () => res(undefined); });
    const fn = async (/** @type {any[]} */ ops) => { calls++; await gate; return env({ data: { results: ops.map((o) => ({ opId: o.opId, status: 'acked' })) } }); };
    const p1 = q.flush(fn); const p2 = q.flush(fn);
    assert.strictEqual(p1, p2); assert.ok(q.isFlushing());
    release(); await p1;
    assert.strictEqual(calls, 1); assert.ok(!q.isFlushing());
  });

  await test('ops enqueued during a flush are kept and sent next', async () => {
    const q = mk({}); q.enqueue('a', {});
    let once = true;
    /** @type {string[][]} */
    const sent = [];
    const fn = async (/** @type {any[]} */ ops) => { if (once) { once = false; q.enqueue('late', {}); } sent.push(ops.map((o) => o.type)); return env({ data: { results: ops.map((o) => ({ opId: o.opId, status: 'acked' })) } }); };
    await q.flush(fn);
    assert.deepStrictEqual(sent, [['a'], ['late']]); assert.strictEqual(q.pending(), 0); // late op survived the removal-by-id and went out in the next batch
  });

  await test('CLIENT_STALE with non-empty queue: ops kept, callback fired, no retry loop', async () => {
    let stale = 0;
    const q = mk({ minSchemaV: 3, onClientStale: () => stale++ });
    q.enqueue('set_log', {}); q.enqueue('set_log', {});
    const r = await q.flush(async () => env({ schemaV: 2 }));
    assert.strictEqual(r.status, 'client_stale'); assert.strictEqual(r.err && r.err.code, 'CLIENT_STALE');
    assert.strictEqual(stale, 1); assert.strictEqual(q.pending(), 2);
  });

  await test('rulesHash change triggers callback once; first hash is just remembered', async () => {
    /** @type {any[]} */ const seen = [];
    const q = mk({ rulesHash: 'h1', onRulesHashChanged: (/** @type {string} */ n, /** @type {string} */ o) => seen.push([n, o]) });
    const ack = (/** @type {string} */ h) => async (/** @type {any[]} */ ops) => env({ rulesHash: h, data: { results: ops.map((o) => ({ opId: o.opId, status: 'acked' })) } });
    q.enqueue('a', {}); await q.flush(ack('h1'));
    q.enqueue('a', {}); await q.flush(ack('h2'));
    q.enqueue('a', {}); await q.flush(ack('h2'));
    assert.deepStrictEqual(seen, [['h2', 'h1']]);
    assert.strictEqual(q.rulesHash(), 'h2');
  });

  await test('serverBuildId mismatch fires onBuildMismatch once, ops still processed', async () => {
    /** @type {any[]} */ const seen = [];
    const q = mk({ buildId: 'aaa', onBuildMismatch: (/** @type {string} */ s) => seen.push(s) });
    const fn = async (/** @type {any[]} */ ops) => env({ serverBuildId: 'bbb', data: { results: ops.map((o) => ({ opId: o.opId, status: 'acked' })) } });
    q.enqueue('a', {}); await q.flush(fn); q.enqueue('a', {}); await q.flush(fn);
    assert.deepStrictEqual(seen, ['bbb']); assert.strictEqual(q.pending(), 0);
    const same = mk({ buildId: 'bbb', onBuildMismatch: () => seen.push('x') });
    same.enqueue('a', {}); await same.flush(fn); assert.strictEqual(seen.length, 1);
  });

  await test('storage quota failure: error surfaced, in-memory copy kept, flush still works', async () => {
    const storage = fakeStorage(); storage.failWrites = true;
    const errors = [];
    const q = TcQueue.create({ storage, random: rnd, onStorageError: (/** @type {unknown} */ e) => errors.push(e) });
    q.enqueue('set_log', {}); q.enqueue('set_log', {});
    assert.ok(errors.length >= 2); assert.strictEqual(q.pending(), 2);
    const r = await q.flush(server().fn);
    assert.strictEqual(r.status, 'ok'); assert.strictEqual(q.pending(), 0);
    storage.failWrites = false; q.enqueue('set_log', {});
    assert.strictEqual(TcQueue.create({ storage }).pending(), 1); // recovers on the next successful write
  });

  await test('corrupt stored queue is preserved under .corrupt, not overwritten silently', () => {
    const storage = fakeStorage(); storage.m.set('tc.queue.v1', '{broken');
    let err = 0;
    const q = TcQueue.create({ storage, onStorageError: () => err++ });
    assert.strictEqual(q.pending(), 0); assert.strictEqual(err, 1); assert.strictEqual(storage.getItem('tc.queue.v1.corrupt'), '{broken');
  });

  await test('startAutoFlush batches ordinary kicks and reschedules a retry using delayMs', async () => {
    const q = mk({ random: () => 0 }); q.enqueue('a', {});
    /** @type {Array<{fn:()=>void, ms:number, cleared:boolean}>} */ const timers = [];
    const auto = q.startAutoFlush(async () => { throw new Error('offline'); }, { setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; }, clearTimeout: (h) => { timers[h - 1].cleared = true; } });
    const pending = auto.kick();
    assert.strictEqual(timers.length, 1); assert.strictEqual(timers[0].ms, 500);
    timers[0].fn();
    await pending;
    assert.strictEqual(timers.length, 2); assert.strictEqual(timers[1].ms, 2000);
    auto.stop();
  });

  await test('startAutoFlush combines ordinary ops into one transport call', async () => {
    const q = mk({}); q.enqueue('a', {});
    /** @type {Array<{fn:()=>void, ms:number, cleared:boolean}>} */ const timers = [];
    const s = server();
    const auto = q.startAutoFlush(s.fn, { setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; }, clearTimeout: (h) => { timers[h - 1].cleared = true; } });
    const first = auto.kick(); q.enqueue('b', {}); const second = auto.kick();
    assert.strictEqual(first, second); assert.strictEqual(s.calls.length, 0); assert.strictEqual(timers[0].cleared, true);
    timers[1].fn(); await first;
    assert.deepStrictEqual(s.calls.map((c) => c.length), [2]); assert.strictEqual(q.pending(), 0);
    auto.stop();
  });

  await test('startAutoFlush flushes critical ops and explicit saves immediately', async () => {
    for (const type of ['session_start', 'session_finish', 'session_reopen', 'readiness', 'health_flag_discard']) {
      const q = mk({}); q.enqueue(type, {}); const s = server();
      const auto = q.startAutoFlush(s.fn, { setTimeout: () => { throw new Error('critical op was delayed'); }, clearTimeout: () => {} });
      await auto.kick(); assert.strictEqual(s.calls.length, 1, type); auto.stop();
    }
    const q = mk({}); q.enqueue('set_log', {}); const s = server();
    const auto = q.startAutoFlush(s.fn, { setTimeout: () => { throw new Error('explicit save was delayed'); }, clearTimeout: () => {} });
    await auto.kick(true); assert.strictEqual(s.calls.length, 1); auto.stop();
  });

  await test('startAutoFlush caps a continuously extended batch window at 2 s', () => {
    let now = 0; const q = mk({ clock: () => now }); q.enqueue('a', {});
    /** @type {Array<{fn:()=>void, ms:number, cleared:boolean}>} */ const timers = [];
    const auto = q.startAutoFlush(server().fn, { setTimeout: (fn, ms) => { timers.push({ fn, ms, cleared: false }); return timers.length; }, clearTimeout: (h) => { timers[h - 1].cleared = true; } });
    auto.kick();
    for (const at of [400, 900, 1400, 1900]) { now = at; auto.kick(); }
    assert.strictEqual(timers[timers.length - 1].ms, 100);
    auto.stop();
  });

  await test('stop clears a single-flight follow-up requested before stop', async () => {
    /** @type {any} */ let q;
    let lateScheduled = false;
    const s = server();
    q = mk({ onChange: () => {
      if (q.pending() === 0 && !lateScheduled) {
        lateScheduled = true;
        Promise.resolve().then(() => q.enqueue('late', {}));
      }
    } });
    q.enqueue('a', {});
    const auto = q.startAutoFlush(s.fn, { setTimeout: () => { throw new Error('unexpected timer'); }, clearTimeout: () => {} });
    const first = auto.kick(true);
    const repeated = auto.kick(true);
    auto.stop();
    await Promise.all([first, repeated]);
    assert.strictEqual(s.calls.length, 1);
    assert.strictEqual(q.pending(), 1);
    assert.strictEqual(q.peek()[0].type, 'late');
  });

  await test('envelope ok:false CLIENT_STALE -> client_stale, callback, ops kept, no retry loop', async () => {
    let cb = 0;
    const q = mk({ onClientStale: () => cb++ }); q.enqueue('a', {}); q.enqueue('b', {});
    const r = await q.flush(async () => env({ ok: false, err: { code: 'CLIENT_STALE', msg: 'x' } }));
    assert.strictEqual(r.status, 'client_stale'); assert.strictEqual(cb, 1); assert.strictEqual(q.pending(), 2); assert.strictEqual(q.failures(), 0);
  });

  await test('storage event: reloads queue from storage; persist merges by opId, ordered by createdAt, no resurrection of acked ops', async () => {
    const storage = fakeStorage();
    /** @type {Array<(k:string|null)=>void>} */ const subs = [];
    const mkTab = (/** @type {number} */ t) => TcQueue.create({ storage, random: rnd, clock: () => t, subscribeStorage: (cb) => { subs.push(cb); } });
    const a = mkTab(2000); const b = mkTab(1000);
    const opA = a.enqueue('set_log', { n: 'a' });
    const opB = b.enqueue('set_log', { n: 'b' }); // b's persist must keep a's op (union), ordered by createdAt
    assert.deepStrictEqual(JSON.parse(storage.getItem('tc.queue.v1') || '{}').ops.map((/** @type {any} */ x) => x.opId), [opB.opId, opA.opId]);
    subs[0]('tc.queue.v1'); // tab a hears the change
    assert.deepStrictEqual(a.peek().map((x) => x.opId), [opB.opId, opA.opId]);
    subs[0]('other.key'); // unrelated key ignored
    // tab a flushes everything; its removals must not be resurrected from storage by its own persist
    await a.flush(server().fn);
    assert.strictEqual(a.pending(), 0);
    assert.strictEqual(JSON.parse(storage.getItem('tc.queue.v1') || '{}').ops.length, 0);
    subs[1]('tc.queue.v1'); // tab b hears that the ops are gone
    assert.strictEqual(b.pending(), 0);
  });

  await test('decide: queued proposal_decide resolves with the acked status/rev envelope; a repeat after a lost answer is a duplicate, never a second decision', async () => {
    const q = mk({});
    const fn = async (/** @type {any[]} */ ops) => env({ data: { results: ops.map((o) => ({ opId: o.opId, status: 'acked', stored: { status: 'accepted', rev: 3, changes: 2 } })) } });
    const e = await TcQueue.decide(q, () => q.flush(fn), 'PR_1', 'accept', 2);
    assert.deepStrictEqual(e, { ok: true, data: { status: 'accepted', rev: 3, changes: 2, duplicate: false } });
    assert.strictEqual(q.pending(), 0);
    // answer lost (transport throws after the server applied it): the op stays queued with the SAME opId, the retry gets 'duplicate'
    const q2 = mk({}); const seen = new Set(); let lose = true;
    const fn2 = async (/** @type {any[]} */ ops) => {
      const res = ops.map((o) => { const st = seen.has(o.opId) ? 'duplicate' : 'acked'; seen.add(o.opId); return { opId: o.opId, status: st, stored: { status: 'accepted', rev: 3 } }; });
      if (lose) { lose = false; throw new Error('Zeitüberschreitung'); }
      return env({ data: { results: res } });
    };
    const e1 = await TcQueue.decide(q2, () => q2.flush(fn2), 'PR_1', 'accept', 2);
    assert.strictEqual(e1.queued, true); assert.strictEqual(e1.err.code, 'QUEUED'); assert.strictEqual(q2.pending(), 1);
    const id = q2.peek()[0].opId;
    await q2.flush(fn2);
    assert.strictEqual(q2.pending(), 0); assert.strictEqual(seen.size, 1, 'same opId resent, not a new decision'); assert.ok(seen.has(id));
  });

  await test('decide: queued decision -> a second tap reuses the queued op (no second op); a late rejection after QUEUED is NOT handled, so the banner fires', async () => {
    /** @type {any[]} */ const banners = [];
    const q = mk({ onRejected: (/** @type {any} */ e) => banners.push(e) });
    const down = async () => { throw new Error('offline'); };
    const e1 = await TcQueue.decide(q, () => q.flush(down), 'PR_7', 'accept', 1);
    const e2 = await TcQueue.decide(q, () => q.flush(down), 'PR_7', 'decline', 1);
    assert.strictEqual(e1.err.code, 'QUEUED'); assert.strictEqual(e2.err.code, 'QUEUED');
    assert.strictEqual(q.pending(), 1, 'one op for one proposal'); assert.strictEqual(q.peek()[0].payload.decision, 'accept', 'first decision stands');
    await q.flush(async (/** @type {any[]} */ ops) => env({ data: { results: ops.map((o) => ({ opId: o.opId, status: 'rejected', err: { code: 'STALE_REV', msg: 'Geändert.' } })) } }));
    assert.strictEqual(banners.length, 1); assert.strictEqual(banners[0].handled, false, 'late rejection reaches the banner');
    // a different proposal still gets its own op
    await TcQueue.decide(q, () => q.flush(down), 'PR_8', 'accept', 1); assert.strictEqual(q.pending(), 1);
  });

  await test('decide: a rejected op resolves {ok:false, err.code} and is marked handled (no extra banner) but stays in rejected()', async () => {
    /** @type {any[]} */ const banners = [];
    const q = mk({ onRejected: (/** @type {any} */ e) => banners.push(e) });
    const fn = async (/** @type {any[]} */ ops) => env({ data: { results: ops.map((o) => ({ opId: o.opId, status: 'rejected', err: { code: 'STALE_REV', msg: 'Geändert.' } })) } });
    const e = await TcQueue.decide(q, () => q.flush(fn), 'PR_1', 'decline', 1);
    assert.deepStrictEqual(e, { ok: false, err: { code: 'STALE_REV', msg: 'Geändert.' } });
    assert.strictEqual(banners.length, 1); assert.strictEqual(banners[0].handled, true);
    assert.strictEqual(q.rejected().length, 1);
    q.enqueue('set_log', {}); await q.flush(fn); // an unwatched rejection is not handled
    assert.strictEqual(banners[1].handled, false);
  });

  await test('offline mode: flush and auto-flush pause cleanly without calling transport or raising failures, then flush once back online', async () => {
    let offline = true;
    let errors = 0;
    const s = server();
    const q = mk({ isOffline: () => offline, onError: () => errors++ });
    q.enqueue('readiness', { code: 'B2' });
    q.enqueue('set_log', { n: 1 });
    const rOff = await q.flush(s.fn);
    assert.strictEqual(rOff.status, 'retry');
    assert.strictEqual(/** @type {any} */ (rOff).offline, true);
    assert.strictEqual(s.calls.length, 0, 'transport must not be called while offline');
    assert.strictEqual(q.failures(), 0, 'offline pause must not count as a failure');
    assert.strictEqual(errors, 0, 'offline pause must not fire onError');
    assert.strictEqual(q.pending(), 2, 'ops stay queued in storage');
    let timers = 0;
    const auto = q.startAutoFlush(s.fn, { setTimeout: () => { timers++; return timers; }, clearTimeout: () => {} });
    const kOff = await auto.kick(true);
    assert.strictEqual(/** @type {any} */ (kOff).offline, true);
    assert.strictEqual(timers, 0, 'no retry timer scheduled while offline');
    offline = false;
    const kOn = await auto.kick(true);
    assert.strictEqual(kOn && kOn.status, 'ok');
    assert.strictEqual(s.calls.length, 1);
    assert.strictEqual(q.pending(), 0);
    auto.stop();
  });

  if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
  console.log('all client queue tests passed');
})();
