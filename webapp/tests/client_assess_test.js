'use strict';

const assert = require('assert');
const TcRunner = require('../client/runner.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { nextLoad } = require('../rules/nextLoad.js');
const { topSetBackoff } = require('../rules/topSetBackoff.js');
const { loadCheck } = require('../rules/loadCheck.js');
const { planContent } = require('../rules/planContent.js');

const PARAMS = { 'weight.range.min': -100, 'weight.range.max': 500, 'backoff.pct.default': 0.88, 'backoff.pct.deviation': 0.85,
  'top.reps.min': 4, 'top.reps.max': 6, 'backoff.reps.min': 8, 'backoff.reps.max': 10, 'backoff.sets': 2,
  'rir.multi.min': 1, 'rir.multi.max': 2, 'loadcheck.rir_margin': 1, 'loadcheck.max_changes': 1, 'inc.assisted': 2.5, 'plate.step.default': 2.5 };

async function main() {
  const realNow = Date.now;
  const realSetTimeout = global.setTimeout;
  const realClearTimeout = global.clearTimeout;
  const realRules = /** @type {any} */ (globalThis).Rules;
  const realPicker = /** @type {any} */ (globalThis).TcPicker;
  let clock = 1000000;
  let nextTimer = 1;
  /** @type {Map<number,{fn:Function,at:number}>} */
  const timers = new Map();
  Date.now = () => clock;
  /** @type {any} */ (global).setTimeout = (/** @type {Function} */ fn, /** @type {number} */ delay) => {
    const id = nextTimer++;
    timers.set(id, { fn, at: clock + (Number(delay) || 0) });
    return /** @type {any} */ (id);
  };
  /** @type {any} */ (global).clearTimeout = (/** @type {any} */ id) => { timers.delete(Number(id)); };
  const runDue = () => {
    const due = Array.from(timers.entries()).filter((entry) => entry[1].at <= clock).sort((a, b) => a[1].at - b[1].at);
    due.forEach((entry) => { timers.delete(entry[0]); entry[1].fn(); });
  };
  try {
    /** @type {any} */ (globalThis).Rules = { parseWeight, nextLoad, topSetBackoff, loadCheck, planContent };
    /** @type {any} */ let pickerOptions = null;
    const pickerElement = {};
    /** @type {any} */ (globalThis).TcPicker = { get: () => null, load: () => Promise.resolve({}), mount: (/** @type {any} */ _el, /** @type {any} */ options) => { pickerOptions = options; return { refresh: () => {} }; } };
    const plan = { sessionType: 'Push', gymId: 'gym100', timeBudgetMin: 60, exercises: [{ exerciseId: 'BENCH', name: 'Bankdrücken', gymBound: false,
      plateStep: 2.5, repRange: { min: 6, max: 8 }, targetRir: { min: 1, max: 2 }, sets: Array.from({ length: 30 }, () => ({ weightKg: 60, reps: 8 })) }] };
    /** @type {Record<string,Function>} */
    const handlers = {};
    const root = /** @type {any} */ ({ innerHTML: '', addEventListener: (/** @type {string} */ name, /** @type {Function} */ fn) => { handlers[name] = fn; }, querySelector: (/** @type {string} */ selector) => selector === '#tcr-picker' ? pickerElement : null, contains: () => false });
    const store = new Map();
    /** @type {any[]} */
    const ops = [];
    /** @type {Array<{fn:string,args:any[]}>} */
    const calls = [];
    const ctx = { root,
      queue: { enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => { const op = { opId: 'op' + (ops.length + 1), type, payload }; ops.push(op); return op; }, peek: () => ops.slice(), rejected: () => [] },
      kick: () => Promise.resolve({ remaining: 0 }), lsGet: (/** @type {string} */ key) => store.get(key) || null,
      lsSet: (/** @type {string} */ key, /** @type {string} */ value) => { store.set(key, value); }, isoToday: () => '2026-11-10',
      bootstrap: () => ({ params: PARAMS, session: plan, last: {} }), canStart: () => ({ ok: true }),
      call: /** @param {string} fn @param {any[]} args */ (fn, ...args) => { calls.push({ fn, args }); return Promise.resolve({ ok: false, err: { msg: 'Kein Netz' } }); }
    };
    TcRunner.init(ctx);
    assert.strictEqual(/** @type {any} */ (TcRunner).start({ gymId: 'gym100', timeBudgetMin: 60 }), true);
    const click = (/** @type {string} */ act, /** @type {any} */ extra = {}) => {
      assert.ok(root.innerHTML.includes('data-act="' + act + '"'), act);
      handlers.click({ target: { closest: () => ({ dataset: Object.assign({ act }, extra) }) } });
    };
    const assessCalls = () => calls.filter((call) => call.fn === 'api_enqueueJob' && call.args[0] === 'session_assess');

    click('swapex', { part: '0' });
    assert.ok(pickerOptions, 'swap opens the picker');
    pickerOptions.onPick({ name: 'Alternative', exerciseId: 'ALT' });
    clock += 1000;
    click('addset');
    clock += 1000;
    click('skipset');
    assert.strictEqual(timers.size, 1, 'every edit replaces the previous timer');
    clock += 29999;
    runDue();
    assert.strictEqual(assessCalls().length, 0, 'no call before the full quiet window');
    clock += 1;
    runDue();
    assert.strictEqual(assessCalls().length, 1);
    assert.strictEqual(assessCalls()[0].args[1].diff, 'Übung getauscht: Alternative; Satz hinzugefügt: Alternative; Satz übersprungen: Alternative');
    await Promise.resolve();
    assert.ok(root.innerHTML.includes('Änderung übernommen'));

    for (let i = 0; i < 12; i++) {
      clock += 1000;
      click('skipset');
      clock += 30000;
      runDue();
      await Promise.resolve();
    }
    assert.strictEqual(assessCalls().length, 10, 'hard cap includes the first bundled call');
    assert.strictEqual(ops.filter((op) => op.type === 'set_skip').length, 13, 'every workout edit is stored despite the assessment cap');
    assert.ok(root.innerHTML.includes('Änderung übernommen'), 'rule-based fallback remains visible');
    console.log('ok   WP4 runner glue: swap/add/remove share a 30 s bundle, storm capped at 10, workout never blocked');
  } finally {
    Date.now = realNow;
    /** @type {any} */ (global).setTimeout = realSetTimeout;
    /** @type {any} */ (global).clearTimeout = realClearTimeout;
    if (realRules === undefined) delete /** @type {any} */ (globalThis).Rules;
    else /** @type {any} */ (globalThis).Rules = realRules;
    if (realPicker === undefined) delete /** @type {any} */ (globalThis).TcPicker;
    else /** @type {any} */ (globalThis).TcPicker = realPicker;
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
