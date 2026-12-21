// @ts-check
'use strict';
/**
 * MIG-41 replay acceptance: the last 4 real Fri-Thu weeks of data/training_log.csv become planning inputs; a FAKE LLM answers with the recorded session
 * (what the user really trained) or a constructed defect; the whole job pipeline (AgentsCore.executeJob: gate, planner, repair loop, validatePlan, proposal row)
 * runs. Assertion: every draft that an INDEPENDENT oracle (own fractional-set arithmetic on data/exercise_map.csv, not validatePlan) flags for a session-cap,
 * week-cap/corridor or preference violation reaches the proposal inbox with a blocker warning. No real LLM, no proxy, no Sheet. Usage: node tests/replay_plan_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const AgentsCore = require('../server/agents_core.js');
const ReviewCore = require('../server/review_core.js');
const { validatePlan } = require('../rules/validatePlan.js');
const { estimateMinutes } = require('../rules/estimateMinutes.js');

const DATA = path.join(__dirname, '../../fixtures/legacy-snapshot/data');
/* D196/H1: liest fixtures/legacy-snapshot (lokale Trainingsdaten, bewusst nicht im oeffentlichen Repo) —
   ohne die Daten wird der ganze File sichtbar uebersprungen statt rot zu werden. */
if (!fs.existsSync(DATA)) { console.log('replay_plan_test: skipped (fixtures/legacy-snapshot nicht im Checkout — lokale Daten)'); process.exit(0); }
const read = (/** @type {string} */ f) => { const t = fs.readFileSync(path.join(DATA, f), 'utf8'); return t.charCodeAt(0) === 0xFEFF ? t.slice(1) : t; };

/** @param {string} text @returns {string[][]} RFC-4180-ish CSV (quotes, embedded newlines) */
function parseCsv(text) {
  /** @type {string[][]} */ const rows = [];
  let row = [], cur = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cur += '"'; i++; } else q = false; } else cur += c; continue; }
    if (c === '"') q = true; else if (c === ',') { row.push(cur); cur = ''; } else if (c === '\n') { row.push(cur); rows.push(row); row = []; cur = ''; } else if (c !== '\r') cur += c;
  }
  if (cur || row.length) { row.push(cur); rows.push(row); }
  return rows.filter((r) => r.length > 1);
}

const params = {
  'corridor.target.min': 12, 'corridor.target.max': 16, 'corridor.ok.min': 10, 'corridor.ok.max': 20, 'indirect.weight': 0.5, 'hard_set.max_rir': 4,
  'cap.week.calves': 8, 'session.group_cap': 11, 'time.cap.weekday': 60, 'time.cap.weekend': 75, 'est.multi.min': 3.75, 'est.iso.min': 2, 'est.superset_round.min': 3.75, 'est.overhead.min': 8
};
const CORE = ['Chest', 'Back', 'Side Delts', 'Rear Delts', 'Biceps', 'Triceps', 'Quads', 'Hamstrings', 'Glutes', 'Calves'];
const CAP = { Calves: params['cap.week.calves'] };

