// @ts-check
/**
 * MIG-30 client write queue (05 section 0 + FN-02, 07-frontend). Plain JS: runs in the Apps Script iframe (global `TcQueue`)
 * and in Node tests (module.exports). Everything environment-specific is injected: storage, clock, random, transport.
 * Ops are persisted to storage under `tc.queue.v1` BEFORE enqueue returns, so a reload never loses a tap. The server is
 * idempotent per opId (OpsDedup), so a flush that is cut off between send and local removal is simply re-sent.
 * Never silently dropped: rejected ops move to `tc.rejected.v1`; failed/unknown ops stay queued; CLIENT_STALE keeps everything.
 */
/**
 * @typedef {{opId:string, type:string, payload:any, createdAt:string}} Op
 * @typedef {{op:Op, err:{code?:string, msg?:string}|null, at:string, handled?:boolean}} RejectedEntry
 * @typedef {{status:'idle'|'ok'|'retry'|'client_stale', sent:number, remaining:number, delayMs?:number, err?:{code:string, msg:string}}} FlushResult
 * @typedef {{getItem:(k:string)=>string|null, setItem:(k:string,v:string)=>void, removeItem:(k:string)=>void}} StorageLike
 * @typedef {(ops:Op[])=>Promise<any>} Transport
 * @typedef {{storage?:StorageLike|null, clock?:()=>number, random?:()=>number, buildId?:string, minSchemaV?:number, rulesHash?:string,
 *   batchSize?:number, batchWindowMs?:number, maxBatchWaitMs?:number, onChange?:(pending:number)=>void, onStorageError?:(e:unknown)=>void, onClientStale?:(info:{schemaV:number, pending:number})=>void,
 *   onRulesHashChanged?:(newHash:string, oldHash:string)=>void, onBuildMismatch?:(serverBuildId:string, ownBuildId:string)=>void,
 *   onRejected?:(entry:RejectedEntry)=>void, onError?:(err:{code:string, msg:string})=>void,
 *   subscribeStorage?:(cb:(key:string|null)=>void)=>void}} Options (subscribeStorage: test injection point for cross-tab 'storage' events; default = window 'storage' event)
 */
