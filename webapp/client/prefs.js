// @ts-check
/**
 * TcPrefs (P7 pref_save form, 07-frontend SCR-07 "Regeln", "rule must persist"): list active rules, create ("Regel speichern"),
 * edit (sends baseRev) and deactivate (Active=FALSE, never delete) Preferences rows (TAB-03). Every write is ONE queue op
 * `pref_save` whose payload = the editable TAB-03 columns (Rule_ID only on update, Priority, Scope_Type, Scope_Value, Rule_Type,
 * Rule_Json, Text_DE, Active, Supersedes) plus `baseRev` (the rule's `rev`) when updating. Stated_On / Source / Rev are server-set.
 * Reads go through `api_listPreferences()` -> {ok, data:{rules:[TAB-03 columns + rev]}} (server side: p7-server-chain).
 * STALE_REV arrives asynchronously as a rejected queue entry: the form then shows a reload hint. Drafts live in module state
 * (pitfall "Eingabe geht beim Neuzeichnen verloren"). No window.confirm/alert. Contract: global TcPrefs; pure parts exported for Node tests.
 */
/**
 * @typedef {{Rule_ID:string, Priority:string, Scope_Type:string, Scope_Value:string, Rule_Type:string, Rule_Json:string, Text_DE:string, Active:boolean, Supersedes:string, rev:number|null}} Draft
 * @typedef {{rules:any[]|null, loading:boolean, err:string, msg:string, draft:Draft|null, showInactive:boolean, dismissed:Record<string,boolean>, pending:Record<string,boolean>, tried:boolean}} St
 */
