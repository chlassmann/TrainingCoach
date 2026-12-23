// @ts-check
'use strict';
/**
 * FN-13 decideProposal core (05 FN-13, E-overview step 0, D131/D134). PURE: no Sheet, no clock, no lock; Api_proposals.gs does the I/O under ONE script lock and
 * executes the returned plan. `decide` re-validates the apply payload (never trusts the stored draft), returns the rows to write and the ChangeLog rows.
 * Kinds without an apply target are refused on accept (APPLY_UNAVAILABLE), never silently marked accepted; decline/defer work for every kind.
 * Global `ProposalCore` (build.mjs ships server/*_core.js as ProposalCore.gs).
 */
var ProposalCore = (function () {
  var KINDS = ['daily_plan', 'horizon', 'deload', 'principle_param', 'principle_text', 'principle_logic', 'exercise_alias', 'report', 'preference', 'session_edit', 'review_finding'];
  var STATUSES = ['pending', 'accepted', 'declined', 'deferred', 'accepted_needs_release'];
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'Other'];
  var PREF_ENUMS = {
    Priority: ['hard', 'soft'],
    Scope_Type: ['global', 'exercise', 'superset', 'muscle', 'week_count', 'session_type'],
    Rule_Type: ['exclude', 'require', 'pairing', 'order', 'cap', 'ui', 'note', 'rest_min_hours']
  };
  var DECISIONS = { accept: 'accepted', decline: 'declined', defer: 'deferred' };
  var DEFAULT_SESSION_CAP = 11; // Prinzip 1: <= ~11 fractional sets per group and session
  var DEFAULT_WEEK_MAX = 20;    // acceptable corridor maximum (10-20); the target corridor 12-16 is the planner's job, the apply guard only blocks the hard edge
  var HORIZON_MAX_CHANGES = 20;

  /** Formula guard: single copy in ApiCore.safeText (global in Apps Script, required in Node). @param {any} v @param {number} max @returns {string} */
  function safeText(v, max) { var g = /** @type {any} */ (globalThis); var core = g.ApiCore || /** @type {any} */ (require)('./api_core.js'); return core.safeText(v, max); }
  /** @returns {any} */
  function learningCore() { var g = /** @type {any} */ (globalThis); return g.LearningCore || require('./learning_core.js'); }
  /** @returns {any} */
  function learningEval() { var g = /** @type {any} */ (globalThis); return g.LearningEvalCore || require('./learning_eval_core.js'); }
  /** @returns {any} */
  function learningHash() { var g = /** @type {any} */ (globalThis); return g.LearningHashCore || require('./learning_hash_core.js'); }
  /** @param {string} code @param {string} msg */
  function err(code, msg) { return { err: { code: code, msg: msg } }; }
  /** Same truthy rule as the rest of the codebase (plan_core/agents_core/llm_core/Api_isTrue_): bool cells arrive as boolean, CSV seeds as 'TRUE'. @param {any} v */
  function isTrue_(v) { return v === true || /^(true|yes|ja|1)$/i.test(String(v == null ? '' : v).trim()); }
  /** @param {any} v @returns {boolean} */
  function isIsoDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')); }
  /** @param {string} iso @returns {boolean} */
  function isFriday(iso) { return new Date(iso + 'T00:00:00Z').getUTCDay() === 5; }
  /** @param {any} v @returns {number} */
  function revOf(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  /** D159: the planner stores its LLM answer under `payload.plan` ({plan:{sessions:[...]}}); older/other rows carry it at the top level. @param {any} payload @returns {any} the part with `sessions` */
  function planOf(payload) { return payload && payload.plan && typeof payload.plan === 'object' && Array.isArray(payload.plan.sessions) ? payload.plan : payload; }
  /** D160: readable name from a plan-side id: EX_dumbbell_lateral_raise_behind_back -> "dumbbell lateral raise behind back". @param {string} id @returns {string} */
  function idToName(id) { return String(id || '').replace(/^EX_/, '').replace(/_/g, ' ').trim() || String(id || ''); }

  /**
   * One write step: mode 'append' (new row) or 'update' (row with row[keyCol] rewritten, caller holds the lock). Row cells are plain strings/numbers.
   * @typedef {{tab:string, mode:'append'|'update', keyCol?:string, row:any}} Write
   */

  /** @param {any} ctx @param {string} prefix @returns {string} */
  function newId(ctx, prefix) { return ctx.newId(prefix); }

  /** ChangeLog row (TAB-18) of an applied proposal. @param {any} ctx @param {any} req @param {string} proposalId @param {string} entity @param {string} entityId @param {string} action @param {any} before @param {any} after */
  function change(ctx, req, proposalId, entity, entityId, action, before, after) {
    return { Change_ID: newId(ctx, 'CH'), Ts: req.nowIso, Entity: entity, Entity_ID: String(entityId), Action: action, Before_Json: before == null ? '' : JSON.stringify(before), After_Json: after == null ? '' : JSON.stringify(after), Source: 'proposal', Proposal_ID: proposalId, Reason: 'Vorschlag ' + proposalId + ' übernommen' };
  }

  /**
   * Accept-time repair for proposals stored before the NL fix persisted the validated rule: a rule with an
   * out-of-enum Priority/Scope_Type/Rule_Type is downgraded to a note rule (same shape as the NlCore.validateRuleJson
   * downgrade) and Text_DE falls back to the proposal's German text, so old pending rows stay acceptable.
   * Everything else stays strict in applyPreference. @param {any} rule @param {string} [fallbackText] @returns {any|null}
   */
  function normalizeStoredRule_(rule, fallbackText) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule)) return null;
    /** @type {any} */ var out = rule;
    var bad = false;
    for (var k in PREF_ENUMS) if (PREF_ENUMS[/** @type {'Priority'|'Scope_Type'|'Rule_Type'} */ (k)].indexOf(String(rule[k])) < 0) bad = true;
    if (bad) out = { Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: null, Supersedes: rule.Supersedes || '', Text_DE: '' };
    out = Object.assign({}, out);
    if (!safeText(out.Text_DE, 300)) out.Text_DE = safeText(fallbackText || '', 300);
    return out;
  }

  /** @param {any} rule payload rule @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}} */
  function applyPreference(rule, ctx, req, proposalId) {
    if (!rule || typeof rule !== 'object') return err('VALIDATION', 'Regel fehlt im Vorschlag.');
    for (var k in PREF_ENUMS) if (PREF_ENUMS[/** @type {'Priority'|'Scope_Type'|'Rule_Type'} */ (k)].indexOf(String(rule[k])) < 0) return err('VALIDATION', 'Regel: Feld ' + k + ' ist ungültig.');
    var text = safeText(rule.Text_DE, 300);
    if (!text) return err('VALIDATION', 'Regel: Text fehlt.');
    var scopeValue = safeText(rule.Scope_Value == null ? '' : rule.Scope_Value, 100);
    if (scopeValue.charAt(0) === "'") return err('VALIDATION', 'Regel: Bereich enthält ein unzulässiges Zeichen am Anfang.'); // ids/scopes never start with = + - @
    var ruleJson = '';
    if (rule.Rule_Json != null && rule.Rule_Json !== '') {
      if (typeof rule.Rule_Json === 'string') { try { JSON.parse(rule.Rule_Json); } catch { return err('VALIDATION', 'Regel: Rule_Json ist kein gültiges JSON.'); } ruleJson = rule.Rule_Json; }
      else ruleJson = JSON.stringify(rule.Rule_Json);
      if (ruleJson.length > 2000) return err('VALIDATION', 'Regel: Rule_Json ist zu lang.');
    }
    var supersedes = rule.Supersedes ? String(rule.Supersedes) : '';
    /** @type {any} */ var old = null;
    if (supersedes) {
      (ctx.preferences || []).forEach(function (/** @type {any} */ p) { if (String(p.Rule_ID) === supersedes) old = p; });
      if (!old) return err('VALIDATION', 'Regel: die zu ersetzende Regel ' + safeText(supersedes, 40) + ' existiert nicht.');
      if (!isTrue_(old.Active)) return err('VALIDATION', 'Regel: die zu ersetzende Regel ' + safeText(supersedes, 40) + ' ist nicht aktiv (Active=' + safeText(old.Active, 10) + ').');
    }
    var id = newId(ctx, 'RUL');
    /** @type {any} */ var created = { Rule_ID: id, Priority: String(rule.Priority), Scope_Type: String(rule.Scope_Type), Scope_Value: scopeValue, Rule_Type: String(rule.Rule_Type), Rule_Json: ruleJson, Text_DE: text, Stated_On: req.nowIso.slice(0, 10), Source: 'proposal', Active: 'TRUE', Supersedes: supersedes, Rev: 1 };
    /** @type {Write[]} */ var writes = [{ tab: 'Preferences', mode: 'append', row: created }];
    var changes = [change(ctx, req, proposalId, 'preference', id, 'create', null, created)];
    if (old) {
      var deact = Object.assign({}, old, { Active: 'FALSE', Rev: revOf(old.Rev) + 1 });
      writes.push({ tab: 'Preferences', mode: 'update', keyCol: 'Rule_ID', row: deact });
      changes.push(change(ctx, req, proposalId, 'preference', supersedes, 'deactivate', old, deact));
    }
    return { writes: writes, changes: changes };
  }

  /**
   * HorizonTargets edits (TAB-34): each change {weekStart (Friday), sessionType, muscle, target | delta}. All-or-nothing: every change validated, then the WEEK SUM per
   * muscle is checked against caps[muscle] (e.g. calves 8) or the week maximum, so one adjusted session cannot push the week out of the corridor (pitfall "Tagesweise Drift").
   * @param {any} changesIn @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyHorizon(changesIn, ctx, req, proposalId) {
    if (!Array.isArray(changesIn) || !changesIn.length) return err('VALIDATION', 'Keine Änderungen im Vorschlag.');
    if (changesIn.length > HORIZON_MAX_CHANGES) return err('VALIDATION', 'Zu viele Änderungen in einem Vorschlag.');
    var params = ctx.params || {};
    var sessionCap = typeof params.session_cap === 'number' ? params.session_cap : DEFAULT_SESSION_CAP;
    var weekMax = typeof params.week_max === 'number' ? params.week_max : DEFAULT_WEEK_MAX;
    var caps = ctx.caps || {};
    var muscles = ctx.validMuscles || [];
    /** @type {Record<string, any>} */ var table = {};
    /** @param {any} r @returns {string} */
    var key = function (r) { return [r.Week_Start, r.Session_Type, r.Muscle].join('|'); };
    (ctx.horizonTargets || []).forEach(function (/** @type {any} */ r) { table[key(r)] = { exists: true, row: r, target: Number(r.Target_Sets) }; });
    /** @type {Record<string, {before:any, after:any, isNew:boolean, base:any}>} */ var edits = {};
    for (var i = 0; i < changesIn.length; i++) {
      var c = changesIn[i] || {};
      if (!isIsoDate(c.weekStart) || !isFriday(c.weekStart)) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Wochenbeginn muss ein Freitag sein.');
      if (SESSION_TYPES.indexOf(String(c.sessionType)) < 0) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Einheitentyp ungültig.');
      if (muscles.indexOf(String(c.muscle)) < 0) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Muskelgruppe unbekannt.');
      var k = [c.weekStart, c.sessionType, c.muscle].join('|');
      var cur = table[k];
      /** @type {number} */ var target;
      if (typeof c.target === 'number') target = c.target;
      else if (typeof c.delta === 'number' && cur) target = cur.target + c.delta;
      else return err('VALIDATION', 'Änderung ' + (i + 1) + ': Zielwert muss eine Zahl sein (bei Delta muss die Zeile existieren).');
      if (!isFinite(target) || target < 0 || target > sessionCap) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Sätze je Einheit müssen zwischen 0 und ' + sessionCap + ' liegen.');
      target = Math.round(target * 2) / 2;
      if (edits[k]) return err('VALIDATION', 'Änderung ' + (i + 1) + ': dieselbe Zeile doppelt.');
      edits[k] = { before: cur ? cur.row : null, after: null, isNew: !cur, base: { Week_Start: c.weekStart, Session_Type: c.sessionType, Muscle: c.muscle, target: target } };
    }
    /** @type {Record<string, boolean>} */ var touched = {};
    Object.keys(edits).forEach(function (k2) { var b = edits[k2].base; touched[b.Week_Start + '|' + b.Muscle] = true; });
    for (var wk in touched) {
      var muscle = wk.split('|')[1];
      var sum = 0;
      Object.keys(table).forEach(function (k2) { var r = table[k2].row; if (r.Week_Start + '|' + r.Muscle === wk) sum += (edits[k2] ? edits[k2].base.target : Number(r.Target_Sets)); });
      Object.keys(edits).forEach(function (k2) { var b = edits[k2].base; if (!table[k2] && b.Week_Start + '|' + b.Muscle === wk) sum += b.target; });
      var limit = typeof caps[muscle] === 'number' ? caps[muscle] : weekMax;
      if (sum > limit) return err('VALIDATION', 'Die Woche ' + wk.split('|')[0] + ' hätte ' + sum + ' Sätze für ' + muscle + ' (Grenze ' + limit + ').');
    }
    /** @type {Write[]} */ var writes = [];
    /** @type {any[]} */ var changes = [];
    Object.keys(edits).forEach(function (k2) {
      var e = edits[k2]; var b = e.base;
      var after = { Week_Start: b.Week_Start, Session_Type: b.Session_Type, Muscle: b.Muscle, Target_Sets: b.target, Notes: e.before ? String(e.before.Notes || '') : '', Rev: e.before ? revOf(e.before.Rev) + 1 : 1 };
      writes.push({ tab: 'HorizonTargets', mode: e.isNew ? 'append' : 'update', keyCol: 'Week_Start|Session_Type|Muscle', row: after });
      changes.push(change(ctx, req, proposalId, 'horizon', k2, e.isNew ? 'create' : 'update', e.before, after));
    });
    return { writes: writes, changes: changes };
  }

  /** @param {any} ctx @returns {Record<string,any[]>} */
  function learningTables(ctx) {
    return ctx.tables || { Exercises: ctx.exercises || [], ExerciseMuscle: ctx.exerciseMuscle || [], Preferences: ctx.preferences || [], HorizonTargets: ctx.horizonTargets || [],
      RuleParams: ctx.ruleParams || [], Sessions: ctx.sessions || [], Sets: ctx.sets || [], Readiness: ctx.readiness || [], Proposals: ctx.proposals || [], EvidenceLog: ctx.evidenceLog || [],
      LearningExperiments: ctx.learningExperiments || [], SafetyEvents: ctx.safetyEvents || [], PlanSessions: ctx.planSessions || [], Principles: ctx.principles || [], GymEquipment: ctx.gymEquipment || [] };
  }

  /** @param {any} experiment @param {any} ctx @returns {{ok:boolean,reason?:string,change?:any}} */
  function validateLearningChange(experiment, ctx) {
    var change = experiment && experiment.change;
    if (!change || typeof change !== 'object') return { ok: false, reason: 'change_missing' };
    var type = String(change.type || '');
    if (type === 'duration_calibration') {
      var minutes = Number(change.minutes), estimates = experiment.baseline && experiment.baseline.baselineEstimatedMinutes;
      if (!Array.isArray(estimates)) estimates = [estimates];
      if (!Number.isFinite(minutes) || minutes === 0 || Math.abs(minutes) > 10 || !estimates.length || estimates.some(function (/** @type {any} */ value) { return !Number.isFinite(Number(value)) || Number(value) <= 0 || Math.abs(minutes) > Math.abs(Number(value)) * 0.2 + 1e-9; })) return { ok: false, reason: 'duration_clamp' };
      return { ok: true, change: { type: type, minutes: minutes } };
    }
    if (type === 'volume_adjust') {
      var delta = Number(change.delta), horizon = ctx.horizonTargets || [];
      if ((delta !== 1 && delta !== -1) || !isIsoDate(change.weekStart) || !isFriday(change.weekStart) || SESSION_TYPES.indexOf(String(change.sessionType)) < 0) return { ok: false, reason: 'volume_shape' };
      if ((ctx.validMuscles || []).length && ctx.validMuscles.indexOf(String(change.muscle)) < 0) return { ok: false, reason: 'volume_muscle' };
      /** @type {any} */ var current = null;
      horizon.forEach(function (/** @type {any} */ row) { if (String(row.Week_Start) === String(change.weekStart) && String(row.Session_Type) === String(change.sessionType) && String(row.Muscle) === String(change.muscle)) current = row; });
      if (!current || !Number.isFinite(Number(current.Target_Sets))) return { ok: false, reason: 'volume_baseline_missing' };
      var target = Number(current.Target_Sets) + delta, params = ctx.params || {};
      var sessionCap = typeof params.session_cap === 'number' ? params.session_cap : DEFAULT_SESSION_CAP, weekMax = typeof params.week_max === 'number' ? params.week_max : DEFAULT_WEEK_MAX;
      var weekSum = delta;
      horizon.forEach(function (/** @type {any} */ row) { if (String(row.Week_Start) === String(change.weekStart) && String(row.Muscle) === String(change.muscle)) weekSum += Number(row.Target_Sets) || 0; });
      var muscleCap = ctx.caps && typeof ctx.caps[String(change.muscle)] === 'number' ? ctx.caps[String(change.muscle)] : weekMax;
      if (target < 0 || target > sessionCap || weekSum > Math.min(weekMax, muscleCap)) return { ok: false, reason: 'volume_cap' };
      if (typeof params.week_min === 'number' && weekSum < params.week_min) return { ok: false, reason: 'volume_corridor' };
      return { ok: true, change: { type: type, weekStart: String(change.weekStart), sessionType: String(change.sessionType), muscle: String(change.muscle), delta: delta, validated: true } };
    }
    if (type === 'substitution_preference') {
      var idPattern = /^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u;
      if (change.validated !== true || !idPattern.test(String(change.plannedExerciseId || '')) || !idPattern.test(String(change.alternativeExerciseId || '')) || change.plannedExerciseId === change.alternativeExerciseId) return { ok: false, reason: 'substitution_shape' };
      var revisionsNow = ctx.learningRevisions || learningCore().revisions(learningTables(ctx));
      var compatible = learningCore().compatibility({ tables: learningTables(ctx), revisions: revisionsNow, availableExerciseIds: ctx.availableExerciseIds || [] }, String(change.plannedExerciseId), String(change.alternativeExerciseId), String(change.gymId || ''));
      if (!compatible.ok || String(change.planRevision) !== String(revisionsNow.planRevision) || JSON.stringify(change.directMuscles || []) !== JSON.stringify(compatible.directMuscles || []) || String(change.movementPattern || '') !== String(compatible.movementPattern || '')) return { ok: false, reason: String(compatible.reason || 'substitution_stale') };
      return { ok: true, change: Object.assign({}, change, { validated: true, directMuscles: compatible.directMuscles, movementPattern: compatible.movementPattern, planRevision: revisionsNow.planRevision }) };
    }
    return { ok: false, reason: 'change_allowlist' };
  }

  /** @param {any} sc @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}} */
  function applyLearningExperiment(sc, ctx, req, proposalId) {
    if (String(ctx.learningMode || 'off') !== 'active') return err('LEARNING_MODE', 'Lern-Experimente sind derzeit nicht aktiv. Bitte zuerst in den Einstellungen den aktiven Modus wählen.');
    if (ctx.learningSafetyActive === false) return err('SAFETY_STOP', 'Das Lern-System ist wegen eines Safety-Ereignisses pausiert.');
    var experiment = sc && sc.experiment;
    if (!experiment || !experiment.candidateEnvelope || !experiment.candidateId || !experiment.baseline || !experiment.baseline.sourceRows) return err('VALIDATION', 'Learning-Experiment unvollständig.');
    /** @type {string} */ var candidateId;
    /* P1-6 review fix: the SAME truncation opts as learning_core.candidate() — a re-hash without them fails accept-time
       validation for any envelope carrying a long string. 4096 = LIMITS.stringBytes: only inputs that previously threw
       are affected, every hash computed before P1-6 stays valid. */
    try { candidateId = learningHash().candidateId(experiment.candidateEnvelope, { truncateStrings: 4096 }); } catch { return err('VALIDATION', 'Learning-Kandidat ist nicht kanonisch.'); }
    if (candidateId !== String(experiment.candidateId)) return err('VALIDATION', 'Learning-Kandidaten-Hash stimmt nicht mit dem Inhalt überein.');
    var envelope = experiment.candidateEnvelope, envelopeSignal = envelope.signal || {};
    if (String(envelope.spec_version || '') !== 'clhash.v1' || String(envelope.rule_id || '') !== String(experiment.ruleId || '') || Number(envelope.rule_version) !== Number(experiment.ruleVersion) ||
      String(envelope.scope_key || '') !== String(experiment.scopeKey || '') || String(envelope.evidence_revision || '') !== String(experiment.evidenceRevision || '') ||
      String(envelope.baseline_revision || '') !== String(experiment.baselineRevision || '') || String(envelopeSignal.planRevision || '') !== String(experiment.planRevision || '') || !String(experiment.planRevision || '')) {
      return err('VALIDATION', 'Learning-Envelope und Experiment-Revisions sind nicht eindeutig aneinander gebunden.');
    }
    if (!Number.isInteger(Number(experiment.ruleVersion)) || Number(experiment.ruleVersion) < 1 || !learningEval().validRuleChange(experiment.ruleId, experiment.change)) return err('VALIDATION', 'Learning-Regel und Änderungsart passen nicht zusammen.');
    /** @type {string} */ var changeDigest, signalDigest;
    try {
      changeDigest = learningHash().hashCanonical(JSON.stringify(learningCore().decimalStrings(experiment.change)));
      signalDigest = learningHash().hashCanonical(JSON.stringify(experiment.candidateEnvelope.signal && experiment.candidateEnvelope.signal.change));
    } catch { return err('VALIDATION', 'Learning-Änderung ist nicht kanonisch.'); }
    if (changeDigest !== signalDigest) return err('VALIDATION', 'Learning-Änderung und signierter Kandidateninhalt passen nicht zusammen.');
    var tables = learningTables(ctx), revisionsNow = ctx.learningRevisions || learningCore().revisions(tables);
    if (String(experiment.evidenceRevision) !== String(revisionsNow.evidenceRevision) || String(experiment.planRevision) !== String(revisionsNow.planRevision)) return err('STALE_REV', 'Evidenz oder Plan wurde geändert; bitte einen neuen Learning-Vorschlag prüfen.');
    var currentBaseline = learningCore().currentBaselineRevision({ Baseline_Json: JSON.stringify(experiment.baseline), Baseline_Revision: experiment.baselineRevision }, tables);
    if (String(experiment.baselineRevision) !== currentBaseline) return err('STALE_REV', 'Die Trainingsdaten der Baseline wurden korrigiert; bitte einen neuen Learning-Vorschlag prüfen.');
    var validated = validateLearningChange(experiment, ctx);
    if (!validated.ok) return err('VALIDATION', 'Learning-Änderung abgelehnt: ' + String(validated.reason));
    var initialOutcome = experiment.initialOutcome || {};
    if (String(experiment.change.type || '') === 'duration_calibration') {
      var artifact = initialOutcome.duration_evaluation;
      var artifactRow = { Outcome_Json: JSON.stringify(initialOutcome), Evidence_Revision: experiment.evidenceRevision, Baseline_Revision: experiment.baselineRevision };
      if (!learningEval().durationArtifactValid(artifactRow, experiment.change) || !artifact || String(envelopeSignal.holdoutArtifactDigest || '') !== String(artifact.artifact_digest || '')) return err('VALIDATION', 'Duration-Artefakt ist nicht aktiviert, nicht intakt oder nicht an den Kandidaten gebunden.');
    } else if (Object.keys(initialOutcome).length) return err('VALIDATION', 'Unerwartetes Initial-Outcome.');
    var until = Date.parse(String(experiment.evaluateUntil)), after = Date.parse(String(experiment.evaluateAfter || req.nowIso)), now = Date.parse(req.nowIso);
    var minOutcomes = Number(experiment.minOutcomes);
    if (!isFinite(until) || !isFinite(after) || until <= now || after > until || !Number.isInteger(minOutcomes) || minOutcomes < 1 || minOutcomes > 100) return err('VALIDATION', 'Auswertungsfenster oder Mindest-Outcomes ungültig.');
    if (JSON.stringify(experiment.candidateEnvelope).length > 45000 || JSON.stringify(experiment.baseline).length > 45000 || JSON.stringify(validated.change).length > 45000) return err('VALIDATION', 'Learning-Baseline überschreitet das Zellenlimit.');
    var rows = (ctx.learningExperiments || []).filter(function (/** @type {any} */ row) { return String(row.Proposal_ID) !== proposalId; }).map(function (/** @type {any} */ row) {
      return Object.assign({}, row, { __currentBaselineRevision: learningCore().currentBaselineRevision(row, tables) });
    });
    var scheduler = learningEval().checkAcceptance({ scopeKey: String(experiment.scopeKey || ''), evidenceRevision: revisionsNow.evidenceRevision, baselineRevision: currentBaseline,
      planRevision: revisionsNow.planRevision, direction: String(experiment.direction || ''), cleanExposuresRequired: Number(experiment.cleanExposuresRequired || 1) },
    { rows: rows, nowIso: req.nowIso, evidenceRevision: revisionsNow.evidenceRevision, baselineRevision: currentBaseline, planRevision: revisionsNow.planRevision, cleanSessions: ctx.cleanSessions || [] });
    if (!scheduler.ok) return err('LEARNING_SCHEDULER', 'Learning-Scheduler: ' + String(scheduler.reason || 'conflict') + '. Bitte warten oder den aktiven Versuch zuerst auswerten.');
    var id = 'LE_' + candidateId.slice(0, 48);
    var created = { Experiment_ID: id, Rule_ID: String(experiment.ruleId || ''), Rule_Version: Number(experiment.ruleVersion || 1), Scope_Key: safeText(experiment.scopeKey, 200), Proposal_ID: proposalId,
      Status: 'active', Baseline_Json: JSON.stringify(experiment.baseline), Baseline_Revision: currentBaseline, Evidence_Revision: String(revisionsNow.evidenceRevision), Plan_Revision: String(revisionsNow.planRevision),
      Hash_Version: 'clhash.v1', Change_Json: JSON.stringify(validated.change), Activated_At: req.nowIso, Evaluate_After: String(experiment.evaluateAfter || req.nowIso), Evaluate_Until: String(experiment.evaluateUntil),
      Min_Outcomes: minOutcomes, Outcome_Json: JSON.stringify(initialOutcome), Invalidated_At: '', Invalidation_Reason: '', Supersedes_ID: String(experiment.supersedesId || ''), Created_At: req.nowIso, Rev: 1 };
    if (!created.Rule_ID || !created.Scope_Key) return err('VALIDATION', 'Rule_ID oder Scope_Key fehlt.');
    if (JSON.stringify(created).length > 45000) return err('VALIDATION', 'Learning-Experiment überschreitet das Zellenlimit.');
    return { writes: [{ tab: 'LearningExperiments', mode: 'append', row: created }], changes: [change(ctx, req, proposalId, 'learning_experiment', id, 'create', null, created)] };
  }

  /** @param {any} payload @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}} */
  function applyFinding(payload, ctx, req, proposalId) {
    var sc = payload && payload.suggested_change;
    /* producer (AG-11) writes suggested_change.kind, older rows used .type: accept both; a pure note (none/calibration_note) applies nothing and just closes the finding */
    var t = sc && typeof sc === 'object' ? String(sc.type || sc.kind || 'none') : 'none';
    if (t === 'none' || t === 'calibration_note') return { writes: [], changes: [] };
    /* parity with the inbox noteOnly flag (review_core.js): a preference/horizon_adjust without rule/changes is offered as "Gelesen" — accept must acknowledge it, not fail VALIDATION */
    if (t === 'preference' && !(sc.rule && typeof sc.rule === 'object')) return { writes: [], changes: [] };
    if (t === 'horizon_adjust' && !(Array.isArray(sc.changes) && sc.changes.length > 0)) return { writes: [], changes: [] };
    if (t === 'horizon_adjust') return applyHorizon(sc.changes, ctx, req, proposalId);
    if (t === 'preference') return applyPreference(normalizeStoredRule_(sc.rule, String(sc.detail || '')), ctx, req, proposalId);
    if (t === 'learning_experiment') return applyLearningExperiment(sc, ctx, req, proposalId);
    return err('VALIDATION', 'Unbekannte Änderungsart im Befund.');
  }

  /**
   * D151 / D160 exercise alias apply: the unmapped Exercises row becomes Mapping_Status 'mapped' with the candidate as Mapping_Candidate,
   * or if the exercise does not exist yet (plan-invented id), creates it directly mapped. Plus one ExerciseAlias row (dedup by normalized Alias_Norm).
   * @param {any} payload {exerciseId, candidateId, alias}
   * @param {any} ctx needs exercises and aliases
   * @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyExerciseAlias(payload, ctx, req, proposalId) {
    var exerciseId = String(payload && payload.exerciseId || '').trim();
    var candidateId = String(payload && payload.candidateId || '').trim();
    if (!exerciseId || !candidateId) return err('APPLY_UNAVAILABLE', 'Dieser Vorschlag enthält keine Zuordnung (Übung/Ziel fehlen).');
    if (exerciseId === candidateId) return err('VALIDATION', 'Zuordnung: Übung und Ziel sind identisch.');
    var alias = safeText(payload && payload.alias, 100) || exerciseId;
    if (/^[=+@-]/.test(alias)) return err('VALIDATION', 'Zuordnung: Alias enthält ein unzulässiges Zeichen am Anfang.');
    /** @type {Record<string, any>} */ var exById = {};
    (ctx.exercises || []).forEach(function (/** @type {any} */ r) { exById[String(r.Exercise_ID)] = r; });
    var ex = exById[exerciseId];
    var cand = exById[candidateId];
    if (!cand) return err('VALIDATION', 'Zuordnung: Ziel ' + candidateId + ' existiert nicht im Katalog.');
    var mapped = function (/** @type {any} */ r) { var s = String(r.Mapping_Status == null ? '' : r.Mapping_Status); return s === '' || s === 'mapped'; };
    if (!mapped(cand)) return err('VALIDATION', 'Zuordnung: Ziel ' + candidateId + ' ist selbst nicht freigegeben (Mapping_Status=' + safeText(cand.Mapping_Status, 20) + ').');
    /** @type {Write[]} */ var writes = [];
    /** @type {any[]} */ var changes = [];
    /** @type {any} */ var after;
    if (!ex) {
      if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(exerciseId)) return err('VALIDATION', 'Zuordnung: Übungs-ID ungültig (kein führendes Formelzeichen, max. 64 Zeichen).');
      after = { Exercise_ID: exerciseId, Name_Canonical: safeText(idToName(exerciseId), 64), Name_DE: safeText(idToName(exerciseId), 64), Typed_As: safeText(exerciseId, 64),
        Mapping_Status: 'mapped', Mapping_Candidate: candidateId, Created_At: String(req.nowIso || '').slice(0, 10), Created_By: 'user', Rev: 1 };
      writes.push({ tab: 'Exercises', mode: 'append', row: after });
      changes.push(change(ctx, req, proposalId, 'exercise', exerciseId, 'create', null, after));
    } else {
      if (mapped(ex)) return err('VALIDATION', 'Zuordnung: Übung ' + exerciseId + ' ist bereits zugeordnet.');
      after = Object.assign({}, ex, { Mapping_Status: 'mapped', Mapping_Candidate: candidateId, Rev: revOf(ex.Rev) + 1 });
      writes.push({ tab: 'Exercises', mode: 'update', keyCol: 'Exercise_ID', row: after });
      changes.push(change(ctx, req, proposalId, 'exercise', exerciseId, 'map', ex, after));
    }
    var norm = alias.toLowerCase().replace(/\s+/g, ' ').trim();
    var haveAlias = (ctx.aliases || []).some(function (/** @type {any} */ a) { return String(a.Alias_Norm || '').toLowerCase().replace(/\s+/g, ' ').trim() === norm; });
    if (!haveAlias) {
      var arow = { Alias_Norm: safeText(alias, 100), Exercise_ID: candidateId, Source: 'user', Created_At: req.nowIso, Rev: 1 };
      writes.push({ tab: 'ExerciseAlias', mode: 'append', row: arow });
      changes.push(change(ctx, req, proposalId, 'exercise_alias', norm, 'create', null, arow));
    }
    return { writes: writes, changes: changes };
  }

  /**
   * D184 rule-param apply (evidence-pack candidates raised by AG-02): in-place update of the ONE active RuleParams row
   * (tab key is Param_ID+Scope, so supersede+append would collapse into one row under the upsert — history lives in the
   * ChangeLog Before/After instead). The current row must exist and be active; the value must be a sane number; a no-op
   * value is refused so an accept always means a real change.
   * @param {any} payload {param:{paramId, scope, value, unit?}} @param {any} ctx needs ctx.ruleParams @param {any} req @param {string} proposalId
   * @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyRuleParam(payload, ctx, req, proposalId) {
    var p = payload && payload.param;
    if (!p || typeof p !== 'object') return err('VALIDATION', 'Regelparameter fehlt im Vorschlag.');
    var paramId = String(p.paramId || '').trim();
    var scope = String(p.scope || 'global').trim() || 'global';
    var value = Number(p.value);
    if (!/^[a-z0-9][a-z0-9._-]{0,59}$/i.test(paramId)) return err('VALIDATION', 'Param_ID ungültig.');
    if (scope.length > 40 || /^[=+'@-]/.test(scope)) return err('VALIDATION', 'Scope ungültig.');
    if (!isFinite(value) || value < -1000 || value > 100000) return err('VALIDATION', 'Wert ungültig.');
    /** @type {any} */ var cur = null;
    (ctx.ruleParams || []).forEach(function (/** @type {any} */ r) {
      if (String(r.Param_ID) === paramId && String(r.Scope || 'global') === scope && String(r.Status) === 'active') cur = r;
    });
    if (!cur) return err('VALIDATION', 'Aktiver RuleParams-Eintrag ' + safeText(paramId, 60) + ' (' + safeText(scope, 40) + ') nicht gefunden.');
    if (Number(cur.Value) === value) return err('VALIDATION', 'Dieser Wert ist bereits aktiv.');
    var after = Object.assign({}, cur, { Value: value, Unit: safeText(p.unit || cur.Unit || '', 24), Valid_From: String(req.nowIso || '').slice(0, 10), Status: 'active', Rev: revOf(cur.Rev) + 1 });
    /** @type {Write[]} */ var writes = [{ tab: 'RuleParams', mode: 'update', keyCol: 'Param_ID|Scope', row: after }];
    var changes = [change(ctx, req, proposalId, 'rule_param', paramId + '|' + scope, 'update', cur, after)];
    return { writes: writes, changes: changes };
  }

  /**
   * D-plan apply: "Tagesplan übernehmen" writes the proposed session as a dated PlanSessions template (same Date).
   * @param {any} payload daily_plan payload
   * @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyDailyPlan(payload, ctx, req, proposalId) {
    var s = payload && Array.isArray(payload.sessions) ? payload.sessions[0] : null;
    if (!s) return err('VALIDATION', 'Tagesplan: keine Sitzung im Vorschlag.');
    if (!isIsoDate(s.date)) return err('VALIDATION', 'Tagesplan: ungültiges Datum.');
    if (SESSION_TYPES.map(function (/** @type {string} */ t) { return t.toLowerCase(); }).indexOf(String(s.type || '').toLowerCase()) < 0) return err('VALIDATION', 'Tagesplan: unbekannter Einheitentyp.');
    if (!Array.isArray(s.rows) || !s.rows.length || s.rows.length > 14) return err('VALIDATION', 'Tagesplan: 1-14 Übungen erwartet.');
    /** @type {Record<string, any>} */ var cat = {};
    (ctx.exercises || []).forEach(function (/** @type {any} */ e) { cat[String(e.Exercise_ID)] = e; });
    /** @type {Write[]} */ var writes = [];
    var pidSafe = String(proposalId || '').replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 24) || 'X'; /* P1-7 review fix: id per proposal+position — retries are idempotent (same key), two different plans for one date don't collide */
    for (var i = 0; i < s.rows.length; i++) {
      var r = s.rows[i];
      var exId = String(r.exercise_id || '').trim();
      if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(exId)) return err('VALIDATION', 'Tagesplan: ungültige Übungs-ID in Zeile ' + (i + 1) + '.');
      var ex = cat[exId];
      if (!ex) return err('VALIDATION', 'Tagesplan: Übung ' + exId + ' ist nicht im Katalog.');
      if (String(ex.Mapping_Status || '') !== 'mapped') return err('VALIDATION', 'Tagesplan: Übung ' + (ex.Name_DE || ex.Name_Canonical || exId) + ' ist noch nicht zugeordnet — bitte zuerst zuordnen.');
      var sets = Number(r.sets);
      if (!Number.isInteger(sets) || sets < 1 || sets > 8) return err('VALIDATION', 'Tagesplan: Satzzahl in Zeile ' + (i + 1) + ' ist ungültig.');
      var reps = String(r.reps || '').trim();
      var repParts = reps.split('-');
      var row = {
        /* P1-7: the five req:true PlanSessions columns (schema check flagged every applied day plan as schema_empty_required) */
        Plan_Item_ID: 'DAILY_' + pidSafe + '_' + String(i + 1).padStart(2, '0'), /* deterministic: proposal + position */
        Horizon_ID: 'DAILY', Plan_Kind: 'daily', Status: 'planned', /* sentinel id: a daily plan has no horizon */
        Rev: 1,
        Date: String(s.date), Session_Type: String(s.type),
        Pos: i + 1, Exercise_ID: exId, Sets: sets,
        Superset_Group: safeText(r.superset_with || '', 24), Rep_Min: repParts[0] ? safeText(repParts[0], 12) : '', Rep_Max: repParts[1] ? safeText(repParts[1], 12) : (repParts[0] ? safeText(repParts[0], 12) : ''),
        Structure: 'straight', Target_RIR: safeText(r.target_rir || '', 8), Rest_s: Math.min(600, Math.max(0, Number(r.rest_s) || 0)),
        Notes: safeText((r.role ? r.role + ': ' : '') + (r.note || ''), 160), Cue: ''
      };
      writes.push({ tab: 'PlanSessions', mode: 'append', row: row });
    }
    var changes = [change(ctx, req, proposalId, 'plan', String(s.date), 'create', null, { date: String(s.date), type: String(s.type), rows: writes.map(function (/** @type {any} */ w) { return w.row; }) })];
    return { writes: writes, changes: changes };
  }

  /**
   * Crash replay: rebuild the write steps from the ChangeLog rows this proposal already produced.
   * @param {any[]} prior ChangeLog rows with Source 'proposal' and this Proposal_ID @returns {Write[]}
   */
  function replayWrites(prior) {
    /** @type {Write[]} */ var out = [];
    prior.forEach(function (/** @type {any} */ c) {
      /** @type {any} */ var r; try { r = JSON.parse(String(c.After_Json || '')); } catch { return; }
      if (!r || typeof r !== 'object') return;
      if (c.Entity === 'horizon') out.push({ tab: 'HorizonTargets', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Week_Start|Session_Type|Muscle', row: r });
      else if (c.Entity === 'rule_param') out.push({ tab: 'RuleParams', mode: 'update', keyCol: 'Param_ID|Scope', row: r }); // D184
      else if (c.Entity === 'preference') out.push({ tab: 'Preferences', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Rule_ID', row: r });
      else if (c.Entity === 'exercise') out.push({ tab: 'Exercises', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Exercise_ID', row: r });
      else if (c.Entity === 'exercise_alias') out.push({ tab: 'ExerciseAlias', mode: 'append', row: r });
      else if (c.Entity === 'learning_experiment') out.push({ tab: 'LearningExperiments', mode: 'append', keyCol: 'Experiment_ID|Rev', row: r });
      else if (c.Entity === 'plan' && r && Array.isArray(r.rows)) r.rows.forEach(function (/** @type {any} */ pr) { out.push({ tab: 'PlanSessions', mode: 'append', row: pr }); });
    });
    return out;
  }

  /**
   * @param {any} row Proposals row (object, strings) or null
   * @param {{decision:string, baseRev:any, nowIso:string}} req
   * @param {any} ctx
   * @returns {{err:{code:string,msg:string}}|{duplicate:true, status:string}|{ok:true, next:any, writes:Write[], changes:any[], bumpVersion:boolean}}
   */
  function decide(row, req, ctx) {
    if (!row) return err('NOT_FOUND', 'Vorschlag nicht gefunden.');
    var status = Object.prototype.hasOwnProperty.call(DECISIONS, req.decision) ? /** @type {Record<string,string>} */ (DECISIONS)[req.decision] : '';
    if (!status) return err('VALIDATION', 'Entscheidung muss übernehmen, später oder verwerfen sein.');
    var kind = String(row.Kind);
    var cur = String(row.Status);
    var want = status;
    if (kind === 'principle_logic' && req.decision === 'accept') want = 'accepted_needs_release';
    if (cur === want || (cur === 'accepted_needs_release' && req.decision === 'accept')) return { duplicate: true, status: cur };
    if (cur !== 'pending' && cur !== 'deferred') return err('CONFLICT', 'Dieser Vorschlag wurde bereits entschieden (' + cur + ').');
    var baseRev = typeof req.baseRev === 'number' ? req.baseRev : (typeof req.baseRev === 'string' && /^\d+$/.test(req.baseRev) ? Number(req.baseRev) : NaN);
    if (!Number.isInteger(baseRev)) return err('VALIDATION', 'baseRev fehlt oder ist ungültig.');
    if (baseRev !== revOf(row.Rev)) return err('STALE_REV', 'Der Vorschlag wurde inzwischen geändert. Bitte neu laden.');
    /** @type {Write[]} */ var writes = [];
    /** @type {any[]} */ var changes = [];
    /** @type {any[]} */ var prior = [];
    if (req.decision === 'accept') {
      /** @type {any} */ var v; try { v = JSON.parse(String(row.Validation_Json || '{}')); } catch { v = null; }
      if (v && v.passed === false) return err('VALIDATION', 'Der Vorschlag hat die Prüfung nicht bestanden und lässt sich nicht übernehmen.');
      var rv = v && typeof v === 'object' ? v.review : null;
      if (rv && (String(rv.verdict) === 'reject' || rv.offered === false)) return err('VALIDATION', 'Die Prüfung hat den Vorschlag abgelehnt und nicht zur Übernahme freigegeben.');
      /** @type {any} */ var payload;
      try { payload = JSON.parse(String(row.Payload_Json || '{}')); } catch { return err('VALIDATION', 'Vorschlagsdaten sind kein gültiges JSON.'); }
      var id = String(row.Proposal_ID);
      prior = (ctx.changeLog || []).filter(function (/** @type {any} */ r) { return String(r.Proposal_ID) === id && String(r.Source) === 'proposal'; });
      /** @type {any} */ var plan;
      var learningRetry = kind === 'review_finding' && payload && payload.suggested_change && String(payload.suggested_change.kind || payload.suggested_change.type) === 'learning_experiment';
      if (prior.length && !learningRetry) plan = { writes: replayWrites(prior), changes: [] };
      else if (kind === 'preference') plan = applyPreference(normalizeStoredRule_(payload.rule, String(payload.after || row.Summary_DE || '')), ctx, req, id);
      else if (kind === 'review_finding') plan = applyFinding(payload, ctx, req, id);
      else if (kind === 'horizon' && payload && Array.isArray(payload.changes)) plan = applyHorizon(payload.changes, ctx, req, id);
      else if (kind === 'exercise_alias') plan = applyExerciseAlias(payload, ctx, req, id);
      else if (kind === 'daily_plan') plan = applyDailyPlan(planOf(payload), ctx, req, id);
      else if (kind === 'session_edit') return err('APPLY_UNAVAILABLE', 'Sitzungsänderungen werden direkt vom Client übernommen; eine serverseitige Übernahme ist noch nicht angebunden.');
      else if (kind === 'principle_logic') plan = { writes: [], changes: [] };
      else if (kind === 'principle_param') plan = applyRuleParam(payload, ctx, req, id); // D184: evidence-pack rule params (RuleParams update)
      else return err('APPLY_UNAVAILABLE', 'Dieser Vorschlagstyp lässt sich noch nicht in der App übernehmen.');
      if (plan.err) return plan;
      writes = plan.writes; changes = plan.changes;
    }
    var next = Object.assign({}, row, { Status: want, Decided_At: req.nowIso, Rev: revOf(row.Rev) + 1, Applied_Change_ID: changes.length ? changes[0].Change_ID : (prior.length ? prior[0].Change_ID : String(row.Applied_Change_ID || '')) });
    return { ok: true, next: next, writes: writes, changes: changes, bumpVersion: writes.length > 0 };
  }

  /**
   * Decisions the inbox may offer for a proposal row.
   * @param {any} row Proposals row @returns {string[]}
   */
  function decisionsFor(row) {
    var kind = String(row.Kind);
    if (kind === 'report') return [];
    /** @type {any} */ var payload;
    try { payload = JSON.parse(String(row.Payload_Json || '{}')) || {}; } catch { payload = {}; }
    /** @type {any} */ var v; try { v = JSON.parse(String(row.Validation_Json || '{}')); } catch { v = null; }
    var pl = planOf(payload);
    var planOk = Array.isArray(pl.sessions) && !!pl.sessions[0] && isIsoDate(pl.sessions[0].date) && Array.isArray(pl.sessions[0].rows) && !!pl.sessions[0].rows.length;
    var applicable = kind === 'preference' || kind === 'review_finding' || (kind === 'daily_plan' && planOk) || (kind === 'horizon' && Array.isArray(payload.changes)) ||
      (kind === 'principle_param' && !!payload && !!payload.param && typeof payload.param.paramId === 'string' && !!payload.param.paramId.trim() && isFinite(Number(payload.param.value))) || // D184
      (kind === 'exercise_alias' && !!payload && typeof payload.exerciseId === 'string' && !!payload.exerciseId.trim() && typeof payload.candidateId === 'string' && !!payload.candidateId.trim() && payload.candidateId !== payload.exerciseId);
    var offered = !(v && v.review && (String(v.review.verdict) === 'reject' || v.review.offered === false));
    if (applicable) return (v && v.passed === false) || !offered ? ['defer', 'decline'] : ['accept', 'defer', 'decline'];
    if (kind === 'session_edit') return ['defer', 'decline'];
    return ['decline'];
  }

  return { KINDS: KINDS, STATUSES: STATUSES, SESSION_TYPES: SESSION_TYPES, PREF_ENUMS: PREF_ENUMS, decide: decide, decisionsFor: decisionsFor, applyExerciseAlias: applyExerciseAlias, applyRuleParam: applyRuleParam, applyLearningExperiment: applyLearningExperiment, validateLearningChange: validateLearningChange };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ProposalCore;
