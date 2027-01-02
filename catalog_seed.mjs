import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
export const EQUIPMENT_CATALOG_MARKER = 'equipment_catalog_seed_v1';

/** @type {any|null} */
let catalogData = null;

/** @returns {any} */
function readCatalogData() {
  if (catalogData) return catalogData;
  const source = fs.readFileSync(path.join(ROOT, 'webapp', 'catalog_data.gs'), 'utf8').trim();
  const match = /^var\s+CATALOG_REVIEW_DATA\s*=\s*(\{[\s\S]*\});\s*$/.exec(source);
  if (!match) throw new Error('CATALOG_REVIEW_DATA ist nicht als JSON lesbar.');
  catalogData = JSON.parse(match[1]);
  return catalogData;
}

/**
 * @param {Array<{tab:string,columns?:Array<{name:string}>}>} schemaTabs
 * @param {string[]|null} [header]
 * @returns {any[][]}
 */
export function equipmentCatalogSeedValues(schemaTabs, header = null) {
  const spec = schemaTabs.find((tab) => tab.tab === 'EquipmentCatalog');
  const targetHeader = (header?.length ? header : spec?.columns?.map((column) => column.name) || []).map((name) => String(name || '').trim());
  const rows = readCatalogData().equipment;
  if (!spec || !Array.isArray(rows) || !Array.isArray(rows[0])) throw new Error('EquipmentCatalog-Seed fehlt.');
  const sourceHeader = rows[0].map((name) => String(name || '').trim());
  for (const required of ['Equipment_ID', 'Model', 'Active']) {
    if (!targetHeader.includes(required) || !sourceHeader.includes(required)) throw new Error(`EquipmentCatalog-Spalte fehlt: ${required}`);
  }
  const sourceIndexes = targetHeader.map((name) => sourceHeader.indexOf(name));
  const values = [targetHeader];
  const ids = new Set();
  for (const sourceRow of rows.slice(1)) {
    const row = sourceIndexes.map((index) => (index >= 0 ? sourceRow[index] ?? '' : ''));
    const id = String(row[targetHeader.indexOf('Equipment_ID')] || '').trim();
    if (!id || ids.has(id)) throw new Error(`EquipmentCatalog-Seed mit fehlender oder doppelter ID: ${id}`);
    ids.add(id);
    values.push(row);
  }
  return values;
}

/**
 * @param {Array<{tab:string,columns?:Array<{name:string,req?:boolean}>}>} schemaTabs
 * @param {string} tabName
 * @param {string} nowIso
 * @param {string[]|null} [header]
 * @returns {any[][]}
 */
export function catalogReviewSeedValues(schemaTabs, tabName, nowIso, header = null) {
  if (tabName === 'EquipmentCatalog') return equipmentCatalogSeedValues(schemaTabs, header);
  const spec = schemaTabs.find((tab) => tab.tab === tabName);
  if (!spec) throw new Error(`Unbekannter Catalog-Seed: ${tabName}`);
  const targetHeader = (header?.length ? header : spec?.columns?.map((column) => column.name) || []).map((name) => String(name || '').trim());
  const data = readCatalogData();
  const exerciseIds = new Set((data.exercises || []).map((/** @type {any[]} */ row) => String(row[0] || '')));
  /** @type {Array<Record<string,any>>} */
  let objects = [];
  if (tabName === 'Exercises') {
    objects = data.exercises.map((/** @type {any[]} */ row) => ({
      Exercise_ID: row[0], Name_Canonical: row[1], Name_DE: row[2], Equipment_Type: row[3],
      Gym_Bound: row[3] === 'machine' || row[3] === 'cable' ? 'TRUE' : 'FALSE',
      Assisted_OK: 'FALSE', Is_Anchor: 'FALSE', Has_E1rm: 'FALSE', Superset_Eligible: 'TRUE',
      Mapping_Status: row[5] || 'mapped', Created_At: nowIso.slice(0, 10), Created_By: 'seed',
      Movement_Pattern: row[4], Rev: 1,
    }));
  } else if (tabName === 'ExerciseMuscle') {
    objects = data.muscles.map((/** @type {any[]} */ row) => {
      if (!exerciseIds.has(String(row[0] || ''))) throw new Error(`ExerciseMuscle-Seed ohne Exercise: ${row[0]}`);
      return { Exercise_ID: row[0], Muscle: row[1], Role: row[2], Confirmed_At: nowIso, Rev: 1 };
    });
  } else if (tabName === 'ExerciseAlias') {
    objects = data.aliases.filter((/** @type {any[]} */ row) => row[1] && exerciseIds.has(String(row[1]))).map((/** @type {any[]} */ row) => ({
      Alias_Norm: row[0], Exercise_ID: row[1], Source: row[2] || 'catalog_review', Created_At: nowIso, Rev: 1,
    }));
  } else {
    throw new Error(`Unbekannter Catalog-Seed: ${tabName}`);
  }
  const seen = new Set();
  const values = [targetHeader];
  for (const object of objects) {
    const key = tabName === 'Exercises'
      ? String(object.Exercise_ID || '')
      : tabName === 'ExerciseMuscle'
        ? [object.Exercise_ID, object.Muscle, object.Role].join('|')
        : String(object.Alias_Norm || '').toLowerCase();
    if (!key || seen.has(key)) throw new Error(`${tabName}-Seed mit fehlendem oder doppeltem Schlüssel: ${key}`);
    seen.add(key);
    values.push(targetHeader.map((name) => object[name] ?? ''));
  }
  for (const column of spec?.columns || []) {
    if (!column.req) continue;
    const index = targetHeader.indexOf(column.name);
    if (index < 0 || values.slice(1).some((row) => row[index] === '' || row[index] === null || row[index] === undefined)) {
      throw new Error(`${tabName}-Seed ohne Pflichtfeld: ${column.name}`);
    }
  }
  return values;
}

