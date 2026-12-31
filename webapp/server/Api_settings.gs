// E-8 part 1 (D146): Trigger settings via the Config tab (TAB-01). I/O ONLY: all rules are SettingsCore (settings_core.js -> dist/SettingsCore.gs).
// Reuses Api.gs (Api_guardCall_, Api_ss_, Api_sheet_, Api_header_, Api_readTail_, Api_append_, Api_log_, Api_bumpVersion_) and Api_jobs.gs (ApiJobs_cell_, ApiJobs_appendRow_).
// All helpers start with ApiSet_ (one shared Apps Script global scope).
//
// LOCKING: read + validate + ChangeLog + Config write are ONE script-lock section. ChangeLog is written FIRST with the opId-derived
// Change_ID, so a crash after it replays from the stored after-row (idempotent by opId, like decideProposal's ChangeLog replay).
var API_SET_CONFIG_ROWS = 200;   // Config tail window (same as ApiLlm_config_)
var API_SET_CHANGELOG_ROWS = 400;

/** @param {string[]} header @param {any[]} row @returns {any} */
function ApiSet_obj_(header, row) {
  var o = {};
  header.forEach(function (h, i) { o[h] = row[i]; });
  return o;
}

/**
 * Upsert one Config row by Key: rewrite in place (every cell through ApiCore.safeText, text format) or append via ApiJobs_appendRow_
 * (safeText inside). Caller holds the lock. @returns {boolean} true when an existing row was rewritten
 */
function ApiSet_upsert_(ss, sh, t, rowObj) {
  var ki = t.header.indexOf('Key');
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (String(t.rows[i][ki]) !== String(rowObj.Key)) continue;
    var start = Math.max(2, sh.getLastRow() - t.rows.length + 1); // t.rows is the tail window: map the index back to the sheet row
    var values = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(rowObj[h]), 50000); });
    var changed = false;
    for (var c = 0; c < t.header.length; c++) if (!Api_cellEqual_(t.rows[i][c], values[c])) { changed = true; break; }
    if (changed) Api_writeRowValues_(sh, 'Config', t.header, start + i, values);
    return true;
  }
  ApiJobs_appendRow_(ss, 'Config', rowObj);
  return false;
}

/** Audit gap #3: "x/24 verified sessions" for the learning card. Read-only, same Sessions window as learning itself (API_LEARNING_SESSIONS_ROWS); never fails getSettings (null on any error). @param {any} ss @returns {any} */
function ApiSet_learningProgress_(ss) {
  try {
    var sh = ss.getSheetByName('Sessions');
    if (!sh) return LearningCore.progress([]);
    var table = ApiJobs_readTable_(sh, typeof API_LEARNING_SESSIONS_ROWS === 'number' ? API_LEARNING_SESSIONS_ROWS : 200);
    return LearningCore.progress(table.rows);
  } catch (e) { Api_log_('WARN', 'settings_learning', 'learning progress unavailable', { error: String(e).slice(0, 120) }); return null; }
}

/** FN: read-only. The trigger keys of the Einstellungen card with value/rev (missing key -> null). Other Config keys stay private. */
function api_getSettings() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var t = Api_readTail_(Api_sheet_(ss, 'Config'), API_SET_CONFIG_ROWS);
    var ki = t.header.indexOf('Key'), vi = t.header.indexOf('Value'), ti = t.header.indexOf('Type'), ri = t.header.indexOf('Rev'), di = t.header.indexOf('Description');
    /** @type {Record<string, any>} */ var out = {};
    Object.keys(SettingsCore.TRIGGER_KEYS).forEach(function (k) { out[k] = null; });
    // last row per key wins (Config is an S tab, the upsert rewrites in place, so normally exactly one row per key)
    t.rows.forEach(function (r) {
      var k = String(r[ki]).trim();
      if (!(k in out)) return;
      out[k] = { value: String(r[vi]), type: String(r[ti]), rev: SettingsCore.revOf(r[ri]), description: String(r[di]) };
    });
    return { data: { config: out, learning: ApiSet_learningProgress_(ss) } };
  }, 'getSettings');
}

/**
 * FN: one Config key per call (E-8 Trigger card). opId = client idempotency key (ApiCore.idOk: 1-64 chars, no leading -, Change_ID derives from it: CHG_<opId>).
 * baseRev = the Rev the client saw in api_getSettings (0 for a missing key); stale -> STALE_REV, nothing written.
 * @param {string} opId @param {string} key @param {any} value @param {any} baseRev
 */
