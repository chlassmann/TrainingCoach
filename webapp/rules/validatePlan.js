// @ts-check
'use strict';
/**
 * RM-09 validatePlan: code validators for an LLM/horizon plan (D57, D71).
 * Output {ok, issues, warnings}; `ok` depends on issues only. All numbers come from `params`.
 * Weekly volume of other days is taken from `ctx.weekVolume` as given; nothing is read from files.
 */
// Node and the bundle (build.mjs provides a module registry with `require`): one shared `require` path (D8).
/** Display helpers for the German texts (msg_de): decimal comma, TT.MM.JJJJ. @param {any} n @returns {string} */
const de = (n) => String(Math.round(Number(n) * 100) / 100).replace('.', ',');
/** @param {any} d ISO date or weekday name @returns {string} */
const deDay = (d) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(d)); return m ? m[3] + '.' + m[2] + '.' + m[1] : String(d); };

/** German display names of muscle groups / weekdays for msg_de (same labels as data/muscle_map.md; test german_output_test keeps them equal to ScreensCore). */
const GROUP_DE = { Chest: 'Brust', Back: 'Rücken', 'Side Delts': 'Seitliche Schulter', 'Rear Delts': 'Hintere Schulter', Biceps: 'Bizeps', Triceps: 'Trizeps', Quads: 'Quadrizeps', Hamstrings: 'Beinbeuger', Glutes: 'Gesäß', Calves: 'Waden' };
/** @param {any} g @returns {string} */
const gd = (g) => /** @type {any} */ (GROUP_DE)[String(g)] === undefined || !Object.prototype.hasOwnProperty.call(GROUP_DE, String(g)) ? String(g) : /** @type {any} */ (GROUP_DE)[String(g)];
const DAY_DE = { Mon: 'Mo', Tue: 'Di', Wed: 'Mi', Thu: 'Do', Fri: 'Fr', Sat: 'Sa', Sun: 'So' };
/** @param {any} w @returns {string} */
const dd = (w) => /** @type {any} */ (DAY_DE)[String(w)] === undefined || !Object.prototype.hasOwnProperty.call(DAY_DE, String(w)) ? String(w) : /** @type {any} */ (DAY_DE)[String(w)];

const deps = { ...require('./estimateMinutes'), ...require('./deloadSets'), ...require('./volumeWeek') };

/**
 * @typedef {{code:string, group?:string, exercise?:string, msg:string, msg_de:string}} Issue
 * @typedef {{exerciseId:string, kind?:'multi'|'iso', sets:any, supersetGroup?:string|null, weight?:number, reps?:number, repRange?:{min:number,max:number}, plateStep?:number, newDevice?:boolean, notes?:string, unavailable?:boolean}} Ex
 * @typedef {{date?:string, weekday:string, exercises:Ex[], anchors?:string[]}} Session
 * @typedef {{kind?:string, sessions:Session[]}} Plan
 */

/** @param {any} v */
const validSets = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;

const PLAN_WEEK = '2000-01-07'; // synthetic Friday: the plan is one pseudo week, rows carry it as Week_Start
const PLAN_DAY0 = Date.UTC(2000, 0, 7);
const MS_PER_DAY = deps.MS_PER_DAY; // single definition in volumeWeek
const isoDay = (/** @type {number} */ i) => new Date(PLAN_DAY0 + i * MS_PER_DAY).toISOString().slice(0, 10);

/**
 * Fractional sets of a plan through volumeWeek (one counting rule, D8): one legacy_exercise row per planned
 * exercise on a synthetic day per session; no RIR = counts as hard. Unmapped exercises are skipped.
 * @param {Plan} plan @param {any} exerciseMap @param {Record<string, any>} params
 */
function planVolume(plan, exerciseMap, params) {
  /** @type {Record<string, {direct:string[], indirect:string[]}>} */
  const map = {};
  /** @type {any[]} */
  const rows = [];
  plan.sessions.forEach((s, i) => {
    for (const ex of s.exercises) {
      const m = exerciseMap[ex.exerciseId];
      if (!m || m.Mapping_Status !== 'mapped' || !validSets(ex.sets)) continue;
      map[ex.exerciseId] = { direct: m.direct || [], indirect: m.indirect || [] };
      rows.push({ Granularity: 'legacy_exercise', Date: isoDay(i), Exercise_ID: ex.exerciseId, Sets_Count: ex.sets, Week_Start: PLAN_WEEK });
    }
  });
  const r = deps.volumeWeek({ rows, aliasMap: {}, exerciseMap: map, weekStart: PLAN_WEEK }, params);
  return { byGroup: r.byGroup, sessionFlags: r.flags.filter((f) => f.type === 'group_over_session_cap') };
}

