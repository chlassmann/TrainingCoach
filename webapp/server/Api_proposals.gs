// FN-13 decideProposal, Apps Script adapter (E-overview step 0). I/O ONLY: all rules are ProposalCore (proposal_core.js -> dist/ProposalCore.gs).
// Reuses Api_jobs.gs helpers (ApiJobs_withLock_, ApiJobs_readTable_, ApiJobs_getProposal_, ApiJobs_writeRow_, ApiJobs_appendRows_) and Api.gs (Api_ss_, Api_sheet_, Api_params_).
// All helpers start with ApiProp_ (one shared Apps Script global scope).
//
// LOCKING: validate + apply + ChangeLog + Proposal status are ONE script-lock section (no gateway call inside, none of the locks here nests another). Follow-up jobs
// (e.g. the E-10 re-plan) are enqueued by the caller AFTER this returns (ApiJobs_enqueue_ takes the lock itself; locks are not reentrant).
// REPLAY SAFETY: ids of created rows derive from the Proposal_ID (a retry after a crash between "apply" and "status" writes the same keys, appends are upserts), and the
// Proposal row is written LAST, so an interrupted decide stays pending and can simply be repeated.
var API_PROP_WINDOW_ROWS = 600;      // Preferences / ChangeLog tail windows (small tabs, never a full-sheet read)
var API_PROP_CHANGELOG_ROWS = 400;
// P2-4: the "full tab" reads are caps, not unbounded reads — LearningExperiments grows with every experiment rev and must not scale the decide path.
var API_PROP_TAB_CAPS = { Exercises: 1000, ExerciseMuscle: 1000, LearningExperiments: 300, RuleParams: 500 };

/** Deterministic id source: prefix + proposal id (sanitised) + running number. @param {string} proposalId */
function ApiProp_idFactory_(proposalId) {
  var n = 0;
  var base = String(proposalId).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 40);
  return function (prefix) { n++; return prefix + '_' + base + '_' + n; };
}

/** Reads date cells in the spreadsheet timezone before converting other cells to text. */
function ApiProp_readDated_(ss, sh, maxRows, dateColumn) {
  var table = Api_readTail_(sh, maxRows), fmt = function (d) { return Utilities.formatDate(d, ss.getSpreadsheetTimeZone(), 'yyyy-MM-dd'); };
  return { header: table.header, rows: table.rows.map(function (cells) {
    var row = {};
    table.header.forEach(function (name, i) {
      var value = cells[i];
      if (name === dateColumn) { try { row[name] = Rules.isoDateCell(value, fmt); return; } catch (e) { /* leave malformed cells untouched */ } }
      row[name] = ApiJobs_cell_(value);
    });
    return row;
  }), firstRow: sh.getLastRow() - table.rows.length + 1 };
}

/** Row object -> value of the tab's (composite) key. */
function ApiProp_rowKey_(tab, r) {
  if (tab === 'Exercises') return String(r.Exercise_ID); // D149
  if (tab === 'ExerciseAlias') return String(r.Alias_Norm); // D149
  if (tab === 'ExerciseMuscle') return String(r.Exercise_ID) + '|' + String(r.Muscle); // D171: the schema key — without it every row shares the fallback key and an upsert overwrote the previous muscle
  if (tab === 'RuleParams') return String(r.Param_ID) + '|' + String(r.Scope || 'global'); // D184: the schema key of TAB-28
  if (tab === 'LearningExperiments') return String(r.Experiment_ID) + '|' + String(r.Rev);
  if (tab === 'WeekPlan') { try { return Rules.isoDateCell(r.Week_Start, function (d) { return Utilities.formatDate(d, Api_ss_().getSpreadsheetTimeZone(), 'yyyy-MM-dd'); }); } catch (e) { return String(r.Week_Start); } }
  return String(r.Rule_ID !== undefined ? r.Rule_ID : r.Change_ID);
}