var TcPrefs = (function () {
  'use strict';
  var PRIORITY = ['hard', 'soft'];
  var SCOPE_TYPE = ['global', 'exercise', 'superset', 'muscle', 'week_count', 'session_type'];
  var RULE_TYPE = ['exclude', 'require', 'pairing', 'order', 'cap', 'ui', 'note', 'rest_min_hours'];
  var PRIORITY_DE = { hard: 'Hart (Pflicht)', soft: 'Weich (Wunsch)' };
  var SCOPE_DE = { global: 'Überall', exercise: 'Übung', superset: 'Supersatz', muscle: 'Muskelgruppe', week_count: 'Wochenanzahl', session_type: 'Einheitstyp' };
  var RULE_DE = { exclude: 'Ausschließen', require: 'Verlangen', pairing: 'Paarung', order: 'Reihenfolge', cap: 'Obergrenze', ui: 'Anzeige', note: 'Notiz', rest_min_hours: 'Mindestpause (Std.)' };
  var NEEDS_VALUE = { exercise: true, muscle: true, session_type: true }; // TAB-03: Scope_Value empty for global/superset/week_count
  var ERR_DE = { STALE_REV: 'Eine Regel wurde inzwischen geändert (anderes Gerät oder Coach). Bitte neu laden und erneut speichern.' };

  /** @param {any} v @returns {boolean} server bool cell ('TRUE'/true) -> bool */
  function boolOf(v) { return v === true || String(v == null ? '' : v).trim().toUpperCase() === 'TRUE'; }

  /** @returns {Draft} empty draft for a new rule (soft, global, note) */
  function blankDraft() {
    return { Rule_ID: '', Priority: 'soft', Scope_Type: 'global', Scope_Value: '', Rule_Type: 'note', Rule_Json: '', Text_DE: '', Active: true, Supersedes: '', rev: null };
  }

  /** @param {any} r list row from api_listPreferences @returns {Draft} */
  function ruleToDraft(r) {
    var rj = r.Rule_Json;
    var rjText = rj == null || rj === '' ? '' : typeof rj === 'string' ? rj : JSON.stringify(rj);
    return {
      Rule_ID: String(r.Rule_ID || ''), Priority: String(r.Priority || 'soft'), Scope_Type: String(r.Scope_Type || 'global'), Scope_Value: String(r.Scope_Value || ''),
      Rule_Type: String(r.Rule_Type || 'note'), Rule_Json: rjText, Text_DE: String(r.Text_DE || ''), Active: boolOf(r.Active), Supersedes: String(r.Supersedes || ''),
      rev: typeof r.rev === 'number' ? r.rev : r.rev != null && r.rev !== '' && isFinite(Number(r.rev)) ? Number(r.rev) : null
    };
  }

  /** Validate a draft (client-side mirror of the TAB-03 rules; the server stays the authority). @param {Draft} d @returns {{ok:boolean, err:string}} */
  function validate(d) {
    if (!d || !String(d.Text_DE || '').trim()) return { ok: false, err: 'Bitte den Regeltext eingeben.' };
    if (PRIORITY.indexOf(d.Priority) < 0) return { ok: false, err: 'Priorität ungültig.' };
    if (SCOPE_TYPE.indexOf(d.Scope_Type) < 0) return { ok: false, err: 'Geltungsbereich ungültig.' };
    if (RULE_TYPE.indexOf(d.Rule_Type) < 0) return { ok: false, err: 'Regeltyp ungültig.' };
    if (NEEDS_VALUE[/** @type {'exercise'|'muscle'|'session_type'} */ (d.Scope_Type)] && !String(d.Scope_Value || '').trim()) return { ok: false, err: 'Bitte einen Wert für den Geltungsbereich angeben.' };
    var rj = String(d.Rule_Json || '').trim();
    if (rj) { try { var o = JSON.parse(rj); if (!o || typeof o !== 'object') return { ok: false, err: 'Maschinenform muss ein JSON-Objekt sein.' }; } catch { return { ok: false, err: 'Maschinenform ist kein gültiges JSON.' }; } }
    return { ok: true, err: '' };
  }

  /**
   * The pref_save payload: editable TAB-03 columns only. Rule_ID + baseRev only when updating (a draft with a Rule_ID).
   * Rule_Json is sent as the text the user typed ('' = none), Active as a boolean. @param {Draft} d @returns {Record<string, any>}
   */
  function buildPayload(d) {
    /** @type {Record<string, any>} */
    var p = { Priority: d.Priority, Scope_Type: d.Scope_Type, Scope_Value: String(d.Scope_Value || '').trim(), Rule_Type: d.Rule_Type, Rule_Json: String(d.Rule_Json || '').trim(), Text_DE: String(d.Text_DE || '').trim(), Active: !!d.Active };
    if (!d.Rule_ID) p.Supersedes = String(d.Supersedes || ''); // create only (server contract)
    else { p.Rule_ID = d.Rule_ID; p.baseRev = d.rev == null ? 0 : d.rev; } // missing rev -> 0 forces STALE_REV (reload) instead of a blind overwrite
    return p;
  }

  /** @param {any} r @returns {string} one-line German summary of a rule's scope */
  function scopeLine(r) {
    var s = /** @type {Record<string,string>} */ (SCOPE_DE)[r.Scope_Type] || String(r.Scope_Type || '');
    var t = /** @type {Record<string,string>} */ (RULE_DE)[r.Rule_Type] || String(r.Rule_Type || '');
    return (r.Priority === 'hard' ? 'Hart' : 'Weich') + ' · ' + s + (r.Scope_Value ? ': ' + r.Scope_Value : '') + ' · ' + t;
  }

  /** Rejected pref_save entries with STALE_REV that the user has not dismissed. @param {any} ctx @param {Record<string,boolean>} dismissed @returns {any[]} */
  function staleEntries(ctx, dismissed) {
    var list = ctx && ctx.queue && typeof ctx.queue.rejected === 'function' ? ctx.queue.rejected() : [];
    return list.filter(function (/** @type {any} */ e) { return e && e.op && e.op.type === 'pref_save' && e.err && e.err.code === 'STALE_REV' && !dismissed[e.op.opId]; });
  }

  // ---- DOM ----
  /** @param {string} tag @param {Record<string,any>|null} attrs @param {any=} kids */
  function h(tag, attrs, kids) {
    var doc = /** @type {any} */ (globalThis).document;
    var el = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === 'style') el.setAttribute('style', String(v));
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'disabled') el.disabled = true;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    (Array.isArray(kids) ? kids : kids == null ? [] : [kids]).forEach(function (/** @type {any} */ c) {
      if (c == null || c === false) return;
      el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c);
    });
    return el;
  }
  var BTN = 'min-height:var(--tc-btn-min);min-width:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);margin:1pt;border-radius:var(--tc-radius);border:1px solid var(--ln);background:var(--card);color:var(--ink);';
  var BTN_ON = 'min-height:var(--tc-btn-min);min-width:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);margin:1pt;border-radius:var(--tc-radius);border:2px solid var(--ink);background:var(--ink);color:var(--bg);font-weight:700;';
  var MUTED = 'color:var(--mu);font-size:var(--tc-font-sm);';
  var FLD = 'width:100%;min-height:var(--tc-ctl-h);box-sizing:border-box;font-size:var(--tc-font);padding:var(--tc-btn-pad);';

  /** @type {St} */
  var st = { rules: null, loading: false, err: '', msg: '', draft: null, showInactive: false, dismissed: {}, pending: {}, tried: false };

  /** @param {any} ctx @returns {number} ops still waiting in the offline queue */
  function queuedCount(ctx) { return ctx && ctx.queue && typeof ctx.queue.pending === 'function' ? Number(ctx.queue.pending()) || 0 : 0; }
  /** @param {any} ctx @returns {any[]} rejected pref_save entries (any reason) */
  function rejectedPrefSaves(ctx) { var r = ctx && ctx.queue && typeof ctx.queue.rejected === 'function' ? ctx.queue.rejected() : []; return (r || []).filter(function (/** @type {any} */ e) { return e && e.op && e.op.type === 'pref_save'; }); }
  /** @type {any} */
  var watchTimer = null;
  /** While markers are pending, re-check until the queue drained, then reload once (stuck "wird übertragen" after offline/retry or a failed reload). @param {any} ctx @param {(() => void)=} rerender */
  function watchPending(ctx, rerender) {
    if (watchTimer || typeof setTimeout !== 'function') return;
    watchTimer = setTimeout(function () {
      watchTimer = null;
      if (!Object.keys(st.pending).length) return;
      if (queuedCount(ctx) === 0) load(ctx, rerender, true).then(function () { if (Object.keys(st.pending).length) watchPending(ctx, rerender); });
      else watchPending(ctx, rerender);
    }, 4000);
    if (watchTimer && /** @type {any} */ (watchTimer).unref) /** @type {any} */ (watchTimer).unref();
  }

  /** Load the rule list. @param {any} ctx @param {(() => void)=} rerender @param {boolean=} quiet */
  function load(ctx, rerender, quiet) {
    st.loading = true; st.err = '';
    if (rerender && !quiet) rerender(); // quiet = background refresh after a save: keep the list on screen, no "Lade …" flash
    var p = ctx && typeof ctx.call === 'function' ? Promise.resolve(ctx.call('api_listPreferences')) : Promise.reject(new Error('no call'));
    return p.then(function (/** @type {any} */ env) {
      st.loading = false;
      if (env && env.ok && env.data && Array.isArray(env.data.rules)) {
        if (queuedCount(ctx) > 0 && Object.keys(st.pending).length) return; // own pref_save ops still queued: a server list that predates them must not wipe the optimistic rows (and their baseRev-guarding pending markers)
        st.rules = env.data.rules; st.pending = {};
        if (quiet && st.msg) st.msg = rejectedPrefSaves(ctx).length ? '' : 'Gespeichert.';
      }
      else { st.err = (env && env.err && env.err.msg) || 'Regeln konnten nicht geladen werden.'; }
    }, function () { st.loading = false; st.err = 'Keine Verbindung: Regeln konnten nicht geladen werden.'; })
      .then(function () { if (rerender) rerender(); });
  }

  /**
   * Validate + enqueue one pref_save op, update the local list optimistically (marked "wird übertragen") and kick the queue.
   * @param {any} ctx @param {Draft} d @param {(() => void)=} rerender @param {string=} okMsg @returns {{opId:string}|null}
   */
  function save(ctx, d, rerender, okMsg) {
    var v = validate(d);
    if (!v.ok) { st.err = v.err; if (rerender) rerender(); return null; }
    if (!ctx || !ctx.queue || typeof ctx.queue.enqueue !== 'function') { st.err = 'Warteschlange nicht verfügbar.'; if (rerender) rerender(); return null; }
    var payload = buildPayload(d);
    var op = ctx.queue.enqueue('pref_save', payload);
    st.err = ''; st.msg = okMsg || 'Gespeichert — wird übertragen.';
    if (d.Rule_ID) { // optimistic overlay on the list row; rev stays (the server bumps it, reload shows it)
      st.rules = (st.rules || []).map(function (/** @type {any} */ r) { return r.Rule_ID === d.Rule_ID ? Object.assign({}, r, { Priority: d.Priority, Scope_Type: d.Scope_Type, Scope_Value: payload.Scope_Value, Rule_Type: d.Rule_Type, Rule_Json: payload.Rule_Json, Text_DE: payload.Text_DE, Active: d.Active, Supersedes: payload.Supersedes }) : r; });
      st.pending[d.Rule_ID] = true;
    } else {
      var tmp = 'NEU_' + (op && op.opId ? op.opId : String(Date.now()));
      st.rules = (st.rules || []).concat([Object.assign({ Rule_ID: tmp, rev: null, Active: true }, payload, { Active: !!d.Active })]);
      st.pending[tmp] = true;
    }
    st.draft = null;
    var kp = typeof ctx.kick === 'function' ? ctx.kick(true) : null;
    if (kp && typeof kp.then === 'function') { // once the flush settles: queue empty -> the server state is authoritative (ids, new rev, clears "wird übertragen"); ops still queued (offline) keep the overlay
      kp.then(function () { if (!ctx.queue.pending || ctx.queue.pending() === 0) return load(ctx, rerender, true); return undefined; }, function () {});
    }
    watchPending(ctx, rerender);
    if (rerender) rerender();
    return op;
  }

  /** Deactivate a rule (Active=FALSE, never delete). @param {any} ctx @param {any} rule @param {(() => void)=} rerender */
  function deactivate(ctx, rule, rerender) {
    var d = ruleToDraft(rule); d.Active = false;
    return save(ctx, d, rerender, 'Regel deaktiviert — wird übertragen.');
  }

  /** @param {string} label @param {any} control */
  function field(label, control) { return h('label', { style: 'display:block;margin:0 0 10px;' }, [h('span', { style: MUTED + 'display:block;margin:0 0 4px;' }, label), control]); }

  /** @param {string[]} vals @param {string} cur @param {Record<string,string>} de @param {string} label @param {(v:string)=>void} onPick */
  function chips(vals, cur, de, label, onPick) {
    return h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;', role: 'radiogroup', 'aria-label': label }, vals.map(function (v) {
      return h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === cur), style: v === cur ? BTN_ON : BTN, onclick: function () { onPick(v); } }, de[v] || v);
    }));
  }

  /** @param {any} ctx @param {(() => void)=} rerender @returns {HTMLElement} */
  function renderForm(ctx, rerender) {
    var d = /** @type {Draft} */ (st.draft);
    var rr = rerender || function () {};
    var editing = !!d.Rule_ID;
    var kids = [
      h('strong', null, editing ? 'Regel bearbeiten (' + d.Rule_ID + ')' : 'Neue Regel'),
      field('Regeltext (dein Wortlaut)', h('textarea', { id: 'pref-text', rows: '3', style: FLD, 'aria-label': 'Regeltext', value: d.Text_DE, oninput: function (/** @type {any} */ ev) { d.Text_DE = String(ev.target.value); } })),
      h('div', { style: MUTED + 'margin:0 0 4px;' }, 'Priorität'),
      chips(PRIORITY, d.Priority, PRIORITY_DE, 'Priorität', function (v) { d.Priority = v; rr(); }),
      h('div', { style: MUTED + 'margin:10px 0 4px;' }, 'Gilt für'),
      chips(SCOPE_TYPE, d.Scope_Type, SCOPE_DE, 'Geltungsbereich', function (v) { d.Scope_Type = v; if (!NEEDS_VALUE[/** @type {'exercise'|'muscle'|'session_type'} */ (v)]) d.Scope_Value = ''; rr(); })
    ];
    if (NEEDS_VALUE[/** @type {'exercise'|'muscle'|'session_type'} */ (d.Scope_Type)]) {
      kids.push(h('div', { style: 'margin-top:10px;' }, field('Wert (' + (SCOPE_DE[/** @type {'global'} */ (d.Scope_Type)] || '') + ')', h('input', { id: 'pref-scope-value', type: 'text', style: FLD, 'aria-label': 'Wert des Geltungsbereichs', value: d.Scope_Value, oninput: function (/** @type {any} */ ev) { d.Scope_Value = String(ev.target.value); } }))));
    }
    kids.push(h('div', { style: MUTED + 'margin:10px 0 4px;' }, 'Art der Regel'));
    kids.push(chips(RULE_TYPE, d.Rule_Type, RULE_DE, 'Regeltyp', function (v) { d.Rule_Type = v; rr(); }));
    if (d.Rule_Type !== 'note') {
      kids.push(h('div', { style: 'margin-top:10px;' }, field('Maschinenform (JSON, optional – leer lassen, wenn der Regeltext reicht)', h('textarea', { id: 'pref-json', rows: '2', style: FLD + 'font-family:monospace;', 'aria-label': 'Maschinenform JSON', value: d.Rule_Json, oninput: function (/** @type {any} */ ev) { d.Rule_Json = String(ev.target.value); } }))));
    }
    if (editing) {
      kids.push(h('label', { style: 'display:flex;align-items:center;gap:var(--tc-gap);min-height:var(--tc-btn-min);' }, [
        h('input', { type: 'checkbox', checked: d.Active ? true : null, 'data-field': 'active', style: 'width:var(--tc-check);height:var(--tc-check);', onchange: function (/** @type {any} */ ev) { d.Active = !!ev.target.checked; } }), 'Regel aktiv']));
    }
    if (st.err) kids.push(h('div', { style: 'color:var(--bad);margin:6px 0;', role: 'alert' }, st.err));
    kids.push(h('div', { style: 'display:flex;gap:var(--tc-gap);flex-wrap:wrap;margin-top:var(--tc-gap);' }, [
      h('button', { type: 'button', id: 'btn-pref-save', style: BTN_ON, onclick: function () { save(ctx, d, rr, editing ? 'Änderung gespeichert — wird übertragen.' : 'Regel gespeichert — wird übertragen.'); } }, 'Regel speichern'),
      h('button', { type: 'button', style: BTN, onclick: function () { st.draft = null; st.err = ''; rr(); } }, 'Abbrechen')
    ]));
    return h('div', { id: 'pref-form', style: 'border:1px solid var(--ln);border-radius:var(--tc-radius);padding:var(--tc-card-pad);margin:var(--tc-gap) 0;' }, kids);
  }

  /** Draw the whole "Regeln" body into `box`. @param {any} ctx @param {any} box @param {() => void} rerender */
  function renderInto(ctx, box, rerender) {
    var kids = [];
    var stale = staleEntries(ctx, st.dismissed);
    if (stale.length) {
      kids.push(h('div', { style: 'border:1px solid var(--bad);border-radius:var(--tc-radius);padding:10px;margin:0 0 8px;', role: 'alert', 'data-stale': 'pref' }, [
        h('div', null, ERR_DE.STALE_REV),
        h('button', { type: 'button', style: BTN, onclick: function () { stale.forEach(function (/** @type {any} */ e) { st.dismissed[e.op.opId] = true; }); load(ctx, rerender); } }, 'Neu laden')
      ]));
    }
    if (st.msg && !st.err) kids.push(h('div', { style: 'color:var(--ok);margin:0 0 8px;' }, st.msg));
    if (st.rules == null && !st.loading && !st.tried) { st.tried = true; st.loading = true; Promise.resolve().then(function () { return load(ctx, rerender); }); } // loading is set synchronously: a second paint before the microtask must not start a second fetch // first paint: fetch once
    if (st.loading && st.rules == null) kids.push(h('div', { style: MUTED }, 'Lade …'));
    if (st.err && !st.draft) kids.push(h('div', { style: 'color:var(--bad);margin:0 0 8px;', role: 'alert' }, st.err));
    var all = st.rules || [];
    var active = all.filter(function (/** @type {any} */ r) { return boolOf(r.Active); });
    var inactive = all.filter(function (/** @type {any} */ r) { return !boolOf(r.Active); });
    if (st.rules && !active.length && !st.draft) kids.push(h('div', { style: MUTED }, 'Noch keine aktiven Regeln.'));
    /** @param {any} r @param {boolean} isActive */
    var ruleRow = function (r, isActive) {
      var pend = !!st.pending[r.Rule_ID];
      return h('div', { 'data-rule': r.Rule_ID, style: 'border-bottom:1px solid var(--ln);padding:8px 0;' + (isActive ? '' : 'opacity:.7;') }, [
        h('div', { style: 'font-weight:600;' }, String(r.Text_DE || '')),
        h('div', { style: MUTED }, scopeLine(r) + (pend ? ' · wird übertragen' : '')),
        h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;' }, [
          h('button', { type: 'button', style: BTN, 'aria-label': 'Regel bearbeiten: ' + String(r.Text_DE || ''), disabled: pend, onclick: function () { st.draft = ruleToDraft(r); st.err = ''; st.msg = ''; rerender(); } }, 'Bearbeiten'),
          isActive ? h('button', { type: 'button', style: BTN, 'aria-label': 'Regel deaktivieren: ' + String(r.Text_DE || ''), disabled: pend, onclick: function () { deactivate(ctx, r, rerender); } }, 'Deaktivieren') : null
        ])
      ]);
    };
    active.forEach(function (/** @type {any} */ r) { kids.push(ruleRow(r, true)); });
    if (inactive.length) {
      kids.push(h('button', { type: 'button', style: BTN + 'margin-top:1pt;', 'aria-pressed': st.showInactive ? 'true' : null, onclick: function () { st.showInactive = !st.showInactive; rerender(); } }, (st.showInactive ? 'Inaktive ausblenden' : 'Inaktive anzeigen') + ' (' + inactive.length + ')'));
      if (st.showInactive) inactive.forEach(function (/** @type {any} */ r) { kids.push(ruleRow(r, false)); });
    }
    if (st.draft) kids.push(renderForm(ctx, rerender));
    else {
      kids.push(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;' }, [
        h('button', { type: 'button', id: 'btn-pref-new', style: BTN_ON, onclick: function () { st.draft = blankDraft(); st.err = ''; st.msg = ''; rerender(); } }, 'Neue Regel'),
        h('button', { type: 'button', style: BTN, onclick: function () { load(ctx, rerender); } }, 'Aktualisieren')
      ]));
    }
    kids.push(h('div', { style: MUTED + 'margin-top:8px;' }, 'Regeln werden nie gelöscht, nur deaktiviert. Harte Regeln lehnen verletzende Pläne ab.'));
    kids.forEach(function (/** @type {any} */ k) { box.appendChild(k); });
  }

  /** Test hook: reset module state. */
  function reset() { if (watchTimer) { clearTimeout(watchTimer); watchTimer = null; } st.rules = null; st.loading = false; st.err = ''; st.msg = ''; st.draft = null; st.showInactive = false; st.dismissed = {}; st.pending = {}; st.tried = false; }

  return {
    renderInto: renderInto, load: load, save: save, deactivate: deactivate,
    __test: { blankDraft: blankDraft, ruleToDraft: ruleToDraft, validate: validate, buildPayload: buildPayload, scopeLine: scopeLine, staleEntries: staleEntries, boolOf: boolOf, reset: reset, _st: st }
  };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcPrefs;
