// @ts-check
'use strict';
/**
 * D86 form catalogue core: PURE (no Sheet, no clock). Api_forms.gs does the I/O. Global `FormCore` (build.mjs ships dist/FormCore.gs).
 * Feeds the Nachtrag form and the runner's "+ Übung" picker / "Andere Einheit" chips (one list, no free typing for the normal case).
 * Reuses PlanCore (availability, catalogue, pickTemplate, stKey/stRot): no second copy of the equipment or template rules.
 *
 * formCatalog(input) -> { gyms:[{gymId,name}], sessionTypes:[{key,label}], exercises:[{exerciseId,name,sessionTypes:[key],availableAt:{gymId:bool}}],
 *   templates:{"<key>|<gymId or ''>":[{exerciseId,name,sets,reps,repMin,repMax}]},
 *   typeAliases:{stKey:key} (PlanCore.ALIAS, e.g. lowera -> legsa), weekdaySplit:{getUTCDay:key} from input.weekdaySplit (Cycle.split_json via Api_forms.gs — the sheet is the only source, never hard-coded) } — the client normalises with these once the catalogue is loaded.
 *  - sessionTypes: the types that have a PlanSessions template (key = PlanCore.stRot(stKey(Session_Type)): pull, push, legsa, upper, fullbody, other).
 *  - exercise.sessionTypes RULE: an exercise belongs to a type when it stands in any template line of that type (any gym, any date) OR one of
 *    its direct muscles is a direct muscle of some exercise in that type's templates. An exercise with neither stays out of every type and shows
 *    only under "alle Übungen".
 *  - availableAt[gymId] = PlanCore.availability(...).ok. Only a GymEquipment Present=no row (or class/rack rules of PlanCore) makes it false:
 *    unknown equipment stays available.
 *  - templates: PlanCore.pickTemplate per type and gym (gym-specific, else generic, else another gym's table), lines with availableAt[gym]===false
 *    dropped, a repeated exerciseId kept once (sets summed). Key "<type>|" = generic table only (omitted when none exists). reps = Rep_Min.
 *  - D170 devices: `devices` = per gym the linked Present=yes devices (GymEquipment.Equipment_ID joined to ACTIVE EquipmentCatalog rows),
 *    label = "Manufacturer Model". Each exercise also carries `deviceAt[gymId]` = the labels of the gym's devices that fit it
 *    (same Equipment_Type AND a model/movement word hits the exercise id/name), so the picker can show e.g. "Lat Pulldown (covers) · Life Fitness Lat Pulldown (Latzug)".
 *    Without `equipmentCatalog` in the input no device data is emitted (old callers/tests unchanged).
 */
