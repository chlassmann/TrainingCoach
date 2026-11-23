// @ts-check
/**
 * TcFlow: the screen flow of the app. Owns the bottom tab bar (Heute / Körper / Woche / Einstellungen) and the three steps of Heute:
 * 1 "Vor dem Training" (readiness via TcSafety + gym + time budget) -> 2 plan preview (TcRunner start card) -> 3 runner.
 *
 * Rules stay where they are: the safety gate (D7) is TcSafety + the single canStart() of Index.html, which now also asks gate() below;
 * the runner still decides replan/start. This module only orders the screens and feeds the runner its inputs:
 * the plan is PRE-LOADED in the background (TcRunner.setPlanInput -> api_planDay) from app open on, with the last used gym and the day's
 * time cap, and re-asked on every gym/time tap. The answers only gate the display of the plan and the start.
 *
 * Contract: init(ctx) -> hooks {safety, runner, screens, shot} that Index merges into those modules' ctx; start() after all modules ran init.
 * ctx = { call?(fnName, ...args) (loads the form catalogue for the gym chips), $(id), lsGet, lsSet, isoToday(), bootstrap(), runner() -> TcRunner, safety() -> TcSafety, screens() -> TcScreens, doc?: Document }
 * DOM is touched only through ctx.doc / globalThis.document and only for ids that exist, so the logic runs under Node.
 */
