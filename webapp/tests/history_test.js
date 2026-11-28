// @ts-check
'use strict';
/**
 * Verlauf tests: HistoryCore (week read, superseded rows hidden, legacy read-only), round trip through ApiCore.planBatch (edit twice -> readers
 * see only the latest row), and the TcScreens edit flow in a fake DOM (set_edit payload, second edit supersedes the first).
 * Usage: node tests/history_test.js
 */
const assert = require('assert');
const HistoryCore = require('../server/history_core.js');
const ApiCore = require('../server/api_core.js');
const TcScreens = require('../client/screens.js');
const { parseWeight } = require('../rules/parseWeight.js');
const { applyReadiness } = require('../rules/applyReadiness.js');
const { weekOf } = require('../rules/volumeWeek.js');
const { lastLoad } = require('../rules/lastLoad.js');
const tabs = require('../schema/tabs.json');

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

/** @type {Record<string, string[]>} */
const columns = {};
for (const t of tabs.tabs) columns[t.tab] = t.columns.map((/** @type {{name:string}} */ c) => c.name);
const schema = { params: { 'weight.range.min': -150, 'weight.range.max': 400, 'hard_set.max_rir': 4 }, rules: { parseWeight, applyReadiness, weekOf }, assistedIds: /** @type {Record<string, boolean>} */ ({}) };
const ctx = { columns, schema, nowIso: '2026-11-12T10:00:00.000Z' };

/** @param {Record<string, any>} o */
const row = (o) => ({ Granularity: 'set', Session_ID: 'SES-1', Slot_ID: 'e1', Date: '2026-11-07', Week_Start: '2026-11-06', Exercise_ID: 'EX_b', Exercise_Typed: 'Bankdrücken', Role: 'work', Status: 'done', ...o });
const SESS = [{ Session_ID: 'SES-1', Session_Type: 'Push', Gym_ID: 'GYM_x', Status: 'finished', Session_Min: 55 }];

/** Rows of a planBatch result as header-keyed objects (what Api_history.gs feeds HistoryCore). @param {any} plan @param {string} tab */
const asObjects = (plan, tab) => (plan.appends[tab] || []).map((/** @type {any[]} */ r) => Object.fromEntries(columns[tab].map((c, i) => [c, r[i]])));

