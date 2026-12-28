// @ts-check
'use strict';
/**
 * E-10 outlook editor (D139/D140/D143): pure core tests for outlook_core.js — Fr-Do week mapping, weekday caps,
 * auto/yes/no, capacity diff, range set, rejected values (over cap, date-as-number, formula note), read-only history.
 * Usage: node tests/outlook_core_test.js
 */
const assert = require('assert');
const OutlookCore = require('../server/outlook_core.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

const PARAMS = { 'time.cap.weekday': 90, 'time.cap.weekend': 90 };
const CTX = {
  todayIso: '2026-11-23', // a Monday
  params: PARAMS,
  knownGyms: ['GYM_sheraton', 'GYM_gym100'],
  sessionTypes: ['Pull', 'Push', 'LegsA', 'Upper', 'FullBody', 'Other'],
  maxDays: 31
};

test('weekOf: Friday is the week start (Fr-Do), Thursday belongs to the previous week', () => {
  assert.strictEqual(OutlookCore.weekOf('2026-11-20'), '2026-11-20'); // Friday
  assert.strictEqual(OutlookCore.weekOf('2026-11-26'), '2026-11-20'); // Thursday
  assert.strictEqual(OutlookCore.weekOf('2026-11-27'), '2026-11-27'); // next Friday
  assert.strictEqual(OutlookCore.weekOf('2026-11-23'), '2026-11-20'); // Monday
});

test('capFor: weekday/weekend cap from RuleParams, fallback 90 when params are missing', () => {
  assert.strictEqual(OutlookCore.capFor('2026-11-23', PARAMS), 90); // Mon
  assert.strictEqual(OutlookCore.capFor('2026-11-28', PARAMS), 90); // Sat
  assert.strictEqual(OutlookCore.capFor('2026-11-29', PARAMS), 90); // Sun
  assert.strictEqual(OutlookCore.capFor('2026-11-23', {}), 90);
  assert.strictEqual(OutlookCore.capFor('2026-11-28', {}), 90);
});

test('parseIsoDay: strict yyyy-mm-dd; date-like input ("1.2", serial numbers, datetime strings) rejected (pitfall Zahlenfeld wird Datum)', () => {
  assert.strictEqual(OutlookCore.parseIsoDay('2026-11-23'), '2026-11-23');
  assert.strictEqual(OutlookCore.parseIsoDay('2026-11-23T00:00:00.000Z'), '2026-11-23'); // full ts: day part only
  assert.strictEqual(OutlookCore.parseIsoDay('1.2'), null);
  assert.strictEqual(OutlookCore.parseIsoDay('23.11.2026'), null);
  assert.strictEqual(OutlookCore.parseIsoDay(46050), null); // Excel serial ~ date
  assert.strictEqual(OutlookCore.parseIsoDay('2026-13-40'), null);
  assert.strictEqual(OutlookCore.parseIsoDay(''), null);
  assert.strictEqual(OutlookCore.parseIsoDay(null), null);
});

test('validateDay: happy path yes with gym + 45 min on a weekday (cap 60)', () => {
  const r = OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_sheraton', Time_Budget_Min: 45 }, CTX);
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.day.Training, 'yes');
  assert.strictEqual(r.day.Time_Budget_Min, 45);
  assert.strictEqual(r.day.Source, 'user');
});

test('validateDay: auto is the default; empty gym/minutes/type allowed', () => {
  const r = OutlookCore.validateDay({ Date: '2026-11-25', Training: 'auto' }, CTX);
  assert.ok(r.ok);
  assert.strictEqual(r.day.Gym_ID, '');
  assert.strictEqual(r.day.Time_Budget_Min, '');
  assert.strictEqual(r.day.Session_Type_Override, '');
});

test('validateDay: over the weekday cap rejected with reason (hard cap, higher input rejected)', () => {
  const r = OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 120 }, CTX); // Tue cap 90
  assert.ok(!r.ok);
  assert.strictEqual(r.err.code, 'VALIDATION');
  assert.ok(/90/.test(r.err.msg), r.err.msg);
});

test('validateDay: weekend cap 90, 120 rejected; below 30 rejected; non-integer rejected', () => {
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-28', Training: 'yes', Time_Budget_Min: 120 }, CTX).ok); // Sat
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-28', Training: 'yes', Time_Budget_Min: 90 }, CTX).ok);
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 30 }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 15 }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 45.5 }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: '1.2' }, CTX).ok); // date-coercion guard
});

test('validateDay: unknown gym, bad enum values, formula note rejected; note length capped', () => {
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_unknown' }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'vielleicht' }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Session_Type_Override: 'Chest' }, CTX).ok);
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Session_Type_Override: 'Pull' }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Note: '=1+1' }, CTX).ok);
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Note: 'x'.repeat(501) }, CTX).ok);
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Note: 'Schulter leicht gereizt' }, CTX).ok);
});

