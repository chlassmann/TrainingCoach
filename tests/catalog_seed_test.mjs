import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  EQUIPMENT_CATALOG_MARKER,
  applyEquipmentCatalogSeed,
  catalogReviewSeedValues,
  equipmentCatalogMigrationPlan,
  equipmentCatalogSeedValues,
} from '../catalog_seed.mjs';
import { buildDefaultSeedTabs } from '../firestore_store.mjs';
import { assembleDist } from '../webapp/build.mjs';
import { createGasRuntimeFromSnapshot } from '../gas_runtime.mjs';

/** @type {any[]} */ const schemaTabs = JSON.parse(fs.readFileSync(new URL('../webapp/schema/tabs.json', import.meta.url), 'utf8')).tabs;
const configHeader = ['Key', 'Value'];
const catalogHeader = ['Equipment_ID', 'Active'];

test('the equipment seed contains 279 unique devices aligned to the schema header', () => {
  const values = equipmentCatalogSeedValues(schemaTabs);
  const header = values[0];
  const idIndex = header.indexOf('Equipment_ID');
  const ids = values.slice(1).map((row) => row[idIndex]);
  assert.equal(values.length, 280);
  assert.equal(new Set(ids).size, 279);
  assert.ok(ids.every(Boolean));
  assert.deepEqual(header, schemaTabs.find((/** @type {any} */ tab) => tab.tab === 'EquipmentCatalog').columns.map((/** @type {any} */ column) => column.name));
});

test('the migration seeds only an empty unmarked catalog and never reseeds an intentionally cleared one', () => {
  assert.deepEqual(equipmentCatalogMigrationPlan([configHeader], [catalogHeader]), { seed: true, mark: true });
  assert.deepEqual(equipmentCatalogMigrationPlan([configHeader], [catalogHeader, ['EQ_1', 'TRUE']]), { seed: false, mark: true });
  assert.deepEqual(equipmentCatalogMigrationPlan([configHeader, [EQUIPMENT_CATALOG_MARKER, '1']], [catalogHeader]), { seed: false, mark: false });
  assert.deepEqual(equipmentCatalogMigrationPlan([configHeader, [EQUIPMENT_CATALOG_MARKER, '1']], [catalogHeader, ['EQ_1', 'TRUE']]), { seed: false, mark: false });
});

test('the catalog review seed includes exercises and muscles but only referentially valid aliases', () => {
  const nowIso = '2027-01-01T00:00:00.000Z';
  const exercises = catalogReviewSeedValues(schemaTabs, 'Exercises', nowIso);
  const muscles = catalogReviewSeedValues(schemaTabs, 'ExerciseMuscle', nowIso);
  const aliases = catalogReviewSeedValues(schemaTabs, 'ExerciseAlias', nowIso);
  assert.equal(exercises.length, 115);
  assert.equal(muscles.length, 203);
  assert.equal(aliases.length, 12);
  const exerciseHeader = exercises[0];
  const ids = new Set(exercises.slice(1).map((row) => row[exerciseHeader.indexOf('Exercise_ID')]));
  const aliasHeader = aliases[0];
  assert.ok(aliases.slice(1).every((row) => ids.has(row[aliasHeader.indexOf('Exercise_ID')])));
  const exerciseSpec = schemaTabs.find((/** @type {any} */ tab) => tab.tab === 'Exercises');
  for (const column of exerciseSpec.columns.filter((/** @type {any} */ column) => column.req)) {
    const index = exerciseHeader.indexOf(column.name);
    assert.ok(exercises.slice(1).every((row) => row[index] !== '' && row[index] !== null && row[index] !== undefined), column.name);
  }
});

test('the default Firestore seed contains the catalog and its migration marker', () => {
  const tabs = buildDefaultSeedTabs(schemaTabs);
  const catalog = /** @type {any} */ (tabs.find((tab) => tab.title === 'EquipmentCatalog'));
  const config = /** @type {any} */ (tabs.find((tab) => tab.title === 'Config'));
  assert.equal(catalog.values.length, 280);
  assert.equal(/** @type {any} */ (tabs.find((tab) => tab.title === 'Exercises')).values.length, 115);
  assert.equal(/** @type {any} */ (tabs.find((tab) => tab.title === 'ExerciseMuscle')).values.length, 203);
  assert.equal(/** @type {any} */ (tabs.find((tab) => tab.title === 'ExerciseAlias')).values.length, 12);
  const keyIndex = config.values[0].indexOf('Key');
  assert.ok(config.values.slice(1).some((/** @type {any[]} */ row) => row[keyIndex] === EQUIPMENT_CATALOG_MARKER));
});