// --- catalogue from the real log (keyword mapping of data/exercise_map.csv, same first-match rule as tests/check_volume_real_log.js) ---
const kw = parseCsv(read('exercise_map.csv')).slice(1).map((r) => ({ kw: r[0].toLowerCase(), direct: (r[1] || '').split(';').map((s) => s.trim()).filter(Boolean), indirect: (r[2] || '').split(';').map((s) => s.trim()).filter(Boolean) }));
const log = parseCsv(read('training_log.csv'));
const H = log[0];
const ci = (/** @type {string} */ n) => H.indexOf(n);
const iso = (/** @type {string} */ de) => { const [d, m, y] = de.trim().split('.'); return `${y}-${m}-${d}`; };
const slug = (/** @type {string} */ s) => 'EX_' + s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 56);
/** @type {Record<string, {direct:string[], indirect:string[], name:string}>} */ const cat = {};
/** @type {{date:string, id:string, sets:number, type:string}[]} */ const rec = [];
log.slice(1).forEach((r) => {
  const name = (r[ci('Exercise')] || '').trim(); const date = r[ci('Datum')];
  const m = kw.find((k) => name.toLowerCase().includes(k.kw));
  const sets = parseInt(String(r[ci('Sets')]), 10);
  if (!m || !date || !(sets >= 1)) return;
  const id = slug(name);
  cat[id] = { direct: m.direct, indirect: m.indirect, name };
  rec.push({ date: iso(date), id, sets: Math.min(sets, 8), type: String(r[ci('Session_Type')] || '').split(' ')[0] });
});
// constructed-defect exercises
cat.EX_mut_bench = { direct: ['Chest'], indirect: ['Triceps'], name: 'Mut Bench' };
cat.EX_mut_fly = { direct: ['Chest'], indirect: [], name: 'Mut Fly' };
cat.EX_mut_lat_cable = { direct: ['Side Delts'], indirect: [], name: 'Mut Seitheben Kabel' };
cat.EX_mut_pushdown = { direct: ['Triceps'], indirect: [], name: 'Mut Pushdown' };
const exercises = Object.keys(cat).map((id) => ({ Exercise_ID: id, Name_DE: cat[id].name, Equipment_Type: id === 'EX_mut_lat_cable' ? 'cable' : '', Family: id === 'EX_mut_lat_cable' ? 'lateral_raise' : undefined }));
/** @type {{Exercise_ID:string, Muscle:string, Role:string}[]} */ const muscles = [];
Object.keys(cat).forEach((id) => { cat[id].direct.forEach((g) => muscles.push({ Exercise_ID: id, Muscle: g, Role: 'direct' })); cat[id].indirect.forEach((g) => muscles.push({ Exercise_ID: id, Muscle: g, Role: 'indirect' })); });
const prefs = [{ Rule_ID: 'PR_001', Priority: 'hard', Scope_Type: 'family', Scope_Value: 'lateral_raise', Rule_Type: 'pairing', Rule_Json: '{"in_superset":"dumbbell_only"}', Text_DE: 'Seitheben im Supersatz nur mit Kurzhanteln', Active: 'TRUE' }];

/** Independent oracle: fractional sets per group of rows [{id, sets}]. @param {{id:string, sets:number}[]} rows @returns {Record<string, number>} */
function fracSets(rows) {
  /** @type {Record<string, number>} */ const g = {};
  rows.forEach((r) => { const c = cat[r.id]; c.direct.forEach((x) => { g[x] = (g[x] || 0) + r.sets; }); c.indirect.forEach((x) => { g[x] = (g[x] || 0) + r.sets * params['indirect.weight']; }); });
  return g;
}
/** Oracle verdict for a session on top of the week-to-date volume: the violation classes of the acceptance criterion. */
function oracle(/** @type {{id:string, sets:number, superset_with?:string}[]} */ rows, /** @type {Record<string, number>} */ weekBefore) {
  /** @type {string[]} */ const v = [];
  const s = fracSets(rows);
  Object.keys(s).forEach((g) => {
    if (CORE.indexOf(g) < 0) return;
    if (s[g] > params['session.group_cap']) v.push('group_over_session_cap');
    const cap = /** @type {any} */ (CAP)[g];
    const wk = (weekBefore[g] || 0) + s[g];
    if (cap !== undefined ? wk > cap : wk > params['corridor.ok.max']) v.push('group_over_week_cap');
  });
  if (rows.some((r) => r.id === 'EX_mut_lat_cable' && r.superset_with && !/lateral|db|kh/i.test(cat[r.superset_with].name))) v.push('preference_violation');
  return Array.from(new Set(v));
}

