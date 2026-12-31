'use strict';
const assert = require('assert');
const TcHealthSync = require('../client/health_sync.js');
const HealthSyncCore = require('../server/health_sync_core.js');
const ScreensCore = require('../server/screens_core.js');
const ShotCore = require('../server/shot_core.js');

let failed = 0;
/** @param {string} name @param {() => void|Promise<void>} fn */
async function test(name, fn) {
  try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (e instanceof Error ? e.stack : e)); }
}

const NOW = '2026-12-21T10:00:00.000Z';
const VALUES = { weight: 69.65, bodyFat: 7.8, kcal: 2400, protein: 140, steps: 8000, sleep: 450, sleepQuality: 80 };
const row = HealthSyncCore.planAppends([{ day: '2026-12-10', values: VALUES, hint: 'Bitte prüfen: Werte auffällig.' }], [], NOW).rows[0];
const flag = HealthSyncCore.parseRow(row);

/** @param {any[]} [flags] */
function mk(flags = [flag]) {
  /** @type {any[]} */
  const enq = [];
  /** @type {string[]} */
  const pending = [];
  /** @type {any[]} */
  const rejected = [];
  /** @type {any[]} */
  const calls = [];
  const controller = TcHealthSync.createController({
    call: async (/** @type {string} */ fn) => { calls.push(fn); return { ok: true, data: { flags, count: 999 } }; },
    enqueue: (/** @type {string} */ type, /** @type {any} */ payload) => {
      const op = { opId: 'OP_test_' + (enq.length + 1), type, payload };
      enq.push(op); pending.push(op.opId); return op;
    },
    kick: () => Promise.resolve(),
    pendingIds: () => pending,
    rejected: () => rejected,
  });
  controller.setData({ flags, count: 999 });
  return { controller, enq, pending, rejected, calls };
}

