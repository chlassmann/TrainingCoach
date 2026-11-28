// FN-13 decideProposal, Apps Script adapter (E-overview step 0). I/O ONLY: all rules are ProposalCore (proposal_core.js -> dist/ProposalCore.gs).
// Reuses Api_jobs.gs helpers (ApiJobs_withLock_, ApiJobs_readTable_, ApiJobs_getProposal_, ApiJobs_writeRow_, ApiJobs_appendRow_) and Api.gs (Api_ss_, Api_sheet_, Api_params_).
// All helpers start with ApiProp_ (one shared Apps Script global scope).
//
// LOCKING: validate + apply + ChangeLog + Proposal status are ONE script-lock section (no gateway call inside, none of the locks here nests another). Follow-up jobs
// (e.g. the E-10 re-plan) are enqueued by the caller AFTER this returns (ApiJobs_enqueue_ takes the lock itself; locks are not reentrant).
// REPLAY SAFETY: ids of created rows derive from the Proposal_ID (a retry after a crash between "apply" and "status" writes the same keys, appends are upserts), and the
// Proposal row is written LAST, so an interrupted decide stays pending and can simply be repeated.
var API_PROP_WINDOW_ROWS = 600;      // Preferences / HorizonTargets / ChangeLog tail windows (small tabs, never a full-sheet read)
var API_PROP_CHANGELOG_ROWS = 400;

/** Deterministic id source: prefix + proposal id (sanitised) + running number. @param {string} proposalId */
function ApiProp_idFactory_(proposalId) {
  var n = 0;
  var base = String(proposalId).replace(/[^A-Za-z0-9_.:-]/g, '').slice(0, 40);
  return function (prefix) { n++; return prefix + '_' + base + '_' + n; };
}

/** Row object -> value of a composite key (HorizonTargets: Week_Start|Session_Type|Muscle). */
function ApiProp_rowKey_(tab, r) {
  if (tab === 'HorizonTargets') return [r.Week_Start, r.Session_Type, r.Muscle].join('|');
  if (tab === 'Exercises') return String(r.Exercise_ID); // D149
  if (tab === 'ExerciseAlias') return String(r.Alias_Norm); // D149
  return String(r.Rule_ID !== undefined ? r.Rule_ID : r.Change_ID);
}

/** Finds the sheet row of `key` and rewrites it (text cells). Returns true when found. Caller holds the lock. HorizonTargets and Exercises are always searched as the FULL tab (small, coach-maintained), never a tail window. */
function ApiProp_upsert_(ss, tab, row, windowRows) {
  var sh = Api_sheet_(ss, tab);
  var t = ApiJobs_readTable_(sh, (tab === 'HorizonTargets' || tab === 'Exercises') ? Math.max(sh.getLastRow(), 1) : windowRows);
  var key = ApiProp_rowKey_(tab, row);
  for (var i = t.rows.length - 1; i >= 0; i--) {
    if (ApiProp_rowKey_(tab, t.rows[i]) !== key) continue;
    var merged = {};
    t.header.forEach(function (h) { merged[h] = row[h] !== undefined ? row[h] : t.rows[i][h]; });
    var rng = sh.getRange(t.firstRow + i, 1, 1, t.header.length);
    rng.setNumberFormat('@');
    rng.setValues([t.header.map(function (h) { return ApiCore.safeText(ApiJobs_cell_(merged[h]), 50000); })]); // formula guard for every rewritten cell (proposal/review free text), same as ApiJobs_appendRow_
    return true;
  }
  ApiJobs_appendRow_(ss, tab, row);
  return false;
}