// --- the last 4 Fri-Thu weeks present in the log ---
const weeks = Array.from(new Set(rec.map((r) => ReviewCore.weekStartOf(r.date)))).sort().slice(-4);
/** @param {string} date @param {any} parsed @param {Record<string, number>} weekVolume @returns {any[]} warnings in the inbox row */
function pipeline(date, parsed, weekVolume) {
  /** @type {any[]} */ const appended = [];
  const input = AgentsCore.assembleDailyInput({ date, params, prefs, exercises, muscles, gymId: 'GYM_x', gym: { Equipment_Class: 'full' }, sessionType: parsed.sessions[0].type, weekVolume, coreGroups: CORE, readiness: 'B2', timeBudgetMin: 75 });
  const env = { loadInput: () => input, llmCall: () => ({ ok: true, parsed, modelUsed: 'fake', costEur: 0 }), rules: { validatePlan, estimateMinutes }, findProposalByJob: () => null, appendProposal: (/** @type {any} */ r) => appended.push(r), enqueueJob: () => ({ ok: true }), nowIso: () => '2026-11-11T10:00:00.000Z' };
  const r = AgentsCore.executeJob({ Job_ID: 'J_' + date, Op_ID: 'op_' + date, Type: 'daily_plan', Params_Json: JSON.stringify({ date }) }, env);
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(appended.length, 1);
  assert.strictEqual(appended[0].Status, 'pending', 'nothing is applied');
  return JSON.parse(appended[0].Validation_Json).warnings;
}
/** @param {string} date @param {string} type @param {any[]} rows */
const draftOf = (date, type, rows) => ({ scope: 'daily', schemaV: 1, assumptions: [], sessions: [{ date, type: ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody'].includes(type) ? type : 'Other', rows: rows.map((r) => ({ exercise_id: r.id, sets: r.sets, superset_with: r.superset_with || null })) }] });

let checked = 0, violating = 0, recordedViolating = 0;
/** @type {string[]} */ const lines = [];
weeks.forEach((ws) => {
  const dates = Array.from(new Set(rec.filter((r) => ReviewCore.weekStartOf(r.date) === ws).map((r) => r.date))).sort();
  /** @type {Record<string, number>} */ let weekSoFar = {};
  dates.forEach((d) => {
    const rows = rec.filter((r) => r.date === d);
    // recorded draft: what the user really trained (rows de-duplicated per exercise, sets summed up to the schema max)
    /** @type {Record<string, any>} */ const merged = {};
    rows.forEach((r) => { merged[r.id] = merged[r.id] || { id: r.id, sets: 0 }; merged[r.id].sets = Math.min(8, merged[r.id].sets + r.sets); });
    const recorded = Object.keys(merged).slice(0, 14).map((k) => merged[k]);
    /** @type {{label:string, rows:any[], before:Record<string, number>}[]} */
    const drafts = [{ label: 'recorded', rows: recorded, before: weekSoFar }];
    if (d === dates[0]) { // constructed defects once per replayed week (non-vacuous even when the user's real weeks were clean)
      drafts.push({ label: 'cap+16chest', rows: recorded.concat([{ id: 'EX_mut_bench', sets: 8 }, { id: 'EX_mut_fly', sets: 8 }]).slice(-14), before: weekSoFar });
      drafts.push({ label: 'week+3chest@19', rows: [{ id: 'EX_mut_bench', sets: 3 }], before: { Chest: 19 } });
      drafts.push({ label: 'pref cable lateral raise superset', rows: [{ id: 'EX_mut_lat_cable', sets: 3, superset_with: 'EX_mut_pushdown' }, { id: 'EX_mut_pushdown', sets: 3, superset_with: 'EX_mut_lat_cable' }], before: weekSoFar });
    }
    drafts.forEach((dr) => {
      const verdict = oracle(dr.rows, dr.before);
      const warnings = pipeline(d, draftOf(d, rows[0].type, dr.rows), dr.before);
      checked++;
      if (verdict.length) {
        violating++; if (dr.label === 'recorded') recordedViolating++;
        verdict.forEach((code) => assert.ok(warnings.some((/** @type {any} */ w) => w.code === code && w.severity === 'blocker' && w.text_de), `${d} ${dr.label}: oracle says ${code}, inbox warnings: ${warnings.map((/** @type {any} */ w) => w.code).join(',')}`));
      }
    });
    weekSoFar = Object.assign({}, weekSoFar);
    Object.entries(fracSets(recorded)).forEach(([g, n]) => { weekSoFar[g] = (weekSoFar[g] || 0) + n; });
  });
  lines.push(`week ${ws}: ${dates.length} sessions`);
});

assert.strictEqual(weeks.length, 4, 'the log has at least 4 Fri-Thu weeks');
assert.ok(violating >= weeks.length * 3, 'the replay is not vacuous: at least the 3 constructed defects per week were flagged by the oracle (got ' + violating + ')');
console.log(lines.join('\n'));
console.log(`replay_plan_test: ${checked} drafts through the job pipeline, ${violating} oracle violations (${recordedViolating} in recorded sessions), every one carried a blocker warning in the inbox row`);
