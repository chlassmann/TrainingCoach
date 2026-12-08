// @ts-check
'use strict';
/**
 * D174 one-shot repair core: chains duplicate Readiness rows per day and backfills empty Session_IDs of the rows the app
 * wrote before D174 (10.11.2026-01.12.2026: Supersedes_ID and Session_ID stayed empty, several rows per date).
 * PURE: no Sheet, no clock; Repair_readiness.gs does the I/O (editor entries repairReadinessDryRun/repairReadinessApply, idempotent).
 * Global `RepairCore` (build.mjs ships server/*_core.js as RepairCore.gs).
 */
var RepairCore = (function () {

  /**
   * Chain semantics like the live path (api_core.js): a NEWER row supersedes the previous row of the SAME date, so only the
   * newest answer of a day stays visible (readers filter rows referenced by any Supersedes_ID). Rows in sheet order = oldest first.
   * An existing Supersedes_ID is never overwritten; a row with date '' never chains (unreadable date, never matches).
   * Session_ID: only empty cells get the FIRST session of that date (realistically one per day); rows without a session stay empty.
   * @param {Array<{id:string,date:string,sessionId:string,sup:string}>} rows Readiness rows in sheet order
   * @param {Array<{id:string,date:string}>} sessions Sessions rows in sheet order
   * @returns {{byId:Record<string,{sup?:string,sessionId?:string}>,chained:number,backfilled:number}}
   */
  function planReadinessRepair(rows, sessions) {
    /** @type {Record<string,string>} */ var sessionOf = {};
    (sessions || []).forEach(function (s) { if (s && s.id && s.date && !sessionOf[s.date]) sessionOf[s.date] = s.id; });
    /** @type {Record<string,{sup?:string,sessionId?:string}>} */ var byId = {};
    /** @type {Record<string,string>} */ var prevOfDate = {};
    var chained = 0, backfilled = 0;
    (rows || []).forEach(function (r) {
      if (!r || !r.id) return;
      /** @type {{sup?:string,sessionId?:string}} */ var fix = {};
      if (r.date && prevOfDate[r.date] && !r.sup) { fix.sup = prevOfDate[r.date]; chained++; }
      if (!r.sessionId && sessionOf[r.date]) { fix.sessionId = sessionOf[r.date]; backfilled++; }
      if (fix.sup !== undefined || fix.sessionId !== undefined) byId[r.id] = fix;
      if (r.date) prevOfDate[r.date] = r.id;
    });
    return { byId: byId, chained: chained, backfilled: backfilled };
  }

  return { planReadinessRepair: planReadinessRepair };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RepairCore;
