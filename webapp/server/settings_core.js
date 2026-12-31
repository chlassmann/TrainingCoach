// @ts-check
'use strict';
/**
 * E-8 settings core (E-8-settings.md, D146). PURE: no Sheet, no clock (nowIso is passed in), no lock; Api_settings.gs does the I/O.
 * Two validators:
 *  - Config trigger keys (TAB-01) editable from the Einstellungen screen: validateValue + validateConfigWrite (upsert row, Rev+1,
 *    STALE_REV conflict). Numeric fields carry the date-coercion guard (pitfall "Zahlenfeld wird Datum": a de-locale cell "1.2" becomes
 *    a date serial ~1.7e12, so a Date object or a date-like string in a numeric Config field is rejected, never stored).
 *  - validateRoutingEdit: active validator for the routing editor (E-8b, D144), used by api_saveRouting in Api_llm_routing.gs
 *    (one Task_Key edit per call).
 * Global `SettingsCore` (build.mjs ships server/*_core.js as SettingsCore.gs).
 */
var SettingsCore = (function () {

  /**
   * Trigger keys of the Einstellungen card (E-8 part 1). type = the Config.Type enum value written into the row.
   * @typedef {{type:string, label:string, min?:number, max?:number, range?:boolean, scopes?:string[], values?:string[]}} TriggerKey // NO def: defaults live only in the Config tab, never in code
   * @type {Record<string, TriggerKey>}
   */
  var TRIGGER_KEYS = {
    research_enabled: { type: 'bool', label: 'Recherche (monatlich)' },
    research_day: { type: 'int', label: 'Recherche am Monatstag', min: 1, max: 31 },
    plan_check_scopes: { type: 'json', label: 'Plan-Prüfung (Umfang)', scopes: ['consistency', 'sense', 'rule_conformity'] },
    post_review_enabled: { type: 'bool', label: 'Nach-Einheit-Review' },
    learning_mode: { type: 'text', label: 'Kontinuierliches Lernen', values: ['off', 'shadow', 'active'] },
    post_review_notify: { type: 'text', label: 'Review-Benachrichtigung', values: ['banner', 'banner+mail'] }, // E-7 D141 (cell stores text, validated against values)
    loadcheck_llm: { type: 'bool', label: 'Last-Check mit Erklärung (Warum?-Tap, AG-01)' }, // D154: user enabled the optional LLM explanation 27.11.2026
    llm_debug: { type: 'bool', label: 'LLM-Debug: API-Antworten protokollieren und als Pop-up anzeigen' },
    review_reminder: { type: 'bool', label: 'Wochenreview-Erinnerung' },
    week_start_day: { type: 'text', label: 'Wochenstart (1. Tag der Woche)', values: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] },
    // 31.12.2026: rep/RIR ranges of the set schemes in the runner's "+ Übung" dialog (user: must be configurable). Stored as "a bis b"
    // (a dash would let the sheet turn "10-15" into a date).
    addtype_std_reps: { type: 'text', range: true, label: 'Übung hinzufügen · Standard: Wiederholungen', min: 1, max: 50 },
    addtype_hyp_reps: { type: 'text', range: true, label: 'Übung hinzufügen · Hypertrophie: Wiederholungen', min: 1, max: 50 },
    addtype_hyp_rir: { type: 'text', range: true, label: 'Übung hinzufügen · Hypertrophie: RIR', min: 0, max: 5 },
    addtype_top_reps: { type: 'text', range: true, label: 'Übung hinzufügen · Top-Set: Wiederholungen', min: 1, max: 30 },
    addtype_backoff_reps: { type: 'text', range: true, label: 'Übung hinzufügen · Back-Off: Wiederholungen', min: 1, max: 50 },
    addtype_max_reps: { type: 'text', range: true, label: 'Übung hinzufügen · Maximalmessung: Wiederholungen', min: 1, max: 10 }
  };

  /** Defaults of the add-dialog ranges; the Config rows (seeded from API_SET_DEFAULT_CONFIG) override them. */
  var ADD_TYPE_DEFAULTS = { addtype_std_reps: '10 bis 15', addtype_hyp_reps: '8 bis 12', addtype_hyp_rir: '1 bis 2', addtype_top_reps: '4 bis 6', addtype_backoff_reps: '8 bis 10', addtype_max_reps: '1 bis 3' };

  /**
   * "10 bis 15" / "10-15" / "10–15" / "12" -> {min, max}; null when unreadable or outside lo..hi.
   * @param {any} raw @param {number} lo @param {number} hi @returns {{min:number,max:number}|null}
   */
  function parseRange(raw, lo, hi) {
    var s = String(raw == null ? '' : raw).trim().toLowerCase();
    var m = /^(\d{1,3})\s*(?:bis|-|–|—|\.\.)\s*(\d{1,3})$/.exec(s) || /^(\d{1,3})$/.exec(s);
    if (!m) return null;
    var a = Number(m[1]), b = m[2] != null ? Number(m[2]) : a;
    if (!(a >= lo && b <= hi && a <= b)) return null;
    return { min: a, max: b };
  }

  /**
   * Ranges for the runner's add dialog (bootstrap.addTypes) from the Config map; a missing/invalid key falls back to its default.
   * @param {Record<string, any>} cfg @returns {{std:{reps:{min:number,max:number}}, hyp:{reps:{min:number,max:number}, rir:{min:number,max:number}}, top:{reps:{min:number,max:number}}, backoff:{reps:{min:number,max:number}}, max:{reps:{min:number,max:number}}}}
   */
  function addTypesFrom(cfg) {
    var c = cfg || {};
    /** @param {string} key */
    var r = function (key) {
      var spec = TRIGGER_KEYS[key];
      var d = /** @type {Record<string,string>} */ (ADD_TYPE_DEFAULTS)[key];
      return parseRange(c[key], spec.min || 0, spec.max || 99) || /** @type {{min:number,max:number}} */ (parseRange(d, spec.min || 0, spec.max || 99));
    };
    return { std: { reps: r('addtype_std_reps') }, hyp: { reps: r('addtype_hyp_reps'), rir: r('addtype_hyp_rir') }, top: { reps: r('addtype_top_reps') }, backoff: { reps: r('addtype_backoff_reps') }, max: { reps: r('addtype_max_reps') } };
  }

  /** @param {any} v @returns {number} */
  function revOf(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  /** bool cell: accepts the sheet spellings and client booleans, normalises to TRUE/FALSE. @param {any} raw @returns {{ok:true,value:'TRUE'|'FALSE'}|{ok:false,msg:string}} */
  function boolValue(raw) {
    if (raw === true) return { ok: true, value: 'TRUE' };
    if (raw === false) return { ok: true, value: 'FALSE' };
    var s = String(raw == null ? '' : raw).trim().toUpperCase();
    if (s === 'TRUE' || s === '1' || s === 'JA') return { ok: true, value: 'TRUE' };
    if (s === 'FALSE' || s === '0' || s === 'NEIN') return { ok: true, value: 'FALSE' };
    return { ok: false, msg: 'Wert muss An/Aus sein.' };
  }

  /**
   * Date-coercion guard for numeric Config cells (pitfall "Zahlenfeld wird Datum"): a Date object, a date-like string ("1.2", "31.12",
   * "1/2", ISO) or a plausible Excel serial is refused — in the de locale the sheet would silently turn "1.2" into a date (~46000).
   * @param {any} raw @returns {boolean} true when raw must NOT be treated as a number
   */
  function looksLikeDate(raw) {
    if (raw instanceof Date) return true;
    if (typeof raw !== 'string') return typeof raw === 'number' && raw > 40000; // Excel serial range, never a real day-of-month
    var s = raw.trim();
    return /^\d{1,2}[./]\d{1,2}([./]\d{2,4})?$/.test(s) || /^\d{4}-\d{2}-\d{2}/.test(s) || /[/]/.test(s);
  }

  /**
   * Validate one raw caller value for a trigger key. @param {string} key @param {any} raw
   * @returns {{ok:true,value:string}|{ok:false,msg:string}} value = the exact cell text (Config.Value is text)
   */
  function validateValue(key, raw) {
    var spec = TRIGGER_KEYS[key];
    if (!spec) return { ok: false, msg: 'Unbekannter Schlüssel: ' + String(key) };
    if (spec.type === 'bool') {
      var b = boolValue(raw);
      return b.ok ? { ok: true, value: b.value } : { ok: false, msg: spec.label + ': ' + b.msg };
    }
    if (spec.type === 'int') {
      var lo = spec.min || 1, hi = spec.max || 31;
      if (looksLikeDate(raw)) return { ok: false, msg: spec.label + ': Datumswerte sind nicht zulässig (nur ganze Zahl ' + lo + '–' + hi + ').' };
      var s = String(raw == null ? '' : raw).trim().replace(',', '.');
      if (!/^-?\d+(\.\d+)?$/.test(s)) return { ok: false, msg: spec.label + ': nur ganze Zahlen (' + lo + '–' + hi + ').' };
      var n = Number(s);
      if (!Number.isInteger(n) || n < lo || n > hi) return { ok: false, msg: spec.label + ': Wert muss zwischen ' + lo + ' und ' + hi + ' liegen.' };
      return { ok: true, value: String(n) };
    }
    if (spec.range) {
      var rg = parseRange(raw, spec.min || 0, spec.max || 99);
      if (!rg) return { ok: false, msg: spec.label + ': Bereich wie „10 bis 15“ angeben (' + spec.min + '–' + spec.max + ', von ≤ bis).' };
      return { ok: true, value: rg.min === rg.max ? String(rg.min) : rg.min + ' bis ' + rg.max };
    }
    if (spec.values) { // whitelist enum stored as text (TAB-01 Type stays 'text')
      var ev = String(raw == null ? '' : raw).trim();
      if ((spec.values || []).indexOf(ev) < 0) return { ok: false, msg: spec.label + ': unbekannter Wert "' + ev + '" (erlaubt: ' + (spec.values || []).join(', ') + ').' };
      return { ok: true, value: ev };
    }
    // json list of scopes
    var arr = raw;
    if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { return { ok: false, msg: spec.label + ': kein gültiges JSON.' }; } }
    if (!Array.isArray(arr)) return { ok: false, msg: spec.label + ': Liste erwartet.' };
    var scopes = spec.scopes || [];
    /** @type {string[]} */ var out = [];
    for (var i = 0; i < arr.length; i++) {
      var sc = String(arr[i]);
      if (scopes.indexOf(sc) < 0) return { ok: false, msg: spec.label + ': unbekannter Umfang "' + sc + '".' };
      if (out.indexOf(sc) < 0) out.push(sc);
    }
    // canonical order = the spec list order, so equal sets compare equal
    out.sort(function (a, b) { return scopes.indexOf(a) - scopes.indexOf(b); });
    return { ok: true, value: JSON.stringify(out) };
  }

  /**
   * Build the Config upsert for one key (one write per call). header/rows = the Config tab (arrays, as Api_readTail_ returns).
   * @param {string[]} header @param {any[][]} rows @param {{key:string, value:any, baseRev:any}} req @param {string} nowIso
   * @returns {{ok:true, rowIndex:number|null, row:any[], before:any[]|null, action:'create'|'update'}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateConfigWrite(header, rows, req, nowIso) {
    var spec = TRIGGER_KEYS[String(req.key)];
    if (!spec) return { ok: false, err: { code: 'VALIDATION', msg: 'Unbekannter Schlüssel: ' + String(req.key) } };
    var v = validateValue(String(req.key), req.value);
    if (!v.ok) return { ok: false, err: { code: 'VALIDATION', msg: v.msg } };
    var ki = header.indexOf('Key'), vi = header.indexOf('Value'), ti = header.indexOf('Type'), di = header.indexOf('Description'), ui = header.indexOf('Updated_At'), ri = header.indexOf('Rev');
    if (ki < 0 || vi < 0) return { ok: false, err: { code: 'VALIDATION', msg: 'Config-Tab ohne Spalten Key/Value.' } };
    var idx = -1;
    for (var i = 0; i < rows.length; i++) if (String(rows[i][ki]).trim() === String(req.key)) idx = i; // last row wins
    var baseRev = typeof req.baseRev === 'number' ? req.baseRev : (typeof req.baseRev === 'string' && /^\d+$/.test(req.baseRev) ? Number(req.baseRev) : NaN);
    if (!Number.isInteger(baseRev)) return { ok: false, err: { code: 'VALIDATION', msg: 'baseRev fehlt oder ist ungültig.' } };
    var curRev = idx >= 0 ? revOf(rows[idx][ri]) : 0;
    if (baseRev !== curRev) return { ok: false, err: { code: 'STALE_REV', msg: 'Der Wert wurde inzwischen geändert (Rev ' + curRev + ' statt ' + baseRev + '). Bitte neu laden.' } };
    var row = idx >= 0 ? rows[idx].slice() : header.map(function () { return ''; });
    while (row.length < header.length) row.push('');
    row[ki] = String(req.key);
    row[vi] = v.value;
    if (ti >= 0) row[ti] = spec.type;
    if (di >= 0 && String(row[di]).trim() === '') row[di] = spec.label;
    if (ui >= 0) row[ui] = nowIso;
    if (ri >= 0) row[ri] = curRev + 1;
    return { ok: true, rowIndex: idx >= 0 ? idx : null, row: row, before: idx >= 0 ? rows[idx] : null, action: idx >= 0 ? 'update' : 'create' };
  }

  /**
   * Routing editor validator (E-8b, D144; active rule used by api_saveRouting in Api_llm_routing.gs). One task (Task_Key) edit at a time:
   * rows = [{alias, order, active, price}]; aliases may only come from ModelRouting rows already present (no free alias picking in-app).
   * @param {{task:string, rows:any[]}} edit @param {{allowedTasks:string[], knownAliases:string[]}} env
   * @returns {{ok:true}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateRoutingEdit(edit, env) {
    var fail = function (/** @type {string} */ msg) { return { ok: false, err: { code: 'VALIDATION', msg: msg } }; };
    if (!edit || !edit.task || (env.allowedTasks || []).indexOf(String(edit.task)) < 0) return fail('Unbekannte Funktion.');
    var rows = edit.rows;
    if (!Array.isArray(rows) || !rows.length) return fail('Keine Modellzeilen übergeben.');
    /** @type {Record<string, boolean>} */ var seenAlias = {};
    /** @type {Record<number, boolean>} */ var seenOrder = {};
    var activeCount = 0;
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i] || {};
      var alias = String(r.alias == null ? '' : r.alias).trim();
      // P21 only, no whitelist: model ids come from the provider's live model list (LiteLLM ids carry '/', e.g. 'openai/gpt-4o-mini') — reject just formula-leading chars and control chars, cap 128 like the sheet write
      if (!alias || alias.length > 128 || /^[=+\-@\t\r]/.test(alias) || /[\p{Cc}]/u.test(alias)) return fail('Modellname enthält unzulässige Zeichen (nie führend = + - @, max. 128 Zeichen).');
      if ((env.knownAliases || []).indexOf(alias) < 0) return fail('Unbekanntes Modell "' + alias + '" (nur vorhandene Aliase aus ModelRouting).');
      if (seenAlias[alias]) return fail('Modell "' + alias + '" doppelt.');
      seenAlias[alias] = true;
      var order = Number(r.order);
      if (!Number.isInteger(order) || order < 1) return fail('Reihenfolge muss eine ganze Zahl ab 1 sein.');
      if (seenOrder[order]) return fail('Doppelte Reihenfolge ' + order + '.');
      seenOrder[order] = true;
      var active = r.active === true || String(r.active).toUpperCase() === 'TRUE';
      if (active) {
        activeCount++;
        if (r.price == null || String(r.price).trim() === '') return fail('Aktives Modell "' + alias + '" braucht einen Preis.');
        var price = Number(r.price);
        if (!isFinite(price) || price < 0) return fail('Aktives Modell "' + alias + '" braucht einen Preis.');
      }
    }
    if (activeCount < 1) return fail('Mindestens ein aktives Modell pro Funktion (sonst läuft die App ohne LLM, D29).');
    return { ok: true };
  }

  return { TRIGGER_KEYS: TRIGGER_KEYS, ADD_TYPE_DEFAULTS: ADD_TYPE_DEFAULTS, parseRange: parseRange, addTypesFrom: addTypesFrom, validateValue: validateValue, validateConfigWrite: validateConfigWrite, validateRoutingEdit: validateRoutingEdit, looksLikeDate: looksLikeDate, revOf: revOf };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = SettingsCore;