(async () => {
  await test('weekHistory: only the asked week, superseded rows hidden, sets ordered, session meta joined', () => {
    const sets = [row({ Set_ID: 'a', Set_No: 2, Weight_Raw: '60', Reps: 8, RIR: 2 }), row({ Set_ID: 'b', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }),
      row({ Set_ID: 'b2', Set_No: 1, Weight_Raw: '62,5', Reps: 8, RIR: 2, Supersedes_ID: 'b' }),
      row({ Set_ID: 'old', Date: '2026-10-30', Week_Start: '2026-10-30', Session_ID: 'SES-0' })];
    const h = HistoryCore.weekHistory(sets, SESS, '2026-11-06');
    assert.strictEqual(h.sessions.length, 1);
    const s = h.sessions[0];
    assert.deepStrictEqual([s.type, s.gymId, s.editable, s.sessionMin], ['Push', 'GYM_x', true, 55]);
    assert.deepStrictEqual(s.exercises[0].sets.map((/** @type {any} */ x) => [x.setNo, x.setId, x.weightRaw, x.corrected]), [[1, 'b2', '62,5', true], [2, 'a', '60', false]]);
  });

  await test('weekHistory: a deleted set (superseding skip, Notes "deleted") is not shown; a plain skipped set still is', () => {
    const sets = [row({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2 }), row({ Set_ID: 'b', Set_No: 2, Weight_Raw: '60', Reps: 8, RIR: 2 }),
      row({ Set_ID: 'b2', Set_No: 2, Status: 'skipped', Notes: 'x; deleted', Supersedes_ID: 'b' }), row({ Set_ID: 'c', Set_No: 3, Status: 'skipped', Notes: '' })];
    const s = HistoryCore.weekHistory(sets, SESS, '2026-11-06').sessions[0];
    assert.deepStrictEqual(s.exercises[0].sets.map((/** @type {any} */ x) => x.setId), ['a', 'c']);
  });

  await test('weekHistoryFallback (D126): asked week has no sessions but the window has sets -> newest week with sets, flagged', () => {
    /** Friday-of-week, same arithmetic as Rules.weekOf (Fr-Do), supplied by the caller in production. @param {string} iso */
    const weekOf = (iso) => { const ms = Date.parse(iso.slice(0, 10) + 'T00:00:00Z'); const dow = new Date(ms).getUTCDay(); return new Date(ms - ((dow - 5 + 7) % 7) * 86400000).toISOString().slice(0, 10); };
    const sets = [row({ Set_ID: 'a', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2, Date: '2026-10-31', Week_Start: '2026-10-30', Session_ID: 'SES-0' })];
    const r = HistoryCore.weekHistoryFallback(sets, [], '2026-11-06', weekOf);
    assert.strictEqual(r.data.weekStart, '2026-10-30', 'newest week with sets is returned');
    assert.strictEqual(r.data.requestedWeekStart, '2026-11-06');
    assert.strictEqual(r.data.fallbackWeekStart, '2026-10-30');
    assert.strictEqual(r.data.sessions.length, 1);
    const same = HistoryCore.weekHistoryFallback(sets, [], '2026-10-30', weekOf);
    assert.strictEqual(same.data.weekStart, '2026-10-30');
    assert.strictEqual(same.data.fallbackWeekStart, undefined, 'no fallback when the asked week itself has sets');
    const none = HistoryCore.weekHistoryFallback([], [], '2026-11-06', weekOf);
    assert.strictEqual(none.data.fallbackWeekStart, undefined, 'no fallback without any sets in the window');
    const noStart = [{ Set_ID: 'x', Session_ID: 'SES-8', Date: '2026-11-07', Week_Start: '', Exercise_Typed: 'Kniebeuge', Status: 'done', Role: 'work', Weight_Raw: '100', Reps: 5, RIR: 2 }];
    const r2 = HistoryCore.weekHistoryFallback(noStart, [], '2026-11-13', weekOf);
    assert.strictEqual(r2.data.weekStart, '2026-11-06', 'rows without Week_Start are bucketed via the supplied weekOf (Fr-Do)');
    assert.strictEqual(r2.data.fallbackWeekStart, '2026-11-06');
  });

  await test('e1RM trend: best live work set per week, one series per gym, warmups/skipped/superseded/unusable ignored, exercise list sorted by use', () => {
    const { e1rm } = require('../rules/e1rm.js');
    const P = { 'e1rm.max_reps_rir': 12 };
    /** @param {Record<string, any>} o */
    const r = (o) => ({ Set_ID: 's' + Math.random(), Exercise_ID: 'bench', Exercise_Typed: 'Bankdrücken', Week_Start: '2026-11-06', Date: '2026-11-07', Role: 'work', Status: 'done', Weight_Kg: 60, Reps: 8, RIR: 2, Session_ID: 'S1', Supersedes_ID: '', ...o });
    const sessions = [{ Session_ID: 'S1', Gym_ID: 'gymA' }, { Session_ID: 'S2', Gym_ID: 'gymB' }, { Session_ID: 'S3', Gym_ID: 'gymA' }];
    const old = r({ Set_ID: 'old', Weight_Kg: 200 });
    const rows = [old, r({ Supersedes_ID: 'old', Weight_Kg: 60 }), r({ Weight_Kg: 70, Reps: 5, RIR: 1 }), r({ Role: 'warmup', Weight_Kg: 300 }), r({ Status: 'skipped', Weight_Kg: 300 }), r({ Weight_Kg: 80, Reps: 20, RIR: 0 }),
      r({ Session_ID: 'S2', Weight_Kg: 50 }), r({ Session_ID: 'S3', Week_Start: '2026-11-13', Date: '2026-11-14', Weight_Kg: 72, Reps: 5, RIR: 1 }), r({ Exercise_ID: 'squat', Exercise_Typed: 'Kniebeuge', Weight_Kg: 100 })];
    const t = HistoryCore.e1rmTrend(rows, sessions, 'bench', e1rm, P);
    const A = /** @type {any} */ (t.series.find((s) => s.gymId === 'gymA')), B = /** @type {any} */ (t.series.find((s) => s.gymId === 'gymB'));
    assert.deepStrictEqual(A.points.map((/** @type {any} */ p) => p.x), ['2026-11-06', '2026-11-13']);
    assert.strictEqual(A.points[0].y, Math.round(70 * (1 + 6 / 30) * 10) / 10, 'best of the usable sets (80x20 is over the reps+RIR limit, 300 kg warmup/skipped ignored, superseded 200 ignored)');
    assert.strictEqual(B.points.length, 1, 'other gym is its own series, never mixed');
    assert.deepStrictEqual(t.exercises.map((/** @type {any} */ e) => e.id), ['bench', 'squat'], 'most used first');
    assert.strictEqual(t.exercises[0].name, 'Bankdrücken');
    assert.deepStrictEqual(HistoryCore.e1rmTrend([], [], 'bench', e1rm, P), { exerciseId: 'bench', series: [], exercises: [] });
  });

  await test('e1RM trend: anchor exercises only (list from the Exercises.Is_Anchor column, not hard-coded); no anchors -> empty, nothing guessed', () => {
    const { e1rm } = require('../rules/e1rm.js');
    const P = { 'e1rm.max_reps_rir': 12 };
    const row = (/** @type {string} */ id) => ({ Set_ID: 's' + id, Exercise_ID: id, Exercise_Typed: id, Week_Start: '2026-11-06', Date: '2026-11-07', Role: 'work', Status: 'done', Weight_Kg: 60, Reps: 8, RIR: 2, Session_ID: 'S1', Supersedes_ID: '' });
    const rows = [row('bench'), row('bench'), row('fly'), row('fly'), row('fly')];
    const ids = HistoryCore.anchorIds([{ Exercise_ID: 'bench', Is_Anchor: 'TRUE' }, { Exercise_ID: 'fly', Is_Anchor: 'FALSE' }, { Exercise_ID: 'squat', Is_Anchor: true }, { Exercise_ID: 'x', Is_Anchor: 'ja' }, { Exercise_ID: 'y' }]);
    assert.deepStrictEqual(ids.slice().sort(), ['bench', 'squat', 'x']);
    const t = HistoryCore.e1rmTrend(rows, [], 'fly', e1rm, P, ids);
    assert.deepStrictEqual(t.exercises.map((/** @type {any} */ e) => e.id), ['bench'], 'fly has more sets but is no anchor');
    assert.deepStrictEqual(t.series, [], 'a non-anchor id asked directly returns nothing');
    assert.deepStrictEqual(HistoryCore.e1rmTrend(rows, [], 'bench', e1rm, P, []).exercises, [], 'empty anchor list: nothing guessed');
    assert.strictEqual(HistoryCore.e1rmTrend(rows, [], 'bench', e1rm, P).exercises.length, 2, 'no list passed: unfiltered (pure core default)');
  });

  await test('Woche > Trend: reads api_e1rmTrend once, one chart per gym with the gym note, exercise change reloads, deep link opens it', async () => {
    const D = require('./fake_dom.js'); D.install();
    const { findAll } = D;
    /** @type {string[]} */ const calls = [];
    /** @type {string[]} */ const charts = [];
    /** @type {any} */ (globalThis).TcChart = { render: (/** @type {any} */ _d, /** @type {any} */ o) => { charts.push(o.label + '|' + o.points.length + '|' + o.periodDays); return new D.El('svg'); } };
    const trend = { exerciseId: 'bench', exercises: [{ id: 'bench', name: 'Bankdrücken', n: 5 }, { id: 'squat', name: 'Kniebeuge', n: 2 }], series: [{ gymId: 'gymA', points: [{ x: '2026-11-06', y: 84 }, { x: '2026-11-13', y: 86 }] }, { gymId: 'gymB', points: [{ x: '2026-11-06', y: 70 }] }] };
    const boot = async (/** @type {any} */ deep) => {
      const root = new D.El('div');
      /** @type {Record<string,string>} */ const store = {};
      /** @type {any} */ const c = { root, externalNav: true, shotOwnsBody: true, deep, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
        lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-11-12', banner: () => {}, $: () => null,
        bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null }),
        call: (/** @type {string} */ fn, /** @type {any} */ arg) => { calls.push(fn + ':' + arg); return Promise.resolve(fn === 'api_weekHistory' ? { ok: true, data: { weekStart: arg, sessions: [] } } : fn === 'api_e1rmTrend' ? { ok: true, data: { ...trend, exerciseId: arg || 'bench' } } : { ok: false, err: { code: 'X', msg: 'offline' } }); } };
      const real = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
      try { TcScreens.init(c); } finally { globalThis.setInterval = real; }
      /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
      return root;
    };
    const root = await boot(null);
    assert.ok(!calls.some((c) => c.startsWith('api_e1rmTrend')), 'not read before the Trend tab is opened');
    D.click(root, 'Trend'); await new Promise((r) => setTimeout(r, 5));
    assert.deepStrictEqual(calls.filter((c) => c.startsWith('api_e1rmTrend')), ['api_e1rmTrend:'], 'one read, most used exercise (empty id)');
    assert.deepStrictEqual(charts, ['e1RM GymA|2|null', 'e1RM GymB|1|null'], 'one chart per gym');
    assert.ok(root.text.includes('Je Gym eine eigene Linie'), 'gyms are not comparable note');
    assert.ok(findAll(root, (e) => e.tag === 'option' && e.text.includes('Kniebeuge')).length === 1, 'exercise select');
    charts.length = 0; D.click(root, '4 Wochen');
    assert.ok(charts.every((c) => c.endsWith('|28')), 'zoom passes periodDays 28: ' + charts.join(','));
    const sel = findAll(root, (e) => e.tag === 'select' && e.attrs['aria-label'] === 'Übung')[0];
    sel.value = 'squat'; D.fire(sel, 'change', { target: sel }); await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls.includes('api_e1rmTrend:squat'), 'exercise change reloads');
    D.click(root, 'Einheiten'); assert.ok(!root.text.includes('Je Gym eine eigene Linie'), 'back to the list');
    calls.length = 0;
    const r2 = await boot({ view: 'trend' });
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(r2.text.includes('Je Gym eine eigene Linie'), 'deep link view=trend opens it');
    delete /** @type {any} */ (globalThis).TcChart;
  });

  await test('legacy rows (exercise granularity / no Session_ID) are read-only without an edit payload', () => {
    const legacy = { Set_ID: 'L1', Granularity: 'exercise', Session_ID: '', Date: '2026-11-08', Week_Start: '2026-11-06', Exercise_Typed: 'Squat', Sets_Count: 3, Weight_Raw: '62,5;52,5' };
    const h = HistoryCore.weekHistory([legacy], [], '2026-11-06');
    assert.strictEqual(h.sessions[0].editable, false);
    assert.strictEqual(h.sessions[0].exercises[0].sets[0].base, undefined);
    assert.strictEqual(h.sessions[0].exercises[0].sets[0].setsCount, 3);
  });

  await test('round trip: edit a past set twice through planBatch; the read shows only the latest row and lastLoad ignores the superseded ones', () => {
    const first = row({ Set_ID: 'S_orig', Op_ID: 'orig', Set_No: 1, Weight_Raw: '60', Reps: 8, RIR: 2, New_Device: false, Deviation: false });
    let all = [first];
    /** @param {string} opId @param {string} weight */
    const edit = (opId, weight) => {
      const base = HistoryCore.weekHistory(all, SESS, '2026-11-06').sessions[0].exercises[0].sets[0].base;
      const plan = ApiCore.planBatch([{ opId, type: 'set_edit', createdAt: ctx.nowIso, payload: { ...base, weightRaw: weight, reps: 9, rir: 1 } }],
        { opIds: {}, naturalKeys: [] }, ctx);
      assert.strictEqual(plan.results[0].status, 'acked', JSON.stringify(plan.results[0]));
      const rows = asObjects(plan, 'Sets'); assert.strictEqual(rows.length, 1);
      all = all.concat(rows);
      return rows[0];
    };
    const e1 = edit('op-e1', '62,5');
    assert.strictEqual(e1.Supersedes_ID, 'S_orig'); assert.strictEqual(e1.Date, '2026-11-07'); assert.strictEqual(e1.Week_Start, '2026-11-06');
    const e2 = edit('op-e2', '65');
    assert.strictEqual(e2.Supersedes_ID, 'S_op-e1', 'second edit targets the latest row, not the original');
    const sets = HistoryCore.weekHistory(all, SESS, '2026-11-06').sessions[0].exercises[0].sets;
    assert.deepStrictEqual(sets.map((/** @type {any} */ x) => [x.setId, x.weightRaw, x.reps, x.rir]), [['S_op-e2', '65', 9, 1]]);
    const ll = lastLoad({ rows: /** @type {any} */ (all), exerciseKey: 'EX_b', gym: 'GYM_x', exerciseMap: { EX_b: { Gym_Bound: false } } });
    assert.deepStrictEqual(ll.rows.map((/** @type {any} */ x) => x.Set_ID), ['S_op-e2']);
  });

  await test('client helpers: edit validation and payload', () => {
    const T = /** @type {any} */ (TcScreens).__test;
    assert.strictEqual(T.validateHistEdit({ weight: '', reps: '8', rir: '2' }).ok, false);
    assert.strictEqual(T.validateHistEdit({ weight: '60', reps: '8,5', rir: '2' }).ok, false);
    assert.strictEqual(T.validateHistEdit({ weight: '60', reps: '51', rir: '2' }).ok, false);
    assert.strictEqual(T.validateHistEdit({ weight: '60', reps: '8', rir: '' }).ok, false);
    assert.strictEqual(T.validateHistEdit({ weight: '60', reps: '8', rir: '6' }).ok, false);
    const v = T.validateHistEdit({ weight: ' 62,5 ', reps: '8', rir: '1,5' });
    assert.deepStrictEqual([v.ok, v.weightRaw, v.reps, v.rir], [true, '62,5', 8, 1.5]);
    assert.deepStrictEqual(T.histEditPayload({ setNo: 1, supersedesId: 'S_a' }, v), { setNo: 1, supersedesId: 'S_a', weightRaw: '62,5', reps: 8, rir: 1.5 });
    assert.strictEqual(T.histSetText({ status: 'done', weightRaw: '62,5', reps: 8, rir: 2 }), '62,5 × 8 @ RIR 2');
  });

  await test('Woche > Vergangene Einheiten: open a past session, correct a set twice, set_edit chain, nothing touches today', async () => {
    class El {
      /** @type {any[]} */ children = [];
      /** @type {Record<string,any>} */ attrs = {};
      /** @type {Record<string,any[]>} */ l = {};
      className = ''; disabled = false; value = ''; nodeType = 1;
      /** @param {string} tag */ constructor(tag) { this.tag = tag; }
      get firstChild() { return this.children[0] || null; }
      /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
      /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
      /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
      scrollIntoView() { /* noop */ }
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text)).join(' '); }
    }
    class Txt { text = ''; constructor(/** @type {string} */ t) { this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && (e.text.includes(s) || e.attrs['aria-label'] === s))[0]; assert.ok(b, 'button ' + s); b.l.click.forEach((/** @type {any} */ f) => f()); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    const base = { sessionId: 'SES-1', slotId: 'e1', date: '2026-11-07', setNo: 1, exerciseId: 'EX_b', exerciseTyped: 'Bankdrücken', role: 'work', exerciseOrder: 0, supersetGroup: '', round: null, newDevice: false, deviation: false, notes: '', substitutionOf: '', blockWeek: 4, supersedesId: 'S_orig' };
    const hist = { weekStart: '2026-11-06', sessions: [{ sessionId: 'SES-1', date: '2026-11-07', type: 'Push', gymId: 'GYM_sportpark', status: 'finished', editable: true,
      exercises: [{ slotId: 'e1', exerciseId: 'EX_b', name: 'Bankdrücken', order: 0, sets: [{ setId: 'S_orig', setNo: 1, status: 'done', role: 'work', weightRaw: '60', reps: 8, rir: 2, corrected: false, base }] }] },
    { sessionId: 'LEGACY-2026-11-08', date: '2026-11-08', type: '', gymId: '', status: '', editable: false, exercises: [{ slotId: '', exerciseId: '', name: 'Squat', order: null, sets: [{ setId: 'L1', setNo: null, status: 'done', role: '', weightRaw: '62,5;52,5', reps: null, rir: null, corrected: false, setsCount: 3 }] }] }] };
    const enq = /** @type {any[]} */ ([]); const calls = /** @type {string[]} */ ([]);
    /** @type {Record<string,string>} */ const store = {};
    const root = new El('div');
    /** @type {any} */ const c = {
      root, externalNav: true, shotOwnsBody: true, queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'op' + (enq.length + 1) }; enq.push({ t, p, opId: op.opId }); return op; }, pending: () => enq.length, rejected: () => [] },
      kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-12', banner: () => {}, $: () => null, bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null }),
      call: (/** @type {string} */ fn, /** @type {any} */ arg) => { calls.push(fn + ':' + arg); return Promise.resolve(fn === 'api_weekHistory' ? { ok: true, data: { ...hist, weekStart: arg } } : { ok: false, err: { code: 'X', msg: 'n' } }); },
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(c); } finally { globalThis.setInterval = realSI; }
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls.includes('api_weekHistory:2026-11-06'), 'reads the current week first: ' + calls.join(','));
    assert.ok(root.text.includes('07.11.2026 · Push · Sportpark'), 'session listed');
    click(root, '07.11.2026'); assert.ok(root.text.includes('60 × 8 @ RIR 2'));
    click(root, 'Satz 1 Bankdrücken ändern');
    const inputs = findAll(root, (e) => e.tag === 'input' && e.attrs.type !== 'search');
    const type = (/** @type {number} */ i, /** @type {string} */ v) => inputs[i].l.input.forEach((/** @type {any} */ f) => f({ target: { value: v } }));
    type(0, ''); click(root, 'Speichern'); assert.ok(root.text.includes('Gewicht fehlt'), 'invalid edit blocked'); assert.strictEqual(enq.length, 0);
    const inputs2 = findAll(root, (e) => e.tag === 'input' && e.attrs.type !== 'search'); inputs2[0].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '62,5' } }));
    click(root, 'Speichern');
    assert.strictEqual(enq.length, 1); assert.strictEqual(enq[0].t, 'set_edit');
    assert.deepStrictEqual([enq[0].p.supersedesId, enq[0].p.date, enq[0].p.sessionId, enq[0].p.weightRaw, enq[0].p.reps, enq[0].p.rir], ['S_orig', '2026-11-07', 'SES-1', '62,5', 8, 2]);
    assert.ok(root.text.includes('62,5 × 8 @ RIR 2') && root.text.includes('korrigiert'), 'optimistic update');
    click(root, 'Satz 1 Bankdrücken ändern');
    findAll(root, (e) => e.tag === 'input' && e.attrs.type !== 'search')[1].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '9' } }));
    click(root, 'Speichern');
    assert.strictEqual(enq[1].p.supersedesId, 'S_op1', 'second correction supersedes the first edit');
    assert.ok(!enq.some((e) => e.t === 'session_start' || e.t === 'session_finish' || e.t === 'set_log'), 'no session ops for a correction');
    click(root, '08.11.2026'); assert.ok(root.text.includes('Altdaten') && root.text.includes('schreibgeschützt'));
    assert.strictEqual(findAll(root, (e) => e.tag === 'button' && /ändern/.test(e.attrs['aria-label'] || '') && e.attrs['aria-label'].includes('Squat')).length, 0, 'legacy has no edit button');
    click(root, 'Vorherige Woche'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(calls.includes('api_weekHistory:2026-10-30'), 'week navigation reads the earlier week');
    const small = findAll(root, (e) => e.tag === 'button' && !/min-height:(4[4-9]|[5-9]\d)px|min-height:var\(--tc-btn-min\)/.test(e.attrs.style || ''));
    assert.strictEqual(small.length, 0, 'all buttons >= 44 px');
  });

  await test('Woche > Verlauf (D126): a server fallback week (fallbackWeekStart) is announced with a hint', async () => {
    const dom = require('./fake_dom.js');
    dom.install();
    const enq = /** @type {any[]} */ ([]);
    /** @type {Record<string,string>} */ const store = {};
    const root = new dom.El('div');
    /** @type {any} */ const c = {
      root, externalNav: true, shotOwnsBody: true, queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { const op = { opId: 'op' + (enq.length + 1) }; enq.push({ t, p, opId: op.opId }); return op; }, pending: () => enq.length, rejected: () => [] },
      kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-12', banner: () => {}, $: () => null, bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null }),
      call: (/** @type {string} */ fn, /** @type {any} */ arg) => Promise.resolve(fn === 'api_weekHistory' ? { ok: true, data: { weekStart: arg, sessions: [], requestedWeekStart: arg, fallbackWeekStart: '2026-10-30' } } : { ok: false, err: { code: 'X', msg: 'n' } }),
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(c); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(root.text.includes('neueste Woche mit Daten'), 'fallback hint visible, got: ' + root.text.slice(0, 500));
    assert.ok(root.text.includes('30.10.2026'), 'the fallback week start is named');
  });

  await test('retro: buildRetroOps -> ordered ops; alias hit maps, unknown stays unmapped; validation errors; date limits', () => {
    const T = /** @type {any} */ (TcScreens).__test;
    const form = (/** @type {any} */ o) => ({ date: '10.11.2026', type: 'Push', gym: 'GYM_x', min: '55', exs: [{ name: 'Bankdrücken', sets: [{ w: '60', r: '8', i: '2' }, { w: '62,5', r: '7', i: '1' }] }, { name: 'Neue Übung', sets: [{ w: '10', r: '12', i: '2' }] }], ...o });
    const rnd = () => 0.5;
    const r = T.buildRetroOps(form({}), '2026-11-12', { bankdrücken: 'EX_b' }, rnd);
    assert.ok(r.ok, r.err);
    assert.deepStrictEqual(r.ops.map((/** @type {any} */ o) => o.type), ['session_start', 'set_add', 'set_add', 'set_add', 'session_finish']);
    assert.strictEqual(r.ops[0].payload.date, '2026-11-10');
    assert.strictEqual(r.ops[1].payload.exerciseId, 'EX_b');
    assert.strictEqual(r.ops[3].payload.exerciseId, ''); assert.strictEqual(r.ops[3].payload.notes, 'unmapped');
    assert.strictEqual(r.ops[4].payload.retro, true);
    r.ops.forEach((/** @type {any} */ o, /** @type {number} */ i) => { const v = ApiCore.validateOp({ opId: 'o' + i, type: o.type, createdAt: ctx.nowIso, payload: o.payload }, schema); assert.ok(v.ok, o.type + ': ' + JSON.stringify(v)); });
    for (const [bad, re] of /** @type {Array<[any, RegExp]>} */ ([[{ date: '13.11.2026' }, /Zukunft/], [{ date: '01.01.2026' }, /zu weit/], [{ date: 'x' }, /Datum/], [{ type: '' }, /Einheitstyp/], [{ gym: 'a b' }, /Gym/],
      [{ min: '1.5' }, /Dauer/], [{ exs: [{ name: 'A', sets: [{ w: '60', r: '8', i: '' }] }] }, /RIR/], [{ exs: [{ name: '', sets: [{ w: '', r: '', i: '' }] }] }, /Mindestens/]])) {
      const x = T.buildRetroOps(form(bad), '2026-11-12', null, rnd); assert.ok(!x.ok && re.test(x.err), JSON.stringify(bad) + ' -> ' + x.err);
    }
  });

  await test('retro: FL-08 follow-up is skipped for a retro finish, kept for a normal one; the week read shows the stored sets', () => {
    const T = /** @type {any} */ (TcScreens).__test;
    const r = T.buildRetroOps({ date: '07.11.2026', type: 'Push', gym: 'GYM_x', min: '', exs: [{ name: 'Bankdrücken', sets: [{ w: '60', r: '8', i: '2' }] }] }, '2026-11-12', { bankdrücken: 'EX_b' }, () => 0.3);
    const ops = r.ops.map((/** @type {any} */ o, /** @type {number} */ i) => ({ opId: 'r' + i, type: o.type, createdAt: ctx.nowIso, payload: o.payload }));
    const plan = ApiCore.planBatch(ops, { opIds: {}, naturalKeys: [] }, ctx);
    assert.ok(plan.results.every((/** @type {any} */ x) => x.status === 'acked'), JSON.stringify(plan.results));
    assert.deepStrictEqual(ApiCore.finishedSessionIds(ops, plan.results), []);
    const normal = [{ opId: 'n1', type: 'session_finish', payload: { sessionId: 'SES-N', status: 'finished' } }];
    assert.deepStrictEqual(ApiCore.finishedSessionIds(normal, [{ opId: 'n1', status: 'acked' }]), ['SES-N']);
    const sets = asObjects(plan, 'Sets').map((/** @type {any} */ o) => ({ ...o, Granularity: 'set' }));
    const sess = asObjects(plan, 'Sessions');
    const h = HistoryCore.weekHistory(sets, sess, '2026-11-06');
    assert.strictEqual(h.sessions.length, 1);
    assert.deepStrictEqual([h.sessions[0].type, h.sessions[0].editable, h.sessions[0].exercises[0].sets[0].weightRaw], ['Push', true, '60']);
  });

  await test('retro: oldest allowed date and a 26-set session (2 batches) are accepted; an older retro never changes lastLoad of a newer set', () => {
    const T = /** @type {any} */ (TcScreens).__test;
    const oldest = '2026-05-15'; // Friday of 2026-11-12's week (2026-11-06) minus 26 weeks
    const sets = Array.from({ length: 26 }, () => ({ w: '60', r: '8', i: '2' }));
    const r = T.buildRetroOps({ date: '15.05.2026', type: 'Pull', gym: 'GYM_x', min: '60', exs: [{ name: 'Rudern', sets }] }, '2026-11-12', null, () => 0.4);
    assert.ok(r.ok, r.err); assert.strictEqual(r.ops.length, 28);
    const ops = r.ops.map((/** @type {any} */ o, /** @type {number} */ i) => ({ opId: 'q' + i, type: o.type, createdAt: ctx.nowIso, payload: o.payload }));
    const opIds = /** @type {Record<string, string>} */ ({});
    let sessions = 0, finished = 0, setRows = 0;
    for (let i = 0; i < ops.length; i += ApiCore.MAX_OPS) { // the queue sends slices of 20 in order
      const plan = ApiCore.planBatch(ops.slice(i, i + ApiCore.MAX_OPS), { opIds, naturalKeys: [] }, ctx);
      plan.results.forEach((/** @type {any} */ x) => { assert.strictEqual(x.status, 'acked', JSON.stringify(x)); opIds[x.opId] = 'done'; });
      sessions += (plan.appends.Sessions || []).length; setRows += (plan.appends.Sets || []).length; finished += plan.updates.length;
    }
    assert.deepStrictEqual([sessions, setRows, finished], [1, 26, 1]);
    assert.ok(oldest >= weekOf('2026-05-15'));
    const mk = (/** @type {string} */ id, /** @type {string} */ date, /** @type {string} */ w) => ({ Set_ID: id, Granularity: 'set', Date: date, Gym: 'GYM_x', Exercise_ID: 'EX_b', Set_No: 1, Weight_Raw: w });
    const rows = [mk('new', '2026-11-10', '80'), mk('retro', '2026-11-01', '50'), mk('retro-edit', '2026-11-02', '55')];
    const ll = lastLoad({ rows: /** @type {any} */ (rows), exerciseKey: 'EX_b', gym: 'GYM_x', exerciseMap: {} });
    assert.deepStrictEqual(ll.rows.map((/** @type {any} */ x) => x.Set_ID), ['new']);
  });

  await test('P9-P11: per-keystroke search keeps the input, sortable table (aria-sort, nulls last, numeric German order), view tabs, deep link', async () => {
    const D = require('./fake_dom.js'); D.install();
    const { findAll } = D;
    const T = /** @type {any} */ (TcScreens).__test;
    const rows = T.histRows([{ sessionId: 's1', date: '2026-11-07', type: 'Push', gymId: 'G', exercises: [{ name: 'Bankdrücken', sets: [{ setId: 'a', setNo: 1, weightRaw: '62,5', reps: 8, rir: 2 }, { setId: 'b', setNo: 10, weightRaw: '', reps: null, rir: null }, { setId: 'c', setNo: 2, weightRaw: '60', reps: 9, rir: null }] }] }]);
    assert.deepStrictEqual(rows.map((/** @type {any} */ r) => [r.setNo, r.kg, r.reps]), [[1, 62.5, 8], [10, null, null], [2, 60, 9]], 'flattened, German decimals parsed, blank -> null');
    const order = (/** @type {string} */ k, /** @type {string} */ d) => T.sortRows(rows, k, d).map((/** @type {any} */ r) => r.setNo);
    assert.deepStrictEqual(order('kg', 'asc'), [2, 1, 10], 'asc: nulls last');
    assert.deepStrictEqual(order('kg', 'desc'), [1, 2, 10], 'desc: nulls STILL last');
    assert.deepStrictEqual(order('setNo', 'asc'), [1, 2, 10], 'numeric order, not 1,10,2');
    assert.deepStrictEqual(T.sortRows([{ ex: 'Satz 10' }, { ex: 'Satz 2' }], 'ex', 'asc').map((/** @type {any} */ r) => r.ex), ['Satz 2', 'Satz 10'], 'localeCompare numeric');
    const hist = { weekStart: '2026-11-06', sessions: [
      { sessionId: 's1', date: '2026-11-07', type: 'Push', gymId: 'G', status: 'finished', editable: true, exercises: [{ slotId: 'e1', exerciseId: 'x', name: 'Bankdrücken', sets: [{ setId: 'a', setNo: 1, weightRaw: '62,5', reps: 8, rir: 2, base: {} }, { setId: 'c', setNo: 2, weightRaw: '60', reps: 9, rir: null, base: {} }] }] },
      { sessionId: 's2', date: '2026-11-08', type: 'LegsA', gymId: 'G', status: 'finished', editable: true, exercises: [{ slotId: 'e2', exerciseId: 'y', name: 'Kniebeuge', sets: [{ setId: 'd', setNo: 1, weightRaw: '100', reps: 5, rir: 1, base: {} }] }] }] };
    /** @param {any} deep */
    const boot = async (deep) => {
      const root = new D.El('div');
      /** @type {Record<string,string>} */ const store = {};
      /** @type {any} */ const c = { root, externalNav: true, shotOwnsBody: true, deep, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
        lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-11-12', banner: () => {}, $: () => null,
        bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null }), call: (/** @type {string} */ fn, /** @type {any} */ arg) => Promise.resolve(fn === 'api_weekHistory' ? { ok: true, data: { ...hist, weekStart: arg } } : { ok: false, err: { code: 'X', msg: 'offline' } }) };
      const real = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
      try { TcScreens.init(c); } finally { globalThis.setInterval = real; }
      /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
      return root;
    };
    const root = await boot(null);
    assert.ok(findAll(root, (e) => e.attrs.role === 'tablist').length === 1 && findAll(root, (e) => e.attrs.role === 'tab').length >= 2, 'view tabs');
    assert.strictEqual(findAll(root, (e) => e.attrs.role === 'tab' && e.attrs['aria-selected'] === 'true')[0].text.trim(), 'Einheiten');
    const search = findAll(root, (e) => e.tag === 'input' && e.attrs.type === 'search')[0];
    search.value = 'knie'; D.fire(search, 'input', { target: search });
    assert.ok(root.text.includes('08.11.2026') && !root.text.includes('07.11.2026'), 'filtered on input, without blur');
    assert.ok(findAll(root, (e) => e === search).length === 1, 'the SAME input node stays in the tree (focus and caret survive)');
    assert.ok(/(^|\D)1 Sätze/.test(root.text), 'count follows');
    search.value = ''; D.fire(search, 'input', { target: search });
    assert.ok(root.text.includes('07.11.2026') && root.text.includes('08.11.2026'));
    D.click(root, 'Tabelle');
    const th = (/** @type {string} */ k) => findAll(root, (e) => e.tag === 'th' && e.attrs['data-key'] === k)[0];
    assert.ok(th('kg') && th('kg').attrs['aria-sort'] === 'none', 'sortable header, not sorted yet');
    assert.strictEqual(th('date').attrs['aria-sort'], 'ascending', 'default sort: date ascending');
    const kgs = () => findAll(root, (e) => e.tag === 'td' && e.attrs['data-key'] === 'kg').map((e) => e.text.trim());
    D.click(root, 'kg'); assert.strictEqual(th('kg').attrs['aria-sort'], 'ascending'); assert.deepStrictEqual(kgs(), ['60', '62,5', '100']);
    D.click(root, 'kg'); assert.strictEqual(th('kg').attrs['aria-sort'], 'descending'); assert.deepStrictEqual(kgs(), ['100', '62,5', '60']);
    assert.ok(/[▲▼]/.test(th('kg').text), 'arrow in the header');
    assert.strictEqual(findAll(root, (e) => e.tag === 'button' && !/min-height:(4[4-9]|[5-9]\d)px|min-height:var\(--tc-btn-min\)/.test(e.attrs.style || '')).length, 0, 'all buttons >= 44 px');
    const r2 = await boot({ view: 'tabelle' });
    assert.ok(findAll(r2, (e) => e.tag === 'th').length > 3, 'deep link view=tabelle opens the table');
  });

  console.log(failed ? failed + ' FAILED' : 'all history tests ok');
  process.exit(failed ? 1 : 0);
})();
