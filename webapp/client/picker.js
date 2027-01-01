// @ts-check
/**
 * TcPicker (D86): the form catalogue on the client (api_formCatalog, loaded ONCE per page, lazily, cached in localStorage for offline) and the
 * shared exercise picker used by the Nachtrag form (screens.js) and the runner's "+ Übung" sheet (runner.js).
 * Pure helpers are exported for tests: stKey/typeKey (same normalisation as PlanCore.stKey/stRot), weekdayType, filterExercises, lastWeights.
 * Picker RULE: list = catalogue exercises available at the chosen gym (availableAt[gym] !== false: unknown equipment stays visible);
 * "alle Übungen" widens to everything (exercises that are missing at the gym are marked); "Andere…" keeps the free-text path (stored unmapped as before).
 * All text goes in via text nodes (no innerHTML). Contract: define the global TcPicker.
 */
var TcPicker = (function () {
  'use strict';
  var LS_CAT = 'tc.formcatalog.v4'; // catalogue-only cache (incl. muscles & manufacturers)
  /** @type {any} */ var cat = null;
  /** @type {Promise<any>|null} */ var memo = null;
  var FAIL_TTL_MS = 60000;
  var failedAt = 0;
  var lastErr = '';

  /** @param {any} s @returns {string} same as PlanCore.stKey */
  function stKey(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  /** Legacy aliases for historical session labels. @type {{typeAliases:Record<string,string>}} */
  var FALLBACK = Object.freeze({ typeAliases: Object.freeze({ lowera: 'legsa', lowerb: 'fullbody', legs: 'legsa' }) });
  /** @param {any} c catalogue or undefined (= the loaded one) @param {'typeAliases'} name @returns {Record<string,string>|undefined} */
  function mapOf(c, name) { var src = c === undefined ? cat : c; var m = src && src[name]; return m && typeof m === 'object' ? m : /** @type {any} */ (FALLBACK)[name]; }
  /** @param {any} s @param {any} c catalogue or undefined (= the loaded one) @returns {string} */
  function typeKeyIn(s, c) { var k = stKey(s); var a = mapOf(c, 'typeAliases') || {}; return Object.prototype.hasOwnProperty.call(a, k) ? a[k] : k; }
  /** Catalogue type key of any spelling ("Legs A", "LegsA", "Lower A", "Full Body"), aliases from the loaded catalogue. Single argument on purpose (safe for .map). @param {any} s @returns {string} */
  function typeKey(s) { return typeKeyIn(s, undefined); }
  /** No weekday type is inferred, including from old cached catalogues. @param {string} _iso @returns {string} */
  function weekdayType(_iso) { return ''; }

  /** @param {Record<string,boolean>} map @returns {string[]} sorted case-insensitively */
  function sortedKeys(map) {
    return Object.keys(map).sort(function (a, b) { return a.toLowerCase().localeCompare(b.toLowerCase()); });
  }
  /** Distinct primary muscle groups known in the catalogue. @param {any} c @returns {string[]} */
  function muscleOptions(c) {
    /** @type {Record<string, boolean>} */ var set = {};
    if (c && Array.isArray(c.muscles)) c.muscles.forEach(function (/** @type {any} */ m) { var s = String(m || '').trim(); if (s) set[s] = true; });
    if (c && Array.isArray(c.exercises)) {
      c.exercises.forEach(function (/** @type {any} */ e) {
        if (e && Array.isArray(e.primaryMuscles)) e.primaryMuscles.forEach(function (/** @type {any} */ m) { var s = String(m || '').trim(); if (s) set[s] = true; });
      });
    }
    return sortedKeys(set);
  }
  /** Distinct manufacturers for the chosen gym (or the whole catalogue when `all` is true or gym is empty). @param {any} c @param {string} [gym] @param {boolean} [all] @returns {string[]} */
  function manufacturerOptions(c, gym, all) {
    /** @type {Record<string, boolean>} */ var set = {};
    var gId = String(gym || '');
    var addList = function (/** @type {any} */ arr) {
      if (Array.isArray(arr)) arr.forEach(function (/** @type {any} */ m) { var s = String(m || '').trim(); if (s) set[s] = true; });
    };
    if (!c) return [];
    if (!all && gId) {
      if (c.devices && Array.isArray(c.devices[gId])) c.devices[gId].forEach(function (/** @type {any} */ d) { var m = String((d && d.manufacturer) || '').trim(); if (m) set[m] = true; });
      if (Array.isArray(c.exercises)) c.exercises.forEach(function (/** @type {any} */ e) { if (e && e.manufacturersAt) addList(e.manufacturersAt[gId]); });
    } else {
      addList(c.manufacturers);
      if (c.devices && typeof c.devices === 'object') Object.keys(c.devices).forEach(function (k) {
        if (Array.isArray(c.devices[k])) c.devices[k].forEach(function (/** @type {any} */ d) { var m = String((d && d.manufacturer) || '').trim(); if (m) set[m] = true; });
      });
      if (Array.isArray(c.exercises)) c.exercises.forEach(function (/** @type {any} */ e) {
        if (e && e.manufacturersAt && typeof e.manufacturersAt === 'object') Object.keys(e.manufacturersAt).forEach(function (k) { addList(e.manufacturersAt[k]); });
      });
    }
    return sortedKeys(set);
  }
  /** Manufacturers of one exercise at a gym (or across all gyms when `all` is true). @param {any} e @param {string} gym @param {boolean} all @returns {string[]} */
  function exManufacturers(e, gym, all) {
    /** @type {Record<string, boolean>} */ var set = {};
    var ma = e && e.manufacturersAt;
    if (ma && typeof ma === 'object') {
      if (!all && gym) { if (Array.isArray(ma[gym])) ma[gym].forEach(function (/** @type {any} */ m) { if (m) set[String(m)] = true; }); }
      else Object.keys(ma).forEach(function (k) { if (Array.isArray(ma[k])) ma[k].forEach(function (/** @type {any} */ m) { if (m) set[String(m)] = true; }); });
    }
    return sortedKeys(set);
  }
  /** Default filter values (primary muscle + manufacturer at this gym) derived from the exercise being replaced. @param {any} c @param {string} exerciseId @param {string} [gym] @returns {{muscle:string, manufacturer:string}} */
  function exerciseDefaults(c, exerciseId, gym) {
    var out = { muscle: '', manufacturer: '' };
    var id = String(exerciseId || '');
    if (!c || !Array.isArray(c.exercises) || !id) return out;
    var ex = c.exercises.filter(function (/** @type {any} */ e) { return String(e.exerciseId) === id; })[0];
    if (!ex) return out;
    if (Array.isArray(ex.primaryMuscles) && ex.primaryMuscles.length) out.muscle = String(ex.primaryMuscles[0] || '').trim();
    var gId = String(gym || '');
    var mans = exManufacturers(ex, gId, false);
    if (mans.length) out.manufacturer = mans[0];
    else if (gId && ex.deviceAt && ex.deviceAt[gId]) {
      var devStr = String(ex.deviceAt[gId]).toLowerCase();
      var known = manufacturerOptions(c, gId, true);
      var hit = known.filter(function (m) { return devStr.indexOf(m.toLowerCase()) >= 0; })[0];
      if (hit) out.manufacturer = hit;
    }
    return out;
  }

  /**
   * @param {any} c catalogue @param {{type?:string, gym?:string, all?:boolean, q?:string, musclesOf?:string, muscle?:string, manufacturer?:string, excludeId?:string}} o
   *   musclesOf = exerciseId whose PRIMARY muscle groups the listed alternatives must share (swap filter, coach rule:
   *   an alternative trains the same main movers). Exercises with other primary groups are hidden; when that would
   *   leave nothing, the filter is dropped (never a dead end).
   *   muscle / manufacturer = explicit user filters (exact case-insensitive match, '' = all).
   * @returns {Array<{exerciseId:string, name:string, missing:boolean, device:string, primaryMuscles:string[], manufacturers:string[]}>} exercises to show
   */
  function filterExercises(c, o) {
    if (!c || !Array.isArray(c.exercises)) return [];
    var gym = String(o.gym || '');
    var all = !!o.all;
    var toks = String(o.q || '').toLowerCase().split(/\s+/).filter(Boolean);
    var muscleF = String(o.muscle || '').trim().toLowerCase();
    var manF = String(o.manufacturer || '').trim().toLowerCase();
    var excludeId = String(o.excludeId || '');
    /** @param {any} e @returns {boolean} */
    var base = function (e) {
      if (excludeId && String(e.exerciseId) === excludeId) return false;
      if (!all) {
        if (gym && e.availableAt && e.availableAt[gym] === false) return false;
      }
      var prim = Array.isArray(e.primaryMuscles) ? e.primaryMuscles : [];
      if (muscleF && !prim.some(function (/** @type {any} */ m) { return String(m || '').trim().toLowerCase() === muscleF; })) return false;
      var mans = exManufacturers(e, gym, all);
      var devLabel = gym && e.deviceAt && e.deviceAt[gym] ? String(e.deviceAt[gym]) : '';
      if (manF) {
        var hitMan = mans.some(function (m) { return m.toLowerCase() === manF; });
        if (!hitMan) {
          var devHay = all && e.deviceAt && typeof e.deviceAt === 'object'
            ? Object.keys(e.deviceAt).map(function (k) { return String(e.deviceAt[k] || ''); }).join(' ').toLowerCase()
            : devLabel.toLowerCase();
          if (!devHay || devHay.indexOf(manF) < 0) return false;
        }
      }
      if (!toks.length) return true;
      var allDev = all && e.deviceAt && typeof e.deviceAt === 'object'
        ? Object.keys(e.deviceAt).map(function (k) { return String(e.deviceAt[k] || ''); }).join(' ')
        : devLabel;
      var hay = (String(e.name) + ' ' + String(e.exerciseId).replace(/^EX_/, '').replace(/_/g, ' ') + ' ' + prim.join(' ') + ' ' + allDev + ' ' + mans.join(' ')).toLowerCase();
      return toks.every(function (t) { return hay.indexOf(t) >= 0; });
    };
    var list = c.exercises.filter(base);
    var refId = String(o.musclesOf || '');
    if (refId && !muscleF) {
      var ref = c.exercises.filter(function (/** @type {any} */ e) { return String(e.exerciseId) === refId; })[0];
      var refPrim = ref && Array.isArray(ref.primaryMuscles) ? ref.primaryMuscles.map(function (/** @type {any} */ m) { return String(m).toLowerCase(); }) : [];
      if (refPrim.length) {
        var same = list.filter(function (/** @type {any} */ e) {
          if (String(e.exerciseId) === refId) return false; // the replaced exercise itself is no alternative
          var pm = Array.isArray(e.primaryMuscles) ? e.primaryMuscles : [];
          return pm.some(function (/** @type {any} */ m) { return refPrim.indexOf(String(m).toLowerCase()) >= 0; });
        });
        if (same.length) list = same; // empty -> keep the unfiltered list (no dead end)
      }
    }
    return list.map(function (/** @type {any} */ e) {
      return {
        exerciseId: String(e.exerciseId),
        name: String(e.name),
        missing: !!(gym && e.availableAt && e.availableAt[gym] === false),
        device: (gym && e.deviceAt && e.deviceAt[gym]) || '',
        primaryMuscles: Array.isArray(e.primaryMuscles) ? e.primaryMuscles.slice() : [],
        manufacturers: exManufacturers(e, gym, all)
      };
    });
  }
  /**
   * Dropdown model of the exercise picker (type + gym + optional musclesOf muscle filter).
   * @param {any} c catalogue @param {{type?:string, gym?:string, all?:boolean, musclesOf?:string, muscle?:string, manufacturer?:string, q?:string, excludeId?:string}} o
   * @returns {{options:Array<{value:string,label:string}>}}
   */
  function selectModel(c, o) {
    var opts = [{ value: '', label: 'Übung wählen …' }];
    filterExercises(c, o).forEach(function (x) { opts.push({ value: x.exerciseId, label: x.name + (x.missing ? ' (nicht in diesem Gym)' : '') + (x.device ? ' \u00b7 ' + x.device : '') }); }); // D170: show the gym's manufacturer device next to the exercise
    return { options: opts };
  }
  /** Registers a freshly created exercise inside the loaded in-memory catalogue so subsequent pickers list it right away. @param {{exerciseId:string, name:string, primaryMuscles?:string[], gym?:string, manufacturer?:string}} ex */
  function registerLocal(ex) {
    if (!ex || !ex.exerciseId || !ex.name) return;
    if (!cat) cat = { gyms: [], exercises: [], devices: {}, muscles: [], manufacturers: [] };
    if (!Array.isArray(cat.exercises)) cat.exercises = [];
    if (cat.exercises.some(function (/** @type {any} */ x) { return String(x.exerciseId) === String(ex.exerciseId); })) return;
    var prim = Array.isArray(ex.primaryMuscles) ? ex.primaryMuscles.filter(Boolean).map(String) : [];
    var man = String(ex.manufacturer || '').trim();
    var gId = String(ex.gym || '');
    /** @type {Record<string,string[]>} */ var mansAt = {};
    /** @type {Record<string,string>} */ var devAt = {};
    if (gId && man) { mansAt[gId] = [man]; devAt[gId] = man; }
    cat.exercises.push({ exerciseId: String(ex.exerciseId), name: String(ex.name), availableAt: {}, deviceAt: devAt, manufacturersAt: mansAt, primaryMuscles: prim, secondaryMuscles: [] });
    cat.exercises.sort(function (/** @type {any} */ a, /** @type {any} */ b) { return String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase()); });
    if (prim.length) {
      if (!Array.isArray(cat.muscles)) cat.muscles = [];
      prim.forEach(function (m) { if (cat.muscles.indexOf(m) < 0) cat.muscles.push(m); });
      cat.muscles.sort(function (/** @type {string} */ a, /** @type {string} */ b) { return a.toLowerCase().localeCompare(b.toLowerCase()); });
    }
    if (man) {
      if (!Array.isArray(cat.manufacturers)) cat.manufacturers = [];
      if (cat.manufacturers.indexOf(man) < 0) cat.manufacturers.push(man);
      cat.manufacturers.sort(function (/** @type {string} */ a, /** @type {string} */ b) { return a.toLowerCase().localeCompare(b.toLowerCase()); });
    }
  }
  /** Swaps item i with its neighbour (d = -1 up, +1 down) in place. @param {any[]} a @param {number} i @param {number} d @returns {boolean} true when it moved */
  function moveItem(a, i, d) {
    var j = i + d;
    if (!Array.isArray(a) || i < 0 || i >= a.length || j < 0 || j >= a.length) return false;
    var t = a[i]; a[i] = a[j]; a[j] = t;
    return true;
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
   * Picker widget.
   * Default mode: dropdown + "alle Übungen" + "Andere …" free text (used by Nachtrag and "+ Übung").
   * Enhanced mode (`o.enhanced === true`, used by Alternative/Swap): pre-filled muscle & manufacturer filters,
   * live free-text search, clickable result list, and inline "Neue Übung frei erstellen" form.
   * @param {HTMLElement} el @param {any} o
   * @returns {{refresh:()=>void}}
   */
  function mount(el, o) {
    var doc = o.doc || /** @type {any} */ (globalThis).document;
    /** @param {string} tag @param {Record<string,any>|null} a @param {Array<any>|string} [kids] @returns {any} */
    function h(tag, a, kids) {
      var n = doc.createElement(tag); var at = a || {};
      Object.keys(at).forEach(function (k) {
        var v = at[k]; if (v == null || v === false) return;
        if (k === 'class') n.className = v; else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), v); else if (k === 'value') n.value = v; else if (k === 'checked') n.checked = !!v; else n.setAttribute(k, v === true ? '' : String(v));
      });
      (typeof kids === 'string' ? [kids] : (kids || [])).forEach(function (/** @type {any} */ c) { if (c == null || c === false) return; n.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
      return n;
    }
    /** @param {any} n */
    function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
    var BTN = 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);border-radius:var(--tc-radius);border:1px solid var(--ln);background:var(--card);color:var(--ink);margin:0 1pt 1pt 0;';
    var SEL = 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);width:100%;box-sizing:border-box;margin:4px 0;border:1.5px solid var(--ctl-border);border-radius:var(--tc-radius);background:var(--field-bg);color:var(--ink);';
    var LBL = 'display:block;color:var(--mu);font-size:var(--tc-font-sm);margin:6px 0 2px;';

    if (o && o.enhanced) {
      var refId = typeof o.musclesOf === 'function' ? String(o.musclesOf() || '') : '';
      var initDef = exerciseDefaults(o.catalog(), refId, o.gym());
      var es = {
        all: false,
        q: '',
        muscle: o.initialMuscle != null ? String(o.initialMuscle) : initDef.muscle,
        manufacturer: o.initialManufacturer != null ? String(o.initialManufacturer) : initDef.manufacturer,
        defaultsApplied: !!o.catalog(),
        createOpen: false,
        createName: '',
        createMuscle: o.initialMuscle != null ? String(o.initialMuscle) : initDef.muscle,
        createMan: o.initialManufacturer != null ? String(o.initialManufacturer) : initDef.manufacturer,
        saveToCat: typeof o.onCreate === 'function',
        createBusy: false,
        createErr: ''
      };
      var filterGrid = h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:var(--tc-gap);margin-top:4px;' });
      var muscleWrap = h('div', null);
      var manWrap = h('div', null);
      filterGrid.appendChild(muscleWrap);
      filterGrid.appendChild(manWrap);

      var searchInp = h('input', {
        type: 'search', class: 'tcp-search', autocomplete: 'off',
        placeholder: 'Übung, Muskel oder Hersteller suchen …',
        'aria-label': 'Alternative Übung suchen',
        value: es.q,
        style: SEL,
        oninput: function (/** @type {any} */ ev) {
          es.q = String(ev && ev.target ? ev.target.value : '');
          renderResults();
        }
      });
      var allChkE = h('input', {
        type: 'checkbox', class: 'tcp-all', 'aria-label': 'Auch Übungen aus anderen Gyms anzeigen',
        style: 'width:var(--tc-check);height:var(--tc-check);',
        onchange: function (/** @type {any} */ ev) {
          es.all = !!(ev && ev.target && ev.target.checked);
          renderFilters();
          renderResults();
        }
      });
      var createToggle = h('button', {
        type: 'button', class: 'tcp-create-toggle',
        style: BTN + 'width:100%;margin-top:8px;border-style:dashed;font-weight:700;',
        onclick: function () {
          es.createOpen = !es.createOpen;
          if (es.createOpen) {
            if (!es.createName && es.q.trim()) es.createName = es.q.trim();
            if (!es.createMuscle && es.muscle) es.createMuscle = es.muscle;
            if (!es.createMan && es.manufacturer) es.createMan = es.manufacturer;
            es.createErr = '';
          }
          renderCreate();
        }
      }, '+ Neue Übung frei erstellen');
      var resMeta = h('div', { class: 'tcp-meta', style: 'display:flex;align-items:center;justify-content:space-between;gap:var(--tc-gap);margin:6px 0 4px;font-size:var(--tc-font-sm);color:var(--mu);' });
      var resList = h('div', { class: 'tcp-results', style: 'display:flex;flex-direction:column;gap:6px;max-height:34vh;overflow-y:auto;-webkit-overflow-scrolling:touch;' });
      var createBox = h('div', { class: 'tcp-create', style: 'margin-top:8px;' });

      el.appendChild(filterGrid);
      el.appendChild(h('label', { style: LBL }, 'Freitextsuche'));
      el.appendChild(searchInp);
      el.appendChild(h('label', { style: 'display:flex;align-items:center;gap:6px;min-height:var(--tc-btn-min);font-size:var(--tc-font-sm);margin:2px 0;' }, [allChkE, 'Alle Übungen (auch andere Gyms)']));
      el.appendChild(resMeta);
      el.appendChild(resList);
      el.appendChild(createToggle);
      el.appendChild(createBox);

      function renderFilters() {
        var c = o.catalog();
        clear(muscleWrap);
        clear(manWrap);
        var mOpts = muscleOptions(c);
        if (es.muscle && mOpts.indexOf(es.muscle) < 0) mOpts.unshift(es.muscle);
        var mSel = h('select', {
          class: 'tcp-muscle', 'aria-label': 'Filter Muskelgruppe', style: SEL,
          onchange: function (/** @type {any} */ ev) {
            es.muscle = String(ev && ev.target ? ev.target.value : '');
            if (!es.createOpen) es.createMuscle = es.muscle;
            renderResults();
          }
        }, [h('option', { value: '', selected: !es.muscle ? 'selected' : null }, 'Alle Muskelgruppen')].concat(mOpts.map(function (m) {
          return h('option', { value: m, selected: es.muscle && es.muscle.toLowerCase() === m.toLowerCase() ? 'selected' : null }, m);
        })));
        muscleWrap.appendChild(h('label', { style: LBL }, 'Muskelgruppe'));
        muscleWrap.appendChild(mSel);

        var manOpts = manufacturerOptions(c, o.gym(), es.all);
        if (es.manufacturer && manOpts.indexOf(es.manufacturer) < 0) manOpts.unshift(es.manufacturer);
        var manSel = h('select', {
          class: 'tcp-man', 'aria-label': 'Filter Hersteller', style: SEL,
          onchange: function (/** @type {any} */ ev) {
            es.manufacturer = String(ev && ev.target ? ev.target.value : '');
            if (!es.createOpen) es.createMan = es.manufacturer;
            renderResults();
          }
        }, [h('option', { value: '', selected: !es.manufacturer ? 'selected' : null }, 'Alle Hersteller')].concat(manOpts.map(function (m) {
          return h('option', { value: m, selected: es.manufacturer && es.manufacturer.toLowerCase() === m.toLowerCase() ? 'selected' : null }, m);
        })));
        manWrap.appendChild(h('label', { style: LBL }, 'Hersteller'));
        manWrap.appendChild(manSel);
      }

      function renderResults() {
        clear(resMeta);
        clear(resList);
        var c = o.catalog();
        if (!c) {
          var er = error();
          resList.appendChild(h('p', { style: 'color:' + (er ? 'var(--bad)' : 'var(--mu)') + ';font-size:var(--tc-font-sm);margin:4px 0;' }, er ? 'Übungsliste nicht geladen: ' + er + '. Du kannst unten eine neue Übung frei erstellen.' : 'Übungsliste wird geladen …'));
          return;
        }
        var items = filterExercises(c, {
          type: o.type(),
          gym: o.gym(),
          all: es.all,
          q: es.q,
          muscle: es.muscle,
          manufacturer: es.manufacturer,
          excludeId: refId
        });
        resMeta.appendChild(h('span', null, items.length + (items.length === 1 ? ' Treffer' : ' Treffer')));
        if (es.muscle || es.manufacturer || es.q.trim()) {
          resMeta.appendChild(h('button', {
            type: 'button', class: 'tcp-reset',
            style: 'min-height:var(--tc-btn-sm);font-size:var(--tc-font-xs);padding:2px 8px;border:1px solid var(--ln);border-radius:var(--tc-radius);background:var(--card2);color:var(--ink);cursor:pointer;',
            onclick: function () {
              es.muscle = ''; es.manufacturer = ''; es.q = '';
              searchInp.value = '';
              renderFilters();
              renderResults();
            }
          }, 'Filter zurücksetzen'));
        }
        if (!items.length) {
          resList.appendChild(h('p', { style: 'color:var(--mu);font-size:var(--tc-font-sm);margin:4px 0;' }, 'Keine passenden Übungen gefunden. Filter zurücksetzen, „Alle Übungen“ aktivieren oder unten eine neue Übung erstellen.'));
          return;
        }
        items.forEach(function (x) {
          var sub = [];
          if (x.primaryMuscles && x.primaryMuscles.length) sub.push(x.primaryMuscles.join(', '));
          if (x.device) sub.push(x.device);
          else if (x.manufacturers && x.manufacturers.length) sub.push(x.manufacturers.join(', '));
          if (x.missing) sub.push('nicht in diesem Gym');
          var rowBtn = h('button', {
            type: 'button', class: 'tcp-item',
            style: 'display:flex;flex-direction:column;align-items:flex-start;text-align:left;width:100%;min-height:var(--tc-btn-min);padding:8px 10px;border:1.5px solid var(--ln);border-radius:var(--tc-radius);background:var(--card2);color:var(--ink);cursor:pointer;',
            onclick: function () {
              o.onPick({
                name: x.name,
                exerciseId: x.exerciseId,
                free: false,
                primaryMuscles: x.primaryMuscles,
                manufacturer: x.manufacturers && x.manufacturers.length ? x.manufacturers[0] : ''
              });
            }
          }, [
            h('span', { style: 'font-weight:700;font-size:var(--tc-font-md);' }, x.name),
            sub.length ? h('span', { style: 'font-size:var(--tc-font-xs);color:var(--mu);' }, sub.join(' · ')) : null
          ]);
          resList.appendChild(rowBtn);
        });
      }

      function renderCreate() {
        clear(createBox);
        createToggle.textContent = es.createOpen ? '− Neue Übung ausblenden' : '+ Neue Übung frei erstellen';
        if (!es.createOpen) return;
        var c = o.catalog();
        var mOpts = muscleOptions(c);
        if (es.createMuscle && mOpts.indexOf(es.createMuscle) < 0) mOpts.unshift(es.createMuscle);
        var card = h('div', { style: 'border:1.5px solid var(--ln);border-radius:var(--tc-radius-lg);padding:var(--tc-card-pad);background:var(--card2);' });
        var nameInp = h('input', {
          type: 'text', class: 'tcp-new-name', autocomplete: 'off',
          placeholder: 'z. B. Chest Press Converging',
          'aria-label': 'Name der neuen Übung',
          value: es.createName,
          style: SEL,
          oninput: function (/** @type {any} */ ev) { es.createName = String(ev && ev.target ? ev.target.value : ''); }
        });
        var mSel = h('select', {
          class: 'tcp-new-muscle', 'aria-label': 'Muskelgruppe der neuen Übung', style: SEL,
          onchange: function (/** @type {any} */ ev) { es.createMuscle = String(ev && ev.target ? ev.target.value : ''); }
        }, [h('option', { value: '', selected: !es.createMuscle ? 'selected' : null }, 'Muskelgruppe wählen …')].concat(mOpts.map(function (m) {
          return h('option', { value: m, selected: es.createMuscle && es.createMuscle.toLowerCase() === m.toLowerCase() ? 'selected' : null }, m);
        })));
        var manInp = h('input', {
          type: 'text', class: 'tcp-new-man', autocomplete: 'off',
          placeholder: 'optional, z. B. gym80, Matrix',
          'aria-label': 'Hersteller der neuen Übung',
          value: es.createMan,
          style: SEL,
          oninput: function (/** @type {any} */ ev) { es.createMan = String(ev && ev.target ? ev.target.value : ''); }
        });
        card.appendChild(h('label', { style: LBL }, 'Name der neuen Übung'));
        card.appendChild(nameInp);
        card.appendChild(h('label', { style: LBL }, 'Muskelgruppe'));
        card.appendChild(mSel);
        card.appendChild(h('label', { style: LBL }, 'Hersteller / Gerät (optional)'));
        card.appendChild(manInp);

        if (typeof o.onCreate === 'function') {
          var saveChk = h('input', {
            type: 'checkbox', class: 'tcp-new-save', 'aria-label': 'Dauerhaft im Katalog speichern',
            checked: es.saveToCat,
            style: 'width:var(--tc-check);height:var(--tc-check);',
            onchange: function (/** @type {any} */ ev) { es.saveToCat = !!(ev && ev.target && ev.target.checked); }
          });
          card.appendChild(h('label', { style: 'display:flex;align-items:center;gap:6px;min-height:var(--tc-btn-min);font-size:var(--tc-font-sm);margin:4px 0;' }, [saveChk, 'Dauerhaft im Katalog speichern']));
        }
        if (es.createErr) card.appendChild(h('p', { class: 'tcp-new-err', style: 'color:var(--bad);font-size:var(--tc-font-sm);margin:4px 0;font-weight:600;' }, es.createErr));
        var saveBtn = h('button', {
          type: 'button', class: 'tcp-new-ok ok',
          disabled: es.createBusy ? 'disabled' : null,
          style: 'width:100%;min-height:var(--tc-btn-min);font-size:var(--tc-font);font-weight:700;background:var(--plate);color:var(--plate-ink);border:2px solid var(--ink);border-radius:var(--tc-radius);margin-top:6px;cursor:pointer;',
          onclick: function () {
            var nm = es.createName.trim();
            if (!nm) { es.createErr = 'Bitte einen Übungsnamen eingeben.'; renderCreate(); return; }
            var muscle = String(es.createMuscle || '').trim();
            var man = String(es.createMan || '').trim();
            if (es.saveToCat && typeof o.onCreate === 'function') {
              if (!muscle) { es.createErr = 'Bitte eine Muskelgruppe wählen (für die Speicherung im Katalog) oder „Dauerhaft im Katalog speichern“ abwählen.'; renderCreate(); return; }
              es.createBusy = true; es.createErr = ''; renderCreate();
              Promise.resolve(o.onCreate({ name: nm, muscle: muscle, manufacturer: man, saveToCatalog: true })).then(function (/** @type {any} */ res) {
                es.createBusy = false;
                if (res && res.err) { es.createErr = String(res.err); renderCreate(); }
              }, function () {
                es.createBusy = false;
                es.createErr = 'Konnte nicht gespeichert werden. Bitte erneut versuchen oder lokal übernehmen.';
                renderCreate();
              });
              return;
            }
            o.onPick({ name: nm, exerciseId: '', free: true, primaryMuscles: muscle ? [muscle] : [], manufacturer: man });
          }
        }, es.createBusy ? 'Wird gespeichert …' : 'Neue Übung erstellen & übernehmen');
        card.appendChild(saveBtn);
        createBox.appendChild(card);
      }

      function refreshEnhanced() {
        var c = o.catalog();
        if (c && !es.defaultsApplied) {
          es.defaultsApplied = true;
          var def = exerciseDefaults(c, refId, o.gym());
          if (!es.muscle && o.initialMuscle == null) es.muscle = def.muscle;
          if (!es.manufacturer && o.initialManufacturer == null) es.manufacturer = def.manufacturer;
          if (!es.createMuscle) es.createMuscle = es.muscle;
          if (!es.createMan) es.createMan = es.manufacturer;
        }
        allChkE.checked = es.all;
        renderFilters();
        renderResults();
        renderCreate();
      }
      refreshEnhanced();
      return { refresh: refreshEnhanced };
    }

    var st = { all: false, other: false, free: '' };
    var selBox = h('div', { class: 'tcp-list', style: 'margin:6px 0;' });
    var otherBox = h('div', { class: 'tcp-other', style: 'margin:6px 0;' });
    var allChk = h('input', { type: 'checkbox', class: 'tcp-all', 'aria-label': 'alle Übungen anzeigen', style: 'width:var(--tc-check);height:var(--tc-check);', onchange: function (/** @type {any} */ ev) { st.all = !!(ev && ev.target && ev.target.checked); refreshList(); } });
    var otherChk = h('input', { type: 'checkbox', class: 'tcp-other-btn', 'aria-label': 'Andere Übung (Freitext)', style: 'width:var(--tc-check);height:var(--tc-check);', onchange: function (/** @type {any} */ ev) { st.other = !!(ev && ev.target && ev.target.checked); refresh(); } });
    var freeInp = h('input', { type: 'text', class: 'tcp-free', autocomplete: 'off', placeholder: 'Name der Übung (Freitext)', 'aria-label': 'Name der Übung (Freitext)', style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);width:100%;box-sizing:border-box;margin:4px 0;',
      oninput: function (/** @type {any} */ ev) { st.free = String(ev && ev.target ? ev.target.value : ''); } });
    var freeBtn = h('button', { type: 'button', class: 'tcp-free-ok', style: BTN, onclick: function () { var v = st.free.trim(); if (v) o.onPick({ name: v, exerciseId: '', free: true }); } }, 'Name übernehmen');
    el.appendChild(selBox);
    el.appendChild(h('div', { style: 'margin:6px 0 0;display:flex;gap:var(--tc-gap);flex-wrap:wrap;font-size:var(--tc-font-md);' }, [
      h('label', { style: 'display:flex;align-items:center;gap:6px;min-height:var(--tc-btn-min);' }, [allChk, 'alle Übungen']),
      h('label', { style: 'display:flex;align-items:center;gap:6px;min-height:var(--tc-btn-min);' }, [otherChk, 'Andere …'])]));
    el.appendChild(otherBox);
    function refreshList() {
      clear(selBox);
      var c = o.catalog();
      if (!c) { var er = error(); selBox.appendChild(h('p', { style: 'color:' + (er ? 'var(--bad)' : 'var(--mu)') + ';font-size:var(--tc-font-sm);margin:4px 0;' }, er ? 'Übungsliste nicht geladen: ' + er + '. „Andere …“ für Freitext.' : 'Übungsliste wird geladen … „Andere …“ geht auch ohne.')); return; }
      var m = selectModel(c, { type: o.type(), gym: o.gym(), all: st.all, musclesOf: typeof o.musclesOf === 'function' ? o.musclesOf() : '' });
      var sel = h('select', { class: 'tcp-select', 'aria-label': 'Übung wählen', style: SEL, onchange: function (/** @type {any} */ ev) {
        var id = String(ev && ev.target ? ev.target.value : ''); if (!id) return;
        var ex = (c.exercises || []).filter(function (/** @type {any} */ e) { return String(e.exerciseId) === id; })[0];
        o.onPick({ name: ex ? String(ex.name) : id, exerciseId: id, free: false });
        if (ev && ev.target) ev.target.value = ''; // back to the placeholder: picking the same exercise again fires change again
      } }, m.options.map(function (x) { return h('option', { value: x.value }, x.label); }));
      selBox.appendChild(sel);
      if (m.options.length < 2) selBox.appendChild(h('p', { style: 'color:var(--mu);font-size:var(--tc-font-sm);margin:4px 0;' }, st.all ? 'Keine Übungen im Katalog. „Andere …“ nimmt einen freien Namen.' : 'Keine Treffer für dieses Gym. „alle Übungen“ zeigt den ganzen Katalog.'));
    }
    function refresh() {
      allChk.checked = st.all; otherChk.checked = st.other;
      clear(otherBox);
      if (st.other || !o.catalog()) { otherBox.appendChild(freeInp); otherBox.appendChild(freeBtn); otherBox.appendChild(h('p', { style: 'color:var(--mu);font-size:var(--tc-font-sm);margin:4px 0;' }, 'Neu – Zuordnung später: wird so gespeichert, wie du es schreibst; zählt erst nach der Zuordnung zum Wochenvolumen.')); }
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

  return { selectModel: selectModel, moveItem: moveItem, load: load, get: get, reset: reset, error: error, mount: mount, stKey: stKey, typeKey: typeKey, weekdayType: weekdayType, FALLBACK: FALLBACK, filterExercises: filterExercises, lastWeights: lastWeights,
    muscleOptions: muscleOptions, manufacturerOptions: manufacturerOptions, exerciseDefaults: exerciseDefaults, registerLocal: registerLocal,
    deviceLabel: deviceLabel, filterDevices: filterDevices, deviceMusclesText: deviceMusclesText };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcPicker;
