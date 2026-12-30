// B4: ONE shared, idempotent "make sure the week plans exist" step. The Friday trigger (weekPlanTick_), the manual re-plan (api_enqueueJob horizon_update)
// and the job loaders (daily_plan / horizon_update / deload, Api_jobs.gs) all call it BEFORE they read the stored WeekPlan, so a job never depends on the
// user having opened the app for that week. It adds no freeze logic of its own: every week goes through ApiPlan_buildInput_ (Api_plan.gs), which reuses
// the stored week (same hash) or plans it and saves the row (D209/D219). A second call for the same weeks therefore writes nothing.

var API_WEEKPLAN_ENSURE_ATTEMPTS = 3; // the save takes the interactive script lock (250 ms): a busy lock is retried, never reported as success

/** yyyy-mm-dd + n days (UTC arithmetic on the date string). @param {string} iso @param {number} n @returns {string} */
function ApiWeekPlan_addDays_(iso, n) { return new Date(Date.parse(String(iso) + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10); }

/**
 * Week starts (Fri) that cover fromDate..endDate, in order.
 * @param {string} fromDate yyyy-mm-dd @param {string} endDate yyyy-mm-dd @returns {string[]}
 */
function ApiWeekPlan_weeks_(fromDate, endDate) {
  var from = String(fromDate), end = String(endDate);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error('ApiWeekPlan: date must be yyyy-mm-dd');
  if (end < from) end = from;
  var weeks = [], week = Rules.weekOf(from), last = Rules.weekOf(end);
  while (week <= last && weeks.length < 6) {
    weeks.push(week);
    week = new Date(Date.parse(week + 'T00:00:00Z') + 7 * 86400000).toISOString().slice(0, 10);
  }
  return weeks;
}

/**
 * Makes sure every week of fromDate..endDate has a usable stored plan (idempotent). One week failing never stops the others.
 * @param {any} ss @param {string} fromDate first day that must be plannable (the first week is planned as of this day) @param {string} endDate last day
 * @returns {{ok:boolean, weeks:Array<{weekStart:string, ok:boolean, empty?:boolean, skipped?:boolean, stale?:boolean, code?:string, msg?:string}>}}
 */
function ApiWeekPlan_ensure_(ss, fromDate, endDate) {
  var firstWeek = Rules.weekOf(fromDate);
  var weeks = ApiWeekPlan_weeks_(fromDate, endDate).map(function (weekStart) {
    var refDate = weekStart === firstWeek ? String(fromDate) : weekStart;
    var res = /** @type {any} */ ({ weekStart: weekStart, ok: false });
    for (var attempt = 0; attempt < API_WEEKPLAN_ENSURE_ATTEMPTS; attempt++) {
      try {
        var b = ApiPlan_buildInput_(ss, { date: refDate, accepted: [], weekView: true }); // weekView: a "kein Training" reference day must not short-circuit the week
        var fw = b && b.input && b.input.frozenWeek;
        if (!b.weekPlan || !b.weekPlan.length) { res = { weekStart: weekStart, ok: true, empty: true }; break; } // no training day in the outlook: nothing to plan
        if (!fw && b.historical === true) { res = { weekStart: weekStart, ok: true, skipped: true }; break; } // F2: a finished week without a usable stored plan is never planned or written: nothing to ensure
        if (!fw || fw.ok !== true || !Array.isArray(fw.days)) { res = { weekStart: weekStart, ok: false, code: 'no_plan', msg: 'Wochenplan ' + weekStart + ' konnte nicht erstellt werden.' }; break; }
        var staleStored = (fw.warnings || []).some(function (w) { return w && w.code === 'week_freeze_stale'; }); // F5: busy lock, the stored week is served instead
        if (staleStored) {
          res = { weekStart: weekStart, ok: true, stale: true, code: 'stale', msg: 'Wochenplan ' + weekStart + ': gespeicherter Plan verwendet (Sperre belegt).' };
          if (typeof Utilities !== 'undefined' && Utilities.sleep) Utilities.sleep(200);
          continue; // retry; if the lock stays busy the last attempt keeps the stale-but-stored result
        }
        var unsaved = (fw.warnings || []).some(function (w) { return w && w.code === 'week_freeze_unsaved'; });
        var off = ((b.input && b.input.splitWarnings) || []).some(function (w) { return w && w.code === 'week_freeze_off'; }); // WeekPlan tab missing/unreadable: planned live, nothing persisted
        if (off) { res = { weekStart: weekStart, ok: false, code: 'freeze_off', msg: 'Wochenplan ' + weekStart + ' kann nicht gespeichert werden (Tab WeekPlan fehlt oder ist nicht lesbar).' }; break; }
        if (unsaved) {
          var busy = (fw.warnings || []).some(function (w) { return w && w.code === 'week_freeze_unsaved' && String(w.msg).indexOf('Sperre') >= 0; });
          res = { weekStart: weekStart, ok: false, code: 'unsaved', msg: 'Wochenplan ' + weekStart + ' konnte nicht gespeichert werden (Sperre belegt oder Schreibfehler).' };
          if (!busy) break; // only a busy lock is worth another try (too large / write error fail identically)
          if (typeof Utilities !== 'undefined' && Utilities.sleep) Utilities.sleep(200);
          continue;
        }
        res = { weekStart: weekStart, ok: true };
        break;
      } catch (e) {
        res = { weekStart: weekStart, ok: false, code: 'error', msg: 'Wochenplan ' + weekStart + ': ' + String(e && e.message || e).slice(0, 160) };
        break;
      }
    }
    return res;
  });
  return { ok: weeks.every(function (w) { return w.ok; }), weeks: weeks };
}

/** ensure, but throws one German message naming every week that could not be planned (job loaders, manual re-plan). @param {any} ss @param {string} fromDate @param {string} endDate @returns {{ok:boolean, weeks:any[]}} */
function ApiWeekPlan_ensureOrThrow_(ss, fromDate, endDate) {
  var res = ApiWeekPlan_ensure_(ss, fromDate, endDate);
  if (!res.ok) {
    var err = new Error(res.weeks.filter(function (w) { return !w.ok; }).map(function (w) { return w.msg; }).join(' '));
    err.code = 'PLAN_FAILED';
    throw err;
  }
  return res;
}
