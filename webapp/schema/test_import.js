// Tests for importCsv.js against the real migration/out CSVs (header = spec, idempotency, error handling).
const fs = require('fs'), path = require('path'), assert = require('assert');
const { parseCsv, planImport, IMPORT_ORDER } = require('./importCsv.js');
const schema = JSON.parse(fs.readFileSync(path.join(__dirname, 'tabs.json'), 'utf8'));
const out = path.join(__dirname, '..', '..', 'migration', 'out');

assert.deepStrictEqual(parseCsv('a,b\r\n"x,1","he said ""hi"""\r\n"l1\nl2",\r\n'), [['a', 'b'], ['x,1', 'he said "hi"'], ['l1\nl2', '']]);
assert.deepStrictEqual(parseCsv('\uFEFFa\n1'), [['a'], ['1']]);

let total = 0;
for (const tab of IMPORT_ORDER) {
  const spec = schema.tabs.find((t) => t.tab === tab);
  const text = fs.readFileSync(path.join(out, tab + '.csv'), 'utf8');
  const p = planImport(spec, text, {});
  assert.deepStrictEqual(p.errors, [], tab);
  assert.strictEqual(p.rows.length, parseCsv(text).length - 1, tab + ' row count');
  const existing = {}; p.keys.forEach((k) => { existing[k] = true; });
  const again = planImport(spec, text, existing); // second run: nothing new
  assert.strictEqual(again.rows.length, 0, tab + ' idempotent');
  assert.strictEqual(again.skipped, p.rows.length, tab + ' skipped');
  total += p.rows.length;
}
const g = schema.tabs.find((t) => t.tab === 'Gyms');
assert.ok(planImport(g, 'Gym_ID,Wrong\nx,y', {}).errors[0].includes('header differs'), 'header mismatch');
const dup = fs.readFileSync(path.join(out, 'Gyms.csv'), 'utf8').split('\n');
assert.ok(planImport(g, dup.concat(dup[1]).join('\n'), {}).errors.some((e) => e.includes('duplicate key')), 'duplicate key');
const ex = schema.tabs.find((t) => t.tab === 'Exercises'), pr = schema.tabs.find((t) => t.tab === 'Principles');
const pcsv = fs.readFileSync(path.join(out, 'Principles.csv'), 'utf8');
const pp = planImport(pr, pcsv, {});
assert.ok(pp.rows.every((r) => typeof r[1] === 'number'), 'Version coerced to number');
assert.strictEqual(planImport(pr, pcsv, { [pp.keys[0]]: true }).skipped, 1, 'numeric key normalization');
const sp = schema.tabs.find((t) => t.tab === 'Sets'), scsv = fs.readFileSync(path.join(out, 'Sets.csv'), 'utf8');
const sp1 = planImport(sp, scsv, {});
assert.ok(sp1.keys.some((k) => k.startsWith('op' + String.fromCharCode(1))), 'Sets tracks Op_ID');
const onlyOp = {}; onlyOp[sp1.keys.find((k) => k.startsWith('op' + String.fromCharCode(1)))] = true;
assert.strictEqual(planImport(sp, scsv, onlyOp).skipped, 1, 'existing Op_ID skips a row with new Set_ID');
assert.ok(planImport(ex, 'Exercise_ID,x\n,y', {}).errors.length, 'empty key rejected');
console.log('import tests OK, rows planned:', total);

// MIG-35 plan tabs: same header/enum/key rules, second load adds nothing (never overwrites existing keys).
const { PLAN_IMPORT_ORDER } = require('./importCsv.js');
for (const tab of PLAN_IMPORT_ORDER) {
  const spec = schema.tabs.find((t) => t.tab === tab);
  const text = fs.readFileSync(path.join(out, tab + '.csv'), 'utf8');
  const p = planImport(spec, text, {});
  assert.deepStrictEqual(p.errors, [], tab + ' errors');
  assert.ok(p.rows.length > 0, tab + ' has rows');
  const existing = {}; p.keys.forEach((k) => { existing[k] = true; });
  const again = planImport(spec, text, existing);
  assert.strictEqual(again.rows.length, 0, tab + ' second load adds nothing');
}
console.log('plan import tabs OK');

