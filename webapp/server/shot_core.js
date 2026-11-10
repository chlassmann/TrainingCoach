// @ts-check
'use strict';
/**
 * MIG-34 server core for the screenshot import (FN-18, AG-09, D32). PURE: no Drive, no Cache, no clock, no API key.
 * The real vision call is P4 MIG-40; until then `mockResult` returns a deterministic AG-09 result so the client flow can be tested.
 * Global `ShotCore` (Apps Script shares one global scope; build.mjs ships server/*_core.js as ShotCore.gs).
 */
var ShotCore = (function () {
  var MAX_FILES = 3;
  var MAX_B64_TOTAL = 1572864; // 1,5 MB of base64 per call (05 FN-18)
  var KINDS = ['body', 'nutrition', 'auto'];
  var DAY_MS = 86400000;

  /** @param {string} iso yyyy-mm-dd @param {number} n @returns {string} */
  function addDays(iso, n) {
    var p = iso.split('-');
    var t = Date.UTC(Number(p[0]), Number(p[1]) - 1, Number(p[2])) + n * DAY_MS;
    return new Date(t).toISOString().slice(0, 10);
  }

  /** Validates a FN-18 payload `{files:[{name,mime,dataB64,w,h}], context:{weekStart,kind}}`. @param {any} payload @returns {{ok:true}|{ok:false,msg:string}} */
  function validateSubmit(payload) {
    if (!payload || typeof payload !== 'object') return { ok: false, msg: 'Eingabe ungültig.' };
    var files = payload.files;
    if (!Array.isArray(files) || files.length === 0) return { ok: false, msg: 'Kein Bild übergeben.' };
    if (files.length > MAX_FILES) return { ok: false, msg: 'Höchstens ' + MAX_FILES + ' Bilder pro Aufruf.' };
    var total = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      if (!f || f.mime !== 'image/jpeg') return { ok: false, msg: 'Nur JPEG-Bilder werden angenommen.' };
      if (typeof f.dataB64 !== 'string' || f.dataB64.length === 0) return { ok: false, msg: 'Leeres Bild.' };
      if (f.dataB64.indexOf('/9j/') !== 0) return { ok: false, msg: 'Das Bild ist kein gültiges JPEG.' }; // base64 of FF D8 FF
      total += f.dataB64.length;
    }
    if (total > MAX_B64_TOTAL) return { ok: false, msg: 'Die Bilder sind zu groß.' };
    var ctx = payload.context;
    if (!ctx || !/^\d{4}-\d{2}-\d{2}$/.test(String(ctx.weekStart))) return { ok: false, msg: 'Wochenstart muss JJJJ-MM-TT sein.' };
    if (KINDS.indexOf(ctx.kind) < 0) return { ok: false, msg: 'Art des Screenshots ungültig.' };
    return { ok: true };
  }

  /** @param {unknown} id @returns {boolean} job ids are client op ids (uuid), never trusted further */
  function validJobId(id) { return typeof id === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(id); }

  /**
   * Deterministic AG-09 mock (same sample as the mock-up): 7 dated weights (one low confidence and implausible vs 68,3), waist null,
   * kcal low confidence, protein high. Dates come from `weekStart` (Fr..Do); with a null weekStart the dates are null.
   * @param {string|null} weekStart @returns {{source_app:string, unit_weight:string, values:any[], notes:string[], mock:boolean}}
   */
  function mockResult(weekStart) {
    var d = function (/** @type {number} */ i) { return weekStart ? addDays(weekStart, i) : null; };
    /** @type {Array<[number, number, number, string]>} */
    var w = [[0, 68.4, 0.97, '68,4 kg'], [1, 68.3, 0.95, '68,3 kg'], [2, 70.1, 0.52, '70,1 kg'], [3, 68.5, 0.93, '68,5 kg'], [5, 68.6, 0.91, '68,6 kg']];
    /** @type {any[]} */
    var values = w.map(function (r) { return { field: 'weight', date: d(r[0]), value: r[1], unit: 'kg', confidence: r[2], raw: r[3] }; });
    values.push({ field: 'kcal', date: null, value: 3050, unit: 'kcal', confidence: 0.61, raw: '3.050 kcal' });
    values.push({ field: 'protein_g', date: null, value: 142, unit: 'g', confidence: 0.94, raw: '142 g' });
    values.push({ field: 'waist_cm', date: null, value: null, unit: null, confidence: 0, raw: '' });
    return { source_app: 'Waagen-App (Beispiel)', unit_weight: 'kg', values: values, notes: ['Beispieldaten, noch keine echte Bilderkennung.'], mock: true };
  }

  var NOT_AVAILABLE_MSG = 'Die Screenshot-Erkennung ist noch nicht aktiv. Bitte die Werte von Hand eintragen.';
  /** The mock result is test data: served only when script property SHOT_MOCK is exactly '1'. @param {unknown} prop @returns {boolean} */
  function mockEnabled(prop) { return prop === '1'; }
  /** @returns {{err:{code:string,msg:string}}} guard() result for "recognition not live yet" */
  function notAvailable() { return { err: { code: 'NOT_AVAILABLE', msg: NOT_AVAILABLE_MSG } }; }

  return { NOT_AVAILABLE_MSG: NOT_AVAILABLE_MSG, mockEnabled: mockEnabled, notAvailable: notAvailable, MAX_FILES: MAX_FILES, MAX_B64_TOTAL: MAX_B64_TOTAL, addDays: addDays, validateSubmit: validateSubmit, validJobId: validJobId, mockResult: mockResult };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = ShotCore;
