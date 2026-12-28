// @ts-check
'use strict';
/**
 * E-10 outlook editor (E-10-outlook-editor.md, D139/D140/D143). PURE: no Sheet, no clock (todayIso/nowIso are passed in), no lock;
 * Api_outlook.gs does the I/O. Global `OutlookCore` (build.mjs ships server/*_core.js as OutlookCore.gs).
 *
 * Data model: TAB-35 OutlookDays, one row per calendar day (D139), key Date. Training yes|no|auto (auto = split default),
 * Gym_ID, Time_Budget_Min (int 30..90, freely selectable; the RuleParams caps time.cap.* only set plan defaults), Session_Type_Override,
 * Note (free text, formula-guarded by the writer via ApiCore.safeText; rejected here when it starts with = + - @), Source user|proposal.
 * Rows older than today are history: read-only. Weeks are Fr-Do (rules/volumeWeek.js weekOf, delegated via the global Rules namespace).
 *
 * @typedef {{todayIso:string, params:Record<string,any>, knownGyms:string[], sessionTypes:string[], maxDays:number}} Ctx
 * @typedef {{Date:string, Training:string, Gym_ID:string, Time_Budget_Min:any, Session_Type_Override:string, Note:string, Source:string}} Day
 * @typedef {{ok:true, day:Day}|{ok:false, err:{code:string,msg:string}}} DayRes
 * @typedef {{ok:true, days:Day[]}|{ok:false, err:{code:string,msg:string}}} BatchRes
 */
