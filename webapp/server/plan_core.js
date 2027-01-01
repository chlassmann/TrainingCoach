// @ts-check
'use strict';
/**
 * MIG-35 server core of the plan generator (docs/webapp/09-plan-generator.md): PURE (no Sheet, no clock, no Apps Script globals).
 * Api_plan.gs does the I/O. Global `PlanCore` (build.mjs ships it as dist/PlanCore.gs).
 * Rules are injected via `input.rules` = { estimateMinutes, volumeWeek, validatePlan, weekOf } (the Apps Script adapter passes Rules.*);
 * under Node they default to ../rules/*.js.
 *
 * planDay(input, params) -> { ok, plan, proposals, estMin, weekAfter, validation, warnings, err? }
 *  - the exercises and sets of the day come from the week plan (`input.frozenWeek`, else `planWeek`); an unplanned day is planned
 *    alone without the exercises the rest of the week already holds;
 *  - availability filtered; unavailable -> `swap` proposals (never an exercise of another day of the week) or the exercise stays in the
 *    plan flagged `unavailable` (never silently dropped);
 *  - time fit: only PROPOSALS (1 iso into superset, 2 one set at a time from the group with the largest week buffer); applied only
 *    when the id is in `input.accepted`. The proposal chain is built as if all earlier steps were applied; `applied` marks accepted ones;
 *  - no applyReadiness, no loads (runner owns both).
 * `input.lowerMuscles` = muscle groups counted as lower body (region label and session type); Config `plan.lower_muscles`, never hard-coded.
 *
 * planWeek plans the week AS A WHOLE from the outlook training days with concrete catalogue exercises: exercises may repeat across
 * days of the week (never duplicated in the same session), open core-group volume first, unused and least recently used exercises
 * preferred, and planned session time utilized up to `time.util.min_ratio` (when configured in RuleParams) without exceeding caps or rest rules.
 * All pairing and superset rules come from `prefs` (Rule_Json: `in_superset:'dumbbell_only'`, `no_superset:true`, `neverWith:[...]`,
 * `Rule_Type:'pairing'` with `Rule_Json:{pair:[a,b]}`) and `gyms.Quirks` (clauses mentioning `not in superset` / `nicht im Supersatz`).
 */
