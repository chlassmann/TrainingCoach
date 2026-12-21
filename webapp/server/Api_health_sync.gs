'use strict';
var API_HEALTH_SYNC_FLAG_WINDOW_ROWS = 2000;

function ApiHealthSync_rows_(ss) {
  var sh = ss && ss.getSheetByName ? ss.getSheetByName('DataQuality') : null;
  if (!sh) return [];
  return ApiJobs_readTable_(sh, API_HEALTH_SYNC_FLAG_WINDOW_ROWS).rows;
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
