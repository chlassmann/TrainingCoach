// @ts-check
/**
 * TcFlow: the screen flow of the app. Owns the bottom tab bar (Heute / Körper / Woche / Ausblick / Einstellungen) and the three steps of Heute:
 * 1 "Vor dem Training" (readiness via TcSafety + gym + time budget) -> 2 plan preview (TcRunner start card) -> 3 runner.
 *
 * Rules stay where they are: the safety gate (D7) is TcSafety + the single canStart() of Index.html, which now also asks gate() below;
 * the runner still decides replan/start. This module only orders the screens and feeds the runner its inputs:
 * the plan is loaded once gym and budget are known from explicit outlook entries or user answers, and re-asked on gym/time changes.
 *
 * E-2.2 part 2 (D130/D147, docs/webapp/specs/E-2.2-nl-input.md): an "Anweisung" button on the Heute and Woche panels opens the same
 * bottom sheet the runner has — text field + Senden -> api_nlInput -> class chip + German diff + Übernehmen/Ändern/Verwerfen.
 * The envelope mapping and opId shape are the runner's (TcRunner.logic); "Übernehmen" with a proposalId goes through
 * api_decideProposal, without one the change is picked up at the next plan refresh. The draft lives in ui state, never persisted.
 *
 * Contract: init(ctx) -> hooks {safety, runner, screens, shot} that Index merges into those modules' ctx; start() after all modules ran init.
 * ctx = { call?(fnName, ...args) (loads the form catalogue for the gym chips), $(id), lsGet, lsSet, isoToday(), bootstrap(), runner() -> TcRunner, safety() -> TcSafety, screens() -> TcScreens, doc?: Document }
 * DOM is touched only through ctx.doc / globalThis.document and only for ids that exist, so the logic runs under Node.
 */
