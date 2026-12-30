// @ts-check
/**
 * TcScreens (MIG-32): Heute / Woche / Körper / Einstellungen with a bottom tab bar. Owned by one workstream (see WORKSTREAMS.md).
 * Contract: define the global TcScreens with init(ctx).
 * ctx = { queue, kick(), $(id), banner(id,text), lsGet, lsSet, isoToday(), call(fnName, ...args) -> Promise<envelope>,
 *         bootstrap() -> last bootstrap envelope data or null, root: HTMLElement mount point <div id="screens-root"> }.
 * Offline tolerant: every screen renders from cached data (bootstrap() or the localStorage copy of the last server answer) and says so.
 * All user/server text goes in via textContent (no innerHTML). German copy, targets >= 44 px.
 * Rule logic is NOT here: Woche numbers come from the server (api_weekVolume = Rules.volumeWeek); the small fallback below (status words,
 * plausibility hints before sending) mirrors server/screens_core.js and tests/client_screens.js fails when the two drift.
 */
var TcScreens = (function () {
  'use strict';
  var LS_WEEK = 'tc.screens.week.v1';
  var LS_INBOX = 'tc.screens.inbox.v1';
  var LS_BODY = 'tc.screens.body.v1';
  var LS_READY = 'tc.screens.readiness.v1';
  var LS_TAB = 'tc.screens.tab.v1';
  var TABS = [['heute', 'Heute'], ['koerper', 'Körper'], ['woche', 'Woche'], ['ausblick', 'Ausblick'], ['einst', 'Einstellungen']]; /*  same order as TcFlow.TABS: flow.js owns the visible bar */
  var DAY_LABELS = ['Fr', 'Sa', 'So', 'Mo', 'Di', 'Mi', 'Do'];
  var MS_PER_DAY = 86400000;
  var BODY_DUE_DAYS = 8; // CLAUDE.md: "bodycheck meldet, wenn das Paket > 8 Tage fehlt"
  var STATUS_TEXT = { in_target: 'im Ziel', acceptable: 'akzeptabel', below: 'unter dem Korridor', above: 'über dem Korridor', ok: 'ok', over_cap: 'Obergrenze überschritten' };
  var STATUS_COLOR = { in_target: 'var(--ok)', acceptable: 'var(--warn)', below: 'var(--bad)', above: 'var(--bad)', ok: 'var(--ok)', over_cap: 'var(--bad)' };
  var GROUP_NAMES = { Chest: 'Brust', Back: 'Rücken', 'Side Delts': 'Seitliche Schulter', 'Rear Delts': 'Hintere Schulter', Biceps: 'Bizeps', Triceps: 'Trizeps',
    Quads: 'Quadrizeps', Hamstrings: 'Beinbeuger', Glutes: 'Gesäß', Calves: 'Waden' };

  // ---------------- pure helpers (exported for tests) ----------------
  /** @param {string} iso @returns {number} */
  function toMs(iso) { return Date.parse(iso.slice(0, 10) + 'T00:00:00Z'); }
  /** Friday on or before iso. ONE implementation: rules/volumeWeek.js (Rules.weekOf in the bundle, require fallback in Node tests). @param {string} iso @returns {string} */
  function weekOfIso(iso) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    return R.weekOf(iso);
  }
  /** @param {string} iso @param {number} n @returns {string} */
  function addDays(iso, n) { return new Date(toMs(iso) + n * MS_PER_DAY).toISOString().slice(0, 10); }
  /** @param {string} iso ISO yyyy-mm-dd @returns {string} dd.mm.yyyy */
  function deDate(iso) { return iso.slice(8, 10) + '.' + iso.slice(5, 7) + '.' + iso.slice(0, 4); }
  /** @param {string} id @returns {string} short display name of a gym id (GYM_elz -> Elz) */
  function gymName(id) { var g = String(id || '').replace(/^GYM[_-]/i, ''); return g ? g.charAt(0).toUpperCase() + g.slice(1) : String(id || ''); }
  var WD_SHORT = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  /**
   * D179: pure model of the week-plan popup (Woche tab button "Wochenplan"): one block per outlook day with its planned
   * exercises. Tested via __test.
   * @param {any} data api_weekPlan response data
   * @returns {{title:string, warnings:string[], days:Array<{head:string, sub:string, lines:string[], past:boolean, logged:boolean, err:string}>}}
   */
  function weekPlanModel(data) {
    var d = data || {};
    var warnings = (d.warnings || []).map(function (/** @type {any} */ w) { return String(w.msg || w.code || ''); });
    var days = (d.days || []).map(function (/** @type {any} */ day) {
      var head = (WD_SHORT[day.dow] || '') + ' ' + deDate(String(day.date)) + ' · ' + String(day.type || 'Einheit');
      /** @type {string[]} */ var bits = [];
      if (day.gymId) bits.push(gymName(day.gymId));
      if (day.minutes) bits.push(day.minutes + ' Min');
      if (!day.past && day.estMin != null) bits.push('geschätzt ' + day.estMin + ' Min');
      if (day.past) bits.push(day.logged ? 'bereits trainiert' : 'vergangen, nicht trainiert');
      else if (day.logged) bits.push('bereits trainiert');
      var lines = (day.exercises || []).map(function (/** @type {any} */ e) {
        return e.name + ' · ' + e.sets + ' Sätze' + (e.superset ? ' (Supersatz)' : '') + (e.unavailable ? ' [nicht verfügbar]' : '');
      });
      return { head: head, sub: bits.join(' · '), lines: lines, past: !!day.past, logged: !!day.logged, err: day.err ? String(day.err) : '' };
    });
    return { title: d.weekStart ? 'Wochenplan ' + deDate(String(d.weekStart)) + ' – ' + deDate(String(d.weekEnd || d.weekStart)) : 'Wochenplan', warnings: warnings, days: days };
  }
  /** German decimal comma, max 2 decimals. ONE implementation: rules/format.js (Rules.fmtNum in the bundle, require fallback in Node tests) — same as runner.js (D2). @param {number} n @returns {string} */
  function fmtNum(n) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/format.js');
    return (R.fmtNum || require('../rules/format.js').fmtNum)(n);
  }

  /** German number parse: "82,4" / 82.4 / '' -> number|null, garbage -> NaN. @param {any} v @returns {number|null} */
  function num(v) {
    if (v == null || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : NaN;
    var s = String(v).trim().replace(',', '.');
    if (s === '') return null;
    return /^-?\d+(\.\d+)?$/.test(s) ? Number(s) : NaN;
  }

  /** Same bands as ScreensCore.groupStatus. @param {number} value @param {{targetMin:number,targetMax:number,okMin:number,okMax:number,cap:number|null}} c @returns {string} */
  function groupStatus(value, c) {
    if (c.cap != null) return value > c.cap ? 'over_cap' : 'ok';
    if (value >= c.targetMin && value <= c.targetMax) return 'in_target';
    if (value >= c.okMin && value <= c.okMax) return 'acceptable';
    return value < c.okMin ? 'below' : 'above';
  }

  var LS_DONE = 'tc_done_decisions';
  // E-9 Wave 2: gym device pages (GymEquipment link rows as views from api_listGymDevices/api_deviceContext)
  var PRESENT_DE = /** @type {Record<string,string>} */ ({ yes: 'Ja', no: 'Nein', unknown: 'Unbekannt' });
  /** @param {string} p @returns {string} German Present chip */
  function presentDe(p) { return PRESENT_DE[p] || 'Unbekannt'; }
  /** @param {any[]} links link views @param {string} gymId @returns {any[]} the link rows of one gym */
  function gymLinkRows(links, gymId) { return (links || []).filter(function (l) { return String(l.gymId) === gymId; }); }
  /** @param {any[]} links link views @param {string} equipmentId @returns {number} distinct gyms with this device linked (Present=yes) — >= 2 drives the share confirmation (spec step 4) */
  function linkCountFor(links, equipmentId) {
    if (!equipmentId) return 0; // generic rows (no Equipment_ID) never trigger sharing (D142)
    /** @type {Record<string, boolean>} */ var s = {};
    (links || []).forEach(function (l) { if (l && l.equipmentId === equipmentId && l.present === 'yes' && l.gymId) s[l.gymId] = true; });
    return Object.keys(s).length;
  }
  var KIND_DE = { daily_plan: 'Tagesplan', horizon: 'Horizont', deload: 'Deload', principle_param: 'Prinzip-Parameter', principle_text: 'Prinzip-Text', principle_logic: 'Prinzip-Logik', report: 'Wochenreview', preference: 'Regel-Vorschlag', session_edit: 'Änderung der Einheit', review_finding: 'Hinweis aus dem Review', exercise_alias: 'Übungs-Zuordnung' };
  var DECISION_DE = { accept: 'Übernehmen', defer: 'Später', decline: 'Verwerfen' };
  var DECIDE_ERR_DE = { STALE_REV: 'Der Vorschlag wurde inzwischen geändert. Liste neu geladen, bitte erneut entscheiden.', APPLY_UNAVAILABLE: 'Dieser Vorschlag kann hier noch nicht übernommen werden. Du kannst ihn verwerfen oder später ansehen.', CONFLICT: 'Der Vorschlag ist schon entschieden.', VALIDATION: 'Der Vorschlag ist ungültig und wurde nicht übernommen.', LOCK_BUSY: 'Gerade beschäftigt, bitte gleich nochmal tippen.', QUEUED: 'Entscheidung vorgemerkt: wird beim nächsten Senden übertragen.' };
  /** FN-13: buttons of one inbox item (server item.decide drives it; the order is always accept, defer, decline). @param {any} it @returns {{decision:string,label:string}[]} */
  function decisionButtons(it) {
    var d = it && Array.isArray(it.decide) ? it.decide : [];
    /* a pure review note has nothing to apply: accept only acknowledges it, so label it accordingly */
    var noteOnly = !!(it && it.kind === 'review_finding' && it.noteOnly);
    return ['accept', 'defer', 'decline'].filter(function (/** @type {any} */ x) { return d.indexOf(x) >= 0; }).map(function (x) {
      var label = /** @type {Record<string,string>} */ (DECISION_DE)[x];
      if (x === 'accept' && noteOnly) label = 'Gelesen';
      return { decision: x, label: label };
    });
  }
  /** @param {any} env decideProposal envelope @returns {string} German status line */
  function decideMessage(env) {
    if (env && env.ok && env.data) { var s = env.data.status; return s === 'accepted' || s === 'accepted_needs_release' ? 'Übernommen.' : s === 'deferred' ? 'Auf später verschoben.' : s === 'declined' ? 'Verworfen.' : 'Erledigt.'; }
    var c = env && env.err && env.err.code;
    var base = (c && /** @type {Record<string,string>} */ (DECIDE_ERR_DE)[c]) || 'Entscheidung konnte nicht gespeichert werden.';
    /* the server names the concrete reason for a rejected proposal (e.g. which rule failed): show it, otherwise the user cannot tell what is wrong */
    var why = c === 'VALIDATION' && env.err && typeof env.err.msg === 'string' ? env.err.msg.trim().slice(0, 200) : '';
    return why && base.indexOf(why) < 0 ? base + ' Grund: ' + why : base;
  }
  var SEVERITY_DE = { blocker: 'Blocker', major: 'Wichtig', minor: 'Hinweis' };
  var REC_DE = { volume_add: 'Volumen erhöhen', rotate_isolation: 'Isolation wechseln', deload_ask: 'Deload erwägen', nutrition: 'Ernährung', ask_user: 'Rückfrage' };

  /**
   * MIG-43: German view model of one inbox item (server ReviewCore.inboxView). Pure; raw enum values never reach the screen.
   * Review (AG-03) states not_needed|queued|done|skipped_hard_fail, verdict accept|revise|reject; the inbox shows decision buttons from item.decide (FN-13), never accept for a reject;
   * a report (Kind report, D82) is read-only. @param {any} it @returns {{title:string, summary:string, rationaleLine:string, reviewLine:string, reviewNote:string, findings:string[], replanLine:string, acceptLine:string, warnings:string[], rawWarnings:any[], reportLines:string[]}}
   */
  function inboxModel(it) {
    var rv = it.review || { state: 'not_needed' };
    var kindDe = /** @type {Record<string,string>} */ (KIND_DE)[it.kind] || 'Vorschlag';
    var rep = it.report;
    var isoOk = function (/** @type {any} */ x) { return /^\d{4}-\d{2}-\d{2}$/.test(String(x)); };
    var title = kindDe + (rep && isoOk(rep.weekStart) && isoOk(rep.weekEnd || rep.weekStart) ? ' ' + deDate(rep.weekStart) + ' – ' + deDate(rep.weekEnd || rep.weekStart) : '') + (it.isRevision ? ' (überarbeitet)' : '');
    var reviewLine = '';
    if (!it.readOnly) {
      if (rv.state === 'queued') reviewLine = 'Prüfung steht aus …';
      else if (rv.state === 'skipped_hard_fail') reviewLine = 'Nicht geprüft: Die Regelprüfung ist fehlgeschlagen.';
      else if (rv.state === 'done') reviewLine = rv.verdict === 'reject' ? 'Prüfung: Plan unbrauchbar.' : rv.verdict === 'revise' ? 'Prüfung: Nachbesserung empfohlen.' : rv.verdict === 'accept' ? 'Prüfung: ohne Einwand.' : 'Prüfung: kein eindeutiges Ergebnis.';
    }
    var findings = (rv.findings || []).map(function (/** @type {any} */ f) {
      var plain = function (/** @type {any} */ s) { return s && !/[[\]_]/.test(String(s)) ? String(s) : ''; }; // reviewer paths/IDs (sessions[0].rows[4], PR_x) are not for the user
      var cleanFix = function (/** @type {any} */ x) { var raw = String(x || '').trim(), t = raw.replace(/\S*[[\]_]\S*/g, ' ').replace(/\s+/g, ' ').trim(); return t === raw || t.split(' ').length >= 3 ? t : ''; }; // fix text: drop only the internal tokens, keep the instruction if a sentence remains
      var where = plain(f.where), rule = plain(f.rule);
      return (/** @type {Record<string,string>} */ (SEVERITY_DE)[f.severity] || 'Hinweis') + ': ' + (where ? where + ' ' : '') + (rule ? '(' + rule + ') ' : '') + (where || rule ? '– ' : '') + (cleanFix(f.fix) || 'Der Prüfer hat einen Widerspruch im Plan gefunden.');
    });
    var replanLine = '';
    if (it.replan) replanLine = it.replan === 'running' ? 'Neuer Plan wird erstellt …' : it.replan === 'done' ? 'Neuer Plan liegt bereit (siehe neuester Vorschlag).' : it.replan === 'failed' ? 'Neuer Plan konnte nicht erstellt werden.' : 'Neuer Plan wird eingeplant …';
    var acceptLine = it.readOnly ? 'Nur zur Ansicht – es gibt nichts zu übernehmen.' : ''; // report: nothing to accept
    var reportLines = [];
    if (rep) {
      (rep.highlights || []).forEach(function (/** @type {string} */ x) { reportLines.push(x); });
      (rep.recommendations || []).forEach(function (/** @type {any} */ x) {
        reportLines.push(((/** @type {Record<string,string>} */ (REC_DE))[x.type] || 'Empfehlung') + (x.target ? ' (' + x.target + ')' : '') + ': ' + x.rationale + (x.needsUser ? ' – Entscheidung nötig' : ''));
      });
      if (rep.nutrition) reportLines.push('Ernährung: ' + (rep.nutrition.gain == null ? 'Zunahme unbekannt' : (rep.nutrition.gain > 0 ? '+' : '') + fmtNum(rep.nutrition.gain) + ' kg pro Woche') + (rep.nutrition.within ? ', im Zielbereich.' : ', außerhalb des Zielbereichs.'));
      if ((rep.missing || []).length) reportLines.push('Fehlende Daten: ' + rep.missing.join(', ') + '.');
    }
    var rationaleLine = String(it.rationale || '').trim(); // why this improvement is proposed (evidence review / post-session finding)
    var sum = String(it.summary || ''); sum = sum.slice(sum.lastIndexOf(' | ') + (sum.indexOf(' | ') < 0 ? 1 : 3)) || sum; // the reviewer's prose is prepended with " | ": only the generated plan line is shown
    /** @type {Record<string,number>} */ var counts = Object.create(null); /** @type {string[]} */ var labels = /** @type {string[]} */ ([]);
    (it.warnings || []).forEach(function (/** @type {any} */ w) { var raw = String(w.text).trim(); var t = raw.replace(/\s*\([^()]*\)(\s*\[[^\]]*\])?\s*$/, '$1').trim() || raw; if (!t) return; if (!counts[t]) labels.push(t); counts[t] = (counts[t] || 0) + 1; });
    return { title: title, summary: sum, rationaleLine: rationaleLine, reviewLine: reviewLine, reviewNote: rv.downgraded ? 'Kein Einverstanden, weil die Regelprüfung fehlschlug.' : '', findings: findings, replanLine: replanLine, acceptLine: acceptLine,
      warnings: labels.map(function (t) { return counts[t] > 1 ? t + ' (' + counts[t] + '×)' : t; }), rawWarnings: (it.warnings || []).slice(0, 8), reportLines: reportLines };
  }

  /**
   * Plain-language "what do I have to do" lines for the Woche tab, from the inbox items (newest first). Empty = nothing to do.
   * Only the newest daily plan and the newest report count; older items are history. Decisions (report needsUser) carry a `key` so the user can mark them done;
   * keys in `done` are hidden. @param {any[]} items @param {string[]=} done keys already marked done @returns {Array<{text:string, key?:string}>}
   */
  function inboxActions(items, done) {
    var out = /** @type {Array<{text:string, key?:string}>} */ ([]);
    var plan = items.filter(function (it) { return it.kind === 'daily_plan' && !it.readOnly; })[0];
    if (plan) {
      var rv = plan.review || {};
      var NOPLAN = 'Der neueste Tagesplan ist nicht freigegeben und wird nicht automatisch neu erstellt. Bitte nicht verwenden; am PC einen neuen Tagesplan anfordern.';
      if (rv.state === 'skipped_hard_fail' || (rv.state === 'done' && rv.verdict === 'reject')) out.push({ text: NOPLAN });
      else if (rv.state === 'done' && rv.verdict === 'revise') out.push({ text: plan.replan === 'failed' ? NOPLAN : plan.replan === 'done' ? 'Der Tagesplan wurde überarbeitet. Bitte den neuesten Plan verwenden.' : 'Der Tagesplan wird gerade überarbeitet. Bitte noch nicht verwenden.' });
    }
    var rep = items.filter(function (it) { return it.kind === 'report' && it.report; })[0];
    if (rep) (rep.report.recommendations || []).forEach(function (/** @type {any} */ x, /** @type {number} */ ix) {
      var key = [rep.id, x.type, x.target, ix].join('|');
      if (x.needsUser && (done || []).indexOf(key) < 0) out.push({ text: 'Entscheidung nötig: ' + (x.rationale || (/** @type {Record<string,string>} */ (REC_DE))[x.type] || 'siehe Wochenreview'), key: key });
    });
    return out;
  }

  /**
   * Fallback Woche view from the bootstrap payload (weekVolume byGroup + params + unmapped), used before the first server answer / without a connection.
   * @param {any} boot bootstrap data @param {string} weekStart @returns {any|null}
   */
  function weekFromBootstrap(boot, weekStart) {
    if (!boot || !boot.weekVolume || !boot.params) return null;
    var p = boot.params;
    var rows = Object.keys(GROUP_NAMES).map(function (g) {
      var frac = Math.round((boot.weekVolume[g] || 0) * 10) / 10;
      var capV = p['cap.week.' + g.toLowerCase().replace(/ /g, '_')];
      var cap = typeof capV === 'number' ? capV : null;
      var c = { targetMin: p['corridor.target.min'], targetMax: p['corridor.target.max'], okMin: p['corridor.ok.min'], okMax: p['corridor.ok.max'], cap: cap };
      return { group: g, name: /** @type {Record<string,string>} */ (GROUP_NAMES)[g], core: true, frac: frac, cap: cap, corridor: cap != null ? null : [c.okMin, c.targetMin, c.targetMax, c.okMax],
        status: groupStatus(frac, c), sessionMax: 0 };
    });
    var un = Array.isArray(boot.unmapped) ? boot.unmapped : [];
    return { weekStart: weekStart, weekEnd: addDays(weekStart, 6), partial: true, groups: rows, unmapped: un, unmappedCount: un.length, fromBootstrap: true };
  }

  /**
   * Client-side check before enqueueing the Körper package. Mirrors ScreensCore.validateBodyWeek (drift test): hard errors block, `reasons`
   * need "Ja, stimmt" (confirm:true travels in the op).
   * @param {{weights:any[], waist:any, arm:any, thigh:any, kcal:any, protein:any}} f @param {any|null} prev previous week {weights, waist, arm, thigh}
   * @returns {{errors:string[], reasons:string[], weights:Array<number|null>, empty:boolean}}
   */
  function checkBody(f, prev) {
    /** @type {string[]} */ var errors = [], reasons = [];
    /** @type {Array<number|null>} */ var weights = [];
    f.weights.forEach(function (/** @type {any} */ raw, /** @type {number} */ i) {
      var w = num(raw);
      if (w !== null && Number.isNaN(w)) errors.push('Gewicht ' + DAY_LABELS[i] + ' ist keine Zahl.');
      else if (w !== null && (w < 30 || w > 200)) errors.push('Gewicht ' + DAY_LABELS[i] + ' muss zwischen 30 und 200 kg liegen.');
      weights.push(w !== null && !Number.isNaN(w) ? w : null);
    });
    /** @type {Record<string,[string,number,number]>} */
    var circ = { waist: ['Taille', 40, 250], arm: ['Oberarm', 15, 100], thigh: ['Oberschenkel', 30, 150] };
    var cv = /** @type {Record<string, number|null>} */ ({});
    Object.keys(circ).forEach(function (k) {
      var v = num(/** @type {any} */ (f)[k]); cv[k] = v !== null && !Number.isNaN(v) ? v : null;
      if (v !== null && Number.isNaN(v)) errors.push(circ[k][0] + ' ist keine Zahl.');
      else if (v !== null && (v < circ[k][1] || v > circ[k][2])) errors.push(circ[k][0] + ' muss zwischen ' + circ[k][1] + ' und ' + circ[k][2] + ' cm liegen.');
    });
    var kcal = num(f.kcal), protein = num(f.protein);
    if (kcal !== null && (Number.isNaN(kcal) || !Number.isInteger(kcal) || kcal < 0 || kcal > 20000)) errors.push('Ø kcal muss eine ganze Zahl zwischen 0 und 20000 sein.');
    if (protein !== null && (Number.isNaN(protein) || !Number.isInteger(protein) || protein < 0 || protein > 1000)) errors.push('Ø Protein muss eine ganze Zahl zwischen 0 und 1000 g sein.');
    var present = weights.filter(function (/** @type {any} */ x) { return x !== null; });
    var empty = !present.length && cv.waist === null && cv.arm === null && cv.thigh === null && kcal === null && protein === null;
    if (!errors.length) {
      /** @type {number|null} */ var last = null;
      if (prev && Array.isArray(prev.weights)) for (var i = prev.weights.length - 1; i >= 0; i--) if (prev.weights[i] != null) { last = prev.weights[i]; break; }
      weights.forEach(function (cur, i) {
        if (cur === null) return;
        if (last !== null && Math.abs(cur - last) > 1.5) reasons.push('Gewicht ' + DAY_LABELS[i] + ' weicht mehr als 1,5 kg vom vorherigen Wiegen ab.');
        last = cur;
      });
      if (prev) Object.keys(circ).forEach(function (k) { if (cv[k] !== null && prev[k] != null && Math.abs(/** @type {number} */ (cv[k]) - prev[k]) > 3) reasons.push(circ[k][0] + ' springt um mehr als 3 cm gegenüber der Vorwoche.'); });
      if (kcal !== null && (kcal < 1500 || kcal > 6000)) reasons.push('Ø kcal ' + kcal + ' ist ungewöhnlich.');
      if (protein !== null && protein > 300) reasons.push('Ø Protein über 300 g ist ungewöhnlich.');
    }
    return { errors: errors, reasons: reasons, weights: weights, empty: empty };
  }

  /** Mean only with >= 4 weigh-ins. @param {Array<number|null>} ws @returns {number|null} */
  function meanOf(ws) {
    var v = (ws || []).filter(function (/** @type {any} */ x) { return x != null; });
    return v.length < 4 ? null : v.reduce(function (/** @type {number} */ a, /** @type {any} */ b) { return a + Number(b); }, 0) / v.length;
  }

  /** @param {{sleep:string|null, energy:number|null}} s @returns {string} plain-language effect of the readiness code (CLAUDE.md Prinzip 7) */
  function readinessEffect(s) {
    if (!s.sleep || !s.energy) return '';
    if (s.sleep === 'C' && s.energy === 3) return 'Je Übung 1 Satz weniger, Last halten.';
    if (s.sleep === 'C' || s.energy === 3) return 'Top-Set nicht über den letzten Wert steigern.';
    return 'Plan wie geplant.';
  }

  // ---------------- Verlauf: correct a saved set of a past session (set_edit) ----------------
  var HIST_MAX_WEEKS_BACK = 26; // server reads a bounded Sets window (Api_history.gs)

  /**
   * P9: filter of the loaded week (session type, exercise, free text over exercise name and date); never mutates the input.
   * @param {any} data {sessions} @param {{type?:string, ex?:string, q?:string}} f @returns {{sessions:any[], count:number}}
   */
  function filterHist(data, f) {
    var q = String((f && f.q) || '').trim().toLowerCase(), out = /** @type {any[]} */ ([]), count = 0;
    ((data && data.sessions) || []).forEach(function (/** @type {any} */ se) {
      if (f && f.type && se.type !== f.type) return;
      var exs = (se.exercises || []).filter(function (/** @type {any} */ ex) {
        return (!f || !f.ex || ex.name === f.ex) && (!q || String(ex.name).toLowerCase().indexOf(q) >= 0 || String(se.date).indexOf(q) >= 0 || String(se.date).split('-').reverse().join('.').indexOf(q) >= 0);
      });
      if (!exs.length) return;
      exs.forEach(function (/** @type {any} */ ex) { (ex.sets || []).forEach(function (/** @type {any} */ x) { count += x.setsCount || 1; }); });
      out.push(Object.assign({}, se, { exercises: exs }));
    });
    return { sessions: out, count: count };
  }
  /** @param {any} data @returns {{types:string[], exercises:string[]}} distinct values of the loaded week for the filter dropdowns */
  function histOptions(data) {
    var t = /** @type {string[]} */ ([]), e = /** @type {string[]} */ ([]);
    ((data && data.sessions) || []).forEach(function (/** @type {any} */ se) {
      if (se.type && t.indexOf(se.type) < 0) t.push(se.type);
      (se.exercises || []).forEach(function (/** @type {any} */ ex) { if (ex.name && e.indexOf(ex.name) < 0) e.push(ex.name); });
    });
    return { types: t.sort(), exercises: e.sort(function (a, b) { return a.localeCompare(b, 'de', { numeric: true }); }) };
  }
  /**
   * P10: the sets of already filtered sessions as flat table rows (kg parsed from the German raw text, blank/unreadable -> null).
   * @param {any[]} sessions @returns {Array<{sessionId:string, setId:string, date:string, type:string, ex:string, setNo:number|null, weightRaw:string, kg:number|null, reps:number|null, rir:number|null}>}
   */
  function histRows(sessions) {
    var out = /** @type {any[]} */ ([]);
    (sessions || []).forEach(function (/** @type {any} */ se) {
      (se.exercises || []).forEach(function (/** @type {any} */ ex) {
        (ex.sets || []).forEach(function (/** @type {any} */ x) {
          var raw = x.weightRaw == null ? '' : String(x.weightRaw), kg = raw.trim() === '' ? null : Number(raw.replace(',', '.'));
          out.push({ sessionId: se.sessionId, setId: x.setId, date: se.date, type: se.type || '', ex: ex.name, setNo: x.setNo == null ? null : x.setNo, weightRaw: raw,
            kg: kg !== null && isFinite(kg) ? kg : null, reps: x.reps == null ? null : x.reps, rir: x.rir == null ? null : x.rir });
        });
      });
    });
    return out;
  }
  /**
   * P10: stable sort by one column. Empty values (null or '') always come last, ascending or descending; numbers numerically, text with localeCompare('de', numeric).
   * @param {any[]} rows @param {string} key @param {string} dir 'asc'|'desc' @returns {any[]}
   */
  function sortRows(rows, key, dir) {
    var m = dir === 'desc' ? -1 : 1;
    return rows.map(function (r, i) { return { r: r, i: i }; }).sort(function (a, b) {
      var x = a.r[key], y = b.r[key], xe = x == null || x === '', ye = y == null || y === '';
      if (xe || ye) return xe && ye ? a.i - b.i : xe ? 1 : -1;
      var c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'de', { numeric: true });
      return c ? c * m : a.i - b.i;
    }).map(function (o) { return o.r; });
  }
  /** One saved set as text, e.g. "62,5 × 8 @ RIR 2". @param {any} s @returns {string} */
  function histSetText(s) {
    if (s.status === 'skipped') return 'übersprungen';
    var w = s.weightRaw !== '' && s.weightRaw != null ? String(s.weightRaw) : '–';
    return w + ' × ' + (s.reps == null ? '–' : s.reps) + (s.rir != null ? ' @ RIR ' + fmtNum(s.rir) : '');
  }

  /**
   * Client check of an edit form (same limits as ApiCore.validateOp: reps 0-50, RIR 0-5; a done set needs a real RIR, like the runner).
   * @param {{weight:string, reps:string, rir:string}} v @returns {{ok:boolean, err:string, weightRaw:string, reps:number, rir:number}}
   */
  function validateHistEdit(v) {
    var fail = function (/** @type {string} */ m) { return { ok: false, err: m, weightRaw: '', reps: 0, rir: 0 }; };
    var weightRaw = String(v.weight == null ? '' : v.weight).trim();
    if (weightRaw === '') return fail('Gewicht fehlt.');
    var reps = num(v.reps), rir = num(v.rir);
    if (reps === null || reps !== reps || !Number.isInteger(reps) || reps < 0 || reps > 50) return fail('Wiederholungen: ganze Zahl von 0 bis 50.');
    if (rir === null || rir !== rir || rir < 0 || rir > 5) return fail('RIR: Zahl von 0 bis 5.');
    return { ok: true, err: '', weightRaw: weightRaw, reps: reps, rir: rir };
  }

  /** The set_edit payload: stored skeleton from the server (supersedesId = the LATEST Set_ID) + the edited values. @param {any} base @param {{weightRaw:string, reps:number, rir:number}} v */
  function histEditPayload(base, v) { return Object.assign({}, base, { weightRaw: v.weightRaw, reps: v.reps, rir: v.rir }); }

  /** @param {string} iso @param {number} n weeks @returns {string} */
  function addWeeks(iso, n) { return addDays(iso, n * 7); }

  var RETRO_TYPES = [['Pull', 'Pull'], ['Push', 'Push'], ['LegsA', 'Legs A'], ['Upper', 'Upper'], ['FullBody', 'Full Body'], ['FBPush', 'Ganzkörper Push'], ['FBPull', 'Ganzkörper Pull'], ['Lower', 'Lower'], ['Gaps', 'Lücken'], ['Other', 'Andere']];
  var GYM_ID_RE = /^[A-Za-z0-9_\-:.]{1,64}$/;

  /** "10.11.2026" or "2026-11-10" -> ISO, '' when not a real date. @param {string} v @returns {string} */
  function parseDateInput(v) {
    var s = String(v == null ? '' : v).trim(), m;
    var iso = '';
    if ((m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s))) iso = m[3] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[1]).slice(-2);
    else if (/^\d{4}-\d{2}-\d{2}$/.test(s)) iso = s;
    if (!iso || isNaN(Date.parse(iso + 'T00:00:00Z'))) return '';
    return new Date(Date.parse(iso + 'T00:00:00Z')).toISOString().slice(0, 10) === iso ? iso : '';
  }

  /** @returns {string} the runner's localStorage key of the last used gym (one source, not a copy) */
  function gymKey() { var g = /** @type {any} */ (globalThis); return String((g.TcRunner || require('./runner.js')).GYM_KEY); }
  /** @returns {any} the shared picker/catalogue module (global in the browser, require under Node) */
  function picker() { var g = /** @type {any} */ (globalThis); return g.TcPicker || require('./picker.js'); }
  function settingsRef() { var g = /** @type {any} */ (globalThis); return g.TcSettings || require('./settings.js'); }
  function prefsRef() { var g = /** @type {any} */ (globalThis); return g.TcPrefs || require('./prefs.js'); }
  function outlookRef() { var g = /** @type {any} */ (globalThis); return g.TcOutlook || require('./outlook.js'); }
  /** Catalogue type key (pull, push, legsa, upper, fullbody, other) -> the RETRO_TYPES value the session_start carries, '' when none. @param {string} key @returns {string} */
  function retroTypeOf(key) {
    var k = picker().typeKey(key);
    for (var i = 0; i < RETRO_TYPES.length; i++) if (picker().typeKey(RETRO_TYPES[i][0]) === k) return RETRO_TYPES[i][0];
    return '';
  }
  /** Bounds of the date input: today and today minus HIST_MAX_WEEKS_BACK weeks (never looser than the buildRetroOps check). @param {string} today @returns {{min:string, max:string}} */
  function retroDateBounds(today) { return { min: addWeeks(today, -HIST_MAX_WEEKS_BACK), max: today }; }
  /**
   * Exercises of the template for type + gym as form rows: one row per planned set, reps = the template's lower rep bound, weight = the weight of the
   * same set at that gym last time (else the last known set, else empty), RIR empty. null when the catalogue has no template for the pair.
   * @param {any} cat catalogue @param {any} boot bootstrap data @param {string} type RETRO_TYPES value @param {string} gym gym id
   * @returns {Array<{name:string, exerciseId:string, sets:Array<{w:string, r:string, i:string}>, planned:boolean, touched:boolean}>|null}
   */
  function prefillRetro(cat, boot, type, gym) {
    var P = picker();
    var lines = P.templateFor(cat, type, gym);
    if (!lines) return null;
    return lines.map(function (/** @type {any} */ l) {
      var lw = P.lastWeights(boot, l.exerciseId, gym);
      var sets = [];
      for (var i = 0; i < Math.max(1, Math.min(20, Number(l.sets) || 1)); i++) sets.push({ w: lw.length ? (lw[i] != null ? lw[i] : lw[lw.length - 1]) : '', r: l.reps ? String(l.reps) : '', i: l.rir != null && l.rir >= 0 && l.rir <= 5 ? String(l.rir) : '' });
      return { name: l.name, exerciseId: l.exerciseId, sets: sets, planned: true, touched: false };
    });
  }
  /**
   * D169: one picked exercise of the Nachtrag picker as a form row. Weight = the first set of the last session at that gym
   * (as before); reps and RIR are inherited from the template line of type + gym (the session's concept), so changing/adding
   * an exercise in the form does not reset Wdh/RIR to empty. Free text (no exerciseId) keeps empty reps/RIR.
   * @param {any} cat catalogue @param {any} boot bootstrap data @param {string} type RETRO_TYPES value @param {string} gym gym id @param {{name:string, exerciseId?:string}} sel picker pick
   * @returns {{name:string, exerciseId:string, sets:Array<{w:string,r:string,i:string}>}}
   */
  function pickedRetroRow(cat, boot, type, gym, sel) {
    var P = picker();
    var lw = sel.exerciseId ? P.lastWeights(boot, sel.exerciseId, gym) : [];
    var lines = P.templateFor(cat, type, gym) || [];
    /** @type {any} */ var line = null;
    if (sel.exerciseId) lines.forEach(function (/** @type {any} */ l) { if (!line && l.exerciseId === sel.exerciseId) line = l; });
    var reps = line && line.reps != null && line.reps !== '' ? String(line.reps) : '';
    var rir = line && line.rir != null && line.rir >= 0 && line.rir <= 5 ? String(line.rir) : '';
    return { name: sel.name, exerciseId: String(sel.exerciseId || ''), sets: [{ w: lw.length ? (lw[0] != null ? lw[0] : '') : '', r: reps, i: rir }] };
  }
  /**
   * Save gate: validate FIRST (a missing RIR is reported with the exercise name), and only a fully valid form asks about untouched plan values.
   * @param {any} f form (date, type, gym, min, exs) @param {string} today @param {Record<string,string>|null} alias @param {() => number} random
   * @returns {{ok:boolean, err:string, sessionId:string, date:string, ops:Array<{type:string, payload:any}>, confirm:string[]}}
   */
  function retroPrepare(f, today, alias, random) {
    var r = buildRetroOps({ date: f.date, type: f.type, gym: f.gym, min: f.min, exs: f.exs }, today, alias, random);
    var named = f.exs.filter(function (/** @type {any} */ e) { return e.sets.some(function (/** @type {any} */ s) { return s.w.trim() || s.r.trim() || s.i.trim(); }); });
    return Object.assign({ confirm: /** @type {string[]} */ ([]) }, r, { confirm: r.ok ? untouchedPlanned(named) : /** @type {string[]} */ ([]) });
  }
  /** RIR chips of the Nachtrag form. An empty RIR is rejected by validateHistEdit, so there is no empty chip; "andere" opens the text field for half values. */
  var RIR_CHIPS = ['0', '1', '2', '3', '4', '5'];
  /** Prefilled exercises nobody edited or confirmed ("wie geplant"): planned values must not be logged silently as performed. @param {any[]} exs @returns {string[]} names */
  function untouchedPlanned(exs) { return (exs || []).filter(function (e) { return e && e.planned && !e.touched; }).map(function (e) { return String(e.name || ''); }); }
  /** @param {any} f @returns {boolean} true when every exercise of the form is an untouched prefill (or there are none) */
  function onlyUntouchedPlanned(f) { return !f.dirty && f.exs.every(function (/** @type {any} */ e) { return e.planned && !e.touched; }); }
  /** No template for the new type/gym: untouched planned rows would be stale, so they go; rows the user touched stay. @param {any} f */
  function clearUntouchedPlanned(f) { if (onlyUntouchedPlanned(f)) f.exs = []; }
  /**
   * The date input changed: set the date; the weekday proposes the type unless the user chose one. Untouched rows follow the type silently; a weekday
   * without a session (Di/Do) clears an untouched prefill with the type. With touched rows nothing is replaced here: the proposed type is RETURNED and the
   * caller asks (inline confirm) before switching; '' = nothing to ask. @param {any} f @param {string} iso @returns {string} proposed type needing confirmation or ''
   */
  function applyRetroDate(f, iso) {
    f.date = iso;
    if (f.typeTouched) return '';
    var nt = retroTypeOf(picker().weekdayType(iso));
    if (nt === f.type) return '';
    if (!onlyUntouchedPlanned(f)) return nt; // touched rows (Di/Do: nt is '' and the previous type simply stays)
    f.type = nt; if (!nt) f.exs = [];
    return '';
  }
  /** Options of a Nachtrag dropdown: a current value that is not in the list (empty type on Di/Do, no gym yet) gets a "wählen …" placeholder, so the box never shows a value the form does not hold. @param {Array<[string,string]>} opts @param {string} cur @returns {Array<[string,string]>} */
  function ddOptions(opts, cur) {
    return opts.some(function (o) { return o[0] === cur; }) ? opts : /** @type {Array<[string,string]>} */ ([['', 'wählen …']]).concat(opts);
  }
  /** Reorders the exercises of the Nachtrag form (d = -1 up, +1 down); the order in the saved sets (exerciseOrder) follows. @param {any} f @param {number} xi @param {number} d @returns {boolean} true when it moved */
  function moveRetroExercise(f, xi, d) {
    if (!picker().moveItem(f.exs, xi, d)) return false;
    f.dirty = true;
    return true;
  }
  /** "Satz +": the new set starts with the previous set's weight, reps and RIR. @param {{w:string,r:string,i:string}|undefined} last @returns {{w:string,r:string,i:string}} */
  function nextRetroSet(last) { return { w: last ? last.w : '', r: last ? last.r : '', i: last ? last.i : '' }; }

  /**
   * Retroactive session (phone forgotten): the form -> ordered ops session_start, set_add per set, session_finish (retro). Pure; the caller enqueues in order.
   * Independent of today: the date is the chosen one (never later than today, at most HIST_MAX_WEEKS_BACK weeks back), no readiness, no plan, and the finish
   * carries retro:true so the server does not start the follow-up plan job. Exercise names resolve through the alias map exactly like "+ Übung" in the
   * runner; an unknown name is stored as typed with exerciseId '' (unmapped, counted after assignment). Block_Week stays empty (not derivable on the client).
   * @param {{date:string, type:string, gym:string, min:string, exs:Array<{name:string, exerciseId?:string, sets:Array<{w:string, r:string, i:string}>}>}} f
   * @param {string} today ISO @param {Record<string,string>|null} alias lower-case name -> Exercise_ID @param {() => number} random
   * @returns {{ok:boolean, err:string, sessionId:string, date:string, ops:Array<{type:string, payload:any}>}}
   */
  function buildRetroOps(f, today, alias, random) {
    var fail = function (/** @type {string} */ m) { return { ok: false, err: m, sessionId: '', date: '', ops: [] }; };
    var date = parseDateInput(f.date);
    if (!date) return fail('Datum bitte als TT.MM.JJJJ eingeben.');
    if (date > today) return fail('Das Datum liegt in der Zukunft.');
    if (date < addWeeks(weekOfIso(today), -HIST_MAX_WEEKS_BACK)) return fail('Das Datum ist zu weit zurück (höchstens ' + HIST_MAX_WEEKS_BACK + ' Wochen).');
    if (!RETRO_TYPES.some(function (t) { return t[0] === f.type; })) return fail('Bitte den Einheitstyp wählen.');
    var gym = String(f.gym || '').trim();
    if (!GYM_ID_RE.test(gym)) return fail('Bitte ein Gym wählen oder eine Gym-ID eingeben (Buchstaben, Ziffern, _ - : .).');
    var minRaw = String(f.min == null ? '' : f.min).trim();
    var min = minRaw === '' ? null : num(minRaw);
    if (minRaw !== '' && (min === null || min !== min || !Number.isInteger(min) || min < 0 || min > 600)) return fail('Dauer: ganze Minuten von 0 bis 600 (oder leer lassen).');
    if (f.exs.length > 99) return fail('Höchstens 99 Übungen pro Nachtrag.');
    var exs = f.exs.filter(function (e) { return e.sets.some(function (s) { return s.w.trim() || s.r.trim() || s.i.trim(); }) || (String(e.name || '').trim() !== '' && !e.exerciseId); }); // a picked row (id) without values is dropped; a typed name without values still reports the missing set
    if (!exs.length) return fail('Mindestens eine Übung mit einem Satz eintragen.');
    var rid = function (/** @type {number} */ n) { var a = 'abcdefghijklmnopqrstuvwxyz0123456789', o = ''; for (var i = 0; i < n; i++) o += a.charAt(Math.floor(random() * a.length)); return o; };
    var sessionId = 'SES-' + date + '-' + rid(5);
    /** @type {Array<{type:string, payload:any}>} */ var ops = [{ type: 'session_start', payload: { sessionId: sessionId, date: date, sessionType: f.type, gymId: gym, timeBudgetMin: Math.min(240, Math.max(10, min || 60)) } }];
    for (var x = 0; x < exs.length; x++) {
      var name = String(exs[x].name || '').trim();
      if (!name) return fail('Übung ' + (x + 1) + ': Name fehlt.');
      var key = name.toLowerCase();
      var hit = exs[x].exerciseId ? String(exs[x].exerciseId) : (alias && Object.prototype.hasOwnProperty.call(alias, key) ? String(alias[key]) : ''); // a picked catalogue exercise carries its id: no name lookup
      var sets = exs[x].sets.filter(function (s) { return s.w.trim() || s.r.trim() || s.i.trim(); });
      if (!sets.length) return fail(name + ': mindestens ein Satz.');
      if (sets.length > 50) return fail(name + ': höchstens 50 Sätze.');
      if (name.length > 200) return fail('Übung ' + (x + 1) + ': Name zu lang (höchstens 200 Zeichen).');
      var slotId = 'x' + (x + 1) + rid(3);
      for (var k = 0; k < sets.length; k++) {
        var v = validateHistEdit({ weight: sets[k].w, reps: sets[k].r, rir: sets[k].i });
        if (!v.ok) return fail(name + ', Satz ' + (k + 1) + ': ' + v.err);
        ops.push({ type: 'set_add', payload: { sessionId: sessionId, slotId: slotId, date: date, setNo: k + 1, exerciseId: hit, exerciseTyped: name, role: 'work', exerciseOrder: x, supersetGroup: '', round: null,
          newDevice: false, deviation: false, notes: hit ? '' : 'unmapped', weightRaw: v.weightRaw, reps: v.reps, rir: v.rir } });
      }
    }
    ops.push({ type: 'session_finish', payload: { sessionId: sessionId, status: 'finished', sessionMin: min == null ? '' : min, sessionRpe: '', retro: true } });
    return { ok: true, err: '', sessionId: sessionId, date: date, ops: ops };
  }


  // ---------------- tiny DOM builder ----------------
  /**
   * @param {string} tag @param {Record<string, any>|null} attrs @param {Array<any>|string=} kids strings become text nodes
   * @returns {HTMLElement}
   */
  function h(tag, attrs, kids) {
    var doc = /** @type {any} */ (globalThis).document;
    var el = doc.createElement(tag);
    var a = attrs || {};
    Object.keys(a).forEach(function (k) {
      var v = a[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.setAttribute('style', v);
      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);
      else if (k === 'value') /** @type {any} */ (el).value = v;
      else if (k === 'disabled') /** @type {any} */ (el).disabled = true;
      else el.setAttribute(k, v === true ? '' : String(v));
    });
    var list = typeof kids === 'string' ? [kids] : (kids || []);
    list.forEach(function (/** @type {any} */ c) { if (c == null || c === false) return; el.appendChild(typeof c === 'string' || typeof c === 'number' ? doc.createTextNode(String(c)) : c); });
    return el;
  }
  /* E-8 Darstellung (D136): shared inline styles read the theme/size CSS vars — hardcoded colors here would override them */
  var BTN = 'min-height:var(--tc-btn-min);min-width:44px;font-size:var(--tc-font);padding:6px 10px;border-radius:var(--tc-radius);border:1px solid var(--ln);background:var(--card);color:var(--ink);';
  var BTN_ON = 'min-height:var(--tc-btn-min);min-width:44px;font-size:var(--tc-font);padding:6px 10px;border-radius:var(--tc-radius);border:2px solid var(--ink);background:var(--ink);color:var(--bg);font-weight:700;';
  var CARD = 'background:var(--card);border:1px solid var(--ln);border-radius:var(--tc-radius);padding:12px;margin:0 0 10px;';
  var MUTED = 'color:var(--mu);font-size:14px;';

  // ---------------- module ----------------
  /** @param {any} ctx */
  function init(ctx) {
    var root = /** @type {HTMLElement} */ (ctx.root);
    if (!root) return;
    /** @type {{hist:{weekStart:string, data:any, err:string, open:string, editing:any, msg:string, add:any, stale:boolean, dirtyWeek:string, f?:{type:string, ex:string, q:string}, view?:string, sort?:{key:string, dir:string}}, trend:{ex:string, state:string, data:any, err:string, seq?:number}, formDirty:boolean, chartDays:number, tab:string, inbox:any[]|null, inboxAt:string, inboxErr:string, inboxOpen?:boolean, decideBusy?:string, decideLast?:string, exerciseOptions?:any[], muscles?:any[], assignBusy?:string, assignNew?:Record<string,{open:boolean,name:string,muscle:string}>, assignSel?:Record<string,string>, adjustOpen?:Record<string,boolean>, adjustText?:Record<string,string>, week:any, weekAt:string, weekErr:string, body:any, bodyErr:string, ready:any, form:any, confirm:string[]|null, msg:string, einst:any, einstSeq:number, rdlg?:{open:boolean, idx:number, ids:string[]}|null, wpOpen?:boolean, wp?:{state:string, data:any, err:string, seq:number}, _seen:Record<string,string>}} */
    var st = { hist: { weekStart: '', data: null, err: '', open: '', editing: null, msg: '', add: null, stale: false, dirtyWeek: '' }, trend: { ex: '', state: '', data: null, err: '' }, formDirty: false, chartDays: 0, tab: 'heute', inbox: null, inboxAt: '', inboxErr: '', exerciseOptions: [], muscles: [], assignBusy: '', assignNew: {}, assignSel: {}, adjustOpen: {}, adjustText: {}, week: null, weekAt: '', weekErr: '', body: null, bodyErr: '', ready: null, form: null, confirm: null, msg: '', einst: null, einstSeq: 0, wpOpen: false, wp: { state: '', data: null, err: '', seq: 0 }, _seen: {} };
    var today = function () { return ctx.isoToday(); };
    var weekStart = function () { return weekOfIso(today()); };
    /** @param {string} k @returns {any} */
    var lsJson = function (k) { try { var r = ctx.lsGet(k); return r ? JSON.parse(r) : null; } catch { return null; } };

    var external = !!ctx.externalNav; // TcFlow owns the tab bar and the Heute flow: this module only draws Woche, Einstellungen and the Körper Verlauf
    var savedTab = external ? null : ctx.lsGet(LS_TAB);
    if (savedTab && TABS.some(function (t) { return t[0] === savedTab; })) st.tab = savedTab;
    var deep = ctx.deep || {}; // deep link (?view=tabelle&period=4w, validated server-side by ApiCore.deepLink)
    if (deep.view === 'tabelle' || deep.view === 'trend') st.hist.view = deep.view;
    if (deep.period === '4w') st.chartDays = 28; else if (deep.period === 'all') st.chartDays = 0;
    var cw = lsJson(LS_WEEK);
    if (cw && cw.weekStart === weekStart()) { st.week = cw.data; st.weekAt = cw.at || ''; }
    var ci = lsJson(LS_INBOX);
    if (ci && Array.isArray(ci.items)) { st.inbox = ci.items; st.inboxAt = ci.at || ''; }
    var cb = lsJson(LS_BODY);
    if (cb && cb.weekStart === weekStart()) st.body = cb.data;
    var cr = lsJson(LS_READY);
    if (cr && cr.date === today()) st.ready = cr;

    // ---- data ----
    /** P5 request counters: only the newest answer of each read is drawn */
    var seqWeek = 0, seqBody = 0, seqInbox = 0;
    /** @returns {Promise<void>} */
    function loadWeek() {
      st.weekErr = ''; if (st.tab === 'woche') loadInbox();
      var seq = ++seqWeek, day = today();
      return ctx.call('api_weekVolume', day).then(function (/** @type {any} */ env) {
        if (seq !== seqWeek || day !== today()) return; // P5: superseded or the day changed while the answer was on its way
        if (env && env.ok && env.data) {
          st.week = env.data; st.weekAt = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
          ctx.lsSet(LS_WEEK, JSON.stringify({ weekStart: env.data.weekStart, at: st.weekAt, data: env.data }));
        } else st.weekErr = (env && env.err && env.err.msg) || 'Woche konnte nicht geladen werden.';
      }, function () { if (seq === seqWeek && day === today()) st.weekErr = 'Keine Verbindung, zeige den Zwischenspeicher.'; }).then(function () { if (st.tab === 'woche' || st.tab === 'heute') render(); });
    }
    /** @returns {Promise<void>} */
    function loadBody() {
      st.bodyErr = '';
      var seq = ++seqBody, ws = weekStart();
      return Promise.resolve(ctx.call('api_bodyState', ws)).then(function (/** @type {any} */ env) {
        if (seq !== seqBody || ws !== weekStart()) return; // P5: superseded or the week changed meanwhile
        if (env && env.ok && env.data) {
          st.body = env.data; if (!st.formDirty) st.form = null; // typed values must survive a late answer
          ctx.lsSet(LS_BODY, JSON.stringify({ weekStart: ws, data: env.data }));
        } else st.bodyErr = (env && env.err && env.err.msg) || 'Körperdaten konnten nicht geladen werden.';
      }, function () { if (seq === seqBody && ws === weekStart()) st.bodyErr = 'Keine Verbindung, zeige den Zwischenspeicher.'; }).then(function () { if (st.tab === 'koerper') render(); });
    }
    /** MIG-43/FN-13: pending and deferred proposals for the Woche tab. @returns {Promise<void>} */
    function loadInbox() {
      st.inboxErr = '';
      var seq = ++seqInbox;
      var proposalsReq = ctx.call('api_listProposals').then(function (/** @type {any} */ env) {
        if (seq !== seqInbox) return; // P5: an older answer never replaces a newer one
        if (env && env.ok && env.data) {
          st.inbox = env.data.items || [];
          st.inboxAt = new Date().toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
          ctx.lsSet(LS_INBOX, JSON.stringify({ at: st.inboxAt, items: st.inbox }));
        } else st.inboxErr = (env && env.err && env.err.msg) || 'Vorschläge konnten nicht geladen werden.';
      }, function () {
        if (seq !== seqInbox) return;
        st.inboxErr = st.inbox ? 'Vorschläge: keine Verbindung, Zwischenspeicher' + (st.inboxAt ? ' von ' + st.inboxAt : '') + '.' : 'Vorschläge: keine Verbindung.';
      });
      var optionsReq = ctx.call('api_exerciseOptions').then(function (/** @type {any} */ env) {
        if (seq !== seqInbox) return;
        if (env && env.ok && env.data) { st.exerciseOptions = env.data.options || []; st.muscles = env.data.muscles || []; }
      }, function () { /* offline: dropdown stays empty */ });
      return Promise.all([proposalsReq, optionsReq]).then(function () {
        if (st.tab === 'woche' || st.tab === 'heute') render();
      });
    }
    /** FN-13: send one decision (online only: a decision needs the current Rev), then reload the list. @param {any} it @param {string} decision @param {(env:any)=>void=} onDone optional hook after the answer (used by the research dialog to advance) */
    function decideItem(it, decision, onDone) {
      if (st.decideBusy) return;
      st.decideBusy = it.id; st.decideLast = ''; render();
      ctx.decide(it.id, decision, it.rev != null ? Number(it.rev) : 0).then(function (/** @type {any} */ env) { /* rev fehlt -> 0 loest serverseitig STALE_REV aus (Liste neu laden) statt VALIDATION */
        st.decideLast = decideMessage(env);
        if (typeof onDone === 'function') { try { onDone(env); } catch { /* dialog hook must never break the decide flow */ } }
        return loadInbox();
      }, function () { st.decideLast = 'Keine Verbindung: Entscheidung nicht gespeichert.'; }).then(function () { st.decideBusy = ''; render(); });
    }
    /** D151 inline assign: assign an unmapped exercise to a catalogue candidate directly from the plan card, then reload inbox + week. @param {string} exerciseId @param {string} candidateId */
    function assignExercise(exerciseId, candidateId) {
      if (st.assignBusy) return;
      if (!candidateId) { st.decideLast = 'Bitte zuerst eine Übung aus dem Katalog wählen.'; render(); return; }
      st.assignBusy = exerciseId; st.decideLast = ''; render();
      var opId = 'OP_asg-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); // never embeds the exercise id (server: ApiCore.idOk, 1-64 chars)
      ctx.call('api_assignExercise', opId, exerciseId, candidateId).then(function (/** @type {any} */ env) {
        st.decideLast = env && env.ok ? 'Übung zugeordnet: ' + exerciseId + ' → ' + candidateId + '.' : (env && env.err && env.err.msg) || 'Zuordnung fehlgeschlagen.';
        return loadInbox();
      }, function () { st.decideLast = 'Keine Verbindung: Zuordnung nicht gespeichert.'; }).then(function () { st.assignBusy = ''; if (st.tab === 'woche') loadWeek(); render(); });
    }
    /** D151b: create a new catalogue exercise (name + muscle) and assign it to the unmapped exercise in one call, then reload. @param {string} aliasFor @param {string} name @param {string} muscle */
    function createExercise(aliasFor, name, muscle) {
      if (st.assignBusy) return;
      if (!String(name || '').trim()) { st.decideLast = 'Bitte zuerst einen Namen für die neue Übung eingeben.'; render(); return; }
      if (!muscle) { st.decideLast = 'Bitte eine Muskelgruppe wählen.'; render(); return; }
      st.assignBusy = aliasFor; st.decideLast = ''; render();
      var opId = 'OP_new-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36); // never embeds the exercise id (server: ApiCore.idOk, 1-64 chars)
      ctx.call('api_createExercise', opId, String(name).trim(), muscle, aliasFor).then(function (/** @type {any} */ env) {
        st.decideLast = env && env.ok ? 'Neue Übung angelegt und zugeordnet: ' + String(name).trim() + ' → ' + aliasFor + '.' : (env && env.err && env.err.msg) || 'Anlegen fehlgeschlagen.';
        return loadInbox();
      }, function () { st.decideLast = 'Keine Verbindung: Übung nicht angelegt.'; }).then(function () { st.assignBusy = ''; if (st.tab === 'woche') loadWeek(); render(); });
    }
    /** D165: ask for ONE AG-03 KI review of a stored plan proposal (async job; the verdict lands in the item's Prüfung line). @param {any} it */
    function reviewItem(it) {
      if (st.decideBusy) return;
      st.decideLast = '';
      var opId = 'OP_rvw-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      ctx.call('api_enqueueJob', 'plan_review', { proposalId: it.id }, opId).then(function (/** @type {any} */ env) {
        if (env && env.ok) {
          st.decideLast = 'KI-Prüfung angefordert. Das Ergebnis erscheint gleich unter dem Vorschlag (Aktualisieren).';
          ctx.call('api_processJobs').then(function () { loadInbox(); }, function () { /* the time trigger is the safety net */ });
          setTimeout(function () { loadInbox(); }, 20000);
        } else st.decideLast = (env && env.err && env.err.msg) || 'KI-Prüfung konnte nicht angefordert werden.';
      }, function () { st.decideLast = 'Keine Verbindung: KI-Prüfung nicht angefordert.'; }).then(function () { render(); });
    }
    /** D164: prompt-based adjust of a pending daily-plan proposal: one revision planner run with the user instruction + the current draft as findings. @param {any} it */
    function adjustItem(it) {
      var txt = String(((st.adjustText || {})[it.id]) || '').trim();
      if (!txt) { st.decideLast = 'Bitte zuerst beschreiben, was angepasst werden soll.'; render(); return; }
      if (!it.planDate) { st.decideLast = 'Dieser Vorschlag hat kein Datum zum Anpassen.'; render(); return; }
      st.decideLast = '';
      var opId = 'OP_adj-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      ctx.call('api_enqueueJob', 'daily_plan', { date: it.planDate, revisionOf: it.id, instruction: txt.slice(0, 300) }, opId).then(function (/** @type {any} */ env) {
        if (env && env.ok) {
          st.decideLast = 'Anpassung läuft: ein überarbeiteter Vorschlag erscheint gleich (Aktualisieren).';
          (st.adjustOpen || (st.adjustOpen = {}))[it.id] = false;
          ctx.call('api_processJobs').then(function () { loadInbox(); }, function () { /* the time trigger is the safety net */ });
        } else st.decideLast = (env && env.err && env.err.msg) || 'Anpassung konnte nicht angefordert werden.';
      }, function () { st.decideLast = 'Keine Verbindung: Anpassung nicht angefordert.'; }).then(function () { render(); });
    }
    /** @returns {any|null} Woche data to show: server copy, else bootstrap fallback */
    var weekData = function () { return st.week || weekFromBootstrap(ctx.bootstrap(), weekStart()); };

    // ---- shared pieces ----
    /** @param {string} title @param {Array<any>} kids */
    var card = function (title, kids) { return h('section', { style: CARD }, [title ? h('h2', { style: 'font-size:18px;margin:0 0 8px;' }, title) : null].concat(kids)); };
    /** @param {string} text @param {string=} color */
    var note = function (text, color) { return h('p', { style: MUTED + (color ? 'color:' + color + ';' : '') + 'margin:6px 0;' }, text); };

    /** One group row: name, number + status WORD (not colour only), bar with corridor band. @param {any} g */
    function groupRow(g) {
      var scaleMax = Math.max(24, g.frac + 2, g.cap != null ? g.cap + 2 : 0);
      var pct = function (/** @type {number} */ v) { return Math.min(100, Math.max(0, (v / scaleMax) * 100)).toFixed(1) + '%'; };
      var c = g.corridor;
      var track = h('div', { style: 'position:relative;height:14px;background:var(--card2);border-radius:var(--tc-radius);overflow:hidden;', 'aria-hidden': 'true' }, [
        c ? h('div', { style: 'position:absolute;top:0;bottom:0;left:' + pct(c[0]) + ';width:calc(' + pct(c[3]) + ' - ' + pct(c[0]) + ');background:var(--chart-seg-a);' }) : null,
        c ? h('div', { style: 'position:absolute;top:0;bottom:0;left:' + pct(c[1]) + ';width:calc(' + pct(c[2]) + ' - ' + pct(c[1]) + ');background:var(--chart-seg-b);' }) : null,
        g.cap != null ? h('div', { style: 'position:absolute;top:0;bottom:0;left:' + pct(g.cap) + ';width:2px;background:var(--bad);' }) : null,
        h('div', { style: 'position:absolute;top:3px;bottom:3px;left:0;width:' + pct(g.frac) + ';background:' + (/** @type {Record<string,string>} */ (STATUS_COLOR)[g.status] || 'var(--info)') + ';border-radius:4px;' }),
      ]);
      var target = g.cap != null ? 'Obergrenze ' + fmtNum(g.cap) : (c ? 'Ziel ' + c[1] + '–' + c[2] + ', akzeptabel ' + c[0] + '–' + c[3] : '');
      var statusTxt = /** @type {Record<string,string>} */ (STATUS_TEXT)[g.status] || g.status;
      return h('div', { style: 'margin:0 0 12px;', role: 'group', 'aria-label': g.name + ' ' + fmtNum(g.frac) + ' Sätze, ' + statusTxt }, [
        h('div', { style: 'display:flex;justify-content:space-between;align-items:baseline;gap:8px;' }, [
          h('strong', null, g.name),
          h('span', { style: 'font-weight:600;color:' + (/** @type {Record<string,string>} */ (STATUS_COLOR)[g.status] || 'var(--ink)') + ';' }, fmtNum(g.frac) + ' · ' + statusTxt),
        ]),
        track,
        target ? h('div', { style: MUTED }, target + (g.sessionMax ? ' · max. ' + fmtNum(g.sessionMax) + ' pro Einheit' : '')) : null,
      ]);
    }

    /** @param {any} d Woche data @returns {HTMLElement|null} D19 hint, D171: each name opens the mapping sheet */
    function unmappedHint(d) {
      if (!d || !d.unmappedCount) return null;
      var n = d.unmappedCount;
      var list = (d.unmapped || []).slice(0, 5).map(function (/** @type {any} */ u) { return typeof u === 'string' ? u : (u && (u.text || u.exerciseRef)) || ''; }).filter(Boolean);
      return h('div', { style: 'background:var(--amber-bg);border-radius:var(--tc-radius);padding:10px 12px;margin:0 0 10px;', role: 'status' }, [
        n + (n === 1 ? ' Übung ist nicht zugeordnet und zählt noch nicht.' : ' Übungen sind nicht zugeordnet und zählen noch nicht.'),
        list.length ? h('div', { style: 'display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 2px;' }, list.map(function (/** @type {string} */ nm) {
          return h('button', { type: 'button', style: BTN, 'aria-label': 'Zuordnen: ' + nm, onclick: function () { openMapName(nm); } }, nm);
        })) : null,
        list.length ? h('div', { style: MUTED }, 'Tippen öffnet die Zuordnung: Katalogübung wählen oder neu anlegen mit Muskelgruppen.') : null,
        n > list.length ? h('div', { style: MUTED }, '… und ' + (n - list.length) + ' weitere') : null,
      ]);
    }

    /** D171: the mapping sheet for a name that was logged earlier (TcExMap owns the DOM and the two server calls). One instance per page. @type {any} */
    var exMapUi = null;
    /** @param {string} name */
    function openMapName(name) {
      var t = /** @type {any} */ (globalThis).TcExMap;
      if (!t || typeof t.create !== 'function') { st.decideLast = 'Zuordnen ist in dieser Version nicht verfügbar.'; render(); return; }
      if (!exMapUi) exMapUi = t.create({ doc: /** @type {any} */ (globalThis).document, call: ctx.call });
      exMapUi.open(name, { onDone: function (/** @type {string} */ msg) { st.decideLast = msg; loadWeek(); render(); } });
    }

    // ---- Heute ----
    function renderHeute() {
      var boot = /** @type {any} */ (ctx.bootstrap());
      var sess = boot && boot.session;
      var kids = [];
      kids.push(h('p', { style: 'margin:0 0 8px;font-weight:600;' }, 'Heute, ' + deDate(today())));
      // E-7 D141 badge: open post-review findings get a banner on Heute; a clean report gets a one-liner
      var revItems = (st.inbox || []).filter(function (/** @type {any} */ it) {
        return it.kind === 'review_finding' && !it.readOnly && String(it.status || 'pending') === 'pending';
      });
      var reports = (st.inbox || []).filter(function (/** @type {any} */ it) { return it.kind === 'report' && it.report; });
      if (revItems.length) kids.push(h('div', { role: 'status', style: 'background:var(--ok-bg);border:1px solid var(--ok);border-radius:var(--tc-radius);padding:8px 10px;margin:0 0 8px;' },
        [h('span', null, 'Auswertung der letzten Einheit: ' + revItems.length + ' offener Befund' + (revItems.length > 1 ? 'e' : '') + '. '), h('button', { type: 'button', style: BTN, onclick: function () { setTab('woche'); } }, 'Ansehen')]));
      else if (reports.length) kids.push(note('Auswertung der letzten Einheit: keine Auffälligkeiten. Details in der Woche.'));
      // plan of the day
      if (sess && (sess.exercises || sess.sessionType || sess.name)) {
        var ex = Array.isArray(sess.exercises) ? sess.exercises : [];
        kids.push(card((sess.name || sess.sessionType || 'Einheit') + (sess.gymId || sess.gym ? ' · ' + (sess.gymId || sess.gym) : ''), [
          sess.estMin ? note('Geschätzt ' + sess.estMin + ' Min' + (sess.limitMin ? ' (Limit ' + sess.limitMin + ')' : '')) : null,
          h('ul', { style: 'margin:0;padding-left:20px;' }, ex.map(function (/** @type {any} */ e) {
            return h('li', { style: 'margin:4px 0;' }, (e.name || e.exerciseTyped || e.exerciseId || 'Übung') + (e.sets ? ' · ' + e.sets + ' Sätze' : ''));
          })),
        ]));
      } else {
        kids.push(card('Plan für heute', [note('Noch kein Plan geladen. Der Plan wird erstellt, sobald der Plan-Generator angebunden ist. Du kannst die Bereitschaft trotzdem eintragen.')]));
      }
      kids.push(readinessCard());
      // week status teaser
      var wd = weekData();
      if (wd) {
        var core = (wd.groups || []).filter(function (/** @type {any} */ g) { return g.core !== false; });
        var low = core.filter(function (/** @type {any} */ g) { return g.status === 'below' || g.status === 'above' || g.status === 'over_cap'; });
        kids.push(card('Wochenstand', [note(low.length ? low.length + ' von ' + core.length + ' Gruppen außerhalb des Korridors (Woche läuft noch).' : 'Alle Gruppen im Korridor.'),
          h('button', { type: 'button', style: BTN, onclick: function () { setTab('woche'); } }, 'Zur Woche')]));
      }
      // body package due
      var due = bodyDue();
      if (due) kids.push(h('div', { style: 'background:var(--info-bg);border-radius:var(--tc-radius);padding:10px 12px;margin:0 0 10px;' }, [due + ' ', h('button', { type: 'button', style: BTN, onclick: function () { setTab('koerper'); } }, 'Zum Körperpaket')]));
      return kids;
    }
    /** @returns {string} text if the body package is overdue, else '' */
    function bodyDue() {
      var hist = st.body && st.body.history;
      var cur = st.body && st.body.current;
      if (cur) return '';
      var last = hist && hist[0] && hist[0].weekStart;
      if (!last) return st.body ? 'Noch kein Körperpaket gespeichert.' : '';
      var days = Math.round((toMs(today()) - toMs(last)) / MS_PER_DAY);
      return days > BODY_DUE_DAYS ? 'Körperpaket fehlt seit ' + days + ' Tagen.' : '';
    }

    function readinessCard() {
      if (ctx.safetyOwnsReadiness) { // single readiness entry: the safety flow (TcSafety) owns chips, "!" and the red-flag questions; Heute only starts
        return card('Training', [note('Bereitschaft und Sicherheitsfragen: im Abschnitt „Bereitschaft“ ausfüllen. Ohne diese Angabe startet das Training nicht.'),
          h('button', { type: 'button', style: BTN_ON, onclick: startSession }, 'Training starten')]);
      }
      var r = st.ready;
      if (r && r.saved) {
        var eff = readinessEffect({ sleep: r.sleep, energy: r.energy });
        return card('Bereitschaft', [h('p', { style: 'margin:0 0 6px;font-size:20px;font-weight:700;' }, r.sleep + r.energy + (r.flag ? '!' : '')),
          eff ? note(eff) : null,
          r.flag ? note('Du hast "!" gemeldet: Es folgen die Sicherheitsfragen. Bis dahin keine Progression, nur schmerzfreie Übungen.', 'var(--bad)') : null,
          note('Gespeichert' + (ctx.queue && ctx.queue.pending() > 0 ? ' (noch in der Warteschlange)' : '') + '.'),
          h('button', { type: 'button', style: r.flag ? BTN : BTN_ON, disabled: !!r.flag, onclick: startSession }, 'Training starten')]);
      }
      var cur = r || { sleep: null, energy: null, flag: false };
      /** @param {string} label @param {Array<[any,string]>} opts @param {string} field @param {any} v */
      var chips = function (label, opts, field, v) {
        return h('div', { style: 'margin:0 0 8px;' }, [h('div', { style: MUTED }, label), h('div', { role: 'radiogroup', 'aria-label': label, style: 'display:flex;gap:8px;flex-wrap:wrap;' },
          opts.map(function (o) {
            return h('button', { type: 'button', role: 'radio', 'aria-checked': String(v === o[0]), style: v === o[0] ? BTN_ON : BTN,
              onclick: function () { st.ready = Object.assign({}, cur, /** @type {any} */ ({ [field]: o[0] })); render(); } }, o[1]);
          }))]);
      };
      var complete = !!(cur.sleep && cur.energy);
      return card('Bereitschaft vor dem Training', [
        chips('Schlaf letzte Nacht', [['A', 'A ≥ 7 h'], ['B', 'B 6–7 h'], ['C', 'C < 6 h']], 'sleep', cur.sleep),
        chips('Frische / Energie', [[1, '1 frisch'], [2, '2 normal'], [3, '3 platt']], 'energy', cur.energy),
        h('button', { type: 'button', role: 'switch', 'aria-checked': String(!!cur.flag), style: cur.flag ? BTN_ON : BTN,
          onclick: function () { st.ready = Object.assign({}, cur, { flag: !cur.flag }); render(); } }, '! etwas tut weh oder ich bin krank'),
        complete ? note('Wirkung: ' + readinessEffect({ sleep: cur.sleep, energy: cur.energy })) : null,
        h('div', null, [h('button', { type: 'button', style: complete ? BTN_ON : BTN, disabled: !complete, onclick: saveReadiness }, 'Los')]),
      ]);
    }
    function saveReadiness() {
      var r = st.ready; if (!r || !r.sleep || !r.energy) return;
      ctx.queue.enqueue('readiness', { sleep: r.sleep, energy: r.energy, flag: !!r.flag, date: today() });
      st.ready = { date: today(), sleep: r.sleep, energy: r.energy, flag: !!r.flag, saved: true };
      ctx.lsSet(LS_READY, JSON.stringify(st.ready));
      ctx.kick(true);
      render();
    }
    function startSession() {
      var detail = { readiness: st.ready, session: ctx.bootstrap() && /** @type {any} */ (ctx.bootstrap()).session };
      try { root.dispatchEvent(new CustomEvent('tc:start-session', { bubbles: true, detail: detail })); } catch { /* no CustomEvent: nothing to start */ }
    }

    // ---- Woche ----

    /* Research Dialog: sequential walk-through of the open research recommendations (principle_* proposals) instead of the flat inbox list. Pure UX layer over decideItem. */
    var RDLG_KINDS = ['principle_param', 'principle_text', 'principle_logic'];
    /** @returns {any[]} open research recommendations in inbox order */
    function researchItems() {
      return (st.inbox || []).filter(function (it) { return !it.readOnly && RDLG_KINDS.indexOf(String(it.kind)) >= 0 && Array.isArray(it.decide) && it.decide.length; });
    }
    function startResearchDialog() {
      var items = researchItems();
      if (!items.length) { st.decideLast = 'Keine offenen Research-Empfehlungen.'; render(); return; }
      st.rdlg = { open: true, idx: 0, ids: items.map(function (/** @type {any} */ it) { return it.id; }) };
      render();
    }
    /** @returns {any|null} the dialog card, or null when closed/finished (never calls render() itself: safe inside the render pass) */
    function researchDialogCard() {
      const rd = st.rdlg;
      if (!rd || !rd.open) return null;
      /** @type {Record<string,any>} */ var byId = {}; (st.inbox || []).forEach(function (/** @type {any} */ it) { byId[it.id] = it; });
      while (rd.idx < rd.ids.length && !byId[rd.ids[rd.idx]]) rd.idx++; /* skip items decided meanwhile (e.g. after a reload) */
      if (rd.idx >= rd.ids.length) { st.rdlg = null; st.decideLast = 'Research Dialog abgeschlossen.'; return null; }
      var it = byId[rd.ids[rd.idx]];
      var m = inboxModel(it);
      var kids = [
        h('strong', null, 'Research Dialog – Schritt ' + (rd.idx + 1) + ' von ' + rd.ids.length),
        h('strong', { style: 'display:block;margin-top:4px;' }, m.title),
        m.summary ? note(m.summary) : null,
        m.rationaleLine ? h('p', { style: 'margin:4px 0;font-style:italic;color:var(--info);' }, 'Begründung: ' + m.rationaleLine) : null,
        m.reviewLine ? h('p', { style: 'margin:6px 0;font-weight:600;' }, m.reviewLine) : null
      ].concat(m.findings.map(function (/** @type {string} */ f) { return h('p', { style: 'margin:4px 0;' }, f); }),
        [(it.content || []).length ? h('details', { style: 'margin:2px 0;' }, [h('summary', { style: 'min-height:32px;cursor:pointer;font-weight:600;' }, 'Inhalt (' + (it.content || []).length + ')')].concat((it.content || []).map(function (/** @type {string} */ c) { return h('p', { style: 'margin:2px 0;' }, c); }))) : null],
        [h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;' }, decisionButtons(it).map(function (/** @type {any} */ b) {
          return h('button', { type: 'button', style: BTN, disabled: st.decideBusy ? true : null, 'aria-label': b.label + ': ' + m.title, onclick: function () { decideItem(it, b.decision, function (/** @type {any} */ env) { if (env && env.ok && env.data) rd.idx++; }); } }, b.label);
        }).concat([h('button', { type: 'button', style: BTN, 'aria-label': 'Research Dialog beenden', onclick: function () { st.rdlg = null; render(); } }, 'Dialog beenden')]))]);
      return card('Research Dialog', kids);
    }

    /** MIG-43: the proposal inbox card(s) of the Woche tab. Buttons come from item.decide (server): reject/report never offer accept. @returns {Array<any>} */
    function inboxCards() {
      var kids = [];
      var rdlgCard = researchDialogCard(); if (rdlgCard) kids.push(rdlgCard); /* research dialog sits on top while open */
      if (st.inboxErr) kids.push(note(st.inboxErr, 'var(--bad)'));
      var items = st.inbox || [];
      if (!items.length) { if (st.decideLast) kids.push(h('p', { style: 'margin:6px 0;font-weight:600;color:var(--info);', role: 'status' }, st.decideLast)); if (st.inboxErr) kids.push(card('Handlungsbedarf', [note('Unbekannt: Die Vorschläge konnten nicht geladen werden.')])); return kids; }
      var doneRaw = lsJson(LS_DONE); var done = /** @type {string[]} */ (Array.isArray(doneRaw) ? doneRaw : []);
      var acts = inboxActions(items, done);
      if (st.decideLast) kids.push(h('p', { style: 'margin:6px 0;font-weight:600;color:var(--info);', role: 'status' }, st.decideLast)); // the decided item has left the list: the answer is shown above it
      kids.push(card('Handlungsbedarf', acts.length ? acts.map(function (a) {
        return h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;margin:4px 0;' }, [h('span', { style: 'font-weight:600;color:var(--warn);' }, a.text),
          a.key ? h('button', { type: 'button', style: BTN, 'aria-label': 'Als erledigt markieren', onclick: function () { done.push(/** @type {string} */ (a.key)); try { ctx.lsSet(LS_DONE, JSON.stringify(done.slice(-50))); } catch { /* storage blocked: hidden until the next reload */ } render(); } }, 'Erledigt') : null]);
      }) : [note('Nichts zu tun.')]));
      var hasReport = items.some(function (/** @type {any} */ it) { return it.kind === 'report' && it.report; });
      var rItems = researchItems();
      if (hasReport && !(st.rdlg && st.rdlg.open) && rItems.length) kids.push(h('button', { type: 'button', style: BTN, 'aria-label': 'Research Dialog starten', onclick: function () { startResearchDialog(); } }, 'Research Dialog starten (' + rItems.length + ' Empfehlungen)'));
      var list = items.map(function (/** @type {any} */ it) {
        var m = inboxModel(it);
        return h('div', { style: 'border-top:1px solid var(--ln);padding:8px 0;', role: 'group', 'aria-label': m.title }, [
          h('strong', null, m.title),
          m.summary ? note(m.summary) : null,
          m.rationaleLine ? h('p', { style: 'margin:4px 0;font-style:italic;color:var(--info);' }, 'Begründung: ' + m.rationaleLine) : null, // why the improvement is proposed
          (it.content || []).length ? h('details', { style: 'margin:2px 0;' }, [h('summary', { style: 'min-height:32px;cursor:pointer;font-weight:600;' }, 'Inhalt (' + (/** @type {any[]} */ (it.content)).length + ')')]
            .concat((/** @type {any[]} */ (it.content)).map(function (/** @type {string} */ c) { return h('p', { style: 'margin:2px 0;' }, c); }))) : null, // D164: what the proposal CONTAINS, decide before accepting
          m.reviewLine ? h('p', { style: 'margin:6px 0;font-weight:600;' }, m.reviewLine) : null,
          m.reviewNote ? note(m.reviewNote) : null
        ].concat(m.findings.map(function (/** @type {string} */ f) { return h('p', { style: 'margin:4px 0;' }, f); }),
          (m.rawWarnings && m.rawWarnings.length ? m.rawWarnings : m.warnings.map(function (/** @type {string} */ w) { return { text: w }; })).map(function (/** @type {any} */ w) {
            if (w && w.code === 'unmapped_exercise') {
              var exId = String(w.exercise || '').trim();
              if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(exId)) { var mm = String(w.text || '').match(/EX_[\p{L}\p{N}_.:-]+/u); exId = mm ? mm[0] : ''; } // fallback: parse the id from the warning text; ids may carry umlauts (EX_...körper); formula chars (= + - @) and a leading dash stay out (P21)
              if (!exId) return note(String(w.text || w), 'var(--warn)'); // no usable id: plain warning, no assign UI
              var sel = (st.assignSel || (st.assignSel = {}))[exId] || ''; // kept in state: a re-render must not lose the chosen candidate
              var nw = (st.assignNew || (st.assignNew = {}))[exId] || (st.assignNew[exId] = { open: false, name: '', muscle: '' });
              var newForm = nw.open ? h('div', { style: 'margin:4px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap;', role: 'group', 'aria-label': 'Neue Übung anlegen für ' + exId }, [
                h('input', { type: 'text', value: nw.name, placeholder: 'Name der neuen Übung', 'aria-label': 'Name der neuen Übung', style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;min-width:180px;', oninput: function (/** @type {any} */ ev) { nw.name = String(ev && ev.target ? ev.target.value : ''); } }),
                h('select', { 'aria-label': 'Muskelgruppe für neue Übung', style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;', onchange: function (/** @type {any} */ ev) { nw.muscle = String(ev && ev.target ? ev.target.value : ''); } },
                  [h('option', { value: '' }, '– Muskel wählen –')].concat((st.muscles || []).map(function (/** @type {any} */ m) { return h('option', { value: String(m.id) }, String(m.name)); }))),
                h('button', { type: 'button', style: BTN, disabled: st.assignBusy ? true : null, 'aria-label': 'Neue Übung anlegen und zuordnen: ' + exId, onclick: function () { createExercise(exId, nw.name, nw.muscle); } }, 'Anlegen & zuordnen')
              ]) : null;
              return h('div', { style: 'margin:4px 0;', role: 'group', 'aria-label': 'Übung zuordnen: ' + exId }, [
                h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [
                  note(String(w.text || ''), 'var(--warn)'),
                  h('select', { 'aria-label': 'Katalogübung für ' + exId, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;max-width:260px;', onchange: function (/** @type {any} */ ev) { (st.assignSel || (st.assignSel = {}))[exId] = String(ev && ev.target ? ev.target.value : ''); } },
                    [h('option', { value: '', selected: sel === '' ? true : null }, '– Katalog wählen –')].concat((st.exerciseOptions || []).map(function (/** @type {any} */ o) { return h('option', { value: String(o.id), selected: sel === String(o.id) ? true : null }, String(o.name) + ' (' + String(o.id) + ')'); }))),
                  h('button', { type: 'button', style: BTN, disabled: st.assignBusy ? true : null, 'aria-label': 'Zuordnen: ' + exId, onclick: function () { assignExercise(exId, (st.assignSel || {})[exId] || ''); } }, 'Zuordnen'),
                  h('button', { type: 'button', style: BTN, 'aria-label': 'Neue Übung anlegen: ' + exId, onclick: function () { nw.open = !nw.open; render(); } }, nw.open ? 'Abbrechen' : 'Neu anlegen …')
                ]),
                newForm
              ]);
            }
            return note(String(w.text || w), 'var(--warn)');
          }),
          [m.replanLine ? note(m.replanLine, 'var(--info)') : null],
          m.reportLines.map(function (/** @type {string} */ l) { return h('p', { style: 'margin:4px 0;' }, l); }),
          [m.acceptLine ? note(m.acceptLine) : null],
          [it.deferred ? note('Auf später verschoben.') : null],
          [(it.kind === 'daily_plan' || it.kind === 'horizon') && it.review && it.review.state !== 'done' && it.review.state !== 'queued' && it.decide && it.decide.length ? h('button', { type: 'button', style: BTN, disabled: st.decideBusy ? true : null, 'aria-label': 'KI-Prüfung anfordern: ' + m.title, onclick: function () { reviewItem(it); } }, 'KI-Prüfung') : null], // D165: manual AG-03 review of the stored plan
          [it.kind === 'daily_plan' && it.planDate && it.decide && it.decide.indexOf('accept') >= 0 ? ((st.adjustOpen || (st.adjustOpen = {}))[it.id] ? h('div', { style: 'margin:6px 0;', role: 'group', 'aria-label': 'Vorschlag anpassen: ' + m.title }, [
            h('input', { type: 'text', value: ((st.adjustText || (st.adjustText = {}))[it.id]) || '', placeholder: 'z. B. Übung X streichen, dafür Y 3 Sätze', 'aria-label': 'Anpassung beschreiben: ' + m.title, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;width:100%;', oninput: function (/** @type {any} */ ev) { (st.adjustText || (st.adjustText = {}))[it.id] = String(ev && ev.target ? ev.target.value : ''); } }),
            h('div', { class: 'btnrow', style: 'margin-top:6px;' }, [
              h('button', { type: 'button', style: BTN, 'aria-label': 'Anpassung senden: ' + m.title, onclick: function () { adjustItem(it); } }, 'Anpassen senden'),
              h('button', { type: 'button', style: BTN, onclick: function () { (st.adjustOpen || (st.adjustOpen = {}))[it.id] = false; render(); } }, 'Abbrechen')])]) : h('button', { type: 'button', style: BTN, 'aria-label': 'Vorschlag per Anweisung anpassen: ' + m.title, onclick: function () { (st.adjustOpen || (st.adjustOpen = {}))[it.id] = true; render(); } }, 'Anpassen …')) : null], // D164
          [decisionButtons(it).length ? h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;' }, decisionButtons(it).map(function (/** @type {any} */ b) {
            return h('button', { type: 'button', style: BTN, disabled: st.decideBusy ? true : null, 'aria-label': b.label + ': ' + m.title, onclick: function () { decideItem(it, b.decision); } }, b.label);
          })) : null]));
      });
      // history of plans/checks is detail, not the week: collapsed by default
      kids.push(h('details', { style: CARD, open: st.inboxOpen || null, ontoggle: function (/** @type {any} */ ev) { st.inboxOpen = !!(ev && ev.target && ev.target.open); } }, [h('summary', { style: 'min-height:44px;font-weight:700;cursor:pointer;' }, 'Vorschläge und Prüfungen (' + items.length + ') – Details')].concat(list)));
      return kids;
    }
    // ---- D179: Wochenplan-Popup (Button "Wochenplan" in der Woche): pro Tag die geplante Einheit mit Übungen (model: weekPlanModel, IIFE-Ebene) ----
    /** D179: load the week plan for the popup (seq-guarded like the other reads). @returns {Promise<void>} */
    function loadWeekPlan() {
      var wp = st.wp || (st.wp = { state: '', data: null, err: '', seq: 0 });
      var seq = wp.seq = (wp.seq || 0) + 1;
      wp.state = 'loading'; wp.err = '';
      return ctx.call('api_weekPlan', { date: today() }).then(function (/** @type {any} */ env) {
        if (seq !== wp.seq) return;
        if (env && env.ok && env.data) { wp.data = env.data; wp.state = 'done'; }
        else { wp.err = (env && env.err && env.err.msg) || 'Wochenplan konnte nicht geladen werden.'; wp.state = 'err'; }
      }, function () { if (seq !== wp.seq) return; wp.err = 'Keine Verbindung. Der Wochenplan lässt sich nur mit Verbindung laden.'; wp.state = 'err'; })
        .then(function () { if (st.tab === 'woche') render(); });
    }
    function openWeekPlan() { st.wpOpen = true; if (!st.wp || st.wp.state !== 'done') loadWeekPlan(); render(); }
    /** The popup overlay (fixed, above the tab bar z-50). @returns {any} */
    function weekPlanOverlay() {
      var wp = st.wp || { state: '', data: null, err: '', seq: 0 };
      var title = 'Wochenplan', body;
      if (wp.state === 'loading' || wp.state === '') body = [note('Lade …')];
      else if (wp.state === 'err') body = [note(wp.err, 'var(--bad)'), h('button', { type: 'button', style: BTN, onclick: function () { loadWeekPlan(); } }, 'Erneut laden')];
      else {
        var m = weekPlanModel(wp.data);
        title = m.title;
        body = [];
        m.warnings.forEach(function (w) { body.push(note(w, 'var(--warn)')); });
        if (!m.days.length) body.push(note('Kein Ausblick für diese Woche vorhanden.'));
        m.days.forEach(function (d) {
          body.push(h('div', { style: 'border-top:1px solid var(--ln);padding:8px 0;' }, [
            h('div', { style: 'font-weight:600;' }, d.head),
            d.sub ? h('div', { style: MUTED }, d.sub) : null,
            d.err ? note(d.err, 'var(--bad)') : null,
            d.lines.length ? h('ul', { style: 'margin:4px 0 0;padding-left:20px;' }, d.lines.map(function (l) { return h('li', { style: 'margin:2px 0;' }, l); })) : (d.past ? null : note('Keine Übungen geplant.'))
          ]));
        });
      }
      // scrollable on overflow: the overlay itself scrolls as a fallback, the sheet caps at 92% and scrolls (overscroll contained, touch momentum on iOS); the header stays sticky so "Schließen" is always reachable
      return h('div', { role: 'dialog', 'aria-label': 'Wochenplan der Woche', style: 'position:fixed;inset:0;background:rgba(16,20,24,.6);display:flex;align-items:flex-end;z-index:60;overflow-y:auto;' }, [
        h('div', { style: 'background:var(--card);color:var(--ink);width:100%;border-radius:8px 8px 0 0;padding:14px;max-height:92%;overflow-y:auto;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;display:flex;flex-direction:column;gap:8px;' }, [
          h('div', { style: 'display:flex;align-items:center;gap:8px;position:sticky;top:-14px;background:var(--card);padding:6px 0;z-index:1;' }, [
            h('h2', { style: 'margin:0;font-size:18px;flex:1;' }, title),
            h('button', { type: 'button', style: BTN, onclick: function () { st.wpOpen = false; render(); } }, 'Schließen')]),
          h('div', { style: 'min-height:0;' }, body)
        ])
      ]);
    }

    function renderWoche() {
      var d = weekData();
      var kids = [];
      var head = d ? 'Woche ' + deDate(d.weekStart) + ' – ' + deDate(d.weekEnd) : 'Woche';
      kids.push(h('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin:0 0 8px;' }, [
        h('strong', null, head),
        h('span', { class: 'btnrow', style: '' }, [
          h('button', { type: 'button', style: BTN, 'aria-label': 'Wochenplan anzeigen', onclick: function () { openWeekPlan(); } }, 'Wochenplan'),
          h('button', { type: 'button', style: BTN, onclick: function () { loadWeek(); } }, 'Aktualisieren')])]));
      if (st.weekErr) kids.push(note(st.weekErr, 'var(--bad)'));
      var pend = ctx.queue && ctx.queue.pending ? ctx.queue.pending() : 0;
      if (pend > 0) kids.push(note(pend + ' Einträge sind noch nicht gesendet und fehlen in diesen Zahlen.', 'var(--warn)'));
      if (!d) { kids.push(card('', [note('Keine Daten vorhanden. Mit Verbindung "Aktualisieren" tippen.')])); inboxCards().forEach(function (n) { kids.push(n); }); if (st.wpOpen) kids.push(weekPlanOverlay()); return kids; }
      var hint = unmappedHint(d); if (hint) kids.push(hint);
      kids.push(card('Sätze je Muskelgruppe (Fr–Do)', (d.groups || []).map(groupRow).concat([
        note(d.fromBootstrap ? 'Stand: beim Start geladen (Zwischenspeicher).' : 'Stand ' + (st.weekAt || 'zuletzt geladen') + '. Fraktionale harte Sätze, indirekte Arbeit zählt halb; Aufwärmsätze und Sätze mit mehr als 4 RIR zählen nicht.'),
        d.partial ? note('Die Woche läuft noch: Werte unter dem Korridor sind noch kein Fehler.') : null,
      ])));
      inboxCards().forEach(function (n) { kids.push(n); });
      kids.push(card('Vergangene Einheiten', renderVerlauf()));
      if (st.wpOpen) kids.push(weekPlanOverlay());
      return kids;
    }

    // ---- Verlauf: past sessions of a chosen week, correct saved sets (independent of today's session) ----
    /** @returns {string} */
    var histWeek = function () { return st.hist.weekStart || weekStart(); };
    /** @returns {Promise<void>} */
    function loadHist() {
      var ws = histWeek(); st.hist.err = '';
      // queued edits/retros are not on the server yet: a read now would bring back old rows (a second edit would fork the chain); reload after the drain
      if (ctx.queue && ctx.queue.pending && ctx.queue.pending() > 0 && st.hist.dirtyWeek === ws) { st.hist.stale = true; return Promise.resolve(); }
      st.hist.stale = false;
      return ctx.call('api_weekHistory', ws).then(function (/** @type {any} */ env) {
        if (histWeek() !== ws) return;
        if (env && env.ok && env.data) { st.hist.data = env.data; }
        else st.hist.err = (env && env.err && env.err.msg) || 'Verlauf konnte nicht geladen werden.';
      }, function () { st.hist.err = 'Keine Verbindung. Vergangene Einheiten lassen sich nur mit Verbindung öffnen.'; }).then(function () { if (st.tab === 'woche') render(); });
    }
    /** e1RM trend of one exercise (D95): one read, then drawn per gym. @param {string} ex '' = most used exercise */
    function loadTrend(ex) {
      var t = st.trend; t.state = 'loading'; t.err = ''; t.ex = ex; var seq = t.seq = (t.seq || 0) + 1;
      return ctx.call('api_e1rmTrend', ex).then(function (/** @type {any} */ env) {
        if (t.seq !== seq) return; // a newer request (exercise changed meanwhile) owns the state
        if (env && env.ok && env.data) { t.data = env.data; t.ex = env.data.exerciseId || ''; t.state = 'done'; }
        else { t.err = (env && env.err && env.err.msg) || 'Trend konnte nicht geladen werden.'; t.state = 'failed'; }
      }, function () { if (t.seq !== seq) return; t.err = 'Keine Verbindung. Der Trend lässt sich nur mit Verbindung laden.'; t.state = 'failed'; }).then(function () { if (st.tab === 'woche') render(); });
    }
    /** @returns {any[]} the Trend view: exercise select, zoom, one chart line per gym (loads of different gyms are never compared) */
    function trendKids() {
      var t = st.trend, kids = /** @type {any[]} */ ([]);
      if (t.state === '') loadTrend(t.ex);
      if (t.err) kids.push(note(t.err, 'var(--bad)'), h('button', { type: 'button', style: BTN, onclick: function () { loadTrend(t.ex); render(); } }, 'Erneut laden'));
      if (!t.data) { if (!t.err) kids.push(note('Lade …')); return kids; }
      var d = t.data, C = /** @type {any} */ (globalThis).TcChart, doc = /** @type {any} */ (globalThis).document;
      kids.push(h('select', { 'aria-label': 'Übung', style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;width:100%;margin:0 0 8px;', onchange: function (/** @type {any} */ ev) { t.ex = String(ev.target.value); t.data = null; loadTrend(t.ex); render(); } },
        (d.exercises || []).map(function (/** @type {any} */ e) { return h('option', { value: e.id, selected: e.id === d.exerciseId }, e.name + ' (' + e.n + ' Sätze)'); })));
      kids.push(h('div', { class: 'btnrow', style: 'margin:0 0 6px;' }, [[28, '4 Wochen'], [0, 'Alles']].map(function (/** @type {any} */ z) {
        var on = (st.chartDays || 0) === z[0];
        return h('button', { type: 'button', 'aria-pressed': on ? 'true' : 'false', style: on ? BTN_ON : BTN, onclick: function () { st.chartDays = z[0]; render(); } }, z[1]);
      })));
      var drawn = 0;
      (d.series || []).forEach(function (/** @type {any} */ se) {
        var svg = C ? C.render(doc, { points: se.points, periodDays: st.chartDays || null, unit: 'kg', label: 'e1RM ' + (se.gymId ? gymName(se.gymId) : 'ohne Gym') }) : null;
        if (!svg) return;
        drawn++;
        kids.push(h('div', { style: 'font-weight:600;margin:6px 0 2px;' }, 'e1RM · ' + (se.gymId ? gymName(se.gymId) : 'ohne Gym')), h('div', { style: 'margin:0 0 8px;' }, [svg]));
      });
      if (!drawn) kids.push(note('Noch keine auswertbaren Sätze für diese Übung.'));
      else if ((d.series || []).length > 1) kids.push(note('Je Gym eine eigene Linie: Maschinen- und Kabellasten verschiedener Gyms sind nicht vergleichbar.'));
      return kids;
    }
    /** @param {number} dir -1 earlier, +1 later */
    function histShift(dir) {
      var next = addWeeks(histWeek(), dir);
      if (next > weekStart() || next < addWeeks(weekStart(), -HIST_MAX_WEEKS_BACK)) return;
      st.hist.weekStart = next; st.hist.data = null; st.hist.open = ''; st.hist.editing = null; st.hist.msg = '';
      render(); loadHist();
    }
    /** @param {any} set @param {any} ex */
    function histEditForm(set, ex) {
      var e = st.hist.editing;
      var inp = function (/** @type {string} */ key, /** @type {string} */ label, /** @type {string} */ mode) {
        return h('label', { style: 'display:flex;flex-direction:column;font-size:14px;gap:2px;' }, [label,
          h('input', { type: 'text', inputmode: mode, value: e.vals[key], 'aria-label': label + ' ' + ex.name, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);width:84px;padding:4px 8px;',
            oninput: function (/** @type {any} */ ev) { e.vals[key] = ev.target.value; } })]);
      };
      return h('div', { style: 'margin:4px 0 8px;padding:8px;background:var(--card2);border-radius:var(--tc-radius);' }, [
        h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;' }, [inp('weight', 'Gewicht', 'decimal'), inp('reps', 'Wdh.', 'numeric'), inp('rir', 'RIR', 'decimal')]),
        e.err ? note(e.err, 'var(--bad)') : null,
        h('div', { class: 'btnrow', style: 'margin-top:8px;' }, [
          h('button', { type: 'button', style: BTN_ON, onclick: function () { histSave(set); } }, 'Speichern'),
          h('button', { type: 'button', style: BTN, onclick: function () { st.hist.editing = null; render(); } }, 'Abbrechen')]),
      ]);
    }
    /** @param {any} set */
    function histSave(set) {
      var e = st.hist.editing; if (!e || e.setId !== set.setId) return;
      var v = validateHistEdit(e.vals);
      if (!v.ok) { e.err = v.err; render(); return; }
      var op = ctx.queue.enqueue('set_edit', histEditPayload(set.base, v));
      set.weightRaw = v.weightRaw; set.reps = v.reps; set.rir = v.rir; set.status = 'done'; set.corrected = true; set.pending = true;
      set.base = Object.assign({}, set.base, { supersedesId: 'S_' + op.opId }); // a second correction supersedes this one (server Set_ID = 'S_' + opId)
      st.hist.dirtyWeek = histWeek(); st.hist.editing = null; st.hist.msg = 'Gespeichert' + (ctx.queue.pending() > 0 ? ' (wird gesendet, sobald Verbindung besteht).' : '.');
      if (ctx.kick) ctx.kick(true);
      render();
    }
    /** @param {string} id @returns {string} */
    // ---- Einheit nachtragen (retroactive session) ----
    /** @returns {string} the last used gym id (written by the runner) or '' */
    function lastGymId() { var g = ''; try { g = String(ctx.lsGet(gymKey()) || ''); } catch { /* storage blocked */ } return GYM_ID_RE.test(g) ? g : ''; }
    /** @returns {any} the form catalogue loaded so far (D86), or null */
    function catalog() { return picker().get(); }
    /** @param {any} f @returns {string} the gym id the form currently stands on ('' = none/invalid) */
    function retroGym(f) { var g = f.gym === '__other' ? String(f.gymOther || '').trim() : f.gym; return GYM_ID_RE.test(g || '') ? g : ''; }
    /**
     * Type or gym or date changed: fill the exercises from the template of type + gym. Untouched rows are replaced silently; rows the user already
     * edited are replaced only after a confirmation (ctx.confirm, else window.confirm; neither available = keep the user's rows).
     * @param {any} f
     */
    function autoPrefill(f) {
      var gym = retroGym(f);
      if (!f.type || !gym) return;
      var rows = prefillRetro(catalog(), ctx.bootstrap(), f.type, gym);
      if (!rows) { clearUntouchedPlanned(f); return; }
      if (!onlyUntouchedPlanned(f) && f.exs.length) { // the user's edits: replace only after an inline confirm in the form (no window.confirm)
        f.ask = { msg: 'Übungen aus der Vorlage übernehmen? Deine bisherigen Eingaben werden ersetzt.', yes: 'Übernehmen', no: 'Behalten', onYes: function () { f.exs = rows; f.dirty = false; f.picking = false; } };
        return;
      }
      f.exs = rows; f.dirty = false; f.picking = false;
    }
    /** A late catalogue must not rebuild the form under the user's fingers: while a text field has focus, redraw after it loses focus (search text and caret survive). */
    function renderWhenIdle() {
      var doc = /** @type {any} */ (globalThis).document, ae = doc && doc.activeElement;
      var typing = ae && /^(INPUT|TEXTAREA|SELECT)$/i.test(String(ae.tagName || '')) && root.contains && root.contains(ae);
      if (!typing) { render(); return; }
      ae.addEventListener('blur', function () { if (st.hist.add) render(); }, { once: true });
    }
    /** @returns {any} */
    function blankRetro() {
      var y = addDays(today(), -1);
      var f = { date: y, type: retroTypeOf(picker().weekdayType(y)), typeTouched: false, gym: lastGymId(), gymOther: '', min: '', exs: /** @type {any[]} */ ([]), dirty: false, picking: false, err: '' };
      autoPrefill(f);
      // the catalogue loads lazily once per page; when it arrives an untouched form gets its template
      Promise.resolve(picker().load(ctx)).then(function () { if (st.hist.add === f) { if (!f.exs.length && !f.dirty) autoPrefill(f); renderWhenIdle(); } }, function () { /* offline: free text path stays */ });
      return f;
    }
    /** Gym ids the app already knows (last used / logged history), never hard-coded: only the fallback while the catalogue is not loaded. @returns {string[]} */
    function knownGyms() {
      var ids = /** @type {string[]} */ ([]);
      var add = function (/** @type {any} */ id) { var g = String(id || '').trim(); if (GYM_ID_RE.test(g) && ids.indexOf(g) < 0) ids.push(g); };
      var boot = /** @type {any} */ (ctx.bootstrap());
      if (boot && boot.session) add(boot.session.gymId);
      var last = boot && boot.last;
      if (last && typeof last === 'object') Object.keys(last).forEach(function (e) { var per = last[e]; if (per && typeof per === 'object') Object.keys(per).sort().forEach(add); });
      return ids;
    }
    /** Gym chips: the Gyms sheet (catalogue) when loaded, else the derivation above. @returns {Array<{id:string,label:string}>} */
    function gymChoices() {
      var c = catalog();
      if (c && Array.isArray(c.gyms) && c.gyms.length) return c.gyms.filter(function (/** @type {any} */ g) { return GYM_ID_RE.test(String(g.gymId)); }).map(function (/** @type {any} */ g) { return { id: String(g.gymId), label: String(g.name || gymName(g.gymId)) }; });
      return knownGyms().map(function (g) { return { id: g, label: gymName(g) }; });
    }
    function retroSave() {
      var f = st.hist.add; if (!f) return;
      var boot = /** @type {any} */ (ctx.bootstrap());
      var gym = f.gym === '__other' ? f.gymOther : f.gym;
      var r = retroPrepare({ date: f.date, type: f.type, gym: gym, min: f.min, exs: f.exs }, today(), (boot && boot.exerciseAlias) || null, Math.random);
      if (!r.ok) { f.err = r.err; render(); return; }
      if (r.confirm.length && !f.askedPlan) { // valid, but prefilled from the plan and never edited or confirmed: ask INLINE before it is logged as performed
        f.ask = { msg: 'Unverändert aus Plan: ' + r.confirm.join(', ') + ' – so speichern?', yes: 'So speichern', no: 'Zurück', onYes: function () { f.askedPlan = true; retroSave(); } };
        render(); return;
      }
      r.ops.forEach(function (o) { ctx.queue.enqueue(o.type, o.payload); });
      if (ctx.kick) ctx.kick(true);
      st.hist.add = null; st.hist.f = undefined; st.hist.dirtyWeek = st.hist.weekStart = weekOfIso(r.date); st.hist.data = null; st.hist.open = r.sessionId; st.hist.editing = null;
      st.hist.msg = 'Nachgetragen: ' + deDate(r.date) + ' (' + (r.ops.length - 2) + ' Sätze). Wird gesendet, sobald Verbindung besteht.';
      render(); loadHist();
    }
    function renderRetro() {
      var f = st.hist.add;
      var bounds = retroDateBounds(today());
      var box = function (/** @type {string} */ label, /** @type {string} */ key, /** @type {string} */ mode, /** @type {number} */ w) {
        return h('label', { style: 'display:flex;flex-direction:column;font-size:14px;gap:2px;' }, [label,
          h('input', { type: 'text', inputmode: mode, value: f[key], 'aria-label': label, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);width:' + w + 'px;padding:4px 8px;', oninput: function (/** @type {any} */ ev) { f[key] = ev.target.value; } })]);
      };
      /** Dropdown: opts = [value,label]; onchange gets the chosen value. */
      var dd = function (/** @type {string} */ label, /** @type {Array<[string,string]>} */ opts0, /** @type {string} */ cur, /** @type {(v:string)=>void} */ fn) {
        var opts = ddOptions(opts0, cur);
        return h('label', { style: 'display:flex;flex-direction:column;font-size:14px;gap:2px;flex:1;min-width:140px;' }, [label,
          h('select', { 'aria-label': label, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;', onchange: function (/** @type {any} */ ev) { fn(String(ev && ev.target ? ev.target.value : '')); } },
            opts.map(function (/** @type {[string,string]} */ o) { return h('option', { value: o[0], selected: o[0] === cur }, o[1]); }))]);
      };
      var dateBox = h('label', { style: 'display:flex;flex-direction:column;font-size:14px;gap:2px;' }, ['Datum',
        h('input', { type: 'date', min: bounds.min, max: bounds.max, value: f.date, 'aria-label': 'Datum', style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;', onchange: function (/** @type {any} */ ev) {
          var v = String(ev && ev.target ? ev.target.value : '');
          if (!parseDateInput(v)) return; // cleared or half-typed: keep the last good date
          var pend = applyRetroDate(f, v); // Fr Pull, Sa Push, So Legs A, Di Upper, Mi Full Body, Mo/Do none
          if (pend) f.ask = { msg: 'Einheitstyp für diesen Wochentag auf „' + pend + '“ wechseln? Deine Eingaben werden ersetzt.', yes: 'Wechseln', no: 'Behalten', onYes: function () { f.type = pend; f.exs = []; f.dirty = false; autoPrefill(f); } };
          else autoPrefill(f);
          render();
        } })]);
      var gyms = gymChoices();
      if (f.gym && f.gym !== '__other' && !gyms.some(function (g) { return g.id === f.gym; })) gyms.unshift({ id: f.gym, label: gymName(f.gym) });
      var askBox = f.ask ? h('div', { role: 'alertdialog', 'aria-label': f.ask.msg, style: 'margin:8px 0;padding:10px;border:2px solid var(--ink);border-radius:var(--tc-radius);background:var(--amber-bg);' }, [
        h('p', { style: 'margin:0 0 8px;font-weight:600;' }, f.ask.msg),
        h('div', { class: 'btnrow', style: '' }, [
          h('button', { type: 'button', style: BTN_ON, onclick: function () { var a = f.ask; f.ask = null; a.onYes(); render(); } }, f.ask.yes),
          h('button', { type: 'button', style: BTN, onclick: function () { f.ask = null; render(); } }, f.ask.no)])]) : null;
      var kids = [h('strong', null, 'Einheit nachtragen'), askBox, note('Für eine Einheit, die du nicht live erfasst hast. Heutige Einheit und Plan bleiben unberührt.'),
        h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;margin:6px 0;' }, [dateBox, box('Dauer (Min., optional)', 'min', 'numeric', 90)]),
        h('div', { style: 'display:flex;gap:10px;flex-wrap:wrap;margin:6px 0;' }, [
          dd('Einheitstyp', RETRO_TYPES.map(function (t) { return /** @type {[string,string]} */ ([t[0], t[1]]); }), f.type, function (v) { f.type = v; f.typeTouched = true; autoPrefill(f); render(); }),
          dd('Gym', gyms.map(function (/** @type {any} */ g) { return /** @type {[string,string]} */ ([g.id, g.label]); }).concat([/** @type {[string,string]} */ (['__other', 'Anderes Gym'])]), f.gym, function (v) { f.gym = v; if (v !== '__other') autoPrefill(f); render(); })]),
        f.gym === '__other' ? h('div', { style: 'margin:0 0 8px;' }, [box('Gym-ID', 'gymOther', 'text', 200)]) : null];
      f.exs.forEach(function (/** @type {any} */ ex, /** @type {number} */ xi) {
        var alias = /** @type {any} */ (ctx.bootstrap()) && /** @type {any} */ (ctx.bootstrap()).exerciseAlias;
        var nm = String(ex.name || '').trim();
        var known = !!ex.exerciseId || (!!nm && alias && Object.prototype.hasOwnProperty.call(alias, nm.toLowerCase()));
        kids.push(h('div', { style: 'margin:10px 0 4px;padding:8px;background:var(--card2);border-radius:var(--tc-radius);' }, [
          h('div', { style: 'display:flex;align-items:center;gap:8px;' }, [h('strong', { style: 'flex:1;' }, 'Übung ' + (xi + 1) + ': ' + nm),
            h('button', { type: 'button', style: BTN, disabled: xi === 0, 'aria-label': 'Übung ' + (xi + 1) + ' nach oben', onclick: function () { if (moveRetroExercise(f, xi, -1)) render(); } }, '↑'),
            h('button', { type: 'button', style: BTN, disabled: xi === f.exs.length - 1, 'aria-label': 'Übung ' + (xi + 1) + ' nach unten', onclick: function () { if (moveRetroExercise(f, xi, 1)) render(); } }, '↓'),
            h('button', { type: 'button', style: BTN, 'aria-label': 'Übung ' + (xi + 1) + ' entfernen', onclick: function () { f.exs.splice(xi, 1); f.dirty = true; render(); } }, 'Entfernen')]),
          nm && !known ? note('Neu – Zuordnung später: wird so gespeichert, wie du es schreibst, und zählt erst nach der Zuordnung zum Wochenvolumen.') : null,
        ].concat(ex.sets.map(function (/** @type {any} */ s, /** @type {number} */ si) {
          var cell = function (/** @type {string} */ label, /** @type {string} */ key, /** @type {string} */ mode) {
            return h('input', { type: 'text', inputmode: mode, value: s[key], placeholder: label, 'aria-label': label + ' Satz ' + (si + 1) + ' Übung ' + (xi + 1), style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);width:78px;padding:4px 8px;', oninput: function (/** @type {any} */ ev) { s[key] = ev.target.value; f.dirty = true; ex.touched = true; } });
          };
          var freeRir = s.iFree || (s.i !== '' && RIR_CHIPS.indexOf(s.i) < 0);
          var rirSel = h('select', { 'aria-label': 'RIR Satz ' + (si + 1) + ' Übung ' + (xi + 1), style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;min-width:84px;', onchange: function (/** @type {any} */ ev) {
            var v = String(ev && ev.target ? ev.target.value : '');
            if (v === '__free') { s.iFree = true; s.i = ''; } else { s.iFree = false; s.i = v; }
            f.dirty = true; ex.touched = true; render(); } },
            [h('option', { value: '', selected: s.i === '' && !freeRir }, 'RIR')].concat(RIR_CHIPS.map(function (v) { return h('option', { value: v, selected: !freeRir && s.i === v }, v); }))
              .concat([h('option', { value: '__free', selected: !!freeRir }, 'andere …')]));
          return h('div', { style: 'margin:6px 0 0;' }, [
            h('div', { style: 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;' }, [h('span', { style: 'min-width:20px;' }, String(si + 1)), cell('Gewicht', 'w', 'decimal'), cell('Wdh.', 'r', 'numeric'), rirSel]
              .concat(freeRir ? [cell('RIR (z. B. 0,5)', 'i', 'decimal')] : []))]);
        })).concat([h('div', { class: 'btnrow', style: 'margin-top:6px;' }, [
          h('button', { type: 'button', style: BTN, onclick: function () { ex.sets.push(nextRetroSet(ex.sets[ex.sets.length - 1])); f.dirty = true; ex.touched = true; render(); } }, 'Satz hinzufügen'),
          ex.sets.length > 1 ? h('button', { type: 'button', style: BTN, 'aria-label': 'Letzten Satz von Übung ' + (xi + 1) + ' entfernen', onclick: function () { ex.sets.pop(); f.dirty = true; ex.touched = true; render(); } }, 'Letzten Satz entfernen') : null,
          ex.planned && !ex.touched ? h('button', { type: 'button', style: BTN, 'aria-label': 'Übung ' + (xi + 1) + ' wie geplant bestätigen', onclick: function () { ex.touched = true; render(); } }, '✓ wie geplant') : null])])));
      });
      if (f.picking || !f.exs.length) {
        var box2 = h('div', { style: 'margin:8px 0;padding:8px;border:1px dashed var(--ln);border-radius:var(--tc-radius);' }, [h('div', { style: MUTED }, f.exs.length ? 'Übung hinzufügen' : 'Übung wählen')]);
        picker().mount(box2, { catalog: catalog, type: function () { return f.type; }, gym: function () { return retroGym(f); }, onPick: function (/** @type {any} */ sel) {
          f.exs.push(pickedRetroRow(catalog(), ctx.bootstrap(), f.type, retroGym(f), sel)); f.dirty = true; f.picking = false; render(); // D169: Wdh/RIR come from the template, not empty
        } });
        kids.push(box2);
      } else kids.push(h('button', { type: 'button', style: BTN + 'margin:6px 0;', onclick: function () { f.picking = true; render(); } }, 'Übung +'));
      if (f.err) kids.push(note(f.err, 'var(--bad)'));
      kids.push(h('div', { class: 'btnrow', style: 'margin-top:8px;' }, [
        h('button', { type: 'button', style: BTN_ON, onclick: retroSave }, 'Nachtrag speichern'),
        h('button', { type: 'button', style: BTN, onclick: function () { st.hist.add = null; render(); } }, 'Abbrechen')]));
      return h('div', { style: 'margin:0 0 12px;padding:10px;border:1px solid var(--ln);border-radius:var(--tc-radius);' }, kids);
    }

    function renderVerlauf() {
      var hs = st.hist, ws = histWeek(), kids = [];
      var canBack = ws > addWeeks(weekStart(), -HIST_MAX_WEEKS_BACK), canFwd = ws < weekStart();
      kids.push(h('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin:0 0 8px;' }, [
        h('button', { type: 'button', style: BTN, disabled: !canBack, 'aria-label': 'Vorherige Woche', onclick: function () { histShift(-1); } }, '‹'),
        h('strong', null, deDate(ws) + ' – ' + deDate(addDays(ws, 6))),
        h('button', { type: 'button', style: BTN, disabled: !canFwd, 'aria-label': 'Nächste Woche', onclick: function () { histShift(1); } }, '›')]));
      if (hs.add) kids.push(renderRetro());
      else kids.push(h('button', { type: 'button', style: BTN + 'width:100%;margin:0 0 8px;', onclick: function () { hs.add = blankRetro(); hs.msg = ''; render(); } }, 'Einheit nachtragen'));
      if (hs.err) kids.push(note(hs.err, 'var(--bad)'));
      if (hs.msg) kids.push(note(hs.msg));
      if (!hs.data) { if (!hs.err) kids.push(note('Lade …')); return kids; }
      if (hs.data.fallbackWeekStart) kids.push(note('Keine Einheiten in der Woche ab ' + deDate(ws) + ' – angezeigt wird die neueste Woche mit Daten (ab ' + deDate(hs.data.fallbackWeekStart) + ').')); // D126
      var view = hs.view === 'tabelle' || hs.view === 'trend' ? hs.view : 'liste';
      kids.push(h('div', { role: 'tablist', 'aria-label': 'Ansicht', class: 'btnrow', style: 'margin:0 0 8px;' }, [['liste', 'Einheiten'], ['tabelle', 'Tabelle'], ['trend', 'Trend']].map(function (t) {
        var on = view === t[0];
        return h('button', { type: 'button', role: 'tab', 'aria-selected': on ? 'true' : 'false', style: on ? BTN_ON : BTN, onclick: function () { hs.view = t[0]; hs.editing = null; render(); } }, t[1]);
      })));
      if (view === 'trend') { var tv = trendKids(); if (!tv.length) tv = [note('Für die Visualisierung sind noch keine auswertbaren Satzdaten verfügbar.')]; return kids.concat(tv); } // D126
      if (!hs.data.sessions.length) kids.push(note('In dieser Woche sind keine Einheiten gespeichert.'));
      var hf = /** @type {any} */ (hs.f || (hs.f = { type: '', ex: '', q: '' })), opt = histOptions(hs.data);
      if (hf.type && opt.types.indexOf(hf.type) < 0) hf.type = ''; if (hf.ex && opt.exercises.indexOf(hf.ex) < 0) hf.ex = ''; // a kept choice that this week does not have
      if (hs.data.sessions.length) {
        var sel = function (/** @type {string} */ label, /** @type {string[]} */ vals, /** @type {string} */ key) {
          return h('select', { 'aria-label': label, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;flex:1;min-width:120px;', onchange: function (/** @type {any} */ ev) { hf[key] = String(ev.target.value); hs.editing = null; render(); } },
            [h('option', { value: '', selected: !hf[key] }, label + ': alle')].concat(vals.map(function (v) { return h('option', { value: v, selected: hf[key] === v }, v); })));
        };
        // per keystroke only the box below is rebuilt: the input keeps focus and caret (a full render() would replace it)
        kids.push(h('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin:0 0 6px;' }, [sel('Einheit', opt.types, 'type'), sel('Übung', opt.exercises, 'ex'),
          h('input', { type: 'search', 'aria-label': 'Suche', placeholder: 'Suche', value: hf.q, style: 'min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:4px 8px;flex:1;min-width:120px;', oninput: function (/** @type {any} */ ev) { hf.q = String(ev.target.value); hs.editing = null; fill(); } })]));
      }
      var dyn = h('div', null, []);
      var fill = function () {
        while (dyn.firstChild) dyn.removeChild(dyn.firstChild);
        var fl = filterHist(hs.data, hf), out = /** @type {any[]} */ ([]);
        if (hs.data.sessions.length) {
          out.push(h('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin:0 0 8px;' }, [h('span', { style: MUTED, 'aria-live': 'polite' }, fl.count + ' Sätze'),
            hf.type || hf.ex || hf.q ? h('button', { type: 'button', style: BTN, onclick: function () { hs.f = { type: '', ex: '', q: '' }; hs.editing = null; render(); } }, 'Filter zurücksetzen') : null]));
          if (!fl.sessions.length) out.push(note('Kein Satz passt zum Filter.'));
        }
        (view === 'tabelle' ? [histTable(fl.sessions)] : histList(fl.sessions)).forEach(function (n) { out.push(n); });
        out.forEach(function (n) { dyn.appendChild(n); });
      };
      /** P10 table: sortable columns (button in the header, aria-sort), scroll box with sticky header. @param {any[]} sessions @returns {any} */
      function histTable(sessions) {
        var sort = hs.sort || (hs.sort = { key: 'date', dir: 'asc' });
        var cols = [['date', 'Datum'], ['type', 'Einheit'], ['ex', 'Übung'], ['setNo', 'Satz'], ['kg', 'kg'], ['reps', 'Wdh'], ['rir', 'RIR']];
        var rows = sortRows(histRows(sessions), sort.key, sort.dir);
        var TH = 'position:sticky;top:0;background:var(--card2);text-align:left;padding:0;';
        var head = h('tr', null, cols.map(function (c) {
          var on = sort.key === c[0];
          return h('th', { scope: 'col', 'data-key': c[0], 'aria-sort': on ? (sort.dir === 'desc' ? 'descending' : 'ascending') : 'none', style: TH },
            [h('button', { type: 'button', style: BTN + 'border:0;background:transparent;font-size:15px;padding:6px 8px;width:100%;text-align:left;', onclick: function () { hs.sort = { key: c[0], dir: on && sort.dir === 'asc' ? 'desc' : 'asc' }; fill(); var nb = /** @type {any} */ (dyn.querySelector ? dyn.querySelector('th[data-key="' + c[0] + '"] button') : null); if (nb && nb.focus) nb.focus(); } }, c[1] + (on ? (sort.dir === 'desc' ? ' ▼' : ' ▲') : ''))]);
        }));
        var body = rows.map(function (/** @type {any} */ r) {
          return h('tr', null, cols.map(function (c) {
            var v = r[c[0]];
            return h('td', { 'data-key': c[0], style: 'padding:6px 8px;border-top:1px solid var(--ln);white-space:nowrap;' }, c[0] === 'date' ? deDate(String(v)).slice(0, 5) : c[0] === 'kg' ? (r.weightRaw || '–') : (v == null || v === '' ? '–' : String(v)));
          }));
        });
        return h('div', { style: 'max-height:60vh;overflow:auto;margin:0 0 8px;' }, [h('table', { style: 'border-collapse:collapse;width:100%;font-size:15px;' }, [h('thead', null, [head]), h('tbody', null, body)])]);
      }
      /** The accordion list (open a session, correct a set). @param {any[]} sessions @returns {any[]} */
      function histList(sessions) {
        var kids = /** @type {any[]} */ ([]);
        sessions.forEach(function (/** @type {any} */ se) {
          var open = hs.open === se.sessionId;
          var title = deDate(se.date) + ' · ' + (se.type || 'Einheit') + (se.gymId ? ' · ' + gymName(se.gymId) : '') + (se.editable ? '' : ' · Altdaten');
          kids.push(h('button', { type: 'button', 'aria-expanded': open ? 'true' : 'false', style: BTN + 'width:100%;text-align:left;margin:0 0 6px;', onclick: function () { hs.open = open ? '' : se.sessionId; hs.editing = null; render(); } }, title));
          if (!open) return;
          if (!se.editable) kids.push(note('Altdaten (Import) sind schreibgeschützt: sie liegen als Übungszeile ohne Einzelsätze vor.'));
          se.exercises.forEach(function (/** @type {any} */ ex) {
            kids.push(h('div', { style: 'margin:4px 0 2px;font-weight:600;' }, ex.name));
            ex.sets.forEach(function (/** @type {any} */ s) {
              if (!se.editable) { kids.push(note((s.setsCount ? s.setsCount + ' Sätze: ' : '') + (s.weightRaw || '–') + (s.reps != null ? ' × ' + s.reps : ''))); return; }
              var editing = hs.editing && hs.editing.setId === s.setId;
              kids.push(h('div', { style: 'display:flex;align-items:center;gap:8px;min-height:44px;' }, [
                h('span', { style: 'min-width:24px;' }, String(s.setNo)), h('span', { style: 'flex:1;' }, histSetText(s)),
                s.corrected ? h('span', { style: MUTED }, s.pending ? 'korrigiert (nicht gesendet)' : 'korrigiert') : null,
                h('button', { type: 'button', style: BTN, 'aria-label': 'Satz ' + s.setNo + ' ' + ex.name + ' ändern', onclick: function () {
                  hs.editing = { setId: s.setId, err: '', vals: { weight: s.weightRaw || '', reps: s.reps == null ? '' : String(s.reps), rir: s.rir == null ? '' : String(s.rir).replace('.', ',') } }; render(); } }, 'Ändern')]));
              if (editing) kids.push(histEditForm(s, ex));
            });
          });
        });
        return kids;
      }
      fill();
      kids.push(dyn);
      return kids;
    }

    // ---- Körper ----
    /** @returns {{weights:string[], waist:string, arm:string, thigh:string, kcal:string, protein:string, note:string}} */
    function blankForm() {
      var c = st.body && st.body.current;
      /** @param {any} v */ var s = function (v) { return v == null ? '' : String(v).replace('.', ','); };
      if (c) return { weights: DAY_LABELS.map(function (_d, i) { return s((c.weights || [])[i]); }), waist: s(c.waist), arm: s(c.arm), thigh: s(c.thigh), kcal: s(c.kcal), protein: s(c.protein), note: c.note || '' };
      return { weights: DAY_LABELS.map(function () { return ''; }), waist: '', arm: '', thigh: '', kcal: '', protein: '', note: '' };
    }
    /** D178: per-day points of one day-key across all history weeks (iso -> value), sorted by day. @param {any[]} hist @param {string} key @returns {Array<{x:string,y:number}>} */
    function dayPoints(hist, key) {
      /** @type {Array<{x:string,y:number}>} */ var pts = [];
      hist.forEach(function (/** @type {any} */ w) {
        var days = (w && w.days) || {};
        Object.keys(days).sort().forEach(function (iso) { var v = days[iso] && days[iso][key]; if (typeof v === 'number') pts.push({ x: iso, y: v }); });
      });
      return pts.sort(function (a, b) { return a.x < b.x ? -1 : a.x > b.x ? 1 : 0; }); // history is newest-first; charts want oldest-first
    }
    /** D178: weekly points of one measure key (weekStart -> value), weeks without a value dropped. @param {any[]} hist @param {string} key @returns {Array<{x:string,y:number}>} */
    function weekPoints(hist, key) {
      /** @type {Array<{x:string,y:number}>} */ var pts = [];
      hist.forEach(function (/** @type {any} */ w) { if (typeof w[key] === 'number') pts.push({ x: w.weekStart, y: w[key] }); });
      return pts;
    }
    /** One TcChart line for a series (null when there is no data or no chart module). @param {Array<{x:string,y:number}>} points @param {string} unit @param {string} label @param {number} dec @returns {any} */
    function chartLine(points, unit, label, dec) {
      var C = /** @type {any} */ (globalThis).TcChart;
      if (!C || !points.length) return null;
      return C.render(/** @type {any} */ (globalThis).document, { points: points, periodDays: st.chartDays || null, unit: unit, label: label, decimals: dec });
    }
    /** D178: one labelled chart row; skipped entirely when the series has no points. @param {string} label @param {Array<{x:string,y:number}>} points @param {string} unit @param {number} dec @returns {any[]} */
    function chartRow(label, points, unit, dec) {
      var svg = chartLine(points, unit, label, dec);
      if (!svg) return [];
      return [h('div', { style: 'margin:0 0 4px;font-weight:600;font-size:14px;' }, label), h('div', { style: 'margin:0 0 10px;' }, [svg])];
    }
    /** P13 + D178: weekly means as TcChart line (zoom 4 weeks / all, period anchored at the latest value) above the per-day/per-week
     *  charts (Gewicht, Körperfett, Muskelmasse, Ernährung, Schritte, Körpermaße) and the list of weeks. @param {any[]} hist @returns {any[]} */
    function verlaufKids(hist) {
      /** @type {any[]} */ var kids = [];
      var C = /** @type {any} */ (globalThis).TcChart;
      var doc = /** @type {any} */ (globalThis).document;
      var svg = C ? C.render(doc, { points: hist.map(function (/** @type {any} */ w) { return { x: w.weekStart, y: w.mean }; }), periodDays: st.chartDays || null, unit: 'kg', label: 'Wochenmittel Körpergewicht' }) : null;
      if (svg) {
        kids.push(h('div', { class: 'btnrow', style: 'margin:0 0 6px;' }, [[28, '4 Wochen'], [0, 'Alles']].map(function (/** @type {any} */ z) {
          var on = (st.chartDays || 0) === z[0];
          return h('button', { type: 'button', 'aria-pressed': on ? 'true' : 'false', style: on ? BTN_ON : BTN, onclick: function () { st.chartDays = z[0]; render(); } }, z[1]);
        })));
        kids.push(h('div', { style: 'margin:0 0 8px;' }, [svg]));
      } else if (C && hist.length) kids.push(note('Noch kein Wochenmittel (mindestens 4 Wiegungen pro Woche).'));
      // D178: per-day series of the synced/imported values (only charts with data are shown)
      /** @type {any[]} */ var dayCharts = /** @type {any[]} */ ([]).concat(
        chartRow('Gewicht (kg)', dayPoints(hist, 'weight'), 'kg', 1),
        chartRow('Körperfett (%)', dayPoints(hist, 'bodyFat'), '%', 1),
        chartRow('Muskelmasse (kg)', dayPoints(hist, 'muscleMass'), 'kg', 1),
        chartRow('kcal pro Tag', dayPoints(hist, 'kcal'), 'kcal', 0),
        chartRow('Protein (g)', dayPoints(hist, 'protein'), 'g', 0),
        chartRow('Kohlenhydrate (g)', dayPoints(hist, 'carbs'), 'g', 0),
        chartRow('Fett (g)', dayPoints(hist, 'fat'), 'g', 0),
        chartRow('Schlaf (min)', dayPoints(hist, 'sleep'), 'min', 0),
        chartRow('Schlafqualität (%)', dayPoints(hist, 'sleepQuality'), '%', 0),
        chartRow('Schritte', dayPoints(hist, 'steps'), 'Schritte', 0),
        chartRow('Taille (cm)', weekPoints(hist, 'waist'), 'cm', 1),
        chartRow('Brust (cm)', weekPoints(hist, 'chest'), 'cm', 1),
        chartRow('Oberarm (cm)', weekPoints(hist, 'arm'), 'cm', 1),
        chartRow('Oberschenkel (cm)', weekPoints(hist, 'thigh'), 'cm', 1));
      if (dayCharts.length) kids.push(card('Verlauf (einzelne Tage)', dayCharts));
      return kids.concat(hist.map(function (/** @type {any} */ w) {
        return h('div', { style: 'display:flex;justify-content:space-between;min-height:32px;' }, [h('span', null, deDate(w.weekStart)),
          h('span', null, w.mean != null ? fmtNum(w.mean) + ' kg' : 'kein Urteil (' + w.count + ' Wiegungen)')]);
      }));
    }
    function renderKoerper() {
      if (ctx.shotOwnsBody) { // the Körper section (TcShot) is the only weekly-package form and writer: a second full-replace writer would wipe fields
        var hist0 = (st.body && st.body.history) || [];
        var k0 = external ? [] : [note('Das Wochenpaket (Gewichte, Umfänge, Ernährung) trägst du im Abschnitt „Körper“ ein, nicht hier.')];
        if (hist0.length) k0.push(card('Verlauf (Wochenmittel)', verlaufKids(hist0)));
        return k0;
      }
      if (!st.form) st.form = blankForm();
      var f = st.form;
      var kids = [];
      var ws = weekStart();
      kids.push(h('p', { style: 'margin:0 0 8px;font-weight:600;' }, 'Körperpaket der Woche ' + deDate(ws) + ' – ' + deDate(addDays(ws, 6))));
      if (st.bodyErr) kids.push(note(st.bodyErr, 'var(--bad)'));
      if (!st.body) kids.push(note('Noch keine gespeicherten Körperdaten geladen. Du kannst trotzdem eintragen, der Eintrag wird später gesendet.'));
      if (st.body && st.body.current) kids.push(note('Für diese Woche gibt es schon ein Paket. Speichern aktualisiert die betroffenen Tageseinträge direkt (D191: eine Zeile pro Tag, kein Anhängen).'));
      /** @param {string} label @param {string} key @param {string} unit @param {number=} idx */
      var field = function (label, key, unit, idx) {
        var val = idx == null ? f[/** @type {'waist'} */ (key)] : f.weights[idx];
        return h('label', { style: 'display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 0 6px;min-height:48px;' }, [
          h('span', { style: 'min-width:110px;' }, label),
          h('input', { type: 'text', inputmode: key === 'note' ? 'text' : 'decimal', autocomplete: 'off', value: val, 'aria-label': label + ' (' + unit + ')', style: 'flex:1;min-height:var(--tc-btn-min);font-size:var(--tc-font);padding:6px 10px;border:1px solid var(--ln);border-radius:var(--tc-radius);',
            oninput: function (/** @type {any} */ ev) { if (idx == null) /** @type {any} */ (f)[key] = ev.target.value; else f.weights[idx] = ev.target.value; st.confirm = null; st.msg = ''; st.formDirty = true; } }),
          h('span', { style: MUTED + 'min-width:32px;' }, unit)]);
      };
      kids.push(card('Morgengewichte', DAY_LABELS.map(function (dl, i) { return field(dl + ' ' + deDate(addDays(ws, i)).slice(0, 5), 'w', 'kg', i); })));
      kids.push(card('Umfänge und Ernährung', [field('Taille', 'waist', 'cm'), field('Oberarm', 'arm', 'cm'), field('Oberschenkel', 'thigh', 'cm'), field('Ø kcal', 'kcal', 'kcal'), field('Ø Protein', 'protein', 'g'), field('Notiz', 'note', '')]));
      var cur = st.body && st.body.current; // D120: values that only the screenshot import fills (the form above keeps the weekly package)
      if (cur) {
        var extra = [];
        if (cur.bodyFat != null) extra.push('Ø Körperfett ' + String(cur.bodyFat).replace('.', ',') + ' %');
        if (cur.carbs != null) extra.push('Ø Kohlenhydrate ' + cur.carbs + ' g');
        if (cur.fat != null) extra.push('Ø Fett ' + cur.fat + ' g');
        if (cur.chest != null) extra.push('Brust ' + String(cur.chest).replace('.', ',') + ' cm');
        if (extra.length) kids.push(h('div', { style: MUTED }, 'Aus Screenshot-Import: ' + extra.join(' · ') + '.'));
      }
      var prev = st.body && st.body.prev;
      var chk = checkBody({ weights: f.weights, waist: f.waist, arm: f.arm, thigh: f.thigh, kcal: f.kcal, protein: f.protein }, prev);
      var mean = meanOf(chk.weights);
      var meanTxt = mean === null ? 'Wochenmittel: kein Urteil (mindestens 4 Wiegungen nötig).' : 'Wochenmittel ' + fmtNum(mean) + ' kg' + (prev && prev.mean ? ' (Vorwoche ' + fmtNum(prev.mean) + ' kg, ' + (mean - prev.mean >= 0 ? '+' : '') + fmtNum(((mean - prev.mean) / prev.mean) * 100).replace('0,0', '0') + ' %)' : '') + '.';
      kids.push(note(meanTxt));
      chk.errors.forEach(function (e) { kids.push(note(e, 'var(--bad)')); });
      if (st.confirm && st.confirm.length) kids.push(h('div', { style: 'background:var(--amber-bg);border-radius:var(--tc-radius);padding:10px 12px;margin:0 0 10px;', role: 'alert' }, [
        'Bitte prüfen:', h('ul', { style: 'margin:4px 0;padding-left:20px;' }, st.confirm.map(function (/** @type {any} */ r) { return h('li', null, r); })),
        h('button', { type: 'button', style: BTN_ON, onclick: function () { doSave(true); } }, 'Ja, stimmt'), h('button', { type: 'button', style: BTN, onclick: function () { st.confirm = null; render(); } }, 'Korrigieren')]));
      if (st.msg) kids.push(note(st.msg, 'var(--ok)'));
      kids.push(h('button', { type: 'button', style: chk.errors.length || chk.empty ? BTN : BTN_ON, disabled: chk.errors.length > 0 || chk.empty, onclick: function () { doSave(false); } }, 'Paket speichern'));
      var hist = (st.body && st.body.history) || [];
      if (hist.length) kids.push(card('Verlauf (Wochenmittel)', verlaufKids(hist)));
      return kids;
    }
    /** @param {boolean} confirmed */
    function doSave(confirmed) {
      var f = st.form; if (!f) return;
      var prev = st.body && st.body.prev;
      var chk = checkBody({ weights: f.weights, waist: f.waist, arm: f.arm, thigh: f.thigh, kcal: f.kcal, protein: f.protein }, prev);
      if (chk.errors.length || chk.empty) { render(); return; }
      if (chk.reasons.length && !confirmed) { st.confirm = chk.reasons; render(); return; }
      /** @param {any} v */ var n = function (v) { var x = num(v); return x === null || Number.isNaN(x) ? null : x; };
      var payload = { weekStart: weekStart(), date: today(), weights: chk.weights, waist: n(f.waist), arm: n(f.arm), thigh: n(f.thigh), kcalAvg: n(f.kcal), proteinAvg: n(f.protein),
        note: f.note || '', source: 'manual', confirm: chk.reasons.length > 0 };
      ctx.queue.enqueue('body_week', payload);
      // optimistic local copy so the form, Verlauf and "due" banner reflect the save immediately (the server answer replaces it on the next load)
      var mean = meanOf(chk.weights);
      var cur = { metricId: '', weekStart: weekStart(), weights: chk.weights, mean: mean, count: chk.weights.filter(function (/** @type {any} */ x) { return x !== null; }).length, waist: payload.waist, arm: payload.arm, thigh: payload.thigh,
        kcal: payload.kcalAvg, protein: payload.proteinAvg, note: payload.note };
      var body = st.body || { current: null, prev: null, history: [] };
      body = Object.assign({}, body, { current: cur, history: [cur].concat((body.history || []).filter(function (/** @type {any} */ w) { return w.weekStart !== cur.weekStart; })).slice(0, 8) });
      st.body = body; ctx.lsSet(LS_BODY, JSON.stringify({ weekStart: weekStart(), data: body }));
      st.confirm = null; st.formDirty = false; st.form = null; // the form is rebuilt from the saved copy
      st.msg = 'Gespeichert' + (ctx.queue.pending() > 0 ? ' (wird gesendet, sobald Verbindung besteht).' : '.');
      ctx.kick(true);
      render();
    }

    // ---- Einstellungen (E-8 part 1, D146: Darstellung + Trigger; routing editor E-8b deferred per D144) ----
    /** Read the trigger Config keys (seq-guarded like the other reads). */
    function loadSettings() {
      var seq = ++st.einstSeq;
      if (!st.einst) st.einst = { display: settingsRef().loadDisplay(ctx.lsGet), cfg: null, cfgErr: '', msg: '', draft: {}, saveBusy: {}, gyms: null, researchBusy: false };
      return ctx.call('api_getSettings').then(function (/** @type {any} */ env) {
        if (seq !== st.einstSeq || !st.einst) return;
        if (env && env.ok && env.data) { st.einst.cfg = env.data.config || {}; st.einst.learning = env.data.learning || null; st.einst.cfgErr = ''; }
        else st.einst.cfgErr = (env && env.err && env.err.msg) || 'Einstellungen konnten nicht geladen werden.';
      }, function () { if (seq === st.einstSeq && st.einst) st.einst.cfgErr = 'Keine Verbindung.'; }).then(function () { if (st.tab === 'einst') render(); });
    }
    /** One Config key per call (server: one write per call); opId makes it idempotent; stale Rev reloads the list instead of overwriting. @param {string} key @param {any} value */
    /** Short feedback suffix from the job's LlmUsage rows (api_getJob -> job.llm): task, model, cost, latency, status of the newest call. */
    function llmLine(/** @type {any[]} */ llm) {
      if (!Array.isArray(llm) || !llm.length) return '';
      var c = llm[0];
      var eur = (Number(c.costEur) || 0).toFixed(4).replace('.', ',');
      return ' (LLM: ' + (c.task || '?') + ' · ' + (c.model || '?') + ' · ' + eur + ' € · ' + Math.round(Number(c.latencyMs) || 0) + ' ms · ' + (c.status || '?') + (c.fallback ? ' · Fallback' : '') + ')';
    }
    /** D155: manual research trigger — enqueues one research_run job with a fresh runId (the tick also runs it monthly per research_enabled/research_day), then polls the job and reports success/failure incl. the LLM call. */
    function startResearch() {
      var E = st.einst;
      if (E.researchBusy || typeof ctx.call !== 'function') return;
      E.researchBusy = true; E.msg = ''; render();
      var opId = 'OP_res-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      var nowD = new Date(); var dStr = nowD.getFullYear() + '-' + String(nowD.getMonth() + 1).padStart(2, '0') + '-' + String(nowD.getDate()).padStart(2, '0'); // local getters, not UTC (today_guard)
      var runId = 'RES-' + dStr + '-' + Date.now().toString(36); // research_core.js expects params.runId (/^[A-Za-z0-9_.-]{4,40}$/)
      (async function () {
        var env = await ctx.call('api_enqueueJob', 'research_run', { runId: runId }, opId);
        if (!env || !env.ok || !env.data || !env.data.jobId) {
          E.researchBusy = false;
          E.msg = (env && env.err && env.err.msg) || 'Recherche konnte nicht gestartet werden.';
          render(); return;
        }
        var jobId = String(env.data.jobId);
        E.msg = 'Recherche gestartet (Job ' + jobId + ') …'; render();
        try { Promise.resolve(ctx.call('api_processJobs')).catch(function () { /* the time trigger is the safety net */ }); } catch { /* ditto */ }
        var tries = 0;
        while (tries++ < 60) { // 60 x 5 s = 5 min: a sliced research run (D181) needs several job attempts; the time trigger stays the safety net
          await new Promise(function (r) { setTimeout(r, 5000); });
          var pageDocR = /** @type {any} */ (globalThis).document; if (pageDocR && pageDocR.hidden) { tries--; continue; } // #141 (2): no tries spent while the page is in the background
          var r = await ctx.call('api_getJob', jobId);
          var job = r && r.ok && r.data && r.data.job;
          if (job && job.status === 'failed') {
            E.researchBusy = false;
            // job.error kommt bereits als deutscher Satz aus der Server-View (ReviewCore.jobView -> ResearchCore.jobReason), nie als Rohcode
            E.msg = 'Recherche fehlgeschlagen: ' + (job.error || 'unbekannter Fehler') + llmLine(job.llm);
            render(); return;
          }
          if (job && job.status === 'done') {
            // start job done = only that the question jobs were enqueued (research_core.startStep); the report proposal is the real end signal (PR-73 review)
            var pr = await ctx.call('api_listProposals');
            var items = (pr && pr.ok && pr.data && pr.data.items) || [];
            var rep = null;
            for (var ii = 0; ii < items.length; ii++) { if (items[ii] && items[ii].readOnly && String(items[ii].summary || '').indexOf(runId) >= 0) { rep = items[ii]; break; } }
            if (rep) {
              E.researchBusy = false;
              E.msg = 'Recherche fertig — das Ergebnis erscheint als Vorschlag in der Woche.' + llmLine(job.llm);
              render(); return;
            }
            E.msg = 'Recherche läuft … (Fragen werden ausgewertet, Bericht folgt als Vorschlag)'; render(); continue;
          }
          if (!job) continue;
          E.msg = 'Recherche läuft … (Job ' + jobId + ', Versuch ' + (job.attempts || 0) + ' von ' + (job.maxAttempts || 3) + ')'; render();
        }
        E.researchBusy = false;
        E.msg = 'Recherche läuft noch — das Ergebnis erscheint als Vorschlag in der Woche (der Zeit-Trigger führt sie auch ohne diese Seite zu Ende).';
        render();
      })().catch(function () { E.researchBusy = false; E.msg = 'Keine Verbindung — später erneut.'; render(); });
    }

    // ---- E-8b: LLM Anbieter + Modell-Routing (api_listProviders / api_setProviderConfig / api_listModels / api_getRouting / api_saveRouting) ----
    function llmState() {
      if (!st.einst) st.einst = { display: settingsRef().loadDisplay(ctx.lsGet), cfg: null, cfgErr: '', msg: '', draft: {}, saveBusy: {}, gyms: null, researchBusy: false };
      if (!st.einst.llm) st.einst.llm = { providers: null, provErr: '', routing: null, routingErr: '', busy: '', msg: '', models: {}, modelsErr: {}, modelProvider: {}, provForm: { open: false, name: '', key: '', baseUrl: '' }, edit: {}, open: {}, labels: {}, loaded: false };
      return st.einst.llm;
    }
    function loadLlm() {
      var L = llmState();
      if (L.loaded || L.busy) return;
      L.loaded = true; L.busy = 'lädt';
      ctx.call('api_listProviders').then(function (/** @type {any} */ env) {
        var L2 = llmState();
        if (env && env.ok && env.data) { L2.providers = env.data.providers || []; L2.provErr = ''; } else L2.provErr = (env && env.err && env.err.msg) || 'Anbieter konnten nicht geladen werden.';
        L2.busy = '';
        if (st.tab === 'einst') render();
      }, function () { var L2 = llmState(); L2.provErr = 'Keine Verbindung.'; L2.busy = ''; if (st.tab === 'einst') render(); });
      ctx.call('api_getRouting').then(function (/** @type {any} */ env) {
        var L2 = llmState();
        if (env && env.ok && env.data) { L2.routing = env.data; L2.labels = env.data.taskLabels || {}; L2.routingErr = ''; } else L2.routingErr = (env && env.err && env.err.msg) || 'Routing konnte nicht geladen werden.';
        if (st.tab === 'einst') render();
      }, function () { var L2 = llmState(); L2.routingErr = 'Keine Verbindung.'; if (st.tab === 'einst') render(); });
    }
    function loadModels(/** @type {string} */ provider, /** @type {boolean} */ refresh) {
      var L = llmState();
      L.modelsErr[provider] = 'lädt …';
      if (st.tab === 'einst') render();
      ctx.call('api_listModels', provider, !!refresh).then(function (/** @type {any} */ env) {
        var L2 = llmState();
        if (env && env.ok && env.data) {
          L2.models[provider] = (env.data.models || []).map(function (/** @type {any} */ m) { return m.id; });
          (env.data.models || []).forEach(function (/** @type {any} */ m) { L2.modelProvider[m.id] = provider === 'litellm' ? '' : provider; }); // litellm = Proxy -> Provider leer
          L2.modelsErr[provider] = '';
        }
        else L2.modelsErr[provider] = (env && env.err && env.err.msg) || 'Modell-Liste fehlgeschlagen.';
        if (st.tab === 'einst') render();
      }, function () { var L2 = llmState(); L2.modelsErr[provider] = 'Keine Verbindung.'; if (st.tab === 'einst') render(); });
    }
    function saveProviderCfg() {
      var L = llmState();
      var f = L.provForm;
      if (!f.name.trim()) { L.msg = 'Anbietername fehlt.'; render(); return; }
      L.busy = 'speichert';
      ctx.call('api_setProviderConfig', f.name.trim(), f.key, f.baseUrl).then(function (/** @type {any} */ env) {
        var L2 = llmState();
        L2.busy = '';
        L2.msg = env && env.ok ? 'Gespeichert — der Schlüssel wird nie angezeigt.' : ((env && env.err && env.err.msg) || 'Konnte nicht gespeichert werden.');
        if (env && env.ok) {
          L2.provForm = { open: false, name: '', key: '', baseUrl: '' };
          L2.providers = null; L2.loaded = false; loadLlm();
        }
        if (st.tab === 'einst') render();
      }, function () { var L2 = llmState(); L2.busy = ''; L2.msg = 'Keine Verbindung.'; render(); });
    }
    function routingDraft(/** @type {string} */ task) {
      var L = llmState();
      if (!L.edit[task]) {
        var t = (L.routing && L.routing.tasks || []).filter(function (/** @type {any} */ x) { return x.task === task; })[0];
        L.edit[task] = t ? t.rows.map(function (/** @type {any} */ r) { return Object.assign({}, r); }) : [];
      }
      return L.edit[task];
    }
    /* P5-3: after a model pick, price/limit fields are prefilled from the live catalog (api_modelMeta). A failed or empty lookup changes NOTHING (only a note is shown); pricesOk() on the server still validates the save. */
    function deNum(/** @type {any} */ n) { return String(n).replace('.', ','); }
    function applyModelMeta(/** @type {any} */ r, /** @type {any} */ d) {
      var p = d && d.prefill || {};
      if (p.priceIn !== undefined) r.priceIn = deNum(p.priceIn);
      if (p.priceOut !== undefined) r.priceOut = deNum(p.priceOut);
      if (p.maxTokens !== undefined) { r.maxTokens = String(p.maxTokens); r.lastPrefillMax = r.maxTokens; }
      if (p.timeoutS !== undefined) { var curT = Number(String(r.timeoutS || '').replace(',', '.')); if (!(curT >= p.timeoutS)) r.timeoutS = String(p.timeoutS); } /* never LOWER an existing timeout (24.12.2026: AG-02 80 s -> 16 s) */
      var when;
      try { when = new Date(d.fetchedAt).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }); } catch { when = ''; }
      r.metaNote = 'live @ ' + when + ' (Quelle: ' + String(d.source || '?') + ')' + (d.note ? ' - ' + d.note : '') + ' - bitte prüfen, dann speichern.';
    }
    function prefillRow(/** @type {any} */ r) {
      var alias = String(r.model || r.alias || '');
      if (!alias) return;
      if (r.taskMax === undefined || (r.lastPrefillMax !== undefined && String(r.maxTokens) !== r.lastPrefillMax)) { /* first pick, or the user edited Max Tokens since our prefill */ var cur = Number(String(r.maxTokens || '').replace(',', '.')); r.taskMax = cur > 0 ? cur : 0; }
      var stamp = alias + '|' + String(r.provider || '');
      r.metaFor = stamp; r.metaNote = 'Katalog wird abgefragt …';
      ctx.call('api_modelMeta', String(r.provider || ''), alias, r.taskMax || 0).then(function (/** @type {any} */ env) {
        if (r.metaFor !== stamp) return;
        var d = env && env.ok && env.data;
        if (!d || !d.ok) r.metaNote = 'Keine Live-Daten aus dem Katalog' + (d && d.msg ? ' (' + d.msg + ')' : '') + ' - Werte unverändert.';
        else applyModelMeta(r, d);
        if (st.tab === 'einst') render();
      }, function () {
        if (r.metaFor !== stamp) return;
        r.metaNote = 'Keine Verbindung - Werte unverändert.';
        if (st.tab === 'einst') render();
      });
    }
    function saveRoutingTask(/** @type {string} */ task) {
      var L = llmState();
      var rows = (L.edit[task] || []).map(function (/** @type {any} */ r) {
        return { order: Number(r.order) || 0, alias: String(r.alias || ''), model: String(r.model || ''), provider: String(r.provider || ''), active: !!r.active, timeoutS: String(r.timeoutS || ''), maxTokens: String(r.maxTokens || ''), temperature: String(r.temperature || ''), priceIn: String(r.priceIn || ''), priceOut: String(r.priceOut || '') };
      });
      var opId = 'OP_rt-' + task.replace(/[^A-Za-z0-9_.:-]/g, '') + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      L.busy = 'speichert ' + task;
      ctx.call('api_saveRouting', opId, task, rows).then(function (/** @type {any} */ env) {
        var L2 = llmState();
        L2.busy = '';
        L2.msg = env && env.ok ? 'Routing für ' + task + ' gespeichert.' : ((env && env.err && env.err.msg) || 'Speichern fehlgeschlagen.');
        if (env && env.ok) { delete L2.edit[task]; L2.routing = null; L2.loaded = false; loadLlm(); }
        if (st.tab === 'einst') render();
      }, function () { var L2 = llmState(); L2.busy = ''; L2.msg = 'Keine Verbindung.'; render(); });
    }
    /** One-sentence purpose + recommended model class (Menge = Quantity/günstig, Mid, Complex) per routing task; shown behind the "?" button of each function. */
    var TASK_HELP = /** @type {Record<string,{desc:string,rec:string}>} */ ({
      'AG-01': { desc: 'Beantwortet deine Fragen im Chat zu Training und Plan.', rec: 'Mid' },
      'AG-02': { desc: 'Erstellt und überarbeitet Tages- und Horizontpläne.', rec: 'Complex' },
      'AG-03': { desc: 'Prüft einen Plan auf Regelverstöße und Plausibilität (Tages-Review).', rec: 'Mid, schnell (Zeitbudget beachten)' },
      'AG-04': { desc: 'Fasst die Woche zusammen und schlägt Anpassungen vor.', rec: 'Complex' },
      'AG-05-screen': { desc: 'Sortiert Recherche-Treffer grob nach Relevanz vor.', rec: 'Quantity (günstig, viele Aufrufe)' },
      'AG-05-synth': { desc: 'Fasst die ausgewählten Recherche-Quellen zu einem Bericht zusammen.', rec: 'Complex' },
      'AG-06': { desc: 'Ordnet neue Übungsnamen dem Übungskatalog zu.', rec: 'Mid' },
      'AG-06-embed': { desc: 'Berechnet Ähnlichkeitsvektoren für die Übungs-Zuordnung.', rec: 'Embedding-Modell (Quantity)' },
      'AG-06-pick': { desc: 'Wählt aus den ähnlichsten Kandidaten den besten Treffer.', rec: 'Quantity oder Mid' },
      'AG-07': { desc: 'Erklärt Auffälligkeiten in der Datenqualität in einfachen Worten.', rec: 'Quantity' },
      'AG-09': { desc: 'Liest Werte aus einem Screenshot (Bild) aus.', rec: 'Mid mit Bildverständnis (Vision)' },
      'AG-10': { desc: 'Setzt deine Anweisung in normaler Sprache in eine Planänderung um.', rec: 'Mid' },
      'AG-11': { desc: 'Wertet eine abgeschlossene Einheit im Rückblick aus.', rec: 'Mid' },
      'AG-12': { desc: 'Gibt eine kurze Bewertung der Einheit nach dem Training.', rec: 'Quantity' }
    });
    /** @param {any} [wrap] */
    function renderLlmCard(wrap) {
      var L = llmState();
      loadLlm();
      /** @type {any[]} */ var kids = [];
      kids.push(note('API-Schlüssel werden als Script-Property gespeichert und nie angezeigt. „litellm“ = LiteLLM-Proxy (alle dort angebundenen APIs), „gemini“ = direkt. Modell-Liste: live vom Anbieter (10 min Cache).'));
      if (L.provErr) kids.push(note(L.provErr, 'var(--bad)'));
      (L.providers || []).forEach(function (/** @type {any} */ p) {
        kids.push(h('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;min-height:40px;' }, [
          h('span', null, p.name + (p.keySet ? ' (Schlüssel gesetzt)' : ' (kein Schlüssel)') + (p.baseUrl ? ' · ' + p.baseUrl : '')),
          h('span', { style: 'display:flex;flex-wrap:wrap;gap:6px;' }, [
            h('button', { type: 'button', style: BTN, 'aria-label': 'Modelle laden: ' + p.name, onclick: function () { loadModels(p.name, true); } }, 'Modelle laden'),
            h('button', { type: 'button', style: BTN, 'aria-label': 'Schlüssel ändern: ' + p.name, onclick: function () { L.provForm = { open: true, name: p.name, key: '', baseUrl: p.baseUrl || '' }; render(); } }, 'Schlüssel …')
          ])
        ]));
        if (L.modelsErr[p.name]) kids.push(note(p.name + ': ' + L.modelsErr[p.name], 'var(--bad)'));
        else if (L.models[p.name]) kids.push(note(p.name + ': ' + L.models[p.name].length + ' Modelle geladen'));
      });
      kids.push(h('button', { type: 'button', style: BTN, onclick: function () { L.provForm = { open: true, name: '', key: '', baseUrl: '' }; render(); } }, 'Anbieter hinzufügen …'));
      if (L.provForm.open) {
        var f = L.provForm;
        kids.push(h('div', { style: 'border:1px solid var(--ln);border-radius:var(--tc-radius);padding:8px;margin:6px 0;', role: 'group', 'aria-label': 'API anbinden' }, [
          h('div', { style: MUTED + 'margin-bottom:4px;' }, 'API anbinden / Schlüssel ändern (Schlüssel leer = entfernen)'),
          h('input', { type: 'text', value: f.name, placeholder: 'Anbieter (z. B. litellm, gemini)', 'aria-label': 'Anbieter', style: 'width:100%;min-height:36px;margin-bottom:4px;', oninput: function (/** @type {any} */ ev) { f.name = String(ev && ev.target ? ev.target.value : ''); } }),
          h('input', { type: 'password', value: f.key, placeholder: 'API-Schlüssel', 'aria-label': 'API-Schlüssel', style: 'width:100%;min-height:36px;margin-bottom:4px;', oninput: function (/** @type {any} */ ev) { f.key = String(ev && ev.target ? ev.target.value : ''); } }),
          h('input', { type: 'text', value: f.baseUrl, placeholder: 'Basis-URL https://… (optional)', 'aria-label': 'Basis-URL', style: 'width:100%;min-height:36px;margin-bottom:6px;', oninput: function (/** @type {any} */ ev) { f.baseUrl = String(ev && ev.target ? ev.target.value : ''); } }),
          h('div', { class: 'btnrow', style: '' }, [
            h('button', { type: 'button', style: BTN, disabled: !!L.busy, onclick: function () { saveProviderCfg(); } }, 'Speichern'),
            h('button', { type: 'button', style: BTN, onclick: function () { f.open = false; render(); } }, 'Abbrechen')
          ])
        ]));
      }
      if (L.routingErr) kids.push(note(L.routingErr, 'var(--bad)'));
      if (L.routing) {
        /** @type {Record<string, boolean>} */ var aliasOpts = {};
        L.routing.tasks.forEach(function (/** @type {any} */ t) { t.rows.forEach(function (/** @type {any} */ r) { if (r.alias) aliasOpts[r.alias] = true; }); });
        Object.keys(L.models).forEach(function (/** @type {any} */ p) { (L.models[p] || []).forEach(function (/** @type {any} */ id) { aliasOpts[id] = true; }); });
        var opts = Object.keys(aliasOpts).sort();
        // Provider automatisch aus der Modellliste belegen (litellm -> leer = Proxy, gemini -> 'gemini'); Sheet-Zeilen behalten ihren Provider
        var aliasProvider = function (/** @type {string} */ alias, /** @type {string} */ fallback) {
          if (Object.prototype.hasOwnProperty.call(L.modelProvider, alias)) return L.modelProvider[alias];
          return fallback;
        };
        /** One labeled field of a routing row: visible caption + control (the LLM config fields are labeled, not placeholder-only). */
        var fld = function (/** @type {string} */ caption, /** @type {any} */ ctrl) {
          return h('div', { style: 'display:flex;flex-direction:column;gap:2px;' }, [
            h('span', { style: 'font-size:11px;color:var(--mu);' }, caption),
            ctrl
          ]);
        };
        L.routing.tasks.forEach(function (/** @type {any} */ t) {
          var rows = routingDraft(t.task);
          var label = L.labels[t.task] || t.task; // E-8b: show the function name, the tech id stays in brackets
          var rowKids = rows.map(function (/** @type {any} */ r, /** @type {number} */ ix) {
            return h('div', { style: 'display:flex;flex-wrap:wrap;gap:10px;align-items:flex-end;margin:6px 0;' }, [
              fld('Modell (Alias aus Modell-Routing)', h('select', { 'aria-label': 'Modell ' + t.task, style: 'min-height:36px;max-width:230px;', onchange: function (/** @type {any} */ ev) { r.alias = String(ev.target.value); r.model = r.alias; r.provider = aliasProvider(r.alias, r.provider || ''); prefillRow(r); render(); } },
                opts.map(function (o) { return h('option', { value: o, selected: r.alias === o ? true : null }, o); }))),
              fld('Reihenfolge', h('input', { type: 'text', value: String(r.order), style: 'width:52px;min-height:36px;', 'aria-label': 'Reihenfolge ' + t.task, oninput: function (/** @type {any} */ ev) { r.order = ev.target.value; } })),
              fld('Aktiv', h('label', { style: 'display:flex;align-items:center;gap:4px;min-height:36px;' }, [h('input', { type: 'checkbox', checked: !!r.active, onchange: function (/** @type {any} */ ev) { r.active = ev.target.checked; render(); } }), ' aktiv'])),
              fld('Preis In (€/1M Token)', h('input', { type: 'text', value: String(r.priceIn), placeholder: 'z. B. 0,4', style: 'width:90px;min-height:36px;', 'aria-label': 'Preis In ' + t.task, oninput: function (/** @type {any} */ ev) { r.priceIn = ev.target.value; } })),
              fld('Preis Out (€/1M Token)', h('input', { type: 'text', value: String(r.priceOut), placeholder: 'z. B. 2', style: 'width:90px;min-height:36px;', 'aria-label': 'Preis Out ' + t.task, oninput: function (/** @type {any} */ ev) { r.priceOut = ev.target.value; } })),
              fld('Provider (leer = Proxy)', h('input', { type: 'text', value: String(r.provider), placeholder: 'litellm, gemini …', style: 'width:110px;min-height:36px;', 'aria-label': 'Provider (leer = Proxy) ' + t.task, oninput: function (/** @type {any} */ ev) { r.provider = ev.target.value; } })),
              fld('Timeout (Sek.)', h('input', { type: 'text', value: String(r.timeoutS), placeholder: 'z. B. 6', style: 'width:80px;min-height:36px;', 'aria-label': 'Timeout Sekunden ' + t.task, oninput: function (/** @type {any} */ ev) { r.timeoutS = ev.target.value; } })),
              fld('Max Tokens', h('input', { type: 'text', value: String(r.maxTokens), placeholder: 'z. B. 4000', style: 'width:88px;min-height:36px;', 'aria-label': 'Max Tokens ' + t.task, oninput: function (/** @type {any} */ ev) { r.maxTokens = ev.target.value; } })),
              fld('Temperatur', h('input', { type: 'text', value: String(r.temperature), placeholder: 'z. B. 0,2', style: 'width:70px;min-height:36px;', 'aria-label': 'Temperatur ' + t.task, oninput: function (/** @type {any} */ ev) { r.temperature = ev.target.value; } })),
              r.metaNote ? h('div', { style: MUTED + 'flex-basis:100%;', 'data-meta': 'note' }, r.metaNote) : null,
              h('button', { type: 'button', style: BTN, 'aria-label': 'Zeile entfernen ' + t.task, onclick: function () { rows.splice(ix, 1); render(); } }, '–')
            ]);
          });
          kids.push(h('details', { style: 'margin:6px 0;', open: L.open[t.task] ? true : null, ontoggle: function (/** @type {any} */ ev) { L.open[t.task] = Boolean(ev && ev.target && ev.target.open); } }, [
            h('summary', { style: 'cursor:pointer;font-weight:600;min-height:32px;' }, label + ' (' + t.task + ', ' + rows.length + ' Zeilen)'),
            (function () {
              var info = TASK_HELP[t.task]; if (!info) return null;
              var open = L.help && L.help[t.task] === true;
              return h('div', { style: 'margin:2px 0 6px;' }, [
                h('button', { type: 'button', style: BTN, 'aria-label': 'Hilfe zu ' + label, 'aria-expanded': open ? 'true' : 'false', 'data-help': t.task, onclick: function () { L.help = L.help || {}; L.help[t.task] = !open; render(); } }, '?'),
                open ? h('div', { style: MUTED + 'margin-top:4px;', role: 'note', 'data-help-text': t.task }, info.desc + ' Empfohlen: ' + info.rec + '.') : null
              ]);
            })(),
            h('div', null, rowKids),
            h('div', { class: 'btnrow', style: 'margin-top:4px;' }, [
              h('button', { type: 'button', style: BTN, onclick: function () { var a = opts[0] || ''; rows.push({ order: rows.length + 1, alias: a, model: a, provider: aliasProvider(a, ''), active: true, priceIn: '', priceOut: '', timeoutS: '', maxTokens: '', temperature: '' }); render(); } }, 'Zeile hinzufügen'),
              h('button', { type: 'button', style: BTN, disabled: !!L.busy, onclick: function () { saveRoutingTask(t.task); } }, 'Speichern')
            ])
          ]));
        });
      }
      if (L.msg) kids.push(note(L.msg, /gespeichert/.test(L.msg) ? 'var(--ok)' : 'var(--bad)'));
      return (wrap || card)('LLM: Anbieter & Modell-Routing', kids);
    }
    /** @param {string} key @param {any} value */
    function saveConfigKey(key, value) {
      var E = st.einst;
      var cur = E.cfg && E.cfg[key];
      var baseRev = cur && typeof cur.rev === 'number' ? cur.rev : 0;
      E.saveBusy[key] = true; E.msg = ''; render();
      var opId = 'OP_cfg-' + key + '-' + Date.now().toString(36) + Math.floor(Math.random() * 1e6).toString(36);
      ctx.call('api_saveConfig', opId, key, value, baseRev).then(function (/** @type {any} */ env) {
        if (env && env.ok && env.data) {
          E.cfg = E.cfg || {};
          var old = E.cfg[key] || {};
          E.cfg[key] = { value: String(env.data.value), rev: env.data.rev, type: old.type || '', description: old.description || '' };
          if (key === 'llm_debug') { var dbg = /** @type {any} */ (globalThis).TcDebug; if (dbg && dbg.refresh) dbg.refresh(); }
          delete E.draft[key];
          E.msg = 'Gespeichert.';
        } else if (env && env.err && env.err.code === 'STALE_REV') {
          E.msg = 'Der Wert wurde inzwischen geändert — neu geladen.';
          delete E.draft[key];
          loadSettings();
        } else {
          E.msg = (env && env.err && env.err.msg) || 'Speichern fehlgeschlagen.';
          delete E.draft[key]; // hard error: fall back to the server value
        }
      }, function () { E.msg = 'Keine Verbindung: nicht gespeichert.'; }).then(function () { delete E.saveBusy[key]; render(); });
    }
    function renderEinst() {
      var boot = /** @type {any} */ (ctx.bootstrap());
      var rejected = ctx.queue && ctx.queue.rejected ? ctx.queue.rejected() : [];
      var pend = ctx.queue && ctx.queue.pending ? ctx.queue.pending() : 0;
      /** @param {string} k @param {any} v */
      var row = function (k, v) { return h('div', { style: 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;min-height:32px;' }, [h('span', { style: MUTED }, k), h('span', { class: 'tc-version-value', style: 'text-align:right;' }, v == null || v === '' ? '–' : String(v))]); }; // D126: scoped class instead of word-break:break-all
      var p = (boot && boot.params) || {};
      var TS = settingsRef();
      if (!st.einst) st.einst = { display: TS.loadDisplay(ctx.lsGet), cfg: null, cfgErr: '', msg: '', draft: {}, saveBusy: {}, gyms: null, researchBusy: false };
      var E = st.einst;
      if (E.gyms && E.gyms.view) return renderGyms(); // E-9 Wave 2: a gym sub-page (list/gym/picker/add) replaces the Einstellungen cards
      /** draft wins over the server value (drafts survive re-render, pitfall "Eingabe geht beim Neuzeichnen verloren"). No code default: unset Config key stays ''. @param {string} key @returns {string} */
      var curVal = function (key) { // no code default: an unset Config key stays '' (never restored from a hard-coded def)
        if (E.draft && key in E.draft) return E.draft[key];
        var c = E.cfg && E.cfg[key];
        return c && c.value !== undefined && c.value !== null && c.value !== '' ? c.value : '';
      };
      /** @param {string} label @param {string[]} vals @param {string} cur @param {Record<string,string>} de @param {(v:string)=>void} onPick */
      var chipRow = function (label, vals, cur, de, onPick) {
        return h('label', { style: 'display:block;margin:0 0 10px;' }, [
          h('span', { style: MUTED + 'display:block;margin:0 0 4px;' }, label),
          h('select', { class: 'fld', 'aria-label': label, style: 'min-height:var(--tc-btn-min,44px);', onchange: function (/** @type {any} */ ev) { onPick(String(ev.target.value)); } },
            vals.map(function (v) { return h('option', { value: v, selected: v === cur ? true : null }, de[v] || v); }))
        ]);
      };
      /** Collapsible Einstellungen section (native details/summary = keyboard accessible); open state lives in st.einst.open only, first section open by default. @param {string} title @param {any[]} body @returns {any} */
      var fold = function (title, body) {
        if (!E.open) E.open = {};
        var isOpen = title in E.open ? E.open[title] === true : title === 'Darstellung';
        var sum = h('summary', { class: 'tc-fold-sum', 'aria-expanded': isOpen ? 'true' : 'false', style: 'cursor:pointer;font-size:18px;font-weight:700;min-height:var(--tc-btn-min,44px);display:flex;align-items:center;' }, title);
        var det = h('details', { class: 'tc-fold', 'data-fold': title, open: isOpen ? true : null, style: CARD, ontoggle: function (/** @type {any} */ ev) { var d = (ev && ev.target) || det; E.open[title] = d.open === true; sum.setAttribute('aria-expanded', d.open === true ? 'true' : 'false'); } }, [sum].concat(body));
        return det;
      };
      var kids = [];
      // Card 1: Darstellung (per device, localStorage only — D136, no server call)
      kids.push(fold('Darstellung', [
        chipRow('Design', TS.THEMES, E.display.theme, TS.THEME_DE, function (v) { E.display = Object.assign({}, E.display, { theme: v }); TS.applyDisplay(ctx, E.display); render(); }),
        chipRow('Schriftgröße', TS.SIZES, E.display.size, TS.SIZE_DE, function (v) { E.display = Object.assign({}, E.display, { size: v }); TS.applyDisplay(ctx, E.display); render(); }),
        chipRow('Schaltflächen', TS.BUTTONS, E.display.buttons, TS.BUTTONS_DE, function (v) { E.display = Object.assign({}, E.display, { buttons: v }); TS.applyDisplay(ctx, E.display); render(); }),
        note('Gilt nur für dieses Gerät (lokal gespeichert, ohne Server-Aufruf).')
      ]));
      // Card 2: Trigger (Config keys, one server write per change)
      /** @type {any[]} */ var trig = [];
      if (!E.cfg && !E.cfgErr) trig.push(note('Lade …'));
      else if (E.cfgErr) trig.push(note(E.cfgErr, 'var(--bad)'));
      else TS.TRIGGER_UI.forEach(function (/** @type {any} */ t) {
        var val = curVal(t.key);
        if (t.kind === 'bool') {
          var on = TS.boolOf(val);
          trig.push(h('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;min-height:48px;' }, [
            h('span', null, t.label),
            h('button', { type: 'button', style: BTN, 'aria-pressed': on ? 'true' : null, 'aria-label': t.label + ' umschalten', disabled: !!E.saveBusy[t.key],
              onclick: function () { var nv = !on; E.draft[t.key] = nv ? 'TRUE' : 'FALSE'; render(); saveConfigKey(t.key, nv); } }, TS.boolDe(on))
          ]));
        } else if (t.kind === 'int') {
          var opts = [];
          for (var d = t.min; d <= t.max; d++) opts.push(h('option', { value: String(d) }, String(d)));
          trig.push(h('label', { style: 'display:block;margin:0 0 8px;' }, [
            h('span', { style: MUTED + 'display:block;margin:0 0 4px;' }, t.label),
            h('select', { class: 'fld', 'aria-label': t.label, disabled: !!E.saveBusy[t.key], onchange: function (/** @type {any} */ ev) { var v = String(ev.target.value); E.draft[t.key] = v; render(); saveConfigKey(t.key, v); } }, opts)
          ]));
          // set the current value on the select after build (fake DOM has no selectedIndex logic)
          var sel = trig[trig.length - 1].children[1];
          if (val !== '') sel.value = String(val); // unset key: nothing is written until the user picks
        } else if (t.kind === 'enum') {
          var curE = curVal(t.key);
          trig.push(h('div', { style: 'margin:0 0 8px;' }, [h('div', { style: MUTED + 'margin:0 0 4px;' }, t.label),
            h('select', { style: 'min-height:44px;', disabled: !!E.saveBusy[t.key], onchange: function (/** @type {any} */ ev) { var v = ev.target.value; E.draft[t.key] = v; render(); saveConfigKey(t.key, v); } },
              t.values.map(function (/** @type {any} */ o) { return h('option', { value: o.id, selected: curE === o.id ? '' : null }, o.de); }))]));
          if (t.key === 'learning_mode') { var lp = TS.learningProgressDe(E.learning, String(curE || '')); if (lp) trig.push(note(lp)); }
        } else if (t.kind === 'scopes') {
          var cur = TS.scopesOf(val);
          trig.push(h('div', { style: 'margin:0 0 8px;' }, [h('div', { style: MUTED + 'margin:0 0 4px;' }, t.label)].concat(t.scopes.map(function (/** @type {any} */ s) {
            var on = cur.indexOf(s.id) >= 0;
            return h('label', { style: 'display:flex;align-items:center;gap:10px;min-height:48px;' }, [
              h('input', { type: 'checkbox', checked: on, 'data-scope': s.id, style: 'width:28px;height:28px;', disabled: !!E.saveBusy[t.key],
                onchange: function (/** @type {any} */ ev) {
                  var list = TS.scopesOf(curVal(t.key)).filter(function (/** @type {string} */ x) { return x !== s.id; });
                  if (ev.target.checked) list.push(s.id);
                  list.sort(function (/** @type {string} */ a, /** @type {string} */ b) { return t.scopes.findIndex(function (/** @type {any} */ x) { return x.id === a; }) - t.scopes.findIndex(function (/** @type {any} */ x) { return x.id === b; }); });
                  var v = JSON.stringify(list);
                  E.draft[t.key] = v; render(); saveConfigKey(t.key, v);
                } }), s.de]);
          }))));
        }
      });
      // D155: manual research trigger button (research_run job via api_enqueueJob)
      trig.push(h('div', { style: 'display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;min-height:48px;margin-top:8px;' }, [
        h('span', null, 'Recherche jetzt starten'),
        h('button', { type: 'button', id: 'btn-research-now', style: BTN, disabled: !!E.researchBusy, onclick: function () { startResearch(); } }, E.researchBusy ? 'Läuft …' : 'Jetzt starten')
      ]));
      if (E.msg) trig.push(note(E.msg, /geändert|fehlgeschlagen|Verbindung/.test(E.msg) ? 'var(--bad)' : 'var(--ok)'));
      trig.push(note('KI-Modelle pro Funktion, API-Schlüssel und Preise verwaltest du in der Karte „LLM: Anbieter & Modell-Routing“ darunter.'));
      trig.push(note('LLM-Debug speichert echte API-Antworten höchstens eine Stunde vorübergehend im Script-Cache und zeigt sie als Pop-up. Antworten können Trainings- und Gesundheitsdaten enthalten; Debug nur kurz aktivieren.'));
      kids.push(fold('Trigger', trig));
      kids.push(renderLlmCard(fold)); // E-8b: Anbieter-Schlüssel + ModelRouting-Editor

      // Card: Gyms und Geräte (E-9 Wave 2: linked devices per gym, share confirmation)
      kids.push(fold('Gyms und Geräte', [
        h('button', { type: 'button', style: BTN, onclick: function () { openGymList(); } }, 'Gyms verwalten'),
        note('Geräte pro Gym verknüpfen; gleiches Modell in mehreren Gyms kann Lasten teilen (nach deiner Bestätigung).')
      ]));
      kids.push(fold('Verbindung und Daten', [row('Offene Einträge', pend), row('Abgelehnte Einträge', rejected.length),
        h('div', null, [h('button', { type: 'button', style: BTN, onclick: function () { ctx.kick(true); render(); } }, 'Jetzt senden'),
          h('button', { type: 'button', style: BTN, onclick: function () { loadWeek(); loadBody(); } }, 'Daten neu laden')])]));
      if (rejected.length) kids.push(fold('Zuletzt abgelehnt', rejected.slice(-5).reverse().map(function (/** @type {any} */ e) {
        return h('div', { style: 'margin:0 0 6px;' }, [h('strong', null, (e.op && e.op.type) || 'Eintrag'), h('div', { style: MUTED }, (e.err && e.err.msg) || 'abgelehnt')]);
      })));
      var prefBox = h('div', null, []);
      try { prefsRef().renderInto(ctx, prefBox, render); } catch (e) { prefBox.appendChild(h('div', { style: 'color:var(--bad);' }, 'Regeln nicht verfügbar: ' + String(e))); }
      kids.push(fold('Regeln', [prefBox]));
      kids.push(fold('Rechenparameter (nur Anzeige)', [row('Ziel je Gruppe', p['corridor.target.min'] != null ? p['corridor.target.min'] + '–' + p['corridor.target.max'] + ' Sätze' : ''),
        row('Akzeptabel', p['corridor.ok.min'] != null ? p['corridor.ok.min'] + '–' + p['corridor.ok.max'] + ' Sätze' : ''), row('Waden-Obergrenze', p['cap.week.calves']),
        row('Obergrenze je Einheit', p['session.group_cap']), note('Diese Zahlen kommen aus der Tabelle RuleParams und werden nicht hier geändert.')]));
      kids.push(fold('Version', [row('Server-Build', boot && boot.serverBuildId), row('Regeln', boot && boot.rulesHash), row('Schema', boot && boot.schemaV)]));
      return kids;
    }

    // ---- E-9 Wave 2: Einstellungen -> Gyms -> Geräte (gym device pages, picker, share confirmation; D137/D138/D142) ----
    /** The gyms sub-state lives in st.einst.gyms — drafts (q, man, addGyms, shareAsk) survive re-renders (pitfall "Eingabe geht beim Neuzeichnen verloren"). @returns {any} */
    function gymsState() {
      if (!st.einst) st.einst = { display: settingsRef().loadDisplay(ctx.lsGet), cfg: null, cfgErr: '', msg: '', draft: {}, saveBusy: {}, gyms: null, researchBusy: false };
      if (!st.einst.gyms) st.einst.gyms = { view: '', gymId: '', list: null, listErr: '', ctx: null, ctxErr: '', cat: null, catErr: '', mans: [], q: '', man: '', sel: {}, addGyms: {}, shareAsk: {}, msg: '', busy: '' };
      return st.einst.gyms;
    }
    /** Load the gym list + all link rows (api_listGymDevices ''). @returns {Promise<void>} */
    function loadGymList() {
      var G = gymsState();
      return ctx.call('api_listGymDevices', '').then(function (/** @type {any} */ env) {
        if (env && env.ok && env.data) { G.list = env.data; G.listErr = ''; }
        else G.listErr = (env && env.err && env.err.msg) || 'Gyms konnten nicht geladen werden.';
      }, function () { G.listErr = 'Keine Verbindung, zeige den Zwischenspeicher.'; }).then(function () { if (st.tab === 'einst') render(); });
    }
    /** Load the device context of one gym (links of ALL gyms, catalog, deviceGymLoads for the confirmation). @param {string} gymId @returns {Promise<void>} */
    function loadGymCtx(gymId) {
      var G = gymsState();
      return ctx.call('api_deviceContext', gymId).then(function (/** @type {any} */ env) {
        if (env && env.ok && env.data) { G.ctx = env.data; G.ctxErr = ''; if (!G.cat) { G.cat = env.data.catalog || []; G.mans = env.data.manufacturers || []; } }
        else G.ctxErr = (env && env.err && env.err.msg) || 'Geräte konnten nicht geladen werden.';
      }, function () { G.ctxErr = 'Keine Verbindung, zeige den Zwischenspeicher.'; }).then(function () { if (st.tab === 'einst') render(); });
    }
    function openGymList() { var G = gymsState(); G.view = 'list'; G.msg = ''; loadGymList(); render(); }
    /** @param {string} gymId */
    function openGym(gymId) { var G = gymsState(); G.view = 'gym'; G.gymId = gymId; G.msg = ''; G.shareAsk = {}; loadGymCtx(gymId); render(); }
    function openPicker() {
      var G = gymsState(); G.view = 'picker'; G.msg = '';
      if (!G.cat) ctx.call('api_catalogSearch', '', '').then(function (/** @type {any} */ env) {
        if (env && env.ok && env.data) { G.cat = env.data.devices || []; G.mans = env.data.manufacturers || []; G.catErr = ''; }
        else G.catErr = (env && env.err && env.err.msg) || 'Katalog konnte nicht geladen werden.';
        if (st.tab === 'einst') render();
      }, function () { G.catErr = 'Keine Verbindung.'; if (st.tab === 'einst') render(); });
      render();
    }
    /** Tap on a catalogue device toggles its selection (multi-select); nothing is written yet. @param {string} eq */
    function toggleDevice(eq) {
      var G = gymsState();
      if (!eq) return;
      if (G.sel[eq]) delete G.sel[eq]; else G.sel[eq] = true;
      render();
    }
    /** @returns {string[]} the selected catalogue device ids */
    function selectedDevices() {
      var G = gymsState();
      return Object.keys(G.sel).filter(function (e) { return G.sel[e]; });
    }
    /** "Verknüpfen" (batch): ALL selected devices are linked to the current gym in ONE api_linkDevices call, then the other-gyms checklist opens. */
    function batchLink() {
      var G = gymsState();
      var ids = selectedDevices();
      if (!G.gymId || !ids.length || G.busy) return;
      G.busy = 'link'; G.msg = ''; render();
      ctx.call('api_linkDevices', G.gymId, ids).then(function (/** @type {any} */ env) {
        G.busy = '';
        if (env && env.ok) { G.addGyms = {}; G.view = 'add'; G.msg = (env.data.saved || 0) + ' von ' + ids.length + ' Gerät(en) verknüpft.'; loadGymCtx(G.gymId); }
        else { G.msg = (env && env.err && env.err.msg) || 'Verknüpfen fehlgeschlagen.'; render(); }
      }, function () { G.busy = ''; G.msg = 'Keine Verbindung: nicht verknüpft.'; render(); });
    }
    /** "Verknüpfen" on the checklist: every ticked gym gets ALL selected devices via one api_linkDevices call per gym (spec step 3). */
    function confirmAdd() {
      var G = gymsState(); var ids = selectedDevices();
      var ticked = Object.keys(G.addGyms).filter(function (g) { return G.addGyms[g]; });
      if (!ids.length || G.busy) return;
      G.busy = 'add'; G.msg = ''; render();
      Promise.all(ticked.map(function (g) { return Promise.resolve(ctx.call('api_linkDevices', g, ids)).then(function () {}, function () {}); })).then(function () {
        G.busy = ''; G.view = 'gym';
        G.msg = ticked.length ? 'Auch in ' + ticked.length + ' weiteren Gym(s) verknüpft.' : 'Nur in diesem Gym verknüpft.';
        loadGymCtx(G.gymId); render();
      });
    }
    function skipAdd() { var G = gymsState(); G.view = 'gym'; G.msg = 'Nur in diesem Gym verknüpft.'; render(); }
    /** The share confirmation (spec step 4, D142): Ja = api_setLoadShare 'shared', the toggle back = 'own'. @param {string} gymId @param {string} eq @param {string} share */
    function setShare(gymId, eq, share) {
      var G = gymsState();
      if (G.busy) return;
      G.busy = gymId + '|' + eq; G.msg = ''; render();
      ctx.call('api_setLoadShare', gymId, eq, share).then(function (/** @type {any} */ env) {
        G.busy = '';
        if (env && env.ok) {
          if (share === 'shared') G.shareAsk[gymId + '|' + eq] = 'done'; // asked once while shared: no re-ask
          else delete G.shareAsk[gymId + '|' + eq]; // back on own: the confirmation may be asked again
          G.msg = share === 'shared' ? 'Lasten teilen bestätigt — ab jetzt gemeinsam.' : 'Zurück auf eigene Lasten.';
          loadGymCtx(gymId);
        } else { G.msg = (env && env.err && env.err.msg) || 'Speichern fehlgeschlagen.'; render(); }
      }, function () { G.busy = ''; G.msg = 'Keine Verbindung: nicht gespeichert.'; render(); });
    }
    /** One linked-device row of the gym page: label, Present chip, share chip/confirmation (spec steps 1 + 4). @param {any} link @returns {any} */
    function gymLinkRow(link) {
      var G = gymsState();
      var ctxd = G.ctx || {};
      var allLinks = ctxd.links || (G.list && G.list.links) || [];
      var cat = ctxd.catalog || G.cat || [];
      var catRow = link.equipmentId ? cat.filter(function (/** @type {any} */ c) { return c.equipmentId === link.equipmentId; })[0] : null;
      var label = link.equipmentId ? (picker().deviceLabel(catRow) || link.equipmentId) : (link.genericName || '—');
      /** @param {string} txt @param {boolean} on */
      var chip = function (txt, on) { return h('span', { style: 'font-size:12px;border-radius:var(--tc-radius);padding:2px 8px;margin-left:6px;border:1px solid ' + (on ? 'var(--info)' : 'var(--ctl-border)') + ';color:' + (on ? 'var(--info)' : 'var(--mu)') + ';font-weight:' + (on ? '700' : '400') + ';', class: 'chip' }, txt); };
      var kids = [h('div', { style: 'display:flex;align-items:center;flex-wrap:wrap;min-height:44px;' }, [
        h('strong', null, label),
        chip(presentDe(link.present), link.present === 'yes'),
        link.equipmentId ? chip(link.loadShare === 'shared' ? 'geteilt' : 'eigen', link.loadShare === 'shared') : null
      ])];
      if (link.equipmentId) {
        var model = catRow && catRow.model ? h('div', { style: MUTED }, String(catRow.model)) : null;
        if (model) kids.push(model);
      }
      if (link.equipmentId && linkCountFor(allLinks, link.equipmentId) >= 2) {
        var key = G.gymId + '|' + link.equipmentId;
        if (link.loadShare === 'shared') {
          // sanity check: most recent load per gym for the key exercise (spec step 4)
          var gl = (ctxd.deviceGymLoads || {})[link.equipmentId];
          if (gl && gl.perGym) {
            var lines = Object.keys(gl.perGym).map(function (/** @type {string} */ g) {
              var rows = (gl.perGym[g] && gl.perGym[g].rows) || [];
              /** @type {number|null} */ var kg = null;
              rows.forEach(function (/** @type {any} */ r) { if (r && r.weightKg != null && (kg == null || r.weightKg > kg)) kg = r.weightKg; });
              return gymName(g) + ': ' + (kg != null ? fmtNum(kg) + ' kg' : '—');
            });
            kids.push(h('div', { style: MUTED + 'margin:4px 0;' }, 'Zuletzt (' + (gl.exerciseId || '') + '): ' + lines.join(' · ')));
          }
          kids.push(h('div', null, [h('button', { type: 'button', style: BTN, disabled: !!G.busy, onclick: function () { setShare(G.gymId, link.equipmentId, 'own'); } }, 'Auf eigene Lasten zurücksetzen')]));
        } else if (!G.shareAsk[key]) {
          kids.push(h('div', { style: 'margin:6px 0 0;' }, [
            h('div', { style: 'font-weight:600;' }, 'Dasselbe Modell, Lasten teilen?'),
            h('div', { style: MUTED }, 'Nur bei identischem Modell.'),
            h('div', { style: 'margin-top:4px;' }, [
              h('button', { type: 'button', style: BTN, disabled: !!G.busy, onclick: function () { setShare(G.gymId, link.equipmentId, 'shared'); } }, 'Ja'),
              h('button', { type: 'button', style: BTN, disabled: !!G.busy, onclick: function () { G.shareAsk[key] = 'no'; G.msg = 'Nicht geteilt — eigene Lasten.'; render(); } }, 'Nein')
            ])
          ]));
        }
      }
      return h('div', { class: 'gym-link', style: 'border-top:1px solid var(--ln);padding:8px 0;' }, kids);
    }
    /** The E-9 gym sub-pages (list / gym / picker / add); renderEinst delegates here while a view is open. @returns {any[]} */
    function renderGyms() {
      var G = gymsState();
      var kids = [];
      if (G.msg) kids.push(note(G.msg, /fehlgeschlagen|Keine Verbindung|nicht verknüpft|nicht gespeichert/.test(G.msg) ? 'var(--bad)' : 'var(--ok)'));
      if (G.view === 'list') {
        var gyms = (G.list && G.list.gyms) || [];
        var listKids = /** @type {any[]} */ ([
          gyms.length ? null : note('Lade …'),
          h('div', null, gyms.map(function (/** @type {any} */ g) {
            return h('button', { type: 'button', style: BTN, 'data-gym': g.gymId, onclick: function () { openGym(g.gymId); } }, g.name || g.gymId);
          })),
          h('div', { style: 'margin-top:8px;' }, [h('button', { type: 'button', style: BTN, onclick: function () { G.view = ''; render(); } }, 'Zurück')])
        ]);
        kids.push(card('Gyms', (G.listErr ? [note(G.listErr, 'var(--bad)')] : []).concat(listKids)));
        return kids;
      }
      if (G.view === 'gym') {
        var ctxd = G.ctx || {};
        var allLinks = ctxd.links || (G.list && G.list.links) || [];
        var rows = gymLinkRows(allLinks, G.gymId);
        var gymsAll = ctxd.gyms || (G.list && G.list.gyms) || [];
        var gName = (gymsAll.filter(function (/** @type {any} */ g) { return g.gymId === G.gymId; })[0] || {}).name || gymName(G.gymId);
        var gymKids = /** @type {any[]} */ ([
          rows.length ? null : note('Noch keine Geräte verknüpft.'),
          h('div', null, rows.map(gymLinkRow)),
          h('div', { style: 'margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;' }, [
            h('button', { type: 'button', style: BTN, onclick: openPicker }, 'Gerät hinzufügen'),
            h('button', { type: 'button', style: BTN, onclick: function () { G.view = 'list'; render(); } }, 'Zurück')
          ])
        ]);
        kids.push(card('Geräte · ' + gName, (G.ctxErr ? [note(G.ctxErr, 'var(--bad)')] : []).concat(gymKids)));
        return kids;
      }
      if (G.view === 'picker') {
        var P = picker();
        var devs = P.filterDevices(G.cat || [], { q: G.q, manufacturer: G.man });
        var mans = [''].concat(G.mans || []);
        var pickKids = /** @type {any[]} */ ([
          h('div', { class: 'chips', style: 'margin:0 0 8px;' }, mans.map(function (/** @type {string} */ m) {
            return h('button', { type: 'button', style: BTN, 'aria-pressed': (G.man || '') === m ? 'true' : null, onclick: function () { G.man = G.man === m ? '' : m; render(); } }, m === '' ? 'Alle' : m);
          })),
          h('input', { type: 'text', class: 'tc-devq', value: G.q, placeholder: 'Name, Bewegung, Muskel …', 'aria-label': 'Geräte durchsuchen', autocomplete: 'off',
            style: 'min-height:44px;font-size:17px;padding:4px 8px;width:100%;box-sizing:border-box;margin:4px 0;',
            oninput: function (/** @type {any} */ ev) { G.q = String(ev && ev.target ? ev.target.value : ''); render(); } }),
          devs.length ? null : note('Keine Treffer. anderer Suchbegriff oder Hersteller.'),
          h('div', null, devs.map(function (/** @type {any} */ d) {
            // whole catalogue is listed (all manufacturers, chip "Alle"); mark devices already linked at THIS gym
            var linkedHere = ((G.ctx && G.ctx.links) || []).some(function (/** @type {any} */ l) { return l.equipmentId === d.equipmentId && l.gymId === G.gymId && l.present === 'yes'; });
            var sel = !!G.sel[d.equipmentId];
            return h('button', { type: 'button', class: 'tc-dev', 'data-eq': d.equipmentId, 'aria-pressed': sel ? 'true' : null, style: BTN + 'display:block;width:100%;text-align:left;margin:0 0 6px;' + (sel ? 'border-color:var(--ink);font-weight:700;' : ''),
              onclick: function () { toggleDevice(d.equipmentId); } }, [
              h('div', { style: 'font-weight:700;' }, (sel ? '✓ ' : '') + P.deviceLabel(d) + (d.model ? ' — ' + String(d.model) : '') + (linkedHere ? ' · ✓ verknüpft' : '')),
              h('div', { style: MUTED }, [String(d.movement || ''), P.deviceMusclesText(d)].filter(Boolean).join(' · '))
            ]);
          })),
          h('div', { style: 'margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;' }, [
            h('button', { type: 'button', style: BTN_ON, class: 'tc-batch-link', disabled: !selectedDevices().length || !!G.busy ? true : null, onclick: batchLink }, 'Verknüpfen (' + selectedDevices().length + ')'),
            h('button', { type: 'button', style: BTN, onclick: function () { G.view = 'gym'; render(); } }, 'Zurück')
          ])
        ]);
        kids.push(card('Gerät hinzufügen', (G.catErr ? [note(G.catErr, 'var(--bad)')] : []).concat(pickKids)));
        return kids;
      }
      if (G.view === 'add') {
        var ctxd2 = G.ctx || {};
        var gyms2 = ctxd2.gyms || (G.list && G.list.gyms) || [];
        var nSel = selectedDevices().length;
        var addKids = /** @type {any[]} */ ([
          h('div', { style: 'font-weight:600;margin:0 0 6px;' }, 'Auch in anderen Gyms vorhanden? (' + nSel + ' Gerät' + (nSel === 1 ? '' : 'e') + ')'),
          h('div', null, gyms2.filter(function (/** @type {any} */ g) { return g.gymId !== G.gymId; }).map(function (/** @type {any} */ g) {
            return h('label', { style: 'display:flex;align-items:center;gap:10px;min-height:48px;' }, [
              h('input', { type: 'checkbox', 'data-gym': g.gymId, checked: G.addGyms[g.gymId] ? 'checked' : null,
                style: 'width:28px;height:28px;',
                onchange: function (/** @type {any} */ ev) { G.addGyms[g.gymId] = !!(ev && ev.target && ev.target.checked); render(); } }),
              g.name || g.gymId
            ]);
          })),
          h('div', { style: 'margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;' }, [
            h('button', { type: 'button', style: BTN, disabled: !!G.busy, onclick: confirmAdd }, 'Verknüpfen'),
            h('button', { type: 'button', style: BTN, onclick: skipAdd }, 'Nur dieses Gym')
          ])
        ]);
        kids.push(card('Geräte verknüpft: ' + nSel + ' Gerät' + (nSel === 1 ? '' : 'e'), addKids));
        return kids;
      }
      return kids;
    }


    function renderAusblick() {
      var box = h('div', null, []);
      try { outlookRef().renderInto(ctx, box, render); } catch (e) { box.appendChild(h('div', { style: 'color:var(--bad);' }, 'Ausblick nicht verfügbar: ' + String(e))); }
      return [box];
    }

    // ---- shell ----
    /** @param {string} tab */
    function setTab(tab) {
      st.tab = tab; if (!external) ctx.lsSet(LS_TAB, tab); st.msg = '';
      if (tab === 'woche') { loadWeek(); loadHist(); }
      if (tab === 'heute' || tab === 'woche') loadInbox();
      if (tab === 'koerper') loadBody();
      if (tab === 'einst') loadSettings();
      render();
      if (!external) { try { root.scrollIntoView && root.scrollIntoView(); } catch { /* ignore */ } }
    }
    /**
     * Pop-up notification for transient messages (decideLast, save results, LLM card): fires once per new text, not on
     * every re-render. The inline note stays as context; the pop-up is the app-wide notification channel (ctx.notify).
     * @param {string} key @param {string|undefined} text @param {string} kind
     */
    function flash(key, text, kind) {
      if (typeof ctx.notify !== 'function') return;
      var t = String(text || '');
      if (!t || st._seen[key] === t) return;
      st._seen[key] = t;
      ctx.notify(t, kind);
    }
    /** Fires pop-ups for every changed transient message field before the re-render. */
    function flashAll() {
      flash('msg', st.msg, /fehl|nicht|Fehler/i.test(st.msg || '') ? 'err' : 'ok');
      flash('decideLast', st.decideLast, /fehl|nicht|Keine Verbindung/i.test(st.decideLast || '') ? 'err' : '');
      flash('hist.msg', st.hist.msg, /fehl|nicht/i.test(st.hist.msg || '') ? 'err' : 'ok');
      if (st.einst) {
        flash('einst.msg', st.einst.msg, /fehl|nicht|Keine Verbindung/i.test(st.einst.msg || '') ? 'err' : 'ok');
        if (st.einst.llm) flash('llm.msg', st.einst.llm.msg, /fehl|nicht|Keine Verbindung/i.test(st.einst.llm.msg || '') ? 'err' : 'ok');
      }
    }
    function render() {
      var w = /** @type {any} */ (typeof globalThis !== 'undefined' ? globalThis : null);
      var sy = w && typeof w.scrollY === 'number' ? w.scrollY : 0; // keep the scroll position across the full re-render (no jump to top)
      flashAll();
      while (root.firstChild) root.removeChild(root.firstChild);
      var body = st.tab === 'woche' ? renderWoche() : st.tab === 'ausblick' ? renderAusblick() : st.tab === 'koerper' ? renderKoerper() : st.tab === 'einst' ? renderEinst() : external ? [] : renderHeute();
      if (external) { body.forEach(function (n) { root.appendChild(n); }); refocusDevSearch(); if (w && w.scrollTo) { try { w.scrollTo(0, sy); } catch { /* fake DOM */ } } return; }
      var bar = h('nav', { 'aria-label': 'Bereiche', style: 'position:fixed;left:0;right:0;bottom:0;display:flex;background:var(--card);border-top:1px solid var(--ln);z-index:50;' },
        TABS.map(function (t) {
          var on = t[0] === st.tab;
          return h('button', { type: 'button', 'aria-current': on ? 'page' : null, style: 'flex:1;min-height:56px;font-size:15px;border:0;background:' + (on ? 'var(--ink)' : 'var(--card)') + ';color:' + (on ? 'var(--bg)' : 'var(--ink)') + ';font-weight:' + (on ? '700' : '400') + ';',
            onclick: function () { setTab(t[0]); } }, t[1]);
        }));
      root.appendChild(h('div', { style: 'padding-bottom:72px;' }, body));
      root.appendChild(bar);
      refocusDevSearch();
      if (w && w.scrollTo) { try { w.scrollTo(0, sy); } catch { /* fake DOM in tests */ } } // AFTER refocus: a focus() call would scroll again
    }
    /** E-9: the device-picker search keeps its focus across the re-render its own oninput triggers. */
    function refocusDevSearch() {
      if (st.einst && st.einst.gyms && st.einst.gyms.view === 'picker' && typeof root.querySelector === 'function') {
        var q = /** @type {any} */ (root.querySelector('input.tc-devq'));
        if (q && typeof q.focus === 'function') q.focus();
      }
    }
    TcScreens.showTab = setTab; // shell hook: TcFlow shows the tab it owns
    TcScreens.bodyDue = bodyDue; // shell hook: text for the Heute nudge ('' = nothing due)
    // initial paint from cache, then refresh what the visible tab needs
    render();
    if (!st.week) loadWeek(); else if (st.tab === 'woche') loadWeek();
    if (st.tab === 'woche') loadHist();
    if (st.tab === 'heute' || st.tab === 'woche') loadInbox();
    // refresh Woche once the queue drained (numbers right after logging), at most every 5 s while the tab is visible
    var lastPend = ctx.queue && ctx.queue.pending ? ctx.queue.pending() : 0;
    if (typeof setInterval === 'function') setInterval(function () {
      var now = ctx.queue && ctx.queue.pending ? ctx.queue.pending() : 0;
      if (lastPend > 0 && now === 0) { if (st.trend.state === 'done') st.trend.state = ''; /* saved sets are on the server now: re-read the trend on the next view */ loadWeek(); if (st.tab === 'koerper') loadBody(); if (st.hist.data) loadHist(); } else if (now === 0 && st.hist.stale) loadHist(); else if (now !== lastPend && (st.tab === 'woche' || st.tab === 'heute')) render();
      lastPend = now;
    }, 5000);
  }

  return { init: init,
    /** @type {((tab:string)=>void)|undefined} */ showTab: undefined,
    /** @type {(()=>string)|undefined} */ bodyDue: undefined,
    checkBody: checkBody, // the one body check: TcShot gets it as ctx.validateBody (drift-tested against ScreensCore.validateBodyWeek)
    __test: { histRows: histRows, sortRows: sortRows, RETRO_TYPES: RETRO_TYPES, buildRetroOps: buildRetroOps, retroTypeOf: retroTypeOf, retroDateBounds: retroDateBounds, prefillRetro: prefillRetro, pickedRetroRow: pickedRetroRow, nextRetroSet: nextRetroSet, moveRetroExercise: moveRetroExercise, ddOptions: ddOptions, RIR_CHIPS: RIR_CHIPS, retroPrepare: retroPrepare, untouchedPlanned: untouchedPlanned, applyRetroDate: applyRetroDate, clearUntouchedPlanned: clearUntouchedPlanned, parseDateInput: parseDateInput, histSetText: histSetText, filterHist: filterHist, histOptions: histOptions, validateHistEdit: validateHistEdit, histEditPayload: histEditPayload, inboxModel: inboxModel, inboxActions: inboxActions, decisionButtons: decisionButtons, decideMessage: decideMessage, weekOfIso: weekOfIso, weekFromBootstrap: weekFromBootstrap, checkBody: checkBody, groupStatus: groupStatus, meanOf: meanOf, readinessEffect: readinessEffect, num: num, GROUP_NAMES: GROUP_NAMES, STATUS_TEXT: STATUS_TEXT,
      presentDe: presentDe, gymLinkRows: gymLinkRows, linkCountFor: linkCountFor, weekPlanModel: weekPlanModel } };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = TcScreens;
