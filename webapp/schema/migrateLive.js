// @ts-nocheck (Apps Script globals: SpreadsheetApp, LockService, Logger; same as the other kit files, which tsc never reaches)
/**
 * Live-sheet column migration (D114 PlanSessions.Cue, D115 Exercises.Movement_Pattern, BodyMetrics day columns). The CSV import never
 * changes existing headers or rows, so a live sheet needs these steps once. Appended to createSchema.js by build_kit.js; LIVE_MIGRATION_JSON
 * (values from docs/webapp/handoff/upload/*.tsv, themselves generated from the seed by migration/make_upload_files.py) is embedded there.
 * Pure parts (planLiveColumns_, planLiveHeaders_, runs_) run in Node; liveMigrate_ is tested against a fake sheet (tests/migrate_live_test.js).
 * Editor entries: migrateLiveDryRun, migrateLiveApply. Idempotent: a second run plans nothing. Only the cells that change are written;
 * a non-empty value that differs from the seed is never overwritten (reported as edited). Do not use the app while it runs.
 */

/** Values come from the seed (machine-made), so a leading formula character is refused, never silently neutralised. */
function formulaUnsafe_(v) { return /^[=+\-@]/.test(String(v)); }

/** Contiguous runs of row indexes: [0,1,2,5] -> [[0,3],[5,1]] (start, length). */
function runs_(idx) {
  var out = [];
  idx.slice().sort(function (a, b) { return a - b; }).forEach(function (i) {
    var last = out[out.length - 1];
    if (last && last[0] + last[1] === i) last[1]++; else out.push([i, 1]);
  });
  return out;
}

/**
 * Plan for one tab with a dropped / inserted / filled column.
 * @param {string[]} header trimmed row-1 cells
 * @param {any[][]} rows data rows (row 2 on)
 * @param {any} spec {tab, drop, add, key, seedKeys, fillByKey(key, current row by header name) -> {set: {Column: newValue}, edited}}
 * @returns {any} {tab, errors, drop, dropped_values, add, changes: {Column: [{row, value}]}, changed_rows, skipped_edited, missing_keys}
 */
function planLiveColumns_(header, rows, spec) {
  var errors = [], idx = {};
  header.forEach(function (h, i) { if (h !== '' && !(h in idx)) idx[h] = i; });
  if (!(spec.key in idx)) errors.push(spec.tab + ': key column ' + spec.key + ' missing');
  if (!(spec.add in idx) && !('Rev' in idx)) errors.push(spec.tab + ': column Rev missing, cannot insert ' + spec.add + ' before it');
  var dropped = spec.drop.filter(function (n) { return n in idx; });
  var out = { tab: spec.tab, errors: errors, drop: dropped, dropped_values: 0, add: (spec.add in idx) ? null : spec.add, changes: {}, changed_rows: 0, skipped_edited: [], missing_keys: [] };
  if (errors.length) return out;
  dropped.forEach(function (n) { rows.forEach(function (r) { if (r[idx[n]] !== '' && r[idx[n]] != null) out.dropped_values++; }); });
  var seen = {};
  rows.forEach(function (r, ri) {
    var key = String(r[idx[spec.key]]).trim();
    if (key === '') return;
    seen[key] = true;
    var cur = {};
    Object.keys(idx).forEach(function (n) { cur[n] = r[idx[n]]; });
    var res = spec.fillByKey(key, cur);
    if (res.edited) out.skipped_edited.push(key);
    var wrote = false;
    Object.keys(res.set).forEach(function (col) {
      if (formulaUnsafe_(res.set[col])) { errors.push(spec.tab + ' ' + key + ': value for ' + col + ' starts with a formula character, refused'); return; }
      (out.changes[col] = out.changes[col] || []).push({ row: ri, value: res.set[col] });
      wrote = true;
    });
    if (wrote) out.changed_rows++;
  });
  out.missing_keys = spec.seedKeys.filter(function (k) { return !seen[k]; });
  return out;
}

/** Exercises: Movement_Pattern from the seed map, only into empty cells. @param {Record<string,string>} map */
function liveExercisesSpec_(map) {
  return { tab: 'Exercises', drop: ['Pull_Pattern', 'Overhead_Triceps'], add: 'Movement_Pattern', key: 'Exercise_ID', seedKeys: Object.keys(map), fillByKey: function (key, cur) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) return { set: {} };
    var have = String(cur.Movement_Pattern === undefined ? '' : cur.Movement_Pattern).trim();
    if (have === '') { var s = {}; s.Movement_Pattern = map[key]; return { set: s }; }
    return { set: {}, edited: have !== map[key] };
  } };
}

