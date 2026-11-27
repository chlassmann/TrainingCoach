// @ts-check
'use strict';
/**
 * Offline stand-in for the Sheet side of MIG-23: reads migration/out/{Sets,ExerciseAlias,ExerciseMuscle,RuleParams}.csv,
 * runs the same adapter + volumeAllWeeks as the Apps Script entry and prints the same JSON. Usage: node tests/crosscheck_csv.js [outDir]
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');
// loaded as text, not required: schema/*.js are Apps Script sources outside the typecheck scope (same parseCsv the kit imports with)
const kit = /** @type {{parseCsv: (text: string) => string[][]}} */ (vm.runInNewContext(
  fs.readFileSync(path.join(__dirname, '..', 'schema', 'importCsv.js'), 'utf8') + '\n({ parseCsv: parseCsv })', {}));
const { parseCsv } = kit;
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
