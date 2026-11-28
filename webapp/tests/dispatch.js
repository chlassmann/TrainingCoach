// @ts-check
'use strict';
/**
 * Golden dispatchers (test-only). One entry per rule function: maps the golden case input to the output shape the
 * case's `expected` uses. Kept out of webapp/rules/*.js so the production modules ship no test code (D8, D67).
 * Rule logic keeps the signature fn(input, params).
 */
/**
 * RULES_BUNDLE=<path to dist/rules.gs> runs the same dispatchers against the built bundle, evaluated in a bare vm
 * context (no require/module/process, like Apps Script) instead of the Node modules (tests/test_bundle.js).
 */
const bundle = process.env.RULES_BUNDLE
  ? (() => {
    const vm = require('vm');
    const ctx = vm.createContext({});
    vm.runInContext(require('fs').readFileSync(process.env.RULES_BUNDLE, 'utf8'), ctx);
    return ctx.Rules;
  })()
  : null;
const R = (/** @type {string} */ n) => bundle || require('../rules/' + n + '.js');

/** @type {Record<string, (input:any, params:Record<string, any>) => any>} */
module.exports = {
  applyReadiness: (input, params) => {
    const r = R('applyReadiness').applyReadiness(input, params);
    return { plan_exercises: r.plan.exercises, modifier: r.modifier, gateRequired: r.gateRequired };
  },
  e1rm: (input, params) => ({ value: R('e1rm').e1rm(input, params) }),
  nextLoad: (input, params) => R('nextLoad').nextLoad(input, params),
  topSetBackoff: (input, params) => R('topSetBackoff').topSetBackoff(input, params),
  parseWeight: (input, params) => R('parseWeight').parseWeight(input, params),
  safetyGate: (input, params) => R('safetyGate').safetyGate(input, params),
  estimateMinutes: (input, params) => {
    const r = R('estimateMinutes').estimateMinutes(input, params);
    return { ...r, suggestions_first: r.suggestions[0] };
  },
  lastLoad: (input, params) => {
    const out = R('lastLoad').lastLoad(input, params);
    return { ...out, rowIds: out.rows.map((/** @type {{Set_ID:string}} */ r) => r.Set_ID) };
  },
  validatePlan: (input, params) => R('validatePlan').validatePlan(input, params),
  volumeWeek: (input, params) => R('volumeWeek').volumeWeek(input, params),
  /** input.call selects deloadSets (default) or checkDeload. */
  deloadSets: (input, params) => {
    const { deloadSets, checkDeload } = R('deloadSets');
    if (input.call === 'checkDeload') return checkDeload(input, params);
    const r = deloadSets(input, params);
    /** @type {string[]} */
    const inv = [];
    const ins = input.plan.exercises;
    if (ins.every((/** @type {{sets:number}} */ e, /** @type {number} */ i) => r.plan.exercises[i].sets === e.sets)) inv.push('sets_unchanged');
    if (checkDeload({ before: r.capped, after: r.plan.exercises }, params).ok) inv.push('checkDeload_ok');
    if (r.plan.exercises.every((/** @type {any} */ e) => typeof e.lastTopWeight !== 'number' || !(e.weight > e.lastTopWeight))) inv.push('top_weight_lte_lastTopWeight');
    return { plan_exercises: r.plan.exercises, group_sets: r.group_sets, invariants: inv };
  },
};