test('the default seed is reproducible from its recorded start time', () => {
  const nowIso = '2027-01-01T00:00:00.000Z';
  assert.deepEqual(buildDefaultSeedTabs(schemaTabs, nowIso), buildDefaultSeedTabs(schemaTabs, nowIso));
});

test('the runtime migration is idempotent and respects an intentional clear after marking', () => {
  const dist = assembleDist();
  const tabs = buildDefaultSeedTabs(schemaTabs).map((tab, index) => {
    const values = tab.values.map((row) => row.slice());
    if (tab.title === 'EquipmentCatalog') values.length = 0;
    if (tab.title === 'Config') {
      const markerIndex = values[0].indexOf('Key');
      values.splice(1, values.length - 1, ...values.slice(1).filter((row) => row[markerIndex] !== EQUIPMENT_CATALOG_MARKER));
    }
    return {
      ...tab,
      values,
      sheetId: index + 1,
      tableId: tab.title,
      rowCount: Math.max(1000, values.length + 50),
      colCount: Math.max(26, (values[0] || []).length + 5),
    };
  });
  const runtime = createGasRuntimeFromSnapshot(dist.files, {
    meta: { spreadsheetId: 'firestore:u1', title: 'Test', timeZone: 'Europe/Berlin', tabs: [] },
    tabs,
    system: {},
    persistedState: new Map(),
    syncCursor: 'C1',
  }, 'owner@example.com');
  const catalog = runtime.spreadsheet.getSheetByName('EquipmentCatalog');
  const config = runtime.spreadsheet.getSheetByName('Config');
  assert.deepEqual(catalog._getRawMatrix(), []);
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: true, mark: true });
  assert.equal(catalog._getRawMatrix().length, 280);
  assert.deepEqual(catalog._getRawMatrix()[0], equipmentCatalogSeedValues(schemaTabs)[0]);
  assert.equal(runtime.context.api_catalogSearch('', '').data.devices.length, 279);
  assert.ok(runtime.drainMutations().some((mutation) => mutation.tab === 'EquipmentCatalog'));
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: false, mark: true });
  assert.equal(catalog._getRawMatrix().length, 280);
  const header = config._getRawMatrix()[0];
  config.appendRow(header.map((/** @type {string} */ name) => name === 'Key' ? EQUIPMENT_CATALOG_MARKER : name === 'Value' ? '1' : ''));
  runtime.drainMutations();
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: false, mark: false });
  catalog.getRange(2, 1, 279, catalog.getLastColumn()).clearContent();
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: false, mark: false });
});

test('the migration repairs only the exact headerless default seed left by the old writer', () => {
  const dist = assembleDist();
  const defaultEquipment = equipmentCatalogSeedValues(schemaTabs);
  const tabs = buildDefaultSeedTabs(schemaTabs, '2027-01-01T00:00:00.000Z').map((tab, index) => ({
    ...tab,
    values: tab.title === 'EquipmentCatalog' ? defaultEquipment.slice(1).map((row) => row.slice()) : tab.values,
    sheetId: index + 1,
    tableId: tab.title,
    rowCount: 1000,
    colCount: Math.max(26, (tab.values[0] || []).length + 5),
  }));
  const runtime = createGasRuntimeFromSnapshot(dist.files, {
    meta: { spreadsheetId: 'firestore:u1', title: 'Test', timeZone: 'Europe/Berlin', tabs: [] },
    tabs,
    system: {},
    persistedState: new Map(),
    syncCursor: 'C1',
  }, 'owner@example.com');
  const catalog = runtime.spreadsheet.getSheetByName('EquipmentCatalog');
  assert.equal(runtime.context.api_catalogSearch('', '').data.devices.length, 0);
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: true, mark: false });
  assert.deepEqual(catalog._getRawMatrix(), defaultEquipment);
  assert.equal(runtime.context.api_catalogSearch('', '').data.devices.length, 279);
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: false, mark: false });

  const blankHeader = defaultEquipment[0].map(() => '');
  catalog._replaceData([blankHeader, ...defaultEquipment.slice(1).map((row) => row.slice())]);
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: true, mark: false });
  assert.deepEqual(catalog._getRawMatrix(), defaultEquipment);

  const custom = defaultEquipment.slice(1).map((row) => row.slice());
  custom[0][1] = 'custom';
  catalog._replaceData(custom);
  assert.deepEqual(applyEquipmentCatalogSeed(runtime, schemaTabs), { seed: false, mark: false });
  assert.deepEqual(catalog._getRawMatrix(), custom);
});
