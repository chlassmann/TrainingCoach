// @ts-check
'use strict';
/**
 * E-9 shared devices (D137/D138/D142): lastLoad lookup key (Exercise_ID, Equipment_ID) over gyms whose
 * GymEquipment link for that Equipment_ID is Load_Share=shared AND the current gym is also shared;
 * otherwise (Exercise_ID, Gym_ID) as before. Dumbbells/barbells/bodyweight keep the always-shared rule
 * (pitfall "Filter blendet geteilte Ressourcen aus"). Historic rows without Equipment_ID fall back to
 * gym-only (no guessing). Usage: node tests/last_load_test.js
 */
const assert = require('assert');

const { lastLoad } = require('../rules/lastLoad.js');

let failed = 0;
/** @param {string} name @param {() => void} fn */
function test(name, fn) { try { fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n  ' + (e && /** @type {Error} */ (e).stack)); } }

/** @param {any} o */
const row = (o) => Object.assign({ Granularity: 'set', Status: 'done', Role: 'work', Set_No: 1, New_Device: false }, o);

const EX_MACHINE = 'EX_latzug'; // gym-bound machine
const EX_DB = 'EX_db_seitheben';   // free weight (dumbbell)
const exerciseMap = {
  [EX_MACHINE]: { Equipment_Type: 'machine', Gym_Bound: true },
  [EX_DB]: { Equipment_Type: 'dumbbell', Gym_Bound: false },
};

// links: EQ_gym80_3001 linked at GYM_gym100 and GYM_elz, both shared
const LINKS_BOTH_SHARED = [
  { Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_gym80_3001', Load_Share: 'shared' },
  { Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_3001', Load_Share: 'shared' },
];

test('same Equipment_ID + both shared -> the other gym\'s set is returned (crossGym)', () => {
  const rows = [
    row({ Set_ID: 'S1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 60 }),
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: LINKS_BOTH_SHARED });
  assert.strictEqual(out.found, true);
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S2'], 'newest shared row is the Elz one');
  assert.strictEqual(out.crossGym, true);
});

test('one link own -> the other gym\'s set is NOT returned (current gym shared, other own)', () => {
  const links = [
    { Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_gym80_3001', Load_Share: 'shared' },
    { Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_3001', Load_Share: 'own' },
  ];
  const rows = [
    row({ Set_ID: 'S1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 60 }),
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: links });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S1'], 'only the current gym\'s row qualifies');
  assert.strictEqual(out.crossGym, false);
});

test('current gym own (other shared) -> gym-only lookup, other gym\'s set NOT returned', () => {
  const links = [
    { Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_gym80_3001', Load_Share: 'own' },
    { Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_gym80_3001', Load_Share: 'shared' },
  ];
  const rows = [
    row({ Set_ID: 'S1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 60 }),
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: links });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S1']);
  assert.strictEqual(out.crossGym, false);
});

test('different model (other Equipment_ID) -> not returned', () => {
  const rows = [
    row({ Set_ID: 'S1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 60 }),
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_technogym_500', Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: LINKS_BOTH_SHARED });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S1'], 'a different model is a different device (D138)');
});

test('pitfall "Filter blendet geteilte Ressourcen aus": dumbbell stays shared across gyms regardless of Load_Share', () => {
  const links = [
    { Gym_ID: 'GYM_gym100', Equipment_ID: 'EQ_db_25', Load_Share: 'own' },
    { Gym_ID: 'GYM_elz', Equipment_ID: 'EQ_db_25', Load_Share: 'own' },
  ];
  const rows = [
    row({ Set_ID: 'D1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_DB, Equipment_ID: 'EQ_db_25', Weight_Kg: 10 }),
    row({ Set_ID: 'D2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_DB, Weight_Kg: 12 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_DB, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_db_25', deviceLinks: links });
  assert.strictEqual(out.found, true);
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['D2'], 'KH sind immer gleich - even with own links and no shared flag');
  assert.strictEqual(out.crossGym, true);
});

test('free weight without any device input keeps the old cross-gym behaviour', () => {
  const rows = [
    row({ Set_ID: 'D1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_DB, Weight_Kg: 10 }),
    row({ Set_ID: 'D2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_DB, Weight_Kg: 12 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_DB, gym: 'GYM_gym100', exerciseMap });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['D2']);
  assert.strictEqual(out.crossGym, true);
});

test('historic rows without Equipment_ID: current gym still counts (gym-only fallback), other gym\'s historic rows never guess onto the device', () => {
  const rows = [
    row({ Set_ID: 'H1', Date: '2026-11-18', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Weight_Kg: 55 }), // historic, no Equipment_ID
    row({ Set_ID: 'H2', Date: '2026-11-19', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Weight_Kg: 50 }),     // historic, other gym
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: LINKS_BOTH_SHARED });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S2'], 'newest qualifying row wins; H2 (no Equipment_ID, other gym) is not attributed to the shared device');

  const out2 = lastLoad({
    rows: rows.filter((r) => r.Set_ID !== 'S2'),
    exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: LINKS_BOTH_SHARED,
  });
  assert.deepStrictEqual(out2.rows.map((r) => r.Set_ID), ['H1'], 'no device row -> historic current-gym row via gym-only fallback');
});

test('no equipmentId -> unchanged behaviour (gym-bound machine only sees its own gym)', () => {
  const rows = [
    row({ Set_ID: 'S1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Weight_Kg: 60 }),
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, deviceLinks: LINKS_BOTH_SHARED });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S1']);
  assert.strictEqual(out.crossGym, false);
});

test('equipmentId given but no link row for the current gym -> gym-only (no inferred sharing)', () => {
  const rows = [
    row({ Set_ID: 'S1', Date: '2026-11-20', Gym: 'GYM_gym100', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 60 }),
    row({ Set_ID: 'S2', Date: '2026-11-23', Gym: 'GYM_elz', Exercise_ID: EX_MACHINE, Equipment_ID: 'EQ_gym80_3001', Weight_Kg: 52.5 }),
  ];
  const out = lastLoad({ rows, exerciseKey: EX_MACHINE, gym: 'GYM_gym100', exerciseMap, equipmentId: 'EQ_gym80_3001', deviceLinks: [] });
  assert.deepStrictEqual(out.rows.map((r) => r.Set_ID), ['S1']);
});

if (failed) { console.error(failed + ' test(s) failed'); process.exit(1); }
console.log('last_load_test: ok');
