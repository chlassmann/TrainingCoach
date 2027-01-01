// @ts-check
'use strict';
/**
 * MIG-32 tests: ScreensCore (server pure logic: Woche view, body_week validation/row), client mirrors (drift), fake-DOM smoke of TcScreens.
 * Usage: node tests/client_screens.js
 */
const assert = require('assert');
const ScreensCore = require('../server/screens_core.js');
const TcScreens = require('../client/screens.js');
const { weekOf } = require('../rules/volumeWeek.js');
const { volumeAllWeeks } = require('../rules/volumeAdapter.js');
const T = /** @type {any} */ (TcScreens).__test;
const EXPECTED_GROUP_NAMES = { Chest: 'Brust', Back: 'Rücken', 'Side Delts': 'Seitliche Schulter', 'Rear Delts': 'Hintere Schulter', Biceps: 'Bizeps', Triceps: 'Trizeps', Quads: 'Quadrizeps', Hamstrings: 'Beinbeuger', Glutes: 'Gesäß', Calves: 'Waden' };
const GROUPS = Object.entries(EXPECTED_GROUP_NAMES).map(([Muscle, Name_DE], i) => ({ Muscle, Name_DE, Core: 'TRUE', Display_Order: String(i + 1) }));

let failed = 0;
/** @param {string} name @param {() => Promise<void>|void} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const PARAMS = { 'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'session.group_cap': 11, 'cap.week.calves': 8, 'hard_set.max_rir': 4, 'indirect.weight': 0.5 };
const NOW = '2026-11-10T10:00:00.000Z';
const ctxPlan = { weekOf, nowIso: NOW };

(async () => {
  // ---------- Woche view ----------
  await test('weekVolumeView: corridor bands, calves cap without lower bound, sessionMax, partial flag', () => {
    const v = ScreensCore.weekVolumeView({
      volume: { byGroup: { Chest: 14, Back: 9, Side_X: 0, Triceps: 21, Calves: 0, Quads: 4.5 }, bySession: { '2026-11-06': { Chest: 6, Quads: 4.5 }, '2026-11-07': { Chest: 8 } }, unmapped: ['Foo'] },
      params: PARAMS, groups: GROUPS, weekStart: '2026-11-06', asOf: '2026-11-10' });
    const g = (/** @type {string} */ n) => /** @type {any} */ (v.groups.find((x) => x.group === n));
    assert.strictEqual(g('Chest').status, 'in_target'); assert.deepStrictEqual(g('Chest').corridor, [10, 12, 16, 20]); assert.strictEqual(g('Chest').sessionMax, 8);
    assert.strictEqual(g('Back').status, 'below'); assert.strictEqual(g('Triceps').status, 'above');
    assert.strictEqual(g('Calves').status, 'ok'); assert.strictEqual(g('Calves').corridor, null); assert.strictEqual(g('Calves').cap, 8);
    assert.strictEqual(v.partial, true); assert.strictEqual(v.weekEnd, '2026-11-12'); assert.strictEqual(v.unmappedCount, 1);
    assert.strictEqual(ScreensCore.weekVolumeView({ volume: { byGroup: {} }, params: PARAMS, weekStart: '2026-11-06', asOf: '2026-11-13' }).partial, false);
    assert.strictEqual(ScreensCore.groupStatus(9, { targetMin: 12, targetMax: 16, okMin: 10, okMax: 20, cap: 8 }), 'over_cap');
  });

  await test('Woche equals the MIG-23 adapter output (volumeAllWeeks) for the week, incl. superseded + unmapped + RIR 5 exclusion', () => {
    const t = (/** @type {any[]} */ rows) => rows;
    const tables = {
      Sets: t([['Set_ID', 'Granularity', 'Date', 'Exercise_ID', 'Exercise_Typed', 'Sets_Count', 'Role', 'Status', 'RIR', 'Supersedes_ID', 'Week_Start'],
        ['a', 'set', '2026-11-06', 'EX_bench', '', 1, 'work', 'done', 2, '', ''], ['b', 'set', '2026-11-06', 'EX_bench', '', 1, 'work', 'done', 1, '', ''],
        ['b2', 'set', '2026-11-06', 'EX_bench', '', 1, 'work', 'done', 2, 'b', ''], ['c', 'set', '2026-11-07', 'EX_bench', '', 1, 'work', 'done', 5, '', ''],
        ['d', 'set', '2026-11-07', '', 'Mystery Machine', 1, 'work', 'done', 2, '', ''], ['e', 'set', '2026-11-05', 'EX_bench', '', 1, 'work', 'done', 2, '', '']]),
      ExerciseAlias: t([['Alias_Norm', 'Exercise_ID']]),
      ExerciseMuscle: t([['Exercise_ID', 'Muscle', 'Role'], ['EX_bench', 'Chest', 'direct'], ['EX_bench', 'Triceps', 'indirect']]),
      RuleParams: t([['Param_ID', 'Value', 'Status'], ['hard_set.max_rir', 4, 'active'], ['indirect.weight', 0.5, 'active']]),
    };
    const all = volumeAllWeeks(tables);
    const { buildVolumeInput } = require('../rules/volumeAdapter.js');
    const { volumeWeek } = require('../rules/volumeWeek.js');
    const vi = buildVolumeInput(tables);
    const vw = volumeWeek({ rows: vi.rows, aliasMap: vi.aliasMap, exerciseMap: vi.exerciseMap, weekStart: '2026-11-06' }, vi.params);
    const view = ScreensCore.weekVolumeView({ volume: vw, params: PARAMS, groups: GROUPS, weekStart: '2026-11-06', asOf: '2026-11-10' });
    for (const [grp, val] of Object.entries(all.weeks['2026-11-06'])) assert.strictEqual(view.groups.find((x) => x.group === grp)?.frac, Math.round(val * 10) / 10, grp);
    assert.strictEqual(view.groups.find((x) => x.group === 'Chest')?.frac, 2); // a + b2 (b superseded, c RIR 5 excluded)
    assert.strictEqual(view.groups.find((x) => x.group === 'Triceps')?.frac, 1);
    assert.deepStrictEqual(view.unmapped, ['Mystery Machine']);
  });

  // ---------- body_week ----------
  const base = () => ({ weekStart: '2026-11-06', weights: [82.4, '82,1', 82.6, 82.2, '', 82.3, 82.0], waist: 84, arm: 36, thigh: 58, kcalAvg: 2500, proteinAvg: 170, photo: false, note: '' });
  /** @param {any} pl @param {any} [prev] */
  const val = (pl, prev) => ScreensCore.validateBodyWeek(pl, { prev: prev || null, weekOf, todayIso: '2026-11-10' });

  await test('validateBodyWeek: happy path normalises German decimals, keeps blank day as null', () => {
    const r = /** @type {any} */ (val(base()));
    assert.ok(r.ok); assert.deepStrictEqual(r.p.weights, [82.4, 82.1, 82.6, 82.2, null, 82.3, 82.0]); assert.strictEqual(r.p.source, 'manual'); assert.strictEqual(r.p.date, '2026-11-10');
  });
  await test('validateBodyWeek: hard rejects (30-200 kg, non-Friday week, >7 weights, junk, empty package, bad source)', () => {
    assert.ok(!val({ ...base(), weights: [29.9] }).ok); assert.ok(!val({ ...base(), weights: [200.1] }).ok); assert.ok(val({ ...base(), weights: [30], confirm: true }).ok && val({ ...base(), weights: [200], confirm: true }).ok);
    assert.ok(!val({ ...base(), weekStart: '2026-11-07' }).ok); assert.ok(!val({ ...base(), weights: new Array(8).fill(80) }).ok);
    assert.ok(!val({ ...base(), weights: ['abc'] }).ok); assert.ok(!val({ ...base(), waist: 'x' }).ok); assert.ok(!val({ ...base(), kcalAvg: 2500.5 }).ok);
    assert.ok(!val({ weekStart: '2026-11-06', weights: [] }).ok); assert.ok(!val({ ...base(), source: 'photo' }).ok);
    const r = /** @type {any} */ (val({ ...base(), weights: [20] })); assert.strictEqual(r.err.code, 'VALIDATION'); assert.ok(!r.err.confirmable);
  });
  await test('validateBodyWeek: plausibility is confirmable (1.5 kg jump, 3 cm jump, kcal, protein) and confirm:true saves', () => {
    const prev = { weekStart: '2026-10-30', weights: [80, 80.2], mean: 80.1, count: 2, waist: 80, arm: 35, thigh: 57 };
    const r = /** @type {any} */ (val({ ...base(), weights: [82.0], kcalAvg: 1400, proteinAvg: 301 }, prev));
    assert.ok(!r.ok && r.err.confirmable === true); assert.strictEqual(r.err.reasons.length, 4); // weight +1.8, waist +4, kcal 1400, protein 301
    assert.ok(val({ ...base(), weights: [82.0], kcalAvg: 1400, proteinAvg: 301, confirm: true }, prev).ok);
  });
  await test('validateBodyWeek: each plausibility rule alone, boundaries are not flagged', () => {
    const prev = { weekStart: '2026-10-30', weights: [80], mean: null, count: 1, waist: 80, arm: 35, thigh: 57 };
    const only = (/** @type {any} */ o) => /** @type {any} */ (val({ weekStart: '2026-11-06', weights: [80.5], ...o }, prev));
    assert.ok(only({}).ok); assert.ok(only({ weights: [81.5] }).ok); assert.ok(!only({ weights: [81.6] }).ok); assert.ok(only({ weights: [78.5] }).ok); assert.ok(!only({ weights: [78.4] }).ok);
    assert.ok(only({ waist: 83 }).ok); assert.ok(!only({ waist: 83.1 }).ok); assert.ok(only({ kcalAvg: 1500 }).ok && only({ kcalAvg: 6000 }).ok); assert.ok(!only({ kcalAvg: 1499 }).ok && !only({ kcalAvg: 6001 }).ok);
    assert.ok(only({ proteinAvg: 300 }).ok); assert.ok(!only({ proteinAvg: 301 }).ok);
    assert.ok(only({ kcalAvg: 1499, confirm: true }).ok);
    assert.ok(!only({ weights: [80, 81.6] }).ok, 'consecutive weigh-ins inside the week are compared too');
  });
  await test('planBodyWeek: row matches BodyMetrics columns, supersedes current row, mean needs 4 weigh-ins, delta vs previous mean', () => {
    const cols = /** @type {any} */ (require('../schema/tabs.json')).tabs.find((/** @type {any} */ t) => t.tab === 'BodyMetrics').columns.map((/** @type {any} */ c) => c.name);
    const cur = { weekStart: '2026-11-06', days: {}, dayIds: { '2026-11-06': 'B_old' }, metricId: 'B_old' };
    const r = /** @type {any} */ (ScreensCore.planBodyWeek('op1', base(), { prev: null, current: cur, currentMetricId: 'B_old', prevMean: 82 }, ctxPlan));
    assert.ok(r.ok); assert.strictEqual(r.rows.length, 6); // one flat row per day with a value (the blank day is dropped)
    assert.deepStrictEqual(Object.keys(r.rows[0]).sort(), [...cols].sort());
    assert.strictEqual(r.rows[0].ID, 'B_op1_20261106'); assert.strictEqual(r.rows[0].Date, '2026-11-06');
    assert.strictEqual(r.rows[0].Weight, 82.4); assert.ok(!r.rows.some((/** @type {any} */ x) => x.Date === '2026-11-10'), 'blank day has no row');
    assert.strictEqual(r.merged.mean, 82.27); assert.strictEqual(r.stored.computed.verdict, 'ok'); assert.strictEqual(r.stored.computed.deltaPct, 0.33);
    const few = /** @type {any} */ (ScreensCore.planBodyWeek('op2', { ...base(), weights: [82, 82.1, 82.2] }, {}, ctxPlan));
    assert.strictEqual(few.merged.mean, null); assert.strictEqual(few.stored.computed.verdict, 'insufficient_data'); assert.strictEqual(few.rows[0].ID, 'B_op2_20261106');
    assert.ok(!ScreensCore.planBodyWeek('op4', { ...base(), weights: [10] }, {}, ctxPlan).ok);
  });
  await test('latestBodyWeeks / bodyState: one row per day (last row per Date wins), newest week first, prev + current', () => {
    const rows = [
      { ID: 'B1_20261030', Date: '2026-10-30', Weight: 80 },
      { ID: 'B2_20261109', Date: '2026-11-09', Weight: 81 },
      { ID: 'B3_20261106', Date: '2026-11-06', Weight: 82 },
      { ID: 'B3_20261107', Date: '2026-11-07', Weight: 82 },
      { ID: 'B3_20261107b', Date: '2026-11-07', Weight: 82.5 }]; // re-save of the same day: last row wins
    const w = ScreensCore.latestBodyWeeks(rows);
    assert.deepStrictEqual(w.map((x) => x.weekStart), ['2026-11-06', '2026-10-30']);
    assert.deepStrictEqual(w[0].weights, [82, 82.5, null, 81, null, null, null]);
    const s = ScreensCore.bodyState(w, '2026-11-06');
    assert.strictEqual(s.prevWeighIn, 80); assert.strictEqual(s.prevMean, null); assert.strictEqual(s.prevWeekLastWeight, 80); assert.strictEqual(s.history.length, 2);
    assert.strictEqual(ScreensCore.bodyState(w, '2026-11-13').currentMetricId, null);
  });

  // ---------- drift: client mirrors vs server core ----------
  await test('drift: client groupStatus == ScreensCore.groupStatus on a value grid (with and without cap)', () => {
    for (const cap of [null, 8]) for (let v = 0; v <= 26; v += 0.5) {
      const c = { targetMin: 12, targetMax: 16, okMin: 10, okMax: 20, cap };
      assert.strictEqual(T.groupStatus(v, c), ScreensCore.groupStatus(v, c), 'v=' + v + ' cap=' + cap);
    }
  });
  await test('drift: client checkBody agrees with validateBodyWeek (errors block, reasons = confirmable)', () => {
    const prev = { weekStart: '2026-10-30', weights: [80], mean: null, count: 1, waist: 80, arm: 35, thigh: 57 };
    const cases = [base(), { ...base(), weights: [29, 80] }, { ...base(), weights: [82], waist: 90 }, { ...base(), kcalAvg: 1000 }, { ...base(), proteinAvg: 350 }, { ...base(), weights: ['x'] },
      { ...base(), weights: [80.5, 82.2] }, { ...base(), waist: 83, arm: 38.1 }, { weekStart: '2026-11-06', weights: [], waist: '', arm: '', thigh: '', kcalAvg: '', proteinAvg: '' }];
    for (const c of cases) {
      const cl = T.checkBody({ weights: c.weights, waist: c.waist, arm: c.arm, thigh: c.thigh, kcal: c.kcalAvg, protein: c.proteinAvg }, prev);
      const sv = /** @type {any} */ (val(c, prev));
      if (cl.empty) assert.ok(!sv.ok && !sv.err.confirmable, 'empty');
      else if (cl.errors.length) assert.ok(!sv.ok && !sv.err.confirmable, JSON.stringify(c));
      else if (cl.reasons.length) assert.ok(!sv.ok && sv.err.confirmable && sv.err.reasons.length === cl.reasons.length, JSON.stringify(c));
      else assert.ok(sv.ok, JSON.stringify(c) + JSON.stringify(sv));
    }
  });
  await test('drift: weekOfIso fallback == rules weekOf; group labels', () => {
    for (const d of ['2026-11-05', '2026-11-06', '2026-11-07', '2026-11-12', '2026-11-13', '2026-01-01', '2024-02-29']) assert.strictEqual(T.weekOfIso(d), weekOf(d), d);
    assert.deepStrictEqual(T.GROUP_NAMES, EXPECTED_GROUP_NAMES);
  });
  await test('weekFromBootstrap: offline fallback from bootstrap weekVolume, calves capped, D19 count', () => {
    const w = T.weekFromBootstrap({ weekVolume: { Chest: 13, Calves: 9 }, params: PARAMS, unmapped: ['A', 'B'] }, '2026-11-06');
    assert.strictEqual(w.unmappedCount, 2); assert.strictEqual(w.groups.find((/** @type {any} */ g) => g.group === 'Chest').status, 'in_target');
    assert.strictEqual(w.groups.find((/** @type {any} */ g) => g.group === 'Calves').status, 'over_cap'); assert.strictEqual(T.weekFromBootstrap(null, 'x'), null);
  });

  // ---------- D179: Wochenplan-Popup (model of the api_weekPlan answer) ----------
  await test('weekPlanModel: per-day blocks with type, gym, minutes, exercise lines; past/logged flags; week warnings', () => {
    const data = {
      weekStart: '2026-11-06', weekEnd: '2026-11-12',
      warnings: [{ code: 'week_gap_open', msg: 'Triceps: keine geplante Einheit der Restwoche deckt diese Muskelgruppe — 12 Sätze bleiben offen' }],
      days: [
        { date: '2026-11-06', dow: 5, type: 'Pull', gymId: 'GYM_elz', minutes: 60, past: true, logged: true, estMin: 55, source: 'weekplan',
          exercises: [{ name: 'Lat Pulldown', sets: 3 }, { name: 'Biceps Curl + Face Pull', sets: 4, superset: true }] },
        { date: '2026-11-07', dow: 6, type: 'LegsA', gymId: 'GYM_elz', minutes: 75, past: false, logged: false, estMin: 70, source: 'weekplan',
          exercises: [{ name: 'Leg Press', sets: 5 }, { name: 'Calf Raise', sets: 3, unavailable: true }] },
        { date: '2026-11-08', dow: 0, type: '', gymId: '', minutes: 0, past: false, logged: false, warnings: [{ msg: 'Gym fehlt' }] }
      ]
    };
    const m = T.weekPlanModel(data);
    assert.strictEqual(m.title, 'Wochenplan 06.11.2026 – 12.11.2026');
    assert.deepStrictEqual(m.warnings, ['Triceps: keine geplante Einheit der Restwoche deckt diese Muskelgruppe — 12 Sätze bleiben offen', '2026-11-08: Gym fehlt']);
    assert.strictEqual(m.days.length, 3);
    assert.strictEqual(m.days[0].head, 'Fr 06.11.2026 · Pull');
    assert.strictEqual(m.days[0].sub, 'Elz · 60 Min · bereits trainiert');
    assert.deepStrictEqual(m.days[0].lines, ['Lat Pulldown · 3 Sätze', 'Biceps Curl + Face Pull · 4 Sätze (Supersatz)']);
    assert.strictEqual(m.days[0].past, true); assert.strictEqual(m.days[0].logged, true);
    assert.strictEqual(m.days[1].head, 'Sa 07.11.2026 · LegsA');
    assert.ok(m.days[1].sub.includes('geschätzt 70 Min'));
    assert.deepStrictEqual(m.days[1].lines, ['Leg Press · 5 Sätze', 'Calf Raise · 3 Sätze [nicht verfügbar]']);
    assert.strictEqual(m.days[2].head, 'So 08.11.2026 · Einheit');
    assert.deepStrictEqual(m.days[2].lines, []);
    assert.deepStrictEqual(T.weekPlanModel(null), { title: 'Wochenplan', warnings: [], days: [] });
  });

  await test('D179 Woche view renders the "Wochenplan" button (opens the week-plan popup)', async () => {
    const R = /** @type {any} */ (globalThis);
    class El { constructor(/** @type {string} */ tag) { this.tag = tag; this.children = /** @type {any[]} */ ([]); this.attrs = /** @type {any} */ ({}); this.className = ''; this.nodeType = 1; }
      get firstChild() { return this.children[0] || null; } appendChild(/** @type {any} */ c) { this.children.push(c); return c; } removeChild(/** @type {any} */ c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      setAttribute(/** @type {string} */ k, /** @type {any} */ v) { this.attrs[k] = v; } addEventListener() { /* noop */ } get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text)).join(' '); } }
    class Txt { constructor(/** @type {string} */ t) { this.text = t; } }
    R.document = { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) };
    const root = new El('div'); /** @type {Record<string,string>} */ const store = /** @type {any} */ ({});
    const ctx = { root, externalNav: true, queue: { pending: () => 0, enqueue: () => ({ opId: 'x' }), rejected: () => [] }, kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null, bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null }),
      call: (/** @type {string} */ fn) => Promise.resolve(fn === 'api_weekPlan' ? { ok: true, data: { weekStart: '2026-11-06', weekEnd: '2026-11-12', warnings: [], days: [] } } : { ok: false, err: { code: 'X', msg: 'n' } }) };
    const realSI = globalThis.setInterval; R.setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSI; }
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
    assert.ok(root.text.includes('Wochenplan') && root.text.includes('Aktualisieren'), 'week-plan button next to refresh: ' + root.text.slice(0, 120));
  });

  // ---------- MIG-43 proposal inbox (German view model + Woche rendering) ----------
  await test('inboxModel: German verdict, findings, re-plan line; reject is not offered; report is read-only; no English words', () => {
    const base = { id: 'PR_1', kind: 'daily_plan', summary: 'Tagesplan 2026-11-12', passed: true, warnings: [], isRevision: false, readOnly: false, acceptable: true, replan: '', report: null };
    const rev = (/** @type {any} */ o) => ({ state: 'done', verdict: 'accept', findings: [], summary_de: '', offered: true, downgraded: false, ...o });
    const m = (/** @type {any} */ o) => T.inboxModel({ ...base, ...o });
    assert.ok(m({ review: rev({}) }).reviewLine.includes('ohne Einwand'));
    const rj = m({ review: rev({ verdict: 'reject', offered: false, findings: [{ rule: 'P3', severity: 'blocker', where: 'Bankdrücken', fix: 'Satzzahl senken' }] }), acceptable: false });
    assert.ok(rj.reviewLine.includes('unbrauchbar') && rj.acceptLine === '' && !('canAccept' in rj));
    assert.ok(!m({ review: rev({ verdict: '' }) }).reviewLine.includes('ohne Einwand'), 'done without a verdict is not shown as approved');
    assert.strictEqual(rj.findings[0], 'Blocker: Bankdrücken (P3) – Satzzahl senken');
    const rv = (/** @type {string} */ replan) => m({ review: rev({ verdict: 'revise' }), replan });
    assert.ok(rv('running').replanLine.includes('wird erstellt') && rv('queued').replanLine.includes('eingeplant') && rv('none').replanLine.includes('eingeplant'));
    assert.ok(rv('done').replanLine.includes('liegt bereit') && rv('failed').replanLine.includes('nicht erstellt'));
    assert.strictEqual(m({ review: rev({ verdict: 'revise' }), replan: '', isRevision: true }).replanLine, '');
    assert.ok(m({ review: { state: 'queued' } }).reviewLine.includes('steht aus'));
    assert.ok(m({ review: { state: 'skipped_hard_fail' } }).reviewLine.includes('Nicht geprüft'));
    const rp = m({ kind: 'report', readOnly: true, acceptable: false, review: { state: 'not_needed' }, report: { weekStart: '2026-11-06', weekEnd: '2026-11-12', highlights: ['Rücken im Korridor'], recommendations: [{ type: 'deload_ask', target: 'Gesamt', rationale: 'Readiness C', needsUser: true }], nutrition: { gain: 0.2, within: true }, missing: ['BodyMetrics'] } });
    assert.ok(rp.acceptLine.includes('Nur zur Ansicht')); assert.ok(rp.title.startsWith('Wochenreview') && rp.title.includes('06.11.2026'));
    assert.ok(rp.reportLines.some((/** @type {string} */ l) => l.includes('Deload erwägen') && l.includes('Entscheidung nötig')) && rp.reportLines.some((/** @type {string} */ l) => l.includes('0,2 kg')) && rp.reportLines.some((/** @type {string} */ l) => l.includes('BodyMetrics')));
    const all = JSON.stringify([rj, rv('done'), rp]);
    assert.ok(!/\b(accept|revise|reject|queued|running|major|minor)\b/i.test(all), 'no raw English state words in the copy');
  });

  await test('Woche shows the inbox: review verdict + findings, no accept button for a reject, report without any button', async () => {
    const R = /** @type {any} */ (globalThis);
    class El { constructor(/** @type {string} */ tag) { this.tag = tag; this.children = /** @type {any[]} */ ([]); this.attrs = /** @type {any} */ ({}); this.className = ''; this.nodeType = 1; }
      get firstChild() { return this.children[0] || null; } appendChild(/** @type {any} */ c) { this.children.push(c); return c; } removeChild(/** @type {any} */ c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      setAttribute(/** @type {string} */ k, /** @type {any} */ v) { this.attrs[k] = v; } addEventListener() { /* noop */ } get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text)).join(' '); } }
    class Txt { constructor(/** @type {string} */ t) { this.text = t; } }
    R.document = { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) };
    const item = (/** @type {any} */ o) => ({ id: 'P', kind: 'daily_plan', summary: 'Tagesplan', passed: true, warnings: [], isRevision: false, readOnly: false, acceptable: true, replan: '', report: null, review: { state: 'not_needed' }, ...o });
    const items = [item({ id: 'PR_rej', acceptable: false, review: { state: 'done', verdict: 'reject', offered: false, findings: [{ rule: 'P3', severity: 'blocker', where: 'Bankdrücken', fix: 'Satzzahl senken' }], summary_de: 'Unbrauchbar.' } }),
      item({ id: 'PR_rev', review: { state: 'done', verdict: 'revise', offered: true, findings: [], summary_de: 'Nachbessern.' }, replan: 'running' }),
      item({ id: 'PR_w', kind: 'report', readOnly: true, acceptable: false, report: { weekStart: '2026-11-06', weekEnd: '2026-11-12', highlights: ['Rücken im Korridor'], recommendations: [], nutrition: null, missing: [] } })];
    const root = new El('div'); /** @type {Record<string,string>} */ const store = /** @type {any} */ ({});
    const ctx = { root, externalNav: true, queue: { pending: () => 0, enqueue: () => ({ opId: 'x' }), rejected: () => [] }, kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null, bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null }),
      call: (/** @type {string} */ fn) => Promise.resolve(fn === 'api_listProposals' ? { ok: true, data: { items } } : { ok: false, err: { code: 'X', msg: 'n' } }) };
    const realSI = globalThis.setInterval; R.setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSI; }
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
    const txt = root.text;
    assert.ok(txt.includes('Vorschläge') && txt.includes('unbrauchbar') && txt.includes('Bankdrücken') && !txt.includes('Nicht zur Übernahme'), 'reject shown');
    assert.ok(txt.includes('Nachbesserung empfohlen') && txt.includes('wird erstellt'), 'revise + re-plan running');
    assert.ok(txt.includes('Wochenreview') && txt.includes('Rücken im Korridor') && txt.includes('Nur zur Ansicht'), 'report read-only');
    /** @param {any} n @param {any[]} out */ const btns = (n, out = []) => { if (n instanceof El) { if (n.tag === 'button') out.push(n.text); n.children.forEach((/** @type {any} */ c) => btns(c, out)); } return out; };
    assert.ok(!btns(root).some((/** @type {string} */ t) => /übernehmen|annehmen|ablehnen/i.test(t)), 'no accept/decline buttons for reject or report');
    assert.ok(txt.includes('Handlungsbedarf') && txt.includes('nicht freigegeben'), 'action card in plain language');
    assert.ok(txt.indexOf('Sätze je Muskelgruppe') < txt.indexOf('Handlungsbedarf') && txt.indexOf('Handlungsbedarf') < txt.indexOf('Vorschläge und Prüfungen'), 'week overview first, then action, then collapsed details');
    /** @param {any} n @returns {boolean} */ const hasDetails = (n) => n instanceof El && (n.tag === 'details' || n.children.some(hasDetails));
    assert.ok(hasDetails(root), 'inbox history collapsed in <details>');
  });

  await test('inbox starts independent requests concurrently and ignores stale proposals', async () => {
    const R = /** @type {any} */ (globalThis);
    class El {
      constructor() { this.children = /** @type {any[]} */ ([]); this.nodeType = 1; }
      get firstChild() { return this.children[0] || null; }
      appendChild(/** @type {any} */ c) { this.children.push(c); return c; }
      removeChild(/** @type {any} */ c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      setAttribute() {} addEventListener() {}
    }
    R.document = { createElement: () => new El(), createTextNode: (/** @type {string} */ t) => ({ nodeType: 3, textContent: t }) };
    /** @type {Array<(value:any)=>void>} */ const proposals = [];
    /** @type {string[]} */ const calls = [];
    /** @type {Record<string,string>} */ const store = {};
    const ctx = { root: new El(), externalNav: true, queue: { pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => store[k] || null, lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null, bootstrap: () => ({ weekVolume: {}, params: PARAMS }),
      call: (/** @type {string} */ fn) => {
        calls.push(fn);
        if (fn === 'api_listProposals') return new Promise((resolve) => proposals.push(resolve));
        if (fn === 'api_exerciseOptions') return Promise.resolve({ ok: true, data: {} });
        return Promise.resolve({ ok: false, err: { code: 'X' } });
      } };
    const interval = globalThis.setInterval; R.setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = interval; }
    assert.ok(calls.includes('api_listProposals') && calls.includes('api_exerciseOptions'), 'options start without waiting for proposals');
    /** @type {any} */ (TcScreens).showTab('woche');
    assert.ok(proposals.length >= 2, 'switching tabs starts a newer request');
    proposals[proposals.length - 1]({ ok: true, data: { items: [{ id: 'new' }] } });
    await Promise.resolve();
    proposals[0]({ ok: true, data: { items: [{ id: 'old' }] } });
    await Promise.resolve();
    assert.ok(Object.values(store).some((value) => value.includes('"new"')), 'new result is cached');
    assert.ok(!Object.values(store).some((value) => value.includes('"old"')), 'stale result does not replace it');
  });

  await test('D164/D165: a pending plan shows its Inhalt plus KI-Prüfung and Anpassen … (accept present)', async () => {
    const R = /** @type {any} */ (globalThis);
    class El { constructor(/** @type {string} */ tag) { this.tag = tag; this.children = /** @type {any[]} */ ([]); this.attrs = /** @type {any} */ ({}); this.className = ''; this.nodeType = 1; }
      get firstChild() { return this.children[0] || null; } appendChild(/** @type {any} */ c) { this.children.push(c); return c; } removeChild(/** @type {any} */ c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      setAttribute(/** @type {string} */ k, /** @type {any} */ v) { this.attrs[k] = v; } addEventListener() { /* noop */ } get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text)).join(' '); } }
    class Txt { constructor(/** @type {string} */ t) { this.text = t; } }
    R.document = { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) };
    const items = [{ id: 'PR_plan', kind: 'daily_plan', summary: 'Tagesplan 2026-11-12', passed: true, warnings: [], isRevision: false, readOnly: false, acceptable: true, replan: '', report: null,
      review: { state: 'not_needed', verdict: '', findings: [] }, decide: ['accept', 'defer', 'decline'], rev: 1, deferred: false,
      content: ['3× EX_curl · 10-12 Wdh. @ RIR 2', 'geschätzt 58 Min.'], planDate: '2026-11-12' }];
    const root = new El('div'); /** @type {Record<string,string>} */ const store = /** @type {any} */ ({});
    const calls = /** @type {any[]} */ ([]);
    const ctx = { root, externalNav: true, queue: { pending: () => 0, enqueue: () => ({ opId: 'x' }), rejected: () => [] }, kick: () => Promise.resolve(), lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null, bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null }),
      call: (/** @type {string} */ fn) => { calls.push(fn); return Promise.resolve(fn === 'api_listProposals' ? { ok: true, data: { items } } : { ok: false, err: { code: 'X', msg: 'n' } }); } };
    const realSI = globalThis.setInterval; R.setInterval = () => 0; const realST = globalThis.setTimeout; R.setTimeout = (/** @type {any} */ _f) => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSI; globalThis.setTimeout = realST; }
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
    const txt = root.text;
    assert.ok(txt.includes('Inhalt (2)') && txt.includes('EX_curl') && txt.includes('58 Min.'), 'D164: the proposal content is visible before deciding');
    /** @param {any} n @param {any[]} out */ const btns = (n, out = []) => { if (n instanceof El) { if (n.tag === 'button') out.push(n.text); n.children.forEach((/** @type {any} */ c) => btns(c, out)); } return out; };
    assert.ok(btns(root).includes('KI-Prüfung'), 'D165: manual review trigger');
    assert.ok(btns(root).includes('Anpassen …'), 'D164: prompt adjust entry');
    assert.ok(btns(root).includes('Übernehmen'), 'D159: the plan draft can be accepted (user report: only Verwerfen)');
  });

  await test('decisionButtons/decideMessage: buttons follow server item.decide; German messages for every error code', () => {
    assert.deepStrictEqual(T.decisionButtons({ decide: ['decline', 'accept', 'defer'] }).map((/** @type {any} */ b) => b.label), ['Übernehmen', 'Später', 'Verwerfen']);
    assert.deepStrictEqual(T.decisionButtons({ decide: ['decline'] }).map((/** @type {any} */ b) => b.decision), ['decline']);
    assert.deepStrictEqual(T.decisionButtons({}), []);
    assert.deepStrictEqual(T.decisionButtons({ decide: ['accept', 'bogus'] }).map((/** @type {any} */ b) => b.decision), ['accept']);
    for (const c of ['STALE_REV', 'APPLY_UNAVAILABLE', 'CONFLICT', 'VALIDATION', 'LOCK_BUSY']) { const t = T.decideMessage({ ok: false, err: { code: c } }); assert.ok(/[a-zäöü]{3}/.test(t) && !/[A-Z]{3,}_/.test(t), c); }
    assert.ok(T.decideMessage({ ok: false, err: { code: 'VALIDATION', msg: 'Dieser Wert ist bereits aktiv.' } }).includes('Dieser Wert ist bereits aktiv.'), 'the concrete server reason is shown');
    assert.strictEqual(T.decideMessage({ ok: true, data: { status: 'accepted' } }), 'Übernommen.');
    assert.strictEqual(T.decideMessage({ ok: true, data: { status: 'deferred' } }), 'Auf später verschoben.');
    assert.ok(T.decideMessage(null).includes('nicht gespeichert'));
    assert.strictEqual(T.inboxModel({ id: 'x', kind: 'preference', summary: '', review: null }).title, 'Regel-Vorschlag');
  });
  await test('inboxActions: only newest plan/report count; decisions can be marked done; reviewer paths and raw texts never shown', () => {
    const plan = (/** @type {any} */ o) => ({ kind: 'daily_plan', readOnly: false, replan: '', review: { state: 'not_needed' }, ...o });
    const txt = (/** @type {any} */ a) => a.map((/** @type {any} */ x) => x.text);
    assert.deepStrictEqual(T.inboxActions([plan({ review: { state: 'done', verdict: 'accept' } }), plan({ review: { state: 'done', verdict: 'reject' } })]), [], 'older rejected plan is history');
    assert.strictEqual(T.inboxActions([plan({ review: { state: 'skipped_hard_fail' } })]).length, 1);
    assert.ok(T.inboxActions([plan({ review: { state: 'done', verdict: 'revise' }, replan: 'running' })])[0].text.includes('noch nicht verwenden'));
    assert.ok(T.inboxActions([plan({ review: { state: 'done', verdict: 'revise' }, replan: 'failed' })])[0].text.includes('am PC'), 'failed re-plan = not usable, with a concrete step');
    assert.ok(T.inboxActions([plan({ review: { state: 'skipped_hard_fail' } })])[0].text.includes('am PC'), 'hard fail names a step');
    const rep = { id: 'PR_w', kind: 'report', readOnly: true, report: { recommendations: [{ type: 'deload_ask', target: 'Gesamt', rationale: 'Readiness C', needsUser: true }, { type: 'nutrition', rationale: 'x', needsUser: false }] } };
    const acts = T.inboxActions([rep]);
    assert.deepStrictEqual(txt(acts), ['Entscheidung nötig: Readiness C']);
    assert.strictEqual(acts[0].key, 'PR_w|deload_ask|Gesamt|0');
    assert.deepStrictEqual(T.inboxActions([rep], [acts[0].key]), [], 'marked done = hidden');
    assert.strictEqual(T.inboxActions([{ ...rep, id: 'PR_w2' }], [acts[0].key]).length, 1, 'a newer report asks again');
    const f = T.inboxModel({ kind: 'daily_plan', review: { state: 'done', verdict: 'revise', findings: [{ severity: 'major', where: 'assumptions[2] vs sessions[0].rows[4]', rule: 'PR_lateral_raise', fix: 'Annahme nennt EX_lateral_raise_db' }] } }).findings[0];
    assert.strictEqual(f, 'Wichtig: Der Prüfer hat einen Widerspruch im Plan gefunden.');
    const f2 = T.inboxModel({ kind: 'daily_plan', review: { state: 'done', verdict: 'revise', findings: [{ severity: 'minor', fix: 'Last [kg] im ersten Satz um 5 senken, superset_with entfernen' }] } }).findings[0];
    assert.strictEqual(f2, 'Hinweis: Last im ersten Satz um 5 senken, entfernen', 'internal tokens dropped, the instruction stays');
    const m = T.inboxModel({ kind: 'daily_plan', summary: 'Reviewer: validate_result ist bestanden. superset_with null | Tagesplan 2026-11-12: 6 Übungen, 17 Sätze, ca. 60 Min.', review: { state: 'done', verdict: 'accept', summary_de: 'validate_result' },
      warnings: [{ text: 'Übung nicht im Katalog (EX_a: not in the exercise catalogue)' }, { text: 'Übung nicht im Katalog (EX_b: not in the exercise catalogue)' }, { text: 'Zeitbudget überschritten (geschätzt 61 min > 60 min)' }] });
    assert.strictEqual(m.summary, 'Tagesplan 2026-11-12: 6 Übungen, 17 Sätze, ca. 60 Min.');
    assert.deepStrictEqual(m.warnings, ['Übung nicht im Katalog (2×)', 'Zeitbudget überschritten']);
    const mPub = Object.assign({}, m); delete mPub.rawWarnings; // rawWarnings carries the internal exercise id for the assign call, never shown as text
    assert.ok(!/validate_result|EX_|catalogue/.test(JSON.stringify(mPub)), 'no internal terms');
    assert.deepStrictEqual(T.inboxModel({ kind: 'daily_plan', warnings: [{ text: 'Quads zu niedrig (Soll 12) bei (Woche 2)' }, { text: '(nur Klammer)' }] }).warnings, ['Quads zu niedrig (Soll 12) bei', '(nur Klammer)'], 'only the last group is stripped; never an empty warning');
    assert.ok(T.inboxModel({ kind: 'daily_plan', review: { state: 'done', verdict: 'revise', findings: [{ severity: 'major', fix: 'Last auf 62.5 kg senken' }] } }).findings[0].includes('62.5 kg'), 'decimal point is not a technical token');
  });

  // ---------- fake-DOM smoke ----------
  await test('smoke: init renders all four tabs offline, body package enqueues op, Heute delegates readiness to TcSafety, unmapped hint shown, no throw', async () => {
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
      /** @param {any} ev */ dispatchEvent(ev) { (this.l[ev.type] || []).forEach((f) => f(ev)); return true; }
      scrollIntoView() { /* noop */ }
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ""; text = ""; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button ' + s); b.l.click.forEach((/** @type {any} */ f) => f()); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    /** @type {Record<string,string>} */ const store = {};
    const enq = /** @type {any[]} */ ([]);
    const root = new El('div');
    /** @type {any} */ const ctx = {
      root, queue: { enqueue: (/** @type {string} */ t, /** @type {any} */ p) => { enq.push({ t, p }); return { opId: 'x' }; }, pending: () => enq.length, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: () => Promise.reject(new Error('offline')),
      bootstrap: () => ({ weekVolume: { Chest: 13, Back: 5 }, params: PARAMS, unmapped: ['Mystery Machine'], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
    };
    const realSetInterval = globalThis.setInterval;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSetInterval; }
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Heute'), 'Heute');
    click(root, 'Woche'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('nicht zugeordnet') && root.text.includes('zählt noch nicht'), 'D19 hint');
    assert.ok(root.text.includes('Brust') && root.text.includes('Keine Verbindung'), 'offline fallback + notice');
    click(root, 'Körper'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('kein Urteil'), 'mean needs 4');
    const inputs = findAll(root, (e) => e.tag === 'input' && e.attrs.type === 'text');
    assert.strictEqual(inputs.length, 7 + 6); // 7 weights, Taille Oberarm Oberschenkel kcal protein Notiz (Foto stays removed)
    const set = (/** @type {number} */ i, /** @type {string} */ v) => inputs[i].l.input.forEach((/** @type {any} */ f) => f({ target: { value: v } }));
    ['82,4', '82,1', '82,6', '82,2'].forEach((v, i) => set(i, v)); set(7, '84'); set(12, 'Wochennotiz');
    click(root, 'Paket speichern');
    const bodyOp = enq.find((e) => e.t === 'body_week'); assert.ok(bodyOp, 'body_week enqueued');
    assert.deepStrictEqual(bodyOp.p.weights, [82.4, 82.1, 82.6, 82.2, null, null, null]); assert.strictEqual(bodyOp.p.weekStart, '2026-11-06'); assert.strictEqual(bodyOp.p.waist, 84); assert.strictEqual(bodyOp.p.confirm, false);
    assert.strictEqual(bodyOp.p.note, 'Wochennotiz'); assert.ok(!('photo' in bodyOp.p), 'Photo is neither rendered nor submitted');
    assert.ok(!root.text.includes('Foto gemacht') && root.text.includes('Notiz'));
    assert.ok(root.text.includes('Gespeichert'));
    click(root, 'Heute');
    assert.ok(root.text.includes('Abschnitt „Bereitschaft“'), 'Heute delegates readiness to TcSafety');
    assert.ok(!root.text.includes('A ≥ 7 h') && !enq.some((e) => e.t === 'readiness'), 'legacy readiness chips removed');
    click(root, 'Daten und Version'); assert.ok(root.text.includes('Offene Einträge') && root.text.includes('b1'));
    // targets: every button has min-height 44+ (builder style), tab bar present
    const small = findAll(root, (e) => e.tag === 'button' && !/min-height:(4[4-9]|[5-9]\d)px|min-height:var\(--tc-btn-min\)/.test(e.attrs.style || ''));
    assert.strictEqual(small.length, 0, 'all buttons >= 44 px');
    // B1: with ctx.shotOwnsBody the Koerper tab is only a note (TcShot is the single writer), no form, no body_week op
    const root2 = new El('div'); const before = enq.length;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init({ ...ctx, root: root2, shotOwnsBody: true }); } finally { globalThis.setInterval = realSetInterval; }
    click(root2, 'Körper'); await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(findAll(root2, (e) => e.tag === 'input').length, 0, 'no form'); assert.ok(!findAll(root2, (e) => e.tag === 'button' && e.text.includes('Paket speichern')).length);
    assert.ok(/Abschnitt/.test(root2.text) && root2.text.includes('Körper'), 'note points to the Körper section'); assert.strictEqual(enq.length, before);
    // flow shell: with ctx.externalNav the module draws no tab bar of its own (TcFlow owns it), only the content of the shown tab
    const root3 = new El('div'); const before3 = enq.length;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init({ ...ctx, root: root3, shotOwnsBody: true, externalNav: true }); } finally { globalThis.setInterval = realSetInterval; }
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(!findAll(root3, (e) => e.tag === 'button' && ['Heute', 'Körper', 'Woche', 'Einstellungen'].includes(e.text.trim())).length, 'no own tab bar in external mode');
    assert.strictEqual(typeof TcScreens.showTab, 'function'); assert.strictEqual(typeof TcScreens.bodyDue, 'function');
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root3.text.includes('Brust'), 'Woche content is drawn');
    /** @type {any} */ (TcScreens).showTab('koerper'); await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(findAll(root3, (e) => e.tag === 'input').length, 0, "the form is TcShot's, not drawn here");
    assert.ok(!/Abschnitt/.test(root3.text), 'no pointer note: the Körper tab itself holds the form');
    assert.strictEqual(findAll(root3, (e) => e.tag === 'button' && !/min-height:(4[4-9]|[5-9]\d)px|min-height:var\(--tc-btn-min\)/.test(e.attrs.style || '')).length, 0, 'buttons >= 44 px');
    assert.strictEqual(enq.length, before3);
  });

  // P5 (stale-response guard): a late api_bodyState answer must not wipe values the user has typed meanwhile, and a superseded answer is dropped
  await test('P5: late body answer keeps the typed form; older answer after a newer one is ignored', async () => {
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
      /** @param {any} ev */ dispatchEvent(ev) { (this.l[ev.type] || []).forEach((f) => f(ev)); return true; }
      scrollIntoView() { /* noop */ }
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button ' + s); b.l.click.forEach((/** @type {any} */ f) => f()); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    /** @type {Record<string,string>} */ const store = {};
    /** @type {Array<(v:any)=>void>} */ const bodyResolvers = [];
    /** @type {Array<(e:any)=>void>} */ const bodyRejecters = [];
    const root = new El('div');
    /** @type {any} */ const ctx = {
      root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: (/** @type {string} */ fn) => (fn === 'api_bodyState' ? new Promise((res, rej) => { bodyResolvers.push(res); bodyRejecters.push(rej); }) : Promise.reject(new Error('offline'))),
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
    };
    const realSetInterval = globalThis.setInterval;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSetInterval; }
    await new Promise((r) => setTimeout(r, 0));
    click(root, 'Körper'); await new Promise((r) => setTimeout(r, 0));
    const inputs = () => findAll(root, (e) => e.tag === 'input' && e.attrs.type === 'text');
    inputs()[0].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '82,4' } }));
    const answer = (/** @type {number} */ kg) => ({ ok: true, data: { weekStart: '2026-11-06', current: null, prev: null, history: [], weeks: [], dueDay: null, kg } });
    bodyResolvers.forEach((res) => res(answer(1)));
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(inputs()[0].value, '82,4', 'typed weight survives a late answer');
    // two requests in flight: the newer answer arrives first, the older one must not overwrite it
    bodyResolvers.length = 0;
    click(root, 'Daten und Version'); click(root, 'Daten neu laden'); click(root, 'Daten neu laden');
    const [older, newer] = bodyResolvers.slice(-2);
    newer(answer(2)); await new Promise((r) => setTimeout(r, 0));
    older(answer(1)); await new Promise((r) => setTimeout(r, 0));
    const cached = Object.values(store).map((v) => { try { return JSON.parse(v); } catch { return null; } }).find((v) => v && v.data && 'kg' in v.data);
    assert.strictEqual(cached && cached.data.kg, 2, 'older answer ignored (cache keeps the newer one)');
    // a superseded request that FAILS late must not paint an error next to fresh data
    bodyResolvers.length = 0; bodyRejecters.length = 0;
    click(root, 'Daten neu laden'); click(root, 'Daten neu laden');
    const n = bodyResolvers.length;
    bodyResolvers[n - 1](answer(3)); await new Promise((r) => setTimeout(r, 0));
    bodyRejecters[n - 2](new Error('offline')); await new Promise((r) => setTimeout(r, 0));
    click(root, 'Körper');
    assert.ok(!root.text.includes('Keine Verbindung'), 'stale rejection shows no error');
    // after a save the form follows the server copy again (typed strings no longer count as touched)
    inputs()[0].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '82.4' } })); inputs()[1].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '82.1' } })); inputs()[2].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '82.6' } })); inputs()[3].l.input.forEach((/** @type {any} */ f) => f({ target: { value: '82.2' } }));
    click(root, 'Paket speichern');
    assert.strictEqual(inputs()[0].value, '82,4', 'form shows the saved (optimistic) copy after save');
  });

  test('P9: history filter by type, exercise and search; counts sets; empty filter keeps all', () => {
    const data = { weekStart: '2026-11-06', sessions: [
      { sessionId: 'a', date: '2026-11-06', type: 'Pull', exercises: [{ name: 'Lat Pulldown', sets: [{ setNo: 1 }, { setNo: 2 }] }, { name: 'Curl', sets: [{ setNo: 1 }] }] },
      { sessionId: 'b', date: '2026-11-07', type: 'Push', exercises: [{ name: 'Bench Press', sets: [{ setNo: 1 }] }] }] };
    const all = T.filterHist(data, {}); assert.strictEqual(all.count, 4); assert.strictEqual(all.sessions.length, 2);
    assert.strictEqual(T.filterHist(data, { type: 'Pull' }).count, 3);
    const ex = T.filterHist(data, { ex: 'Curl' }); assert.strictEqual(ex.count, 1); assert.strictEqual(ex.sessions.length, 1); assert.strictEqual(ex.sessions[0].exercises.length, 1);
    assert.strictEqual(T.filterHist(data, { q: 'bench' }).sessions[0].sessionId, 'b');
    assert.strictEqual(T.filterHist(data, { type: 'Push', ex: 'Curl' }).sessions.length, 0);
    assert.strictEqual(T.filterHist(data, { q: '07.11' }).sessions[0].sessionId, 'b', 'search matches the displayed dd.mm date');
    assert.strictEqual(T.filterHist({ sessions: [{ date: '2026-01-01', exercises: [{ name: 'Squat', sets: [{ setsCount: 4 }] }] }] }, {}).count, 4, 'legacy row counts setsCount');
    assert.strictEqual(data.sessions[0].exercises.length, 2, 'input not mutated');
    const o = T.histOptions(data); assert.deepStrictEqual(o.types, ['Pull', 'Push']); assert.deepStrictEqual(o.exercises, ['Bench Press', 'Curl', 'Lat Pulldown']);
  });

  await test('Körper Verlauf: TcChart branch gets weekly means, zoom buttons re-render with the period, empty means show a note', async () => {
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
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button ' + s); b.l.click.forEach((/** @type {any} */ f) => f({})); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    /** @type {any[]} */ const calls = [];
    let svgOut = /** @type {any} */ (new El('svg'));
    /** @type {any} */ (globalThis).TcChart = { render: (/** @type {any} */ _d, /** @type {any} */ o) => { calls.push(o); return svgOut; } };
    const hist = [{ weekStart: '2026-11-06', mean: 82.4, count: 5 }, { weekStart: '2026-10-30', mean: 82.9, count: 5 }, { weekStart: '2026-10-23', mean: null, count: 2 }];
    const root = new El('div');
    /** @type {any} */ const ctx = {
      root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: () => null, lsSet: () => true, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: (/** @type {string} */ fn) => (fn === 'api_bodyState' ? Promise.resolve({ ok: true, data: { weekStart: '2026-11-06', current: null, prev: null, history: hist, weeks: [], dueDay: null } }) : Promise.reject(new Error('offline'))),
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
    };
    const realSetInterval = globalThis.setInterval;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSetInterval; }
    try {
      await new Promise((r) => setTimeout(r, 0));
      click(root, 'Körper'); await new Promise((r) => setTimeout(r, 0));
      const last = () => /** @type {any} */ (calls[calls.length - 1]);
      assert.deepStrictEqual(last().points, [{ x: '2026-11-06', y: 82.4 }, { x: '2026-10-30', y: 82.9 }, { x: '2026-10-23', y: null }], 'weekly means passed, null means kept as gaps');
      assert.strictEqual(last().periodDays, null, 'default zoom: all');
      assert.strictEqual(findAll(root, (e) => e === svgOut).length, 1, 'chart node is in the tree');
      click(root, '4 Wochen');
      assert.strictEqual(last().periodDays, 28, 'zoom 4 weeks');
      assert.strictEqual(findAll(root, (e) => e.tag === 'button' && /** @type {any} */ (e.attrs)['aria-pressed'] === 'true').length, 1, 'exactly one zoom button pressed');
      click(root, 'Alles'); assert.strictEqual(last().periodDays, null);
      svgOut = null; click(root, 'Alles');
      assert.ok(root.text.includes('Noch kein Wochenmittel'), 'empty chart (model.empty -> null) shows the note, not zoom buttons');
      assert.strictEqual(findAll(root, (e) => e.tag === 'button' && /4 Wochen/.test(e.text)).length, 0);
    } finally { delete /** @type {any} */ (globalThis).TcChart; }
  });


  await test('D178 Körper Verlauf: tracked per-day series (incl. sleep) become TcChart calls', async () => {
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
      scrollIntoView() {}
      get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt {

      /** @param {string} t */

      constructor(t) { this.t = t; this.text = t; } t = ''; text = ''; }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (/** @type {any} */ e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button ' + s); b.l.click.forEach((/** @type {any} */ f) => f({})); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    /** @type {any[]} */ const calls = [];
    /** @type {any} */ (globalThis).TcChart = { render: (/** @type {any} */ _d, /** @type {any} */ o) => { calls.push(o); return new El('svg'); } };
    const hist = [
      { weekStart: '2026-11-06', mean: 82.4, count: 5, waist: 88.5, chest: 102, arm: 34, thigh: 58, days: { '2026-11-06': { weight: 82.4, bodyFat: 12.1, muscleMass: 33.0, kcal: 2500, protein: 150, carbs: 260, fat: 80, sleep: 450, sleepQuality: 75, steps: 8200 } } },
      { weekStart: '2026-10-30', mean: 82.9, count: 5, days: { '2026-10-31': { weight: 82.9, steps: 5100, sleep: 400, sleepQuality: 60 } } },
    ];
    const root = new El('div');
    /** @type {any} */ const ctx = {
      root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: () => null, lsSet: () => true, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: (/** @type {string} */ fn) => (fn === 'api_bodyState' ? Promise.resolve({ ok: true, data: { weekStart: '2026-11-06', current: null, prev: null, history: hist } }) : Promise.reject(new Error('offline'))),
      bootstrap: () => ({ weekVolume: {}, params: {}, unmapped: [], session: null }),
    };
    const realSetInterval = globalThis.setInterval;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { globalThis.setInterval = realSetInterval; }
    try {
      await new Promise((r) => setTimeout(r, 0));
      click(root, 'K\u00f6rper'); await new Promise((r) => setTimeout(r, 0));
      const labels = calls.map((c) => c.label);
      ['Wochenmittel K\u00f6rpergewicht', 'Gewicht (kg)', 'K\u00f6rperfett (%)', 'Muskelmasse (kg)', 'kcal pro Tag', 'Protein (g)', 'Kohlenhydrate (g)', 'Fett (g)', 'Schritte', 'Taille (cm)', 'Brust (cm)', 'Oberarm (cm)', 'Oberschenkel (cm)', 'Schlaf (min)', 'Schlafqualit\u00e4t (%)'].forEach((l) => assert.ok(labels.includes(l), 'chart missing: ' + l));
      const gew = calls.find((c) => c.label === 'Gewicht (kg)');
      assert.deepStrictEqual(gew.points, [{ x: '2026-10-31', y: 82.9 }, { x: '2026-11-06', y: 82.4 }], 'per-day points sorted across weeks');
      const taille = calls.find((c) => c.label === 'Taille (cm)');
      assert.deepStrictEqual(taille.points, [{ x: '2026-10-30', y: null }, { x: '2026-11-06', y: 88.5 }].filter((p) => p.y !== null), 'weekly measures only where present');
      assert.deepStrictEqual(calls.find((c) => c.label === 'Muskelmasse (kg)').points, [{ x: '2026-11-06', y: 33 }]);
      assert.deepStrictEqual(calls.find((c) => c.label === 'Schritte').points, [{ x: '2026-10-31', y: 5100 }, { x: '2026-11-06', y: 8200 }]);
      assert.deepStrictEqual(calls.find((c) => c.label === 'Brust (cm)').points, [{ x: '2026-11-06', y: 102 }]);
      assert.ok(root.text.includes('Verlauf (einzelne Tage)'), 'per-day card rendered');
    } finally { delete /** @type {any} */ (globalThis).TcChart; }
  });

  // ---------- E-8 part 1 (D146): Darstellung + Trigger in Einstellungen ----------
  await test('E-8: display applies at once + persists via lsSet and survives re-render; Trigger saves one Config key per api_saveConfig call with baseRev; drafts survive re-render; routing editor noted as deferred', async () => {
    const TcSettings = require('../client/settings.js');
    const SettingsCore = require('../server/settings_core.js');
    // drift: the client trigger model must match the server validator keys; NO defaults in code (sheet-only, fail-closed)
    assert.deepStrictEqual(TcSettings.TRIGGER_UI.map((t) => t.key), Object.keys(SettingsCore.TRIGGER_KEYS));
    for (const t of TcSettings.TRIGGER_UI) { assert.ok(!('def' in t), 'no hard-coded default on ' + t.key); assert.ok(!('def' in SettingsCore.TRIGGER_KEYS[t.key]), 'no hard-coded default server-side on ' + t.key); }
    // pure display helpers
    /** @type {Record<string,string>} */ const dstore2 = {};
    const dls = { get: (/** @type {string} */ k) => (k in dstore2 ? dstore2[k] : null), set: (/** @type {string} */ k, /** @type {string} */ v) => { dstore2[k] = v; return true; } };
    assert.deepStrictEqual(TcSettings.loadDisplay(dls.get), { theme: 'system', size: 'm', buttons: 'normal' });
    dstore2['tc.display.v1'] = '{corrupt';
    assert.deepStrictEqual(TcSettings.loadDisplay(dls.get), { theme: 'system', size: 'm', buttons: 'normal' }, 'corrupt cache -> defaults');
    const docEl = { dataset: /** @type {Record<string,string>} */ ({}) };
    Object.assign(globalThis, { document: { createElement: null, createTextNode: null, documentElement: docEl } }); // replaced below
    assert.ok(TcSettings.applyDisplay({ lsSet: dls.set }, { theme: 'dark', size: 'xl', buttons: 'big' }));
    assert.strictEqual(docEl.dataset.theme, 'dark'); assert.strictEqual(docEl.dataset.size, 'xl'); assert.strictEqual(docEl.dataset.buttons, 'big');
    assert.strictEqual(JSON.parse(dstore2['tc.display.v1']).theme, 'dark', 'persisted via lsSet');
    assert.ok(!TcSettings.applyDisplay({ lsSet: dls.set }, { theme: 'blue', size: 'm', buttons: 'normal' }), 'invalid theme rejected');

    class El {
      /** @type {any[]} */ children = [];
      /** @type {Record<string,any>} */ attrs = {};
      /** @type {Record<string,any[]>} */ l = {};
      className = ''; disabled = false; value = ''; checked = false; nodeType = 1;
      /** @param {string} tag */ constructor(tag) { this.tag = tag; }
      get firstChild() { return this.children[0] || null; }
      /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
      /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
      /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
      scrollIntoView() {}
      /** @returns {string} */ get text() { return this.children.map((/** @type {any} */ c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ""; text = ""; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button ' + s); b.l.click.forEach((/** @type {any} */ f) => f({})); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t), documentElement: docEl } });
    /** @type {Record<string,string>} */ const store = {};
    /** @type {any[]} */ const calls = [];
    /** @type {any} */ /** @type {any} */ let saveResolve = null;
    const cfgData = { config: {
      research_enabled: { value: 'FALSE', rev: 3 }, research_day: { value: '1', rev: 1 },
      plan_check_scopes: { value: '["consistency","sense","rule_conformity"]', rev: 2 },
      post_review_enabled: null, post_review_notify: null, loadcheck_llm: null, llm_debug: null, review_reminder: { value: 'TRUE', rev: 1 } } };
    const root = new El('div');
    const ctx = {
      root, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; }, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
        calls.push([fn, ...args]);
        if (fn === 'api_getSettings') return Promise.resolve({ ok: true, data: cfgData });
        if (fn === 'api_saveConfig') return new Promise((res) => { saveResolve = () => res({ ok: true, data: { key: args[1], value: String(args[2] === true ? 'TRUE' : args[2]), rev: 9, duplicate: false } }); });
        if (fn === 'api_enqueueJob') return Promise.resolve({ ok: true, data: { jobId: 'J_research_1', created: true, status: 'queued' } });
        return Promise.reject(new Error('offline'));
      },
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
    };
    const realSI = globalThis.setInterval;
    /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    await new Promise((r) => setTimeout(r, 0));
    click(root, 'Darstellung'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(findAll(root, (e) => e.tag === 'details' && e.attrs['data-fold'] === 'Darstellung').length === 1, 'the Darstellung page renders its card');
    assert.ok(!findAll(root, (e) => e.tag === 'details' && e.attrs['data-fold'] === 'Trigger').length, 'Trigger is its own page now');
    click(root, 'Daten und Version'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Verbindung') && root.text.includes('Version'), 'Verbindung und Version on the Daten page');
    click(root, 'KI-Anbieter'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('LLM: Anbieter & Modell-Routing'), 'the routing editor card renders (E-8b, no longer deferred)');
    assert.ok(!/dreistufig/.test(root.text), 'the outdated "comes later" note is gone');
    click(root, 'Darstellung'); await new Promise((r) => setTimeout(r, 0));
    // display: pick Dunkel + XL in the dropdowns -> applied on <html> and persisted at once
    const dsel = (/** @type {string} */ label) => findAll(root, (e) => e.tag === 'select' && e.attrs['aria-label'] === label)[0];
    const dpick = (/** @type {string} */ label, /** @type {string} */ text) => { const s = dsel(label); const o = findAll(s, (e) => e.tag === 'option' && e.text.trim() === text)[0]; assert.ok(o, 'option ' + text); s.value = o.value; s.l.change.forEach((/** @type {any} */ f) => f({ target: s })); };
    dpick('Design', 'Dunkel'); dpick('Schriftgröße', 'XL');
    assert.strictEqual(docEl.dataset.theme, 'dark'); assert.strictEqual(docEl.dataset.size, 'xl');
    assert.strictEqual(JSON.parse(store['tc.display.v1']).theme, 'dark');
    const darkOn = () => findAll(dsel('Design'), (e) => e.tag === 'option' && e.attrs.selected !== undefined).map((e) => e.text.trim()).join() === 'Dunkel';
    assert.ok(darkOn(), 'Dunkel is the selected option');
    // re-render (tab switch) keeps the choice
    click(root, 'Heute'); click(root, 'Darstellung'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(darkOn(), 'display survives re-render');
    click(root, 'Trigger'); await new Promise((r) => setTimeout(r, 0));
    // trigger: toggle research_enabled (server FALSE rev 3) -> one api_saveConfig call with baseRev 3, draft visible while pending
    const tog = findAll(root, (e) => e.tag === 'button' && e.attrs['aria-label'] === 'Recherche (monatlich) umschalten')[0];
    assert.ok(tog, 'bool toggle rendered'); assert.strictEqual(tog.text, 'Aus');
    tog.l.click.forEach((/** @type {any} */ f) => f({}));
    assert.strictEqual(findAll(root, (e) => e.tag === 'button' && e.attrs['aria-label'] === 'Recherche (monatlich) umschalten')[0].text, 'An', 'draft shown at once');
    const saveCall = calls.find((c) => c[0] === 'api_saveConfig');
    assert.deepStrictEqual(saveCall.slice(2), ['research_enabled', true, 3], 'one key per call, caller value + baseRev');
    // draft survives a re-render while the save is still pending
    click(root, 'Heute'); click(root, 'Trigger'); await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(findAll(root, (e) => e.tag === 'button' && e.attrs['aria-label'] === 'Recherche (monatlich) umschalten')[0].text, 'An', 'draft survives re-render while saving');
    if (saveResolve) saveResolve(); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Gespeichert'), 'saved message after the server ack');
    // research_day via select
    const sel = findAll(root, (e) => e.tag === 'select' && e.attrs['aria-label'] === 'Recherche am Monatstag')[0];
    assert.ok(sel, 'day select rendered'); assert.strictEqual(sel.children.length, 31);
    sel.value = '15'; sel.l.change.forEach((/** @type {any} */ f) => f({ target: { value: '15' } }));
    const dayCall = calls.filter((c) => c[0] === 'api_saveConfig').pop();
    assert.deepStrictEqual(dayCall.slice(2), ['research_day', '15', 1]);
    // plan_check_scopes: uncheck "Sinn" -> json without sense
    const cb = findAll(root, (e) => e.tag === 'input' && e.attrs['data-scope'] === 'sense')[0];
    assert.ok(cb && cb.attrs.checked !== undefined, 'scope checkbox rendered checked');
    cb.checked = false; cb.l.change.forEach((/** @type {any} */ f) => f({ target: cb }));
    const scCall = calls.filter((c) => c[0] === 'api_saveConfig').pop();
    assert.deepStrictEqual(scCall.slice(2), ['plan_check_scopes', '["consistency","rule_conformity"]', 2]);
    // a missing key (post_review_enabled = null) renders with its default and saves with baseRev 0
    const tog2 = findAll(root, (e) => e.tag === 'button' && e.attrs['aria-label'] === 'Nach-Einheit-Review umschalten')[0];
    assert.strictEqual(tog2.text, 'Aus', 'default FALSE for a missing key');
    tog2.l.click.forEach((/** @type {any} */ f) => f({}));
    const missCall = calls.filter((c) => c[0] === 'api_saveConfig').pop();
    assert.deepStrictEqual(missCall.slice(2), ['post_review_enabled', true, 0], 'missing key saves with baseRev 0');
    const dbgToggle = findAll(root, (e) => e.tag === 'button' && e.attrs['aria-label'] === 'LLM-Debug: API-Antworten protokollieren + Pop-up umschalten')[0];
    assert.ok(dbgToggle, 'LLM debug toggle renders in Einstellungen');
    assert.strictEqual(dbgToggle.text, 'Aus', 'LLM debug is off when the Config key is missing');
    dbgToggle.l.click.forEach((/** @type {any} */ f) => f({}));
    const dbgCall = calls.filter((c) => c[0] === 'api_saveConfig').pop();
    assert.deepStrictEqual(dbgCall.slice(2), ['llm_debug', true, 0], 'LLM debug saves through the same guarded Config path');
    // D155: manual research trigger button enqueues one research_run job
    const rbtn = findAll(root, (e) => e.tag === 'button' && e.attrs.id === 'btn-research-now')[0];
    assert.ok(rbtn, 'Recherche-jetzt-starten button rendered in the Trigger card');
    rbtn.l.click.forEach((/** @type {any} */ f) => f({}));
    const rCall = calls.filter((c) => c[0] === 'api_enqueueJob').pop();
    assert.ok(rCall, 'api_enqueueJob called');
    assert.strictEqual(rCall[1], 'research_run');
    assert.ok(/^[A-Za-z0-9_.:-]{8,64}$/.test(String(rCall[3])), 'opId shape: ' + rCall[3]);
    await new Promise((r) => setTimeout(r, 5));
    assert.ok(root.text.includes('Recherche gestartet'), 'confirmation message after ack, got: ' + root.text.slice(0, 200));
  });

  // ---------- E-9 Wave 2: Einstellungen -> Gyms -> Geräte (picker, checklist, share confirmation, toggle, drafts) ----------
  await test('E-9 gym device pages: list -> gym (Present chips) -> picker filter + draft survives re-render -> link -> checklist -> share Ja/Nein -> toggle back to own', async () => {
    class El {
      /** @type {any[]} */ children = [];
      /** @type {Record<string,any>} */ attrs = {};
      /** @type {Record<string,any[]>} */ l = {};
      className = ''; disabled = false; value = ''; checked = false; nodeType = 1;
      /** @param {string} tag */ constructor(tag) { this.tag = tag; }
      get firstChild() { return this.children[0] || null; }
      /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
      /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
      /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
      scrollIntoView() {}
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button "' + s + '" in: ' + n.text.slice(0, 300)); b.l.click.forEach((/** @type {any} */ f) => f({})); };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    // mutable server state for the device endpoints
    const GYMS_D = [{ gymId: 'GYM_elz', name: 'Sportpark Elz', active: true }, { gymId: 'GYM_gym100', name: 'Fitness First Limburg', active: true }];
    /** @type {any[]} */ const linksState = [
      { gymItemId: 'GI_elz_butterfly', gymId: 'GYM_elz', equipmentId: '', genericName: 'Butterfly', present: 'yes', loadShare: 'own', notes: '', rev: 1, updatedAt: '2026-11-09' },
    ];
    const CAT_D = [
      { equipmentId: 'EQ_gym80_3001', manufacturer: 'gym80', productLine: 'Sygnum', model: '3001 Beinstrecker (leg extension)', equipmentType: 'machine', loading: 'selectorised', movement: 'leg extension (unverified)', primaryMuscles: 'quads (unverified)', musclesVerified: false, active: true },
      { equipmentId: 'EQ_gym80_3002', manufacturer: 'gym80', productLine: 'Sygnum', model: '3002 Beinbeuger liegend', equipmentType: 'machine', loading: 'selectorised', movement: 'lying leg curl (unverified)', primaryMuscles: 'hamstrings (unverified)', musclesVerified: false, active: true },
      { equipmentId: 'EQ_tg_chest', manufacturer: 'Technogym', productLine: 'Pure Strength', model: 'Chest Press', equipmentType: 'machine', loading: 'selectorised', movement: 'chest press', primaryMuscles: 'chest', musclesVerified: true, active: true },
    ];
    /** @type {any[]} */ const calls = [];
    const ctxOf = (/** @type {string} */ gymId) => ({
      gymId, gyms: GYMS_D, links: linksState.slice(), catalog: CAT_D, manufacturers: ['gym80', 'Technogym'],
      exerciseDevices: { EX_beinstrecker: 'EQ_gym80_3001' }, deviceExercises: { EQ_gym80_3001: 'EX_beinstrecker' },
      deviceLast: {},
      deviceGymLoads: { EQ_gym80_3001: { exerciseId: 'EX_beinstrecker', perGym: {
        GYM_elz: { found: true, rows: [{ setId: 'S2', gym: 'GYM_elz', weightKg: 52.5, weightRaw: '52,5' }] },
        GYM_gym100: { found: true, rows: [{ setId: 'S1', gym: 'GYM_gym100', weightKg: 60, weightRaw: '60' }] } } } },
    });
    /** @type {Record<string,string>} */ const store = {};
    const root = new El('div');
    const ctx = {
      root, externalNav: true, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      call: (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
        calls.push([fn, ...args]);
        if (fn === 'api_getSettings') return Promise.resolve({ ok: true, data: { config: {} } });
        if (fn === 'api_listGymDevices') return Promise.resolve({ ok: true, data: { gyms: GYMS_D, links: linksState.slice() } });
        if (fn === 'api_deviceContext') return Promise.resolve({ ok: true, data: ctxOf(args[0]) });
        if (fn === 'api_catalogSearch') return Promise.resolve({ ok: true, data: { manufacturers: ['gym80', 'Technogym'], devices: CAT_D } });
        if (fn === 'api_linkDevices') {
          const [g, ids] = args;
          ids.forEach((/** @type {any} */ e) => { if (!linksState.some((l) => l.gymId === g && l.equipmentId === e)) linksState.push({ gymItemId: 'GI_' + g + '_' + e, gymId: g, equipmentId: e, genericName: '', present: 'yes', loadShare: 'own', notes: '', rev: 1, updatedAt: '2026-11-24' }); });
          return Promise.resolve({ ok: true, data: { gymId: g, requested: ids.length, saved: ids.length, results: ids.map((/** @type {any} */ e) => ({ equipmentId: e, ok: true, duplicate: false, action: 'create', gymItemId: 'GI_' + g + '_' + e, present: 'yes', loadShare: 'own', rev: 1 })) } });
        }
        if (fn === 'api_setLoadShare') {
          const [g, e, s] = args;
          const l = linksState.find((x) => x.gymId === g && x.equipmentId === e);
          if (l) l.loadShare = s;
          return Promise.resolve({ ok: true, data: { gymItemId: l ? l.gymItemId : '', duplicate: false, loadShare: s, rev: 2 } });
        }
        return Promise.reject(new Error('offline'));
      },
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null, serverBuildId: 'b1', rulesHash: 'h1', schemaV: 1 }),
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    await new Promise((r) => setTimeout(r, 0));
    /** @type {any} */ (TcScreens).showTab('gyms'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Gyms und Geräte'), 'the Gyms card is on Einstellungen');
    // -> list
    click(root, 'Gyms verwalten'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Sportpark Elz') && root.text.includes('Fitness First Limburg'), 'gym list from api_listGymDevices');
    // -> gym page of Elz: linked devices with Present chips + "Gerät hinzufügen"
    click(root, 'Sportpark Elz'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Butterfly') && root.text.includes('Ja'), 'generic link row with Present chip Ja');
    assert.ok(root.text.includes('Gerät hinzufügen'), 'add button');
    // -> picker: manufacturer chips + search
    click(root, 'Gerät hinzufügen'); await new Promise((r) => setTimeout(r, 0));
    assert.ok(root.text.includes('Alle') && root.text.includes('gym80') && root.text.includes('Technogym'), 'manufacturer chips from the catalogue data');
    const q0 = findAll(root, (e) => e.tag === 'input' && String(e.className).includes('tc-devq'))[0];
    assert.ok(q0, 'search field rendered');
    q0.value = 'beinstrecker'; q0.l.input.forEach((/** @type {any} */ f) => f({ target: q0 }));
    await new Promise((r) => setTimeout(r, 0));
    const devBtns = findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq']);
    assert.deepStrictEqual(devBtns.map((b) => b.attrs['data-eq']), ['EQ_gym80_3001'], 'picker filter: only the matching model');
    assert.ok(root.text.includes('(ungeprüft)'), 'unverified muscles marked (ungeprüft)');
    assert.ok(!root.text.includes('3002'), 'non-matching device filtered out');
    // draft survives a re-render (chip tap re-renders): the search field keeps the typed text
    click(root, 'Alle');
    const q1 = findAll(root, (e) => e.tag === 'input' && String(e.className).includes('tc-devq'))[0];
    assert.strictEqual(q1.value, 'beinstrecker', 'search draft survives re-render (kept in ui state)');
    // manufacturer chip filters together with the draft q: q=beinstrecker + Technogym -> no hit
    click(root, 'Technogym');
    assert.deepStrictEqual(findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq']), [], 'manufacturer chip AND draft q apply together');
    const q2 = findAll(root, (e) => e.tag === 'input' && String(e.className).includes('tc-devq'))[0];
    q2.value = ''; q2.l.input.forEach((/** @type {any} */ f) => f({ target: q2 })); // clear the search, chip stays
    assert.deepStrictEqual(findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq']).map((b) => b.attrs['data-eq']), ['EQ_tg_chest'], 'chip alone: only Technogym devices');
    click(root, 'Alle'); // reset chip
    const q3 = findAll(root, (e) => e.tag === 'input' && String(e.className).includes('tc-devq'))[0];
    q3.value = ''; q3.l.input.forEach((/** @type {any} */ f) => f({ target: q3 })); // clear the search: all devices listed
    // tap devices -> they are only SELECTED (multi-select, no write yet)
    click(root, 'gym80 3001'); click(root, 'Chest Press');
    await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(calls.filter((c) => c[0] === 'api_linkDevice' || c[0] === 'api_linkDevices').length, 0, 'tapping only selects: nothing written yet');
    assert.ok(root.text.includes('Verknüpfen (2)'), 'batch button shows the selection count');
    // ONE batch call links both devices to the current gym -> "Auch in anderen Gyms vorhanden?" checklist
    click(root, 'Verknüpfen (2)');
    await new Promise((r) => setTimeout(r, 0));
    assert.deepStrictEqual(calls.filter((c) => c[0] === 'api_linkDevices').map((c) => c.slice(1)), [['GYM_elz', ['EQ_gym80_3001', 'EQ_tg_chest']]], 'ONE batch call for the current gym with both selected devices');
    assert.ok(root.text.includes('Auch in anderen Gyms vorhanden? (2 Geräte)'), 'checklist after the batch link');

    const cb = findAll(root, (e) => e.tag === 'input' && e.attrs['data-gym'] === 'GYM_gym100')[0];
    assert.ok(cb, 'other gym offered as checkbox'); assert.ok(!cb.checked && cb.attrs.checked === undefined, 'default: none ticked');
    cb.checked = true; cb.l.change.forEach((/** @type {any} */ f) => f({ target: cb }));
    click(root, 'Verknüpfen'); await new Promise((r) => setTimeout(r, 0));
    assert.deepStrictEqual(calls.filter((c) => c[0] === 'api_linkDevices').map((c) => c.slice(1)), [['GYM_elz', ['EQ_gym80_3001', 'EQ_tg_chest']], ['GYM_gym100', ['EQ_gym80_3001', 'EQ_tg_chest']]], 'each ticked gym gets one batch call with all selected devices');
    // back on the gym page: linked in 2 gyms -> per-row confirmation
    assert.ok(root.text.includes('Dasselbe Modell, Lasten teilen?'), 'confirmation for a device linked in >= 2 gyms');
    assert.ok(root.text.includes('Nur bei identischem Modell'), 'the identical-model note');
    click(root, 'Ja'); await new Promise((r) => setTimeout(r, 0));
    assert.deepStrictEqual(calls.filter((c) => c[0] === 'api_setLoadShare').map((c) => c.slice(1)), [['GYM_elz', 'EQ_gym80_3001', 'shared']], 'Ja = api_setLoadShare shared (D142)');
    assert.ok(root.text.includes('geteilt'), 'row shows the shared chip after the confirmation');
    assert.ok(root.text.includes('52,5 kg') && root.text.includes('60 kg'), 'most recent load per gym shown to sanity check');
    // toggle back to own
    click(root, 'Auf eigene Lasten zurücksetzen'); await new Promise((r) => setTimeout(r, 0));
    assert.deepStrictEqual(calls.filter((c) => c[0] === 'api_setLoadShare').map((c) => c.slice(1))[1], ['GYM_elz', 'EQ_gym80_3001', 'own'], 'toggle back to own (D142)');
    assert.ok(root.text.includes('eigen'), 'row shows own again');
    // Nein dismisses without a write (both devices are linked in 2 gyms -> two confirmations, both dismissed)
    click(root, 'Nein'); await new Promise((r) => setTimeout(r, 0));
    click(root, 'Nein'); await new Promise((r) => setTimeout(r, 0));
    assert.strictEqual(calls.filter((c) => c[0] === 'api_setLoadShare').length, 2, 'Nein writes nothing');
    assert.ok(!root.text.includes('Dasselbe Modell, Lasten teilen?'), 'all confirmations dismissed after Nein');
  });

  await test('E-9 gym picker resets state and ignores late responses when switching gyms', async () => {
    class El {
      /** @type {any[]} */ children = [];
      /** @type {Record<string,any>} */ attrs = {};
      /** @type {Record<string,any[]>} */ l = {};
      className = ''; disabled = false; value = ''; checked = false; nodeType = 1;
      /** @param {string} tag */ constructor(tag) { this.tag = tag; }
      get firstChild() { return this.children[0] || null; }
      /** @param {any} c */ appendChild(c) { this.children.push(c); return c; }
      /** @param {any} c */ removeChild(c) { this.children.splice(this.children.indexOf(c), 1); return c; }
      /** @param {string} k @param {any} v */ setAttribute(k, v) { this.attrs[k] = v; }
      /** @param {string} t @param {any} f */ addEventListener(t, f) { (this.l[t] = this.l[t] || []).push(f); }
      scrollIntoView() {}
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    /** @param {any} n @param {string} s */ const click = (n, s) => { const b = findAll(n, (e) => e.tag === 'button' && e.text.includes(s))[0]; assert.ok(b, 'button "' + s + '" in: ' + n.text.slice(0, 300)); b.l.click.forEach((/** @type {any} */ f) => f({})); };
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    const gyms = [{ gymId: 'GYM_elz', name: 'Sportpark Elz', active: true }, { gymId: 'GYM_gym100', name: 'Fitness First Limburg', active: true }];
    const devices = [
      { equipmentId: 'EQ_gym80_3001', manufacturer: 'gym80', model: '3001 Beinstrecker', equipmentType: 'machine', movement: 'leg extension', primaryMuscles: 'quads', active: true },
      { equipmentId: 'EQ_tg_chest', manufacturer: 'Technogym', model: 'Chest Press', equipmentType: 'machine', movement: 'chest press', primaryMuscles: 'chest', active: true },
    ];
    /** @type {any[]} */ let catalog = [];
    /** @type {any[]} */ let contextLinks = [];
    let searchCalls = 0;
    let deferContexts = false;
    /** @type {Array<{resolve:()=>void}>} */ const pendingContexts = [];
    let deferLinks = false;
    /** @type {Array<{resolve:()=>void}>} */ const pendingLinks = [];
    const root = new El('div');
    const ctx = {
      root, externalNav: true, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: () => null, lsSet: () => true, isoToday: () => '2026-11-10', banner: () => {}, $: () => null,
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [], session: null }),
      call: (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
        if (fn === 'api_getSettings') return Promise.resolve({ ok: true, data: { config: {} } });
        if (fn === 'api_listGymDevices') return Promise.resolve({ ok: true, data: { gyms, links: [] } });
        if (fn === 'api_deviceContext') {
          const snapshot = { catalog, links: contextLinks };
          const respond = () => ({ ok: true, data: { gymId: args[0], gyms, links: snapshot.links, catalog: snapshot.catalog, manufacturers: ['gym80', 'Technogym'], exerciseDevices: {}, deviceExercises: {}, deviceLast: {}, deviceGymLoads: {} } });
          if (deferContexts) return new Promise((resolve) => pendingContexts.push({ resolve: () => resolve(respond()) }));
          return Promise.resolve(respond());
        }
        if (fn === 'api_linkDevices') {
          if (deferLinks) return new Promise((resolve) => pendingLinks.push({ resolve: () => resolve({ ok: true, data: { saved: args[1].length } }) }));
          return Promise.resolve({ ok: true, data: { saved: args[1].length } });
        }
        if (fn === 'api_catalogSearch') { searchCalls++; return Promise.resolve({ ok: true, data: { devices: catalog, manufacturers: ['gym80', 'Technogym'] } }); }
        return Promise.resolve({ ok: false, err: { code: 'OFFLINE', msg: 'offline' } });
      },
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    await flush();
    /** @type {any} */ (TcScreens).showTab('gyms'); await flush();
    click(root, 'Gyms verwalten'); await flush();
    click(root, 'Sportpark Elz'); await flush();
    click(root, 'Gerät hinzufügen'); await flush();
    assert.equal(searchCalls, 1, 'an empty catalog array must not suppress the catalog request');
    catalog = devices;
    click(root, 'Zurück'); click(root, 'Gerät hinzufügen'); await flush();
    assert.equal(searchCalls, 2, 'reopening the picker retries while the catalog is empty');
    assert.equal(findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq']).length, 2);
    const firstDevice = findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq'])[0];
    firstDevice.l.click.forEach((/** @type {any} */ f) => f({}));
    let q = findAll(root, (e) => e.tag === 'input' && String(e.className).includes('tc-devq'))[0];
    q.value = 'no-such-device'; q.l.input.forEach((/** @type {any} */ f) => f({ target: q }));
    click(root, 'gym80');
    click(root, 'Zurück'); click(root, 'Zurück'); await flush();
    click(root, 'Fitness First Limburg'); await flush();
    click(root, 'Gerät hinzufügen'); await flush();
    q = findAll(root, (e) => e.tag === 'input' && String(e.className).includes('tc-devq'))[0];
    assert.equal(q.value, '', 'search text is reset on gym change');
    assert.equal(findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq']).length, 2, 'manufacturer filter is reset on gym change');
    assert.ok(root.text.includes('Verknüpfen (0)'), 'device selection is reset on gym change');
    deferContexts = true;
    catalog = [];
    contextLinks = [{ gymId: 'GYM_elz', equipmentId: 'EQ_old', present: 'yes', loadShare: 'own' }];
    click(root, 'Zurück'); click(root, 'Zurück'); click(root, 'Sportpark Elz');
    catalog = devices;
    contextLinks = [{ gymId: 'GYM_gym100', equipmentId: 'EQ_tg_chest', present: 'yes', loadShare: 'own' }];
    click(root, 'Zurück'); click(root, 'Fitness First Limburg');
    assert.equal(pendingContexts.length, 2);
    pendingContexts[1].resolve(); await flush();
    assert.ok(root.text.includes('Chest Press'));
    pendingContexts[0].resolve(); await flush();
    assert.ok(root.text.includes('Chest Press'), 'the newer gym context survives a late older response');
    assert.ok(!root.text.includes('EQ_old'), 'a late response must not inject links from the previous gym');
    deferContexts = false;
    deferLinks = true;
    click(root, 'Gerät hinzufügen'); await flush();
    const deviceButtons = findAll(root, (e) => e.tag === 'button' && e.attrs['data-eq']);
    deviceButtons[0].l.click.forEach((/** @type {any} */ f) => f({}));
    click(root, 'Verknüpfen (1)');
    assert.equal(pendingLinks.length, 1);
    click(root, 'Zurück'); click(root, 'Zurück'); click(root, 'Sportpark Elz'); await flush();
    click(root, 'Zurück'); click(root, 'Fitness First Limburg'); await flush();
    pendingLinks[0].resolve(); await flush();
    assert.ok(!root.text.includes('Auch in anderen Gyms vorhanden?'), 'a late link response must not change the current gym view');
  });

  await test('E-9 pure helpers in TcScreens.__test: presentDe, gymLinkRows, linkCountFor', () => {
    assert.strictEqual(T.presentDe('yes'), 'Ja'); assert.strictEqual(T.presentDe('no'), 'Nein'); assert.strictEqual(T.presentDe('vielleicht'), 'Unbekannt');
    const links = [
      { gymId: 'GYM_elz', equipmentId: 'EQ_a', present: 'yes' }, { gymId: 'GYM_gym100', equipmentId: 'EQ_a', present: 'yes' },
      { gymId: 'GYM_ff', equipmentId: 'EQ_a', present: 'no' }, { gymId: 'GYM_elz', equipmentId: '', present: 'yes' }];
    assert.deepStrictEqual(T.gymLinkRows(links, 'GYM_elz').length, 2);
    assert.strictEqual(T.linkCountFor(links, 'EQ_a'), 2, 'present=no does not count; >= 2 drives the confirmation');
    assert.strictEqual(T.linkCountFor(links, ''), 0, 'generic rows never trigger sharing');
  });

  await test('D151 assign: an umlaut exercise id (EX_...körper) is NOT truncated; the rendered dropdown + Zuordnen send the full id to api_assignExercise', async () => {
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
      scrollIntoView() {}
      /** @returns {string} */ get text() { return this.children.map((c) => (typeof c === 'string' ? c : c.text !== undefined ? c.text : c.t)).join(' '); }
    }
    class Txt { t = ''; text = ''; constructor(/** @type {string} */ t) { this.t = t; this.text = t; } }
    /** @param {any} n @param {(e:any)=>boolean} pred @param {any[]} [out] @returns {any[]} */
    const findAll = (n, pred, out = []) => { if (n instanceof El) { if (pred(n)) out.push(n); n.children.forEach((/** @type {any} */ c) => findAll(c, pred, out)); } return out; };
    Object.assign(globalThis, { document: { createElement: (/** @type {string} */ t) => new El(t), createTextNode: (/** @type {string} */ t) => new Txt(t) } });
    const EX = 'EX_kurzhantel_seitheben_hinter_dem_körper'; // umlaut id as it comes from the plan warning
    const item = { id: 'PR_1', kind: 'daily_plan', summary: 'Tagesplan 22.11.2026: 7 Übungen', passed: true, isRevision: false, readOnly: false, acceptable: true, replan: '', report: null,
      review: { state: 'done', verdict: 'revise', offered: true, findings: [] },
      warnings: [{ code: 'unmapped_exercise', exercise: EX, text: 'Übung nicht im Katalog (' + EX + ': nicht im Übungskatalog)' }] };
    /** @type {any[]} */ const calls = [];
    /** @type {Record<string,string>} */ const store = {};
    const root = new El('div');
    const ctx = {
      root, externalNav: true, queue: { enqueue: () => ({ opId: 'x' }), pending: () => 0, rejected: () => [] }, kick: () => Promise.resolve(),
      lsGet: (/** @type {string} */ k) => (k in store ? store[k] : null), lsSet: (/** @type {string} */ k, /** @type {string} */ v) => { store[k] = v; return true; },
      isoToday: () => '2026-11-22', banner: () => {}, $: () => null,
      bootstrap: () => ({ weekVolume: {}, params: PARAMS, unmapped: [EX], session: null }),
      call: (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
        calls.push([fn, ...args]);
        if (fn === 'api_listProposals') return Promise.resolve({ ok: true, data: { items: [item] } });
        if (fn === 'api_exerciseOptions') return Promise.resolve({ ok: true, data: { options: [{ id: 'EX_cable_lateral_raise', name: 'Cable Lateral Raise' }], muscles: [{ id: 'Side Delts', name: 'Seitliche Schulter' }] } });
        if (fn === 'api_weekVolume') return Promise.resolve({ ok: true, data: { weekStart: '2026-11-16', weekEnd: '2026-11-22', groups: [], partial: true, unmappedCount: 1 } });
        if (fn === 'api_assignExercise') return Promise.resolve({ ok: true, data: { ok: true } });
        return Promise.resolve({ ok: false, err: { code: 'X', msg: 'n' } });
      },
    };
    const realSI = globalThis.setInterval; /** @type {any} */ (globalThis).setInterval = () => 0;
    try { TcScreens.init(ctx); } finally { /** @type {any} */ (globalThis).setInterval = realSI; }
    /** @type {any} */ (TcScreens).showTab('woche'); await new Promise((r) => setTimeout(r, 5));
    // the rendered select must carry the FULL id (regression: ASCII regex truncated it at the umlaut)
    const sel = findAll(root, (e) => e.tag === 'select' && String(e.attrs['aria-label'] || '').includes(EX))[0];
    assert.ok(sel, 'assign select with the full umlaut id in aria-label; got: ' + findAll(root, (e) => e.tag === 'select').map((s) => s.attrs['aria-label']).join('|'));
    assert.ok(sel.children.some((/** @type {any} */ o) => String(o.text).includes('Cable Lateral Raise')), 'catalogue option rendered in the dropdown');
    // guard first: Zuordnen without a selection must not call the server
    const btn0 = findAll(root, (e) => e.tag === 'button' && e.text === 'Zuordnen')[0];
    assert.ok(btn0, 'Zuordnen button rendered'); btn0.l.click.forEach((/** @type {any} */ f) => f({}));
    await new Promise((r) => setTimeout(r, 5));
    assert.strictEqual(calls.filter((c) => c[0] === 'api_assignExercise').length, 0, 'no call without a chosen candidate');
    assert.ok(root.text.includes('Bitte zuerst eine Übung aus dem Katalog wählen.'), 'guard message shown');
    // choose a candidate (change event) and click the rendered Zuordnen button
    sel.value = 'EX_cable_lateral_raise'; sel.l.change.forEach((/** @type {any} */ f) => f({ target: sel }));
    const btn = findAll(root, (e) => e.tag === 'button' && e.text === 'Zuordnen')[0];
    btn.l.click.forEach((/** @type {any} */ f) => f({}));
    await new Promise((r) => setTimeout(r, 5));
    const asg = calls.filter((c) => c[0] === 'api_assignExercise');
    assert.strictEqual(asg.length, 1, 'exactly one api_assignExercise call');
    assert.strictEqual(asg[0][2], EX, 'full umlaut id sent (not truncated): ' + asg[0][2]);
    assert.strictEqual(asg[0][3], 'EX_cable_lateral_raise', 'selected candidate sent');
    assert.ok(/^[\p{L}\p{N}_.:-]{8,64}$/u.test(asg[0][1]), 'opId shape');
    assert.ok(root.text.includes('Übung zugeordnet'), 'status message shown after assign');
  });

  // ---------- P7 migration: legacy JSON week rows -> flat per-day rows ----------
  await test('planBodyMigration: legacy Days_Json/Weights_Json week rows expand to flat day rows, idempotent, flat rows untouched', () => {
    const legacy = [
      { Metric_ID: 'B_old1', Week_Start: '2026-11-06', Date: '', Weights_Json: '[80,null,81]', Days_Json: '{"2026-11-08":{"kcal":2900,"weight":81.5,"muscleMass":33.2,"steps":8000}}', Waist_cm: 84, Chest_cm: 98, Measure_Date: '2026-11-08', Supersedes_ID: '', Source: 'manual', Source_File_ID: '', Op_ID: 'op1', Photo: '', Note: 'woche 1' },
      { ID: 'B_flat1', Date: '2026-11-14', Weight: 82 }];
    const p = ScreensCore.planBodyMigration(legacy);
    assert.strictEqual(p.legacy, 1);
    assert.strictEqual(p.days, 2); // 11-06 (weight 80 from the weights array), 11-08 (Days_Json wins: weight 81.5, kcal 2900)
    const r0 = p.appends[0];
    assert.strictEqual(r0.ID, 'B_mig_B_old1_20261106');
    assert.strictEqual(r0.Date, '2026-11-06');
    assert.strictEqual(r0.Weight, 80);
    const r1 = p.appends[1];
    assert.strictEqual(r1.Date, '2026-11-08');
    assert.strictEqual(r1.Weight, 81.5);
    assert.strictEqual(r1.Kcal, 2900);
    assert.strictEqual(r1.Waist, 84); // circumference lands on the measure-date row
    assert.strictEqual(r1.Chest, 98);
    assert.strictEqual(r1.Muscle_Mass, 33.2);
    assert.strictEqual(r1.Steps, 8000);
    assert.strictEqual(r0.Note, 'woche 1'); assert.strictEqual(r1.Note, 'woche 1');
    const p2 = ScreensCore.planBodyMigration(legacy.concat(p.appends));
    assert.strictEqual(p2.appends.length, 0);
    assert.ok(p2.skipped >= 1);
    // readers see the migrated week: day rows live, legacy row has no Date and is ignored by the flat-only reader
    const w = ScreensCore.latestBodyWeeks(legacy.concat(p.appends));
    const wk = w.filter((x) => x.weekStart === '2026-11-06')[0];
    assert.deepStrictEqual(wk.weights, [80, null, 81.5, null, null, null, null]);
    assert.strictEqual(wk.waist, 84); assert.strictEqual(wk.chest, 98); assert.strictEqual(wk.note, 'woche 1');
    assert.strictEqual(wk.days['2026-11-08'].muscleMass, 33.2); assert.strictEqual(wk.days['2026-11-08'].steps, 8000);
  });

  await test('planBodyMigration: legacy week rows with old-importer ids BM_yyyymmdd (id suffix) are NOT mistaken for flat day rows', () => {
    // the pre-flat importer wrote Metric_ID 'BM_' + yyyymmdd with weights in Weights_Json; the _\d{8}$ suffix must not skip them
    const legacy = [
      { Metric_ID: 'BM_20261106', Week_Start: '2026-11-06', Date: '2026-11-12', Weights_Json: '[{"d":"2026-11-06","kg":80},null,{"d":"2026-11-08","kg":81.5}]', Days_Json: '', Thigh_cm: 47, Supersedes_ID: '' },
      { ID: 'BM_20261113', Date: '2026-11-14', Weight: 82 }]; // already flat (new importer), no JSON
    const p = ScreensCore.planBodyMigration(legacy);
    assert.strictEqual(p.legacy, 1, 'BM_20261106 with Weights_Json counts as legacy');
    assert.strictEqual(p.days, 2);
    assert.ok(p.appends.every((r) => /^B_mig_BM_20261106_/.test(r.ID)));
    assert.strictEqual(p.appends.filter((r) => r.Date === '2026-11-06')[0].Weight, 80);
    assert.strictEqual(p.appends.filter((r) => r.Date === '2026-11-08')[0].Weight, 81.5);
    const w = ScreensCore.latestBodyWeeks(legacy.concat(p.appends));
    const wk = w.filter((x) => x.weekStart === '2026-11-06')[0];
    assert.deepStrictEqual(wk.weights, [80, null, 81.5, null, null, null, null]);
    assert.strictEqual(wk.count, 2);
    const wkFlat = w.filter((x) => x.weekStart === '2026-11-13')[0];
    assert.deepStrictEqual(wkFlat.weights, [null, 82, null, null, null, null, null], 'flat row untouched');
    const p2 = ScreensCore.planBodyMigration(legacy.concat(p.appends));
    assert.strictEqual(p2.appends.length, 0, 'idempotent');
  });

  if (failed) { console.log(failed + ' test(s) failed'); process.exit(1); }
  console.log('client_screens: all passed');
})();
