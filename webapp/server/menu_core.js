// @ts-check
'use strict';
/**
 * Admin menu / start tab / target-vs-actual dashboard core (P18-P20): PURE (no Sheet, no UI, no clock). Admin_menu.gs does the I/O.
 * Global `MenuCore` (build.mjs ships dist/MenuCore.gs). UNVERIFIED in Apps Script: see docs/webapp/handoff/ui-patterns-user-checks.md (steps 11-13).
 */
var MenuCore = (function () {
  /** Target keys the menu may write to Config (Key -> allowed range). Anything else is refused, so a typo never creates a stray Config row. */
  var TARGET_KEYS = [
    { key: 'target.kcal', label: 'Kalorien Ø pro Tag (kcal)', min: 1000, max: 6000 },
    { key: 'target.protein_min_g', label: 'Protein Ø pro Tag, Untergrenze (g)', min: 30, max: 400 },
    { key: 'target.protein_max_g', label: 'Protein Ø pro Tag, Obergrenze (g)', min: 30, max: 400 },
    { key: 'dash.sessions_target', label: 'Einheiten pro Trainingswoche', min: 1, max: 7, int: true },
    { key: 'dash.gain_min_pct', label: 'Gewichtszunahme pro Woche, Untergrenze (%)', min: -2, max: 3 },
    { key: 'dash.gain_max_pct', label: 'Gewichtszunahme pro Woche, Obergrenze (%)', min: -2, max: 3 },
    { key: 'dash.tolerance_pct', label: 'Toleranz für "knapp daneben" (%)', min: 0, max: 100 },
  ];
  /** Defaults per D97 (docs/webapp/decided_rules.md: 5 sessions, +0.25-0.5 %/week gain, protein 110-152 g, tolerance 10 %); the menu_test pin test fails when either side drifts. kcal has NO default: no source states a fixed target. */
  /** @type {Record<string, number>} */
  var DEFAULTS = { 'dash.sessions_target': 5, 'dash.gain_min_pct': 0.25, 'dash.gain_max_pct': 0.5, 'dash.tolerance_pct': 10, 'target.protein_min_g': 110, 'target.protein_max_g': 152 };

  /** Plain German or English decimal -> number; blank, text, date-like or thousands-dotted ("3.000") -> null. @param {any} v @returns {number|null} */
  function parseNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var raw = String(v == null ? '' : v).trim();
    if (/^-?[1-9]\d{0,2}\.\d{3}$/.test(raw)) return null; // "3.000": German thousands or English decimal? ambiguous, so no value rather than a wrong one
    var s = raw.replace(',', '.');
    if (!/^-?\d+(\.\d+)?$/.test(s)) return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  /**
   * uiPrompt: one text prompt. ui = {prompt(title,text)->{ok:boolean,text:string}, alert(title,text)}.
   * @param {any} ui @param {string} title @param {string} text @returns {string|null} trimmed text, null when cancelled or empty
   */
  function uiPrompt(ui, title, text) {
    var r = ui.prompt(title, text);
    if (!r || !r.ok) return null;
    var t = String(r.text == null ? '' : r.text).trim();
    return t === '' ? null : t;
  }
  /**
   * uiNum: prompt for a number within [min,max]; decimal comma accepted. A bad value shows an alert and returns null (nothing is written).
   * @param {any} ui @param {string} title @param {string} text @param {{min?:number, max?:number}=} range @returns {number|null}
   */
  function uiNum(ui, title, text, range) {
    var t = uiPrompt(ui, title, text);
    if (t === null) return null;
    var n = parseNum(t), lo = range && range.min, hi = range && range.max;
    if (n === null || (typeof lo === 'number' && n < lo) || (typeof hi === 'number' && n > hi)) {
      ui.alert(title, '"' + t + '" ist keine gültige Zahl' + (typeof lo === 'number' && typeof hi === 'number' ? ' zwischen ' + lo + ' und ' + hi : '') + '. Es wurde nichts geändert.');
      return null;
    }
    return n;
  }
  /**
   * uiRun: runs one menu action. A thrown error becomes a short alert (message only, never a stack) and goes to log; the menu never dies silently.
   * @param {any} ui @param {string} label @param {() => any} fn @param {((label:string, e:any) => void)=} log @returns {{ok:boolean, result?:any, err?:string}}
   */
  function uiRun(ui, label, fn, log) {
    try {
      var result = fn();
      if (typeof result === 'string' && result) ui.alert(label, result);
      return { ok: true, result: result };
    } catch (e) {
      var msg = e && /** @type {any} */ (e).message ? String(/** @type {any} */ (e).message) : String(e);
      try { if (log) log(label, e); } catch { /* logging must never mask the alert */ }
      ui.alert(label, 'Fehlgeschlagen: ' + msg);
      return { ok: false, err: msg };
    }
  }
  /**
   * uiSelected: validates the user's selection before an action: active tab is one of `tabs`, selection is exactly one data row (row >= 2).
   * @param {{tab:string, row:number, rows:number}} sel @param {string[]} tabs @returns {{ok:true, row:number}|{ok:false, msg:string}}
   */
  function uiSelected(sel, tabs) {
    if (!sel || tabs.indexOf(sel.tab) < 0) return { ok: false, msg: 'Bitte zuerst den Tab ' + tabs.join(' oder ') + ' öffnen und eine Zeile markieren.' };
    if (sel.row < 2) return { ok: false, msg: 'Die Kopfzeile kann nicht gewählt werden. Bitte eine Datenzeile markieren.' };
    if (sel.rows !== 1) return { ok: false, msg: 'Bitte genau eine Zeile markieren (markiert: ' + sel.rows + ').' };
    return { ok: true, row: sel.row };
  }

  /**
   * Config upsert for one target key. Pure: returns what to write, the caller does the write.
   * @param {string[]} header Config header @param {any[][]} rows existing data rows @param {string} key @param {number} value @param {string} nowIso
   * @returns {{ok:true, rowIndex:number|null, row:any[]}|{ok:false, msg:string}} rowIndex = 0-based index in rows (null = append)
   */
  function configUpsert(header, rows, key, value, nowIso) {
    var spec = TARGET_KEYS.filter(function (k) { return k.key === key; })[0];
    if (!spec) return { ok: false, msg: 'Unbekannter Zielwert: ' + key };
    if (typeof value !== 'number' || !isFinite(value) || value < spec.min || value > spec.max) return { ok: false, msg: spec.label + ': Wert muss zwischen ' + spec.min + ' und ' + spec.max + ' liegen.' };
    var ki = header.indexOf('Key'), vi = header.indexOf('Value');
    if (ki < 0 || vi < 0) return { ok: false, msg: 'Config-Tab ohne Spalten Key/Value.' };
    var idx = -1;
    rows.forEach(function (r, i) { if (String(r[ki]).trim() === key) idx = i; });
    var row = idx >= 0 ? rows[idx].slice() : header.map(function () { return ''; });
    while (row.length < header.length) row.push('');
    value = Math.round(value * 100) / 100; // two decimals at most: "1.125"-like text would later read as ambiguous
    row[ki] = key; row[vi] = value;
    var ti = header.indexOf('Type'), upi = header.indexOf('Updated_At'), ri = header.indexOf('Rev'), di = header.indexOf('Description');
    if (ti >= 0 && row[ti] === '') row[ti] = spec.int ? 'int' : 'num'; // schema enum: int|num|text|bool|json
    if (di >= 0 && row[di] === '') row[di] = spec.label;
    if (upi >= 0) row[upi] = nowIso;
    if (ri >= 0) { var rv = parseNum(row[ri]); row[ri] = rv === null ? 1 : rv + 1; }
    return { ok: true, rowIndex: idx >= 0 ? idx : null, row: row };
  }

  /** @type {Record<string, string>} */
  var PAIRS = { 'target.protein_min_g': 'target.protein_max_g', 'dash.gain_min_pct': 'dash.gain_max_pct' };
  /**
   * min <= max guard for the paired keys (protein, weekly gain), against the value already in Config or the default.
   * @param {string} key @param {number} value @param {Record<string, any>} cfg @returns {string} '' when fine, else the message
   */
  function pairCheck(key, value, cfg) {
    var maxKey = PAIRS[key], minKey = '';
    for (var k in PAIRS) if (PAIRS[k] === key) minKey = k;
    if (maxKey) { var hi = cfgNum(cfg, maxKey); if (hi !== null && value > hi) return 'Die Untergrenze (' + value + ') läge über der Obergrenze (' + hi + '). Zuerst die Obergrenze anheben.'; }
    if (minKey) { var lo = cfgNum(cfg, minKey); if (lo !== null && value < lo) return 'Die Obergrenze (' + value + ') läge unter der Untergrenze (' + lo + '). Zuerst die Untergrenze senken.'; }
    return '';
  }

  /** Numeric Config value for a key; a date, text or blank cell (German sheet locale turns "1.2" into a date) falls back to the default, or null when there is none. @param {Record<string, any>} cfg @param {string} key @returns {number|null} */
  function cfgNum(cfg, key) {
    var n = parseNum(cfg ? cfg[key] : undefined);
    if (n !== null) return n;
    return Object.prototype.hasOwnProperty.call(DEFAULTS, key) ? DEFAULTS[key] : null;
  }

  /**
   * Target/actual judgement. Inside [min,max] = ok; outside: relative distance to the NEAREST edge <= tol % = warn ("knapp daneben"), else off.
   * No target or no actual = none (never a false green or red).
   * @param {number|null} actual @param {number|null} min @param {number|null} max @param {number} tolPct
   * @returns {{status:'ok'|'warn'|'off'|'none', deviationPct:number|null, deviationUnit?:number}} deviationUnit only when the nearest edge is 0
   */
  function judge(actual, min, max, tolPct) {
    if (actual === null || actual === undefined || (min === null && max === null)) return { status: 'none', deviationPct: null };
    var lo = min === null ? max : min, hi = max === null ? min : max;
    if (lo === null || hi === null) return { status: 'none', deviationPct: null };
    if (lo > hi) { var t = lo; lo = hi; hi = t; }
    if (actual >= lo && actual <= hi) return { status: 'ok', deviationPct: 0 };
    var edge = actual < lo ? lo : hi;
    if (edge === 0) { // no percentage of 0 exists: deviation in the metric's own unit; tolerance = tol % of the target span (0 for a point target 0 = any deviation is off)
      var du = Math.round((actual - edge) * 100) / 100;
      return { status: Math.abs(actual - edge) <= (Math.abs(hi - lo) * tolPct) / 100 ? 'warn' : 'off', deviationPct: null, deviationUnit: du };
    }
    var dev = Math.round((Math.abs(actual - edge) / Math.abs(edge)) * 1000) / 10;
    return { status: dev <= tolPct ? 'warn' : 'off', deviationPct: actual < lo ? -dev : dev };
  }

  /** Last COMPLETE training week (Fri-Do) before `todayIso`, and the week before it. Today is never part of it. The Friday comes from rules/volumeWeek.js (Rules.weekOf). @param {string} todayIso JJJJ-MM-TT @returns {{weekStart:string, prevWeekStart:string}} */
  function lastFullWeek(todayIso) {
    var DAY = 86400000;
    /** @param {number} ms */
    var iso = function (ms) { return new Date(ms).toISOString().slice(0, 10); };
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    var thisFri = Date.parse(R.weekOf(todayIso).slice(0, 10) + 'T00:00:00Z');
    return { weekStart: iso(thisFri - 7 * DAY), prevWeekStart: iso(thisFri - 14 * DAY) };
  }

  /** @type {Record<string, string>} */
  var STATUS_TEXT = { ok: 'OK', warn: 'Knapp daneben', off: 'Abweichung', none: '–' };
  /** @type {Record<string, string>} */
  var STATUS_COLOR = { ok: '#d9f2d9', warn: '#fff2cc', off: '#f8d7da', none: '#eeeeee' };
  /** @param {number|null} n @param {string=} unit @returns {string} German number text */
  function fmt(n, unit) { return n === null || n === undefined ? '–' : String(Math.round(n * 100) / 100).replace('.', ',') + (unit ? ' ' + unit : ''); }
  /** @param {number|null} lo @param {number|null} hi @param {string=} unit @returns {string} */
  function targetText(lo, hi, unit) {
    if (lo === null && hi === null) return 'Ziel fehlt';
    if (lo !== null && hi !== null && lo !== hi) return fmt(lo) + '–' + fmt(hi, unit);
    return fmt(lo === null ? hi : lo, unit);
  }

  /**
   * P20 dashboard rows for ONE complete training week.
   * @param {{sessionsDone:number, weightMean:number|null, prevWeightMean:number|null, kcal:number|null, protein:number|null, cfg:Record<string, any>}} d
   * @returns {Array<{metric:string, target:string, actual:string, deviation:string, status:string, statusText:string, color:string, basis:string, grey:boolean}>}
   */
  function dashboardRows(d) {
    var tol = cfgNum(d.cfg, 'dash.tolerance_pct') || 0;
    var rows = /** @type {any[]} */ ([]);
    /** @param {string} metric @param {number|null} actual @param {number|null} lo @param {number|null} hi @param {string} unit @param {string} basis */
    var add = function (metric, actual, lo, hi, unit, basis) {
      var j = judge(actual, lo, hi, tol);
      var missingTarget = lo === null && hi === null;
      rows.push({ metric: metric, target: targetText(lo, hi, unit), actual: actual === null ? 'Keine Daten' : fmt(actual, unit), deviation: j.deviationUnit !== undefined ? (j.deviationUnit > 0 ? '+' : '') + fmt(j.deviationUnit, unit) : j.deviationPct === null ? '–' : (j.deviationPct > 0 ? '+' : '') + fmt(j.deviationPct) + ' %',
        status: j.status, statusText: missingTarget ? 'Noch nicht verfügbar' : STATUS_TEXT[j.status], color: STATUS_COLOR[j.status], basis: basis, grey: missingTarget || actual === null });
    };
    var st = cfgNum(d.cfg, 'dash.sessions_target'), kc = cfgNum(d.cfg, 'target.kcal');
    add('Einheiten', d.sessionsDone, st, st, '', 'Sessions: abgeschlossene Einheiten der Woche');
    var gain = d.weightMean !== null && d.prevWeightMean !== null && d.prevWeightMean > 0 ? Math.round(((d.weightMean - d.prevWeightMean) / d.prevWeightMean) * 10000) / 100 : null;
    add('Gewichtstrend pro Woche', gain, cfgNum(d.cfg, 'dash.gain_min_pct'), cfgNum(d.cfg, 'dash.gain_max_pct'), '%', 'BodyMetrics: Ø Morgengewicht dieser Woche gegen die Vorwoche');
    add('Kalorien Ø pro Tag', d.kcal, kc, kc, 'kcal', 'BodyMetrics: Kcal_Avg der Woche');
    add('Protein Ø pro Tag', d.protein, cfgNum(d.cfg, 'target.protein_min_g'), cfgNum(d.cfg, 'target.protein_max_g'), 'g', 'BodyMetrics: Protein_g_Avg der Woche');
    return rows;
  }

  /**
   * P19 start tab content, exactly 16 rows x 2 columns (A1:B16). Value = {text} or {link:{url,label}}; a missing target is {text:'Noch nicht verfügbar', grey:true}.
   * @param {{webAppUrl:string, tabs:Record<string, number|null>}} a tabs: tab name -> sheet id (gid), null/missing = the tab does not exist
   * @returns {Array<[string, {text?:string, link?:{url:string, label:string}, grey?:boolean}]>}
   */
  function startRows(a) {
    var base = a.webAppUrl ? a.webAppUrl.replace(/\?.*$/, '') : '';
    /** @param {string} label @param {string} qs @returns {[string, any]} */
    var web = function (label, qs) { return [label, base ? { link: { url: base + qs, label: 'Öffnen' } } : { text: 'Noch nicht verfügbar', grey: true }]; };
    /** @param {string} label @param {string} tab @returns {[string, any]} */
    var tabLink = function (label, tab) {
      var gid = a.tabs ? a.tabs[tab] : null;
      return [label, gid === null || gid === undefined ? { text: 'Noch nicht verfügbar', grey: true } : { link: { url: '#gid=' + gid, label: 'Öffnen' } }];
    };
    /** @type {Array<[string, any]>} */
    var rows = [
      ['Training Coach', { text: 'Start' }],
      web('Web-App', ''), web('Woche: Verlauf als Tabelle', '?tab=woche&view=tabelle'), web('Körper: 4 Wochen', '?tab=koerper&period=4w'), web('Einstellungen', '?tab=einst'),
      tabLink('Wochenstatus (Soll/Ist)', 'Wochenstatus'), tabLink('Einheiten', 'Sessions'), tabLink('Sätze', 'Sets'), tabLink('Körperdaten', 'BodyMetrics'),
      tabLink('Pläne', 'PlanHorizon'), tabLink('Vorschläge', 'Proposals'), tabLink('Aufgaben', 'Jobs'), tabLink('Konfiguration', 'Config'), tabLink('Fehlerlog', 'AppLog'),
      ['Menü', { text: 'Menü "Training Coach" in der Menüleiste' }],
    ];
    while (rows.length < 16) rows.push(['', { text: '' }]);
    return rows.slice(0, 16);
  }
  /** Sheet formula for a start-row value (English syntax, as setFormulas expects); plain text stays text. @param {any} v @returns {string} */
  function startCell(v) {
    if (v && v.link) return '=HYPERLINK("' + String(v.link.url).replace(/"/g, '""') + '","' + String(v.link.label).replace(/"/g, '""') + '")';
    var t = String(v && v.text != null ? v.text : '');
    return /^[=+\-@]/.test(t) ? "'" + t : t; // text never turns into a formula
  }
  /** True when the existing Start tab is the app's own (A1 = marker "Training Coach") or blank, so rewriting A1:B16 cannot destroy user content. @param {any[][]} current 16x2 values @returns {boolean} */
  function startOwned(current) {
    var a1 = String(current && current[0] && current[0][0] != null ? current[0][0] : '').trim();
    if (a1 === 'Training Coach') return true;
    return (current || []).every(function (r) { return (r || []).every(function (v) { return String(v == null ? '' : v).trim() === ''; }); });
  }

  /** True when the start tab must be rewritten: A1:B16 as it is now (formulas where present) differs from the new content. @param {any[][]} current 16x2 @param {any[][]} next 16x2 @returns {boolean} */
  function startChanged(current, next) {
    if (!current || current.length !== next.length) return true;
    for (var i = 0; i < next.length; i++) for (var c = 0; c < 2; c++) if (String(current[i] && current[i][c] != null ? current[i][c] : '') !== String(next[i][c])) return true;
    return false;
  }

  return { TARGET_KEYS: TARGET_KEYS, DEFAULTS: DEFAULTS, parseNum: parseNum, uiPrompt: uiPrompt, uiNum: uiNum, uiRun: uiRun, uiSelected: uiSelected, configUpsert: configUpsert, pairCheck: pairCheck, cfgNum: cfgNum, judge: judge,
    lastFullWeek: lastFullWeek, dashboardRows: dashboardRows, startRows: startRows, startCell: startCell, startChanged: startChanged, startOwned: startOwned };
})();

if (typeof module !== 'undefined') module.exports = MenuCore;
