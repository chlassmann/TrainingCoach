// @ts-check
'use strict';
/**
 * Pause / crash / other device (31.12.2026): the runner mirrors its session (plus the ops of that session still in the local queue)
 * to ctx.remote; a second device offers "Hier fortsetzen", re-queues the unsent ops with their ORIGINAL opIds and takes over;
 * the first device learns it on its next check and drops its local copy. Usage: node tests/client_handoff_test.js
 */
const assert = require('assert');
const TcRunner = require('../client/runner.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { nextLoad } = require('../rules/nextLoad.js');
const { topSetBackoff } = require('../rules/topSetBackoff.js');
const { loadCheck } = require('../rules/loadCheck.js');

const L = TcRunner.logic;
let failed = 0;
/** @type {Promise<void>} */ let chain = Promise.resolve(); // sequential: init() rebinds module-level TcRunner hooks
/** @param {string} name @param {() => Promise<void>|void} fn */
function test(name, fn) {
  chain = chain.then(fn).then(() => console.log('ok   ' + name), (e) => { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); });
}
const flush = () => new Promise((r) => setTimeout(r, 5));

const PARAMS = { 'weight.range.min': -100, 'weight.range.max': 500, 'backoff.pct.default': 0.88, 'top.reps.min': 4, 'top.reps.max': 6, 'backoff.reps.min': 8, 'backoff.reps.max': 10, 'plate.step.default': 2.5 };
/** @type {any} */
const PLAN = { sessionType: 'Push', blockWeek: 4, planItemId: 'P1', exercises: [
  { exerciseId: 'INCL', name: 'Unilateral Incline Press', gymBound: true, sets: [{ weightKg: 22.5, reps: 8 }, { weightKg: 22.5, reps: 8 }] }] };

/** Server double with the same conflict rule as client_state.mjs applyStatePut. */
function fakeServer() {
  /** @type {Map<string, {value:any, deviceId:string, updatedAt:string, rev:number}>} */ const m = new Map();
  return {
    m,
    /** @param {string} deviceId */
    client(deviceId) {
      /** @type {Record<string, number>} */
      const revs = {};
      return {
        deviceId,
        load: async () => { const out = /** @type {Record<string, any>} */ ({}); m.forEach((e, /** @type {string} */ k) => { out[k] = JSON.parse(JSON.stringify(e)); if (e.deviceId === deviceId) revs[k] = e.rev; }); return out; },
        /** @param {string} key @param {any} value @param {{force?:boolean}} [o] */
        save: async (key, value, o) => {
          const cur = m.get(key);
          if (cur && !(o && o.force) && cur.deviceId !== deviceId && cur.rev !== (revs[key] || 0)) return { ok: false, conflict: true, current: JSON.parse(JSON.stringify(cur)) };
          if (value == null) { m.delete(key); revs[key] = 0; return { ok: true, entry: null }; }
          const e = { value: JSON.parse(JSON.stringify(value)), deviceId, updatedAt: '2026-11-10T10:00:00.000Z', rev: (cur ? cur.rev : 0) + 1 };
          m.set(key, e); revs[key] = e.rev; return { ok: true, entry: e };
        }
      };
    }
  };
}

