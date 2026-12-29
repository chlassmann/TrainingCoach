// @ts-check
'use strict';
/**
 * MIG-35 server core of the plan generator (docs/webapp/09-plan-generator.md): PURE (no Sheet, no clock, no Apps Script globals).
 * Api_plan.gs does the I/O. Global `PlanCore` (build.mjs ships it as dist/PlanCore.gs).
 * Rules are injected via `input.rules` = { estimateMinutes, volumeWeek, validatePlan, weekOf } (the Apps Script adapter passes Rules.*);
 * under Node they default to ../rules/*.js.
 *
 * planDay(input, params) -> { ok, plan, proposals, estMin, weekAfter, validation, warnings, err? }
 *  - base plan = latest template of the session type (gym first), availability filtered; unavailable -> `swap` proposals (derived)
 *    or the exercise stays in the plan flagged `unavailable` (never silently dropped);
 *  - time fit: only PROPOSALS (1 iso into superset, 2 one set at a time from the group with the largest week buffer); applied only
 *    when the id is in `input.accepted`. The proposal chain is built as if all earlier steps were applied; `applied` marks accepted ones;
 *  - no applyReadiness, no loads (runner owns both).
 * Targets (D103 mechanics, D206 without the HorizonTargets tab): when the week plan has targets for the day, the plan is BUILT from them: the templates only
 *  supply the exercise pool and structure, sets are adjusted to the targets (raised or lowered), clamped by the week corridor, cap.week.* and the session cap;
 *  one accessory varies deterministically (hash of week/session/gym). Without targets the latest template is used (`source: 'template'`, warning `no_horizon`).
 * `input.lowerMuscles` = muscle groups counted as lower body (region label of plan rows); comes from Config `plan.lower_muscles` in the sheet, never hard-coded.
 *
 * Week planning (D179, supersedes D175/D176): the week is planned AS A WHOLE from the outlook - `PlanCore.planWeek` distributes the
 * week's open muscle gaps over the planned sessions whose unit template COVERS the group, so every core group reaches the corridor
 * target by week end without mixing units into one session (no Lower+Upper in a single session, no extra sets stuffed into one
 * exercise). `planDay` reads its day out of that week plan (`source:'weekplan'`); without an outlook (`input.weekPlan` = the week's
 * outlook plan [{date,type,...}], split overlaid with OutlookDays, from Api_plan.gs) it falls back to the plain
 * template and reports gaps no planned session can cover as `week_gap_open` instead of filling them into the current session.
 * P6-1 template-free pool: when the unit has no template at all (pickTemplate -> null), the skeleton is built from the exercise pool
 * (usable Is_Anchor exercises of the unit, then one gym-available exercise per still uncovered core group; unit scope via `lowerMuscles` =
 * lower vs. non-lower body only: Pull/Push/Upper are NOT told apart without a template, targets refine that) and reported as
 * `source:'pool'` + warning `no_template_pool`; week-plan targets still grow it from the whole pool. Only when the pool is
 * empty (nothing available at the gym) does planDay fail. With a template nothing changes.
 * Preference rules read from `prefs` (Rule_Json): `in_superset:'dumbbell_only'`, `no_superset:true`; Calf Raise <-> Leg Press and
 * Leg Extension/Curl quirks (Gyms.Quirks 'not in superset' / 'nicht im Supersatz') are code rules from data/preferences.md.
 */
