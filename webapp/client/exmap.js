// @ts-check
/**
 * TcExMap (D171): the small "Übung zuordnen" sheet. It opens right after the runner adds an exercise the catalogue does
 * not know, and from the Woche hint for names that were logged earlier — so a dismissed popup is never a dead end.
 * Two ways out of `unmapped`: map the typed name onto an existing catalogue entry (one ExerciseAlias row via api_aliasExercise) or
 * create the exercise with its muscle roles (api_createExercise with `muscleRoles` + `aliasName`, direct + indirect per volume counting).
 *
 * A mapping is a catalogue edit, not a workout entry: nothing is queued. Without a connection the sheet stays open with the
 * reason, so "Später" is the offline answer and the Woche hint is the later one.
 *
 * Contract: TcExMap.create({doc, call, mount?}) -> {open(name, opts), close(), isOpen()};
 * `opts.onDone(msg, targetId)` fires after a successful mapping. DOM is touched only through `doc`: without doc.body
 * (the Node harness) open() is a no-op instead of a crash.
 */
var TcExMap = (function () {
  'use strict';
  // theme vars only (ui_scaling_guard_test: no hardcoded palette, no fixed px button sizes); z-index above the tab bar (50)
  var CSS = '.exmap{position:fixed;inset:0;background:rgba(16,20,24,.6);display:flex;align-items:flex-end;z-index:60}' +
    '.exmap{overflow-y:auto}.exmap .in{background:var(--card);color:var(--ink);width:100%;border-radius:8px 8px 0 0;padding:var(--tc-card-pad);max-height:92%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;display:flex;flex-direction:column;gap:var(--tc-gap)}' +
    '.exmap .row{display:flex;align-items:center;gap:var(--tc-gap)}.exmap .row h2{margin:0;font-size:var(--tc-font-lg)}.exmap .sp{flex:1}' +
    '.exmap .modes{display:flex;gap:var(--tc-gap)}.exmap .modes button{flex:1;min-height:var(--tc-btn-min);font-size:var(--tc-font)}' +
    '.exmap .modes button[aria-pressed="true"]{background:var(--plate);color:var(--plate-ink);border:2px solid var(--ink);font-weight:700}' +
    '.exmap .f{display:flex;flex-direction:column;gap:var(--tc-gap)}' +
    '.exmap label,.exmap .l{color:var(--mu);font-size:var(--tc-font-sm);margin:2px 0 0}' +
    '.exmap input,.exmap select{min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad);border-radius:var(--tc-radius);border:1.5px solid var(--ctl-border);background:var(--field-bg);color:var(--ink)}' +
    '.exmap .ind{display:flex;flex-wrap:wrap;gap:var(--tc-gap)}.exmap .ind button{min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:var(--tc-btn-pad)}' +
    '.exmap .ind button[aria-pressed="true"]{background:var(--plate);color:var(--plate-ink);border:2px solid var(--ink);font-weight:700}' +
    '.exmap .s{margin:0;min-height:1.2em}.exmap .s.bad{color:var(--bad);font-weight:600}';

  /** @param {any} s @returns {string} lower-case, trimmed, single spaces — the ExerciseAlias.Alias_Norm normalisation */
  function norm(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim(); }

  /**
   * Catalogue options whose name or id contains the query (the catalogue itself has ~200 rows, the picker stays short).
   * @param {Array<{id:string, name:string}>} options @param {string} q @returns {Array<{id:string,name:string}>}
   */
  function filterOptions(options, q) {
    var list = Array.isArray(options) ? options : [];
    var needle = norm(q);
    var hit = needle ? list.filter(function (o) { return norm(o.name).indexOf(needle) >= 0 || norm(o.id).indexOf(needle) >= 0; }) : list;
    return hit.slice(0, 200);
  }

  /**
   * The server call for one mapping decision, without the opId (the caller adds it). A logged name has no Exercises row and cannot get one
   * (ids carry no spaces), so "assign" writes the ExerciseAlias row for the typed name; "create" makes the exercise and aliases the name to it.
   * @param {'assign'|'new'} mode @param {{name:string, sel?:string, newName?:string, direct?:string, indirect?:string[]}} input
   * @returns {{err:string}|{fn:string, args:any[]}}
   */
  function requestFor(mode, input) {
    var typed = String((input && input.name) || '').trim();
    if (!typed) return { err: 'Übungsname fehlt.' };
    if (mode === 'assign') {
      var sel = String((input && input.sel) || '');
      if (!sel) return { err: 'Bitte zuerst eine Übung aus dem Katalog wählen.' };
      return { fn: 'api_aliasExercise', args: [typed, sel] };
    }
    var name = String((input && input.newName) || '').trim() || typed;
    var direct = String((input && input.direct) || '');
    if (!direct) return { err: 'Bitte eine Muskelgruppe wählen.' };
    return { fn: 'api_createExercise', args: [name, direct, '', rolesFrom(direct, (input && input.indirect) || []), typed] }; // aliasFor='' : the typed name is the alias (aliasName)
  }

  /**
   * Muscle rows of a new exercise: the picked group counts direct, every additionally ticked group indirect (one row per
   * muscle — ExerciseMuscle is keyed by Exercise_ID+Muscle, so the direct pick wins).
   * @param {string} direct @param {string[]} indirect @returns {Array<{muscle:string, role:string}>}
   */
  function rolesFrom(direct, indirect) {
    /** @type {Array<{muscle:string, role:string}>} */ var out = [];
    if (direct) out.push({ muscle: direct, role: 'direct' });
    (Array.isArray(indirect) ? indirect : []).forEach(function (m) {
      var s = String(m || '');
      if (s && !out.some(function (o) { return o.muscle === s; })) out.push({ muscle: s, role: 'indirect' });
    });
    return out;
  }

  /** @param {any} deps {doc, call, mount?} @returns {{open:(name:string, opts?:{onDone?:(msg:string, targetId:string)=>void})=>{ok:boolean}, close:()=>void, isOpen:()=>boolean}} */
  function create(deps) {
    var d = deps || {};
    /** @type {any} */ var doc = d.doc || null;
    var call = typeof d.call === 'function' ? d.call : null;
    /** @type {any} */ var mount = d.mount || (doc && doc.body) || null;
    var cssDone = false;
    /** @type {any} */ var rootEl = null;
    /** @type {any} */ var titleEl = null;
    /** @type {any} */ var bodyEl = null;
    /** @type {any} */ var statusEl = null;
    /** @type {any} */ var modeKatalog = null;
    /** @type {any} */ var modeNeu = null;
    /** @type {any} */ var assignWrap = null;
    /** @type {any} */ var searchInp = null;
    /** @type {any} */ var selEl = null;
    /** @type {any} */ var assignBtn = null;
    /** @type {any} */ var newWrap = null;
    /** @type {any} */ var nameInp = null;
    /** @type {any} */ var muscleSel = null;
    /** @type {any} */ var indWrap = null;
    /** @type {any} */ var newBtn = null;
    var ui = { open: false, name: '', mode: 'assign', q: '', sel: '', newName: '', direct: '', ind: /** @type {string[]} */ ([]), busy: false, msg: '', bad: false, opts: /** @type {any[]} */ ([]), muscles: /** @type {any[]} */ ([]), loaded: false };
    /** @type {((msg:string, targetId:string)=>void)|null} */ var onDone = null;

    /** @param {string} tag @param {Record<string,any>|null} attrs @param {Array<any>|string} [kids] @returns {any} */
    function h(tag, attrs, kids) {
      var el = doc.createElement(tag); var a = attrs || {};
      Object.keys(a).forEach(function (k) {
        var v = a[k]; if (v == null || v === false) return;
        if (k === 'class') el.className = v; else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else el.setAttribute(k, v === true ? '' : String(v));
      });
      (typeof kids === 'string' ? [kids] : (kids || [])).forEach(function (/** @type {any} */ c) { if (c == null || c === false) return; el.appendChild(typeof c === 'string' ? doc.createTextNode(c) : c); });
      return el;
    }
    /** @param {any} el */
    function clear(el) { while (el && el.firstChild) el.removeChild(el.firstChild); }
    /** Replaces an element's text through child nodes (works in the browser and in the node fake DOM). @param {any} el @param {string} text */
    function setText(el, text) { if (!el) return; clear(el); el.appendChild(doc.createTextNode(String(text == null ? '' : text))); }

    /** Builds the sheet once (inputs persist, so a re-render never loses typed text or the caret). @returns {boolean} */
    function ensureDom() {
      if (rootEl) return true;
      if (!doc || !mount || !mount.appendChild) return false;
      if (!cssDone) { cssDone = true; mount.appendChild(h('style', { id: 'exmap-css' }, CSS)); }
      titleEl = h('h2', null, '');
      var laterBtn = h('button', { type: 'button', id: 'exmap-later', onclick: function () { close(); } }, 'Später');
      modeKatalog = h('button', { type: 'button', id: 'exmap-mode-assign', onclick: function () { setMode('assign'); } }, 'Im Katalog');
      modeNeu = h('button', { type: 'button', id: 'exmap-mode-new', onclick: function () { setMode('new'); } }, 'Neu anlegen');
      searchInp = h('input', { type: 'search', id: 'exmap-q', 'aria-label': 'Katalog durchsuchen', placeholder: 'suchen …', oninput: function (/** @type {any} */ ev) { ui.q = String(ev && ev.target ? ev.target.value : ''); fillOptions(); } });
      selEl = h('select', { id: 'exmap-cat', 'aria-label': 'Katalogübung', onchange: function (/** @type {any} */ ev) { ui.sel = String(ev && ev.target ? ev.target.value : ''); if (ui.sel) setMsg('', false); } });
      assignBtn = h('button', { type: 'button', class: 'ok', id: 'exmap-assign', onclick: function () { submit('assign'); } }, 'Zuordnen');
      assignWrap = h('div', { class: 'f' }, [
        h('label', { for: 'exmap-q' }, 'Katalog durchsuchen'), searchInp,
        h('label', { for: 'exmap-cat' }, 'Katalogübung'), selEl, assignBtn]);
      nameInp = h('input', { type: 'text', id: 'exmap-name', 'aria-label': 'Name der neuen Übung', oninput: function (/** @type {any} */ ev) { ui.newName = String(ev && ev.target ? ev.target.value : ''); } });
      muscleSel = h('select', { id: 'exmap-muscle', 'aria-label': 'Muskelgruppe (direkt)', onchange: function (/** @type {any} */ ev) { ui.direct = String(ev && ev.target ? ev.target.value : ''); fillMuscles(); } });
      indWrap = h('div', { class: 'ind', role: 'group', 'aria-label': 'auch indirekt gezählt' });
      newBtn = h('button', { type: 'button', class: 'ok', id: 'exmap-create', onclick: function () { submit('new'); } }, 'Anlegen & zuordnen');
      newWrap = h('div', { class: 'f' }, [
        h('label', { for: 'exmap-name' }, 'Name der neuen Übung'), nameInp,
        h('label', { for: 'exmap-muscle' }, 'Muskelgruppe (direkt)'), muscleSel,
        h('p', { class: 'l' }, 'auch indirekt gezählt'), indWrap, newBtn]);
      statusEl = h('p', { class: 's', id: 'exmap-status', role: 'status' }, '');
      bodyEl = h('div', { class: 'in', role: 'alertdialog', 'aria-label': 'Übung zuordnen' }, [
        h('div', { class: 'row' }, [titleEl, h('span', { class: 'sp' }), laterBtn]),
        h('div', { class: 'modes' }, [modeKatalog, modeNeu]),
        assignWrap, newWrap, statusEl]);
      rootEl = h('div', { class: 'exmap', id: 'exmap', role: 'dialog', 'aria-label': 'Übung zuordnen' }, [bodyEl]);
      rootEl.hidden = true;
      mount.appendChild(rootEl);
      return true;
    }

    /** @param {string} text @param {boolean} bad */
    function setMsg(text, bad) { ui.msg = String(text || ''); ui.bad = !!bad; if (statusEl) { setText(statusEl, ui.msg); statusEl.className = 's' + (ui.bad ? ' bad' : ''); } }

    function fillOptions() {
      if (!selEl) return;
      var list = filterOptions(ui.opts, ui.q);
      if (ui.sel && !list.some(function (o) { return String(o.id) === ui.sel; })) ui.sel = ''; // a filter must not keep a hidden selection
      clear(selEl);
      selEl.appendChild(h('option', { value: '' }, '– Katalog wählen –'));
      list.forEach(function (/** @type {any} */ o) { selEl.appendChild(h('option', { value: String(o.id) }, String(o.name) + ' (' + String(o.id) + ')')); });
      selEl.value = ui.sel;
    }

    function fillMuscles() {
      if (!muscleSel || !indWrap) return;
      clear(muscleSel);
      muscleSel.appendChild(h('option', { value: '' }, '– Muskel wählen –'));
      ui.muscles.forEach(function (/** @type {any} */ m) { muscleSel.appendChild(h('option', { value: String(m.id) }, String(m.name))); });
      muscleSel.value = ui.direct;
      clear(indWrap);
      ui.muscles.filter(function (/** @type {any} */ m) { return String(m.id) !== ui.direct; }).forEach(function (/** @type {any} */ m) {
        var id = String(m.id);
        indWrap.appendChild(h('button', {
          type: 'button', 'aria-pressed': String(ui.ind.indexOf(id) >= 0), 'aria-label': 'auch indirekt: ' + String(m.name),
          onclick: function () { var at = ui.ind.indexOf(id); if (at >= 0) ui.ind.splice(at, 1); else ui.ind.push(id); fillMuscles(); }
        }, String(m.name)));
      });
    }

    function render() {
      if (!ensureDom()) return;
      setText(titleEl, 'Übung zuordnen: ' + ui.name);
      modeKatalog.setAttribute('aria-pressed', String(ui.mode === 'assign'));
      modeNeu.setAttribute('aria-pressed', String(ui.mode === 'new'));
      assignWrap.hidden = ui.mode !== 'assign';
      newWrap.hidden = ui.mode !== 'new';
      if (searchInp && searchInp.value !== ui.q) searchInp.value = ui.q;
      if (nameInp && nameInp.value !== ui.newName) nameInp.value = ui.newName;
      fillOptions(); fillMuscles();
      assignBtn.disabled = !!ui.busy; newBtn.disabled = !!ui.busy;
      setMsg(ui.msg || 'Zählt nach dem Zuordnen zum Wochenvolumen.', ui.bad);
      rootEl.hidden = !ui.open;
    }

    /** @param {'assign'|'new'} mode */
    function setMode(mode) { ui.mode = mode; ui.msg = ''; ui.bad = false; render(); }

    function close() { ui.open = false; ui.busy = false; render(); }

    function loadOptions() {
      if (ui.loaded || !call) return;
      Promise.resolve(call('api_exerciseOptions')).then(function (/** @type {any} */ env) {
        if (env && env.ok && env.data) {
          ui.opts = Array.isArray(env.data.options) ? env.data.options : [];
          ui.muscles = Array.isArray(env.data.muscles) ? env.data.muscles : [];
          ui.loaded = true;
          if (ui.open) render();
        } else if (ui.open) { setMsg('Katalog konnte nicht geladen werden.', true); }
      }, function () { if (ui.open) setMsg('Katalog konnte nicht geladen werden (keine Verbindung).', true); });
    }

    /** @param {'assign'|'new'} mode */
    function submit(mode) {
      if (ui.busy || !ensureDom()) return;
      if (!call) { setMsg('Keine Verbindung: Zuordnung nicht gespeichert.', true); return; }
      var req = requestFor(mode, { name: ui.name, sel: ui.sel, newName: ui.newName, direct: ui.direct, indirect: ui.ind });
      if ('err' in req) { setMsg(req.err, true); return; }
      ui.busy = true;
      setMsg(mode === 'assign' ? 'Zuordnung läuft …' : 'Lege Übung an …', false);
      render();
      var opId = 'OP_exm-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); // never embeds the typed name (server: ApiCore.idOk, 1-64 chars)
      Promise.resolve(call.apply(null, [req.fn, opId].concat(req.args))).then(function (/** @type {any} */ env) {
        ui.busy = false;
        if (env && env.ok) {
          var data = (env && env.data) || {};
          var target = String(data.candidateId || data.exerciseId || '');
          var msg = mode === 'assign' ? 'Zugeordnet: ' + ui.name + ' → ' + target + '.' : 'Neue Übung angelegt und zugeordnet: ' + String(data.exerciseId || '') + '.';
          ui.loaded = false; // the catalogue changed: the next open refetches
          close();
          if (onDone) onDone(msg, target);
          return;
        }
        setMsg((env && env.err && env.err.msg) || 'Zuordnung fehlgeschlagen.', true);
        render();
      }, function () { ui.busy = false; setMsg('Keine Verbindung: Zuordnung nicht gespeichert.', true); render(); });
    }

    /** @param {string} name @param {{onDone?:(msg:string, targetId:string)=>void}=} opts @returns {{ok:boolean}} */
    function open(name, opts) {
      onDone = (opts && opts.onDone) || null;
      ui.open = true; ui.name = String(name == null ? '' : name).trim(); ui.mode = 'assign'; ui.q = ''; ui.sel = ''; ui.newName = ui.name;
      ui.direct = ''; ui.ind = []; ui.busy = false; ui.msg = ''; ui.bad = false;
      if (!ensureDom()) { ui.open = false; return { ok: false }; }
      render(); loadOptions();
      return { ok: true };
    }

    return { open: open, close: close, isOpen: function () { return !!ui.open; } };
  }

  return { create: create, logic: { norm: norm, filterOptions: filterOptions, requestFor: requestFor, rolesFrom: rolesFrom } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcExMap;