/**
 * @param {any[][]} configValues
 * @param {any[][]} catalogValues
 * @returns {{seed:boolean,mark:boolean}}
 */
export function equipmentCatalogMigrationPlan(configValues, catalogValues) {
  const configHeader = (configValues[0] || []).map((value) => String(value || '').trim());
  const keyIndex = configHeader.indexOf('Key');
  const valueIndex = configHeader.indexOf('Value');
  let marked = false;
  if (keyIndex >= 0 && valueIndex >= 0) {
    for (const row of configValues.slice(1)) {
      if (String(row[keyIndex] || '').trim() === EQUIPMENT_CATALOG_MARKER) marked = String(row[valueIndex] ?? '').trim() === '1';
    }
  }
  const hasDevices = catalogValues.slice(1).some((row) => row.some((value) => value !== '' && value !== null && value !== undefined));
  return { seed: !marked && !hasDevices, mark: !marked };
}

/**
 * @param {any[][]} values
 * @param {number} width
 * @returns {string[][]}
 */
function normalizedSeedRows(values, width) {
  const rows = values.map((row) => Array.from({ length: width }, (_, index) => String(row?.[index] ?? '')));
  while (rows.length && rows[rows.length - 1].every((value) => value === '')) rows.pop();
  return rows;
}

/**
 * @param {any[][]} catalogValues
 * @param {any[][]} seedValues
 * @returns {boolean}
 */
function isHeaderlessDefaultSeed(catalogValues, seedValues) {
  if (!Array.isArray(catalogValues) || !Array.isArray(seedValues) || seedValues.length < 2) return false;
  const width = catalogValues.concat(seedValues).reduce((max, row) => Math.max(max, Array.isArray(row) ? row.length : 0), 0);
  if (!width) return false;
  const expected = normalizedSeedRows(seedValues.slice(1), width);
  const actual = normalizedSeedRows(catalogValues, width);
  if (actual.length && actual[0].every((value) => value === '')) actual.shift();
  return JSON.stringify(actual) === JSON.stringify(expected);
}

/**
 * @param {any} runtime
 * @param {Array<{tab:string,columns?:Array<{name:string}>}>} schemaTabs
 * @returns {{seed:boolean,mark:boolean}}
 */
export function applyEquipmentCatalogSeed(runtime, schemaTabs) {
  const catalog = runtime.spreadsheet.getSheetByName('EquipmentCatalog');
  const config = runtime.spreadsheet.getSheetByName('Config');
  if (!catalog || !config) return { seed: false, mark: false };
  const catalogValues = catalog._getRawMatrix();
  const configValues = config._getRawMatrix();
  const plan = equipmentCatalogMigrationPlan(configValues, catalogValues);
  const defaultValues = equipmentCatalogSeedValues(schemaTabs);
  if (isHeaderlessDefaultSeed(catalogValues, defaultValues)) {
    catalog.getRange(1, 1, defaultValues.length, defaultValues[0].length).setValues(defaultValues);
    return { seed: true, mark: plan.mark };
  }
  if (plan.seed) {
    const values = equipmentCatalogSeedValues(schemaTabs, catalogValues[0] || []);
    if (values.length > 1) catalog.getRange(1, 1, values.length, values[0].length).setValues(values);
  }
  return plan;
}
