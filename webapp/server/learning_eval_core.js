// @ts-check
'use strict';

var LearningEvalCore = (function () {
  var SPEC_VERSION = 'clboot.v1';
  var REPLICATES = 10000;
  var BLOCK_WEEKS = 2;
  var DAY_MS = 86400000;
  var PRIORITY = /** @type {Record<string,number>} */ ({ safety: 0, user: 1, load: 2, duration: 3, availability: 4, rpe: 5, preference: 6 });
  var RULE_CHANGE_TYPES = /** @type {Record<string,string>} */ ({ 'CL-02': 'substitution_preference', 'CL-03': 'duration_calibration' });

  /** @returns {any} */
  function hashes() {
    var g = /** @type {any} */ (globalThis);
    return g.LearningHashCore || require('./learning_hash_core.js');
  }

  /** @param {number[]} values @returns {number} */
  function mean(values) { return values.reduce(function (sum, value) { return sum + value; }, 0) / values.length; }

  /** @param {number[]} values @returns {number} */
  function median(values) {
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    var middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  }

  /** @param {number[]} values @param {number} percentile @returns {number} */
  function nearestRank(values, percentile) {
    if (!values.length) throw new Error('clboot.v1: empty percentile input');
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    return sorted[Math.ceil(percentile * sorted.length) - 1];
  }

  /** @param {number} value @returns {number} */
  function quantize(value) { return Number.isFinite(value) ? Number(value.toFixed(12)) : value; }

  /** @param {any} metrics @returns {any} */
  function quantizeMetrics(metrics) {
    /** @type {Record<string,any>} */
    var out = {};
    Object.keys(metrics).forEach(function (key) { out[key] = quantize(metrics[key]); });
    return out;
  }

  /** @param {any[]} sessions @param {'baseline'|'candidate'} kind @returns {any[]} */
  function errors(sessions, kind) {
    return sessions.map(function (/** @type {any} */ session) {
      var predicted = kind === 'baseline' ? Number(session.baselinePredictedMinutes) : Number(session.candidatePredictedMinutes);
      var residual = Number(session.actualMinutes) - predicted;
      return { residual: residual, absolute: Math.abs(residual) };
    });
  }

  /** @param {any[]} sessions @returns {any} */
  function pointMetrics(sessions) {
    var baseline = errors(sessions, 'baseline'), candidate = errors(sessions, 'candidate');
    var baselineAbs = baseline.map(function (error) { return error.absolute; });
    var candidateAbs = candidate.map(function (error) { return error.absolute; });
    var maeBaseline = mean(baselineAbs), maeCandidate = mean(candidateAbs);
    var biasBaseline = median(baseline.map(function (error) { return error.residual; }));
    var biasCandidate = median(candidate.map(function (error) { return error.residual; }));
    var p90Baseline = nearestRank(baselineAbs, 0.9), p90Candidate = nearestRank(candidateAbs, 0.9);
    var improvement = maeBaseline - maeCandidate;
    return quantizeMetrics({
      mae_baseline: maeBaseline,
      mae_candidate: maeCandidate,
      mae_improvement: improvement,
      mae_improvement_pct: maeBaseline > 0 ? improvement / maeBaseline : NaN,
      bias_baseline: biasBaseline,
      bias_candidate: biasCandidate,
      absolute_bias_improvement: Math.abs(biasBaseline) - Math.abs(biasCandidate),
      p90_baseline: p90Baseline,
      p90_candidate: p90Candidate,
      p90_worsening: p90Candidate - p90Baseline
    });
  }

  /** @param {string} iso @returns {boolean} */
  function isFriday(iso) {
    var text = String(iso), ms = Date.parse(text + 'T00:00:00Z');
    return /^\d{4}-\d{2}-\d{2}$/.test(text) && isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === text && new Date(ms).getUTCDay() === 5;
  }

  /** @param {any} input @returns {{weeks:any[],reasons:string[]}} */
  function eligibleWeeks(input) {
    var reasons = [];
    var sessions = Array.isArray(input.sessions) ? input.sessions : [];
    if (Number(input.trainingSessionCount) < 12) reasons.push('insufficient_training_sessions');
    if (sessions.length < 12) reasons.push('insufficient_holdout_sessions');
    var ids = new Set(), structure = '';
    sessions.forEach(function (/** @type {any} */ session) {
      if (ids.has(String(session.sessionId))) reasons.push('duplicate_session');
      ids.add(String(session.sessionId));
      if (session.eligible !== true) reasons.push('ineligible_session');
      if (!isFriday(String(session.weekStart))) reasons.push('invalid_week');
      if (![session.actualMinutes, session.baselinePredictedMinutes, session.candidatePredictedMinutes].every(function (value) { return Number.isFinite(Number(value)) && Number(value) >= 0; })) reasons.push('invalid_minutes');
      var currentStructure = String(session.planStructure || '');
      if (!structure) structure = currentStructure;
      else if (structure !== currentStructure) reasons.push('changing_plan_structure');
      if (!currentStructure) reasons.push('missing_plan_structure');
    });
    var byWeek = new Map();
    sessions.forEach(function (/** @type {any} */ session) {
      var key = String(session.weekStart);
      if (!byWeek.has(key)) byWeek.set(key, []);
      byWeek.get(key).push(session);
    });
    var weeks = Array.from(byWeek.entries()).sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; }).map(function (entry) {
      return { weekStart: entry[0], sessions: entry[1] };
    });
    if (weeks.length < 6) reasons.push('insufficient_holdout_weeks');
    return { weeks: weeks, reasons: Array.from(new Set(reasons)) };
  }

  /** @param {any} input @param {any[]} weeks @param {number} replicate @param {number} draw @param {number} attempt @returns {number} */
  function blockStart(input, weeks, replicate, draw, attempt) {
    var count = weeks.length;
    var limit = Math.floor(4294967296 / count) * count;
    for (var current = attempt; current < attempt + 10000; current++) {
      var text = [SPEC_VERSION, String(input.evidenceRevision || ''), String(input.baselineRevision || ''), String(replicate), String(draw), String(current)].join('\n');
      var digest = hashes().sha256Hex(text);
      var value = parseInt(digest.slice(0, 8), 16);
      if (value >= limit) continue;
      return 1 + (value % count);
    }
    throw new Error('clboot.v1: rejection sampling did not converge');
  }

  /** @param {any} input @param {any[]} weeks @returns {{improvements:number[],worsenings:number[]}} */
  function bootstrap(input, weeks) {
    var improvements = [], worsenings = [];
    var draws = Math.ceil(weeks.length / BLOCK_WEEKS);
    for (var replicate = 0; replicate < REPLICATES; replicate++) {
      var selected = [];
      for (var draw = 0; draw < draws; draw++) {
        var start = blockStart(input, weeks, replicate, draw, 0) - 1;
        for (var offset = 0; offset < BLOCK_WEEKS; offset++) selected.push((start + offset) % weeks.length);
      }
      selected = selected.slice(0, weeks.length);
      /** @type {any[]} */
      var sessions = [];
      selected.forEach(function (index) { sessions = sessions.concat(weeks[index].sessions); });
      var metrics = pointMetrics(sessions);
      improvements.push(metrics.mae_improvement);
      worsenings.push(metrics.p90_worsening);
    }
    return { improvements: improvements, worsenings: worsenings };
  }

  /** @param {number[]} values @returns {boolean} */
  function identical(values) { return values.every(function (value) { return value === values[0]; }); }

  /**
   * @param {any} input
   * @returns {any}
   */
  function evaluateDuration(input) {
    var eligibility = eligibleWeeks(input), weeks = eligibility.weeks;
    /** @type {any} */
    var artifact = {
      spec_version: SPEC_VERSION,
      evidence_revision: String(input.evidenceRevision || ''),
      baseline_revision: String(input.baselineRevision || ''),
      session_ids: (input.sessions || []).map(function (/** @type {any} */ session) { return String(session.sessionId); }),
      week_starts: weeks.map(function (week) { return week.weekStart; }),
      week_count: weeks.length,
      block_length_weeks: BLOCK_WEEKS,
      draws_per_replicate: Math.ceil(weeks.length / BLOCK_WEEKS),
      replicates: REPLICATES,
      point_metrics: {},
      intervals: {},
      activation: false,
      rejection_reasons: eligibility.reasons.slice()
    };
    if (eligibility.reasons.length) {
      artifact.artifact_digest = hashes().hashCanonical(JSON.stringify(artifact));
      return artifact;
    }
    var sessions = weeks.reduce(function (all, week) { return all.concat(week.sessions); }, []);
    var point = pointMetrics(sessions);
    artifact.point_metrics = point;
    if (!Number.isFinite(point.mae_baseline) || point.mae_baseline <= 0 || !Number.isFinite(point.mae_improvement_pct)) {
      artifact.rejection_reasons.push('degenerate_baseline');
      artifact.artifact_digest = hashes().hashCanonical(JSON.stringify(artifact));
      return artifact;
    }
    var sampled = bootstrap(input, weeks);
    var intervals = quantizeMetrics({
      mae_improvement_q10: nearestRank(sampled.improvements, 0.1),
      mae_improvement_q90: nearestRank(sampled.improvements, 0.9),
      p90_worsening_q10: nearestRank(sampled.worsenings, 0.1),
      p90_worsening_q90: nearestRank(sampled.worsenings, 0.9)
    });
    artifact.intervals = intervals;
    if (intervals.mae_improvement_q10 === intervals.mae_improvement_q90 || intervals.p90_worsening_q10 === intervals.p90_worsening_q90 || identical(sampled.improvements) || identical(sampled.worsenings)) {
      artifact.rejection_reasons.push('degenerate_interval');
    }
    var conditions = [
      point.mae_improvement >= 2,
      point.mae_improvement_pct >= 0.10,
      point.absolute_bias_improvement > 0,
      intervals.mae_improvement_q10 > 0,
      point.p90_worsening <= 1,
      intervals.p90_worsening_q90 <= 1,
      artifact.rejection_reasons.length === 0
    ];
    artifact.activation = conditions.every(Boolean);
    if (!artifact.activation && !artifact.rejection_reasons.length) artifact.rejection_reasons.push('activation_gate_failed');
    artifact.artifact_digest = hashes().hashCanonical(JSON.stringify(artifact));
    return artifact;
  }

  /** @param {any[]} rows @returns {any[]} */
  function latestExperiments(rows) {
    var latest = new Map();
    (rows || []).forEach(function (row) {
      var id = String(row.Experiment_ID || '');
      if (!id) return;
      var rev = Number(row.Rev) || 0;
      if (!latest.has(id) || rev > Number(latest.get(id).Rev || 0)) latest.set(id, row);
    });
    return Array.from(latest.values());
  }

  /** @param {any} row @returns {any} */
  function changeOf(row) {
    if (row.__change) return row.__change;
    try { return JSON.parse(String(row.Change_Json || '{}')); } catch { return {}; }
  }

  /** @param {any} ruleId @param {any} change @returns {boolean} */
  function validRuleChange(ruleId, change) { return !!change && RULE_CHANGE_TYPES[String(ruleId || '')] === String(change.type || ''); }

  /** @param {any} row @param {any} change @returns {boolean} */
  function durationArtifactValid(row, change) {
    if (String(change.type || '') !== 'duration_calibration') return true;
    var outcome, artifact;
    try { outcome = JSON.parse(String(row.Outcome_Json || '{}')); artifact = outcome.duration_evaluation; } catch { return false; }
    if (!artifact || artifact.spec_version !== SPEC_VERSION || artifact.activation !== true || !Array.isArray(artifact.rejection_reasons) || artifact.rejection_reasons.length || !artifact.artifact_digest) return false;
    if (String(artifact.evidence_revision || '') !== String(row.Evidence_Revision || '') || String(artifact.baseline_revision || '') !== String(row.Baseline_Revision || '')) return false;
    try {
      var unsigned = Object.assign({}, artifact);
      delete unsigned.artifact_digest;
      return hashes().hashCanonical(JSON.stringify(unsigned)) === String(artifact.artifact_digest);
    } catch { return false; }
  }

  /** @param {any} row @returns {string} */
  function directionOf(row) {
    var change = changeOf(row);
    if (change.direction) return String(change.direction);
    if (change.type === 'duration_calibration' && Number.isFinite(Number(change.minutes))) return Number(change.minutes) >= 0 ? 'up' : 'down';
    if (change.type === 'substitution_preference') return 'preference';
    return '';
  }

  /**
   * B6/F10 contract: a stored plan fingerprint matches only when equal to the current one. A LEGACY fingerprint (bare lowercase-hex hash, no 'pr2:' prefix;
   * computed over mutable week plans, so it cannot be compared) is not a permanent free pass: rebaselineSuccessors() replaces it ONCE with the current value.
   * @param {any} stored @param {any} current @returns {boolean}
   */
  function planRevisionMatches(stored, current) {
    return String(stored == null ? '' : stored) === String(current);
  }

  /** @param {any} value @returns {boolean} */
  function isLegacyPlanRevision(value) { return /^[0-9a-f]+$/.test(String(value == null ? '' : value)); }

  /**
   * F10: successor rows (Rev+1, same status) that re-baseline experiments still carrying a legacy bare-hex planRevision to the current 'pr2:' value on first sight.
   * Idempotent: once the successor exists, the latest row is no longer legacy.
   * @param {any[]} rows @param {{planRevision:string}} context @returns {any[]}
   */
  function rebaselineSuccessors(rows, context) {
    /** @type {any[]} */
    var out = [];
    latestExperiments(rows).forEach(function (row) {
      if (['active', 'evaluating', 'kept'].indexOf(String(row.Status || '')) < 0) return;
      if (!isLegacyPlanRevision(row.Plan_Revision)) return;
      var change = changeOf(row), next = Object.assign({}, row, { Plan_Revision: context.planRevision, Rev: (Number(row.Rev) || 0) + 1 });
      if (change && isLegacyPlanRevision(change.planRevision)) { change = Object.assign({}, change, { planRevision: context.planRevision }); next.Change_Json = JSON.stringify(change); }
      delete next.__change;
      out.push(next);
    });
    return out;
  }

  /**
   * @param {any[]} rows
   * @param {{nowIso:string,evidenceRevision:string,baselineRevision:string,planRevision:string,globalActive?:boolean}} context
   * @returns {{overrides:any[],rejected:any[]}}
   */
  function gateExperiments(rows, context) {
    var now = Date.parse(context.nowIso);
    /** @type {any[]} */
    var candidates = [];
    /** @type {any[]} */
    var rejected = [];
    latestExperiments(rows).forEach(function (row) {
      var status = String(row.Status || '');
      if (['active', 'evaluating', 'kept'].indexOf(status) < 0) return;
      var id = String(row.Experiment_ID), change = changeOf(row);
      var until = Date.parse(String(row.Evaluate_Until));
      var after = Date.parse(String(row.Evaluate_After));
      var reason = '';
      if (!isFinite(until) || now >= until) reason = 'expired';
      else if (isFinite(after) && now < after) reason = 'not_yet';
      else if (String(row.Evidence_Revision) !== String(context.evidenceRevision) || String(row.Baseline_Revision) !== String(row.__currentBaselineRevision || context.baselineRevision) || !planRevisionMatches(row.Plan_Revision, context.planRevision)) reason = 'stale_revision';
      else if (!validRuleChange(row.Rule_ID, change)) reason = 'rule_change_mismatch';
      else if (!durationArtifactValid(row, change)) reason = 'duration_activation';
      if (reason) { rejected.push({ id: id, reason: reason }); return; }
      candidates.push({ row: row, change: change });
    });
    candidates.sort(function (a, b) {
      var left = String(a.row.Activated_At), right = String(b.row.Activated_At);
      return left < right ? -1 : left > right ? 1 : String(a.row.Experiment_ID).localeCompare(String(b.row.Experiment_ID));
    });
    var overrides = context.globalActive === false ? [] : candidates.slice(0, 1);
    if (context.globalActive === false) candidates.forEach(function (candidate) { rejected.push({ id: String(candidate.row.Experiment_ID), reason: 'safety_stop' }); });
    else candidates.slice(1).forEach(function (candidate) { rejected.push({ id: String(candidate.row.Experiment_ID), reason: 'scheduler_conflict' }); });
    return { overrides: overrides, rejected: rejected };
  }

  /** @param {any[]} rows @param {any} context @returns {any[]} */
  function invalidationSuccessors(rows, context) {
    var now = Date.parse(context.nowIso);
    /** @type {any[]} */
    var out = [];
    latestExperiments(rows).forEach(function (row) {
      if (['active', 'evaluating', 'kept'].indexOf(String(row.Status || '')) < 0) return;
      var until = Date.parse(String(row.Evaluate_Until));
      var expired = !isFinite(until) || now >= until;
      var stale = String(row.Evidence_Revision) !== String(context.evidenceRevision) || String(row.Baseline_Revision) !== String(row.__currentBaselineRevision || context.baselineRevision) || !planRevisionMatches(row.Plan_Revision, context.planRevision);
      if (!expired && !stale) return;
      var reason = expired ? 'expired' : 'stale_revision';
      out.push(Object.assign({}, row, {
        Status: expired ? 'expired' : 'invalidated',
        Rev: (Number(row.Rev) || 0) + 1,
        Invalidated_At: context.nowIso,
        Invalidation_Reason: reason,
        Outcome_Json: JSON.stringify({ reason: reason, derived: true })
      }));
    });
    return out;
  }

  /** @param {any[]} candidates @returns {any[]} */
  function prioritizeCandidates(candidates) {
    return (candidates || []).slice().sort(function (a, b) {
      var ap = PRIORITY[String(a.priority)] === undefined ? 99 : PRIORITY[String(a.priority)];
      var bp = PRIORITY[String(b.priority)] === undefined ? 99 : PRIORITY[String(b.priority)];
      return ap - bp || String(a.candidateId).localeCompare(String(b.candidateId));
    });
  }

  /**
   * @param {any} candidate
   * @param {{rows:any[],nowIso:string,evidenceRevision:string,baselineRevision:string,planRevision:string,cleanSessions?:any[]}} context
   * @returns {{ok:boolean,reason?:string}}
   */
  function checkAcceptance(candidate, context) {
    var gate = gateExperiments(context.rows || [], context);
    if (gate.overrides.length) return { ok: false, reason: 'scheduler_conflict' };
    var now = Date.parse(context.nowIso);
    var latest = latestExperiments(context.rows || []).sort(function (a, b) {
      var left = String(b.Activated_At || b.Created_At), right = String(a.Activated_At || a.Created_At);
      return left.localeCompare(right) || String(b.Experiment_ID).localeCompare(String(a.Experiment_ID));
    })[0];
    if (latest) {
      var until = Date.parse(String(latest.Evaluate_Until));
      if (isFinite(until) && now < until + 7 * DAY_MS) return { ok: false, reason: 'washout' };
      var required = Number(candidate.cleanExposuresRequired || 1);
      var clean = (context.cleanSessions || []).filter(function (session) { return Date.parse(String(session.date || session.Date)) > until; }).length;
      if (clean < required) return { ok: false, reason: 'washout_exposures' };
      var previousDirection = directionOf(latest);
      if (candidate.direction && previousDirection && candidate.direction !== previousDirection && String(latest.Scope_Key) === String(candidate.scopeKey)) return { ok: false, reason: 'oscillation_stop' };
    }
    if (String(candidate.evidenceRevision) !== String(context.evidenceRevision) || String(candidate.baselineRevision) !== String(context.baselineRevision) || !planRevisionMatches(candidate.planRevision, context.planRevision)) return { ok: false, reason: 'stale_revision' };
    return { ok: true };
  }

  /** @param {any} input @param {Record<string,any>} params @param {any[]} overrides @param {string} _date @returns {{input:any,params:Record<string,any>}} */
  function applyRuntimeOverrides(input, params, overrides, _date) {
    var nextParams = Object.assign({}, params);
    delete nextParams['learning.runtime.calibration.min'];
    var nextInput = Object.assign({}, input);
    nextInput.substitutions = [];
    overrides.forEach(function (override) {
      var change = override.change || {};
      var type = String(change.type || '');
      if (type === 'duration_calibration' && Number.isFinite(Number(change.minutes))) {
        nextParams['learning.runtime.calibration.min'] = Number(change.minutes);
      } else if (type === 'substitution_preference' && change.validated === true && change.alternativeExerciseId) {
        nextInput.substitutions.push({ from: String(change.plannedExerciseId), to: String(change.alternativeExerciseId) });
      }
    });
    return { input: nextInput, params: nextParams };
  }

  return {
    SPEC_VERSION: SPEC_VERSION,
    REPLICATES: REPLICATES,
    BLOCK_WEEKS: BLOCK_WEEKS,
    PRIORITY: PRIORITY,
    planRevisionMatches: planRevisionMatches,
    rebaselineSuccessors: rebaselineSuccessors,
    mean: mean,
    median: median,
    nearestRank: nearestRank,
    quantize: quantize,
    pointMetrics: pointMetrics,
    evaluateDuration: evaluateDuration,
    latestExperiments: latestExperiments,
    validRuleChange: validRuleChange,
    durationArtifactValid: durationArtifactValid,
    gateExperiments: gateExperiments,
    invalidationSuccessors: invalidationSuccessors,
    prioritizeCandidates: prioritizeCandidates,
    checkAcceptance: checkAcceptance,
    applyRuntimeOverrides: applyRuntimeOverrides
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = LearningEvalCore;
