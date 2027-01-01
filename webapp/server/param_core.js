// @ts-check
'use strict';
/**
 * Parameter editors core (31.12.2026): PURE validation + row planning for the frontend editors of the Sheet-maintained parameters:
 *  - Config (TAB-01): EVERY key, validated by the row's Type (int|num|text|bool|json) and clamped to the known bounds (KNOWN_CONFIG);
 *    keys of SettingsCore.TRIGGER_KEYS keep their stricter validator (enum / ranges / scopes). Technical keys are flagged `advanced`.
 *  - RuleParams (TAB-28): edit a value in place (Rev+1) or add a Param_ID+Scope row.
 *  - Principles (TAB-20): an edit is a NEW version row (Version+1, Status current), the previous row becomes `superseded`.
 * No Sheet, no clock (nowIso passed in), no lock: Api_params.gs does the I/O. Date guard = SettingsCore.looksLikeDate.
 * Global `ParamCore` (build.mjs ships server/*_core.js as ParamCore.gs). Loads SettingsCore via require in Node tests.
 */
var ParamCore = (function () {
  // resolved lazily: Apps Script loads the shipped files in an unspecified order, SettingsCore may not exist yet while this IIFE runs
  /** @returns {any} */
  function sc() { var g = /** @type {any} */ (globalThis); return g.SettingsCore || require('./settings_core.js'); }

  /**
   * Date-coercion guard for NUMERIC editors: unlike SettingsCore.looksLikeDate it lets "0.5"/"2.5" through (decimals are legitimate here)
   * and refuses what a de-locale sheet would turn into a date: Date objects, ISO dates, "1/2", "31.12.2026".
   * @param {any} raw @returns {boolean}
   */
  function dateLike(raw) {
    if (raw instanceof Date) return true;
    if (typeof raw !== 'string') return false;
    var s = raw.trim();
    return /^\d{4}-\d{2}-\d{2}/.test(s) || /[/]/.test(s) || /^\d{1,2}\.\d{1,2}\.\d{2,4}$/.test(s);
  }

  var CONFIG_TYPES = ['int', 'num', 'text', 'bool', 'json'];
  var MAX_TEXT = 2000;
  var MAX_JSON = 4000;

  /**
   * Known technical Config keys with their clamp bounds. `zeroOff`: 0 means "off" and is kept (else clamped up to min).
   * Keys not listed here (and not trigger keys) are free keys: only the Type check applies.
   * @typedef {{type:string, label:string, min?:number, max?:number, zeroOff?:boolean, url?:boolean, unit?:string}} KnownKey
   * @type {Record<string, KnownKey>}
   */
  var KNOWN_CONFIG = {
    applog_retention_days: { type: 'int', label: 'AppLog: Aufbewahrung (Tage)', min: 1, max: 365, unit: 'Tage' },
    ops_retention_days: { type: 'int', label: 'OpsDedup: Replay-Schutz (Tage)', min: 30, max: 365, unit: 'Tage' },
    screens_retention_days: { type: 'int', label: 'Screenshots in Drive: Aufbewahrung (Tage)', min: 1, max: 365, unit: 'Tage' },
    chatlog_retention_days: { type: 'int', label: 'Chat-Verlauf: Aufbewahrung (Tage, 0 = nie löschen)', min: 7, max: 365, zeroOff: true, unit: 'Tage' },
    time_cap_default_min: { type: 'int', label: 'Tageszeitbudget (Fallback)', min: 10, max: 300, unit: 'min' },
    nl_budget_ms: { type: 'int', label: 'Anweisung (KI): Zeitbudget', min: 1000, max: 30000, unit: 'ms' },
    loadcheck_budget_ms: { type: 'int', label: 'Last-Check „Warum?“: Zeitbudget', min: 500, max: 30000, unit: 'ms' },
    llm_sync_budget_ms: { type: 'int', label: 'LLM synchron: Gesamtbudget', min: 1000, max: 120000, unit: 'ms' },
    llm_job_budget_ms: { type: 'int', label: 'LLM im Hintergrund: Gesamtbudget', min: 1000, max: 300000, unit: 'ms' },
    llm_max_tries: { type: 'int', label: 'LLM: Versuche pro Route', min: 1, max: 6 },
    llm_timeout_default_s: { type: 'int', label: 'LLM: Standard-Timeout', min: 5, max: 300, unit: 's' },
    llm_budget_eur: { type: 'num', label: 'LLM: Monatsbudget', min: 0, max: 10000, unit: '€' },
    llm_warn_pct: { type: 'num', label: 'LLM: Warnschwelle', min: 1, max: 100, unit: '%' },
    usd_eur: { type: 'num', label: 'Umrechnungskurs USD → EUR', min: 0.1, max: 10 },
    gemini_base_url: { type: 'text', label: 'Gemini: API-Basis-URL', url: true },
    followup_poll_ms: { type: 'int', label: 'Client: Folge-Job-Abfrage', min: 500, max: 60000, unit: 'ms' },
    followup_max_polls: { type: 'int', label: 'Client: Folge-Job max. Abfragen', min: 1, max: 1000 },
    screenshot_poll_ms: { type: 'int', label: 'Client: Screenshot-Abfrage', min: 500, max: 60000, unit: 'ms' },
    screenshot_max_polls: { type: 'int', label: 'Client: Screenshot max. Abfragen', min: 1, max: 1000 },
    outlook_enabled: { type: 'bool', label: 'Ausblick-Editor aktiv' },
    'plan.lower_muscles': { type: 'json', label: 'Unterkörper-Muskelgruppen (Planung)' },
    'plan.review_budget_ms': { type: 'int', label: 'Plan-Prüfung (KI): Zeitbudget', min: 1000, max: 120000, unit: 'ms' },
    'plan.revision_budget_ms': { type: 'int', label: 'Plan-Überarbeitung (KI): Zeitbudget', min: 10000, max: 180000, unit: 'ms' },
    safety_keywords: { type: 'json', label: 'Sicherheits-Schlüsselwörter (Schmerz/Warnzeichen)' }
  };

  /** @param {string} key @returns {boolean} true for keys of the Trigger page (shown there, not under "Erweitert") */
  function isTriggerKey(key) { return Object.prototype.hasOwnProperty.call(sc().TRIGGER_KEYS, key); }
  /** @param {string} key @returns {boolean} */
  function isKnownKey(key) { return Object.prototype.hasOwnProperty.call(KNOWN_CONFIG, key); }

  /** @param {any} s @returns {boolean} spreadsheet formula / control character start */
  function badText(s) { return /[\p{Cc}]/u.test(String(s).replace(/[\n\t]/g, '')); }

  /** Key shape of a NEW Config key. @param {any} key @returns {boolean} */
  function keyOk(key) { return typeof key === 'string' && /^[a-z][a-z0-9_.]{1,59}$/.test(key); }

  /**
   * Type/bounds validation of one Config value. Known bounds CLAMP (clamped=true); a wrong type is rejected.
   * @param {string} key @param {string} type Config.Type of the row (or of the new key) @param {any} raw
   * @returns {{ok:true, value:string, type:string, clamped:boolean}|{ok:false, msg:string}}
   */
  function validateConfigValue(key, type, raw) {
    if (isTriggerKey(key)) { // trigger keys: strict whitelist/range validator, no clamping
      var tv = sc().validateValue(key, raw);
      return tv.ok ? { ok: true, value: tv.value, type: sc().TRIGGER_KEYS[key].type, clamped: false } : { ok: false, msg: tv.msg };
    }
    var known = isKnownKey(key) ? KNOWN_CONFIG[key] : null;
    var t = known ? known.type : String(type || '');
    if (CONFIG_TYPES.indexOf(t) < 0) return { ok: false, msg: 'Typ muss int, num, text, bool oder json sein.' };
    var label = known ? known.label : key;
    if (t === 'bool') {
      var b = sc().validateValue('research_enabled', raw); // same bool normaliser (TRUE/FALSE)
      return b.ok ? { ok: true, value: b.value, type: t, clamped: false } : { ok: false, msg: label + ': Wert muss An/Aus sein.' };
    }
    if (t === 'int' || t === 'num') {
      if (dateLike(raw)) return { ok: false, msg: label + ': Datumswerte sind nicht zulässig (nur Zahl).' };
      var s = String(raw == null ? '' : raw).trim().replace(',', '.');
      if (!/^\d+(\.\d+)?$/.test(s)) return { ok: false, msg: label + ': ' + (t === 'int' ? 'nur ganze, nicht negative Zahlen.' : 'nur nicht negative Zahlen (z. B. 0,5).') };
      var n = Number(s);
      if (!isFinite(n)) return { ok: false, msg: label + ': keine gültige Zahl.' };
      if (t === 'int') {
        if (!Number.isInteger(n)) return { ok: false, msg: label + ': nur ganze Zahlen.' };
      }
      var lo = known && known.min != null ? known.min : 0, hi = known && known.max != null ? known.max : 1e9;
      var clamped = false;
      if (!(known && known.zeroOff && n === 0)) {
        if (n < lo) { n = lo; clamped = true; }
        if (n > hi) { n = hi; clamped = true; }
      }
      return { ok: true, value: String(n), type: t, clamped: clamped };
    }
    if (t === 'json') {
      var parsed = raw;
      if (typeof raw === 'string') { try { parsed = JSON.parse(raw); } catch { return { ok: false, msg: label + ': kein gültiges JSON.' }; } }
      if (parsed === undefined) return { ok: false, msg: label + ': kein gültiges JSON.' };
      var js = JSON.stringify(parsed);
      if (js.length > MAX_JSON) return { ok: false, msg: label + ': JSON zu lang (max. ' + MAX_JSON + ' Zeichen).' };
      return { ok: true, value: js, type: t, clamped: false };
    }
    // text
    var tx = String(raw == null ? '' : raw).trim();
    if (tx.length > MAX_TEXT) return { ok: false, msg: label + ': Text zu lang (max. ' + MAX_TEXT + ' Zeichen).' };
    if (badText(tx)) return { ok: false, msg: label + ': Steuerzeichen sind nicht zulässig.' };
    if (known && known.url && !/^https:\/\/[A-Za-z0-9._~:/?#@!$&()*+,;=%-]+$/.test(tx)) return { ok: false, msg: label + ': muss eine https-Adresse sein.' };
    return { ok: true, value: tx, type: t, clamped: false };
  }

  /**
   * Config upsert for ANY key. req.type is only used to create a key that is neither known nor present (Type of an existing row is fixed).
   * @param {string[]} header @param {any[][]} rows Config rows (tail window) @param {{key:string, value:any, baseRev:any, type?:string}} req @param {string} nowIso
   * @returns {{ok:true, row:any[], before:any[]|null, action:'create'|'update', clamped:boolean, label:string}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateConfigSave(header, rows, req, nowIso) {
    var key = String(req.key == null ? '' : req.key).trim();
    var ki = header.indexOf('Key'), vi = header.indexOf('Value'), ti = header.indexOf('Type'), di = header.indexOf('Description'), ui = header.indexOf('Updated_At'), ri = header.indexOf('Rev');
    if (ki < 0 || vi < 0) return { ok: false, err: { code: 'VALIDATION', msg: 'Config-Tab ohne Spalten Key/Value.' } };
    var idx = -1;
    for (var i = 0; i < rows.length; i++) if (String(rows[i][ki]).trim() === key) idx = i; // last row wins
    if (idx < 0 && !isTriggerKey(key) && !isKnownKey(key) && !keyOk(key)) return { ok: false, err: { code: 'VALIDATION', msg: 'Schlüssel: nur a–z, 0–9, _ und . (2–60 Zeichen, mit Buchstabe beginnend).' } };
    if (!key) return { ok: false, err: { code: 'VALIDATION', msg: 'Schlüssel fehlt.' } };
    var curType = idx >= 0 && ti >= 0 ? String(rows[idx][ti]).trim() : '';
    var type = curType || (isTriggerKey(key) ? sc().TRIGGER_KEYS[key].type : isKnownKey(key) ? KNOWN_CONFIG[key].type : String(req.type || ''));
    var v = validateConfigValue(key, type, req.value);
    if (!v.ok) return { ok: false, err: { code: 'VALIDATION', msg: v.msg } };
    var baseRev = typeof req.baseRev === 'number' ? req.baseRev : (typeof req.baseRev === 'string' && /^\d+$/.test(req.baseRev) ? Number(req.baseRev) : NaN);
    if (!Number.isInteger(baseRev)) return { ok: false, err: { code: 'VALIDATION', msg: 'baseRev fehlt oder ist ungültig.' } };
    var curRev = idx >= 0 ? sc().revOf(rows[idx][ri]) : 0;
    if (baseRev !== curRev) return { ok: false, err: { code: 'STALE_REV', msg: 'Der Wert wurde inzwischen geändert (Rev ' + curRev + ' statt ' + baseRev + '). Bitte neu laden.' } };
    var label = isTriggerKey(key) ? sc().TRIGGER_KEYS[key].label : isKnownKey(key) ? KNOWN_CONFIG[key].label : key;
    var row = idx >= 0 ? rows[idx].slice() : header.map(function () { return ''; });
    while (row.length < header.length) row.push('');
    row[ki] = key; row[vi] = v.value;
    if (ti >= 0) row[ti] = v.type; // an existing row keeps its type (v.type === curType there)
    if (di >= 0 && String(row[di]).trim() === '') row[di] = label;
    if (ui >= 0) row[ui] = nowIso;
    if (ri >= 0) row[ri] = curRev + 1;
    return { ok: true, row: row, before: idx >= 0 ? rows[idx] : null, action: idx >= 0 ? 'update' : 'create', clamped: v.clamped, label: label };
  }

  /**
   * Catalogue for the Config page: every sheet row + every known/trigger key that is not yet in the sheet.
   * @param {string[]} header @param {any[][]} rows
   * @returns {Array<{key:string, value:string, type:string, description:string, rev:number, advanced:boolean, known:boolean, inSheet:boolean, label:string, min?:number, max?:number, unit?:string, zeroOff?:boolean}>}
   */
  function configCatalog(header, rows) {
    var ki = header.indexOf('Key'), vi = header.indexOf('Value'), ti = header.indexOf('Type'), di = header.indexOf('Description'), ri = header.indexOf('Rev');
    /** @type {Record<string, any>} */ var byKey = Object.create(null);
    /** @type {string[]} */ var order = [];
    rows.forEach(function (r) {
      var k = String(r[ki] == null ? '' : r[ki]).trim();
      if (!k) return;
      if (!(k in byKey)) order.push(k);
      byKey[k] = r; // last wins
    });
    Object.keys(sc().TRIGGER_KEYS).concat(Object.keys(KNOWN_CONFIG)).forEach(function (k) { if (!(k in byKey)) { byKey[k] = null; order.push(k); } });
    return order.map(function (k) {
      var r = byKey[k];
      var kn = isKnownKey(k) ? KNOWN_CONFIG[k] : null;
      var tr = isTriggerKey(k) ? sc().TRIGGER_KEYS[k] : null;
      var e = {
        key: k, value: r ? String(r[vi] == null ? '' : r[vi]) : '', type: r ? String(r[ti] || '') : (tr ? tr.type : kn ? kn.type : ''),
        description: r ? String(r[di] == null ? '' : r[di]) : '', rev: r ? sc().revOf(r[ri]) : 0, advanced: !tr, known: !!(kn || tr), inSheet: !!r,
        label: tr ? tr.label : kn ? kn.label : k
      };
      var lim = tr || kn;
      if (lim && /** @type {any} */ (lim).min != null && !(tr && tr.range)) /** @type {any} */ (e).min = /** @type {any} */ (lim).min;
      if (lim && /** @type {any} */ (lim).max != null && !(tr && tr.range)) /** @type {any} */ (e).max = /** @type {any} */ (lim).max;
      if (kn && kn.unit) /** @type {any} */ (e).unit = kn.unit;
      if (kn && kn.zeroOff) /** @type {any} */ (e).zeroOff = true;
      return e;
    });
  }

  // ---------------- RuleParams (TAB-28) ----------------
  var PARAM_STATUS = ['active', 'superseded'];

  /**
   * Complete catalogue of all RuleParams read by planning, validation, load, progression, time estimation,
   * learning, and review rules. Every entry is visible in the Frontend ("Rechenparameter") so nothing stays hidden in code.
   * @typedef {{label:string, unit:string, scope:string, defaultValue:number|null, description:string}} KnownParam
   * @type {Record<string, KnownParam>}
   */
  var KNOWN_PARAMS = {
    'corridor.target.min': { label: 'Wochenziel Sätze (Minimum)', unit: 'sets', scope: 'global', defaultValue: 12, description: 'Unteres Zielvolumen pro Muskelgruppe und Woche' },
    'corridor.target.max': { label: 'Wochenziel Sätze (Maximum)', unit: 'sets', scope: 'global', defaultValue: 16, description: 'Oberes Zielvolumen pro Muskelgruppe und Woche' },
    'corridor.ok.min': { label: 'Volumen-Korridor OK (Minimum)', unit: 'sets', scope: 'global', defaultValue: 10, description: 'Untergrenze des akzeptablen Wochenvolumens' },
    'corridor.ok.max': { label: 'Volumen-Korridor OK (Maximum)', unit: 'sets', scope: 'global', defaultValue: 20, description: 'Obergrenze des akzeptablen Wochenvolumens' },
    'session.group_cap': { label: 'Satzlimit je Muskelgruppe und Einheit', unit: 'sets', scope: 'global', defaultValue: 11, description: 'Maximale Sätze derselben Muskelgruppe in einer Einheit' },
    'cap.week.calves': { label: 'Wochenlimit Waden', unit: 'sets', scope: 'global', defaultValue: 8, description: 'Spezifische Wochenobergrenze für Waden' },
    'plan.max_sets': { label: 'Max. Sätze je Übung in der Planung', unit: 'sets', scope: 'global', defaultValue: 4, description: 'Verteilt weiteres Volumen auf andere Übungen' },
    'plan.default_rep_min': { label: 'Standard-Wiederholungen (Min.)', unit: 'reps', scope: 'global', defaultValue: 8, description: 'Untere Wiederholungsgrenze für neu geplante Übungen' },
    'plan.default_rep_max': { label: 'Standard-Wiederholungen (Max.)', unit: 'reps', scope: 'global', defaultValue: 12, description: 'Obere Wiederholungsgrenze für neu geplante Übungen' },
    'plan.default_rest_sec': { label: 'Standard-Satzpause', unit: 'sec', scope: 'global', defaultValue: 120, description: 'Satzpause in Sekunden für neu geplante Übungen' },
    'hard_set.max_rir': { label: 'Harter Satz: max. RIR', unit: 'rir', scope: 'global', defaultValue: 4, description: 'Ab diesem RIR-Wert zählt ein Satz noch als harter Satz' },
    'indirect.weight': { label: 'Gewichtung indirekter Sätze', unit: 'ratio', scope: 'global', defaultValue: 0.5, description: 'Anteil indirekter Muskelsätze am Wochenvolumen' },
    'weight.range.min': { label: 'Gewichtsbereich Minimum', unit: 'kg', scope: 'global', defaultValue: -100, description: 'Kleinster zulässiger Gewichtswert (negativ für Gegengewicht)' },
    'weight.range.max': { label: 'Gewichtsbereich Maximum', unit: 'kg', scope: 'global', defaultValue: 500, description: 'Größter zulässiger Gewichtswert' },
    'backoff.pct.default': { label: 'Back-off Faktor (Standard)', unit: 'ratio', scope: 'global', defaultValue: 0.88, description: 'Anteil am Top-Set-Gewicht für Back-off-Sätze' },
    'backoff.pct.deviation': { label: 'Back-off Faktor (Abweichung)', unit: 'ratio', scope: 'global', defaultValue: 0.85, description: 'Abweichender Faktor bei geringerem Zielgewicht' },
    'top.reps.min': { label: 'Top-Set Wiederholungen (Min.)', unit: 'reps', scope: 'global', defaultValue: 4, description: 'Untere Wiederholungsgrenze für Top-Sets' },
    'top.reps.max': { label: 'Top-Set Wiederholungen (Max.)', unit: 'reps', scope: 'global', defaultValue: 6, description: 'Obere Wiederholungsgrenze für Top-Sets' },
    'backoff.reps.min': { label: 'Back-off Wiederholungen (Min.)', unit: 'reps', scope: 'global', defaultValue: 8, description: 'Untere Wiederholungsgrenze für Back-offs' },
    'backoff.reps.max': { label: 'Back-off Wiederholungen (Max.)', unit: 'reps', scope: 'global', defaultValue: 10, description: 'Obere Wiederholungsgrenze für Back-offs' },
    'backoff.sets': { label: 'Anzahl Back-off-Sätze', unit: 'sets', scope: 'global', defaultValue: 2, description: 'Mindestanzahl Back-off-Sätze nach einem Top-Set' },
    'rir.multi.min': { label: 'Ziel-RIR Mehrgelenk (Min.)', unit: 'rir', scope: 'global', defaultValue: 1, description: 'Unterer Ziel-RIR für Mehrgelenksübungen' },
    'rir.multi.max': { label: 'Ziel-RIR Mehrgelenk (Max.)', unit: 'rir', scope: 'global', defaultValue: 2, description: 'Oberer Ziel-RIR für Mehrgelenksübungen' },
    'loadcheck.rir_margin': { label: 'Last-Check: RIR-Toleranz', unit: 'rir', scope: 'global', defaultValue: 1, description: 'Erlaubte Abweichung vom Ziel-RIR beim Last-Check' },
    'loadcheck.step_pct': { label: 'Last-Check: Schrittschwelle (%)', unit: '%', scope: 'global', defaultValue: 8, description: 'Abweichung in Prozent für Last-Check-Warnungen' },
    'inc.assisted': { label: 'Steigerungsschritt assistiert', unit: 'kg', scope: 'global', defaultValue: 2.5, description: 'Gewichtsschritt bei assistierten Übungen' },
    'inc.top.lower.min': { label: 'Top-Set-Steigerung Unterkörper (Min.)', unit: 'kg', scope: 'global', defaultValue: 2.5, description: 'Unterer Steigerungsschritt für Unterkörper-Top-Sets' },
    'inc.top.lower.max': { label: 'Top-Set-Steigerung Unterkörper (Max.)', unit: 'kg', scope: 'global', defaultValue: 5, description: 'Oberer Steigerungsschritt für Unterkörper-Top-Sets' },
    'inc.top.upper': { label: 'Top-Set-Steigerung Oberkörper', unit: 'kg', scope: 'global', defaultValue: 2.5, description: 'Steigerungsschritt für Oberkörper-Top-Sets' },
    'plate.step.default': { label: 'Standard-Gewichtsstufe', unit: 'kg', scope: 'global', defaultValue: 2.5, description: 'Fallback-Stufe, wenn keine Übungsstufe gesetzt ist' },
    'time.cap.weekday': { label: 'Zeitlimit Werktag', unit: 'min', scope: 'global', defaultValue: 60, description: 'Maximale Dauer einer Einheit unter der Woche' },
    'time.cap.weekend': { label: 'Zeitlimit Wochenende', unit: 'min', scope: 'global', defaultValue: 75, description: 'Maximale Dauer einer Einheit am Wochenende' },
    'time.util.min_ratio': { label: 'Mindest-Zeitauslastung', unit: 'ratio', scope: 'global', defaultValue: 0.85, description: 'Anteil des geplanten Zeitbudgets, der genutzt werden soll (0 = aus)' },
    'est.multi.min': { label: 'Zeitschätzung: Mehrgelenk je Satz', unit: 'min', scope: 'global', defaultValue: 3.75, description: 'Geschätzte Minuten pro Mehrgelenks-Satz' },
    'est.iso.min': { label: 'Zeitschätzung: Isolation je Satz', unit: 'min', scope: 'global', defaultValue: 2, description: 'Geschätzte Minuten pro Isolations-Satz' },
    'est.superset_round.min': { label: 'Zeitschätzung: Supersatz-Runde', unit: 'min', scope: 'global', defaultValue: 3.75, description: 'Geschätzte Minuten pro Supersatz-Runde' },
    'est.overhead.min': { label: 'Zeitschätzung: Aufwärmen/Wechsel', unit: 'min', scope: 'global', defaultValue: 8, description: 'Pauschaler Zeitanteil pro Einheit' },
    'deload.load.pct': { label: 'Deload: Lastreduktion', unit: 'ratio', scope: 'global', defaultValue: 0.2, description: 'Anteilige Gewichtsreduktion im Deload (0,2 = 20 %)' },
    'deload.reps.add.min': { label: 'Deload: Zusatz-Wdh. (Min.)', unit: 'reps', scope: 'global', defaultValue: 3, description: 'Mindestens zusätzliche Wiederholungen im Deload' },
    'deload.reps.add.max': { label: 'Deload: Zusatz-Wdh. (Max.)', unit: 'reps', scope: 'global', defaultValue: 5, description: 'Maximal zusätzliche Wiederholungen im Deload' },
    'deload.reps.cap': { label: 'Deload: Wiederholungs-Deckel', unit: 'reps', scope: 'global', defaultValue: 15, description: 'Maximale Zielwiederholungen im Deload' },
    'deload.sleep_drop_min': { label: 'Deload-Signal: Schlafabfall', unit: 'min', scope: 'global', defaultValue: 30, description: 'Wochenschlaf-Rückgang gegenüber Vorwochen für Deload-Hinweis' },
    'e1rm.max_reps_rir': { label: 'e1RM: max. Wdh. + RIR', unit: 'reps', scope: 'global', defaultValue: 6, description: 'Höchstsumme aus Wiederholungen und RIR für e1RM-Berechnung' },
    'plateau.weeks': { label: 'Plateau-Fenster (Wochen)', unit: 'weeks', scope: 'global', defaultValue: 3, description: 'Anzahl Wochen ohne Fortschritt für Plateau-Erkennung' },
    'plateau.tol_pct': { label: 'Plateau-Toleranz (%)', unit: '%', scope: 'global', defaultValue: 2, description: 'Prozentuale Toleranz für Stagnation' },
    'week.replan.load_sets': { label: 'Umplanung: Satz-Abweichung', unit: 'sets', scope: 'global', defaultValue: 2, description: 'Ab dieser Abweichung zum Wochenplan wird umgeplant' },
    'week.replan.time_min': { label: 'Umplanung: Zeit-Abweichung', unit: 'min', scope: 'global', defaultValue: 15, description: 'Ab dieser Minuten-Abweichung wird umgeplant' },
    'learning.rpe_mod.sets': { label: 'RPE-Korrektur: Satz-Reduktion', unit: 'sets', scope: 'global', defaultValue: 1, description: 'Um wie viele Sätze bei anhaltend hoher RPE gesenkt wird (1–2)' },
    'learning.rpe_mod.weeks': { label: 'RPE-Korrektur: Wochen in Folge', unit: 'weeks', scope: 'global', defaultValue: 3, description: 'Anzahl vollständiger Wochen über der Schwelle (2–6)' },
    'learning.rpe_mod.threshold': { label: 'RPE-Korrektur: Schwelle', unit: 'rpe', scope: 'global', defaultValue: 9, description: 'Mittlere Session-RPE, ab der das Volumen gesenkt wird' },
    'learning.rpe_mod.min_sessions': { label: 'RPE-Korrektur: Min. Einheiten/Woche', unit: 'sessions', scope: 'global', defaultValue: 2, description: 'Mindestanzahl beendeter Einheiten je Woche' },
    'learning.runtime.calibration.min': { label: 'Laufzeit-Kalibrierung', unit: 'min', scope: 'global', defaultValue: null, description: 'Vom Lernsystem geschätzte Abweichung der Dauer (optional)' },
    'nutrition.protein_g_per_kg.min': { label: 'Proteinziel (Min.)', unit: 'g/kg', scope: 'global', defaultValue: 1.6, description: 'Untergrenze der Protein-Empfehlung pro kg Körpergewicht' },
    'nutrition.protein_g_per_kg.max': { label: 'Proteinziel (Max.)', unit: 'g/kg', scope: 'global', defaultValue: 2.2, description: 'Obergrenze der Protein-Empfehlung pro kg Körpergewicht' },
    'nutrition.surplus_kcal.min': { label: 'Kalorienüberschuss (Min.)', unit: 'kcal', scope: 'global', defaultValue: 200, description: 'Untere Grenze des Überschuss-Evidenzbands' },
    'nutrition.surplus_kcal.max': { label: 'Kalorienüberschuss (Max.)', unit: 'kcal', scope: 'global', defaultValue: 500, description: 'Obere Grenze des Überschuss-Evidenzbands' }
  };

  /**
   * Known parameters that do not yet have an active row in RuleParams.
   * @param {Array<{Param_ID?:any, Status?:any}>} items
   * @returns {Array<{paramId:string, label:string, unit:string, scope:string, defaultValue:number|null, description:string}>}
   */
  function missingParams(items) {
    /** @type {Record<string,boolean>} */ var active = Object.create(null);
    (items || []).forEach(function (it) {
      var id = str(it && it.Param_ID);
      if (id && str(it && it.Status) !== 'superseded') active[id] = true;
    });
    return Object.keys(KNOWN_PARAMS).filter(function (id) { return !active[id]; }).map(function (id) {
      var k = KNOWN_PARAMS[id];
      return { paramId: id, label: k.label, unit: k.unit, scope: k.scope, defaultValue: k.defaultValue, description: k.description };
    });
  }

  /** @param {any} v @returns {string} */
  function str(v) { return String(v == null ? '' : v).trim(); }
  /** @param {string} nowIso @returns {string} YYYY-MM-DD */
  function dayOf(nowIso) { return String(nowIso).slice(0, 10); }
  /** @param {any} v @returns {boolean} */
  function dateOk(v) { return /^\d{4}-\d{2}-\d{2}$/.test(String(v)) && !isNaN(Date.parse(String(v) + 'T00:00:00Z')); }

  /**
   * RuleParams save: create (req.create === true; Param_ID+Scope must be new) or update (existing Param_ID+Scope, baseRev = its Rev).
   * @param {string[]} header @param {any[][]} rows @param {{paramId:string, scope:string, value:any, unit:any, principleId:any, validFrom?:any, status?:any, baseRev:any, create?:boolean}} req @param {string} nowIso
   * @returns {{ok:true, row:any[], before:any[]|null, action:'create'|'update', entityId:string}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateParamSave(header, rows, req, nowIso) {
    var fail = function (/** @type {string} */ msg, /** @type {string} */ code = '') { return { ok: /** @type {false} */ (false), err: { code: code || 'VALIDATION', msg: msg } }; };
    var col = function (/** @type {string} */ n) { return header.indexOf(n); };
    var ci = { id: col('Param_ID'), sc: col('Scope'), va: col('Value'), un: col('Unit'), pr: col('Principle_ID'), vf: col('Valid_From'), st: col('Status'), rv: col('Rev') };
    if (ci.id < 0 || ci.sc < 0 || ci.va < 0 || ci.rv < 0) return fail('RuleParams-Tab ohne die Spalten Param_ID/Scope/Value/Rev.');
    var paramId = str(req.paramId), scope = str(req.scope);
    if (!/^[A-Za-z][A-Za-z0-9_.]{1,59}$/.test(paramId)) return fail('Parameter-ID: nur Buchstaben, Ziffern, _ und . (2–60 Zeichen, mit Buchstabe beginnend).');
    if (!/^[A-Za-z0-9_.:-]{1,40}$/.test(scope)) return fail('Geltungsbereich: 1–40 Zeichen aus Buchstaben, Ziffern, _ . : -.');
    if (dateLike(req.value)) return fail('Wert: Datumswerte sind nicht zulässig (nur Zahl).');
    var vs = str(req.value).replace(',', '.');
    if (!/^-?\d+(\.\d+)?$/.test(vs) || !isFinite(Number(vs)) || Math.abs(Number(vs)) > 1e6) return fail('Wert: Zahl zwischen -1.000.000 und 1.000.000 (z. B. 2,5).');
    var unit = str(req.unit);
    if (!unit || unit.length > 20 || badText(unit) || /^[=+\-@]/.test(unit)) return fail('Einheit: 1–20 Zeichen, nicht mit = + - @ beginnend.');
    var principleId = str(req.principleId);
    if (principleId && !/^[A-Za-z0-9_.-]{1,40}$/.test(principleId)) return fail('Prinzip-ID: 1–40 Zeichen aus Buchstaben, Ziffern, _ . - (oder leer lassen).');
    var status = req.status == null || str(req.status) === '' ? 'active' : str(req.status);
    if (PARAM_STATUS.indexOf(status) < 0) return fail('Status muss active oder superseded sein.');
    var validFrom = req.validFrom == null || str(req.validFrom) === '' ? dayOf(nowIso) : str(req.validFrom);
    if (!dateOk(validFrom)) return fail('Gültig ab: Datum als JJJJ-MM-TT.');
    var baseRev = typeof req.baseRev === 'number' ? req.baseRev : (typeof req.baseRev === 'string' && /^\d+$/.test(req.baseRev) ? Number(req.baseRev) : NaN);
    if (!Number.isInteger(baseRev)) return fail('baseRev fehlt oder ist ungültig.');
    var idx = -1;
    for (var i = 0; i < rows.length; i++) if (str(rows[i][ci.id]) === paramId && str(rows[i][ci.sc]) === scope) idx = i;
    if (req.create === true) {
      if (idx >= 0) return fail('Parameter „' + paramId + '“ (' + scope + ') existiert bereits — bitte dort bearbeiten.');
      if (baseRev !== 0) return fail('baseRev muss beim Anlegen 0 sein.');
    } else {
      if (idx < 0) return fail('Parameter „' + paramId + '“ (' + scope + ') nicht gefunden.', 'NOT_FOUND');
      var curRev = sc().revOf(rows[idx][ci.rv]);
      if (baseRev !== curRev) return fail('Der Wert wurde inzwischen geändert (Rev ' + curRev + ' statt ' + baseRev + '). Bitte neu laden.', 'STALE_REV');
    }
    var row = idx >= 0 ? rows[idx].slice() : header.map(function () { return ''; });
    while (row.length < header.length) row.push('');
    row[ci.id] = paramId; row[ci.sc] = scope; row[ci.va] = String(Number(vs));
    if (ci.un >= 0) row[ci.un] = unit;
    if (ci.pr >= 0) row[ci.pr] = principleId;
    if (ci.vf >= 0) row[ci.vf] = validFrom;
    if (ci.st >= 0) row[ci.st] = status;
    row[ci.rv] = (idx >= 0 ? sc().revOf(rows[idx][ci.rv]) : 0) + 1;
    return { ok: true, row: row, before: idx >= 0 ? rows[idx] : null, action: idx >= 0 ? 'update' : 'create', entityId: paramId + '|' + scope };
  }

  // ---------------- Principles (TAB-20) ----------------
  /**
   * Evidence_Refs: JSON array of short strings (or a JSON string of such an array, or '' = none) -> canonical JSON text.
   * @param {any} raw @returns {{ok:true, value:string}|{ok:false, msg:string}}
   */
  function evidenceValue(raw) {
    var arr = raw;
    if (raw == null || str(raw) === '') return { ok: true, value: '' };
    if (typeof raw === 'string') { try { arr = JSON.parse(raw); } catch { return { ok: false, msg: 'Quellen: kein gültiges JSON.' }; } }
    if (!Array.isArray(arr)) return { ok: false, msg: 'Quellen: Liste erwartet.' };
    if (arr.length > 30) return { ok: false, msg: 'Quellen: höchstens 30 Einträge.' };
    /** @type {string[]} */ var out = [];
    for (var i = 0; i < arr.length; i++) {
      var s = str(arr[i]);
      if (!s) continue;
      if (s.length > 300 || badText(s)) return { ok: false, msg: 'Quellen: Eintrag zu lang (max. 300 Zeichen) oder mit Steuerzeichen.' };
      out.push(s);
    }
    return { ok: true, value: out.length ? JSON.stringify(out) : '' };
  }

  /**
   * Principles save. create=true: new Principle_ID (Version 1, current). Else: edit = NEW version row (max Version + 1, current) and the
   * previous current row becomes superseded (Rev+1). baseRev = Rev of the current row the editor saw (STALE_REV otherwise).
   * @param {string[]} header @param {any[][]} rows
   * @param {{principleId:string, title:any, text:any, evidenceRefs?:any, driveFileId?:any, baseRev:any, create?:boolean}} req @param {string} nowIso
   * @returns {{ok:true, action:'create'|'update', entityId:string, newRow:any[], oldRow:any[]|null, oldBefore:any[]|null}|{ok:false, err:{code:string,msg:string}}}
   */
  function validatePrincipleSave(header, rows, req, nowIso) {
    var fail = function (/** @type {string} */ msg, /** @type {string} */ code = '') { return { ok: /** @type {false} */ (false), err: { code: code || 'VALIDATION', msg: msg } }; };
    var col = function (/** @type {string} */ n) { return header.indexOf(n); };
    var c = { id: col('Principle_ID'), ve: col('Version'), ti: col('Title'), tx: col('Text_DE'), ev: col('Evidence_Refs'), vf: col('Valid_From'), st: col('Status'), dr: col('Drive_File_ID'), rv: col('Rev') };
    if (c.id < 0 || c.ve < 0 || c.ti < 0 || c.tx < 0 || c.st < 0 || c.rv < 0) return fail('Principles-Tab ohne die Pflichtspalten.');
    var pid = str(req.principleId);
    if (!/^[A-Za-z0-9_.-]{2,40}$/.test(pid)) return fail('Prinzip-ID: 2–40 Zeichen aus Buchstaben, Ziffern, _ . -.');
    var title = str(req.title), text = String(req.text == null ? '' : req.text).trim();
    if (!title || title.length > 120 || badText(title)) return fail('Titel: 1–120 Zeichen ohne Steuerzeichen.');
    if (!text || text.length > 4000 || badText(text)) return fail('Text: 1–4000 Zeichen ohne Steuerzeichen.');
    var ev = evidenceValue(req.evidenceRefs);
    if (!ev.ok) return fail(ev.msg);
    var drive = str(req.driveFileId);
    if (drive && !/^[A-Za-z0-9_-]{5,100}$/.test(drive)) return fail('Drive-Datei-ID: nur Buchstaben, Ziffern, _ und -.');
    var baseRev = typeof req.baseRev === 'number' ? req.baseRev : (typeof req.baseRev === 'string' && /^\d+$/.test(req.baseRev) ? Number(req.baseRev) : NaN);
    if (!Number.isInteger(baseRev)) return fail('baseRev fehlt oder ist ungültig.');
    var maxV = 0, curIdx = -1;
    for (var i = 0; i < rows.length; i++) {
      if (str(rows[i][c.id]) !== pid) continue;
      var v = Number(rows[i][c.ve]);
      if (isFinite(v) && v > maxV) maxV = v;
    }
    for (var j = 0; j < rows.length; j++) { // the current row = the highest version with Status current (a legacy sheet may hold several: the highest wins)
      if (str(rows[j][c.id]) !== pid || str(rows[j][c.st]) !== 'current') continue;
      if (curIdx < 0 || Number(rows[j][c.ve]) >= Number(rows[curIdx][c.ve])) curIdx = j;
    }
    /** @type {any[]} */ var newRow = header.map(function () { return ''; });
    newRow[c.id] = pid; newRow[c.ve] = maxV + 1; newRow[c.ti] = title; newRow[c.tx] = text;
    if (c.ev >= 0) newRow[c.ev] = ev.value;
    if (c.vf >= 0) newRow[c.vf] = dayOf(nowIso);
    newRow[c.st] = 'current';
    if (c.dr >= 0) newRow[c.dr] = drive;
    newRow[c.rv] = 1;
    if (req.create === true) {
      if (maxV > 0) return fail('Prinzip „' + pid + '“ existiert bereits — bitte dort bearbeiten.');
      if (baseRev !== 0) return fail('baseRev muss beim Anlegen 0 sein.');
      return { ok: true, action: 'create', entityId: pid + '@1', newRow: newRow, oldRow: null, oldBefore: null };
    }
    if (maxV === 0) return fail('Prinzip „' + pid + '“ nicht gefunden.', 'NOT_FOUND');
    if (curIdx < 0) return fail('Prinzip „' + pid + '“ hat keine aktuelle Version (Status current).', 'VALIDATION');
    var curRev = sc().revOf(rows[curIdx][c.rv]);
    if (baseRev !== curRev) return fail('Das Prinzip wurde inzwischen geändert (Rev ' + curRev + ' statt ' + baseRev + '). Bitte neu laden.', 'STALE_REV');
    newRow[c.rv] = curRev + 1; // continues the principle's Rev line: an editor that still holds the previous version's Rev must hit STALE_REV, not silently overwrite the new version
    var oldRow = rows[curIdx].slice();
    while (oldRow.length < header.length) oldRow.push('');
    oldRow[c.st] = 'superseded'; oldRow[c.rv] = curRev + 1;
    return { ok: true, action: 'update', entityId: pid + '@' + (maxV + 1), newRow: newRow, oldRow: oldRow, oldBefore: rows[curIdx] };
  }

  return {
    CONFIG_TYPES: CONFIG_TYPES, KNOWN_CONFIG: KNOWN_CONFIG, KNOWN_PARAMS: KNOWN_PARAMS, PARAM_STATUS: PARAM_STATUS, isTriggerKey: isTriggerKey, isKnownKey: isKnownKey,
    missingParams: missingParams,
    validateConfigValue: validateConfigValue, validateConfigSave: validateConfigSave, configCatalog: configCatalog,
    validateParamSave: validateParamSave, validatePrincipleSave: validatePrincipleSave, evidenceValue: evidenceValue
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ParamCore;