/** Finds rows by key, rewrites changed rows in blocks and appends new rows as one batch per tab. Caller holds the lock. Exercises and the other capped tabs are read up to API_PROP_TAB_CAPS (P2-4). */
function ApiProp_upsertMany_(ss, writes, windowRows) {
  var byTab = Object.create(null);
  writes.forEach(function (w) { (byTab[w.tab] = byTab[w.tab] || []).push(w.row); });
  var result = { existing: 0, updated: 0, appended: 0 };
  Object.keys(byTab).forEach(function (tab) {
    var sh = Api_sheet_(ss, tab);
    var t = tab === 'WeekPlan' ? ApiProp_readDated_(ss, sh, 60, 'Week_Start') : ApiJobs_readTable_(sh, API_PROP_TAB_CAPS[tab] || windowRows);
    var pending = Object.create(null), updates = Object.create(null);
    byTab[tab].forEach(function (row) {
      var key = ApiProp_rowKey_(tab, row);
      if (pending[key]) {
        Object.keys(row).forEach(function (h) { pending[key][h] = row[h]; });
        return;
      }
      var found = -1;
      for (var i = t.rows.length - 1; i >= 0; i--) if (ApiProp_rowKey_(tab, t.rows[i]) === key) { found = i; break; }
      if (found < 0) {
        pending[key] = Object.assign({}, row);
        result.appended++;
        return;
      }
      result.existing++;
      var merged = {};
      t.header.forEach(function (h) { merged[h] = row[h] !== undefined ? row[h] : t.rows[found][h]; });
      var values = t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(merged[h]), 50000); });
      var changed = false;
      for (var c = 0; c < t.header.length; c++) if (!Api_cellEqual_(t.rows[found][t.header[c]], values[c])) { changed = true; break; }
      if (changed) {
        updates[t.firstRow + found] = values;
        result.updated++;
      }
      t.rows[found] = merged;
    });
    Api_writeRowBlocks_(sh, tab, t.header, updates);
    var appends = Object.keys(pending).map(function (key) { return pending[key]; });
    ApiJobs_appendRows_(ss, tab, appends);
  });
  return result;
}

/** Context rows ProposalCore.decide needs (reads only). */
function ApiProp_context_(ss, proposalId, includePlanResources) {
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? ApiJobs_readTable_(sh, n).rows : []; };
  var shRp = ss.getSheetByName('RuleParams');
  var ruleTable = shRp ? Api_readTail_(shRp, API_PROP_TAB_CAPS.RuleParams) : { header: [], rows: [] };
  var ruleParams = ruleTable.header.length ? Rules.tableObjects(ruleTable) : [];
  return {
    preferences: opt('Preferences', API_PROP_WINDOW_ROWS),
    // "Full" tab reads are capped (P2-4): small, coach-maintained tabs stay effectively complete; the cap only stops unbounded growth
    // full-tab semantics for candidates (D149), capped
    exercises: (function () { var sh = ss.getSheetByName('Exercises'); return sh ? ApiJobs_readTable_(sh, API_PROP_TAB_CAPS.Exercises).rows : []; })(),
    aliases: opt('ExerciseAlias', API_PROP_WINDOW_ROWS),
    exerciseMuscle: opt('ExerciseMuscle', API_PROP_TAB_CAPS.ExerciseMuscle),
    ruleParams: ruleParams, // D184: applyRuleParam finds the active row of any param
    planParams: includePlanResources ? Api_params_(ruleTable) : {},
    gyms: includePlanResources ? opt('Gyms', 50) : [],
    gymEquipment: includePlanResources ? opt('GymEquipment', 500) : [],
    newId: ApiProp_idFactory_(proposalId)
  };
}

/** Validates the concrete accepted day against the same catalogue availability and duration rules as the planner. */
function ApiProp_validateDailyPlan_(day, ctx) {
  if (!ctx.dailyPlanSchedule || String(ctx.dailyPlanSchedule.date) !== String(day.date)) {
    return { err: { code: 'VALIDATION', msg: 'Tagesplan: für dieses Datum ist kein Trainingstag mit Gym/Zeitbudget geplant.' } };
  }
  var gymId = String(day.gymId || '');
  var gym = null;
  (ctx.gyms || []).some(function (r) { if (String(r.Gym_ID) === gymId) { gym = r; return true; } return false; });
  if (gymId && !gym) return { err: { code: 'VALIDATION', msg: 'Tagesplan: Gym ' + gymId + ' existiert nicht im Gym-Katalog.' } };
  var catalogue = PlanCore.catalogue({ exercises: ctx.exercises || [], exerciseMuscle: ctx.exerciseMuscle || [] }, ctx.preferences || []);
  for (var i = 0; i < day.exercises.length; i++) {
    var ex = catalogue[String(day.exercises[i].exerciseId)];
    if (!ex || !ex.mapped) return { err: { code: 'VALIDATION', msg: 'Tagesplan: Übung ' + String(day.exercises[i].exerciseId) + ' ist nicht mehr im freigegebenen Katalog.' } };
    var available = PlanCore.availability(ex, gym, ctx.gymEquipment || []);
    if (!available.ok) return { err: { code: 'VALIDATION', msg: 'Tagesplan: ' + ex.name + ' ist ' + available.why + '.' } };
  }
  var weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(day.date + 'T00:00:00Z').getUTCDay()];
  var params = ctx.planParams || {};
  var estimate = Rules.estimateMinutes({ plan: { exercises: day.exercises }, weekday: weekday }, params);
  var budget = Number(day.minutes);
  if (!isFinite(budget) || budget <= 0) budget = estimate.cap;
  var limit = Math.min(budget, estimate.cap);
  if (!isFinite(estimate.minutes) || !isFinite(limit) || limit <= 0) return { err: { code: 'CONFIG_MISSING', msg: 'Tagesplan: Zeitbudget oder Zeitparameter fehlen.' } };
  if (estimate.minutes > limit) return { err: { code: 'VALIDATION', msg: 'Tagesplan: geschätzte ' + Math.round(estimate.minutes) + ' Min überschreiten das Zeitbudget von ' + Math.round(limit) + ' Min.' } };
  return null;
}

