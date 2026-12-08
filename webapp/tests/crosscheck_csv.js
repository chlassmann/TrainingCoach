// @ts-check
'use strict';
/**
 * Offline stand-in for the Sheet side of MIG-23: reads migration/out/{Sets,ExerciseAlias,ExerciseMuscle,RuleParams}.csv,
 * runs the same adapter + volumeAllWeeks as the Apps Script entry and prints the same JSON. Usage: node tests/crosscheck_csv.js [outDir]
 */
const fs = require('fs');
const path = require('path');
// RFC-4180 CSV parser (the removed kit importer owned the only copy; this is the remaining copy for the offline crosscheck fixtures)
/** @param {string} text @returns {string[][]} */
function parseCsv(text) {
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text.charAt(i);
    if (q) {
      if (c === '"') { if (text.charAt(i + 1) === '"') { f += '"'; i++; } else q = false; } else f += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(f); f = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text.charAt(i + 1) === '\n') i++;
      row.push(f); f = ''; rows.push(row); row = [];
    } else f += c;
  }
  if (f !== '' || row.length) { row.push(f); rows.push(row); }
  return rows;
}
const { volumeAllWeeks } = require('../rules/volumeAdapter.js');

/** @param {string=} dir */
function sheetJsonFromCsv(dir) {
  const d = dir || path.join(__dirname, '..', '..', 'migration', 'out');
  const t = (/** @type {string} */ n) => parseCsv(fs.readFileSync(path.join(d, n + '.csv'), 'utf8'));
  const r = volumeAllWeeks({ Sets: t('Sets'), ExerciseAlias: t('ExerciseAlias'), ExerciseMuscle: t('ExerciseMuscle'), RuleParams: t('RuleParams') });
  return { kind: 'volume_crosscheck', weeks: r.weeks, unmapped: r.unmapped, week_start_mismatch: r.weekStartMismatch, sets_rows: r.sheetRows };
}

if (require.main === module) console.log(JSON.stringify(sheetJsonFromCsv(process.argv[2])));
module.exports = { sheetJsonFromCsv, parseCsv };