var PlanCore = (function () {
  /** Session_Type enum value (TAB-11/12) the runner logs, derived from the muscles of the day's exercises. */
  var UNIT_ENUM = { upper: 'Upper', fullbody: 'FullBody', lower: 'Lower' };
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MAX_ALTERNATIVES = 3;
  var MAX_STEPS = 60;
  /**
   * P8: coarse movement pattern per Movement_Pattern tag (push / pull / squat / hinge = hip extension). Isolation tags (curls, raises, calf, core ...) are not
   * part of the weekly top-set minimum. Unknown tag = '' (no minimum for that exercise).
   * @type {Record<string,string>}
   */
  var COARSE_PATTERN = { horizontal_push: 'push', vertical_push: 'push', dip: 'push', horizontal_pull: 'pull', vertical_pull: 'pull',
    squat: 'squat', lunge: 'squat', hinge: 'hinge', hip_extension: 'hinge', back_extension: 'hinge' };
  /** @param {any} movementPattern Movement_Pattern tag @returns {string} push|pull|squat|hinge or '' */
  function coarsePattern(movementPattern) { return Object.prototype.hasOwnProperty.call(COARSE_PATTERN, String(movementPattern)) ? COARSE_PATTERN[String(movementPattern)] : ''; }

  /**
   * Normalizes any date-ish cell (ISO text, German dd.mm.yyyy text, Date object) to yyyy-mm-dd; '' when unparseable.
   * Horizon/plan rows may arrive raw (Date objects from Sheets, hand-typed German dates) — comparing them with a
   * plain String().slice(0,10) silently dropped whole weeks, so every date comparison here goes through this.
   * @param {any} v @returns {string}
   */
  function isoDay(v) {
    if (v != null && typeof v === 'object' && typeof v.getTime === 'function') {
      var d = new Date(v.getTime());
      var p = function (/** @type {number} */ n) { return (n < 10 ? '0' : '') + n; };
      return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    }
    var s = String(v == null ? '' : v).trim();
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return m[1] + '-' + (m[2].length < 2 ? '0' : '') + m[2] + '-' + (m[3].length < 2 ? '0' : '') + m[3];
    m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(s);
    if (m) return m[3] + '-' + (m[2].length < 2 ? '0' : '') + m[2] + '-' + (m[1].length < 2 ? '0' : '') + m[1];
    return '';
  }
  /** @param {any} v @returns {boolean} */
  function truthy(v) { return v === true || /^(true|yes|ja|1)$/i.test(String(v == null ? '' : v).trim()); }
  /** @param {any} v @returns {boolean} */
  function isNo(v) { return v === false || /^(false|no|nein|0)$/i.test(String(v == null ? '' : v).trim()); }
  /** @param {any} s @returns {string} */
  function words(s) { return ' ' + String(s == null ? '' : s).toLowerCase().replace(/^ex_/, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' '; }
  /** like words() but plural-tolerant (Leg curls = Leg Curl), only for equipment name matching. @param {any} s @returns {string} */
  function stemmed(s) { return ' ' + words(s).trim().split(' ').map(function (/** @type {string} */ w) { return w.length > 3 ? w.replace(/s$/, '') : w; }).join(' ') + ' '; }
  /** @param {number} n @returns {number} */
  function r2(n) { return Math.round(n * 100) / 100; }
  /** @param {number} n @returns {string} */
  function d2(n) { return String(r2(n)).replace('.', ','); }

  /** @param {string} iso @returns {string} */
  function weekdayOf(iso) { return WEEKDAYS[new Date(Date.parse(iso.slice(0, 10) + 'T00:00:00Z')).getUTCDay()]; }

  /** @param {any} input @returns {any} */
  function rulesOf(input) {
    if (input && input.rules) return input.rules;
    if (typeof require === 'function') {
      return { estimateMinutes: require('../rules/estimateMinutes').estimateMinutes, volumeWeek: require('../rules/volumeWeek').volumeWeek,
        validatePlan: require('../rules/validatePlan').validatePlan, weekOf: require('../rules/volumeWeek').weekOf };
    }
    throw new Error('PlanCore.planDay: input.rules (estimateMinutes, volumeWeek, validatePlan, weekOf) missing');
  }

  /** @param {any} p @returns {any} */
  function normPref(p) {
    var rj = p.Rule_Json;
    if (typeof rj === 'string') { try { rj = JSON.parse(rj); } catch { rj = null; } }
    return { Rule_ID: p.Rule_ID, Priority: p.Priority, Scope_Type: p.Scope_Type, Scope_Value: p.Scope_Value, Rule_Type: p.Rule_Type,
      Rule_Json: rj, Text_DE: p.Text_DE, Active: p.Active === undefined ? true : truthy(p.Active) };
  }

  /** @param {any} pref @param {any} ex catalogue entry @returns {boolean} */
  function inScope(pref, ex) {
    if (pref.Scope_Type === 'family') return ex.Family === pref.Scope_Value;
    return ex.id === pref.Scope_Value;
  }

  /**
   * Catalogue index: id -> { id, name, nameDE, eqType, unilateral, supersetEligible, direct, indirect, mapped, Family, row }.
   * Family is derived from family-scoped preferences (Exercises has no Family column): Scope_Value is a word-sequence of the id/name.
   * @param {any} input @param {any[]} prefs
   */
  function catalogue(input, prefs) {
    /** @type {Record<string, any>} */ var cat = {};
    (input.exercises || []).forEach(function (/** @type {any} */ r) {
      var id = String(r.Exercise_ID);
      var family = r.Family || null;
      if (!family) {
        prefs.forEach(function (/** @type {any} */ p) {
          if (family || p.Scope_Type !== 'family') return;
          if (words(id + ' ' + r.Name_Canonical).indexOf(words(String(p.Scope_Value).replace(/_/g, ' '))) >= 0) family = p.Scope_Value;
        });
      }
      cat[id] = { id: id, name: r.Name_DE || r.Name_Canonical || id, canon: r.Name_Canonical || id, eqType: String(r.Equipment_Type || '').toLowerCase(),
        unilateral: truthy(r.Unilateral), supersetEligible: !isNo(r.Superset_Eligible), gymBound: truthy(r.Gym_Bound), assisted: truthy(r.Assisted_OK), anchor: truthy(r.Is_Anchor),
        plateStep: Number(r.Plate_Step_Kg) || 0, direct: /** @type {string[]} */ ([]), indirect: /** @type {string[]} */ ([]),
        mapped: r.Mapping_Status === undefined || r.Mapping_Status === 'mapped', Family: family,
        movementPattern: r.Movement_Pattern ? String(r.Movement_Pattern) : '' };
    });
    (input.exerciseMuscle || []).forEach(function (/** @type {any} */ m) {
      var e = cat[String(m.Exercise_ID)];
      if (!e) return;
      if (m.Role === 'direct') e.direct.push(m.Muscle); else if (m.Role === 'indirect') e.indirect.push(m.Muscle);
    });
    return cat;
  }

  /**
   * Availability of one exercise at a gym. Blocked by: GymEquipment Present=no whose Generic_Name equals the Equipment_Type, the
   * Exercise_ID or is a whole-word part of the exercise name; Equipment_Class free_weight (no machine/cable) unless a Present=yes row
   * names the exercise; barbell squat without rack.
   * @param {any} ex @param {any} gym @param {any[]} gymEq @returns {{ok:boolean, why:string}}
   */
  function availability(ex, gym, gymEq) {
    var hay = stemmed(ex.id + ' ' + ex.canon + ' ' + ex.name);
    /** @param {any} row @returns {boolean} */
    function hit(row) {
      var g = String(row.Generic_Name || '').trim().toLowerCase();
      if (!g) return false;
      // a name-word hit only blocks fixed/heavy equipment: 'Leg Curl = no' means the machine, the cable variant (user 10.11.2026) stays possible
      var nameHit = hay.indexOf(stemmed(g)) >= 0 && (ex.eqType === 'machine' || ex.eqType === 'barbell' || !ex.eqType);
      return g === ex.eqType || g === ex.id.toLowerCase() || nameHit;
    }
    var rows = gymEq.filter(function (r) { return !gym || String(r.Gym_ID) === String(gym.Gym_ID); });
    var no = rows.filter(function (r) { return isNo(r.Present) && hit(r); })[0];
    if (no) return { ok: false, why: 'im Gym nicht vorhanden: ' + no.Generic_Name };
    var yes = rows.some(function (r) { return truthy(r.Present) && hit(r) && String(r.Generic_Name).trim().toLowerCase() !== ex.eqType; });
    if (gym && gym.Equipment_Class === 'free_weight' && (ex.eqType === 'machine' || ex.eqType === 'cable') && !yes) return { ok: false, why: 'Gym nur Freihanteln' };
    if (gym && ex.eqType === 'barbell' && hay.indexOf(' squat ') >= 0 && !truthy(gym.Has_Rack)) return { ok: false, why: 'kein Rack' };
    return { ok: true, why: '' };
  }

  /** @param {any} tag @returns {{min:number,max:number}|undefined} */
  function parseRir(tag) {
    var m = /^\s*(\d+)(?:\s*[-–]\s*(\d+))?\s*$/.exec(String(tag == null ? '' : tag));
    return m ? { min: Number(m[1]), max: Number(m[2] || m[1]) } : undefined;
  }

  /** A hard `exclude` rule or an accepted skip pattern removes the exercise from planning. @param {any[]} prefs normalized active prefs @param {any} e @returns {boolean} */
  function excluded(prefs, e) {
    return prefs.some(function (p) {
      return p.Rule_Type === 'exclude' && (p.Priority === 'hard' || !!(p.Rule_Json && p.Rule_Json.skip_pattern === true)) && inScope(p, e);
    });
  }

  /** @param {any} token exercise id or name phrase @param {any} e catalogue entry @returns {boolean} */
  function matchesExerciseToken(token, e) {
    var t = String(token == null ? '' : token).trim().toLowerCase();
    if (!t || !e) return false;
    if (String(e.id || '').toLowerCase() === t) return true;
    var st = stemmed(t).trim();
    return !!st && stemmed(e.canon + ' ' + e.name + ' ' + e.id).indexOf(' ' + st + ' ') >= 0;
  }

  /** Extract exercise phrases from Gyms.Quirks clauses that prohibit supersets (no hardcoded exercise names). @param {any} gym @returns {string[]} */
  function gymNoSupersetTokens(gym) {
    var raw = String((gym && gym.Quirks) || '');
    if (!raw) return [];
    /** @type {string[]} */ var out = [];
    raw.split(/[;\n]+/).forEach(function (clause) {
      var lc = clause.toLowerCase();
      if (!/not in superset|nicht im supersatz/.test(lc)) return;
      var cleaned = lc
        .replace(/not in superset|nicht im supersatz/g, ' ')
        .replace(/\b(are|is|sind|ist|bitte|nie|never|nicht|keine|kein|no|in|im|zu|als|nur|only)\b/g, ' ');
      cleaned.split(/[,/|():]+|\b(?:and|und|or|oder)\b/).forEach(function (part) {
        var p = part.replace(/[^a-z0-9äöüß]+/gi, ' ').trim();
        if (p.length >= 3) out.push(p);
      });
    });
    return out;
  }

  /** @param {any} a catalogue entry @param {any} b catalogue entry @param {any[]} prefs @param {any} gym @returns {boolean} both may share one superset (preferences, gym quirks) */
  function supersetAllowed(a, b, prefs, gym) {
    var banned = prefs.some(function (p) {
      if (p.Priority !== 'hard' || !p.Rule_Json) return false;
      if (Array.isArray(p.Rule_Json.neverWith)) {
        if (inScope(p, a) && p.Rule_Json.neverWith.some(function (/** @type {any} */ tok) { return matchesExerciseToken(tok, b); })) return true;
        if (inScope(p, b) && p.Rule_Json.neverWith.some(function (/** @type {any} */ tok) { return matchesExerciseToken(tok, a); })) return true;
      }
      return [a, b].some(function (e) {
        return inScope(p, e) && ((p.Rule_Json.in_superset === 'dumbbell_only' && e.eqType !== 'dumbbell') || p.Rule_Json.no_superset === true);
      });
    });
    var quirkTokens = gymNoSupersetTokens(gym);
    return !banned && [a, b].every(function (e) {
      return e.supersetEligible && !quirkTokens.some(function (tok) { return matchesExerciseToken(tok, e); });
    });
  }

  /**
   * Performed work sets with their exercise id (alias-resolved): warm-ups, skipped and superseded rows do not count.
   * Rows that name an exercise the catalogue cannot resolve are returned in `unresolved`.
   * @param {any[]} rows @param {Record<string,string>} aliasMap lower-case typed name -> Exercise_ID @param {Record<string, any>} cat
   * @returns {{done:Record<string,string[]>, unresolved:string[]}} done = Exercise_ID -> ISO dates
   */
  function performed(rows, aliasMap, cat) {
    /** @type {Record<string,string[]>} */ var done = {};
    /** @type {string[]} */ var unresolved = [];
    var gone = new Set((rows || []).map(function (r) { return String(r.Supersedes_ID || ''); }).filter(Boolean));
    (rows || []).forEach(function (r) {
      if (/^(skipped|deleted)$/i.test(String(r.Status || '')) || String(r.Role || '') === 'warmup') return;
      if (r.Set_ID && gone.has(String(r.Set_ID))) return;
      var typed = String(r.Exercise_Typed || '').trim();
      var id = String(r.Exercise_ID || '') || String((aliasMap || {})[typed.toLowerCase()] || '');
      var d = isoDay(r.Date);
      if (id && cat[id]) { if (d) (done[id] = done[id] || []).push(d); }
      else if ((id || typed) && unresolved.indexOf(typed || id) < 0) unresolved.push(typed || id);
    });
    return { done: done, unresolved: unresolved };
  }

  /** @param {Record<string, any>} cat @returns {Record<string, any>} validatePlan / volumeWeek exercise map */
  function exerciseMapOf(cat) {
    /** @type {Record<string, any>} */ var out = {};
    Object.keys(cat).forEach(function (id) {
      var e = cat[id];
      out[id] = { direct: e.direct, indirect: e.indirect, Mapping_Status: e.mapped ? 'mapped' : 'unmapped', Equipment_Type: e.eqType, Family: e.Family, Category: 'strength', Movement_Pattern: e.movementPattern || undefined };
    });
    return out;
  }

  /** German muscle names resolve to catalogue keys, umlaut-free spellings too. @param {any} v @returns {string} */
  function foldDe(v) { return String(v == null ? '' : v).trim().toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss'); }

  /** @param {Array<{exercise:any}>|any[]} exercises concrete day exercises ({exerciseId, sets}) @param {Record<string, any>} cat @param {string[]} lowerMuscles @returns {string} Session_Type enum value logged by the runner */
  function unitTypeOf(exercises, cat, lowerMuscles) {
    var lower = 0, upper = 0;
    exercises.forEach(function (/** @type {any} */ x) {
      var e = cat[String(x.exerciseId)]; if (!e) return;
      var n = e.direct.filter(function (/** @type {string} */ m) { return lowerMuscles.indexOf(m) >= 0; }).length;
      if (n * 2 >= e.direct.length && n > 0) lower += Number(x.sets) || 0; else upper += Number(x.sets) || 0;
    });
    return lower && !upper ? UNIT_ENUM.lower : upper && !lower ? UNIT_ENUM.upper : UNIT_ENUM.fullbody;
  }


  // ---- D209: frozen week plan (WeekPlan tab). Pure helpers; I/O lives in Api_plan.gs ----

  /** @param {any} v @returns {string} JSON with sorted object keys (stable across key order) */
  function canonJson(v) {
    if (v === null || v === undefined) return 'null';
    if (Array.isArray(v)) return '[' + v.map(canonJson).join(',') + ']';
    if (typeof v === 'object') return '{' + Object.keys(v).sort().map(function (k) { return JSON.stringify(k) + ':' + canonJson(v[k]); }).join(',') + '}';
    return JSON.stringify(v);
  }

  /** Non-cryptographic change-detection hash (two FNV-1a 32-bit lanes, 16 hex chars). @param {string} str @returns {string} */
  function hash16(str) {
    var h1 = 0x811c9dc5, h2 = 0x01000193 ^ 0x5bd1e995;
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ c, 0x85ebca6b) >>> 0;
    }
    return ('00000000' + h1.toString(16)).slice(-8) + ('00000000' + h2.toString(16)).slice(-8);
  }

  /**
   * D209: change-detection key of the week's plan inputs, "<outlookHash>.<configHash>". The outlook part covers the OutlookDays rows
   * of the week (Date, Training, Gym_ID, Time_Budget_Min; Note and Rev do not matter); the config part covers planning config, if any.
   * @param {string} weekStart yyyy-mm-dd @param {any[]} outlookRows rows with an ISO `Date` @param {any} [config] @returns {string}
   */
  function weekInputHash(weekStart, outlookRows, config) {
    var end = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    var rows = (outlookRows || []).filter(function (/** @type {any} */ r) { var d = String(r && r.Date || ''); return d >= weekStart && d <= end; })
      .map(function (/** @type {any} */ r) { return [String(r.Date), String(r.Training || ''), String(r.Gym_ID || ''), String(r.Time_Budget_Min == null ? '' : r.Time_Budget_Min)]; })
      .sort(function (/** @type {string[]} */ a, /** @type {string[]} */ b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a.join('|') < b.join('|') ? -1 : 1; });
    return hash16(canonJson(rows)) + '.' + hash16(canonJson(config || null));
  }

  /**
   * D209: reuse the stored week plan or recompute. Reuse only when a row of this week exists, its key equals `hash` and its Plan_Json is a
   * usable version-2 `{version:2, weekPlan:[...], planWeek:{ok:true, days:[{exercises:[...]}]}}` (concrete exercises). Recompute otherwise.
   * B1: `historical` (the week is over) never recomputes a usable stored plan - a finished week is not rewritten, whatever its inputs did afterwards.
   * @param {{weekStart:string, hash:string, stored:any, historical?:boolean}} a `stored` = the WeekPlan row object of that week or null
   * @returns {{action:'reuse'|'recompute', reason:string, rev:number, frozen?:{weekPlan:any[], planWeek:any}}} `rev` = the Rev to write on a recompute
   */
  function freezeDecision(a) {
    var st = a.stored;
    if (!st || String(st.Week_Start || '').slice(0, 10) !== a.weekStart) return { action: 'recompute', reason: 'new_week', rev: 1 };
    var rev = (Number(st.Rev) || 0) + 1;
    var parts = String(st.Outlook_Hash || '').split('.'), want = a.hash.split('.');
    /** @type {any} */ var parsed;
    try { parsed = JSON.parse(String(st.Plan_Json || '')); } catch (e) { parsed = null; if (e) parsed = null; }
    var usable = !!(parsed && parsed.version === 2 && Array.isArray(parsed.weekPlan) && parsed.weekPlan.length && parsed.planWeek && parsed.planWeek.ok === true
      && Array.isArray(parsed.planWeek.days) && parsed.planWeek.days.every(function (/** @type {any} */ d) { return d && Array.isArray(d.exercises); }));
    if (!usable) return { action: 'recompute', reason: 'invalid_stored', rev: rev };
    if (a.historical) return { action: 'reuse', reason: 'historical', rev: Number(st.Rev) || 1, frozen: { weekPlan: parsed.weekPlan, planWeek: parsed.planWeek } };
    if (!String(st.Outlook_Hash || '')) return { action: 'recompute', reason: 'unhashed', rev: rev }; // B3: a row written by an accepted day before any plan (no fingerprint yet): plan once, keeping the accepted day
    if (parts[0] !== want[0]) return { action: 'recompute', reason: 'outlook_changed', rev: rev };
    if (parts[1] !== want[1]) return { action: 'recompute', reason: 'config_changed', rev: rev };
    return { action: 'reuse', reason: 'frozen', rev: Number(st.Rev) || 1, frozen: { weekPlan: parsed.weekPlan, planWeek: parsed.planWeek } };
  }

  /**
   * B2/B3: (re-)plan the week from `from` (the script-today, clamped into the week by the caller) and return the WHOLE week.
   *  - days before `from` reserve no exercise and no volume: a day that was not logged stays empty and is marked `missed`; a logged day keeps
   *    only the exercises really performed that day (facts from `input.weekRows`) and its planned targets (the load deviation compares them with the log);
   *  - days from `from` on that were explicitly accepted (`fixed` in `a.previousDays`, B3) stay exactly as they are, their exercise ids are reserved
   *    and their sets count as planned volume; a fixed day whose outlook day changed (no longer a training day, other gym, other minutes) is kept and
   *    reported as `fixed_day_conflict` (never silently re-planned);
   *  - every other outlook day from `from` on is planned by planWeek around the fixed days.
   * Pure + deterministic.
   * @param {any} input planWeek input (`date` is overridden), `weekPlan` = outlook training days @param {Record<string, any>} params
   * @param {{from:string, previousDays?:any[]}} a
   * @returns {{ok:boolean, weekStart?:string, days?:any[], weekAfter?:Record<string,number>, warnings:Array<{code:string,msg:string}>, err?:string}}
   */
  function replanFrom(input, params, a) {
    var rules = rulesOf(input), from = isoDay(a.from), weekStart = rules.weekOf(from);
    var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    var outlook = (Array.isArray(input.weekPlan) ? input.weekPlan : []).filter(function (/** @type {any} */ r) { var d = isoDay(r.date); return d >= weekStart && d <= weekEnd; });
    var prev = Array.isArray(a.previousDays) ? a.previousDays.filter(function (/** @type {any} */ d) { return d && Array.isArray(d.exercises); }) : [];
    var prefs = (input.prefs || []).map(normPref).filter(function (/** @type {any} */ p) { return p.Active; });
    var cat = catalogue(input, prefs);
    var weekRows = (input.weekRows || []).filter(function (/** @type {any} */ r) { return rules.weekOf(isoDay(r.Date)) === weekStart; });
    var done = performed(weekRows, input.aliasMap || {}, cat).done;
    /** @type {Record<string,string[]>} */ var performedByDate = {};
    Object.keys(done).forEach(function (id) { done[id].forEach(function (d) { (performedByDate[d] = performedByDate[d] || []).push(id); }); });
    /** @type {Record<string,boolean>} */ var loggedOn = {}; // dates with counted sets, resolved or not (F5: a day with unresolved ids was still trained)
    var goneIds = new Set(weekRows.map(function (/** @type {any} */ r) { return String(r.Supersedes_ID || ''); }).filter(Boolean));
    weekRows.forEach(function (/** @type {any} */ r) {
      if (/^(skipped|deleted)$/i.test(String(r.Status || '')) || String(r.Role || '') === 'warmup' || (r.Set_ID && goneIds.has(String(r.Set_ID)))) return;
      loggedOn[isoDay(r.Date)] = true;
    });
    /** @type {any[]} */ var past = [];
    /** @type {Record<string,boolean>} */ var seen = {};
    outlook.forEach(function (/** @type {any} */ r) {
      var d = isoDay(r.date);
      if (d >= from || seen[d]) return;
      seen[d] = true;
      var old = prev.filter(function (/** @type {any} */ x) { return isoDay(x.date) === d; })[0] || null, did = performedByDate[d] || [];
      if (!did.length && loggedOn[d]) { past.push({ date: d, gymId: String(old && old.gymId || r.gymId || ''), minutes: Number(old && old.minutes || r.minutes) || 0, estMin: Number(old && old.estMin) || 0, exercises: [], targets: old && old.targets ? Object.assign({}, old.targets) : {}, unresolved: true }); return; } // trained, but no logged exercise resolves to the catalogue: not missed
      if (!did.length) { past.push({ date: d, gymId: String(r.gymId || ''), minutes: Number(r.minutes) || 0, estMin: 0, exercises: [], targets: {}, missed: true }); return; }
      past.push({ date: d, gymId: String(old && old.gymId || r.gymId || ''), minutes: Number(old && old.minutes || r.minutes) || 0, estMin: Number(old && old.estMin) || 0,
        exercises: old ? old.exercises.filter(function (/** @type {any} */ e) { return did.indexOf(String(e.exerciseId)) >= 0; }) : [], targets: old && old.targets ? Object.assign({}, old.targets) : {} });
    });
    /** @type {any[]} */ var fixed = [];
    /** @type {Array<{code:string,msg:string}>} */ var conflicts = [];
    /** @type {Record<string,number>} */ var fixedTargets = {};
    /** @type {string[]} */ var reservedIds = (input.reservedIds || []).map(String);
    prev.forEach(function (/** @type {any} */ d) {
      var date = isoDay(d.date);
      if (d.fixed !== true || date < from || date > weekEnd || fixed.some(function (x) { return x.date === date; })) return;
      var o = outlook.filter(function (/** @type {any} */ r) { return isoDay(r.date) === date; })[0] || null;
      /** @type {string[]} */ var kinds = [];
      if (!o) kinds.push('Training');
      else {
        var base = d.fixedOutlook || d; // the outlook values at acceptance (an accepted proposal may carry its own gym/minutes)
        if (o.gymId && base.gymId && String(o.gymId) !== String(base.gymId)) kinds.push('Gym');
        if (Number(o.minutes) > 0 && Number(base.minutes) > 0 && Number(o.minutes) !== Number(base.minutes)) kinds.push('Zeitbudget');
      }
      var copy = Object.assign({}, d);
      if (kinds.length) conflicts.push({ code: 'fixed_day_conflict', msg: 'Übernommener Plan am ' + date + ' passt nicht mehr zum Ausblick (' + kinds.join(', ') + ' geändert); der Tag bleibt unverändert, bitte prüfen.' });
      if (kinds.length) copy.conflict = kinds; else delete copy.conflict;
      fixed.push(copy);
      // today's fixed day: sets already logged today are counted by planWeek from the log, so its planned targets would count twice
      if (date === from && weekRows.some(function (/** @type {any} */ r) { return isoDay(r.Date) === date; })) return;
      Object.keys(d.targets || {}).forEach(function (g) { fixedTargets[g] = (fixedTargets[g] || 0) + (Number(d.targets[g]) || 0); });
    });
    var remaining = outlook.filter(function (/** @type {any} */ r) { var d = isoDay(r.date); return d >= from && !fixed.some(function (x) { return x.date === d; }); });
    /** @type {any} */ var rest;
    if (!remaining.length && fixed.length) rest = { ok: true, weekStart: weekStart, days: [], weekAfter: {}, warnings: (Array.isArray(input.splitWarnings) ? input.splitWarnings : []).map(function (/** @type {any} */ w) { return { code: String(w.code), msg: String(w.msg) }; }) };
    else rest = planWeek(Object.assign({}, input, { date: from, weekPlan: remaining, reservedIds: reservedIds, fixedTargets: fixedTargets }), params);
    if (!rest.ok) return rest;
    var days = past.concat(fixed, rest.days || []).sort(function (/** @type {any} */ x, /** @type {any} */ y) { return x.date < y.date ? -1 : x.date > y.date ? 1 : 0; });
    return { ok: true, weekStart: weekStart, days: days, weekAfter: rest.weekAfter, warnings: (rest.warnings || []).concat(conflicts) };
  }

  /**
   * D219: deviation of the logged week from the frozen week plan. Pure; all inputs are sheet data (never request params), so two calls
   * on the same data give the same key. Kinds: load (a muscle group's logged sets so far differ from the summed targets of the past days by
   * >= RuleParams `week.replan.load_sets`), readiness (today's latest code has the pain flag "!" or is C3), gym (a finished/open session of
   * this week ran in another gym than planned), time (a finished session's Session_Min differs from the planned minutes by >= `week.replan.time_min`).
   * A kind whose RuleParam is missing/invalid is skipped and listed in `missing` (no default in code).
   * @param {{input:any, params:Record<string,any>, frozen:{weekPlan:any[], planWeek:any}, today:string, sessions?:any[], readinessCode?:string, readinessFlag?:boolean}} a
   * `sessions` = {Date (ISO), Gym_ID, Session_Min, Status} of the week; `today` is the reference day (only days before it count for load).
   * @returns {{part:string, kinds:string[], missing:string[]}} `part` = hash of the deviation key ('' = no deviation), stored as 3rd segment of Outlook_Hash
   */
  function weekDeviation(a) {
    var input = a.input, params = a.params || {}, today = isoDay(a.today), rules = rulesOf(input);
    var weekStart = rules.weekOf(today);
    /** @type {string[]} */ var missing = [];
    /** @type {Record<string,string[]>} */ var tokens = { load: [], readiness: [], gym: [], time: [] };
    var thrLoad = params['week.replan.load_sets'], thrTime = params['week.replan.time_min'];
    var okLoad = typeof thrLoad === 'number' && thrLoad > 0, okTime = typeof thrTime === 'number' && thrTime > 0;
    if (!okLoad) missing.push('week.replan.load_sets');
    if (!okTime) missing.push('week.replan.time_min');
    var days = a.frozen && a.frozen.planWeek && Array.isArray(a.frozen.planWeek.days) ? a.frozen.planWeek.days : [];
    if (okLoad) {
      var cat = catalogue(input, []);
      /** @type {Record<string, any>} */ var exerciseMap = {};
      Object.keys(cat).forEach(function (id) {
        var e = cat[id];
        exerciseMap[id] = { direct: e.direct, indirect: e.indirect, Mapping_Status: e.mapped ? 'mapped' : 'unmapped', Equipment_Type: e.eqType, Family: e.Family, Category: 'strength', Movement_Pattern: e.movementPattern || undefined };
      });
      var rows = (input.weekRows || []).filter(function (/** @type {any} */ r) { return isoDay(r.Date) < today; });
      var vol = rules.volumeWeek({ rows: rows, aliasMap: {}, exerciseMap: exerciseMap, weekStart: weekStart }, Object.assign({}, params, { core_groups: input.coreGroups || params.core_groups || [] }));
      /** @type {Record<string,number>} */ var planned = {};
      days.forEach(function (/** @type {any} */ d) { if (String(d.date) < today) Object.keys(d.targets || {}).forEach(function (g) { planned[g] = (planned[g] || 0) + (Number(d.targets[g]) || 0); }); });
      var byGroup = (vol && vol.byGroup) || {};
      var coreSet = /** @type {Record<string,boolean>} */ ({});
      (input.coreGroups || []).forEach(function (/** @type {string} */ g) { coreSet[g] = true; });
      Object.keys(Object.assign({}, planned, byGroup)).filter(function (g) { return coreSet[g] || g in planned; }).forEach(function (g) { // only planned/core groups (non-core logged volume is no deviation)
        var dev = (byGroup[g] || 0) - (planned[g] || 0);
        if (Math.abs(dev) >= thrLoad - 1e-9) tokens.load.push(g + '=' + Math.round(dev));
      });
    }
    var code = String(a.readinessCode || '').trim().toUpperCase();
    if (code && (a.readinessFlag === true || code.indexOf('!') >= 0 || code.slice(0, 2) === 'C3')) tokens.readiness.push(today + ':' + code);
    var plan = a.frozen && Array.isArray(a.frozen.weekPlan) ? a.frozen.weekPlan : [];
    (a.sessions || []).forEach(function (/** @type {any} */ s) {
      var d = isoDay(s.Date); if (!d || d < weekStart || d > today) return;
      var pd = plan.filter(function (/** @type {any} */ x) { return isoDay(x.date) === d; })[0]; if (!pd) return;
      var gym = String(s.Gym_ID || ''), pg = String(pd.gymId || '');
      if (gym && pg && gym !== pg) tokens.gym.push(d + '=' + gym);
      var min = Number(s.Session_Min), pm = Number(pd.minutes);
      if (okTime && String(s.Status) === 'finished' && min > 0 && pm > 0 && Math.abs(min - pm) >= thrTime - 1e-9) tokens.time.push(d + '=' + Math.round(min - pm));
    });
    var kinds = ['load', 'readiness', 'gym', 'time'].filter(function (k) { return tokens[k].length > 0; });
    var key = kinds.map(function (k) { return k + ':' + tokens[k].sort().join(','); }).join('|');
    return { part: key ? hash16(key) : '', kinds: kinds, missing: missing };
  }

  /**
   * D217 (learning audit gap #2): conservative week-volume modifier from the session-RPE trend. Pure. Returns the number of sets
   * to LOWER each group's weekly target by (0 = no change). Fires only when ALL of these RuleParams exist and are valid
   * (`learning.rpe_mod.sets` 1-2, `.weeks` 2-6, `.threshold` 1-10, `.min_sessions` >= 1) and each of the `weeks` calendar weeks
   * BEFORE `weekStart` has >= min_sessions finished sessions with a Session_RPE and a mean >= threshold. Missing/invalid input -> 0.
   * @param {any} sessions Sessions rows ({Date, Status, Session_RPE}) @param {string} weekStart @param {Record<string, any>} params @param {any} rules {weekOf}
   * @returns {number}
   */
  function rpeVolMod(sessions, weekStart, params, rules) {
    try {
      if (!Array.isArray(sessions) || !params || !rules || typeof rules.weekOf !== 'function' || !/^\d{4}-\d{2}-\d{2}$/.test(String(weekStart))) return 0;
      var sets = params['learning.rpe_mod.sets'], weeks = params['learning.rpe_mod.weeks'], thr = params['learning.rpe_mod.threshold'], minS = params['learning.rpe_mod.min_sessions'];
      if (!Number.isInteger(sets) || sets < 1 || sets > 2 || !Number.isInteger(weeks) || weeks < 2 || weeks > 6 || typeof thr !== 'number' || !(thr >= 1 && thr <= 10) || !Number.isInteger(minS) || minS < 1) return 0;
      for (var k = 1; k <= weeks; k++) {
        var ws = new Date(Date.parse(weekStart + 'T00:00:00Z') - 7 * k * 86400000).toISOString().slice(0, 10);
        /** @type {number[]} */ var rpes = [];
        sessions.forEach(function (/** @type {any} */ s) {
          var d = isoDay(s && s.Date), r = Number(s && s.Session_RPE);
          if (!s || String(s.Status) !== 'finished' || !d || s.Session_RPE === '' || s.Session_RPE == null || !(r >= 1 && r <= 10)) return;
          if (rules.weekOf(d) === ws) rpes.push(r);
        });
        if (rpes.length < minS) return 0;
        if (rpes.reduce(function (a, b) { return a + b; }, 0) / rpes.length < thr) return 0;
      }
      return sets;
    } catch { return 0; } // fail-safe: any error = no modifier
  }

  /**
   * Plan the WHOLE week from the outlook with concrete catalogue exercises. `input.weekPlan` = training days ([{date,gymId,minutes}]);
   * `input.date` is the reference day - days before it are already logged (their volume is in weekRows), so only the remaining days are
   * planned. The open muscle gaps (corridor target capped at the week cap, minus logged volume) are filled largest first; exercises
   * may repeat on different days of the week (never duplicated in the same session), preferring unused and least recently used
   * exercises. A second pass utilizes the remaining planned session time up to `time.util.min_ratio` (when set in RuleParams) respecting gym
   * equipment, exclusions, time budget, session/week caps and hard rest rules. Unreachable volume is reported as `week_gap_open`,
   * under-utilized sessions as `session_under_time`.
   * Pure + deterministic (same input, same week plan).
   *
   * @param {any} input date, weekPlan, weekRows, recentRows, exercises, exerciseMuscle, prefs, gyms, gymEquipment, coreGroups, muscleGroups, rules, aliasMap?, reservedIds?
   * @param {Record<string, any>} params
   * @returns {{ok:boolean, weekStart?:string, days?:Array<{date:string, gymId:string, minutes:number, estMin:number, exercises:any[], targets:Record<string,number>}>, weekAfter?:Record<string,number>, warnings:Array<{code:string,msg:string}>, err?:string}}
   */
  function planWeek(input, params) {
    /** @type {Array<{code:string,msg:string}>} */ var warnings = [];
    /** @param {string} err @returns {any} */ var failW = function (err) { return { ok: false, warnings: warnings, err: err }; };
    var rules = rulesOf(input);
    var date = isoDay(input.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return failW('Datum fehlt oder ist kein gültiges Datum (JJJJ-MM-TT erwartet)');
    var weekStart = rules.weekOf(date);
    var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    var prefs = (input.prefs || []).map(normPref).filter(function (/** @type {any} */ p) { return p.Active; });
    var cat = catalogue(input, prefs);
    var coreGroups = input.coreGroups || params.core_groups || [];
    var vParams = Object.assign({}, params, { core_groups: coreGroups });
    if (typeof params['indirect.weight'] !== 'number') return failW('RuleParams "indirect.weight" fehlt im Sheet (kein Default im Code).');
    var indW = params['indirect.weight'];
    var exerciseMap = exerciseMapOf(cat);

    // planned days of the remaining week (from the reference date on), one entry per date, date order
    /** @type {Array<{date:string, gymId:string, minutes:number, estMin:number, exercises:any[], targets:Record<string,number>}>} */ var days = [];
    (Array.isArray(input.weekPlan) ? input.weekPlan : []).forEach(function (/** @type {any} */ r) {
      var d = isoDay(r.date);
      if (!d || d < date || d > weekEnd) return;
      if (days.some(function (x) { return x.date === d; })) return;
      days.push({ date: d, gymId: String(r.gymId || input.gymId || ''), minutes: Number(r.minutes) || 0, estMin: 0, exercises: [], targets: {} });
    });
    days.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    if (!days.length) return failW('kein Ausblick (weekPlan) für die Restwoche ab ' + date);
    (Array.isArray(input.splitWarnings) ? input.splitWarnings : []).forEach(function (/** @type {any} */ w) { warnings.push({ code: String(w.code), msg: String(w.msg) }); });

    // logged work of this training week; rows of the reference day belong to the session being (re-)planned
    var replanDay = days.some(function (x) { return x.date === date; });
    var logged = (input.weekRows || []).filter(function (/** @type {any} */ r) { return rules.weekOf(isoDay(r.Date)) === weekStart; });
    var before = logged.filter(function (/** @type {any} */ r) { return !replanDay || isoDay(r.Date) !== date; });
    var aliasMap = input.aliasMap || {};
    var volRows = before.map(function (/** @type {any} */ r) {
      return r.Exercise_ID ? r : Object.assign({}, r, { Exercise_ID: aliasMap[String(r.Exercise_Typed || '').trim().toLowerCase()] || '' });
    });
    var weekVol = rules.volumeWeek({ rows: volRows, aliasMap: {}, exerciseMap: exerciseMap, weekStart: weekStart }, vParams);
    var history = performed(logged, aliasMap, cat);
    history.unresolved.forEach(function (name) {
      warnings.push({ code: 'history_unresolved', msg: 'Protokollierte Übung „' + name + '“ ist keiner Katalogübung zugeordnet: Volumen und Wochenregel können sie nicht berücksichtigen' });
    });

    // known muscle groups + open week gaps per group (corridor target capped at the group's week cap, minus logged)
    /** @type {Record<string, boolean>} */ var known = {};
    Object.keys(cat).forEach(function (id) { cat[id].direct.concat(cat[id].indirect).forEach(function (/** @type {string} */ m) { known[m] = true; }); });
    var groups = coreGroups.length ? coreGroups.slice() : Object.keys(known); // a core group without any catalogue exercise is reported as open
    var targetMin = typeof params['corridor.target.min'] === 'number' ? params['corridor.target.min'] : (typeof params['corridor.ok.min'] === 'number' ? params['corridor.ok.min'] : 0);
    var rpeMod = Array.isArray(input.rpeSessions) ? rpeVolMod(input.rpeSessions, weekStart, params, rules) : 0; // D217: input.rpeSessions is set by Api_plan.gs only in learning mode active
    if (rpeMod > 0 && typeof params['corridor.ok.min'] === 'number') warnings.push({ code: 'rpe_vol_mod', msg: 'Hohe Session-RPE der letzten Wochen: Wochenziel je Gruppe um ' + rpeMod + ' Satz/Sätze gesenkt (nie unter dem Korridor-Minimum)' });
    /** @type {Record<string,number>} */ var need = {};
    groups.forEach(function (/** @type {string} */ g) {
      var capKey = 'cap.week.' + g.toLowerCase().replace(/ /g, '_');
      var cap = typeof params[capKey] === 'number' ? params[capKey] : (typeof params['corridor.target.max'] === 'number' ? params['corridor.target.max'] : targetMin);
      var goal = Math.min(targetMin, cap); // Corridor-Min, max. Cap
      if (rpeMod > 0 && typeof params['corridor.ok.min'] === 'number') goal = Math.max(Math.min(goal, params['corridor.ok.min']), goal - rpeMod); // D217: never below the corridor minimum
      var gap = goal - (weekVol.byGroup[g] || 0); // a user-capped group (calves) never needs more than its cap
      if (gap > 1e-9) need[g] = gap;
    });

    // rest_min_hours rules across planned days (D179+): a muscle group planned on day X must not be planned again
    // within rest_h hours — with date-only granularity that means dayDiff*24 >= rest_h.
    // German Scope_Value ("Rücken") resolves over the same muscleAlias map as planDay (input.muscleGroups Name_DE -> catalogue key);
    // an unknown group is reported (D29: never a silent no-op), exactly like planDay's rest_unknown_group.
    /** @type {Record<string,string>} */ var muscleAliasW = {}; // German Name_DE -> folded catalogue key (same as planDay)
    (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).forEach(function (/** @type {any} */ m) {
      if (!m || m.Muscle == null) return;
      var de = foldDe(m.Name_DE);
      if (de) muscleAliasW[de] = foldDe(m.Muscle);
    });
    /** @type {Record<string,number>} */ var restHoursOf = {}; // folded catalogue muscle key -> rest_h (hard rules only; first rule wins, like planDay)
    prefs.forEach(function (/** @type {any} */ p) {
      if (p.Rule_Type !== 'rest_min_hours' || !p.Rule_Json || p.Priority !== 'hard') return;
      var rh = Number(p.Rule_Json.rest_h);
      var g = String(p.Scope_Value == null ? '' : p.Scope_Value).trim();
      if (!(isFinite(rh) && rh >= 1 && rh <= 168)) return;
      var globalRest = String(p.Scope_Type == null ? '' : p.Scope_Type).toLowerCase() === 'global' || /^(alle|all)$/i.test(g);
      if (!globalRest && !g) return;
      if (globalRest) { Object.keys(known).forEach(function (/** @type {string} */ k) { var fk = foldDe(k); if (!(fk in restHoursOf)) restHoursOf[fk] = rh; }); return; }
      var fk = muscleAliasW[foldDe(g)] || foldDe(g); // German Scope_Value resolves to the catalogue key
      var knownGroups = groups.map(foldDe).concat(Object.keys(muscleAliasW));
      if (knownGroups.indexOf(fk) < 0) {
        warnings.push({ code: 'rest_unknown_group', msg: 'Ruhezeit-Regel ' + (p.Rule_ID || 'ohne ID') + ': unbekannte Muskelgruppe „' + g + '“ — bekannte Gruppen: ' + (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).map(function (/** @type {any} */ m) { return String(m && (m.Name_DE || m.Muscle)); }).join(', ') });
        return;
      }
      if (fk in restHoursOf) return; // first hard rule wins (same precedence as planDay's restBlocked)
      restHoursOf[fk] = rh;
    });

    // --- concrete exercises per day: close the largest open group gap first; exercises may repeat across different days ---
    var sessCap = typeof params['session.group_cap'] === 'number' ? params['session.group_cap'] : Infinity;
    var maxPlanSetsRaw = params['plan.max_sets'];
    var maxPlanSets = typeof maxPlanSetsRaw === 'number' && Number.isFinite(maxPlanSetsRaw) && maxPlanSetsRaw >= 1 ? Math.floor(maxPlanSetsRaw) : Infinity;
    /** @param {string} g @returns {number} hard upper bound of the group's week volume */
    var weekMax = function (g) {
      var capKey = 'cap.week.' + g.toLowerCase().replace(/ /g, '_');
      if (typeof params[capKey] === 'number') return params[capKey];
      var max = typeof params['corridor.ok.max'] === 'number' ? params['corridor.ok.max'] : params['corridor.target.max'];
      return typeof max === 'number' ? max : Infinity;
    };
    var reservedArr = (input.reservedIds || []).map(String); // preferred-last ids from fixed days (not excluded)
    /** @type {Record<string,string>} */ var lastUsed = {};
    var recent = performed(input.recentRows || [], aliasMap, cat).done;
    Object.keys(recent).forEach(function (id) { lastUsed[id] = recent[id].filter(function (d) { return d < date; }).sort().pop() || ''; });
    /** @type {Record<string,number[]>} */ var trainedMs = {}; // folded muscle -> days already logged
    Object.keys(recent).forEach(function (id) {
      recent[id].forEach(function (d) {
        if (d < date) cat[id].direct.forEach(function (/** @type {string} */ g) { (trainedMs[foldDe(g)] = trainedMs[foldDe(g)] || []).push(Date.parse(d + 'T00:00:00Z')); });
      });
    });

    /** @type {Record<string,number>} */ var weekPlanned = Object.assign({}, input.fixedTargets || {}); // B3: accepted (fixed) days outside `days` already hold their volume
    /** @param {any} day @returns {Record<string,number>} planned fractional sets per group of one day */
    function dayVolume(day) {
      /** @type {Record<string,number>} */ var out = {};
      day.exercises.forEach(function (/** @type {any} */ x) {
        var e = cat[x.exerciseId];
        e.direct.forEach(function (/** @type {string} */ g) { out[g] = (out[g] || 0) + x.sets; });
        e.indirect.forEach(function (/** @type {string} */ g) { out[g] = (out[g] || 0) + x.sets * indW; });
      });
      return out;
    }
    /** @param {any} day @param {any[]} list @returns {{minutes:number, limit:number}} */
    function timeOf(day, list) {
      var est = rules.estimateMinutes({ plan: { exercises: list }, weekday: weekdayOf(day.date) }, params);
      return { minutes: est.minutes, limit: Math.min(day.minutes || est.cap, est.cap) };
    }
    /** @param {any} day @param {any} e @param {any[]} list exercises of the day after the change @param {number} add added sets @returns {boolean} */
    function fits(day, e, list, add) {
      var t = timeOf(day, list);
      if (t.minutes > t.limit) return false;
      var vol = dayVolume(day);
      return e.direct.concat(e.indirect).every(function (/** @type {string} */ g) {
        if (coreGroups.length && coreGroups.indexOf(g) < 0) return true;
        var n = add * (e.direct.indexOf(g) >= 0 ? 1 : indW);
        return (vol[g] || 0) + n <= sessCap + 1e-9 && (weekVol.byGroup[g] || 0) + (weekPlanned[g] || 0) + n <= weekMax(g) + 1e-9;
      });
    }
    /** @param {any} day @param {any} e @returns {boolean} no hard rest rule blocks this exercise on this day */
    function rested(day, e) {
      var ms = Date.parse(day.date + 'T00:00:00Z');
      return e.direct.every(function (/** @type {string} */ g) {
        var rh = restHoursOf[foldDe(g)];
        if (!rh) return true;
        var others = (trainedMs[foldDe(g)] || []).concat(days.filter(function (x) {
          return x !== day && x.exercises.some(function (y) { return cat[y.exerciseId].direct.indexOf(g) >= 0; });
        }).map(function (x) { return Date.parse(x.date + 'T00:00:00Z'); }));
        return others.every(function (o) { return Math.abs(ms - o) / 3600000 >= rh; });
      });
    }
    var defRepMin = typeof params['plan.default_rep_min'] === 'number' && params['plan.default_rep_min'] > 0 ? Math.floor(params['plan.default_rep_min']) : null;
    var defRepMax = typeof params['plan.default_rep_max'] === 'number' && params['plan.default_rep_max'] > 0 ? Math.floor(params['plan.default_rep_max']) : null;
    var defRirMin = typeof params['rir.multi.min'] === 'number' ? params['rir.multi.min'] : null;
    var defRirMax = typeof params['rir.multi.max'] === 'number' ? params['rir.multi.max'] : defRirMin;
    var defTargetRir = defRirMin !== null ? (defRirMax !== null && defRirMax !== defRirMin ? defRirMin + '-' + defRirMax : String(defRirMin)) : '';
    var defRestSec = typeof params['plan.default_rest_sec'] === 'number' && params['plan.default_rest_sec'] > 0 ? Math.floor(params['plan.default_rest_sec']) : null;
    /** @param {any} e @param {number} sets @returns {any} */
    function entryOf(e, sets) {
      return { exerciseId: e.id, sets: sets, kind: e.indirect.length ? 'multi' : 'iso', supersetGroup: null, repMin: defRepMin, repMax: defRepMax, targetRir: defTargetRir, restSec: defRestSec, structure: 'straight' };
    }
    /** @param {any} e @param {number} sets @returns {void} */
    function book(e, sets) {
      e.direct.forEach(function (/** @type {string} */ g) { weekPlanned[g] = (weekPlanned[g] || 0) + sets; });
      e.indirect.forEach(function (/** @type {string} */ g) { weekPlanned[g] = (weekPlanned[g] || 0) + sets * indW; });
    }
    var candidates = Object.keys(cat).sort().map(function (id) { return cat[id]; })
      .filter(function (e) { return e.mapped && e.direct.length > 0 && !excluded(prefs, e); });
    /** @param {any} e @returns {string} '' or the day this exercise was already performed this week */
    function doneOn(e) { return (history.done[e.id] || []).slice().sort()[0] || ''; }
    /** @param {any} day @param {string} id @returns {boolean} */
    function inDay(day, id) { return day.exercises.some(function (/** @type {any} */ x) { return x.exerciseId === id; }); }
    /** @param {string} g @returns {boolean} one more set for a planned exercise, else a new one on the emptiest day */
    function grow(g) {
      var gap = need[g] - (weekPlanned[g] || 0);
      for (var i = 0; i < days.length; i++) {
        var list = days[i].exercises;
        for (var k = 0; k < list.length; k++) {
          var e0 = cat[list[k].exerciseId];
          if (e0.direct.indexOf(g) < 0 || list[k].sets >= maxPlanSets) continue;
          var next = list.map(function (x, n) { return n === k ? Object.assign({}, x, { sets: x.sets + 1 }) : x; });
          if (!fits(days[i], e0, next, 1)) continue;
          days[i].exercises = next;
          book(e0, 1);
          return true;
        }
      }
      var used = new Set(reservedArr);
      days.forEach(function (d) { d.exercises.forEach(function (x) { used.add(x.exerciseId); }); });
      /** @param {any} e @returns {number} */
      var coverage = function (e) { return e.direct.filter(function (/** @type {string} */ m) { return need[m] - (weekPlanned[m] || 0) > 0; }).length; };
      var ranked = candidates.filter(function (e) { return e.direct.indexOf(g) >= 0; }).sort(function (a, b) {
        var ua = used.has(a.id) || doneOn(a) ? 1 : 0, ub = used.has(b.id) || doneOn(b) ? 1 : 0;
        var fa = lastUsed[a.id] || '', fb = lastUsed[b.id] || '';
        return ua - ub || (fa < fb ? -1 : fa > fb ? 1 : 0) || (b.anchor ? 1 : 0) - (a.anchor ? 1 : 0) || coverage(b) - coverage(a) || (a.id < b.id ? -1 : 1);
      });
      var load = function (/** @type {any} */ d) { var t = timeOf(d, d.exercises); return d.exercises.length ? t.minutes / t.limit : 0; };
      var order = days.slice().sort(function (a, b) { return load(a) - load(b) || (a.date < b.date ? -1 : 1); });
      var wanted = Math.max(2, Math.min(3, Math.ceil(gap)));
      for (var sets = wanted; sets >= 1; sets--) {
        for (var d2i = 0; d2i < order.length; d2i++) {
          var day = order[d2i];
          var gymRow = (input.gyms || []).filter(function (/** @type {any} */ x) { return String(x.Gym_ID) === day.gymId; })[0] || null;
          for (var c = 0; c < ranked.length; c++) {
            var e = ranked[c];
            if (inDay(day, e.id)) continue;
            if (!availability(e, gymRow, input.gymEquipment || []).ok || !rested(day, e)) continue;
            var add = day.exercises.concat([entryOf(e, sets)]);
            if (!fits(day, e, add, sets)) continue;
            day.exercises = add;
            book(e, sets);
            return true;
          }
        }
      }
      return false;
    }

    /** @type {Record<string,boolean>} */ var settled = {};
    for (var guard = 0; guard < 500; guard++) {
      var open = Object.keys(need).filter(function (g) { return !settled[g] && need[g] - (weekPlanned[g] || 0) >= 1 - 1e-9; })
        .sort(function (a, b) { return (need[b] - (weekPlanned[b] || 0)) - (need[a] - (weekPlanned[a] || 0)) || (a < b ? -1 : 1); })[0];
      if (!open) break;
      if (!grow(open)) settled[open] = true;
    }
    Object.keys(need).sort().forEach(function (g) {
      var left = need[g] - (weekPlanned[g] || 0);
      if (left >= 1 - 1e-9) warnings.push({ code: 'week_gap_open', msg: g + ': ' + d2(left) + ' Sätze des Wochenziels bleiben offen (keine weitere passende Übung, Zeitbudget, Ruhezeit oder Obergrenze)' });
    });

    // --- Pass 2: utilize planned session time (round-robin, honoring caps, rest rules and RPE volume reduction) ---
    var minUtilRaw = params['time.util.min_ratio'];
    var minUtil = typeof minUtilRaw === 'number' && Number.isFinite(minUtilRaw) ? Math.max(0, Math.min(1, minUtilRaw)) : 0;
    var targetMax = typeof params['corridor.target.max'] === 'number' ? params['corridor.target.max'] : (typeof params['corridor.ok.max'] === 'number' ? params['corridor.ok.max'] : targetMin);
    if (minUtil > 0 && rpeMod === 0) {
      var hasRoom = function (/** @type {string} */ g, /** @type {number} */ ceiling) {
        return Math.min(ceiling, weekMax(g)) - ((weekVol.byGroup[g] || 0) + (weekPlanned[g] || 0));
      };
      var canFitWithCeiling = function (/** @type {any} */ day, /** @type {any} */ e, /** @type {any[]} */ list, /** @type {number} */ add, /** @type {number} */ ceiling) {
        if (!fits(day, e, list, add)) return false;
        return e.direct.concat(e.indirect).every(function (/** @type {string} */ g) {
          if (coreGroups.length && coreGroups.indexOf(g) < 0) return true;
          var n = add * (e.direct.indexOf(g) >= 0 ? 1 : indW);
          return (weekVol.byGroup[g] || 0) + (weekPlanned[g] || 0) + n <= Math.min(ceiling, weekMax(g)) + 1e-9;
        });
      };
      var fillOneStep = function (/** @type {any} */ day, /** @type {number} */ ceiling) {
        var gymRow = (input.gyms || []).filter(function (/** @type {any} */ x) { return String(x.Gym_ID) === day.gymId; })[0] || null;
        var usedInWeek = new Set(reservedArr);
        days.forEach(function (d) { d.exercises.forEach(function (x) { usedInWeek.add(x.exerciseId); }); });
        var groupRoom = function (/** @type {any} */ e) {
          var best = -Infinity;
          e.direct.forEach(function (/** @type {string} */ g) {
            if (coreGroups.length && coreGroups.indexOf(g) < 0) return;
            var r = hasRoom(g, ceiling);
            if (r > best) best = r;
          });
          return best === -Infinity ? 0 : best;
        };
        var newCands = candidates.filter(function (e) {
          return !inDay(day, e.id) && availability(e, gymRow, input.gymEquipment || []).ok && rested(day, e);
        }).sort(function (a, b) {
          var ra = groupRoom(a), rb = groupRoom(b);
          var ua = usedInWeek.has(a.id) || doneOn(a) ? 1 : 0, ub = usedInWeek.has(b.id) || doneOn(b) ? 1 : 0;
          var fa = lastUsed[a.id] || '', fb = lastUsed[b.id] || '';
          return rb - ra || ua - ub || (fa < fb ? -1 : fa > fb ? 1 : 0) || (b.anchor ? 1 : 0) - (a.anchor ? 1 : 0) || (a.id < b.id ? -1 : 1);
        });
        for (var sTry = 3; sTry >= 2; sTry--) {
          for (var ci = 0; ci < newCands.length; ci++) {
            var ec = newCands[ci];
            var addList = day.exercises.concat([entryOf(ec, sTry)]);
            if (!canFitWithCeiling(day, ec, addList, sTry, ceiling)) continue;
            day.exercises = addList;
            book(ec, sTry);
            return true;
          }
        }
        var existingIdx = day.exercises.map(function (x, idx) { return { x: x, idx: idx, e: cat[x.exerciseId] }; })
          .filter(function (it) { return it.x.sets < maxPlanSets && it.e; })
          .sort(function (a, b) { return groupRoom(b.e) - groupRoom(a.e) || a.x.sets - b.x.sets || (a.e.id < b.e.id ? -1 : 1); });
        for (var ei = 0; ei < existingIdx.length; ei++) {
          var item = existingIdx[ei];
          var nextList = day.exercises.map(function (x, n) { return n === item.idx ? Object.assign({}, x, { sets: x.sets + 1 }) : x; });
          if (!canFitWithCeiling(day, item.e, nextList, 1, ceiling)) continue;
          day.exercises = nextList;
          book(item.e, 1);
          return true;
        }
        for (var ci1 = 0; ci1 < newCands.length; ci1++) {
          var ec1 = newCands[ci1];
          var addList1 = day.exercises.concat([entryOf(ec1, 1)]);
          if (!canFitWithCeiling(day, ec1, addList1, 1, ceiling)) continue;
          day.exercises = addList1;
          book(ec1, 1);
          return true;
        }
        return false;
      };
      var fillPhase = function (/** @type {number} */ ceiling) {
        /** @type {Record<string,boolean>} */ var stuck = {};
        for (var guard2 = 0; guard2 < 500; guard2++) {
          var pick = days.filter(function (d) {
            if (stuck[d.date]) return false;
            var t = timeOf(d, d.exercises);
            return Number.isFinite(t.limit) && t.limit > 0 && t.minutes < t.limit * minUtil - 1e-9;
          }).sort(function (a, b) {
            var ta = timeOf(a, a.exercises), tb = timeOf(b, b.exercises);
            return (ta.minutes / ta.limit) - (tb.minutes / tb.limit) || (a.date < b.date ? -1 : 1);
          })[0];
          if (!pick) break;
          if (!fillOneStep(pick, ceiling)) stuck[pick.date] = true;
        }
      };
      fillPhase(targetMax);
      fillPhase(Infinity);
      days.forEach(function (day) {
        var endT = timeOf(day, day.exercises);
        var minTarget = endT.limit * minUtil;
        if (day.exercises.length > 0 && Number.isFinite(endT.limit) && endT.limit > 0 && endT.minutes < minTarget - 1e-9) {
          warnings.push({ code: 'session_under_time', msg: day.date + ': geschätzt ' + d2(endT.minutes) + ' min von ' + d2(endT.limit) + ' min genutzt (Ziel mindestens ' + d2(minTarget) + ' min; keine weitere Übung/Satz passt unter Zeit-, Ruhezeit- oder Volumen-Obergrenze)' });
        }
      });
    }

    days.forEach(function (day) {
      day.estMin = day.exercises.length ? timeOf(day, day.exercises).minutes : 0;
      var vol = dayVolume(day);
      groups.forEach(function (/** @type {string} */ g) { if (vol[g] > 0) day.targets[g] = r2(vol[g]); });
    });
    /** @type {Record<string,number>} */ var weekAfter = {};
    groups.concat(Object.keys(weekVol.byGroup)).forEach(function (/** @type {string} */ g) {
      weekAfter[g] = r2((weekVol.byGroup[g] || 0) + (weekPlanned[g] || 0));
    });
    return { ok: true, weekStart: weekStart, days: days, weekAfter: weekAfter, warnings: warnings };
  }

  /**
   * @param {any} input @param {Record<string, any>} params
   * @returns {{ok:boolean, topIds?:string[], source?:string, plan:any, proposals:any[], estMin:number, baselineEstMin?:number, weekAfter:Record<string,number>, validation:any, warnings:Array<{code:string,msg:string}>, err?:string}}
   */
  function planDay(input, params) {
    /** @type {Array<{code:string,msg:string}>} */ var warnings = [];
    var fail = function (/** @type {string} */ err) { return { ok: false, plan: null, proposals: [], estMin: 0, weekAfter: {}, validation: null, warnings: warnings, err: err }; };
    var rules = rulesOf(input);
    var date = isoDay(input.date);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail('Datum fehlt oder ist kein gültiges Datum (JJJJ-MM-TT erwartet)');
    var weekday = weekdayOf(date);
    var prefs = (input.prefs || []).map(normPref).filter(function (/** @type {any} */ p) { return p.Active; });
    var cat = catalogue(input, prefs);
    var gym = (input.gyms || []).filter(function (/** @type {any} */ g) { return String(g.Gym_ID) === String(input.gymId); })[0] || null;
    var gymEq = input.gymEquipment || [];
    // rows of the planned date are the session being planned (re-plan mid-workout): they neither advance the rotation nor count twice in weekAfter
    var weekRows = (input.weekRows || []).filter(function (/** @type {any} */ r) { return isoDay(r.Date) !== date; });
    var accepted = new Set(input.accepted || []);
    var coreGroups = input.coreGroups || params.core_groups || [];
    var lowerMuscles = Array.isArray(input.lowerMuscles) ? input.lowerMuscles.map(String) : []; // Config plan.lower_muscles aus dem Sheet (Api_plan.gs, CONFIG_MISSING wenn fehlt)
    var vParams = Object.assign({}, params, { core_groups: coreGroups });
    if (typeof params['indirect.weight'] !== 'number') return fail('RuleParams "indirect.weight" fehlt im Sheet (kein Default im Code).');
    var indW = params['indirect.weight']; // RuleParams only, never hard-coded
    // P8: a top set needs at least `backoff.sets` back-off sets and its reps sit in top.reps.min..max (all from RuleParams; no hidden defaults)
    var backoffSetsRaw = params['backoff.sets'];
    var minTopSets = typeof backoffSetsRaw === 'number' && Number.isFinite(backoffSetsRaw) && backoffSetsRaw >= 1 ? 1 + Math.floor(backoffSetsRaw) : 1;
    var topRepsMin = typeof params['top.reps.min'] === 'number' ? params['top.reps.min'] : null;
    var topRepsMax = typeof params['top.reps.max'] === 'number' ? params['top.reps.max'] : null;

    // --- exercise map for the rules + week volume (needed before the session pick: the rotation-complete gap pick reads them) ---
    /** @type {Record<string, any>} */ var exerciseMap = {};
    Object.keys(cat).forEach(function (id) {
      var e = cat[id];
      exerciseMap[id] = { direct: e.direct, indirect: e.indirect, Mapping_Status: e.mapped ? 'mapped' : 'unmapped', Equipment_Type: e.eqType, Family: e.Family, Category: 'strength', Movement_Pattern: e.movementPattern || undefined };
    });
    var weekStart = rules.weekOf(date);
    var weekVol = rules.volumeWeek({ rows: weekRows, aliasMap: {}, exerciseMap: exerciseMap, weekStart: weekStart }, vParams);

    // --- rest_min_hours rules (TAB-03): minimum rest per muscle group before it is trained again ---
    // lastTrained: newest Sets date per direct muscle group over the recent rows (Api_plan passes the whole Sets window, so yesterday counts even across the week boundary)
    var dayMs = Date.parse(date + 'T00:00:00Z');
    /** @type {Record<string,number>} */ var lastTrainedMs = {};
    (Array.isArray(input.recentRows) ? input.recentRows : []).forEach(function (/** @type {any} */ r) {
      var ms = Date.parse(isoDay(r.Date) + 'T00:00:00Z');
      if (!isFinite(ms)) return;
      var em = exerciseMap[String(r.Exercise_ID)];
      ((em && em.direct) || []).forEach(function (/** @type {string} */ g) {
        var k = foldDe(g);
        if (!(k in lastTrainedMs) || ms > lastTrainedMs[k]) lastTrainedMs[k] = ms;
      });
    });
    // Sheet-driven alias map: German Name_DE -> catalogue Muscle key (AG-10 may store a German Scope_Value like "Rücken"; the engine keys are English).
    // foldDe also matches umlaut-free spellings ("Ruecken"), on both sides of the map.
    /** @param {any} v @returns {string} */ function foldDe(v) { return String(v == null ? '' : v).trim().toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss'); }
    /** @type {Record<string,string>} */ var muscleAlias = {};
    (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).forEach(function (/** @type {any} */ m) {
      if (!m || m.Muscle == null) return;
      var de = foldDe(m.Name_DE);
      if (de) muscleAlias[de] = foldDe(m.Muscle);
    });
    /** @type {Record<string,{group:string, restH:number, hours:number, ruleId:string}>} */ var restBlocked = {}; // hard rules only: the muscle groups off-limits today
    // reverse alias: catalogue key -> German sheet name, for the user-facing rest messages
    /** @type {Record<string,string>} */ var muscleDeOf = {};
    (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).forEach(function (/** @type {any} */ m) { if (m && m.Muscle != null) muscleDeOf[foldDe(m.Muscle)] = String(m.Name_DE == null ? '' : m.Name_DE).trim(); });
    prefs.forEach(function (/** @type {any} */ p) {
      if (p.Rule_Type !== 'rest_min_hours' || !p.Rule_Json) return;
      var restH = Number(p.Rule_Json.rest_h);
      var g = String(p.Scope_Value == null ? '' : p.Scope_Value).trim();
      if (!(isFinite(restH) && restH >= 1 && restH <= 168)) return;
      // Scope_Type global (or Scope_Value "alle"/"all") = the rest window applies to EVERY muscle group
      var globalRest = String(p.Scope_Type == null ? '' : p.Scope_Type).toLowerCase() === 'global' || /^(alle|all)$/i.test(g);
      if (!globalRest && !g) return;
      if (!globalRest) { // never a silent no-op (D29): a Scope_Value no known muscle group matches is reported, with the known names
        var fk = muscleAlias[foldDe(g)] || foldDe(g);
        var known = Object.keys(lastTrainedMs).concat((Array.isArray(input.muscleGroups) ? input.muscleGroups : []).map(function (/** @type {any} */ m) { return foldDe(m && m.Muscle); }));
        if (known.indexOf(fk) < 0) warnings.push({ code: 'rest_unknown_group', msg: 'Ruhezeit-Regel ' + (p.Rule_ID || 'ohne ID') + ': unbekannte Muskelgruppe „' + g + '“ — bekannte Gruppen: ' + (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).map(function (/** @type {any} */ m) { return String(m && (m.Name_DE || m.Muscle)); }).join(', ') });
      }
      var keys = globalRest ? Object.keys(lastTrainedMs) : [muscleAlias[foldDe(g)] || foldDe(g)]; // German Scope_Value resolves to the catalogue key
      keys.forEach(function (/** @type {string} */ k) {
        var last = lastTrainedMs[k];
        if (last == null) return;
        var hours = (dayMs - last) / 3600000;
        if (hours < 0 || hours >= restH) return;
        var label = muscleDeOf[k] || (globalRest ? k : g); // the German sheet name when the sheet knows the group
        if (p.Priority !== 'hard') { warnings.push({ code: 'rest_soft', msg: label + ': Ruhezeit ' + d2(hours) + 'h < ' + d2(restH) + 'h, aber Regel ' + (p.Rule_ID || 'ohne ID') + ' ist soft — nur Hinweis, kein Ausschluss' }); return; }
        if (restBlocked[k]) return;
        restBlocked[k] = { group: label, restH: restH, hours: r2(hours), ruleId: p.Rule_ID || '' };
        warnings.push({ code: 'rest_block', msg: label + ': Ruhezeit ' + d2(hours) + 'h < ' + d2(restH) + 'h (Regel ' + (p.Rule_ID || 'ohne ID') + ') — Übungen dieser Muskelgruppe sind heute nicht verfügbar' });
      });
    });
    /** A rest rule reason for this catalogue entry, '' when every direct group is rested. @param {any} e @returns {string} */
    function restWhyOf(e) {
      for (var i = 0; i < (e.direct || []).length; i++) {
        var blk = restBlocked[foldDe(e.direct[i])];
        if (blk) return 'Ruhezeit ' + blk.group + ' ' + d2(blk.hours) + 'h < ' + d2(blk.restH) + 'h (Regel ' + (blk.ruleId || 'ohne ID') + ')';
      }
      return '';
    }

    // --- today's exercises come from the week plan (frozen, else computed now); an unplanned day is planned alone around the other days ---
    var weekInput = Object.assign({}, input, { date: date, coreGroups: coreGroups, rules: rules });
    /** @type {any} */ var weekPlanRes = input.frozenWeek && input.frozenWeek.ok && Array.isArray(input.frozenWeek.days) ? input.frozenWeek
      : Array.isArray(input.weekPlan) && input.weekPlan.length ? planWeek(weekInput, params) : null;
    var days = (weekPlanRes && weekPlanRes.ok && weekPlanRes.days) || [];
    var dayEntry = days.filter(function (/** @type {any} */ d) { return d.date === date; })[0] || null;
    var history = performed((input.weekRows || []).filter(function (/** @type {any} */ r) { return rules.weekOf(isoDay(r.Date)) === weekStart; }), input.aliasMap || {}, cat);
    if (!dayEntry) {
      weekPlanRes = planWeek(Object.assign({}, weekInput, { weekPlan: [{ date: date, gymId: input.gymId, minutes: input.timeBudgetMin }] }), params);
      if (!weekPlanRes.ok) return fail(weekPlanRes.err);
      dayEntry = weekPlanRes.days[0];
    }
    (weekPlanRes.warnings || []).forEach(function (/** @type {any} */ w) { warnings.push(w); });
    if (!dayEntry.exercises.length && (dayEntry.unresolved === true || dayEntry.missed === true)) return fail('Der ' + date + ' ist vergangen' + (dayEntry.unresolved === true ? ' und wurde bereits trainiert (Übungen nicht dem Katalog zugeordnet)' : ' und wurde nicht trainiert') + '; es gibt keinen Plan mehr für diesen Tag');
    if (!dayEntry.exercises.length) return fail('Keine verfügbaren Übungen für den ' + date + ' (Gym-Ausstattung, Zeitbudget und Ruhezeiten prüfen)');

    // --- internal item list ---
    /** @type {any[]} */ var items = dayEntry.exercises.map(function (/** @type {any} */ x, /** @type {number} */ i) {
      return { pos: i + 1, exerciseId: String(x.exerciseId), sets: Number(x.sets), group: x.supersetGroup ? String(x.supersetGroup) : null,
        repMin: Number(x.repMin) || null, repMax: Number(x.repMax) || null, structure: x.structure || 'straight', rir: parseRir(x.targetRir),
        restSec: Number(x.restSec) || null, note: '', cue: '', unavailable: false, unavailableWhy: '', e: cat[String(x.exerciseId)] };
    });
    var unknown = items.filter(function (/** @type {any} */ it) { return !it.e; });
    if (unknown.length) return fail('Übung nicht im Katalog: ' + unknown.map(function (/** @type {any} */ u) { return u.exerciseId; }).join(', '));
    // learned substitution preferences (validated by Api_learning)
    (input.substitutions || []).forEach(function (/** @type {any} */ sub) {
      var c = cat[String(sub.to)], from = String(sub.from);
      if (!c || !c.mapped || excluded(prefs, c) || !availability(c, gym, gymEq).ok) return;
      if (items.some(function (it) { return it.exerciseId === c.id; })) {
        // the replacement is already planned today: the disliked exercise just drops out
        items = items.filter(function (it) { return it.exerciseId !== from; });
        return;
      }
      items.forEach(function (it) { if (it.exerciseId === from) { it.exerciseId = c.id; it.e = c; } });
    });
    var unitType = unitTypeOf(items, cat, lowerMuscles);
    var sessionType = unitType === UNIT_ENUM.fullbody ? 'Full Body' : unitType;

    // --- P8 weekly minimum: every coarse pattern (push/pull/squat/hinge) that this session trains gets one top-set exercise per week, except in a deload.
    // The first session of the week that trains the pattern carries it (earlier top-set rows of the week and top-set items of this session count). ---
    /** @type {Record<string,{pat:string, tried:any[], cands:any[]}>} */ var weekMin = {}; var wmGroup = /** @type {Record<number,any>} */ ({}); // C3b: patterns whose promotion this session attempted (remembers the candidates for a fallback)
    if (!input.deload) {
      /** @type {Record<string,boolean>} */ var haveTop = {};
      weekRows.forEach(function (/** @type {any} */ r) {
        if (String(r.Role) !== 'top') return;
        var re = cat[String(r.Exercise_ID)]; var rp = re ? coarsePattern(re.movementPattern) : '';
        if (rp) haveTop[rp] = true;
      });
      (Array.isArray(input.plannedTopIds) ? input.plannedTopIds : []).forEach(function (/** @type {any} */ id) { var pe = cat[String(id)]; var pp = pe ? coarsePattern(pe.movementPattern) : ''; if (pp) haveTop[pp] = true; }); // earlier planned days of the same week (week-plan popup)
      items.forEach(function (it) { var ip = it.e ? coarsePattern(it.e.movementPattern) : ''; if (ip && it.structure === 'topset_backoff') haveTop[ip] = true; });
      /** @type {Record<string,any[]>} */ var byPattern = {};
      items.forEach(function (it) { var ip = it.e ? coarsePattern(it.e.movementPattern) : ''; if (ip && !haveTop[ip] && availability(it.e, gym, gymEq).ok && it.structure !== 'topset_backoff') (byPattern[ip] = byPattern[ip] || []).push(it); });
      Object.keys(byPattern).sort().forEach(function (pat) {
        var sortedC = byPattern[pat].slice().sort(function (a, b) {
          return (a.group ? 1 : 0) - (b.group ? 1 : 0) || (a.e.unilateral ? 1 : 0) - (b.e.unilateral ? 1 : 0) || (b.e.anchor ? 1 : 0) - (a.e.anchor ? 1 : 0) || b.sets - a.sets || a.pos - b.pos;
        });
        var c = sortedC[0];
        weekMin[pat] = { pat: pat, tried: [c], cands: sortedC };
        var tBefore = minutesOf(items), oldGroup = c.group;
        wmGroup[c.pos] = oldGroup;
        c.structure = 'topset_backoff'; c.group = null;
        // unpairing a superset costs time: never push a session that fits over its time limit for the weekly minimum
        var tCap = rules.estimateMinutes({ plan: { exercises: [] }, weekday: weekday }, params).cap;
        var tLimit = Math.min(typeof input.timeBudgetMin === 'number' ? input.timeBudgetMin : tCap, tCap);
        var tAfter = minutesOf(items);
        if (tAfter > tLimit && tAfter > tBefore) { c.structure = 'straight'; c.group = oldGroup; warnings.push({ code: 'topset_skipped_time', msg: c.e.name + ': Wochenminimum-Top-Set würde die Zeit sprengen, nicht gesetzt' }); delete weekMin[pat]; return; }
        warnings.push({ code: 'topset_promoted', msg: c.e.name + ': Top-Set (Wochenminimum Bewegungsmuster ' + pat + ')' });
      });
    }

    var source = 'weekplan';
    // P8: shape of every top-set exercise: top reps in top.reps.min..max, one top set plus at least backoff.sets back-offs
    /** Raise a top-set item to top + back-offs. Extra sets, in order: (1) volume-neutral from other non-top-set exercises sharing a direct muscle (never below 2 sets),
     * (2) same from exercises sharing a direct/indirect muscle, (3) grow the exercise itself when the session time limit and the week corridor of its direct muscles still allow it (#124).
     * Steps (2) and (3) (allowGrow) are only for exercises the template itself marks as top-set; the weekly-minimum promotion of another exercise stays strictly time- and volume-neutral with direct-muscle donors (C3b).
     * @param {any} it @param {boolean} [allowGrow] @returns {boolean} false (nothing changed) when not fundable */
    function fundTop(it, allowGrow) {
      if (it.sets >= minTopSets) return true;
      var need = minTopSets - it.sets;
      /** @type {any[]} */ var taken = [];
      var shared = function (/** @type {any} */ x) { return x.e.direct.filter(function (/** @type {string} */ g) { return it.e.direct.indexOf(g) >= 0; }).length; };
      var sharedAny = function (/** @type {any} */ x) { return x.e.direct.concat(x.e.indirect).filter(function (/** @type {string} */ g) { return it.e.direct.indexOf(g) >= 0 || it.e.indirect.indexOf(g) >= 0; }).length; };
      for (var tier = 0; tier < (allowGrow ? 2 : 1); tier++) {
        while (need > 0) {
          var donor = items.filter(function (x) { return x !== it && x.structure !== 'topset_backoff' && x.sets > 2 && !x.unavailable && availability(x.e, gym, gymEq).ok && (tier === 0 ? shared(x) : sharedAny(x)) > 0; })
            .sort(function (a, b) { return b.sets - a.sets || b.pos - a.pos; })[0];
          if (!donor) break;
          donor.sets -= 1; need -= 1; taken.push(donor);
        }
      }
      if (need && allowGrow && !it.group) { // growth: only whole-session time limit + week corridor decide (a superset member stays as is)
        var tCapG = rules.estimateMinutes({ plan: { exercises: [] }, weekday: weekday }, params).cap;
        var tLimitG = Math.min(typeof input.timeBudgetMin === 'number' ? input.timeBudgetMin : tCapG, tCapG);
        var sessCapG = typeof params['session.group_cap'] === 'number' ? params['session.group_cap'] : Infinity;
        var minBefore = minutesOf(items), volBefore = planVol(items);
        var sets0 = it.sets;
        it.sets += need;
        var minAfter = minutesOf(items);
        var corridorOk = it.e.direct.every(function (/** @type {string} */ m) {
          var capKeyG = 'cap.week.' + m.toLowerCase().replace(/ /g, '_');
          var weekMaxG = typeof params[capKeyG] === 'number' ? params[capKeyG] : params['corridor.target.max'];
          var added = need; // each added set is one direct set of m
          return (volBefore[m] || 0) + added <= sessCapG + 1e-9 && (weekVol.byGroup[m] || 0) + (volBefore[m] || 0) + added <= weekMaxG + 1e-9;
        });
        if (minAfter <= tLimitG + 1e-9 || minAfter <= minBefore + 1e-9) { if (corridorOk) need = 0; }
        if (need) it.sets = sets0;
      }
      if (need) { taken.forEach(function (x) { x.sets += 1; }); return false; }
      it.sets = minTopSets;
      return true;
    }
    /** @param {any} it */
    function clampTopReps(it) {
      if (topRepsMin === null || topRepsMax === null) return;
      var fits = it.repMin && it.repMin <= topRepsMax; // a template range above the top-set window (8-12) restarts at the window, never collapses to its upper edge
      var lo = fits ? Math.max(it.repMin, topRepsMin) : topRepsMin;
      var hi = fits && it.repMax ? Math.min(Math.max(it.repMax, lo), topRepsMax) : topRepsMax;
      it.repMin = lo; it.repMax = hi;
    }
    items.forEach(function (it) {
      if (it.structure !== 'topset_backoff' || input.deload) return; // a deload keeps the template sets and reps
      if (it.sets < minTopSets) {
        if (!fundTop(it, wmGroup[it.pos] === undefined)) { // not fundable without exceeding the week corridor / time: stay a straight exercise instead of growing the session
          it.structure = 'straight';
          if (wmGroup[it.pos] !== undefined) it.group = wmGroup[it.pos]; // restore the superset pairing the weekly-minimum promotion removed
          warnings.push({ code: 'topset_dropped', msg: it.e.name + ': Top-Set + ' + (minTopSets - 1) + ' Back-offs nicht ohne Mehrvolumen möglich, bleibt Standardübung' });
          return;
        }
        warnings.push({ code: 'topset_sets', msg: it.e.name + ': Top-Set + mindestens ' + (minTopSets - 1) + ' Back-off-Sätze' });
      }
      clampTopReps(it);
    });
    // C3b: the weekly minimum must survive a funding/corridor failure: try the next candidate of the pattern, else warn explicitly (never silent)
    Object.keys(weekMin).sort().forEach(function (pat) {
      var wm = weekMin[pat];
      var stillTop = items.some(function (it) { return it.structure === 'topset_backoff' && it.e && coarsePattern(it.e.movementPattern) === pat; });
      if (stillTop) return;
      var tCap2 = rules.estimateMinutes({ plan: { exercises: [] }, weekday: weekday }, params).cap;
      var tLimit2 = Math.min(typeof input.timeBudgetMin === 'number' ? input.timeBudgetMin : tCap2, tCap2);
      for (var ci3 = 0; ci3 < wm.cands.length; ci3++) {
        var cand0 = wm.cands[ci3];
        // fromTargets copies the items: re-resolve the candidate in the live list by position, never by object identity
        var cand = items.filter(function (x) { return x.pos === cand0.pos; })[0];
        if (!cand || wm.tried.some(function (t) { return t.pos === cand.pos; }) || cand.unavailable || cand.structure === 'topset_backoff') continue;
        wm.tried.push(cand);
        var tB = minutesOf(items), oG = cand.group, oSets = cand.sets;
        cand.structure = 'topset_backoff'; cand.group = null;
        var tA = minutesOf(items);
        if ((tA > tLimit2 && tA > tB) || !fundTop(cand)) { cand.structure = 'straight'; cand.group = oG; cand.sets = oSets; continue; }
        clampTopReps(cand);
        warnings.push({ code: 'topset_promoted', msg: cand.e.name + ': Top-Set (Wochenminimum Bewegungsmuster ' + pat + ', Ersatzkandidat)' });
        return;
      }
      warnings.push({ code: 'topset_week_min_missed', msg: 'Wochenminimum Top-Set für Bewegungsmuster ' + pat + ' nicht erreichbar (keine finanzierbare Übung in dieser Einheit)' });
    });
    /** @param {any} a @param {any} b @returns {boolean} both may share one superset (preferences, gym quirks) */
    function pairOk(a, b) { return supersetAllowed(a.e, b.e, prefs, gym); }
    /** Dissolves supersets that violate a preference/quirk (base plan rule, with a warning). */
    function dissolveInvalid() {
      /** @type {Record<string,number>} */ var tags = {};
      items.forEach(function (it) { if (it.group) /** @type {any} */ (tags)[it.group] = 1; });
      Object.keys(tags).forEach(function (tag) {
        var m = items.filter(function (it) { return it.group === tag; });
        var bad = m.length < 2 || m.some(function (x) { return m.some(function (y) { return x !== y && !pairOk(x, y); }); });
        if (!bad) return;
        m.forEach(function (it) { it.group = null; });
        if (m.length > 1) warnings.push({ code: 'superset_dissolved', msg: 'Supersatz ' + tag + ' aufgelöst (Präferenz/Gerätefakt): ' + m.map(function (x) { return x.e.name; }).join(' + ') });
      });
    }
    /** Apply active `pairing` Preferences rules (`Rule_Json: { pair: [tokenA, tokenB] }`) instead of hardcoded exercise pairings. */
    function applyPairingPrefs() {
      var pairN = 0;
      prefs.forEach(function (p) {
        if (p.Rule_Type !== 'pairing' || !p.Rule_Json || !Array.isArray(p.Rule_Json.pair) || p.Rule_Json.pair.length !== 2) return;
        var a = items.filter(function (it) { return !it.unavailable && matchesExerciseToken(p.Rule_Json.pair[0], it.e); })[0];
        var b = items.filter(function (it) { return it !== a && !it.unavailable && matchesExerciseToken(p.Rule_Json.pair[1], it.e); })[0];
        if (!a || !b || (a.group && a.group === b.group) || !pairOk(a, b)) return;
        [a, b].forEach(function (x) {
          if (x.group) items.forEach(function (o) { if (o !== x && o.group === x.group && items.filter(function (z) { return z.group === x.group; }).length === 2) o.group = null; });
          x.group = null;
        });
        pairN++;
        a.group = b.group = 'PR' + pairN;
      });
    }

    // --- availability + swap proposals ---
    /** @type {any[]} */ var proposals = [];
    /** @param {any} it */
    function groupSet(it) { return it.e.direct.slice().sort().join('|'); }
    items.forEach(function (it) {
      var restWhy = restWhyOf(it.e);
      if (restWhy) { // hard rest rule: stays in the plan, flagged; the plan creation offers alternatives of OTHER (non-resting) muscles as individually selectable swap proposals
        it.unavailable = true; it.unavailableWhy = restWhy;
        warnings.push({ code: 'rest_block_item', msg: it.e.name + ': ' + restWhy });
        var restInPlan = new Set(items.map(function (/** @type {any} */ x) { return x.exerciseId; }));
        var restCands = Object.keys(cat).map(function (/** @type {string} */ id) { return cat[id]; }).filter(function (/** @type {any} */ c) {
          if (c.id === it.exerciseId || restInPlan.has(c.id) || !c.mapped || !c.direct.length) return false;
          if (restWhyOf(c)) return false; // alternatives of a resting muscle group are blocked too
          if (!availability(c, gym, gymEq).ok) return false;
          if (it.group) return items.filter(function (/** @type {any} */ m) { return m.group === it.group && m !== it; }).every(function (/** @type {any} */ m) { return pairOk({ e: c }, m); });
          return true;
        }).sort(function (/** @type {any} */ a, /** @type {any} */ b) {
          var ka = [a.eqType === it.e.eqType ? 0 : 1, a.unilateral === it.e.unilateral ? 0 : 1, (a.indirect.length > 0) === (it.e.indirect.length > 0) ? 0 : 1];
          var kb = [b.eqType === it.e.eqType ? 0 : 1, b.unilateral === it.e.unilateral ? 0 : 1, (b.indirect.length > 0) === (it.e.indirect.length > 0) ? 0 : 1];
          for (var i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
          return a.id < b.id ? -1 : 1;
        }).slice(0, MAX_ALTERNATIVES);
        restCands.forEach(function (/** @type {any} */ c) {
          /** @type {Record<string,number>} */ var imp = {};
          contributions(c, it.sets, imp, 1); contributions(it.e, it.sets, imp, -1);
          proposals.push({ id: 'swap:' + it.exerciseId + ':' + c.id, kind: 'swap', exerciseId: it.exerciseId, to: c.id,
            label: it.e.name + ' -> ' + c.name + ' (' + restWhy + ')', minSaved: 0, weekImpact: cleanImpact(imp), reason: restWhy, applied: false });
        });
        if (!restCands.length) warnings.push({ code: 'rest_no_alternative', msg: it.e.name + ': ' + restWhy + ', keine Alternative einer anderen Muskelgruppe gefunden (bleibt im Plan, markiert)' });
        return;
      }
      var av = availability(it.e, gym, gymEq);
      if (av.ok) return;
      it.unavailable = true; it.unavailableWhy = av.why;
      var inPlan = new Set(items.map(function (x) { return x.exerciseId; }));
      var cands = Object.keys(cat).map(function (id) { return cat[id]; }).filter(function (c) {
        if (c.id === it.exerciseId || inPlan.has(c.id) || !c.mapped || !c.direct.length || groupSet({ e: c }) !== groupSet(it)) return false;
        if (restWhyOf(c)) return false; // never propose an alternative of a muscle group that is resting
        if (!availability(c, gym, gymEq).ok) return false;
        if (it.group) return items.filter(function (m) { return m.group === it.group && m !== it; }).every(function (m) { return pairOk({ e: c }, m); });
        return true;
      }).sort(function (a, b) {
        var ka = [a.eqType === it.e.eqType ? 0 : 1, a.unilateral === it.e.unilateral ? 0 : 1, (a.indirect.length > 0) === (it.e.indirect.length > 0) ? 0 : 1];
        var kb = [b.eqType === it.e.eqType ? 0 : 1, b.unilateral === it.e.unilateral ? 0 : 1, (b.indirect.length > 0) === (it.e.indirect.length > 0) ? 0 : 1];
        for (var i = 0; i < 3; i++) if (ka[i] !== kb[i]) return ka[i] - kb[i];
        return a.id < b.id ? -1 : 1;
      }).slice(0, MAX_ALTERNATIVES);
      if (!cands.length) warnings.push({ code: 'unavailable_no_alternative', msg: it.e.name + ': ' + av.why + ', keine Alternative gefunden (bleibt im Plan, markiert)' });
      cands.forEach(function (c) {
        /** @type {Record<string,number>} */ var impact = {};
        contributions(c, it.sets, impact, 1); contributions(it.e, it.sets, impact, -1);
        proposals.push({ id: 'swap:' + it.exerciseId + ':' + c.id, kind: 'swap', exerciseId: it.exerciseId, to: c.id,
          label: it.e.name + ' -> ' + c.name + ' (' + av.why + ')', minSaved: 0, weekImpact: cleanImpact(impact), reason: av.why, applied: false });
      });
    });
    /** @param {any} e @param {number} sets @param {Record<string,number>} acc @param {number} sign */
    function contributions(e, sets, acc, sign) {
      e.direct.forEach(function (/** @type {string} */ g) { acc[g] = (acc[g] || 0) + sign * sets; });
      e.indirect.forEach(function (/** @type {string} */ g) { acc[g] = (acc[g] || 0) + sign * sets * indW; });
    }
    /** @param {Record<string,number>} acc */
    function cleanImpact(acc) {
      /** @type {Record<string,number>} */
      var o = {};
      Object.keys(acc).forEach(function (g) { if (Math.abs(acc[g]) > 1e-9) o[g] = r2(acc[g]); });
      return o;
    }

    // apply accepted swaps (first accepted alternative per exercise wins)
    proposals.filter(function (p) { return p.kind === 'swap' && accepted.has(p.id); }).forEach(function (p) {
      var it = items.filter(function (x) { return x.exerciseId === p.exerciseId; })[0];
      if (!it || !it.unavailable) return;
      it.exerciseId = p.to; it.e = cat[p.to]; it.unavailable = false; it.unavailableWhy = ''; p.applied = true;
    });
    dissolveInvalid();
    applyPairingPrefs();

    // --- time model ---
    /** @param {any[]} list */
    function timed(list) {
      return list.map(function (it) {
        return { exerciseId: it.exerciseId, kind: it.e.indirect.length ? 'multi' : 'iso', sets: it.sets, supersetGroup: it.group, group: it.e.direct[0], unavailable: it.unavailable || undefined };
      });
    }
    /** @param {any[]} list @returns {number} */
    function minutesOf(list, /** @type {Record<string,any>|null} */ customParams = null) { return rules.estimateMinutes({ plan: { exercises: timed(list) }, weekday: weekday }, customParams || params).minutes; }
    var cap = rules.estimateMinutes({ plan: { exercises: [] }, weekday: weekday }, params).cap;
    var budget = typeof input.timeBudgetMin === 'number' ? input.timeBudgetMin : cap;
    var limit = Math.min(budget, cap);
    /** @param {any[]} list @returns {Record<string,number>} fractional plan sets per group */
    function planVol(list) {
      /** @type {Record<string,number>} */ var acc = {};
      list.forEach(function (it) { contributions(it.e, it.sets, acc, 1); });
      return acc;
    }
    /** @param {any[]} list @returns {any[]} deep-enough copy */
    function copy(list) { return list.map(function (it) { return Object.assign({}, it); }); }

    // --- time-fit proposals: simulate the chain, mark accepted ones, apply them to the real item list ---
    /** C3a: a top-set exercise at its form (top + back-offs) is never cut or dropped by the time chain; the gap is warned instead. @param {any} it */
    function topFormLocked(it) { return !input.deload && it.structure === 'topset_backoff' && it.sets <= minTopSets; }
    var sim = copy(items);
    var steps = 0;
    /** @type {Array<{p:any, apply:(list:any[])=>void}>} */ var chain = [];
    var tagN = 0;
    while (minutesOf(sim) > limit && steps++ < MAX_STEPS) {
      var before = minutesOf(sim);
      var loose = sim.filter(function (it) { return !it.group && !it.unavailable && !it.e.indirect.length; });
      /** @type {any} */ var bestPair = null;
      for (var i = 0; i < loose.length; i++) {
        for (var j = i + 1; j < loose.length; j++) {
          if (!pairOk(loose[i], loose[j])) continue;
          var t = copy(sim);
          var tag = 'P' + (tagN + 1);
          t.filter(function (x) { return x.exerciseId === loose[i].exerciseId || x.exerciseId === loose[j].exerciseId; }).forEach(function (x) { x.group = tag; });
          var saved = before - minutesOf(t);
          var diffMuscle = loose[i].e.direct[0] !== loose[j].e.direct[0] ? 1 : 0;
          if (saved > 0 && (!bestPair || saved > bestPair.saved || (saved === bestPair.saved && diffMuscle > bestPair.diffMuscle))) bestPair = { a: loose[i], b: loose[j], saved: saved, diffMuscle: diffMuscle, tag: tag, state: t };
        }
      }
      if (bestPair) {
        tagN++;
        var ida = bestPair.a.exerciseId, idb = bestPair.b.exerciseId;
        chain.push({ p: { id: 'superset:' + ida + '+' + idb, kind: 'superset', exerciseId: ida, with: idb, label: bestPair.a.e.name + ' + ' + bestPair.b.e.name + ' als Supersatz', minSaved: r2(bestPair.saved), weekImpact: {}, reason: 'Zeit: ' + r2(before) + ' > ' + limit + ' min', applied: false },
          apply: (function (a, b, tg) { return function (/** @type {any[]} */ list) { list.forEach(function (x) { if (x.exerciseId === a || x.exerciseId === b) x.group = tg; }); }; })(ida, idb, bestPair.tag) });
        sim = bestPair.state;
        continue;
      }
      // cut one set: group with the largest week buffer
      var totals = planVol(sim);
      /** @param {string} g @returns {number} */
      var buffer = function (g) {
        var capKey = 'cap.week.' + g.toLowerCase().replace(/ /g, '_');
        var top = typeof params[capKey] === 'number' ? params[capKey] : params['corridor.target.max'];
        return top - ((weekVol.byGroup[g] || 0) + (totals[g] || 0));
      };
      var droppable = sim.filter(function (it) { return it.sets > 1 && !it.unavailable && !topFormLocked(it); });
      if (!droppable.length) {
        // no more sets to cut -> drop the whole exercise with the smallest time saving that still helps, largest week buffer first
        var dropEx = sim.filter(function (it) { return !it.unavailable && !it.e.anchor && !topFormLocked(it); });
        if (!dropEx.length) break;
        var exGroups = Array.from(new Set(dropEx.map(function (it) { return it.e.direct[0] || it.exerciseId; })));
        exGroups.sort(function (a, b) { return (buffer(b) - buffer(a)) || ((totals[b] || 0) - (totals[a] || 0)); });
        /** @type {any} */ var pickEx = null; var afterEx = before;
        for (var gi2 = 0; gi2 < exGroups.length && !pickEx; gi2++) {
          var candsEx = dropEx.filter(function (it) { return (it.e.direct[0] || it.exerciseId) === exGroups[gi2]; });
          for (var ci2 = 0; ci2 < candsEx.length; ci2++) {
            var savedEx = before - minutesOf(sim.filter(function (x) { return x.exerciseId !== candsEx[ci2].exerciseId; }));
            if (savedEx > 1e-9) { pickEx = candsEx[ci2]; afterEx = before - savedEx; break; }
          }
        }
        if (!pickEx) break;
        var impEx = {}; contributions(pickEx.e, pickEx.sets, impEx, -1);
        chain.push({ p: { id: 'drop:' + pickEx.exerciseId, kind: 'drop_exercise', exerciseId: pickEx.exerciseId, label: pickEx.e.name + ': Übung entfällt', minSaved: r2(before - afterEx), weekImpact: cleanImpact(impEx),
          reason: 'Zeit: ' + r2(before) + ' > ' + limit + ' min; keine Sätze mehr zum Kürzen' }, apply: (function (id) { return function (/** @type {any[]} */ list) { for (var k = list.length - 1; k >= 0; k--) if (list[k].exerciseId === id) list.splice(k, 1); }; })(pickEx.exerciseId) });
        sim = sim.filter(function (x) { return x.exerciseId !== pickEx.exerciseId; });
        continue;
      }
      var groupsLeft = Array.from(new Set(droppable.map(function (it) { return it.e.direct[0] || it.exerciseId; })));
      groupsLeft.sort(function (a, b) { return (buffer(b) - buffer(a)) || ((totals[b] || 0) - (totals[a] || 0)); });
      // first candidate (group order, then most sets) whose cut really saves time; never offer a 0-minute cut
      /** @type {any} */ var pick = null; var g0 = ''; var after = before;
      for (var gi = 0; gi < groupsLeft.length && !pick; gi++) {
        var cands2 = droppable.filter(function (it) { return (it.e.direct[0] || it.exerciseId) === groupsLeft[gi]; }).sort(function (a, b) { return ((a.structure === 'topset_backoff' && a.sets <= minTopSets ? 1 : 0) - (b.structure === 'topset_backoff' && b.sets <= minTopSets ? 1 : 0)) || (b.sets - a.sets); });
        for (var ci = 0; ci < cands2.length; ci++) {
          cands2[ci].sets -= 1;
          var aft = minutesOf(sim);
          if (before - aft > 1e-9) { pick = cands2[ci]; g0 = groupsLeft[gi]; after = aft; break; }
          cands2[ci].sets += 1;
        }
      }
      if (!pick) break;
      var cutNo = chain.filter(function (c) { return c.p.kind === 'time_cut' && c.p.exerciseId === pick.exerciseId; }).length + 1;
      /** @type {Record<string,number>} */ var imp = {}; contributions(pick.e, 1, imp, -1);
      chain.push({ p: { id: 'cut:' + pick.exerciseId + ':' + cutNo, kind: 'time_cut', exerciseId: pick.exerciseId, label: pick.e.name + ': 1 Satz weniger', minSaved: r2(before - after), weekImpact: cleanImpact(imp),
        reason: 'Zeit: ' + r2(before) + ' > ' + limit + ' min; Wochenpuffer ' + g0 + ' ' + r2(buffer(g0) + 1) }, apply: (function (id) { return function (/** @type {any[]} */ list) { list.forEach(function (x) { if (x.exerciseId === id) x.sets -= 1; }); }; })(pick.exerciseId) });
    }
    if (minutesOf(sim) > limit && sim.some(topFormLocked)) warnings.push({ code: 'topset_time_unfit', msg: 'Zeitlimit wird nicht erreicht; Top-Sets werden nicht unter ihre Form (Top-Set + Back-offs) gekürzt, Einheit bleibt über ' + limit + ' min' });
    chain.forEach(function (c) {
      c.p.applied = accepted.has(c.p.id);
      proposals.push(c.p);
      if (c.p.applied) c.apply(items);
    });
    var known = new Set(proposals.map(function (p) { return p.id; }));
    (input.accepted || []).forEach(function (/** @type {string} */ id) { if (!known.has(id)) warnings.push({ code: 'unknown_proposal', msg: 'Übernommene ID ist nicht in den aktuellen Vorschlägen: ' + id }); });
    dissolveInvalid();

    // --- render ---
    var estMin = minutesOf(items);
    var baselineParams = Object.assign({}, params);
    delete baselineParams['learning.runtime.calibration.min'];
    var baselineEstMin = minutesOf(items, baselineParams);
    if (estMin > limit) warnings.push({ code: 'over_time', msg: 'geschätzt ' + d2(estMin) + ' min > ' + limit + ' min (Vorschläge offen)' });
    items.forEach(function (it) { if (it.unavailable) warnings.push({ code: 'unavailable', msg: it.e.name + ': ' + it.unavailableWhy }); });

    /** @param {any} it @returns {any} */
    function partOf(it) {
      return { exerciseId: it.exerciseId, name: it.e.name, slotId: 'slot_' + it.pos, gymBound: it.e.gymBound, plateStep: it.e.plateStep || undefined,
        repRange: it.repMin && it.repMax ? { min: it.repMin, max: it.repMax } : undefined, targetRir: it.rir }; // D111: each part progresses on its own range/RIR
    }
    /** @param {any} it @param {number} idx @returns {string} */
    function roleOf(it, idx) { return it.structure === 'topset_backoff' ? (idx === 0 ? 'top' : 'backoff') : 'work'; }
    /** @param {any} it @param {number} idx @returns {number|undefined} */
    function repsOf(it, idx) {
      if (it.structure === 'topset_backoff') { var bo = backoffRange(); return idx === 0 ? (it.repMin || undefined) : (bo ? bo.min : (it.repMin || undefined)); } // D111: back-offs at the bottom of the back-off range, not the top-set range
      return it.repMax || it.repMin || undefined;
    }
    /** @returns {{min:number,max:number}|null} back-off rep range (params backoff.reps.*, D54), null when the params are absent */
    function backoffRange() {
      return typeof params['backoff.reps.min'] === 'number' && typeof params['backoff.reps.max'] === 'number' ? { min: params['backoff.reps.min'], max: params['backoff.reps.max'] } : null;
    }
    /** @param {any} it @returns {string} */
    function regionOf(it) { return it.e.direct.some(function (/** @type {string} */ g) { return lowerMuscles.indexOf(g) >= 0; }) ? 'lower' : 'upper'; } // lowerMuscles = input.lowerMuscles (Config plan.lower_muscles im Sheet, nie hartkodiert)

    /** @type {any[]} */ var planEx = [];
    /** @type {Set<string>} */ var done = new Set();
    items.forEach(function (it) {
      if (done.has(it.exerciseId)) return;
      var members = it.group ? items.filter(function (x) { return x.group === it.group; }) : [it];
      if (members.length < 2) {
        done.add(it.exerciseId);
        var sets = [];
        for (var s = 0; s < it.sets; s++) sets.push({ role: roleOf(it, s), reps: repsOf(it, s) });
        planEx.push({ kind: 'single', exerciseId: it.exerciseId, name: it.e.name, slotId: 'slot_' + it.pos, gymBound: it.e.gymBound, newDevice: false, assisted: it.e.assisted, plateStep: it.e.plateStep || undefined,
          restSec: it.restSec || undefined, repRange: it.repMin && it.repMax ? { min: it.repMin, max: it.repMax } : undefined, targetRir: it.rir, region: regionOf(it), topSet: it.structure === 'topset_backoff', backoffRepRange: it.structure === 'topset_backoff' ? (backoffRange() || undefined) : undefined,
          note: it.unavailable ? ('nicht verfügbar: ' + it.unavailableWhy + (it.note ? ' | ' + it.note : '')) : it.note, cue: it.cue || undefined, unavailable: it.unavailable || undefined, sets: sets });
        return;
      }
      // superset: the member with MORE sets starts the round; in later rounds it runs solo-free (PlanRound.solo)
      var ord = members.slice().sort(function (a, b) { return b.sets - a.sets || a.pos - b.pos; });
      ord.forEach(function (m) { done.add(m.exerciseId); });
      var nRounds = ord[0].sets;
      var rounds = [];
      for (var r = 0; r < nRounds; r++) {
        var inRound = ord.filter(function (m) { return m.sets > r; });
        rounds.push({ solo: inRound.length === 1 ? true : undefined, parts: inRound.map(function (m) { return { reps: repsOf(m, r) }; }) });
      }
      planEx.push({ kind: 'superset', slotId: 'slot_' + ord[0].pos, parts: ord.map(partOf), rounds: rounds, restSec: ord[0].restSec || undefined,
        targetRir: ord[0].rir, region: regionOf(ord[0]), note: ord.map(function (m) { return m.note; }).filter(Boolean).join(' | '), cue: ord.filter(function (m) { return m.cue; }).map(function (m) { return m.e.name + ': ' + m.cue; }).join(' | ') || undefined, // names the part: one cue line under the whole superset
        unavailable: ord.some(function (m) { return m.unavailable; }) || undefined });
    });
    var plan = { sessionType: sessionType, unitType: unitType, gymId: input.gymId, date: date, timeBudgetMin: input.timeBudgetMin, exercises: planEx };

    // --- validate (volume of the applied plan on top of the logged week, time utilization) ---
    var vp = rules.validatePlan({ plan: { sessions: [{ date: date, weekday: weekday, exercises: timed(items).map(function (e) { return Object.assign({}, e, { kind: e.kind, supersetGroup: e.supersetGroup }); }) }] },
      ctx: { exerciseMap: exerciseMap, coreGroups: coreGroups, weekVolume: weekVol.byGroup, weekExerciseDates: history.done, preferences: prefs, restBlocked: restBlocked, dayBudgetMin: { [weekday]: budget } } }, params);
    (vp.warnings || []).forEach(function (/** @type {any} */ w) { warnings.push({ code: w.code, msg: w.msg_de || w.msg }); }); // msg shown to the user = the German text; the raw English msg stays in vp.warnings
    var pv = planVol(items);
    /** @type {Record<string,number>} */ var weekAfter = {};
    Object.keys(weekVol.byGroup).concat(Object.keys(pv)).forEach(function (g) { weekAfter[g] = r2((weekVol.byGroup[g] || 0) + (pv[g] || 0)); });
    var topIds = items.filter(function (it) { return it.structure === 'topset_backoff' && !it.unavailable; }).map(function (it) { return it.exerciseId; });
    return { topIds: topIds, ok: vp.ok, source: source, plan: plan, proposals: proposals, estMin: r2(estMin), baselineEstMin: r2(baselineEstMin), weekAfter: weekAfter, validation: vp, warnings: warnings };
  }

  /**
   * F3: dates (of the week of `input.date`) on which each catalogue exercise was performed, from `input.weekRows`. Same facts replanFrom uses.
   * @param {any} input planner input (date, weekRows, aliasMap, prefs, exercises ...) @returns {Record<string,string[]>} exerciseId -> ISO dates
   */
  function performedDates(input) {
    var rules = rulesOf(input), weekStart = rules.weekOf(isoDay(input.date));
    var prefs = (input.prefs || []).map(normPref).filter(function (/** @type {any} */ p) { return p.Active; });
    var rows = (input.weekRows || []).filter(function (/** @type {any} */ r) { return rules.weekOf(isoDay(r.Date)) === weekStart; });
    return performed(rows, input.aliasMap || {}, catalogue(input, prefs)).done;
  }

  return { planDay: planDay, planWeek: planWeek, replanFrom: replanFrom, performedDates: performedDates, freezeDecision: freezeDecision, weekDeviation: weekDeviation, rpeVolMod: rpeVolMod, weekInputHash: weekInputHash, UNIT_ENUM: UNIT_ENUM, availability: availability, catalogue: catalogue, parseRir: parseRir, coarsePattern: coarsePattern };
})();

if (typeof module !== 'undefined') module.exports = PlanCore;