/**
 * Decide (apply) a proposal under one lock. @param {string} proposalId @param {string} decision accept|decline|defer @param {any} baseRev
 * @returns {{err?:{code:string,msg?:string}, retryable?:boolean, data?:object}}
 */
function ApiProp_decide_(proposalId, decision, baseRev) {
  var ss = Api_ss_();
  var out = ApiJobs_withLock_(function () { return ApiProp_decideLocked_(ss, proposalId, decision, baseRev); });
  if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
  if (out.err) return out;
  ApiProp_afterDecide_(out);
  return out;
}

/**
 * The decide body WITHOUT taking the lock: the caller holds it (ApiProp_decide_ above, or api_batchWrite for the proposal_decide queue op; locks are not reentrant).
 * Returns {err} | {data} (duplicate) | {data, bump, followUp}; the caller runs ApiProp_afterDecide_(out) AFTER releasing the lock.
 * @returns {{err?:{code:string,msg?:string}, data?:object, bump?:boolean, followUp?:{opId:string, params:object}|null}}
 */
function ApiProp_decideLocked_(ss, proposalId, decision, baseRev) {
  var followUp = null;
  var out = (function () {
    var row = ApiJobs_getProposal_(ss, proposalId);
    var ctx = row ? ApiProp_context_(ss, proposalId, String(row.Kind) === 'daily_plan' && decision === 'accept') : { newId: ApiProp_idFactory_(proposalId) };
    ctx.changeLog = ApiJobs_readTable_(Api_sheet_(ss, 'ChangeLog'), API_PROP_CHANGELOG_ROWS).rows; // crash-replay source: decide() rebuilds the writes from these rows when they already exist
    if (row && String(row.Kind) === 'daily_plan' && decision === 'accept') {
      var date = '';
      try {
        var pp = JSON.parse(String(row.Payload_Json || '{}')); pp = pp.plan || pp;
        date = String(pp.sessions && pp.sessions[0] && pp.sessions[0].date || '');
        if (!date) ctx.changeLog.some(function (c) {
          if (String(c.Proposal_ID) !== String(proposalId) || c.Entity !== 'plan') return false;
          var after = JSON.parse(String(c.After_Json || '{}')); date = String(after.date || after.Week_Start || ''); return !!date;
        });
      } catch (e) { date = ''; }
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        var start = Rules.weekOf(date), tz = ss.getSpreadsheetTimeZone();
        var fmt = function (d) { return Utilities.formatDate(d, tz, 'yyyy-MM-dd'); };
        var ws = ss.getSheetByName('WeekPlan');
        var weekRows = ws ? ApiProp_readDated_(ss, ws, 60, 'Week_Start').rows : [];
        ctx.weekPlanRow = null;
        weekRows.forEach(function (r) { try { if (Rules.isoDateCell(r.Week_Start, fmt) === start) ctx.weekPlanRow = Object.assign({}, r, { Week_Start: start }); } catch (e) { /* ignore invalid rows */ } });
        ctx.dailyPlanSchedule = null;
        if (ctx.weekPlanRow) {
          try {
            var storedPlan = JSON.parse(String(ctx.weekPlanRow.Plan_Json || '{}'));
            var scheduleRows = (storedPlan.weekPlan || []).concat(storedPlan.planWeek && storedPlan.planWeek.days || []);
            scheduleRows.some(function (d) {
              if (String(d.date) !== date) return false;
              ctx.dailyPlanSchedule = { date: date, gymId: String(d.gymId || ''), minutes: Number(d.minutes) || 0 };
              return true;
            });
          } catch (e) { ctx.dailyPlanSchedule = null; }
        }
        if (!ctx.dailyPlanSchedule) {
          var outlook = ss.getSheetByName('OutlookDays');
          var outlookRows = outlook ? ApiProp_readDated_(ss, outlook, typeof API_OUTLOOK_READ_ROWS === 'number' ? API_OUTLOOK_READ_ROWS : 500, 'Date').rows : [];
          outlookRows.some(function (r) {
            if (String(r.Date) !== date || String(r.Training || '').toLowerCase() !== 'yes') return false;
            ctx.dailyPlanSchedule = { date: date, gymId: String(r.Gym_ID || ''), minutes: Number(r.Time_Budget_Min) || 0 };
            return true;
          });
        }
        ctx.validateDailyPlan = function (day) { return ApiProp_validateDailyPlan_(day, ctx); };
        var setsSheet = ss.getSheetByName('Sets');
        var sets = setsSheet ? ApiProp_readDated_(ss, setsSheet, API_SETS_WINDOW_ROWS, 'Date').rows : [];
        var superseded = {}; sets.forEach(function (r) { if (r.Supersedes_ID) superseded[String(r.Supersedes_ID)] = true; });
        var aliases = {}; (ctx.aliases || []).forEach(function (r) { aliases[String(r.Alias_Norm || '').trim().toLowerCase()] = String(r.Exercise_ID || ''); });
        ctx.weekExerciseDates = {};
        sets.forEach(function (r) {
          if (superseded[String(r.Set_ID)] || String(r.Role).toLowerCase() === 'warmup' || ['skipped', 'deleted'].indexOf(String(r.Status).toLowerCase()) >= 0) return;
          var d; try { d = Rules.isoDateCell(r.Date, fmt); } catch (e) { return; }
          if (Rules.weekOf(d) !== start) return;
          var id = String(r.Exercise_ID || '') || aliases[String(r.Exercise_Typed || '').trim().replace(/\s+/g, ' ').toLowerCase()];
          if (id) (ctx.weekExerciseDates[id] = ctx.weekExerciseDates[id] || []).push(d);
        });
      }
    }
    var learningProposal = false;
    if (row && String(row.Kind) === 'review_finding') {
      try { var payload = JSON.parse(String(row.Payload_Json || '{}')); learningProposal = String(payload.suggested_change && (payload.suggested_change.kind || payload.suggested_change.type) || '') === 'learning_experiment'; } catch (e) { learningProposal = false; }
    }
    if (learningProposal) ApiLearning_proposalContext_(ss, ctx);
    var res = ProposalCore.decide(row, { decision: decision, baseRev: baseRev, nowIso: new Date().toISOString() }, ctx);
    if (res.err) return { err: res.err };
    if (res.duplicate) return { data: { status: res.status, duplicate: true } };
    var seen = {};
    ctx.changeLog.forEach(function (r) { seen[String(r.Change_ID)] = true; });
    var newChanges = res.changes.filter(function (c) { if (seen[c.Change_ID]) return false; seen[c.Change_ID] = true; return true; });
    ApiJobs_appendRows_(ss, 'ChangeLog', newChanges); // ChangeLog FIRST: a crash after this line replays from it, never re-applies the payload
    ApiProp_upsertMany_(ss, res.writes, API_PROP_WINDOW_ROWS); // upserts by key: re-writing the same after-state is idempotent
    ApiJobs_writeRow_(ss, 'Proposals', 'Proposal_ID', res.next, API_JOBS_PROPOSAL_WINDOW_ROWS); // LAST: a crash before this line leaves the proposal pending and the repeat is idempotent
    if (decision === 'accept' && !learningProposal && ['review_finding', 'principle_param', 'principle_logic', 'preference', 'horizon'].indexOf(String(row.Kind)) >= 0) {
      followUp = { opId: LearningCore.learningReviewOpId(proposalId, res.next.Rev), params: { proposalId: proposalId } };
    }
    return { data: { status: res.next.Status, rev: res.next.Rev, changes: res.changes.length }, bump: res.bumpVersion };
  })();
  if (followUp) out.followUp = followUp;
  return out;
}