var TcFlow = (function () {
  'use strict';
  var LS_ANS = 'tc.flow.answers.v2';
  // the runner owns the gym-id pattern and the "last used gym" key (exported once); resolved lazily because bundle load order is not guaranteed
  /** @returns {any} */
  function runnerMod() { var t = /** @type {any} */ (globalThis).TcRunner; return t || require('./runner.js'); }
  function gymRe() { return /** @type {RegExp} */ (runnerMod().GYM_RE); }
  var TABS = [['heute', 'Heute'], ['koerper', 'Körper'], ['woche', 'Woche'], ['ausblick', 'Ausblick'], ['einst', 'Darstellung'], ['trigger', 'Trigger'], ['llm', 'KI-Anbieter'], ['gyms', 'Gyms und Geräte'], ['regeln', 'Regeln'], ['param', 'Rechenparameter'], ['prinz', 'Prinzipien'], ['konfig', 'Konfiguration'], ['daten', 'Daten und Version']];
  /** Which static mount points belong to which tab (Index.html nests them accordingly; tests check both). */
  var LAYOUT = {
    heute: ['flow-rail', 'flow-nudge', 'safety-root', 'runner-root'],
    koerper: ['shot-root', 'screens-root'],
    woche: ['screens-root'],
    ausblick: ['screens-root'],
    einst: ['screens-root'],
    trigger: ['screens-root'],
    llm: ['screens-root'],
    gyms: ['screens-root'],
    regeln: ['screens-root'],
    param: ['screens-root'],
    prinz: ['screens-root'],
    konfig: ['screens-root'],
    daten: ['screens-root']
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
  /** @param {any} boot @param {string} iso yyyy-mm-dd @returns {number} the day's hard cap in minutes (params time.cap.* from the sheet; 0 = missing, no hard-coded 60/75) */
  function dayCap(boot, iso) {
    var p = (boot && boot.params) || {};
    var dow = new Date(iso + 'T12:00:00Z').getUTCDay();
    var cap = Number((dow === 0 || dow === 6) ? p['time.cap.weekend'] : p['time.cap.weekday']);
    return cap >= 10 && cap <= 240 ? cap : 0;
  }
  /** Time chips of the day status: the session duration is freely selectable 30–90 min in 15-min steps (the day cap from RuleParams only sets the default, never shrinks the selectable range). @param {any} boot @param {string} iso @returns {number[]} */
  function budgetOptions(boot, iso) {
    var max = Math.max(dayCap(boot, iso), 90); // at least the full 30–90 range, never above 90
    return [30, 45, 60, 75, 90].filter(function (m) { return m <= max; });
  }
  /** @param {{gym:string|null, bud:number|null}} a @returns {string[]} labels of the answers still open */
  function missingOf(a) { return (a && a.gym ? [] : ['Gym']).concat(a && a.bud ? [] : ['Zeit']); }

  var NL_NO_PROPOSAL_NOTE = 'Wird mit dem nächsten Plan-Refresh übernommen.'; // session-local answer without a proposal row: the next plan picks it up
  /**
   * E-2.2: context of api_nlInput from the flow's point of view. sessionId/exerciseId are omitted (not sent as '') when unknown.
   * @param {{sessionId?:string, exerciseId?:string, gymId:string, date:string}} o
   * @returns {{gymId:string, date:string, sessionId?:string, exerciseId?:string}}
   */
  function nlContext(o) {
    o = o || {};
    /** @type {{gymId:string, date:string, sessionId?:string, exerciseId?:string}} */ var c = { gymId: String(o.gymId || ''), date: String(o.date || '') };
    var sid = String(o.sessionId || '').trim(); if (sid) c.sessionId = sid;
    var eid = String(o.exerciseId || '').trim(); if (eid) c.exerciseId = eid;
    return c;
  }

  /**
   * E-10 prefill (D139): the OutlookDays row of the day is the DEFAULT for gym/minutes at session start; an explicit user
   * answer always wins (the row is never written back). Training=no is a display-only hint. Pure.
   * @param {{gym:string|null, bud:number|null}} ans explicit answers (null = not answered yet)
   * @param {any} dayRow OutlookDays row of today or null
   * @param {{lastGym:string, bootGym:string, cap:number}} _fb legacy fallbacks (ignored)
   * @returns {{gym:string|null, bud:number|null, noTraining:boolean, hint:string}}
   */
  function applyOutlookDefaults(ans, dayRow, _fb) {
    var isNo = !!(dayRow && String(dayRow.Training || '').toLowerCase() === 'no');
    var row = dayRow && !isNo ? dayRow : null;
    var gym = ans.gym || (row && row.Gym_ID ? String(row.Gym_ID) : '') || '';
    var rowMin = row && row.Time_Budget_Min !== '' && row.Time_Budget_Min != null ? Number(row.Time_Budget_Min) : 0;
    var bud = ans.bud || (rowMin >= 10 && rowMin <= 240 ? rowMin : null);
    var noTraining = isNo;
    var hint = noTraining ? 'Ausblick: heute kein Training — im Ausblick-Tab anpassen.' : (row && (row.Gym_ID || rowMin) ? 'Ausblick übernommen: ' + [row.Gym_ID ? gymLabel(String(row.Gym_ID)) : '', rowMin ? rowMin + ' Min' : ''].filter(Boolean).join(' · ') : '');
    return { gym: gym || null, bud: bud, noTraining: noTraining, hint: hint };
  }

  /**
   * Computes whether 1-click workout start is available and its exact parameters.
   * Fail-closed (D7): requires today's readiness & safety gate to be explicitly completed and clean
   * (no block, no painMode, no invented B2 default), no explicit rest day, and a known gym.
   * @param {{eff:{gym:string|null,bud:number|null,noTraining?:boolean}, lastGym:string, boot:any, safetyState:any, today:string, catalog?:any}} o
   * @returns {{available:boolean, reason?:string, gym:string, gymName:string, bud:number, sleep:string, energy:number, code:string, alreadySaved:boolean}}
   */
  function quickStartPlan(o) {
    var sf = o.safetyState || null;
    if (sf && (sf.blocked || sf.painMode)) return { available: false, reason: 'safety', gym: '', gymName: '', bud: 0, sleep: '', energy: 0, code: '', alreadySaved: false };
    var eff = o.eff || { gym: null, bud: null, noTraining: false };
    if (eff.noTraining) return { available: false, reason: 'rest_day', gym: '', gymName: '', bud: 0, sleep: '', energy: 0, code: '', alreadySaved: false };
    var m = sf && sf.date === o.today && sf.code ? /^([ABC])([123])/.exec(String(sf.code)) : null;
    if (!m) return { available: false, reason: 'readiness_required', gym: '', gymName: '', bud: 0, sleep: '', energy: 0, code: '', alreadySaved: false };
    var b = o.boot || null;
    var gym = String(eff.gym || o.lastGym || (b && b.session && b.session.gymId) || '').trim();
    if (!gymRe().test(gym)) return { available: false, reason: 'no_gym', gym: '', gymName: '', bud: 0, sleep: '', energy: 0, code: '', alreadySaved: false };
    var rawBud = eff.bud || (b && b.session && Number(b.session.timeBudgetMin)) || dayCap(b, o.today) || 60;
    var bud = rawBud >= 10 && rawBud <= 240 ? Math.round(rawBud) : 60;
    var sleep = m[1], energy = Number(m[2]), code = String(sf.code);
    var gOpts = gymOptions(b, o.lastGym || '', o.catalog || null);
    var match = gOpts.filter(function (x) { return x.id === gym; })[0];
    return { available: true, gym: gym, gymName: match ? match.label : gymLabel(gym), bud: bud, sleep: sleep, energy: energy, code: code, alreadySaved: true };
  }


  /**
   * Issue #124 (8): central pending feedback for submit-style buttons (button.ok / .primary / [data-busy]).
   * press(btn) sets aria-busy="true" (CSS: busy look + pointer-events none) until the shortest display time (minMs) is over
   * AND no tracked async call is in flight; track(promise) counts in-flight calls (wired around ctx.call / ctx.decide in Index.html).
   * A safety timer (maxMs) always releases. Chips, steppers and tabs are not touched (rapid taps must stay possible).
   * @param {{setTimeout?:Function, minMs?:number, maxMs?:number}} [o]
   */
  function createBusyTracker(o) {
    o = o || {};
    var st = o.setTimeout || setTimeout, minMs = o.minMs == null ? 350 : o.minMs, maxMs = o.maxMs == null ? 30000 : o.maxMs;
    var inflight = 0;
    /** @type {Array<{btn:any, minDone:boolean, n:number}>} */ var held = [];
    function release(/** @type {any} */ e) { try { e.btn.removeAttribute('aria-busy'); } catch { /* detached */ } }
    function sweep() {
      held = held.filter(function (e) {
        if (e.minDone && e.n === 0) { release(e); return false; }
        return true;
      });
    }
    /** @param {any} btn @returns {boolean} true when the button now shows busy */
    function press(btn) {
      if (!btn || !btn.getAttribute || !btn.setAttribute) return false;
      if (btn.getAttribute('aria-busy') === 'true' || btn.hasAttribute && btn.hasAttribute('disabled') || btn.getAttribute('role') === 'tab' || btn.getAttribute('data-nobusy') != null) return false;
      var cls = ' ' + String(btn.className || '') + ' ';
      if (!(/ (ok|primary) /.test(cls) || btn.getAttribute('data-busy') != null)) return false;
      btn.setAttribute('aria-busy', 'true');
      var e = { btn: btn, minDone: false, n: 0 }; // n = calls started after this press that are still running
      held.push(e);
      st(function () { e.minDone = true; sweep(); }, minMs);
      st(function () { var i = held.indexOf(e); if (i >= 0) { held.splice(i, 1); release(e); } }, maxMs); // only this button's own entry
      return true;
    }
    /** @param {any} p @returns {any} p unchanged (a rejection stays the caller's to handle) */
    function track(p) {
      inflight++;
      var mine = held.slice(); mine.forEach(function (e) { e.n++; });
      var done = function () { inflight = Math.max(0, inflight - 1); mine.forEach(function (e) { e.n = Math.max(0, e.n - 1); }); sweep(); };
      if (p && typeof p.then === 'function') p.then(done, done); else done();
      return p;
    }
    return { press: press, track: track, inflight: function () { return inflight; }, held: function () { return held.length; } };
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
    var paused = false; // a paused session: runner card stays on Heute, the app shell (menu, tabs) is usable
    var otherOpen = false;
    // the free gym-id input and its message live as long as the flow: refreshes re-attach them, so typed text and focus are not lost
    /** @type {any} */ var otherInp = null;
    /** @type {any} */ var otherMsg = null;

    var boot = function () { return ctx.bootstrap ? ctx.bootstrap() : null; };
    /** @type {any} E-10: today's OutlookDays row (null until loaded / when disabled) */
    var outlookDay = null, outlookLoaded = false;
    /** Loads today's outlook row (or reloads when force=true); prefill applies it as DEFAULT (explicit answers win). @param {boolean=} force */
    function loadOutlook(force) {
      if ((!force && outlookLoaded) || typeof ctx.call !== 'function') return;
      outlookLoaded = true;
      try {
        ctx.call('api_getOutlook', today(), today()).then(function (/** @type {any} */ env) {
          var next = (env && env.ok && env.data && Array.isArray(env.data.days) && env.data.days.length) ? env.data.days[0] : (env && env.ok ? null : outlookDay);
          var changed = JSON.stringify(next || null) !== JSON.stringify(outlookDay || null);
          outlookDay = next;
          if (outlookDay) preload();
          if (changed) refreshSafety();
        }).catch(function () { /* offline: no prefill */ });
      } catch { /* no call: no prefill */ }
    }
    function save() { try { ctx.lsSet(LS_ANS, JSON.stringify(ans)); } catch { /* storage blocked: answers live in memory only */ } }
    function answers() { if (ans.date !== today()) ans = { date: today(), gym: null, bud: null }; return ans; }
    /** Best available OutlookDays row for today: live TcOutlook memory (incl. unsaved Ausblick edits), else api_getOutlook, else bootstrap.outlookToday. */
    function outlookNow() {
      var O = g.TcOutlook;
      var live = O && typeof O.todayRow === 'function' ? O.todayRow(today()) : null;
      if (live) return live;
      if (outlookDay) return outlookDay;
      var b = boot();
      return (b && b.outlookToday) || null;
    }
    /** Explicit user answers merged with today's Ausblick defaults (explicit answers always win). */
    function effectiveAnswers() {
      var a = answers(); var b = boot();
      return applyOutlookDefaults({ gym: a.gym, bud: a.bud }, outlookNow(), { lastGym: lastGym(), bootGym: b && b.session && b.session.gymId ? String(b.session.gymId) : '', cap: dayCap(b, today()) });
    }
    /** @returns {string[]} */
    function missing() { return missingOf(effectiveAnswers()); }
    /** @returns {any} the form catalogue loaded so far (TcPicker), or null: gym chips fall back to the derivation from the bootstrap */
    function formCatalog() { var P = g.TcPicker; return P && P.get ? P.get() : null; }
    function lastGym() { try { return String(ctx.lsGet(runnerMod().GYM_KEY) || ''); } catch { return ''; } }
    /** Start gate part of the flow: gym and time must be answered (readiness and red flags are TcSafety's business, combined in Index canStart). @returns {{ok:boolean,msg:string}} */
    function gate() {
      var m = missing();
      return m.length ? { ok: false, msg: 'Bitte zuerst ' + m.join(' und ') + ' unter „Vor dem Training“ wählen.' } : { ok: true, msg: '' };
    }

    /** Ask the runner to plan only when explicit gym and budget are available. */
    function preload() {
      var r = ctx.runner && ctx.runner(); if (!r || !r.setPlanInput || (r.isActive && r.isActive())) return;
      var pre = effectiveAnswers();
      var gym = pre.gym || '';
      if (!gymRe().test(String(gym)) || !pre.bud) return;
      r.setPlanInput({ gymId: String(gym), timeBudgetMin: Number(pre.bud) });
    }

    // ---------------- DOM ----------------
    /** @param {string} tag @param {Record<string,any>|null} attrs @param {Array<any>|string} [kids] @returns {any} */
    function h(tag, attrs, kids) {
      var el = doc.createElement(tag); var a = attrs || {};
      Object.keys(a).forEach(function (k) {
        var v = a[k]; if (v == null || v === false) return;
        if (k === 'class') el.className = v; else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v); else if (k === 'value') el.value = v; else if (k === 'checked') el.checked = !!v; else if (k === 'open') el.open = !!v; else el.setAttribute(k, v === true ? '' : String(v));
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
      var b = boot(); var a = effectiveAnswers();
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
      var bOpts = budgetOptions(b, today());
      if (a.bud && bOpts.indexOf(Number(a.bud)) < 0) bOpts = bOpts.concat([Number(a.bud)]).sort(function (x, y) { return x - y; });
      nodes.push(chipGroup('Zeit', bOpts.map(function (m) { return { id: String(m), text: m + ' Min' }; }), a.bud ? String(a.bud) : null, function (id) { setBud(Number(id)); }));
      if (a.hint) nodes.push(h('p', { class: 'hint' }, a.hint));
      return nodes;
    }
    /** The free gym id is committed by a button (or Enter), not on blur: a blur/change refresh would replace the chip under the finger and eat the tap. */
    function commitOther() {
      var v = String(otherInp && otherInp.value || '').trim();
      if (!gymRe().test(v)) { if (otherMsg) otherMsg.textContent = 'Nur Buchstaben, Ziffern und - _ : . erlaubt (bis 64 Zeichen).'; return; }
      if (otherMsg) otherMsg.textContent = '';
      otherOpen = false; setGym(v);
    }
    /** @param {boolean} [adoptReadiness] */
    function refreshSafety(adoptReadiness) { var s = ctx.safety && ctx.safety(); if (s && s.refresh) s.refresh(adoptReadiness === true); renderQuickStart(); renderDetailsCards(); }
    /** @param {string} id */
    function setGym(id) { if (!gymRe().test(id)) return; var a = answers(); a.gym = id; save(); preload(); refreshSafety(); }
    /** @param {number} m */
    function setBud(m) { if (!(m >= 10 && m <= 240)) return; var a = answers(); a.bud = Math.round(m); save(); preload(); refreshSafety(); }

    /** Safety finished without a block: re-plan with the just committed readiness before showing the suggestion. @param {any} current */
    function onDone(current) {
      if (missing().length) { refreshSafety(); return; }
      stage = 'plan';
      var r = ctx.runner && ctx.runner(), a = effectiveAnswers();
      if (r && r.setPlanInput) r.setPlanInput({ gymId: String(a.gym || ''), timeBudgetMin: Number(a.bud), readiness: current && current.code ? String(current.code) : '' }, { force: true });
      if (r && r.rerender) r.rerender();
      apply();
    }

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
    var quickStartBusy = false;
    var foldOpen = { offline: false, preview: false };
    var lastDetailsSig = '';
    /** @returns {boolean} */
    function isOfflineNow() { return typeof ctx.isOffline === 'function' ? !!ctx.isOffline() : false; }
    /** @returns {boolean} */
    function isManualOfflineNow() { return typeof ctx.isManualOffline === 'function' ? !!ctx.isManualOffline() : false; }
    /** @returns {number} */
    function pendingCountNow() { return typeof ctx.queuePending === 'function' ? Number(ctx.queuePending() || 0) : 0; }
    /** @returns {any} */
    function ensureHojeSlot(id, beforeId) {
      if (!doc) return null;
      var host = $('tab-heute'); if (!host) return null;
      var existing = null;
      var kids = host.children;
      if (kids && kids.length) {
        for (var i = 0; i < kids.length; i++) {
          var c = kids[i];
          if (c && (c.id === id || (c.getAttribute && c.getAttribute('id') === id))) { existing = c; break; }
        }
      }
      if (existing) return existing;
      var node = h('div', { id: id });
      var ref = beforeId ? $(beforeId) : null;
      if (host.insertBefore && ref && ref.parentNode === host) host.insertBefore(node, ref);
      else host.appendChild(node);
      return node;
    }
    /** 1-click workout start for normal readiness: commits readiness + gym/budget and enters the runner immediately. */
    function runQuickStart() {
      if (quickStartBusy || running || paused) return;
      var sf = ctx.safety && ctx.safety();
      var r = ctx.runner && ctx.runner();
      if (!sf || !r) return;
      var plan = quickStartPlan({ eff: effectiveAnswers(), lastGym: lastGym(), boot: boot(), safetyState: sf.getState ? sf.getState() : null, today: today(), catalog: formCatalog() });
      if (!plan.available) return;
      var a = answers();
      a.gym = plan.gym; a.bud = plan.bud; save();
      var committed = sf.quickCommit ? sf.quickCommit({ sleep: plan.sleep, energy: plan.energy }) : { ok: false, state: null };
      if (!committed || !committed.ok) { refreshSafety(); return; }
      quickStartBusy = true;
      renderQuickStart();
      var goRunner = typeof r.quickStart === 'function'
        ? Promise.resolve(r.quickStart({ gymId: plan.gym, timeBudgetMin: plan.bud, readiness: committed.state && committed.state.code ? String(committed.state.code) : plan.code }))
        : Promise.resolve({ started: typeof r.start === 'function' ? !!r.start({ gymId: plan.gym, timeBudgetMin: plan.bud }) : false });
      goRunner.then(function (res) {
        quickStartBusy = false;
        if (res && res.needsReview && !running) { stage = 'plan'; apply(); return; }
        if (!(res && res.started) && !running) { stage = 'plan'; apply(); return; }
        renderQuickStart();
      }, function () {
        quickStartBusy = false;
        if (!running) { stage = 'plan'; apply(); }
      });
    }
    /** Renders the 1-click Schnellstart card above #safety-root when normal readiness start is safe and available. */
    function renderQuickStart() {
      var box = ensureHojeSlot('flow-quickstart', 'safety-root');
      if (!box || !doc) return;
      box.textContent = '';
      var sf = ctx.safety && ctx.safety();
      var plan = quickStartPlan({ eff: effectiveAnswers(), lastGym: lastGym(), boot: boot(), safetyState: sf && sf.getState ? sf.getState() : null, today: today(), catalog: formCatalog() });
      if (tab !== 'heute' || stage !== 'before' || running || paused || !plan.available) { box.hidden = true; return; }
      box.hidden = false;
      var off = isOfflineNow();
      var lbl = (off ? 'Offline-Schnellstart' : 'Schnellstart') + ' · ' + plan.code + ' · ' + plan.gymName + ' · ' + plan.bud + ' Min';
      var sub = plan.alreadySaved
        ? 'Bereitschaft ' + plan.code + ' übernommen – direkt ins Training'
        : 'Normale Bereitschaft (kein Warnzeichen) – direkt ins Training';
      var btn = h('button', { type: 'button', class: 'primary', id: 'flow-qs-btn', disabled: quickStartBusy ? 'disabled' : null, onclick: function () { runQuickStart(); } }, quickStartBusy ? 'Training startet …' : lbl);
      box.appendChild(h('div', { class: 'qs-card' }, [btn, h('p', { class: 'qs-sub' }, sub)]));
    }
    /** Renders collapsible detail cards on Heute: (1) Offline-Modus & Synchronisierung, (2) Tages-Vorschau & Kontext. */
    function renderDetailsCards() {
      var box = ensureHojeSlot('flow-details', 'bootstrapInfo');
      if (!box || !doc) return;
      if (tab !== 'heute' || running || paused) {
        if (lastDetailsSig !== 'hidden') { lastDetailsSig = 'hidden'; box.hidden = true; }
        return;
      }
      var off = isOfflineNow();
      var manOff = isManualOfflineNow();
      var pend = pendingCountNow();
      var b = boot();
      var sess = b && b.session;
      var exs = sess && Array.isArray(sess.exercises) ? sess.exercises : [];
      var eff = effectiveAnswers();
      var canSync = pend > 0 && !off && typeof ctx.syncNow === 'function';
      var sig = JSON.stringify({
        off: off, manOff: manOff, pend: pend, canSync: canSync,
        hasOffSwitch: typeof ctx.setOfflineMode === 'function',
        hint: eff.hint || '',
        sessType: sess ? String(sess.sessionType || sess.unitType || '') : '',
        sessGym: sess && sess.gymId ? String(sess.gymId) : '',
        sessMin: sess && sess.timeBudgetMin ? Math.round(Number(sess.timeBudgetMin)) : 0,
        exs: exs.map(function (/** @type {any} */ ex) {
          var nm = ex && ex.name ? String(ex.name) : (ex && Array.isArray(ex.parts) ? ex.parts.map(function (/** @type {any} */ pt) { return pt && pt.name ? String(pt.name) : ''; }).filter(Boolean).join(' + ') : 'Übung');
          var cnt = ex && Array.isArray(ex.sets) ? ex.sets.length : (ex && ex.rounds ? Number(ex.rounds) : 0);
          return [nm, cnt, !!(ex && Array.isArray(ex.parts))];
        })
      });
      if (sig === lastDetailsSig && box.childNodes && box.childNodes.length) {
        box.hidden = false;
        return;
      }
      lastDetailsSig = sig;
      box.textContent = '';
      box.hidden = false;
      var statusBadge = manOff ? 'Offline-Modus' : (off ? 'Keine Verbindung' : 'Online');
      var sumText = 'Offline-Modus & Synchronisierung · ' + statusBadge + (pend > 0 ? ' · ' + pend + ' offen' : '');
      var offBody = [];
      if (typeof ctx.setOfflineMode === 'function') {
        var chk = h('input', { type: 'checkbox', id: 'flow-offline-switch', checked: manOff, onchange: function (/** @type {any} */ ev) {
          var v = !!(ev && ev.target ? ev.target.checked : !manOff);
          ctx.setOfflineMode(v);
        } });
        offBody.push(h('label', { class: 'off-row' }, [chk, h('span', null, 'Offline-Modus (Training rein lokal protokollieren)')]));
      }
      var explain = manOff
        ? 'Aktiv: Sätze und Bereitschaft werden rein lokal gespeichert und erst nach dem Ausschalten übertragen.'
        : (off ? 'Gerät ohne Verbindung: Einträge bleiben lokal in der Warteschlange, bis wieder Empfang da ist.'
          : 'Online: Einträge werden automatisch übertragen. Bei schlechtem Empfang im Studio kannst du den Offline-Modus aktivieren.');
      offBody.push(h('p', { class: 'hint' }, explain));
      offBody.push(h('p', { class: 'hint', id: 'flow-queue-info' }, pend === 0 ? 'Alle Einträge sind synchronisiert.' : (pend === 1 ? '1 Eintrag wartet lokal auf Übertragung.' : pend + ' Einträge warten lokal auf Übertragung.')));
      if (canSync) {
        offBody.push(h('button', { type: 'button', id: 'flow-sync-btn', onclick: function () { Promise.resolve(ctx.syncNow()).then(function () { renderDetailsCards(); }, function () { renderDetailsCards(); }); } }, 'Jetzt übertragen'));
      }
      var detOff = h('details', { class: 'tc-fold', id: 'flow-fold-offline', open: foldOpen.offline, ontoggle: function (/** @type {any} */ ev) {
        foldOpen.offline = !!(ev && ev.target && typeof ev.target.open === 'boolean' ? ev.target.open : detOff.open);
      } }, [
        h('summary', { class: 'tc-fold-sum' }, sumText),
        h('div', { class: 'tc-fold-body' }, offBody)
      ]);
      box.appendChild(detOff);

      // Detail-Karte 2: Tages-Vorschau & Kontext (collapsible)
      var prevSum = 'Tages-Vorschau & Kontext · ' + (exs.length ? (String(sess.sessionType || sess.unitType || 'Einheit') + ' (' + exs.length + ' Übungen)') : 'Kein Plan zwischengespeichert');
      var prevBody = [];
      if (eff.hint) prevBody.push(h('p', { class: 'hint' }, eff.hint));
      if (exs.length) {
        prevBody.push(h('p', { class: 'hint' }, 'Gespeicherter Plan: ' + String(sess.sessionType || sess.unitType || 'Einheit') + (sess.gymId ? ' · ' + gymLabel(String(sess.gymId)) : '') + (sess.timeBudgetMin ? ' · ' + Math.round(Number(sess.timeBudgetMin)) + ' Min' : '')));
        var ol = h('ol', { class: 'fold-list' }, exs.map(function (/** @type {any} */ ex) {
          var nm = ex && ex.name ? String(ex.name) : (ex && Array.isArray(ex.parts) ? ex.parts.map(function (/** @type {any} */ pt) { return pt && pt.name ? String(pt.name) : ''; }).filter(Boolean).join(' + ') : 'Übung');
          var cnt = ex && Array.isArray(ex.sets) ? ex.sets.length : (ex && ex.rounds ? Number(ex.rounds) : 0);
          return h('li', null, nm + (cnt ? ' (' + cnt + (ex && Array.isArray(ex.parts) ? ' Runden' : ' Sätze') + ')' : ''));
        }));
        prevBody.push(ol);
      } else {
        prevBody.push(h('p', { class: 'hint' }, 'Noch kein Tagesplan zwischengespeichert – im Training kannst du Übungen jederzeit frei hinzufügen.'));
      }
      var detPrev = h('details', { class: 'tc-fold', id: 'flow-fold-preview', open: foldOpen.preview, ontoggle: function (/** @type {any} */ ev) {
        foldOpen.preview = !!(ev && ev.target && typeof ev.target.open === 'boolean' ? ev.target.open : detPrev.open);
      } }, [
        h('summary', { class: 'tc-fold-sum' }, prevSum),
        h('div', { class: 'tc-fold-body' }, prevBody)
      ]);
      box.appendChild(detPrev);
    }
    function apply() {
      if (!doc) return;
      TABS.forEach(function (t) { showId('tab-' + t[0], t[0] === tab); });
      var nav = $('flow-nav');
      if (nav && nav.querySelectorAll) Array.prototype.forEach.call(nav.querySelectorAll('button'), function (/** @type {any} */ b) { var on = b.getAttribute('data-tab') === tab; b.setAttribute('aria-selected', on ? 'true' : 'false'); b.setAttribute('tabindex', on ? '0' : '-1'); });
      var ml = $('flow-menu-label'); var cur = TABS.filter(function (x) { return x[0] === tab; })[0]; if (ml && cur) ml.textContent = cur[1]; // the burger names the open area
      if (running || paused) stage = 'run';
      showId('safety-root', stage === 'before'); showId('runner-root', stage !== 'before'); showId('flow-rail', !running && !paused);
      var back = $('flow-back'); if (back) back.hidden = stage !== 'plan';
      if (doc.body && doc.body.classList) doc.body.classList.toggle('running', running);
      railHtml(); nudge(); renderQuickStart(); renderDetailsCards();
      var sc = $('screens-root'); var slot = $('slot-' + tab);
      if (sc && slot && sc.parentNode !== slot) slot.appendChild(sc);
      var s = ctx.screens && ctx.screens(); if (s && s.showTab && tab !== 'heute') s.showTab(tab);
      // E-2.2: the Anweisung entry lives on Heute (hidden while the runner owns the screen) and on Woche
      var bH = ensureNlBar('tab-heute'); if (bH) bH.hidden = !(tab === 'heute' && !running);
      var bW = ensureNlBar('slot-woche'); if (bW) bW.hidden = tab !== 'woche';
      renderNl();
    }
    /** @param {string} t */
    function go(t) {
      if (!TABS.some(function (x) { return x[0] === t; })) return;
      var prev = tab;
      tab = t;
      if (tab === 'heute' && prev !== 'heute') { loadOutlook(true); preload(); refreshSafety(); }
      apply();
      try { var w = g.window || g; if (w.scrollTo) w.scrollTo(0, 0); } catch { /* no window */ }
    }
    function backToBefore() { if (!running) { stage = 'before'; var s = ctx.safety && ctx.safety(); if (s && s.reopen) s.reopen(); apply(); } } // redraw from the stored result, not the stale nodes of the last view

    /** Runner reports each render: a started session switches Heute to the runner, a closed one back to step 1. */
    function onRunnerRender(/** @type {boolean} */ active, /** @type {boolean=} */ isPaused) {
      var was = running, wasPaused = paused; running = !!active; paused = !running && !!isPaused;
      if (running || paused) stage = 'run'; else if (was || wasPaused) stage = 'before';
      if (was !== running || wasPaused !== paused) apply();
    }

    // ---------------- E-2.2 part 2: NL "Anweisung" entry outside the runner (Heute/Woche) ----------------
    // Same sheet UX as the runner: button -> bottom sheet -> api_nlInput -> chip + diff + Übernehmen/Ändern/Verwerfen.
    // Envelope mapping, class chips and the opId shape come from the runner (TcRunner.logic), so both entries behave identically.
    var RUNNER_STATE_KEY = 'tc.runner.v1'; // owned by runner.js; read-only here
    /** @type {{open:boolean, draft:string, seq:number, note:string, nl:{busy:boolean, opId?:string, res:any, err:string, safety:string}|null}} */
    var uiNl = { open: false, draft: '', seq: 0, note: '', nl: null };
    /** @type {any} */ var nlSheetEl = null;
    /** @type {any} */ var nlText = null;
    /** @type {any} */ var nlSendBtn = null;
    /** @type {any} */ var nlStatus = null;
    /** @type {any} */ var nlRes = null;
    /** @type {Record<string,any>} */ var nlBars = {};
    var nlCssDone = false;
    var NL_CSS = '.flownl-sheet{position:fixed;top:var(--tc-vvt,0px);left:0;right:0;height:var(--tc-vvh,100%);background:rgba(16,20,24,.6);display:flex;align-items:flex-end;z-index:60}' + /* z-index above the tab bar (50): the Absenden row must stay tappable, not hide behind the nav */
      '.flownl-sheet{overflow-y:auto}.flownl-sheet .in{background:var(--card);color:var(--ink);width:100%;border-radius:8px 8px 0 0;padding:var(--tc-card-pad);padding-bottom:calc(var(--tc-card-pad) + env(safe-area-inset-bottom, 0px));max-height:92%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;display:flex;flex-direction:column}' +
      '.flownl-sheet .row{display:flex;align-items:center;gap:var(--tc-gap)}.flownl-sheet .sp{flex:1}.flownl-sheet h2{margin:0}' +
      '.flownl-sheet textarea{width:100%;min-height:72px;max-height:28vh;font:inherit;padding:var(--tc-btn-pad);border:1.5px solid var(--ctl-border);border-radius:var(--tc-radius);background:var(--field-bg);color:var(--ink);margin:var(--tc-gap) 0;flex:0 1 auto;resize:vertical}' +
      '.flownl-sheet .nlstatus{margin:2px 0 0;min-height:1.2em}.flownl-sheet .nlstatus.err{color:var(--red);font-weight:600}' +
      '.flownl-sheet .acts{display:flex;gap:var(--tc-gap);margin-top:var(--tc-gap);position:sticky;bottom:0;background:var(--card);padding:var(--tc-gap) 0 6px}.flownl-sheet .acts button{flex:1;min-height:var(--tc-btn-min);margin:0}' +
      '.flownl-sheet .ok{background:var(--plate);color:var(--plate-ink);border:2px solid var(--ink);font-weight:700}' +
      '.flownl-sheet .badge{font-size:var(--tc-font-xs);font-weight:700;border-radius:var(--tc-radius);padding:2px 8px;background:var(--amber-bg);color:var(--amber);border:1px solid var(--amber)}' +
      '.flownl-sheet .nlrow{margin:var(--tc-gap) 0 4px}.flownl-sheet ol.plist{margin:var(--tc-gap) 0;padding-left:22px}' +
      '.flownl-sheet .note{border-radius:var(--tc-radius);padding:var(--tc-card-pad);margin:var(--tc-gap) 0;font-size:var(--tc-font-sm);background:var(--amber-bg);border:1px solid var(--amber)}' +
      '.flownl-sheet .note.err{background:var(--banner-bg);border-color:var(--red)}';
    /** @returns {any} the runner's pure NL logic (envelope mapping, class chips, opId) */
    function nlLogic() { return runnerMod().logic; }
    /** @returns {string} sessionId of today's open runner session (read from the runner's persisted state), '' when none */
    function nlSessionId() {
      try {
        var raw = ctx.lsGet(RUNNER_STATE_KEY); var s = raw && JSON.parse(raw);
        if (s && s.sessionId && s.date === today()) return String(s.sessionId);
      } catch { /* no readable session state */ }
      return '';
    }
    /** @returns {string} opId base: the open session, else a flow marker for the day (opId shape nl-<sessionId>-<seq>-<rand>) */
    function nlOpBase() { return nlSessionId() || ('flow' + today().replace(/-/g, '')); }
    /** @returns {{gymId:string, date:string, sessionId?:string, exerciseId?:string}} context of api_nlInput: sessionId when a session of today is open, exerciseId when the plan makes one obvious */
    function nlContextNow() {
      var b = boot(); var a = effectiveAnswers();
      var gym = a.gym || (b && b.session && b.session.gymId ? String(b.session.gymId) : '') || lastGym();
      var exs = b && b.session && b.session.exercises;
      var ex = exs && exs[0] && exs[0].exerciseId ? String(exs[0].exerciseId) : '';
      return nlContext({ sessionId: nlSessionId(), exerciseId: ex, gymId: gym, date: today() });
    }
    /** Creates the sheet DOM once (the textarea node persists, so a re-render never loses typed text or focus). */
    function ensureNlDom() {
      if (!doc || !doc.body) return;
      if (!nlCssDone) { nlCssDone = true; doc.body.appendChild(h('style', { id: 'flow-nl-css' }, NL_CSS)); }
      if (nlSheetEl) return;
      nlText = h('textarea', { id: 'flow-nltext', rows: '3', placeholder: 'z. B. Kombiniere Bizeps mit Waden', 'aria-label': 'Anweisung (ein Satz, deutsch)' });
      nlText.addEventListener('input', function (/** @type {any} */ ev) { uiNl.draft = String(ev && ev.target && ev.target.value != null ? ev.target.value : (nlText ? nlText.value : '')); if (nlStatus) { nlStatus.textContent = nlStatusText(); nlStatus.className = 'muted nlstatus' + (uiNl.nl && (uiNl.nl.err || uiNl.nl.safety) ? ' err' : ''); } });
      nlText.addEventListener('focus', function () { setTimeout(function () { if (nlSendBtn && typeof nlSendBtn.scrollIntoView === 'function') nlSendBtn.scrollIntoView({ block: 'nearest' }); }, 300); }); // keyboard opening: keep the send button in view
      nlSendBtn = h('button', { type: 'button', class: 'ok', id: 'flow-nlsend' }, 'Absenden');
      nlSendBtn.addEventListener('click', function () { nlSend(); });
      nlStatus = h('p', { class: 'muted nlstatus', id: 'flow-nlstatus', role: 'status' }, ''); // persistent status line: idle hint, busy, error/safety, received
      nlRes = h('div', { id: 'flow-nlres' });
      var closeBtn = h('button', { type: 'button' }, 'Schließen');
      closeBtn.addEventListener('click', function () { nlClose(); });
      nlSheetEl = h('div', { class: 'flownl-sheet', id: 'flow-nl-sheet', role: 'dialog', 'aria-label': 'Anweisung' },
        [h('div', { class: 'in', role: 'alertdialog' }, [
          h('div', { class: 'row' }, [h('h2', null, 'Anweisung'), h('span', { class: 'sp' }), closeBtn]),
          h('label', { class: 'muted', for: 'flow-nltext' }, 'Anweisung (ein Satz, deutsch)'),
          nlText,
          nlStatus,
          h('div', { class: 'acts' }, [nlSendBtn]),
          nlRes
        ])]);
      nlSheetEl.hidden = true;
      doc.body.appendChild(nlSheetEl);
    }
    /** Text of the persistent status line under the textarea: idle hint -> busy -> error/safety -> received. */
    function nlStatusText() {
      var nl = uiNl.nl;
      if (nl && nl.busy) return 'Wird gesendet und verarbeitet …';
      if (nl && nl.err) return nl.err;
      if (nl && nl.safety) return nl.safety;
      if (nl && nl.res) return 'Anweisung empfangen – Vorschlag unten prüfen.';
      return String(uiNl.draft || '').trim() ? 'Bereit zum Senden.' : '';
    }
    /** Redraws the sheet content from uiNl (draft written back into the persistent textarea; never persisted). */
    function renderNl() {
      if (!doc) return;
      ensureNlDom();
      if (!nlSheetEl) return;
      nlSheetEl.hidden = !uiNl.open;
      if (!uiNl.open) return;
      if (nlText.value !== uiNl.draft) nlText.value = uiNl.draft;
      var nl = uiNl.nl;
      var busy = !!(nl && nl.busy);
      if (busy) nlSendBtn.setAttribute('disabled', ''); else nlSendBtn.removeAttribute('disabled');
      // one persistent status line under the field (role=status): idle hint -> busy -> error/safety -> received
      nlStatus.textContent = nlStatusText();
      nlStatus.className = 'muted nlstatus' + ((nl && (nl.err || nl.safety)) ? ' err' : '');
      nlRes.textContent = '';
      if (!nl) return;
      if (nl.safety) { // safety short-circuit: message only, the only action is Verwerfen (the runner behaves the same)
        nlRes.appendChild(h('div', { class: 'note err', id: 'flow-nlmsg' }, nl.safety));
        nlRes.appendChild(h('div', { class: 'acts' }, [h('button', { type: 'button', onclick: function () { nlDiscard(); } }, 'Verwerfen')]));
        return;
      }
      if (nl.err) return; // TIMEOUT etc.: the status line above carries the message, the text stays in the field
      var r = nl.res; if (!r) return;
      nlRes.appendChild(h('div', { class: 'nlrow' }, [h('span', { class: 'badge', id: 'flow-nlchip' }, nlLogic().nlClassDe(r.class))]));
      if (r.question) { // one clarifying question replaces Übernehmen and the list (the diff line IS the question); Ändern/Verwerfen keep the sheet closable
        nlRes.appendChild(h('div', { class: 'note', id: 'flow-nlquestion' }, r.question));
        nlRes.appendChild(h('div', { class: 'acts' }, [h('button', { type: 'button', onclick: function () { nlEdit(); } }, 'Ändern'), h('button', { type: 'button', onclick: function () { nlDiscard(); } }, 'Verwerfen')]));
        return;
      }
      nlRes.appendChild(h('ol', { class: 'plist' }, (r.diff || []).map(function (/** @type {any} */ l) { return h('li', null, String(l)); })));
      if (uiNl.note) nlRes.appendChild(h('div', { class: 'note', id: 'flow-nlnote' }, uiNl.note));
      nlRes.appendChild(h('div', { class: 'acts' }, [
        h('button', { type: 'button', class: 'ok', onclick: function () { nlAccept(); } }, 'Übernehmen'),
        h('button', { type: 'button', onclick: function () { nlEdit(); } }, 'Ändern'),
        h('button', { type: 'button', onclick: function () { nlDiscard(); } }, 'Verwerfen')
      ]));
    }
    /**
     * E-2.2 step 2: send the draft to api_nlInput with the configured budget (Config nl_budget_ms + overhead via bootstrap.nlBudgetMs).
     * TIMEOUT/network shows "Gerade nicht verfügbar, später erneut", other codes show their code; the text is kept either way
     * (uiNl.draft untouched; no local guess, D29). Safety shows the
     * safety message; the caller never issues a further call on safety.
     */
    function nlSend() {
      if (typeof ctx.call !== 'function') return;
      var text = String(uiNl.draft || '').trim();
      if (!text) { uiNl.nl = { busy: false, res: null, err: 'Bitte eine Anweisung eingeben.', safety: '' }; renderNl(); return; }
      var L = nlLogic();
      var opId = L.nlOpId(nlOpBase(), ++uiNl.seq, Math.random);
      uiNl.nl = { busy: true, opId: opId, res: null, err: '', safety: '' };
      uiNl.note = '';
      renderNl();
      var timedOut = false;
      var L0 = nlLogic();
      var budget = new Promise(function (res) { var t = setTimeout(function () { timedOut = true; res(null); }, L0.nlBudgetMs(ctx.bootstrap && ctx.bootstrap())); if (t && /** @type {any} */ (t).unref) /** @type {any} */ (t).unref(); });
      Promise.race([Promise.resolve(ctx.call('api_nlInput', opId, text, nlContextNow())).catch(function () { return null; }), budget]).then(function (/** @type {any} */ env) {
        var hh = L.nlHandleEnv(timedOut ? null : env);
        var cur = uiNl.nl || { opId: opId };
        if (hh.kind === 'ok') hh.res.opId = cur.opId || opId;
        uiNl.nl = { busy: false, opId: cur.opId || opId, res: hh.kind === 'ok' ? hh.res : null, err: hh.kind === 'err' ? hh.msg : '', safety: hh.kind === 'safety' ? hh.msg : '' };
        if (hh.kind === 'err' && typeof ctx.notify === 'function') ctx.notify(hh.msg, 'err'); // pop-up notification app-wide
        if (hh.kind === 'safety' && typeof ctx.notify === 'function') ctx.notify(hh.msg, 'err');
        renderNl();
      });
    }
    /**
     * E-2.2 step 4: "Übernehmen". With a proposalId -> api_decideProposal (FN-13), baseRev = 1 (the fresh PR_NL_ row). Without a
     * proposalId (session-local) there is no flow-side plan-edit op, so nothing is applied here: the note says the next plan
     * refresh picks it up (no new server endpoint invented).
     */
    function nlAccept() {
      var nl = uiNl.nl;
      if (!nl || nl.busy) return;
      var r = nl.res; if (!r) return;
      var L = nlLogic();
      if (!r.proposalId) { uiNl.note = NL_NO_PROPOSAL_NOTE; renderNl(); return; }
      if (typeof ctx.decide !== 'function') return;
      var opId0 = nl.opId;
      uiNl.nl = Object.assign({}, nl, { busy: true, err: '' });
      uiNl.note = '';
      renderNl();
      Promise.resolve(ctx.decide(r.proposalId, 'accept', r.baseRev != null ? r.baseRev : 1)).then(function (/** @type {any} */ env) {
        if (env && env.ok) { uiNl.open = false; uiNl.nl = null; uiNl.draft = ''; uiNl.note = ''; renderNl(); return; }
        uiNl.nl = { busy: false, opId: opId0, res: r, err: (env && env.err && env.err.msg) || L.NL_UNAVAILABLE, safety: '' };
        renderNl();
      }, function () {
        uiNl.nl = { busy: false, opId: opId0, res: r, err: L.NL_UNAVAILABLE, safety: '' };
        renderNl();
      });
    }
    /** "Ändern": clear the result, keep the text in the field — Senden resends. */
    function nlEdit() { var nl = uiNl.nl; uiNl.nl = nl ? { busy: false, opId: nl.opId, res: null, err: '', safety: '' } : null; uiNl.note = ''; renderNl(); }
    /** "Verwerfen": close the sheet AND clear the draft. */
    function nlDiscard() { uiNl.open = false; uiNl.nl = null; uiNl.draft = ''; uiNl.note = ''; renderNl(); }
    /** "Schließen": close the sheet, keep the draft for the next open. */
    function nlClose() { uiNl.open = false; renderNl(); }
    function nlOpen() { uiNl.open = true; renderNl(); }
    /** @param {string} hostId @returns {any} the "Anweisung" bar inside the host panel (created once, moved by apply via hidden) */
    function ensureNlBar(hostId) {
      if (!doc) return null;
      if (nlBars[hostId]) return nlBars[hostId];
      var host = $(hostId); if (!host) return null;
      var bar = h('div', { id: 'flow-nl', class: 'flow-nl' }, [h('button', { type: 'button', id: 'flow-nlbtn-' + hostId, onclick: function () { nlOpen(); } }, 'Anweisung')]);
      if (host.insertBefore && host.firstChild) host.insertBefore(bar, host.firstChild); else host.appendChild(bar);
      nlBars[hostId] = bar;
      return bar;
    }

    var hooks = {
      safety: { extraSelect: extraSelect, missing: missing, onDone: onDone, onRemoteRestore: function () { var r = ctx.runner && ctx.runner(); if (r && r.rerender) r.rerender(); } }, // readiness checked in on another device
      runner: { onRender: onRunnerRender },
      screens: { externalNav: true },
      shot: { validateBody: function (/** @type {any} */ p) { var s = ctx.screens && ctx.screens(); return s && s.checkBody ? s.checkBody(p, null) : { errors: [] }; } }
    };

    // Burger menu (31.12.2026): the tablist opens as a panel from the top bar; Esc, backdrop tap or a choice closes it.
    var menuOpen = false;
    /** @param {boolean} open @param {boolean} returnFocus */
    function setMenu(open, returnFocus) {
      menuOpen = !!open;
      if (!doc) return;
      if (doc.body && doc.body.classList) doc.body.classList.toggle('menu-open', menuOpen);
      var mb = $('flow-menu-btn'); var bd = $('flow-backdrop'); var nav = $('flow-nav');
      if (mb) { mb.setAttribute('aria-expanded', menuOpen ? 'true' : 'false'); mb.setAttribute('aria-label', menuOpen ? 'Menü schließen' : 'Menü öffnen'); }
      if (bd) bd.hidden = !menuOpen;
      if (menuOpen && mb && nav && typeof mb.getBoundingClientRect === 'function' && nav.style) { var r = mb.getBoundingClientRect(); var hdr = mb.parentNode && mb.parentNode.getBoundingClientRect ? mb.parentNode.getBoundingClientRect() : r; nav.style.setProperty('--tc-menu-top', Math.round(hdr.bottom) + 'px'); }
      if (menuOpen && nav && nav.querySelector) { var sel = nav.querySelector('button[aria-selected="true"]'); if (sel && typeof sel.focus === 'function') sel.focus(); }
      else if (!menuOpen && returnFocus && mb && typeof mb.focus === 'function') mb.focus();
    }

    /** After every module ran init: wire the nav, start the background preload, show the first screen. */
    function start() {
      var nav = $('flow-nav');
      if (nav && nav.querySelectorAll) {
        var navButtons = Array.prototype.slice.call(nav.querySelectorAll('button'));
        navButtons.forEach(function (/** @type {any} */ b) { b.addEventListener('click', function () { go(b.getAttribute('data-tab')); setMenu(false, true); }); });
        // WP8 review F1: ARIA tabs pattern keyboard interaction — ArrowLeft/ArrowRight move between tabs,
        // Home/End jump to first/last. Roving tabindex (set in apply()) keeps only the active tab tabbable.
        nav.addEventListener('keydown', function (/** @type {any} */ ev) {
          var key = ev && ev.key;
          if (key === 'Escape') { ev.preventDefault(); setMenu(false, true); return; }
          if (key === 'ArrowUp') key = 'ArrowLeft'; else if (key === 'ArrowDown') key = 'ArrowRight'; // vertical menu: up/down move like left/right
          if (key !== 'ArrowLeft' && key !== 'ArrowRight' && key !== 'Home' && key !== 'End') return;
          var current = navButtons.findIndex(function (/** @type {any} */ b) { return b.getAttribute('data-tab') === tab; });
          if (current < 0) current = 0;
          var next = key === 'Home' ? 0 : key === 'End' ? navButtons.length - 1
            : key === 'ArrowLeft' ? (current - 1 + navButtons.length) % navButtons.length
            : (current + 1) % navButtons.length;
          ev.preventDefault();
          var target = navButtons[next];
          go(target.getAttribute('data-tab'));
          if (target && typeof target.focus === 'function') target.focus();
        });
      }
      var mb = $('flow-menu-btn'); if (mb && mb.addEventListener) mb.addEventListener('click', function () { setMenu(!menuOpen, false); });
      var bd = $('flow-backdrop'); if (bd && bd.addEventListener) bd.addEventListener('click', function () { setMenu(false, true); });
      if (doc && typeof doc.addEventListener === 'function') doc.addEventListener('keydown', function (/** @type {any} */ ev) { if (menuOpen && ev && ev.key === 'Escape') { if (typeof ev.preventDefault === 'function') ev.preventDefault(); setMenu(false, true); } });
      var back = $('flow-back'); if (back) back.addEventListener('click', backToBefore);
      var r = ctx.runner && ctx.runner(); if (r && r.isActive && r.isActive()) { running = true; stage = 'run'; if (r.rerender) r.rerender(); } else if (r && r.isPaused && r.isPaused()) { paused = true; stage = 'run'; apply(); } // the runner rendered first, before TcSafety had loaded today's result: redraw a resumed session now that every module is up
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
    /** A fresher bootstrap arrived: gym options and the plan inputs may have changed. @param {boolean} [adoptReadiness] */
    function onBootstrap(adoptReadiness) { preload(); refreshSafety(adoptReadiness !== false); }
    function onOfflineChange() { renderQuickStart(); renderDetailsCards(); }
    function onQueueChange() { renderDetailsCards(); }

    loadOutlook();
    return { hooks: hooks, start: start, setMenu: setMenu, isMenuOpen: function () { return menuOpen; }, gate: gate, missing: missing, answers: function () { return Object.assign({}, answers()); }, go: go, onBootstrap: onBootstrap, onOfflineChange: onOfflineChange, onQueueChange: onQueueChange, setGym: setGym, setBud: setBud, getStage: function () { return stage; }, getTab: function () { return tab; },
      __test: {} };
  }

  return { init: init, createBusyTracker: createBusyTracker, LAYOUT: LAYOUT, TABS: TABS, logic: { gymLabel: gymLabel, gymOptions: gymOptions, dayCap: dayCap, budgetOptions: budgetOptions, missingOf: missingOf, applyOutlookDefaults: applyOutlookDefaults, quickStartPlan: quickStartPlan,
    nlContext: nlContext, NL_NO_PROPOSAL_NOTE: NL_NO_PROPOSAL_NOTE,
    // the envelope mapping / chip labels / opId shape are the runner's, so the flow entry and the runner sheet behave identically
    nlHandleEnv: function (/** @type {any} */ env) { return runnerMod().logic.nlHandleEnv(env); },
    nlClassDe: function (/** @type {string} */ cls) { return runnerMod().logic.nlClassDe(cls); },
    nlOpId: function (/** @type {string} */ sessionId, /** @type {number} */ n, /** @type {()=>number} */ random) { return runnerMod().logic.nlOpId(sessionId, n, random); } } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcFlow;
