// P5 one-way export to the legacy CSV shape (docs/webapp/08-migration-plan.md P5, MIG-50/51). Pure logic: LegacyExportCore (legacy_export_core.js).
// Editor entry, deliberately NOT named api_*/no trailing underscore: per P22 every public web endpoint is either an api_* client function or a fixed-argument editor entry; export_legacy_csv is the latter (run it from the Apps Script editor). It WRITES A NEW FILE app_export_<yyyy-MM-dd>.csv into
// Drive folder exports/ (script property EXPORT_FOLDER_ID, else the folder `exports` next to the Sheet's `db/` folder) and never touches training_log.csv.
// The user copies the file to data/export/ in the repo; the comparison runs tools/training_tools.py on a scratch union (docs/webapp/handoff/p5-legacy-export-user-checks.md).
// UNVERIFIED in Apps Script (needs a real Sheet + Drive, scope https://www.googleapis.com/auth/drive in appsscript.json).
var EXPORT_SETS_WINDOW_ROWS = 4000; // same bounded window as api_weekHistory; older weeks stay in the archive (exports/Sets_<month>.csv)

/** @returns {GoogleAppsScript.Drive.Folder} */
function ExportLegacy_folder_(ss) {
  var id = PropertiesService.getScriptProperties().getProperty('EXPORT_FOLDER_ID');
  if (id) return DriveApp.getFolderById(id);
  var parents = DriveApp.getFileById(ss.getId()).getParents(); // Trainingscoach/db/ -> Trainingscoach/
  while (parents.hasNext()) {
    var up = parents.next().getParents();
    while (up.hasNext()) {
      var hit = up.next().getFoldersByName('exports');
      if (hit.hasNext()) return hit.next();
    }
  }
  throw new Error('Drive folder "exports" not found next to the Sheet folder: set script property EXPORT_FOLDER_ID');
}

/** Lowercase keywords of legacy/exercise_map.csv (Drive copy, MIG import); undefined when the copy is missing (the export then skips the mapping check and says so). */
function ExportLegacy_keywords_(exportsFolder) {
  var parents = exportsFolder.getParents();
  while (parents.hasNext()) {
    var legacy = parents.next().getFoldersByName('legacy');
    if (!legacy.hasNext()) continue;
    var files = legacy.next().getFilesByName('exercise_map.csv');
    if (!files.hasNext()) continue;
    return Utilities.parseCsv(files.next().getBlob().getDataAsString('UTF-8')).slice(1).map(function (r) { return String(r[0] || '').trim().toLowerCase(); }).filter(Boolean);
  }
  return undefined;
}

/** Editor entry: writes exports/app_export_<today>.csv from the live Sets rows. Returns {file, rows, warnings}. A second run the same day writes app_export_<date>_2.csv, never overwrites. */
function export_legacy_csv() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var skippedRows = 0;
    var read = function (name, max) {
      var t = Api_readTail_(Api_sheet_(ss, name), max);
      if (!t.header.length) return [];
      var out = [];
      Rules.tableObjects(t).forEach(function (r) {
        try { if (r.Date !== undefined) r.Date = Rules.isoDateCell(r.Date, fmt); out.push(r); } catch (e) { skippedRows++; /* unreadable date: row skipped, never fails the whole read; reported below */ }
      });
      return out;
    };
    var folder = ExportLegacy_folder_(ss);
    var keywords = ExportLegacy_keywords_(folder);
    var res = LegacyExportCore.legacyExport({
      sets: read('Sets', EXPORT_SETS_WINDOW_ROWS), sessions: read('Sessions', EXPORT_SETS_WINDOW_ROWS), exercises: read('Exercises', 1000), gyms: read('Gyms', 200),
      readiness: read('Readiness', 1000), keywords: keywords,
    });
    var today = fmt(new Date());
    var name = LegacyExportCore.fileName(today);
    var base = name, n = 1;
    while (folder.getFilesByName(name).hasNext()) name = base.replace(/\.csv$/, '_' + (++n) + '.csv'); // never overwrite or duplicate an earlier export
    folder.createFile(name, res.csv, 'text/csv');
    var warnings = res.warnings.slice();
    if (skippedRows) warnings.push(skippedRows + ' Zeile(n) mit unlesbarem Datum übersprungen; betroffene Sätze fehlen im Export, in der Tabelle prüfen.');
    warnings.push('Lesefenster: letzte ' + EXPORT_SETS_WINDOW_ROWS + ' Sets-Zeilen; die älteste Einheit kann unvollständig sein, vor dem Zusammenführen prüfen.');
    if (!keywords) warnings.push('legacy/exercise_map.csv nicht in Drive gefunden: Namensprüfung übersprungen (tools/training_tools.py unmapped danach selbst ausführen)');
    return { data: { file: name, rows: res.count, warnings: warnings } };
  }, 'exportLegacyCsv');
}
