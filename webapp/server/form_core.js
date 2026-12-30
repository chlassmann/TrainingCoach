// @ts-check
'use strict';
/** Catalogue and equipment data for exercise pickers. */
var FormCore = (function () {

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
   * @param {{exercises:any[], exerciseMuscle:any[], gymEquipment:any[], gyms:any[], equipmentCatalog?:any[]}} input
   * @returns {any}
   */
  function formCatalog(input) {
    var P = plan();
    var cat = P.catalogue({ exercises: input.exercises || [], exerciseMuscle: input.exerciseMuscle || [] }, []);
    var gyms = (input.gyms || []).filter(function (/** @type {any} */ g) { return g && g.Gym_ID; });
    var gymEq = input.gymEquipment || [];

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
      /** @type {Record<string, boolean>} */ var at = {};
      gyms.forEach(function (/** @type {any} */ g) { at[String(g.Gym_ID)] = P.availability(e, g, gymEq).ok; });
      return { exerciseId: id, name: String(e.name || e.canon || id), availableAt: at, deviceAt: deviceAtOf(e), primaryMuscles: e.direct.slice(), secondaryMuscles: e.indirect.slice() };
    }).sort(function (a, b) { return a.name.toLowerCase() < b.name.toLowerCase() ? -1 : a.name.toLowerCase() > b.name.toLowerCase() ? 1 : 0; });
    return { gyms: gyms.map(function (/** @type {any} */ g) { return { gymId: String(g.Gym_ID), name: String(g.Name || g.Gym_ID) }; }), exercises: exercises, devices: devicesByGym };
  }

  return { formCatalog: formCatalog };
})();

if (typeof module !== 'undefined') module.exports = FormCore;