// Review 1: two CSVs with the same name in the Drive folder must fail loudly, never load an arbitrary one.
const { pickCsvFile_ } = require('./importCsv.js');
assert.deepStrictEqual(pickCsvFile_('Gyms', []), { error: 'Gyms.csv missing in folder' }, 'missing file');
const f1 = { id: 'a' }, f2 = { id: 'b' };
assert.ok(pickCsvFile_('Gyms', [f1, f2]).error.includes('2 files named Gyms.csv'), 'duplicate CSV names');
assert.strictEqual(pickCsvFile_('Gyms', [f1]).file, f1, 'single file picked');

// Review 2: an existing key whose CSV content differs from the Sheet row is listed as changed (planImport never writes it).
const pcol = pr.columns.map((c) => c.name), tIx = pcol.indexOf('Title');
assert.ok(!pr.key.includes('Title'), 'test column is not part of the key');
const sameRow = pp.rows[0].slice();
assert.deepStrictEqual(planImport(pr, pcsv, { [pp.keys[0]]: sameRow }).changed, [], 'identical sheet row is not changed');
const altered = pp.rows[0].slice(); altered[tIx] = altered[tIx] + ' (geaendert)';
const ch = planImport(pr, pcsv, { [pp.keys[0]]: altered });
assert.strictEqual(ch.skipped, 1, 'changed row still skipped, not written');
assert.strictEqual(ch.rows.length, pp.rows.length - 1, 'changed row not planned for write');
assert.deepStrictEqual(ch.changed, [{ key: pp.keys[0].split(String.fromCharCode(1)).join('|'), cols: ['Title'] }], 'changed key and column listed');
// Sheet returns dates as Date objects; the same calendar day as the CSV ISO date must not count as a change.
const dIx = pr.columns.findIndex((c) => c.type === 'date');
const csvDate = parseCsv(pcsv)[1][dIx];
const [dy, dm, dd] = csvDate.split('-').map(Number);
const dRow = pp.rows[0].slice(); dRow[dIx] = new Date(dy, dm - 1, dd);
assert.deepStrictEqual(planImport(pr, pcsv, { [pp.keys[0]]: dRow }).changed, [], 'Date object equal to CSV date is not changed');

// Audit metadata (ts columns, Rev) is written by the app after import: editing it in the Sheet is not a content change.
const ph = schema.tabs.find((t) => t.tab === 'PlanHorizon'), phcsv = fs.readFileSync(path.join(out, 'PlanHorizon.csv'), 'utf8');
const php = planImport(ph, phcsv, {}), phCols = ph.columns.map((c) => c.name);
const phRow = php.rows[0].slice();
phRow[phCols.indexOf('Created_At')] = 'stamped by app'; phRow[phCols.indexOf('Rev')] = 99;
assert.deepStrictEqual(planImport(ph, phcsv, { [php.keys[0]]: phRow }).changed, [], 'ts and Rev are not content changes');

// Wiring of adminImportCsv_ (Apps Script globals stubbed, run in a vm): duplicate CSV names write nothing; a changed Sheet row is listed and not overwritten.
const vm = require('vm');
const importSrc = fs.readFileSync(path.join(__dirname, 'importCsv.js'), 'utf8');
function runAdmin(src, order, files, sheetRows, dryRun) {
  const writes = [];
  const ctx = {
    SCHEMA_JSON: fs.readFileSync(path.join(__dirname, 'tabs.json'), 'utf8'),
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => 'ss' }) },
    SpreadsheetApp: { flush: () => {}, openById: () => ({ getSheetByName: (tab) => ({
      getLastRow: () => (sheetRows[tab] ? sheetRows[tab].length + 1 : 1),
      getRange: () => ({ getValues: () => sheetRows[tab] || [], setValues: (v) => writes.push({ tab, rows: v.length }) }) }) }) },
    DriveApp: { getFolderById: () => ({ getFilesByName: (name) => { const l = files[name] || []; let i = 0; return { hasNext: () => i < l.length, next: () => l[i++] }; } }) },
    LockService: { getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    Logger: { log: () => {} }, ensureGrid_: () => {},
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const report = vm.runInContext(`adminImportCsv_('F', ${JSON.stringify({ dryRun, order })})`, ctx);
  return { report, writes };
}
const csvFile = (text) => ({ getBlob: () => ({ getDataAsString: () => text }) });
const gymsText = fs.readFileSync(path.join(out, 'Gyms.csv'), 'utf8');
const dupRun = runAdmin(importSrc, ['Gyms'], { 'Gyms.csv': [csvFile(gymsText), csvFile(gymsText)] }, {}, false);
assert.ok(dupRun.report.errors.some((e) => e.includes('2 files named Gyms.csv')), 'duplicate CSV name reported');
assert.strictEqual(dupRun.writes.length, 0, 'duplicate CSV name writes nothing');

