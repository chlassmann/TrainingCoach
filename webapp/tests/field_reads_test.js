// @ts-check
'use strict';
/**
 * Pitfall "Regel liest Felder, die es nicht gibt" (45, D112): rules/server/client code reads sheet fields as `row.Field_Name`. Every such token
 * (Capitalised_With_Underscore, at least one lower-case letter, so MAX_OPS-style constants are skipped) must be a column in schema/tabs.json
 * or sit in the allowlist below with the reason. An unlisted token fails: add the column (tabs.json + seed + kit + Live-Sheet step) or fix the read.
 * Usage: node tests/field_reads_test.js
 */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const tabs = require('../schema/tabs.json');

const columns = new Set();
for (const t of tabs.tabs) for (const c of t.columns) columns.add(c.name);

/** Tokens that are not columns of their tab. Each needs a reason. Stale entries (no longer read anywhere) also fail. */
const ALLOWED = {
  Gate_State: 'Cycle is key/value (Key, Value): the row map is keyed by the Cycle key names',
  Training_Days: 'Cycle key (see Gate_State)',
  RIR_Tag: 'legacy alias read as `r.RIR_Tag || r.Target_RIR` in agents_core (fallback only)',
  Days_Json: 'legacy BodyMetrics column, read ONLY by the one-time migration ScreensCore.planBodyMigration/legacyRowToDayRows (screens_core) before migrateLiveApply drops the column',
  Weights_Json: 'legacy BodyMetrics column, read ONLY by the one-time migration ScreensCore.planBodyMigration/legacyRowToDayRows (screens_core) before migrateLiveApply drops the column',
  Metric_ID: 'legacy BodyMetrics id column, read ONLY by the one-time migration ScreensCore.planBodyMigration/legacyRowToDayRows (screens_core)',
  Measure_Date: 'legacy BodyMetrics column, read ONLY by the one-time migration legacyRowToDayRows (screens_core)',
  Source_File_ID: 'removed with the reduced BodyMetrics tab: still read by RetentionCore.confirmationsFromBodyRows / ShotCore.cleanSourceFileId for sheets that have it (Api_retention skips when the column is absent)',
};

const FIELD_RE = /\.([A-Z][A-Za-z0-9]*_[A-Za-z0-9_]+)\b|\[\s*'([A-Z][A-Za-z0-9]*_[A-Za-z0-9_]+)'\s*\]/g;
/** @param {string} src @returns {Set<string>} field-like tokens that contain a lower-case letter */
function fieldTokens(src) {
  const out = new Set();
  for (const m of src.matchAll(FIELD_RE)) { const n = m[1] || m[2]; if (/[a-z]/.test(n)) out.add(n); }
  return out;
}

const ROOT = path.join(__dirname, '..');
const files = [];
for (const [dir, ext] of /** @type {Array<[string,string[]]>} */ ([['rules', ['.js']], ['server', ['.js', '.gs']], ['client', ['.js']]])) {
  for (const f of fs.readdirSync(path.join(ROOT, dir))) if (ext.some((e) => f.endsWith(e))) files.push(path.join(dir, f));
}
/** @type {Map<string, string[]>} */ const unknown = new Map();
const used = new Set();
for (const f of files) {
  for (const n of fieldTokens(fs.readFileSync(path.join(ROOT, f), 'utf8'))) {
    if (columns.has(n)) continue;
    if (n in ALLOWED) { used.add(n); continue; }
    unknown.set(n, (unknown.get(n) || []).concat(f));
  }
}
assert.deepStrictEqual([...unknown.entries()], [], 'fields read but not in tabs.json (D112 class): ' + JSON.stringify([...unknown.entries()]));
assert.deepStrictEqual(Object.keys(ALLOWED).filter((k) => !used.has(k)), [], 'stale ALLOWED entries: remove them');

// the detector itself
assert.deepStrictEqual([...fieldTokens('if (row.Pull_Pattern && x[\'Overhead_Triceps\']) {} MAX_OPS.X_Y api.Foo')], ['Pull_Pattern', 'Overhead_Triceps']);
console.log('field_reads_test: ok (' + files.length + ' files, ' + columns.size + ' columns)');