var FormCore = (function () {
  var LABELS = { pull: 'Pull', push: 'Push', legsa: 'Legs A', upper: 'Upper', fullbody: 'Full Body', other: 'Andere' };

  /** @returns {any} same pattern as plan(): the global DevicesCore in Apps Script, the module under Node */
  function devices() {
    // @ts-ignore DevicesCore is a global of another .gs file
    // eslint-disable-next-line no-undef
    if (typeof DevicesCore !== 'undefined') return DevicesCore;
    var g = /** @type {any} */ (globalThis).DevicesCore;
    if (g) return g;
    if (typeof require === 'function') return require('./devices_core.js');
    throw new Error('FormCore: DevicesCore missing');
  }

  /** @returns {any} */
  function plan() {
    // bare identifier: resolves in Apps Script's shared global scope and in the Node vm alike
    // @ts-ignore PlanCore is a global of another .gs file
    // eslint-disable-next-line no-undef
    if (typeof PlanCore !== 'undefined') return PlanCore;
    var g = /** @type {any} */ (globalThis).PlanCore;
    if (g) return g;
    if (typeof require === 'function') return require('./plan_core.js');
    throw new Error('FormCore: PlanCore missing');
  }

  /**
   * @param {{exercises:any[], exerciseMuscle:any[], gymEquipment:any[], gyms:any[], templates:any[], equipmentCatalog?:any[], weekdaySplit?:Record<string,string>}} input sheet rows as objects by header; weekdaySplit = {getUTCDay: Session_Type} from Cycle.split_json
   * @returns {{gyms:Array<{gymId:string,name:string}>, sessionTypes:Array<{key:string,label:string}>, exercises:any[], templates:Record<string,any[]>, typeAliases:Record<string,string>, weekdaySplit:Record<string,string>, devices:Record<string,any[]>}}
   */
  function formCatalog(input) {
    var P = plan();
    var cat = P.catalogue({ exercises: input.exercises || [], exerciseMuscle: input.exerciseMuscle || [] }, []);
    var gyms = (input.gyms || []).filter(function (/** @type {any} */ g) { return g && g.Gym_ID; });
    var gymEq = input.gymEquipment || [];
    var lines = (input.templates || []).filter(function (/** @type {any} */ r) { return Number(r.Pos) > 0 && r.Exercise_ID; });

    /** @type {Record<string, true>} */ var keySet = {};
    lines.forEach(function (/** @type {any} */ r) { keySet[P.stRot(P.stKey(r.Session_Type))] = true; });
    var order = P.ROTATION.concat(['other']);
    var keys = Object.keys(keySet).sort(function (a, b) {
      var ia = order.indexOf(a), ib = order.indexOf(b);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib) || (a < b ? -1 : 1);
    });
    var sessionTypes = keys.map(function (k) { return { key: k, label: /** @type {Record<string,string>} */ (LABELS)[k] || k }; });

    // exercises per type: in a template line, or sharing a direct muscle with the type's template exercises
    /** @type {Record<string, Record<string, true>>} */ var inTpl = {};
    /** @type {Record<string, Record<string, true>>} */ var muscles = {};
    keys.forEach(function (k) { inTpl[k] = {}; muscles[k] = {}; });
    lines.forEach(function (/** @type {any} */ r) {
      var k = P.stRot(P.stKey(r.Session_Type)), id = String(r.Exercise_ID);
      inTpl[k][id] = true;
      var e = cat[id];
      if (e) e.direct.forEach(function (/** @type {string} */ m) { muscles[k][m] = true; });
    });

    // --- D170: gym devices (linked Present=yes, known ACTIVE catalogue rows) and the per-exercise device labels ---
    /** @type {any} */ var D = null;
    try { D = devices(); } catch { D = null; }
    /** @type {Record<string, any>} */ var catById = {};
    (input.equipmentCatalog || []).forEach(function (/** @type {any} */ r) {
      if (r && r.Equipment_ID && D && D.truthy(r.Active)) catById[String(r.Equipment_ID)] = D.catalogView(r);
    });
    /** @type {Record<string, any[]>} */ var devicesByGym = {};
    gymEq.forEach(function (/** @type {any} */ r) {
      var eq = String(r.Equipment_ID || '');
      if (!eq || !D || String(r.Present || '').toLowerCase() !== 'yes') return;
      if (!String(r.Gym_ID || '') || !catById[eq]) return;
      var c = catById[eq];
      var label = (String(c.manufacturer || '') + ' ' + String(c.model || '')).trim();
      (devicesByGym[String(r.Gym_ID)] = devicesByGym[String(r.Gym_ID)] || []).push({ equipmentId: eq, label: label, equipmentType: String(c.equipmentType || '').toLowerCase(), movement: String(c.movement || ''), model: String(c.model || '') });
    });
    /** wrapped, normalized word hay of an exercise: id + canonical + DE name, words len>3 plural-s stripped. @param {any} e @returns {string} */
    function exHayOf(e) {
      return ' ' + String(e.id + ' ' + e.canon + ' ' + e.name).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').map(function (/** @type {string} */ x) { return x.length > 3 ? x.replace(/s$/, '') : x; }).join(' ') + ' ';
    }
    /** A device fits an exercise when its movement phrase (or a long model word) hits the exercise id/name. @param {any} e @param {any} d @returns {boolean} */
    function devHitsEx(e, d) {
      var exHay = exHayOf(e);
      var mv = String(d.movement || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      if (mv) {
        var phrase = ' ' + mv.split(' ').filter(function (/** @type {string} */ w) { return w.length > 2; }).map(function (/** @type {string} */ w) { return w.replace(/s$/, ''); }).join(' ') + ' ';
        if (exHay.indexOf(phrase) >= 0) return true;
      }
      return String(d.model || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ')
        .some(function (/** @type {string} */ w) { return w.length > 5 && exHay.indexOf(' ' + w.replace(/s$/, '') + ' ') >= 0; });
    }
    /** @param {any} e @returns {Record<string,string>} gymId -> joined device labels (a unique device of the exercise's type at the gym fits every exercise of that type) */
    function deviceAtOf(e) {
      /** @type {Record<string, string>} */ var out = {};
      var t = String(e.eqType || '').toLowerCase();
      Object.keys(devicesByGym).forEach(function (g) {
        var sameType = devicesByGym[g].filter(function (/** @type {any} */ d) { return d.equipmentType === t; });
        if (!sameType.length) return;
        var hits = sameType.filter(function (/** @type {any} */ d) { return devHitsEx(e, d); });
        if (!hits.length && sameType.length === 1 && t === 'cable') hits = sameType; // the only cable station at the gym serves every cable exercise (machines are specific)
        if (hits.length) out[g] = hits.map(function (/** @type {any} */ d) { return d.label; }).join(' · ');
      });
      return out;
    }

    var exercises = Object.keys(cat).map(function (id) {
      var e = cat[id];
      var types = keys.filter(function (k) { return inTpl[k][id] || e.direct.some(function (/** @type {string} */ m) { return muscles[k][m]; }); });
      /** @type {Record<string, boolean>} */ var at = {};
      gyms.forEach(function (/** @type {any} */ g) { at[String(g.Gym_ID)] = P.availability(e, g, gymEq).ok; });
      return { exerciseId: id, name: String(e.name || e.canon || id), sessionTypes: types, availableAt: at, deviceAt: deviceAtOf(e), primaryMuscles: e.direct.slice(), secondaryMuscles: e.indirect.slice() };
    }).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0; });
    /** @type {Record<string, any>} */ var byId = {};
    exercises.forEach(function (x) { byId[x.exerciseId] = x; });

    /** @type {Record<string, any[]>} */ var templates = {};
    /** @param {string} key @param {string} gymId '' = generic @param {any[]} rows */
    var put = function (key, gymId, rows) {
      /** @type {any[]} */ var out = [];
      rows.forEach(function (/** @type {any} */ r) {
        var id = String(r.Exercise_ID), x = byId[id];
        if (!x) return;
        if (gymId && x.availableAt[gymId] === false) return;
        var dup = out.filter(function (o) { return o.exerciseId === id; })[0];
        var sets = Number(r.Sets) || 0;
        if (dup) { dup.sets += sets; return; }
        var repMin = Number(r.Rep_Min) || null, repMax = Number(r.Rep_Max) || null;
        var pr = P.parseRir ? P.parseRir(r.Target_RIR) : null; // target RIR for the prefill: the lower end of a range, null when the template has none
        out.push({ exerciseId: id, name: x.name, sets: sets, reps: repMin || repMax, repMin: repMin, repMax: repMax, rir: pr ? pr.min : null });
      });
      templates[key + '|' + gymId] = out;
    };
    keys.forEach(function (k) {
      var generic = P.pickTemplate(input.templates || [], k, '');
      if (generic && !generic.gymFallback) put(k, '', generic.rows);
      gyms.forEach(function (/** @type {any} */ g) {
        var t = P.pickTemplate(input.templates || [], k, String(g.Gym_ID));
        if (t) put(k, String(g.Gym_ID), t.rows);
      });
    });

    // copies, so a client can never mutate PlanCore's tables; no `|| {}`: an older PlanCore must fail loudly (Api_forms.gs reports BUNDLE_STALE before)
    var typeAliases = Object.assign({}, P.ALIAS);
    /** @type {Record<string,string>} */ var weekdaySplit = {};
    var ws = input.weekdaySplit || {};
    Object.keys(ws).forEach(function (d) { weekdaySplit[d] = P.stRot(P.stKey(ws[d])); }); // Cycle.split_json values -> session keys
    return { gyms: gyms.map(function (/** @type {any} */ g) { return { gymId: String(g.Gym_ID), name: String(g.Name || g.Gym_ID) }; }), sessionTypes: sessionTypes, exercises: exercises, templates: templates, typeAliases: typeAliases, weekdaySplit: weekdaySplit, devices: devicesByGym };
  }

  return { formCatalog: formCatalog };
})();

if (typeof module !== 'undefined') module.exports = FormCore;
