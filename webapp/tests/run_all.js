// @ts-check
'use strict';
/*
 * WP9 L1 (Release 2026.12.x): zentraler Test-Runner.
 *
 * Findet alle Testdateien — tests/*_test.js plus die historisch anders benannten
 * tests/run_goldens.js, tests/test_volume_adapter.js und schema/test_schema.js —,
 * fuehrt sie nacheinander in eigenen Node-Prozessen aus und meldet eine Summary
 * mit Exit-Code (0 = alles ok, 1 = mindestens eine Datei fehlgeschlagen).
 *
 * Helper (crosscheck_csv.js, fake_dom.js, dispatch.js, german_scan.js,
 * body_import_fixture.js, shot_fixtures.js) enden nicht auf _test.js und werden
 * nicht ausgefuehrt; crosscheck_csv.js laeuft weiterhin separat aus
 * migration/tests/test_crosscheck.py heraus.
 *
 * Optionale Filter als Argumente (Substring auf den Dateipfad), z. B.:
 *   node tests/run_all.js server_core_test menu_test
 *
 * Usage: node tests/run_all.js [filter ...]
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
/** Historisch anders benannte Testdateien, die nicht auf *_test.js enden. */
const EXTRA_TESTS = ['tests/run_goldens.js', 'tests/test_volume_adapter.js', 'schema/test_schema.js'];

/** @returns {string[]} repo-relative Pfade aller Testdateien, sortiert */
function discover() {
  const inTests = fs.readdirSync(__dirname)
    .filter((f) => f.endsWith('_test.js'))
    .map((f) => 'tests/' + f);
  return [...inTests, ...EXTRA_TESTS]
    .filter((f) => fs.existsSync(path.join(ROOT, f)))
    .sort();
}

/**
 * Führt die Dateien nacheinander aus und meldet die Summary.
 * @param {string[]} files repo-relative Pfade
 * @returns {number} Exit-Code
 */
function runAll(files) {
  const failed = [];
  const started = Date.now();
  for (const f of files) {
    const t0 = Date.now();
    const r = spawnSync(process.execPath, [path.join(ROOT, f)], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const secs = ((Date.now() - t0) / 1000).toFixed(1);
    if (r.status === 0) {
      console.log('ok   ' + f + ' (' + secs + 's)');
    } else {
      failed.push(f);
      console.log('FAIL ' + f + ' (rc=' + String(r.status) + ')');
      const out = ((r.stdout || '') + (r.stderr || '')).trim().split('\n');
      console.log(out.slice(-25).map((l) => '     ' + l).join('\n'));
    }
  }
  const total = ((Date.now() - started) / 1000).toFixed(1);
  console.log('');
  console.log('run_all: ' + files.length + ' Dateien in ' + total + 's — ' + (files.length - failed.length) + ' ok, ' + failed.length + ' fehlgeschlagen');
  if (failed.length) {
    console.log('fehlgeschlagen: ' + failed.join(', '));
    return 1;
  }
  return 0;
}

const filters = process.argv.slice(2);
const all = discover();
const files = filters.length ? all.filter((f) => filters.some((q) => f.includes(q))) : all;
if (!files.length) {
  console.error('run_all: keine Testdateien gefunden' + (filters.length ? ' (Filter: ' + filters.join(', ') + ')' : ''));
  process.exit(1);
}
process.exit(runAll(files));
