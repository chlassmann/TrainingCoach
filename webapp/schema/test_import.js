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
