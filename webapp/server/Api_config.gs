/**
 * P3-1 (refactoring plan 2026-12-22): the ONE Config-tab Key/Value parser. Before this module there were 7 drifting
 * implementations (Api_configRequired_, ApiJobs_configValue_/Values_, ApiLlm_debugEnabled_/config_, api_getSettings,
 * ApiResearch_config_, Menu_config_); ApiJobs_configValue_ uppercased every value, so JSON keys in safety_keywords
 * only survived because every consumer lowercased again. Semantics here (verified against the old call sites):
 *   - key match: trimmed, later rows win (Config is an S tab, the upsert rewrites in place)
 *   - value: trimmed string, NO case folding (byte-stable round trip for JSON values)
 *   - strict getters throw e.code = 'CONFIG_MISSING' (Api_guardCall_ passes the code through), matching the
 *     "defaults live only in the Config tab" doctrine; optional getters return undefined/'' instead
 *   - numbers accept the de decimal comma (Api_configNum_), like ApiLlm_config_ always did
 * The static gate tests/config_accessor_test.js fails when any other server file parses the Config tab itself.
 * NOT migrated here: api_getSettings (Api_settings.gs) — a column projection (Key/Value/Type/Rev/Description), not a
 * Key/Value parser; and the Config write paths (ApiSet_upsert_, menuSetTarget_, ApiSet_seedDefaults_).
 * All helpers start with ApiConfig_ (one shared Apps Script global scope).
 */
var API_CONFIG_WINDOW_ROWS = 400; // max of the old windows (200 everywhere, Menu_config_ 400): one bound for all readers

/**
 * Config tab as key -> trimmed raw value map. Missing tab or missing Key/Value columns -> {} (callers' strict getters then throw CONFIG_MISSING).
 * @param {any} ss open Spreadsheet @returns {Record<string, string>} later rows win
 */
function ApiConfig_read_(ss) {
  var sh = ss.getSheetByName('Config');
  if (!sh) return {};
  var t = Api_readTail_(sh, API_CONFIG_WINDOW_ROWS);
  var ki = t.header.indexOf('Key'), vi = t.header.indexOf('Value');
  /** @type {Record<string, string>} */ var m = {};
  if (ki < 0 || vi < 0) return m;
  t.rows.forEach(function (r) {
    var k = String(r[ki] == null ? '' : r[ki]).trim();
    if (k !== '') m[k] = String(r[vi] == null ? '' : r[vi]).trim();
  });
  return m;
}

/** Trimmed value, '' when the key is absent or empty. @param {Record<string, string>} m @param {string} key @returns {string} */
function ApiConfig_str_(m, key) {
  var v = m[key];
  return v === undefined || v === null ? '' : String(v).trim();
}

/**
 * STRICT string: a missing/empty key is an error, never a default (MIG part 2/4 doctrine).
 * @param {any} ss @param {Record<string, string>} m @param {string} key @returns {string}
 */
function ApiConfig_requiredStr_(ss, m, key) {
  var v = ApiConfig_str_(m, key);
  if (v === '') {
    var e = new Error('Config-Key "' + key + '" fehlt im Config-Tab (kein Default im Code). Bitte in den Config-Einstellungen eintragen.');
    e.code = 'CONFIG_MISSING'; e.key = key; throw e;
  }
  return v;
}

/**
 * STRICT number: missing/empty -> CONFIG_MISSING; non-numeric (after de-comma normalisation) -> CONFIG_MISSING with the
 * old ApiLlm_config_ message. @param {any} ss @param {Record<string, string>} m @param {string} key @returns {number}
 */
function ApiConfig_requiredNum_(ss, m, key) {
  var raw = ApiConfig_requiredStr_(ss, m, key);
  var n = Api_configNum_(raw, NaN);
  if (!isFinite(n)) {
    var e = new Error('Config-Key "' + key + '" ist keine Zahl: "' + raw + '" (kein Default im Code). Bitte in den Config-Einstellungen korrigieren.');
    e.code = 'CONFIG_MISSING'; e.key = key; throw e;
  }
  return n;
}

/**
 * Optional number: absent/empty/non-numeric -> fallback (undefined when omitted). No warning — callers decide
 * (e.g. ApiLlm_config_ logs the llm_timeout_default_s case explicitly).
 * @param {Record<string, string>} m @param {string} key @param {number=} fallback @returns {number|undefined}
 */
function ApiConfig_num_(m, key, fallback) {
  var n = Api_configNum_(m[key], NaN);
  return isFinite(n) ? n : fallback;
}

/**
 * P3-2: number from Config with a WARN-logged inert fallback (the P1-2 llm_timeout_default_s pattern). For NEW keys that the
 * live sheet does not have yet: seeding (menuSeedConfigDefaults) makes the Config row authoritative and silences the warning;
 * a missing key degrades to the documented default instead of breaking the deployed app. Existing keys use the strict getters.
 * @param {Record<string, string>} m @param {string} key @param {number} fallback @returns {number}
 */
function ApiConfig_defaultedNum_(m, key, fallback) {
  var n = ApiConfig_num_(m, key);
  if (n !== undefined && isFinite(n)) return n;
  Api_log_('WARN', 'config_defaults', 'Config-Key "' + key + '" fehlt oder ist keine Zahl — Code-Default ' + fallback + ' wird benutzt. menuSeedConfigDefaults (Menü) ergänzt die Zeile.', {});
  return fallback;
}

/** Boolean in every sheet spelling (Api_isTrue_: TRUE/true/1). @param {Record<string, string>} m @param {string} key @returns {boolean} */
function ApiConfig_bool_(m, key) { return Api_isTrue_(m[key]); }

/**
 * JSON value, NO case folding (the old ApiJobs_configValue_ uppercased; consumers lowercased, so hand-typed mixed-case JSON
 * never round-tripped byte-stable). Missing/empty -> null. Parse error -> e.code = 'CONFIG_INVALID'.
 * @param {Record<string, string>} m @param {string} key @returns {any}
 */
function ApiConfig_json_(m, key) {
  var raw = ApiConfig_str_(m, key);
  if (raw === '') return null;
  try { return JSON.parse(raw); } catch (err) {
    var e = new Error('Config-Key "' + key + '" ist kein gültiges JSON: ' + String(err && err.message ? err.message : err).slice(0, 120));
    e.code = 'CONFIG_INVALID'; e.key = key; throw e;
  }
}
