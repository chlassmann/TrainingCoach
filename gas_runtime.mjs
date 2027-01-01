import crypto from 'node:crypto';
import vm from 'node:vm';
import { createUrlFetchApp } from './http_bridge.mjs';

function colToLetters(col) {
  let n = col;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function lettersToCol(letters) {
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col;
}

function parseA1(a1) {
  const clean = String(a1 || '').replace(/^.*!/, '').replace(/\$/g, '').trim();
  const [start, end] = clean.split(':');
  const parseCell = (cell) => {
    const m = /^([A-Z]+)(\d+)$/i.exec(cell);
    if (!m) throw new Error(`Invalid A1 notation: ${a1}`);
    return { col: lettersToCol(m[1].toUpperCase()), row: Number(m[2]) };
  };
  const s = parseCell(start);
  const e = end ? parseCell(end) : s;
  return {
    r: s.row,
    c: s.col,
    nr: Math.max(1, e.row - s.row + 1),
    nc: Math.max(1, e.col - s.col + 1),
  };
}

function normalizeCellForSheet(val) {
  if (val === undefined || val === null) return '';
  if (val instanceof Date) return val.toISOString();
  return val;
}

function createTrackedSheet(name, sheetId, initialMatrix, rowCount, colCount, recordMutation, lazyOptions = null) {
  const data = (initialMatrix || []).map((r) => (Array.isArray(r) ? r.slice() : []));
  // Trim trailing completely empty rows so getLastRow matches Google Sheets semantics.
  while (data.length > 0 && data[data.length - 1].every((c) => c === '' || c === null || c === undefined)) {
    data.pop();
  }
  const headerLen = data[0] ? data[0].length : 0;
  let maxRows = Math.max(Number(rowCount) || 1000, data.length + 50);
  let maxCols = Math.max(Number(colCount) || 26, headerLen + 5);
  const initialLazyRows = Math.max(data.length, Number(lazyOptions?.rowCount) || 0);
  let lazyState = lazyOptions ? { rowCount: initialLazyRows, initialRowCount: initialLazyRows } : null;
  const onLazyAppend = lazyOptions?.onAppend;
  const appendLazy = (row, col, values) => {
    if (col !== 1 || row !== lazyState.rowCount + 1 || !values.length) {
      throw new Error(`Lazy table ${name} must be loaded before this modification`);
    }
    onLazyAppend({
      tab: name,
      row,
      col,
      baseRowCount: lazyState.initialRowCount,
      values: values.map((r) => r.slice()),
    });
    lazyState.rowCount += values.length;
  };
  const assertLazyRead = (row, rowCountArg) => {
    if (lazyState && row + rowCountArg - 1 > data.length) throw new Error(`Lazy table ${name} is not loaded`);
  };

  const sheet = {
    _getRawMatrix: () => {
      if (lazyState) throw new Error(`Lazy table ${name} is not loaded`);
      return data.map((r) => (Array.isArray(r) ? r.slice() : []));
    },
    _updateLazyMeta: (matrix, storedRowCount, storedColCount) => {
      data.length = 0;
      for (const r of matrix || []) data.push(Array.isArray(r) ? r.slice() : []);
      const nextRows = Math.max(data.length, Number(storedRowCount) || 0);
      lazyState = { rowCount: nextRows, initialRowCount: nextRows };
      maxRows = Math.max(maxRows, nextRows + 50, data.length + 50);
      maxCols = Math.max(maxCols, Number(storedColCount) || 0, (data[0]?.length || 0) + 5);
    },
    /** Replace the content in place (another writer changed the table): the sheet object stays the same, no mutation is recorded. */
    _replaceData: (matrix) => {
      lazyState = null;
      data.length = 0;
      for (const r of matrix || []) data.push(Array.isArray(r) ? r.slice() : []);
      while (data.length > 0 && data[data.length - 1].every((c) => c === '' || c === null || c === undefined)) data.pop();
      maxRows = Math.max(maxRows, data.length + 50);
      maxCols = Math.max(maxCols, (data[0] ? data[0].length : 0) + 5);
    },
    getName: () => name,
    getSheetId: () => sheetId,
    getLastRow: () => (lazyState ? lazyState.rowCount : data.length),
    getLastColumn: () => {
      let max = 0;
      for (let i = 0; i < data.length; i++) {
        const row = data[i];
        if (!row) continue;
        for (let j = row.length - 1; j >= 0; j--) {
          if (row[j] !== '' && row[j] !== null && row[j] !== undefined) {
            if (j + 1 > max) max = j + 1;
            break;
          }
        }
      }
      return max;
    },
    getMaxRows: () => maxRows,
    getMaxColumns: () => maxCols,
    insertRowsAfter(_after, howMany) {
      maxRows += Number(howMany) || 0;
    },
    insertColumnsAfter(_after, howMany) {
      maxCols += Number(howMany) || 0;
    },
    appendRow(rowValues) {
      const clean = rowValues.map(normalizeCellForSheet);
      const targetRow = sheet.getLastRow() + 1;
      if (lazyState) {
        appendLazy(targetRow, 1, [clean]);
        if (lazyState.rowCount > maxRows) maxRows = lazyState.rowCount + 50;
        return;
      }
      data.push(clean);
      if (data.length > maxRows) maxRows = data.length + 50;
      recordMutation({
        op: 'setValues',
        tab: name,
        row: targetRow,
        col: 1,
        rowCount: 1,
        colCount: Math.max(1, clean.length),
        values: [clean],
      });
    },
    deleteRow(rowPosition) {
      sheet.deleteRows(rowPosition, 1);
    },
    deleteRows(rowPosition, howMany) {
      if (lazyState) throw new Error(`Lazy table ${name} must be loaded before this modification`);
      const count = Math.max(0, Number(howMany) || 0);
      if (!count || rowPosition < 1 || rowPosition > data.length) return;
      const removed = data.splice(rowPosition - 1, count).length;
      recordMutation({
        op: 'deleteRows',
        tab: name,
        startRow: rowPosition,
        howMany: removed, // rows actually removed (the storage layer shifts its chunk layout by this many)
      });
    },
    clearContent() {
      if (lazyState) throw new Error(`Lazy table ${name} must be loaded before this modification`);
      data.length = 0;
      recordMutation({ op: 'clearSheet', tab: name });
    },
    getDataRange() {
      return sheet.getRange(1, 1, Math.max(1, sheet.getLastRow()), Math.max(1, sheet.getLastColumn()));
    },
    getRange(r, c, nr, nc) {
      let row = r;
      let col = c;
      let rowCountArg = nr || 1;
      let colCountArg = nc || 1;
      if (typeof r === 'string') {
        const parsed = parseA1(r);
        row = parsed.r;
        col = parsed.c;
        rowCountArg = parsed.nr;
        colCountArg = parsed.nc;
      }
      const range = {
        getA1Notation() {
          const start = `${colToLetters(col)}${row}`;
          const end = `${colToLetters(col + colCountArg - 1)}${row + rowCountArg - 1}`;
          return rowCountArg === 1 && colCountArg === 1 ? start : `${start}:${end}`;
        },
        getRow: () => row,
        getColumn: () => col,
        getNumRows: () => rowCountArg,
        getNumColumns: () => colCountArg,
        getValues() {
          assertLazyRead(row, rowCountArg);
          return Array.from({ length: rowCountArg }, (_, i) =>
            Array.from({ length: colCountArg }, (_, j) => {
              const v = (data[row - 1 + i] || [])[col - 1 + j];
              return v === undefined || v === null ? '' : v;
            })
          );
        },
        getValue() {
          assertLazyRead(row, 1);
          const v = (data[row - 1] || [])[col - 1];
          return v === undefined || v === null ? '' : v;
        },
        setValues(values) {
          const cleanMatrix = values.map((valueRow) => valueRow.map(normalizeCellForSheet));
          if (lazyState) {
            appendLazy(row, col, cleanMatrix);
            if (lazyState.rowCount > maxRows) maxRows = lazyState.rowCount + 50;
            return range;
          }
          cleanMatrix.forEach((valueRow, i) => {
            const targetIdx = row - 1 + i;
            if (!data[targetIdx]) {
              data[targetIdx] = Array.from({ length: Math.max(headerLen, col + colCountArg - 1) }, () => '');
            }
            valueRow.forEach((val, j) => {
              data[targetIdx][col - 1 + j] = val;
            });
          });
          recordMutation({
            op: 'setValues',
            tab: name,
            row,
            col,
            rowCount: cleanMatrix.length,
            colCount: cleanMatrix[0] ? cleanMatrix[0].length : colCountArg,
            values: cleanMatrix,
          });
          return range;
        },
        setValue(val) {
          return range.setValues([[val]]);
        },
        setNumberFormat() {
          return range;
        },
        setFontWeight() {
          return range;
        },
        setBackground() {
          return range;
        },
        clearContent() {
          const emptyMatrix = Array.from({ length: rowCountArg }, () => Array.from({ length: colCountArg }, () => ''));
          return range.setValues(emptyMatrix);
        },
      };
      return range;
    },
    getRangeList(a1List) {
      return {
        getRanges: () => a1List.map((a1) => sheet.getRange(a1)),
        setNumberFormat: () => {},
      };
    },
  };
  return sheet;
}

function formatDateWithPattern(date, timeZone, pattern) {
  const d = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timeZone || 'Europe/Berlin',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  const hour = map.hour === '24' ? '00' : map.hour;
  return String(pattern || 'yyyy-MM-dd')
    .replace(/yyyy/g, map.year)
    .replace(/MM/g, map.month)
    .replace(/dd/g, map.day)
    .replace(/HH/g, hour)
    .replace(/mm/g, map.minute)
    .replace(/ss/g, map.second);
}

/**
 * Create a GAS VM runtime backed by a hydrated live Google Spreadsheet snapshot.
 * Every mutation against SpreadsheetApp is recorded for write-through flushing to Google Sheets API v4.
 *
 * @param {Array<{name:string, content:string}>} distFiles
 * @param {{meta:{spreadsheetId:string, title:string, timeZone:string}, tabs:Array<{sheetId:number, title:string, rowCount:number, colCount:number, values:any[][]}>}} snapshot
 * @param {string} ownerEmail
 */
export const SYSTEM_PROPS_TABLE = '_sys_props';
/** Derived per runtime (auth user, workspace id, env key) — never written to Firestore. */
export const RUNTIME_ONLY_PROPS = new Set(['OWNER_EMAIL', 'SPREADSHEET_ID']);

/** @param {any[][]|undefined} matrix [['Key','Value'], ...] @returns {Array<[string, string]>} */
export function propsFromMatrix(matrix) {
  if (!Array.isArray(matrix) || matrix.length < 2) return [];
  const head = (matrix[0] || []).map((c) => String(c || '').trim());
  const ki = head.indexOf('Key');
  const vi = head.indexOf('Value');
  if (ki < 0 || vi < 0) return [];
  /** @type {Array<[string, string]>} */
  const out = [];
  for (let i = 1; i < matrix.length; i++) {
    const k = String((matrix[i] || [])[ki] ?? '').trim();
    if (k) out.push([k, String((matrix[i] || [])[vi] ?? '')]);
  }
  return out;
}

/**
 * @param {Map<string, string>} props
 * @param {Map<string, string>} [envDefaults] env-derived values: not persisted while unchanged (an env key rotation must still apply)
 * @returns {any[][]}
 */
export function propsToMatrix(props, envDefaults = new Map()) {
  const rows = [['Key', 'Value']];
  for (const k of Array.from(props.keys()).sort()) {
    const v = String(props.get(k));
    if (RUNTIME_ONLY_PROPS.has(k) || envDefaults.get(k) === v) continue;
    rows.push([k, v]);
  }
  return rows;
}

export function createGasRuntimeFromSnapshot(distFiles, snapshot, ownerEmail) {
  const activeEmail = String(ownerEmail || process.env.OWNER_EMAIL || 'coach@local.dev');
  const spreadsheetId = snapshot.meta.spreadsheetId;
  const timeZone = snapshot.meta.timeZone || 'Europe/Berlin';

  /** @type {Array<any>} */
  let mutations = [];
  let lazyAppends = [];
  const recordMutation = (m) => {
    mutations.push(m);
  };
  const recordLazyAppend = (append) => {
    lazyAppends.push(append);
  };

  const tabMetaMap = new Map();
  const sheetsByName = new Map();
  let tempSheetId = 900000;

  for (const tab of snapshot.tabs) {
    tabMetaMap.set(tab.title, {
      sheetId: tab.sheetId,
      rowCount: tab.rowCount,
      colCount: tab.colCount,
    });
    sheetsByName.set(
      tab.title,
      createTrackedSheet(
        tab.title,
        tab.sheetId,
        tab.values,
        tab.rowCount,
        tab.colCount,
        recordMutation,
        tab.lazy ? { rowCount: tab.storedRowCount ?? tab.values.length, onAppend: recordLazyAppend } : null
      )
    );
  }

  const spreadsheet = {
    getId: () => spreadsheetId,
    getName: () => snapshot.meta.title || 'Trainingscoach',
    getSpreadsheetTimeZone: () => timeZone,
    getSheetByName: (name) => sheetsByName.get(name) || null,
    getSheets: () => Array.from(sheetsByName.values()),
    insertSheet(name) {
      const id = tempSheetId++;
      const sh = createTrackedSheet(name, id, [], 1000, 26, recordMutation);
      sheetsByName.set(name, sh);
      recordMutation({ op: 'insertSheet', tab: name });
      return sh;
    },
  };

  const scriptProps = new Map([
    ['OWNER_EMAIL', activeEmail],
    ['SPREADSHEET_ID', spreadsheetId],
  ]);
  /** @type {Map<string, string>} */
  const envProps = new Map();
  if (process.env.GEMINI_API_KEY) {
    envProps.set('GEMINI_KEY', String(process.env.GEMINI_API_KEY));
    scriptProps.set('GEMINI_KEY', String(process.env.GEMINI_API_KEY));
  }
  // Script Properties persist in Firestore (system table _sys_props, see firestore_store.mjs SYSTEM_PROPS_TABLE): in real Apps Script
  // they survive between executions; here the runtime is rebuilt on every rehydrate (TTL, restart, write error), so LLM keys, base
  // URLs and job/import watermarks were lost after ~2 minutes. A user-set value wins over the env default; derived keys never persist.
  for (const [k, v] of propsFromMatrix(snapshot.system && snapshot.system[SYSTEM_PROPS_TABLE])) {
    if (!RUNTIME_ONLY_PROPS.has(k)) scriptProps.set(k, v);
  }
  let propsDirty = false;
  const setProp = (k, v) => {
    const key = String(k);
    const val = String(v);
    if (scriptProps.get(key) === val) return;
    scriptProps.set(key, val);
    if (!RUNTIME_ONLY_PROPS.has(key)) propsDirty = true;
  };
  const deleteProp = (k) => {
    const key = String(k);
    if (!scriptProps.has(key)) return;
    scriptProps.delete(key);
    if (!RUNTIME_ONLY_PROPS.has(key)) propsDirty = true;
  };

  const cacheMap = new Map();
  const scriptCache = {
    get(key) {
      const hit = cacheMap.get(key);
      if (!hit) return null;
      if (hit.exp && Date.now() > hit.exp) {
        cacheMap.delete(key);
        return null;
      }
      return hit.val;
    },
    put(key, val, ttlSec = 600) {
      cacheMap.set(key, { val: String(val), exp: Date.now() + ttlSec * 1000 });
    },
    getAll(keys) {
      const out = {};
      for (const k of keys) {
        const v = scriptCache.get(k);
        if (v !== null) out[k] = v;
      }
      return out;
    },
    putAll(obj, ttlSec = 600) {
      for (const [k, v] of Object.entries(obj)) scriptCache.put(k, v, ttlSec);
    },
    remove(key) {
      cacheMap.delete(key);
    },
    removeAll(keys) {
      for (const k of keys) cacheMap.delete(k);
    },
  };

  let lockHeld = false;
  const scriptLock = {
    tryLock() {
      if (lockHeld) return false;
      lockHeld = true;
      return true;
    },
    waitLock() {
      lockHeld = true;
    },
    hasLock: () => lockHeld,
    releaseLock() {
      lockHeld = false;
    },
  };

  const driveFiles = new Map();
  let driveMountActive = false;
  const mountedFoldersById = new Map();
  const mountedFilesById = new Map();
  const mountedRootsByName = new Map();
  const trashedDriveIds = new Set();

  const makeIterator = (list) => {
    let idx = 0;
    return { hasNext: () => idx < list.length, next: () => list[idx++] };
  };

  const makeDriveFile = (id, name, bytes, mimeType, meta = {}) => {
    const createdDate = meta.createdTime ? new Date(meta.createdTime) : new Date();
    const updatedDate = meta.modifiedTime ? new Date(meta.modifiedTime) : createdDate;
    const parentIds = Array.isArray(meta.parents) ? meta.parents.slice() : [];
    const textContent = typeof meta.text === 'string' ? meta.text : null;
    let trashed = false;
    return {
      getId: () => id,
      getName: () => name,
      getMimeType: () => mimeType,
      getBlob: () => ({
        getBytes: () => bytes,
        getContentType: () => mimeType,
        getName: () => name,
        getDataAsString: () =>
          textContent !== null ? textContent : Buffer.from(Array.isArray(bytes) ? bytes : []).toString('utf8'),
      }),
      getDateCreated: () => createdDate,
      getLastUpdated: () => updatedDate,
      getParents: () => makeIterator(parentIds.map((pid) => ({ getId: () => pid }))),
      isTrashed: () => trashed,
      setTrashed: (flag) => {
        trashed = flag !== false;
        if (trashed) {
          trashedDriveIds.add(id);
          driveFiles.delete(id);
        } else {
          trashedDriveIds.delete(id);
        }
      },
    };
  };

  const makeDriveFolder = (id, name, initialFiles = null, initialSubFolders = null) => {
    const localFiles = Array.isArray(initialFiles) ? initialFiles : null;
    const localSubFolders = Array.isArray(initialSubFolders) ? initialSubFolders : [];
    return {
      getId: () => id,
      getName: () => name,
      createFile(blob) {
        const fid = 'drive_' + crypto.randomUUID().replace(/-/g, '').slice(0, 22);
        const file = makeDriveFile(
          fid,
          blob.getName ? blob.getName() : 'file',
          blob.getBytes ? blob.getBytes() : [],
          blob.getContentType ? blob.getContentType() : 'application/octet-stream',
          { parents: [id] }
        );
        driveFiles.set(fid, file);
        if (localFiles) localFiles.push(file);
        return file;
      },
      getFiles() {
        const list = (localFiles || Array.from(driveFiles.values())).filter((f) => !f.isTrashed || !f.isTrashed());
        return makeIterator(list);
      },
      getFolders() {
        return makeIterator(localSubFolders);
      },
      getFoldersByName(targetName) {
        return makeIterator(localSubFolders.filter((sub) => sub.getName() === targetName));
      },
    };
  };

  const rootFolder = makeDriveFolder('drive_root_local_00000000', 'Trainingscoach');

  function mountFolderNode(node, isTopLevel) {
    const fileObjs = (node.files || []).map((f) => {
      const fObj = makeDriveFile(
        String(f.id),
        String(f.name || ''),
        typeof f.text === 'string' ? Array.from(Buffer.from(f.text, 'utf8')) : [],
        String(f.mimeType || 'application/octet-stream'),
        {
          createdTime: f.createdTime,
          modifiedTime: f.modifiedTime,
          parents: Array.isArray(f.parents) && f.parents.length ? f.parents : [String(node.id)],
          text: typeof f.text === 'string' ? f.text : '',
        }
      );
      mountedFilesById.set(String(f.id), fObj);
      return fObj;
    });
    const subObjs = (node.folders || []).map((sub) => mountFolderNode(sub, false));
    const folderObj = makeDriveFolder(String(node.id), String(node.name || ''), fileObjs, subObjs);
    mountedFoldersById.set(String(node.id), folderObj);
    if (isTopLevel) {
      const list = mountedRootsByName.get(folderObj.getName()) || [];
      list.push(folderObj);
      mountedRootsByName.set(folderObj.getName(), list);
    }
    return folderObj;
  }

  function resetDriveMount() {
    driveMountActive = false;
    mountedFoldersById.clear();
    mountedFilesById.clear();
    mountedRootsByName.clear();
    trashedDriveIds.clear();
  }

  function mountDriveTree(rootNode) {
    resetDriveMount();
    if (!rootNode) return;
    driveMountActive = true;
    mountFolderNode(rootNode, true);
  }

  const httpResponses = new Map();

  const htmlFiles = new Map(distFiles.map((f) => [f.name, f.content]));

  const sandbox = {
    /** Node host only (absent in Apps Script): true while a real Drive folder tree is mounted (see server.mjs drive routes). */
    TcHost_driveMounted: () => driveMountActive,
    console,
    Date,
    Math,
    JSON,
    Number,
    String,
    Boolean,
    Object,
    Array,
    RegExp,
    Error,
    TypeError,
    RangeError,
    SyntaxError,
    Map,
    Set,
    Promise,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
    SpreadsheetApp: {
      openById: () => spreadsheet,
      getActive: () => spreadsheet,
      flush: () => {},
      getUi: () => ({
        createMenu: () => ({
          addItem() { return this; },
          addSeparator() { return this; },
          addSubMenu() { return this; },
          addToUi() {},
        }),
        alert: () => {},
      }),
    },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (k) => (scriptProps.has(k) ? scriptProps.get(k) : null),
        setProperty: (k, v) => { setProp(k, v); },
        deleteProperty: (k) => { deleteProp(k); },
        setProperties: (obj) => { for (const [k, v] of Object.entries(obj || {})) setProp(k, v); },
        getProperties: () => Object.fromEntries(scriptProps.entries()),
      }),
    },
    CacheService: {
      getScriptCache: () => scriptCache,
    },
    LockService: {
      getScriptLock: () => scriptLock,
    },
    Session: {
      getActiveUser: () => ({ getEmail: () => activeEmail }),
      getScriptTimeZone: () => timeZone,
    },
    Utilities: {
      formatDate: (d, tz, fmt) => formatDateWithPattern(d, tz || timeZone, fmt),
      getUuid: () => crypto.randomUUID(),
      sleep: () => {},
      base64Decode: (s) => Array.from(Buffer.from(String(s || ''), 'base64')),
      base64Encode: (bytes) => Buffer.from(Array.isArray(bytes) ? bytes : String(bytes || '')).toString('base64'),
      newBlob: (bytes, mimeType, name) => ({
        getBytes: () => (Array.isArray(bytes) ? bytes : Array.from(Buffer.from(String(bytes || '')))),
        getContentType: () => mimeType || 'application/octet-stream',
        getName: () => name || 'blob',
      }),
      DigestAlgorithm: { SHA_256: 'sha256', MD5: 'md5' },
      Charset: { UTF_8: 'utf8' },
      computeDigest: (alg, text) => {
        const algo = alg === 'md5' ? 'md5' : 'sha256';
        return Array.from(crypto.createHash(algo).update(String(text || ''), 'utf8').digest());
      },
    },
    Logger: {
      log: (...args) => console.log('[GAS]', ...args),
    },
    ScriptApp: {
      WeekDay: { MONDAY: 1, TUESDAY: 2, WEDNESDAY: 3, THURSDAY: 4, FRIDAY: 5, SATURDAY: 6, SUNDAY: 7 },
      getProjectTriggers: () => [],
      deleteTrigger: () => {},
      newTrigger: () => ({
        timeBased() { return this; },
        everyMinutes() { return this; },
        everyDays() { return this; },
        onWeekDay() { return this; },
        atHour() { return this; },
        nearMinute() { return this; },
        create() {},
      }),
    },
    MailApp: {
      sendEmail: () => {},
      getRemainingDailyQuota: () => 100,
    },
    DriveApp: {
      getRootFolder: () => rootFolder,
      getFolderById: (id) => {
        if (mountedFoldersById.has(id)) return mountedFoldersById.get(id);
        if (driveMountActive) throw new Error(`Drive-Ordner nicht gefunden: ${id}`);
        return rootFolder;
      },
      getFoldersByName: (name) => {
        if (driveMountActive) {
          return makeIterator(mountedRootsByName.get(name) || []);
        }
        return makeIterator([rootFolder]);
      },
      createFolder: (name) => makeDriveFolder('drive_dir_' + Date.now(), name),
      createFile: (name, content) =>
        rootFolder.createFile({
          getName: () => name,
          getBytes: () => Array.from(Buffer.from(String(content || ''))),
          getContentType: () => 'text/plain',
        }),
      getFileById: (id) => {
        if (mountedFilesById.has(id)) return mountedFilesById.get(id);
        if (driveFiles.has(id)) return driveFiles.get(id);
        if (driveMountActive) throw new Error(`Drive-Datei nicht gefunden: ${id}`);
        return makeDriveFile(id, 'missing', [], 'application/octet-stream');
      },
    },
    // Real synchronous HTTP (http_bridge.mjs); prefetched URLs (catalog calls, server.mjs) are served without network.
    UrlFetchApp: createUrlFetchApp((url) => httpResponses.get(url)),
    HtmlService: {
      createHtmlOutputFromFile: (name) => {
        const key = name.endsWith('.html') ? name : `${name}.html`;
        return { getContent: () => htmlFiles.get(key) || '' };
      },
    },
  };

  const context = vm.createContext(sandbox);

  const gsFiles = distFiles.filter((f) => f.name.endsWith('.gs'));
  const priority = (name) => {
    if (name === 'rules.gs') return 0;
    if (name === 'Config.gs' || name === 'report_data.gs') return 1;
    if (name.endsWith('Core.gs')) return 2;
    if (name === 'Api.gs') return 3;
    return 4;
  };
  gsFiles.sort((a, b) => priority(a.name) - priority(b.name) || a.name.localeCompare(b.name));

  for (const f of gsFiles) {
    vm.runInContext(f.content, context, { filename: f.name });
  }

  return {
    context,
    spreadsheet,
    tabMetaMap,
    drainMutations() {
      const drained = mutations;
      mutations = [];
      return drained;
    },
    getLazyAppends() {
      return lazyAppends.map((append) => ({ ...append, values: append.values.map((row) => row.slice()) }));
    },
    drainLazyAppends() {
      const drained = lazyAppends;
      lazyAppends = [];
      return drained;
    },
    clearCache() {
      cacheMap.clear();
    },
    /**
     * Load a table that changed in Firestore into the running runtime (change check, write-error recovery). Existing sheet objects
     * keep their identity (GAS code may hold them); a new table becomes a new sheet. Clears CacheService: derived data is stale.
     * @param {string} name @param {any[][]} matrix
     */
    replaceSheetData(name, matrix) {
      const existing = sheetsByName.get(name);
      if (existing) {
        existing._replaceData(matrix);
      } else {
        const id = tempSheetId++;
        // creating the sheet records nothing; later writes to it are recorded like on any other sheet
        sheetsByName.set(name, createTrackedSheet(name, id, matrix, 1000, 26, recordMutation));
      }
      cacheMap.clear();
    },
    updateLazySheetMeta(name, matrix, storedRowCount, storedColCount) {
      const existing = sheetsByName.get(name);
      if (!existing || typeof existing._updateLazyMeta !== 'function') throw new Error(`Lazy table ${name} is not loaded`);
      existing._updateLazyMeta(matrix, storedRowCount, storedColCount);
      cacheMap.clear();
    },
    mountDriveTree,
    resetDriveMount,
    getTrashedDriveIds() {
      return Array.from(trashedDriveIds);
    },
    setHttpResponses(entries) {
      httpResponses.clear();
      if (!entries) return;
      for (const [k, v] of entries instanceof Map ? entries.entries() : Object.entries(entries)) {
        httpResponses.set(String(k), v);
      }
    },
    clearHttpResponses() {
      httpResponses.clear();
    },
    getScriptProperty(key) {
      return scriptProps.has(key) ? scriptProps.get(key) : null;
    },
    setScriptProperty(key, val) {
      setProp(key, val);
    },
    deleteScriptProperty(key) {
      deleteProp(key);
    },
    /** A drained props change could not be saved: hand it out again with the next drainScriptPropsChange(). */
    markScriptPropsDirty() {
      propsDirty = true;
    },
    /** Persistable Script Properties as a Key/Value matrix when they changed since the last call, else null. */
    drainScriptPropsChange() {
      if (!propsDirty) return null;
      propsDirty = false;
      return propsToMatrix(scriptProps, envProps);
    },

  };
}
