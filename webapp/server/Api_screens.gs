// MIG-32 Apps Script adapter for the Woche / Körper screens (read ops). Pure logic: ScreensCore (screens_core.js). All helpers start with ApiScreens_.
// Reuses Api.gs helpers (guard, Api_ss_, Api_sheet_, Api_readTail_, ...; one shared Apps Script global scope). Client functions: api_weekVolume, api_bodyState.
var API_SCREENS_BODY_WINDOW_ROWS = 400; // BodyMetrics: ~1 row per week plus one per save (D120: a save merges into the stored week, so the week must be readable; see outOfWindow)

/**
 * Woche data (SCR-03, FN-14 subset). Same inputs and the same Rules.volumeWeek call as the MIG-23 cross check (Sets window, natural Fri-Thu week),
 * so the numbers equal the oracle for the current week. Reads live from the Sheet (no bootstrap cache): right after logging the numbers are current.
 * @param {string} sessionDate ISO yyyy-mm-dd ("today" of the client; any day of the wanted week)
 */
function api_weekVolume(sessionDate) {
  return guard(function () {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(sessionDate))) return { err: { code: 'VALIDATION', msg: 'Datum muss JJJJ-MM-TT sein.' } };
    var ss = Api_ss_();
    var tz = ss.getSpreadsheetTimeZone();
    var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
    var tables = {
      Sets: Api_readTail_(Api_sheet_(ss, 'Sets'), API_SETS_WINDOW_ROWS),
      ExerciseAlias: Api_readTail_(Api_sheet_(ss, 'ExerciseAlias'), 2000),
      ExerciseMuscle: Api_readTail_(Api_sheet_(ss, 'ExerciseMuscle'), 3000),
      RuleParams: Api_readTail_(Api_sheet_(ss, 'RuleParams'), 500)
    };
    var vi = Rules.buildVolumeInput(tables, { formatDate: fmt });
    var groups = ApiScreens_muscleGroups_(ss);
    if (!groups.length) return { err: { code: 'CONFIG_MISSING', msg: 'MuscleGroups-Tab fehlt oder ist leer – bitte migration/out/MuscleGroups.csv importieren.' } };
    var params = {};
    Object.keys(vi.params).forEach(function (k) { params[k] = vi.params[k]; });
    params.core_groups = groups.filter(function (g) { return g.Core === true || String(g.Core).toUpperCase() === 'TRUE'; }).map(function (g) { return g.Muscle; });
    var weekStart = Rules.weekOf(sessionDate);
    var vw = Rules.volumeWeek({ rows: vi.rows, aliasMap: vi.aliasMap, exerciseMap: vi.exerciseMap, weekStart: weekStart }, params);
    return { data: ScreensCore.weekVolumeView({ volume: vw, params: vi.params, groups: groups, weekStart: weekStart, asOf: sessionDate }) };
  }, 'weekVolume');
}

/**
 * Körper data (SCR-05): the package of `weekStart` (to prefill after a reload), the previous week and up to 8 weeks of history.
 * @param {string} weekStart ISO Friday (any ISO date is normalised to its Friday)
 */
function api_bodyState(weekStart) {
  return guard(function () {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart))) return { err: { code: 'VALIDATION', msg: 'Datum muss JJJJ-MM-TT sein.' } };
    return { data: ApiScreens_bodyState_(Api_ss_(), Rules.weekOf(weekStart)) };
  }, 'bodyState');
}

/**
 * Also the state the orchestrator passes to ScreensCore.planBodyWeek inside api_batchWrite (inside the lock, read live, never cached).
 * @returns {{current:object|null, prev:object|null, currentMetricId:string|null, prevWeekLastWeight:number|null, prevMean:number|null, history:object[]}}
 */
function ApiScreens_bodyState_(ss, weekStart) {
  var tz = ss.getSpreadsheetTimeZone();
  var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
  var t = Api_readTail_(Api_sheet_(ss, 'BodyMetrics'), API_SCREENS_BODY_WINDOW_ROWS);
  var rows = t.header.length ? Rules.tableObjects(t).map(function (r) {
    r.Week_Start = Rules.isoDateCell(r.Week_Start, fmt);
    if (r.Measure_Date) r.Measure_Date = Rules.isoDateCell(r.Measure_Date, fmt);
    return r;
  }) : [];
  var st = ScreensCore.bodyState(ScreensCore.latestBodyWeeks(rows), weekStart);
  // a full window with no row of this week: older rows may exist beyond it, a per-day merge onto "nothing" would hide them -> planBodyWeek rejects instead of guessing
  if (!st.current && t.rows.length >= API_SCREENS_BODY_WINDOW_ROWS) { // only a week OLDER than everything read is unsafe; a new week (newer than the oldest read week) has no older row
    var oldest = rows.reduce(function (m, r) { var w = String(r.Week_Start || ''); return w && (!m || w < m) ? w : m; }, '');
    if (!oldest || weekStart < oldest) st.outOfWindow = true;
  }
  return st;
}

/** MuscleGroups rows ({Muscle, Name_DE, Core, Display_Order}) — the only source of the group names; empty array = CONFIG_MISSING in api_weekVolume (no code fallback). */
function ApiScreens_muscleGroups_(ss) {
  var sh = ss.getSheetByName('MuscleGroups');
  if (!sh) return [];
  var t = Api_readTail_(sh, 100);
  return t.header.length ? Rules.tableObjects(t) : [];
}

/** Editor entry (the editor shows no return values): select screensLog, Run, read the execution log. */
function screensLog() {
  var d = new Date();
  var today = Utilities.formatDate(d, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  Logger.log(JSON.stringify({ week: api_weekVolume(today), body: api_bodyState(today) }));
}
