// @ts-check
'use strict';
/**
 * Pitfall "Server-Tag (UTC) != Handy-Tag (lokal)" (42). Two parts, both narrow:
 *  1. Scan: no "today"/"this month" derived from UTC (new Date()/Date.now() ... .toISOString().slice(0, 10|7)) in client/server/rules.
 *     The only sanctioned day helpers are Utilities.formatDate(..., timeZone, 'yyyy-MM-dd') (server) and local getters (client isoToday).
 *     Allowlist entries carry a reason; a stale entry fails too.
 *  2. Behaviour: the client's isoToday() returns the LOCAL calendar day at 23:30Z (= 00:30 next day in Berlin) when run in that timezone.
 * Usage: node tests/today_guard_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const DIRS = ['client', 'server', 'rules'];
const NOW_UTC_DAY_RE = /(?:new Date\(\s*(?:Date\.now\(\)[^)]*)?\)|Date\.now\(\))[^;\n]*\.toISOString\(\)\.slice\(0,\s*(?:7|10)\)/;

/** file -> reason (a UTC month key that is only compared with itself is not a "today"). */
/** file -> {n: exact number of UTC-now lines allowed, why}. Pinned by count so a SECOND UTC-now line in the same file fails. */
/** @type {Record<string,{n:number, why:string}>} */
const ALLOWED = {
  'server/Api_llm.gs': { n: 3, why: 'LlmUsage budget month key (UTC), only compared with the month LlmCore writes; never shown as a calendar day' },
  'server/Api_research.gs': { n: 1, why: 'same LlmUsage budget month key as Api_llm.gs (monthSpend); Review_Month at line ~108 uses the sheet timezone via ApiJobs_todayIso_ (different key). Month-boundary skew <= 2 h, listed in reports/pitfall-guards.md' },
};

/** @param {string} src @returns {number[]} 1-based line numbers deriving a UTC day/month from now */
function utcNowLines(src) {
  return src.split('\n').map((l, i) => (NOW_UTC_DAY_RE.test(l) ? i + 1 : 0)).filter(Boolean);
}

// planted detection (unit level): bad forms are caught, sanctioned forms are not
assert.deepStrictEqual(utcNowLines("var d = new Date().toISOString().slice(0, 10);"), [1]);
assert.deepStrictEqual(utcNowLines("var m = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 7);"), [1]);
assert.deepStrictEqual(utcNowLines("var d = Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd');"), []);
assert.deepStrictEqual(utcNowLines("return new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);"), []);

/** @type {string[]} */ const problems = [];
const used = new Set();
for (const d of DIRS) {
  for (const f of fs.readdirSync(path.join(ROOT, d))) {
    if (!/\.(js|gs|html)$/.test(f)) continue;
    const rel = d + '/' + f;
    const lines = utcNowLines(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    if (!lines.length) continue;
    if (ALLOWED[rel]) { used.add(rel); if (lines.length !== ALLOWED[rel].n) problems.push(rel + ': ' + lines.length + ' UTC-now line(s), allowlist pins ' + ALLOWED[rel].n); } else problems.push(rel + ': UTC day/month derived from now at line(s) ' + lines.join(',') + ' (use Utilities.formatDate with the sheet timezone, or local getters)');
  }
}
for (const k of Object.keys(ALLOWED)) if (!used.has(k)) problems.push('stale allowlist entry (no UTC-now line any more): ' + k);
assert.deepStrictEqual(problems, []);

// behaviour: client isoToday at 23:30Z in Berlin (UTC+1 in November) is the NEXT calendar day. The fake keeps the real instant and shifts only
// the LOCAL getters, so a UTC implementation (toISOString) returns the wrong day and fails the assertion (proven below with a planted version).
const html = fs.readFileSync(path.join(ROOT, 'client', 'Index.html'), 'utf8');
const m = /** @type {RegExpMatchArray} */ (html.match(/function isoToday\(\) \{[^\n]*\}/));
assert.ok(m, 'isoToday not found in Index.html');
const RealDate = Date;
/** @param {string} fnSrc function isoToday source @param {string} isoUtc @param {number} offsetMin minutes local = UTC + offset */
function isoTodayAt(fnSrc, isoUtc, offsetMin) {
  const base = RealDate.parse(isoUtc);
  const local = () => new RealDate(base + offsetMin * 60000);
  class FakeDate extends RealDate {
    constructor() { super(base); }
    getFullYear() { return local().getUTCFullYear(); } getMonth() { return local().getUTCMonth(); } getDate() { return local().getUTCDate(); }
  }
  return vm.runInNewContext(fnSrc + '; isoToday()', { Date: FakeDate });
}
assert.strictEqual(isoTodayAt(m[0], '2026-11-13T23:30:00Z', 60), '2026-11-14', 'Berlin 00:30 on Sat 14.11.');
assert.strictEqual(isoTodayAt(m[0], '2026-11-13T23:30:00Z', 0), '2026-11-13', 'UTC reference');
const utcVersion = 'function isoToday() { return new Date().toISOString().slice(0, 10); }';
assert.strictEqual(isoTodayAt(utcVersion, '2026-11-13T23:30:00Z', 60), '2026-11-13', 'planted UTC implementation returns the wrong (UTC) day -> the Berlin assertion above would fail for it');
console.log('today_guard_test: ok');
