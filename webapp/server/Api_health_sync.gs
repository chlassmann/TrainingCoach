'use strict';
var API_HEALTH_SYNC_FLAG_WINDOW_ROWS = 2000;

function ApiHealthSync_rows_(ss) {
  var sh = ss && ss.getSheetByName ? ss.getSheetByName('DataQuality') : null;
  if (!sh) return [];
  return ApiJobs_readTable_(sh, API_HEALTH_SYNC_FLAG_WINDOW_ROWS).rows;
}

function api_healthFlags() {
  return Api_guardCall_(function () {
    var rows = ApiHealthSync_rows_(Api_ss_());
    return { data: { flags: HealthSyncCore.openFlags(rows), count: HealthSyncCore.openDayCount(rows) } };
  }, 'healthFlags');
}
