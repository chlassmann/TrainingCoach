// Catalog review load (migration/catalog_review/Uebungskatalog_final_v2.xlsx). EDITOR-ONLY function, run via `clasp run catalogReviewLoad` as the
// sheet owner: upserts Exercises rows by Exercise_ID (new ids appended, existing rows keep their Rev history and only get missing fields filled),
// appends ExerciseMuscle rows (dedup by Exercise_ID+Muscle+Role), appends ExerciseAlias rows (dedup by Alias_Norm). Idempotent: a second run changes nothing.
// Merged-away old ids are NOT deleted; their names live on as ExerciseAlias entries so existing Sets/plan rows keep counting.
function catalogReviewLoad() {
  var ss = SpreadsheetApp.getActive();
  var data = CATALOG_REVIEW_DATA;
  var log = [];
  var now = new Date().toISOString();

  var upsertTab = function (tabName, keyCol, rows, fill) {
    var sh = ss.getSheetByName(tabName);
    if (!sh) { sh = ss.insertSheet(tabName); }
    var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    var idx = {}; header.forEach(function (h, i) { idx[h] = i; });
    var existing = {};
    if (sh.getLastRow() > 1) {
      var vals = sh.getRange(2, 1, sh.getLastRow() - 1, header.length).getValues();
      vals.forEach(function (r) { if (r[idx[keyCol]]) existing[String(r[idx[keyCol]])] = true; });
    }
    var appended = 0, skipped = 0;
    rows.forEach(function (row) {
      var key = String(row[0] === undefined ? '' : row[0]);
      if (!key) { skipped++; return; }
      if (existing[key]) { skipped++; return; }
      var out = header.map(function (h) { return fill[h] !== undefined ? fill[h] : ''; });
      out[idx[keyCol]] = key;
      if (fill.__row) Object.keys(fill.__row).forEach(function (h) { if (idx[h] !== undefined && fill.__row[h] !== undefined && fill.__row[h] !== null) out[idx[h]] = fill.__row[h]; });
      sh.appendRow(out); appended++;
    });
    log.push(tabName + ': +' + appended + ' uebergehen ' + skipped);
  };

  // Exercises: header order of the sheet is authoritative; map by column name from the review workbook
  var exCols = ['Exercise_ID', 'Name_Canonical', 'Name_DE', 'Equipment_Type', 'Movement_Pattern', 'Mapping_Status'];
  var exRows = data.exercises.map(function (r) {
    return { Exercise_ID: r[0], Name_Canonical: r[1], Name_DE: r[2], Equipment_Type: r[3], Movement_Pattern: r[4], Mapping_Status: r[5] || 'mapped' };
  });
  var shEx = ss.getSheetByName('Exercises');
  var hdrEx = shEx.getRange(1, 1, 1, shEx.getLastColumn()).getValues()[0].map(String);
  var iEx = {}; hdrEx.forEach(function (h, i) { iEx[h] = i; });
  var existEx = {};
  if (shEx.getLastRow() > 1) shEx.getRange(2, 1, shEx.getLastRow() - 1, hdrEx.length).getValues().forEach(function (r) { if (r[iEx['Exercise_ID']]) existEx[String(r[iEx['Exercise_ID']])] = true; });
  var added = 0, skipped = 0;
  exRows.forEach(function (r) {
    if (existEx[r.Exercise_ID]) { skipped++; return; }
    var out = hdrEx.map(function (h) {
      if (h === 'Exercise_ID') return r.Exercise_ID;
      if (h === 'Name_Canonical') return r.Name_Canonical;
      if (h === 'Name_DE') return r.Name_DE;
      if (h === 'Equipment_Type') return r.Equipment_Type;
      if (h === 'Movement_Pattern') return r.Movement_Pattern;
      if (h === 'Mapping_Status') return r.Mapping_Status;
      if (h === 'Created_At') return now.slice(0, 10);
      if (h === 'Created_By') return 'user';
      if (h === 'Rev') return 1;
      return '';
    });
    shEx.appendRow(out); added++;
  });
  log.push('Exercises: +' + added + ' uebergehen ' + skipped);

  // ExerciseMuscle: dedup by Exercise_ID|Muscle|Role
  upsertTab('ExerciseMuscle', 'Exercise_ID', [], {});
  var shM = ss.getSheetByName('ExerciseMuscle');
  var hdrM = shM.getRange(1, 1, 1, shM.getLastColumn()).getValues()[0].map(String);
  var iM = {}; hdrM.forEach(function (h, i) { iM[h] = i; });
  var existM = {};
  if (shM.getLastRow() > 1) shM.getRange(2, 1, shM.getLastRow() - 1, hdrM.length).getValues().forEach(function (r) { existM[r[iM['Exercise_ID']] + '|' + r[iM['Muscle']] + '|' + r[iM['Role']]] = true; });
  var addM = 0, skipM = 0;
  data.muscles.forEach(function (r) {
    var key = r[0] + '|' + r[1] + '|' + r[2];
    if (existM[key]) { skipM++; return; }
    var out = hdrM.map(function (h) {
      if (h === 'Exercise_ID') return r[0]; if (h === 'Muscle') return r[1]; if (h === 'Role') return r[2];
      if (h === 'Confirmed_At') return now; if (h === 'Rev') return 1; return '';
    });
    shM.appendRow(out); addM++;
  });
  log.push('ExerciseMuscle: +' + addM + ' uebergehen ' + skipM);

  // ExerciseAlias: dedup by Alias_Norm
  var shA = ss.getSheetByName('ExerciseAlias');
  var hdrA = shA.getRange(1, 1, 1, shA.getLastColumn()).getValues()[0].map(String);
  var iA = {}; hdrA.forEach(function (h, i) { iA[h] = i; });
  var existA = {};
  if (shA.getLastRow() > 1) shA.getRange(2, 1, shA.getLastRow() - 1, hdrA.length).getValues().forEach(function (r) { if (r[iA['Alias_Norm']]) existA[String(r[iA['Alias_Norm']]).toLowerCase()] = true; });
  var addA = 0, skipA = 0;
  data.aliases.forEach(function (r) {
    var key = String(r[0] || '').toLowerCase();
    if (!key || existA[key]) { skipA++; return; }
    var out = hdrA.map(function (h) {
      if (h === 'Alias_Norm') return r[0]; if (h === 'Exercise_ID') return r[1]; if (h === 'Source') return r[2] || 'catalog_review';
      if (h === 'Created_At') return now; if (h === 'Rev') return 1; return '';
    });
    shA.appendRow(out); addA++;
  });
  log.push('ExerciseAlias: +' + addA + ' uebergehen ' + skipA);

  // EquipmentCatalog: upsert by Equipment_ID (header row of the CSV is data.equipment[0]); existing ids are skipped, new appended with Active/Rev defaults
  var eqRows = data.equipment || [];
  var eqHdr = eqRows[0] || [];
  var shE = ss.getSheetByName('EquipmentCatalog');
  if (!shE) shE = ss.insertSheet('EquipmentCatalog');
  var hdrE = shE.getRange(1, 1, 1, shE.getLastColumn()).getValues()[0].map(String);
  var iE = {}; hdrE.forEach(function (h, i) { iE[h] = i; });
  var col = {}; eqHdr.forEach(function (h, i) { col[h] = i; });
  var existE = {};
  if (shE.getLastRow() > 1) shE.getRange(2, 1, shE.getLastRow() - 1, hdrE.length).getValues().forEach(function (r) { if (r[iE['Equipment_ID']]) existE[String(r[iE['Equipment_ID']])] = true; });
  var addE = 0, skipE = 0;
  eqRows.slice(1).forEach(function (r) {
    var id = String(r[col['Equipment_ID']] || '');
    if (!id || existE[id]) { skipE++; return; }
    var out = hdrE.map(function (h) {
      var v = col[h] !== undefined ? r[col[h]] : '';
      if (h === 'Active' && (v === '' || v == null)) return 'TRUE';
      if (h === 'Rev' && (v === '' || v == null)) return 1;
      return v === undefined || v === null ? '' : v;
    });
    shE.appendRow(out); addE++;
  });
  log.push('EquipmentCatalog: +' + addE + ' uebergehen ' + skipE);

  var msg = 'catalogReviewLoad: ' + log.join(' | ');
  Logger.log(msg);
  try { Api_log_('INFO', 'catalogReviewLoad', msg, {}); } catch (e) {}
  try { Api_bumpVersion_(); } catch (e) {}
  return msg;
}