/** After the lock is released: bootstrap cache bump (preferences / horizon targets changed) and the learning follow-up enqueue (takes the lock itself). @param {{bump?:boolean, followUp?:any, data?:any}} out a successful ApiProp_decideLocked_ result */
function ApiProp_afterDecide_(out) {
  if (out.bump) Api_bumpVersion_(); // the next bootstrap must not serve the cached payload
  var followUp = out.followUp;
  if (followUp && typeof ApiLearning_enqueueReview_ === 'function') {
    var enqueued = ApiLearning_enqueueReview_(Api_ss_(), followUp.opId, followUp.params);
    if (!enqueued.ok) Api_log_('WARN', 'learning_review', 'enqueue after proposal failed', { proposalId: String(followUp.params.proposalId), code: String(enqueued.code || '') });
  }
}

/** FN-13: decision accept|decline|defer; baseRev = the Rev the client saw in api_listProposals (stale -> STALE_REV, nothing written). opId = client idempotency key (ApiCore.idOk: 1-64 chars, no leading '-'), logged only. */
function api_decideProposal(opId, proposalId, decision, baseRev) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    if (!/^[A-Za-z0-9_.:-]{1,128}$/.test(String(proposalId || ''))) return { err: { code: 'VALIDATION', msg: 'Vorschlags-ID ungültig.' } };
    if (['accept', 'decline', 'defer'].indexOf(String(decision)) < 0) return { err: { code: 'VALIDATION', msg: 'Entscheidung ungültig.' } };
    var r = ApiProp_decide_(String(proposalId), String(decision), baseRev);
    if (r.err) { if (r.err.code === 'LOCK_BUSY') return { err: r.err, retryable: true }; return { err: r.err }; }
    Api_log_('INFO', 'decideProposal', 'proposal ' + proposalId + ' -> ' + (r.data && r.data.status), { proposalId: String(proposalId), decision: String(decision) });
    return { data: r.data };
  }, 'decideProposal');
}