/** Context rows ProposalCore.decide needs (reads only). */
function ApiProp_context_(ss, proposalId) {
  var opt = function (name, n) { var sh = ss.getSheetByName(name); return sh ? ApiJobs_readTable_(sh, n).rows : []; };
  var shRp = ss.getSheetByName('RuleParams');
  var params = shRp ? Api_params_(Api_readTail_(shRp, 500)) : {};
  var muscles = ApiScreens_muscleGroups_(ss).map(function (g) { return String(g.Muscle); });
  var caps = {};
  muscles.forEach(function (m) { var c = params['cap.week.' + m.toLowerCase()]; if (typeof c === 'number') caps[m] = c; });
  var shHz = ss.getSheetByName('HorizonTargets');
  return {
    preferences: opt('Preferences', API_PROP_WINDOW_ROWS),
    // FULL tab read (small, coach-maintained), never a tail window: older rows outside a tail window would look "new" (duplicate append / refused delta / incomplete week sum)
    horizonTargets: shHz ? ApiJobs_readTable_(shHz, Math.max(shHz.getLastRow(), 1)).rows : [],
    // FULL tab read (small, coach-maintained), like horizonTargets: a candidate outside a tail window must still be found (D149)
    exercises: (function () { var sh = ss.getSheetByName('Exercises'); return sh ? ApiJobs_readTable_(sh, Math.max(sh.getLastRow(), 1)).rows : []; })(),
    aliases: opt('ExerciseAlias', API_PROP_WINDOW_ROWS),
    validMuscles: muscles, caps: caps,
    params: { session_cap: typeof params['session.group_cap'] === 'number' ? params['session.group_cap'] : undefined, week_max: typeof params['corridor.ok.max'] === 'number' ? params['corridor.ok.max'] : undefined },
    newId: ApiProp_idFactory_(proposalId)
  };
}

/**
 * Decide (apply) a proposal under one lock. @param {string} proposalId @param {string} decision accept|decline|defer @param {any} baseRev
 * @returns {{err?:{code:string,msg?:string}, retryable?:boolean, data?:object}}
 */
function ApiProp_decide_(proposalId, decision, baseRev) {
  var ss = Api_ss_();
  var out = ApiJobs_withLock_(function () {
    var row = ApiJobs_getProposal_(ss, proposalId);
    var ctx = row ? ApiProp_context_(ss, proposalId) : { newId: ApiProp_idFactory_(proposalId) };
    ctx.changeLog = ApiJobs_readTable_(Api_sheet_(ss, 'ChangeLog'), API_PROP_CHANGELOG_ROWS).rows; // crash-replay source: decide() rebuilds the writes from these rows when they already exist
    var res = ProposalCore.decide(row, { decision: decision, baseRev: baseRev, nowIso: new Date().toISOString() }, ctx);
    if (res.err) return { err: res.err };
    if (res.duplicate) return { data: { status: res.status, duplicate: true } };
    var seen = {};
    ctx.changeLog.forEach(function (r) { seen[String(r.Change_ID)] = true; });
    res.changes.forEach(function (c) { if (!seen[c.Change_ID]) ApiJobs_appendRow_(ss, 'ChangeLog', c); }); // ChangeLog FIRST: a crash after this line replays from it, never re-applies the payload
    res.writes.forEach(function (w) { ApiProp_upsert_(ss, w.tab, w.row, API_PROP_WINDOW_ROWS); }); // upserts by key: re-writing the same after-state is idempotent
    ApiJobs_writeRow_(ss, 'Proposals', 'Proposal_ID', res.next, API_JOBS_PROPOSAL_WINDOW_ROWS); // LAST: a crash before this line leaves the proposal pending and the repeat is idempotent
    return { data: { status: res.next.Status, rev: res.next.Rev, changes: res.changes.length }, bump: res.bumpVersion };
  });
  if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
  if (out.bump) Api_bumpVersion_(); // preferences / horizon targets changed: the next bootstrap must not serve the cached payload
  return out;
}