/**
 * PlanSessions: Notes -> Cue + new Notes, only where the live Notes still equal the seed text (original or already migrated).
 * An empty Cue is filled when the seed has one; a Cue that is already set is never overwritten.
 * @param {Record<string,{orig:string,cue:string,notes:string}>} map
 */
function livePlanSessionsSpec_(map) {
  return { tab: 'PlanSessions', drop: [], add: 'Cue', key: 'Plan_Item_ID', seedKeys: Object.keys(map), fillByKey: function (key, cur) {
    if (!Object.prototype.hasOwnProperty.call(map, key)) return { set: {} };
    var m = map[key], notes = String(cur.Notes === undefined ? '' : cur.Notes), cue = String(cur.Cue === undefined ? '' : cur.Cue);
    if (notes !== m.orig && notes !== m.notes) return { set: {}, edited: true };
    var s = {};
    if (notes !== m.notes) s.Notes = m.notes;
    if (cue === '' && m.cue !== '') s.Cue = m.cue;
    return { set: s };
  } };
}

/**
 * BodyMetrics header cells after Op_ID.
 * @param {string[]} header row-1 cells (trimmed)
 * @param {string[]} names headers to place directly after Op_ID
 * @returns {{errors:string[], write:{col:number,name:string}[]}} col is 1-based
 */
function planLiveHeaders_(header, names) {
  var op = header.indexOf('Op_ID'), errors = [], write = [];
  if (op < 0) return { errors: ['BodyMetrics: Op_ID missing'], write: [] };
  names.forEach(function (n, i) {
    var have = String(header[op + 1 + i] === undefined ? '' : header[op + 1 + i]).trim();
    if (have === n) return;
    if (have === '') write.push({ col: op + 2 + i, name: n });
    else errors.push('BodyMetrics: column ' + (op + 2 + i) + ' holds "' + have + '", expected "' + n + '"');
  });
  return { errors: errors, write: write };
}

function trimRow_(vals) { return vals.map(function (h) { return String(h).trim(); }); }