var TcQueue = (function () {
  'use strict';
  var QUEUE_KEY = 'tc.queue.v1';
  var REJECTED_KEY = 'tc.rejected.v1';
  var BASE_DELAYS_MS = [2000, 4000, 8000, 16000, 30000];
  var MAX_REJECTED = 200;
  var BATCH_WINDOW_MS = 500;
  var MAX_BATCH_WAIT_MS = 2000;
  /** @type {Record<string,boolean>} */
  var IMMEDIATE_TYPES = { session_start: true, session_finish: true, session_reopen: true, readiness: true, health_flag_discard: true };

  /** @param {()=>number} random @returns {string} RFC 4122 version 4 UUID */
  function uuidV4(random) {
    var b = [];
    for (var i = 0; i < 16; i++) b.push(Math.floor(random() * 256) & 255);
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    var h = b.map(function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  /** @returns {()=>number} crypto-backed random in [0,1) if available, else Math.random */
  function defaultRandom() {
    var c = /** @type {any} */ (globalThis).crypto;
    if (c && typeof c.getRandomValues === 'function') {
      return function () { var a = new Uint32Array(1); c.getRandomValues(a); return a[0] / 4294967296; };
    }
    return Math.random;
  }

  /** @returns {StorageLike|null} */
  function defaultStorage() {
    try { return /** @type {any} */ (globalThis).localStorage || null; } catch { return null; }
  }

  /** @param {Options=} options */
  function create(options) {
    var o = options || {};
    var storage = o.storage === undefined ? defaultStorage() : o.storage;
    var clock = o.clock || Date.now;
    var random = o.random || defaultRandom();
    var batchSize = o.batchSize || 20;
    var batchWindowMs = typeof o.batchWindowMs === 'number' ? Math.max(0, o.batchWindowMs) : BATCH_WINDOW_MS;
    var maxBatchWaitMs = typeof o.maxBatchWaitMs === 'number' ? Math.max(batchWindowMs, o.maxBatchWaitMs) : MAX_BATCH_WAIT_MS;
    var minSchemaV = o.minSchemaV || 1;
    var knownRulesHash = o.rulesHash || '';
    var lastBuildMismatch = '';
    var isOfflineFn = typeof o.isOffline === 'function' ? o.isOffline : function () { return false; };
    /** @type {Op[]} */
    var ops = [];
    /** @type {RejectedEntry[]} */
    var rejectedList = [];
    var failures = 0;
    /** @type {Promise<FlushResult>|null} */
    var inFlight = null;
    var flushAgain = false;

    /** @param {string} key @param {any} fallback */
    function load(key, fallback) {
      if (!storage) return fallback;
      /** @type {string|null} */
      var raw;
      try { raw = storage.getItem(key); } catch (err) { if (o.onStorageError) o.onStorageError(err); return fallback; }
      if (!raw) return fallback;
      try { return JSON.parse(raw); } catch (e) {
        // Keep the unreadable text for manual recovery instead of overwriting it.
        try { storage.setItem(key + '.corrupt', raw); } catch { /* nothing more we can do */ }
        if (o.onStorageError) o.onStorageError(e);
        return fallback;
      }
    }
    /** Memory stays authoritative; a failing write (quota, private mode) is reported and retried on the next change. @param {string} key @param {any} value */
    function save(key, value) {
      if (!storage) return;
      try { storage.setItem(key, JSON.stringify(value)); } catch (e) { if (o.onStorageError) o.onStorageError(e); }
    }
    /** Ops this tab removed (acked/rejected): never resurrected by merging with what another tab left in storage. @type {Object<string, number>} */
    var removed = {};
    var dirty = false; // last save failed: memory may hold ops that storage lacks
    /** Union by opId, ordered by createdAt (stable). @param {Op[]} a @param {Op[]} b @returns {Op[]} */
    function union(a, b) {
      /** @type {Object<string, number>} */ var seen = {};
      /** @type {Op[]} */ var out = [];
      a.concat(b).forEach(function (op) { if (op && op.opId && !seen[op.opId] && !removed[op.opId]) { seen[op.opId] = 1; out.push(op); } });
      return out.map(function (op, i) { return { op: op, i: i }; })
        .sort(function (x, y) { return x.op.createdAt < y.op.createdAt ? -1 : x.op.createdAt > y.op.createdAt ? 1 : x.i - y.i; })
        .map(function (x) { return x.op; });
    }
    /** @returns {Op[]} ops currently in storage (other tabs' enqueues) */
    function storedOps() { var s = load(QUEUE_KEY, null); return s && Array.isArray(s.ops) ? s.ops : []; }
    function persist() {
      ops = union(ops, storedOps()); // another tab may have enqueued since we last read; never overwrite its ops
      if (storage) { try { storage.setItem(QUEUE_KEY, JSON.stringify({ v: 1, ops: ops })); dirty = false; } catch (e) { dirty = true; if (o.onStorageError) o.onStorageError(e); } }
      if (o.onChange) o.onChange(ops.length);
    }
    /** Another tab changed tc.queue.v1: take over its state (ops it acked disappear, ops it added appear). */
    function onStorageKey(/** @type {string|null} */ key) {
      if (key !== null && key !== QUEUE_KEY) return;
      var st = storedOps();
      /** @type {Object<string, number>} */ var inStore = {};
      st.forEach(function (op) { inStore[op.opId] = 1; });
      ops = union(st, dirty ? ops : ops.filter(function (op) { return inStore[op.opId]; }));
      if (o.onChange) o.onChange(ops.length);
    }
    if (o.subscribeStorage) o.subscribeStorage(onStorageKey);
    else { var g = /** @type {any} */ (globalThis); if (storage && typeof g.addEventListener === 'function') g.addEventListener('storage', function (/** @type {any} */ ev) { onStorageKey(ev && ev.key !== undefined ? ev.key : null); }); }
    function persistRejected() { save(REJECTED_KEY, { v: 1, items: rejectedList }); }

    var stored = load(QUEUE_KEY, null);
    if (stored && Array.isArray(stored.ops)) ops = stored.ops;
    var storedRej = load(REJECTED_KEY, null);
    if (storedRej && Array.isArray(storedRej.items)) rejectedList = storedRej.items;

    /** Per-op outcome waiters (in memory only): opId -> resolve. @type {Object<string, (o:any)=>void>} */
    var watchers = {};
    /**
     * Resolves ONCE with the server's final answer for this op: {status:'acked'|'duplicate', result} or {status:'rejected', err}.
     * Never resolves while the op stays queued (offline / failed): callers decide how long to wait (see TcQueue consumers).
     * @param {string} opId @returns {Promise<{status:string, result?:any, err?:any}>}
     */
    function watch(opId) { return new Promise(function (resolve) { watchers[opId] = resolve; }); }
    /** Stop waiting for an op (the caller gave up): a later rejection then counts as unhandled and raises the banner. @param {string} opId */
    function unwatch(opId) { delete watchers[opId]; }
    /** @param {string} opId @param {any} outcome */
    function settleWatch(opId, outcome) { var w = watchers[opId]; if (w) { delete watchers[opId]; w(outcome); } }

    /** @param {string} type @param {any} payload @returns {Op} */
    function enqueue(type, payload) {
      /** @type {Op} */
      var op = { opId: 'OP_' + uuidV4(random), type: type, payload: payload, createdAt: new Date(clock()).toISOString() };
      ops.push(op);
      persist();
      return op;
    }

    /** Re-queue previously created ops with their ORIGINAL opIds (replay test, manual resend). Ops already queued are skipped. @param {Op[]} list @returns {number} added */
    function replay(list) {
      var added = 0;
      list.forEach(function (op) {
        if (ops.some(function (x) { return x.opId === op.opId; })) return;
        delete removed[op.opId];
        ops.push(op);
        added++;
      });
      if (added) persist();
      return added;
    }

    /** @returns {number} milliseconds to wait before the next attempt: 2-4-8-16-30 s (capped) plus up to 20 % jitter */
    function nextDelayMs() {
      var n = Math.max(1, failures);
      var base = BASE_DELAYS_MS[Math.min(n, BASE_DELAYS_MS.length) - 1];
      return base + Math.floor(random() * 0.2 * base);
    }

    /** @param {string} code @param {string} msg @returns {FlushResult} */
    function failResult(code, msg) {
      failures++;
      var err = { code: code, msg: msg };
      if (o.onError) o.onError(err);
      return { status: 'retry', sent: 0, remaining: ops.length, delayMs: nextDelayMs(), err: err };
    }

    /** @param {any} e @param {number} sentCount @returns {FlushResult|null} a final result if the envelope stops the flush */
    function checkEnvelope(e, sentCount) {
      if (!e || typeof e !== 'object' || typeof e.schemaV !== 'number') return failResult('NETWORK', 'Antwort ungültig.');
      if (e.ok === false && e.err && e.err.code === 'CLIENT_STALE') { // server says this client is too old: keep everything, never retry-loop
        if (o.onClientStale) o.onClientStale({ schemaV: e.schemaV, pending: ops.length });
        return { status: 'client_stale', sent: sentCount, remaining: ops.length, err: { code: 'CLIENT_STALE', msg: 'Neue Version verfügbar.' } };
      }
      if (e.schemaV < minSchemaV) {
        if (o.onClientStale) o.onClientStale({ schemaV: e.schemaV, pending: ops.length });
        return { status: 'client_stale', sent: sentCount, remaining: ops.length, err: { code: 'CLIENT_STALE', msg: 'Neue Version verfügbar.' } };
      }
      if (typeof e.rulesHash === 'string' && e.rulesHash) {
        if (knownRulesHash && knownRulesHash !== e.rulesHash && o.onRulesHashChanged) o.onRulesHashChanged(e.rulesHash, knownRulesHash);
        knownRulesHash = e.rulesHash;
      }
      var sb = e.serverBuildId || (e.data && e.data.serverBuildId);
      if (typeof sb === 'string' && sb && o.buildId && sb !== o.buildId && sb !== lastBuildMismatch) {
        lastBuildMismatch = sb;
        if (o.onBuildMismatch) o.onBuildMismatch(sb, o.buildId);
      }
      return null;
    }

    /** @param {Transport} transport @returns {Promise<FlushResult>} */
    async function run(transport) {
      var sentTotal = 0;
      while (ops.length > 0) {
        if (isOfflineFn()) return /** @type {any} */ ({ status: 'retry', sent: sentTotal, remaining: ops.length, offline: true });
        var batch = ops.slice(0, batchSize);
        var env;
        try { env = await transport(batch.slice()); } catch (err) {
          var r0 = failResult('NETWORK', err instanceof Error && err.message ? err.message : 'Keine Verbindung.');
          r0.sent = sentTotal; return r0;
        }
        var stop = checkEnvelope(env, sentTotal);
        if (stop) { stop.sent = sentTotal; return stop; }
        if (!env.ok) {
          var code = (env.err && env.err.code) || 'INTERNAL';
          var r1 = failResult(code, (env.err && env.err.msg) || 'Fehler beim Speichern.');
          r1.sent = sentTotal; return r1;
        }
        /** @type {Object<string, any>} */
        var byId = {};
        var results = (env.data && Array.isArray(env.data.results)) ? env.data.results : [];
        results.forEach(function (/** @type {any} */ r) { if (r && r.opId) byId[r.opId] = r; });
        /** @type {Object<string, number>} */
        var done = {};
        var anyKept = false;
        var rejectedNow = false;
        batch.forEach(function (op) {
          var r = byId[op.opId];
          var st = r && r.status;
          if (st === 'acked' || st === 'duplicate') { done[op.opId] = 1; settleWatch(op.opId, { status: st, result: r }); }
          else if (st === 'rejected') {
            done[op.opId] = 1;
            /** @type {RejectedEntry} */
            var entry = { op: op, err: r.err || null, at: new Date(clock()).toISOString(), handled: !!watchers[op.opId] }; // handled: a caller waits for this op and shows the error itself
            rejectedList.push(entry);
            rejectedNow = true;
            if (o.onRejected) o.onRejected(entry);
            settleWatch(op.opId, { status: 'rejected', err: r.err || null });
          } else anyKept = true; // failed, unknown status or no result: stays queued
        });
        if (rejectedNow) { while (rejectedList.length > MAX_REJECTED) rejectedList.shift(); persistRejected(); }
        Object.keys(done).forEach(function (id) { removed[id] = 1; });
        ops = ops.filter(function (op) { return !done[op.opId]; });
        sentTotal += batch.length;
        persist();
        if (anyKept) {
          failures++;
          return { status: 'retry', sent: sentTotal, remaining: ops.length, delayMs: nextDelayMs() };
        }
        failures = 0;
      }
      return { status: sentTotal ? 'ok' : 'idle', sent: sentTotal, remaining: 0 };
    }

    /** Sends all queued ops in batches of up to 20 (oldest first). Single-flight: a call during a running flush returns the running one. @param {Transport} transport @returns {Promise<FlushResult>} */
    function flush(transport) {
      if (inFlight) { flushAgain = true; return inFlight; }
      var promise = run(transport).then(function (r) {
        inFlight = null;
        if (flushAgain && ops.length > 0 && (r.status === 'ok' || r.status === 'idle')) {
          flushAgain = false;
          return flush(transport);
        }
        flushAgain = false;
        return r;
      }, function (e) { inFlight = null; flushAgain = false; throw e; });
      inFlight = promise;
      return promise;
    }

    function hasImmediateOps() {
      return ops.some(function (op) { return !!IMMEDIATE_TYPES[op.type]; });
    }

    /**
     * Collects ordinary kicks for a short window; critical ops and kick(true) flush immediately. Retries keep their backoff.
     * @param {Transport} transport @param {{setTimeout:(fn:()=>void, ms:number)=>any, clearTimeout:(h:any)=>void}=} timers
     */
    function startAutoFlush(transport, timers) {
      var t = timers || /** @type {any} */ (globalThis);
      /** @type {any} */
      var retryHandle = null;
      /** @type {any} */
      var batchHandle = null;
      var batchStartedAt = 0, stopped = false;
      /** @type {Promise<FlushResult|null>|null} */
      var batchPromise = null;
      /** @type {((r:FlushResult|null)=>void)|null} */
      var batchResolve = null;
      /** @type {((e:any)=>void)|null} */
      var batchReject = null;
      function clearRetry() { if (retryHandle !== null) { t.clearTimeout(retryHandle); retryHandle = null; } }
      function clearBatchTimer() { if (batchHandle !== null) { t.clearTimeout(batchHandle); batchHandle = null; } }
      /** @param {any} e @param {FlushResult|null} r */
      function settleBatch(e, r) {
        var resolve = batchResolve, reject = batchReject;
        batchPromise = null; batchResolve = null; batchReject = null;
        if (e && reject) reject(e);
        else if (resolve) resolve(r);
      }
      /** @param {FlushResult|null} r */
      function scheduleRetry(r) {
        clearRetry();
        if (stopped || !r || r.status !== 'retry' || r.remaining <= 0 || /** @type {any} */ (r).offline) return;
        retryHandle = t.setTimeout(function () { retryHandle = null; runNow().catch(function () {}); }, r.delayMs || 2000);
      }
      function runNow() {
        if (stopped) { settleBatch(null, null); return Promise.resolve(null); }
        clearRetry(); clearBatchTimer(); batchStartedAt = 0;
        return flush(transport).then(function (r) {
          scheduleRetry(r);
          settleBatch(null, r);
          return r;
        }, function (e) { settleBatch(e, null); throw e; });
      }
      /** @param {boolean=} immediate @returns {Promise<FlushResult|null>} */
      function kick(immediate) {
        if (stopped) return Promise.resolve(null);
        if (isOfflineFn()) {
          clearRetry(); clearBatchTimer(); batchStartedAt = 0;
          var offRes = /** @type {any} */ ({ status: 'retry', sent: 0, remaining: ops.length, offline: true });
          settleBatch(null, offRes);
          return Promise.resolve(offRes);
        }
        if (immediate === true || hasImmediateOps()) return runNow();
        if (!ops.length && !batchPromise) return flush(transport);
        if (!batchPromise) {
          batchStartedAt = clock();
          batchPromise = new Promise(function (resolve, reject) { batchResolve = resolve; batchReject = reject; });
        }
        clearRetry(); clearBatchTimer();
        var elapsed = Math.max(0, clock() - batchStartedAt);
        var delay = Math.min(batchWindowMs, Math.max(0, maxBatchWaitMs - elapsed));
        batchHandle = t.setTimeout(function () { batchHandle = null; runNow().catch(function () {}); }, delay);
        return batchPromise;
      }
      function stop() { stopped = true; flushAgain = false; clearRetry(); clearBatchTimer(); settleBatch(null, null); }
      return { kick: kick, stop: stop };
    }

    return {
      enqueue: enqueue,
      watch: watch,
      unwatch: unwatch,
      replay: replay,
      flush: flush,
      startAutoFlush: startAutoFlush,
      nextDelayMs: nextDelayMs,
      /** @returns {number} */ pending: function () { return ops.length; },
      /** @returns {Op[]} copy of the queued ops, oldest first */ peek: function () { return ops.slice(); },
      /** @returns {RejectedEntry[]} */ rejected: function () { return rejectedList.slice(); },
      clearRejected: function () { rejectedList = []; persistRejected(); },
      /** @returns {number} consecutive failed attempts */ failures: function () { return failures; },
      /** @returns {boolean} */ isFlushing: function () { return inFlight !== null; },
      /** @returns {string} */ rulesHash: function () { return knownRulesHash; }
    };
  }

  /**
   * proposal_decide through the queue (P7 C2): the opId is minted once, so a retry of the same tap is answered `duplicate` by OpsDedup instead of deciding twice.
   * Resolves with the same envelope shape api_decideProposal returned ({ok,data:{status,rev}} | {ok:false,err}); if the op is still queued after the flush
   * (offline / server busy) it resolves {ok:false, queued:true, err.code 'QUEUED'} and the queue delivers it later.
   * @param {any} q queue from create() @param {(immediate?:boolean)=>any} kick @param {string} proposalId @param {string} decision @param {number} baseRev
   * @returns {Promise<any>}
   */
  function decide(q, kick, proposalId, decision, baseRev) {
    // a decision for this proposal that is still queued (offline / busy) stands: a second tap never mints a second op (the first one would win, the second only produce CONFLICT)
    var op = q.peek().filter(function (/** @type {Op} */ x) { return x.type === 'proposal_decide' && x.payload && x.payload.proposalId === proposalId; })[0]
      || q.enqueue('proposal_decide', { proposalId: proposalId, decision: decision, baseRev: baseRev });
    var answer = q.watch(op.opId);
    var stillQueued = Promise.resolve().then(function () { return kick(true); }).then(function () { return null; }, function () { return null; }).then(function () {
      return q.peek().some(function (/** @type {Op} */ x) { return x.opId === op.opId; }) ? { status: 'queued' } : new Promise(function () { /* answered: the watcher wins the race */ });
    });
    return Promise.race([answer, stillQueued]).then(function (/** @type {any} */ out) {
      if (out.status === 'acked' || out.status === 'duplicate') { var r = out.result || {}; var d = r.stored || r; return { ok: true, data: { status: d.status, rev: d.rev, changes: d.changes, duplicate: out.status === 'duplicate' } }; }
      if (out.status === 'rejected') return { ok: false, err: { code: (out.err && out.err.code) || 'INTERNAL', msg: (out.err && out.err.msg) || 'Entscheidung abgelehnt.' } };
      q.unwatch(op.opId); // nobody waits any more: a late rejection must reach the user through the global banner
      return { ok: false, queued: true, err: { code: 'QUEUED', msg: 'Entscheidung vorgemerkt: wird beim nächsten Senden übertragen.' } };
    });
  }

  return { create: create, decide: decide, uuidV4: uuidV4, QUEUE_KEY: QUEUE_KEY, REJECTED_KEY: REJECTED_KEY, BATCH_WINDOW_MS: BATCH_WINDOW_MS, MAX_BATCH_WAIT_MS: MAX_BATCH_WAIT_MS };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = TcQueue;
