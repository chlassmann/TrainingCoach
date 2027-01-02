// @ts-check
/**
 * TcOutlook (E-10, D139/D140/D143): per-day outlook editor (TAB-35 OutlookDays) — 21 days as a vertical list grouped by
 * training week (Fr-Do). Two editing paths (user request 30.11.2026): (a) inline segmented control Ja/Nein/Auto directly
 * on every row, (b) "Mehrfachauswahl" bulk mode: checkboxes + one Ja/Nein/Auto action for all selected days. All edits
 * (inline, bulk AND the bottom sheet with Gym/Minuten/Notiz, "Mehrere Tage" range mode) stage into the module
 * state `st.pend` ("offene Änderungen"); ONE "Übertragen" sends everything as ONE offline queue op `outlook_save` with
 * the consolidated days array (server accepts up to 31 days per op — no per-row round trips; D152; the direct FN
 * api_saveOutlook with baseRev/STALE_REV stays for user checks). A transferred "kein Training" day always offers
 * "Plan anpassen" (D143: api_enqueueJob horizon_update). Drafts live in module state, so a re-render keeps them
 * (pitfall "Eingabe geht beim Neuzeichnen verloren"). No window.confirm/alert (no-alert eslint). Contract: global TcOutlook.
 */
/**
 * @typedef {{Date:string, Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string, Note:string, range:boolean, from:string, to:string}} Sheet
 * @typedef {Record<string, {Training?:string, Gym_ID?:string, Time_Budget_Min?:any, Session_Type_Override?:string, Note?:string}>} Pend
 * @typedef {{days:any[], baseRev:number, today:string, enabled:boolean, loading:boolean, err:string, msg:string, sheet:Sheet|null, gyms:any[]|null, gymsLoading?:boolean, saving:boolean, offerReplan:boolean, confirmDeload?:boolean, replanning?:boolean, replanOpId:string, pend:Pend, bulk:boolean, sel:Record<string, boolean>, patterns:any[], deloadWeeks:Record<string, boolean>, deloadBusy:Record<string, boolean>, copyBusy?:Record<string, boolean>, histByDate?:Record<string, any>}} St
 */
