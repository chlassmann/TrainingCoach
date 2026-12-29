// E-10 outlook editor (D139/D140/D143): per-day outlook rows in TAB-35 OutlookDays. I/O ONLY: all rules are OutlookCore (outlook_core.js -> dist/OutlookCore.gs).
// Reuses Api.gs (Api_guardCall_, Api_ss_, Api_sheet_, Api_readTail_, Api_log_, Api_bumpVersion_, Api_params_) and Api_jobs.gs (ApiJobs_withLock_, ApiJobs_readTable_, ApiJobs_appendRows_, ApiJobs_cell_).
// All helpers start with ApiOut_ (one shared Apps Script global scope).
//
// LOCKING: validate + ChangeLog + OutlookDays writes are ONE script-lock section. ChangeLog is written FIRST with the opId-derived
// Change_ID, so a crash after it replays from the stored after-state (idempotent by opId, same pattern as api_saveConfig).
// baseRev = the highest Rev the client saw in api_getOutlook (tab-level optimistic lock; stale -> STALE_REV, nothing written).
var API_OUT_WINDOW_ROWS = 800;   // OutlookDays full read window (small tab: ~1 row/day; never a tail-truncated read, older rows are history)
var API_OUT_CHANGELOG_ROWS = 400;
var API_OUT_MAX_RANGE_DAYS = 62; // api_getOutlook range limit
var API_OUT_SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'FBPush', 'FBPull', 'Lower', 'Gaps', 'Other']; // TAB-11/TAB-35 Session_Type enum

/** @param {string[]} header @param {any[]} row @returns {any} */
function ApiOut_obj_(header, row) {
  var o = {};
  header.forEach(function (h, i) { o[h] = row[i]; });
  return o;
}

/** Config flag outlook_enabled — STRICT: a missing key throws CONFIG_MISSING (no default TRUE); only the value FALSE disables saving. @param {any} ss @returns {boolean} */
function ApiOut_enabled_(ss) {
  return Api_configRequired_(ss, 'outlook_enabled').toUpperCase() !== 'FALSE';
}

/** Active gym ids from the Gyms tab (TAB-04). @param {any} ss @returns {string[]} */
function ApiOut_gyms_(ss) {
  var sh = ss.getSheetByName('Gyms');
  if (!sh) return [];
  var t = ApiJobs_readTable_(sh, 200);
  /** @type {string[]} */ var out = [];
  t.rows.forEach(function (r) {
    if (String(r.Active).toUpperCase() === 'TRUE' || String(r.Active).trim() === '1') out.push(String(r.Gym_ID).trim());
  });
  return out;
}

/** Full OutlookDays table (never tail-truncated: history rows matter for the baseRev check). @param {any} ss */
function ApiOut_table_(ss) {
  var sh = Api_sheet_(ss, 'OutlookDays');
  return ApiJobs_readTable_(sh, Math.max(sh.getLastRow(), 1));
}

/** Highest Rev in the OutlookDays tab (0 when empty) = the tab-level baseRev. */
function ApiOut_maxRev_(t) {
  var max = 0;
  t.rows.forEach(function (r) { var n = OutlookCore.revOf(r.Rev); if (n > max) max = n; });
  return max;
}

/**
 * Rewrite existing OutlookDays rows in blocks (every cell through ApiCore.safeText, text format) and append new rows as one batch.
 * Caller holds the lock. @returns {{existing:number, updated:number, appended:number}} write counts
 */
