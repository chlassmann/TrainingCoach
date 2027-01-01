// P8 max-load mode (Apps Script adapter). Pure logic: LoadScaleCore + Rules.applyLoadScale; this file does the I/O only.
// A scale is ONE ChangeLog row (Entity exercise, After_Json.kind 'load_scale'); every Sets read that feeds lastLoad / e1RM
// applies the stored scales through ApiScale_load_ + Rules.applyLoadScale (tests/load_scale_test.js guards each read site).
// No row window: ApiScale_rows_ scans the WHOLE ChangeLog by column (Change_ID prefix CHG_ls / CHG_lsu), so an old scale never silently stops applying.
// Undo = a cancelling ChangeLog row (After_Json.kind 'load_scale_undo', see LoadScaleCore.undoRow); the log stays append-only.

var API_SCALE_SETS_ROWS = 3000;
var API_SCALE_ID_PREFIX = 'CHG_ls'; // LoadScaleCore.changeId ('CHG_ls_') and undoRow ('CHG_lsu_') both start with it

/**
 * All scale and undo rows of the ChangeLog as objects (no row limit). Reads the Change_ID column in one call and fetches the remaining cells only for the
 * rows whose Change_ID carries the scale prefix (After_Json of a long ChangeLog is never bulk-read). Throws on a read error (callers decide). @param {any} ss @returns {any[]}
 */
function ApiScale_rows_(ss) {
  var sh = ss.getSheetByName('ChangeLog');
  if (!sh) return [];
  var lr = sh.getLastRow(), lc = sh.getLastColumn();
  if (lr < 2 || lc < 1) return [];
  var header = sh.getRange(1, 1, 1, lc).getValues()[0].map(function (h) { return String(h).trim(); });
  var ci = header.indexOf('Change_ID'), ei = header.indexOf('Entity'), xi = header.indexOf('Entity_ID'), ai = header.indexOf('After_Json');
  if (ci < 0 || ei < 0 || xi < 0 || ai < 0) return [];
  var ids = sh.getRange(2, ci + 1, lr - 1, 1).getValues(); // only the Change_ID column is read in bulk; the other cells are fetched for the (few) scale rows
  var out = [];
  for (var i = 0; i < ids.length; i++) {
    if (String(ids[i][0]).indexOf(API_SCALE_ID_PREFIX) !== 0) continue;
    var row = sh.getRange(i + 2, 1, 1, lc).getValues()[0];
    out.push({ Change_ID: String(ids[i][0]), Entity: String(row[ei]), Entity_ID: String(row[xi]), After_Json: String(row[ai]) });
  }
  return out;
}

/**
 * Load scales for the read sites. Never throws: a missing ChangeLog tab or an unreadable row means "no scales" (the
 * pre-P8 behaviour) instead of breaking bootstrap. @param {any} ss @returns {{exerciseId:string, date:string, factor:number}[]}
 */