test('validateDay: days before today are read-only (editing allowed only today and later)', () => {
  const r = OutlookCore.validateDay({ Date: '2026-11-22', Training: 'no' }, CTX); // Sunday before today
  assert.ok(!r.ok);
  assert.strictEqual(r.err.code, 'READ_ONLY');
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-23', Training: 'no' }, CTX).ok); // today ok
});

test('validateBatch: unique dates, 1..maxDays, normalised days returned; duplicate date rejected', () => {
  const days = [
    { Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_gym100', Time_Budget_Min: 45 },
    { Date: '2026-11-25', Training: 'no' }
  ];
  const r = OutlookCore.validateBatch(days, CTX);
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(/** @type {any} */ (r).days.length, 2);
  assert.ok(!OutlookCore.validateBatch([...days, { Date: '2026-11-24', Training: 'auto' }], CTX).ok);
  assert.ok(!OutlookCore.validateBatch([], CTX).ok);
  const tooMany = Array.from({ length: 32 }, () => ({ Date: '2026-11-23', Training: 'auto' }));
  assert.ok(!OutlookCore.validateBatch(tooMany, CTX).ok);
});

test('capacityDiff: one day set to no shrinks that week\'s sessions and minutes; other weeks untouched', () => {
  const before = [
    { Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 60 },  // week 2026-11-20
    { Date: '2026-11-25', Training: 'yes', Time_Budget_Min: 45 },
    { Date: '2026-11-27', Training: 'yes', Time_Budget_Min: 75 }   // next week
  ];
  const after = before.map((d) => d.Date === '2026-11-25' ? { ...d, Training: 'no', Time_Budget_Min: '' } : d);
  const diff = OutlookCore.capacityDiff(before, /** @type {any} */ (after), CTX);
  assert.strictEqual(diff.changed, true);
  const w = diff.weeks.find((x) => x.weekStart === '2026-11-20');
  assert.ok(w);
  assert.strictEqual(w.sessionsBefore, 2);
  assert.strictEqual(w.sessionsAfter, 1);
  assert.strictEqual(w.minutesBefore, 105);
  assert.strictEqual(w.minutesAfter, 60);
  const w2 = /** @type {any} */ (diff.weeks.find((x) => x.weekStart === '2026-11-27'));
  assert.strictEqual(w2.sessionsBefore, w2.sessionsAfter);
  assert.ok(!OutlookCore.capacityDiff(before, /** @type {any} */ (before), CTX).changed);
});

test('rangeSet: same patch expanded over a date range, each day validated, max range enforced', () => {
  const r = OutlookCore.rangeSet('2026-11-24', '2026-11-28', { Training: 'yes', Gym_ID: 'GYM_gym100', Time_Budget_Min: 45 }, CTX);
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.days.length, 5); // Tue..Sat
  assert.ok(r.days.every((d) => d.Gym_ID === 'GYM_gym100'));
  assert.ok(!OutlookCore.rangeSet('2026-11-01', '2026-12-31', { Training: 'yes' }, CTX).ok); // > maxDays and read-only days
  assert.ok(!OutlookCore.rangeSet('2026-11-28', '2026-11-24', { Training: 'yes' }, CTX).ok); // inverted
});

test('applyToRows: builds OutlookDays rows (Rev+1 on existing date, Rev 1 on new), keeps history rows untouched', () => {
  const header = ['Date', 'Training', 'Gym_ID', 'Time_Budget_Min', 'Session_Type_Override', 'Note', 'Source', 'Updated_At', 'Rev'];
  const existing = [
    ['2026-11-20', 'yes', 'GYM_sheraton', '60', '', '', 'user', '2026-11-20T08:00:00.000Z', '1'],
    ['2026-11-23', 'auto', '', '', '', '', 'user', '2026-11-23T08:00:00.000Z', '2']
  ];
  const days = [
    { Date: '2026-11-23', Training: 'yes', Gym_ID: 'GYM_gym100', Time_Budget_Min: 45, Session_Type_Override: '', Note: '', Source: 'user' },
    { Date: '2026-11-24', Training: 'no', Gym_ID: '', Time_Budget_Min: '', Session_Type_Override: '', Note: 'Ruhetag', Source: 'user' }
  ];
  const r = OutlookCore.applyToRows(header, existing, days, '2026-11-23T12:00:00.000Z');
  assert.ok(r.ok, JSON.stringify(r));
  assert.strictEqual(r.writes.length, 2);
  const upd = r.writes.find((w) => w.rowIndex === 1);
  assert.ok(upd, 'existing date rewritten in place');
  assert.strictEqual(upd.row[0], '2026-11-23');
  assert.strictEqual(upd.row[1], 'yes');
  assert.strictEqual(upd.row[8], '3'); // Rev 2 -> 3
  assert.strictEqual(upd.row[7], '2026-11-23T12:00:00.000Z');
  const app = r.writes.find((w) => w.rowIndex === null);
  assert.ok(app, 'new date appended');
  assert.strictEqual(app.row[8], '1');
  // history row (2026-11-20) not in writes
  assert.ok(!r.writes.find((w) => w.row[0] === '2026-11-20'));
});

