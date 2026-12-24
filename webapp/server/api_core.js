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
    Sessions: ['Date', 'Week_Start', 'Block_Week', 'Started_At', 'Ended_At', 'Time_Budget_Min', 'Session_Min', 'Session_RPE', 'Summary_Json', 'Rev'],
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
  var DEEP_TABS = ['heute', 'koerper', 'woche', 'ausblick', 'einst'], DEEP_VIEWS = ['liste', 'tabelle', 'trend'], DEEP_PERIODS = ['4w', 'all'];
  /** P11 deep link (?tab=woche&view=tabelle&period=4w): only values from fixed lists survive, so the JSON is safe inside the page template. @param {any} p @returns {{tab:string, view:string, period:string}} */
  function deepLink(p) {
    /** @param {any} v @param {string[]} list */
    var pick = function (v, list) { return typeof v === 'string' && list.indexOf(v) >= 0 ? v : ''; };
    return { tab: pick(p && p.tab, DEEP_TABS), view: pick(p && p.view, DEEP_VIEWS), period: pick(p && p.period, DEEP_PERIODS) };
  }
  var OP_TYPES = ['set_log', 'set_edit', 'set_skip', 'set_add', 'exercise_skip', 'exercise_add', 'exercise_reorder', 'session_start',
    'session_finish', 'session_reopen', 'readiness', 'body_week', 'health_flag_discard', 'note', 'new_device_baseline', 'pref_save', 'proposal_decide', 'exercise_free_text', 'outlook_save'];
  var IMPLEMENTED = ['set_log', 'set_edit', 'set_skip', 'set_add', 'session_start', 'session_finish', 'session_reopen', 'readiness', 'body_week', 'health_flag_discard', 'outlook_save'];
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'Other'];
  var ROLES = ['top', 'backoff', 'work', 'warmup'];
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
    if (t === 'session_start') {
      if (!idOk(pl.sessionId)) return bad('VALIDATION', 'sessionId fehlt.');
      if (!isIsoDate(pl.date)) return bad('VALIDATION', 'Datum muss JJJJ-MM-TT sein.');
      if (SESSION_TYPES.indexOf(pl.sessionType) < 0) return bad('VALIDATION', 'Einheitstyp ungültig.');
      if (!idOk(pl.gymId)) return bad('VALIDATION', 'Gym fehlt.');
      var budget = intIn(pl.timeBudgetMin, 10, 240);
      if (budget === null) return bad('VALIDATION', 'Zeitbudget muss zwischen 10 und 240 Minuten liegen.');
      if (pl.planSnapshotId != null && pl.planSnapshotId !== '' && !idOk(pl.planSnapshotId)) return bad('VALIDATION', 'planSnapshotId ungültig.');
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
        planSnapshotId: pl.planSnapshotId || '', planContent: planContent, planContentInvalid: planContentInvalid,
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
    // set_log | set_edit | set_skip | set_add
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
      supersedesId: '', status: t === 'set_skip' ? 'skipped' : (t === 'set_add' ? 'unplanned' : 'done'),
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
    if (t !== 'set_skip') {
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
   * @typedef {{columns: Record<string,string[]>, schema: Schema, nowIso: string, screensCore?: any, outlookCore?: any, healthFlags?: any[], learningSnapshots?: Record<string,any>, learningContext?: {mode:string,key:string}|null, outlook?: {ctx: {todayIso:string, params:Record<string,any>, knownGyms:string[], sessionTypes:string[], maxDays:number}, rows: any[]}|null}} PlanCtx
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
        if (t === 'body_week') { // ScreensCore.planBodyWeek validates (hard reject 30-200 kg, Friday week start, confirmable plausibility) and builds the row
          state.body = state.body || {};
          var bst = state.body[p.weekStart] || {};
          if (state.bodyFailed && state.bodyFailed[p.weekStart]) { // the week could not be read: never accept blind (no supersede, no plausibility), retry later; nothing written
            results.push({ opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: ERR_MSG.INTERNAL, retryable: true } });
            return;
          }
          /** @type {any} */
          var healthFlag = null;
          if (p.healthFlagId !== undefined || p.healthFlagMode !== undefined) {
            if (healthResolved[String(p.healthFlagId || '')]) {
              results.push({ opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Der Prüf-Eintrag ist bereits entschieden.', retryable: false } });
              return;
            }
            var hd = healthSyncCore().validateBodyDecision(ctx.healthFlags || [], p, ctx.schema.rules.weekOf, true);
            if (!hd.ok) {
              results.push({ opId: opId, status: 'rejected', err: { code: hd.err.code, msg: hd.err.msg, retryable: false } });
              return;
            }
            healthFlag = hd.flag;
            var healthDayId = 'B_' + opId + '_' + healthFlag.date.replace(/-/g, '');
            var currentDayIds = bst.current && bst.current.dayIds || {};
            if (currentDayIds[healthFlag.date] === healthDayId) {
              var storedDay = bst.current.days && bst.current.days[healthFlag.date];
              if (!healthSyncCore().bodyValuesMatch(storedDay, p.days[healthFlag.date])) {
                results.push({ opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Die Operation wurde bereits mit anderen Werten gespeichert.', retryable: false } });
                return;
              }
              if (healthFlag.status === 'open') resolveHealthFlag(healthFlag);
              results.push(dupResult(opId, t, { duplicateOf: 'metric_id', rowRef: { tab: 'BodyMetrics', id: healthDayId } }));
              return;
            }
            if (healthFlag.status !== 'open') {
              results.push({ opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Der Prüf-Eintrag ist bereits entschieden.', retryable: false } });
              return;
            }
          }
          var metricId = String(bst.currentMetricId || '');
          if (!healthFlag && (metricId === 'B_' + opId || metricId.indexOf('B_' + opId + '_') === 0)) { results.push(dupResult(opId, t, { duplicateOf: 'metric_id', rowRef: { tab: 'BodyMetrics', id: metricId } })); return; } // retry after a crash between the BodyMetrics and OpsDedup appends: the row exists, do not supersede it with itself
          if (!ctx.screensCore) { results.push({ opId: opId, status: 'rejected', err: { code: 'NOT_IMPLEMENTED', msg: ERR_MSG.NOT_IMPLEMENTED, retryable: false } }); return; }
          if (!ctx.columns.BodyMetrics || !ctx.screensCore.BODY_COLS.every(function (/** @type {string} */ h) { return ctx.columns.BodyMetrics.indexOf(h) >= 0; })) { // a save into an incomplete sheet would silently lose values (toRow drops unknown columns)
            results.push({ opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'Das Tabellenblatt BodyMetrics hat nicht alle Spalten laut Schema (ID … Note). Bitte zuerst die fehlenden Spalten ergänzen, dann wird neu versucht.', retryable: true } });
            return;
          }
          var bw = ctx.screensCore.planBodyWeek(opId, p, bst, { weekOf: ctx.schema.rules.weekOf, nowIso: now });
          if (!bw.ok) { results.push({ opId: opId, status: 'rejected', err: { code: (bw.err && bw.err.code) || 'VALIDATION', msg: (bw.err && bw.err.msg) || 'Ungültige Eingabe.', retryable: false, confirmable: bw.err && bw.err.confirmable === true ? true : undefined } }); return; }
          // one row per day, UPSERT by Date: a touched day with an existing row is updated in place, only new days are appended (never a second row for the same Date)
          var dayIds = (bst.current && bst.current.dayIds) || {};
          (bw.rows || [bw.row]).forEach(function (/** @type {any} */ r) {
            if (dayIds[String(r.Date)]) updates.push({ tab: 'BodyMetrics', keyCol: 'Date', key: String(r.Date), values: r });
            else add('BodyMetrics', r);
          });
          state.body[p.weekStart] = Object.assign({}, bst, { currentMetricId: bw.merged && bw.merged.metricId || 'B_' + opId, current: bw.merged || bst.current }); // a second op of the same week in this batch supersedes the first AND merges onto it (D121)
          resolveHealthFlag(healthFlag);
          known.set(opId, bw.stored);
          dedupRows.push(toRow({ Op_ID: opId, Op_Type: t, Result_Json: JSON.stringify(bw.stored), Processed_At: now }, ctx.columns.OpsDedup));
          results.push({ opId: opId, status: 'acked', stored: bw.stored });
          return;
        }
        var isSet = t === 'set_log' || t === 'set_edit' || t === 'set_skip' || t === 'set_add';
        if (t === 'health_flag_discard') {
          var rawFlag = (ctx.healthFlags || []).filter(function (/** @type {any} */ row) { return String(row && row.DQ_ID || '') === p.flagId; })[0];
          var discardFlag = healthSyncCore().parseRow(rawFlag);
          if (!discardFlag) {
            results.push({ opId: opId, status: 'rejected', err: { code: 'NOT_FOUND', msg: 'Der Prüf-Eintrag wurde nicht gefunden.', retryable: false } });
            return;
          }
          if (discardFlag.status === 'resolved' || discardFlag.status !== 'open' && discardFlag.status !== 'ignored') {
            results.push({ opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Der Prüf-Eintrag ist bereits entschieden.', retryable: false } });
            return;
          }
          if (discardFlag.status === 'open' && !healthResolved[discardFlag.id]) {
            healthResolved[discardFlag.id] = true;
            updates.push({ tab: 'DataQuality', keyCol: 'DQ_ID', key: discardFlag.id, values: { Status: 'ignored' } });
          }
          stored = { rowRef: { tab: 'DataQuality', id: discardFlag.id }, computed: { status: 'ignored' } };
        } else if (isSet) {
          if (t === 'set_log' || t === 'set_add' || (t === 'set_skip' && !p.supersedesId)) { // a superseding skip (delete) is deduplicated by its opId only
            var nk = t === 'set_skip' ? skipKey(p) : naturalKey(p);
            if (keys.has(nk)) {
              results.push(dupResult(opId, t, { duplicateOf: 'natural_key', naturalKey: nk }));
              return;
            }
            keys.add(nk);
          }
          var setId = 'S_' + opId;
          var hard = p.status === 'done' && p.role !== 'warmup' && (p.rir === '' || p.rir <= (ctx.schema.params['hard_set.max_rir'] == null ? 4 : ctx.schema.params['hard_set.max_rir']));
          /** @type {Record<string,any>} */ var setRow = {
            Set_ID: setId, Op_ID: opId, Granularity: 'set', Session_ID: p.sessionId, Slot_ID: p.slotId, Date: p.date,
            Week_Start: ctx.schema.rules.weekOf ? ctx.schema.rules.weekOf(p.date) : '', Exercise_ID: p.exerciseId, Exercise_Typed: p.exerciseTyped,
            Set_No: p.setNo, Exercise_Order: p.exerciseOrder, Role: p.role, Status: p.status, Weight_Raw: p.weightRaw, Weight_Kg: p.weightKg,
            Weight_Parse: p.weightParse, Reps: p.reps, RIR: p.rir, RPE: p.rpe, Superset_Group: p.supersetGroup, Round: p.round,
            New_Device: p.newDevice, Deviation: p.deviation, Substitution_Of: p.substitutionOf, Hard_Set: hard, Supersedes_ID: p.supersedesId,
            Block_Week: p.blockWeek, Notes: p.notes, Import_Flag: p.weightFlag, Written_At: now, Equipment_ID: p.equipmentId || '',
          };
          var provenanceWarnings = [];
          if ((ctx.columns.Sets || []).indexOf('Feedback_Source') >= 0) setRow.Feedback_Source = p.feedbackSource;
          else provenanceWarnings.push({ code: 'learning_provenance_column_missing', msg: 'Sets.Feedback_Source fehlt; diese Zeile wird vom Lernen ausgeschlossen.' });
          if ((ctx.columns.Sets || []).indexOf('Substitution_Reason') >= 0) setRow.Substitution_Reason = p.substitutionReason;
          else if (p.substitutionOf) provenanceWarnings.push({ code: 'learning_substitution_column_missing', msg: 'Sets.Substitution_Reason fehlt; dieser Tausch wird nicht als Präferenz gelernt.' });
          add('Sets', setRow);
          stored = { rowRef: { tab: 'Sets', id: setId }, computed: { weightParse: p.weightParse, weightKg: p.weightKg === '' ? null : p.weightKg, weightFlag: p.weightFlag || null, hardSet: hard,
            learningExcluded: provenanceWarnings.length > 0 || p.feedbackSource === 'unknown', feedbackSource: p.feedbackSource }, warnings: provenanceWarnings };
        } else if (t === 'session_start') {
          if (sessionIds && sessionIds.has(p.sessionId)) { results.push(dupResult(opId, t, { duplicateOf: 'session_id', sessionId: p.sessionId })); return; }
          if (p.planOverride && (!ctx.columns.ChangeLog || (ctx.columns.Sessions || []).indexOf('Summary_Json') < 0)) {
            results.push({ opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'ChangeLog oder Sessions.Summary_Json fehlt; der Override wird nicht ohne Audit und Session-Flag gestartet.', retryable: true } });
            return;
          }
          var overrideChangeId = p.planOverride ? 'CHG_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, '') : '';
          /** @type {any} */
          var existingOverrideChange = null;
          if (p.planOverride) {
            existingOverrideChange = (Array.isArray(state.changeLog) ? state.changeLog : []).filter(function (/** @type {any} */ row) { return String(row && row.Change_ID || '') === overrideChangeId; })[0] || null;
            if (existingOverrideChange) {
              var existingAfter = parse(String(existingOverrideChange.After_Json || '{}'));
              var sameOverride = existingAfter && typeof existingAfter === 'object' && !Array.isArray(existingAfter) && existingAfter.planOverride === true &&
                String(existingOverrideChange.Entity || '') === 'plan' && String(existingOverrideChange.Entity_ID || '') === String(p.sessionId) &&
                String(existingAfter.reason || '') === String(p.planOverrideReason || '') && String(existingAfter.revisionCode || '') === String(p.planRevisionCode || '') &&
                String(existingAfter.planSnapshotId || '') === String(p.planSnapshotId || '');
              if (!sameOverride) {
                results.push({ opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Die Override-Operation wurde bereits mit anderen Werten protokolliert.', retryable: false } });
                return;
              }
            }
          }
          if (sessionIds) sessionIds.add(p.sessionId);
          if (p.planOverride && !existingOverrideChange) add('ChangeLog', {
            Change_ID: overrideChangeId, Ts: now, Entity: 'plan', Entity_ID: p.sessionId, Action: 'update', Before_Json: '',
            After_Json: JSON.stringify({ planOverride: true, reason: p.planOverrideReason, revisionCode: p.planRevisionCode, planSnapshotId: p.planSnapshotId }),
            Source: 'user', Proposal_ID: '', Reason: 'Unaufgelöste Planüberarbeitung trotz Warnung gestartet'
          });
          var storedSnapshot = p.planSnapshotId && ctx.learningSnapshots ? ctx.learningSnapshots[p.planSnapshotId] : null;
          var snapshotCheck = storedSnapshot ? learningCore().verifySnapshot(storedSnapshot, p, ctx.learningContext) : { ok: false, reason: p.planSnapshotId ? 'missing_snapshot' : 'no_plan_snapshot' };
          var learningSummary = snapshotCheck.ok ? Object.assign({ planSnapshotId: p.planSnapshotId }, storedSnapshot.snapshot, { verified: true }) : { planSnapshotId: p.planSnapshotId, verified: false, reason: snapshotCheck.reason };
          /** @type {Record<string,any>} */ var sessionRow = {
            Session_ID: p.sessionId, Date: p.date, Week_Start: ctx.schema.rules.weekOf ? ctx.schema.rules.weekOf(p.date) : '', Session_Type: p.sessionType,
            Plan_Item_ID: p.planItemId, Gym_ID: p.gymId, Block_Week: p.blockWeek, Status: 'open', Started_At: now, Time_Budget_Min: p.timeBudgetMin, Op_ID: opId, Rev: 1,
          };
          var snapshotWarnings = [];
          if ((ctx.columns.Sessions || []).indexOf('Summary_Json') >= 0) {
            /** @type {any} */ var sessionSummary = { learning: learningSummary };
            if (p.planOverride) sessionSummary.planOverride = { active: true, reason: p.planOverrideReason, revisionCode: p.planRevisionCode, changeId: overrideChangeId };
            sessionRow.Summary_Json = JSON.stringify(sessionSummary);
          } else snapshotWarnings.push({ code: 'learning_snapshot_column_missing', msg: 'Sessions.Summary_Json fehlt; die Dauer-Kalibrierung ist für diese Einheit ausgeschlossen.' });
          if (p.planSnapshotId && !snapshotCheck.ok) snapshotWarnings.push({ code: 'learning_snapshot_unverified', msg: 'Der Plan-Snapshot konnte nicht serverseitig verifiziert werden; die Dauer-Kalibrierung ist ausgeschlossen.' });
          sessionRows[p.sessionId] = sessionRow;
          add('Sessions', sessionRow);
          if (readinessRows) { // the readiness op is queued before the start, so its row cannot carry the Session_ID yet: backfill it here (D174)
            readinessRows.forEach(function (r) {
              if (r.date === p.date && !r.sessionId) {
                updates.push({ tab: 'Readiness', keyCol: 'Readiness_ID', key: r.id, values: { Session_ID: p.sessionId } });
                r.sessionId = p.sessionId;
              }
            });
          }
          stored = { rowRef: { tab: 'Sessions', id: p.sessionId }, learningSnapshot: { verified: snapshotCheck.ok, reason: snapshotCheck.reason || '', planSnapshotId: p.planSnapshotId }, warnings: snapshotWarnings };
          if (p.planOverride) stored.planOverride = { changeId: overrideChangeId, revisionCode: p.planRevisionCode };
        } else if (t === 'session_finish' || t === 'session_reopen') {
          if (sessionIds && !sessionIds.has(p.sessionId)) { // unknown session: retryable, never acked, no OpsDedup row (the start may still be queued/in flight)
            results.push({ opId: opId, status: 'failed', err: { code: 'NOT_FOUND', msg: 'Einheit nicht gefunden, ich versuche es nochmal.', retryable: true } });
            return;
          }
          var priorSession = sessionRows[p.sessionId] || {};
          /** @type {Record<string,any>} */ var sessionValues = t === 'session_reopen' ? { Status: 'open', Ended_At: '' } : { Status: p.status, Ended_At: now, Session_Min: p.sessionMin, Session_RPE: p.sessionRpe };
          if (p.context || priorSession.Summary_Json) {
            var summaryValue = parse(priorSession.Summary_Json || '{}');
            var summary = summaryValue && typeof summaryValue === 'object' && !Array.isArray(summaryValue) ? summaryValue : {};
            if (t !== 'session_reopen') {
              if (p.context) summary.context = p.context;
              summary.feedback = { durationSource: 'user_entered', rpeSource: 'user_entered' };
            }
            sessionValues.Summary_Json = JSON.stringify(summary);
            sessionValues.Rev = (Number(priorSession.Rev) || 0) + 1;
            sessionRows[p.sessionId] = Object.assign({}, priorSession, sessionValues);
          }
          updates.push({ tab: 'Sessions', keyCol: 'Session_ID', key: p.sessionId, values: sessionValues });
          stored = { rowRef: { tab: 'Sessions', id: p.sessionId } };
        } else if (t === 'outlook_save') {
          // E-10 (D139/D152): upsert OutlookDays by Date (update existing, append new, Rev+1 via OutlookCore.applyToRows) + one
          // ChangeLog audit row. Idempotent by opId (OpsDedup); a retry after a crash finds the Date row and updates instead of appending.
          var OC = ctx.outlookCore || (/** @type {any} */ (globalThis).OutlookCore) || null; // bundle global OutlookCore.gs
          var octx = ctx.outlook || null; // {ctx:{todayIso,params,knownGyms,sessionTypes,maxDays}, rows:any[]}
          if (!OC || !octx || !octx.ctx) { results.push({ opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: ERR_MSG.INTERNAL, retryable: true } }); return; }
          var oHeader = ctx.columns.OutlookDays;
          if (!oHeader || oHeader.indexOf('Date') < 0) { results.push({ opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'OutlookDays-Tab fehlt oder hat keine Spalte Date. Bitte Schema anlegen, dann erneut versuchen.', retryable: true } }); return; }
          var ov = OC.validateBatch(p.days, octx.ctx);
          if (!ov.ok) { results.push({ opId: opId, status: 'rejected', err: { code: ov.err.code, msg: ov.err.msg, retryable: false } }); return; }
          var oplan = OC.applyToRows(oHeader, octx.rows || [], ov.days, now);
          if (!oplan.ok) { results.push({ opId: opId, status: 'rejected', err: { code: oplan.err.code, msg: oplan.err.msg, retryable: false } }); return; }
          /** @type {any[]} */ var afterRows = [];
          oplan.writes.forEach(function (/** @type {{rowIndex:number|null, row:any[]}} */ w) {
            /** @type {Record<string,any>} */ var obj = {};
            oHeader.forEach(function (h, j) { obj[h] = w.row[j]; });
            afterRows.push(obj);
            if (w.rowIndex === null) add('OutlookDays', obj);
            else updates.push({ tab: 'OutlookDays', keyCol: 'Date', key: String(obj.Date).slice(0, 10), values: obj });
          });
          var replanOffered = ov.days.some(function (/** @type {any} */ d) { return String(d.Training).toLowerCase() === 'no'; }); // D143
          if (ctx.columns.ChangeLog) add('ChangeLog', {
            Change_ID: 'CHG_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, ''), Ts: now, Entity: 'outlook',
            Entity_ID: ov.days.map(function (/** @type {any} */ d) { return d.Date; }).join(','), Action: 'update',
            Before_Json: '', After_Json: JSON.stringify({ rows: afterRows, replanOffered: replanOffered }),
            Source: 'user', Proposal_ID: '', Reason: 'Ausblick gespeichert (Queue, ' + ov.days.length + ' Tage)'
          });
          stored = { rowRef: { tab: 'OutlookDays', ids: ov.days.map(function (/** @type {any} */ d) { return d.Date; }) }, replanOffered: replanOffered };
        } else { // readiness
          var code = p.sleep + p.energy + (p.flag ? '!' : '');
          var modifier = { noTopSetIncrease: p.sleep === 'C' || p.energy === 3, dropSetPerExercise: p.sleep === 'C' && p.energy === 3 };
          if (ctx.schema.rules.applyReadiness) modifier = ctx.schema.rules.applyReadiness({ code: code, plan: { exercises: [] } }, ctx.schema.params).modifier;
          var rid = 'R_' + opId;
          if (readinessIds.has(rid)) { results.push(dupResult(opId, t, { duplicateOf: 'readiness_id', readinessId: rid })); return; }
          readinessIds.add(rid);
          var prev = latestReadinessOf(p.date); // D174: only the last answer of a day counts, earlier rows stay for history but readers filter superseded
          var supId = p.supersedesId || (prev ? prev.id : '');
          add('Readiness', { Readiness_ID: rid, Date: p.date, Session_ID: p.sessionId, Sleep: p.sleep, Energy: p.energy, Flag: p.flag, Code: code,
            Adjustment_Json: JSON.stringify(modifier), Supersedes_ID: supId, Op_ID: opId });
          if (readinessRows) readinessRows.push({ id: rid, date: p.date, sessionId: p.sessionId, sup: supId });
          stored = { rowRef: { tab: 'Readiness', id: rid }, computed: { readinessCode: code, modifier: modifier, gateRequired: p.flag } };
        }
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

  return { errorLogRows: errorLogRows, ERRLOG_MAX_ROWS: ERRLOG_MAX_ROWS, trackDroppedKeys: trackDroppedKeys, sessionStartDates: sessionStartDates, finishedSessionIds: finishedSessionIds, bodyWeekStarts: bodyWeekStarts, ERR_MSG: ERR_MSG, MAX_OPS: MAX_OPS, TYPED_COLUMNS: TYPED_COLUMNS, textColumns: textColumns, OP_TYPES: OP_TYPES, IMPLEMENTED: IMPLEMENTED, SESSION_TYPES: SESSION_TYPES, envelope: envelope, safeText: safeText, deepLink: deepLink, validateOp: validateOp, planBatch: planBatch, naturalKey: naturalKey, skipKey: skipKey, toRow: toRow };
})();

if (typeof module !== 'undefined') module.exports = ApiCore;