/** @param {{dryRun:(boolean|undefined)}=} opts */
function liveMigrate_(opts) {
  var dryRun = !!(opts && opts.dryRun);
  var data = JSON.parse(LIVE_MIGRATION_JSON);
  var ssId = PropertiesService.getScriptProperties().getProperty('TEST_SS_ID');
  if (!ssId) throw new Error('No sheet: set the script property TEST_SS_ID to the live sheet id (same as for importApply)');
  var ss = SpreadsheetApp.openById(ssId);
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var report = { dryRun: dryRun, tabs: {}, errors: [] };
    var plans = [];
    [liveExercisesSpec_(data.movement), livePlanSessionsSpec_(data.cue)].forEach(function (spec) {
      var sh = ss.getSheetByName(spec.tab);
      if (!sh) { report.errors.push(spec.tab + ': tab missing'); return; }
      var lc = sh.getLastColumn(), lr = sh.getLastRow();
      var header = trimRow_(sh.getRange(1, 1, 1, lc).getValues()[0]);
      var rows = lr > 1 ? sh.getRange(2, 1, lr - 1, lc).getValues() : [];
      var p = planLiveColumns_(header, rows, spec);
      plans.push({ sh: sh, plan: p, header: header });
      report.errors = report.errors.concat(p.errors);
    });
    var bm = ss.getSheetByName('BodyMetrics'), hp = null, existingDates = 0;
    if (!bm) report.errors.push('BodyMetrics: tab missing');
    else {
      var bmHeader = trimRow_(bm.getRange(1, 1, 1, Math.max(bm.getLastColumn(), 1)).getValues()[0]);
      hp = planLiveHeaders_(bmHeader, data.bodyHeaders);
      report.errors = report.errors.concat(hp.errors);
      var mdc = bmHeader.indexOf('Measure_Date');
      if (mdc >= 0 && bm.getLastRow() > 1) {
        bm.getRange(2, mdc + 1, bm.getLastRow() - 1, 1).getValues().forEach(function (r) { if (r[0] instanceof Date) existingDates++; });
      }
    }
    plans.forEach(function (x) {
      if (x.plan.dropped_values > 0 && !(opts && opts.allowDrop)) report.errors.push(x.plan.tab + ': ' + x.plan.dropped_values + ' value(s) in the old columns ' + x.plan.drop.join('/') + ' would be deleted; if that is fine run migrateLiveApplyDroppingOldColumns');
    });
    if (!report.errors.length && !dryRun) {
      plans.forEach(function (x) {
        var sh = x.sh, p = x.plan, hdr = x.header; // hdr is kept in step with the sheet in memory (no re-reads)
        p.drop.forEach(function (n) { var c = hdr.indexOf(n); sh.deleteColumn(c + 1); hdr.splice(c, 1); });
        if (p.add) {
          var rev = hdr.indexOf('Rev');
          sh.insertColumnBefore(rev + 1);
          sh.getRange(1, rev + 1).setValue(p.add);
          hdr.splice(rev, 0, p.add);
        }
        Object.keys(p.changes).forEach(function (col) {
          var c = hdr.indexOf(col) + 1, list = p.changes[col].slice().sort(function (a, b) { return a.row - b.row; });
          runs_(list.map(function (ch) { return ch.row; })).forEach(function (run) {
            var vals = list.filter(function (ch) { return ch.row >= run[0] && ch.row < run[0] + run[1]; }).map(function (ch) { return [ch.value]; });
            sh.getRange(run[0] + 2, c, run[1], 1).setNumberFormat('@').setValues(vals);
          });
        });
      });
      if (hp) hp.write.forEach(function (w) {
        if (bm.getMaxColumns() < w.col) bm.insertColumnsAfter(bm.getMaxColumns(), w.col - bm.getMaxColumns());
        bm.getRange(1, w.col).setValue(w.name);
      });
      if (bm) {
        var mdCol = trimRow_(bm.getRange(1, 1, 1, bm.getLastColumn()).getValues()[0]).indexOf('Measure_Date');
        if (mdCol >= 0 && bm.getLastRow() > 1) { // empty existing cells too (a later paste of ISO dates would become a Date); filled ones stay as they are
          var emptyRows = [];
          bm.getRange(2, mdCol + 1, bm.getLastRow() - 1, 1).getValues().forEach(function (r, i) { if (r[0] === '') emptyRows.push(i); });
          runs_(emptyRows).forEach(function (run) { bm.getRange(run[0] + 2, mdCol + 1, run[1], 1).setNumberFormat('@'); });
        }
        // plain text for the empty rows below the data (German locale turns 2026-11-15 into a date); existing cells stay as they are
        if (mdCol >= 0 && bm.getMaxRows() > bm.getLastRow()) bm.getRange(bm.getLastRow() + 1, mdCol + 1, bm.getMaxRows() - bm.getLastRow(), 1).setNumberFormat('@');
      }
      SpreadsheetApp.flush();
    }
    plans.forEach(function (x) {
      var p = x.plan;
      report.tabs[p.tab] = { insert_column: p.add, drop_columns: p.drop, dropped_values: p.dropped_values, rows_changed: p.changed_rows,
        edited_rows_kept: p.skipped_edited, seed_ids_not_in_sheet: p.missing_keys.slice(0, 20), seed_ids_not_in_sheet_count: p.missing_keys.length,
        cells_written: Object.keys(p.changes).reduce(function (n, c) { return n + p.changes[c].length; }, 0) };
    });
    report.tabs.BodyMetrics = { header_cells_to_write: hp ? hp.write.map(function (w) { return w.name; }) : [], measure_date_cells_that_are_dates: existingDates };
    if (!dryRun && !report.errors.length) {
      var s = ensureSchema(ssId, JSON.parse(SCHEMA_JSON), { dryRun: true });
      report.schema_check = { planned: s.planned, errors: s.errors, diffs: s.diffs };
    }
    Logger.log(JSON.stringify(report, null, 1));
    return report;
  } finally { lock.releaseLock(); }
}

/** Editor entries (no arguments). Run migrateLiveDryRun first, read the log, then migrateLiveApply; a second apply must report no changes. */
function migrateLiveDryRun() { return liveMigrate_({ dryRun: true }); }
function migrateLiveApply() { return liveMigrate_({}); }
/** Same, but accepts that values in the old Pull_Pattern / Overhead_Triceps columns are deleted (the dry run log shows how many). */
function migrateLiveApplyDroppingOldColumns() { return liveMigrate_({ allowDrop: true }); }

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { planLiveColumns_: planLiveColumns_, liveExercisesSpec_: liveExercisesSpec_, livePlanSessionsSpec_: livePlanSessionsSpec_, planLiveHeaders_: planLiveHeaders_,
    runs_: runs_, liveMigrate_: liveMigrate_ };
}
