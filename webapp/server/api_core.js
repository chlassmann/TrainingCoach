// @ts-check
'use strict';
/**
 * MIG-30 server core (05 sections 0, FN-02): response envelope, op validation, PURE batch planning.
 * No Sheet, no clock, no Apps Script globals; Api.gs does the I/O. Single global `ApiCore` (Apps Script shares one global scope).
 * Rules are injected (ctx.rules = {parseWeight, applyReadiness, weekOf}) because Apps Script has no require(): Api.gs passes the `Rules` namespace.
 * body_week: a payload with `days`/`measure` is a per-day MERGE into flat per-day rows (screens_core.planBodyWeek), guarded by the flat-column header check below; the legacy `weights[]` payload (stale queued ops) is a full weight replace.
 * Shipping note: build.mjs copies only server/*.gs, so this file must be copied to dist/ApiCore.gs by the build.
 */
var ApiCore = (function () {
  /** German texts per error code (05 section 0, D33). */
  /** @type {Record<string,string>} */
  var ERR_MSG = {
    FORBIDDEN: 'Kein Zugriff.',
    VALIDATION: 'Eingabe ungültig.',
    LOCK_BUSY: 'Gerade beschäftigt, ich versuche es nochmal.',
    TIMEOUT: 'Zeitüberschreitung, ich versuche es nochmal.',
    CLIENT_STALE: 'Die App ist veraltet, bitte neu laden.',
    STALE_REV: 'Wurde inzwischen geändert, bitte neu laden.',
    NOT_FOUND: 'Nicht gefunden.',
    NOT_IMPLEMENTED: 'Diese Aktion wird noch nicht unterstützt.',
    INTERNAL: 'Interner Fehler, bitte später nochmal versuchen.',
  };
  var MAX_OPS = 20;
  /** Columns (per tab written by Api.gs) whose tabs.json type is NOT string-like (id/enum/text); everything else is written as plain text ('@') so locale parsing cannot alter raw values. Drift-checked against tabs.json in server_core_test.js. */
  var TYPED_COLUMNS = {
    Sessions: ['Date', 'Week_Start', 'Block_Week', 'Started_At', 'Ended_At', 'Time_Budget_Min', 'Session_Min', 'Session_RPE', 'Summary_Json', 'Plan_Snapshot_Json', 'Rev'],
    Sets: ['Date', 'Week_Start', 'Set_No', 'Sets_Count', 'Exercise_Order', 'Weight_Kg', 'RIR', 'Round', 'New_Device', 'Deviation', 'Hard_Set', 'Block_Week', 'Written_At'],
    Readiness: ['Date', 'Flag', 'Adjustment_Json'],
    BodyMetrics: ['Date', 'Weight', 'BodyFat', 'Waist', 'Arm', 'Thigh', 'Kcal', 'Protein', 'Fat', 'Carbs', 'Muscle_Mass', 'Steps', 'Chest', 'Sleep', 'SleepQuality'],
    OpsDedup: ['Result_Json', 'Processed_At'],
    LlmUsage: ['Ts', 'Fallback_Used', 'Prompt_Version', 'Tokens_In', 'Tokens_Out', 'Cost_EUR', 'Latency_ms', 'Cached_Tokens', 'Schema_Valid', 'Repair_Used'],
    AppLog: ['Ts', 'Context_Json', 'Schema_V'],
  };
  /** 1-based column numbers to format as plain text for tab `tab`. @param {string} tab @param {string[]} header */
  function textColumns(tab, header) {
    var typed = /** @type {Record<string,string[]>} */ (TYPED_COLUMNS)[tab] || [];
    var out = [];
    for (var i = 0; i < header.length; i++) if (header[i] && typed.indexOf(header[i]) < 0) out.push(i + 1);
    return out;
  }
  var DEEP_TABS = ['heute', 'koerper', 'woche', 'ausblick', 'einst', 'trigger', 'llm', 'gyms', 'regeln', 'param', 'prinz', 'konfig', 'daten'], DEEP_VIEWS = ['liste', 'tabelle', 'trend'], DEEP_PERIODS = ['4w', 'all'];
  /** P11 deep link (?tab=woche&view=tabelle&period=4w): only values from fixed lists survive, so the JSON is safe inside the page template. @param {any} p @returns {{tab:string, view:string, period:string}} */
  function deepLink(p) {
    /** @param {any} v @param {string[]} list */
    var pick = function (v, list) { return typeof v === 'string' && list.indexOf(v) >= 0 ? v : ''; };
    return { tab: pick(p && p.tab, DEEP_TABS), view: pick(p && p.view, DEEP_VIEWS), period: pick(p && p.period, DEEP_PERIODS) };
  }
  // P7-0 decisions: exercise_reorder (order travels as exerciseOrder on set ops), new_device_baseline (set_edit) and exercise_free_text (folded into exercise_add) get no op type.
  var OP_TYPES = ['set_log', 'set_edit', 'set_skip', 'set_add', 'exercise_skip', 'exercise_add', 'session_start',
    'session_finish', 'session_reopen', 'readiness', 'body_week', 'health_flag_discard', 'note', 'pref_save', 'proposal_decide', 'outlook_save'];
  var IMPLEMENTED = ['set_log', 'set_edit', 'set_skip', 'set_add', 'exercise_skip', 'exercise_add', 'session_start', 'session_finish', 'session_reopen', 'readiness', 'body_week', 'health_flag_discard', 'outlook_save', 'proposal_decide', 'pref_save', 'note'];
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'FBPush', 'FBPull', 'Lower', 'Gaps', 'Other'];
  var ROLES = ['top', 'backoff', 'work', 'warmup'];
  /** Set schemes of an exercise added during a session: Standard, Hypertrophie, Top-Set + Back-Off, Maximalmessung. */
  var ADD_SCHEMES = ['std', 'hyp', 'top', 'max'];
  var CAP_ID = 64, CAP_TEXT = 200, CAP_NOTES = 500;

  /**
   * @param {boolean} ok @param {any} data @param {{code:string, msg?:string}|null} err @param {boolean} retryable
   * @param {{schemaV:number, rulesHash:string, nowIso:string}} ctx
   */
  function envelope(ok, data, err, retryable, ctx) {
    return {
      ok: !!ok,
      data: data === undefined ? null : data,
      err: err ? { code: err.code, msg: err.msg || ERR_MSG[err.code] || ERR_MSG.INTERNAL } : null,
      retryable: !!retryable,
      schemaV: ctx.schemaV,
      rulesHash: ctx.rulesHash,
      serverTs: ctx.nowIso,
    };
  }

  /** Formula-injection guard (central toCell): cell text starting with = + - @ (or tab/CR) gets a leading apostrophe; capped. @param {any} v @param {number} [max] */
  function safeText(v, max) {
    var s = v == null ? '' : String(v).trim();
    if (s.length > (max || CAP_TEXT)) s = s.slice(0, max || CAP_TEXT);
    return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
  }

  var ERRLOG_MAX_ROWS = 20; // per flush (one execution): a runaway loop cannot fill the sheet
  /**
   * AppLog rows for the error-only sheet log (24.12.2026, partial reversal of D203: info/warn stay in Cloud Logging, ERROR also lands in the sheet).
   * Identical fn+message pairs collapse into one row ("(xN)"); at most `max` rows; entries beyond the cap (and `dropped`, counted by the buffer) become one summary row.
   * Every cell goes through safeText (formula guard); Context_Json is a capped JSON string.
   * @param {Array<{logId?:string, ts?:string, level?:string, origin?:string, fn?:string, message?:string, context?:any, appVersion?:any, schemaV?:any}>} entries
   * @param {string[]} header AppLog header row @param {number=} dropped entries the buffer already discarded @param {number=} max
   * @returns {any[][]} rows in header order
   */
  function errorLogRows(entries, header, dropped, max) {
    var cap = max || ERRLOG_MAX_ROWS;
    /** @type {Record<string, any>} */ var seen = {};
    /** @type {any[]} */ var uniq = [];
    (entries || []).forEach(function (e) {
      var k = String(e.fn || '') + '|' + String(e.message || '');
      if (seen[k]) { seen[k].n++; return; }
      seen[k] = { e: e, n: 1 }; uniq.push(seen[k]);
    });
    var over = Math.max(0, uniq.length - cap) + (dropped || 0);
    var keep = uniq.slice(0, cap);
    /** @type {Array<Record<string, any>>} */ var objs = keep.map(function (u) {
      var e = u.e;
      /** @type {string} */ var ctx;
      try { ctx = e.context === undefined ? '' : JSON.stringify(e.context); } catch { ctx = ''; }
      return { Log_ID: e.logId, Ts: e.ts, Level: 'error', Origin: e.origin || 'server', Fn: e.fn, Message: String(e.message || '') + (u.n > 1 ? ' (x' + u.n + ')' : ''), Context_Json: ctx === '{}' ? '' : ctx, App_Version: e.appVersion, Schema_V: e.schemaV };
    });
    if (over > 0 && keep.length) {
      var last = keep[keep.length - 1].e;
      objs.push({ Log_ID: String(last.logId || '') + '_more', Ts: last.ts, Level: 'error', Origin: 'server', Fn: 'applog_cap', Message: over + ' weitere Fehlereinträge dieses Laufs nicht gespeichert (Cap ' + cap + '); Cloud Logging hat alle', Context_Json: '', App_Version: last.appVersion, Schema_V: last.schemaV });
    }
    return objs.map(function (o) {
      return header.map(function (h) { var v = o[h]; return safeText(v === undefined || v === null ? '' : v, h === 'Context_Json' ? 5000 : 2000); });
    });
  }

  /** @returns {any} */
  function learningCore() { var g = /** @type {any} */ (globalThis); return g.LearningCore || require('./learning_core.js'); }
  /** @returns {any} */
  function opsCore() { var g = /** @type {any} */ (globalThis); return g.ApiOpsCore || require('./api_ops_core.js'); }
  /** @returns {any} */
  function healthSyncCore() { var g = /** @type {any} */ (globalThis); return g.HealthSyncCore || require('./health_sync_core.js'); }

    var bad = function (/** @type {string} */ code, /** @type {string} */ msg) { return /** @type {{ok:false, err:{code:string,msg:string}}} */ ({ ok: false, err: { code: code, msg: msg } }); };
  /** @param {any} v */
  var isIsoDate = function (v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')); };
  /** @param {any} v @param {number} lo @param {number} hi */
  var intIn = function (v, lo, hi) { var n = typeof v === 'number' ? v : (typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
  /** @param {any} v */
  var idOk = function (v) { return typeof v === 'string' && /^[A-Za-z0-9_:.][A-Za-z0-9_:.-]{0,63}$/.test(v); }; // no leading - (formula char in CSV/Excel exports, P21)
  /** Equipment_IDs come from the imported EquipmentCatalog and never change (D137); gym80 slugs reach 89 chars, so they get a higher cap than idOk (which serves prefixed Job_ID/Op_ID). Same char rule (P21). @param {any} v */
  var eqIdOk = function (v) { return typeof v === 'string' && /^[A-Za-z0-9_:.][A-Za-z0-9_:.-]{0,127}$/.test(v); };

  /**
   * @typedef {{params:Record<string,number>, rules:{parseWeight:Function, applyReadiness?:Function, weekOf?:Function}, assistedIds?:Record<string,boolean>}} Schema
   * Validates one op and returns the normalised payload (sanitised strings, parsed weight). Never throws.
   * @param {any} op @param {Schema} schema
   * @returns {{ok:true, type:string, p:Record<string,any>}|{ok:false, err:{code:string,msg:string}}}
   */
  function validateOp(op, schema) {
    if (!op || typeof op !== 'object') return bad('VALIDATION', 'Ungültige Operation.');
    if (!idOk(op.opId)) return bad('VALIDATION', 'opId fehlt oder ist ungültig.');
    if (OP_TYPES.indexOf(op.type) < 0) return bad('VALIDATION', 'Unbekannter Operationstyp.');
    if (IMPLEMENTED.indexOf(op.type) < 0) return bad('NOT_IMPLEMENTED', ERR_MSG.NOT_IMPLEMENTED);
    var pl = op.payload;
    if (!pl || typeof pl !== 'object') return bad('VALIDATION', 'Payload fehlt.');
    var t = op.type;
    if (t === 'body_week') return { ok: true, type: t, p: pl }; // validated in ScreensCore.planBodyWeek (needs the previous week)
    if (t === 'health_flag_discard') {
      if (!idOk(pl.flagId)) return bad('VALIDATION', 'flagId fehlt oder ist ungültig.');
      return { ok: true, type: t, p: { flagId: pl.flagId } };
    }
    if (t === 'proposal_decide') { // P7-4: queue wrapper over api_decideProposal (FN-13); the decide logic itself is injected via ctx.decideProposal
      if (!idOk(pl.proposalId)) return bad('VALIDATION', 'Vorschlags-ID ungültig.');
      if (['accept', 'decline', 'defer'].indexOf(pl.decision) < 0) return bad('VALIDATION', 'Entscheidung ungültig.');
      var decBaseRev = intIn(pl.baseRev, 0, 1000000);
      if (decBaseRev === null) return bad('VALIDATION', 'baseRev fehlt oder ist ungültig.');
      return { ok: true, type: t, p: { proposalId: pl.proposalId, decision: pl.decision, baseRev: decBaseRev } };
    }
    if (t === 'note') { // P7-6: one free-text line the user wants kept (ChatLog TAB-31, Role user); no schema change
      var noteText = safeText(pl.text, 1000);
      if (!noteText) return bad('VALIDATION', 'Notiz fehlt.');
      if (pl.sessionId != null && pl.sessionId !== '' && !idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId ungültig.');
      return { ok: true, type: t, p: { text: noteText, sessionId: pl.sessionId ? pl.sessionId : '' } };
    }
    if (t === 'pref_save') { // P7-5: insert (no Rule_ID) or update (Rule_ID + baseRev) one Preferences row; deactivation is Active=false, never a delete
      var prefId = pl.Rule_ID == null || pl.Rule_ID === '' ? '' : pl.Rule_ID;
      if (prefId !== '' && !idOk(prefId)) return bad('VALIDATION', 'Rule_ID ungültig.');
      /** @type {Record<string,string[]>} */
      var prefEnums = { Priority: ['hard', 'soft'], Scope_Type: ['global', 'exercise', 'superset', 'muscle', 'week_count', 'session_type'],
        Rule_Type: ['exclude', 'require', 'pairing', 'order', 'cap', 'ui', 'note', 'rest_min_hours'] };
      for (var pk in prefEnums) if (prefEnums[pk].indexOf(String(pl[pk])) < 0) return bad('VALIDATION', 'Feld ' + pk + ' ist ungültig.');
      var prefText = safeText(pl.Text_DE, 300);
      if (!prefText) return bad('VALIDATION', 'Text fehlt.');
      var prefScope = safeText(pl.Scope_Value == null ? '' : pl.Scope_Value, 100);
      if (prefScope.charAt(0) === "'") return bad('VALIDATION', 'Bereich enthält ein unzulässiges Zeichen am Anfang.');
      var prefJson = '';
      if (pl.Rule_Json != null && pl.Rule_Json !== '') {
        if (typeof pl.Rule_Json === 'string') { try { JSON.parse(pl.Rule_Json); } catch { return bad('VALIDATION', 'Rule_Json ist kein gültiges JSON.'); } prefJson = pl.Rule_Json; }
        else prefJson = JSON.stringify(pl.Rule_Json);
        if (prefJson.length > 2000) return bad('VALIDATION', 'Rule_Json ist zu lang.');
      }
      if (pl.Active != null && typeof pl.Active !== 'boolean') return bad('VALIDATION', 'Active muss ein boolescher Wert sein.');
      /** @type {number|null} */ var prefBaseRev = 0;
      if (prefId !== '') {
        prefBaseRev = intIn(pl.baseRev, 0, 1000000);
        if (prefBaseRev === null) return bad('VALIDATION', 'baseRev fehlt oder ist ungültig.');
        if (pl.Supersedes) return bad('VALIDATION', 'Supersedes gilt nur beim Anlegen.');
      } else if (pl.baseRev != null) return bad('VALIDATION', 'baseRev gilt nur beim Ändern.');
      var prefSup = pl.Supersedes ? String(pl.Supersedes) : '';
      if (prefSup !== '' && !idOk(prefSup)) return bad('VALIDATION', 'Supersedes ungültig.');
      return { ok: true, type: t, p: { ruleId: prefId, baseRev: /** @type {number} */ (prefBaseRev), Priority: pl.Priority, Scope_Type: pl.Scope_Type, Scope_Value: prefScope, Rule_Type: pl.Rule_Type,
        Rule_Json: prefJson, Text_DE: prefText, Active: pl.Active !== false, activeGiven: pl.Active != null, Supersedes: prefSup } };
    }
    if (t === 'session_start') {
      if (!idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId fehlt.');
      if (!isIsoDate(pl.date)) return bad('VALIDATION', 'Datum muss JJJJ-MM-TT sein.');
      if (SESSION_TYPES.indexOf(pl.sessionType) < 0) return bad('VALIDATION', 'Einheitstyp ungültig.');
      if (!idOk(pl.gymId)) return bad('VALIDATION', 'Gym fehlt.');
      var budget = intIn(pl.timeBudgetMin, 10, 240);
      if (budget === null) return bad('VALIDATION', 'Zeitbudget muss zwischen 10 und 240 Minuten liegen.');
      if (pl.planSnapshotId != null && pl.planSnapshotId !== '' && !idOk(pl.planSnapshotId)) return bad('VALIDATION', 'planSnapshotId ungültig.');
      var planSnapshot = null;
      if (pl.planSnapshot != null) {
        var snap = pl.planSnapshot;
        if (!snap || typeof snap !== 'object' || Array.isArray(snap) || snap.date !== pl.date || !Array.isArray(snap.exercises) || snap.exercises.length > 200 || snap.exercises.some(function (/** @type {any} */ e) { return !e || !idOk(e.exerciseId) || typeof e.sets !== 'number' || !Number.isInteger(e.sets) || e.sets < 1 || e.sets > 50 || (e.targetRir != null && (typeof e.targetRir !== 'number' || !isFinite(e.targetRir))); })) return bad('VALIDATION', 'Plan-Snapshot ungültig.');
        planSnapshot = { date: snap.date, exercises: snap.exercises.map(function (/** @type {any} */ e) { return { exerciseId: e.exerciseId, sets: e.sets, targetRir: e.targetRir }; }) };
        if (JSON.stringify(planSnapshot).length > 45000) return bad('VALIDATION', 'Plan-Snapshot zu groß.');
      }
      if (pl.planOverride != null && typeof pl.planOverride !== 'boolean') return bad('VALIDATION', 'planOverride muss ein boolescher Wert sein.');
      var planOverrideReason = pl.planOverride === true ? safeText(pl.planOverrideReason, CAP_NOTES) || 'Unaufgelöste Planüberarbeitung trotz Warnung gestartet' : '';
      var planRevisionCode = pl.planOverride === true ? safeText(pl.planRevisionCode, 80) || 'unresolved' : '';
      /** @type {any} */ var planContent = null;
      var planContentInvalid = false;
      if (pl.planContent != null) {
        try {
          if (typeof pl.planContent !== 'object' || Array.isArray(pl.planContent)) throw new Error('planContent shape');
          var contentJson = JSON.stringify(pl.planContent);
          if (!contentJson || contentJson.length > 45000) throw new Error('planContent size');
          planContent = JSON.parse(contentJson);
        } catch { planContentInvalid = true; }
      }
      return { ok: true, type: t, p: { sessionId: pl.sessionId, date: pl.date, sessionType: pl.sessionType, gymId: pl.gymId, timeBudgetMin: budget,
        blockWeek: pl.blockWeek == null || pl.blockWeek === '' ? '' : intIn(pl.blockWeek, 1, 99), planItemId: pl.planItemId ? safeText(pl.planItemId, CAP_ID) : '',
        planSnapshotId: pl.planSnapshotId || '', planSnapshot: planSnapshot, planContent: planContent, planContentInvalid: planContentInvalid,
        planOverride: pl.planOverride === true, planOverrideReason: planOverrideReason, planRevisionCode: planRevisionCode } };
    }
    if (t === 'session_reopen') { // D96: a finished session goes back to open so the runner can correct/add sets and finish again
      if (!idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId fehlt.');
      return { ok: true, type: t, p: { sessionId: pl.sessionId } };
    }
    if (t === 'session_finish') {
      if (!idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId fehlt.');
      var status = pl.status == null ? 'finished' : pl.status;
      if (status !== 'finished' && status !== 'aborted') return bad('VALIDATION', 'Status ungültig.');
      var min = pl.sessionMin == null || pl.sessionMin === '' ? '' : intIn(pl.sessionMin, 0, 600);
      if (min === null) return bad('VALIDATION', 'Dauer muss zwischen 0 und 600 Minuten liegen.');
      /** @type {number|string} */ var srpe = pl.sessionRpe == null || pl.sessionRpe === '' ? '' : Number(pl.sessionRpe);
      if (typeof srpe === 'number' && (!(srpe >= 0 && srpe <= 10) || !Number.isInteger(srpe))) return bad('VALIDATION', 'RPE muss eine ganze Zahl zwischen 0 und 10 sein.');
      /** @type {any} */ var learningContext = null;
      if (pl.context != null) {
        if (typeof pl.context !== 'object' || Array.isArray(pl.context) || typeof pl.context.provided !== 'boolean') return bad('VALIDATION', 'Trainingskontext ungültig.');
        learningContext = { provided: pl.context.provided, interrupted: null, illness: null, unusualStress: null, travel: null };
        if (pl.context.provided) {
          var flags = ['interrupted', 'illness', 'unusualStress', 'travel'];
          for (var fi = 0; fi < flags.length; fi++) {
            if (typeof pl.context[flags[fi]] !== 'boolean') return bad('VALIDATION', 'Trainingskontext muss alle Besonderheiten explizit beantworten.');
            learningContext[flags[fi]] = pl.context[flags[fi]];
          }
        }
      }
      return { ok: true, type: t, p: { sessionId: pl.sessionId, status: status, sessionMin: min, sessionRpe: srpe, retro: pl.retro === true, context: learningContext } };
    }
    if (t === 'readiness') {
      if (['A', 'B', 'C'].indexOf(pl.sleep) < 0) return bad('VALIDATION', 'Schlaf muss A, B oder C sein.');
      var en = intIn(pl.energy, 1, 3);
      if (en === null) return bad('VALIDATION', 'Energie muss 1, 2 oder 3 sein.');
      if (!isIsoDate(pl.date)) return bad('VALIDATION', 'Datum muss JJJJ-MM-TT sein.');
      if (pl.sessionId != null && pl.sessionId !== '' && !idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId ungültig.');
      return { ok: true, type: t, p: { sleep: pl.sleep, energy: en === null ? '' : en, flag: pl.flag === true, date: pl.date, sessionId: pl.sessionId || '',
        supersedesId: pl.supersedesId ? safeText(pl.supersedesId, CAP_ID) : '' } };
    }
    if (t === 'outlook_save') {
      // E-10 (D139/D152): offline queue op for the outlook editor (like body_week). Shape + formula guard here; the full
      // day validation (history read-only, weekday caps, known gyms) runs in planBatch via OutlookCore with the live ctx.
      if (!Array.isArray(pl.days) || pl.days.length < 1 || pl.days.length > 31) return bad('VALIDATION', 'days fehlt oder ist ungültig (1..31 Tage).'); // same cap as OutlookCore maxDays (Api.gs passes 31)
      /** @type {any[]} */ var days = [];
      for (var i = 0; i < pl.days.length; i++) {
        var d = pl.days[i];
        if (!d || typeof d !== 'object' || typeof d.Date !== 'string') return bad('VALIDATION', 'Tag ' + (i + 1) + ' ungültig.');
        days.push({ Date: d.Date, Training: d.Training, Gym_ID: d.Gym_ID == null ? '' : String(d.Gym_ID),
          Time_Budget_Min: d.Time_Budget_Min, Session_Type_Override: d.Session_Type_Override == null ? '' : String(d.Session_Type_Override),
          Note: safeText(d.Note, 500), Source: d.Source === 'proposal' ? 'proposal' : 'user' });
      }
      return { ok: true, type: t, p: { days: days } };
    }
    if (t === 'exercise_add') { // declares an unplanned slot (one ChangeLog row, no Sets rows); the sets follow as set_add under the same slotId
      if (!idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId fehlt.');
      if (!idOk(pl.slotId)) return bad('VALIDATION', 'slotId fehlt.');
      var addExId = pl.exerciseId == null ? '' : pl.exerciseId;
      if (addExId !== '' && !/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(addExId)) return bad('VALIDATION', 'exerciseId ungültig.');
      var addTyped = safeText(pl.exerciseTyped, CAP_TEXT);
      if (addExId === '' && addTyped === '') return bad('VALIDATION', 'Übung fehlt.');
      var addSets = intIn(pl.sets, 1, 10);
      if (addSets === null) return bad('VALIDATION', 'Satzanzahl muss zwischen 1 und 10 liegen.');
      var addScheme = pl.scheme == null || pl.scheme === '' ? 'std' : String(pl.scheme); // 31.12.2026: set scheme chosen in the add dialog
      if (ADD_SCHEMES.indexOf(addScheme) < 0) return bad('VALIDATION', 'Übungsart ungültig.');
      return { ok: true, type: t, p: { sessionId: pl.sessionId, slotId: pl.slotId, exerciseId: addExId, exerciseTyped: addTyped, sets: addSets, scheme: addScheme } };
    }
    // set_log | set_edit | set_skip | set_add | exercise_skip (= set_skip for several sets of one slot)
    /** @type {number[]|null} */ var skipNos = null;
    if (t === 'exercise_skip') {
      var rawNos = pl.setNos;
      if (!Array.isArray(rawNos) || rawNos.length < 1 || rawNos.length > 20) return bad('VALIDATION', 'setNos fehlt oder ist ungültig (1..20 Sätze).');
      skipNos = [];
      for (var ni = 0; ni < rawNos.length; ni++) {
        var sn = intIn(rawNos[ni], 1, 50);
        if (sn === null || skipNos.indexOf(sn) >= 0) return bad('VALIDATION', 'Satznummern müssen verschiedene ganze Zahlen zwischen 1 und 50 sein.');
        skipNos.push(sn);
      }
      skipNos.sort(function (a, b) { return a - b; });
      pl = Object.assign({}, pl, { setNo: skipNos[0] }); // the shared checks below run on the first set; setNos is attached to p at the end
    }
    var isSkip = t === 'set_skip' || t === 'exercise_skip';
    if (!idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId fehlt.');
    if (!idOk(pl.slotId)) return bad('VALIDATION', 'slotId fehlt.');
    if (!isIsoDate(pl.date)) return bad('VALIDATION', 'Datum muss JJJJ-MM-TT sein.');
    var setNo = intIn(pl.setNo, 1, 50);
    if (setNo === null) return bad('VALIDATION', 'Satznummer muss zwischen 1 und 50 liegen.');
    var exId = pl.exerciseId == null ? '' : pl.exerciseId;
    if (exId !== '' && !/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(exId)) return bad('VALIDATION', 'exerciseId ungültig.'); // P21: kein führendes Formelzeichen; Umlaute erlaubt (EX_...körper)
    var typed = safeText(pl.exerciseTyped, CAP_TEXT);
    if (exId === '' && typed === '') return bad('VALIDATION', 'Übung fehlt.');
    var role = pl.role == null ? 'work' : pl.role;
    if (ROLES.indexOf(role) < 0) return bad('VALIDATION', 'Rolle ungültig.');
    var eqId = pl.equipmentId == null ? '' : String(pl.equipmentId).trim(); // E-9 (D137): Sets.Equipment_ID, nullable, never inferred server-side
    if (eqId !== '' && !eqIdOk(eqId)) return bad('VALIDATION', 'equipmentId ungültig.');
    /** @type {Record<string, any>} */ var p = { sessionId: pl.sessionId, slotId: pl.slotId, date: pl.date, setNo: setNo, exerciseId: exId, exerciseTyped: typed || exId, role: role, equipmentId: eqId,
      exerciseOrder: pl.exerciseOrder == null || pl.exerciseOrder === '' ? '' : intIn(pl.exerciseOrder, 0, 99),
      supersetGroup: safeText(pl.supersetGroup, CAP_ID), round: pl.round == null || pl.round === '' ? '' : intIn(pl.round, 1, 50),
      newDevice: pl.newDevice === true, deviation: pl.deviation === true, notes: safeText(pl.notes, CAP_NOTES),
      substitutionOf: pl.substitutionOf ? safeText(pl.substitutionOf, CAP_ID) : '', blockWeek: pl.blockWeek == null || pl.blockWeek === '' ? '' : Number(pl.blockWeek),
      supersedesId: '', status: isSkip ? 'skipped' : (t === 'set_add' ? 'unplanned' : 'done'),
      weightRaw: '', weightKg: '', weightParse: 'empty', weightFlag: '', reps: '', rir: '', rpe: '',
      feedbackSource: pl.feedbackSource == null || pl.feedbackSource === '' ? (pl.deviation === true ? 'automatic_loadcheck' : 'unknown') : pl.feedbackSource,
      substitutionReason: pl.substitutionReason == null || pl.substitutionReason === '' ? (pl.substitutionOf ? 'unknown' : '') : pl.substitutionReason };
    if (['user_manual', 'automatic_loadcheck', 'import_legacy', 'unknown'].indexOf(p.feedbackSource) < 0) return bad('VALIDATION', 'Feedback_Source ungültig.');
    if (['availability', 'preference', 'other', 'unknown', ''].indexOf(p.substitutionReason) < 0) return bad('VALIDATION', 'Substitution_Reason ungültig.');
    if (p.exerciseOrder === null || p.round === null) return bad('VALIDATION', 'Reihenfolge/Runde ungültig.');
    if (t === 'set_edit') {
      if (!idOk(pl.supersedesId)) return bad('VALIDATION', 'supersedesId fehlt.');
      p.supersedesId = pl.supersedesId;
    }
    if (t === 'set_skip' && pl.supersedesId != null && pl.supersedesId !== '') { // delete of a logged set: a skipped row that supersedes it
      if (!idOk(pl.supersedesId)) return bad('VALIDATION', 'supersedesId ungültig.');
      p.supersedesId = pl.supersedesId;
    }
    if (!isSkip) {
      var reps = intIn(pl.reps, 0, 50);
      if (reps === null) return bad('VALIDATION', 'Wiederholungen müssen zwischen 0 und 50 liegen.');
      p.reps = reps;
      if (pl.rir != null && pl.rir !== '') {
        var rir = Number(pl.rir);
        if (!(rir >= 0 && rir <= 5)) return bad('VALIDATION', 'RIR muss zwischen 0 und 5 liegen.');
        p.rir = rir;
      }
      if (pl.rpe != null && pl.rpe !== '') {
        var rpe = Number(pl.rpe);
        if (!(rpe >= 0 && rpe <= 10)) return bad('VALIDATION', 'RPE muss zwischen 0 und 10 liegen.');
        p.rpe = rpe;
      }
      var w = schema.rules.parseWeight({ raw: pl.weightRaw == null ? '' : String(pl.weightRaw), assistedOk: !!(schema.assistedIds && schema.assistedIds[exId]) }, schema.params);
      p.weightParse = w.parse;
      p.weightKg = w.num == null ? '' : w.num;
      p.weightFlag = w.flag || '';
      p.weightRaw = (w.parse === 'ok' || w.parse === 'negative') ? String(w.raw).trim().slice(0, 40) : safeText(w.raw, 40); // raw kept; weight is never rejected (D15)
    }
    if (skipNos) p.setNos = skipNos;
    return { ok: true, type: t, p: p };
  }

  /** @param {Record<string,any>} obj @param {string[]} cols */
  var toRow = function (obj, cols) {
    const dk = droppedKeys;
    if (seenCols && seenCols.indexOf(cols) < 0) seenCols.push(cols);
    if (dk) Object.keys(obj).forEach(function (k) { if (cols.indexOf(k) < 0) dk.push({ key: k, cols: cols }); });
    return cols.map(function (c) { return obj[c] === undefined || obj[c] === null ? '' : obj[c]; });
  };
  /** Test hook (pitfall 'Neue Sheet-Spalten erreichen das Live-Sheet nicht'): while an array is set, toRow records every object key the header lacks (it is dropped silently otherwise). @type {Array<{key:string,cols:string[]}>|null} */
  var droppedKeys = null;
  /** @type {string[][]|null} */ var seenCols = null;
  /** @param {Array<{key:string,cols:string[]}>|null} arr @param {string[][]} [seen] */
  var trackDroppedKeys = function (arr, seen) { droppedKeys = arr; seenCols = seen || null; }; // seen (optional): every distinct header array toRow was called with, so a test can prove the scan covered real headers

  /** Natural key of set_log/set_add (05 section 0). @param {Record<string,any>} p */
  var naturalKey = function (p) { return p.sessionId + '|' + p.slotId + '|' + p.setNo; };
  /** Natural key of set_skip: separate namespace so a skipped set and a later logged set of the same slot do not collide. @param {Record<string,any>} p */
  var skipKey = function (p) { return 'skip:' + naturalKey(p); };

  /**
   * Replay protection only covers the tail windows Api.gs reads (OpsDedup, Sets, Sessions, Readiness); replays older than those windows are
   * unsupported (queue ops are minutes/days old, not weeks). sessionIds/readinessIds undefined = check skipped (unit tests / legacy callers).
   * readiness = tail of existing Readiness rows (id, date ISO, sessionId, sup); undefined = no Supersedes_ID chain and no Session_ID backfill (unit tests / legacy callers).
   * @typedef {{opIds: Record<string,string|object>|Map<string,string|object>, naturalKeys?: Iterable<string>, sessionIds?: Iterable<string>, readinessIds?: Iterable<string>, readiness?: Array<{id:string,date:string,sessionId:string,sup:string}>, sessionRows?: any[], changeLog?: any[], body?: Record<string,any>, bodyFailed?: Record<string,boolean>}} PlanState
   * @typedef {{columns: Record<string,string[]>, schema: Schema, nowIso: string, screensCore?: any, outlookCore?: any, opHandlers?: Record<string,(b:any)=>any>, decideProposal?: (proposalId:string, decision:string, baseRev:number)=>{err?:{code:string,msg?:string}, data?:any}, healthFlags?: any[], learningSnapshots?: Record<string,any>, learningContext?: {mode:string,key:string}|null, outlook?: {ctx: {todayIso:string, params:Record<string,any>, knownGyms:string[], sessionTypes:string[], maxDays:number}, rows: any[]}|null}} PlanCtx
   * @typedef {{opId:string, status:'acked'|'duplicate'|'rejected'|'failed', err?:{code:string,msg:string,retryable?:boolean,confirmable?:boolean}, stored?:any}} OpResult
   * @param {any[]} ops @param {PlanState} state @param {PlanCtx} ctx
   * @returns {{results:OpResult[], appends:Record<string,any[][]>, updates:Array<{tab:string,keyCol:string,key:string,values:Record<string,any>}>, dedupRows:any[][]}}
   */
  function planBatch(ops, state, ctx) {
    /** @type {OpResult[]} */ var results = [];
    /** @type {Record<string,any[][]>} */ var appends = {};
    /** @type {Array<{tab:string,keyCol:string,key:string,values:Record<string,any>}>} */ var updates = [];
    /** @type {any[][]} */ var dedupRows = [];
    /** @type {Record<string,boolean>} */
    var healthResolved = {};
    var known = state.opIds instanceof Map ? state.opIds : new Map(Object.entries(state.opIds || {}));
    var keys = new Set(state.naturalKeys || []);
    var sessionIds = state.sessionIds ? new Set(state.sessionIds) : null;
    var readinessIds = new Set(state.readinessIds || []);
    var readinessRows = state.readiness ? state.readiness.map(function (r) { return { id: String(r.id || ''), date: String(r.date || ''), sessionId: String(r.sessionId || ''), sup: String(r.sup || '') }; }) : null;
    /** @type {Record<string,any>} */ var sessionRows = {};
    (state.sessionRows || []).forEach(function (/** @type {any} */ row) { sessionRows[String(row.Session_ID)] = row; });
    /** Newest existing Readiness row of a date (sheet tail + rows appended earlier in this batch). @param {string} date @returns {{id:string}|null} */
    var latestReadinessOf = function (date) { var hit = null; if (readinessRows) readinessRows.forEach(function (r) { if (r.date === date) hit = r; }); return hit; };
    /** Remembers the op as duplicate (so a later retry hits the opId path) and returns the result. @param {string} opId @param {string} t @param {any} stored */
    var dupResult = function (opId, t, stored) {
      known.set(opId, stored);
      dedupRows.push(toRow({ Op_ID: opId, Op_Type: t, Result_Json: JSON.stringify(stored), Processed_At: now }, ctx.columns.OpsDedup));
      return { opId: opId, status: /** @type {'duplicate'} */ ('duplicate'), stored: stored };
    };
    var now = ctx.nowIso;
    /** @param {string} tab @param {Record<string,any>} obj */
    var add = function (tab, obj) { (appends[tab] = appends[tab] || []).push(toRow(obj, ctx.columns[tab])); };
    /** @param {any} flag */
    var resolveHealthFlag = function (flag) {
      if (!flag || healthResolved[flag.id]) return;
      healthResolved[flag.id] = true;
      updates.push({ tab: 'DataQuality', keyCol: 'DQ_ID', key: flag.id, values: { Status: 'resolved' } });
    };
    /** @param {any} s */
    var parse = function (s) { if (typeof s !== 'string') return s; try { return JSON.parse(s); } catch { return s; } };
    /** Batch-scoped helpers and dedup state handed to every op handler (see api_ops_core.js). */
    var shared = { ctx: ctx, state: state, now: now, ERR_MSG: ERR_MSG, add: add, updates: updates, parse: parse, toRow: toRow, naturalKey: naturalKey, skipKey: skipKey, keys: keys,
      sessionIds: sessionIds, sessionRows: sessionRows, readinessIds: readinessIds, readinessRows: readinessRows, latestReadinessOf: latestReadinessOf,
      healthResolved: healthResolved, resolveHealthFlag: resolveHealthFlag, healthSyncCore: healthSyncCore, learningCore: learningCore };

    (ops || []).forEach(function (op) {
      var opId = op && typeof op.opId === 'string' ? op.opId : '';
      try {
        if (opId && known.has(opId)) { results.push({ opId: opId, status: 'duplicate', stored: parse(known.get(opId)) }); return; }
        var v = validateOp(op, ctx.schema);
        if (!v.ok) {
          results.push({ opId: opId, status: 'rejected', err: { code: v.err.code, msg: v.err.msg, retryable: false } });
          return;
        }
        var p = v.p, t = v.type;
        /** @type {any} */ var stored;
        var handler = (ctx.opHandlers || opsCore().HANDLERS)[t]; // P7-1: one handler per op type in api_ops_core.js, injected like screensCore/outlookCore
        if (typeof handler !== 'function') { results.push({ opId: opId, status: 'rejected', err: { code: 'NOT_IMPLEMENTED', msg: ERR_MSG.NOT_IMPLEMENTED, retryable: false } }); return; }
        var out = handler(Object.assign({ opId: opId, t: t, p: p }, shared, {
          dup: function (/** @type {any} */ s) { return dupResult(opId, t, s); },
        }));
        if (out.result) { results.push(out.result); return; }
        stored = out.stored;
        known.set(opId, stored);
        dedupRows.push(toRow({ Op_ID: opId, Op_Type: t, Result_Json: JSON.stringify(stored), Processed_At: now }, ctx.columns.OpsDedup));
        results.push({ opId: opId, status: 'acked', stored: stored });
      } catch {
        results.push({ opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: ERR_MSG.INTERNAL, retryable: true } });
      }
    });
    return { results: results, appends: appends, updates: updates, dedupRows: dedupRows };
  }

  /**
   * Week starts (Fridays, ISO) of the body_week ops in a batch, so Api.gs reads only those weeks. Anything else is left out: planBatch then rejects
   * that op alone, a malformed op must never make the read throw and stall the whole batch.
   * @param {any[]} ops @param {(iso:string)=>string} weekOf @returns {string[]}
   */
  function bodyWeekStarts(ops, weekOf) {
    /** @type {string[]} */ var out = [];
    (Array.isArray(ops) ? ops : []).forEach(function (op) {
      var ws = op && op.type === 'body_week' && op.payload && op.payload.weekStart;
      if (typeof ws === 'string' && isIsoDate(ws) && weekOf(ws) === ws && out.indexOf(ws) < 0) out.push(ws);
    });
    return out;
  }

  /**
   * FL-08: Session_IDs whose session_finish (status finished) was stored by this batch OR by an earlier one (duplicate: heals an enqueue that was lost after the write).
   * Aborted/failed/rejected finishes never trigger a follow-up plan, and neither does a retroactive entry (payload.retro: a past session must not replan or spend LLM budget). @param {any} ops @param {any} results planBatch results @returns {string[]}
   */
  function finishedSessionIds(ops, results) {
    /** @type {Record<string, boolean>} */ var ok = {};
    (Array.isArray(results) ? results : []).forEach(function (r) { if (r && (r.status === 'acked' || r.status === 'duplicate')) ok[String(r.opId)] = true; });
    /** @type {string[]} */ var out = [];
    (Array.isArray(ops) ? ops : []).forEach(function (op) {
      if (op && op.type === 'session_finish' && op.payload && (op.payload.status == null || op.payload.status === 'finished') && op.payload.retro !== true && ok[String(op.opId)] && op.payload.sessionId && out.indexOf(String(op.payload.sessionId)) < 0) out.push(String(op.payload.sessionId));
    });
    return out;
  }

  /** Session_ID -> date from the session_start ops of a batch (saves the adapter a Sessions read). @param {any} ops @returns {Record<string, string>} */
  function sessionStartDates(ops) {
    /** @type {Record<string, string>} */ var m = {};
    (Array.isArray(ops) ? ops : []).forEach(function (op) {
      if (op && op.type === 'session_start' && op.payload && op.payload.sessionId && /^\d{4}-\d{2}-\d{2}$/.test(String(op.payload.date))) m[String(op.payload.sessionId)] = String(op.payload.date);
    });
    return m;
  }

  return { idOk: idOk, errorLogRows: errorLogRows, ERRLOG_MAX_ROWS: ERRLOG_MAX_ROWS, trackDroppedKeys: trackDroppedKeys, sessionStartDates: sessionStartDates, finishedSessionIds: finishedSessionIds, bodyWeekStarts: bodyWeekStarts, ERR_MSG: ERR_MSG, MAX_OPS: MAX_OPS, TYPED_COLUMNS: TYPED_COLUMNS, textColumns: textColumns, OP_TYPES: OP_TYPES, IMPLEMENTED: IMPLEMENTED, SESSION_TYPES: SESSION_TYPES, envelope: envelope, safeText: safeText, deepLink: deepLink, validateOp: validateOp, planBatch: planBatch, naturalKey: naturalKey, skipKey: skipKey, toRow: toRow };
})();

if (typeof module !== 'undefined') module.exports = ApiCore;