test('resolveDefaults: auto day inherits weekday defaults (gym/minutes/session type) from the caller-supplied table', () => {
  const defaults = { gym: 'GYM_sheraton', minutes: 60, typeByDow: { 1: 'Push', 2: 'Pull', 3: 'LegsA', 4: 'Upper', 5: 'FullBody', 6: 'FullBody', 0: 'Other' } };
  const d = OutlookCore.resolveDefaults({ Date: '2026-11-24', Training: 'auto' }, defaults); // Tuesday
  assert.deepStrictEqual([d.gymId, d.minutes, d.sessionType], ['GYM_sheraton', 60, 'Pull']);
  const no = OutlookCore.resolveDefaults({ Date: '2026-11-24', Training: 'no' }, defaults);
  assert.strictEqual(no.sessionType, '');
  const over = OutlookCore.resolveDefaults({ Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_gym100', Time_Budget_Min: 30, Session_Type_Override: 'LegsA' }, defaults);
  assert.deepStrictEqual([over.gymId, over.minutes, over.sessionType], ['GYM_gym100', 30, 'LegsA']);
});

test('applyToDays: Training=no drops the day; gym/minutes/type override applied; auto leaves the split type', () => {
  const days = [
    { date: '2026-11-24', type: 'Pull' },
    { date: '2026-11-25', type: 'Push' },
    { date: '2026-11-26', type: 'LegsA' }
  ];
  const rows = [
    { Date: '2026-11-24', Training: 'yes', Gym_ID: 'GYM_gym100', Time_Budget_Min: '45', Session_Type_Override: 'Upper' },
    { Date: '2026-11-25', Training: 'no' },
    { Date: '2026-11-26', Training: 'auto' }
  ];
  const r = OutlookCore.applyToDays(days, rows);
  assert.deepStrictEqual(r.dropped, ['2026-11-25']);
  assert.strictEqual(/** @type {any} */ (r).days.length, 2);
  assert.deepStrictEqual(r.days[0], { date: '2026-11-24', type: 'Upper', gymId: 'GYM_gym100', minutes: 45 });
  assert.deepStrictEqual(r.days[1], { date: '2026-11-26', type: 'LegsA' });
  assert.strictEqual(OutlookCore.applyToDays(days, []).days.length, 3);
});


test('validateDay: duration freely selectable 30..90 regardless of the weekday cap (cap only sets defaults); >90 and <30 rejected', () => {
  const lowCap = Object.assign({}, CTX, { params: { 'time.cap.weekday': 60, 'time.cap.weekend': 75 } });
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 90 }, lowCap).ok, '90 allowed even with weekday cap 60');
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 75 }, lowCap).ok);
  assert.ok(OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 30 }, lowCap).ok);
  const over = OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 91 }, lowCap);
  assert.ok(!over.ok && over.err.code === 'VALIDATION' && /90/.test(over.err.msg), JSON.stringify(over));
  assert.ok(!OutlookCore.validateDay({ Date: '2026-11-24', Training: 'yes', Time_Budget_Min: 29 }, lowCap).ok);
});

test('weekdayPatterns (D218): Wednesday planned 4x, trained 1x -> flagged; reliable Monday and a 2x-planned Friday are not; today and older-than-6-weeks ignored', () => {
  const row = (/** @type {any} */ d, /** @type {string} */ tr = '') => ({ Date: d, Training: tr || 'yes' });
  const out = [row('2026-11-04'), row('2026-11-11'), row('2026-11-18'), row('2026-10-28'), row('2026-10-07'), // Wed (10-07 is outside 6 weeks)
    row('2026-11-02'), row('2026-11-09'), row('2026-11-16'), // Mon
    row('2026-11-06'), row('2026-11-13'), // Fri, only 2 planned
    row('2026-11-25', 'auto'), row('2026-11-23')]; // auto never counts; today (Mon) not completed
  const sess = ['2026-11-11', '2026-11-02', '2026-11-09', '2026-11-16', '2026-11-06', '2026-11-13', '2026-11-23'];
  const p = OutlookCore.weekdayPatterns(out, sess, '2026-11-23');
  assert.deepStrictEqual(p, [{ dow: 3, planned: 4, missed: 3 }]);
  assert.deepStrictEqual(OutlookCore.weekdayPatterns(out, sess.concat(['2026-11-04', '2026-11-18', '2026-10-28']), '2026-11-23'), []);
  assert.deepStrictEqual(OutlookCore.weekdayPatterns([], [], '2026-11-23'), []);
  assert.deepStrictEqual(OutlookCore.weekdayPatterns([row(5), row('1.2')], [null], '2026-11-23'), []);
});

if (failed) { console.log('outlook_core_test: ' + failed + ' FAILED'); process.exit(1); }
console.log('outlook_core_test: all ok');