const pCsvText = fs.readFileSync(path.join(out, 'Principles.csv'), 'utf8');
const pCsvRows = parseCsv(pCsvText), pTitleIx = pCsvRows[0].indexOf('Title');
const pSheetRow = pCsvRows[1].slice(); pSheetRow[pTitleIx] = pSheetRow[pTitleIx] + ' (edited in Sheet)';
const pFiles = { 'Principles.csv': [csvFile(pCsvText)] }, pSheet = { Principles: [pSheetRow] };
const dry = runAdmin(importSrc, ['Principles'], pFiles, pSheet, true);
assert.deepStrictEqual(JSON.parse(JSON.stringify(dry.report.tabs.Principles.changed_existing)), [pCsvRows[1][0] + '|' + pCsvRows[1][pCsvRows[0].indexOf('Version')] + ' [Title]'], 'dry run lists the changed key');
assert.strictEqual(dry.writes.length, 0, 'dry run writes nothing');
const real = runAdmin(importSrc, ['Principles'], pFiles, pSheet, false);
assert.deepStrictEqual(real.writes, [{ tab: 'Principles', rows: pCsvRows.length - 2 }], 'apply appends only the missing rows, never the changed row');
console.log('adminImportCsv_ wiring OK');

// Review F3: keys that name Object.prototype members must not look like existing rows.
const protoSpec = { tab: 'X', key: 'K', columns: [{ name: 'K', type: 'text' }, { name: 'T', type: 'text' }] };
assert.strictEqual(planImport(protoSpec, 'K,T\nconstructor,a\nvalueOf,b', {}).rows.length, 2, 'prototype-named keys are imported');

// Review F2: a multi-line cell is not a change when the Sheet holds the same text with LF newlines.
assert.deepStrictEqual(planImport(protoSpec, 'K,T\nk1,"a\r\nb"', { k1: ['k1', 'a\nb'] }).changed, [], 'CRLF in CSV vs LF in Sheet is not a change');

// Review F1: a duplicate in one tab blocks the write for every tab, and PLAN_IMPORT_ORDER runs through adminImportCsv_.
const exText = fs.readFileSync(path.join(out, 'Exercises.csv'), 'utf8');
const mixed = runAdmin(importSrc, ['Gyms', 'Exercises'], { 'Gyms.csv': [csvFile(gymsText)], 'Exercises.csv': [csvFile(exText), csvFile(exText)] }, {}, false);
assert.ok(mixed.report.errors.some((e) => e.includes('2 files named Exercises.csv')), 'second tab duplicate reported');
assert.strictEqual(mixed.writes.length, 0, 'valid first tab is not written when a later tab has a duplicate');
const planFiles = {};
for (const tab of PLAN_IMPORT_ORDER) planFiles[tab + '.csv'] = [csvFile(fs.readFileSync(path.join(out, tab + '.csv'), 'utf8'))];
const planDry = runAdmin(importSrc, PLAN_IMPORT_ORDER, planFiles, {}, true);
assert.deepStrictEqual(JSON.parse(JSON.stringify(planDry.report.errors)), [], 'plan order dry run has no errors');
assert.deepStrictEqual(Object.keys(JSON.parse(JSON.stringify(planDry.report.tabs))), PLAN_IMPORT_ORDER, 'plan order runs exactly the plan tabs');
console.log('review follow-ups OK');