var OutlookCore = (function () {

  var MS_PER_DAY = 86400000;
  var MIN_MINUTES = 30;
  var MAX_MINUTES = 90; // freely selectable session duration 30..90 (user request: no per-day cap on the choice)
  var MAX_NOTE = 500;
  var TRAINING_VALUES = ['yes', 'no', 'auto'];
  var SOURCE_VALUES = ['user', 'proposal'];

  /** @param {string} iso @returns {number} UTC midnight ms */
  function toMs(iso) { return Date.parse(iso.slice(0, 10) + 'T00:00:00Z'); }
  /** @param {number} ms @returns {string} yyyy-mm-dd */
  function toIso(ms) { return new Date(ms).toISOString().slice(0, 10); }

  /** Friday on or before the given ISO date (Fr-Do week). ONE implementation: rules/volumeWeek.js (Rules.weekOf in the shared bundle scope, require fallback in Node tests). @param {string} iso @returns {string} */
  function weekOf(iso) {
    var R = /** @type {any} */ (globalThis).Rules || require('../rules/volumeWeek.js');
    return R.weekOf(iso);
  }

  /**
   * Strict calendar-day parse. Accepts "yyyy-mm-dd" and a full ISO timestamp (day part only). Rejects date-like input
   * ("1.2", "23.11.2026", Excel serials, empty) — pitfall "Zahlenfeld wird Datum": a de-locale sheet turns "1.2" into a date serial.
   * @param {any} v @returns {string|null} yyyy-mm-dd or null
   */
  function parseIsoDay(v) {
    if (typeof v === 'number') return null; // serials are never a day
    if (v instanceof Date) return toIso(v.getTime());
    var s = String(v == null ? '' : v).trim();
    var m = /^(\d{4})-(\d{2})-(\d{2})(?:T.*)?$/.exec(s);
    if (!m) return null;
    var iso = m[1] + '-' + m[2] + '-' + m[3];
    var ms = toMs(iso);
    if (!isFinite(ms) || toIso(ms) !== iso) return null; // e.g. 2026-13-40
    return iso;
  }

  /**
   * Hard time cap of a day in minutes: time.cap.weekday / time.cap.weekend from RuleParams, fallback 90.
   * @param {string} dateIso @param {Record<string, any>} params RuleParams map
   * @returns {number}
   */
  function capFor(dateIso, params) {
    var dow = new Date(toMs(dateIso)).getUTCDay(); // 0 Sun .. 6 Sat
    var weekend = dow === 0 || dow === 6;
    var key = weekend ? 'time.cap.weekend' : 'time.cap.weekday';
    var n = Number(params ? params[key] : undefined);
    return isFinite(n) && n > 0 ? n : 90;
  }

  /** @param {any} v @returns {number} */
  function revOf(v) { var n = Number(v); return isFinite(n) ? n : 0; }

  /** @param {string} code @param {string} msg @returns {{ok:false, err:{code:string,msg:string}}} */
  function fail(code, msg) { return { ok: false, err: { code: code, msg: msg } }; }

  /**
   * Validate one outlook day from the client.
   * @param {any} raw @param {Ctx} ctx
   * @returns {DayRes}
   */
  function validateDay(raw, ctx) {
    if (!raw || typeof raw !== 'object') return fail('VALIDATION', 'Tag fehlt.');
    var date = parseIsoDay(raw.Date);
    if (!date) return fail('VALIDATION', 'Datum ungültig (yyyy-mm-dd erwartet).');
    if (date < String(ctx.todayIso)) return fail('READ_ONLY', 'Vergangene Tage sind schreibgeschützt (History).');
    var training = String(raw.Training == null ? 'auto' : raw.Training).trim().toLowerCase();
    if (TRAINING_VALUES.indexOf(training) < 0) return fail('VALIDATION', 'Training muss ja/nein/auto sein.');
    var gym = String(raw.Gym_ID == null ? '' : raw.Gym_ID).trim();
    if (gym !== '' && (ctx.knownGyms || []).indexOf(gym) < 0) return fail('VALIDATION', 'Unbekanntes Gym: ' + gym);
    if (gym !== '' && !/^GYM_[A-Za-z0-9_.:-]+$/.test(gym)) return fail('VALIDATION', 'Gym-ID ungültig.');
    var minutesRaw = raw.Time_Budget_Min;
    /** @type {any} */ var minutes = '';
    if (minutesRaw !== '' && minutesRaw != null) {
      if (typeof minutesRaw === 'number' && minutesRaw > 40000) return fail('VALIDATION', 'Minuten: Datumswerte sind nicht zulässig.');
      var ms = String(minutesRaw).trim();
      if (/^\d{1,2}[./]\d{1,2}/.test(ms)) return fail('VALIDATION', 'Minuten: Datumswerte sind nicht zulässig.'); // de-locale coercion guard
      if (!/^\d+$/.test(ms)) return fail('VALIDATION', 'Minuten: nur ganze Zahlen (' + MIN_MINUTES + ' bis ' + MAX_MINUTES + ').');
      var n = Number(ms);
      if (n < MIN_MINUTES) return fail('VALIDATION', 'Minuten: mindestens ' + MIN_MINUTES + '.');
      if (n > MAX_MINUTES) return fail('VALIDATION', 'Minuten: maximal ' + MAX_MINUTES + ' (frei wählbar 30–90).');
      minutes = n;
    }
    var type = String(raw.Session_Type_Override == null ? '' : raw.Session_Type_Override).trim();
    if (type !== '' && (ctx.sessionTypes || []).indexOf(type) < 0) return fail('VALIDATION', 'Unbekannter Einheitentyp: ' + type);
    var note = String(raw.Note == null ? '' : raw.Note);
    if (note.length > MAX_NOTE) return fail('VALIDATION', 'Notiz zu lang (max ' + MAX_NOTE + ' Zeichen).');
    if (/^[=+\-@]/.test(note.trim())) return fail('VALIDATION', 'Notiz darf nicht mit = + - @ beginnen.'); // formula guard at the source; writer re-guards via safeText
    var source = String(raw.Source == null ? 'user' : raw.Source).trim().toLowerCase();
    if (SOURCE_VALUES.indexOf(source) < 0) source = 'user';
    return { ok: true, day: { Date: date, Training: training, Gym_ID: gym, Time_Budget_Min: minutes, Session_Type_Override: type, Note: note, Source: source } };
  }

  /**
   * Validate a batch of days (one save): 1..maxDays, unique dates, each validateDay.
   * @param {any} days @param {Ctx} ctx @returns {BatchRes}
   */
  function validateBatch(days, ctx) {
    if (!Array.isArray(days) || !days.length) return fail('VALIDATION', 'Keine Tage übergeben.');
    if (days.length > (ctx.maxDays || 31)) return fail('VALIDATION', 'Zu viele Tage auf einmal (max ' + (ctx.maxDays || 31) + ').');
    /** @type {string[]} */ var seen = [];
    /** @type {Day[]} */ var out = [];
    for (var i = 0; i < days.length; i++) {
      var r = validateDay(days[i], ctx);
      if (!r.ok) return r;
      if (seen.indexOf(r.day.Date) >= 0) return fail('VALIDATION', 'Doppelter Tag: ' + r.day.Date);
      seen.push(r.day.Date);
      out.push(r.day);
    }
    out.sort(function (a, b) { return a.Date < b.Date ? -1 : 1; });
    return { ok: true, days: out };
  }

  /**
   * Capacity diff between the stored rows and a save, per Fr-Do week: sessions (Training != no) and minutes sum.
   * @param {any[]} beforeRows raw OutlookDays rows (objects with Date/Training/Time_Budget_Min)
   * @param {Day[]} afterDays validated days being saved (merged over beforeRows)
   * @param {{todayIso:string}} _ctx
   * @returns {{changed:boolean, weeks:Array<{weekStart:string, sessionsBefore:number, sessionsAfter:number, minutesBefore:number, minutesAfter:number}>}}
   */
  function capacityDiff(beforeRows, afterDays, _ctx) {
    /** @type {Record<string, any>} */ var map = {};
    (beforeRows || []).forEach(function (r) { var d = parseIsoDay(r.Date); if (d) map[d] = r; });
    (afterDays || []).forEach(function (d) { map[d.Date] = { Date: d.Date, Training: d.Training, Time_Budget_Min: d.Time_Budget_Min }; });
    /** @type {Record<string, {weekStart:string, sessionsBefore:number}>} */ var weeks = {};
    (beforeRows || []).forEach(function (r) {
      var d = parseIsoDay(r.Date);
      if (!d) return;
      var ws = weekOf(d);
      weeks[ws] = weeks[ws] || { weekStart: ws, sessionsBefore: 0 };
      if (String(r.Training).toLowerCase() !== 'no') weeks[ws].sessionsBefore++;
    });
    // touched weeks = weeks of the before-rows plus weeks of the saved days
    (afterDays || []).forEach(function (d) { var ws = weekOf(d.Date); weeks[ws] = weeks[ws] || { weekStart: ws, sessionsBefore: 0 }; });
    var out = Object.keys(weeks).sort().map(function (ws) {
      var w = weeks[ws];
      var sA = 0, mB = 0, mA = 0;
      Object.keys(map).forEach(function (d) {
        if (weekOf(d) !== ws) return;
        var r = map[d];
        if (String(r.Training).toLowerCase() !== 'no') { sA++; var mins = Number(r.Time_Budget_Min); mA += isFinite(mins) ? mins : 0; }
      });
      (beforeRows || []).forEach(function (r) {
        var d = parseIsoDay(r.Date);
        if (d && weekOf(d) === ws && String(r.Training).toLowerCase() !== 'no') { var mins = Number(r.Time_Budget_Min); mB += isFinite(mins) ? mins : 0; }
      });
      return { weekStart: ws, sessionsBefore: w.sessionsBefore, sessionsAfter: sA, minutesBefore: mB, minutesAfter: mA };
    });
    var changed = out.some(function (w) { return w.sessionsBefore !== w.sessionsAfter || w.minutesBefore !== w.minutesAfter; });
    return { changed: changed, weeks: out };
  }

  /**
   * "Mehrere Tage": expand one patch over an inclusive date range. Each day validated (read-only history and caps apply).
   * @param {string} fromIso @param {string} toIsoDay @param {any} patch @param {Ctx} ctx
   * @returns {BatchRes}
   */
  function rangeSet(fromIso, toIsoDay, patch, ctx) {
    var from = parseIsoDay(fromIso), to = parseIsoDay(toIsoDay);
    if (!from || !to) return fail('VALIDATION', 'Zeitraum ungültig.');
    if (from > to) return fail('VALIDATION', 'Zeitraum umgekehrt.');
    var n = Math.round((toMs(to) - toMs(from)) / MS_PER_DAY) + 1;
    if (n > (ctx.maxDays || 31)) return fail('VALIDATION', 'Zeitraum zu lang (max ' + (ctx.maxDays || 31) + ' Tage).');
    /** @type {Day[]} */ var days = [];
    for (var i = 0; i < n; i++) {
      var d = toIso(toMs(from) + i * MS_PER_DAY);
      /** @type {any} */ var merged = {};
      Object.keys(patch || {}).forEach(function (k) { merged[k] = patch[k]; });
      merged.Date = d;
      var r = validateDay(merged, ctx);
      if (!r.ok) return r;
      days.push(r.day);
    }
    return { ok: true, days: days };
  }

  /**
   * Build the OutlookDays write plan: existing dates rewritten in place (Rev+1), new dates appended (Rev 1).
   * existingRows may be arrays (tests) or objects (ApiJobs_readTable_).
   * @param {string[]} header @param {any[]} existingRows @param {Day[]} days @param {string} nowIso
   * @returns {{ok:true, writes:Array<{rowIndex:number|null, row:any[]}>}|{ok:false, err:{code:string,msg:string}}}
   */
  function applyToRows(header, existingRows, days, nowIso) {
    var di = header.indexOf('Date');
    if (di < 0) return fail('VALIDATION', 'OutlookDays-Tab ohne Spalte Date.');
    var ri = header.indexOf('Rev'), ui = header.indexOf('Updated_At');
    /** @param {any} row @param {string} name @param {number} idx @returns {any} */
    var cell = function (row, name, idx) { return Array.isArray(row) ? row[idx] : row[name]; };
    /** @type {Record<string, number>} */ var index = {};
    for (var i = 0; i < existingRows.length; i++) index[String(cell(existingRows[i], 'Date', di)).slice(0, 10)] = i; // last wins
    /** @type {Array<{rowIndex:number|null, row:any[]}>} */ var writes = [];
    days.forEach(function (d) {
      /** @type {any[]} */ var row = header.map(function () { return ''; });
      header.forEach(function (h, j) {
        if (Object.prototype.hasOwnProperty.call(d, h)) row[j] = /** @type {any} */ (d)[h];
      });
      row[di] = d.Date;
      if (ui >= 0) row[ui] = nowIso;
      if (ri >= 0) row[ri] = String((index[d.Date] !== undefined ? revOf(cell(existingRows[index[d.Date]], 'Rev', ri)) : 0) + 1);
      writes.push({ rowIndex: index[d.Date] !== undefined ? index[d.Date] : null, row: row });
    });
    return { ok: true, writes: writes };
  }

  /**
   * Resolve the effective day values: explicit fields win, auto inherits the weekday defaults supplied by the caller
   * (D139: defaults beat per-session entry). Training no -> no session.
   * @param {{Date:string, Training:string, Gym_ID?:string, Time_Budget_Min?:any, Session_Type_Override?:string}} day
   * @param {{gym:string, minutes:number, typeByDow:Record<number,string>}} defaults
   * @returns {{date:string, training:string, gymId:string, minutes:number, sessionType:string}}
   */
  function resolveDefaults(day, defaults) {
    var date = parseIsoDay(day.Date) || String(day.Date);
    var training = String(day.Training || 'auto').toLowerCase();
    if (training === 'no') return { date: date, training: training, gymId: String(day.Gym_ID || ''), minutes: day.Time_Budget_Min === '' || day.Time_Budget_Min == null ? 0 : Number(day.Time_Budget_Min), sessionType: '' };
    var dow = new Date(toMs(date)).getUTCDay();
    var gymId = String(day.Gym_ID || defaults.gym || '');
    var minutes = day.Time_Budget_Min === '' || day.Time_Budget_Min == null ? Number(defaults.minutes) : Number(day.Time_Budget_Min);
    var sessionType = String(day.Session_Type_Override || (defaults.typeByDow && defaults.typeByDow[dow]) || '');
    return { date: date, training: training, gymId: gymId, minutes: minutes, sessionType: sessionType };
  }

  /**
   * Overlay the outlook on the generator's split days (D139/D140): a day with Training=no is dropped (the horizon gets fewer
   * sessions); gym/minutes/type overrides are applied to the day. Pure; used by the horizon_update job input.
   * @param {Array<{date:string, type:string, gymId?:string, minutes?:number}>} days
   * @param {any[]} outlookRows OutlookDays rows (objects or arrays)
   * @returns {{days:Array<{date:string,type:string,gymId?:string,minutes?:number}>, dropped:string[]}}
   */
  function applyToDays(days, outlookRows) {
    /** @type {Record<string, any>} */ var byDate = {};
    (outlookRows || []).forEach(function (r) {
      var d = parseIsoDay(Array.isArray(r) ? r[0] : r.Date);
      if (d) byDate[d] = r;
    });
    /** @type {Array<{date:string,type:string,gymId?:string,minutes?:number}>} */ var out = [];
    /** @type {string[]} */ var dropped = [];
    (days || []).forEach(function (day) {
      var d = parseIsoDay(day.date);
      var row = d ? byDate[d] : null;
      if (row) {
        var training = String(Array.isArray(row) ? row[1] : row.Training).toLowerCase();
        if (training === 'no') { dropped.push(/** @type {string} */ (d)); return; }
        var gym = String(Array.isArray(row) ? row[2] : row.Gym_ID || '');
        var mins = Array.isArray(row) ? row[3] : row.Time_Budget_Min;
        var ty = String(Array.isArray(row) ? row[4] : row.Session_Type_Override || '');
        /** @type {{date:string,type:string,gymId?:string,minutes?:number}} */ var nd = { date: /** @type {string} */ (d), type: ty || String(day.type || '') };
        if (gym) nd.gymId = gym;
        if (mins !== '' && mins != null && isFinite(Number(mins))) nd.minutes = Number(mins);
        out.push(nd);
      } else out.push(day);
    });
    return { days: out, dropped: dropped };
  }

  /**
   * D218 (learning audit gap 6): weekday pattern over the last `weeks` completed weeks (days before todayIso). A weekday is flagged when the user
   * explicitly planned training on it (outlook Training=yes) at least `minPlanned` times and no session happened on at least `minMissRate` of them.
   * Hint only: it never changes the plan. @param {any[]} outlookRows OutlookDays rows (any range) @param {any[]} sessionDates Sessions.Date values
   * @param {string} todayIso @param {{weeks?:number, minPlanned?:number, minMissRate?:number}=} opts
   * @returns {{dow:number, planned:number, missed:number}[]} worst weekday first (dow 0=Sun..6=Sat)
   */
  function weekdayPatterns(outlookRows, sessionDates, todayIso, opts) {
    var o = opts || {}, weeks = o.weeks || 6, minPlanned = o.minPlanned || 3, minMiss = o.minMissRate || 0.5;
    var end = toMs(todayIso), start = end - weeks * 7 * MS_PER_DAY;
    /** @type {Record<string, boolean>} */ var trained = Object.create(null);
    (sessionDates || []).forEach(function (v) { var d = parseIsoDay(v); if (d) trained[d] = true; });
    /** @type {Record<string, any>} */ var last = Object.create(null);
    (outlookRows || []).forEach(function (r) { // last row per date wins (same as applyToRows / api_saveOutlook)
      var d = parseIsoDay(r && r.Date);
      if (d) last[d] = r;
    });
    /** @type {Record<number, {planned:number, missed:number}>} */ var by = {};
    Object.keys(last).forEach(function (d) {
      if (String(last[d].Training).toLowerCase() !== 'yes') return;
      var ms = toMs(d);
      if (ms < start || ms >= end) return;
      var dow = new Date(ms).getUTCDay();
      var b = by[dow] = by[dow] || { planned: 0, missed: 0 };
      b.planned++;
      if (!trained[d]) b.missed++;
    });
    return Object.keys(by).map(function (k) { return { dow: Number(k), planned: by[Number(k)].planned, missed: by[Number(k)].missed }; })
      .filter(function (x) { return x.planned >= minPlanned && x.missed / x.planned >= minMiss; })
      .sort(function (a, b) { return b.missed / b.planned - a.missed / a.planned || a.dow - b.dow; });
  }

  return {
    weekOf: weekOf, parseIsoDay: parseIsoDay, weekdayPatterns: weekdayPatterns, capFor: capFor, revOf: revOf,
    validateDay: validateDay, validateBatch: validateBatch, capacityDiff: capacityDiff,
    rangeSet: rangeSet, applyToRows: applyToRows, resolveDefaults: resolveDefaults, applyToDays: applyToDays,
    MIN_MINUTES: MIN_MINUTES, MAX_NOTE: MAX_NOTE, TRAINING_VALUES: TRAINING_VALUES
  };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = OutlookCore;