function ApiScale_load_(ss) {
  try {
    return LoadScaleCore.scalesFromChangeLog(ApiScale_rows_(ss));
  } catch (e) {
    if (/^Lazy table .* is not loaded$/.test(String(e && e.message || e))) throw e;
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
  return Rules.applyLoadScale(rows, scales, { plateStep: ApiScale_plateSteps_(ss) });
}

/** Plate_Step_Kg per exercise (only where set and > 0). Never throws. @param {any} ss @returns {Record<string, number>} */
function ApiScale_plateSteps_(ss) {
  var steps = {};
  try {
    var exSh = ss.getSheetByName('Exercises');
    var et = exSh ? Api_readTail_(exSh, 2000) : null;
    if (et && et.header.length) Rules.tableObjects(et).forEach(function (r) { var n = Number(r.Plate_Step_Kg); if (r.Plate_Step_Kg !== '' && n > 0) steps[String(r.Exercise_ID)] = n; });
  } catch (e) { Api_log_('WARN', 'loadScale', 'plate steps unreadable: ' + e, {}); }
  return steps;
}

/**
 * Same as ApiScale_apply_ for rows that come as sheet text (string weights like "52.5" or "52,5", Date cells or ISO strings), e.g. the plan-review
 * input and the learning tables. The scaled weight is written back in the type it came in (number stays number, string stays string; Weight_Raw is
 * updated when present). Rows with an unreadable date or weight are left untouched. Never throws. @param {any} ss @param {any[]} rows @returns {any[]}
 */
function ApiScale_applyLoose_(ss, rows) {
  if (!rows || !rows.length) return rows;
  var scales = ApiScale_load_(ss);
  if (!scales.length) return rows;
  var tz = ss.getSpreadsheetTimeZone();
  var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var norm = rows.map(function (r) {
    var w = r.Weight_Kg, n = typeof w === 'number' ? w : (w === '' || w == null ? NaN : Number(String(w).replace(',', '.')));
    var d = '';
    try { d = Rules.isoDateCell(r.Date, fmt); } catch (e) { d = ''; }
    return { Date: d, Exercise_ID: String(r.Exercise_ID || ''), Weight_Kg: d && isFinite(n) ? n : null };
  });
  var scaled = Rules.applyLoadScale(norm, scales, { plateStep: ApiScale_plateSteps_(ss) });
  return rows.map(function (r, i) {
    if (scaled[i].Weight_Kg === norm[i].Weight_Kg) return r;
    var out = Object.assign({}, r), v = scaled[i].Weight_Kg;
    out.Weight_Kg = typeof r.Weight_Kg === 'number' ? v : String(v);
    if (Object.prototype.hasOwnProperty.call(r, 'Weight_Raw')) out.Weight_Raw = String(v);
    return out;
  });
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
    var out = ApiJobs_withLock_(function () {
      var res = LoadScaleCore.resolveOpId(ApiScale_rows_(ss), exerciseId, today); // an active scale of the day = duplicate; after an undo the day gets opId -r2, -r3, ...
      if (res.duplicate) return { duplicate: true };
      var opId = res.opId;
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

/**
 * FN: undo a max-load scaling. confirm=false -> names the scale that would be cancelled (the newest active one of the exercise when changeId is empty);
 * confirm=true with that changeId -> appends ONE cancelling ChangeLog row (idempotent: an already cancelled scale answers saved=false, already=true).
 * The changeId pins the scale, so a double tap can never cancel the scale before it. @param {string} exerciseId @param {string} changeId @param {boolean} confirm
 */
function api_maxLoadUndo(exerciseId, changeId, confirm) {
  return Api_guardCall_(function () {
    exerciseId = String(exerciseId || ''); changeId = String(changeId || '');
    if (!LoadScaleCore.idOk(exerciseId)) return { err: { code: 'VALIDATION', msg: 'Übung ungültig.' } };
    var ss = Api_ss_();
    /** @param {any[]} rows */
    var pick = function (rows) {
      if (!changeId) return { target: LoadScaleCore.latestActive(rows, exerciseId), cancelled: false };
      var hit = LoadScaleCore.allScales(rows).filter(function (x) { return x.exerciseId === exerciseId && x.changeId === changeId; })[0];
      return { target: hit || null, cancelled: !!(hit && hit.cancelled) };
    };
    var p0 = pick(ApiScale_rows_(ss));
    if (!p0.target) return { err: { code: 'NOT_FOUND', msg: 'Keine aktive Skalierung für diese Übung.' } };
    var info = function (t, saved, already) { return { exerciseId: exerciseId, changeId: t.changeId, date: t.date, factor: t.factor, saved: saved, already: already }; };
    if (confirm !== true) return { data: info(p0.target, false, p0.cancelled) };
    if (!changeId) return { err: { code: 'VALIDATION', msg: 'Zum Rückgängigmachen die Skalierung (changeId) angeben.' } };
    var out = ApiJobs_withLock_(function () {
      var p = pick(ApiScale_rows_(ss)); // re-read inside the lock: a parallel undo makes this one a no-op
      if (!p.target) return { err: { code: 'NOT_FOUND', msg: 'Skalierung nicht gefunden.' } };
      if (p.cancelled) return { already: p.target };
      var newest = LoadScaleCore.latestActive(ApiScale_rows_(ss), exerciseId);
      if (!newest || newest.changeId !== p.target.changeId) return { err: { code: 'STALE', msg: 'Es gibt inzwischen eine neuere Skalierung. Bitte neu laden und erneut prüfen.' } }; // cancelling an older scale under a newer one would corrupt the compounding
      ApiJobs_appendRow_(ss, 'ChangeLog', LoadScaleCore.undoRow(p.target, { nowIso: new Date().toISOString() }));
      return { done: p.target };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.already) return { data: info(out.already, false, true) };
    Api_bumpVersion_();
    Api_log_('INFO', 'maxLoadUndo', exerciseId + ' ' + out.done.changeId, { exerciseId: exerciseId, changeId: out.done.changeId });
    return { data: info(out.done, true, false) };
  }, 'maxLoadUndo');
}
