'use strict';
const assert = require('assert');
const HealthSyncCore = require('../server/health_sync_core.js');
const { weekOf } = require('../rules/volumeWeek.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) {
  try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const NOW = '2026-12-21T10:00:00.000Z';
const VALUES = { weight: 69.65, kcal: 2400, protein: 140 };

test('canonical JSON and valuesHash ignore object key order but detect changed values', () => {
  const a = { weight: 69.65, kcal: 2400, protein: 140 };
  const b = { protein: 140, kcal: 2400, weight: 69.65 };
  assert.strictEqual(HealthSyncCore.canonicalJson(a), HealthSyncCore.canonicalJson(b));
  assert.strictEqual(HealthSyncCore.valuesHash(a), HealthSyncCore.valuesHash(b));
  assert.match(HealthSyncCore.valuesHash(a), /^[0-9a-f]{8}$/);
  assert.notStrictEqual(HealthSyncCore.valuesHash(a), HealthSyncCore.valuesHash({ ...a, kcal: 2401 }));
  assert.strictEqual(HealthSyncCore.canonicalJson({ z: [{ b: 1, a: 2 }], a: true }), '{"a":true,"z":[{"a":2,"b":1}]}');
});

test('planAppends parks complete day values and dedups open, resolved and ignored hashes', () => {
  const held = [{ day: '2026-12-10', values: VALUES, hint: 'Bitte prüfen: kcal ungewöhnlich.' }];
  const first = HealthSyncCore.planAppends(held, [], NOW);
  assert.strictEqual(first.rows.length, 1);
  assert.strictEqual(first.skipped, 0);
  const row = first.rows[0];
  assert.deepStrictEqual(Object.keys(row), ['DQ_ID', 'Ts', 'Tab', 'Row_Key', 'Field', 'Type', 'Raw_Value', 'Handling', 'Status']);
  assert.strictEqual(row.DQ_ID, HealthSyncCore.flagId('2026-12-10', VALUES));
  assert.strictEqual(row.Tab, 'BodyMetrics');
  assert.strictEqual(row.Row_Key, '2026-12-10');
  assert.strictEqual(row.Field, 'day');
  assert.strictEqual(row.Type, 'import_flag');
  assert.strictEqual(row.Raw_Value, HealthSyncCore.canonicalJson(VALUES));
  assert.strictEqual(row.Handling, 'Bitte prüfen: kcal ungewöhnlich.');
  assert.strictEqual(row.Status, 'open');
  for (const status of ['open', 'resolved', 'ignored']) {
    const existing = [{ ...row, Status: status }];
    assert.deepStrictEqual(HealthSyncCore.planAppends(held, existing, NOW), { rows: [], skipped: 1 });
  }
  const changed = HealthSyncCore.planAppends([{ ...held[0], values: { ...VALUES, kcal: 2401 } }], [row], NOW);
  assert.strictEqual(changed.rows.length, 1, 'changed values are new');
  assert.notStrictEqual(changed.rows[0].DQ_ID, row.DQ_ID);
  assert.deepStrictEqual(HealthSyncCore.planAppends(held.concat(held), [], NOW).rows.length, 1, 'duplicates inside one run collapse');
});

test('planAppends does not re-flag a decided anomaly when only volatile extras change, but does when a core metric changes', () => {
  const hint = 'Bitte prüfen: Protein über 300 g am 26.12. ist ungewöhnlich.';
  const v1 = { kcal: 6616, protein: 448, steps: 21050, muscleMass: 61.4 };
  const v2 = { kcal: 6616, protein: 448, steps: 21124 };
  const first = HealthSyncCore.planAppends([{ day: '2026-12-26', values: v1, hint }], [], NOW).rows[0];
  for (const status of ['open', 'resolved', 'ignored']) {
    const out = HealthSyncCore.planAppends([{ day: '2026-12-26', values: v2, hint }], [{ ...first, Status: status }], NOW);
    assert.deepStrictEqual(out, { rows: [], skipped: 1 }, status);
  }
  for (const changed of [{ ...v2, protein: 900 }, { ...v2, weight: 120 }, { ...v2, kcal: 6700 }]) {
    const out = HealthSyncCore.planAppends([{ day: '2026-12-26', values: changed, hint }], [{ ...first, Status: 'ignored' }], NOW);
    assert.strictEqual(out.rows.length, 1, 'same generic hint, changed core metric is a new flag: ' + JSON.stringify(changed));
  }
  const noHint = HealthSyncCore.planAppends([{ day: '2026-12-26', values: { kcal: 1 } }, { day: '2026-12-26', values: { kcal: 2 } }], [], NOW);
  assert.strictEqual(noHint.rows.length, 2, 'hint-less anomalies with different values stay distinct');
});

test('filterDays skips only an identical hash with open/resolved/ignored status', () => {
  const row = HealthSyncCore.planAppends([{ day: '2026-12-10', values: VALUES, hint: 'hint' }], [], NOW).rows[0];
  const days = { '2026-12-10': VALUES, '2026-12-11': { weight: 70 } };
  for (const status of ['open', 'resolved', 'ignored']) {
    const out = HealthSyncCore.filterDays(days, [{ ...row, Status: status }]);
    assert.deepStrictEqual(out.days, { '2026-12-11': { weight: 70 } });
    assert.strictEqual(out.skipped.length, 1);
    assert.strictEqual(out.skipped[0].status, status);
  }
  const changed = HealthSyncCore.filterDays({ '2026-12-10': { ...VALUES, kcal: 2401 } }, [row]);
  assert.deepStrictEqual(Object.keys(changed.days), ['2026-12-10']);
  assert.strictEqual(changed.skipped.length, 0);
});

test('openFlags and openDayCount expose all actionable rows but count distinct days', () => {
  const first = HealthSyncCore.planAppends([{ day: '2026-12-10', values: VALUES, hint: 'one' }], [], NOW).rows[0];
  const second = HealthSyncCore.planAppends([{ day: '2026-12-10', values: { ...VALUES, kcal: 2401 }, hint: 'two' }], [], '2026-12-21T11:00:00.000Z').rows[0];
  const other = HealthSyncCore.planAppends([{ day: '2026-12-11', values: { weight: 70 }, hint: 'three' }], [], NOW).rows[0];
  const rows = [first, second, { ...other, Status: 'ignored' }];
  assert.strictEqual(HealthSyncCore.openDayCount(rows), 1);
  assert.deepStrictEqual(HealthSyncCore.openFlags(rows).map((flag) => flag.id), [second.DQ_ID, first.DQ_ID]);
  assert.strictEqual(HealthSyncCore.openFlags(rows)[0].values.kcal, 2401);
});

test('validateBodyDecision accepts only the original values for accept and allows edited values for correct', () => {
  const row = HealthSyncCore.planAppends([{ day: '2026-12-10', values: VALUES, hint: 'hint' }], [], NOW).rows[0];
  /** @param {string} mode @param {any} values */
  const payload = (mode, values) => ({ healthFlagId: row.DQ_ID, healthFlagMode: mode, weekStart: weekOf('2026-12-10'), days: { '2026-12-10': values } });
  const accepted = HealthSyncCore.validateBodyDecision([row], payload('accept', { protein: 140, kcal: 2400, weight: 69.65 }), weekOf);
  assert.strictEqual(accepted.ok, true, JSON.stringify(accepted.ok ? null : accepted.err));
  assert.strictEqual(HealthSyncCore.validateBodyDecision([row], payload('accept', { ...VALUES, kcal: 2401 }), weekOf).ok, false);
  const corrected = HealthSyncCore.validateBodyDecision([row], payload('correct', { ...VALUES, kcal: 2401 }), weekOf);
  assert.strictEqual(corrected.ok, true, JSON.stringify(corrected.ok ? null : corrected.err));
  assert.strictEqual(HealthSyncCore.validateBodyDecision([row], payload('correct', { kcal: null }), weekOf).ok, false);
  assert.strictEqual(HealthSyncCore.validateBodyDecision([row], { ...payload('accept', VALUES), days: { '2026-12-11': VALUES } }, weekOf).ok, false);
  assert.strictEqual(HealthSyncCore.validateBodyDecision([row], { ...payload('accept', VALUES), weekStart: '2026-12-11' }, weekOf).ok, false);
  assert.strictEqual(HealthSyncCore.validateBodyDecision([{ ...row, Status: 'ignored' }], payload('accept', VALUES), weekOf).ok, false);
  const missing = HealthSyncCore.validateBodyDecision([], payload('accept', VALUES), weekOf);
  assert.strictEqual(missing.ok, false);
  assert.strictEqual(missing.ok ? '' : missing.err.code, 'NOT_FOUND');
});

test('normalizeDays validates, deduplicates, sorts and rejects future days', () => {
  assert.deepStrictEqual(HealthSyncCore.normalizeDays(['2026-12-11', '2026-12-10', '2026-12-11', 'bad'], '2026-12-21'), { ok: true, days: ['2026-12-10', '2026-12-11'] });
  assert.strictEqual(HealthSyncCore.normalizeDays([], '2026-12-21').ok, false);
  assert.strictEqual(HealthSyncCore.normalizeDays(['2026-12-22'], '2026-12-21').ok, false);
  assert.strictEqual(HealthSyncCore.normalizeDays(['2026-02-30'], '2026-12-21').ok, false, 'impossible calendar days are rejected instead of normalized into March');
  assert.strictEqual(HealthSyncCore.normalizeDays(['2024-02-29'], '2026-12-21').ok, true, 'a real leap day remains valid');
  assert.strictEqual(HealthSyncCore.normalizeDays(Array.from({ length: 63 }, (_, i) => new Date(Date.UTC(2026, 0, i + 1)).toISOString().slice(0, 10)), '').ok, false);
});

test('health_sync executeJob stores a compact result and requeues a deferred run', () => {
  const job = { Job_ID: 'JOB_hs1', Params_Json: JSON.stringify({ days: ['2026-12-10'] }) };
  const env = { todayIso: () => '2026-12-21', healthSyncRun: () => ({ processed: 1, held: 2, skippedDecided: 3, files: 4, ops: 5, results: [{ status: 'acked' }, { status: 'error' }] }) };
  const done = HealthSyncCore.executeJob(job, env);
  assert.strictEqual(done.ok, true);
  assert.deepStrictEqual(JSON.parse(done.resultRef), { days: 1, held: 2, skippedDecided: 3, files: 4, ops: 5, errors: 1, deferred: 0 });
  const deferred = HealthSyncCore.executeJob(job, { ...env, healthSyncRun: () => ({ deferred: true }) });
  assert.strictEqual(deferred.ok, false);
  assert.strictEqual(deferred.permanent, false);
  assert.strictEqual(deferred.deferred, true);
  assert.ok(deferred.retryMs > 0);
  assert.match(deferred.error, /LOCK_BUSY/);
  const bad = HealthSyncCore.executeJob({ ...job, Params_Json: JSON.stringify({ days: ['2026-12-22'] }) }, env);
  assert.strictEqual(bad.permanent, true);
  assert.strictEqual(HealthSyncCore.executeJob(job, {}).permanent, true);
});

test('health_sync executeJob falls back for invalid retry delays and caps long delays', () => {
  const job = { Job_ID: 'JOB_hs_retry', Params_Json: '{"days":["2026-12-10"]}' };
  /** @param {any} retryMs */
  const executeWithRetryMs = (retryMs) => HealthSyncCore.executeJob(job, {
    todayIso: () => '2026-12-21',
    healthSyncRun: () => ({ deferred: true, retryMs })
  });
  for (const retryMs of [0, -1, NaN, Infinity]) {
    assert.strictEqual(executeWithRetryMs(retryMs).retryMs, 60000, String(retryMs));
  }
  assert.strictEqual(executeWithRetryMs(3600000).retryMs, 900000);
});

test('jobResult counts rejected days as errors, keeps held days separate and reports deferred separately', () => {
  const result = HealthSyncCore.jobResult({ processed: 4, results: [
    { status: 'rejected', err: 'hard' }, { status: 'rejected', held: true }, { status: 'deferred' }, { status: 'acked' }
  ] });
  assert.deepStrictEqual(result, { days: 4, held: 1, skippedDecided: 0, files: 0, ops: 0, errors: 1, deferred: 1 });
});

test('jobStatus exposes only the compact job state and parsed result', () => {
  assert.strictEqual(HealthSyncCore.jobStatus(null), null);
  const status = HealthSyncCore.jobStatus({ Job_ID: 'JOB_hs1', Status: 'done', Result_Ref: '{"days":3,"held":1}', Error: '', Finished_At: NOW });
  assert.deepStrictEqual(status, { jobId: 'JOB_hs1', status: 'done', result: { days: 3, held: 1 }, error: '', finishedAt: NOW });
});

if (failed) { console.error(failed + ' health_sync_core tests FAILED'); process.exit(1); }
console.log('all health_sync_core tests passed');