function ApiOut_upsertMany_(ss, t, rowObjs) {
  var sh = Api_sheet_(ss, 'OutlookDays'), pending = Object.create(null), updates = Object.create(null);
  var result = { existing: 0, updated: 0, appended: 0 };
  rowObjs.forEach(function (rowObj) {
    var key = String(rowObj.Date).slice(0, 10);
    if (pending[key]) {
      Object.keys(rowObj).forEach(function (h) { pending[key][h] = rowObj[h]; });
      return;
    }
    var found = -1;
    for (var i = t.rows.length - 1; i >= 0; i--) if (String(t.rows[i].Date).slice(0, 10) === key) { found = i; break; }
    if (found < 0) {
      pending[key] = Object.assign({}, rowObj);
      result.appended++;
      return;
    }
    result.existing++;
    var merged = Object.assign({}, t.rows[found], rowObj);
    var values = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(merged[h]), 50000); });
    var changed = false;
    for (var c = 0; c < t.header.length; c++) if (!Api_cellEqual_(t.rows[found][t.header[c]], values[c])) { changed = true; break; }
    if (changed) {
      updates[t.firstRow + found] = values;
      result.updated++;
    }
    t.rows[found] = merged;
  });
  Api_writeRowBlocks_(sh, 'OutlookDays', t.header, updates);
  ApiJobs_appendRows_(ss, 'OutlookDays', Object.keys(pending).map(function (key) { return pending[key]; }));
  return result;
}

/** FN: read-only. Outlook rows in [fromIso, toIso] (inclusive, max 62 days) plus the tab baseRev and the enabled flag. */
function api_getOutlook(fromIso, toIso) {
  return Api_guardCall_(function () {
    var from = OutlookCore.parseIsoDay(fromIso);
    var to = OutlookCore.parseIsoDay(toIso);
    if (!from || !to) return { err: { code: 'VALIDATION', msg: 'Zeitraum ungültig (yyyy-mm-dd erwartet).' } };
    if (from > to) return { err: { code: 'VALIDATION', msg: 'Zeitraum umgekehrt.' } };
    if (Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86400000) + 1 > API_OUT_MAX_RANGE_DAYS) {
      return { err: { code: 'VALIDATION', msg: 'Zeitraum zu lang (max ' + API_OUT_MAX_RANGE_DAYS + ' Tage).' } };
    }
    var ss = Api_ss_();
    var t = ApiOut_table_(ss);
    var today = ApiJobs_todayIso_();
    /** @type {any[]} */ var rows = [];
    t.rows.forEach(function (r) {
      var d = String(r.Date).slice(0, 10);
      if (d >= from && d <= to) rows.push(r);
    });
    rows.sort(function (a, b) { return String(a.Date) < String(b.Date) ? -1 : 1; });
    // D218: weekday pattern hint (planned vs trained, last 6 weeks); fail-soft, a missing/unreadable Sessions tab only drops the hint
    /** @type {any[]} */ var patterns = [];
    try {
      var shS = ss.getSheetByName('Sessions');
      if (shS) patterns = OutlookCore.weekdayPatterns(t.rows, ApiJobs_readTable_(shS, API_SESSIONS_WINDOW_ROWS).rows.map(function (/** @type {any} */ r) { return r.Date; }), today);
    } catch (e) { patterns = []; }
    return { data: { days: rows, baseRev: ApiOut_maxRev_(t), today: today, enabled: ApiOut_enabled_(ss), patterns: patterns } };
  }, 'getOutlook');
}

/**
 * FN: save a batch of outlook days (E-10). opId = client idempotency key (ApiCore.idOk: 1-64 chars, no leading -, Change_ID derives from it: CHG_<opId>).
 * days = [{Date, Training, Gym_ID, Time_Budget_Min, Session_Type_Override, Note, Source}], validated by OutlookCore against
 * today (history read-only), the weekday caps and the known gyms. baseRev = tab baseRev from api_getOutlook; stale -> STALE_REV.
 * Saving a day with Training=no always returns replanOffered=true so the client can offer "Plan anpassen" (D143).
 * @param {string} opId @param {any[]} days @param {any} baseRev
 */
