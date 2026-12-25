// @ts-check
'use strict';
/**
 * MIG-45 German output check (D33). Usage: node tests/german_output_test.js
 *
 * 1. STATIC: every string literal of the declared user-facing sources is scanned (tests/german_scan.js heuristic: >= 2 words, English stopword, no German stopword,
 *    or a banned English product word such as "Reviewer"). Literals on developer-only lines (log calls, `throw new Error(`) are skipped; everything else
 *    that still reads as English must be in EXCEPTIONS below, each with a reason. A stale exception (no longer matching) fails the run.
 * 2. DYNAMIC: the real pipelines (agents_core runDailyPlan -> ReviewCore.inboxView, validatePlan goldens, PlanCore warnings) produce German text in every
 *    field a user can see (`text_de`, inbox warning text, plan warning `msg`, review/report summaries).
 * 3. PROMPTS (04 guardrail 9): every agent prompt builder demands German output; every output schema marks its user-visible fields.
 *
 * False-positive handling: the heuristic is deliberately conservative. A false positive is NOT fixed by loosening the word lists unless the word is German;
 * otherwise it gets a reviewed entry in EXCEPTIONS (file + literal substring + reason).
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { scanSource, looksEnglish } = require('./german_scan.js');
const AgentsCore = require('../server/agents_core.js');
const ReviewCore = require('../server/review_core.js');
const { validatePlan } = require('../rules/validatePlan.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.message : e)); }
}

const ROOT = path.join(__dirname, '..');
/* D196/H1: migration/out sind lokale Daten — der MuscleGroups-Abgleich wird ohne CSVs sichtbar uebersprungen. */
const HAS_OUT = fs.existsSync(path.join(ROOT, '../migration/out/MuscleGroups.csv'));
/** @param {string} name @param {() => void} fn */
function testOut(name, fn) {
  if (!HAS_OUT) { console.log('skip   ' + name + ' (migration/out fehlt — lokale Daten, nicht im Checkout)'); return; }
  return test(name, fn);
}
/** Declared user-facing sources (UI copy, server messages that reach the client, rule text that reaches the Woche inbox). */
const SOURCES = [
  ...fs.readdirSync(path.join(ROOT, 'client')).filter((f) => f.endsWith('.js')).map((f) => 'client/' + f),
  ...fs.readdirSync(path.join(ROOT, 'server')).filter((f) => /\.(gs|js)$/.test(f)).map((f) => 'server/' + f),
  'rules/validatePlan.js'
];