/** @param {any} remote @param {Map<string,string>} [store] */
function device(remote, store) {
  /** @type {Record<string,Function>} */ const handlers = {};
  let html = '';
  const root = /** @type {any} */ ({ addEventListener: (/** @type {string} */ n, /** @type {Function} */ f) => { handlers[n] = f; }, querySelector: () => null });
  Object.defineProperty(root, 'innerHTML', { get: () => html, set: (v) => { html = v; } });
  const ls = store || new Map();
  /** @type {any[]} */ const q = [];
  /** @type {string[]} */ const banners = [];
  /** @type {boolean[]} */ const active = [];
  /** @type {any} */ const ctx = { root,
    queue: { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const x = { opId: 'OP_' + Math.random().toString(36).slice(2), type, payload }; q.push(x); return x; }, peek: () => q.slice(), rejected: () => [],
      replay: (/** @type {any[]} */ list) => { let n = 0; list.forEach((o) => { if (!q.some((x) => x.opId === o.opId)) { q.push(o); n++; } }); return n; } },
    kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => ls.get(k) || null, lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { ls.set(k, v); },
    isoToday: () => '2026-11-10', bootstrap: () => ({ params: PARAMS, session: PLAN }), canStart: () => ({ ok: true }), banner: (/** @type {string} */ id) => { banners.push(id); },
    onRender: (/** @type {boolean} */ a) => { active.push(a); }, remote: () => remote };
  /** @type {any} */ (globalThis).Rules = { parseWeight, nextLoad, topSetBackoff, loadCheck };
  TcRunner.init(ctx);
  const R = /** @type {any} */ (TcRunner);
  const api = { isActive: R.isActive, isPaused: R.isPaused, start: R.start };
  const click = (/** @type {string} */ act) => { assert.ok(html.includes('data-act="' + act + '"'), 'control ' + act + ' is rendered'); return handlers.click({ target: { closest: () => ({ dataset: { act, v: '1', part: '0', d: '1' } }) } }); };
  return { get html() { return html; }, q, ls, banners, active, click, api };
}

test('pure: handoffDecision covers push / restore / offer / takenover / stale', () => {
  const st = /** @type {any} */ ({ sessionId: 'S1', date: '2026-11-10', exercises: [], closed: false });
  const entry = (/** @type {string} */ dev, /** @type {any} */ s) => ({ value: { v: 1, st: s }, deviceId: dev, updatedAt: '', rev: 1 });
  assert.strictEqual(L.handoffDecision(null, st, 'A', '2026-11-10'), 'push');
  assert.strictEqual(L.handoffDecision(null, null, 'A', '2026-11-10'), 'none');
  assert.strictEqual(L.handoffDecision(entry('A', st), null, 'A', '2026-11-10'), 'restore');
  assert.strictEqual(L.handoffDecision(entry('A', st), st, 'A', '2026-11-10'), 'push');
  assert.strictEqual(L.handoffDecision(entry('B', st), null, 'A', '2026-11-10'), 'offer');
  assert.strictEqual(L.handoffDecision(entry('B', st), st, 'A', '2026-11-10'), 'takenover');
  assert.strictEqual(L.handoffDecision(entry('B', Object.assign({}, st, { closed: true })), null, 'A', '2026-11-10'), 'none', 'a closed session is never offered');
  assert.strictEqual(L.handoffDecision(entry('B', st), null, 'A', '2026-11-20'), 'none', 'older than the offer window');
});

test('pure: pause stops the rest timer; payload carries only this session\'s queued ops', () => {
  const st = /** @type {any} */ ({ sessionId: 'S1', timerEnd: 99, exercises: [] });
  L.pauseSession(st, 1234);
  assert.deepStrictEqual(st.paused, { at: 1234 }); assert.strictEqual(st.timerEnd, 0);
  const p = L.handoffPayload(st, [{ opId: 'a', type: 'set_log', payload: { sessionId: 'S1' } }, { opId: 'b', type: 'note', payload: { sessionId: 'S0' } }], null, 5);
  assert.deepStrictEqual(p.ops.map((o) => o.opId), ['a']);
  L.resumePaused(st); assert.strictEqual(st.paused, null);
});

