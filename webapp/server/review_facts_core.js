// @ts-check
'use strict';
/**
 * E-7 post-session review (E-7-post-session-review.md, D133/D134): CODE-FIRST facts of one finished session. Pure: no Sheet,
 * no clock, no LLM — the post_review job short-circuits on empty facts (0 EUR, no gateway call) and only then calls AG-11.
 * Global `ReviewFactsCore` (build.mjs ships server/review_facts_core.js as ReviewFactsCore.gs; Node tests require the file directly).
 */
var ReviewFactsCore = (function () {

  var DEFAULT_TARGET_RIR = 2;
  var RIR_TOLERANCE = 2;   // |RIR - target| > 2 => outlier (spec E-7)
  var OVER_TIME_SLACK_MIN = 10;

  /**
   * @typedef {{Session_ID:string, Date:string, Gym_ID?:string, Session_Type?:string, Status?:string, Session_Min?:any, Time_Budget_Min?:any, Summary_Json?:string}} SessionRow
   * @typedef {any} SetRow
   * @typedef {any} PlanItem
   * @typedef {{session:SessionRow, sets:SetRow[], planItems:PlanItem[], planSnapshot?:any, params:Record<string,any>, safetyKeywords:string[], weekVolume?:{total:number,min:number,max:number}}} FactsInput
   */

  /** @param {any} v @returns {number} */
  function num(v) { var n = Number(v); return isFinite(n) ? n : NaN; }

  /**
   * Collect the code-first facts of one finished session.
   * @param {FactsInput} input
   * @returns {{sessionId:string, date:string, gymId:string, skipped:any[], substituted:any[], unplanned:any[], rirOutliers:any[],
   *   newDevices:any[], deviations:any[], safetyHits:any[], overTime:boolean, minutesOver:number, weekVolumeFlags:any[],
   *   planOverride:any, hasFindings:boolean, factsJson:any}}
   */
  function collectFacts(input) {
    var session = input.session || {};
    var sets = Array.isArray(input.sets) ? input.sets : [];
    /** @type {any[]} */ var planItems = input.planSnapshot && Array.isArray(input.planSnapshot.exercises) ? input.planSnapshot.exercises.map(function (/** @type {any} */ p) { return { Exercise_ID: p.exerciseId, Target_RIR: p.targetRir }; }) : (Array.isArray(input.planItems) ? input.planItems : []);
    var keywords = (input.safetyKeywords || []).map(function (k) { return String(k).toLowerCase(); });
    /** @type {any} */ var planOverride = null;
    try {
      var summary = JSON.parse(String(session.Summary_Json || '{}'));
      var flag = summary && summary.planOverride;
      if (flag && flag.active === true) planOverride = { reason: String(flag.reason || ''), revisionCode: String(flag.revisionCode || ''), changeId: String(flag.changeId || '') };
    } catch { planOverride = null; }

    /** @type {Record<string, number>} */ var targetByExercise = {};
    planItems.forEach(function (p) {
      var ex = String(p.Exercise_ID || '');
      if (ex && p.Target_RIR !== '' && p.Target_RIR != null) targetByExercise[ex] = num(p.Target_RIR);
    });

    /** @type {any[]} */ var skipped = [];
    /** @type {any[]} */ var substituted = [];
    /** @type {any[]} */ var unplanned = [];
    /** @type {any[]} */ var rirOutliers = [];
    /** @type {any[]} */ var newDevices = [];
    /** @type {any[]} */ var deviations = [];
    /** @type {any[]} */ var safetyHits = [];
    /** @type {string[]} */ var notes = [];

    /** @type {Record<string, boolean>} */ var plannedIds = {};
    planItems.forEach(function (p) { if (p.Exercise_ID) plannedIds[String(p.Exercise_ID)] = true; });

    sets.forEach(function (s) {
      var ex = String(s.Exercise_ID || '');
      var typed = String(s.Exercise_Typed || '');
      var status = String(s.Status || '').toLowerCase();
      var note = String(s.Notes || '');
      var hay = (note + ' ' + typed).toLowerCase(); // safety scan runs for EVERY set, including skipped ones
      var hit = false;
      keywords.forEach(function (k) { if (k && hay.indexOf(k) >= 0) { hit = true; safetyHits.push({ keyword: k, note: note }); } });
      var safeNote = hit ? '' : note; // REVIEW F1: keyword notes are code-only (safetyHits), never in factsJson -> never reach the gateway
      if (safeNote) notes.push(safeNote);
      if (status === 'skipped') { skipped.push({ exerciseId: ex, slotId: String(s.Slot_ID || ''), note: safeNote }); return; }
      if (s.Substitution_Of) substituted.push({ exerciseId: ex || typed, of: String(s.Substitution_Of) });
      /* a substitution replaces a planned exercise: not "unplanned" too. Without plan rows (session not persisted as a dated PlanSessions row) only the explicit unplanned status counts — otherwise every logged set would be flagged */
      else if (status === 'unplanned' || ((input.planSnapshot || planItems.length > 0) && ex && !plannedIds[ex] && status !== 'skipped')) unplanned.push({ exerciseId: ex, typed: typed });
      // missing RIR = unknown (D211, same as rules/nextLoad.js): never 0, never failure-proximity evidence. (K1 "null RIR counts as hard" is about VOLUME only.)
      var rirMissing = s.RIR == null || String(s.RIR).trim() === '';
      var rir = rirMissing ? NaN : num(s.RIR);
      var target = targetByExercise[ex] !== undefined ? targetByExercise[ex] : DEFAULT_TARGET_RIR;
      if (!rirMissing && isFinite(rir) && Math.abs(rir - target) > RIR_TOLERANCE) rirOutliers.push({ exerciseId: ex || typed, setNo: String(s.Set_No || ''), rir: rir, target: target });
      if (String(s.New_Device).toUpperCase() === 'TRUE') newDevices.push({ exerciseId: ex || typed, gymId: String(session.Gym_ID || '') });
      if (String(s.Deviation).toUpperCase() === 'TRUE') deviations.push({ exerciseId: ex || typed, note: safeNote });
    });

    // dedupe safety hits per keyword
    /** @type {Record<string, any>} */ var seenKw = {};
    safetyHits = safetyHits.filter(function (h) { if (seenKw[h.keyword]) return false; seenKw[h.keyword] = true; return true; });

    var budget = num(session.Time_Budget_Min);
    var minutes = num(session.Session_Min);
    var overTime = isFinite(budget) && isFinite(minutes) && budget > 0 && minutes > budget + OVER_TIME_SLACK_MIN;
    var minutesOver = overTime ? Math.round(minutes - budget) : 0;

    /** @type {any[]} */ var weekVolumeFlags = [];
    var wv = input.weekVolume;
    if (wv && isFinite(num(wv.total))) {
      var total = num(wv.total), lo = num(wv.min), hi = num(wv.max);
      if ((isFinite(lo) && total < lo) || (isFinite(hi) && total > hi)) weekVolumeFlags.push({ group: 'gesamt', value: total, min: isFinite(lo) ? lo : null, max: isFinite(hi) ? hi : null });
    }

    var hasFindings = !!(skipped.length || substituted.length || unplanned.length || rirOutliers.length || newDevices.length ||
      deviations.length || safetyHits.length || overTime || weekVolumeFlags.length || planOverride);

    var factsJson = {
      sessionId: String(session.Session_ID || ''),
      date: String(session.Date || '').slice(0, 10),
      gymId: String(session.Gym_ID || ''),
      sessionType: String(session.Session_Type || ''),
      skipped: skipped, substituted: substituted, unplanned: unplanned, rirOutliers: rirOutliers,
      newDevices: newDevices, deviations: deviations, safetyHitCount: safetyHits.length, // REVIEW F1: keyword strings stay code-only, only the count goes to the gateway
      overTime: overTime ? minutesOver : 0,
      weekVolume: wv && isFinite(num(wv.total)) ? { total: num(wv.total), min: isFinite(num(wv.min)) ? num(wv.min) : null, max: isFinite(num(wv.max)) ? num(wv.max) : null } : null,
      planOverride: planOverride,
      notes: notes.slice(0, 10)
    };

    return {
      sessionId: String(session.Session_ID || ''), date: String(session.Date || '').slice(0, 10), gymId: String(session.Gym_ID || ''),
      skipped: skipped, substituted: substituted, unplanned: unplanned, rirOutliers: rirOutliers, newDevices: newDevices,
      deviations: deviations, safetyHits: safetyHits, overTime: overTime, minutesOver: minutesOver, weekVolumeFlags: weekVolumeFlags,
      planOverride: planOverride, hasFindings: hasFindings, factsJson: factsJson
    };
  }

  /**
   * Code-only German safety text for pain/red-flag keyword hits — NEVER LLM-worded (spec E-7 risk "Safety"), points to the
   * Prinzip-7 questions. @param {any[]} hits @returns {string}
   */
  function safetyText(hits) {
    if (!hits || !hits.length) return '';
    var kws = hits.map(function (h) { return h.keyword; }).join(', ');
    return 'Sicherheitshinweis: In den Notizen wurde "' + kws + '" erwähnt. Bitte die Sicherheitsfragen (Prinzip 7) prüfen, bevor die nächste Einheit geplant wird. Dieser Hinweis stammt aus dem Code, nicht aus einem Modell.';
  }

  /**
   * D194 (review H2): Config safety_keywords is the safetyGate object {stems_substring, stems_boundary, phrases}; older sheets hold a
   * plain array. Returns one lower-case list for collectFacts. Boundary stems are matched as substrings here, which over-detects
   * rather than misses (safe side for a review note). Anything unreadable -> []. Pure.
   * @param {any} kw parsed Config value @returns {string[]}
   */
  function keywordList(kw) {
    var raw = Array.isArray(kw) ? kw : kw && typeof kw === 'object' ? [].concat(kw.stems_substring || [], kw.stems_boundary || [], kw.phrases || []) : [];
    /** @type {string[]} */ var out = [];
    raw.forEach(function (/** @type {any} */ k) { var s = String(k == null ? '' : k).trim().toLowerCase(); if (s && out.indexOf(s) < 0) out.push(s); });
    return out;
  }

  return { keywordList: keywordList, collectFacts: collectFacts, safetyText: safetyText, DEFAULT_TARGET_RIR: DEFAULT_TARGET_RIR, RIR_TOLERANCE: RIR_TOLERANCE, OVER_TIME_SLACK_MIN: OVER_TIME_SLACK_MIN };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ReviewFactsCore;
