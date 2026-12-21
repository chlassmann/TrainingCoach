'use strict';
function ApiHealthSync_rows_(ss) {
  var sh = ss && ss.getSheetByName ? ss.getSheetByName('DataQuality') : null;
  if (!sh) return [];
  var header = Api_header_(sh);
  var keyCol = header.indexOf('DQ_ID');
  if (keyCol < 0 || typeof sh.createTextFinder !== 'function') return [];
  var ranges = sh.createTextFinder('DQ-HS-').matchEntireCell(false).findAll();
  var rowNumbers = {};
  ranges.forEach(function (range) {
    if (range.getColumn() === keyCol + 1) rowNumbers[String(range.getRow())] = true;
  });
  return Object.keys(rowNumbers).map(function (key) { return Number(key); }).sort(function (a, b) { return a - b; }).map(function (rowNumber) {
    var values = sh.getRange(rowNumber, 1, 1, header.length).getValues()[0];
    var row = {};
    header.forEach(function (name, index) { row[name] = ApiJobs_cell_(values[index]); });
    return row;
  });
}

function ApiHealthSync_latestJob_(ss) {
  var latest = null;
  ApiJobs_readJobs_(ss).forEach(function (job) { if (String(job.Type || '') === 'health_sync') latest = job; });
  return HealthSyncCore.jobStatus(latest);
}

function api_healthFlags() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var rows = ApiHealthSync_rows_(ss);
    return { data: { flags: HealthSyncCore.openFlags(rows), count: HealthSyncCore.openDayCount(rows), sync: ApiHealthSync_latestJob_(ss) } };
  }, 'healthFlags');
}
