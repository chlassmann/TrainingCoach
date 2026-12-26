// @ts-check
'use strict';

var LearningCore = (function () {
  var DAY_MS = 86400000;
  /** @typedef {{mode?:any,nowIso?:any,jobId?:any,params?:Record<string,any>,nextWeekStart?:any,tables:Record<string,any[]>,revisions?:any,availableExerciseIds?:any,skipOutcomes?:boolean}} LearningInput */
  var ID_COLUMNS = /** @type {Record<string,string>} */ ({ Sessions: 'Session_ID', Sets: 'Set_ID', Readiness: 'Readiness_ID', Proposals: 'Proposal_ID', EvidenceLog: 'Evidence_ID', PlanSessions: 'Plan_Item_ID', HorizonTargets: 'Week_Start', Preferences: 'Rule_ID', RuleParams: 'Param_ID', Principles: 'Principle_ID', SafetyEvents: 'Event_ID' });

  function hash() { var g = /** @type {any} */ (globalThis); return g.LearningHashCore || require('./learning_hash_core.js'); }
  function evaluation() { var g = /** @type {any} */ (globalThis); return g.LearningEvalCore || require('./learning_eval_core.js'); }
  /** @param {any} plan @returns {Record<string,any>} */
  function content(plan) { var g = /** @type {any} */ (globalThis), R = g.Rules; return (R && typeof R.planContent === 'function' ? R.planContent : require('../rules/planContent.js').planContent)(plan); }
  /** @param {any} value @param {any=} fallback @returns {any} */
  function json(value, fallback) { if (value && typeof value === 'object') return value; try { return JSON.parse(String(value || '')); } catch { return fallback === undefined ? {} : fallback; } }
  /** @param {any} value @returns {string} */
  function text(value) { return value == null ? '' : String(value); }
  /** @param {any} value @returns {boolean} */
  function bool(value) { return value === true || /^(true|yes|ja|1)$/i.test(text(value)); }
  /** @param {any} value @returns {number} */
  function number(value) { return value === '' || value == null ? NaN : Number(value); }
  /** @param {any} row @returns {any} */
  function cleanRow(row) {
    /** @type {Record<string,any>} */
    var out = {};
    var source = /** @type {Record<string,any>} */ (row || {});
    Object.keys(source).sort().forEach(function (key) { if (key.slice(0, 2) !== '__' && source[key] !== undefined) out[key] = source[key] instanceof Date ? source[key].toISOString() : source[key] === null ? '' : source[key]; });
    return out;
  }
  /** @param {any} value @returns {any} */
  function decimalStrings(value) {
    if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('learning: non-finite candidate number');
    if (typeof value === 'number' && !Number.isInteger(value)) return String(value);
    if (Array.isArray(value)) return value.map(decimalStrings);
    if (value && typeof value === 'object') {
      /** @type {Record<string,any>} */
      var out = {};
      var source = /** @type {Record<string,any>} */ (value);
      Object.keys(source).forEach(function (key) { out[key] = decimalStrings(source[key]); });
      return out;
    }
    return value;
  }
  /** P1-6: truncateStrings opt-in — used only for stored-vs-fresh snapshot comparison (Api_learning.gs), where real free text used to throw. @param {any} value @returns {string} */
  function canonicalJson(value) { return hash().canonicalize(JSON.stringify(decimalStrings(value)), { truncateStrings: 4096 }); }
  /** @param {any[]} rows @returns {string} */
  function revisionOfRows(rows) {
    var sorted = (rows || []).map(function (/** @type {any} */ row) { return JSON.stringify(cleanRow(row)); }).sort();
    try {
      /** @type {string[][]} */ var chunks = [];
      /** @type {string[]} */ var current = [];
      sorted.forEach(function (/** @type {string} */ row) {
        if (current.join('\n').length + row.length > 40000 && current.length) { chunks.push(current); current = []; }
        current.push(row);
      });
      if (current.length) chunks.push(current);
      var digests = chunks.map(function (chunk) { return hash().hashCanonical(JSON.stringify(chunk)); });
      return hash().hashCanonical(JSON.stringify({ spec_version: 'clhash.v1', kind: 'source-revision', chunks: digests }));
    } catch (e) {
      if (!/^clhash\.v1: (string|size|array) limit$/.test(e instanceof Error ? e.message : String(e))) throw e;
    }
    var pieceDigests = sorted.flatMap(function (row, rowIndex) {
      var pieces = [{ value: '', bytes: 0 }];
      Array.from(row.normalize('NFC')).forEach(function (ch) {
        var currentPiece = pieces[pieces.length - 1], size = hash().utf8Bytes(ch).length;
        if (currentPiece.bytes + size > 4096) { currentPiece = { value: '', bytes: 0 }; pieces.push(currentPiece); }
        currentPiece.value += ch;
        currentPiece.bytes += size;
      });
      return pieces.map(function (piece, chunkIndex) {
        return hash().hashCanonical(JSON.stringify({ spec_version: 'clhash.v1', kind: 'source-row-chunk-v2', row: rowIndex, chunk: chunkIndex, rowChunks: pieces.length, value: piece.value }));
      });
    });
    var groups = [];
    for (var i = 0; i < pieceDigests.length; i += 512) {
      groups.push(hash().hashCanonical(JSON.stringify({ spec_version: 'clhash.v1', kind: 'source-revision-group-v2', digests: pieceDigests.slice(i, i + 512) })));
    }
    return hash().hashCanonical(JSON.stringify({ spec_version: 'clhash.v1', kind: 'source-revision-v2', chunks: groups }));
  }
  /** @param {string} tab @param {any} row @returns {string} */
  function rowId(tab, row) {
    if (tab === 'HorizonTargets') return [row.Week_Start, row.Session_Type, row.Muscle].join('|');
    if (tab === 'RuleParams') return [row.Param_ID, row.Scope || 'global'].join('|');
    return text(row[ID_COLUMNS[tab] || '']);
  }
  /** @param {Record<string,any[]>} tables @param {(tab:string,row:any)=>boolean=} filter @returns {any} */
  function manifestOf(tables, filter) {
    /** @type {Record<string,any>} */ var manifest = {};
    Object.keys(tables || {}).forEach(function (tab) {
      var ids = (tables[tab] || []).filter(function (/** @type {any} */ row) { return !filter || filter(tab, row); }).map(function (/** @type {any} */ row) { return rowId(tab, row); }).filter(Boolean).sort();
      if (ids.length) manifest[tab] = ids;
    });
    return manifest;
  }
  /** @param {any} manifest @param {Record<string,any[]>} tables @returns {string} */
  function revisionOfManifest(manifest, tables) {
    /** @type {any[]} */ var selected = [];
    Object.keys(manifest || {}).sort().forEach(function (tab) {
      var ids = new Set(manifest[tab] || []), rows = tables[tab] || [], byId = new Map();
      rows.forEach(function (/** @type {any} */ row) { byId.set(rowId(tab, row), row); });
      ids.forEach(function (/** @type {any} */ id) {
        var row = byId.get(id);
        // P2-1: a manifest id outside the (bounded) read window must not flip the revision — with tail windows an absent row is
        // indistinguishable from an aged-out one, and the flip would permanently invalidate healthy experiments. Only rows PRESENT
        // in the read contribute; a content change still flips the hash. (Activation and re-derivation both run through this
        // function, so the semantics stay consistent.)
        if (!row) return;
        selected.push({ tab: tab, id: id, row: cleanRow(row) });
      });
      rows.forEach(function (/** @type {any} */ row) {
        var superseded = text(row.Supersedes_ID || row.Supersedes);
        if (superseded && ids.has(superseded)) selected.push({ tab: tab, id: rowId(tab, row), row: cleanRow(row), superseding: true });
      });
    });
    return revisionOfRows(selected);
  }
  /** @param {any} row @param {Record<string,any[]>} tables @returns {string} */
  function currentBaselineRevision(row, tables) {
    var baseline = json(row.Baseline_Json, {});
    if (!baseline.sourceRows) return text(row.Baseline_Revision);
    // P2-1: with bounded read windows, a manifest row outside the window makes the re-derivation inconclusive — a row that is
    // simply absent (aged out, or deleted) must read as UNCHANGED (the stored revision), never as a hash flip that would
    // permanently invalidate a healthy experiment. Content changes of PRESENT rows still invalidate.
    var allKnown = true;
    Object.keys(baseline.sourceRows).forEach(function (/** @type {string} */ tab) {
      if (!allKnown) return;
      var known = /** @type {Record<string,boolean>} */ ({});
      (tables[tab] || []).forEach(function (/** @type {any} */ r) { known[rowId(tab, r)] = true; });
      (baseline.sourceRows[tab] || []).forEach(function (/** @type {string} */ id) { if (!known[id]) allKnown = false; });
    });
    if (!allKnown) return text(row.Baseline_Revision);
    return revisionOfManifest(baseline.sourceRows, tables);
  }
  /** @param {Record<string,any[]>} tables @returns {any} */
  function revisions(tables) {
    /** @type {any[]} */ var evidenceRows = [];
    (tables.EvidenceLog || []).forEach(function (/** @type {any} */ row) { if (['adopted', 'proposed'].indexOf(text(row.Status)) >= 0) evidenceRows.push({ tab: 'EvidenceLog', row: cleanRow(row) }); });
    (tables.Proposals || []).forEach(function (/** @type {any} */ row) {
      var payload = json(row.Payload_Json, {});
      var learning = payload && payload.suggested_change && ['learning_experiment'].indexOf(text(payload.suggested_change.kind || payload.suggested_change.type)) >= 0;
      if (!learning && ['accepted', 'accepted_needs_release'].indexOf(text(row.Status)) >= 0 && ['review_finding', 'principle_param', 'principle_logic', 'preference', 'horizon'].indexOf(text(row.Kind)) >= 0) evidenceRows.push({ tab: 'Proposals', row: cleanRow(row) });
    });
    /** @type {any[]} */ var planRows = [];
    ['PlanSessions', 'HorizonTargets', 'Preferences', 'RuleParams', 'Principles', 'Exercises', 'ExerciseMuscle', 'GymEquipment'].forEach(function (tab) {
      (tables[tab] || []).forEach(function (/** @type {any} */ row) { planRows.push({ tab: tab, row: cleanRow(row) }); });
    });
    return { evidenceRevision: revisionOfRows(evidenceRows), planRevision: revisionOfRows(planRows) };
  }
  /** @param {any} value @returns {'off'|'shadow'|'active'} */
  function modeOf(value) { var mode = text(value).trim().toLowerCase(); return mode === 'shadow' || mode === 'active' ? mode : 'off'; }
  /** @param {any} summary @returns {any} */
  function summaryOf(summary) { return json(summary == null ? '' : summary, {}); }
  /** @param {any} session @returns {any} */
  function contextOf(session) {
    var summary = summaryOf(session.Summary_Json), context = summary.context || summary.learningContext || {};
    return { provided: context.provided === true, interrupted: context.interrupted === true, illness: context.illness === true, unusualStress: context.unusualStress === true, travel: context.travel === true };
  }
  /** @param {any} context @returns {boolean} */
  function cleanContext(context) { return context.provided && !context.interrupted && !context.illness && !context.unusualStress && !context.travel; }
  /** @param {any} session @returns {any} */
  function snapshotOf(session) {
    var summary = summaryOf(session.Summary_Json), snapshot = summary.learning || summary.planSnapshot || {};
    return snapshot;
  }
  /** @param {any} session @param {boolean=} requireSets @returns {boolean} */
  function eligibleSession(session, requireSets) {
    var snapshot = snapshotOf(session), context = contextOf(session);
    if (text(session.Status) !== 'finished' || snapshot.verified !== true || !cleanContext(context)) return false;
    if (!Number.isFinite(number(session.Session_Min)) || number(session.Session_Min) <= 0 || !Number.isFinite(number(snapshot.baselineEstimatedMinutes)) || number(snapshot.baselineEstimatedMinutes) <= 0) return false;
    if (!text(snapshot.planStructure) || !text(session.Week_Start)) return false;
    if (requireSets && (!Number.isInteger(number(session.Session_RPE)) || number(session.Session_RPE) < 1 || number(session.Session_RPE) > 10)) return false;
    return true;
  }
  /** @param {any} session @returns {string} */
  function durationScope(session) {
    var snapshot = snapshotOf(session);
    return [session.Session_Type, session.Gym_ID, snapshot.planStructure, session.Time_Budget_Min].join('|');
  }
  /** @param {any[]} rows @returns {any[]} */
  function latestSets(rows) {
    var superseded = new Set();
    (rows || []).forEach(function (/** @type {any} */ row) { if (text(row.Supersedes_ID)) superseded.add(text(row.Supersedes_ID)); });
    return (rows || []).filter(function (/** @type {any} */ row) { return !superseded.has(text(row.Set_ID)) && text(row.Status) === 'done' && text(row.Role) !== 'warmup' && text(row.Exercise_ID); });
  }
  /** @param {any} manifest @param {any[]} sessions @param {any[]} sets @returns {any} */
  function sourceManifest(manifest, sessions, sets) {
    var out = JSON.parse(JSON.stringify(manifest || {}));
    var sessionIds = new Set(sessions.map(function (/** @type {any} */ row) { return text(row.Session_ID); }));
    out.Sessions = Array.from(new Set((out.Sessions || []).concat(sessions.map(function (/** @type {any} */ row) { return text(row.Session_ID); })))).sort();
    var setIds = sets.filter(function (/** @type {any} */ row) { return sessionIds.has(text(row.Session_ID)); }).map(function (/** @type {any} */ row) { return text(row.Set_ID); });
    if (setIds.length) out.Sets = Array.from(new Set((out.Sets || []).concat(setIds))).sort();
    return out;
  }
  /** @param {LearningInput} input @param {any} spec @returns {any} */
  function candidate(input, spec) {
    var baselineRevision = revisionOfManifest(spec.sourceRows, input.tables);
    var revisionsNow = input.revisions || revisions(input.tables);
    var envelope = decimalStrings({ spec_version: 'clhash.v1', rule_id: spec.ruleId, rule_version: spec.ruleVersion || 1, scope_key: spec.scopeKey,
      evidence_revision: revisionsNow.evidenceRevision, baseline_revision: baselineRevision,
      signal: Object.assign({ change: spec.change, sourceSessionIds: spec.sourceSessionIds || [], planRevision: revisionsNow.planRevision }, spec.signal || {}) });
    /* P1-6: real free text in the signal (Notes etc.) used to throw clhash "string limit" and kill the nightly
       learning review — the candidateId now truncates deterministically (opt-in; short signals hash unchanged). */
    var candidateId = hash().candidateId(envelope, { truncateStrings: 4096 });
    var now = text(input.nowIso), until = spec.evaluateUntil || new Date(Date.parse(now) + (spec.evaluationDays || 28) * DAY_MS).toISOString();
    var experiment = { ruleId: spec.ruleId, ruleVersion: spec.ruleVersion || 1, scopeKey: spec.scopeKey, candidateId: candidateId, candidateEnvelope: envelope,
      baselineRevision: baselineRevision, evidenceRevision: revisionsNow.evidenceRevision, planRevision: revisionsNow.planRevision,
      baseline: Object.assign({ sourceRows: spec.sourceRows }, spec.baseline || {}), change: spec.change, priority: spec.priority || 'preference', direction: spec.direction || '',
      sourceSessionIds: spec.sourceSessionIds || [], evaluateAfter: now, evaluateUntil: until, minOutcomes: spec.minOutcomes || 3,
      cleanExposuresRequired: spec.cleanExposuresRequired == null ? 1 : spec.cleanExposuresRequired, compatibility: spec.compatibility || null, initialOutcome: spec.initialOutcome || {} };
    var payload = { learning: true, mode: modeOf(input.mode), finding: { type: 'learning', severity: 'info', text_de: spec.detailDe, detail: spec.detailDe },
      suggested_change: { kind: 'learning_experiment', type: 'learning_experiment', detail: spec.detailDe, experiment: experiment }, evidence: spec.evidence || {} };
    var proposalId = 'PR_LE_' + candidateId.slice(0, 40);
    return { candidateId: candidateId, canonical: JSON.stringify(envelope), priority: spec.priority || 'preference', scopeKey: spec.scopeKey, direction: spec.direction || '', proposal: {
      Proposal_ID: proposalId, Kind: 'review_finding', Status: 'pending', Payload_Json: JSON.stringify(payload), Validation_Json: JSON.stringify({ passed: true, deterministic: true, candidateId: candidateId }),
      Summary_DE: spec.detailDe, Job_ID: text(input.jobId), Llm_Usage_ID: '', Created_At: now, Decided_At: '', Applied_Change_ID: '', Rev: 1 }, experiment: experiment };
  }
  /** @param {LearningInput} input @returns {{artifact:any,candidate:any|null}} */
  function duration(input) {
    var sessions = (input.tables.Sessions || []).filter(function (/** @type {any} */ row) { return eligibleSession(row, false); }).sort(function (/** @type {any} */ a, /** @type {any} */ b) { return text(a.Date).localeCompare(text(b.Date)) || text(a.Session_ID).localeCompare(text(b.Session_ID)); });
    var groups = new Map();
    sessions.forEach(function (/** @type {any} */ session) { var key = durationScope(session); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(session); });
    /** @type {any} */ var best = null;
    groups.forEach(function (rows, key) { if (!best || rows.length > best.rows.length || (rows.length === best.rows.length && key < best.key)) best = { key: key, rows: rows }; });
    if (!best || best.rows.length < 24) return { artifact: { ruleId: 'CL-03', status: 'insufficient', eligibleSessions: sessions.length, required: 24 }, candidate: null };
    var holdout = best.rows.slice(-12), training = best.rows.slice(0, -12).slice(-12);
    var residuals = training.map(function (/** @type {any} */ session) { return number(session.Session_Min) - number(snapshotOf(session).baselineEstimatedMinutes); });
    var median = evaluation().median(residuals), bounded = Math.max(-10, Math.min(10, median));
    var holdoutInput = holdout.map(function (/** @type {any} */ session) {
      var baseline = number(snapshotOf(session).baselineEstimatedMinutes), limit = Math.min(10, Math.abs(baseline) * 0.2);
      return { sessionId: text(session.Session_ID), weekStart: text(session.Week_Start).slice(0, 10), actualMinutes: number(session.Session_Min), baselinePredictedMinutes: baseline,
        candidatePredictedMinutes: Math.max(0, baseline + Math.max(-limit, Math.min(limit, bounded))), planStructure: text(snapshotOf(session).planStructure), eligible: true };
    });
    var baselineRevision = revisionOfManifest(sourceManifest({}, training.concat(holdout), input.tables.Sets || []), input.tables);
    var artifact = evaluation().evaluateDuration({ trainingSessionCount: training.length, sessions: holdoutInput, evidenceRevision: (input.revisions || revisions(input.tables)).evidenceRevision, baselineRevision: baselineRevision });
    if (!artifact.activation) return { artifact: artifact, candidate: null };
    var sourceRows = sourceManifest({}, training.concat(holdout), input.tables.Sets || []);
    var made = candidate(input, { ruleId: 'CL-03', scopeKey: 'duration|' + best.key, change: { type: 'duration_calibration', minutes: evaluation().quantize(bounded) }, baseline: { medianResidualMinutes: evaluation().quantize(median), baselineEstimatedMinutes: holdoutInput.map(function (/** @type {any} */ row) { return row.baselinePredictedMinutes; }) },
      sourceRows: sourceRows, sourceSessionIds: training.concat(holdout).map(function (/** @type {any} */ row) { return text(row.Session_ID); }), signal: { holdoutArtifactDigest: artifact.artifact_digest, medianResidualMinutes: String(evaluation().quantize(median)) },
      priority: 'duration', direction: bounded >= 0 ? 'up' : 'down', minOutcomes: 12, evaluationDays: 56, initialOutcome: { duration_evaluation: artifact },
      evidence: { durationEvaluation: artifact, scopeKey: best.key, trainingSessionIds: training.map(function (/** @type {any} */ row) { return text(row.Session_ID); }), candidateMinutes: evaluation().quantize(bounded) },
      detailDe: 'Dauer-Kalibrierung ' + (bounded >= 0 ? '+' : '') + evaluation().quantize(bounded) + ' Min: Die zeitliche Holdout-Prüfung ist bestanden (MAE-Verbesserung ' + artifact.point_metrics.mae_improvement + ' Min). Bitte prüfen; das Limit bleibt bei höchstens ±10 Min und ±20 %.' });
    return { artifact: artifact, candidate: made };
  }
  /** @param {LearningInput} input @param {string} planned @param {string} alternative @param {string} gym @returns {any} */
  function compatibility(input, planned, alternative, gym) {
    var exercises = input.tables.Exercises || [], muscles = input.tables.ExerciseMuscle || [];
    var a = exercises.filter(function (/** @type {any} */ row) { return text(row.Exercise_ID) === planned; })[0], b = exercises.filter(function (/** @type {any} */ row) { return text(row.Exercise_ID) === alternative; })[0];
    if (!a || !b || text(b.Mapping_Status) !== 'mapped' || bool(b.Is_Anchor)) return { ok: false, reason: 'catalogue_or_anchor' };
    var direct = function (/** @type {any} */ id) { return muscles.filter(function (/** @type {any} */ row) { return text(row.Exercise_ID) === id && text(row.Role) === 'direct'; }).map(function (/** @type {any} */ row) { return text(row.Muscle); }).sort(); };
    var am = direct(planned), bm = direct(alternative);
    if (!am.length || am.some(function (/** @type {any} */ muscle) { return bm.indexOf(muscle) < 0; })) return { ok: false, reason: 'muscles' };
    if (text(a.Movement_Pattern) && text(a.Movement_Pattern) !== text(b.Movement_Pattern)) return { ok: false, reason: 'movement_pattern' };
    var blocked = (input.tables.Preferences || []).some(function (/** @type {any} */ row) { return bool(row.Active) && text(row.Priority) === 'hard' && text(row.Rule_Type) === 'exclude' && [alternative, text(b.Name_DE), text(b.Name_Canonical)].indexOf(text(row.Scope_Value)) >= 0; });
    if (blocked) return { ok: false, reason: 'hard_preference' };
    var available = input.availableExerciseIds || [], availableHere = Array.isArray(available) ? available : (available[gym] || []);
    if (bool(b.Gym_Bound) && availableHere.indexOf(alternative) < 0) return { ok: false, reason: 'availability' };
    return { ok: true, directMuscles: bm, movementPattern: text(b.Movement_Pattern), plannedRevision: (input.revisions || revisions(input.tables)).planRevision };
  }
  /** @param {LearningInput} input @returns {{artifacts:any[],questions:any[],candidates:any[]}} */
  function substitutions(input) {
    var sessions = input.tables.Sessions || [], bySession = new Map();
    sessions.forEach(function (/** @type {any} */ row) { bySession.set(text(row.Session_ID), row); });
    var sets = latestSets(input.tables.Sets), exposures = new Map(), events = new Map();
    sets.forEach(function (/** @type {any} */ row) {
      var session = bySession.get(text(row.Session_ID)); if (!session) return;
      var planned = text(row.Substitution_Of), actual = text(row.Exercise_ID), gym = text(session.Gym_ID);
      var exposureKey = planned || actual;
      if (!exposures.has(exposureKey)) exposures.set(exposureKey, new Map());
      exposures.get(exposureKey).set(text(row.Session_ID), session);
      if (!planned || planned === actual) return;
      var key = [planned, actual, gym].join('|');
      if (!events.has(key)) events.set(key, []);
      events.get(key).push({ set: row, session: session, planned: planned, alternative: actual, gym: gym, reason: text(row.Substitution_Reason) || 'unknown', source: text(row.Feedback_Source) || 'unknown' });
    });
    /** @type {any[]} */ var artifacts = [];
    /** @type {any[]} */ var questions = [];
    /** @type {any[]} */ var candidates = [];
    events.forEach(function (rows, key) {
      var first = rows[0], planned = first.planned;
      var exposureMap = exposures.get(planned) || new Map();
      var recent = Array.from(exposureMap.values()).sort(function (/** @type {any} */ a, /** @type {any} */ b) { return text(a.Date).localeCompare(text(b.Date)); }).slice(-5);
      var recentIds = new Set(recent.map(function (/** @type {any} */ row) { return text(row.Session_ID); }));
      var observed = rows.filter(function (/** @type {any} */ row) { return recentIds.has(text(row.session.Session_ID)) && row.source === 'user_manual' && row.reason !== 'availability'; });
      var weeks = new Set(observed.map(function (/** @type {any} */ row) { return text(row.session.Week_Start); }));
      var artifact = { ruleId: 'CL-02', scopeKey: key, observed: observed.length, weeks: weeks.size, recentExposures: recent.length };
      if (observed.length < 3 || weeks.size < 2 || recent.length < 5) { artifacts.push(Object.assign(artifact, { status: 'insufficient' })); return; }
      var confirmed = observed.filter(function (/** @type {any} */ row) { return row.reason === 'preference'; });
      if (confirmed.length < 3) { questions.push(Object.assign(artifact, { status: 'question', plannedExerciseId: planned, alternativeExerciseId: first.alternative, gymId: first.gym, textDe: 'Auffällig häufige Tauschungen: Soll ' + first.alternative + ' künftig bevorzugt werden? Verfügbarkeitsgründe werden nicht als Präferenz gelernt.' })); artifacts.push(Object.assign(artifact, { status: 'question' })); return; }
      var compatible = compatibility(input, planned, first.alternative, first.gym);
      if (!compatible.ok) { artifacts.push(Object.assign(artifact, { status: 'rejected', reason: compatible.reason })); return; }
      var sourceRows = sourceManifest({}, recent, rows.map(function (/** @type {any} */ row) { return row.set; }));
      var made = candidate(input, { ruleId: 'CL-02', scopeKey: 'substitution|' + key, change: { type: 'substitution_preference', plannedExerciseId: planned, alternativeExerciseId: first.alternative, gymId: first.gym, sessionType: text(first.session.Session_Type), validated: true, directMuscles: compatible.directMuscles, movementPattern: compatible.movementPattern, planRevision: compatible.plannedRevision },
        baseline: { observedSubstitutions: observed.length, confirmedPreferences: confirmed.length }, sourceRows: sourceRows, sourceSessionIds: recent.map(function (/** @type {any} */ row) { return text(row.Session_ID); }), signal: { observed: observed.length, confirmed: confirmed.length },
        priority: 'preference', direction: 'preference', minOutcomes: 3, cleanExposuresRequired: 1, compatibility: compatible,
        detailDe: 'Wiederholte bestätigte Übungswahl: ' + planned + ' → ' + first.alternative + '. Muskeln/Bewegungsmuster und Verfügbarkeit sind geprüft; bitte als weiche Präferenz für künftige Pläne bestätigen.' });
      candidates.push(made); artifacts.push(Object.assign(artifact, { status: 'candidate', candidateId: made.candidateId }));
    });
    return { artifacts: artifacts, questions: questions, candidates: candidates };
  }
  /** @param {LearningInput} input @returns {any[]} */
  function cleanRpeSessions(input) {
    var readiness = new Map(), safety = new Set();
    (input.tables.Readiness || []).forEach(function (/** @type {any} */ row) { readiness.set(text(row.Session_ID), row); });
    (input.tables.SafetyEvents || []).forEach(function (/** @type {any} */ row) { if (text(row.Type) === 'event') safety.add(text(row.Session_ID)); });
    var setsBySession = new Map();
    latestSets(input.tables.Sets).forEach(function (/** @type {any} */ row) { var id = text(row.Session_ID); if (!setsBySession.has(id)) setsBySession.set(id, []); setsBySession.get(id).push(row); });
    return (input.tables.Sessions || []).filter(function (/** @type {any} */ session) {
      var id = text(session.Session_ID), r = readiness.get(id), sets = setsBySession.get(id) || [], snapshot = snapshotOf(session);
      if (!eligibleSession(session, true) || safety.has(id) || !sets.length) return false;
      if (r && (text(r.Sleep) === 'C' || Number(r.Energy) === 3 || bool(r.Flag))) return false;
      if (sets.some(function (/** @type {any} */ row) { return !Number.isFinite(number(row.Weight_Kg)) || !Number.isFinite(number(row.Reps)) || !Number.isFinite(number(row.RIR)) || ['unknown', 'automatic_loadcheck'].indexOf(text(row.Feedback_Source)) >= 0; })) return false;
      return Number.isFinite(number(snapshot.plannedSetCount)) && number(snapshot.plannedSetCount) > 0;
    }).sort(function (/** @type {any} */ a, /** @type {any} */ b) { return text(a.Date).localeCompare(text(b.Date)) || text(a.Session_ID).localeCompare(text(b.Session_ID)); });
  }
  /** @param {any} snapshot @param {any} set @returns {any} */
  function setTarget(snapshot, set) {
    var id = text(set.Substitution_Of || set.Exercise_ID);
    return (snapshot.planItems || []).filter(function (/** @type {any} */ item) { return text(item.exerciseId) === id; })[0] || {};
  }
  /** @param {LearningInput} input @returns {{artifacts:any[],candidates:any[]}} */
  function rpe(input) {
    var params = input.params || {}, low = number(params['learning.rpe.target_min']), high = number(params['learning.rpe.target_max']);
    if (!Number.isInteger(low) || !Number.isInteger(high) || low < 1 || high > 10 || low > high) return { artifacts: [{ ruleId: 'CL-04', status: 'inactive' }], candidates: [] };
    var sessions = cleanRpeSessions(input), sets = latestSets(input.tables.Sets), bySession = new Map(), sessionById = new Map();
    sessions.forEach(function (/** @type {any} */ row) { sessionById.set(text(row.Session_ID), row); });
    sets.forEach(function (/** @type {any} */ row) { var id = text(row.Session_ID); if (!bySession.has(id)) bySession.set(id, []); bySession.get(id).push(row); });
    var groups = new Map();
    sessions.forEach(function (/** @type {any} */ session) {
      var snapshot = snapshotOf(session), bucket = Math.round(number(snapshot.baselineEstimatedMinutes) / 10) * 10;
      var key = [session.Session_Type, session.Gym_ID, snapshot.planStructure, bucket, snapshot.plannedSetCount].join('|');
      if (!groups.has(key)) groups.set(key, []); groups.get(key).push(session);
    });
    /** @type {any[]} */ var artifacts = [];
    /** @type {any[]} */ var candidates = [];
    groups.forEach(function (rows, key) {
      if (rows.length < 9) { artifacts.push({ ruleId: 'CL-04', scopeKey: key, status: 'insufficient', cleanSessions: rows.length }); return; }
      var baseline = rows.slice(0, -3), recent = rows.slice(-3);
      var highRecent = recent.every(function (/** @type {any} */ row) { return number(row.Session_RPE) > high; }), lowRecent = recent.every(function (/** @type {any} */ row) { return number(row.Session_RPE) < low; });
      if (!highRecent && !lowRecent) { artifacts.push({ ruleId: 'CL-04', scopeKey: key, status: 'in_band', cleanSessions: rows.length }); return; }
      var muscleSets = new Map();
      recent.forEach(function (/** @type {any} */ session) {
        (bySession.get(text(session.Session_ID)) || []).forEach(function (/** @type {any} */ set) {
          var target = setTarget(snapshotOf(session), set), rir = number(set.RIR), reps = number(set.Reps);
          var targetMin = number(target.targetRir && target.targetRir.min != null ? target.targetRir.min : target.targetRir), targetMax = number(target.targetRir && target.targetRir.max != null ? target.targetRir.max : target.targetRir);
          var repMin = number(target.repRange && target.repRange.min), repMax = number(target.repRange && target.repRange.max);
          var onTarget = Number.isFinite(rir) && Number.isFinite(targetMin) && rir >= targetMin && (!Number.isFinite(repMin) || reps >= repMin);
          var upper = Number.isFinite(repMax) && reps >= repMax && Number.isFinite(targetMax) && rir > targetMax;
          ((target.directMuscles && target.directMuscles.length ? target.directMuscles : [text(target.muscle) || 'unknown'])).forEach(function (/** @type {any} */ muscle) {
            if (!muscleSets.has(muscle)) muscleSets.set(muscle, []); muscleSets.get(muscle).push({ session: session, set: set, onTarget: onTarget, upper: upper, weight: number(set.Weight_Kg) });
          });
        });
      });
      muscleSets.forEach(function (items, muscle) {
        if (!items.length || items.some(function (/** @type {any} */ item) { return highRecent && !item.onTarget; })) return;
        var direction = highRecent ? 'down' : 'up';
        if (lowRecent && (bool(params['learning.rpe.allow_volume_increase']) === false || items.some(function (/** @type {any} */ item) { return !item.upper; }))) return;
        if (lowRecent) {
          var stable = items.every(function (/** @type {any} */ item, /** @type {number} */ index) { return index === 0 || item.weight === items[index - 1].weight; });
          if (!stable) return;
        }
        var horizon = (input.tables.HorizonTargets || []).filter(function (/** @type {any} */ row) { return text(row.Week_Start) === text(input.nextWeekStart) && text(row.Muscle) === muscle; })[0];
        if (!horizon) return;
        var delta = highRecent ? -1 : 1, current = number(horizon.Target_Sets), target = current + delta;
        var sessionCap = number(params['session.group_cap']) || 11, weekMax = number(params['corridor.ok.max']) || 20, muscleCap = number(params['cap.week.' + muscle.toLowerCase().replace(/ /g, '_')]) || weekMax;
        var weekSum = (input.tables.HorizonTargets || []).filter(function (/** @type {any} */ row) { return text(row.Week_Start) === text(input.nextWeekStart) && text(row.Muscle) === muscle; }).reduce(function (/** @type {number} */ sum, /** @type {any} */ row) { return sum + number(row.Target_Sets); }, 0) + delta;
        if (!Number.isFinite(target) || target < 0 || target > sessionCap || weekSum > Math.min(weekMax, muscleCap)) return;
        var weekMin = number(params['corridor.ok.min']);
        if (Number.isFinite(weekMin) && weekSum < weekMin) return;
        var recentIds = recent.map(function (/** @type {any} */ row) { return text(row.Session_ID); });
        var relevantSessions = baseline.concat(recent), relevantSessionIds = new Set(relevantSessions.map(function (/** @type {any} */ row) { return text(row.Session_ID); }));
        var relevantSets = sets.filter(function (/** @type {any} */ set) {
          if (!relevantSessionIds.has(text(set.Session_ID))) return false;
          var target = setTarget(snapshotOf(sessionById.get(text(set.Session_ID)) || {}), set);
          var muscles = target.directMuscles && target.directMuscles.length ? target.directMuscles : [text(target.muscle) || 'unknown'];
          return muscles.indexOf(muscle) >= 0;
        });
        var made = candidate(input, { ruleId: 'CL-04', scopeKey: 'rpe|' + key + '|' + muscle, change: { type: 'volume_adjust', weekStart: text(input.nextWeekStart), sessionType: text(horizon.Session_Type), muscle: muscle, delta: delta },
          baseline: { targetBand: [low, high], baselineSessions: baseline.length, recentRpe: recent.map(function (/** @type {any} */ row) { return number(row.Session_RPE); }), currentTargetSets: current }, sourceRows: sourceManifest({}, relevantSessions, relevantSets), sourceSessionIds: relevantSessions.map(function (/** @type {any} */ row) { return text(row.Session_ID); }),
          signal: { muscle: muscle, direction: direction, recentRpe: recent.map(function (/** @type {any} */ row) { return number(row.Session_RPE); }) }, priority: 'rpe', direction: direction, minOutcomes: 3, cleanExposuresRequired: 2,
          detailDe: (highRecent ? 'Reduzierung um einen Satz für ' + muscle + ': drei vergleichbare Einheiten lagen über dem persönlichen RPE-Ziel bei erhaltener Satzqualität.' : 'Ein zusätzlicher Satz für ' + muscle + ' ist zur Prüfung vorgeschlagen: drei leichte Einheiten, obere Wiederholungen und unveränderte Last.') + ' Bitte einzeln freigeben; Last und Volumen werden nicht gleichzeitig geändert.' });
        candidates.push(made); artifacts.push({ ruleId: 'CL-04', scopeKey: made.experiment.scopeKey, status: 'candidate', candidateId: made.candidateId, sourceSessionIds: recentIds });
      });
    });
    return { artifacts: artifacts, candidates: candidates };
  }
  /** @param {any[]} candidates @param {any[]} proposals @param {string} nowIso @returns {{candidates:any[],collisions:any[]}} */
  function dedup(candidates, proposals, nowIso) {
    var byId = new Map();
    /** @type {any[]} */ var collisions = [];
    (proposals || []).forEach(function (/** @type {any} */ row) {
      var payload = json(row.Payload_Json, {}), experiment = payload && payload.suggested_change && payload.suggested_change.experiment;
      if (!experiment || !experiment.candidateId) return;
      var id = text(experiment.candidateId), canonical = JSON.stringify(experiment.candidateEnvelope || {});
      if (byId.has(id) && byId.get(id).canonical !== canonical) collisions.push(id);
      if (!byId.has(id)) byId.set(id, { canonical: canonical, rows: [] });
      byId.get(id).rows.push(row);
    });
    /** @type {any[]} */ var out = [];
    candidates.forEach(function (made) {
      if (collisions.indexOf(made.candidateId) >= 0) return;
      var existing = byId.get(made.candidateId);
      if (existing && existing.canonical !== made.canonical) { collisions.push(made.candidateId); return; }
      if (existing) {
        var suppress = existing.rows.some(function (/** @type {any} */ row) {
          var status = text(row.Status);
          if (status === 'declined' || status === 'pending' || status === 'accepted') return true;
          if (status === 'deferred') return Date.parse(nowIso) - Date.parse(text(row.Decided_At)) < 7 * DAY_MS;
          return false;
        });
        if (suppress) return;
      }
      out.push(made);
    });
    return { candidates: out, collisions: Array.from(new Set(collisions)) };
  }
  /** @param {any} row @returns {any} */
  function successor(/** @type {any} */ row, /** @type {string} */ status, /** @type {string} */ nowIso, /** @type {any} */ outcome) {
    return Object.assign({}, row, { Status: status, Rev: Number(row.Rev || 0) + 1, Outcome_Json: JSON.stringify(outcome), Invalidated_At: ['rolled_back', 'inconclusive'].indexOf(status) >= 0 ? nowIso : text(row.Invalidated_At), Invalidation_Reason: ['rolled_back', 'inconclusive'].indexOf(status) >= 0 ? text(outcome.reason) : text(row.Invalidation_Reason) });
  }
  /** @param {LearningInput} input @returns {any[]} */
  function outcomes(input) {
    var latest = evaluation().latestExperiments(input.tables.LearningExperiments || []), sessions = input.tables.Sessions || [], now = Date.parse(text(input.nowIso));
    var safety = new Set();
    (input.tables.SafetyEvents || []).forEach(function (/** @type {any} */ row) { if (text(row.Type) === 'event' && text(row.Session_ID)) safety.add(text(row.Session_ID)); });
    /** @type {any[]} */ var out = [];
    latest.forEach(function (/** @type {any} */ row) {
      if (['active', 'evaluating'].indexOf(text(row.Status)) < 0) return;
      var change = json(row.Change_Json, {}), baseline = json(row.Baseline_Json, {}), activated = Date.parse(text(row.Activated_At));
      var matched = sessions.filter(function (/** @type {any} */ session) {
        var snapshot = snapshotOf(session), ended = Date.parse(text(session.Ended_At || session.Date));
        return isFinite(ended) && ended >= activated && ended <= now && !safety.has(text(session.Session_ID)) && (snapshot.experimentIds || []).indexOf(text(row.Experiment_ID)) >= 0 && eligibleSession(session, change.type !== 'duration_calibration') && (change.type !== 'duration_calibration' || text(row.Scope_Key) === 'duration|' + durationScope(session));
      });
      var minimum = Number(row.Min_Outcomes || 3);
      if (matched.length < minimum) return;
      var previous = json(row.Outcome_Json, {}), previousIds = new Set(previous.sourceSessionIds || []);
      var fresh = matched.filter(function (/** @type {any} */ session) { return !previousIds.has(text(session.Session_ID)); });
      if (text(row.Status) === 'evaluating' && !fresh.length) return;
      var evaluationRows = text(row.Status) === 'evaluating' ? fresh : matched, confirming = text(row.Status) !== 'evaluating' || fresh.length >= minimum;
      var status = '';
      /** @type {any} */ var outcome = Object.assign({}, previous, { experimentId: text(row.Experiment_ID), outcomes: evaluationRows.length, cumulativeOutcomes: matched.length,
        sourceSessionIds: matched.map(function (/** @type {any} */ session) { return text(session.Session_ID); }), newSourceSessionIds: fresh.map(function (/** @type {any} */ session) { return text(session.Session_ID); }) });
      if (change.type === 'duration_calibration') {
        var metrics = evaluation().pointMetrics(evaluationRows.map(function (/** @type {any} */ session) { var snapshot = snapshotOf(session); return { actualMinutes: number(session.Session_Min), baselinePredictedMinutes: number(snapshot.baselineEstimatedMinutes), candidatePredictedMinutes: number(snapshot.estimatedMinutes) }; }));
        var durationImproved = metrics.mae_improvement >= 2 && metrics.mae_improvement_pct >= 0.1;
        outcome.metrics = metrics;
        if (metrics.p90_worsening > 1) { status = 'rolled_back'; outcome.reason = 'p90_guardrail'; }
        else if (!confirming) { status = 'evaluating'; outcome.reason = 'confirmation_pending'; }
        else if (durationImproved) { status = text(row.Status) === 'evaluating' ? 'kept' : 'evaluating'; outcome.reason = 'confirmed_improvement'; }
        else { status = 'inconclusive'; outcome.reason = 'insufficient_improvement'; }
      } else if (change.type === 'volume_adjust') {
        var band = baseline.targetBand || [1, 10], distances = evaluationRows.map(function (/** @type {any} */ session) { var rpe = number(session.Session_RPE); return rpe < band[0] ? band[0] - rpe : rpe > band[1] ? rpe - band[1] : 0; });
        var rpeImproved = distances.every(function (distance) { return distance === 0; });
        if (!confirming) { status = 'evaluating'; outcome.reason = 'confirmation_pending'; }
        else { status = rpeImproved ? (text(row.Status) === 'evaluating' ? 'kept' : 'evaluating') : 'inconclusive'; outcome.reason = rpeImproved ? 'rpe_band_reached' : 'rpe_outside_band'; }
        outcome.distances = distances;
      } else if (change.type === 'substitution_preference') {
        var reverse = 0;
        evaluationRows.forEach(function (/** @type {any} */ session) { latestSets((input.tables.Sets || []).filter(function (/** @type {any} */ set) { return text(set.Session_ID) === text(session.Session_ID); })).forEach(function (/** @type {any} */ set) { if (text(set.Substitution_Of) === text(change.alternativeExerciseId) && text(set.Exercise_ID) === text(change.plannedExerciseId)) reverse++; }); });
        outcome.reverseSubstitutions = reverse;
        if (reverse) { status = 'rolled_back'; outcome.reason = 'reverse_substitution'; }
        else if (!confirming) { status = 'evaluating'; outcome.reason = 'confirmation_pending'; }
        else { status = text(row.Status) === 'evaluating' ? 'kept' : 'evaluating'; outcome.reason = 'adherence_confirmed'; }
      }
      if (status) out.push(successor(row, status, text(input.nowIso), outcome));
    });
    return out;
  }
  /** @param {LearningInput} input @returns {any} */
  function review(input) {
    var mode = modeOf(input.mode);
    if (mode === 'off') return { mode: mode, proposals: [], artifacts: [], questions: [], outcomeSuccessors: [], collisions: [] };
    input.tables = input.tables || {}; input.revisions = input.revisions || revisions(input.tables);
    var durationResult = duration(input), substitutionResult = substitutions(input), rpeResult = rpe(input);
    var candidates = [durationResult.candidate].concat(substitutionResult.candidates, rpeResult.candidates).filter(Boolean);
    candidates = evaluation().prioritizeCandidates(candidates);
    var deduped = dedup(candidates, input.tables.Proposals || [], text(input.nowIso));
    var research = (input.tables.Proposals || []).filter(function (/** @type {any} */ row) { return text(row.Kind) === 'principle_logic' && text(row.Status) === 'accepted_needs_release'; }).map(function (/** @type {any} */ row) { return { ruleId: 'CL-06', status: 'accepted_needs_release', proposalId: text(row.Proposal_ID), message: 'Externe Evidenz bleibt freigabepflichtig; kein selbstmodifizierender Code.' }; });
    return { mode: mode, proposals: deduped.candidates.slice(0, 1).map(function (made) { return made.proposal; }), artifacts: [durationResult.artifact].concat(substitutionResult.artifacts, rpeResult.artifacts, research),
      questions: substitutionResult.questions, outcomeSuccessors: input.skipOutcomes ? [] : outcomes(input), collisions: deduped.collisions };
  }
  /** P1-6: truncateStrings opt-in — a long plan-snapshot text (Cue/Notes from real data) used to throw clhash "string limit". @param {any} payload @returns {string} */
  function snapshotId(payload) { return 'PS_' + hash().hashCanonical(JSON.stringify(decimalStrings(payload)), { truncateStrings: 4096 }).slice(0, 48); }
  /** @param {any} input @returns {any} */
  function planSnapshot(input) {
    var plan = input.plan || {}, revisionsNow = input.revisions || { evidenceRevision: '', baselineRevision: '', planRevision: '' };
    var payload = { specVersion: 'clplan.v2', verified: input.verified == null ? true : input.verified === true, learningContextKey: text(input.learningContextKey),
      date: text(input.date || plan.date), sessionType: text(input.sessionType || plan.sessionType), gymId: text(input.gymId || plan.gymId), timeBudgetMin: number(input.timeBudgetMin || plan.timeBudgetMin),
      planHash: hash().hashCanonical(JSON.stringify(decimalStrings(content(plan)))), acceptedProposalIds: (input.acceptedProposalIds || []).map(text).sort(), estimatedMinutes: number(input.estimatedMinutes), baselineEstimatedMinutes: number(input.baselineEstimatedMinutes),
      estimateRuleVersion: text(input.estimateRuleVersion || 'RM-06+clboot.v1'), ruleParamsHash: hash().hashCanonical(JSON.stringify(input.params || {})), planStructure: text(input.planStructure || plan.source || 'unknown'),
      plannedSetCount: number(input.plannedSetCount), planItems: input.planItems || [], evidenceRevision: text(revisionsNow.evidenceRevision), baselineRevision: text(revisionsNow.baselineRevision), planRevision: text(revisionsNow.planRevision), experimentIds: (input.experimentIds || []).map(text).sort() };
    var id = snapshotId(payload);
    return { id: id, verified: payload.verified, snapshot: payload };
  }
  /**
   * Why a freshly planned result is not counted for the duration calibration (issue #124 Q4): the client names this reason instead of a generic
   * "nicht verifiziert". '' when the plan is verified. Learning mode off is the common case: no snapshot is ever stored, so no plan can be verified.
   * @param {any} result planDay result after the snapshot step @param {any=} context learning context ({mode,key}) @returns {string}
   */
  function unverifiedReason(result, context) {
    var plan = result && result.plan;
    if (!plan || plan.learningVerified !== false && plan.learningSnapshotUnverified !== true) return '';
    if (plan.learningScopeMismatch) return 'scope_mismatch';
    if (context && text(context.mode) === 'off') return 'mode_off';
    var codes = (result.warnings || []).map(function (/** @type {any} */ w) { return text(w && w.code); });
    if (codes.indexOf('learning_snapshot_too_large') >= 0) return 'snapshot_too_large';
    if (codes.indexOf('learning_snapshot_conflict') >= 0) return 'snapshot_conflict';
    if (codes.indexOf('learning_snapshot_busy') >= 0) return 'context_busy';
    if (codes.indexOf('learning_snapshot_error') >= 0) return 'snapshot_error';
    if (codes.indexOf('learning_snapshot_stale') >= 0 || plan.learningStale === true) return 'stale_context';
    return 'unknown';
  }
  /** @param {any} snapshot @param {any} start @param {any=} current @returns {{ok:boolean,reason?:string}} */
  function verifySnapshot(snapshot, start, current) {
    if (!snapshot || snapshot.verified !== true || !snapshot.snapshot || snapshot.snapshot.verified !== true) return { ok: false, reason: 'unverified_snapshot' };
    var s = snapshot.snapshot;
    if (text(s.specVersion) !== 'clplan.v2') return { ok: false, reason: 'unsupported_snapshot' };
    if (text(s.date) !== text(start.date) || text(s.sessionType) !== text(start.sessionType) || text(s.gymId) !== text(start.gymId) || number(s.timeBudgetMin) !== number(start.timeBudgetMin)) return { ok: false, reason: 'snapshot_mismatch' };
    if (!current || !text(current.key)) return { ok: false, reason: 'learning_context_unavailable' };
    if (text(current.mode) === 'off') return { ok: false, reason: 'learning_mode_off' };
    if (!text(s.learningContextKey) || text(s.learningContextKey) !== text(current.key)) return { ok: false, reason: 'stale_context' };
    if (start.planContentInvalid || !start.planContent || typeof start.planContent !== 'object' || Array.isArray(start.planContent)) return { ok: false, reason: 'missing_plan_content' };
    /** @type {string} */ var actualHash;
    try { actualHash = hash().hashCanonical(JSON.stringify(decimalStrings(content(start.planContent)))); } catch { return { ok: false, reason: 'invalid_plan_content' }; }
    if (!text(s.planHash) || actualHash !== text(s.planHash)) return { ok: false, reason: 'plan_content_mismatch' };
    if (!Number.isFinite(number(s.baselineEstimatedMinutes)) || !Number.isFinite(number(s.estimatedMinutes))) return { ok: false, reason: 'unverified_estimate' };
    return { ok: true };
  }

  /** Op_ID of the learning_review follow-up of a decided proposal: proposalIds reach 128 chars, Op_IDs (plus the OP_ prefix jobs add) must stay <= 64 and pass idOk. Deterministic. @param {string} proposalId @param {number|string} rev @returns {string} */
  function learningReviewOpId(proposalId, rev) { return 'learning-' + hash().sha256Hex(String(proposalId)).slice(0, 12) + '-' + String(rev); }
  /** OpsDedup ref of a learning_review job result: 'LEARNING_REVIEW_' + Job_ID, hashed when that would exceed 64 chars (Job_IDs of earlier calls keep their old ref). @param {string} jobId @returns {string} */
  function learningReviewRef(jobId) { var full = 'LEARNING_REVIEW_' + String(jobId); return full.length <= 64 ? full : 'LEARNING_REVIEW_' + hash().sha256Hex(String(jobId)).slice(0, 32); }
  return { learningReviewOpId: learningReviewOpId, learningReviewRef: learningReviewRef, modeOf: modeOf, cleanRow: cleanRow, revisionOfRows: revisionOfRows, manifestOf: manifestOf, revisionOfManifest: revisionOfManifest, currentBaselineRevision: currentBaselineRevision,
    revisions: revisions, contextOf: contextOf, cleanContext: cleanContext, snapshotOf: snapshotOf, eligibleSession: eligibleSession, latestSets: latestSets,
    duration: duration, substitutions: substitutions, rpe: rpe, compatibility: compatibility, dedup: dedup, outcomes: outcomes, review: review,
    planSnapshot: planSnapshot, snapshotId: snapshotId, verifySnapshot: verifySnapshot, unverifiedReason: unverifiedReason, sourceManifest: sourceManifest, decimalStrings: decimalStrings, canonicalJson: canonicalJson };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LearningCore;
