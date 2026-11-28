// @ts-check
'use strict';
/**
 * FN-13 decideProposal core (05 FN-13, E-overview step 0, D131/D134). PURE: no Sheet, no clock, no lock; Api_proposals.gs does the I/O under ONE script lock and
 * executes the returned plan. `decide` re-validates the apply payload (never trusts the stored draft), returns the rows to write and the ChangeLog rows.
 * Kinds without an apply target are refused on accept (APPLY_UNAVAILABLE), never silently marked accepted; decline/defer work for every kind.
 * Global `ProposalCore` (build.mjs ships server/*_core.js as ProposalCore.gs).
 */
var ProposalCore = (function () {
  var KINDS = ['daily_plan', 'horizon', 'deload', 'principle_param', 'principle_text', 'principle_logic', 'exercise_alias', 'report', 'preference', 'session_edit', 'review_finding'];
  var STATUSES = ['pending', 'accepted', 'declined', 'deferred', 'accepted_needs_release'];
  var SESSION_TYPES = ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'Other'];
  var PREF_ENUMS = {
    Priority: ['hard', 'soft'],
    Scope_Type: ['global', 'exercise', 'superset', 'muscle', 'week_count', 'session_type'],
    Rule_Type: ['exclude', 'require', 'pairing', 'order', 'cap', 'ui', 'note']
  };
  var DECISIONS = { accept: 'accepted', decline: 'declined', defer: 'deferred' };
  var DEFAULT_SESSION_CAP = 11; // Prinzip 1: <= ~11 fractional sets per group and session
  var DEFAULT_WEEK_MAX = 20;    // acceptable corridor maximum (10-20); the target corridor 12-16 is the planner's job, the apply guard only blocks the hard edge
  var HORIZON_MAX_CHANGES = 20;

  /** Formula guard: single copy in ApiCore.safeText (global in Apps Script, required in Node). @param {any} v @param {number} max @returns {string} */
  function safeText(v, max) { var g = /** @type {any} */ (globalThis); var core = g.ApiCore || /** @type {any} */ (require)('./api_core.js'); return core.safeText(v, max); }
  /** @param {string} code @param {string} msg */
  function err(code, msg) { return { err: { code: code, msg: msg } }; }
  /** Same truthy rule as the rest of the codebase (plan_core/agents_core/llm_core/Api_isTrue_): bool cells arrive as boolean, CSV seeds as 'TRUE'. @param {any} v */
  function isTrue_(v) { return v === true || /^(true|yes|ja|1)$/i.test(String(v == null ? '' : v).trim()); }
  /** @param {any} v @returns {boolean} */
  function isIsoDate(v) { return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v + 'T00:00:00Z')); }
  /** @param {string} iso @returns {boolean} */
  function isFriday(iso) { return new Date(iso + 'T00:00:00Z').getUTCDay() === 5; }
  /** @param {any} v @returns {number} */
  function revOf(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  /** D159: the planner stores its LLM answer under `payload.plan` ({plan:{sessions:[...]}}); older/other rows carry it at the top level. @param {any} payload @returns {any} the part with `sessions` */
  function planOf(payload) { return payload && payload.plan && typeof payload.plan === 'object' && Array.isArray(payload.plan.sessions) ? payload.plan : payload; }
  /** D160: readable name from a plan-side id: EX_kurzhantel_seitheben_hinter_dem_koerper -> "kurzhantel seitheben hinter dem koerper". @param {string} id @returns {string} */
  function idToName(id) { return String(id || '').replace(/^EX_/, '').replace(/_/g, ' ').trim() || String(id || ''); }

  /**
   * One write step: mode 'append' (new row) or 'update' (row with row[keyCol] rewritten, caller holds the lock). Row cells are plain strings/numbers.
   * @typedef {{tab:string, mode:'append'|'update', keyCol?:string, row:any}} Write
   */

  /** @param {any} ctx @param {string} prefix @returns {string} */
  function newId(ctx, prefix) { return ctx.newId(prefix); }

  /** ChangeLog row (TAB-18) of an applied proposal. @param {any} ctx @param {any} req @param {string} proposalId @param {string} entity @param {string} entityId @param {string} action @param {any} before @param {any} after */
  function change(ctx, req, proposalId, entity, entityId, action, before, after) {
    return { Change_ID: newId(ctx, 'CH'), Ts: req.nowIso, Entity: entity, Entity_ID: String(entityId), Action: action, Before_Json: before == null ? '' : JSON.stringify(before), After_Json: after == null ? '' : JSON.stringify(after), Source: 'proposal', Proposal_ID: proposalId, Reason: 'Vorschlag ' + proposalId + ' übernommen' };
  }

  /** @param {any} rule payload rule @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}} */
  function applyPreference(rule, ctx, req, proposalId) {
    if (!rule || typeof rule !== 'object') return err('VALIDATION', 'Regel fehlt im Vorschlag.');
    for (var k in PREF_ENUMS) if (PREF_ENUMS[/** @type {'Priority'|'Scope_Type'|'Rule_Type'} */ (k)].indexOf(String(rule[k])) < 0) return err('VALIDATION', 'Regel: Feld ' + k + ' ist ungültig.');
    var text = safeText(rule.Text_DE, 300);
    if (!text) return err('VALIDATION', 'Regel: Text fehlt.');
    var scopeValue = safeText(rule.Scope_Value == null ? '' : rule.Scope_Value, 100);
    if (scopeValue.charAt(0) === "'") return err('VALIDATION', 'Regel: Bereich enthält ein unzulässiges Zeichen am Anfang.'); // ids/scopes never start with = + - @
    var ruleJson = '';
    if (rule.Rule_Json != null && rule.Rule_Json !== '') {
      if (typeof rule.Rule_Json === 'string') { try { JSON.parse(rule.Rule_Json); } catch { return err('VALIDATION', 'Regel: Rule_Json ist kein gültiges JSON.'); } ruleJson = rule.Rule_Json; }
      else ruleJson = JSON.stringify(rule.Rule_Json);
      if (ruleJson.length > 2000) return err('VALIDATION', 'Regel: Rule_Json ist zu lang.');
    }
    var supersedes = rule.Supersedes ? String(rule.Supersedes) : '';
    /** @type {any} */ var old = null;
    if (supersedes) {
      (ctx.preferences || []).forEach(function (/** @type {any} */ p) { if (String(p.Rule_ID) === supersedes) old = p; });
      if (!old) return err('VALIDATION', 'Regel: die zu ersetzende Regel ' + safeText(supersedes, 40) + ' existiert nicht.');
      // review step 0 finding 6: only an ACTIVE row may be superseded (an inactive/already superseded rule must not be superseded again)
      // bool cells read back as boolean true from the live sheet, so use the codebase-wide truthy rule (same as plan_core/agents_core/llm_core/Api_isTrue_)
      if (!isTrue_(old.Active)) return err('VALIDATION', 'Regel: die zu ersetzende Regel ' + safeText(supersedes, 40) + ' ist nicht aktiv (Active=' + safeText(old.Active, 10) + ').');
    }
    var id = newId(ctx, 'PR');
    /** @type {any} */ var created = { Rule_ID: id, Priority: String(rule.Priority), Scope_Type: String(rule.Scope_Type), Scope_Value: scopeValue, Rule_Type: String(rule.Rule_Type), Rule_Json: ruleJson, Text_DE: text, Stated_On: req.nowIso.slice(0, 10), Source: 'proposal', Active: 'TRUE', Supersedes: supersedes, Rev: 1 };
    /** @type {Write[]} */ var writes = [{ tab: 'Preferences', mode: 'append', row: created }];
    var changes = [change(ctx, req, proposalId, 'preference', id, 'create', null, created)];
    if (old) {
      var deact = Object.assign({}, old, { Active: 'FALSE', Rev: revOf(old.Rev) + 1 });
      writes.push({ tab: 'Preferences', mode: 'update', keyCol: 'Rule_ID', row: deact });
      changes.push(change(ctx, req, proposalId, 'preference', supersedes, 'deactivate', old, deact));
    }
    return { writes: writes, changes: changes };
  }

  /**
   * HorizonTargets edits (TAB-34): each change {weekStart (Friday), sessionType, muscle, target | delta}. All-or-nothing: every change validated, then the WEEK SUM per
   * muscle is checked against caps[muscle] (e.g. calves 8) or the week maximum, so one adjusted session cannot push the week out of the corridor (pitfall "Tagesweise Drift").
   * @param {any} changesIn @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyHorizon(changesIn, ctx, req, proposalId) {
    if (!Array.isArray(changesIn) || !changesIn.length) return err('VALIDATION', 'Keine Änderungen im Vorschlag.');
    if (changesIn.length > HORIZON_MAX_CHANGES) return err('VALIDATION', 'Zu viele Änderungen in einem Vorschlag.');
    var params = ctx.params || {};
    var sessionCap = typeof params.session_cap === 'number' ? params.session_cap : DEFAULT_SESSION_CAP;
    var weekMax = typeof params.week_max === 'number' ? params.week_max : DEFAULT_WEEK_MAX;
    var caps = ctx.caps || {};
    var muscles = ctx.validMuscles || [];
    /** @type {Record<string, any>} */ var table = {};
    /** @param {any} r @returns {string} */
    var key = function (r) { return [r.Week_Start, r.Session_Type, r.Muscle].join('|'); };
    (ctx.horizonTargets || []).forEach(function (/** @type {any} */ r) { table[key(r)] = { exists: true, row: r, target: Number(r.Target_Sets) }; });
    /** @type {Record<string, {before:any, after:any, isNew:boolean, base:any}>} */ var edits = {};
    for (var i = 0; i < changesIn.length; i++) {
      var c = changesIn[i] || {};
      if (!isIsoDate(c.weekStart) || !isFriday(c.weekStart)) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Wochenbeginn muss ein Freitag sein.');
      if (SESSION_TYPES.indexOf(String(c.sessionType)) < 0) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Einheitentyp ungültig.');
      if (muscles.indexOf(String(c.muscle)) < 0) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Muskelgruppe unbekannt.');
      var k = [c.weekStart, c.sessionType, c.muscle].join('|');
      var cur = table[k];
      /** @type {number} */ var target;
      if (typeof c.target === 'number') target = c.target;
      else if (typeof c.delta === 'number' && cur) target = cur.target + c.delta;
      else return err('VALIDATION', 'Änderung ' + (i + 1) + ': Zielwert muss eine Zahl sein (bei Delta muss die Zeile existieren).');
      if (!isFinite(target) || target < 0 || target > sessionCap) return err('VALIDATION', 'Änderung ' + (i + 1) + ': Sätze je Einheit müssen zwischen 0 und ' + sessionCap + ' liegen.');
      target = Math.round(target * 2) / 2;
      if (edits[k]) return err('VALIDATION', 'Änderung ' + (i + 1) + ': dieselbe Zeile doppelt.');
      edits[k] = { before: cur ? cur.row : null, after: null, isNew: !cur, base: { Week_Start: c.weekStart, Session_Type: c.sessionType, Muscle: c.muscle, target: target } };
    }
    // Week-sum check ONLY over the (week, muscle) pairs this proposal touches (review step 0 finding 2: one over-limit week must not block unrelated proposals).
    /** @type {Record<string, boolean>} */ var touched = {};
    Object.keys(edits).forEach(function (k2) { var b = edits[k2].base; touched[b.Week_Start + '|' + b.Muscle] = true; });
    for (var wk in touched) {
      var muscle = wk.split('|')[1];
      var sum = 0;
      Object.keys(table).forEach(function (k2) { var r = table[k2].row; if (r.Week_Start + '|' + r.Muscle === wk) sum += (edits[k2] ? edits[k2].base.target : Number(r.Target_Sets)); });
      Object.keys(edits).forEach(function (k2) { var b = edits[k2].base; if (!table[k2] && b.Week_Start + '|' + b.Muscle === wk) sum += b.target; });
      var limit = typeof caps[muscle] === 'number' ? caps[muscle] : weekMax;
      if (sum > limit) return err('VALIDATION', 'Die Woche ' + wk.split('|')[0] + ' hätte ' + sum + ' Sätze für ' + muscle + ' (Grenze ' + limit + ').');
    }
    /** @type {Write[]} */ var writes = [];
    /** @type {any[]} */ var changes = [];
    Object.keys(edits).forEach(function (k2) {
      var e = edits[k2]; var b = e.base;
      var after = { Week_Start: b.Week_Start, Session_Type: b.Session_Type, Muscle: b.Muscle, Target_Sets: b.target, Notes: e.before ? String(e.before.Notes || '') : '', Rev: e.before ? revOf(e.before.Rev) + 1 : 1 };
      writes.push({ tab: 'HorizonTargets', mode: e.isNew ? 'append' : 'update', keyCol: 'Week_Start|Session_Type|Muscle', row: after });
      changes.push(change(ctx, req, proposalId, 'horizon', k2, e.isNew ? 'create' : 'update', e.before, after));
    });
    return { writes: writes, changes: changes };
  }

  /**
   * D151 exercise mapping confirm: the unmapped Exercises row becomes Mapping_Status 'mapped' with the candidate as Mapping_Candidate,
   * plus one ExerciseAlias row (dedup by normalized Alias_Norm). All-or-nothing; re-validated at accept time (never trusts the stored draft).
   * @param {any} payload {exerciseId, candidateId, alias}
   * @param {any} ctx needs exercises (full tab read) and aliases (ExerciseAlias rows)
   * @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyExerciseAlias(payload, ctx, req, proposalId) {
    var exerciseId = String(payload && payload.exerciseId || '').trim();
    var candidateId = String(payload && payload.candidateId || '').trim();
    if (!exerciseId || !candidateId) return err('APPLY_UNAVAILABLE', 'Dieser Vorschlag enthält keine Zuordnung (Übung/Ziel fehlen).');
    if (exerciseId === candidateId) return err('VALIDATION', 'Zuordnung: Übung und Ziel sind identisch.');
    var alias = safeText(payload && payload.alias, 100) || exerciseId;
    if (/^[=+\-@]/.test(alias)) return err('VALIDATION', 'Zuordnung: Alias enthält ein unzulässiges Zeichen am Anfang.');
    /** @type {Record<string, any>} */ var exById = {};
    (ctx.exercises || []).forEach(function (/** @type {any} */ r) { exById[String(r.Exercise_ID)] = r; });
    var ex = exById[exerciseId];
    var cand = exById[candidateId];
    if (!cand) return err('VALIDATION', 'Zuordnung: Ziel ' + candidateId + ' existiert nicht im Katalog.');
    var mapped = function (/** @type {any} */ r) { var s = String(r.Mapping_Status == null ? '' : r.Mapping_Status); return s === '' || s === 'mapped'; };
    if (!mapped(cand)) return err('VALIDATION', 'Zuordnung: Ziel ' + candidateId + ' ist selbst nicht freigegeben (Mapping_Status=' + safeText(cand.Mapping_Status, 20) + ').');
    /** @type {Write[]} */ var writes = [];
    /** @type {any[]} */ var changes = [];
    /** @type {any} */ var after;
    if (!ex) {
      if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(exerciseId)) return err('VALIDATION', 'Zuordnung: Übungs-ID ungültig (kein führendes Formelzeichen, max. 64 Zeichen).'); // P21, same rule as applyDailyPlan
      // D160: the plan invented an id that never got an Exercises row (unmapped_exercise warning) — create it now, directly mapped.
      // The id itself stays the readable name (EX_kurzhantel_... -> "kurzhantel ..."), Typed_As keeps the plan-side id for later lookups.
      after = { Exercise_ID: exerciseId, Name_Canonical: safeText(idToName(exerciseId), 64), Name_DE: safeText(idToName(exerciseId), 64), Typed_As: safeText(exerciseId, 64),
        Mapping_Status: 'mapped', Mapping_Candidate: candidateId, Created_At: String(req.nowIso || '').slice(0, 10), Created_By: 'user', Rev: 1 };
      writes.push({ tab: 'Exercises', mode: 'append', row: after });
      changes.push(change(ctx, req, proposalId, 'exercise', exerciseId, 'create', null, after));
    } else {
      if (mapped(ex)) return err('VALIDATION', 'Zuordnung: Übung ' + exerciseId + ' ist bereits zugeordnet.');
      after = Object.assign({}, ex, { Mapping_Status: 'mapped', Mapping_Candidate: candidateId, Rev: revOf(ex.Rev) + 1 });
      writes.push({ tab: 'Exercises', mode: 'update', keyCol: 'Exercise_ID', row: after });
      changes.push(change(ctx, req, proposalId, 'exercise', exerciseId, 'map', ex, after));
    }
    var norm = alias.toLowerCase().replace(/\s+/g, ' ').trim();
    var haveAlias = (ctx.aliases || []).some(function (/** @type {any} */ a) { return String(a.Alias_Norm || '').toLowerCase().replace(/\s+/g, ' ').trim() === norm; });
    if (!haveAlias) {
      var arow = { Alias_Norm: safeText(alias, 100), Exercise_ID: candidateId, Source: 'user', Created_At: req.nowIso, Rev: 1 };
      writes.push({ tab: 'ExerciseAlias', mode: 'append', row: arow });
      changes.push(change(ctx, req, proposalId, 'exercise_alias', norm, 'create', null, arow));
    }
    return { writes: writes, changes: changes };
  }

  /** @param {any} payload @param {any} ctx @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}} */
  function applyFinding(payload, ctx, req, proposalId) {
    var sc = payload && payload.suggested_change;
    var t = sc && typeof sc === 'object' ? String(sc.type) : 'none';
    if (t === 'none' || t === 'calibration_note') return { writes: [], changes: [] }; // acknowledged, nothing to write (calibration is information, never progression input)
    if (t === 'horizon_adjust') return applyHorizon(sc.changes, ctx, req, proposalId);
    if (t === 'preference') return applyPreference(sc.rule, ctx, req, proposalId);
    return err('VALIDATION', 'Unbekannte Änderungsart im Befund.');
  }

  /**
   * D-plan apply: "Tagesplan übernehmen" writes the proposed session as a dated PlanSessions template (same Date), so the next planDay/bootstrap for
   * that date picks exactly this plan (pickTemplate prefers the newest Date). Rows are re-validated against the catalogue: an unmapped exercise is
   * refused here (the user must assign it first — see applyExerciseAlias).
   * @param {any} payload daily_plan payload {sessions:[{date,type,gym,rows:[{exercise_id,sets,reps,target_rir,rest_s,superset_with,role,note}]}]}
   * @param {any} ctx needs exercises (full tab) and newId @param {any} req @param {string} proposalId @returns {{writes:Write[], changes:any[]}|{err:{code:string,msg:string}}}
   */
  function applyDailyPlan(payload, ctx, req, proposalId) {
    var s = payload && Array.isArray(payload.sessions) ? payload.sessions[0] : null;
    if (!s) return err('VALIDATION', 'Tagesplan: keine Sitzung im Vorschlag.');
    if (!isIsoDate(s.date)) return err('VALIDATION', 'Tagesplan: ungültiges Datum.');
    if (SESSION_TYPES.map(function (/** @type {string} */ t) { return t.toLowerCase(); }).indexOf(String(s.type || '').toLowerCase()) < 0) return err('VALIDATION', 'Tagesplan: unbekannter Einheitentyp.');
    if (!Array.isArray(s.rows) || !s.rows.length || s.rows.length > 14) return err('VALIDATION', 'Tagesplan: 1-14 Übungen erwartet.');
    /** @type {Record<string, any>} */ var cat = {};
    (ctx.exercises || []).forEach(function (/** @type {any} */ e) { cat[String(e.Exercise_ID)] = e; });
    /** @type {Write[]} */ var writes = [];
    for (var i = 0; i < s.rows.length; i++) {
      var r = s.rows[i];
      var exId = String(r.exercise_id || '').trim();
      if (!/^[\p{L}\p{N}_:.][\p{L}\p{N}_.:-]{0,63}$/u.test(exId)) return err('VALIDATION', 'Tagesplan: ungültige Übungs-ID in Zeile ' + (i + 1) + '.'); // P21: kein führendes Formelzeichen; plan-seitige IDs dürfen Umlaute tragen (EX_...körper)
      var ex = cat[exId];
      if (!ex) return err('VALIDATION', 'Tagesplan: Übung ' + exId + ' ist nicht im Katalog.');
      if (String(ex.Mapping_Status || '') !== 'mapped') return err('VALIDATION', 'Tagesplan: Übung ' + (ex.Name_DE || ex.Name_Canonical || exId) + ' ist noch nicht zugeordnet — bitte zuerst zuordnen.');
      var sets = Number(r.sets);
      if (!Number.isInteger(sets) || sets < 1 || sets > 8) return err('VALIDATION', 'Tagesplan: Satzzahl in Zeile ' + (i + 1) + ' ist ungültig.');
      var reps = String(r.reps || '').trim();
      var repParts = reps.split('-');
      var row = {
        Date: String(s.date), Session_Type: String(s.type), Gym_ID: safeText(s.gym || '', 64), Horizon_ID: '',
        Pos: i + 1, Exercise_ID: exId, Sets: sets,
        Superset_Group: safeText(r.superset_with || '', 24), Rep_Min: repParts[0] ? safeText(repParts[0], 12) : '', Rep_Max: repParts[1] ? safeText(repParts[1], 12) : (repParts[0] ? safeText(repParts[0], 12) : ''),
        Structure: 'straight', Target_RIR: safeText(r.target_rir || '', 8), Rest_s: Math.min(600, Math.max(0, Number(r.rest_s) || 0)),
        Notes: safeText((r.role ? r.role + ': ' : '') + (r.note || ''), 160), Cue: ''
      };
      writes.push({ tab: 'PlanSessions', mode: 'append', row: row });
    }
    var changes = [change(ctx, req, proposalId, 'plan', String(s.date), 'create', null, { date: String(s.date), type: String(s.type), rows: writes.map(function (/** @type {any} */ w) { return w.row; }) })];
    return { writes: writes, changes: changes };
  }

  /**
   * Crash replay: rebuild the write steps from the ChangeLog rows this proposal already produced (After_Json = the exact after-state the first
   * attempt computed). The payload is NOT applied again: a delta edit would double-apply and a Rev bump would bump twice (review step 0 finding 3).
   * @param {any[]} prior ChangeLog rows with Source 'proposal' and this Proposal_ID @returns {Write[]}
   */
  function replayWrites(prior) {
    /** @type {Write[]} */ var out = [];
    prior.forEach(function (/** @type {any} */ c) {
      /** @type {any} */ var r; try { r = JSON.parse(String(c.After_Json || '')); } catch { return; }
      if (!r || typeof r !== 'object') return;
      if (c.Entity === 'horizon') out.push({ tab: 'HorizonTargets', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Week_Start|Session_Type|Muscle', row: r });
      else if (c.Entity === 'preference') out.push({ tab: 'Preferences', mode: String(c.Action) === 'create' ? 'append' : 'update', keyCol: 'Rule_ID', row: r });
      else if (c.Entity === 'exercise') out.push({ tab: 'Exercises', mode: 'update', keyCol: 'Exercise_ID', row: r });
      else if (c.Entity === 'exercise_alias') out.push({ tab: 'ExerciseAlias', mode: 'append', row: r });
      else if (c.Entity === 'plan' && r && Array.isArray(r.rows)) r.rows.forEach(function (/** @type {any} */ pr) { out.push({ tab: 'PlanSessions', mode: 'append', row: pr }); });
    });
    return out;
  }

  /**
   * @param {any} row Proposals row (object, strings) or null
   * @param {{decision:string, baseRev:any, nowIso:string}} req
   * @param {{preferences?:any[], horizonTargets?:any[], changeLog?:any[], validMuscles?:string[], caps?:Record<string,number>, params?:any, newId:(prefix:string)=>string}} ctx
   * @returns {{err:{code:string,msg:string}}|{duplicate:true, status:string}|{ok:true, next:any, writes:Write[], changes:any[], bumpVersion:boolean}}
   */
  function decide(row, req, ctx) {
    if (!row) return err('NOT_FOUND', 'Vorschlag nicht gefunden.');
    var status = Object.prototype.hasOwnProperty.call(DECISIONS, req.decision) ? /** @type {Record<string,string>} */ (DECISIONS)[req.decision] : '';
    if (!status) return err('VALIDATION', 'Entscheidung muss übernehmen, später oder verwerfen sein.');
    var kind = String(row.Kind);
    var cur = String(row.Status);
    var want = status;
    if (kind === 'principle_logic' && req.decision === 'accept') want = 'accepted_needs_release';
    if (cur === want || (cur === 'accepted_needs_release' && req.decision === 'accept')) return { duplicate: true, status: cur }; // replay of the same decision (lost response): acked, no second apply
    if (cur !== 'pending' && cur !== 'deferred') return err('CONFLICT', 'Dieser Vorschlag wurde bereits entschieden (' + cur + ').');
    var baseRev = typeof req.baseRev === 'number' ? req.baseRev : (typeof req.baseRev === 'string' && /^\d+$/.test(req.baseRev) ? Number(req.baseRev) : NaN);
    if (!Number.isInteger(baseRev)) return err('VALIDATION', 'baseRev fehlt oder ist ungültig.');
    if (baseRev !== revOf(row.Rev)) return err('STALE_REV', 'Der Vorschlag wurde inzwischen geändert. Bitte neu laden.');
    /** @type {Write[]} */ var writes = [];
    /** @type {any[]} */ var changes = [];
    /** @type {any[]} */ var prior = []; // ChangeLog rows this proposal already produced (crash replay, finding 3)
    if (req.decision === 'accept') {
      /** @type {any} */ var v; try { v = JSON.parse(String(row.Validation_Json || '{}')); } catch { v = null; }
      if (v && v.passed === false) return err('VALIDATION', 'Der Vorschlag hat die Prüfung nicht bestanden und lässt sich nicht übernehmen.');
      // review step 0 finding 1: a reviewer reject / offered=false must be enforced HERE, not only by hiding the inbox button
      var rv = v && typeof v === 'object' ? v.review : null;
      if (rv && (String(rv.verdict) === 'reject' || rv.offered === false)) return err('VALIDATION', 'Die Prüfung hat den Vorschlag abgelehnt und nicht zur Übernahme freigegeben.');
      /** @type {any} */ var payload;
      try { payload = JSON.parse(String(row.Payload_Json || '{}')); } catch { return err('VALIDATION', 'Vorschlagsdaten sind kein gültiges JSON.'); }
      var id = String(row.Proposal_ID);
      prior = (ctx.changeLog || []).filter(function (/** @type {any} */ r) { return String(r.Proposal_ID) === id && String(r.Source) === 'proposal'; });
      /** @type {any} */ var plan;
      if (prior.length) plan = { writes: replayWrites(prior), changes: [] }; // crash replay: ChangeLog rows exist, the apply already ran once
      else if (kind === 'preference') plan = applyPreference(payload.rule, ctx, req, id);
      else if (kind === 'review_finding') plan = applyFinding(payload, ctx, req, id);
      else if (kind === 'horizon' && payload && Array.isArray(payload.changes)) plan = applyHorizon(payload.changes, ctx, req, id);
      else if (kind === 'session_edit') return err('APPLY_UNAVAILABLE', 'Sitzungsänderungen werden direkt vom Client übernommen; eine serverseitige Übernahme ist noch nicht angebunden.'); // review step 0 finding 5: refuse, never a bare status write
      else if (kind === 'exercise_alias') plan = applyExerciseAlias(payload, ctx, req, id); // D151
      else if (kind === 'daily_plan') plan = applyDailyPlan(planOf(payload), ctx, req, id); // D-plan (D159: sessions live under payload.plan); write the session as a dated PlanSessions template
      else if (kind === 'principle_logic') plan = { writes: [], changes: [] };
      else return err('APPLY_UNAVAILABLE', 'Dieser Vorschlagstyp lässt sich noch nicht in der App übernehmen.');
      if (plan.err) return plan;
      writes = plan.writes; changes = plan.changes;
    }
    var next = Object.assign({}, row, { Status: want, Decided_At: req.nowIso, Rev: revOf(row.Rev) + 1, Applied_Change_ID: changes.length ? changes[0].Change_ID : (prior.length ? prior[0].Change_ID : String(row.Applied_Change_ID || '')) });
    return { ok: true, next: next, writes: writes, changes: changes, bumpVersion: writes.length > 0 };
  }

  /**
   * Decisions the inbox may offer for a proposal row (UI source of truth, so a button never leads to APPLY_UNAVAILABLE): report = none (read-only);
   * kinds `decide` can apply = accept/defer/decline; everything else = decline only. A failed validation never offers accept. `session_edit` waits for the client applier (E-2.2).
   * @param {any} row Proposals row @returns {string[]}
   */
  function decisionsFor(row) {
    var kind = String(row.Kind);
    if (kind === 'report') return [];
    /** @type {any} */ var payload;
    try { payload = JSON.parse(String(row.Payload_Json || '{}')) || {}; } catch { payload = {}; }
    /** @type {any} */ var v; try { v = JSON.parse(String(row.Validation_Json || '{}')); } catch { v = null; }
    var pl = planOf(payload);
    var planOk = Array.isArray(pl.sessions) && !!pl.sessions[0] && isIsoDate(pl.sessions[0].date) && Array.isArray(pl.sessions[0].rows) && !!pl.sessions[0].rows.length;
    var applicable = kind === 'preference' || kind === 'review_finding' || (kind === 'daily_plan' && planOk) || (kind === 'horizon' && Array.isArray(payload.changes)) ||
      (kind === 'exercise_alias' && !!payload && typeof payload.exerciseId === 'string' && !!payload.exerciseId.trim() && typeof payload.candidateId === 'string' && !!payload.candidateId.trim() && payload.candidateId !== payload.exerciseId); // D151 + D-plan accept
    var offered = !(v && v.review && (String(v.review.verdict) === 'reject' || v.review.offered === false)); // mirrors decide(): a reviewer reject never offers accept
    if (applicable) return (v && v.passed === false) || !offered ? ['defer', 'decline'] : ['accept', 'defer', 'decline'];
    if (kind === 'session_edit') return ['defer', 'decline'];
    return ['decline'];
  }

  return { KINDS: KINDS, STATUSES: STATUSES, SESSION_TYPES: SESSION_TYPES, PREF_ENUMS: PREF_ENUMS, decide: decide, decisionsFor: decisionsFor, applyExerciseAlias: applyExerciseAlias };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = ProposalCore;