/**
 * D151 inline assign: catalogue options for the "Übung nicht im Katalog" dropdown (only MAPPED exercises are assignable).
 * Response data: {options:[{id, name}]} sorted by name. Read-only, no lock.
 */
function api_exerciseOptions() {
  return Api_guardCall_(function () {
    var ss = Api_ss_();
    var sh = ss.getSheetByName('Exercises');
    var rows = sh ? ApiJobs_readTable_(sh, API_PROP_TAB_CAPS.Exercises).rows : [];
    var opts = rows.filter(function (/** @type {any} */ r) { return String(r.Mapping_Status || '') === 'mapped' && r.Exercise_ID; })
      .map(function (/** @type {any} */ r) { return { id: String(r.Exercise_ID), name: String(r.Name_DE || r.Name_Canonical || r.Exercise_ID) }; });
    opts.sort(function (a, b) { return a.name.localeCompare(b.name, 'de', { numeric: true }); });
    var muscles = ApiScreens_muscleGroups_(ss).map(function (/** @type {any} */ g) { return { id: String(g.Muscle), name: String(g.Name_DE || g.Muscle) }; });
    return { data: { options: opts.slice(0, 500), muscles: muscles } };
  }, 'exerciseOptions');
}

/**
 * D151b create-and-assign: "Neue Übung anlegen" from the plan card and the D171 mapping sheet. Creates a catalogue exercise (Exercises row,
 * Mapping_Status='mapped', Created_By='user') plus its ExerciseMuscle rows — `muscle` counts direct, every entry of the optional
 * `muscleRoles` ([{muscle, role:'direct'|'indirect'}], D171) adds one row — and maps the caller's exercise onto it: `aliasFor` is a plan-side
 * exercise id (ProposalCore.applyExerciseAlias), `aliasName` a LOGGED free-text name (one ExerciseAlias row, D171). All under one lock, ChangeLog FIRST, idempotent by construction (new ids). opId logged only.
 * Response data: {ok, exerciseId, aliased}.
 */
