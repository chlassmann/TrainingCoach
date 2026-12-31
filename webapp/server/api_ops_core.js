// @ts-check
'use strict';
/**
 * P7-1 op handlers: one function per implemented op type, moved out of ApiCore.planBatch (which keeps validation, replay protection and the
 * shared OpsDedup tail). PURE: no Sheet, no clock. Global `ApiOpsCore` (build.mjs ships server/*_core.js as Api_opsCore.gs; the file name does not matter, only the global); ApiCore reaches it via
 * ctx.opHandlers, falling back to this global (Apps Script) or require (Node tests).
 *
 * Handler contract: handler(b) with the validated payload b.p and the batch helpers (b.add, b.updates, b.dup, the batch-scoped
 * dedup sets) returns `{ stored }` to ack (planBatch writes the dedup row and the acked result) or `{ result }` to answer with a final
 * rejected/failed/duplicate result. Handlers never write the dedup row themselves.
 * Adding an op: add its handler here, list it in HANDLERS and ApiCore.IMPLEMENTED, drop it from PLANNED in tests/api_ops_registry_test.js.
 */
var ApiOpsCore = (function () {
  /** body_week: ScreensCore.planBodyWeek validates and builds the row; the shared tail in ApiCore.planBatch records the dedup row. @param {any} b @returns {any} */
  function bodyWeek(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, state = b.state, now = b.now, ERR_MSG = b.ERR_MSG, add = b.add, updates = b.updates, healthResolved = b.healthResolved, resolveHealthFlag = b.resolveHealthFlag, healthSyncCore = b.healthSyncCore;
    state.body = state.body || {};
    var bst = state.body[p.weekStart] || {};
    if (state.bodyFailed && state.bodyFailed[p.weekStart]) { // the week could not be read: never accept blind (no supersede, no plausibility), retry later; nothing written
      return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: ERR_MSG.INTERNAL, retryable: true } } };
    }
    /** @type {any} */
    var healthFlag = null;
    if (p.healthFlagId !== undefined || p.healthFlagMode !== undefined) {
      if (healthResolved[String(p.healthFlagId || '')]) {
        return { result: { opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Der Prüf-Eintrag ist bereits entschieden.', retryable: false } } };
      }
      var hd = healthSyncCore().validateBodyDecision(ctx.healthFlags || [], p, ctx.schema.rules.weekOf, true);
      if (!hd.ok) {
        return { result: { opId: opId, status: 'rejected', err: { code: hd.err.code, msg: hd.err.msg, retryable: false } } };
      }
      healthFlag = hd.flag;
      var healthDayId = 'B_' + opId + '_' + healthFlag.date.replace(/-/g, '');
      var currentDayIds = bst.current && bst.current.dayIds || {};
      if (currentDayIds[healthFlag.date] === healthDayId) {
        var storedDay = bst.current.days && bst.current.days[healthFlag.date];
        if (!healthSyncCore().bodyValuesMatch(storedDay, p.days[healthFlag.date])) {
          return { result: { opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Die Operation wurde bereits mit anderen Werten gespeichert.', retryable: false } } };
        }
        if (healthFlag.status === 'open') resolveHealthFlag(healthFlag);
        return { result: b.dup({ duplicateOf: 'metric_id', rowRef: { tab: 'BodyMetrics', id: healthDayId } }) };
      }
      if (healthFlag.status !== 'open') {
        return { result: { opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Der Prüf-Eintrag ist bereits entschieden.', retryable: false } } };
      }
    }
    var metricId = String(bst.currentMetricId || '');
    if (!healthFlag && (metricId === 'B_' + opId || metricId.indexOf('B_' + opId + '_') === 0)) { return { result: b.dup({ duplicateOf: 'metric_id', rowRef: { tab: 'BodyMetrics', id: metricId } }) }; } // retry after a crash between the BodyMetrics and OpsDedup appends: the row exists, do not supersede it with itself
    if (!ctx.screensCore) { return { result: { opId: opId, status: 'rejected', err: { code: 'NOT_IMPLEMENTED', msg: ERR_MSG.NOT_IMPLEMENTED, retryable: false } } }; }
    if (!ctx.columns.BodyMetrics || !ctx.screensCore.BODY_COLS.every(function (/** @type {string} */ h) { return ctx.columns.BodyMetrics.indexOf(h) >= 0; })) { // a save into an incomplete sheet would silently lose values (toRow drops unknown columns)
      return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'Das Tabellenblatt BodyMetrics hat nicht alle Spalten laut Schema (ID … Note). Bitte zuerst die fehlenden Spalten ergänzen, dann wird neu versucht.', retryable: true } } };
    }
    var bw = ctx.screensCore.planBodyWeek(opId, p, bst, { weekOf: ctx.schema.rules.weekOf, nowIso: now });
    if (!bw.ok) { return { result: { opId: opId, status: 'rejected', err: { code: (bw.err && bw.err.code) || 'VALIDATION', msg: (bw.err && bw.err.msg) || 'Ungültige Eingabe.', retryable: false, confirmable: bw.err && bw.err.confirmable === true ? true : undefined } } }; }
    // one row per day, UPSERT by Date: a touched day with an existing row is updated in place, only new days are appended (never a second row for the same Date)
    var dayIds = (bst.current && bst.current.dayIds) || {};
    (bw.rows || [bw.row]).forEach(function (/** @type {any} */ r) {
      if (dayIds[String(r.Date)]) updates.push({ tab: 'BodyMetrics', keyCol: 'Date', key: String(r.Date), values: r });
      else add('BodyMetrics', r);
    });
    state.body[p.weekStart] = Object.assign({}, bst, { currentMetricId: bw.merged && bw.merged.metricId || 'B_' + opId, current: bw.merged || bst.current }); // a second op of the same week in this batch supersedes the first AND merges onto it (D121)
    resolveHealthFlag(healthFlag);
    return { stored: bw.stored };
  }

  /** health_flag_discard: set an open or ignored health flag to ignored. @param {any} b @returns {any} */
  function healthFlagDiscard(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, updates = b.updates, healthResolved = b.healthResolved, healthSyncCore = b.healthSyncCore;
    /** @type {any} */ var stored;
    var rawFlag = (ctx.healthFlags || []).filter(function (/** @type {any} */ row) { return String(row && row.DQ_ID || '') === p.flagId; })[0];
    var discardFlag = healthSyncCore().parseRow(rawFlag);
    if (!discardFlag) {
      return { result: { opId: opId, status: 'rejected', err: { code: 'NOT_FOUND', msg: 'Der Prüf-Eintrag wurde nicht gefunden.', retryable: false } } };
    }
    if (discardFlag.status === 'resolved' || discardFlag.status !== 'open' && discardFlag.status !== 'ignored') {
      return { result: { opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Der Prüf-Eintrag ist bereits entschieden.', retryable: false } } };
    }
    if (discardFlag.status === 'open' && !healthResolved[discardFlag.id]) {
      healthResolved[discardFlag.id] = true;
      updates.push({ tab: 'DataQuality', keyCol: 'DQ_ID', key: discardFlag.id, values: { Status: 'ignored' } });
    }
    stored = { rowRef: { tab: 'DataQuality', id: discardFlag.id }, computed: { status: 'ignored' } };
    return { stored: stored };
  }

  /** B7: the once-per-week rule belongs to PLANNING. A performed repeat is a fact: it is stored and only warned about. @returns {{code:string, msg:string}} */
  function weekRepeatWarning() { return { code: 'week_repeat', msg: 'Diese Übung wurde in dieser Trainingswoche bereits an einem anderen Tag trainiert. Der Satz ist gespeichert; die automatische Planung bietet sie in dieser Woche nicht erneut an.' }; }
  /** @param {any} b @param {string} exerciseId @param {string} date @returns {boolean} */
  function weekConflict(b, exerciseId, date) {
    var weekOf = b.ctx.schema.rules.weekOf;
    var dates = (b.state.weekExerciseDates || {})[exerciseId] || [];
    return !!(exerciseId && date && typeof weekOf === 'function' && dates.some(function (/** @type {string} */ d) { return d !== date && weekOf(d) === weekOf(date); }));
  }
  /** @param {any} state @param {any} p @returns {string} */
  function resolvedExercise(state, p) {
    return p.exerciseId || (state.exerciseAlias || {})[aliasNorm(String(p.exerciseTyped || '').replace(/^'(?=[=+\-@\t\r])/, ''))] || '';
  }

  /** set_log / set_edit / set_skip / set_add: one Sets row per op, natural-key dedup (a superseding skip is deduplicated by its opId only). @param {any} b @returns {any} */
  function setOp(b) {
    var t = b.t, p = b.p, add = b.add, keys = b.keys, naturalKey = b.naturalKey, skipKey = b.skipKey;
    /** @type {any} */ var stored;
    if (t === 'set_log' || t === 'set_add' || (t === 'set_skip' && !p.supersedesId)) { // a superseding skip (delete) is deduplicated by its opId only
      var nk = t === 'set_skip' ? skipKey(p) : naturalKey(p);
      if (keys.has(nk)) {
        return { result: b.dup({ duplicateOf: 'natural_key', naturalKey: nk }) };
      }
    }
    var ex = resolvedExercise(b.state, p);
    var date = (b.state.sessionDates || {})[p.sessionId] || (b.sessionRows[p.sessionId] || {}).Date || p.date;
    var repeat = (t === 'set_log' || t === 'set_add') && p.role !== 'warmup' && weekConflict(b, ex, date); // corrections (set_edit) and skips never warn or block
    if (nk) keys.add(nk);
    var built = buildSetRow(b, p, 'S_' + b.opId, p.setNo);
    add('Sets', built.row);
    if (t !== 'set_skip' && p.role !== 'warmup' && ex) { var dates = (b.state.weekExerciseDates = b.state.weekExerciseDates || {})[ex] = (b.state.weekExerciseDates || {})[ex] || []; if (dates.indexOf(date) < 0) dates.push(date); }
    stored = { rowRef: { tab: 'Sets', id: built.row.Set_ID }, computed: built.computed, warnings: repeat ? built.warnings.concat([weekRepeatWarning()]) : built.warnings };
    return { stored: stored };
  }

  /**
   * The Sets row of one set op plus its computed echo and provenance warnings (shared by setOp and exerciseSkip).
   * @param {any} b @param {Record<string,any>} p validated payload @param {string} setId @param {number} setNo @returns {{row:Record<string,any>, computed:Record<string,any>, warnings:any[]}}
   */
  function buildSetRow(b, p, setId, setNo) {
    var opId = b.opId, ctx = b.ctx, now = b.now;
    var hard = p.status === 'done' && p.role !== 'warmup' && (p.rir === '' || p.rir <= (ctx.schema.params['hard_set.max_rir'] == null ? 4 : ctx.schema.params['hard_set.max_rir']));
    /** @type {Record<string,any>} */ var setRow = {
      Set_ID: setId, Op_ID: opId, Granularity: 'set', Session_ID: p.sessionId, Slot_ID: p.slotId, Date: p.date,
      Week_Start: ctx.schema.rules.weekOf ? ctx.schema.rules.weekOf(p.date) : '', Exercise_ID: p.exerciseId, Exercise_Typed: p.exerciseTyped,
      Set_No: setNo, Exercise_Order: p.exerciseOrder, Role: p.role, Status: p.status, Weight_Raw: p.weightRaw, Weight_Kg: p.weightKg,
      Weight_Parse: p.weightParse, Reps: p.reps, RIR: p.rir, RPE: p.rpe, Superset_Group: p.supersetGroup, Round: p.round,
      New_Device: p.newDevice, Deviation: p.deviation, Substitution_Of: p.substitutionOf, Hard_Set: hard, Supersedes_ID: p.supersedesId,
      Block_Week: p.blockWeek, Notes: p.notes, Import_Flag: p.weightFlag, Written_At: now, Equipment_ID: p.equipmentId || '',
    };
    var provenanceWarnings = [];
    if ((ctx.columns.Sets || []).indexOf('Feedback_Source') >= 0) setRow.Feedback_Source = p.feedbackSource;
    else provenanceWarnings.push({ code: 'learning_provenance_column_missing', msg: 'Sets.Feedback_Source fehlt; diese Zeile wird vom Lernen ausgeschlossen.' });
    if ((ctx.columns.Sets || []).indexOf('Substitution_Reason') >= 0) setRow.Substitution_Reason = p.substitutionReason;
    else if (p.substitutionOf) provenanceWarnings.push({ code: 'learning_substitution_column_missing', msg: 'Sets.Substitution_Reason fehlt; dieser Tausch wird nicht als Präferenz gelernt.' });
    return { row: setRow, warnings: provenanceWarnings, computed: { weightParse: p.weightParse, weightKg: p.weightKg === '' ? null : p.weightKg, weightFlag: p.weightFlag || null, hardSet: hard,
      learningExcluded: provenanceWarnings.length > 0 || p.feedbackSource === 'unknown', feedbackSource: p.feedbackSource } };
  }

  /**
   * exercise_skip: skip several sets of one exercise slot in one op. One skipped Sets row per set (Set_ID S_<opId>_<setNo>), deduplicated by opId (tail)
   * and per set by the set_skip natural key, so a re-keyed retry never appends twice: sets already skipped are left out, all already skipped = duplicate.
   * @param {any} b @returns {any}
   */
  function exerciseSkip(b) {
    var opId = b.opId, p = b.p, add = b.add, keys = b.keys, skipKey = b.skipKey;
    /** @type {string[]} */ var ids = [];
    /** @type {any[]} */ var warnings = [];
    var already = 0;
    p.setNos.forEach(function (/** @type {number} */ n) {
      var nk = skipKey({ sessionId: p.sessionId, slotId: p.slotId, setNo: n });
      if (keys.has(nk)) { already++; return; }
      keys.add(nk);
      var built = buildSetRow(b, p.supersetGroup ? Object.assign({}, p, { round: n }) : p, 'S_' + opId + '_' + n, n); // a superset round is the set number (as the client sends it per row)
      add('Sets', built.row);
      ids.push(built.row.Set_ID);
      if (!warnings.length) warnings = built.warnings;
    });
    if (!ids.length) return { result: b.dup({ duplicateOf: 'natural_key', naturalKey: skipKey({ sessionId: p.sessionId, slotId: p.slotId, setNo: p.setNos[0] }) }) };
    return { stored: { rowRef: { tab: 'Sets', id: ids[0] }, rowRefs: ids.map(function (id) { return { tab: 'Sets', id: id }; }), skipped: ids.length, alreadySkipped: already, warnings: warnings } };
  }

  /** Alias_Norm form of a typed exercise name: lower case, inner whitespace collapsed, trimmed (same as proposal_core / the bootstrap alias map). @param {any} s */
  function aliasNorm(s) { return String(s == null ? '' : s).toLowerCase().replace(/\s+/g, ' ').trim(); }

  /**
   * exercise_add: declares an unplanned exercise slot as ONE ChangeLog row (Entity plan, Action update, Source user) and writes NO Sets rows,
   * because the volume reader counts every Sets row that is not warmup/skipped/superseded. The sets arrive later as set_add under the same slotId.
   * Change_ID = session + slot, so a re-keyed retry finds the row in state.changeLog. A typed name is resolved by an exact ExerciseAlias hit
   * (state.exerciseAlias, keyed by Alias_Norm); the result is informational (the Sets rows keep the client's exerciseId).
   * @param {any} b @returns {any}
   */
  function exerciseAdd(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, state = b.state, now = b.now, add = b.add;
    if (!ctx.columns.ChangeLog) {
      return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'ChangeLog fehlt; die Übung wird nicht ohne Protokoll hinzugefügt.', retryable: true } } };
    }
    var changeId = 'CHG_ADD_' + String(p.sessionId).replace(/[^A-Za-z0-9_.:-]/g, '') + '_' + String(p.slotId).replace(/[^A-Za-z0-9_.:-]/g, '');
    var log = Array.isArray(state.changeLog) ? state.changeLog : null;
    if (log && log.some(function (/** @type {any} */ row) { return String(row && row.Change_ID || '') === changeId; })) {
      return { result: b.dup({ duplicateOf: 'change_id', changeId: changeId }) };
    }
    var exerciseId = p.exerciseId;
    if (exerciseId === '' && state.exerciseAlias) {
      var hit = state.exerciseAlias[aliasNorm(String(p.exerciseTyped).replace(/^'(?=[=+\-@\t\r])/, ''))]; // undo safeText's formula guard for the lookup
      if (hit) exerciseId = String(hit);
    }
    var date = (state.sessionDates || {})[p.sessionId] || (b.sessionRows[p.sessionId] || {}).Date || '';
    var addWarnings = weekConflict(b, exerciseId, date) ? [weekRepeatWarning()] : []; // B7: stored and warned, never rejected
    var mapped = exerciseId !== '';
    var row = {
      Change_ID: changeId, Ts: now, Entity: 'plan', Entity_ID: p.sessionId, Action: 'update', Before_Json: '',
      After_Json: JSON.stringify({ exerciseAdd: { slotId: p.slotId, exerciseId: exerciseId, exerciseTyped: p.exerciseTyped, sets: p.sets, scheme: p.scheme || 'std', mapped: mapped } }),
      Source: 'user', Proposal_ID: '', Reason: 'Ungeplante Übung zur Einheit hinzugefügt'
    };
    add('ChangeLog', row);
    if (log) log.push(row); // a second add of the same slot later in this batch is a duplicate
    return { stored: { rowRef: { tab: 'ChangeLog', id: changeId }, changeId: changeId, slotId: p.slotId, exerciseId: exerciseId, mapped: mapped, warnings: addWarnings } };
  }

  /** @type {Record<string,string>} verifySnapshot reasons in plain German (issue #124 Q4) */
  var SNAPSHOT_REASON_DE = {
    missing_snapshot: 'kein gespeicherter Snapshot zu dieser Plan-ID', unverified_snapshot: 'Snapshot war beim Planen schon unverifiziert', unsupported_snapshot: 'Snapshot-Version nicht unterstützt',
    snapshot_mismatch: 'Datum, Typ, Gym oder Zeitbudget weichen vom Plan ab', learning_context_unavailable: 'Lern-Kontext nicht lesbar', learning_mode_off: 'Kontinuierliches Lernen ist ausgeschaltet',
    stale_context: 'Lern-Kontext hat sich seit dem Planen geändert', missing_plan_content: 'Planinhalt fehlt', invalid_plan_content: 'Planinhalt ungültig', plan_content_mismatch: 'Plan wurde nach dem Planen verändert',
    unverified_estimate: 'Zeitschätzung nicht verifiziert', no_plan_snapshot: 'kein Plan-Snapshot vorhanden'
  };
  /** session_start (D174 readiness backfill, plan override audit, learning snapshot). @param {any} b @returns {any} */
  function sessionStart(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, state = b.state, now = b.now, add = b.add, updates = b.updates, parse = b.parse, sessionIds = b.sessionIds, sessionRows = b.sessionRows, readinessRows = b.readinessRows, learningCore = b.learningCore;
    /** @type {any} */ var stored;
    if (sessionIds && sessionIds.has(p.sessionId)) { return { result: b.dup({ duplicateOf: 'session_id', sessionId: p.sessionId }) }; }
    if (p.planOverride && (!ctx.columns.ChangeLog || (ctx.columns.Sessions || []).indexOf('Summary_Json') < 0)) {
      return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'ChangeLog oder Sessions.Summary_Json fehlt; der Override wird nicht ohne Audit und Session-Flag gestartet.', retryable: true } } };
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
          return { result: { opId: opId, status: 'rejected', err: { code: 'VALIDATION', msg: 'Die Override-Operation wurde bereits mit anderen Werten protokolliert.', retryable: false } } };
        }
      }
    }
    if (p.planSnapshot && (ctx.columns.Sessions || []).indexOf('Plan_Snapshot_Json') < 0) return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'Sessions.Plan_Snapshot_Json fehlt; der Plan kann nicht gesichert werden.', retryable: true } } };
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
    if (p.planSnapshot) sessionRow.Plan_Snapshot_Json = JSON.stringify(p.planSnapshot);
    var snapshotWarnings = [];
    if ((ctx.columns.Sessions || []).indexOf('Summary_Json') >= 0) {
      /** @type {any} */ var sessionSummary = { learning: learningSummary };
      if (p.planOverride) sessionSummary.planOverride = { active: true, reason: p.planOverrideReason, revisionCode: p.planRevisionCode, changeId: overrideChangeId };
      sessionRow.Summary_Json = JSON.stringify(sessionSummary);
    } else snapshotWarnings.push({ code: 'learning_snapshot_column_missing', msg: 'Sessions.Summary_Json fehlt; die Dauer-Kalibrierung ist für diese Einheit ausgeschlossen.' });
    if (p.planSnapshotId && !snapshotCheck.ok) snapshotWarnings.push({ code: 'learning_snapshot_unverified', msg: 'Der Plan-Snapshot konnte nicht serverseitig verifiziert werden' + (SNAPSHOT_REASON_DE[String(snapshotCheck.reason)] ? ' (' + SNAPSHOT_REASON_DE[String(snapshotCheck.reason)] + ')' : '') + '; die Dauer-Kalibrierung ist ausgeschlossen.', reason: snapshotCheck.reason || '' });
    sessionRows[p.sessionId] = sessionRow;
    add('Sessions', sessionRow);
    if (readinessRows) { // the readiness op is queued before the start, so its row cannot carry the Session_ID yet: backfill it here (D174)
      readinessRows.forEach(function (/** @type {{id:string,date:string,sessionId:string}} */ r) {
        if (r.date === p.date && !r.sessionId) {
          updates.push({ tab: 'Readiness', keyCol: 'Readiness_ID', key: r.id, values: { Session_ID: p.sessionId } });
          r.sessionId = p.sessionId;
        }
      });
    }
    stored = { rowRef: { tab: 'Sessions', id: p.sessionId }, learningSnapshot: { verified: snapshotCheck.ok, reason: snapshotCheck.reason || '', planSnapshotId: p.planSnapshotId }, warnings: snapshotWarnings };
    if (p.planOverride) stored.planOverride = { changeId: overrideChangeId, revisionCode: p.planRevisionCode };
    return { stored: stored };
  }

  /** session_finish / session_reopen. @param {any} b @returns {any} */
  function sessionFinish(b) {
    var opId = b.opId, t = b.t, p = b.p, now = b.now, updates = b.updates, parse = b.parse, sessionIds = b.sessionIds, sessionRows = b.sessionRows;
    /** @type {any} */ var stored;
    if (sessionIds && !sessionIds.has(p.sessionId)) { // unknown session: retryable, never acked, no OpsDedup row (the start may still be queued/in flight)
      return { result: { opId: opId, status: 'failed', err: { code: 'NOT_FOUND', msg: 'Einheit nicht gefunden, ich versuche es nochmal.', retryable: true } } };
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
    return { stored: stored };
  }

  /** outlook_save. @param {any} b @returns {any} */
  function outlookSave(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, now = b.now, ERR_MSG = b.ERR_MSG, add = b.add, updates = b.updates;
    /** @type {any} */ var stored;
    // E-10 (D139/D152): upsert OutlookDays by Date (update existing, append new, Rev+1 via OutlookCore.applyToRows) + one
    // ChangeLog audit row. Idempotent by opId (OpsDedup); a retry after a crash finds the Date row and updates instead of appending.
    var OC = ctx.outlookCore || (/** @type {any} */ (globalThis).OutlookCore) || null; // bundle global OutlookCore.gs
    var octx = ctx.outlook || null; // {ctx:{todayIso,params,knownGyms,sessionTypes,maxDays}, rows:any[]}
    if (!OC || !octx || !octx.ctx) { return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: ERR_MSG.INTERNAL, retryable: true } } }; }
    var oHeader = ctx.columns.OutlookDays;
    if (!oHeader || oHeader.indexOf('Date') < 0) { return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'OutlookDays-Tab fehlt oder hat keine Spalte Date. Bitte Schema anlegen, dann erneut versuchen.', retryable: true } } }; }
    var ov = OC.validateBatch(p.days, octx.ctx);
    if (!ov.ok) { return { result: { opId: opId, status: 'rejected', err: { code: ov.err.code, msg: ov.err.msg, retryable: false } } }; }
    var oplan = OC.applyToRows(oHeader, octx.rows || [], ov.days, now);
    if (!oplan.ok) { return { result: { opId: opId, status: 'rejected', err: { code: oplan.err.code, msg: oplan.err.msg, retryable: false } } }; }
    /** @type {any[]} */ var afterRows = [];
    oplan.writes.forEach(function (/** @type {{rowIndex:number|null, row:any[]}} */ w) {
      /** @type {Record<string,any>} */ var obj = {};
      oHeader.forEach(function (/** @type {string} */ h, /** @type {number} */ j) { obj[h] = w.row[j]; });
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
    return { stored: stored };
  }

  /**
   * proposal_decide: thin wrapper over the existing decide logic (api_decideProposal / ProposalCore.decide), injected as ctx.decideProposal(proposalId, decision, baseRev)
   * -> {err}|{data}. planBatch stays pure: the injected function does the sheet writes (ChangeLog first, Proposals last) and is idempotent by proposal status, so a crash between
   * it and the OpsDedup row heals on retry. Replay protection by opId is the shared OpsDedup tail; a repeat of an already applied decision answers duplicate.
   * @param {any} b @returns {any}
   */
  function proposalDecide(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx;
    if (typeof ctx.decideProposal !== 'function') { return { result: { opId: opId, status: 'rejected', err: { code: 'NOT_IMPLEMENTED', msg: b.ERR_MSG.NOT_IMPLEMENTED, retryable: false } } }; }
    var r = ctx.decideProposal(p.proposalId, p.decision, p.baseRev);
    if (r.err) {
      var code = String(r.err.code || 'INTERNAL');
      if (code === 'LOCK_BUSY' || code === 'INTERNAL') return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: b.ERR_MSG.INTERNAL, retryable: true } } };
      return { result: { opId: opId, status: 'rejected', err: { code: code, msg: String(r.err.msg || 'Der Vorschlag lässt sich nicht entscheiden.'), retryable: false } } };
    }
    var data = r.data || {};
    var stored = { rowRef: { tab: 'Proposals', id: p.proposalId }, status: data.status, rev: data.rev, changes: data.changes };
    if (data.duplicate) return { result: b.dup(Object.assign({ duplicateOf: 'proposal_status' }, stored)) };
    return { stored: stored };
  }

  /**
   * note (P7-6): appends ONE ChatLog row (Role user, Agent note, Session_ID optional). Msg_ID = CL_<opId>; a Msg_ID already in state.chatMsgIds means the row landed before a crash
   * cut the OpsDedup row, so the retry answers duplicate instead of appending a second line. Without the ChatLog tab the op fails retryable (never silently dropped).
   * @param {any} b @returns {any}
   */
  function note(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, state = b.state, now = b.now, add = b.add;
    if (!ctx.columns.ChatLog || !Array.isArray(state.chatMsgIds)) {
      return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'ChatLog fehlt; die Notiz wird nicht gespeichert.', retryable: true } } };
    }
    var msgId = 'CL_' + String(opId).replace(/[^A-Za-z0-9_.:-]/g, '');
    if (state.chatMsgIds.indexOf(msgId) >= 0) return { result: b.dup({ duplicateOf: 'msg_id', msgId: msgId, rowRef: { tab: 'ChatLog', id: msgId } }) };
    add('ChatLog', { Msg_ID: msgId, Ts: now, Role: 'user', Text: p.text, Agent: 'note', Session_ID: p.sessionId });
    state.chatMsgIds.push(msgId);
    return { stored: { rowRef: { tab: 'ChatLog', id: msgId } } };
  }

  /**
   * pref_save (P7-5): one Preferences row per op. Create (no ruleId): Rule_ID = 'RUL_' + opId, Source app, Rev 1, optional Supersedes deactivates the old rule (Rev+1).
   * Update (ruleId + baseRev): STALE_REV unless baseRev equals the stored Rev (legacy/empty = 0); the editable columns are replaced and Rev+1. Never deletes; Active=false is the
   * deactivation. Every change writes one ChangeLog row (Entity preference, Change_ID CHG_<opId>[_sup]); a row already in state.changeLog means the data was written before a crash
   * cut the OpsDedup row, so the retry answers duplicate instead of turning into STALE_REV. state.preferences is updated in place so a second op in the batch sees the first.
   * @param {any} b @returns {any}
   */
  function prefSave(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, state = b.state, now = b.now, add = b.add, updates = b.updates;
    var fail = function (/** @type {string} */ code, /** @type {string} */ msg) { return { result: { opId: opId, status: 'rejected', err: { code: code, msg: msg, retryable: false } } }; };
    if (!ctx.columns.ChangeLog || !ctx.columns.Preferences || !Array.isArray(state.preferences) || !Array.isArray(state.changeLog)) {
      return { result: { opId: opId, status: 'failed', err: { code: 'INTERNAL', msg: 'Preferences oder ChangeLog fehlt; die Regel wird nicht ohne Protokoll gespeichert.', retryable: true } } };
    }
    var idPart = String(opId).replace(/[^A-Za-z0-9_.:-]/g, '');
    if (idPart !== String(opId) || idPart.length > 55) return fail('VALIDATION', 'opId ist für pref_save ungeeignet (nur A-Z a-z 0-9 _ . : -, höchstens 55 Zeichen).'); // Rule_ID/Change_ID derive from it, a collision would lose data
    var changeId = 'CHG_' + idPart;
    var log = state.changeLog, prefs = state.preferences;
    var logged = function (/** @type {string} */ cid) { return log.some(function (/** @type {any} */ r) { return String(r && r.Change_ID || '') === cid; }); };
    var isTrue = function (/** @type {any} */ v) { return v === true || /^(true|yes|ja|1)$/i.test(String(v == null ? '' : v).trim()); };
    var revOf = function (/** @type {any} */ v) { var n = Number(v); return isFinite(n) && n > 0 ? Math.floor(n) : 0; };
    var find = function (/** @type {string} */ id) { return prefs.filter(function (/** @type {any} */ r) { return String(r.Rule_ID) === id; })[0] || null; };
    var snap = function (/** @type {any} */ r) { return r ? JSON.stringify(r) : ''; };
    // Crash healing: the sheet writes are appends (Preferences, ChangeLog) -> updates -> OpsDedup, so a crash can leave any prefix of them. A retry redoes exactly the missing pieces;
    // only when nothing was missing it answers duplicate. A ChangeLog row alone never proves the Preferences write landed.
    var wrote = false;
    var changeRow = function (/** @type {string} */ id, /** @type {string} */ action, /** @type {any} */ before, /** @type {any} */ after, /** @type {string} */ cid, /** @type {string} */ reason) {
      if (logged(cid)) return;
      var row = { Change_ID: cid, Ts: now, Entity: 'preference', Entity_ID: id, Action: action, Before_Json: snap(before), After_Json: snap(after), Source: 'user', Proposal_ID: '', Reason: reason };
      add('ChangeLog', row); log.push(row); wrote = true;
    };
    var editable = { Priority: p.Priority, Scope_Type: p.Scope_Type, Scope_Value: p.Scope_Value, Rule_Type: p.Rule_Type, Rule_Json: p.Rule_Json, Text_DE: p.Text_DE };
    var after, ruleId;
    if (p.ruleId) {
      ruleId = p.ruleId;
      var cur = find(ruleId);
      if (!cur) return fail('NOT_FOUND', 'Die Regel existiert nicht.');
      if (logged(changeId) && revOf(cur.Rev) > p.baseRev) return { result: b.dup({ duplicateOf: 'change_id', changeId: changeId }) }; // already applied
      if (revOf(cur.Rev) !== p.baseRev) return fail('STALE_REV', 'Die Regel wurde inzwischen geändert; bitte neu laden.');
      var wasActive = isTrue(cur.Active), nowActive = p.activeGiven ? p.Active : wasActive;
      after = Object.assign({}, cur, editable, { Active: nowActive ? 'TRUE' : 'FALSE', Rev: revOf(cur.Rev) + 1 });
      updates.push({ tab: 'Preferences', keyCol: 'Rule_ID', key: ruleId, values: after }); wrote = true;
      changeRow(ruleId, wasActive && !nowActive ? 'deactivate' : 'update', cur, after, changeId, wasActive && !nowActive ? 'Regel deaktiviert' : 'Regel geändert');
      Object.assign(cur, after);
    } else {
      ruleId = 'RUL_' + idPart;
      var existing = find(ruleId);
      var old = null;
      if (p.Supersedes) {
        old = find(p.Supersedes);
        if (!old) return fail('VALIDATION', 'Die zu ersetzende Regel existiert nicht.');
        if (!isTrue(old.Active) && !existing) return fail('VALIDATION', 'Die zu ersetzende Regel ist nicht aktiv.'); // with an existing new rule this is a retry whose deactivation already landed
      }
      if (existing) after = existing;
      else {
        after = Object.assign({ Rule_ID: ruleId }, editable, { Stated_On: String(now).slice(0, 10), Source: 'app', Active: p.Active ? 'TRUE' : 'FALSE', Supersedes: p.Supersedes, Rev: 1 });
        add('Preferences', after); prefs.push(after); wrote = true;
      }
      changeRow(ruleId, 'create', null, after, changeId, 'Regel angelegt');
      if (old && isTrue(old.Active)) {
        var deact = Object.assign({}, old, { Active: 'FALSE', Rev: revOf(old.Rev) + 1 });
        updates.push({ tab: 'Preferences', keyCol: 'Rule_ID', key: p.Supersedes, values: deact }); wrote = true;
        changeRow(p.Supersedes, 'deactivate', old, deact, changeId + '_sup', 'Regel ersetzt durch ' + ruleId);
        Object.assign(old, deact);
      } else if (old) {
        changeRow(p.Supersedes, 'deactivate', old, old, changeId + '_sup', 'Regel ersetzt durch ' + ruleId); // retry: deactivation landed but its log row did not
      }
    }
    if (!wrote) return { result: b.dup({ duplicateOf: 'change_id', changeId: changeId, rowRef: { tab: 'Preferences', id: ruleId } }) };
    return { stored: { rowRef: { tab: 'Preferences', id: ruleId }, rev: after.Rev, active: after.Active === 'TRUE', changeId: changeId } };
  }

  /** readiness (D174: only the last answer of a day counts). @param {any} b @returns {any} */
  function readiness(b) {
    var opId = b.opId, p = b.p, ctx = b.ctx, add = b.add, readinessIds = b.readinessIds, readinessRows = b.readinessRows, latestReadinessOf = b.latestReadinessOf;
    /** @type {any} */ var stored;
    var code = p.sleep + p.energy + (p.flag ? '!' : '');
    var modifier = { noTopSetIncrease: p.sleep === 'C' || p.energy === 3, dropSetPerExercise: p.sleep === 'C' && p.energy === 3 };
    if (ctx.schema.rules.applyReadiness) modifier = ctx.schema.rules.applyReadiness({ code: code, plan: { exercises: [] } }, ctx.schema.params).modifier;
    var rid = 'R_' + opId;
    if (readinessIds.has(rid)) { return { result: b.dup({ duplicateOf: 'readiness_id', readinessId: rid }) }; }
    readinessIds.add(rid);
    var prev = latestReadinessOf(p.date); // D174: only the last answer of a day counts, earlier rows stay for history but readers filter superseded
    var supId = p.supersedesId || (prev ? prev.id : '');
    add('Readiness', { Readiness_ID: rid, Date: p.date, Session_ID: p.sessionId, Sleep: p.sleep, Energy: p.energy, Flag: p.flag, Code: code,
      Adjustment_Json: JSON.stringify(modifier), Supersedes_ID: supId, Op_ID: opId });
    if (readinessRows) readinessRows.push({ id: rid, date: p.date, sessionId: p.sessionId, sup: supId });
    stored = { rowRef: { tab: 'Readiness', id: rid }, computed: { readinessCode: code, modifier: modifier, gateRequired: p.flag } };
    return { stored: stored };
  }

  /** @type {Record<string, (b:any) => any>} */
  var HANDLERS = {
    set_log: setOp, set_edit: setOp, set_skip: setOp, set_add: setOp, exercise_skip: exerciseSkip, exercise_add: exerciseAdd,
    session_start: sessionStart, session_finish: sessionFinish, session_reopen: sessionFinish,
    readiness: readiness, body_week: bodyWeek, health_flag_discard: healthFlagDiscard, outlook_save: outlookSave, proposal_decide: proposalDecide, pref_save: prefSave, note: note,
  };

  /**
   * Exercise_ID -> distinct performed dates from raw Sets rows (superseded, skipped/deleted and warmup rows do not count; a typed name resolves through the alias map).
   * ONE implementation for the write-path history (Api_performedState_) and the bootstrap (boot.weekExerciseDates, B8).
   * @param {any[]} rows Sets rows (Set_ID, Supersedes_ID, Role, Status, Exercise_ID, Exercise_Typed, Date) @param {Record<string,string>} alias Alias_Norm -> Exercise_ID @param {string} since ISO lower bound ('' = none) @param {(v:any)=>string} iso cell -> yyyy-mm-dd or ''
   * @returns {Record<string,string[]>}
   */
  function performedDates(rows, alias, since, iso) {
    /** @type {Record<string,string[]>} */ var out = {};
    /** @type {Record<string,boolean>} */ var gone = {};
    rows.forEach(function (r) { if (r.Supersedes_ID) gone[String(r.Supersedes_ID)] = true; });
    rows.forEach(function (r) {
      if (gone[String(r.Set_ID)] || String(r.Role || '') === 'warmup' || /^(skipped|deleted)$/i.test(String(r.Status || ''))) return;
      var id = String(r.Exercise_ID || '') || alias[aliasNorm(r.Exercise_Typed)];
      var d = iso(r.Date);
      if (!id || !d || (since && d < since)) return;
      var dates = out[id] = out[id] || [];
      if (dates.indexOf(d) < 0) dates.push(d);
    });
    return out;
  }

  return { HANDLERS: HANDLERS, performedDates: performedDates };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ApiOpsCore;
