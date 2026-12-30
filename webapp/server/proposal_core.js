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
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'FBPush', 'FBPull', 'Lower', 'Gaps', 'Other'];
  var PREF_ENUMS = {
    Priority: ['hard', 'soft'],
    Scope_Type: ['global', 'exercise', 'superset', 'muscle', 'week_count', 'session_type'],
    Rule_Type: ['exclude', 'require', 'pairing', 'order', 'cap', 'ui', 'note', 'rest_min_hours']
  };
  var DECISIONS = { accept: 'accepted', decline: 'declined', defer: 'deferred' };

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
  function isIsoDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')) && new Date(v + 'T00:00:00Z').toISOString().slice(0, 10) === v; }
  /** @param {string} iso @returns {boolean} */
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

  /** @param {any} ctx @returns {Record<string,any[]>} */
  function learningTables(ctx) {
    return ctx.tables || { Exercises: ctx.exercises || [], ExerciseMuscle: ctx.exerciseMuscle || [], Preferences: ctx.preferences || [],
      RuleParams: ctx.ruleParams || [], Sessions: ctx.sessions || [], Sets: ctx.sets || [], Readiness: ctx.readiness || [], Proposals: ctx.proposals || [], EvidenceLog: ctx.evidenceLog || [],
      LearningExperiments: ctx.learningExperiments || [], SafetyEvents: ctx.safetyEvents || [], Principles: ctx.principles || [], GymEquipment: ctx.gymEquipment || [] };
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
    if (type === 'substitution_preference') {
      var idPattern = /^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u;
      if (change.validated !== true || !idPattern.test(String(change.plannedExerciseId || '')) || !idPattern.test(String(change.alternativeExerciseId || '')) || change.plannedExerciseId === change.alternativeExerciseId) return { ok: false, reason: 'substitution_shape' };
      var revisionsNow = ctx.learningRevisions || learningCore().revisions(learningTables(ctx));
      var compatible = learningCore().compatibility({ tables: learningTables(ctx), revisions: revisionsNow, availableExerciseIds: ctx.availableExerciseIds || [] }, String(change.plannedExerciseId), String(change.alternativeExerciseId), String(change.gymId || ''));
      if (!compatible.ok || !learningEval().planRevisionMatches(change.planRevision, revisionsNow.planRevision) || JSON.stringify(change.directMuscles || []) !== JSON.stringify(compatible.directMuscles || []) || String(change.movementPattern || '') !== String(compatible.movementPattern || '')) return { ok: false, reason: String(compatible.reason || 'substitution_stale') };
      return { ok: true, change: Object.assign({}, change, { validated: true, directMuscles: compatible.directMuscles, movementPattern: compatible.movementPattern, planRevision: revisionsNow.planRevision }) };
    }
    return { ok: false, reason: 'change_allowlist' };
  }

  /** @param {any} sc @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}} */
  function applyLearningExperiment(sc, ctx, req, proposalId) {
    var experiment = sc && sc.experiment;
    if (experiment && String(experiment.ruleId || '') === 'CL-04') return err('VALIDATION', 'Die Lernregel CL-04 wurde entfernt (D206); bitte ablehnen.'); // before mode/safety: the retired rule answers the same in every mode
    if (String(ctx.learningMode || 'off') !== 'active') return err('LEARNING_MODE', 'Lern-Experimente sind derzeit nicht aktiv. Bitte zuerst in den Einstellungen den aktiven Modus wählen.');
    if (ctx.learningSafetyActive === false) return err('SAFETY_STOP', 'Das Lern-System ist wegen eines Safety-Ereignisses pausiert.');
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
    if (String(experiment.evidenceRevision) !== String(revisionsNow.evidenceRevision) || !learningEval().planRevisionMatches(experiment.planRevision, revisionsNow.planRevision)) return err('STALE_REV', 'Evidenz oder Plan wurde geändert; bitte einen neuen Learning-Vorschlag prüfen.');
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
    /* parity with the inbox noteOnly flag (review_core.js): a preference without rule is offered as "Gelesen" — accept must acknowledge it, not fail VALIDATION.
       D206: horizon_adjust is always a note (the HorizonTargets tab is gone); old rows with changes are acknowledged, nothing is written */
    if (t === 'preference' && !(sc.rule && typeof sc.rule === 'object')) return { writes: [], changes: [] };
    if (t === 'horizon_adjust') return { writes: [], changes: [] };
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

  /** @param {string} date @returns {string} */
  function planWeekStart(date) {
    var d = new Date(date + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() - (d.getUTCDay() + 2) % 7);
    return d.toISOString().slice(0, 10);
  }

  /** @param {any} s @param {any} ctx @param {any} req @param {boolean} legacy @returns {any} */
  function weekWrite(s, ctx, req, legacy) {
    if (!isIsoDate(s.date)) return err('VALIDATION', 'Tagesplan: ungültiges Datum.');
    var start = planWeekStart(s.date), end = new Date(Date.parse(start + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    var stored = ctx.weekPlanRow || null, data;
    if (stored && String(stored.Week_Start).slice(0, 10) !== start) return err('CONFLICT', 'Der gespeicherte Wochenplan gehört zu einer anderen Woche.');
    try { data = stored ? JSON.parse(String(stored.Plan_Json)) : null; } catch { return err('CONFLICT', 'Der gespeicherte Wochenplan ist beschädigt.'); }
    if (stored && (!data || !data.planWeek || !Array.isArray(data.planWeek.days) || data.planWeek.days.some(function (/** @type {any} */ d) { return !Array.isArray(d.exercises); }))) return err('CONFLICT', 'Der Wochenplan muss vor der Übernahme neu berechnet werden.');
    data = data || { version: 2, weekPlan: [], planWeek: { ok: true, weekStart: start, days: [], warnings: [], weekAfter: {} } };
    var days = data.planWeek.days, existing = days.filter(function (/** @type {any} */ d) { return d.date === s.date; })[0] || {};
    var ids = s.exercises.map(function (/** @type {any} */ e) { return e.exerciseId; });
    if (ids.some(function (/** @type {string} */ id, /** @type {number} */ i) { return ids.indexOf(id) !== i; })) return err('CONFLICT', 'Eine Übung steht doppelt im Tagesplan.');
    if (ids.some(function (/** @type {string} */ id) {
      return ((ctx.weekExerciseDates || {})[id] || []).some(function (/** @type {string} */ d) { return d !== s.date && d >= start && d <= end; }) || days.some(function (/** @type {any} */ d) { return d.date !== s.date && (d.exercises || []).some(function (/** @type {any} */ e) { return e.exerciseId === id; }); });
    })) return err('CONFLICT', 'Eine Übung wurde in dieser Woche bereits absolviert oder an einem anderen Tag eingeplant.');
    if (legacy && existing.exercises && existing.exercises.length && JSON.stringify(existing.exercises.map(function (/** @type {any} */ e) { return [e.exerciseId, e.sets]; })) !== JSON.stringify(s.exercises.map(function (/** @type {any} */ e) { return [e.exerciseId, e.sets]; }))) return err('CONFLICT', 'Der Tagesplan wurde inzwischen geändert; der alte Vorschlag kann nicht erneut eingespielt werden.');
    if (legacy && existing.exercises && existing.exercises.length) return { tab: 'WeekPlan', mode: 'update', keyCol: 'Week_Start', row: stored };
    var schedule = ctx.dailyPlanSchedule || {};
    var day = Object.assign({}, schedule, existing, {
      date: s.date,
      gymId: s.gym || existing.gymId || schedule.gymId || '',
      minutes: Number(s.minutes) || Number(existing.minutes) || Number(schedule.minutes) || 0,
      exercises: s.exercises
    });
    if (!legacy) {
      if (typeof ctx.validateDailyPlan !== 'function') return err('APPLY_UNAVAILABLE', 'Gym- und Zeitbudget-Prüfung für Tagespläne ist nicht verfügbar.');
      var constraintError = ctx.validateDailyPlan(day);
      if (constraintError) return constraintError;
    }
    // past-day targets feed the load deviation of the week, so they must follow the accepted exercises
    var indW = (ctx.ruleParams || []).filter(function (/** @type {any} */ r) { return String(r.Param_ID) === 'indirect.weight' && String(r.Status) === 'active'; })[0];
    /** @type {Record<string,number>} */ var targets = {};
    (ctx.exerciseMuscle || []).forEach(function (/** @type {any} */ m) {
      var weight = m.Role === 'direct' ? 1 : m.Role === 'indirect' && indW ? Number(indW.Value) : 0;
      s.exercises.forEach(function (/** @type {any} */ e) { if (weight && e.exerciseId === String(m.Exercise_ID)) targets[m.Muscle] = (targets[m.Muscle] || 0) + e.sets * weight; });
    });
    day.targets = targets;
    delete day.unresolved; delete day.missed; // settled-past-day flags of an exercise-less day (replanFrom) do not belong on a day that now has exercises
    // B3: an explicitly accepted day is binding: a later re-plan keeps its exercises, reserves its ids and only reports outlook conflicts
    day.fixedOutlook = { gymId: schedule.gymId || '', minutes: Number(schedule.minutes) || 0 };
    day.fixed = true; day.fixedBy = s.fixedBy === 'revision' ? 'revision' : 'proposal'; day.fixedAt = req.nowIso;
    delete day.estMin; // unknown for the accepted exercises; the client hides a missing value
    data.version = 2;
    data.planWeek.days = days.filter(function (/** @type {any} */ d) { return d.date !== s.date; }).concat([day]).sort(function (/** @type {any} */ a, /** @type {any} */ b) { return String(a.date).localeCompare(String(b.date)); });
    if (!Array.isArray(data.weekPlan)) data.weekPlan = [];
    var scheduleIndex = data.weekPlan.findIndex(function (/** @type {any} */ d) { return d.date === s.date; });
    var scheduleDay = { date: s.date, gymId: day.gymId, minutes: day.minutes };
    if (scheduleIndex < 0) data.weekPlan.push(scheduleDay); else data.weekPlan[scheduleIndex] = scheduleDay;
    return { tab: 'WeekPlan', mode: 'update', keyCol: 'Week_Start', row: { Week_Start: start, Outlook_Hash: stored ? stored.Outlook_Hash : '', Plan_Json: JSON.stringify(data), Reason: stored && stored.Reason || 'accepted_day', Created_At: stored && stored.Created_At || req.nowIso, Updated_At: req.nowIso, Rev: stored ? revOf(stored.Rev) + 1 : 1 } };
  }

  /** @param {any} payload @param {any} ctx @param {any} req @param {string} proposalId @returns {any} */
  function applyDailyPlan(payload, ctx, req, proposalId) {
    var s = payload && Array.isArray(payload.sessions) && payload.sessions.length === 1 ? payload.sessions[0] : null;
    if (!s || !isIsoDate(s.date) || !Array.isArray(s.rows) || !s.rows.length || s.rows.length > 14) return err('VALIDATION', 'Tagesplan: eine Sitzung mit 1–14 Übungen und gültigem Datum erwartet.');
    /** @type {Record<string, any>} */ var cat = {}; (ctx.exercises || []).forEach(function (/** @type {any} */ e) { cat[String(e.Exercise_ID)] = e; });
    var exercises = [];
    for (var i = 0; i < s.rows.length; i++) {
      var r = s.rows[i], id = String(r.exercise_id || '').trim(), ex = cat[id], sets = Number(r.sets);
      if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(id) || !ex || String(ex.Mapping_Status || '') !== 'mapped') return err('VALIDATION', 'Tagesplan: Übung ' + id + ' ist nicht zugeordnet oder nicht im Katalog.');
      if (!Number.isInteger(sets) || sets < 1 || sets > 8) return err('VALIDATION', 'Tagesplan: ungültige Satzzahl.');
      var reps = r.reps ? /^\s*(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*$/.exec(String(r.reps)) : null;
      if (r.reps && (!reps || Number(reps[1]) < 1 || Number(reps[2] || reps[1]) > 50 || Number(reps[2] || reps[1]) < Number(reps[1]))) return err('VALIDATION', 'Tagesplan: ungültiger Wiederholungsbereich.');
      /** @type {any} */ var item = { exerciseId: id, sets: sets, kind: (ctx.exerciseMuscle || []).some(function (/** @type {any} */ m) { return String(m.Exercise_ID) === id && String(m.Role) === 'indirect'; }) ? 'multi' : 'iso', supersetGroup: '' };
      if (reps) { item.repMin = Number(reps[1]); item.repMax = Number(reps[2] || reps[1]); }
      if (r.target_rir != null && r.target_rir !== '') item.targetRir = r.target_rir;
      if (r.rest_s != null && r.rest_s !== '') item.restSec = Math.min(600, Math.max(0, Number(r.rest_s) || 0));
      exercises.push(item);
    }
    for (var j = 0; j < s.rows.length; j++) {
      var other = String(s.rows[j].superset_with || '');
      if (!other) continue;
      var k = exercises.findIndex(function (/** @type {any} */ e) { return e.exerciseId === other; });
      if (k < 0 || k === j) return err('VALIDATION', 'Tagesplan: ungültiger Supersatz.');
      var group = [exercises[j].exerciseId, other].sort().join('+');
      if ((exercises[j].supersetGroup && exercises[j].supersetGroup !== group) || (exercises[k].supersetGroup && exercises[k].supersetGroup !== group)) return err('VALIDATION', 'Tagesplan: mehrdeutiger Supersatz.');
      exercises[j].supersetGroup = group; exercises[k].supersetGroup = group;
    }
    var write = weekWrite({ date: s.date, gym: s.gym, minutes: s.minutes, exercises: exercises }, ctx, req, false);
    if (write.err) return write;
    return { writes: [write], changes: [change(ctx, req, proposalId, 'plan', s.date, 'update', ctx.weekPlanRow || null, write.row)] };
  }

  /**
   * Crash replay: rebuild the write steps from the ChangeLog rows this proposal already produced.
   * @param {any[]} prior ChangeLog rows with Source 'proposal' and this Proposal_ID @param {any} ctx @param {any} req @returns {Write[]}
   */
  function replayWrites(prior, ctx, req) {
    /** @type {Write[]} */ var out = [];
    prior.forEach(function (/** @type {any} */ c) {
      /** @type {any} */ var r; try { r = JSON.parse(String(c.After_Json || '')); } catch { return; }
      if (!r || typeof r !== 'object') return;
      if (c.Entity === 'rule_param') out.push({ tab: 'RuleParams', mode: 'update', keyCol: 'Param_ID|Scope', row: r }); // D184
      else if (c.Entity === 'preference') out.push({ tab: 'Preferences', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Rule_ID', row: r });
      else if (c.Entity === 'exercise') out.push({ tab: 'Exercises', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Exercise_ID', row: r });
      else if (c.Entity === 'exercise_alias') out.push({ tab: 'ExerciseAlias', mode: 'append', row: r });
      else if (c.Entity === 'learning_experiment') out.push({ tab: 'LearningExperiments', mode: 'append', keyCol: 'Experiment_ID|Rev', row: r });
      else if (c.Entity === 'plan' && r.Week_Start && r.Plan_Json) {
        var current = ctx.weekPlanRow;
        if (current && Number(current.Rev) > Number(r.Rev)) { out.push(/** @type {any} */ (err('CONFLICT', 'Der Wochenplan wurde inzwischen geändert.'))); return; }
        if (current && Number(current.Rev) === Number(r.Rev) && String(current.Plan_Json) !== String(r.Plan_Json)) { out.push(/** @type {any} */ (err('CONFLICT', 'Der Wochenplan wurde inzwischen geändert.'))); return; }
        out.push({ tab: 'WeekPlan', mode: 'update', keyCol: 'Week_Start', row: r });
      } else if (c.Entity === 'plan' && Array.isArray(r.rows)) {
        var legacy = weekWrite({ date: r.date || (r.rows[0] && r.rows[0].Date), exercises: r.rows.map(function (/** @type {any} */ pr) { return { exerciseId: String(pr.Exercise_ID), sets: Number(pr.Sets), kind: 'iso', supersetGroup: String(pr.Superset_Group || '') }; }) }, ctx, req, true);
        if (legacy.err) { out.push(legacy); return; }
        out.push(legacy);
      }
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
      if (prior.length && !learningRetry) { var replay = replayWrites(prior, ctx, req); plan = replay.some(function (/** @type {any} */ w) { return w.err; }) ? replay.filter(function (/** @type {any} */ w) { return w.err; })[0] : { writes: replay, changes: [] }; }
      else if (kind === 'preference') plan = applyPreference(normalizeStoredRule_(payload.rule, String(payload.after || row.Summary_DE || '')), ctx, req, id);
      else if (kind === 'review_finding') plan = applyFinding(payload, ctx, req, id);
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
    var applicable = kind === 'preference' || kind === 'review_finding' || (kind === 'daily_plan' && planOk) ||
      (kind === 'principle_param' && !!payload && !!payload.param && typeof payload.param.paramId === 'string' && !!payload.param.paramId.trim() && isFinite(Number(payload.param.value))) || // D184
      (kind === 'exercise_alias' && !!payload && typeof payload.exerciseId === 'string' && !!payload.exerciseId.trim() && typeof payload.candidateId === 'string' && !!payload.candidateId.trim() && payload.candidateId !== payload.exerciseId);
    var legacyCl04 = kind === 'review_finding' && !!payload.suggested_change && !!payload.suggested_change.experiment && String(payload.suggested_change.experiment.ruleId || '') === 'CL-04'; // D206: removed rule, decline/defer only
    if (legacyCl04) return ['defer', 'decline'];
    var offered = !(v && v.review && (String(v.review.verdict) === 'reject' || v.review.offered === false));
    if (applicable) return (v && v.passed === false) || !offered ? ['defer', 'decline'] : ['accept', 'defer', 'decline'];
    if (kind === 'session_edit') return ['defer', 'decline'];
    return ['decline'];
  }

  return { KINDS: KINDS, STATUSES: STATUSES, SESSION_TYPES: SESSION_TYPES, PREF_ENUMS: PREF_ENUMS, decide: decide, decisionsFor: decisionsFor, applyExerciseAlias: applyExerciseAlias, applyRuleParam: applyRuleParam, applyLearningExperiment: applyLearningExperiment, validateLearningChange: validateLearningChange, weekWrite: weekWrite, planWeekStart: planWeekStart };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ProposalCore;
