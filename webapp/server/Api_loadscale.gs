// P8 max-load mode (Apps Script adapter). Pure logic: LoadScaleCore + Rules.applyLoadScale; this file does the I/O only.
// A scale is ONE ChangeLog row (Entity exercise, After_Json.kind 'load_scale'); every Sets read that feeds lastLoad / e1RM
// applies the stored scales through ApiScale_load_ + Rules.applyLoadScale (tests/load_scale_test.js guards each read site).
// LIMIT: the scales are found in the last API_SCALE_CHANGELOG_ROWS ChangeLog rows (the tab grows by about one row per op).
// A scale older than that window silently stops applying — raise the constant or move the scales to their own tab if that ever bites.

var API_SCALE_CHANGELOG_ROWS = 2000;
var API_SCALE_SETS_ROWS = 3000;

/**
 * Load scales for the read sites. Never throws: a missing ChangeLog tab or an unreadable row means "no scales" (the
 * pre-P8 behaviour) instead of breaking bootstrap. @param {any} ss @returns {{exerciseId:string, date:string, factor:number}[]}
 */
function ApiScale_load_(ss) {
  try {
    var sh = ss.getSheetByName('ChangeLog');
    if (!sh) return [];
    var t = Api_readTail_(sh, API_SCALE_CHANGELOG_ROWS);
    if (!t.header.length) return [];
    return LoadScaleCore.scalesFromChangeLog(Rules.tableObjects(t));
  } catch (e) {
    Api_log_('WARN', 'loadScale', 'scales unreadable: ' + e, {});
    return [];
  }
}

/**
 * Apply the stored scales to Sets rows, rounding to each exercise's Plate_Step_Kg (0.5 kg where unset). Never throws; with no
 * scales the rows come back untouched and the Exercises tab is not read. @param {any} ss @param {any[]} rows @returns {any[]}
 */
function ApiScale_apply_(ss, rows) {
  var scales = ApiScale_load_(ss);
  if (!scales.length) return rows;
  var steps = {};
  try {
    var exSh = ss.getSheetByName('Exercises');
    var et = exSh ? Api_readTail_(exSh, 2000) : null;
    if (et && et.header.length) Rules.tableObjects(et).forEach(function (r) { var n = Number(r.Plate_Step_Kg); if (r.Plate_Step_Kg !== '' && n > 0) steps[String(r.Exercise_ID)] = n; });
  } catch (e) { Api_log_('WARN', 'loadScale', 'plate steps unreadable: ' + e, {}); }
  return Rules.applyLoadScale(rows, scales, { plateStep: steps });
}

/**
 * FN: measure a new max load for one exercise and scale all earlier working weights of it by new/old e1RM.
 * confirm=false -> preview only ({oldE1rm, newE1rm, factor}); confirm=true -> appends the ChangeLog row (idempotent per exercise and day).
 * @param {string} exerciseId @param {number} weightKg @param {number} reps 1-5 @param {number|null} rir @param {string} today ISO date @param {boolean} confirm
 */
function api_maxLoad(exerciseId, weightKg, reps, rir, today, confirm) {
  return Api_guardCall_(function () {
    exerciseId = String(exerciseId || ''); today = String(today || '');
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var compute = function () {
      var setsTab = Api_readTail_(Api_sheet_(ss, 'Sets'), API_SCALE_SETS_ROWS);
      var rows = [];
      if (setsTab.header.length) Rules.tableObjects(setsTab).forEach(function (r) {
        if (String(r.Exercise_ID) !== exerciseId) return;
        try {
          rows.push({ Set_ID: String(r.Set_ID), Granularity: String(r.Granularity), Date: Rules.isoDateCell(r.Date, fmt), Exercise_ID: exerciseId, Status: String(r.Status), Role: String(r.Role),
            Supersedes_ID: r.Supersedes_ID === '' ? undefined : String(r.Supersedes_ID), Weight_Kg: r.Weight_Kg === '' ? null : Number(r.Weight_Kg), Reps: r.Reps, RIR: r.RIR === '' ? null : Number(r.RIR) });
        } catch (e) { /* unreadable date: skip the row */ }
      });
      var params = Api_params_(Api_readTail_(Api_sheet_(ss, 'RuleParams'), 500));
      return LoadScaleCore.preview({ exerciseId: exerciseId, weightKg: Number(weightKg), reps: Number(reps), rir: rir == null || rir === '' ? 0 : Number(rir), today: today,
        setRows: rows, scales: ApiScale_load_(ss), params: params, e1rm: Rules.e1rm, applyLoadScale: Rules.applyLoadScale });
    };
    var pv = compute();
    if (!pv.ok) return { err: { code: pv.code === 'VALIDATION' ? 'VALIDATION' : 'INVALID', msg: pv.msg } };
    if (confirm !== true) return { data: { exerciseId: exerciseId, oldE1rm: pv.oldE1rm, newE1rm: pv.newE1rm, factor: pv.factor, saved: false } };
    var opId = 'maxload_' + exerciseId + '_' + today;
    var chgId = LoadScaleCore.changeId(opId);
    var out = ApiJobs_withLock_(function () {
      var cl = Api_readTail_(Api_sheet_(ss, 'ChangeLog'), API_SCALE_CHANGELOG_ROWS);
      var ci = cl.header.indexOf('Change_ID');
      var exists = ci >= 0 && cl.rows.some(function (r) { return String(r[ci]) === chgId; });
      if (exists) return { duplicate: true };
      // re-compute inside the lock: a scale written by a parallel call changes the baseline
      var again = compute();
      if (!again.ok) return { err: { code: 'INVALID', msg: again.msg } };
      ApiJobs_appendRow_(ss, 'ChangeLog', LoadScaleCore.changeRow(again, { exerciseId: exerciseId, weightKg: Number(weightKg), reps: Number(reps), rir: rir == null || rir === '' ? 0 : Number(rir), today: today, nowIso: new Date().toISOString(), opId: opId }));
      return { pv: again };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.duplicate) return { err: { code: 'DUPLICATE', msg: 'Für diese Übung wurde heute schon ein Max-Load gespeichert.' } };
    Api_bumpVersion_();
    Api_log_('INFO', 'maxLoad', exerciseId + ' x' + out.pv.factor, { exerciseId: exerciseId, factor: out.pv.factor });
    return { data: { exerciseId: exerciseId, oldE1rm: out.pv.oldE1rm, newE1rm: out.pv.newE1rm, factor: out.pv.factor, saved: true } };
  }, 'maxLoad');
}
