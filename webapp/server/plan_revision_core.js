// @ts-check
'use strict';

var PlanRevisionCore = (function () {
  var REVISION_VERSION = 1;
  var MAX_PLANNER_CALLS = 1;
  var REVISION_MAX_TOTAL_MS = 90000; // AG-02 full daily plan JSON often needs 15-80 s (catalog_core.js); 30 s timed out live
  var REVISION_MIN_MS = 10000;
  var REVISION_CEIL_MS = 180000;

  /** Revision budget from a raw Config value: a number in [10 s, 180 s]; missing or invalid -> default (90 s). @param {any} raw @returns {number} */
  function budgetMs(raw) {
    if (raw === '' || raw === null || raw === undefined || typeof raw === 'boolean' || raw instanceof Date) return REVISION_MAX_TOTAL_MS;
    var s = typeof raw === 'string' ? raw.trim().replace(',', '.') : raw;
    if (s === '') return REVISION_MAX_TOTAL_MS;
    var n = Number(s);
    if (!isFinite(n)) return REVISION_MAX_TOTAL_MS;
    return Math.min(REVISION_CEIL_MS, Math.max(REVISION_MIN_MS, Math.round(n)));
  }

  /** @param {any} result @returns {any} */
  function hardFail(result) {
    return { state: 'skipped', coachApproval: 'not_assessed', reason: 'hard_fail', findings: validationFindings(result), summary_de: 'Die deterministische Regelprüfung ist nicht bestanden; keine KI-Freigabe für diesen Plan.' };
  }

  /** @param {any} review @returns {boolean} */
  function negative(review) {
    return !!review && review.state === 'done' && review.verdict !== 'accept';
  }

  /** @param {any} result @returns {number} */
  function issueCount(result) {
    return result && result.validation && Array.isArray(result.validation.issues) ? result.validation.issues.length : 0;
  }

  /** @param {any} before @param {any} after @returns {boolean} */
  function improved(before, after) {
    if (!after || !after.plan) return false;
    if (before.ok === false && after.ok !== false) return true;
    if (after.ok === false && before.ok !== false) return false;
    var beforeIssues = issueCount(before), afterIssues = issueCount(after);
    if (afterIssues < beforeIssues) return true;
    return afterIssues === beforeIssues && Number(after.estMin) < Number(before.estMin);
  }

  /** @param {any} before @param {any} after @returns {string[]} */
  function appliedLabels(before, after) {
    /** @type {Record<string,boolean>} */
    var old = {};
    ((before && before.proposals) || []).forEach(function (/** @type {any} */ p) { if (p.applied) old[String(p.id)] = true; });
    return ((after && after.proposals) || []).filter(function (/** @type {any} */ p) {
      return p.applied && !old[String(p.id)];
    }).map(function (/** @type {any} */ p) { return String(p.label || p.id); });
  }

  /**
   * @param {any} initial
   * @param {{contextFor:Function,review:Function,repairDeterministic?:Function,reviseWithPlanner?:Function}} deps
   * @returns {any}
   */
  function run(initial, deps) {
    var original = JSON.parse(JSON.stringify(initial));
    var current = initial;
    /** @type {any} */
    var lastReview = null;
    /** @type {any[]} */
    var steps = [];
    var plannerCalls = 0;
    var touched = false;

    /** @param {string} state @param {string=} code @param {string=} message @returns {any} */
    function finish(state, code, message) {
      /** @type {any} */
      var out = { result: current, llmReview: lastReview || hardFail(current) };
      if (touched) {
        if (JSON.stringify(current) !== JSON.stringify(original)) out.originalResult = original;
        out.revision = {
          state: state, code: code || null, plannerCalls: plannerCalls, steps: steps,
          message: message || (state === 'approved' ? 'Der Vorschlag wurde überarbeitet und hat die Regel- und Coach-Prüfung bestanden.' : 'Der Plan erfüllt nach der Überarbeitung weiterhin nicht alle Regel- und Coach-Anforderungen. Du kannst trotzdem starten oder den Originalplan wiederherstellen.')
        };
      }
      return out;
    }

    /** @returns {any} */
    function context() { return deps.contextFor(current); }

    /** @param {any} review @returns {any} */
    function unavailableRevision(review) {
      var code = String(review && (review.code || review.reason) || 'REVIEW_UNAVAILABLE');
      return finish('unresolved', code, 'Die überarbeitete Version konnte nicht erneut vollständig geprüft werden. Du kannst trotzdem starten oder den Originalplan wiederherstellen.');
    }

    if (current.ok !== false) {
      lastReview = deps.review(context());
      if (!negative(lastReview)) return finish(String(lastReview && lastReview.state || 'not_requested'));
      touched = true;
    } else {
      touched = true;
      lastReview = hardFail(current);
      var repaired = typeof deps.repairDeterministic === 'function' ? deps.repairDeterministic(current) : null;
      if (improved(current, repaired)) {
        steps.push({ kind: 'deterministic', changes: appliedLabels(current, repaired) });
        current = repaired;
        lastReview = deps.review(context());
        if (lastReview && lastReview.state === 'done' && lastReview.verdict === 'accept') return finish('approved');
        if (!negative(lastReview)) return unavailableRevision(lastReview);
      }
    }

    if (plannerCalls >= MAX_PLANNER_CALLS || typeof deps.reviseWithPlanner !== 'function') return finish('unresolved', 'NOT_CONFIGURED', 'Die automatische Planüberarbeitung ist gerade nicht verfügbar. Du kannst trotzdem starten oder den Originalplan wiederherstellen.');
    var planned = deps.reviseWithPlanner(current, lastReview, context());
    if (!planned || !planned.ok || !planned.result || !planned.result.plan) {
      return finish('unresolved', String(planned && planned.code || 'PLANNER_ERROR'), String(planned && planned.msg || 'Die automatische Planüberarbeitung ist fehlgeschlagen. Du kannst trotzdem starten oder den Originalplan wiederherstellen.'));
    }
    plannerCalls++;
    current = planned.result;
    steps.push({ kind: 'llm', summary_de: String(planned.summary_de || 'AG-02 hat einen überarbeiteten Vorschlag erstellt.') });
    if (current.ok === false) {
      lastReview = hardFail(current);
      lastReview.summary_de = 'Die deterministische Regelprüfung ist auch nach der Überarbeitung nicht bestanden.';
      return finish('unresolved', 'hard_fail', 'Der überarbeitete Vorschlag besteht die deterministische Regelprüfung weiterhin nicht. Du kannst trotzdem starten oder den Originalplan wiederherstellen.');
    }
    lastReview = deps.review(context());
    if (lastReview && lastReview.state === 'done' && lastReview.verdict === 'accept') return finish('approved');
    if (!negative(lastReview)) return unavailableRevision(lastReview);
    return finish('unresolved', String(lastReview.verdict || 'coach_rejected'));
  }

  /** @param {any} result @returns {string[]} */
  function autoAcceptIds(result) {
    /** @type {string[]} */
    var ids = [];
    /** @type {Record<string,boolean>} */
    var swapped = {};
    ((result && result.proposals) || []).forEach(function (/** @type {any} */ p) {
      if (p.kind === 'swap') {
        var exercise = String(p.exerciseId || '');
        if (!exercise || swapped[exercise]) return;
        swapped[exercise] = true;
      } else if (['superset', 'time_cut', 'drop_exercise'].indexOf(String(p.kind)) < 0) return;
      ids.push(String(p.id));
    });
    return ids;
  }

  /** @param {any} result @returns {any[]} */
  function validationFindings(result) {
    var issues = result && result.validation && Array.isArray(result.validation.issues) ? result.validation.issues : [];
    return issues.slice(0, 8).map(function (/** @type {any} */ issue) {
      return {
        rule: String(issue.code || 'validation'), severity: 'blocker',
        where: String(issue.exercise || issue.group || 'plan').slice(0, 60),
        fix: String(issue.msg_de || issue.msg || 'Regelverstoß beheben').slice(0, 600)
      };
    });
  }

  /** @param {string} code @param {string} msg @returns {any} */
  function draftFail(code, msg) { return { ok: false, code: code, msg: msg }; }

  /**
   * @param {any} draft
   * @param {any} baseInput
   * @param {any} currentResult
   * @returns {any}
   */
  function inputFromDraft(draft, baseInput, currentResult) {
    var current = currentResult && currentResult.plan;
    var sessions = draft && Array.isArray(draft.sessions) ? draft.sessions : [];
    if (!current || sessions.length !== 1) return draftFail('SESSION_INVALID', 'AG-02 muss genau eine Session für den aktuellen Tag liefern.');
    var session = sessions[0];
    var rows = Array.isArray(session.rows) ? session.rows : [];
    if (!rows.length || rows.length > 14) return draftFail('SESSION_INVALID', 'AG-02 muss zwischen 1 und 14 Übungszeilen liefern.');
    if (String(session.date || '') !== String(current.date || '')) return draftFail('DATE_MISMATCH', 'Der überarbeitete Plan hat ein anderes Datum.');
    // B5: the unit type is derived from the rows, not a fixed planning input: a differing AG-02 type is ignored (the derived current.sessionType stays)
    if (session.gym && current.gymId && String(session.gym) !== String(current.gymId)) return draftFail('GYM_MISMATCH', 'Der überarbeitete Plan hat ein anderes Gym.');

    var source = baseInput || {};
    var frozen = source.frozenWeek || {};
    var date = String(current.date);
    var startDate = new Date(date + 'T00:00:00Z');
    startDate.setUTCDate(startDate.getUTCDate() - (startDate.getUTCDay() + 2) % 7);
    var weekStart = startDate.toISOString().slice(0, 10);
    var weekEnd = new Date(startDate.getTime() + 6 * 86400000).toISOString().slice(0, 10);

    var ids = rows.map(function (/** @type {any} */ row) { return String(row.exercise_id || ''); });
    if (ids.some(function (/** @type {string} */ id) { return !id; })) return draftFail('EXERCISE_INVALID', 'Eine Übungs-ID fehlt.');
    if (ids.some(function (/** @type {string} */ id, /** @type {number} */ index) { return ids.indexOf(id) !== index; })) return draftFail('EXERCISE_INVALID', 'Eine Übung darf nicht doppelt im Plan stehen.');
    /** @type {Record<string,string>} */
    var groups = {};
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i], id = ids[i], other = String(row.superset_with || '');
      var sets = Number(row.sets);
      if (!Number.isInteger(sets) || sets < 1 || sets > 8) return draftFail('SETS_INVALID', 'Die Satzzahl muss eine ganze Zahl von 1 bis 8 sein.');
      if (row.reps != null && String(row.reps).trim()) {
        var reps = /^\s*(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*$/.exec(String(row.reps));
        var repMin = reps ? Number(reps[1]) : 0, repMax = reps ? Number(reps[2] || reps[1]) : 0;
        if (!reps || repMin < 1 || repMax > 50 || repMax < repMin) return draftFail('REPS_INVALID', 'Der Wiederholungsbereich muss zwischen 1 und 50 liegen und aufsteigend sein.');
      }
      if (!other) continue;
      if (other === id || ids.indexOf(other) < 0) return draftFail('SUPERSET_INVALID', 'Ein Supersatz verweist auf eine unbekannte Übung.');
      var label = [id, other].sort().join('+');
      if ((groups[id] && groups[id] !== label) || (groups[other] && groups[other] !== label)) return draftFail('SUPERSET_INVALID', 'Ein Supersatz ist mehrdeutig.');
      groups[id] = label;
      groups[other] = label;
    }
    /** @type {Record<string,number>} */
    var groupSizes = {};
    Object.keys(groups).forEach(function (/** @type {string} */ id) {
      var label = groups[id];
      groupSizes[label] = (groupSizes[label] || 0) + 1;
    });
    if (Object.keys(groupSizes).some(function (/** @type {string} */ label) { return groupSizes[label] !== 2; })) return draftFail('SUPERSET_INVALID', 'Ein Supersatz muss aus genau zwei Übungen bestehen.');

    var previousDay = (frozen.days || []).filter(function (/** @type {any} */ day) { return day.date === date; })[0] || {};
    var exercises = rows.map(function (/** @type {any} */ row, /** @type {number} */ index) {
      var id = ids[index];
      var base = (previousDay.exercises || []).filter(function (/** @type {any} */ e) { return e.exerciseId === id; })[0] || {};
      var reps = /^\s*(\d{1,3})(?:\s*[-–]\s*(\d{1,3}))?\s*$/.exec(String(row.reps == null ? '' : row.reps));
      var ex = Object.assign({}, base, { exerciseId: id, sets: Number(row.sets), kind: base.kind || ((source.exerciseMuscle || []).some(function (/** @type {any} */ m) { return String(m.Exercise_ID) === id && String(m.Role) === 'indirect'; }) ? 'multi' : 'iso'), supersetGroup: groups[id] || '' });
      if (reps) { ex.repMin = Number(reps[1]); ex.repMax = Number(reps[2] || reps[1]); }
      if (row.target_rir != null && row.target_rir !== '') ex.targetRir = row.target_rir;
      if (row.rest_s != null && row.rest_s !== '') ex.restSec = Number(row.rest_s);
      if (row.role === 'anchor_topset') ex.structure = 'topset_backoff';
      return ex;
    });
    var day = Object.assign({}, previousDay, { date: date, gymId: current.gymId, minutes: current.timeBudgetMin, exercises: exercises });
    var days = (frozen.days || []).filter(function (/** @type {any} */ d) { return d.date !== date; }).concat([day]);
    return { ok: true, input: Object.assign({}, source, {
      date: date, sessionType: current.sessionType, gymId: current.gymId, timeBudgetMin: current.timeBudgetMin, accepted: [],
      frozenWeek: Object.assign({ ok: true, weekStart: weekStart, warnings: [], weekAfter: {} }, frozen, { days: days })
    }) };

  }

  /** @param {string} value @param {number} seed @returns {string} */
  function hash(value, seed) {
    var h = seed;
    for (var i = 0; i < value.length; i++) h = ((h << 5) - h + value.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  /** @param {any} context @param {any=} versions @returns {string} */
  function opIdFor(context, versions) {
    var serialized = JSON.stringify({ revisionVersion: REVISION_VERSION, versions: versions || null, context: context });
    return 'OP_pr-' + String(context && context.date || '').replace(/-/g, '') + '-' + hash(serialized, 5381) + hash(serialized, 52711);
  }

  /**
   * B5: gym and time budget of the day a job plans for. A synchronous revision names the current plan's gym and budget explicitly (p.gymId, p.timeBudgetMin) and they win over the outlook row,
   * which may differ (explicit gym override); without an override the outlook day decides, as before.
   * @param {any} day outlook day or null @param {{gymId?:string, timeBudgetMin?:number}} p @returns {{ok:boolean, gymId:string, minutes:number, err:string}}
   */
  function dayContext(day, p) {
    var gymId = String(p && p.gymId || (day && day.gymId) || '');
    var minutes = Number(p && p.timeBudgetMin) > 0 ? Number(p && p.timeBudgetMin) : Number(day && day.minutes) || 0;
    if (!day && !(p && p.gymId && Number(p.timeBudgetMin) > 0)) return { ok: false, gymId: '', minutes: 0, err: 'Kein bestätigter Trainingstag im Ausblick.' };
    if (!gymId || !minutes) return { ok: false, gymId: gymId, minutes: minutes, err: 'Gym oder Zeitbudget im Ausblick fehlt.' };
    return { ok: true, gymId: gymId, minutes: minutes, err: '' };
  }

  return {
    run: run, autoAcceptIds: autoAcceptIds, validationFindings: validationFindings,
    inputFromDraft: inputFromDraft, dayContext: dayContext, opIdFor: opIdFor, budgetMs: budgetMs,
    REVISION_VERSION: REVISION_VERSION, MAX_PLANNER_CALLS: MAX_PLANNER_CALLS, REVISION_MAX_TOTAL_MS: REVISION_MAX_TOTAL_MS
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = PlanRevisionCore;
