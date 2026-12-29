// @ts-check
'use strict';
/* Regression: every literal ChangeLog `Entity: '...'` written by server/client code must be in the ChangeLog.Entity enum of schema/tabs.json
 * (bug class: string literal drifts from the schema enum -> schema_enum_violation rows in DataQuality, e.g. 'modelrouting' vs 'model_routing'). */
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const tabs = JSON.parse(fs.readFileSync(path.join(ROOT, 'schema', 'tabs.json'), 'utf8'));
const list = Array.isArray(tabs) ? tabs : (tabs.tabs || Object.values(tabs));
const changeLog = list.find((/** @type {any} */ t) => t && t.tab === 'ChangeLog');
assert.ok(changeLog, 'ChangeLog tab found in tabs.json');
const entity = changeLog.columns.find((/** @type {any} */ c) => c.name === 'Entity');
/** @type {string[]} */
const allowed = entity.enum;

/** @param {string} dir @returns {string[]} */
function files(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === 'node_modules' || e.name === 'dist' || e.name === 'tests' ? [] : files(p);
    return /\.(gs|js)$/.test(e.name) ? [p] : [];
  });
}

let failed = 0;
const bad = [];
let count = 0;
for (const dir of ['.']) {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) continue;
  for (const file of files(full)) {
    const text = fs.readFileSync(file, 'utf8');
    for (const m of text.matchAll(/\bEntity:\s*(['"`])([^'"`]*)\1/g)) {
      count++;
      if (!allowed.includes(m[2])) bad.push(path.relative(ROOT, file) + ': ' + m[2]);
    }
  }
}
try {
  assert.ok(count > 10, 'scan found Entity literals (guard against a vacuous pass), found ' + count);
  assert.deepStrictEqual(bad, [], 'Entity literals not in ChangeLog.Entity enum');
  console.log('ok   ChangeLog Entity literals are all in the schema enum');
} catch (e) { failed++; console.log('FAIL ChangeLog Entity literals\n     ' + (e instanceof Error ? e.message : e)); }
if (failed) process.exit(1);