function api_createExercise(opId, name, muscle, aliasFor, muscleRoles, aliasName) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    var nm = ApiCore.safeText(String(name || '').trim(), 64);
    if (!nm) return { err: { code: 'VALIDATION', msg: 'Name der Übung fehlt.' } };
    var ss = Api_ss_();
    var muscles = ApiScreens_muscleGroups_(ss).map(function (/** @type {any} */ g) { return String(g.Muscle); });
    if (muscles.indexOf(String(muscle || '')) < 0) return { err: { code: 'VALIDATION', msg: 'Muskelgruppe unbekannt.' } };
    if (aliasFor != null && String(aliasFor) !== '' && !/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(aliasFor))) return { err: { code: 'VALIDATION', msg: 'Übungs-ID zum Zuordnen ungültig.' } }; // P21: kein führendes Formelzeichen; Umlaute erlaubt (EX_...körper)
    // D171: the muscle rows of the new exercise. The picked group counts direct; the sheet picker adds indirect ones. ExerciseMuscle is
    // keyed by Exercise_ID+Muscle, so a repeated group keeps its first role instead of producing an ambiguous second row.
    var aliasNorm = '';
    if (aliasName != null && String(aliasName) !== '') {
      var an = ApiProp_typedName_(aliasName);
      if (an.err) return { err: an.err };
      aliasNorm = String(an.norm);
    }
    var extra = Array.isArray(muscleRoles) ? muscleRoles : [];
    if (extra.length > 8) return { err: { code: 'VALIDATION', msg: 'Zu viele Muskelgruppen (max. 8).' } };
    /** @type {Array<{Muscle:string, Role:string}>} */ var muscleRows = [{ Muscle: String(muscle), Role: 'direct' }];
    for (var mi = 0; mi < extra.length; mi++) {
      var em = String((extra[mi] && extra[mi].muscle) || '');
      var er = String((extra[mi] && extra[mi].role) || 'direct');
      if (muscles.indexOf(em) < 0) return { err: { code: 'VALIDATION', msg: 'Muskelgruppe unbekannt: ' + em + '.' } };
      if (er !== 'direct' && er !== 'indirect') return { err: { code: 'VALIDATION', msg: 'Rolle muss direct oder indirect sein: ' + er + '.' } };
      if (muscleRows.some(function (/** @type {any} */ x) { return x.Muscle === em; })) continue;
      muscleRows.push({ Muscle: em, Role: er });
    }
    var out = ApiJobs_withLock_(function () {
      var now = new Date();
      var nowIso = now.toISOString();
      var ctx = ApiProp_context_(ss, 'create-' + String(opId));
      var exId = ctx.newId('EX');
      /** @type {any[]} */ var writes = [
        { tab: 'Exercises', mode: 'append', row: { Exercise_ID: exId, Name_Canonical: nm, Name_DE: nm, Equipment_Type: '', Gym_Bound: '', Assisted_OK: '', Is_Anchor: '', Has_E1rm: '', Rep_Min: '', Rep_Max: '', Plate_Step_Kg: '', Unilateral: '', Superset_Eligible: '', Stretch_Variant: '', Mapping_Status: 'mapped', Mapping_Candidate: '', Typed_As: '', Created_At: nowIso.slice(0, 10), Created_By: 'user', Movement_Pattern: '', Rev: 1 } }
      ];
      // one row per muscle group: Role is the schema enum (direct|indirect), never a free word — volume counting reads it
      muscleRows.forEach(function (/** @type {any} */ mr) { writes.push({ tab: 'ExerciseMuscle', mode: 'append', row: { Exercise_ID: exId, Muscle: String(mr.Muscle), Role: String(mr.Role), Confirmed_At: nowIso, Rev: 1 } }); });
      /** @type {any[]} */ var changes = [
        { Change_ID: ctx.newId('CH'), Ts: nowIso, Entity: 'exercise', Entity_ID: exId, Action: 'create', Before_Json: '', After_Json: JSON.stringify({ Exercise_ID: exId, Name_DE: nm, Mapping_Status: 'mapped' }), Source: 'user', Proposal_ID: '', Reason: 'Neue Übung angelegt: ' + nm }
      ];
      var aliasedName = '';
      if (aliasNorm) {
        var builtA = ApiProp_aliasRow_(ctx.aliases, aliasNorm, exId, nowIso);
        if (builtA.err) return { err: builtA.err };
        if (builtA.row) {
          writes.push({ tab: 'ExerciseAlias', mode: 'append', row: builtA.row });
          changes.push({ Change_ID: ctx.newId('CH'), Ts: nowIso, Entity: 'exercise_alias', Entity_ID: aliasNorm, Action: 'create', Before_Json: '', After_Json: JSON.stringify(builtA.row), Source: 'user', Proposal_ID: '', Reason: 'Übungsname zugeordnet: ' + aliasNorm + ' -> ' + exId });
        }
        aliasedName = aliasNorm;
      }
      var aliased = '';
      if (aliasFor) {
        // the new exercise must be visible to applyExerciseAlias's re-validation: ctx.exercises was read BEFORE the append
        ctx.exercises = (ctx.exercises || []).concat([{ Exercise_ID: exId, Name_DE: nm, Mapping_Status: 'mapped', Rev: 1 }]);
        var res = ProposalCore.applyExerciseAlias({ exerciseId: String(aliasFor), candidateId: exId }, ctx, { nowIso: nowIso }, 'create-' + String(opId));
        if (res.err) return { err: res.err };
        res.writes.forEach(function (/** @type {any} */ w) { writes.push(w); });
        res.changes.forEach(function (/** @type {any} */ c) { changes.push(c); });
        aliased = String(aliasFor);
      }
      ApiJobs_appendRows_(ss, 'ChangeLog', changes); // ChangeLog FIRST: crash replay is idempotent
      ApiProp_upsertMany_(ss, writes, API_PROP_WINDOW_ROWS);
      return { data: { ok: true, exerciseId: exId, aliased: aliased, aliasedName: aliasedName }, bump: true };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.bump) {
      Api_bumpVersion_(); // exercise map changed: the next bootstrap must not serve the cached payload
      try { if (typeof API_FORMS_CACHE_KEY !== 'undefined') CacheService.getScriptCache().remove(API_FORMS_CACHE_KEY); } catch (e) { /* cache clear is best-effort */ }
    }
    Api_log_('INFO', 'createExercise', nm + ' [' + muscleRows.map(function (/** @type {any} */ mr) { return mr.Muscle + '/' + mr.Role; }).join(',') + ']' + ((aliasFor ? ' -> alias ' + String(aliasFor) : '') + (aliasNorm ? ' -> name ' + aliasNorm : '')), { exerciseId: String(out.data && out.data.exerciseId || '') });
    return { data: out.data };
  }, 'createExercise');
}

