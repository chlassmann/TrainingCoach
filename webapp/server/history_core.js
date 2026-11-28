// @ts-check
'use strict';
/**
 * Verlauf (past sessions) server core: PURE (no Sheet, no clock). Api_history.gs does the I/O. Global `HistoryCore` (build.mjs ships dist/HistoryCore.gs).
 * weekHistory: Sets + Sessions rows of ONE training week (Fri-Thu) -> sessions with their current sets. Superseded rows never appear, so a second
 * correction targets the latest Set_ID (the one returned here), not the original. Legacy rows (Granularity other than 'set', or no Session_ID) are
 * shown read-only: one summary line per exercise, no payload (the per-set edit model does not apply, D9).
 * editBase: the set_edit payload skeleton of a returned set (client adds weightRaw, reps, rir).
 */
var HistoryCore = (function () {
  /** @param {any} v @returns {string} */
  var str = function (v) { return v == null ? '' : String(v); };
  /** @param {any} v @returns {number|null} */
  var numOrNull = function (v) { if (v === '' || v == null) return null; var n = Number(v); return isFinite(n) ? n : null; };

  /**
   * @param {Array<Record<string,any>>} setRows Sets rows (objects by header; Date/Week_Start already ISO strings)
   * @param {Array<Record<string,any>>} sessionRows Sessions rows (same)
   * @param {string} weekStart ISO Friday
   * @returns {{weekStart:string, sessions:Array<Record<string,any>>}}
   */
  function weekHistory(setRows, sessionRows, weekStart) {
    var inWeek = (setRows || []).filter(function (r) { return str(r.Week_Start) === weekStart; });
    var superseded = {};
    (setRows || []).forEach(function (r) { if (str(r.Supersedes_ID)) /** @type {any} */ (superseded)[str(r.Supersedes_ID)] = true; });
    // a deleted set (D106) = skipped row that supersedes the logged one (only api_core creates that; Notes text can be truncated, so not used): it hides the set and shows nothing itself
    var isDeleted = function (/** @type {Record<string,any>} */ r) { return str(r.Status) === 'skipped' && !!str(r.Supersedes_ID); };
    var live = inWeek.filter(function (r) { return !(/** @type {any} */ (superseded)[str(r.Set_ID)]) && !isDeleted(r); });
    /** @type {Record<string, Record<string,any>>} */ var byId = {};
    (sessionRows || []).forEach(function (s) { if (str(s.Session_ID)) byId[str(s.Session_ID)] = s; });
    /** @type {Record<string, any>} */ var sessions = {};
    /** @type {string[]} */ var order = [];
    live.forEach(function (r) {
      var legacy = (r.Granularity != null && str(r.Granularity) !== '' && str(r.Granularity) !== 'set') || !str(r.Session_ID);
      var sid = legacy ? 'LEGACY-' + str(r.Date) : str(r.Session_ID);
      var s = sessions[sid];
      if (!s) {
        var meta = byId[sid] || {};
        s = sessions[sid] = { sessionId: sid, date: str(r.Date), type: str(meta.Session_Type), gymId: str(meta.Gym_ID), status: str(meta.Status),
          sessionMin: numOrNull(meta.Session_Min), editable: !legacy, exercises: [], _slots: {} };
        order.push(sid);
      }
      var slotKey = legacy ? str(r.Exercise_ID) + '|' + str(r.Exercise_Typed) : str(r.Slot_ID);
      var ex = s._slots[slotKey];
      if (!ex) {
        ex = s._slots[slotKey] = { slotId: str(r.Slot_ID), exerciseId: str(r.Exercise_ID), name: str(r.Exercise_Typed) || str(r.Exercise_ID), order: numOrNull(r.Exercise_Order), sets: [] };
        s.exercises.push(ex);
      }
      /** @type {Record<string,any>} */ var set = { setId: str(r.Set_ID), setNo: numOrNull(r.Set_No), status: str(r.Status), role: str(r.Role), weightRaw: str(r.Weight_Raw),
        reps: numOrNull(r.Reps), rir: numOrNull(r.RIR), corrected: !!str(r.Supersedes_ID) };
      if (legacy) { set.setsCount = numOrNull(r.Sets_Count); set.intensity = str(r.Notes); } else set.base = editBase(r);
      ex.sets.push(set);
    });
    var out = order.map(function (sid) {
      var s = sessions[sid];
      delete s._slots;
      s.exercises.forEach(function (/** @type {any} */ ex) { ex.sets.sort(function (/** @type {any} */ a, /** @type {any} */ b) { return (a.setNo || 0) - (b.setNo || 0); }); });
      s.exercises.sort(function (/** @type {any} */ a, /** @type {any} */ b) { return (a.order == null ? 99 : a.order) - (b.order == null ? 99 : b.order); });
      return s;
    });
    out.sort(function (a, b) { return a.date < b.date ? -1 : a.date > b.date ? 1 : 0; });
    return { weekStart: weekStart, sessions: out };
  }

  /**
   * e1RM trend of ONE exercise: per gym (loads of different gyms are never mixed) and Fri-Thu week the best e1RM over live (not superseded), non-warmup,
   * non-skipped sets with a usable load (e1rmFn returns null for reps + RIR above the limit). Also lists the exercises with usable sets, most used first.
   * @param {Array<Record<string,any>>} setRows Sets rows (Week_Start already ISO) @param {Array<Record<string,any>>} sessionRows @param {string} exerciseId
   * @param {(i:{weight:number, reps:number, rir:number|null}, p:Record<string,number>)=>number|null} e1rmFn @param {Record<string,number>} params
   * @param {string[]=} anchorIds only these exercises (anchorIds(Exercises rows)); an empty list yields nothing (never guessed), undefined = unfiltered
   * @returns {{exerciseId:string, series:Array<{gymId:string, points:Array<{x:string, y:number}>}>, exercises:Array<{id:string, name:string, n:number}>}}
   */
  function e1rmTrend(setRows, sessionRows, exerciseId, e1rmFn, params, anchorIds) {
    /** @type {Record<string,boolean>|null} */ var only = null;
    if (anchorIds) { only = {}; anchorIds.forEach(function (a) { /** @type {any} */ (only)[a] = true; }); }
    var superseded = {};
    (setRows || []).forEach(function (r) { if (str(r.Supersedes_ID)) /** @type {any} */ (superseded)[str(r.Supersedes_ID)] = true; });
    /** @type {Record<string,string>} */ var gymOf = {};
    (sessionRows || []).forEach(function (s) { if (str(s.Session_ID)) gymOf[str(s.Session_ID)] = str(s.Gym_ID); });
    /** @type {Record<string,{id:string,name:string,n:number}>} */ var ex = {};
    /** @type {Record<string, Record<string, number>>} */ var best = {};
    (setRows || []).forEach(function (r) {
      if (/** @type {any} */ (superseded)[str(r.Set_ID)] || str(r.Role) === 'warmup' || str(r.Status) === 'skipped') return;
      var w = numOrNull(r.Weight_Kg), reps = numOrNull(r.Reps), wk = str(r.Week_Start);
      if (w === null || reps === null || !wk) return;
      var e = e1rmFn({ weight: w, reps: reps, rir: numOrNull(r.RIR) }, params);
      if (e === null || e === undefined) return;
      var id = str(r.Exercise_ID);
      if (only && !only[id]) return;
      var x = ex[id] = ex[id] || { id: id, name: str(r.Exercise_Typed) || id, n: 0 };
      x.n++;
      if (id !== exerciseId) return;
      var gym = gymOf[str(r.Session_ID)] || str(r.Gym_ID) || str(r.Gym);
      var g = best[gym] = best[gym] || {};
      g[wk] = Math.max(g[wk] || 0, e);
    });
    var series = Object.keys(best).sort().map(function (gym) {
      return { gymId: gym, points: Object.keys(best[gym]).sort().map(function (wk) { return { x: wk, y: Math.round(best[gym][wk] * 10) / 10 }; }) };
    });
    var exercises = Object.keys(ex).map(function (k) { return ex[k]; }).sort(function (a, b) { return b.n - a.n || (a.name < b.name ? -1 : 1); });
    return { exerciseId: exerciseId, series: series, exercises: exercises };
  }

  /** The set_edit payload skeleton of a stored row: everything but the edited values. supersedesId = this row's Set_ID. @param {Record<string,any>} r */
  function editBase(r) {
    return { sessionId: str(r.Session_ID), slotId: str(r.Slot_ID), date: str(r.Date), setNo: numOrNull(r.Set_No), exerciseId: str(r.Exercise_ID), exerciseTyped: str(r.Exercise_Typed),
      role: str(r.Role) || 'work', exerciseOrder: numOrNull(r.Exercise_Order), supersetGroup: str(r.Superset_Group), round: numOrNull(r.Round), newDevice: r.New_Device === true || str(r.New_Device).toUpperCase() === 'TRUE',
      deviation: r.Deviation === true || str(r.Deviation).toUpperCase() === 'TRUE', notes: str(r.Notes), substitutionOf: str(r.Substitution_Of), blockWeek: numOrNull(r.Block_Week), supersedesId: str(r.Set_ID) };
  }

  /** Exercise_IDs flagged Is_Anchor in the Exercises catalogue (the one source of the anchor list; same truthy rule as ReviewCore). @param {Array<Record<string,any>>} exerciseRows @returns {string[]} */
  function anchorIds(exerciseRows) {
    return (exerciseRows || []).filter(function (e) { return e.Is_Anchor === true || /^(true|yes|ja|1)$/i.test(str(e.Is_Anchor).trim()); })
      .map(function (e) { return str(e.Exercise_ID); }).filter(Boolean);
  }

  /**
   * weekHistory with a fallback (D126, side-track port): when the asked week yields no sessions but the window contains sets, return the newest
   * week that has sets instead, flagged with requestedWeekStart/fallbackWeekStart so the client can say which week is actually shown.
   * @param {Array<Record<string,any>>} setRows Sets rows (Date/Week_Start already ISO strings)
   * @param {Array<Record<string,any>>} sessionRows Sessions rows
   * @param {string} weekStart ISO Friday of the asked week
   * @param {(iso:string)=>string} weekOf Friday-of-week of an ISO date; supplied by the caller (Rules.weekOf server-side) so the Fr-Do calendar rule lives in exactly one place
   * @returns {{data: {weekStart:string, sessions:Array<Record<string,any>>, requestedWeekStart?:string, fallbackWeekStart?:string}}}
   */
  function weekHistoryFallback(setRows, sessionRows, weekStart, weekOf) {
    var data = weekHistory(setRows, sessionRows, weekStart);
    if ((data.sessions || []).length || !(setRows || []).length) return { data: data };
    /** @type {Record<string,boolean>} */ var weeks = {};
    (setRows || []).forEach(function (r) { var w = str(r.Week_Start) || (weekOf ? weekOf(str(r.Date)) : ''); if (w) weeks[w] = true; });
    var latest = Object.keys(weeks).sort().pop();
    if (!latest || latest === weekStart) return { data: data };
    var fb = /** @type {any} */ (weekHistory(setRows, sessionRows, latest));
    fb.requestedWeekStart = weekStart; fb.fallbackWeekStart = latest;
    return { data: fb };
  }

  return { weekHistory: weekHistory, weekHistoryFallback: weekHistoryFallback, editBase: editBase, e1rmTrend: e1rmTrend, anchorIds: anchorIds };
})();

if (typeof module !== 'undefined') module.exports = HistoryCore;
