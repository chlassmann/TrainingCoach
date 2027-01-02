// @ts-check
/**
 * TcSafety (MIG-33, D7, D62-D64, SCR-02): readiness entry plus the fixed-text safety flow.
 * ctx = { queue, kick(), $(id), banner(id,text), lsGet, lsSet, isoToday(), call(fnName, ...args) -> Promise<envelope>,
 *         bootstrap() -> last bootstrap envelope data or null, root: HTMLElement mount point <div id="safety-root"> }.
 *
 * Decisions come ONLY from Rules.safetyGate / Rules.applyReadiness (single implementation, D67). This file holds fixed German texts,
 * the question flow and the op payload; it never calls an LLM. The only LLM-reachable branch is `pain_free_variants`; code that wants
 * to use it subscribes with TcSafety.onNoWarning(cb) (hook only, nothing is called here).
 * Public: init, onNoWarning, onEvent, checkText, getState, getEvents, evaluate (pure), buildOpPayload (pure), TEXTS.
 * Events (decision, override, resolved, text_flag) are kept on the device in localStorage tc.safety.events.v1 (last 200); there is no server op for them yet.
 */
var TcSafety = (function () {
  'use strict';

  var RED_KEYS = ['chest_pain', 'syncope', 'dyspnea', 'dizziness', 'fever_infection'];
  var MSK_KEYS = ['trauma', 'swelling', 'instability', 'locking', 'function_loss', 'worsening_or_unclear'];
  var REGIONS = ['Nacken', 'Schulter', 'Ellbogen', 'Handgelenk', 'Rücken', 'Hüfte', 'Knie', 'Sprunggelenk', 'Sonstiges'];
  var STATE_KEY = 'tc.safety.v1';
  var EVENTS_KEY = 'tc.safety.events.v1';
  var EVENTS_CAP = 200;

  /** Fixed German texts (D7, D33). No generation, no templates fed by user input. */
  var TEXTS = {
    red: {
      chest_pain: 'Brustschmerz oder Brustdruck: sofort ärztliche Hilfe, im Notfall 112 wählen.',
      syncope: 'Ohnmacht oder Beinahe-Ohnmacht: noch heute ärztlich abklären lassen, bei erneuten Beschwerden 112 wählen.',
      dyspnea: 'Ungewöhnliche Atemnot: sofort ärztliche Hilfe, im Notfall 112 wählen.',
      dizziness: 'Schwindel: ärztlich abklären lassen, zeitnah (heute oder morgen); bei Verschlechterung sofort ärztliche Hilfe.',
      fever_infection: 'Fieber oder akuter Infekt: auskurieren, nicht trainieren; ärztlich abklären lassen, wenn es nicht innerhalb weniger Tage besser wird oder du dich deutlich krank fühlst.'
    },
    redGeneric: 'In deinem Text steht ein Warnzeichen (z. B. Brustschmerz, Ohnmacht, Atemnot, Schwindel, Fieber). Bitte ärztlich abklären lassen, bei akuten Beschwerden 112.',
    redTitle: 'Stopp: heute kein Training',
    redBody: 'Kein Training und keine Progression, bis ein Arzt oder eine Ärztin das abgeklärt hat. Das ist keine Diagnose, nur die Sicherheitsregel.',
    mskTitle: 'Abklärung vor Belastung',
    mskBody: 'Mindestens ein Warnzeichen trifft zu. Bitte lass die Beschwerde fachlich abklären (Arzt, Ärztin oder Physiotherapie), bevor du die Region belastest. Kein Training dieser Region und keine Progression, bis das geklärt ist. Das ist keine Diagnose.',
    painTitle: 'Nur schmerzfreie Varianten',
    painBody: 'Kein Warnzeichen genannt. Heute nur Übungen und Varianten, die vollständig schmerzfrei sind, ohne Progression (keine Laststeigerung). Bei Schmerz sofort abbrechen und die Variante wechseln. Wird es schlimmer, melde dich hier erneut mit "!".',
    okOverridden: 'Fehlklick bestätigt und lokal auf diesem Gerät vermerkt. Plan wie geplant.',
    needsAnswers: 'Bitte zuerst die Sicherheitsfragen beantworten.',
    readiness: {
      asPlanned: 'Plan wie geplant.',
      noTopSetIncrease: 'Top-Set heute nicht steigern.',
      dropSet: 'Heute einen Satz weniger je Übung, Last halten.'
    },
    redQ: {
      title: 'Sicherheitsfragen 1/2: Warnzeichen heute?',
      chest_pain: 'Brustschmerz oder Brustdruck?',
      syncope: 'Ohnmacht oder Beinahe-Ohnmacht?',
      dyspnea: 'Ungewöhnliche Atemnot?',
      dizziness: 'Schwindel?',
      fever_infection: 'Fieber oder akuter Infekt?'
    },
    mskQ: {
      title: 'Sicherheitsfragen 2/2: Wo tut es weh?',
      region: 'Region',
      trauma: 'Unfall oder Verletzung (Sturz, Verdrehen, Riss-Gefühl)?',
      swelling: 'Schwellung?',
      instability: 'Instabilität (Gelenk gibt nach, fühlt sich locker an)?',
      locking: 'Blockieren (Gelenk hakt oder klemmt)?',
      function_loss: 'Deutliche Funktionseinschränkung (Bewegung oder Kraft stark vermindert)?',
      worsening_or_unclear: 'Wird es schlimmer, oder ist die Ursache unklar?'
    },
    ui: {
      title: 'Bereitschaft',
      sleep: 'Schlaf letzte Nacht',
      sleepOpts: { A: 'A: 7 Std. oder mehr', B: 'B: 6 bis 7 Std.', C: 'C: unter 6 Std.' },
      energy: 'Frische',
      energyOpts: { 1: '1: frisch', 2: '2: normal', 3: '3: platt' },
      flag: '! Etwas tut weh oder ich bin krank',
      go: 'Los', next: 'Weiter', yes: 'Ja', no: 'Nein', back: 'Zurück',
      misclick: 'Fehlklick, kein Warnzeichen',
      misclickConfirm: 'Wirklich Fehlklick? Das wird auf diesem Gerät vermerkt.', misclickYes: 'Ja, Fehlklick', cancel: 'Abbrechen',
      clearPain: 'Schmerzmodus beenden',
      clearPainConfirm: 'Schmerzmodus wirklich beenden? Nur wenn alles vollständig schmerzfrei ist.', clearPainYes: 'Ja, Schmerzmodus beenden',
      saved: 'Gespeichert',
      incomplete: 'Bitte alle Fragen beantworten.',
      change: 'Bereitschaft ändern',
      preview: 'Plan ansehen',
      missing: 'Noch offen: '
    }
  };

  /** @returns {{safetyGate:Function, applyReadiness:Function}} */
  function rules() {
    var g = /** @type {any} */ (globalThis);
    if (g.Rules && g.Rules.safetyGate && g.Rules.applyReadiness) return g.Rules;
    if (typeof require === 'function') {
      return { safetyGate: require('../rules/safetyGate.js').safetyGate, applyReadiness: require('../rules/applyReadiness.js').applyReadiness };
    }
    throw new Error('TcSafety: Rules bundle missing');
  }
  /** @type {any} test override for the rules object */
  var rulesOverride = null;
  function R() { return rulesOverride || rules(); }

  /** @param {any} v */
  function isSet(v) { return v === true; }

  /** @param {string} sleep @param {number|string} energy @param {boolean} flag @returns {string} readiness code like B2 or B2! */
  function buildCode(sleep, energy, flag) { return String(sleep) + String(energy) + (flag ? '!' : ''); }

  /** Converts BodyMetrics Sleep (minutes, or hours if <= 24) to Readiness grade A (>=7h), B (6-7h), C (<6h). @param {any} v @returns {string} */
  function sleepGradeFromMinutes(v) {
    if (v === '' || v == null) return '';
    var n = Number(v);
    if (!isFinite(n) || n <= 0) return '';
    var mins = n <= 24 ? n * 60 : n;
    return mins >= 420 ? 'A' : mins >= 360 ? 'B' : 'C';
  }

  /**
   * Pure decision. Calls Rules.safetyGate and Rules.applyReadiness only.
   * @param {{sleep:string, energy:number|string, flag?:boolean, text?:string, answers?:any, override?:string, painMode?:any, keywords?:any}} input
   * @returns {{code:string, branch:string, llmAllowed:boolean, blocked:boolean, noProgression:boolean, painMode:any, overridden:boolean,
   *   gateRequired:boolean, modifier:{noTopSetIncrease:boolean, dropSetPerExercise:boolean}, title:string, lines:string[]}}
   */
  function evaluate(input) {
    var flag = input.flag === true;
    var code = buildCode(input.sleep, input.energy, flag);
    var rd = R().applyReadiness({ code: code, plan: { exercises: [] } });
    var gate = R().safetyGate({ flag: flag, text: input.text, answers: input.answers, override: input.override, painMode: input.painMode || null, keywords: input.keywords });
    var branch = gate.branch;
    var blocked = branch === 'red_flag' || branch === 'msk_warning' || branch === 'needs_answers';
    var noProgression = blocked || branch === 'pain_free_variants' || !!gate.painMode || rd.modifier.noTopSetIncrease || rd.modifier.dropSetPerExercise;
    var title, lines = [];
    if (branch === 'red_flag') {
      title = TEXTS.redTitle;
      var a = input.answers && input.answers.red_flags;
      RED_KEYS.forEach(function (k) { if (a && isSet(a[k])) lines.push(/** @type {any} */ (TEXTS.red)[k]); });
      if (!lines.length) lines.push(TEXTS.redGeneric);
      lines.push(TEXTS.redBody);
    } else if (branch === 'msk_warning') {
      title = TEXTS.mskTitle; lines = [TEXTS.mskBody];
    } else if (branch === 'needs_answers') {
      title = TEXTS.mskTitle; lines = [TEXTS.needsAnswers];
    } else if (branch === 'pain_free_variants') {
      title = TEXTS.painTitle; lines = [TEXTS.painBody];
    } else {
      title = TEXTS.ui.title;
      if (gate.overridden) lines.push(TEXTS.okOverridden);
      if (!rd.modifier.noTopSetIncrease && !rd.modifier.dropSetPerExercise) lines.push(TEXTS.readiness.asPlanned);
    }
    if (branch === 'ok' || branch === 'pain_free_variants') {
      if (rd.modifier.noTopSetIncrease) lines.push(TEXTS.readiness.noTopSetIncrease);
      if (rd.modifier.dropSetPerExercise) lines.push(TEXTS.readiness.dropSet);
    }
    return { code: code, branch: branch, llmAllowed: !!gate.llmAllowed, blocked: blocked, noProgression: noProgression,
      painMode: gate.painMode || null, overridden: !!gate.overridden, gateRequired: rd.gateRequired, modifier: rd.modifier, title: title, lines: lines };
  }

  /** Payload of the 'readiness' op, as validateOp in server/api_core.js expects it. @param {{sleep:string, energy:number|string, flag?:boolean}} sel @param {string} date @param {string} [sessionId] */
  function buildOpPayload(sel, date, sessionId) {
    /** @type {any} */ var p = { sleep: sel.sleep, energy: Number(sel.energy), flag: sel.flag === true, date: date };
    if (sessionId) p.sessionId = sessionId;
    return p;
  }

  /** Free-text keyword check for other screens (notes, swap reason, new exercise name): may only escalate. @param {string} text @param {any} keywords @returns {{branch:string, blocked:boolean, lines:string[]}} */
  function textGate(text, keywords) {
    var gate = R().safetyGate({ flag: false, text: text, keywords: keywords });
    var blocked = gate.branch === 'red_flag';
    return { branch: gate.branch, blocked: blocked, lines: blocked ? [TEXTS.redGeneric, TEXTS.redBody] : [] };
  }

  // ---- UI state and wiring (device-only parts; not unit-tested) ----
  /** @type {any} */ var ctx = null;
  /** @type {Function[]} */ var noWarningCbs = [];
  /** @type {Function[]} */ var eventCbs = [];
  /** @type {(() => void)|null} redraws the select/saved view without losing the typed selection (set by render) */
  var refreshFn = null;
  /** @type {(()=>void)|null} */ var reopenFn = null;
  /** @type {string} current view: select | questions | result | saved (flow hooks only) */
  var viewName = '';
  /** @type {any} */ var current = null; // persisted result {date, code, branch, blocked, noProgression, modifier, painMode, overridden, answers}

  /** @param {Function} cb called once with {code, region, painMode, date} when the user finishes on the no-warning branch (the only branch where an LLM may be used). */
  function onNoWarning(cb) { if (typeof cb === 'function') noWarningCbs.push(cb); }
  /** @param {Function} cb called with every gate decision {type, branch, code, answers, override, date}; persistence of SafetyEvents is the caller's job (no server op type yet). */
  function onEvent(cb) { if (typeof cb === 'function') eventCbs.push(cb); }
  function getState() { return current ? JSON.parse(JSON.stringify(current)) : null; }
  /** @returns {any[]} locally stored safety events, oldest first */
  function getEvents() { try { var raw = ctx && ctx.lsGet(EVENTS_KEY); var a = raw ? JSON.parse(raw) : []; return Array.isArray(a) ? a : []; } catch { return []; } }
  function keywords() {
    var b = ctx && ctx.bootstrap && ctx.bootstrap();
    if (!b) return undefined;
    return (b.config && b.config.safety_keywords) || b.safety_keywords || undefined;
  }
  /** @param {string} text @returns {{branch:string, blocked:boolean, lines:string[]}} */
  function checkText(text) {
    var r = textGate(text, keywords());
    if (r.blocked) emit({ type: 'text_flag', branch: r.branch, code: '', answers: null, override: null, date: ctx && ctx.isoToday ? ctx.isoToday() : '' });
    return r;
  }

  /** @param {string} tag @param {any} [props] @param {Array<any>} [kids] @returns {HTMLElement} */
  function h(tag, props, kids) {
    var e = /** @type {any} */ (globalThis).document.createElement(tag);
    Object.keys(props || {}).forEach(function (k) {
      if (props[k] === null || props[k] === undefined) return;
      if (k === 'text') e.textContent = props[k];
      else if (k.slice(0, 2) === 'on') e.addEventListener(k.slice(2), props[k]);
      else e.setAttribute(k, props[k]);
    });
    (kids || []).forEach(function (c) { if (c) e.appendChild(c); });
    return e;
  }

  function persist() {
    try { ctx.lsSet(STATE_KEY, JSON.stringify(current)); } catch { /* storage full: state stays in memory */ }
    var rm = remoteStore();
    if (rm && current) Promise.resolve(rm.save('safety', current, { force: true })).catch(function () { /* offline: the Readiness op in the queue is the durable record */ }); // last writer wins across devices
  }
  /** @returns {any} TcRemoteState (Firestore deploy) or null */
  function remoteStore() { return ctx && typeof ctx.remote === 'function' ? ctx.remote() : null; }
  /**
   * Today's gate result (or a running pain mode) from another device: the readiness check-in done on the phone also unlocks the
   * start on the tablet. Only fills a gap — a local result of today is never replaced.
   */
  function restoreRemote() {
    var rm = remoteStore();
    if (!rm || typeof rm.load !== 'function') return;
    Promise.resolve(rm.load()).then(function (/** @type {any} */ items) {
      if (!items || items.offline) return;
      var s = items.safety && items.safety.value;
      if (!s || typeof s !== 'object') return;
      var usable = s.date === ctx.isoToday() || !!s.painMode;
      if (!usable || (current && current.date === ctx.isoToday())) return;
      if (current && current.painMode && !s.painMode && s.date !== ctx.isoToday()) return;
      current = s;
      try { ctx.lsSet(STATE_KEY, JSON.stringify(current)); } catch { /* ignore */ }
      render();
      if (typeof ctx.onRemoteRestore === 'function') { try { ctx.onRemoteRestore(); } catch { /* shell hook */ } }
    }, function () { /* offline: stay with the local state */ });
  }
  function restore() {
    try {
      var raw = ctx.lsGet(STATE_KEY);
      var s = raw ? JSON.parse(raw) : null;
      if (s && s.painMode) current = s; // pain mode survives days until the user clears it; day results do not
      else if (s && s.date === ctx.isoToday()) current = s;
    } catch { current = null; }
  }

  /** @param {any} ev */
  function emit(ev) {
    try { var list = getEvents(); list.push(Object.assign({ ts: Date.now() }, ev)); ctx.lsSet(EVENTS_KEY, JSON.stringify(list.slice(-EVENTS_CAP))); } catch { /* storage full: the gate decision still stands */ }
    eventCbs.forEach(function (cb) { try { cb(ev); } catch { /* subscriber error must not break the gate */ } }); }

  /** Finishes: queue the readiness op, store the result, run the hook only on the no-warning branch. @param {any} sel @param {any} res @param {any} answers @param {string} [override] */
  /** @returns {any} pain mode carried from an earlier check-in (survives days until the user ends it) */
  function carriedPain() { return (current && current.painMode) || null; }
  /** @param {string} code @returns {{sleep:string, energy:number, flag:boolean}} */
  function selOf(code) { return { sleep: code.charAt(0), energy: Number(code.charAt(1)), flag: code.charAt(2) === '!' }; }
  /** @param {any} sel @param {any} res @param {any} answers @param {string} [override] */
  function commit(sel, res, answers, override) {
    var date = ctx.isoToday();
    ctx.queue.enqueue('readiness', buildOpPayload(sel, date));
    ctx.kick(true);
    current = { date: date, code: res.code, branch: res.branch, blocked: res.blocked, noProgression: res.noProgression, modifier: res.modifier, painMode: res.painMode, overridden: res.overridden, answers: answers || null };
    persist();
    emit({ type: 'decision', branch: res.branch, code: res.code, answers: answers || null, override: override || null, date: date });
    if (res.branch === 'pain_free_variants') {
      noWarningCbs.forEach(function (cb) { try { cb({ code: res.code, region: res.painMode && res.painMode.region, painMode: res.painMode, date: date }); } catch { /* hook error is not a gate error */ } });
    }
  }

  function render() {
    var root = ctx.root;
    root.textContent = '';
    /** @type {any} */ var sel = { sleep: '', energy: 0, flag: false };
    var touchedSleep = false, touchedEnergy = false;
    // D166 + Körperdaten sleep prefill: prefill today's sleep/energy from bootstrap readinessState and/or BodyMetrics.Sleep
    // (runs both at init and when async bootstrap arrives via refreshFn, without overwriting manual user taps).
    function applyBootstrapPrefill() {
      try {
        if (current && current.date === ctx.isoToday()) return;
        var b = ctx.bootstrap ? ctx.bootstrap() : null;
        var rs = b ? b.readinessState : null;
        if (rs && rs.code && /^[A-C][1-3]/.test(String(rs.code)) && !String(rs.sessionId || '')) {
          if (!touchedSleep && !sel.sleep) sel.sleep = String(rs.code).charAt(0);
          if (!touchedEnergy && !sel.energy) sel.energy = Number(String(rs.code).charAt(1));
        }
        if (!touchedSleep && !sel.sleep && b && b.bodyToday && b.bodyToday.sleepMin != null) {
          var sg = sleepGradeFromMinutes(b.bodyToday.sleepMin);
          if (sg) sel.sleep = sg;
        }
      } catch { /* bootstrap not wired (tests): plain empty chips */ }
    }
    applyBootstrapPrefill();
    /** @type {Record<string, any>} */
    var redA = {};
    /** @type {Record<string, any>} */
    var mskA = {};
    var region = '';
    var incompleteHint = false; // set when 'next' was pressed with unanswered questions; re-render shows TEXTS.ui.incomplete
    function show(/** @type {HTMLElement[]} */ nodes, /** @type {string} */ view) { viewName = view || viewName; root.textContent = ''; nodes.forEach(function (n) { root.appendChild(n); }); }
    /** Optional hooks of the flow shell (TcFlow): extra answers (gym, time) shown above the primary button, and a go/no-go for that button. */
    function extras() { return ctx.extraSelect ? ctx.extraSelect() : []; }
    function extraMissing() { return ctx.missing ? ctx.missing() : []; }

    function chips(/** @type {Record<string,string>} */ opts, /** @type {() => any} */ get, /** @type {(v:string)=>void} */ set, /** @type {() => void} */ again) {
      return h('div', { class: 'chips' }, Object.keys(opts).map(function (k) {
        return h('button', { type: 'button', text: opts[k], 'aria-pressed': String(String(get()) === k), onclick: function () { set(k); again(); } });
      }));
    }

    function yesNo(/** @type {string} */ label, /** @type {Record<string,any>} */ store, /** @type {string} */ key, /** @type {() => void} */ again) {
      return h('div', { class: 'q' }, [h('p', { text: label }), h('div', { class: 'chips' }, [
        h('button', { type: 'button', text: TEXTS.ui.yes, 'aria-pressed': String(store[key] === true), onclick: function () { store[key] = true; again(); } }),
        h('button', { type: 'button', text: TEXTS.ui.no, 'aria-pressed': String(store[key] === false), onclick: function () { store[key] = false; again(); } })
      ])]);
    }

    /** P17 in-app confirm (window.confirm is blocked in the sandboxed iframe): the first tap swaps the button for the question, a danger button and Abbrechen. @param {string} label @param {string} ask @param {string} yes @param {() => void} onYes */
    function confirmBtn(label, ask, yes, onYes) {
      var wrap = h('div', { class: 'confirm' });
      function idle() { wrap.textContent = ''; wrap.appendChild(h('button', { type: 'button', text: label, onclick: function () { asking(); } })); }
      function asking() {
        wrap.textContent = '';
        wrap.appendChild(h('p', { role: 'alert', text: ask }));
        wrap.appendChild(h('button', { type: 'button', text: TEXTS.ui.cancel, onclick: function () { idle(); } }));
        wrap.appendChild(h('button', { type: 'button', class: 'danger', text: yes, onclick: function () { onYes(); } }));
      }
      idle();
      return wrap;
    }

    /** Fehlklick on a red flag: only with confirm; the single override path. @param {any} res @param {any} answers */
    function misclickBtn(res, answers) {
      return confirmBtn(TEXTS.ui.misclick, TEXTS.ui.misclickConfirm, TEXTS.ui.misclickYes, function () {
        var s0 = selOf(res.code);
        var again = evaluate({ sleep: s0.sleep, energy: s0.energy, flag: s0.flag, answers: answers, override: 'misclick', painMode: carriedPain(), keywords: keywords() });
        if (again.branch === 'red_flag') return; // keyword hit without text here cannot happen; stay blocked
        emit({ type: 'override', branch: 'red_flag', code: res.code, answers: answers, override: 'misclick', date: ctx.isoToday() });
        result(again, answers, 'misclick');
      });
    }
    function clearPainBtn(/** @type {any} */ res) {
      return confirmBtn(TEXTS.ui.clearPain, TEXTS.ui.clearPainConfirm, TEXTS.ui.clearPainYes, function () {
        emit({ type: 'resolved', branch: 'pain_free_variants', code: res.code, answers: null, override: null, date: ctx.isoToday() });
        current = null; persist(); render();
      });
    }

    function result(/** @type {any} */ res, /** @type {any} */ answers, /** @type {string} */ override) {
      // A block of today stays: re-answering the questionnaire cannot lower it (only the confirmed Fehlklick path can).
      if (current && current.date === ctx.isoToday() && current.blocked && !res.blocked && override !== 'misclick') { savedScreen(); return; }
      commit(selOf(res.code), res, answers, override);
      var nodes = [h('h3', { text: res.title })].concat(res.lines.map(function (/** @type {string} */ l) { return h('p', { text: l }); }));
      if (res.branch === 'red_flag') nodes.push(misclickBtn(res, answers));
      if (res.painMode) nodes.push(clearPainBtn(res));
      if (!res.blocked && ctx.onDone) { // flow shell: the no-warning branch reads its notice first, a plain ok goes straight on
        if (res.branch === 'ok' && !res.painMode) { show(nodes, 'result'); ctx.onDone(current); return; }
        nodes.push(h('button', { type: 'button', class: 'primary', text: TEXTS.ui.preview, onclick: function () { ctx.onDone(current); } }));
      }
      show(nodes, 'result');
    }

    /** Saved screen of today's result. Zurück only reopens the questionnaire; it never clears the stored state. */
    function savedScreen() {
      var c = current;
      var nodes = [h('h3', { text: TEXTS.ui.title }), h('p', { text: TEXTS.ui.saved + ': ' + c.code })];
      if (c.blocked) nodes.push(h('p', { text: c.branch === 'red_flag' ? TEXTS.redTitle : TEXTS.mskTitle }));
      else if (c.painMode) nodes.push(h('p', { text: TEXTS.painBody }));
      if (c.branch === 'red_flag' && c.blocked) nodes.push(misclickBtn(c, c.answers));
      if (c.painMode) nodes.push(clearPainBtn(c));
      nodes.push(h('button', { type: 'button', text: ctx.onDone ? TEXTS.ui.change : TEXTS.ui.back, onclick: function () { stepSelect(); } }));
      if (ctx.onDone && !c.blocked) { // flow shell: only gym and time are still open, the readiness op is already queued
        extras().forEach(function (/** @type {any} */ n) { nodes.push(n); });
        var miss = extraMissing();
        if (miss.length) nodes.push(h('p', { class: 'hint', text: TEXTS.ui.missing + miss.join(', ') }));
        nodes.push(h('button', { type: 'button', class: 'primary', text: TEXTS.ui.preview, disabled: miss.length ? 'disabled' : null, onclick: function () { if (!extraMissing().length) ctx.onDone(current); } }));
      }
      show(nodes, 'saved');
    }

    function stepSelect() {
      var ready = !!sel.sleep && !!sel.energy;
      var miss = (sel.sleep ? [] : ['Schlaf']).concat(sel.energy ? [] : ['Frische']).concat(extraMissing());
      var go = ready && !extraMissing().length;
      var nodes = [
        h('h3', { text: TEXTS.ui.title }),
        h('p', { text: TEXTS.ui.sleep }),
        chips(TEXTS.ui.sleepOpts, function () { return sel.sleep; }, function (v) { touchedSleep = true; sel.sleep = v; }, stepSelect),
        h('p', { text: TEXTS.ui.energy }),
        chips(/** @type {any} */ (TEXTS.ui.energyOpts), function () { return sel.energy; }, function (v) { touchedEnergy = true; sel.energy = Number(v); }, stepSelect),
        h('div', { class: 'chips' }, [h('button', { type: 'button', text: TEXTS.ui.flag, 'aria-pressed': String(sel.flag), onclick: function () { sel.flag = !sel.flag; stepSelect(); } })])
      ];
      extras().forEach(function (/** @type {any} */ n) { nodes.push(n); });
      if (ctx.extraSelect && !go) nodes.push(h('p', { class: 'hint', text: TEXTS.ui.missing + miss.join(', ') }));
      nodes.push(h('button', { type: 'button', class: 'primary', text: sel.flag ? TEXTS.ui.next : TEXTS.ui.go, disabled: go ? null : 'disabled', onclick: function () {
        if (!go) return;
        if (!sel.flag) { result(evaluate({ sleep: sel.sleep, energy: sel.energy, flag: false, painMode: carriedPain(), keywords: keywords() }), null, ''); return; }
        stepRed();
      } }));
      show(nodes, 'select');
    }

    function stepRed() {
      var complete = RED_KEYS.every(function (k) { return redA[k] === true || redA[k] === false; });
      var anyYes = RED_KEYS.some(function (k) { return redA[k] === true; });
      var nodes = [h('h3', { text: TEXTS.redQ.title })];
      RED_KEYS.forEach(function (k) { nodes.push(yesNo(/** @type {any} */ (TEXTS.redQ)[k], redA, k, stepRed)); });
      if (incompleteHint && !complete) nodes.push(h('p', { class: 'hint', role: 'alert', text: TEXTS.ui.incomplete })); // in-app hint: alert() is blocked in the sandbox iframe
      nodes.push(h('button', { type: 'button', text: TEXTS.ui.back, onclick: function () { incompleteHint = false; stepSelect(); } }));
      nodes.push(h('button', { type: 'button', class: 'primary', text: TEXTS.ui.next, onclick: function () {
        if (anyYes) { // a red flag stops the questionnaire: no further questions needed
          /** @type {any} */ var rf = {}; RED_KEYS.forEach(function (k) { rf[k] = redA[k] === true; });
          result(evaluate({ sleep: sel.sleep, energy: sel.energy, flag: true, answers: { red_flags: rf }, painMode: carriedPain(), keywords: keywords() }), { red_flags: rf }, '');
          return;
        }
        if (!complete) { incompleteHint = true; stepRed(); return; }
        incompleteHint = false;
        stepMsk();
      } }));
      show(nodes, 'questions');
    }

    function stepMsk() {
      var complete = !!region && MSK_KEYS.every(function (k) { return mskA[k] === true || mskA[k] === false; });
      var nodes = [h('h3', { text: TEXTS.mskQ.title }), h('p', { text: TEXTS.mskQ.region }),
        chips(REGIONS.reduce(function (/** @type {any} */ o, /** @type {string} */ r) { o[r] = r; return o; }, /** @type {any} */ ({})), function () { return region; }, function (v) { region = v; }, stepMsk)];
      MSK_KEYS.forEach(function (k) { nodes.push(yesNo(/** @type {any} */ (TEXTS.mskQ)[k], mskA, k, stepMsk)); });
      if (incompleteHint && !complete) nodes.push(h('p', { class: 'hint', role: 'alert', text: TEXTS.ui.incomplete }));
      nodes.push(h('button', { type: 'button', text: TEXTS.ui.back, onclick: function () { incompleteHint = false; stepRed(); } }));
      nodes.push(h('button', { type: 'button', class: 'primary', text: TEXTS.ui.go, onclick: function () {
        if (!complete) { incompleteHint = true; stepMsk(); return; }
        incompleteHint = false;
        /** @type {any} */ var rf = {}; RED_KEYS.forEach(function (k) { rf[k] = false; });
        var answers = { red_flags: rf, msk: JSON.parse(JSON.stringify(mskA)), region: region };
        result(evaluate({ sleep: sel.sleep, energy: sel.energy, flag: true, answers: answers, painMode: carriedPain(), keywords: keywords() }), answers, '');
      } }));
      show(nodes, 'questions');
    }

    refreshFn = function () { applyBootstrapPrefill(); if (viewName === 'select') stepSelect(); else if ((viewName === 'saved' || viewName === 'result') && current) savedScreen(); }; // 'result' is the one-time notice; coming back to it redraws the stored result instead of unhiding stale nodes
    /** Flow "Vor dem Training ändern": a plain-ok result reopens the readiness chips at once (preselected from the stored code); a block/pain result keeps its saved screen. */
    reopenFn = function () {
      var c = current, m = c && !c.blocked && !c.painMode ? /^([ABC])([123])/.exec(String(c.code || '')) : null;
      if (m && (viewName === 'saved' || viewName === 'result')) { if (!sel.sleep) sel.sleep = m[1]; if (!sel.energy) sel.energy = Number(m[2]); stepSelect(); return; }
      if (refreshFn) refreshFn();
    };
    if (current && current.date === ctx.isoToday()) savedScreen();
    else stepSelect();
  }

  /** @param {any} c */
  function init(c) {
    ctx = c;
    current = null;
    restore();
    render();
    restoreRemote();
  }

  /** @returns {boolean} */
  function adoptBootstrap() {
    if (!ctx || (current && current.date === ctx.isoToday()) || carriedPain()) return false;
    var b = ctx.bootstrap ? ctx.bootstrap() : null;
    var rs = b && b.readinessState;
    if (!rs || rs.flag !== false || String(rs.sessionId == null ? '' : rs.sessionId).trim()) return false;
    var code = String(rs.code || '');
    var sleep = String(rs.sleep || '');
    var energy = Number(rs.energy);
    if (!/^[AB][12]$/.test(code) || code !== buildCode(sleep, energy, false)) return false;
    var res = evaluate({ sleep: sleep, energy: energy, flag: false, keywords: keywords() });
    if (res.code !== code || res.branch !== 'ok' || res.blocked || res.painMode) return false;
    current = { date: ctx.isoToday(), code: res.code, branch: res.branch, blocked: false, noProgression: res.noProgression,
      modifier: res.modifier, painMode: null, overridden: false, answers: null };
    try { ctx.lsSet(STATE_KEY, JSON.stringify(current)); } catch { /* storage full: state stays in memory */ }
    return true;
  }

  /**
   * One-click normal readiness commit (no warning flag). Fails closed (D7):
   * - If today's readiness is already committed cleanly, returns it without enqueueing a duplicate op.
   * - Refuses if today is blocked or painMode is active (including carried pain mode).
   * - Otherwise requires explicit sleep (A/B/C), energy (1/2/3), and explicit all-false red_flags confirmation
   *   (no silent B2 default and no skipping the red-flag check).
   * @param {{sleep?:string, energy?:number, redFlagsConfirmed?:boolean, redFlags?:Record<string, boolean>}} [opts]
   * @returns {{ok:boolean, state:any, msg?:string}}
   */
  function quickCommit(opts) {
    if (!ctx) return { ok: false, state: null, msg: 'Nicht initialisiert.' };
    var today = ctx.isoToday();
    if (current && current.date === today) {
      if (current.blocked) return { ok: false, state: current, msg: 'Training ist gesperrt.' };
      if (current.painMode) return { ok: false, state: current, msg: 'Schmerzmodus aktiv – bitte regulär prüfen.' };
      return { ok: true, state: current };
    }
    if (carriedPain()) return { ok: false, state: current, msg: 'Schmerzmodus aktiv – bitte regulär prüfen.' };
    var o = opts || {};
    var sleep = String(o.sleep || '');
    var energy = Number(o.energy);
    if (!/^(A|B|C)$/.test(sleep) || [1, 2, 3].indexOf(energy) < 0) {
      return { ok: false, state: current, msg: 'Bitte Schlaf und Frische ausdrücklich wählen.' };
    }
    var rf = o.redFlags && typeof o.redFlags === 'object' ? o.redFlags : null;
    if (o.redFlagsConfirmed !== true || !rf || !RED_KEYS.every(function (k) { return rf[k] === false; })) {
      return { ok: false, state: current, msg: 'Bitte Warnzeichen-Fragen ausdrücklich beantworten.' };
    }
    var answers = { red_flags: /** @type {Record<string, boolean>} */ ({}) };
    RED_KEYS.forEach(function (k) { answers.red_flags[k] = false; });
    var res = evaluate({ sleep: sleep, energy: energy, flag: false, painMode: null, keywords: keywords() });
    if (res.blocked || res.painMode) return { ok: false, state: current, msg: 'Bitte Sicherheitsfragen beantworten.' };
    commit({ sleep: sleep, energy: energy, flag: false }, res, answers, null);
    if (refreshFn) refreshFn();
    return { ok: true, state: current };
  }

  /** The flow shell changed an answer outside this module (gym, time): redraw the select/saved view, the selection stays. @param {boolean} [adopt] */
  function refresh(adopt) { if (adopt === true && adoptBootstrap()) render(); else if (refreshFn) refreshFn(); }
  function reopen() { if (reopenFn) reopenFn(); }
  /** @returns {string} select | questions | result | saved */
  function getView() { return viewName; }

  /** @param {any} r test hook: replace the Rules object (pure-function tests use the real one by default) */
  function _setRules(r) { rulesOverride = r; }

  return { init: init, refresh: refresh, reopen: reopen, quickCommit: quickCommit, getView: getView, onNoWarning: onNoWarning, onEvent: onEvent, checkText: checkText, getState: getState, getEvents: getEvents,
    evaluate: evaluate, buildOpPayload: buildOpPayload, buildCode: buildCode, sleepGradeFromMinutes: sleepGradeFromMinutes, textGate: textGate, TEXTS: TEXTS, RED_KEYS: RED_KEYS, MSK_KEYS: MSK_KEYS, _setRules: _setRules };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcSafety;