var PlanCore = (function () {
  var ROTATION = ['pull', 'push', 'legsa', 'upper', 'fullbody'];
  // D208: units of the automatic split (Config plan.split_by_days). ROTATION stays the blind fallback order without an outlook.
  var UNITS = ROTATION.concat(['fbpush', 'fbpull', 'lower', 'gaps']);
  var ALIAS = { lowera: 'legsa', lowerb: 'fullbody', legs: 'legsa' };
  /** D208: Session_Type enum value (TAB-11/12) of each unit - what the runner logs; display labels ("Legs A") are not enum values. */
  var UNIT_ENUM = { pull: 'Pull', push: 'Push', legsa: 'LegsA', upper: 'Upper', fullbody: 'FullBody', fbpush: 'FBPush', fbpull: 'FBPull', lower: 'Lower', gaps: 'Gaps' };
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MAX_ALTERNATIVES = 3;
  var WARNED_PATTERNS = ['vertical_pull', 'horizontal_pull', 'triceps_overhead']; // D115: Movement_Pattern values validatePlan warns about when a week lacks them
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
  /** @param {any} s @returns {string} */
  function stKey(s) { return String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, ''); }
  /** @param {string} k @returns {string} */
  function stRot(k) {
    var a = /** @type {Record<string,string>} */ (ALIAS);
    if (Object.prototype.hasOwnProperty.call(a, k)) return a[k];
    if (UNITS.indexOf(k) >= 0) return k;
    var m = /^([a-z0-9]*[a-z])([abc])$/.exec(k); // D208: a variant letter ("Push B", "Full Body C") belongs to its unit
    if (m) { var b = Object.prototype.hasOwnProperty.call(a, m[1]) ? a[m[1]] : m[1]; if (UNITS.indexOf(b) >= 0) return b; }
    return k;
  }
  /** D208: variant letter of a session type key ('' for none; "Legs A" is the unit legsa itself, not a variant). @param {string} k stKey @returns {string} */
  function variantOf(k) {
    if (Object.prototype.hasOwnProperty.call(ALIAS, k) || UNITS.indexOf(k) >= 0) return '';
    var m = /^([a-z0-9]*[a-z])([abc])$/.exec(k);
    return m && stRot(k) !== k ? m[2] : '';
  }
  /**
   * D208: automatic split. `days` = the week's training days in date order ([{date,type,fixed?}]); a fixed day (outlook
   * Session_Type_Override or an already logged session) keeps its type and consumes the first matching unit of the
   * sequence; the remaining sequence entries go to the other days in date order (cycled when the list is short).
   * `splitByDays` = Config plan.split_by_days ({"<n>": [session type, ...]}); no entry for the day count -> days unchanged + warning.
   * @param {Array<any>} days @param {any} splitByDays @returns {{days:Array<any>, warnings:Array<{code:string,msg:string}>}}
   */
  function assignSplit(days, splitByDays) {
    /** @type {Array<{code:string,msg:string}>} */ var warnings = [];
    var list = (days || []).slice().sort(function (a, b) { return String(a.date) < String(b.date) ? -1 : 1; });
    var n = list.length;
    var seq = splitByDays && typeof splitByDays === 'object' && Array.isArray(splitByDays[String(n)]) ? splitByDays[String(n)].map(String) : null;
    if (!n) return { days: list, warnings: warnings };
    if (!seq || !seq.length) {
      warnings.push({ code: 'split_auto_missing', msg: 'Config plan.split_by_days hat keinen Eintrag für ' + n + ' Trainingstage, Einheiten bleiben wie im Split/Ausblick' });
      return { days: list, warnings: warnings };
    }
    var rest = seq.slice();
    list.forEach(function (d) {
      if (!d.fixed) return;
      var u = stRot(stKey(d.type));
      for (var i = 0; i < rest.length; i++) if (stRot(stKey(rest[i])) === u) { rest.splice(i, 1); return; }
      warnings.push({ code: 'split_fixed_extra', msg: d.date + ': ' + d.type + ' ist fest gesetzt, aber nicht Teil des ' + n + '-Tage-Splits; die übrigen Tage bekommen die Folge ab Anfang' });
    });
    var k = 0;
    var out = list.map(function (d) {
      if (d.fixed) return Object.assign({}, d);
      var ty = rest.length ? rest[k % rest.length] : seq[k % seq.length];
      k++;
      return Object.assign({}, d, { type: ty, auto: true });
    });
    return { days: out, warnings: warnings };
  }
  /**
   * Cycle.split_json ({"Fri":"Pull",...}) -> {Date#getUTCDay: Session_Type as written in the sheet}. The Sheet is the ONLY source of the weekly split - never hard-coded.
   * @param {any} splitJson parsed split_json value @returns {Record<string,string>}
   */
  function weekdaySplitFromCycle(splitJson) {
    /** @type {Record<string,string>} */ var out = {};
    if (splitJson && typeof splitJson === 'object') {
      Object.keys(splitJson).forEach(function (d) {
        var dow = WEEKDAYS.indexOf(String(d).slice(0, 3));
        var ty = String(splitJson[d] == null ? '' : splitJson[d]).trim();
        if (dow >= 0 && ty) out[dow] = ty;
      });
    }
    return out;
  }
  /** @param {any} v @returns {boolean} */
  function truthy(v) { return v === true || /^(true|yes|ja|1)$/i.test(String(v == null ? '' : v).trim()); }
  /** @param {any} v @returns {boolean} */
  function isNo(v) { return v === false || /^(false|no|nein|0)$/i.test(String(v == null ? '' : v).trim()); }
  /** @param {any} s @returns {string} */
  function words(s) { return ' ' + String(s == null ? '' : s).toLowerCase().replace(/^ex_/, '').replace(/[^a-z0-9]+/g, ' ').trim() + ' '; }
  /** like words() but plural-tolerant (Leg curls = Leg Curl), only for equipment name matching. @param {any} s @returns {string} */
  function stemmed(s) { return ' ' + words(s).trim().split(' ').map(function (/** @type {string} */ w) { return w.length > 3 ? w.replace(/s$/, '') : w; }).join(' ') + ' '; }
  /** deterministic string hash (djb2), the only source of 'variety' so bootstrap, preload and re-plan agree. @param {string} str @returns {number} */
  function hash(str) { var h = 5381; for (var i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0; return h; }
  var MAX_SETS = 5;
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

  /** Latest template rows of a session type. @param {any[]} templates @param {string} sessionKey @returns {{rows:any[]}|null} */
  function pickTemplate(templates, sessionKey) {
    var rows = templates.filter(function (/** @type {any} */ r) { return Number(r.Pos) > 0 && r.Exercise_ID; });
    var exact = rows.filter(function (r) { return stKey(r.Session_Type) === sessionKey; });
    var pool = exact.length ? exact : rows.filter(function (r) { return stRot(stKey(r.Session_Type)) === stRot(sessionKey); });
    if (!pool.length) return null;
    /** @type {Record<string, any[]>} */ var groups = {};
    pool.forEach(function (r) { var k = String(r.Horizon_ID || '') + '|' + String(r.Date || ''); (groups[k] = groups[k] || []).push(r); });
    var best = Object.keys(groups).sort(function (a, b) {
      var da = String(groups[a][0].Date || ''), db = String(groups[b][0].Date || '');
      return da < db ? 1 : da > db ? -1 : a < b ? 1 : -1;
    })[0];
    return { rows: groups[best].slice().sort(function (a, b) { return Number(a.Pos) - Number(b.Pos); }) };
  }

  /**
   * Catalogue scope of a unit without templates (same rule as planDay's pool skeleton). D208: with Config plan.unit_groups the
   * unit's muscle groups decide (majority of the direct muscles); without it: legsa/lower = lower body (majority of direct
   * muscles in Config plan.lower_muscles, tie = legs), fullbody/fbpush/fbpull/gaps or an empty lower list = everything,
   * every other unit = not lower body (Pull/Push/Upper are then not told apart).
   * @param {string} unitKey stRot key @param {any} e catalogue entry @param {string[]} lowerMuscles @param {Record<string,any>|null} [unitGroups] @returns {boolean}
   */
  function unitScopeFits(unitKey, e, lowerMuscles, unitGroups) {
    var ug = unitGroups && Object.prototype.hasOwnProperty.call(unitGroups, unitKey) ? unitGroups[unitKey] : null;
    if (ug === '*') return true;
    if (Array.isArray(ug)) { // D208: Config plan.unit_groups names the muscle groups of the unit (majority of the direct muscles, tie = in)
      var inN = e.direct.filter(function (/** @type {string} */ m) { return ug.indexOf(m) >= 0; }).length;
      return inN > 0 && inN * 2 >= e.direct.length;
    }
    if (unitKey === 'fullbody' || unitKey === 'fbpush' || unitKey === 'fbpull' || unitKey === 'gaps' || !lowerMuscles.length) return true;
    var lowerN = e.direct.filter(function (/** @type {string} */ m) { return lowerMuscles.indexOf(m) >= 0; }).length;
    return unitKey === 'legsa' || unitKey === 'lower' ? lowerN * 2 >= e.direct.length : lowerN * 2 < e.direct.length;
  }
  /** D208: Config plan.unit_groups ({"FB Push": ["Chest", ...], "Full Body": "*"}) keyed by unit key; null without it. @param {any} raw @returns {Record<string, any>|null} */
  function unitGroupsOf(raw) {
    if (!raw || typeof raw !== 'object') return null;
    /** @type {Record<string, any>} */ var out = {};
    Object.keys(raw).forEach(function (k) { var v = raw[k]; if (v === '*' || Array.isArray(v)) out[stRot(stKey(k))] = v === '*' ? '*' : v.map(String); });
    return Object.keys(out).length ? out : null;
  }

  /**
   * Direct-muscle set coverage of one rotation unit's template pool (all templates of that session type).
   * @param {any[]} templates @param {Record<string, any>} cat catalogue() index @param {string} rk stRot-normalized session key @returns {Record<string,number>}
   */
  function templateCoverOf(templates, cat, rk) {
    /** @type {Record<string, number>} */ var covered = {};
    (templates || []).forEach(function (/** @type {any} */ r) {
      if (!(Number(r.Pos) > 0 && r.Exercise_ID && cat[String(r.Exercise_ID)])) return;
      if (stRot(stKey(r.Session_Type)) !== rk) return;
      var e = cat[String(r.Exercise_ID)];
      var s = Number(r.Sets) || 0;
      e.direct.forEach(function (/** @type {string} */ m) { covered[m] = (covered[m] || 0) + s; });
    });
    return covered;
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
   * of the week (Date, Training, Gym_ID, Time_Budget_Min, Session_Type_Override; Note and Rev do not matter); the config part covers
   * Config plan.split_by_days and plan.unit_groups.
   * @param {string} weekStart yyyy-mm-dd @param {any[]} outlookRows rows with an ISO `Date` @param {any} splitByDays @param {any} unitGroups @returns {string}
   */
  function weekInputHash(weekStart, outlookRows, splitByDays, unitGroups) {
    var end = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    var rows = (outlookRows || []).filter(function (/** @type {any} */ r) { var d = String(r && r.Date || ''); return d >= weekStart && d <= end; })
      .map(function (/** @type {any} */ r) { return [String(r.Date), String(r.Training || ''), String(r.Gym_ID || ''), String(r.Time_Budget_Min == null ? '' : r.Time_Budget_Min), String(r.Session_Type_Override || '')]; })
      .sort(function (/** @type {string[]} */ a, /** @type {string[]} */ b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a.join('|') < b.join('|') ? -1 : 1; });
    return hash16(canonJson(rows)) + '.' + hash16(canonJson([splitByDays || null, unitGroups || null]));
  }

  /**
   * D209: reuse the stored week plan or recompute. Reuse only when a row of this week exists, its key equals `hash` and its Plan_Json is a
   * usable `{weekPlan:[...], planWeek:{ok:true, days:[...]}}`. Recompute otherwise (new week, outlook change, config change, unusable row).
   * @param {{weekStart:string, hash:string, stored:any}} a `stored` = the WeekPlan row object of that week or null
   * @returns {{action:'reuse'|'recompute', reason:string, rev:number, frozen?:{weekPlan:any[], planWeek:any}}} `rev` = the Rev to write on a recompute
   */
  function freezeDecision(a) {
    var st = a.stored;
    if (!st || String(st.Week_Start || '').slice(0, 10) !== a.weekStart) return { action: 'recompute', reason: 'new_week', rev: 1 };
    var rev = (Number(st.Rev) || 0) + 1;
    var parts = String(st.Outlook_Hash || '').split('.'), want = a.hash.split('.');
    /** @type {any} */ var parsed;
    try { parsed = JSON.parse(String(st.Plan_Json || '')); } catch (e) { parsed = null; if (e) parsed = null; }
    var usable = !!(parsed && Array.isArray(parsed.weekPlan) && parsed.weekPlan.length && parsed.planWeek && parsed.planWeek.ok === true && Array.isArray(parsed.planWeek.days));
    if (!usable) return { action: 'recompute', reason: 'invalid_stored', rev: rev };
    if (parts[0] !== want[0]) return { action: 'recompute', reason: 'outlook_changed', rev: rev };
    if (parts[1] !== want[1]) return { action: 'recompute', reason: 'config_changed', rev: rev };
    return { action: 'reuse', reason: 'frozen', rev: Number(st.Rev) || 1, frozen: { weekPlan: parsed.weekPlan, planWeek: parsed.planWeek } };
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
   * D179: plan the WHOLE week at once from the outlook. `input.weekPlan` = the week's outlook plan ([{date,type,gymId,minutes}],
   * split days overlaid with OutlookDays, built in Api_plan.gs); `input.date` is the reference day - days before it are already
   * logged (their volume is in weekRows), so the distribution runs over the remaining planned days only.
   * The week's open muscle gaps (corridor target capped at the group's week cap, minus logged week volume) are distributed over
   * the planned sessions whose unit template COVERS the group - a session never receives a target for a group its unit does not
   * cover (no Lower/Upper mixing inside one session). The gap is
   * split proportionally to each day's time budget (progressive: more minutes = more sets, equal split when no minutes set), clamped per day by session.group_cap and by the week cap room.
   * A group no remaining planned session covers -> warning `week_gap_open` (reported, never stuffed into an unrelated session).
   * rest_min_hours across planned days: hard rest rules also apply BETWEEN planned days of the outlook — a group with a
   * target on day X is not given further targets on days within rest_h of X (date granularity: dayDiff*24 >= rest_h).
   * Limitation: logged
   * sessions (recentRows) are NOT consulted here — a group logged yesterday may still get a target tomorrow in the week
   * plan; planDay blocks it at execution time via rest_block. The week popup therefore shows targets that planDay may
   * later mark unavailable.
   * Pure + deterministic (same input, same week plan: bootstrap, preload and re-plan agree).
   *
   * @param {any} input same fields as planDay (date, weekPlan, weekRows, templates, exercises, exerciseMuscle, prefs, coreGroups, rules)
   * @param {Record<string, any>} params
   * @returns {{ok:boolean, weekStart?:string, days?:Array<{date:string, sessionKey:string, type?:string, gymId:string, minutes:number, targets:Record<string,number>, limits?:Record<string,number>}>, weekAfter?:Record<string,number>, warnings:Array<{code:string,msg:string}>, err?:string}}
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
    /** @type {Record<string, any>} */ var exerciseMap = {};
    Object.keys(cat).forEach(function (id) {
      var e = cat[id];
      exerciseMap[id] = { direct: e.direct, indirect: e.indirect, Mapping_Status: e.mapped ? 'mapped' : 'unmapped', Equipment_Type: e.eqType, Family: e.Family, Category: 'strength', Movement_Pattern: e.movementPattern || undefined };
    });
    var weekRows = (input.weekRows || []).filter(function (/** @type {any} */ r) { return isoDay(r.Date) !== date; });
    var weekVol = rules.volumeWeek({ rows: weekRows, aliasMap: {}, exerciseMap: exerciseMap, weekStart: weekStart }, vParams);

    // planned days of the remaining week (from the reference date on), one entry per date, date order
    /** @type {Array<{date:string, sessionKey:string, type?:string, gymId:string, minutes:number, targets:Record<string,number>, limits?:Record<string,number>}>} */ var days = [];
    (Array.isArray(input.weekPlan) ? input.weekPlan : []).forEach(function (/** @type {any} */ r) {
      var d = isoDay(r.date); var k = stRot(stKey(r.type));
      if (!d || d < date || d > weekEnd || !k) return;
      if (days.some(function (x) { return x.date === d; })) return;
      days.push({ date: d, sessionKey: k, type: String(r.type), gymId: String(r.gymId || input.gymId || ''), minutes: Number(r.minutes) || 0, targets: {} });
    });
    days.sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    if (!days.length) return failW('kein Ausblick (weekPlan) für die Restwoche ab ' + date);
    (Array.isArray(input.splitWarnings) ? input.splitWarnings : []).forEach(function (/** @type {any} */ w) { warnings.push({ code: String(w.code), msg: String(w.msg) }); }); // D208 assignSplit (Api_plan.gs)

    // known muscle groups + open week gaps per group (corridor target capped at the group's week cap, minus logged)
    /** @type {Record<string, boolean>} */ var known = {};
    Object.keys(cat).forEach(function (id) { cat[id].direct.concat(cat[id].indirect).forEach(function (/** @type {string} */ m) { known[m] = true; }); });
    var groups = (coreGroups && coreGroups.length ? coreGroups : Object.keys(known)).filter(function (/** @type {string} */ g) { return known[g]; });
    var targetMin = typeof params['corridor.target.min'] === 'number' ? params['corridor.target.min'] : (typeof params['corridor.ok.min'] === 'number' ? params['corridor.ok.min'] : 0);
    var rpeMod = Array.isArray(input.rpeSessions) ? rpeVolMod(input.rpeSessions, weekStart, params, rules) : 0; // D217: input.rpeSessions is set by Api_plan.gs only in learning mode active
    if (rpeMod > 0 && typeof params['corridor.ok.min'] === 'number') warnings.push({ code: 'rpe_vol_mod', msg: 'Hohe Session-RPE der letzten Wochen: Wochenziel je Gruppe um ' + rpeMod + ' Satz/Sätze gesenkt (nie unter dem Korridor-Minimum)' });
    /** @type {Record<string,number>} */ var need = {};
    /** @type {Record<string,number>} */ var capOf = {};
    groups.forEach(function (/** @type {string} */ g) {
      var capKey = 'cap.week.' + g.toLowerCase().replace(/ /g, '_');
      var cap = typeof params[capKey] === 'number' ? params[capKey] : (typeof params['corridor.target.max'] === 'number' ? params['corridor.target.max'] : targetMin);
      capOf[g] = cap;
      var goal = Math.min(targetMin, cap); // Corridor-Min, max. Cap
      if (rpeMod > 0 && typeof params['corridor.ok.min'] === 'number') goal = Math.max(Math.min(goal, params['corridor.ok.min']), goal - rpeMod); // D217: never below the corridor minimum
      var gap = goal - (weekVol.byGroup[g] || 0); // a user-capped group (calves) never needs more than its cap
      if (gap > 1e-9) need[g] = gap;
    });

    // rest_min_hours rules across planned days (D179+): a muscle group planned on day X must not be planned again
    // within rest_h hours — with date-only granularity that means dayDiff*24 >= rest_h.
    // German Scope_Value ("Rücken") resolves over the same muscleAlias map as planDay (input.muscleGroups Name_DE -> catalogue key);
    // an unknown group is reported (D29: never a silent no-op), exactly like planDay's rest_unknown_group.
    /** local foldDe matching planDay's foldDe @param {any} v @returns {string} */
    function foldDeLocal(v) { return String(v == null ? '' : v).trim().toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss'); }
    /** @type {Record<string,string>} */ var muscleAliasW = {}; // German Name_DE -> folded catalogue key (same as planDay)
    (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).forEach(function (/** @type {any} */ m) {
      if (!m || m.Muscle == null) return;
      var de = foldDeLocal(m.Name_DE);
      if (de) muscleAliasW[de] = foldDeLocal(m.Muscle);
    });
    /** @type {Record<string,number>} */ var restHoursOf = {}; // folded catalogue muscle key -> rest_h (hard rules only; first rule wins, like planDay)
    /** @type {Record<string,string>} */ var restGroupLabel = {};
    prefs.forEach(function (/** @type {any} */ p) {
      if (p.Rule_Type !== 'rest_min_hours' || !p.Rule_Json || p.Priority !== 'hard') return;
      var rh = Number(p.Rule_Json.rest_h);
      var g = String(p.Scope_Value == null ? '' : p.Scope_Value).trim();
      if (!(isFinite(rh) && rh >= 1 && rh <= 168)) return;
      var globalRest = String(p.Scope_Type == null ? '' : p.Scope_Type).toLowerCase() === 'global' || /^(alle|all)$/i.test(g);
      if (!globalRest && !g) return;
      if (globalRest) { groups.forEach(function (/** @type {string} */ k) { var fk = foldDeLocal(k); if (!(fk in restHoursOf)) { restHoursOf[fk] = rh; restGroupLabel[fk] = k; } }); return; }
      var fk = muscleAliasW[foldDeLocal(g)] || foldDeLocal(g); // German Scope_Value resolves to the catalogue key
      var knownGroups = groups.map(foldDeLocal).concat(Object.keys(muscleAliasW));
      if (knownGroups.indexOf(fk) < 0) {
        warnings.push({ code: 'rest_unknown_group', msg: 'Ruhezeit-Regel ' + (p.Rule_ID || 'ohne ID') + ': unbekannte Muskelgruppe „' + g + '“ — bekannte Gruppen: ' + (Array.isArray(input.muscleGroups) ? input.muscleGroups : []).map(function (/** @type {any} */ m) { return String(m && (m.Name_DE || m.Muscle)); }).join(', ') });
        return;
      }
      if (fk in restHoursOf) return; // first hard rule wins (same precedence as planDay's restBlocked)
      restHoursOf[fk] = rh;
      restGroupLabel[fk] = g;
    });
    /**
     * Rest-blocked covering days for group g: a day is blocked when an earlier planned day already carries a target
     * for g and the date gap (in whole days * 24h) is below the group's rest_h.
     * @param {string} g @returns {Set<string>} blocked dates
     */
    function restBlockedDays(g) {
      var rh = restHoursOf[foldDeLocal(g)];
      var blocked = new Set();
      if (!rh) return blocked;
      for (var i = 0; i < days.length; i++) {
        if (!(days[i].targets[g] > 0)) continue;
        var baseMs = Date.parse(days[i].date + 'T00:00:00Z');
        for (var j = i + 1; j < days.length; j++) {
          var gapH = (Date.parse(days[j].date + 'T00:00:00Z') - baseMs) / 3600000;
          if (gapH < rh) blocked.add(days[j].date);
        }
      }
      return blocked;
    }

    // distribute the residual gap over the covering days only (a day covers a group when its unit's template pool trains it;
    // a unit WITHOUT any template covers what its catalogue scope trains - regression 26.12.2026: template-free weeks got no targets)
    var lowerW = Array.isArray(input.lowerMuscles) ? input.lowerMuscles.map(String) : [];
    var unitGroupsW = unitGroupsOf(input.unitGroups);
    /** @type {Record<string, Record<string,number>>} */ var coverCache = {};
    /** @param {string} unitKey stRot key @returns {Record<string,number>} */
    function coverOf(unitKey) {
      if (coverCache[unitKey]) return coverCache[unitKey];
      var c = templateCoverOf(input.templates || [], cat, unitKey);
      if (!Object.keys(c).length && UNITS.indexOf(unitKey) >= 0) {
        Object.keys(cat).forEach(function (id) {
          var e = cat[id];
          if (!e.mapped || !e.direct.length || !unitScopeFits(unitKey, e, lowerW, unitGroupsW)) return;
          e.direct.forEach(function (/** @type {string} */ m) { c[m] = (c[m] || 0) + 1; });
        });
      }
      coverCache[unitKey] = c;
      return c;
    }
    var sessCap = typeof params['session.group_cap'] === 'number' ? params['session.group_cap'] : 11;
    Object.keys(need).sort().forEach(function (/** @type {string} */ g) {
      // days are already date-sorted; rest-blocked days are re-checked per assignment
      var coverAll = days.filter(function (/** @type {any} */ day) { return (coverOf(day.sessionKey)[g] || 0) > 0; });
      var base = 0; days.forEach(function (/** @type {any} */ day) { base += day.targets[g] || 0; });
      var weekRoom = Math.max(0, capOf[g] - (weekVol.byGroup[g] || 0)) - base; // the week cap allows at most this much more
      var residual = Math.min(need[g], weekRoom);
      if (residual <= 1e-9) return;
      // progressive Verteilung: proportional zum Zeitbudget des Tages (mehr Minuten = mehr Sätze), Fallback equal split;
      // a day within rest_h of an earlier day that already carries g is skipped (rest rule across planned days)
      var allowed = coverAll.filter(function (/** @type {any} */ day) { return !restBlockedDays(g).has(day.date); });
      if (!allowed.length) {
        warnings.push({ code: 'week_gap_open', msg: g + ': keine geplante Einheit der Restwoche deckt diese Muskelgruppe (ggf. Ruhezeit) — ' + d2(need[g]) + ' Sätze bleiben offen' });
        return;
      }
      var totalMin = allowed.reduce(function (s, day) { return s + Math.max(0, Number(day.minutes) || 0); }, 0);
      var weights = allowed.map(function (day) { return totalMin > 0 ? Math.max(0, Number(day.minutes) || 0) / totalMin : 1 / allowed.length; });
      var leftover = 0;
      allowed.forEach(function (day, i) {
        if (restBlockedDays(g).has(day.date)) { leftover += residual * weights[i]; return; } // re-check: earlier assignment in this pass may have blocked this day
        var share = residual * weights[i];
        var room = Math.max(0, sessCap - (day.targets[g] || 0));
        var give = Math.min(share, room);
        day.targets[g] = (day.targets[g] || 0) + give;
        leftover += share - give;
      });
      for (var i = 0; i < allowed.length && leftover > 1e-9; i++) { // session-cap leftovers go to later allowed days
        var day = allowed[i];
        if (restBlockedDays(g).has(day.date)) continue;
        var room = Math.max(0, sessCap - (day.targets[g] || 0));
        var give = Math.min(leftover, room);
        day.targets[g] = (day.targets[g] || 0) + give;
        leftover -= give;
      }
      if (leftover > 1e-9) warnings.push({ code: 'week_gap_open', msg: g + ': Einheiten-Cap oder Ruhezeit lässt nur einen Teil der Wochenlücke schließen (' + d2(leftover) + ' Sätze offen)' });
    });

    // per-day upper limits for EVERY covered group (regression 26.12.2026: a group without an open gap kept its template sets,
    // e.g. 18 Quads over the corridor max 16). The week room left after the targets is split over the covering days
    // (same weights as the gap); limit = own target + share, clamped by the session cap. Sum of limits <= week room.
    days.forEach(function (/** @type {any} */ day) { day.limits = {}; });
    groups.forEach(function (/** @type {string} */ g) {
      var blockedG = restBlockedDays(g); // a day inside the rest window of an earlier target day gets no spare room (limit = its own target)
      var coverAllG = days.filter(function (/** @type {any} */ day) { return (coverOf(day.sessionKey)[g] || 0) > 0; });
      coverAllG.forEach(function (day) { if (blockedG.has(day.date)) /** @type {Record<string,number>} */ (day.limits)[g] = r2(day.targets[g] || 0); });
      var coverG = coverAllG.filter(function (day) { return !blockedG.has(day.date); });
      if (!coverG.length) return;
      var planned = 0; days.forEach(function (/** @type {any} */ day) { planned += day.targets[g] || 0; });
      var spare = Math.max(0, capOf[g] - (weekVol.byGroup[g] || 0) - planned);
      var totalMinL = coverG.reduce(function (s, day) { return s + Math.max(0, Number(day.minutes) || 0); }, 0);
      coverG.forEach(function (day) {
        var w = totalMinL > 0 ? Math.max(0, Number(day.minutes) || 0) / totalMinL : 1 / coverG.length;
        /** @type {Record<string,number>} */ (day.limits)[g] = r2(Math.min(sessCap, (day.targets[g] || 0) + spare * w));
      });
    });

    /** @type {Record<string,number>} */ var weekAfter = {};
    groups.concat(Object.keys(weekVol.byGroup)).forEach(function (/** @type {string} */ g) {
      var planned = 0; days.forEach(function (/** @type {any} */ day) { planned += day.targets[g] || 0; });
      weekAfter[g] = r2((weekVol.byGroup[g] || 0) + planned);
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
    // P8: a top set needs at least `backoff.sets` back-off sets (default 3, user rule) and its reps sit in top.reps.min..max (default 3-5)
    var minTopSets = 1 + (typeof params['backoff.sets'] === 'number' ? Math.max(3, params['backoff.sets']) : 3);
    var topRepsMin = typeof params['top.reps.min'] === 'number' ? params['top.reps.min'] : 3;
    var topRepsMax = typeof params['top.reps.max'] === 'number' ? params['top.reps.max'] : 5;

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

    // --- week context: the outlook plan of the remaining week (D179, passed by Api_plan.gs) ---
    var weekEnd = new Date(Date.parse(weekStart + 'T00:00:00Z') + 6 * 86400000).toISOString().slice(0, 10);
    // D179: the week's outlook plan (split days overlaid with OutlookDays); null = unknown
    var weekPlan = Array.isArray(input.weekPlan) ? input.weekPlan.filter(function (/** @type {any} */ r) { var d = isoDay(r.date); return d >= date && d <= weekEnd; }) : null;
    var loggedTypes = new Set(weekRows.map(function (/** @type {any} */ r) { return r.Session_Type ? stRot(stKey(r.Session_Type)) : ''; }));

    // --- D179: the week plan from the outlook; planDay reads its day out of it (built once, deterministic) ---
    /** @type {any} */ var weekPlanRes = null;
    if (weekPlan && weekPlan.length && input.frozenWeek && input.frozenWeek.ok && Array.isArray(input.frozenWeek.days)) {
      // D209: the week plan frozen at week start (WeekPlan tab) - reused as is, never recomputed per session
      weekPlanRes = input.frozenWeek;
      (weekPlanRes.warnings || []).forEach(function (/** @type {any} */ w) { warnings.push(w); });
    } else if (weekPlan && weekPlan.length) {
      weekPlanRes = planWeek({ date: date, weekPlan: input.weekPlan, weekRows: input.weekRows, templates: input.templates,
        exercises: input.exercises, exerciseMuscle: input.exerciseMuscle, prefs: input.prefs, coreGroups: coreGroups, rules: rules, lowerMuscles: lowerMuscles, muscleGroups: input.muscleGroups, unitGroups: input.unitGroups, splitWarnings: input.splitWarnings }, params);
      if (weekPlanRes.ok) weekPlanRes.warnings.forEach(function (/** @type {any} */ w) { warnings.push(w); });
      else weekPlanRes = null; // no usable outlook -> fallback below (template), never a silent fill
    }

    // --- session type: D179 the outlook decides today's unit; without it the next not-yet-logged rotation unit (shifted day) ---
    var sessionKey = stKey(input.sessionType);
    if (!sessionKey) {
      var todayEntry = weekPlanRes ? weekPlanRes.days.filter(function (/** @type {any} */ d) { return d.date === date; })[0] : null;
      if (todayEntry) sessionKey = stKey(todayEntry.type) || todayEntry.sessionKey; // D208: keep the variant letter ("Push B")
      else {
        var next = ROTATION.filter(function (k) { return !loggedTypes.has(k); })[0];
        if (!next) {
          next = ROTATION[0];
          warnings.push({ code: 'rotation_complete', msg: 'Alle Einheiten der Rotation sind in dieser Woche geloggt, es geht wieder mit Pull los' });
        }
        sessionKey = next;
      }
    }
    /* D215 (CL-08): an accepted skip_pattern preference hides that exercise from the template (soft; pool/catalogue path unchanged) */
    var skipHidden = /** @type {Record<string,boolean>} */ ({});
    (input.prefs || []).map(normPref).forEach(function (/** @type {any} */ p) { if (p.Active && p.Scope_Type === 'exercise' && p.Rule_Type === 'exclude' && p.Rule_Json && p.Rule_Json.skip_pattern === true) skipHidden[String(p.Scope_Value)] = true; });
    var tpl = pickTemplate((input.templates || []).filter(function (/** @type {any} */ r) { return !skipHidden[String(r.Exercise_ID)]; }), sessionKey);
    // P6-1: no template of this unit -> build the skeleton from the exercise pool (anchors + gym-available catalogue) instead of failing
    var poolMode = !tpl;
    var UNIT_LABEL = { pull: 'Pull', push: 'Push', legsa: 'Legs A', upper: 'Upper', fullbody: 'Full Body', fbpush: 'Ganzkörper Push', fbpull: 'Ganzkörper Pull', lower: 'Lower', gaps: 'Lücken' };
    var sessionType = String((tpl && tpl.rows[0].Session_Type) || input.sessionType || /** @type {Record<string,string>} */ (UNIT_LABEL)[stRot(sessionKey)] || sessionKey);
    if (poolMode && UNITS.indexOf(stRot(sessionKey)) < 0) return fail('Keine Vorlage und kein bekannter Einheitentyp: ' + sessionKey);
    var variant = variantOf(sessionKey); // D208: "Push B" is a second, different session of the unit push
    var unitGroupsD = unitGroupsOf(input.unitGroups);
    /** P6-1: lower vs non-lower scope of a unit (fullbody / unknown lowerMuscles = no scope). @param {any} e @returns {boolean} */
    function unitFits(e) { return unitScopeFits(stRot(sessionKey), e, lowerMuscles, unitGroupsD); } // mixed region (RDL: hamstrings+back) goes to the majority side, tie = legs

    // --- internal item list ---
    /** @param {any} r template row @returns {any} */
    function itemOf(r) {
      var e = cat[String(r.Exercise_ID)];
      return { pos: Number(r.Pos), exerciseId: String(r.Exercise_ID), sets: Number(r.Sets), group: r.Superset_Group ? String(r.Superset_Group) : null,
        repMin: Number(r.Rep_Min) || null, repMax: Number(r.Rep_Max) || null, structure: r.Structure || 'straight', rir: parseRir(r.Target_RIR),
        restSec: Number(r.Rest_s) || null, note: r.Notes || '', cue: r.Cue || '', unavailable: false, unavailableWhy: '', e: e };
    }
    /**
     * P6-1: template-free skeleton. Unit scope from Config plan.lower_muscles (legs = lower body only, fullbody = all, every other unit = no lower body).
     * Anchors (Is_Anchor) usable at the gym come first (id order); without anchors one exercise per core group (first usable by id).
     * Sets/reps/rest are neutral defaults; the week plan then grows or trims the sets through fromTargets.
     * @returns {any[]}
     */
    function poolSkeleton() {
      /** @param {any} e @returns {boolean} */
      function poolUsable(e) { return e.mapped && e.direct.length > 0 && unitFits(e) && !restWhyOf(e) && availability(e, gym, gymEq).ok; }
      // D208: variant B/C orders the pool by a deterministic hash, so a second session of the unit differs from variant A (id order)
      var ids = Object.keys(cat).sort(function (a, b) { return variant ? (hash(variant + '|' + a) - hash(variant + '|' + b)) || (a < b ? -1 : 1) : (a < b ? -1 : 1); });
      var gapsDay = stRot(sessionKey) === 'gaps' && earlyDay ? Object.keys(earlyDay.targets).filter(function (g) { return earlyDay.targets[g] > 0; }).sort() : null;
      if (gapsDay && !gapsDay.length) { // no open gap left: a normal pool session, the week limits trim it (never an empty plan)
        warnings.push({ code: 'gaps_none', msg: 'Lücken-Tag: keine offene Wochenlücke, normale Einheit innerhalb der Wochen-Obergrenzen' });
        gapsDay = null;
      }
      var pick = gapsDay ? [] : ids.filter(function (id) { return cat[id].anchor && poolUsable(cat[id]); }).slice(0, 4); // a Gaps day trains only the open gaps of the week
      (gapsDay || coreGroups).forEach(function (/** @type {string} */ g) { // anchors first, then one exercise per core group the anchors do not cover yet
        if (pick.length >= 6) return;
        var covered = pick.some(function (id) { return cat[id].direct.indexOf(g) >= 0; });
        var cand = covered ? null : ids.filter(function (id) { return pick.indexOf(id) < 0 && cat[id].direct.indexOf(g) >= 0 && poolUsable(cat[id]); })[0];
        if (cand) pick.push(cand);
      });
      if (pick.length < 2 && pick.length > 0) warnings.push({ code: 'pool_thin', msg: 'Übungspool für ' + sessionKey + ' liefert nur ' + pick.length + ' Übung (keine weiteren Anker/Kerngruppen verfügbar)' });
      if (!lowerMuscles.length) warnings.push({ code: 'pool_unit_unscoped', msg: 'Config plan.lower_muscles leer: Einheit ' + sessionKey + ' nicht auf Ober-/Unterkörper eingegrenzt' });
      return pick.map(function (id, i) {
        return { Pos: i + 1, Exercise_ID: id, Sets: 3, Rep_Min: 8, Rep_Max: 12, Structure: 'straight', Target_RIR: '1-2', Rest_s: 120, Superset_Group: '', Notes: '', Cue: '' };
      });
    }
    var earlyDay = weekPlanRes ? weekPlanRes.days.filter(function (/** @type {any} */ d) { return d.date === date; })[0] : null;
    var tplRows = tpl ? tpl.rows : poolSkeleton();
    if (!tplRows.length) return fail('Keine verfügbaren Übungen für den Einheitentyp ' + sessionKey + ' (keine Vorlage, Gym-Equipment/Anker liefern keinen Pool)');
    if (poolMode) warnings.push({ code: 'no_template_pool', msg: 'keine Vorlage für ' + sessionKey + ', Plan aus Anker-/Gym-Übungspool erzeugt' });
    var items = tplRows.map(itemOf);
    var unknown = items.filter(function (it) { return !it.e; });
    if (unknown.length) return fail('Übung nicht im Katalog: ' + unknown.map(function (u) { return u.exerciseId; }).join(', '));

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

    // --- targets: D179 the week plan (outlook) supplies THIS day's targets (already distributed over the whole week);
    // fallback the plain template. Gaps are never filled into this session. ---
    var source = 'template';
    var skKey = stRot(sessionKey);
    var hzUsed = false; // true once at least one row carried a usable target
    var dayEntry = weekPlanRes ? weekPlanRes.days.filter(function (/** @type {any} */ d) { return d.date === date; })[0] : null;
    // regression 26.12.2026 (D207): the day's limits are a hard upper bound for EVERY covered group, also without an open week gap
    /** @type {Record<string,number>} */ var dayLimits = (dayEntry && dayEntry.limits) || {};
    var overLimit = (function () { var v0 = planVol(items); return Object.keys(dayLimits).some(function (m) { return (v0[m] || 0) > dayLimits[m] + 1e-9; }); })();
    if (dayEntry && (Object.keys(dayEntry.targets).length || overLimit)) {
      // D179: the week plan already balanced the whole week (distributed gaps), so no reserve is subtracted here
      items = fromTargets(items, dayEntry.targets, dayLimits);
      source = hzUsed ? 'weekplan' : 'template'; // a limit-only trim keeps the template/pool source (and its no_horizon warning)
    }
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
        var sessCapG = typeof params['session.group_cap'] === 'number' ? params['session.group_cap'] : 11;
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
    if (poolMode && source === 'template') source = 'pool';
    if (source === 'template') warnings.push({ code: 'no_horizon', msg: 'kein Wochenplan-Eintrag für Woche ' + weekStart + ' / ' + sessionKey + ', Vorlage wird verwendet' });

    /**
     * @param {any[]} skel template items (structure/exercise order) @param {Record<string,number>} dayTargets this day's targets per muscle group (the week plan D179) @param {Record<string,number>} [dayLimits] D207 hard upper bound per covered group
     * @returns {any[]}
     */
    function fromTargets(skel, dayTargets, dayLimits) {
      /** @type {Record<string,number>} */ var targets = {};
      Object.keys(dayTargets || {}).forEach(function (m) {
        var n = Number(dayTargets[m]);
        if (!m || !isFinite(n) || n < 0) return; // planWeek only emits known groups with numeric targets
        targets[m] = n; hzUsed = true;
      });
      /** @type {Record<string,number>|null} */ var limits = null;
      Object.keys(dayLimits || {}).forEach(function (m) { var n = Number(/** @type {Record<string,number>} */ (dayLimits)[m]); if (m && isFinite(n) && n >= 0) { limits = limits || {}; limits[m] = n; } });
      var sessCap = typeof params['session.group_cap'] === 'number' ? params['session.group_cap'] : 11;
      Object.keys(targets).forEach(function (m) {
        var capKey = 'cap.week.' + m.toLowerCase().replace(/ /g, '_');
        var weekMax = typeof params[capKey] === 'number' ? params[capKey] : params['corridor.target.max'];
        var room = Math.max(0, weekMax - (weekVol.byGroup[m] || 0));
        var lim = Math.min(sessCap, room);
        if (targets[m] > lim + 1e-9) {
          warnings.push({ code: 'horizon_clamped', msg: m + ': Ziel ' + targets[m] + ' auf ' + d2(lim) + ' begrenzt (Woche ' + d2(weekVol.byGroup[m] || 0) + ' geloggt, Maximum ' + weekMax + ', Einheit ' + sessCap + ')' });
          targets[m] = lim;
        }
      });

      // pool: exercises of earlier templates of this session type (newest first), one row per exercise
      var gymId = String(input.gymId);
      var pool = (input.templates || []).filter(function (/** @type {any} */ r) {
        return Number(r.Pos) > 0 && r.Exercise_ID && cat[String(r.Exercise_ID)] && stRot(stKey(r.Session_Type)) === skKey;
      }).sort(function (/** @type {any} */ a, /** @type {any} */ b) {
        var da = String(a.Date || ''), db = String(b.Date || '');
        return da < db ? 1 : da > db ? -1 : Number(a.Pos) - Number(b.Pos);
      });
      /** @type {Set<string>} */ var seenPool = new Set();
      pool = pool.filter(function (/** @type {any} */ r) { var id = String(r.Exercise_ID); if (seenPool.has(id)) return false; seenPool.add(id); return true; });
      var list = skel.map(function (it) { return Object.assign({}, it); });
      /** @param {any} e @returns {boolean} */
      function usable(e) { return !!e && e.mapped && e.direct.length > 0 && availability(e, gym, gymEq).ok; }

      // variety: at most ONE non-anchor, non-top-set accessory may be exchanged for an exercise with the same direct muscles; deterministic per week/session/gym
      var vkey = weekStart + '|' + skKey + (variant ? '|' + variant : '') + '|' + gymId;
      var cand = list.filter(function (it) { return !it.e.anchor && it.structure !== 'topset_backoff' && usable(it.e); })
        .sort(function (a, b) { return (hash(vkey + a.exerciseId) - hash(vkey + b.exerciseId)) || (a.pos - b.pos); })[0];
      if (cand && hzUsed) { // a limit-only trim (D207) keeps the template's exercises: variety belongs to target-driven builds
        var inList = new Set(list.map(function (it) { return it.exerciseId; }));
        var weekIds = new Set(weekRows.map(function (/** @type {any} */ r) { return String(r.Exercise_ID); }));
        var alts = pool.map(function (/** @type {any} */ r) { return cat[String(r.Exercise_ID)]; }).filter(function (/** @type {any} */ c) {
          return !inList.has(c.id) && usable(c) && !c.anchor && groupSet({ e: c }) === groupSet(cand)
            && (!cand.group || list.filter(function (m) { return m.group === cand.group && m !== cand; }).every(function (m) { return pairOk({ e: c }, m); }));
        }).sort(function (/** @type {any} */ a, /** @type {any} */ b) { return a.id < b.id ? -1 : 1; });
        // A6/D115: the swap keeps the week's pull directions / overhead triceps (validatePlan warns about them): a variant must cover what the line alone covered,
        // and a variant covering a pattern the week still lacks is preferred. Only the warned patterns count; the other Movement_Pattern values are tags.
        /** @param {any} c @returns {string[]} */
        function patternsOf(c) { return WARNED_PATTERNS.indexOf(c.movementPattern) >= 0 ? [c.movementPattern] : []; }
        /** @type {Set<string>} */ var others = new Set();
        list.forEach(function (m) { if (m !== cand) patternsOf(m.e).forEach(function (x) { others.add(x); }); });
        weekIds.forEach(function (id) { if (cat[id]) patternsOf(cat[id]).forEach(function (x) { others.add(x); }); });
        var lost = patternsOf(cand.e).filter(function (x) { return !others.has(x); });
        if (lost.length) alts = alts.filter(function (/** @type {any} */ c) { return lost.every(function (x) { return patternsOf(c).indexOf(x) >= 0; }); });
        var missing = WARNED_PATTERNS.filter(function (x) { return !others.has(x) && lost.indexOf(x) < 0; });
        var fills = alts.filter(function (/** @type {any} */ c) { return !weekIds.has(c.id) && patternsOf(c).some(function (x) { return missing.indexOf(x) >= 0; }); });
        var pickFrom = fills.length ? fills : alts;
        var pickIdx = hash(vkey + '|variant') % (pickFrom.length + (fills.length ? 0 : 1));
        var alt = pickFrom.length && (fills.length || pickIdx > 0) ? pickFrom[fills.length ? pickIdx : pickIdx - 1] : null;
        if (alt && !weekIds.has(alt.id)) { // an exercise already trained this week keeps the template line (the pick itself stays stable, so re-plans agree)
          var was = cand.e.name;
          cand.exerciseId = alt.id; cand.e = alt; cand.note = (cand.note ? cand.note + ' | ' : '') + 'Variante statt ' + was; cand.cue = ''; // the cue belongs to the template exercise
        }
      }

      // fill / trim towards the targets, one set at a time, largest gap first (|gap| < 1 is as close as whole sets get)
      /** @type {Record<string,boolean>} */ var settled = {};
      /** @type {Record<string,number>} */ var moves = {};
      /** @param {any} it @returns {number} 1 when the item is a top-set exercise at its minimum shape (cut it last) */
      function isTopShape(it) { return it.structure === 'topset_backoff' && it.sets <= minTopSets ? 1 : 0; }
      /** @param {string} m @returns {any[]} */
      function owners(m) { return list.filter(function (it) { return it.e.direct.indexOf(m) >= 0; }); }
      /** @param {string} m @param {number} gap @returns {boolean} */
      /** D207: one more set of e must not push any group (direct or indirect) past its day limit
       * (filling Hamstrings with RDLs must not overflow a Glutes week limit). @param {any} e @returns {boolean} */
      function overflows(e) {
        var v0 = planVol(list);
        return e.direct.concat(e.indirect).some(function (/** @type {string} */ g) {
          var add = e.direct.indexOf(g) >= 0 ? 1 : indW;
          return !!limits && g in limits && (v0[g] || 0) + add > limits[g] + 1e-9; // D207: never past a day limit (also the group being filled); targets alone are no bound
        });
      }
      /** @param {string} m @param {number} gap @returns {boolean} */
      function grow(m, gap) {
        var own = owners(m).filter(function (it) { return !it.unavailable && usable(it.e) && it.sets < MAX_SETS && !overflows(it.e); }).sort(function (a, b) { return (a.sets - b.sets) || (a.pos - b.pos); })[0];
        if (own) { own.sets += 1; return true; }
        var inList = new Set(list.map(function (it) { return it.exerciseId; }));
        /** @type {any[]} */ var cands = [];
        pool.forEach(function (/** @type {any} */ r) { var e = cat[String(r.Exercise_ID)]; if (!inList.has(e.id) && e.direct.indexOf(m) >= 0 && usable(e) && !overflows(e)) cands.push({ e: e, row: r }); });
        Object.keys(cat).forEach(function (id) { var e = cat[id]; if (e.anchor && !inList.has(id) && e.direct.indexOf(m) >= 0 && usable(e) && (!poolMode || (unitFits(e) && !restWhyOf(e))) && !cands.some(function (c) { return c.e.id === id; })) cands.push({ e: e, row: null }); });
        if (poolMode) { // P6-1: no template pool -> the whole catalogue usable at this gym is the pool
          Object.keys(cat).sort().forEach(function (id) { var e = cat[id]; if (!inList.has(id) && e.direct.indexOf(m) >= 0 && usable(e) && unitFits(e) && !restWhyOf(e) && !cands.some(function (c) { return c.e.id === id; })) cands.push({ e: e, row: null }); });
        }
        cands = cands.filter(function (c) { return !overflows(c.e); });
        cands.sort(function (a, b) { return (a.e.anchor ? 0 : 1) - (b.e.anchor ? 0 : 1); });
        if (!cands.length) return false;
        var c = cands[0], n = Math.min(3, Math.ceil(gap));
        var pos = list.reduce(function (mx, it) { return Math.max(mx, it.pos); }, 0) + 1;
        var it2 = c.row ? itemOf(c.row) : { pos: 0, exerciseId: c.e.id, sets: 0, group: null, repMin: 8, repMax: 12, structure: 'straight', rir: parseRir('1-2'), restSec: 120, note: '', cue: '', unavailable: false, unavailableWhy: '', e: c.e };
        it2.pos = pos; it2.sets = n; it2.group = null; it2.note = ''; it2.cue = '';
        if (it2.structure === 'topset_backoff' && n < minTopSets) it2.structure = 'straight';
        list.push(it2);
        return true;
      }
      /** @param {string} m @returns {boolean} */
      /** @param {string} m @param {boolean} [hard] D207 limit violation: may trim indirect owners when no direct owner is left @returns {boolean} */
      function shrink(m, hard) {
        var own = owners(m).filter(function (it) { return it.sets > 1 || !it.e.anchor; })
          .sort(function (a, b) { return (isTopShape(a) - isTopShape(b)) || (b.sets - a.sets) || (b.pos - a.pos); })[0];
        if (!own && hard) { // no direct owner left -> the indirect volume comes from other exercises; trim those, first the ones whose own groups have room to lose, sets before removal
          var vS = planVol(list);
          /** @param {any} it @returns {number} 0 when every direct group of it sits above its target (losing a set costs no target) */
          var cost = function (it) { return it.e.direct.some(function (/** @type {string} */ g) { return g in targets && (vS[g] || 0) - 1 < targets[g] - 1e-9; }) ? 1 : 0; };
          own = list.filter(function (it) { return it.e.indirect.indexOf(m) >= 0 && (it.sets > 1 || !it.e.anchor); })
            .sort(function (a, b) { return (cost(a) - cost(b)) || ((a.sets > 1 ? 0 : 1) - (b.sets > 1 ? 0 : 1)) || (isTopShape(a) - isTopShape(b)) || (b.sets - a.sets) || (b.pos - a.pos); })[0];
        }
        if (!own) return false;
        if (own.structure === 'topset_backoff' && own.sets <= minTopSets) { own.structure = 'straight'; warnings.push({ code: 'topset_dropped', msg: own.e.name + ': Wochenkorridor hat Vorrang, Top-Set-Form entfällt' }); } // the week corridor wins over the top-set shape
        if (own.sets > 1) own.sets -= 1; else list.splice(list.indexOf(own), 1);
        return true;
      }
      /** @type {Record<string,boolean>} */ var limitStuck = {};
      for (var guardL = 0; guardL < 300 && limits; guardL++) { // D207: hard upper bound first, exactly (not only to within one set)
        var vL = planVol(list);
        var lims = /** @type {Record<string,number>} */ (limits);
        var over = Object.keys(lims).sort().filter(function (m) { return !limitStuck[m] && (vL[m] || 0) > lims[m] + 1e-9; })
          .sort(function (a, b) { return ((vL[b] || 0) - lims[b]) - ((vL[a] || 0) - lims[a]) || (a < b ? -1 : 1); })[0];
        if (!over) break;
        if (!shrink(over, true)) {
          limitStuck[over] = true;
          warnings.push({ code: 'week_limit_open', msg: over + ': Wochen-Obergrenze ' + d2(lims[over]) + ' für heute nicht ganz einhaltbar (' + d2(vL[over] || 0) + ' Sätze, Anker behalten ihren letzten Satz)' });
        }
      }
      if (limits) Object.keys(limits).forEach(function (m) { if (m in targets && targets[m] > /** @type {Record<string,number>} */ (limits)[m]) targets[m] = /** @type {Record<string,number>} */ (limits)[m]; });
      for (var guard = 0; guard < 300; guard++) {
        var v = planVol(list);
        /** @type {string|null} */ var worst = null; var wd = 0;
        Object.keys(targets).sort().forEach(function (m) {
          if (settled[m]) return;
          var d = targets[m] - (v[m] || 0);
          if (Math.abs(d) >= 1 && Math.abs(d) > Math.abs(wd)) { worst = m; wd = d; }
        });
        if (!worst) break;
        moves[worst] = (moves[worst] || 0) + 1;
        var ok = moves[worst] > 14 ? false : (wd > 0 ? grow(worst, wd) : shrink(worst));
        if (!ok) {
          settled[worst] = true;
          if (wd > 0) warnings.push({ code: 'horizon_unfillable', msg: worst + ': Ziel ' + d2(targets[worst]) + ' nicht erreichbar (' + d2(v[worst] || 0) + ' Sätze, keine weitere verfügbare Übung)' });
        }
      }
      return list.sort(function (a, b) { return a.pos - b.pos; });
    }

    /** @param {any} a @param {any} b @returns {boolean} both may share one superset (preferences, gym quirks) */
    function pairOk(a, b) {
      for (var i = 0; i < prefs.length; i++) {
        var p = prefs[i];
        if (p.Priority !== 'hard' || !p.Rule_Json) continue;
        [a, b].forEach(function (x) {
          if (p.Rule_Json.in_superset === 'dumbbell_only' && inScope(p, x.e) && x.e.eqType !== 'dumbbell') p._bad = true;
          if (p.Rule_Json.no_superset === true && inScope(p, x.e)) p._bad = true;
        });
        if (p._bad) { delete p._bad; return false; }
      }
      return [a, b].every(function (x) { return x.e.supersetEligible && !soloOnly(x); });
    }
    /** @param {any} it @returns {boolean} gym quirk: Leg Extension/Curl not in a superset */
    function soloOnly(it) {
      var q = String((gym && gym.Quirks) || '').toLowerCase();
      return /not in superset|nicht im supersatz/.test(q) && /leg (extension|curl)/.test(words(it.e.canon + ' ' + it.e.id));
    }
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
    /** Calf Raise always pairs with Leg Press when Leg Press is in the session (data/preferences.md 25.10./27.10.2026). */
    function pairCalfLegPress() {
      var calf = items.filter(function (it) { return words(it.e.canon).indexOf(' calf raise') >= 0 || words(it.e.canon).indexOf(' calf raises') >= 0; })[0];
      var lp = items.filter(function (it) { return words(it.e.canon).indexOf(' leg press ') >= 0 && !it.unavailable; })[0];
      if (!calf || !lp || calf.unavailable || (calf.group && calf.group === lp.group)) return;
      [calf, lp].forEach(function (x) {
        if (x.group) items.forEach(function (o) { if (o !== x && o.group === x.group && items.filter(function (z) { return z.group === x.group; }).length === 2) o.group = null; });
        x.group = null;
      });
      calf.group = lp.group = 'CL';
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
    pairCalfLegPress();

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
    var plan = { sessionType: sessionType, unitType: /** @type {Record<string,string>} */ (UNIT_ENUM)[stRot(stKey(sessionType))] || /** @type {Record<string,string>} */ (UNIT_ENUM)[stRot(sessionKey)] || 'Other', gymId: input.gymId, date: date, timeBudgetMin: input.timeBudgetMin, exercises: planEx };

    // --- validate (volume of the applied plan on top of the logged week) ---
    var vp = rules.validatePlan({ plan: { sessions: [{ date: date, weekday: weekday, exercises: timed(items).map(function (e) { return Object.assign({}, e, { kind: e.kind, supersetGroup: e.supersetGroup }); }) }] },
      ctx: { exerciseMap: exerciseMap, coreGroups: coreGroups, weekVolume: weekVol.byGroup, preferences: prefs, restBlocked: restBlocked, dayBudgetMin: { [weekday]: budget } } }, params);
    (vp.warnings || []).forEach(function (/** @type {any} */ w) { warnings.push({ code: w.code, msg: w.msg_de || w.msg }); }); // msg shown to the user = the German text; the raw English msg stays in vp.warnings
    var pv = planVol(items);
    /** @type {Record<string,number>} */ var weekAfter = {};
    Object.keys(weekVol.byGroup).concat(Object.keys(pv)).forEach(function (g) { weekAfter[g] = r2((weekVol.byGroup[g] || 0) + (pv[g] || 0)); });
    var topIds = items.filter(function (it) { return it.structure === 'topset_backoff' && !it.unavailable; }).map(function (it) { return it.exerciseId; });
    return { topIds: topIds, ok: vp.ok, source: source, plan: plan, proposals: proposals, estMin: r2(estMin), baselineEstMin: r2(baselineEstMin), weekAfter: weekAfter, validation: vp, warnings: warnings };
  }

  return { planDay: planDay, planWeek: planWeek, freezeDecision: freezeDecision, weekDeviation: weekDeviation, rpeVolMod: rpeVolMod, weekInputHash: weekInputHash, assignSplit: assignSplit, variantOf: variantOf, UNITS: UNITS, UNIT_ENUM: UNIT_ENUM, availability: availability, ROTATION: ROTATION, ALIAS: ALIAS, weekdaySplitFromCycle: weekdaySplitFromCycle, catalogue: catalogue, pickTemplate: pickTemplate, templateCoverOf: templateCoverOf, stKey: stKey, stRot: stRot, parseRir: parseRir, coarsePattern: coarsePattern };
})();

if (typeof module !== 'undefined') module.exports = PlanCore;