/** FN-13: decision accept|decline|defer; baseRev = the Rev the client saw in api_listProposals (stale -> STALE_REV, nothing written). opId = client idempotency key (8-64 chars), logged only. */
function api_decideProposal(opId, proposalId, decision, baseRev) {
  return guard(function () {
    if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    if (!/^[A-Za-z0-9_.:-]{1,64}$/.test(String(proposalId || ''))) return { err: { code: 'VALIDATION', msg: 'Vorschlags-ID ungültig.' } };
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
  return guard(function () {
    var ss = Api_ss_();
    var sh = ss.getSheetByName('Exercises');
    var rows = sh ? ApiJobs_readTable_(sh, Math.max(sh.getLastRow(), 1)).rows : [];
    var opts = rows.filter(function (/** @type {any} */ r) { return String(r.Mapping_Status || '') === 'mapped' && r.Exercise_ID; })
      .map(function (/** @type {any} */ r) { return { id: String(r.Exercise_ID), name: String(r.Name_DE || r.Name_Canonical || r.Exercise_ID) }; });
    opts.sort(function (a, b) { return a.name.localeCompare(b.name, 'de', { numeric: true }); });
    var muscles = ApiScreens_muscleGroups_(ss).map(function (/** @type {any} */ g) { return { id: String(g.Muscle), name: String(g.Name_DE || g.Muscle) }; });
    return { data: { options: opts.slice(0, 500), muscles: muscles } };
  }, 'exerciseOptions');
}

/**
 * D151b create-and-assign: "Neue Übung anlegen" from the plan card. Creates a catalogue exercise (Exercises row, Mapping_Status='mapped',
 * Created_By='user') plus one ExerciseMuscle row (primary role), and when `aliasFor` is given, immediately assigns the unmapped exercise to it
 * via ProposalCore.applyExerciseAlias. All under one lock, ChangeLog FIRST, idempotent by construction (new ids). opId logged only.
 * Response data: {ok, exerciseId, aliased}.
 */
function api_createExercise(opId, name, muscle, aliasFor) {
  return guard(function () {
    if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    var nm = ApiCore.safeText(String(name || '').trim(), 64);
    if (!nm) return { err: { code: 'VALIDATION', msg: 'Name der Übung fehlt.' } };
    var ss = Api_ss_();
    var muscles = ApiScreens_muscleGroups_(ss).map(function (/** @type {any} */ g) { return String(g.Muscle); });
    if (muscles.indexOf(String(muscle || '')) < 0) return { err: { code: 'VALIDATION', msg: 'Muskelgruppe unbekannt.' } };
    if (aliasFor != null && String(aliasFor) !== '' && !/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(aliasFor))) return { err: { code: 'VALIDATION', msg: 'Übungs-ID zum Zuordnen ungültig.' } }; // P21: kein führendes Formelzeichen; Umlaute erlaubt (EX_...körper)
    var out = ApiJobs_withLock_(function () {
      var now = new Date();
      var nowIso = now.toISOString();
      var ctx = ApiProp_context_(ss, 'create-' + String(opId));
      var exId = ctx.newId('EX');
      /** @type {any[]} */ var writes = [
        { tab: 'Exercises', mode: 'append', row: { Exercise_ID: exId, Name_Canonical: nm, Name_DE: nm, Equipment_Type: '', Gym_Bound: '', Assisted_OK: '', Is_Anchor: '', Has_E1rm: '', Rep_Min: '', Rep_Max: '', Plate_Step_Kg: '', Unilateral: '', Superset_Eligible: '', Stretch_Variant: '', Mapping_Status: 'mapped', Mapping_Candidate: '', Typed_As: '', Created_At: nowIso.slice(0, 10), Created_By: 'user', Movement_Pattern: '', Rev: 1 } },
        { tab: 'ExerciseMuscle', mode: 'append', row: { Exercise_ID: exId, Muscle: String(muscle), Role: 'primary', Confirmed_At: nowIso, Rev: 1 } }
      ];
      /** @type {any[]} */ var changes = [
        { Change_ID: ctx.newId('CH'), Ts: nowIso, Entity: 'exercise', Entity_ID: exId, Action: 'create', Before_Json: '', After_Json: JSON.stringify({ Exercise_ID: exId, Name_DE: nm, Mapping_Status: 'mapped' }), Source: 'user', Proposal_ID: '', Reason: 'Neue Übung angelegt: ' + nm }
      ];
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
      changes.forEach(function (c) { ApiJobs_appendRow_(ss, 'ChangeLog', c); }); // ChangeLog FIRST: crash replay is idempotent
      writes.forEach(function (w) { ApiProp_upsert_(ss, w.tab, w.row, API_PROP_WINDOW_ROWS); });
      return { data: { ok: true, exerciseId: exId, aliased: aliased }, bump: true };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.bump) Api_bumpVersion_(); // exercise map changed: the next bootstrap must not serve the cached payload
    Api_log_('INFO', 'createExercise', nm + ' [' + String(muscle) + ']' + (aliasFor ? ' -> alias ' + String(aliasFor) : ''), { exerciseId: String(out.data && out.data.exerciseId || '') });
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
  return guard(function () {
    if (!/^[A-Za-z0-9_.:-]{8,64}$/.test(String(opId || ''))) return { err: { code: 'VALIDATION', msg: 'opId fehlt oder ist ungültig.' } };
    if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(exerciseId || ''))) return { err: { code: 'VALIDATION', msg: 'Übungs-ID ungültig.' } }; // P21: kein führendes Formelzeichen; plan-seitige IDs dürfen Umlaute tragen (EX_...körper)
    if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(String(candidateId || ''))) return { err: { code: 'VALIDATION', msg: 'Kandidaten-ID ungültig.' } };
    var ss = Api_ss_();
    var out = ApiJobs_withLock_(function () {
      var ctx = ApiProp_context_(ss, 'assign-' + String(opId));
      // the client sends the plan-side id of the unmapped exercise; map it to the unmapped Exercises row (by row id, else by candidate/typed-as)
      var exRow = null;
      (ctx.exercises || []).forEach(function (/** @type {any} */ r) { if (String(r.Exercise_ID) === String(exerciseId)) exRow = r; });
      if (!exRow) (ctx.exercises || []).forEach(function (/** @type {any} */ r) {
        if (exRow) return;
        if (String(r.Mapping_Status || '') === 'unmapped' && (String(r.Mapping_Candidate || '') === String(exerciseId) || String(r.Typed_As || '').toLowerCase() === String(exerciseId).toLowerCase())) exRow = r;
      });
      if (!exRow) return { err: { code: 'VALIDATION', msg: 'Zuordnung: Übung ' + String(exerciseId) + ' existiert nicht im Katalog (' + (ctx.exercises || []).length + ' geladen).' } };
      exerciseId = String(exRow.Exercise_ID);
      var known = {}; (ctx.exercises || []).forEach(function (/** @type {any} */ r) { known[String(r.Exercise_ID)] = true; });
      if (!known[String(candidateId)]) return { err: { code: 'VALIDATION', msg: 'Zuordnung: Ziel ' + String(candidateId) + ' existiert nicht im Katalog (' + Object.keys(known).length + ' geladen).' } };
      var res = ProposalCore.applyExerciseAlias({ exerciseId: exerciseId, candidateId: String(candidateId) }, ctx, { nowIso: new Date().toISOString() }, 'assign-' + String(opId));
      if (res.err) return { err: res.err };
      res.changes.forEach(function (c) { ApiJobs_appendRow_(ss, 'ChangeLog', c); }); // ChangeLog FIRST: crash replay is idempotent
      res.writes.forEach(function (w) { ApiProp_upsert_(ss, w.tab, w.row, API_PROP_WINDOW_ROWS); });
      return { data: { ok: true, exerciseId: String(exerciseId), candidateId: String(candidateId) }, bump: res.writes.length > 0 };
    });
    if (out.busy) return { err: { code: 'LOCK_BUSY' }, retryable: true };
    if (out.err) return { err: out.err };
    if (out.bump) Api_bumpVersion_(); // exercise map changed: the next bootstrap must not serve the cached payload
    Api_log_('INFO', 'assignExercise', String(exerciseId) + ' -> ' + String(candidateId), { exerciseId: String(exerciseId), candidateId: String(candidateId) });
    return { data: out.data };
  }, 'assignExercise');
}