function api_saveConfig(opId, key, value, baseRev) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    key = String(key || '');
    if (!SettingsCore.TRIGGER_KEYS[key]) return { err: { code: 'VALIDATION', msg: 'Unbekannter Schlüssel.' } };
    var lock = LockService.getScriptLock();
    if (!lock.tryLock(API_INTERACTIVE_LOCK_WAIT_MS)) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    try {
      var ss = Api_ss_();
      var sh = Api_sheet_(ss, 'Config');
      var t = Api_readTail_(sh, API_SET_CONFIG_ROWS);
      var chgId = 'CHG_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, '');
      var cl = Api_readTail_(Api_sheet_(ss, 'ChangeLog'), API_SET_CHANGELOG_ROWS);
      var ci = cl.header.indexOf('Change_ID'), ai = cl.header.indexOf('After_Json');
      /** @type {any[]|null} */ var prior = null;
      cl.rows.forEach(function (r) { if (String(r[ci]) === chgId) prior = r; });
      var nowIso = new Date().toISOString();
      if (prior) {
        // crash replay (idempotent by opId): the ChangeLog row exists, so the first attempt already decided the after-state —
        // re-apply exactly that row (absolute value, fixed Rev), never append a second ChangeLog row
        var afterObj;
        try { afterObj = JSON.parse(String(prior[ai])); } catch { afterObj = null; }
        if (!afterObj) return { err: { code: 'INTERNAL', msg: 'ChangeLog-Zeile ist nicht lesbar.' }, retryable: true };
        ApiSet_upsert_(ss, sh, t, afterObj);
        return { data: { key: key, value: String(afterObj.Value), rev: SettingsCore.revOf(afterObj.Rev), duplicate: true } };
      }
      var res = SettingsCore.validateConfigWrite(t.header, t.rows, { key: key, value: value, baseRev: baseRev }, nowIso);
      if (!res.ok) return { err: res.err };
      var beforeObj = res.before ? ApiSet_obj_(t.header, res.before) : null;
      var afterRow = res.row;
      var afterObj2 = ApiSet_obj_(t.header, afterRow);
      ApiJobs_appendRow_(ss, 'ChangeLog', { // FIRST: a crash after this line replays from the stored After_Json
        Change_ID: chgId, Ts: nowIso, Entity: 'config', Entity_ID: key, Action: res.action,
        Before_Json: beforeObj ? JSON.stringify(beforeObj) : '', After_Json: JSON.stringify(afterObj2),
        Source: 'user', Proposal_ID: '', Reason: 'Einstellungen: ' + SettingsCore.TRIGGER_KEYS[key].label
      });
      ApiSet_upsert_(ss, sh, t, afterObj2);
      Api_bumpVersion_(); // Config changed: the next bootstrap must not serve the cached payload
      Api_log_('INFO', 'saveConfig', key + ' -> ' + afterObj2.Value, { key: key });
      return { data: { key: key, value: String(afterObj2.Value), rev: SettingsCore.revOf(afterObj2.Rev), duplicate: false } };
    } finally {
      try { lock.releaseLock(); } catch (e) { /* not held */ }
    }
  }, 'saveConfig');
}

// ---------- P3-2 (refactoring plan 2026-12-22): Config defaults table + seeding ----------
// Doctrine "defaults live ONLY in the Config tab": the strict getters (Api_config.gs) throw CONFIG_MISSING, and THIS table is
// the delivery mechanism that puts the default rows into the sheet — it is NOT a runtime fallback. menuSeedConfigDefaults
// (Admin menu) upserts every missing key once; a value the user set is never overwritten.