test('device A pauses, device B takes over with A\'s unsent sets, A is told and drops its copy', async () => {
  const srv = fakeServer();
  const A = device(srv.client('devAAAAAAAA'));
  await flush();
  assert.strictEqual(A.api.start({ gymId: 'gym100', timeBudgetMin: 60 }), true);
  A.click('rirstep'); A.click('ok'); // one set logged; the fake queue never sends it
  A.click('pause');
  await flush();
  assert.ok(A.html.includes('Training pausiert'), 'paused card');
  assert.strictEqual(A.active[A.active.length - 1], false, 'paused: the shell gets its menu back');
  assert.strictEqual(A.api.isPaused(), true);
  const snap = /** @type {any} */ (srv.m.get('runner'));
  assert.ok(snap && snap.value.st.paused, 'server holds the paused snapshot');
  const aOps = A.q.filter((o) => o.payload && o.payload.sessionId === snap.value.st.sessionId).map((o) => o.opId);
  assert.ok(aOps.length >= 2 && snap.value.ops.length === aOps.length, 'snapshot carries the unsent ops');

  const B = device(srv.client('devBBBBBBBB'));
  await flush();
  assert.ok(B.html.includes('Pausiertes Training') && B.html.includes('Hier fortsetzen'), 'B offers the session');
  B.click('handoffyes');
  await flush();
  assert.ok(B.html.includes('Unilateral Incline Press') && !B.html.includes('Training pausiert'), 'B continues, unpaused');
  assert.deepStrictEqual(B.q.map((o) => o.opId).sort(), aOps.slice().sort(), 'B re-queued A\'s ops with the original opIds');
  assert.strictEqual(/** @type {any} */ (srv.m.get('runner')).deviceId, 'devBBBBBBBB', 'B claimed the snapshot');

  // A comes back (same storage, page reload): its copy is stale -> dropped, banner, offer to take it back
  const A2 = device(srv.client('devAAAAAAAA'), A.ls);
  await flush();
  assert.ok(A2.banners.includes('handoff'), 'A is told');
  assert.strictEqual(A.ls.get('tc.runner.v1'), '', 'A dropped its local session');
  assert.ok(A2.html.includes('Hier fortsetzen'), 'A can take it back');
});

test('crash with lost storage: the own snapshot is restored without asking; a finished session is never resurrected', async () => {
  const srv = fakeServer();
  const A = device(srv.client('devCCCCCCCC'));
  await flush();
  A.api.start({ gymId: 'gym100', timeBudgetMin: 60 });
  A.click('rirstep'); A.click('ok');
  A.click('pause'); await flush();
  const A2 = device(srv.client('devCCCCCCCC'), new Map()); // browser data gone
  await flush();
  assert.ok(A2.html.includes('Training pausiert'), 'restored from the server, still paused');
  A2.click('abort'); // from the paused card: unpauses and opens the confirm sheet
  A2.click('abortyes');
  await flush();
  assert.strictEqual(srv.m.has('runner'), false, 'finishing clears the server snapshot');
});

test('review: a stale foreign snapshot is overwritten with ONE forced save, no 409 loop', async () => {
  const srv = fakeServer();
  const old = /** @type {any} */ ({ v: 1, st: { sessionId: 'OLD', date: '2026-11-01', exercises: [], closed: false } });
  srv.m.set('runner', { value: old, deviceId: 'devZZZZZZZZ', updatedAt: '', rev: 5 });
  const c = srv.client('devDDDDDDDD');
  let saves = 0; const orig = c.save; c.save = (k, v, o) => { saves++; return orig(k, v, o); };
  const D = device(c);
  await flush();
  D.api.start({ gymId: 'gym100', timeBudgetMin: 60 });
  await new Promise((r) => setTimeout(r, 1300)); // debounce (1 s) + retry
  assert.ok(saves >= 2 && saves <= 3, 'bounded saves: ' + saves);
  assert.strictEqual(/** @type {any} */ (srv.m.get('runner')).deviceId, 'devDDDDDDDD', 'stale entry replaced');
  const n = saves; await new Promise((r) => setTimeout(r, 300));
  assert.strictEqual(saves, n, 'no further PUTs');
});

chain.then(() => { if (failed) { console.log('\n' + failed + ' failed'); process.exit(1); } else console.log('\nall handoff tests passed'); });