/**
 * @param {{plan:Plan, ctx:any}} input
 * @param {Record<string, number>} params
 * @returns {{ok:boolean, issues:Issue[], warnings:{code:string, msg:string, msg_de:string}[]}}
 */
function validatePlan(input, params) {
  const { plan, ctx } = input;
  const map = ctx.exerciseMap || {};
  /** @type {Issue[]} */
  const issues = [];
  /** @type {{code:string, msg:string, msg_de:string}[]} */
  const warnings = [];
  const isWeek = plan.kind === 'week';
  const isDeload = !!(ctx.flags && ctx.flags.deload);

  // Per exercise: schema, catalogue, cardio/Hyrox, warm-up.
  for (const s of plan.sessions) {
    for (const ex of s.exercises) {
      const id = ex.exerciseId;
      if (!validSets(ex.sets)) issues.push({ code: 'sets_not_number', exercise: id, msg: `${id}: sets must be a number, got ${JSON.stringify(ex.sets)}`, msg_de: `${id}: Satzzahl ist keine Zahl (${JSON.stringify(ex.sets)})` });
      const m = map[id];
      if (!m || m.Mapping_Status !== 'mapped') {
        issues.push({ code: 'unmapped_exercise', exercise: id, msg: `${id}: not in the exercise catalogue`, msg_de: `${id}: nicht im Übungskatalog` });
        continue;
      }
      if (m.Category === 'cardio' || m.Category === 'hyrox') issues.push({ code: 'cardio_or_hyrox', exercise: id, msg: `${id}: cardio/Hyrox exercises are not allowed`, msg_de: `${id}: Cardio-/Hyrox-Übungen sind nicht erlaubt` });

      // rest_min_hours (hard): a planned exercise of a muscle group still inside its rest window violates the rule;
      // exercises the planner already flagged `unavailable` carry the reason instead and do not count as violations.
      const restBlocked = ctx.restBlocked || {};
      if (!ex.unavailable && Array.isArray(m.direct)) {
        for (const g of m.direct) {
          const blk = restBlocked[String(g).toLowerCase()];
          if (blk) issues.push({ code: 'rest_violation', group: g, exercise: id, msg: `${id}: ${blk.group} rest ${blk.hours}h < ${blk.restH}h (rule ${blk.ruleId})`, msg_de: `${id}: Ruhezeit ${blk.group} ${blk.hours}h < ${blk.restH}h (Regel ${blk.ruleId})` });
        }
      }

      // Pitfall guard: New_Device = ja without a calibration/progression-basis hint in Notes (Kalibrierung/Abweichung nicht markiert).
      if (ex.newDevice === true && !/kalibrier|progressionsbasis|abweichung/i.test(String(ex.notes || ''))) {
        warnings.push({ code: 'new_device_without_note', msg: `${id}: New_Device = ja but Notes carry no calibration/progression-basis hint`, msg_de: `${id}: neues Gerät, aber in den Notizen fehlt der Hinweis auf Kalibrierung/Progressionsbasis` });
      }
    }
  }

  // One exercise in at most one session per Friday-Thursday training week, counting already performed dates (ctx.weekExerciseDates).
  const weekKey = (/** @type {string} */ d) => {
    const ms = Date.parse(d + 'T00:00:00Z');
    return new Date(ms - ((new Date(ms).getUTCDay() + 2) % 7) * MS_PER_DAY).toISOString().slice(0, 10);
  };
  /** @type {Map<string, string>} */
  const usedOn = new Map();
  for (const [id, dates] of Object.entries(ctx.weekExerciseDates || {})) {
    for (const d of /** @type {string[]} */ (dates)) usedOn.set(id + '|' + weekKey(d), d);
  }
  for (const s of plan.sessions) {
    if (!s.date || !/^\d{4}-\d{2}-\d{2}$/.test(s.date)) continue;
    for (const ex of s.exercises) {
      const key = ex.exerciseId + '|' + weekKey(s.date);
      const other = usedOn.get(key);
      if (other && other !== s.date) issues.push({ code: 'exercise_repeated_in_week', exercise: ex.exerciseId, msg: `${ex.exerciseId}: planned on ${s.date}, already used on ${other} in the same training week`, msg_de: `${ex.exerciseId}: am ${deDay(s.date)} geplant, in derselben Trainingswoche schon am ${deDay(other)}` });
      usedOn.set(key, s.date);
    }
  }

  // Session checks: group cap per session (core groups only, like volumeWeek), time, hard preferences.
  const vol = planVolume(plan, map, { ...params, core_groups: ctx.coreGroups });
  for (const f of vol.sessionFlags) {
    const s = plan.sessions[(Date.parse(f.date) - PLAN_DAY0) / MS_PER_DAY];
    issues.push({ code: 'group_over_session_cap', group: f.group, msg: `${f.group}: ${f.value} sets on ${s ? s.weekday : f.date} exceed the session cap ${f.cap}`, msg_de: `${gd(f.group)}: ${de(f.value)} Sätze am ${s ? dd(s.weekday) : deDay(f.date)} über dem Einheiten-Cap von ${de(f.cap)}` });
  }
  for (const s of plan.sessions) {
    const timed = s.exercises
      .filter((e) => validSets(e.sets))
      .map((e) => {
        const m = map[e.exerciseId];
        const kind = e.kind || (m && (m.indirect || []).length ? 'multi' : 'iso');
        return { ...e, kind, sets: e.sets };
      });
    if (deps.dayKind(s.weekday)) {
      const est = deps.estimateMinutes({ plan: { exercises: timed }, weekday: s.weekday }, params);
      const budget = ctx.dayBudgetMin && ctx.dayBudgetMin[s.weekday];
      const limit = typeof budget === 'number' ? Math.min(budget, est.cap) : est.cap; // budget never above the cap
      if (est.minutes > limit) issues.push({ code: 'over_time', msg: `${s.weekday}: estimated ${est.minutes} min exceeds ${limit} min`, msg_de: `${dd(s.weekday)}: geschätzt ${de(est.minutes)} Min, erlaubt sind ${de(limit)} Min` });
    } else {
      issues.push({ code: 'unknown_weekday', msg: `${JSON.stringify(s.weekday)} is not a weekday name`, msg_de: `${JSON.stringify(s.weekday)} ist kein Wochentag` });
    }

    for (const pref of ctx.preferences || []) {
      if (!pref.Active || pref.Priority !== 'hard' || !pref.Rule_Json || pref.Rule_Json.in_superset !== 'dumbbell_only') continue;
      for (const ex of s.exercises) {
        const m = map[ex.exerciseId];
        if (!m || !ex.supersetGroup) continue;
        const inScope = pref.Scope_Type === 'family' ? m.Family === pref.Scope_Value : ex.exerciseId === pref.Scope_Value;
        if (inScope && m.Equipment_Type !== 'dumbbell') issues.push({ code: 'preference_violation', exercise: ex.exerciseId, msg: pref.Text_DE || pref.Rule_ID, msg_de: pref.Text_DE || 'Nutzerregel ' + pref.Rule_ID });
      }
    }
  }

  // Week sums per core group: lower bound only for a full week and only without a cap (D71).
  const sums = vol.byGroup;
  for (const g of ctx.coreGroups || []) {
    const n = (sums[g] || 0) + ((ctx.weekVolume && ctx.weekVolume[g]) || 0);
    const capKey = deps.weekCapKey(g);
    if (capKey in params) {
      if (n > params[capKey]) issues.push({ code: 'group_over_week_cap', group: g, msg: `${g}: ${n} sets exceed the weekly cap ${params[capKey]}`, msg_de: `${gd(g)}: ${de(n)} Sätze über dem Wochen-Cap von ${de(params[capKey])}` });
      continue;
    }
    if (n > params['corridor.ok.max']) issues.push({ code: 'group_over_week_cap', group: g, msg: `${g}: ${n} sets above corridor ${params['corridor.ok.max']}`, msg_de: `${gd(g)}: ${de(n)} Sätze über dem Wochenkorridor (max. ${de(params['corridor.ok.max'])})` });
    if (isWeek && !isDeload && n < params['corridor.ok.min']) issues.push({ code: 'week_below_corridor', group: g, msg: `${g}: ${n} sets below corridor ${params['corridor.ok.min']}`, msg_de: `${gd(g)}: ${de(n)} Sätze unter dem Wochenkorridor (min. ${de(params['corridor.ok.min'])})` });
  }

  // No progression while pain_mode.
  if (ctx.gateState && ctx.gateState.mode === 'pain_mode') {
    for (const s of plan.sessions) {
      for (const ex of s.exercises) {
        const last = ctx.lastLoads && ctx.lastLoads[ex.exerciseId];
        if (last && typeof ex.weight === 'number' && ex.weight > last.weight) issues.push({ code: 'pain_mode_progression', exercise: ex.exerciseId, msg: `${ex.exerciseId}: ${ex.weight} kg above last load ${last.weight} kg in pain mode`, msg_de: `${ex.exerciseId}: ${de(ex.weight)} kg über dem letzten Gewicht (${de(last.weight)} kg) im Schmerzmodus` });
      }
    }
  }

  // Deload (D74): no set cut; weight lowered by deload.load.pct, reps raised by deload.reps.add.min..max (cap deload.reps.cap), per exercise.
  if (isDeload && ctx.basePlan) {
    for (const s of plan.sessions) {
      const bs = ctx.basePlan.sessions.find((/** @type {any} */ x) => (s.date ? x.date === s.date : x.weekday === s.weekday));
      for (const ex of s.exercises) {
        const b = (bs && bs.exercises.find((/** @type {any} */ x) => x.exerciseId === ex.exerciseId))
          || ctx.basePlan.sessions.flatMap((/** @type {any} */ x) => x.exercises).find((/** @type {any} */ x) => x.exerciseId === ex.exerciseId);
        if (!b) continue;
        for (const code of deps.exerciseIssues(b, ex, params)) {
          issues.push({ code: 'deload_' + code, exercise: ex.exerciseId, msg: `${ex.exerciseId}: deload rule violated (${code})`, msg_de: `${ex.exerciseId}: Deload-Regel verletzt` });
        }
      }
      // An exercise of the base session that is gone from the matched session = all its sets cut.
      for (const b of (bs && bs.exercises) || []) {
        if (!s.exercises.some((x) => x.exerciseId === b.exerciseId)) issues.push({ code: 'deload_sets_cut', exercise: b.exerciseId, msg: `${b.exerciseId}: dropped from the deload session (sets cut)`, msg_de: `${b.exerciseId}: fehlt in der Deload-Einheit (Sätze gekürzt)` });
      }
    }
    if (isWeek) { // a base session that is missing from a full-week deload plan
      for (const bs of ctx.basePlan.sessions) {
        if (plan.sessions.some((s) => (s.date ? s.date === bs.date : s.weekday === bs.weekday))) continue;
        for (const b of bs.exercises) issues.push({ code: 'deload_sets_cut', exercise: b.exerciseId, msg: `${b.exerciseId}: session ${bs.date || bs.weekday} missing from the deload plan (sets cut)`, msg_de: `${b.exerciseId}: Einheit ${(bs.date ? deDay(bs.date) : dd(bs.weekday))} fehlt im Deload-Plan (Sätze gekürzt)` });
      }
    }
  }

  // Anchors of the base plan must stay in their session.
  if (ctx.basePlan) {
    for (const bs of ctx.basePlan.sessions) {
      const cur = plan.sessions.find((s) => (s.date ? s.date === bs.date : s.weekday === bs.weekday));
      // A day plan only covers its own day: base sessions it does not contain are not checked (D78).
      if (!cur && !isWeek) continue;
      for (const a of bs.anchors || []) {
        if (!cur || !cur.exercises.some((e) => e.exerciseId === a)) issues.push({ code: 'anchor_changed', exercise: a, msg: `${a}: anchor of ${bs.date || bs.weekday} dropped or replaced`, msg_de: `${a}: Ankerübung vom ${(bs.date ? deDay(bs.date) : dd(bs.weekday))} fehlt oder wurde ersetzt` });
      }
    }
  }

  // Soft warnings (full week only): pull directions and overhead triceps.
  if (isWeek) {
    const meta = plan.sessions.flatMap((s) => s.exercises).map((e) => map[e.exerciseId] || {});
    if (!meta.some((m) => m.Movement_Pattern === 'vertical_pull')) warnings.push({ code: 'no_vertical_pull', msg: 'no vertical pull in the week', msg_de: 'Kein vertikaler Zug in der Woche' });
    if (!meta.some((m) => m.Movement_Pattern === 'horizontal_pull')) warnings.push({ code: 'no_horizontal_pull', msg: 'no horizontal pull in the week', msg_de: 'Kein horizontaler Zug in der Woche' });
    if (!meta.some((m) => m.Movement_Pattern === 'triceps_overhead')) warnings.push({ code: 'no_overhead_triceps', msg: 'no overhead triceps exercise in the week', msg_de: 'Keine Trizepsübung über Kopf in der Woche' });
  }

  return { ok: issues.length === 0, issues, warnings };
}

if (typeof module !== 'undefined') module.exports = { validatePlan };