var TcFlow = (function () {
  'use strict';
  var LS_ANS = 'tc.flow.answers.v1';
  // the runner owns the gym-id pattern and the "last used gym" key (exported once); resolved lazily because bundle load order is not guaranteed
  /** @returns {any} */
  function runnerMod() { var t = /** @type {any} */ (globalThis).TcRunner; return t || require('./runner.js'); }
  function gymRe() { return /** @type {RegExp} */ (runnerMod().GYM_RE); }
  var TABS = [['heute', 'Heute'], ['koerper', 'Körper'], ['woche', 'Woche'], ['einst', 'Einstellungen']];
  /** Which static mount points belong to which tab (Index.html nests them accordingly; tests check both). */
  var LAYOUT = {
    heute: ['flow-rail', 'flow-nudge', 'safety-root', 'runner-root'],
    koerper: ['shot-root', 'screens-root'],
    woche: ['screens-root'],
    einst: ['screens-root']
  };
  var STEPS = [['before', 'Vor dem Training'], ['plan', 'Plan'], ['run', 'Training']];

  // ---------------- pure helpers (exported for tests) ----------------
  /** @param {string} id @returns {string} readable gym name: "GYM_sheraton" -> "Sheraton" */
  function gymLabel(id) { return /** @type {string} */ (runnerMod().gymLabel(id)); }
  /**
   * Gyms to offer, derived from what the app already knows (the bootstrap carries no gym list): last used gym first, then today's planned gym,
   * then every gym with logged history (boot.last[exercise][gym]). Never hard-coded; "Anderes Gym" covers the rest.
   * D86: when the form catalogue is loaded, the gyms are exactly those of the Gyms sheet (last used first, labelled with the sheet name).
   * @param {any} boot bootstrap data or null @param {string} lastGym last used gym id or '' @param {any} [catalog] api_formCatalog data or null @returns {Array<{id:string,label:string,recent:boolean}>}
   */
  function gymOptions(boot, lastGym, catalog) {
    if (catalog && Array.isArray(catalog.gyms) && catalog.gyms.length) {
      var lg = String(lastGym || '').trim();
      var gl = catalog.gyms.filter(function (/** @type {any} */ g) { return gymRe().test(String(g.gymId)); }).map(function (/** @type {any} */ g) { return { id: String(g.gymId), label: String(g.name || gymLabel(g.gymId)), recent: String(g.gymId) === lg }; });
      return gl.filter(function (/** @type {any} */ g) { return g.recent; }).concat(gl.filter(function (/** @type {any} */ g) { return !g.recent; }));
    }
    /** @type {string[]} */ var ids = [];
    /** @param {any} id */
    var add = function (id) { var s = String(id || '').trim(); if (gymRe().test(s) && ids.indexOf(s) < 0) ids.push(s); };
    add(lastGym);
    if (boot && boot.session) add(boot.session.gymId);
    var last = boot && boot.last;
    if (last && typeof last === 'object') Object.keys(last).forEach(function (ex) {
      var per = last[ex]; if (per && typeof per === 'object') Object.keys(per).sort().forEach(add);
    });
    return ids.map(function (id) { return { id: id, label: gymLabel(id), recent: id === String(lastGym || '').trim() }; });
  }
  /** @param {any} boot @param {string} iso yyyy-mm-dd @returns {number} the day's hard cap in minutes (CLAUDE.md: Mo-Fr 60, Sa/So 75; params time.cap.*) */
  function dayCap(boot, iso) {
    var p = (boot && boot.params) || {};
    var dow = new Date(iso + 'T12:00:00Z').getUTCDay();
    var cap = Number((dow === 0 || dow === 6) ? p['time.cap.weekend'] : p['time.cap.weekday']);
    return cap >= 10 && cap <= 240 ? cap : ((dow === 0 || dow === 6) ? 75 : 60);
  }
  /** Time chips run up to the day's cap and never above (a plan above the cap is not a valid answer). @param {any} boot @param {string} iso @returns {number[]} */
  function budgetOptions(boot, iso) {
    var cap = dayCap(boot, iso);
    var out = [30, 45, 60, 75, 90].filter(function (m) { return m <= cap; });
    if (out.indexOf(cap) < 0) out.push(cap);
    return out.sort(function (a, b) { return a - b; });
  }
  /** @param {{gym:string|null, bud:number|null}} a @returns {string[]} labels of the answers still open */
  function missingOf(a) { return (a && a.gym ? [] : ['Gym']).concat(a && a.bud ? [] : ['Zeit']); }

  /**
   * E-10 prefill (D139): the OutlookDays row of the day is the DEFAULT for gym/minutes at session start; an explicit user
   * answer always wins (the row is never written back). Training=no is a display-only hint. Pure.
   * @param {{gym:string|null, bud:number|null}} ans explicit answers (null = not answered yet)
   * @param {any} dayRow OutlookDays row of today or null
   * @param {{lastGym:string, bootGym:string, cap:number}} fb fallbacks
   * @returns {{gym:string|null, bud:number|null, noTraining:boolean, hint:string}}
   */
  function applyOutlookDefaults(ans, dayRow, fb) {
    var row = dayRow || null;
    var gym = ans.gym || (row && row.Gym_ID ? String(row.Gym_ID) : '') || fb.lastGym || fb.bootGym || '';
    var rowMin = row && row.Time_Budget_Min !== '' && row.Time_Budget_Min != null ? Number(row.Time_Budget_Min) : 0;
    var bud = ans.bud || (rowMin >= 10 && rowMin <= 240 ? rowMin : 0) || fb.cap;
    var noTraining = !!(row && String(row.Training).toLowerCase() === 'no');
    var hint = noTraining ? 'Ausblick: heute kein Training — im Ausblick-Tab anpassen.' : (row && (row.Gym_ID || rowMin) ? 'Ausblick übernommen: ' + [row.Gym_ID ? gymLabel(String(row.Gym_ID)) : '', rowMin ? rowMin + ' Min' : ''].filter(Boolean).join(' · ') : '');
    return { gym: gym || null, bud: bud, noTraining: noTraining, hint: hint };
  }

  /** @param {any} ctx */
  function init(ctx) {
    var g = /** @type {any} */ (globalThis);
    var doc = ctx.doc || g.document;
    var $ = ctx.$ || function (/** @type {string} */ id) { return doc && doc.getElementById ? doc.getElementById(id) : null; };
    var today = function () { return ctx.isoToday(); };
    /** @type {{date:string, gym:string|null, bud:number|null}} */
    var ans = { date: today(), gym: null, bud: null };
    try { var raw = ctx.lsGet(LS_ANS); var j = raw && JSON.parse(raw); if (j && j.date === today()) ans = { date: j.date, gym: gymRe().test(String(j.gym || '')) ? String(j.gym) : null, bud: Number(j.bud) >= 10 && Number(j.bud) <= 240 ? Number(j.bud) : null }; } catch { /* corrupt: ask again */ }
    var tab = 'heute';
    var stage = 'before'; // before | plan | run
    var running = false;
    var otherOpen = false;
    // the free gym-id input and its message live as long as the flow: refreshes re-attach them, so typed text and focus are not lost
    /** @type {any} */ var otherInp = null;
    /** @type {any} */ var otherMsg = null;

    var boot = function () { return ctx.bootstrap ? ctx.bootstrap() : null; };
    /** @type {any} E-10: today's OutlookDays row (null until loaded / when disabled) */
    var outlookDay = null, outlookLoaded = false;
    /** Loads today's outlook row once; prefill applies it as DEFAULT (explicit answers win). */
    function loadOutlook() {
      if (outlookLoaded || typeof ctx.call !== 'function') return;
      outlookLoaded = true;
      try {
        ctx.call('api_getOutlook', today(), today()).then(function (/** @type {any} */ env) {
          if (env && env.ok && env.data && Array.isArray(env.data.days) && env.data.days.length) outlookDay = env.data.days[0];
          else if (env && env.ok) outlookDay = null;
        }).catch(function () { /* offline: no prefill */ });
      } catch { /* no call: no prefill */ }
    }
    function save() { try { ctx.lsSet(LS_ANS, JSON.stringify(ans)); } catch { /* storage blocked: answers live in memory only */ } }
    function answers() { if (ans.date !== today()) ans = { date: today(), gym: null, bud: null }; return ans; }
    /** @returns {string[]} */
    function missing() { return missingOf(answers()); }
    /** @returns {any} the form catalogue loaded so far (TcPicker), or null: gym chips fall back to the derivation from the bootstrap */
    function formCatalog() { var P = g.TcPicker; return P && P.get ? P.get() : null; }
    function lastGym() { try { return String(ctx.lsGet(runnerMod().GYM_KEY) || ''); } catch { return ''; } }
    /** Start gate part of the flow: gym and time must be answered (readiness and red flags are TcSafety's business, combined in Index canStart). @returns {{ok:boolean,msg:string}} */
    function gate() {
      var m = missing();
      return m.length ? { ok: false, msg: 'Bitte zuerst ' + m.join(' und ') + ' unter „Vor dem Training“ wählen.' } : { ok: true, msg: '' };
    }

    /** Ask the runner to plan in the background: answers if given, else the last used / planned gym and the day cap. No default gym -> nothing to plan yet. */
    function preload() {
      var r = ctx.runner && ctx.runner(); if (!r || !r.setPlanInput || (r.isActive && r.isActive())) return;
      var a = answers(); var b = boot();
      var pre = applyOutlookDefaults({ gym: a.gym, bud: a.bud }, outlookDay, { lastGym: lastGym(), bootGym: b && b.session && b.session.gymId ? String(b.session.gymId) : '', cap: dayCap(b, today()) });
      var gym = pre.gym || '';
      if (!gymRe().test(String(gym))) return;
      r.setPlanInput({ gymId: String(gym), timeBudgetMin: Number(pre.bud) || dayCap(b, today()) });
    }

    // ---------------- DOM ----------------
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
    /** @param {string} label @param {Array<{id:string,text:string}>} opts @param {string|null} sel @param {(id:string)=>void} pick @param {any[]} [extra] @returns {any} */
    function chipGroup(label, opts, sel, pick, extra) {
      var btns = opts.map(function (o) {
        return h('button', { type: 'button', 'aria-pressed': String(sel === o.id), onclick: function () { pick(o.id); } }, o.text);
      });
      return h('div', { class: 'ask', role: 'group', 'aria-label': label }, [h('p', { class: 'ask-l' }, label), h('div', { class: 'chips' }, btns.concat(extra || []))]);
    }
    /** @returns {any[]} nodes for TcSafety's select view: gym and time chips (fresh nodes on every call) */
    function extraSelect() {
      if (!doc) return [];
      var b = boot(); var a = answers();
      var opts = gymOptions(b, lastGym(), formCatalog());
      if (a.gym && !opts.some(function (o) { return o.id === a.gym; })) opts.push({ id: a.gym, label: gymLabel(a.gym), recent: false });
      var gymSel = h('select', { class: 'fld', id: 'flow-gym', 'aria-label': 'Gym', onchange: function (/** @type {any} */ ev) {
        var v = String(ev && ev.target ? ev.target.value : '');
        if (v === '__other') { otherOpen = true; answers().gym = null; save(); preload(); refreshSafety(); return; } // the box shows "Anderes Gym": the state must not keep the old gym
        if (!v) return;
        otherOpen = false; setGym(v);
      } }, [h('option', { value: '', selected: !a.gym && !otherOpen }, 'Gym wählen …')]
        .concat(opts.map(function (o) { return h('option', { value: o.id, selected: !otherOpen && a.gym === o.id }, o.label + (o.recent ? ' (zuletzt)' : '')); }))
        .concat([h('option', { value: '__other', selected: otherOpen }, 'Anderes Gym')]));
      var nodes = [h('div', { class: 'ask', role: 'group', 'aria-label': 'Gym' }, [h('p', { class: 'ask-l' }, 'Gym'), gymSel])];
      if (otherOpen) {
        if (!otherInp) {
          otherInp = h('input', { type: 'text', id: 'flow-gym-other', class: 'fld', autocomplete: 'off', placeholder: 'Gym-ID, z. B. GYM_neu', 'aria-label': 'Gym-ID', value: '' });
          otherMsg = h('p', { class: 'hint', id: 'flow-gym-msg' }, '');
          otherInp.addEventListener('keydown', function (/** @type {any} */ ev) { if (ev && ev.key === 'Enter') commitOther(); });
        }
        nodes.push(h('div', null, [otherInp, otherMsg, h('button', { type: 'button', onclick: commitOther }, 'Gym übernehmen')]));
      }
      nodes.push(chipGroup('Zeit', budgetOptions(b, today()).map(function (m) { return { id: String(m), text: m + ' Min' }; }), a.bud ? String(a.bud) : null, function (id) { setBud(Number(id)); }));
      return nodes;
    }
    /** The free gym id is committed by a button (or Enter), not on blur: a blur/change refresh would replace the chip under the finger and eat the tap. */
    function commitOther() {
      var v = String(otherInp && otherInp.value || '').trim();
      if (!gymRe().test(v)) { if (otherMsg) otherMsg.textContent = 'Nur Buchstaben, Ziffern und - _ : . erlaubt (bis 64 Zeichen).'; return; }
      if (otherMsg) otherMsg.textContent = '';
      otherOpen = false; setGym(v);
    }
    function refreshSafety() { var s = ctx.safety && ctx.safety(); if (s && s.refresh) s.refresh(); }
    /** @param {string} id */
    function setGym(id) { if (!gymRe().test(id)) return; var a = answers(); a.gym = id; save(); preload(); refreshSafety(); }
    /** @param {number} m */
    function setBud(m) { if (!(m >= 10 && m <= 240)) return; var a = answers(); a.bud = Math.round(m); save(); preload(); refreshSafety(); }

    /** Safety finished without a block: go on to the plan (needs gym and time; the select view disables its button until then). */
    function onDone() { if (missing().length) { refreshSafety(); return; } stage = 'plan'; var r = ctx.runner && ctx.runner(); if (r && r.rerender) r.rerender(); apply(); } // rerender: the panel reads the readiness that was just committed

    /** @param {string} id @param {boolean} on */
    function showId(id, on) { var el = $(id); if (el) el.hidden = !on; }
    function railHtml() {
      var rail = $('flow-rail'); if (!rail || !doc) return;
      var idx = Math.max(0, STEPS.map(function (s) { return s[0]; }).indexOf(stage));
      rail.textContent = '';
      var ol = h('ol', { class: 'rail', 'aria-label': 'Schritt ' + (idx + 1) + ' von 3: ' + STEPS[idx][1] }, STEPS.map(function (s, i) {
        var cls = i < idx ? 'done' : i === idx ? 'now' : 'next';
        return h('li', { class: cls, 'aria-current': i === idx ? 'step' : null }, [h('span', { class: 'plate', 'aria-hidden': 'true' }, i < idx ? '✓' : String(i + 1)), h('span', { class: 'rl' }, s[1])]);
      }));
      rail.appendChild(ol);
    }
    function nudge() {
      var n = $('flow-nudge'); var s = ctx.screens && ctx.screens(); if (!n || !doc) return;
      var txt = s && s.bodyDue ? s.bodyDue() : '';
      n.textContent = '';
      if (txt && tab === 'heute' && stage !== 'run') {
        n.hidden = false;
        n.appendChild(h('span', null, txt + ' '));
        n.appendChild(h('button', { type: 'button', onclick: function () { go('koerper'); } }, 'Körperpaket ausfüllen'));
      } else n.hidden = true;
    }
    function apply() {
      if (!doc) return;
      TABS.forEach(function (t) { showId('tab-' + t[0], t[0] === tab); });
      var nav = $('flow-nav');
      if (nav && nav.querySelectorAll) Array.prototype.forEach.call(nav.querySelectorAll('button'), function (/** @type {any} */ b) { var on = b.getAttribute('data-tab') === tab; if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
      if (running) stage = 'run';
      showId('safety-root', stage === 'before'); showId('runner-root', stage !== 'before'); showId('flow-rail', !running);
      var back = $('flow-back'); if (back) back.hidden = stage !== 'plan';
      if (doc.body && doc.body.classList) doc.body.classList.toggle('running', running);
      railHtml(); nudge();
      var sc = $('screens-root'); var slot = $('slot-' + tab);
      if (sc && slot && sc.parentNode !== slot) slot.appendChild(sc);
      var s = ctx.screens && ctx.screens(); if (s && s.showTab && tab !== 'heute') s.showTab(tab);
    }
    /** @param {string} t */
    function go(t) { if (!TABS.some(function (x) { return x[0] === t; })) return; tab = t; apply(); try { var w = g.window || g; if (w.scrollTo) w.scrollTo(0, 0); } catch { /* no window */ } }
    function backToBefore() { if (!running) { stage = 'before'; var s = ctx.safety && ctx.safety(); if (s && s.reopen) s.reopen(); apply(); } } // redraw from the stored result, not the stale nodes of the last view

    /** Runner reports each render: a started session switches Heute to the runner, a closed one back to step 1. */
    function onRunnerRender(/** @type {boolean} */ active) {
      var was = running; running = !!active;
      if (running) stage = 'run'; else if (was) stage = 'before';
      if (was !== running) apply();
    }

    var hooks = {
      safety: { extraSelect: extraSelect, missing: missing, onDone: onDone },
      runner: { onRender: onRunnerRender },
      screens: { externalNav: true },
      shot: { validateBody: function (/** @type {any} */ p) { var s = ctx.screens && ctx.screens(); return s && s.checkBody ? s.checkBody(p, null) : { errors: [] }; } }
    };

    /** After every module ran init: wire the nav, start the background preload, show the first screen. */
    function start() {
      var nav = $('flow-nav');
      if (nav && nav.querySelectorAll) Array.prototype.forEach.call(nav.querySelectorAll('button'), function (/** @type {any} */ b) { b.addEventListener('click', function () { go(b.getAttribute('data-tab')); }); });
      var back = $('flow-back'); if (back) back.addEventListener('click', backToBefore);
      var r = ctx.runner && ctx.runner(); if (r && r.isActive && r.isActive()) { running = true; stage = 'run'; if (r.rerender) r.rerender(); } // the runner rendered first, before TcSafety had loaded today's result: redraw a resumed session now that every module is up
      preload();
      apply();
      var P = g.TcPicker; // catalogue once per page in the background; the gym chips redraw from the Gyms sheet when it arrives
      if (P && P.load && typeof ctx.call === 'function') Promise.resolve(P.load(ctx)).then(function () {
        var d = /** @type {any} */ (g).document, ae = d && d.activeElement; // a late catalogue must not redraw under a focused text field (typed text and caret survive): redraw on blur
        if (ae && /^(INPUT|TEXTAREA|SELECT)$/i.test(String(ae.tagName || '')) && typeof ae.addEventListener === 'function') ae.addEventListener('blur', function () { refreshSafety(); }, { once: true });
        else refreshSafety();
      }, function () { /* offline: derived gym chips stay */ });
      if (typeof setInterval === 'function') { var t = /** @type {any} */ (setInterval(nudge, 4000)); if (t && typeof t.unref === 'function') t.unref(); }
    }
    /** A fresher bootstrap arrived: gym options and the plan inputs may have changed. */
    function onBootstrap() { preload(); refreshSafety(); }

    loadOutlook();
    return { hooks: hooks, start: start, gate: gate, missing: missing, answers: function () { return Object.assign({}, answers()); }, go: go, onBootstrap: onBootstrap, setGym: setGym, setBud: setBud, getStage: function () { return stage; }, getTab: function () { return tab; } };
  }

  return { init: init, LAYOUT: LAYOUT, TABS: TABS, logic: { gymLabel: gymLabel, gymOptions: gymOptions, dayCap: dayCap, budgetOptions: budgetOptions, missingOf: missingOf, applyOutlookDefaults: applyOutlookDefaults } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcFlow;