function api_saveOutlook(opId, days, baseRev) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    if (!ApiOut_enabled_(Api_ss_())) return { err: { code: 'VALIDATION', msg: 'Ausblick ist in den Config-Einstellungen deaktiviert (outlook_enabled).' } };
    var out = ApiJobs_withLock_(function () {
      var ss = Api_ss_();
      var sh = Api_sheet_(ss, 'OutlookDays');
      var t = ApiOut_table_(ss);
      var nowIso = new Date().toISOString();
      var today = ApiJobs_todayIso_();
      var chgId = 'CHG_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, '');
      var cl = Api_readTail_(Api_sheet_(ss, 'ChangeLog'), API_OUT_CHANGELOG_ROWS);
      var ci = cl.header.indexOf('Change_ID'), ai = cl.header.indexOf('After_Json');
      /** @type {any[]|null} */ var prior = null;
      cl.rows.forEach(function (r) { if (String(r[ci]) === chgId) prior = r; });
      if (prior) {
        // crash replay (idempotent by opId): re-apply exactly the stored after-state, never append a second ChangeLog row
        var afterObj;
        try { afterObj = JSON.parse(String(prior[ai])); } catch { afterObj = null; }
        if (!afterObj || !Array.isArray(afterObj.rows)) return { err: { code: 'INTERNAL', msg: 'ChangeLog-Zeile ist nicht lesbar.' }, retryable: true };
        ApiOut_upsertMany_(ss, t, afterObj.rows);
        return { data: { saved: afterObj.rows.length, baseRev: ApiOut_maxRev_(t), duplicate: true, replanOffered: afterObj.replanOffered === true } };
      }
      var rp = Api_readTail_(Api_sheet_(ss, 'RuleParams'), 500);
      var ctx = {
        todayIso: today,
        params: Api_params_(rp),
        knownGyms: ApiOut_gyms_(ss),
        sessionTypes: API_OUT_SESSION_TYPES,
        maxDays: 31
      };
      var baseRevNum = typeof baseRev === 'number' ? baseRev : (typeof baseRev === 'string' && /^\d+$/.test(baseRev) ? Number(baseRev) : NaN);
      if (!Number.isInteger(baseRevNum)) return { err: { code: 'VALIDATION', msg: 'baseRev fehlt oder ist ungültig.' } };
      var curRev = ApiOut_maxRev_(t);
      if (baseRevNum !== curRev) return { err: { code: 'STALE_REV', msg: 'Der Ausblick wurde inzwischen geändert (Rev ' + curRev + ' statt ' + baseRevNum + '). Bitte neu laden.' } };
      var v = OutlookCore.validateBatch(days, ctx);
      if (!v.ok) return { err: v.err };
      var beforeRows = t.rows.slice(); // ApiJobs_readTable_ rows are already objects
      var diff = OutlookCore.capacityDiff(beforeRows, v.days, ctx);
      var plan = OutlookCore.applyToRows(t.header, t.rows, v.days, nowIso);
      if (!plan.ok) return { err: plan.err };
      var afterRows = plan.writes.map(function (w) { return ApiOut_obj_(t.header, w.row); });
      var nextRev = curRev;
      afterRows.forEach(function (r) {
        var rr = OutlookCore.revOf(r.Rev);
        if (rr > nextRev) nextRev = rr;
      });
      var replanOffered = v.days.some(function (d) { return d.Training === 'no'; }); // D143: "kein Training" always offers re-plan
      ApiJobs_appendRow_(ss, 'ChangeLog', { // FIRST: a crash after this line replays from the stored After_Json
        Change_ID: chgId, Ts: nowIso, Entity: 'outlook', Entity_ID: v.days.map(function (d) { return d.Date; }).join(','), Action: 'update',
        Before_Json: JSON.stringify(beforeRows.filter(function (r) { return v.days.some(function (d) { return d.Date === String(r.Date).slice(0, 10); }); })),
        After_Json: JSON.stringify({ rows: afterRows, replanOffered: replanOffered }),
        Source: 'user', Proposal_ID: '', Reason: 'Ausblick gespeichert (' + v.days.length + ' Tage)'
      });
      ApiOut_upsertMany_(ss, t, plan.writes.map(function (w) { return ApiOut_obj_(t.header, w.row); }));
      return { data: { saved: v.days.length, baseRev: nextRev, duplicate: false, replanOffered: replanOffered, capacity: { changed: diff.changed, weeks: diff.weeks } } };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    Api_bumpVersion_(); // outlook changed: the next bootstrap/plan read must not serve cached day defaults
    Api_log_('INFO', 'saveOutlook', 'opId ' + opId + ': ' + (out.data && out.data.saved) + ' Tage, replanOffered=' + (out.data && out.data.replanOffered), { opId: String(opId) });
    return { data: out.data };
  }, 'saveOutlook');
}