/** Each row: [Key, Value, Type, Description]. Value is text (Config.Value is a text column; numbers in de-locale notation). */
var API_SET_DEFAULT_CONFIG = [
  ['applog_retention_days', '14', 'int', 'AppLog: Tage bevor Debug-Zeilen gelöscht werden (1..365, geklemmt)'],
  ['ops_retention_days', '60', 'int', 'OpsDedup: Replay-Schutz-Fenster in Tagen; muss größer als das Sets-Lesefenster bleiben'],
  ['screens_retention_days', '14', 'int', 'Drive screens/: Tage bevor nicht bestätigte Screenshots in den Papierkorb wandern (1..365)'],
  ['time_cap_default_min', '60', 'int', 'Fallback Tageszeitbudget in Minuten, wenn RuleParams time.cap.weekday/weekend fehlt'],
  ['nl_budget_ms', '6000', 'int', 'Sync-Budget in ms für einen AG-10 NL-Aufruf (1000..30000, geklemmt)'],
  ['loadcheck_budget_ms', '6000', 'int', 'Sync-Budget in ms für die AG-01 "Warum?"-Erklärung (Client gibt bei 8 s auf)'],
  ['llm_sync_budget_ms', '8000', 'int', 'Default Sync-Gesamtbudget in ms für LLM-Aufrufe ohne eigenes maxTotalMs'],
  ['llm_job_budget_ms', '200000', 'int', 'Default Job-Gesamtbudget in ms für LLM-Job-Aufrufe (< 4 min, innerhalb des 6-min-Limits)'],
  ['llm_max_tries', '3', 'int', 'Max. Versuche pro ModelRouting-Route (1. Versuch + Retries)'],
  ['llm_timeout_default_s', '50', 'int', 'Timeout in s für ModelRouting-Zeilen mit leerer Timeout_s-Zelle (P1-2)'],
  ['gemini_base_url', 'https://generativelanguage.googleapis.com/v1beta', 'text', 'Gemini API-Basis-URL; Property GEMINI_BASE_URL überschreibt diese Zeile'],
  ['followup_poll_ms', '3000', 'int', 'Client: Abfrage-Intervall in ms für Folge-Jobs (Plan-Nachbereitung), via bootstrap.timings'],
  ['followup_max_polls', '60', 'int', 'Client: max. Abfragen pro Folge-Job, bevor der Client aufgibt, via bootstrap.timings'],
  ['screenshot_poll_ms', '2000', 'int', 'Client: Abfrage-Intervall in ms für Screenshot-Jobs, via bootstrap.timings'],
  ['screenshot_max_polls', '100', 'int', 'Client: max. Abfragen pro Screenshot-Job, via bootstrap.timings'],
  ['learning_mode', 'shadow', 'text', 'Kontinuierliches Lernen: off|shadow|active (D189/D212); Standard shadow: sammelt verifizierte Sessions ohne Planwirkung, aktive Overrides nur nach Freigabe'],
  ['chatlog_retention_days', '90', 'int', 'ChatLog: Tage bevor NL-Chat-Zeilen geloescht werden (7..365). OPT-IN (P4-12): ohne diese Zeile loescht der Retention-Job ChatLog NICHT'],
  ['week_start_day', 'fri', 'text', 'Erster Tag der Trainingswoche für den automatischen Wochenplaner beim App-Start (mon|tue|wed|thu|fri|sat|sun)'],
  ['addtype_std_reps', '10 bis 15', 'text', 'Runner „+ Übung“, Art Standard: Wiederholungsbereich'],
  ['addtype_hyp_reps', '8 bis 12', 'text', 'Runner „+ Übung“, Art Hypertrophie: Wiederholungsbereich'],
  ['addtype_hyp_rir', '1 bis 2', 'text', 'Runner „+ Übung“, Art Hypertrophie: Ziel-RIR'],
  ['addtype_top_reps', '4 bis 6', 'text', 'Runner „+ Übung“, Art Top-Set + Back-Off: Wiederholungen im Top-Satz'],
  ['addtype_backoff_reps', '8 bis 10', 'text', 'Runner „+ Übung“, Art Top-Set + Back-Off: Wiederholungen in den Back-Off-Sätzen'],
  ['addtype_max_reps', '1 bis 3', 'text', 'Runner „+ Übung“, Art Maximalmessung: Wiederholungen im Messsatz'],
];

/**
 * Editor-only (menuSeedConfigDefaults): appends every DEFAULT row whose Key is missing — never overwrites, never touches Rev of
 * existing rows. Idempotent; run once after a deploy that introduces new keys.
 * P3-2 review: the read+append runs inside the script lock (like every Config write), and the existence check reads the WHOLE
 * tab, not the 400-row parser window — an out-of-window key would otherwise look missing and the appended default would win
 * ("later rows win"), silently overriding the user's value.
 * @param {any} ss @returns {{seeded:string[], existing:string[]}=} or {busy:true} when the lock is held
 */
function ApiSet_seedDefaults_(ss) {
  var sh = Api_sheet_(ss, 'Config');
  var out = ApiJobs_withLock_(function () {
    var t = Api_readTail_(sh, Math.max(1, sh.getLastRow())); // FULL read: editor-only one-shot, the tab is small
    var ki = t.header.indexOf('Key');
    /** @type {Record<string, boolean>} */ var have = {};
    if (ki >= 0) t.rows.forEach(function (r) { var k = String(r[ki] == null ? '' : r[ki]).trim(); if (k !== '') have[k] = true; });
    var nowIso = new Date().toISOString();
    var seeded = [], existing = [];
    API_SET_DEFAULT_CONFIG.forEach(function (row) {
      if (have[row[0]]) { existing.push(row[0]); return; }
      ApiJobs_appendRow_(ss, 'Config', { Key: row[0], Value: row[1], Type: row[2], Description: row[3], Updated_At: nowIso, Rev: 0 });
      seeded.push(row[0]);
    });
    return { seeded: seeded, existing: existing };
  });
  if (out.busy) return out;
  if (out.seeded.length) Api_bumpVersion_(ss); // parallel clients drop the cached bootstrap and see the new keys
  return out;
}
