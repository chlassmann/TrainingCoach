// @ts-check
/**
 * TcPicker (D86): the form catalogue on the client (api_formCatalog, loaded ONCE per page, lazily, cached in localStorage for offline) and the
 * shared exercise picker used by the Nachtrag form (screens.js) and the runner's "+ Übung" sheet (runner.js).
 * Pure helpers are exported for tests: stKey/typeKey (same normalisation as PlanCore.stKey/stRot), weekdayType, filterExercises, templateFor, lastWeights.
 * Picker RULE: list = exercises of the chosen session type AND available at the chosen gym (availableAt[gym] !== false: unknown equipment stays visible);
 * "alle Übungen" widens to everything (exercises that are missing at the gym are marked); "Andere…" keeps the free-text path (stored unmapped as before).
 * All text goes in via text nodes (no innerHTML). Contract: define the global TcPicker.
 */
var TcPicker = (function () {
  'use strict';
  var LS_CAT = 'tc.formcatalog.v2'; // v2: catalogue carries typeAliases/weekdaySplit
  /** @type {any} */ var cat = null;
  /** @type {Promise<any>|null} */ var memo = null;
  var FAIL_TTL_MS = 60000;
  var failedAt = 0;
  var lastErr = '';

  /** @param {any} s @returns {string} same as PlanCore.stKey */
  function stKey(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  /**
   * Single source = the server via api_formCatalog (typeAliases from PlanCore.ALIAS; weekdaySplit from Cycle.split_json in the sheet - the split is
   * NEVER hard-coded here, so without a loaded catalogue weekdayType() returns ''). FALLBACK carries only the legacy type aliases and is used while
   * the catalogue is not loaded (offline first start) or lacks the map (old cached copy).
   * @type {{typeAliases:Record<string,string>}}
   */
  var FALLBACK = Object.freeze({ typeAliases: Object.freeze({ lowera: 'legsa', lowerb: 'fullbody', legs: 'legsa' }) });
  /** @param {any} c catalogue or undefined (= the loaded one) @param {'typeAliases'|'weekdaySplit'} name @returns {Record<string,string>|undefined} */
  function mapOf(c, name) { var src = c === undefined ? cat : c; var m = src && src[name]; return m && typeof m === 'object' ? m : /** @type {any} */ (FALLBACK)[name]; }
  /** @param {any} s @param {any} c catalogue or undefined (= the loaded one) @returns {string} */
  function typeKeyIn(s, c) { var k = stKey(s); var a = mapOf(c, 'typeAliases') || {}; return Object.prototype.hasOwnProperty.call(a, k) ? a[k] : k; }
  /** Catalogue type key of any spelling ("Legs A", "LegsA", "Lower A", "Full Body"), aliases from the loaded catalogue. Single argument on purpose (safe for .map). @param {any} s @returns {string} */
  function typeKey(s) { return typeKeyIn(s, undefined); }
  /** Weekday -> type key from the catalogue's weekdaySplit (Cycle.split_json in the sheet; no hard-coded split). '' while no catalogue is loaded. @param {string} iso @returns {string} type key or '' */
  function weekdayType(iso) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(iso))) return '';
    var d = new Date(Date.parse(iso + 'T00:00:00Z')).getUTCDay();
    return (mapOf(undefined, 'weekdaySplit') || {})[d] || '';
  }
  /**
   * @param {any} c catalogue @param {{type?:string, gym?:string, all?:boolean, q?:string, musclesOf?:string}} o
   *   musclesOf = exerciseId whose PRIMARY muscle groups the listed alternatives must share (swap filter, coach rule:
   *   an alternative trains the same main movers). Exercises with other primary groups are hidden; when that would
   *   leave nothing, the filter is dropped (never a dead end).
   * @returns {Array<{exerciseId:string, name:string, missing:boolean, device:string}>} exercises to show (missing = not available at the gym, only listed under "alle"; device = D170 label of the gym's fitting manufacturer device, '' when none)
   */
  function filterExercises(c, o) {
    if (!c || !Array.isArray(c.exercises)) return [];
    var tk = typeKeyIn(o.type, c), gym = String(o.gym || '');
    // "Other", an empty type or a type without a template in the catalogue has no exercise list of its own: no type filter (the gym filter stays)
    var known = (c.sessionTypes || []).some(function (/** @type {any} */ t) { return t && t.key === tk; });
    if (!known) tk = '';
    var toks = String(o.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    /** @param {any} e @returns {boolean} */
    var base = function (e) {
      if (!o.all) {
        if (tk && (e.sessionTypes || []).indexOf(tk) < 0) return false;
        if (gym && e.availableAt && e.availableAt[gym] === false) return false;
      }
      var hay = (String(e.name) + ' ' + String(e.exerciseId).replace(/^EX_/, '').replace(/_/g, ' ')).toLowerCase();
      return toks.every(function (t) { return hay.indexOf(t) >= 0; });
    };
    var list = c.exercises.filter(base);
    var refId = String(o.musclesOf || '');
    if (refId) {
      var ref = c.exercises.filter(function (/** @type {any} */ e) { return String(e.exerciseId) === refId; })[0];
      var prim = ref && Array.isArray(ref.primaryMuscles) ? ref.primaryMuscles.map(function (/** @type {any} */ m) { return String(m).toLowerCase(); }) : [];
      if (prim.length) {
        var same = list.filter(function (/** @type {any} */ e) {
          if (String(e.exerciseId) === refId) return false; // the replaced exercise itself is no alternative
          var pm = Array.isArray(e.primaryMuscles) ? e.primaryMuscles : [];
          return pm.some(function (/** @type {any} */ m) { return prim.indexOf(String(m).toLowerCase()) >= 0; });
        });
        if (same.length) list = same; // empty -> keep the unfiltered list (no dead end)
      }
    }
    return list.map(function (/** @type {any} */ e) { return { exerciseId: String(e.exerciseId), name: String(e.name), missing: !!(gym && e.availableAt && e.availableAt[gym] === false), device: (gym && e.deviceAt && e.deviceAt[gym]) || '' }; });
  }
  /**
   * Dropdown model of the exercise picker (type + gym + optional musclesOf muscle filter).
   * @param {any} c catalogue @param {{type?:string, gym?:string, all?:boolean, musclesOf?:string}} o
   * @returns {{options:Array<{value:string,label:string}>}}
   */
  function selectModel(c, o) {
    var opts = [{ value: '', label: 'Übung wählen …' }];
    filterExercises(c, o).forEach(function (x) { opts.push({ value: x.exerciseId, label: x.name + (x.missing ? ' (nicht in diesem Gym)' : '') + (x.device ? ' \u00b7 ' + x.device : '') }); }); // D170: show the gym's manufacturer device next to the exercise
    return { options: opts };
  }
  /** Swaps item i with its neighbour (d = -1 up, +1 down) in place. @param {any[]} a @param {number} i @param {number} d @returns {boolean} true when it moved */
  function moveItem(a, i, d) {
    var j = i + d;
    if (!Array.isArray(a) || i < 0 || i >= a.length || j < 0 || j >= a.length) return false;
    var t = a[i]; a[i] = a[j]; a[j] = t;
    return true;
  }
  /** Template lines for type + gym (gym table, else generic). @param {any} c @param {string} type @param {string} gym @returns {Array<{exerciseId:string,name:string,sets:number,reps:number|null}>|null} */
  function templateFor(c, type, gym) {
    var t = c && c.templates; var k = typeKeyIn(type, c);
    if (!t || !k) return null;
    var l = t[k + '|' + gym] || t[k + '|'] || null;
    return l && l.length ? l : null;
  }
  /** Weights of the most recent session of an exercise at a gym from bootstrap.last (one entry per logged set, in set order, '' where a set has no weight); [] when never logged there. @param {any} boot @param {string} exId @param {string} gym @returns {string[]} */
  function lastWeights(boot, exId, gym) {
    var l = boot && boot.last && boot.last[exId]; var rows = l && l[gym];
    if (!Array.isArray(rows)) return [];
    return rows.map(function (/** @type {any} */ r) { return r && r.Weight_Raw ? String(r.Weight_Raw) : (r && r.Weight_Kg != null && r.Weight_Kg !== '' ? String(r.Weight_Kg).replace('.', ',') : ''); }); // positional: set n keeps weight n, a missing weight stays ''
  }

  /**
   * Catalogue from the server, once per page (memoised). A FAILED load is remembered for FAIL_TTL_MS (no refetch on every form open; error() tells the form why
   * the list is missing), then retried. Offline: the last cached copy. @param {any} ctx {call, lsGet?, lsSet?, now?} @returns {Promise<any>} catalogue or null
   */
  function load(ctx) {
    var now = ctx && ctx.now ? ctx.now() : Date.now();
    if (memo) return memo;
    if (!cat && ctx && ctx.lsGet) { try { var raw = ctx.lsGet(LS_CAT); if (raw) cat = JSON.parse(raw); } catch { /* corrupt cache: ignore */ } }
    if (!ctx || typeof ctx.call !== 'function') return Promise.resolve(cat);
    if (failedAt && now - failedAt < FAIL_TTL_MS) return Promise.resolve(cat);
    /** @param {string} msg */
    var fail = function (msg) { memo = null; failedAt = now; lastErr = msg; return cat; };
    var p = Promise.resolve(ctx.call('api_formCatalog')).then(function (/** @type {any} */ env) {
      if (env && env.ok && env.data && Array.isArray(env.data.exercises)) {
        cat = env.data; failedAt = 0; lastErr = '';
        if (ctx.lsSet) { try { ctx.lsSet(LS_CAT, JSON.stringify(cat)); } catch { /* storage full: memory only */ } }
        return cat;
      }
      var e = env && env.err; return fail(e ? String(e.code || 'FEHLER') + (e.msg ? ' – ' + String(e.msg) : '') : 'keine Antwort');
    }, function () { return fail('keine Verbindung'); });
    memo = p;
    return p;
  }
  /** @returns {string} why the last load failed ('' = no failure), shown by the form instead of an endless "wird geladen" */
  function error() { return lastErr; }
  /** @returns {any} the catalogue loaded so far (or the cached copy), else null */
  function get() { return cat; }
  /** @param {any} c test hook @returns {void} */
  function reset(c) { cat = c || null; memo = null; failedAt = 0; lastErr = ''; }

  /**
   * Picker widget: a dropdown of the exercises matching session type + gym (selectModel), a checkbox "alle Übungen" that widens the list, and
   * "Andere …" = free text. o = { catalog():any, type():string, gym():string, onPick({name, exerciseId, free}), doc? }. @param {HTMLElement} el @param {any} o
   * @returns {{refresh:()=>void}}
   */
  function mount(el, o) {
    var doc = o.doc || /** @type {any} */ (globalThis).document;
    var st = { all: false, other: false, free: '' };
    /** @param {string} tag @param {Record<string,any>|null} a @param {Array<any>|string} [kids] @returns {any} */
    function h(tag, a, kids) {
      var n = doc.createElement(tag); var at = a || {};
      Object.keys(at).forEach(function (k) {
        var v = at[k]; if (v == null || v === false) return;
        if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v); else if (k === 'value') n.value = v; else n.setAttribute(k, v === true ? '' : String(v));
      });
      (typeof kids === 'string' ? [kids] : (kids || [])).forEach(function (/** @type {any} */ c) { if (c == null || c === false) return; n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
      return n;
    }
    var BTN = 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:6px 10px;border-radius:var(--tc-radius);border:1px solid var(--ln);background:var(--card);color:var(--ink);margin:0 6px 6px 0;';
    var SEL = 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;width:100%;box-sizing:border-box;margin:4px 0;';
    var selBox = h('div', { class: 'tcp-list', style: 'margin:6px 0;' });
    var otherBox = h('div', { class: 'tcp-other', style: 'margin:6px 0;' });
    var allChk = h('input', { type: 'checkbox', class: 'tcp-all', 'aria-label': 'alle Übungen anzeigen', onchange: function (/** @type {any} */ ev) { st.all = !!(ev && ev.target && ev.target.checked); refreshList(); } });
    var otherChk = h('input', { type: 'checkbox', class: 'tcp-other-btn', 'aria-label': 'Andere Übung (Freitext)', onchange: function (/** @type {any} */ ev) { st.other = !!(ev && ev.target && ev.target.checked); refresh(); } });
    var freeInp = h('input', { type: 'text', class: 'tcp-free', autocomplete: 'off', placeholder: 'Name der Übung (Freitext)', 'aria-label': 'Name der Übung (Freitext)', style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;width:100%;box-sizing:border-box;margin:4px 0;',
      oninput: function (/** @type {any} */ ev) { st.free = String(ev && ev.target ? ev.target.value : ''); } });
    var freeBtn = h('button', { type: 'button', class: 'tcp-free-ok', style: BTN, onclick: function () { var v = st.free.trim(); if (v) o.onPick({ name: v, exerciseId: '', free: true }); } }, 'Name übernehmen');
    el.appendChild(selBox);
    el.appendChild(h('div', { style: 'margin:6px 0 0;display:flex;gap:16px;flex-wrap:wrap;font-size:15px;' }, [
      h('label', { style: 'display:flex;align-items:center;gap:6px;min-height:44px;' }, [allChk, 'alle Übungen']),
      h('label', { style: 'display:flex;align-items:center;gap:6px;min-height:44px;' }, [otherChk, 'Andere …'])]));
    el.appendChild(otherBox);
    /** @param {any} n */
    function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    function refreshList() {
      clear(selBox);
      var c = o.catalog();
      if (!c) { var er = error(); selBox.appendChild(h('p', { style: 'color:' + (er ? 'var(--bad)' : 'var(--mu)') + ';font-size:14px;margin:4px 0;' }, er ? 'Übungsliste nicht geladen: ' + er + '. „Andere …“ für Freitext.' : 'Übungsliste wird geladen … „Andere …“ geht auch ohne.')); return; }
      var m = selectModel(c, { type: o.type(), gym: o.gym(), all: st.all, musclesOf: typeof o.musclesOf === 'function' ? o.musclesOf() : '' });
      var sel = h('select', { class: 'tcp-select', 'aria-label': 'Übung wählen', style: SEL, onchange: function (/** @type {any} */ ev) {
        var id = String(ev && ev.target ? ev.target.value : ''); if (!id) return;
        var ex = (c.exercises || []).filter(function (/** @type {any} */ e) { return String(e.exerciseId) === id; })[0];
        o.onPick({ name: ex ? String(ex.name) : id, exerciseId: id, free: false });
        if (ev && ev.target) ev.target.value = ''; // back to the placeholder: picking the same exercise again fires change again
      } }, m.options.map(function (x) { return h('option', { value: x.value }, x.label); }));
      selBox.appendChild(sel);
      if (m.options.length < 2) selBox.appendChild(h('p', { style: 'color:var(--mu);font-size:14px;margin:4px 0;' }, st.all ? 'Keine Übungen im Katalog. „Andere …“ nimmt einen freien Namen.' : 'Keine Treffer für diese Einheit und dieses Gym. „alle Übungen“ zeigt den ganzen Katalog.'));
    }
    function refresh() {
      allChk.checked = st.all; otherChk.checked = st.other;
      clear(otherBox);
      if (st.other || !o.catalog()) { otherBox.appendChild(freeInp); otherBox.appendChild(freeBtn); otherBox.appendChild(h('p', { style: 'color:var(--mu);font-size:14px;margin:4px 0;' }, 'Neu – Zuordnung später: wird so gespeichert, wie du es schreibst; zählt erst nach der Zuordnung zum Wochenvolumen.')); }
      refreshList();
    }
    refresh();
    return { refresh: refresh };
  }

  // ---------- E-9 Wave 2: device picker (catalogue devices from the server, never hardcoded) ----------

  /**
   * Short device label for lists and the runner hint: manufacturer + the model's leading number ("gym80 3001").
   * Falls back to the Equipment_ID when the catalogue row is missing. @param {any} dev catalog view @returns {string}
   */
  function deviceLabel(dev) {
    if (!dev) return '';
    var man = String(dev.manufacturer || '').trim();
    var model = String(dev.model || '').trim();
    var first = model ? model.split(/\s+/)[0] : '';
    var label = (man + ' ' + first).trim();
    return label || String(dev.equipmentId || '');
  }

  /**
   * Device picker filter (spec step 2): manufacturer chip ('' = all, case-insensitive exact) + free text q, every lowercase
   * token of q must hit model + movement + primaryMuscles. Input = catalog views (api_deviceContext.catalog / api_catalogSearch.devices).
   * @param {any[]} devices @param {{q?:string, manufacturer?:string}} o @returns {any[]}
   */
  function filterDevices(devices, o) {
    var man = String((o && o.manufacturer) || '').trim().toLowerCase();
    var toks = String((o && o.q) || '').toLowerCase().split(/\s+/).filter(Boolean);
    return (devices || []).filter(function (d) {
      if (man && String(d.manufacturer || '').trim().toLowerCase() !== man) return false;
      var hay = (String(d.model || '') + ' ' + String(d.movement || '') + ' ' + String(d.primaryMuscles || '')).toLowerCase();
      return toks.every(function (t) { return hay.indexOf(t) >= 0; });
    });
  }

  /**
   * Muscle text for the picker list: the seed's "(unverified)" marker is replaced by the German "(ungeprüft)" while
   * Muscles_Verified=FALSE (spec step 2); verified rows show the plain list. @param {any} dev @returns {string}
   */
  function deviceMusclesText(dev) {
    var raw = String((dev && dev.primaryMuscles) || '').replace(/\(unverified\)/gi, '').replace(/\s+/g, ' ').trim();
    if (!raw) return '';
    return raw + ((dev && dev.musclesVerified) ? '' : ' (ungeprüft)');
  }

  return { selectModel: selectModel, moveItem: moveItem, load: load, get: get, reset: reset, error: error, mount: mount, stKey: stKey, typeKey: typeKey, weekdayType: weekdayType, FALLBACK: FALLBACK, filterExercises: filterExercises, templateFor: templateFor, lastWeights: lastWeights,
    deviceLabel: deviceLabel, filterDevices: filterDevices, deviceMusclesText: deviceMusclesText };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcPicker;
