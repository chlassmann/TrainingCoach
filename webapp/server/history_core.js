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
    var live = inWeek.filter(function (r) { return !(/** @type {any} */ (superseded)[str(r.Set_ID)]); });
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

  /** The set_edit payload skeleton of a stored row: everything but the edited values. supersedesId = this row's Set_ID. @param {Record<string,any>} r */
  function editBase(r) {
    return { sessionId: str(r.Session_ID), slotId: str(r.Slot_ID), date: str(r.Date), setNo: numOrNull(r.Set_No), exerciseId: str(r.Exercise_ID), exerciseTyped: str(r.Exercise_Typed),
      role: str(r.Role) || 'work', exerciseOrder: numOrNull(r.Exercise_Order), supersetGroup: str(r.Superset_Group), round: numOrNull(r.Round), newDevice: r.New_Device === true || str(r.New_Device).toUpperCase() === 'TRUE',
      deviation: r.Deviation === true || str(r.Deviation).toUpperCase() === 'TRUE', notes: str(r.Notes), substitutionOf: str(r.Substitution_Of), blockWeek: numOrNull(r.Block_Week), supersedesId: str(r.Set_ID) };
  }

  return { weekHistory: weekHistory, editBase: editBase };
})();

if (typeof module !== 'undefined') module.exports = HistoryCore;
