// @ts-check
'use strict';

var LearningCore = (function () {
  var DAY_MS = 86400000;
  /** @typedef {{mode?:any,nowIso?:any,jobId?:any,params?:Record<string,any>,tables:Record<string,any[]>,revisions?:any,availableExerciseIds?:any,skipOutcomes?:boolean}} LearningInput */
  var ID_COLUMNS = /** @type {Record<string,string>} */ ({ Sessions: 'Session_ID', Sets: 'Set_ID', Readiness: 'Readiness_ID', Proposals: 'Proposal_ID', EvidenceLog: 'Evidence_ID', PlanSessions: 'Plan_Item_ID', Preferences: 'Rule_ID', RuleParams: 'Param_ID', Principles: 'Principle_ID', SafetyEvents: 'Event_ID' });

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
  /** Versioned plan fingerprint; stored values without this prefix are legacy (computed over mutable plan rows) and get re-baselined by LearningEvalCore.planRevisionMatches. */
  var PLAN_REVISION_PREFIX = 'pr2:';
  /** @param {Record<string,any[]>} tables @returns {any} */
  function revisions(tables) {
    /** @type {any[]} */ var evidenceRows = [];
    (tables.EvidenceLog || []).forEach(function (/** @type {any} */ row) { if (['adopted', 'proposed'].indexOf(text(row.Status)) >= 0) evidenceRows.push({ tab: 'EvidenceLog', row: cleanRow(row) }); });
    (tables.Proposals || []).forEach(function (/** @type {any} */ row) {
      var payload = json(row.Payload_Json, {});
      var learning = payload && payload.suggested_change && ['learning_experiment'].indexOf(text(payload.suggested_change.kind || payload.suggested_change.type)) >= 0;
      if (!learning && ['accepted', 'accepted_needs_release'].indexOf(text(row.Status)) >= 0 && ['review_finding', 'principle_param', 'principle_logic', 'preference', 'horizon'].indexOf(text(row.Kind)) >= 0) evidenceRows.push({ tab: 'Proposals', row: cleanRow(row) });
    });
    // B6: the plan fingerprint covers STABLE plan rules only (catalogue, preferences, params, principles, gym equipment). Mutable week plans
    // (WeekPlan, OutlookDays, legacy PlanSessions) are deliberately excluded: saving a week must never invalidate an approved experiment.
    /** @type {any[]} */ var planRows = [];
    ['Preferences', 'RuleParams', 'Principles', 'Exercises', 'ExerciseMuscle', 'GymEquipment'].forEach(function (tab) {
      (tables[tab] || []).forEach(function (/** @type {any} */ row) { planRows.push({ tab: tab, row: cleanRow(row) }); });
    });
    return { evidenceRevision: revisionOfRows(evidenceRows), planRevision: PLAN_REVISION_PREFIX + revisionOfRows(planRows) };
  }
  /** Sessions of one duration scope CL-03 needs (audit 2026-12: one place, used by duration() and the Settings counter). */
  var CL03_MIN_SESSIONS = 24;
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
  /** Audit 2026-12 gap #4: coarser fallback scope (Session_Type|Gym, any plan structure/budget). Used only when no exact scope reaches the threshold. @param {any} session @returns {string} */
  function coarseDurationScope(session) { return [session.Session_Type, session.Gym_ID, '*'].join('|'); }
  /** Does an experiment's Scope_Key cover this session (exact scope or the coarse fallback scope)? @param {any} scopeKey @param {any} session @returns {boolean} */
  function durationScopeMatches(scopeKey, session) { var key = text(scopeKey); return key === 'duration|' + durationScope(session) || key === 'duration|' + coarseDurationScope(session); }
  /** Why a session does not count for CL-03 ('' = counts). Mirrors eligibleSession(session, false) exactly (a test pins the equivalence). @param {any} session @returns {string} */
  function sessionBlocker(session) {
    var snapshot = snapshotOf(session), context = contextOf(session);
    if (text(session.Status) !== 'finished') return 'not_finished';
    if (snapshot.verified !== true) return 'unverified';
    if (!cleanContext(context)) return context.provided ? 'unclean_context' : 'no_context';
    return eligibleSession(session, false) ? '' : 'incomplete_data';
  }
  /**
   * Audit 2026-12 gap #3: progress toward the CL-03 threshold for the Settings card. Counts finished sessions, how many are eligible, the size of
   * the largest duration scope (what duration() actually needs 24 of) and why the others do not count. @param {any[]} sessions @param {number=} required @returns {any}
   */
  function progress(sessions, required) {
    var need = required || CL03_MIN_SESSIONS, finished = 0, eligible = 0, groups = new Map(), coarseGroups = new Map(), reasons = /** @type {Record<string,number>} */ ({});
    (sessions || []).forEach(function (/** @type {any} */ session) {
      if (text(session.Status) === 'finished') finished++;
      var why = sessionBlocker(session);
      if (why) { if (why !== 'not_finished') reasons[why] = (reasons[why] || 0) + 1; return; }
      eligible++;
      var key = durationScope(session); groups.set(key, (groups.get(key) || 0) + 1);
      var coarseKey = coarseDurationScope(session) + '|' + text(snapshotOf(session).planStructure); coarseGroups.set(coarseKey, (coarseGroups.get(coarseKey) || 0) + 1);
    });
    var largest = 0; groups.forEach(function (count) { if (count > largest) largest = count; }); coarseGroups.forEach(function (count) { if (count > largest) largest = count; });
    return { required: need, finished: finished, eligible: eligible, largestScope: largest, scopes: groups.size, reasons: reasons };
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
    if (!best || best.rows.length < CL03_MIN_SESSIONS) {
      var coarse = new Map();
      sessions.forEach(function (/** @type {any} */ session) { var key = coarseDurationScope(session); if (!coarse.has(key)) coarse.set(key, []); coarse.get(key).push(session); });
      coarse.forEach(function (/** @type {any[]} */ pooled, key) { var lastStructure = text(snapshotOf(pooled[pooled.length - 1]).planStructure), rows = pooled.filter(function (/** @type {any} */ row) { return text(snapshotOf(row).planStructure) === lastStructure; }); if (rows.length >= CL03_MIN_SESSIONS && (!best || best.rows.length < CL03_MIN_SESSIONS || rows.length > best.rows.length || (rows.length === best.rows.length && key < best.key))) best = { key: key, rows: rows }; });
    }
    if (!best || best.rows.length < CL03_MIN_SESSIONS) return { artifact: { ruleId: 'CL-03', status: 'insufficient', eligibleSessions: sessions.length, required: CL03_MIN_SESSIONS }, candidate: null };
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
  /**
   * Audit 2026-12 gap #5 (CL-08, D215): an exercise skipped in >=3 of its last 5 exposures (>=2 weeks) yields a soft Preferences proposal
   * (Scope exercise, Rule_Type exclude, Rule_Json {skip_pattern:true}); plan_core.planDay drops such exercises from the template.
   * Plain `preference` finding (user-gated accept via applyPreference), no learning experiment. @param {LearningInput} input @returns {{artifacts:any[],proposals:any[]}}
   */
  function skipPatterns(input) {
    var tables = input.tables || {};
    var bySession = new Map();
    (tables.Sessions || []).forEach(function (/** @type {any} */ row) { if (text(row.Status) === 'finished') bySession.set(text(row.Session_ID), row); });
    var superseded = new Set(), perExercise = new Map();
    (tables.Sets || []).forEach(function (/** @type {any} */ row) { if (text(row.Supersedes_ID)) superseded.add(text(row.Supersedes_ID)); });
    (tables.Sets || []).forEach(function (/** @type {any} */ row) {
      var session = bySession.get(text(row.Session_ID)), id = text(row.Exercise_ID), status = text(row.Status);
      if (!session || !id || text(row.Role) === 'warmup' || (text(row.Supersedes_ID) && status === 'skipped') || superseded.has(text(row.Set_ID)) || text(row.Substitution_Of)) return;
      if (status !== 'done' && status !== 'skipped') return;
      if (!perExercise.has(id)) perExercise.set(id, new Map());
      var exposures = perExercise.get(id), entry = exposures.get(text(row.Session_ID)) || { session: session, done: 0, skipped: 0 };
      if (status === 'done') entry.done++; else entry.skipped++;
      exposures.set(text(row.Session_ID), entry);
    });
    var blocked = new Set((tables.Preferences || []).filter(function (/** @type {any} */ row) { return bool(row.Active) && text(row.Scope_Type) === 'exercise' && text(row.Rule_Type) === 'exclude'; }).map(function (/** @type {any} */ row) { return text(row.Scope_Value); }));
    var existing = new Map((tables.Proposals || []).map(function (/** @type {any} */ row) { return [text(row.Proposal_ID), row]; }));
    var now = text(input.nowIso), mode = modeOf(input.mode);
    /** @type {any[]} */ var artifacts = [];
    /** @type {any[]} */ var proposals = [];
    Array.from(perExercise.keys()).sort().forEach(function (id) {
      var recent = Array.from(perExercise.get(id).values()).sort(function (/** @type {any} */ a, /** @type {any} */ b) { return text(a.session.Date).localeCompare(text(b.session.Date)) || text(a.session.Session_ID).localeCompare(text(b.session.Session_ID)); }).slice(-5);
      var skipped = recent.filter(function (/** @type {any} */ e) { return e.skipped > 0 && e.done === 0; });
      var weeks = new Set(skipped.map(function (/** @type {any} */ e) { return text(e.session.Week_Start).slice(0, 10); }));
      var artifact = { ruleId: 'CL-08', scopeKey: 'skip|' + id, skipped: skipped.length, weeks: weeks.size, recentExposures: recent.length };
      if (recent.length < 5 || skipped.length < 3 || weeks.size < 2) { if (skipped.length) artifacts.push(Object.assign(artifact, { status: 'insufficient' })); return; }
      if (blocked.has(id)) { artifacts.push(Object.assign(artifact, { status: 'already_excluded' })); return; }
      var sessionIds = skipped.map(function (/** @type {any} */ e) { return text(e.session.Session_ID); }).sort();
      var proposalId = 'PR_SK_' + hash().hashCanonical(JSON.stringify({ rule: 'CL-08', exercise: id })).slice(0, 40);
      var prior = existing.get(proposalId), priorStatus = prior ? text(prior.Status) : '';
      if (prior && (priorStatus === 'pending' || priorStatus === 'accepted' || priorStatus === 'declined' || (priorStatus === 'deferred' && Date.parse(now) - Date.parse(text(prior.Decided_At)) < 7 * DAY_MS))) { artifacts.push(Object.assign(artifact, { status: 'suppressed' })); return; }
      var detailDe = 'Übung ' + id + ' wurde in ' + skipped.length + ' der letzten ' + recent.length + ' Einheiten übersprungen. Als weiche Regel aus künftigen Plänen ausblenden? (Rückgängig über Präferenzen.)';
      var rule = { Priority: 'soft', Scope_Type: 'exercise', Scope_Value: id, Rule_Type: 'exclude', Rule_Json: { skip_pattern: true }, Text_DE: ('Übung ' + id + ' häufig übersprungen: ausblenden').slice(0, 300) };
      var payload = { learning: true, mode: mode, finding: { type: 'learning', severity: 'info', text_de: detailDe, detail: detailDe }, suggested_change: { kind: 'preference', type: 'preference', detail: detailDe, rule: rule }, evidence: { ruleId: 'CL-08', exerciseId: id, skippedSessionIds: sessionIds, recentExposures: recent.length } };
      artifacts.push(Object.assign(artifact, { status: 'candidate', proposalId: proposalId }));
      proposals.push({ Proposal_ID: proposalId, Kind: 'review_finding', Status: 'pending', Payload_Json: JSON.stringify(payload), Validation_Json: JSON.stringify({ passed: true, deterministic: true, ruleId: 'CL-08' }),
        Summary_DE: detailDe, Job_ID: text(input.jobId), Llm_Usage_ID: '', Created_At: now, Decided_At: '', Applied_Change_ID: '', Rev: 1 });
    });
    return { artifacts: artifacts, proposals: proposals };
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
      var change = json(row.Change_Json, {}), activated = Date.parse(text(row.Activated_At));
      var matched = sessions.filter(function (/** @type {any} */ session) {
        var snapshot = snapshotOf(session), ended = Date.parse(text(session.Ended_At || session.Date));
        return isFinite(ended) && ended >= activated && ended <= now && !safety.has(text(session.Session_ID)) && (snapshot.experimentIds || []).indexOf(text(row.Experiment_ID)) >= 0 && eligibleSession(session, change.type !== 'duration_calibration') && (change.type !== 'duration_calibration' || durationScopeMatches(row.Scope_Key, session));
      });
      if (change.type === 'volume_adjust') { out.push(successor(row, 'inconclusive', text(input.nowIso), { experimentId: text(row.Experiment_ID), reason: 'rule_retired_d206' })); return; } // CL-04 removed (D206): close old experiments instead of leaving them active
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
  /**
   * CL-07 (audit gap #8): deterministic e1RM plateau. Per anchor exercise and gym the weekly best e1RM (live, non-warmup, done sets); when the last
   * `plateau.weeks` consecutive weeks all stay within `plateau.tol_pct` of the best earlier week, a pending review_finding note (Variation/Deload) is proposed.
   * No LLM, independent of the weekly review job. The note applies nothing on accept (calibration_note).
   * @param {LearningInput} input tables Sets/Sessions/Exercises, params, nowIso @returns {any[]} proposal rows (deterministic Proposal_ID; one per exercise@gym)
   */
  function plateau(input) {
    var tables = input.tables || {}, params = /** @type {Record<string, number>} */ (input.params || {});
    var need = Math.max(2, Math.round(Number(params['plateau.weeks']) || 3)), tol = Number(params['plateau.tol_pct']);
    if (!isFinite(tol) || tol < 0) tol = 1;
    var maxRir = Number(params['e1rm.max_reps_rir']); if (!isFinite(maxRir)) maxRir = 6;
    var g = /** @type {any} */ (globalThis);
    var e1 = g.Rules && typeof g.Rules.e1rm === 'function' ? g.Rules.e1rm : require('../rules/e1rm.js').e1rm;
    var anchors = new Set((tables.Exercises || []).filter(function (/** @type {any} */ r) { return bool(r.Is_Anchor); }).map(function (/** @type {any} */ r) { return text(r.Exercise_ID); }));
    var sessionOf = new Map(); (tables.Sessions || []).forEach(function (/** @type {any} */ r) { if (text(r.Status) === 'finished') sessionOf.set(text(r.Session_ID), r); });
    /** @type {Record<string, Record<string, number>>} */ var best = {};
    latestSets(tables.Sets || []).forEach(function (/** @type {any} */ row) {
      var ex = text(row.Exercise_ID), ses = sessionOf.get(text(row.Session_ID)); // finished sessions only
      var wk = text(row.Week_Start).slice(0, 10) || (ses ? text(ses.Week_Start).slice(0, 10) : '');
      if (!ses || !anchors.has(ex) || !wk || text(row.Weight_Kg) === '' || text(row.Reps) === '') return;
      var rir = text(row.RIR).trim() === '' ? null : number(row.RIR);
      var e = e1({ weight: number(row.Weight_Kg), reps: number(row.Reps), rir: rir }, Object.assign({ 'e1rm.max_reps_rir': maxRir }, params));
      if (e == null || !isFinite(e)) return;
      var key = ex + '\u0001' + text(ses.Gym_ID);
      var m = best[key] = best[key] || {}; m[wk] = Math.max(m[wk] || 0, e);
    });
    /** @type {any[]} */ var out = [];
    Object.keys(best).sort().forEach(function (key) {
      var weeks = Object.keys(best[key]).sort();
      if (weeks.length < need + 1) return;
      var recent = weeks.slice(-need), earlier = weeks.slice(0, -need);
      for (var i = 1; i < recent.length; i++) if (Date.parse(recent[i]) - Date.parse(recent[i - 1]) !== 7 * DAY_MS) return; // consecutive weeks only
      if (Date.parse(recent[0]) - Date.parse(earlier[earlier.length - 1]) !== 7 * DAY_MS) return; // no gap to the baseline week
      var base = Math.max.apply(null, earlier.map(function (w) { return best[key][w]; }));
      var peak = Math.max.apply(null, recent.map(function (w) { return best[key][w]; }));
      if (peak > base * (1 + tol / 100)) return;
      var parts = key.split('\u0001'), now = text(input.nowIso);
      var baseWeek = earlier.filter(function (w) { return best[key][w] === base; })[0]; // stable while the plateau lasts: a decided note is not re-proposed weekly
      var id = 'PR_PL_' + hash().sha256Hex(key + '|' + baseWeek).slice(0, 40);
      var detail = 'e1RM-Plateau: ' + parts[0] + (parts[1] ? ' (' + parts[1] + ')' : '') + ' seit ' + need + ' Wochen ohne Steigerung (bester früherer Wert ' + Math.round(base * 10) / 10 + ' kg, zuletzt ' + Math.round(peak * 10) / 10 + ' kg). Variation oder Deload erwägen.';
      out.push({ Proposal_ID: id, Kind: 'review_finding', Status: 'pending', Summary_DE: detail, Job_ID: text(input.jobId), Llm_Usage_ID: '', Created_At: now, Decided_At: '', Applied_Change_ID: '', Rev: 1,
        Payload_Json: JSON.stringify({ learning: true, finding: { type: 'plateau', severity: 'info', text_de: detail, detail: detail }, suggested_change: { kind: 'calibration_note', type: 'calibration_note', detail: detail },
          evidence: { ruleId: 'CL-07', exerciseId: parts[0], gymId: parts[1] || '', weeks: recent, baselineE1rm: Math.round(base * 10) / 10, recentBestE1rm: Math.round(peak * 10) / 10 } }),
        Validation_Json: JSON.stringify({ passed: true, deterministic: true, ruleId: 'CL-07' }) });
    });
    return out;
  }
  /** @param {LearningInput} input @returns {any} */
  function review(input) {
    var mode = modeOf(input.mode);
    if (mode === 'off') return { mode: mode, proposals: [], artifacts: [], questions: [], outcomeSuccessors: [], collisions: [] };
    input.tables = input.tables || {}; input.revisions = input.revisions || revisions(input.tables);
    var durationResult = duration(input), substitutionResult = substitutions(input), skipResult = skipPatterns(input);
    var candidates = [durationResult.candidate].concat(substitutionResult.candidates).filter(Boolean);
    candidates = evaluation().prioritizeCandidates(candidates);
    var deduped = dedup(candidates, input.tables.Proposals || [], text(input.nowIso));
    var known = new Set((input.tables.Proposals || []).map(function (/** @type {any} */ row) { return text(row.Proposal_ID); }));
    /** @type {any[]} */ var plateaus; try { plateaus = plateau(input); } catch { plateaus = []; } // never let the plateau rule take the whole review down
    plateaus = plateaus.filter(function (/** @type {any} */ row) { return !known.has(text(row.Proposal_ID)); }); // CL-07: any earlier status (declined/accepted/pending) suppresses a repeat
    var research = (input.tables.Proposals || []).filter(function (/** @type {any} */ row) { return text(row.Kind) === 'principle_logic' && text(row.Status) === 'accepted_needs_release'; }).map(function (/** @type {any} */ row) { return { ruleId: 'CL-06', status: 'accepted_needs_release', proposalId: text(row.Proposal_ID), message: 'Externe Evidenz bleibt freigabepflichtig; kein selbstmodifizierender Code.' }; });
    return { mode: mode, proposals: deduped.candidates.map(function (made) { return made.proposal; }).concat(plateaus).slice(0, 1).concat(skipResult.proposals.slice(0, 1)), artifacts: [durationResult.artifact].concat(substitutionResult.artifacts, skipResult.artifacts, research),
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
    revisions: revisions, contextOf: contextOf, cleanContext: cleanContext, snapshotOf: snapshotOf, eligibleSession: eligibleSession, sessionBlocker: sessionBlocker, progress: progress, coarseDurationScope: coarseDurationScope, durationScopeMatches: durationScopeMatches, CL03_MIN_SESSIONS: CL03_MIN_SESSIONS, latestSets: latestSets,
    duration: duration, skipPatterns: skipPatterns, plateau: plateau, substitutions: substitutions, compatibility: compatibility, dedup: dedup, outcomes: outcomes, review: review,
    planSnapshot: planSnapshot, snapshotId: snapshotId, verifySnapshot: verifySnapshot, unverifiedReason: unverifiedReason, sourceManifest: sourceManifest, decimalStrings: decimalStrings, canonicalJson: canonicalJson };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LearningCore;
