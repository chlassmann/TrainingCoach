// @ts-check
'use strict';
/**
 * P8 max-load mode core. PURE: no Sheet, no clock (nowIso/today are passed in), no lock; Api_loadscale.gs does the I/O.
 * Ships as LoadScaleCore.gs via build.mjs (server/<x>_core.js -> <X>Core.gs).
 *
 * A "scale" is one ChangeLog row (Entity exercise, Action update, After_Json.kind = 'load_scale'): the user measured a new
 * baseline (a set of 1-5 reps) and every earlier working weight of the exercise counts as weight x factor (Rules.applyLoadScale).
 * factor = new e1RM / old e1RM, old = best e1RM of the exercise over the last WINDOW_DAYS days on the already-scaled history.
 */
var LoadScaleCore = (function () {

  var WINDOW_DAYS = 28;
  var MAX_REPS = 5;
  var FACTOR_MIN = 0.5, FACTOR_MAX = 2;

  /** @param {any} v */
  function idOk(v) { return typeof v === 'string' && /^[A-Za-z0-9_:.][A-Za-z0-9_:.-]{0,63}$/.test(v); }
  /** @param {any} v */
  function isoOk(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v); }
  /** @param {number} n @param {number} d */
  function round(n, d) { var m = Math.pow(10, d); return Math.round(n * m) / m; }

  /** @param {string} iso @param {number} days @returns {string} iso minus days (UTC) */
  function minusDays(iso, days) {
    var t = Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)) - days * 86400000;
    return new Date(t).toISOString().slice(0, 10);
  }

  /** @param {string} opId @returns {string} */
  function changeId(opId) { return 'CHG_ls_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, ''); }

  /**
   * @param {{exerciseId:string, weightKg:number, reps:number, rir:number|null|undefined, today:string, setRows:any[], scales:any[],
   *   params:Record<string,number>, e1rm:(i:any, p:any)=>number|null, applyLoadScale:(rows:any[], scales:any[])=>any[]}} input
   * @returns {{ok:true, oldE1rm:number, newE1rm:number, factor:number}|{ok:false, code:string, msg:string}}
   */
  function preview(input) {
    var weight = Number(input.weightKg), reps = Number(input.reps);
    var rir = input.rir == null || String(input.rir) === '' ? 0 : Number(input.rir);
    if (!idOk(input.exerciseId)) return { ok: false, code: 'VALIDATION', msg: 'Übung ungültig.' };
    if (!isoOk(input.today)) return { ok: false, code: 'VALIDATION', msg: 'Datum ungültig.' };
    if (!(weight > 0) || weight > 1000) return { ok: false, code: 'VALIDATION', msg: 'Gewicht ungültig.' };
    if (!Number.isInteger(reps) || reps < 1 || reps > MAX_REPS) return { ok: false, code: 'VALIDATION', msg: 'Wiederholungen: 1 bis ' + MAX_REPS + ' (Max-Load ist ein schwerer Satz).' };
    if (!Number.isInteger(rir) || rir < 0 || rir > 5) return { ok: false, code: 'VALIDATION', msg: 'RIR ungültig.' };
    var nw = input.e1rm({ weight: weight, reps: reps, rir: rir }, input.params);
    if (nw == null) return { ok: false, code: 'VALIDATION', msg: 'Satz nicht auswertbar.' };
    var scaled = input.applyLoadScale(input.setRows, input.scales);
    var since = minusDays(input.today, WINDOW_DAYS);
    /** @type {Record<string, boolean>} */ var sup = {};
    input.setRows.forEach(function (r) { if (r.Supersedes_ID) sup[r.Supersedes_ID] = true; });
    var best = 0;
    scaled.forEach(function (r) {
      if (r.Exercise_ID !== input.exerciseId || (r.Granularity !== undefined && r.Granularity !== 'set') || r.Status === 'skipped' || r.Role === 'warmup' || sup[r.Set_ID]) return;
      var d = String(r.Date || '');
      if (d < since || d >= input.today) return; // today's sets are not rescaled (strictly-before rule), so they stay out of the old basis
      var e = input.e1rm({ weight: Number(r.Weight_Kg), reps: Number(r.Reps), rir: r.RIR == null || r.RIR === '' ? null : Number(r.RIR) }, input.params);
      if (e != null && e > best) best = e;
    });
    if (!(best > 0)) return { ok: false, code: 'NO_BASELINE', msg: 'Keine Arbeitssätze dieser Übung in den letzten ' + WINDOW_DAYS + ' Tagen — es gibt keine Basis zum Vergleichen.' };
    var factor = round(nw / best, 4);
    if (factor < FACTOR_MIN || factor > FACTOR_MAX) return { ok: false, code: 'FACTOR_RANGE', msg: 'Faktor ' + factor + ' ist unplausibel (erlaubt ' + FACTOR_MIN + ' bis ' + FACTOR_MAX + ') — Eingabe prüfen.' };
    return { ok: true, oldE1rm: round(best, 1), newE1rm: round(nw, 1), factor: factor };
  }

  /**
   * @param {{ok:true, oldE1rm:number, newE1rm:number, factor:number}} pv
   * @param {{exerciseId:string, weightKg:number, reps:number, rir:number|null|undefined, today:string, nowIso:string, opId:string}} p
   */
  function changeRow(pv, p) {
    var after = { kind: 'load_scale', date: p.today, factor: pv.factor, old_e1rm: pv.oldE1rm, new_e1rm: pv.newE1rm, weight_kg: Number(p.weightKg), reps: Number(p.reps), rir: p.rir == null ? 0 : Number(p.rir) };
    return { Change_ID: changeId(p.opId), Ts: p.nowIso, Entity: 'exercise', Entity_ID: p.exerciseId, Action: 'update', Before_Json: '', After_Json: JSON.stringify(after),
      Source: 'user', Proposal_ID: '', Reason: 'Max-Load: neue Basis, frühere Arbeitsgewichte x ' + pv.factor };
  }

  /** @param {any[]} changeRows ChangeLog rows @returns {{exerciseId:string, date:string, factor:number}[]} sorted by date */
  function scalesFromChangeLog(changeRows) {
    /** @type {{exerciseId:string, date:string, factor:number}[]} */ var out = [];
    (changeRows || []).forEach(function (r) {
      if (!r || String(r.Entity) !== 'exercise') return;
      var a;
      try { a = JSON.parse(String(r.After_Json || '')); } catch { return; }
      if (!a || a.kind !== 'load_scale' || !isoOk(a.date) || !(Number(a.factor) > 0) || !isFinite(Number(a.factor)) || !idOk(String(r.Entity_ID))) return;
      out.push({ exerciseId: String(r.Entity_ID), date: String(a.date), factor: Number(a.factor) });
    });
    out.sort(function (x, y) { return x.date < y.date ? -1 : x.date > y.date ? 1 : 0; });
    return out;
  }

  return { WINDOW_DAYS: WINDOW_DAYS, MAX_REPS: MAX_REPS, idOk: idOk, changeId: changeId, preview: preview, changeRow: changeRow, scalesFromChangeLog: scalesFromChangeLog };
})();

if (typeof module !== 'undefined') module.exports = LoadScaleCore;