/**
 * D151 inline assign: assign an unmapped exercise to a catalogue candidate right from the plan card (no proposal round-trip).
 * Applies ProposalCore.applyExerciseAlias directly under one lock: sets Exercises.Mapping_Status='mapped' + Mapping_Candidate (Rev+1) and appends
 * one ExerciseAlias row (dedup by Alias_Norm). opId = client idempotency key, logged only.
 * Response data: {ok, exerciseId, candidateId, rev}.
 */
function api_assignExercise(opId, exerciseId, candidateId) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(exerciseId || ''))) return { err: { code: 'VALIDATION', msg: 'Übungs-ID ungültig.' } }; // P21: kein führendes Formelzeichen; plan-seitige IDs dürfen Umlaute tragen (EX_...körper)
    if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(candidateId || ''))) return { err: { code: 'VALIDATION', msg: 'Kandidaten-ID ungültig.' } };
    var ss = Api_ss_();
    var out = ApiJobs_withLock_(function () {
      var ctx = ApiProp_context_(ss, 'PR_assign-' + String(opId));
      // the client sends the plan-side id of the unmapped exercise; map it to the unmapped Exercises row (by row id, else by candidate/typed-as)
      var exRow = null;
      (ctx.exercises || []).forEach(function (/** @type {any} */ r) { if (String(r.Exercise_ID) === String(exerciseId)) exRow = r; });
      if (!exRow) (ctx.exercises || []).forEach(function (/** @type {any} */ r) {
        if (exRow) return;
        if (String(r.Mapping_Status || '') === 'unmapped' && (String(r.Mapping_Candidate || '') === String(exerciseId) || String(r.Typed_As || '').toLowerCase() === String(exerciseId).toLowerCase())) exRow = r;
      });
      // D160: without an Exercises row the plan invented the id (unmapped_exercise warning) — ProposalCore.applyExerciseAlias creates the row (directly mapped).
      if (exRow) exerciseId = String(exRow.Exercise_ID);
      var known = {}; (ctx.exercises || []).forEach(function (/** @type {any} */ r) { known[String(r.Exercise_ID)] = true; });
      if (!known[String(candidateId)]) return { err: { code: 'VALIDATION', msg: 'Zuordnung: Ziel ' + String(candidateId) + ' existiert nicht im Katalog (' + Object.keys(known).length + ' geladen).' } };
      var res = ProposalCore.applyExerciseAlias({ exerciseId: exerciseId, candidateId: String(candidateId) }, ctx, { nowIso: new Date().toISOString() }, 'PR_assign-' + String(opId));
      if (res.err) return { err: res.err };
      ApiJobs_appendRows_(ss, 'ChangeLog', res.changes); // ChangeLog FIRST: crash replay is idempotent
      ApiProp_upsertMany_(ss, res.writes, API_PROP_WINDOW_ROWS);
      return { data: { ok: true, exerciseId: String(exerciseId), candidateId: String(candidateId) }, bump: res.writes.length > 0 };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.bump) Api_bumpVersion_(); // exercise map changed: the next bootstrap must not serve the cached payload
    Api_log_('INFO', 'assignExercise', String(exerciseId) + ' -> ' + String(candidateId), { exerciseId: String(exerciseId), candidateId: String(candidateId) });
    return { data: out.data };
  }, 'assignExercise');
}

/** D171: the Alias_Norm of a typed exercise name — the sheet column Rules.volumeWeek compares against (lower-case, trimmed, single spaces). */
function ApiProp_aliasNorm_(name) { return ApiCore.safeText(String(name || '').replace(/\s+/g, ' ').trim().toLowerCase(), 100); }

/**
 * D171: validates a typed (logged) exercise name for a mapping. An id may not carry spaces, so the name never becomes an Exercise_ID —
 * it only ever lands in ExerciseAlias.Alias_Norm, and ApiCore.safeText neutralises a leading formula character (P21) on the way in.
 * @param {any} typed @returns {{err?:{code:string,msg:string}, norm?:string}}
 */
