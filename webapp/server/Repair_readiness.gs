// D174 one-shot repair of the HISTORICAL Readiness rows (10.11.2026-01.12.2026: the app wrote neither Supersedes_ID nor
// Session_ID, so several rows per date stayed unchained). Run `repairReadinessDryRun` first (logs the plan, writes nothing),
// then `repairReadinessApply` once in the editor (no arguments). Idempotent: a second run plans and writes nothing.
// Written cells are ids read from the same sheet (machine-made, never free text) — registered in tests/write_paths_test.js.
function repairReadinessPlan_() {
  var ss = Api_ss_();
  var tz = ss.getSpreadsheetTimeZone();
  var fmtD = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var shRd = Api_sheet_(ss, 'Readiness');
  var rd = Api_readTail_(shRd, 5000);
  var se = Api_readTail_(Api_sheet_(ss, 'Sessions'), 5000);
  /** @param {any[]} rows @param {string[]} header @returns {Array<{id:string,date:string,sessionId:string,sup:string}>} */
  var readinessRows = rd.rows.map(function (r) {
    var o = { id: '', date: '', sessionId: '', sup: '' };
    rd.header.forEach(function (h, i) { if (h === 'Readiness_ID') o.id = String(r[i] || ''); else if (h === 'Session_ID') o.sessionId = String(r[i] || ''); else if (h === 'Supersedes_ID') o.sup = String(r[i] || ''); });
    try { o.date = Rules.isoDateCell(r[rd.header.indexOf('Date')], fmtD); } catch (e) { o.date = ''; }
    return o;
  });
  var sessionRows = se.rows.map(function (r) {
    var d = '';
    try { d = Rules.isoDateCell(r[se.header.indexOf('Date')], fmtD); } catch (e) { d = ''; }
    return { id: String(r[se.header.indexOf('Session_ID')] || ''), date: d };
  });
  var rowOf = {};
  readinessRows.forEach(function (o, i) { if (o.id && rowOf[o.id] === undefined) rowOf[o.id] = i + (rd.firstRow || 2); });
  return { sh: shRd, rowOf: rowOf, col: { sup: rd.header.indexOf('Supersedes_ID'), ses: rd.header.indexOf('Session_ID') },
    plan: RepairCore.planReadinessRepair(readinessRows, sessionRows) };
}

/** Editor entry (dry run): logs the repair plan, writes nothing. */
function repairReadinessDryRun() {
  var p = repairReadinessPlan_();
  var m = 'Readiness-Reparatur (Dry Run, schreibt nichts): ' + p.plan.chained + 'x Supersedes_ID setzen, ' + p.plan.backfilled + 'x Session_ID nachtragen, '
    + Object.keys(p.plan.byId).length + ' Zeilen betroffen. Danach repairReadinessApply fuer den Schreiblauf.';
  Logger.log(m);
  return m;
}

/** Editor entry: applies the plan (idempotent: a second run writes nothing). */
function repairReadinessApply() {
  var p = repairReadinessPlan_();
  var n = 0;
  Object.keys(p.plan.byId).forEach(function (id) {
    var fix = p.plan.byId[id], row = p.rowOf[id];
    if (!row) return;
    if (fix.sup !== undefined && p.col.sup >= 0) { p.sh.getRange(row, p.col.sup + 1).setValue(fix.sup); n++; }
    if (fix.sessionId !== undefined && p.col.ses >= 0) { p.sh.getRange(row, p.col.ses + 1).setValue(fix.sessionId); n++; }
  });
  var m = 'Readiness-Reparatur: ' + n + ' Zellen geschrieben (' + p.plan.chained + 'x Supersedes_ID verkettet, ' + p.plan.backfilled + 'x Session_ID nachgetragen).'
    + (n ? '' : ' Nichts zu tun (schon repariert oder leer).');
  Api_log_('INFO', 'repairReadiness', m, {});
  Logger.log(m);
  return m;
}