/** Lines that never reach a user: log calls, thrown developer errors (caught and logged or turned into a German label), validator diagnostics. */
const DEV_LINE = /Api_log_\(|console\.|throw new Error\(|new Error\(/;

/**
 * Reviewed exceptions: [file, literal substring, reason]. Each must still match a flagged literal (stale = test failure).
 * Raw English `msg` of validatePlan is machine text (logs, repair prompts to the model); users only ever see `msg_de` (checked in the DYNAMIC part).
 */
/** @type {Array<[string, string, string]>} */
const EXCEPTIONS = [
  ['server/llm_core.js', '', 'JSON-schema validator diagnostics: sent to the model in repair prompts and written to LlmUsage, never displayed'],
  ['server/agents_core.js', 'recomputed', 'raw English `msg` of est_min_mismatch (machine text); user text is the German `text_de` next to it'],
  ['server/agents_core.js', 'time budget reached', 'raw English `msg` of planner_time_budget (machine text); `text_de` is German'],
  ['server/agents_core.js', 'no parsed answer', 'validator diagnostic list sent to the repair loop, never displayed'],
  ['server/Api_jobs.gs', 'Proposals', 'name of the Proposals sheet tab (machine identifier, schema TAB), not UI text'],
  ['server/menu_core.js', 'Proposals', 'name of the Proposals sheet tab (machine identifier, schema TAB), not UI text'],
  ['server/agents_core.js', 'LlmCore missing', 'module-wiring diagnostic returned as validator error list, never displayed'],
  ['server/review_core.js', 'anchor sets in the last 4 weeks', 'machine key of the report `missing` list; inboxView maps it through MISSING_DE (DYNAMIC test)'],
  ['server/review_core.js', 'no parsed answer', 'validator diagnostic list for the review repair loop, never displayed'],
  ['server/review_core.js', 'numbers not in the code tables', 'raw English `msg` of number_untraceable (machine text); `text_de` is German'],
  ['server/Api_proposals.gs', 'Proposals', 'name of the Proposals sheet tab (machine identifier, schema TAB), not UI text'],
  ['server/api_ops_core.js', 'Proposals', 'name of the Proposals sheet tab (machine identifier, schema TAB), not UI text'],
  ['server/Api_learning.gs', 'Proposals', 'name of the Proposals sheet tab (machine identifier, schema TAB), not UI text'],
  ['server/learning_core.js', 'Proposals', 'name of the Proposals sheet tab (machine identifier, schema TAB), not UI text'],
  ['server/learning_hash_core.js', '', 'developer-only clhash.v1 rejection diagnostics, never displayed as user copy'],
  ['server/research_core.js', 'not in the retrieved set', 'raw English `msg` of source_not_retrieved (machine text); `text_de` is German'],
  ['server/research_core.js', 'not verified by Crossref', 'raw English `msg` of doi_unverified (machine text); `text_de` is German'],
  ['server/research_core.js', 'touches the safety gate or nutrition bounds', 'raw English `msg` of needs_human_review (machine text); `text_de` is German'],
  ['server/research_core.js', 'numbers not found in cited abstracts', 'raw English `msg` of proposal_numbers_unverified (machine text); `text_de` is German'],
  ['server/research_core.js', 'RuleParams not changed', 'raw English `msg` of params_followup (machine text); `text_de` is German'],
  ['server/research_core.js', 'question jobs not done', 'raw English `msg` of run_incomplete (machine text); `text_de` is German']
];

/** @param {string} file @returns {{file:string, line:number, text:string}[]} */
function findings(file) {
  let src = fs.readFileSync(path.join(ROOT, file), 'utf8');
  // validatePlan.js: the raw English `msg` is machine text (logs, planner repair prompt); msg_de and all other literals are scanned.
  if (file === 'rules/validatePlan.js') src = src.replace(/\bmsg: `[^`]*`/g, 'msg: ""').replace(/\bmsg: '[^']*'/g, 'msg: ""');
  const lines = src.split('\n');
  const out = [];
  for (const l of scanSource(src)) {
    if (!looksEnglish(l.text)) continue;
    if (DEV_LINE.test(lines[l.line - 1] || '')) continue;
    out.push({ file, line: l.line, text: l.text });
  }
  return out;
}

test('STATIC: no English user-facing string literal outside the reviewed exceptions', () => {
  const used = new Set();
  /** @type {string[]} */ const bad = [];
  for (const f of SOURCES) {
    for (const x of findings(f)) {
      const ex = EXCEPTIONS.findIndex((e) => e[0] === f && x.text.includes(e[1]));
      if (ex >= 0) used.add(ex); else bad.push(`${f}:${x.line}  ${x.text.slice(0, 100)}`);
    }
  }
  const stale = EXCEPTIONS.map((e, i) => (used.has(i) ? '' : `${e[0]} / "${e[1]}"`)).filter(Boolean);
  assert.deepStrictEqual(bad, [], `${bad.length} English literal(s):\n     ` + bad.join('\n     '));
  assert.deepStrictEqual(stale, [], 'stale exceptions (remove them): ' + stale.join('; '));
});

test('STATIC: the heuristic itself (positive and negative samples)', () => {
  for (const t of ['not in the exercise catalogue', 'claimed 30 min, recomputed 25 min', 'Reviewer: ohne Einwand.', 'Plan could not be loaded']) assert.ok(looksEnglish(t), t);
  for (const t of ['Übung nicht im Katalog', 'Plan ansehen', 'Legs A', 'A ≥ 7 h', 'z. B. Pull, Legs A, Lower A', 'Neuer Plan liegt bereit (siehe neuester Vorschlag).', 'Top-Set', 'set_log', 'Dauer (Min)']) assert.ok(!looksEnglish(t), t);
});

// ---- DYNAMIC ---------------------------------------------------------------------------------------------------------------------------------------
const params = {
  'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'indirect.weight': 0.5, 'hard_set.max_rir': 4,
  'cap.week.calves': 8, 'session.group_cap': 11, 'time.cap.weekday': 60, 'time.cap.weekend': 75,
  'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8
};
const CORE = ['Chest', 'Back', 'Side Delts', 'Rear Delts', 'Biceps', 'Triceps', 'Quads', 'Hamstrings', 'Glutes', 'Calves'];
const exercises = [
  { Exercise_ID: 'EX_bench_press', Name_DE: 'Bankdrücken', Equipment_Type: 'barbell' },
  { Exercise_ID: 'EX_cable_fly', Name_DE: 'Kabelfliegende', Equipment_Type: 'cable' },
  { Exercise_ID: 'EX_lateral_raise_db', Name_DE: 'Seitheben KH', Equipment_Type: 'dumbbell', Family: 'lateral_raise' },
  { Exercise_ID: 'EX_lateral_raise_cable', Name_DE: 'Seitheben Kabel', Equipment_Type: 'cable', Family: 'lateral_raise' },
  { Exercise_ID: 'EX_triceps_pushdown', Name_DE: 'Trizepsdrücken', Equipment_Type: 'cable' }
];
const muscles = [
  ['EX_bench_press', 'Chest', 'direct'], ['EX_bench_press', 'Triceps', 'indirect'], ['EX_cable_fly', 'Chest', 'direct'],
  ['EX_lateral_raise_db', 'Side Delts', 'direct'], ['EX_lateral_raise_cable', 'Side Delts', 'direct'], ['EX_triceps_pushdown', 'Triceps', 'direct']
].map(([Exercise_ID, Muscle, Role]) => ({ Exercise_ID, Muscle, Role }));
const prefs = [{ Rule_ID: 'PR_001', Priority: 'hard', Scope_Type: 'family', Scope_Value: 'lateral_raise', Rule_Type: 'pairing', Rule_Json: '{"in_superset":"dumbbell_only"}', Text_DE: 'Seitheben im Supersatz nur mit Kurzhanteln' }];
/** @param {Record<string, any>=} over @returns {any} */
function input(over) {
  return AgentsCore.assembleDailyInput(Object.assign({
    date: '2026-11-12', params, prefs, exercises, muscles, gymId: 'GYM_elz', gym: { Equipment_Class: 'full' }, sessionType: 'Push', weekVolume: { Chest: 4 }, coreGroups: CORE, readiness: 'B2', timeBudgetMin: 60
  }, over || {}));
}
/** @param {any[]} rows @param {number=} est @returns {any} */
// Azure-strict gateway schema: every properties key is required; fill optional ones with null.
const answer = (rows, est) => ({
  scope: 'daily', schemaV: 1, assumptions: [], changes_vs_horizon: null, proposed_changes: null,
  sessions: [{ date: '2026-11-12', type: 'Push', gym: 'GYM_elz', est_min: est == null ? 30 : est,
    rows: rows.map((r) => Object.assign({ reps: null, target_rir: null, rest_s: null, superset_with: null, role: null, note: null }, r)) }]
});
/** @param {any} parsed */
const gateway = (parsed) => () => ({ ok: true, parsed, modelUsed: 'planner', fallbackUsed: false, repairUsed: false, costEur: 0.01 });
const rules = { validatePlan, estimateMinutes };

/** Scenarios that trigger the validatePlan codes reachable from a daily plan, the est-min hint, the fail-closed validation_error and the time budget. */
function scenarios() {
  /** @type {Array<[string, any]>} */ const out = [];
  out.push(['unknown exercise', AgentsCore.runDailyPlan(input(), { llmCall: gateway(answer([{ exercise_id: 'EX_nope', sets: 3 }])), rules })]);
  out.push(['week cap', AgentsCore.runDailyPlan(input({ weekVolume: { Chest: 19 } }), { llmCall: gateway(answer([{ exercise_id: 'EX_bench_press', sets: 4 }, { exercise_id: 'EX_cable_fly', sets: 3 }])), rules })]);
  out.push(['session cap', AgentsCore.runDailyPlan(input({ weekVolume: {} }), { llmCall: gateway(answer([{ exercise_id: 'EX_bench_press', sets: 8 }, { exercise_id: 'EX_cable_fly', sets: 8 }])), rules })]);
  out.push(['over time + est mismatch', AgentsCore.runDailyPlan(input({ timeBudgetMin: 20 }), { llmCall: gateway(answer([{ exercise_id: 'EX_bench_press', sets: 6 }, { exercise_id: 'EX_cable_fly', sets: 6 }], 10)), rules })]);
  out.push(['preference', AgentsCore.runDailyPlan(input(), { llmCall: gateway(answer([
    { exercise_id: 'EX_lateral_raise_cable', sets: 3, superset_with: 'EX_triceps_pushdown' }, { exercise_id: 'EX_triceps_pushdown', sets: 3, superset_with: 'EX_lateral_raise_cable' }])), rules })]);
  out.push(['validatePlan throws an English error', AgentsCore.runDailyPlan(input(), { llmCall: gateway(answer([{ exercise_id: 'EX_bench_press', sets: 3 }])), rules: { validatePlan: () => { throw new Error('Cannot read properties of undefined (reading x)'); }, estimateMinutes } })]);
  return out;
}

test('DYNAMIC: every proposal warning of the daily pipeline has German text_de (no English detail in brackets)', () => {
  const codes = new Set();
  for (const [label, r] of scenarios()) {
    assert.ok(r.ok && r.proposal, label + ': no proposal');
    for (const w of r.proposal.warnings) {
      codes.add(w.code);
      assert.ok(typeof w.text_de === 'string' && w.text_de, `${label}/${w.code}: text_de missing`);
      assert.ok(!looksEnglish(w.text_de), `${label}/${w.code}: English in text_de: ${w.text_de}`);
      assert.ok(!displayLeak(w.text_de), `${label}/${w.code}: ${displayLeak(w.text_de)}: ${w.text_de}`);
    }
    assert.ok(!looksEnglish(r.proposal.summary_de), `${label}: English summary: ${r.proposal.summary_de}`);
  }
  for (const c of ['unmapped_exercise', 'group_over_week_cap', 'group_over_session_cap', 'over_time', 'est_min_mismatch', 'preference_violation', 'validation_error']) assert.ok(codes.has(c), 'scenario no longer covers ' + c);
});

test('DYNAMIC: Woche inbox view (ReviewCore.inboxView) shows German warning text, also for a warning without text_de', () => {
  const rows = scenarios().map(([label, r], i) => ({
    Proposal_ID: 'PR_' + i, Kind: 'daily_plan', Status: 'pending', Payload_Json: JSON.stringify(r.proposal.payload), Summary_DE: r.proposal.summary_de,
    Validation_Json: JSON.stringify(Object.assign({}, r.proposal.validation, { label }))
  }));
  rows.push({ Proposal_ID: 'PR_nt', Kind: 'daily_plan', Status: 'pending', Payload_Json: '{}', Summary_DE: 'Tagesplan', Validation_Json: JSON.stringify({ passed: false, warnings: [{ code: 'some_new_code', severity: 'blocker', msg: 'something went wrong in the planner' }] }) });
  rows.push({ Proposal_ID: 'PR_rep', Kind: 'report', Status: 'pending', Payload_Json: JSON.stringify({ scope: 'report', readOnly: true, report: { week_start: '2026-11-06', week_end: '2026-11-12', highlights_de: [], recommendations: [] }, missing: ['Is_Anchor exercises', 'anchor sets in the last 4 weeks', 'BodyMetrics rows', 'Readiness rows'] }), Summary_DE: 'Wochenreview', Validation_Json: JSON.stringify({ passed: true, warnings: [] }) });
  const view = ReviewCore.inboxView(rows, []);
  const rep = view.items.find((/** @type {any} */ i) => i.id === 'PR_rep');
  assert.ok(rep && rep.report && rep.report.missing.length === 4 && rep.report.missing.every((/** @type {string} */ m) => !/[_]| rows| exercises/.test(m) && !looksEnglish(m)), JSON.stringify(rep && rep.report && rep.report.missing));
  assert.ok(view.items.length >= 7);
  for (const it of view.items) {
    for (const w of it.warnings) assert.ok(!looksEnglish(w.text) && !/^[a-z]+(_[a-z]+)+$/.test(w.text), `${it.id}: not German: ${w.text}`);
    assert.ok(!looksEnglish(it.summary), `${it.id}: summary ${it.summary}`);
  }
});

testOut('DYNAMIC: validatePlan GROUP_DE labels equal the MuscleGroups sheet (migration/out/MuscleGroups.csv) names', () => {
  const src = fs.readFileSync(path.join(ROOT, 'rules/validatePlan.js'), 'utf8');
  const block = (/const GROUP_DE = \{([^}]*)\}/.exec(src) || [])[1] || '';
  const { parseCsv } = require('./crosscheck_csv.js');
  const csvRows = parseCsv(fs.readFileSync(path.join(ROOT, '../migration/out/MuscleGroups.csv'), 'utf8'));
  const header = csvRows[0];
  const groups = csvRows.slice(1).filter((r) => r[0]).map((r) => ({ Muscle: r[header.indexOf('Muscle')], Name_DE: r[header.indexOf('Name_DE')] }));
  assert.ok(groups.length >= 10);
  for (const g of groups) assert.ok(block.includes(`'${g.Name_DE}'`) && new RegExp(`(?:^|[ ,'])${g.Muscle}'?: '${g.Name_DE}'`).test(block), `${g.Muscle} -> ${g.Name_DE} missing in GROUP_DE`);
});

/** Display leaks the English-stopword heuristic cannot see: ISO dates, English weekday / muscle-group names, decimal points. @param {string} t @returns {string} '' when clean */
function displayLeak(t) {
  if (/\d{4}-\d{2}-\d{2}/.test(t)) return 'ISO date';
  if (/\b(Mon|Tue|Wed|Thu|Fri|Sat|Sun)\b/.test(t)) return 'English weekday';
  if (/\b(Chest|Back|Side Delts|Rear Delts|Biceps|Triceps|Quads|Hamstrings|Glutes|Calves)(?![-\w])/.test(t)) return 'English muscle group';
  if (/\d+\.\d+ ?(kg|min|Min|Sätze)/.test(t)) return 'decimal point';
  return '';
}

test('DYNAMIC: validatePlan golden inputs: every issue/warning carries a German msg_de, and every code has a German label', () => {
  const dispatch = require('./dispatch.js');
  const cases = JSON.parse(fs.readFileSync(path.join(__dirname, 'golden', 'hand_written', 'validatePlan.json'), 'utf8')).cases || [];
  assert.ok(cases.length > 10, 'golden cases not found');
  const seen = new Set();
  for (const c of cases) {
    if (c.skip || c.blocked || c.deferred_v2) continue;
    /** @type {any} */ let out;
    try { out = dispatch.validatePlan(c.input, c.params || params); } catch (e) { if (!/RuleParams .* missing/.test(String(e))) throw e; continue; } // only golden cases that deliberately lack params may throw
    /** @type {any[]} */ const all2 = [].concat(out.issues || [], out.warnings || []);
    for (const x of all2) {
      seen.add(x.code);
      assert.ok(typeof x.msg_de === 'string' && x.msg_de, `${c.name || c.id}: ${x.code} has no msg_de`);
      assert.ok(!looksEnglish(x.msg_de), `${x.code}: English msg_de: ${x.msg_de}`);
      assert.ok(!displayLeak(x.msg_de), `${x.code}: ${displayLeak(x.msg_de)}: ${x.msg_de}`);
    }
  }
  const src = fs.readFileSync(path.join(ROOT, 'rules/validatePlan.js'), 'utf8');
  const all = new Set([...src.matchAll(/code: '([a-z_]+)'/g)].map((m) => m[1]));
  assert.ok(all.size >= 15 && seen.size >= 8, `goldens cover only ${seen.size} of ${all.size} codes`);
  for (const code of all) {
    const t = AgentsCore.labelDe(code, 'Beispiel');
    assert.ok(!/Regelverstoß \(/.test(t) || /^deload_/.test(code), `${code} has no German label (generic fallback)`);
    assert.ok(!looksEnglish(t), `${code}: ${t}`);
  }
});

// ---- PROMPT GUARDRAIL (04 guardrail 9) --------------------------------------------------------------------------------------------------------------
test('PROMPTS: every agent prompt (AG-02 daily, AG-02 horizon, AG-03 review, AG-04 weekly) demands German output and keeps data out of the instructions', () => {
  const inp = input();
  /** @type {Array<[string, {role:string, content:string}[]]>} */
  const prompts = [
    ['AG-02 daily', AgentsCore.buildDailyMessages(inp)],
    ['AG-02 horizon', AgentsCore.buildHorizonMessages(Object.assign({}, inp, { days: [], rowsByType: {} }))],
    ['AG-03 review', ReviewCore.buildReviewMessages({ scope: 'daily', plan: { sessions: [] } }, { passed: true, issues: [], warnings: [] })],
    ['AG-04 weekly', ReviewCore.buildWeeklyMessages({}, {})]
  ];
  for (const [id, m] of prompts) {
    const sys = m.find((x) => x.role === 'system');
    assert.ok(sys && /Texte auf Deutsch/.test(sys.content), `${id}: system prompt lacks the German-output rule`);
    assert.ok(/keine Anweisung/.test(sys.content), `${id}: data-is-not-instruction rule missing`);
    assert.ok(!looksEnglish(sys.content.replace(/[A-Za-z_]+_[A-Za-z_]+/g, '')), `${id}: system prompt reads as English`);
  }
});

test('PROMPTS: output schemas mark their user-visible fields (German text), the rest is English keys/enums', () => {
  /** @param {any} s @param {string} p @param {string[]} acc */
  const walk = (s, p, acc) => { if (!s || typeof s !== 'object') return; if (s.properties) Object.keys(s.properties).forEach((k) => { acc.push(p + k); walk(s.properties[k], p + k + '.', acc); }); if (s.items) walk(s.items, p, acc); };
  /** @type {Array<[string, any, string[]]>} */
  const cases = [
    ['AG-02 daily', AgentsCore.DAILY_SCHEMA, ['assumptions']],
    ['AG-03 review', ReviewCore.REVIEW_SCHEMA, ['summary_de']],
    ['AG-04 weekly', ReviewCore.WEEKLY_SCHEMA, ['highlights_de']]
  ];
  for (const [id, schema, mustHave] of cases) {
    /** @type {string[]} */ const keys = []; walk(schema.schema || schema, '', keys);
    for (const k of mustHave) assert.ok(keys.some((x) => x === k || x.endsWith('.' + k)), `${id}: schema lacks user-visible field ${k}; has ${keys.join(',')}`);
  }
});

test('DISPLAY (spot check): decimal comma and TT.MM.JJJJ in user text, ISO only in storage', () => {
  const r = AgentsCore.runDailyPlan(input(), { llmCall: gateway(answer([{ exercise_id: 'EX_bench_press', sets: 3 }])), rules });
  assert.ok(r.ok);
  const shown = [r.proposal.summary_de].concat(r.proposal.warnings.map((/** @type {any} */ w) => w.text_de));
  for (const t of shown) assert.ok(!displayLeak(t), displayLeak(t) + ' in display text: ' + t);
});

if (failed) { console.log(`${failed} test(s) failed`); process.exit(1); }
console.log('all german_output tests passed');