function ApiProp_typedName_(typed) {
  var norm = ApiProp_aliasNorm_(typed);
  if (!norm) return { err: { code: 'VALIDATION', msg: 'Übungsname fehlt.' } };
  return { norm: norm };
}

/**
 * D171: the one ExerciseAlias row that maps a typed name onto a catalogue exercise. An existing row for the same target is idempotent
 * (null row = nothing to write), a different target is refused instead of silently re-pointing a name that already counts.
 * @param {any[]} aliases ctx.aliases @param {string} aliasNorm @param {string} candidateId @param {string} nowIso
 * @returns {{err?:{code:string,msg:string}, row?:any}}
 */
function ApiProp_aliasRow_(aliases, aliasNorm, candidateId, nowIso) {
  var have = null;
  (aliases || []).forEach(function (/** @type {any} */ a) { if (String(a.Alias_Norm || '').toLowerCase().replace(/\s+/g, ' ').trim() === aliasNorm) have = a; });
  if (have) {
    if (String(have.Exercise_ID) === String(candidateId)) return { row: null };
    return { err: { code: 'VALIDATION', msg: 'Der Name ist schon ' + String(have.Exercise_ID) + ' zugeordnet.' } };
  }
  return { row: { Alias_Norm: aliasNorm, Exercise_ID: String(candidateId), Source: 'user', Created_At: nowIso, Rev: 1 } };
}

/**
 * D171 inline map of a LOGGED exercise name (the Woche hint / the runner sheet). `api_assignExercise` works on plan-side exercise ids
 * (an Exercises row key, no spaces); a typed name like "LifeFitness Pulldown" has no row and cannot get one. So the mapping is exactly one
 * ExerciseAlias row: Rules.volumeWeek resolves a set by `Exercise_ID || aliasMap[norm(Exercise_Typed)]` and then reads the muscles of the
 * candidate — the logged rows keep their typed text and start counting in the week volume.
 * opId = client idempotency key, logged only. Response data: {ok, typedName, candidateId, aliasNorm, created}.
 */
function api_aliasExercise(opId, typedName, candidateId) {
  return Api_guardCall_(function () {
    if (!ApiCore.idOk(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    var tn = ApiProp_typedName_(typedName);
    if (tn.err) return { err: tn.err };
    var norm = String(tn.norm);
    if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(candidateId || ''))) return { err: { code: 'VALIDATION', msg: 'Kandidaten-ID ungültig.' } };
    var ss = Api_ss_();
    var out = ApiJobs_withLock_(function () {
      var ctx = ApiProp_context_(ss, 'alias-' + String(opId));
      var cand = /** @type {any} */ (null);
      (ctx.exercises || []).forEach(function (/** @type {any} */ r) { if (String(r.Exercise_ID) === String(candidateId)) cand = r; });
      if (!cand) return { err: { code: 'VALIDATION', msg: 'Zuordnung: Ziel ' + String(candidateId) + ' existiert nicht im Katalog.' } };
      var ms = String(cand.Mapping_Status == null ? '' : cand.Mapping_Status);
      if (!(ms === '' || ms === 'mapped')) return { err: { code: 'VALIDATION', msg: 'Zuordnung: Ziel ' + String(candidateId) + ' ist selbst nicht freigegeben (' + ms + ').' } };
      var nowIso = new Date().toISOString();
      var built = ApiProp_aliasRow_(ctx.aliases, norm, String(candidateId), nowIso);
      if (built.err) return { err: built.err };
      if (!built.row) return { data: { ok: true, typedName: norm, candidateId: String(candidateId), aliasNorm: norm, created: false }, bump: false };
      ApiJobs_appendRow_(ss, 'ChangeLog', { Change_ID: ctx.newId('CH'), Ts: nowIso, Entity: 'exercise_alias', Entity_ID: norm, Action: 'create', Before_Json: '', After_Json: JSON.stringify(built.row), Source: 'user', Proposal_ID: '', Reason: 'Übungsname zugeordnet: ' + norm + ' -> ' + String(candidateId) });
      ApiProp_upsertMany_(ss, [{ tab: 'ExerciseAlias', row: built.row }], API_PROP_WINDOW_ROWS);
      return { data: { ok: true, typedName: norm, candidateId: String(candidateId), aliasNorm: norm, created: true }, bump: true };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.bump) Api_bumpVersion_(); // the alias map changed: the next bootstrap and the live week volume must not serve the old payload
    Api_log_('INFO', 'aliasExercise', norm + ' -> ' + String(candidateId), { aliasNorm: norm });
    return { data: out.data };
  }, 'aliasExercise');
}