(async () => {
  await test('field table is drift-pinned to ScreensCore day keys and ShotCore ranges', () => {
    assert.deepStrictEqual(TcHealthSync.FIELDS.map((/** @type {any} */ field) => field.key), ScreensCore.DAY_KEYS);
    const ranges = /** @type {Record<string,number[]>} */ (ShotCore.RANGE);
    const rangeKeys = /** @type {Record<string,string>} */ (ScreensCore.DAY_RANGE_KEY);
    for (const field of TcHealthSync.FIELDS) assert.deepStrictEqual(field.range, ranges[rangeKeys[String(field.key)]], String(field.key));
  });

  await test('badge counts distinct open days, not rows and not a server-provided count', () => {
    const other = HealthSyncCore.parseRow(HealthSyncCore.planAppends([{ day: '2026-12-10', values: { ...VALUES, kcal: 2401 }, hint: 'new' }], [], NOW).rows[0]);
    const third = HealthSyncCore.parseRow(HealthSyncCore.planAppends([{ day: '2026-12-11', values: { weight: 70 }, hint: 'other' }], [], NOW).rows[0]);
    assert.strictEqual(TcHealthSync.countOf([flag, other, third]), 2);
    const { controller } = mk([flag, other, third]);
    assert.strictEqual(controller.view().count, 2);
  });

  await test('accept enqueues the unchanged day as confirm:true body_week', () => {
    const { controller, enq } = mk();
    const op = controller.accept(flag.id);
    assert.ok(op);
    assert.strictEqual(enq.length, 1);
    assert.strictEqual(enq[0].type, 'body_week');
    assert.deepStrictEqual(enq[0].payload, { weekStart: '2026-12-04', days: { '2026-12-10': VALUES }, source: 'healthsync', healthFlagId: flag.id, healthFlagMode: 'accept', confirm: true });
    assert.strictEqual(controller.accept(flag.id), null, 'a second decision cannot overwrite the in-flight one');
    assert.strictEqual(enq.length, 1);
  });

  await test('correct prefills every held value and saves edits plus newly touched fields only', () => {
    const { controller, enq } = mk();
    assert.strictEqual(controller.correct(flag.id), true);
    let view = controller.view();
    assert.strictEqual(view.draft.weight, '69,65');
    assert.strictEqual(view.draft.bodyFat, '7,8');
    assert.strictEqual(view.draft.sleep, '450');
    assert.strictEqual(view.draft.sleepQuality, '80');
    assert.strictEqual(view.draft.chest, '');
    controller.setField('kcal', '2501');
    controller.setField('chest', '98,5');
    const op = controller.saveCorrect(false);
    assert.ok(op, controller.view().message);
    view = controller.view();
    assert.strictEqual(view.editingId, flag.id, 'the draft stays visible until ack');
    const days = enq[0].payload.days['2026-12-10'];
    assert.strictEqual(days.kcal, 2501);
    assert.strictEqual(days.chest, 98.5);
    assert.strictEqual(days.weight, 69.65);
    assert.strictEqual(enq[0].payload.healthFlagMode, 'correct');
    assert.strictEqual('confirm' in enq[0].payload, false);
    assert.strictEqual('waist' in days, false, 'untouched previously absent fields are not cleared');
  });

  await test('correct validates numbers and ranges before enqueueing', () => {
    const { controller, enq } = mk();
    controller.correct(flag.id);
    controller.setField('weight', 'abc');
    assert.strictEqual(controller.saveCorrect(false), null);
    assert.match(controller.view().message, /gültige Zahl/);
    controller.setField('weight', '250');
    assert.strictEqual(controller.saveCorrect(false), null);
    assert.match(controller.view().message, /zwischen 30 und 200/);
    assert.strictEqual(enq.length, 0);
  });

  await test('ack clears the draft and a reload removes the resolved flag', async () => {
    const { controller, enq, pending, calls } = mk();
    controller.correct(flag.id);
    controller.saveCorrect(false);
    assert.strictEqual(enq.length, 1);
    pending.length = 0;
    assert.strictEqual(controller.poll(), true);
    assert.strictEqual(controller.view().editingId, '');
    assert.match(controller.view().message, /gespeichert/);
    await controller.reload();
    assert.strictEqual(calls[0], 'api_healthFlags');
  });

  await test('a confirmable correction rejection offers a confirmed retry', () => {
    const { controller, enq, pending, rejected } = mk();
    controller.correct(flag.id);
    controller.setField('kcal', '1390');
    controller.saveCorrect(false);
    const firstId = enq[0].opId;
    pending.length = 0;
    rejected.push({ op: enq[0], err: { code: 'VALIDATION', msg: 'Bitte prüfen: kcal ungewöhnlich.', confirmable: true } });
    assert.strictEqual(controller.poll(), false);
    assert.strictEqual(controller.view().needConfirm, true);
    assert.strictEqual(controller.view().busyId, '');
    const retry = controller.saveCorrect(true);
    assert.ok(retry);
    assert.notStrictEqual(retry.opId, firstId);
    assert.strictEqual(enq[1].payload.confirm, true);
    assert.strictEqual(controller.view().needConfirm, false);
  });

  await test('discard uses its own queue op and ack reports the permanent decision', () => {
    const { controller, enq, pending } = mk();
    const op = controller.discard(flag.id);
    assert.ok(op);
    assert.strictEqual(enq[0].type, 'health_flag_discard');
    assert.deepStrictEqual(enq[0].payload, { flagId: flag.id });
    pending.length = 0;
    assert.strictEqual(controller.poll(), true);
    assert.match(controller.view().message, /endgültig verworfen/);
  });

  await test('reload uses the flag list rather than trusting a stale count', async () => {
    const { controller, calls } = mk([]);
    await controller.reload();
    assert.deepStrictEqual(calls, ['api_healthFlags']);
    assert.strictEqual(controller.view().count, 0);
    assert.strictEqual(controller.view().flags.length, 0);
  });

  await test('manual sync starts a health_sync job for the last three days and kicks the worker', async () => {
    /** @type {any[]} */
    const calls = [];
    let processing = 0;
    const controller = TcHealthSync.createController({
      call: async (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
        calls.push([fn, ...args]);
        if (fn === 'api_enqueueJob') return { ok: true, data: { jobId: 'JOB_hs1', status: 'queued' } };
        if (fn === 'api_processJobs') { processing++; return { ok: true, data: {} }; }
        return { ok: true, data: { flags: [], sync: null } };
      },
      today: () => '2026-12-21', opId: () => 'OP_hs_test_1', enqueue: () => ({ opId: 'OP_unused' }),
    });
    await controller.startSync();
    assert.deepStrictEqual(calls[0], ['api_enqueueJob', 'health_sync', { days: ['2026-12-19', '2026-12-20', '2026-12-21'] }, 'OP_hs_test_1']);
    assert.strictEqual(calls[1][0], 'api_processJobs');
    assert.strictEqual(processing, 1);
    assert.strictEqual(controller.view().syncText, 'Sync läuft …');
    await controller.startSync();
    assert.strictEqual(calls.filter((call) => call[0] === 'api_enqueueJob').length, 1, 'an active job is not duplicated');
    controller.setData({ flags: [], sync: { jobId: 'JOB_hs1', status: 'done', result: { days: 3, held: 2, errors: 0 } } });
    assert.strictEqual(controller.view().syncText, 'fertig: 3 Tage, 2 zu prüfen');
    controller.setData({ flags: [], sync: { jobId: 'JOB_hs2', status: 'done', result: { days: 2, held: 0, errors: 1 } } });
    assert.strictEqual(controller.view().syncText, 'fertig: 2 Tage, 0 zu prüfen, 1 Fehler');
  });

  await test('with a Drive bridge (Node/Firestore host) the button imports via driveSync, not via a job that has no Drive', async () => {
    /** @type {any[]} */
    const calls = [];
    /** @type {any[]} */
    const driveCalls = [];
    const controller = TcHealthSync.createController({
      call: async (/** @type {string} */ fn, /** @type {any[]} */ ...args) => {
        calls.push([fn, ...args]);
        return { ok: true, data: { flags: [], sync: { jobId: 'JOB_old', status: 'failed', finishedAt: '2026-12-01T08:00:00.000Z' } } };
      },
      driveSync: async (/** @type {string[]} */ days) => {
        driveCalls.push(days);
        return { ok: true, result: { days: 3, held: 1, errors: 0 }, finishedAt: '2026-12-21T09:00:00.000Z' };
      },
      today: () => '2026-12-21', opId: () => 'OP_hs_test_2', enqueue: () => ({ opId: 'OP_unused' }),
    });
    await controller.startSync();
    assert.deepStrictEqual(driveCalls, [['2026-12-19', '2026-12-20', '2026-12-21']]);
    assert.strictEqual(calls.filter((c) => c[0] === 'api_enqueueJob' || c[0] === 'api_processJobs').length, 0, 'no job without Drive');
    assert.ok(calls.some((c) => c[0] === 'api_healthFlags'), 'flags are reloaded after the import');
    assert.strictEqual(controller.view().syncText, 'fertig: 3 Tage, 1 zu prüfen', 'an older server job must not hide the fresh result');
    controller.setData({ flags: [], sync: { jobId: 'JOB_old', status: 'failed', finishedAt: '2026-12-01T08:00:00.000Z' } });
    assert.strictEqual(controller.view().syncText, 'fertig: 3 Tage, 1 zu prüfen', 'a later poll with the old job keeps the result');
    controller.setData({ flags: [], sync: { jobId: 'JOB_new', status: 'done', result: { days: 1, held: 0, errors: 0 }, finishedAt: '2026-12-22T07:00:00.000Z' } });
    assert.strictEqual(controller.view().syncText, 'fertig: 1 Tage, 0 zu prüfen', 'a newer server job wins');
  });

  await test('driveSync failure is shown and does not fall back to the job path', async () => {
    /** @type {any[]} */
    const calls = [];
    const controller = TcHealthSync.createController({
      call: async (/** @type {string} */ fn) => { calls.push(fn); return { ok: true, data: { flags: [], sync: null } }; },
      driveSync: async () => ({ ok: false, error: 'Google-Drive-Zugriff wurde nicht erteilt.' }),
      today: () => '2026-12-21', opId: () => 'OP_hs_test_3', enqueue: () => ({ opId: 'OP_unused' }),
    });
    await controller.startSync();
    assert.strictEqual(controller.view().message, 'Google-Drive-Zugriff wurde nicht erteilt.');
    assert.strictEqual(controller.view().syncBusy, false);
    assert.ok(!calls.includes('api_enqueueJob'));
  });

  await test('shouldRefresh polls only when there is a reason: never idle, 30 s with open flags, every tick while active', () => {

    const idle = { flags: [], trackedCount: 0, sync: null };
    for (let t = 1; t <= 12; t++) assert.strictEqual(TcHealthSync.shouldRefresh(idle, t), false, 'tick ' + t);
    assert.strictEqual(TcHealthSync.shouldRefresh(null, 1), false);

    const withFlag = { flags: [flag], trackedCount: 0, sync: null };
    assert.strictEqual(TcHealthSync.shouldRefresh(withFlag, 5), false);
    assert.strictEqual(TcHealthSync.shouldRefresh(withFlag, 6), true);
    assert.strictEqual(TcHealthSync.shouldRefresh(withFlag, 12), true);

    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 0, sync: { status: 'queued' } }, 1), true);
    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 0, sync: { status: 'running' } }, 1), true);
    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 1, sync: null }, 1), true);
    // a finished sync without result: every 15 s, not every 5 s tick forever (each call keeps the server's Firestore cache busy)
    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 0, sync: { status: 'done', result: null } }, 1), false);
    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 0, sync: { status: 'done', result: null } }, 3), true);
    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 0, sync: { status: 'done', result: { days: 3 } } }, 7), false);
    assert.strictEqual(TcHealthSync.shouldRefresh({ flags: [], trackedCount: 0, sync: { status: 'failed' } }, 7), false);
  });

  await test('lastDays and syncText cover month boundaries and failed jobs', () => {
    assert.deepStrictEqual(TcHealthSync.lastDays('2027-01-02', 3), ['2026-12-31', '2027-01-01', '2027-01-02']);
    assert.strictEqual(TcHealthSync.syncText(null), '');
    assert.strictEqual(TcHealthSync.syncText({ status: 'failed' }), 'Sync fehlgeschlagen. Bitte später erneut versuchen.');
    assert.strictEqual(TcHealthSync.syncText({ status: 'done', result: { days: 3, held: 1, errors: 2, deferred: 1 } }), 'fertig: 3 Tage, 1 zu prüfen, 2 Fehler, 1 zurückgestellt');
  });

  if (failed) { console.error(failed + ' health_sync_client tests FAILED'); process.exit(1); }
  console.log('all health_sync_client tests passed');
})();
