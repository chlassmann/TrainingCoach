// @ts-check
/**
 * TcOutlook (E-10, D139/D140/D143): per-day outlook editor (TAB-35 OutlookDays) — 21 days as a vertical list grouped by
 * training week (Fr-Do), tap a row -> bottom sheet (Training Ja/Nein/Auto, Gym, Minuten stepper with the weekday hard cap,
 * Notiz), "Mehrere Tage" range mode, save via the offline queue op `outlook_save` (D152; the direct FN api_saveOutlook with
 * baseRev/STALE_REV stays for user checks). A saved "kein Training" day always offers "Plan anpassen" (D143: api_enqueueJob
 * horizon_update). Drafts live in module state, so a re-render keeps them
 * (pitfall "Eingabe geht beim Neuzeichnen verloren"). No window.confirm/alert (no-alert eslint). Contract: global TcOutlook.
 */
/**
 * @typedef {{Date:string, Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string, Note:string, range:boolean, from:string, to:string}} Sheet
 * @typedef {{days:any[], baseRev:number, today:string, enabled:boolean, loading:boolean, err:string, msg:string, sheet:Sheet|null, gyms:any[]|null, saving:boolean, offerReplan:boolean, replanOpId:string}} St
 */
var TcOutlook = (function () {
  'use strict';
  var MS_PER_DAY = 86400000;
  var LIST_DAYS = 21;
  var MIN_MINUTES = 15;
  var STEP = 15;
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'Other'];
  var DOW_DE = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  var MONTH_DE = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];

  // ---- pure helpers (exported for tests) ----

  /** Friday on or before iso (Fr-Do week). ONE implementation: rules/volumeWeek.js (Rules.weekOf in the bundle, require fallback in Node tests). @param {string} iso @returns {string} */
  function weekOf(iso) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    return R.weekOf(iso);
  }

  /** @param {string} iso @returns {string} e.g. "Di 24. Nov" */
  function fmtDay(iso) {
    var ms = Date.parse(iso.slice(0, 10) + 'T00:00:00Z');
    var d = new Date(ms);
    return DOW_DE[d.getUTCDay()] + ' ' + d.getUTCDate() + '. ' + MONTH_DE[d.getUTCMonth()];
  }

  /** @param {string} iso @returns {number} weekday cap (Mo-Fr 60, Sa-So 75) */
  function capOf(iso) {
    var dow = new Date(Date.parse(iso.slice(0, 10) + 'T00:00:00Z')).getUTCDay();
    return (dow === 0 || dow === 6) ? 75 : 60;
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
   * Build the api_saveOutlook payload for one edited day (or a range when rangeMode). Pure.
   * @param {{Date:string, Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string, Note:string}} edit
   * @param {{range:boolean, from:string, to:string}} range @returns {{ok:true, days:any[]}|{ok:false, msg:string}}
   */
  /**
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
      else if (k === 'onclick') el.addEventListener('click', attrs[k]);
      else if (k === 'disabled') { if (attrs[k]) el.setAttribute('disabled', ''); }
      else el.setAttribute(k, String(attrs[k]));
    });
    (Array.isArray(kids) ? kids : kids == null ? [] : [kids]).forEach(function (k) {
      if (k == null) return;
      el.appendChild(typeof k === 'string' ? doc.createTextNode(k) : k);
    });
    return el;
  }

  var BTN = 'min-height:44px;padding:8px 12px;border:1px solid var(--ln);border-radius:8px;background:var(--card);color:var(--ink);font-size:15px;';
  var BTN_ON = 'min-height:44px;padding:8px 12px;border:1px solid var(--ink);border-radius:8px;background:var(--ink);color:var(--bg);font-size:15px;';

  // ---- module state (survives re-render: draft pitfall) ----
  /** @type {St} */ var st = { days: [], baseRev: 0, today: '', enabled: true, loading: false, err: '', msg: '', sheet: null, gyms: null, saving: false, offerReplan: false, replanOpId: '' };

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

  /** @param {any} ctx screens ctx (call, isoToday, ...) @param {HTMLElement} root @param {() => void} rerender screens re-render */
  function renderInto(ctx, root, rerender) {
    if (!st.today) { st.today = ctx.isoToday(); load(ctx, false, rerender); }
    var kids = [];
    kids.push(h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;' }, [
      h('strong', null, 'Ausblick (3 Wochen)'),
      h('button', { type: 'button', style: BTN, onclick: function () { load(ctx, false, rerender); } }, 'Aktualisieren')
    ]));
    if (st.err) kids.push(h('div', { style: 'color:var(--bad);margin:6px 0;' }, st.err));
    if (st.msg) kids.push(h('div', { style: 'color:var(--ok);margin:6px 0;' }, st.msg));
    if (!st.enabled) kids.push(h('div', { style: 'color:var(--bad);margin:6px 0;' }, 'Ausblick ist in den Einstellungen deaktiviert.'));
    if (st.loading && !st.days.length) kids.push(h('div', null, 'Laden …'));
    groupByWeek(expandRange(st.today, st.days)).forEach(function (w) {
      kids.push(h('div', { style: 'margin:10px 0 4px;font-weight:700;color:var(--mu);' }, 'Woche ab ' + fmtDay(w.weekStart)));
      w.rows.forEach(function (d) { kids.push(rowEl(ctx, d, rerender)); });
    });
    if (!st.loading && st.days.length === 0 && !st.err) kids.push(h('div', null, 'Noch keine Einträge — tippe auf einen Tag, um ihn zu setzen.'));
    kids.push(sheetEl(ctx, rerender));
    kids.forEach(function (k) { root.appendChild(k); });
  }

  /** @param {any} ctx @param {any} d @param {() => void} rerender */
  function rowEl(ctx, d, rerender) {
    var date = String(d.Date).slice(0, 10);
    var past = st.today && date < st.today;
    var training = String(d.Training || 'auto');
    var label = training === 'no' ? 'kein Training' : training === 'yes' ? 'Training' : 'auto';
    var gym = String(d.Gym_ID || '');
    var mins = d.Time_Budget_Min === '' || d.Time_Budget_Min == null ? '' : String(d.Time_Budget_Min) + ' Min';
    var type = String(d.Session_Type_Override || '');
    return h('button', {
      type: 'button', disabled: past ? true : null, 'aria-label': 'Tag ' + fmtDay(date) + ' bearbeiten',
      style: 'display:flex;gap:8px;align-items:center;width:100%;text-align:left;padding:10px;border:1px solid var(--ln);border-radius:8px;background:' + (past ? 'var(--bg)' : 'var(--card)') + ';margin:4px 0;',
      onclick: function () { if (past) return; openSheet(ctx, d, rerender); }
    }, [
      h('span', { style: 'min-width:86px;font-weight:600;' }, fmtDay(date)),
      h('span', { style: 'padding:2px 8px;border-radius:10px;background:var(--card2);color:var(--ink);' }, label),
      type ? h('span', { style: 'color:var(--mu);' }, type) : null,
      gym ? h('span', { style: 'color:var(--mu);' }, gym.replace(/^GYM_/, '')) : null,
      mins ? h('span', { style: 'color:var(--mu);' }, mins) : null,
      String(d.Note || '') ? h('span', { style: 'color:var(--amber);' }, 'Notiz') : null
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
    if (!st.gyms) ctx.call('api_formCatalog').then(function (/** @type {any} */ env) { if (env && env.data && Array.isArray(env.data.gyms)) { st.gyms = env.data.gyms; rerender(); } }).catch(function () { /* gym list optional */ });
    rerender();
  }

  /** @param {any} ctx @param {() => void} rerender */
  function sheetEl(ctx, rerender) {
    /** @type {Sheet} */ var s = /** @type {any} */ (st.sheet);
    if (!s) return h('div', null, null);
    var cap = capOf(s.Date);
    var mins = typeof s.Time_Budget_Min === 'number' ? s.Time_Budget_Min : '';
    var kids = [];
    kids.push(h('div', { style: 'position:fixed;left:0;right:0;bottom:0;background:var(--card);border-top:2px solid var(--ln);padding:12px;z-index:60;max-height:70vh;overflow:auto;' }, [
      h('strong', null, (s.range ? 'Mehrere Tage: ' : 'Tag: ') + fmtDay(s.Date)),
      h('div', { style: 'margin:8px 0;' }, [
        h('label', null, [h('input', { type: 'checkbox', checked: s.range ? '' : null, onchange: function (/** @type {any} */ e) { s.range = !!e.target.checked; rerender(); } }), ' Mehrere Tage'])
      ]),
      s.range ? h('div', { style: 'margin:6px 0;' }, [
        'Von ', h('input', { type: 'date', value: s.from, style: 'min-height:40px;', onchange: function (/** @type {any} */ e) { s.from = e.target.value; } }),
        ' bis ', h('input', { type: 'date', value: s.to, style: 'min-height:40px;', onchange: function (/** @type {any} */ e) { s.to = e.target.value; } })
      ]) : null,
      h('div', { style: 'margin:8px 0;' }, /** @type {any[]} */ (['Training: ']).concat(['auto', 'yes', 'no'].map(function (v) {
        return h('button', { type: 'button', role: 'radio', 'aria-checked': String(s.Training === v), style: s.Training === v ? BTN_ON : BTN, onclick: function () { s.Training = v; rerender(); } }, v === 'yes' ? 'Ja' : v === 'no' ? 'Nein' : 'Auto');
      }))),
      h('div', { style: 'margin:8px 0;' }, [
        'Gym: ',
        h('select', { style: 'min-height:40px;', onchange: function (/** @type {any} */ e) { s.Gym_ID = e.target.value; } }, (st.gyms || []).map(function (g) {
          return h('option', { value: String(g.gymId), selected: s.Gym_ID === String(g.gymId) ? '' : null }, String(g.name || String(g.gymId)));
        }).concat([h('option', { value: '', selected: s.Gym_ID === '' ? '' : null }, 'Standard')]))
      ]),
      h('div', { style: 'margin:8px 0;' }, [
        'Minuten (max ' + cap + '): ',
        h('button', { type: 'button', style: BTN, 'aria-label': 'Minuten weniger', onclick: function () { s.Time_Budget_Min = Math.max(MIN_MINUTES, (typeof s.Time_Budget_Min === 'number' ? s.Time_Budget_Min : cap) - STEP); rerender(); } }, '−' + STEP),
        h('span', { style: 'padding:0 8px;font-weight:700;' }, mins === '' ? '—' : String(mins)),
        h('button', { type: 'button', style: BTN, 'aria-label': 'Minuten mehr', onclick: function () { s.Time_Budget_Min = Math.min(cap, (typeof s.Time_Budget_Min === 'number' ? s.Time_Budget_Min : 0) + STEP); rerender(); } }, '+' + STEP),
        h('button', { type: 'button', style: BTN, onclick: function () { s.Time_Budget_Min = ''; rerender(); } }, 'frei')
      ]),
      h('div', { style: 'margin:8px 0;' }, ['Einheit: '].concat([''].concat(SESSION_TYPES)).map(function (v) {
        return h('button', { type: 'button', style: s.Session_Type_Override === v ? BTN_ON : BTN, onclick: function () { s.Session_Type_Override = v; rerender(); } }, v === '' ? 'auto' : v);
      })),
      h('div', { style: 'margin:8px 0;' }, [
        h('input', { type: 'text', value: s.Note, placeholder: 'Notiz', style: 'width:100%;min-height:40px;', oninput: function (/** @type {any} */ e) { s.Note = e.target.value; } })
      ]),
      h('div', { style: 'display:flex;gap:8px;margin-top:10px;' }, [
        h('button', { type: 'button', style: BTN_ON, disabled: st.saving ? '' : null, onclick: function () { save(ctx, rerender); } }, st.saving ? 'Speichern …' : 'Speichern'),
        h('button', { type: 'button', style: BTN, onclick: function () { st.sheet = null; rerender(); } }, 'Abbrechen')
      ])
    ]));
    return kids[0];
  }

  /**
   * Save via the offline queue (D152): one `outlook_save` op (opId-idempotent server-side, like body_week), no baseRev on this
   * path — the queue is last-write-wins per opId. The direct `api_saveOutlook` FN stays for user checks; the app always queues.
   * D143: a saved "kein Training" day always offers "Plan anpassen" (decided locally from the payload, works offline too).
   * @param {any} ctx @param {() => void} rerender
   */
  function save(ctx, rerender) {
    /** @type {Sheet} */ var s = /** @type {any} */ (st.sheet);
    if (!s || st.saving) return;
    var payload = buildSavePayload(s, { range: !!s.range, from: s.from, to: s.to });
    if (!payload.ok) { st.msg = payload.msg; rerender(); return; }
    if (!ctx.queue || typeof ctx.queue.enqueue !== 'function') { st.err = 'Warteschlange nicht verfügbar.'; rerender(); return; }
    var op = ctx.queue.enqueue('outlook_save', { days: payload.days });
    st.saving = false;
    st.sheet = null;
    st.err = '';
    st.msg = 'Gespeichert (' + payload.days.length + ' Tag' + (payload.days.length === 1 ? '' : 'e') + ') — wird übertragen.';
    if (payload.days.some(function (d) { return String(d.Training).toLowerCase() === 'no'; })) { // D143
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
    st.loading = true; if (!keepMsg) { st.err = ''; st.msg = ''; }
    var from = st.today, to = new Date(Date.parse(st.today + 'T00:00:00Z') + (LIST_DAYS - 1) * MS_PER_DAY).toISOString().slice(0, 10);
    ctx.call('api_getOutlook', from, to).then(function (/** @type {any} */ env) {
      st.loading = false;
      if (!env || env.err) { st.err = (env && env.err && env.err.msg) || 'Laden fehlgeschlagen.'; if (rerender) rerender(); return; }
      st.days = env.data.days || [];
      st.baseRev = env.data.baseRev;
      st.today = env.data.today || st.today;
      st.enabled = env.data.enabled !== false;
      if (rerender) rerender(); // the caller painted 'Laden …' synchronously; only this re-render shows the answer (regression 30.11.2026: without it the tab stayed empty)
    }).catch(function () { st.loading = false; st.err = 'Keine Verbindung.'; if (rerender) rerender(); });
  }

  /** D143: enqueue the horizon re-plan job after a "kein Training" save. @param {any} ctx @param {() => void} rerender */
  function offerReplan(ctx, rerender) {
    if (!st.offerReplan || !st.replanOpId) return;
    ctx.call('api_enqueueJob', 'horizon_update', { date: st.today }, st.replanOpId).then(function () {
      st.msg = 'Plan-Anpassung angestoßen — der Vorschlag erscheint in der Woche.';
      st.offerReplan = false;
      rerender();
    }).catch(function () { st.err = 'Plan-Anpassung konnte nicht angestoßen werden.'; rerender(); });
  }

  return {
    renderInto: renderInto, load: load, save: save, offerReplan: offerReplan,
    __test: { weekOf: weekOf, fmtDay: fmtDay, capOf: capOf, groupByWeek: groupByWeek, expandRange: expandRange, buildSavePayload: buildSavePayload, newOpId: newOpId, _st: st }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcOutlook;