var TcOutlook = (function () {
  'use strict';
  var MS_PER_DAY = 86400000;
  var LIST_DAYS = 21;
  var MIN_MINUTES = 30;
  var MAX_MINUTES = 90; // freely selectable session duration 30–90 min
  var STEP = 15;
  var DOW_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  var MONTH_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  // ---- pure helpers (exported for tests) ----

  /** Friday on or before iso (Fr-Do week). ONE implementation: rules/volumeWeek.js (Rules.weekOf in the bundle, require fallback in Node tests). @param {string} iso @returns {string} */
  function weekOf(iso) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    return R.weekOf(iso);
  }

  /** Shift an ISO date string by `delta` days. @param {string} iso @param {number} delta @returns {string} */
  function addDays(iso, delta) {
    return new Date(Date.parse(String(iso).slice(0, 10) + 'T00:00:00Z') + delta * MS_PER_DAY).toISOString().slice(0, 10);
  }

  /** @param {string} iso @returns {string} e.g. "Di 24. Nov" */
  function fmtDay(iso) {
    var ms = Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
    var d = new Date(ms);
    return DOW_DE[d.getUTCDay()] + ' ' + d.getUTCDate() + '. ' + MONTH_DE[d.getUTCMonth()];
  }

  /** @param {string} iso @param {Record<string, any>} params RuleParams (params time.cap.* from the sheet; fallback 90) @returns {number} day cap */
  function capOf(iso, params) {
    var dow = new Date(Date.parse(iso.slice(0, 10) + 'T00:00:00Z')).getUTCDay();
    var n = Number((dow === 0 || dow === 6) ? (params || {})['time.cap.weekend'] : (params || {})['time.cap.weekday']);
    return isFinite(n) && n > 0 ? n : 90;
  }

  /**
   * Group outlook rows by Fr-Do week for the list. @param {any[]} days @returns {Array<{weekStart:string, rows:any[]}>}
   */
  function groupByWeek(days) {
    /** @type {Record<string, any[]>} */ var g = {};
    (days || []).forEach(function (d) { var ws = weekOf(String(d.Date).slice(0, 10)); (g[ws] = g[ws] || []).push(d); });
    return Object.keys(g).sort().map(function (ws) { return { weekStart: ws, rows: g[ws].sort(function (a, b) { return String(a.Date) < String(b.Date) ? -1 : 1; }) }; });
  }

  /**
   * Build the patch map for copying the previous week's plan (d - 7 days) onto `targetRows` (only days >= todayIso).
   * Copies Training, Gym_ID, Time_Budget_Min and Session_Type_Override; one-off Notes are intentionally left untouched.
   * Pure helper (exported for tests).
   * @param {any[]} targetRows
   * @param {Record<string, any>} sourceByDate
   * @param {string} todayIso
   * @returns {{patches:Record<string, {Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string}>, hasSource:boolean}}
   */
  function copyPrevWeekPlan(targetRows, sourceByDate, todayIso) {
    /** @type {Record<string, {Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string}>} */
    var patches = {};
    var hasSource = false;
    (targetRows || []).forEach(function (r) {
      var iso = String((r && r.Date) || '').slice(0, 10);
      if (!iso || (todayIso && iso < todayIso)) return;
      var prevIso = addDays(iso, -7);
      var src = sourceByDate && sourceByDate[prevIso];
      if (!src) return;
      var tr = String(src.Training || 'auto').toLowerCase();
      if (tr !== 'yes' && tr !== 'no' && tr !== 'auto') tr = 'auto';
      var gym = String(src.Gym_ID == null ? '' : src.Gym_ID);
      var mins = src.Time_Budget_Min === '' || src.Time_Budget_Min == null ? '' : Number(src.Time_Budget_Min);
      if (mins !== '' && !isFinite(mins)) mins = '';
      var ov = String(src.Session_Type_Override == null ? '' : src.Session_Type_Override);
      if (tr !== 'auto' || gym !== '' || mins !== '' || ov !== '') hasSource = true;
      patches[iso] = { Training: tr, Gym_ID: gym, Time_Budget_Min: mins, Session_Type_Override: ov };
    });
    return { patches: patches, hasSource: hasSource };
  }

  /**
   * Build the api_saveOutlook payload for one edited day (or a range when rangeMode). Pure.
   * @param {{Date:string, Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string, Note:string}} edit
   * @param {{range:boolean, from:string, to:string}} range
   * @returns {{ok:true, days:any[]}|{ok:false, msg:string}}
   */
  function buildSavePayload(edit, range) {
    if (!range || !range.range) return { ok: true, days: [edit] };
    var from = String(range.from || '').slice(0, 10), to = String(range.to || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return { ok: false, msg: 'Zeitraum: zwei Daten angeben.' };
    if (from > to) return { ok: false, msg: 'Zeitraum umgekehrt.' };
    var n = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / MS_PER_DAY) + 1;
    if (n > 31) return { ok: false, msg: 'Zeitraum zu lang (max 31 Tage).' };
    /** @type {any[]} */ var days = [];
    for (var i = 0; i < n; i++) {
      var d = new Date(Date.parse(from + 'T00:00:00Z') + i * MS_PER_DAY).toISOString().slice(0, 10);
      /** @type {any} */ var c = {};
      Object.keys(edit).forEach(function (k) { c[k] = /** @type {any} */ (edit)[k]; });
      c.Date = d;
      days.push(c);
    }
    return { ok: true, days: days };
  }

  /** @returns {string} client idempotency key for one save */
  function newOpId() { return 'outlook_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e9).toString(36); }

  // ---- DOM ----

  /** @param {string} tag @param {any} attrs @param {any=} kids */
  function h(tag, attrs, kids) {
    var doc = /** @type {any} */ (globalThis).document;
    var el = doc.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'style') el.setAttribute('style', String(attrs[k]));
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), attrs[k]); /* every on* is a listener (pitfall: onchange/oninput as string attrs never fire in the real DOM — the sheet fields looked fine but were dead) */
      else if (k === 'disabled') { if (attrs[k]) el.setAttribute('disabled', ''); }
      else if (attrs[k] != null && attrs[k] !== false) el.setAttribute(k, String(attrs[k])); /* null/false = attr weg (pitfall: setAttribute('checked','null') knipst eine Checkbox im echten DOM an) */
    });
    (Array.isArray(kids) ? kids : kids == null ? [] : [kids]).forEach(function (k) {
      if (k == null) return;
      el.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
    });
    return el;
  }

  var BTN = 'min-height:var(--tc-btn-min);padding:var(--tc-btn-pad);margin:1pt;border:1px solid var(--ln);border-radius:var(--tc-radius);background:var(--card);color:var(--ink);font-size:var(--tc-font-md);';
  var BTN_SM = 'min-height:var(--tc-btn-sm);padding:4px 8px;margin:1pt;border:1px solid var(--ln);border-radius:var(--tc-radius);background:var(--card);color:var(--ink);font-size:var(--tc-font-sm);';
  var BTN_ON = 'min-height:var(--tc-btn-min);padding:var(--tc-btn-pad);margin:1pt;border:1px solid var(--ink);border-radius:var(--tc-radius);background:var(--ink);color:var(--bg);font-size:var(--tc-font-md);';
  var SEL = 'min-height:var(--tc-btn-sm);padding:2px 6px;margin:1pt;border:1px solid var(--ln);border-radius:var(--tc-radius);background:var(--field-bg);color:var(--ink);font-size:var(--tc-font-sm);min-width:0;';

  // ---- module state (survives re-render: draft pitfall) ----
  /** @type {St} */ var st = { days: [], baseRev: 0, today: '', enabled: true, loading: false, err: '', msg: '', sheet: null, gyms: null, gymsLoading: false, saving: false, offerReplan: false, replanOpId: '', pend: {}, bulk: false, sel: {}, patterns: [], deloadWeeks: {}, deloadBusy: {}, copyBusy: {}, histByDate: {} };

  /** The list always shows the whole range (spec E-10: 21 days, grouped Fr-Do). api_getOutlook returns only STORED rows, so
   *  the grid is generated from today and the stored rows overlay their date — without this an empty OutlookDays tab shows
   *  "Noch keine Einträge" with nothing to tap (dead end, user report 30.11.2026).
   * @param {string} todayIso @param {any[]} stored @param {number=} listDays @returns {any[]} */
  function expandRange(todayIso, stored, listDays) {
    var n = listDays || LIST_DAYS;
    /** @type {Record<string, any>} */ var byDate = {};
    (stored || []).forEach(function (d) { if (d && d.Date) byDate[String(d.Date).slice(0, 10)] = d; });
    /** @type {any[]} */ var out = [];
    for (var i = 0; i < n; i++) {
      var iso = new Date(Date.parse(todayIso + 'T00:00:00Z') + i * MS_PER_DAY).toISOString().slice(0, 10);
      out.push(byDate[iso] || { Date: iso, Training: 'auto' });
    }
    return out;
  }

  /**
   * Effective (display) day: stored/generated row overlaid with the pending edit. Pure.
   * @param {any} d stored or generated row @param {Pend[keyof Pend]|undefined} p pending edit @returns {any}
   */
  function effDay(d, p) {
    if (!p) return d;
    var pp = /** @type {any} */ (p), dd = /** @type {any} */ (d);
    /** @type {any} */ var c = {};
    ['Date', 'Training', 'Gym_ID', 'Time_Budget_Min', 'Session_Type_Override', 'Note'].forEach(function (k) {
      c[k] = pp[k] !== undefined ? pp[k] : (dd ? dd[k] : undefined);
    });
    return c;
  }

  /**
   * The consolidated transfer payload: one full day object per pending date (stored values merged with the pending
   * overrides, defaults for unstored days), sorted by date, past dates dropped (server-side history is read-only and a
   * single bad date would reject the whole batch). Pure.
   * @param {string} todayIso @param {any[]} stored @param {Pend} pend @returns {any[]}
   */
  function pendDays(todayIso, stored, pend) {
    /** @type {Record<string, any>} */ var by = {};
    (stored || []).forEach(function (d) { if (d && d.Date) by[String(d.Date).slice(0, 10)] = d; });
    /** @type {any[]} */ var out = [];
    Object.keys(pend || {}).sort().forEach(function (iso) {
      if (todayIso && iso < todayIso) return; // read-only history
      var b = by[iso] || { Date: iso, Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' };
      var p = pend[iso] || {};
      out.push({
        Date: iso,
        Training: p.Training !== undefined ? String(p.Training) : String(b.Training || 'auto'),
        Gym_ID: p.Gym_ID !== undefined ? String(p.Gym_ID) : String(b.Gym_ID == null ? '' : b.Gym_ID),
        Time_Budget_Min: p.Time_Budget_Min !== undefined ? p.Time_Budget_Min : (b.Time_Budget_Min == null ? '' : b.Time_Budget_Min),
        Session_Type_Override: p.Session_Type_Override !== undefined ? String(p.Session_Type_Override) : String(b.Session_Type_Override == null ? '' : b.Session_Type_Override),
        Note: p.Note !== undefined ? String(p.Note) : String(b.Note == null ? '' : b.Note)
      });
    });
    return out;
  }

  /** @returns {Record<string, any>} stored rows by ISO date */
  function byDateMap() {
    /** @type {Record<string, any>} */ var m = {};
    (st.days || []).forEach(function (d) { if (d && d.Date) m[String(d.Date).slice(0, 10)] = d; });
    return m;
  }

  /**
   * Stage a patch for one day into st.pend. Fields equal to the stored/generated value are dropped (toggling back to the
   * original value removes the pending entry again — no phantom "Änderung offen" after A/B/A clicking). Mutates module
   * state only; the caller re-renders.
   * @param {string} iso @param {{Training?:string, Gym_ID?:string, Time_Budget_Min?:any, Session_Type_Override?:string, Note?:string}} patch
   */
  function stage(iso, patch) {
    iso = String(iso).slice(0, 10);
    var by = byDateMap();
    var b = by[iso] || { Date: iso, Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' };
    /** @type {any} */ var e = st.pend[iso] ? JSON.parse(JSON.stringify(st.pend[iso])) : {};
    ['Training', 'Gym_ID', 'Time_Budget_Min', 'Session_Type_Override', 'Note'].forEach(function (k) {
      if (!(k in patch)) return;
      var pa = /** @type {any} */ (patch);
      var orig = b[k] == null ? (k === 'Training' ? 'auto' : '') : b[k];
      if (String(pa[k]) === String(orig)) delete e[k]; else e[k] = pa[k];
    });
    if (Object.keys(e).length) st.pend[iso] = e; else delete st.pend[iso];
  }

  /** Effective outlook row for a date if known in memory (stored or staged). @param {string} iso @returns {any|null} */
  function todayRow(iso) {
    var k = String(iso || '').slice(0, 10);
    if (!k) return null;
    var b = byDateMap()[k];
    var p = st.pend && st.pend[k];
    if (!b && !p) return null;
    return effDay(b || { Date: k, Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' }, p);
  }

  /** Populate gym list from TcPicker cache or api_formCatalog so per-day quick-select dropdowns work immediately. @param {any} ctx @param {(() => void)=} rerender */
  function ensureGyms(ctx, rerender) {
    if (st.gyms && st.gyms.length) return;
    var P = /** @type {any} */ (globalThis).TcPicker;
    var cached = P && typeof P.get === 'function' ? P.get() : null;
    if (cached && Array.isArray(cached.gyms) && cached.gyms.length) { st.gyms = cached.gyms; return; }
    if (st.gymsLoading || !ctx || typeof ctx.call !== 'function') return;
    st.gymsLoading = true;
    Promise.resolve(ctx.call('api_formCatalog')).then(function (/** @type {any} */ env) {
      st.gymsLoading = false;
      if (env && env.data && Array.isArray(env.data.gyms)) { st.gyms = env.data.gyms; if (rerender) rerender(); }
    }).catch(function () { st.gymsLoading = false; });
  }

  /**
   * Copy the previous Fr-Do week (d - 7 days) onto target week `weekStart`, staging all changes in `st.pend`.
   * Uses already-loaded grid rows (including staged edits) whenever available (0 extra reads for later weeks) and
   * lazily fetches missing past dates once via `api_getOutlook` (cached in `st.histByDate`).
   * @param {any} ctx @param {string} weekStart @param {() => void} rerender
   */
  function copyPrevWeek(ctx, weekStart, rerender) {
    var ws = String(weekStart || '').slice(0, 10);
    if (!ws || !st.today) return;
    if (!st.copyBusy) st.copyBusy = {};
    if (st.copyBusy[ws]) return;
    var grid = expandRange(st.today, st.days).map(function (d) { return effDay(d, st.pend[String(d.Date).slice(0, 10)]); });
    var targetWeek = groupByWeek(grid).filter(function (w) { return w.weekStart === ws; })[0];
    if (!targetWeek || !targetWeek.rows.length) return;
    /** @type {Record<string, any>} */ var srcMap = {};
    var hist = st.histByDate || {};
    Object.keys(hist).forEach(function (k) { srcMap[k] = hist[k]; });
    grid.forEach(function (d) { srcMap[String(d.Date).slice(0, 10)] = d; });
    /** @type {string[]} */ var missingPast = [];
    targetWeek.rows.forEach(function (r) {
      var iso = String(r.Date).slice(0, 10);
      if (st.today && iso < st.today) return;
      var prevIso = addDays(iso, -7);
      if (!Object.prototype.hasOwnProperty.call(srcMap, prevIso)) missingPast.push(prevIso);
    });
    var applyFrom = function (/** @type {Record<string, any>} */ map) {
      var res = copyPrevWeekPlan(targetWeek.rows, map, st.today);
      if (!res.hasSource) {
        st.err = '';
        st.msg = 'Für die Vorwoche sind keine Einträge vorhanden.';
        rerender();
        return;
      }
      var changed = 0;
      Object.keys(res.patches).sort().forEach(function (iso) {
        var cur = effDay(byDateMap()[iso] || { Date: iso, Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: '' }, st.pend[iso]);
        var pa = res.patches[iso];
        if (String(cur.Training || 'auto') !== String(pa.Training) || String(cur.Gym_ID || '') !== String(pa.Gym_ID) || String(cur.Time_Budget_Min == null ? '' : cur.Time_Budget_Min) !== String(pa.Time_Budget_Min) || String(cur.Session_Type_Override || '') !== String(pa.Session_Type_Override)) {
          stage(iso, pa);
          changed++;
        }
      });
      st.err = '';
      st.msg = changed > 0
        ? 'Vorwoche für ' + changed + ' Tag' + (changed === 1 ? '' : 'e') + ' übernommen — mit „Übertragen“ speichern.'
        : 'Vorwoche entspricht bereits dieser Woche.';
      rerender();
    };
    if (!missingPast.length) { applyFrom(srcMap); return; }
    if (!ctx || typeof ctx.call !== 'function') { st.err = 'Vorwoche konnte nicht geladen werden.'; rerender(); return; }
    missingPast.sort();
    var from = missingPast[0], to = missingPast[missingPast.length - 1];
    st.copyBusy[ws] = true;
    rerender();
    Promise.resolve(ctx.call('api_getOutlook', from, to)).then(function (/** @type {any} */ env) {
      if (st.copyBusy) delete st.copyBusy[ws];
      if (!env || env.err || !env.data) {
        st.err = (env && env.err && env.err.msg) || 'Vorwoche konnte nicht geladen werden.';
        st.msg = '';
        rerender();
        return;
      }
      if (!st.histByDate) st.histByDate = {};
      var storedPrev = env.data.days || [];
      /** @type {Record<string, any>} */ var fetchedByDate = {};
      storedPrev.forEach(function (/** @type {any} */ d) { if (d && d.Date) fetchedByDate[String(d.Date).slice(0, 10)] = d; });
      missingPast.forEach(function (iso) {
        var row = fetchedByDate[iso] || { Date: iso, Training: 'auto', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '' };
        st.histByDate[iso] = row;
        srcMap[iso] = row;
      });
      applyFrom(srcMap);
    }).catch(function () {
      if (st.copyBusy) delete st.copyBusy[ws];
      st.err = 'Vorwoche konnte nicht geladen werden.';
      st.msg = '';
      rerender();
    });
  }

  var DOW_NAMES = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  /** D218: German hint per flagged weekday + the next such day (after today). @param {any[]|undefined} patterns server weekdayPatterns @param {string} todayIso @returns {{text:string, name:string, nextIso:string}[]} */
  function patternHints(patterns, todayIso) {
    if (!todayIso || !st.enabled) return [];
    /** @type {{text:string, name:string, nextIso:string}[]} */ var out = [];
    (patterns || []).forEach(function (p) {
      var dow = Number(p && p.dow);
      if (!(dow >= 0 && dow <= 6) || dow !== Math.floor(dow)) return;
      var nextIso = new Date(Date.parse(todayIso + 'T00:00:00Z') + (((dow - new Date(Date.parse(todayIso + 'T00:00:00Z')).getUTCDay() + 6) % 7) + 1) * MS_PER_DAY).toISOString().slice(0, 10);
      var cur = effDay(byDateMap()[nextIso] || { Date: nextIso, Training: 'auto' }, st.pend[nextIso]);
      if (String(cur.Training) === 'no') return; // already "no" (stored or staged): no hint, a second click would undo the first
      out.push({ name: DOW_NAMES[dow], nextIso: nextIso, text: DOW_NAMES[dow] + ' wurde oft nicht trainiert (' + p.missed + ' von ' + p.planned + ' geplanten Einheiten in 6 Wochen). Einheit verschieben?' });
    });
    return out;
  }

  /** @param {any} ctx screens ctx (call, isoToday, openWeekPlan?, ...) @param {HTMLElement} root @param {() => void} rerender screens re-render */
  function renderInto(ctx, root, rerender) {
    if (!st.today) { st.today = ctx.isoToday(); load(ctx, false, rerender); }
    ensureGyms(ctx, rerender);
    var kids = [];
    var toolbarBtns = [
      h('button', { type: 'button', style: BTN, 'aria-label': 'Wochenplan anzeigen', onclick: function () { if (ctx && typeof ctx.openWeekPlan === 'function') ctx.openWeekPlan(); } }, 'Wochenplan'),
      h('button', { type: 'button', style: BTN, 'data-busy': '1', title: 'Berechnet den Plan für den Rest der Woche neu (z. B. nach geänderten Parametern oder einem verpassten Wochen-Trigger). Der Vorschlag erscheint in der Woche.', onclick: function () { startReplan(ctx, rerender); } }, 'Wochenplan neu berechnen'),
      h('button', { type: 'button', style: st.bulk ? BTN_ON : BTN, onclick: function () { st.bulk = !st.bulk; if (!st.bulk) st.sel = {}; rerender(); } }, st.bulk ? 'Mehrfachauswahl an' : 'Mehrfachauswahl'),
      h('button', { type: 'button', style: BTN, onclick: function () { load(ctx, false, rerender); } }, 'Aktualisieren')
    ];
    kids.push(h('div', { style: 'display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;' }, [
      h('strong', null, 'Ausblick (3 Wochen)'),
      h('span', { style: 'display:flex;flex-wrap:wrap;gap:2px;align-items:center;' }, toolbarBtns)
    ]));
    if (st.err) kids.push(h('div', { style: 'color:var(--bad);margin:6px 0;' }, st.err));
    if (st.msg) kids.push(h('div', { style: 'color:var(--ok);margin:6px 0;' }, st.msg));
    if (!st.enabled) kids.push(h('div', { style: 'color:var(--bad);margin:6px 0;' }, 'Ausblick ist in den Einstellungen deaktiviert.'));
    patternHints(st.patterns, st.today).forEach(function (p) {
      kids.push(h('div', { style: 'margin:6px 0;padding:var(--tc-btn-pad);border:1px solid var(--bd);border-radius:var(--tc-radius);display:flex;gap:var(--tc-gap);align-items:center;flex-wrap:wrap;' }, [h('span', null, p.text), h('button', { type: 'button', style: BTN, onclick: function () { stage(p.nextIso, { Training: 'no' }); rerender(); } }, 'Nächsten ' + p.name + ' auf Nein setzen')]));
    });
    if (st.bulk) kids.push(bulkBarEl(rerender));
    if (st.loading && !st.days.length) kids.push(h('div', null, 'Laden …'));
    var grid = expandRange(st.today, st.days).map(function (d) { return effDay(d, st.pend[String(d.Date).slice(0, 10)]); });
    groupByWeek(grid).forEach(function (w) {
      var ws = w.weekStart;
      var checked = !!(st.deloadWeeks && st.deloadWeeks[ws]);
      var busy = !!(st.deloadBusy && st.deloadBusy[ws]);
      var copyBusy = !!(st.copyBusy && st.copyBusy[ws]);
      var plannedCount = w.rows.filter(function (r) { return String(r.Training || 'auto').toLowerCase() === 'yes'; }).length;
      kids.push(h('div', { style: 'margin:10px 0 4px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;' }, [
        h('span', { style: 'font-weight:700;color:var(--mu);' }, 'Woche ab ' + fmtDay(ws) + (plannedCount > 0 ? ' · ' + plannedCount + '× Training' : '')),
        h('span', { style: 'display:inline-flex;align-items:center;gap:8px;flex-wrap:wrap;' }, [
          h('button', {
            type: 'button', style: BTN_SM, disabled: (!st.enabled || copyBusy) ? true : null,
            'aria-label': 'Vorwoche übernehmen für Woche ab ' + fmtDay(ws),
            title: 'Übernimmt Training, Gym und Zeitbudget der Vorwoche (Wochentag für Wochentag)',
            onclick: function () { copyPrevWeek(ctx, ws, rerender); }
          }, copyBusy ? 'Übernehme …' : 'Vorwoche übernehmen'),
          h('label', { style: 'display:inline-flex;align-items:center;gap:6px;cursor:pointer;font-size:var(--tc-font-sm);color:var(--ink);' }, [
            h('input', { type: 'checkbox', style: 'width:var(--tc-check);height:var(--tc-check);margin:0;', 'aria-label': 'Deload starten Woche ab ' + fmtDay(ws), checked: checked ? '' : null, disabled: busy ? true : null, onchange: function (/** @type {any} */ e) {
              if (e && e.target && e.target.checked) startDeload(ctx, rerender, ws);
              else { if (st.deloadWeeks) delete st.deloadWeeks[ws]; rerender(); }
            } }),
            'Deload starten'
          ])
        ])
      ]));
      w.rows.forEach(function (d) { kids.push(rowEl(ctx, d, rerender)); });
    });
    if (!st.loading && st.days.length === 0 && !st.err) kids.push(h('div', null, 'Noch keine Einträge — tippe auf einen Tag, um ihn zu setzen.'));
    kids.push(transferBarEl(ctx, rerender));
    kids.push(sheetEl(ctx, rerender));
    kids.forEach(function (k) { if (k) root.appendChild(k); });
  }

  /** Bulk action bar (only in bulk mode): quick select (Alle / Mo–Fr / Sa–So), Training Ja/Nein/Auto, and bulk Zeitbudget + Gym. @param {() => void} rerender */
  function bulkBarEl(rerender) {
    var selectable = expandRange(st.today, st.days).map(function (d) { return String(d.Date).slice(0, 10); }).filter(function (iso) { return !st.today || iso >= st.today; });
    var selCount = selectable.filter(function (iso) { return st.sel[iso]; }).length;
    var selectFilter = function (/** @type {(dow:number)=>boolean} */ pred) {
      st.sel = {};
      selectable.forEach(function (iso) {
        var dow = new Date(Date.parse(iso + 'T00:00:00Z')).getUTCDay();
        if (pred(dow)) st.sel[iso] = true;
      });
      rerender();
    };
    var applyBtns = ['yes', 'no', 'auto'].map(function (v) {
      return h('button', { type: 'button', disabled: selCount ? null : true, 'aria-label': 'Training für die Auswahl: ' + (v === 'yes' ? 'Ja' : v === 'no' ? 'Nein' : 'Auto'), style: BTN, onclick: function () {
        selectable.forEach(function (iso) { if (st.sel[iso]) stage(iso, { Training: v }); });
        st.sel = {}; rerender();
      } }, v === 'yes' ? 'Ja' : v === 'no' ? 'Nein' : 'Auto');
    });
    var bulkTimeSel = h('select', {
      disabled: selCount ? null : true, 'aria-label': 'Zeitbudget für die Auswahl',
      style: SEL,
      onchange: function (/** @type {any} */ e) {
        var v = String(e && e.target ? e.target.value : '');
        if (!v) return;
        var val = v === '__clear__' ? '' : Number(v);
        selectable.forEach(function (iso) { if (st.sel[iso]) stage(iso, { Time_Budget_Min: val }); });
        if (e && e.target) e.target.value = '';
        rerender();
      }
    }, [h('option', { value: '' }, 'Zeit setzen …')].concat([30, 45, 60, 75, 90].map(function (m) {
      return h('option', { value: String(m) }, m + ' Min');
    })).concat([h('option', { value: '__clear__' }, 'Zeit leeren')]));
    var gymList = (st.gyms || []).map(function (g) { return { id: String(g.gymId), label: String(g.name || String(g.gymId).replace(/^GYM_/, '')) }; });
    var bulkGymSel = h('select', {
      disabled: selCount ? null : true, 'aria-label': 'Gym für die Auswahl',
      style: SEL,
      onchange: function (/** @type {any} */ e) {
        var v = String(e && e.target ? e.target.value : '');
        if (!v) return;
        var val = v === '__clear__' ? '' : v;
        selectable.forEach(function (iso) { if (st.sel[iso]) stage(iso, { Gym_ID: val }); });
        if (e && e.target) e.target.value = '';
        rerender();
      }
    }, [h('option', { value: '' }, 'Gym setzen …')].concat(gymList.map(function (g) {
      return h('option', { value: g.id }, g.label);
    })).concat([h('option', { value: '__clear__' }, 'Gym leeren')]));
    return h('div', { style: 'display:flex;gap:var(--tc-gap);align-items:center;flex-wrap:wrap;margin:var(--tc-gap) 0;padding:var(--tc-card-pad);border:1px dashed var(--ln);border-radius:var(--tc-radius);' }, [
      h('label', { style: 'display:inline-flex;align-items:center;gap:6px;' }, [h('input', { type: 'checkbox', style: 'width:var(--tc-check);height:var(--tc-check);', checked: selCount === selectable.length && selectable.length > 0 ? '' : null, onchange: function (/** @type {any} */ e) {
        st.sel = {};
        if (e.target.checked) selectable.forEach(function (iso) { st.sel[iso] = true; });
        rerender();
      } }), ' Alle']),
      h('button', { type: 'button', style: BTN_SM, 'aria-label': 'Werktage Mo–Fr auswählen', onclick: function () { selectFilter(function (d) { return d >= 1 && d <= 5; }); } }, 'Mo–Fr'),
      h('button', { type: 'button', style: BTN_SM, 'aria-label': 'Wochenende Sa–So auswählen', onclick: function () { selectFilter(function (d) { return d === 0 || d === 6; }); } }, 'Sa–So'),
      h('span', { style: 'color:var(--mu);' }, selCount + ' gewählt — Training setzen:'),
      applyBtns[0], applyBtns[1], applyBtns[2],
      bulkTimeSel, bulkGymSel
    ]);
  }

  /** Sticky transfer bar whenever changes are pending: one button, one consolidated queue op for ALL open edits. @param {any} ctx @param {() => void} rerender */
  function transferBarEl(ctx, rerender) {
    var n = Object.keys(st.pend).length;
    if (!n) return null;
    return h('div', { style: 'position:fixed;left:var(--tc-page-pad);right:var(--tc-page-pad);bottom:calc(env(safe-area-inset-bottom, 0px) + 6px);z-index:50;display:flex;flex-wrap:wrap;gap:var(--tc-gap);align-items:center;padding:var(--tc-card-pad);border:1px solid var(--amber);border-radius:var(--tc-radius);background:var(--card);' }, [
      h('span', { style: 'flex:1;font-weight:700;' }, n + ' Änderung' + (n === 1 ? '' : 'en') + ' offen'),
      h('button', { type: 'button', style: BTN_ON, onclick: function () { transfer(ctx, rerender); } }, 'Übertragen'),
      h('button', { type: 'button', style: BTN, onclick: function () { st.pend = {}; st.sel = {}; rerender(); } }, 'Verwerfen')
    ]);
  }

  /** @param {any} ctx @param {any} d effective day (stored/generated overlaid with the pending edit) @param {() => void} rerender */
  function rowEl(ctx, d, rerender) {
    var date = String(d.Date).slice(0, 10);
    var past = !!(st.today && date < st.today);
    var changed = !!st.pend[date];
    var gym = String(d.Gym_ID || '');
    var gymValid = /^GYM_[A-Za-z0-9_.:-]+$/.test(gym) && (!st.gyms || st.gyms.some(function (g) { return String(g.gymId) === gym; }));
    var curMin = d.Time_Budget_Min === '' || d.Time_Budget_Min == null ? '' : Number(d.Time_Budget_Min);
    var curTrain = String(d.Training || 'auto').toLowerCase();
    if (curTrain !== 'yes' && curTrain !== 'no' && curTrain !== 'auto') curTrain = 'auto';
    var usesDefault = curTrain === 'yes' && (!gymValid || !(Number(d.Time_Budget_Min) >= MIN_MINUTES && Number(d.Time_Budget_Min) <= MAX_MINUTES));

    var metaParts = [String(d.Note || '') ? 'Notiz' : '', changed ? 'geändert' : ''].filter(Boolean);
    var dayTile = h('button', {
      type: 'button', disabled: past ? true : null, 'aria-label': 'Tag ' + fmtDay(date) + ' bearbeiten',
      style: 'flex:0 0 auto;min-width:82px;display:inline-flex;flex-direction:column;align-items:flex-start;justify-content:center;text-align:left;min-height:var(--tc-btn-sm);padding:var(--tc-btn-pad);margin:1pt;border:1px solid ' + (changed ? 'var(--amber)' : 'var(--ln)') + ';border-radius:var(--tc-radius);background:' + (past ? 'var(--bg)' : 'var(--card)') + ';color:var(--ink);font-size:var(--tc-font-sm);line-height:1.15;',
      onclick: function () { if (past) return; openSheet(ctx, d, rerender); }
    }, [
      h('span', { style: 'font-weight:700;white-space:nowrap;' }, fmtDay(date)),
      metaParts.length ? h('span', { style: 'color:var(--amber);font-size:var(--tc-font-xs);font-weight:600;' }, metaParts.join(' · ')) : null
    ]);

    var timeVals = [30, 45, 60, 75, 90];
    if (typeof curMin === 'number' && isFinite(curMin) && curMin > 0 && timeVals.indexOf(curMin) < 0) timeVals = timeVals.concat([curMin]).sort(function (a, b) { return a - b; });
    var timeSel = h('select', {
      disabled: past ? true : null, 'aria-label': 'Zeitbudget ' + fmtDay(date),
      style: SEL + 'flex:0 1 auto;min-width:74px;',
      onchange: function (/** @type {any} */ e) {
        if (past) return;
        var v = String(e && e.target ? e.target.value : '');
        stage(date, { Time_Budget_Min: v === '' ? '' : Number(v) });
        rerender();
      }
    }, [h('option', { value: '', selected: curMin === '' ? '' : null }, 'Standard')].concat(timeVals.map(function (m) {
      return h('option', { value: String(m), selected: curMin === m ? '' : null }, m + ' Min');
    })));

    var gymList = (st.gyms || []).map(function (g) { return { id: String(g.gymId), label: String(g.name || String(g.gymId).replace(/^GYM_/, '')) }; });
    if (gym && !gymList.some(function (g) { return g.id === gym; })) gymList.push({ id: gym, label: gym.replace(/^GYM_/, '') });
    var gymSel = h('select', {
      disabled: past ? true : null, 'aria-label': 'Gym ' + fmtDay(date),
      style: SEL + 'flex:1 1 92px;',
      onchange: function (/** @type {any} */ e) {
        if (past) return;
        stage(date, { Gym_ID: String(e && e.target ? e.target.value : '') });
        rerender();
      }
    }, [h('option', { value: '', selected: gym === '' ? '' : null }, 'Standard')].concat(gymList.map(function (g) {
      return h('option', { value: g.id, selected: gym === g.id ? '' : null }, g.label);
    })));

    var trainSel = h('select', {
      disabled: past ? true : null, 'aria-label': 'Training ' + fmtDay(date),
      style: SEL + 'flex:0 1 auto;min-width:68px;' + (curTrain === 'yes' ? 'border-color:var(--ok);font-weight:700;' : curTrain === 'no' ? 'border-color:var(--bad);' : ''),
      onchange: function (/** @type {any} */ e) {
        if (past) return;
        stage(date, { Training: String(e && e.target ? e.target.value : 'auto') });
        rerender();
      }
    }, [['yes', 'Ja'], ['no', 'Nein'], ['auto', 'Auto']].map(function (p) {
      return h('option', { value: p[0], selected: curTrain === p[0] ? '' : null }, p[1]);
    }));

    return h('div', { style: 'margin:3px 0;' }, [
      h('div', { style: 'display:flex;flex-wrap:wrap;gap:4px;align-items:center;' }, [
        st.bulk ? h('input', { type: 'checkbox', style: 'width:var(--tc-check);height:var(--tc-check);margin:0;', checked: st.sel[date] ? '' : null, 'aria-label': 'Tag ' + fmtDay(date) + ' auswählen', onchange: function (/** @type {any} */ e) { if (e.target.checked) st.sel[date] = true; else delete st.sel[date]; rerender(); } }) : null,
        dayTile,
        timeSel,
        gymSel,
        trainSel
      ]),
      usesDefault ? h('div', { style: 'color:var(--mu);font-size:var(--tc-font-xs);margin-top:2px;' }, 'Standard wird verwendet (letztes Gym / Zeitbudget)') : null
    ]);
  }

  /** @param {any} ctx @param {any} d @param {() => void} rerender */
  function openSheet(ctx, d, rerender) {
    st.sheet = {
      Date: String(d.Date).slice(0, 10), Training: String(d.Training || 'auto'), Gym_ID: String(d.Gym_ID || ''),
      Time_Budget_Min: d.Time_Budget_Min === '' || d.Time_Budget_Min == null ? '' : Number(d.Time_Budget_Min),
      Session_Type_Override: String(d.Session_Type_Override || ''), Note: String(d.Note || ''),
      range: false, from: String(d.Date).slice(0, 10), to: String(d.Date).slice(0, 10)
    };
    ensureGyms(ctx, rerender);
    rerender();
  }

  /** @param {any} ctx @param {() => void} rerender */
  function sheetEl(ctx, rerender) {
    /** @type {Sheet} */ var s = /** @type {any} */ (st.sheet);
    if (!s) return h('div', null, null);
    var mins = typeof s.Time_Budget_Min === 'number' ? s.Time_Budget_Min : '';
    var kids = [];
    kids.push(h('div', { style: 'position:fixed;left:0;right:0;bottom:0;background:var(--card);border-top:2px solid var(--ln);padding:var(--tc-card-pad);z-index:60;max-height:70vh;overflow:auto;' }, [
      h('strong', null, (s.range ? 'Mehrere Tage: ' : 'Tag: ') + fmtDay(s.Date)),
      h('div', { style: 'margin:var(--tc-gap) 0;' }, [
        h('label', { style: 'display:inline-flex;align-items:center;gap:6px;' }, [h('input', { type: 'checkbox', style: 'width:var(--tc-check);height:var(--tc-check);', checked: s.range ? '' : null, onchange: function (/** @type {any} */ e) { s.range = !!e.target.checked; rerender(); } }), ' Mehrere Tage'])
      ]),
      s.range ? h('div', { style: 'margin:6px 0;' }, [
        'Von ', h('input', { type: 'date', value: s.from, style: 'min-height:var(--tc-ctl-h);', onchange: function (/** @type {any} */ e) { s.from = e.target.value; } }),
        ' bis ', h('input', { type: 'date', value: s.to, style: 'min-height:var(--tc-ctl-h);', onchange: function (/** @type {any} */ e) { s.to = e.target.value; } })
      ]) : null,
      h('div', { style: 'margin:var(--tc-gap) 0;' }, /** @type {any[]} */ (['Training: ']).concat(['auto', 'yes', 'no'].map(function (v) {
        return h('button', { type: 'button', role: 'radio', 'aria-checked': String(s.Training === v), style: s.Training === v ? BTN_ON : BTN, onclick: function () { s.Training = v; rerender(); } }, v === 'yes' ? 'Ja' : v === 'no' ? 'Nein' : 'Auto');
      }))),
      h('div', { style: 'margin:var(--tc-gap) 0;' }, [
        'Gym: ',
        h('select', { style: 'min-height:var(--tc-ctl-h);', onchange: function (/** @type {any} */ e) { s.Gym_ID = e.target.value; } }, (st.gyms || []).map(function (g) {
          return h('option', { value: String(g.gymId), selected: s.Gym_ID === String(g.gymId) ? '' : null }, String(g.name || String(g.gymId)));
        }).concat([h('option', { value: '', selected: s.Gym_ID === '' ? '' : null }, 'Gym wählen …')]))
      ]),
      h('div', { style: 'margin:var(--tc-gap) 0;' }, [
        'Minuten (' + MIN_MINUTES + '–' + MAX_MINUTES + '): ',
        h('button', { type: 'button', style: BTN, 'aria-label': 'Minuten weniger', onclick: function () { s.Time_Budget_Min = Math.max(MIN_MINUTES, (typeof s.Time_Budget_Min === 'number' ? s.Time_Budget_Min : MAX_MINUTES) - STEP); rerender(); } }, '−' + STEP),
        h('span', { style: 'padding:0 8px;font-weight:700;' }, mins === '' ? '—' : String(mins)),
        h('button', { type: 'button', style: BTN, 'aria-label': 'Minuten mehr', onclick: function () { s.Time_Budget_Min = Math.min(MAX_MINUTES, (typeof s.Time_Budget_Min === 'number' ? s.Time_Budget_Min : 0) + STEP); rerender(); } }, '+' + STEP),
        h('button', { type: 'button', style: BTN, onclick: function () { s.Time_Budget_Min = ''; rerender(); } }, 'frei')
      ]),
      h('div', { style: 'margin:var(--tc-gap) 0;' }, [
        h('input', { type: 'text', value: s.Note, placeholder: 'Notiz', style: 'width:100%;min-height:var(--tc-ctl-h);', oninput: function (/** @type {any} */ e) { s.Note = e.target.value; } })
      ]),
      h('div', { class: 'btnrow', style: 'margin-top:10px;' }, [
        h('button', { type: 'button', style: BTN_ON, onclick: function () { save(ctx, rerender); } }, 'Übernehmen'),
        h('button', { type: 'button', style: BTN, onclick: function () { st.sheet = null; rerender(); } }, 'Abbrechen')
      ])
    ]));
    return kids[0];
  }

  /**
   * Sheet "Übernehmen" (D152 staging): stage the sheet edit (single day or expanded "Mehrere Tage" range) into st.pend —
   * NOT sent yet. All open edits (inline segmented, bulk, sheet) leave the client together via transfer() as ONE queue op.
   * D143: a "kein Training" edit keeps the "Plan anpassen" offer ready for the transfer.
   * @param {any} ctx @param {() => void} rerender
   */
  function save(ctx, rerender) {
    /** @type {Sheet} */ var s = /** @type {any} */ (st.sheet);
    if (!s) return;
    var payload = buildSavePayload(s, { range: !!s.range, from: s.from, to: s.to });
    if (!payload.ok) { st.msg = payload.msg; rerender(); return; }
    payload.days.forEach(function (d) { stage(d.Date, d); });
    st.sheet = null;
    st.err = '';
    var n = Object.keys(st.pend).length;
    st.msg = n + ' Änderung' + (n === 1 ? '' : 'en') + ' offen — „Übertragen“ sendet alles auf einmal.';
    if (payload.days.some(function (d) { return String(d.Training).toLowerCase() === 'no'; })) { // D143
      st.offerReplan = true;
      st.replanOpId = 'replan_' + Date.now().toString(36);
    }
    rerender();
  }

  /**
   * Transfer ALL open edits (inline segmented, bulk selection, sheet drafts) as ONE offline queue op `outlook_save`
   * (opId-idempotent server-side, like body_week). This is the consolidated path — no per-row round trips.
   * D143: a transferred "kein Training" day offers "Plan anpassen" (decided locally from the payload, works offline too).
   * @param {any} ctx @param {() => void} rerender
   */
  function transfer(ctx, rerender) {
    if (st.saving) return null;
    var days = pendDays(st.today, st.days, st.pend);
    if (!days.length) { st.pend = {}; rerender(); return null; }
    if (!ctx.queue || typeof ctx.queue.enqueue !== 'function') { st.err = 'Warteschlange nicht verfügbar.'; rerender(); return null; }
    var op = ctx.queue.enqueue('outlook_save', { days: days });
    st.pend = {};
    st.sel = {};
    st.bulk = false;
    st.err = '';
    st.msg = 'Gespeichert (' + days.length + ' Tag' + (days.length === 1 ? '' : 'e') + ') — wird übertragen.';
    if (days.some(function (d) { return String(d.Training).toLowerCase() === 'no'; })) { // D143
      st.msg += ' „Plan anpassen“ möglich.';
      st.offerReplan = true;
      st.replanOpId = 'replan_' + Date.now().toString(36);
    } else st.offerReplan = false;
    load(ctx, true, rerender); // refresh baseRev/list; queued op syncs in the background
    rerender();
    return op;
  }

  /** @param {any} ctx @param {boolean=} keepMsg @param {(() => void)=} rerender paints the answer (the caller paints 'Laden …' synchronously) */
  function load(ctx, keepMsg, rerender) {
    st.loading = true; st.patterns = []; if (!keepMsg) { st.err = ''; st.msg = ''; st.histByDate = {}; }
    var from = st.today, to = new Date(Date.parse(st.today + 'T00:00:00Z') + (LIST_DAYS - 1) * MS_PER_DAY).toISOString().slice(0, 10);
    ctx.call('api_getOutlook', from, to).then(function (/** @type {any} */ env) {
      st.loading = false;
      if (!env || env.err) { st.err = (env && env.err && env.err.msg) || 'Laden fehlgeschlagen.'; if (rerender) rerender(); return; }
      st.days = env.data.days || [];
      st.baseRev = env.data.baseRev;
      st.today = env.data.today || st.today;
      st.enabled = env.data.enabled !== false;
      st.patterns = env.data.patterns || [];
      if (rerender) rerender(); // the caller painted 'Laden …' synchronously; only this re-render shows the answer (regression 30.11.2026: without it the tab stayed empty)
    }).catch(function () { st.loading = false; st.err = 'Keine Verbindung.'; if (rerender) rerender(); });
  }

  /** D143: enqueue the horizon re-plan job after a "kein Training" save. @param {any} ctx @param {() => void} rerender */
  function offerReplan(ctx, rerender) {
    if (!st.offerReplan || !st.replanOpId) return;
    ctx.call('api_enqueueJob', 'horizon_update', { date: st.today }, st.replanOpId).then(function (/** @type {any} */ env) {
      if (env && env.err) { st.err = (env.err && env.err.msg) || 'Plan-Anpassung konnte nicht angestoßen werden.'; st.msg = ''; rerender(); return; } // the offer stays, the user can retry
      st.err = '';
      if (env && env.data && env.data.created === false && env.data.status === 'failed') { st.replanOpId = 'replan_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e6).toString(36); st.err = 'Der frühere Auftrag ist fehlgeschlagen — bitte erneut versuchen.'; st.msg = ''; rerender(); return; } // the offer stays; a failed job is never retried under its old opId (the server would return the same failed job)
      st.msg = env && env.data && env.data.created === false ? 'Für diese Plan-Anpassung gibt es schon einen Auftrag — Vorschlag in der Woche prüfen.' : 'Plan-Anpassung angestoßen — der Vorschlag erscheint in der Woche.';
      st.offerReplan = false;
      rerender();
    }).catch(function () { st.err = 'Plan-Anpassung konnte nicht angestoßen werden.'; rerender(); });
  }

  /** Manual week re-plan (works mid-week, after changed parameters/outlook or a failed Friday trigger): a horizon_update job under a FRESH opId (the automatic trigger's weekplan_<week> key would make a rerun a no-op). The proposal appears in the inbox. @param {any} ctx @param {() => void} rerender */
  function startReplan(ctx, rerender) {
    if (st.replanning) return;
    st.replanning = true; st.err = ''; st.msg = 'Wochenplan wird angestoßen …'; rerender();
    ctx.call('api_enqueueJob', 'horizon_update', { date: st.today }, 'manual_replan_' + Date.now().toString(36) + '_' + Math.floor(Math.random() * 1e6).toString(36)).then(function (/** @type {any} */ env) {
      st.replanning = false;
      if (env && env.err) { st.err = (env.err && env.err.msg) || 'Wochenplan konnte nicht angestoßen werden.'; st.msg = ''; } else { st.err = ''; st.msg = 'Wochenplan neu berechnet — der Vorschlag erscheint in der Woche.'; }
      rerender();
    }).catch(function (/** @type {any} */ err) { st.replanning = false; st.msg = ''; st.err = (err && err.message) || 'Wochenplan konnte nicht angestoßen werden.'; rerender(); });
  }

  /** P8: manual deload trigger for a specific week (per-week checkbox) or today (legacy 2-arg call). @param {any} ctx @param {() => void} rerender @param {string=} weekStart */
  function startDeload(ctx, rerender, weekStart) {
    st.confirmDeload = false;
    var ws = weekStart ? String(weekStart).slice(0, 10) : '';
    var weekKey = ws || (st.today ? weekOf(st.today) : '');
    var targetDate = st.today;
    if (ws && st.today && ws > st.today) {
      targetDate = new Date(Date.parse(ws + 'T00:00:00Z') - MS_PER_DAY).toISOString().slice(0, 10);
    }
    var opId = 'deload_' + (ws || st.today);
    if (!st.deloadWeeks) st.deloadWeeks = {};
    if (!st.deloadBusy) st.deloadBusy = {};
    if (weekKey) { st.deloadWeeks[weekKey] = true; st.deloadBusy[weekKey] = true; }
    ctx.call('api_enqueueJob', 'horizon_update', { date: targetDate, deload: true }, opId).then(function (/** @type {any} */ env) {
      if (weekKey) delete st.deloadBusy[weekKey];
      if (env && env.err) {
        if (weekKey) delete st.deloadWeeks[weekKey];
        st.err = (env.err && env.err.msg) || 'Deload konnte nicht angestoßen werden.';
        st.msg = '';
      } else {
        st.err = '';
        var lbl = ws ? ' für Woche ab ' + fmtDay(ws) : '';
        st.msg = env && env.data && env.data.created === false
          ? 'Für diese Woche gibt es schon einen Deload-Auftrag — Vorschlag in der Woche prüfen.'
          : 'Deload' + lbl + ' angestoßen — der Vorschlag erscheint in der Woche.';
      }
      rerender();
    }).catch(function () {
      if (weekKey) { delete st.deloadBusy[weekKey]; delete st.deloadWeeks[weekKey]; }
      st.err = 'Deload konnte nicht angestoßen werden.';
      rerender();
    });
  }

  return {
    renderInto: renderInto, load: load, save: save, transfer: transfer, offerReplan: offerReplan, startDeload: startDeload, startReplan: startReplan, copyPrevWeek: copyPrevWeek, todayRow: todayRow,
    __test: { weekOf: weekOf, addDays: addDays, fmtDay: fmtDay, capOf: capOf, groupByWeek: groupByWeek, copyPrevWeekPlan: copyPrevWeekPlan, expandRange: expandRange, buildSavePayload: buildSavePayload, newOpId: newOpId, effDay: effDay, pendDays: pendDays, patternHints: patternHints, stage: stage, todayRow: todayRow, _st: st }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcOutlook;