// MIG-40: ModelRouting is not in IMPORT_ORDER or PLAN_IMPORT_ORDER; it has its own editor pair (importRoutingDryRun / importRoutingApply).
const { ROUTING_IMPORT_ORDER } = require('./importCsv.js');
assert.deepStrictEqual(ROUTING_IMPORT_ORDER, ['ModelRouting'], 'routing order is the ModelRouting tab only');
assert.ok(!IMPORT_ORDER.includes('ModelRouting') && !PLAN_IMPORT_ORDER.includes('ModelRouting'), 'ModelRouting is not in the general or plan order');
const routingSpec = schema.tabs.find((t) => t.tab === 'ModelRouting');
const routingText = fs.readFileSync(path.join(out, 'ModelRouting.csv'), 'utf8');
const routingPlan = planImport(routingSpec, routingText, {});
assert.deepStrictEqual(routingPlan.errors, [], 'ModelRouting.csv parses against the spec');
assert.ok(routingPlan.rows.length > 0, 'ModelRouting.csv has rows');
assert.strictEqual(planImport(routingSpec, routingText, Object.fromEntries(routingPlan.keys.map((k) => [k, true]))).rows.length, 0, 'second load adds nothing');
const routingDry = runAdmin(importSrc, ROUTING_IMPORT_ORDER, { 'ModelRouting.csv': [csvFile(routingText)] }, {}, true);
assert.deepStrictEqual(JSON.parse(JSON.stringify(routingDry.report.errors)), [], 'routing dry run has no errors');
assert.deepStrictEqual(Object.keys(JSON.parse(JSON.stringify(routingDry.report.tabs))), ['ModelRouting'], 'routing order runs only ModelRouting');
console.log('routing import OK');

// 14.11.2026: catalogue-only load (new exercises after the first import): own editor pair, same skip-existing rules, runs exactly Exercises/ExerciseMuscle/ExerciseAlias.
const { CATALOG_IMPORT_ORDER } = require('./importCsv.js');
assert.deepStrictEqual(CATALOG_IMPORT_ORDER, ['Exercises', 'ExerciseMuscle', 'ExerciseAlias'], 'catalogue order');
assert.ok(CATALOG_IMPORT_ORDER.every((t) => IMPORT_ORDER.includes(t)), 'catalogue tabs are known to the general import');
const catFiles = Object.fromEntries(CATALOG_IMPORT_ORDER.map((t) => [t + '.csv', [csvFile(fs.readFileSync(path.join(out, t + '.csv'), 'utf8'))]]));
const catDry = runAdmin(importSrc, CATALOG_IMPORT_ORDER, catFiles, {}, true);
assert.deepStrictEqual(JSON.parse(JSON.stringify(catDry.report.errors)), [], 'catalogue dry run has no errors');
assert.deepStrictEqual(Object.keys(JSON.parse(JSON.stringify(catDry.report.tabs))), CATALOG_IMPORT_ORDER, 'catalogue order runs only these tabs');
assert.ok(/function importCatalogDryRun\(\)/.test(importSrc) && /function importCatalogApply\(\)/.test(importSrc), 'editor entries exist');
console.log('catalogue import OK');

// P22: google.script.run can call every global function whose name does not end in "_". Admin functions that take arguments (folder id, options) must be private.
{
  const dirs = [__dirname, path.join(__dirname, 'kit'), path.join(__dirname, '..', 'server')];
  const pub = [];
  for (const d of dirs) for (const f of fs.readdirSync(d)) {
    if (!/\.(gs|js)$/.test(f)) continue;
    for (const m of fs.readFileSync(path.join(d, f), 'utf8').matchAll(/^\s*(?:function\s+|(?:var|let|const)\s+)(admin[A-Za-z0-9_]*)\s*(?:\(|=\s*function)/gm)) if (!m[1].endsWith('_')) pub.push(f + ':' + m[1]);
  }
  assert.deepStrictEqual(pub, [], 'admin functions must be private (name ends with _): ' + pub.join(', '));
  console.log('P22 admin functions private OK');
}
