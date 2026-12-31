import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PIN_FILE, resolveFirebaseConfig } from './firebase_config.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

/** @param {string} file @returns {any} parsed JSON or null when the file is absent */
function readJsonIfExists(file) {
  if (!fs.existsSync(file)) return null;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/**
 * Applet config merged with the pinned database id (firebase_config.mjs). Throws when the id is missing or conflicting.
 * @param {string} rootDir
 */
export function loadFirebaseConfig(rootDir) {
  return resolveFirebaseConfig(
    readJsonIfExists(path.join(rootDir, 'firebase-applet-config.json')),
    readJsonIfExists(path.join(rootDir, PIN_FILE))
  );
}

const firebaseConfig = loadFirebaseConfig(ROOT);

export const PROJECT_ID = String(firebaseConfig.projectId);
export const DATABASE_ID = String(firebaseConfig.firestoreDatabaseId);
export const CHUNK_SIZE = 150;
/** Prefix of server-only tables (never exposed as a workbook tab). */
export const SYSTEM_TABLE_PREFIX = '_sys_';
/** @param {string} title */
export function isSystemTable(title) {
  return String(title || '').startsWith(SYSTEM_TABLE_PREFIX);
}
export const MAX_HEADERS = 80;
export const MAX_CHUNK_BYTES = 420_000; // Safe margin under Firestore's 1 MiB document limit after protobuf overhead
export const MAX_COMMIT_BYTES = 2_500_000; // Safe margin under Firestore's 10 MiB documents:commit request limit
// Firestore Security Rules allow at most 20 exists()/get() calls per batched write.
// Each TableMeta/TableChunk rule invokes exists() + get() (2 calls), so 8 writes = at most 16 calls <= 20.
export const MAX_RULE_SAFE_BATCH = 8;

const DOCS_ROOT = `projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents`;
const REST_BASE = `https://firestore.googleapis.com/v1/${DOCS_ROOT}`;
const COMMIT_URL = `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${DATABASE_ID}/documents:commit`;
const VALID_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

export class FirestoreApiError extends Error {
  /** @param {number} status @param {string} message @param {any} [details] */
  constructor(status, message, details) {
    super(message);
    this.name = 'FirestoreApiError';
    this.status = status;
    this.details = details;
  }
}

/**
 * Decode payload claims from a Firebase Auth ID token (JWT).
 * Signature verification is enforced by Firestore itself on every REST call via firestore.rules.
 * @param {string} idToken
 * @returns {{ uid: string, email: string, emailVerified: boolean, name: string } | null}
 */
export function decodeFirebaseIdToken(idToken) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) return null;
  try {
    const b64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const pad = b64.length % 4 === 0 ? '' : '='.repeat(4 - (b64.length % 4));
    const json = JSON.parse(Buffer.from(b64 + pad, 'base64').toString('utf8'));
    const uid = String(json.user_id || json.sub || '').trim();
    if (!uid || !VALID_ID_RE.test(uid)) return null;
    return {
      uid,
      email: String(json.email || '').trim().slice(0, 254),
      emailVerified: json.email_verified === true,
      name: String(json.name || '').trim().slice(0, 128),
    };
  } catch {
    return null;
  }
}

/**
 * Deterministically convert a Trainingscoach tab name into a Firestore-safe document ID
 * matching firestore.rules isValidId() (`^[a-zA-Z0-9_-]{1,128}$`).
 * @param {string} tabName
 */
export function toTableId(tabName) {
  const raw = String(tabName || '').trim();
  if (VALID_ID_RE.test(raw)) return raw;
  const slug = raw.replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 110) || 'tab';
  const hash = crypto.createHash('sha256').update(raw).digest('hex').slice(0, 10);
  return `${slug}_${hash}`;
}

/** @param {number} idx */
export function toChunkId(idx) {
  return `c_${String(idx).padStart(4, '0')}`;
}

/** @param {any} val */
function toFsValue(val) {
  if (val === null || val === undefined) return { nullValue: null };
  if (typeof val === 'boolean') return { booleanValue: val };
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return { stringValue: '' };
    if (Number.isInteger(val) && Math.abs(val) <= Number.MAX_SAFE_INTEGER) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') return { stringValue: val };
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map(toFsValue) } };
  }
  if (typeof val === 'object') {
    /** @type {Record<string, any>} */
    const fields = {};
    for (const [k, v] of Object.entries(val)) {
      if (v !== undefined) fields[k] = toFsValue(v);
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

/** @param {any} fsVal */
function fromFsValue(fsVal) {
  if (!fsVal || typeof fsVal !== 'object') return '';
  if ('nullValue' in fsVal) return '';
  if ('stringValue' in fsVal) return fsVal.stringValue;
  if ('booleanValue' in fsVal) return fsVal.booleanValue;
  if ('integerValue' in fsVal) return Number(fsVal.integerValue);
  if ('doubleValue' in fsVal) return Number(fsVal.doubleValue);
  if ('timestampValue' in fsVal) return fsVal.timestampValue;
  if ('arrayValue' in fsVal) {
    const vals = fsVal.arrayValue?.values;
    return Array.isArray(vals) ? vals.map(fromFsValue) : [];
  }
  if ('mapValue' in fsVal) {
    const fields = fsVal.mapValue?.fields || {};
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = fromFsValue(v);
    }
    return out;
  }
  return '';
}

/** @param {any} doc */
function decodeDoc(doc) {
  const fields = doc?.fields || {};
  /** @type {Record<string, any>} */
  const data = {};
  for (const [k, v] of Object.entries(fields)) {
    data[k] = fromFsValue(v);
  }
  const name = String(doc?.name || '');
  const id = name.split('/').pop() || '';
  return { id, name, data };
}

/** @param {Record<string, any>} obj */
function encodeFields(obj) {
  /** @type {Record<string, any>} */
  const fields = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) fields[k] = toFsValue(v);
  }
  return fields;
}

// ---- Usage counter (billing diagnosis) ----
// Counts what Firestore bills for the calls this server makes: a document GET = 1 read (also a 404), a query = its result
// documents (at least 1), a commit = 1 write per entry. Reads that security rules make (get()/exists()) are not visible here.
// FS_USAGE_LOG=1 prints one line per call plus a summary per full hydrate.
const FS_USAGE_LOG = /^(1|true|yes)$/i.test(String(process.env.FS_USAGE_LOG || '').trim());
const fsUsage = { reads: 0, writes: 0, since: new Date().toISOString(), /** @type {Map<string, {calls: number, reads: number, writes: number}>} */ byKind: new Map() };

/**
 * @param {string} label e.g. `listChunks:Sets`; grouped by the part before ':'
 * @param {number} reads @param {number} writes
 */
export function noteFsUsage(label, reads, writes) {
  fsUsage.reads += reads;
  fsUsage.writes += writes;
  const kind = String(label || 'unknown').split(/[:#]/)[0];
  const k = fsUsage.byKind.get(kind) || { calls: 0, reads: 0, writes: 0 };
  k.calls += 1;
  k.reads += reads;
  k.writes += writes;
  fsUsage.byKind.set(kind, k);
  if (FS_USAGE_LOG) {
    console.log(`[fs-usage] ${label} reads=${reads} writes=${writes} | total reads=${fsUsage.reads} writes=${fsUsage.writes}`);
  }
}

/** Snapshot of the counters since process start (or the last reset). */
export function fsUsageStats() {
  return {
    since: fsUsage.since,
    reads: fsUsage.reads,
    writes: fsUsage.writes,
    byKind: Object.fromEntries([...fsUsage.byKind.entries()].sort((a, b) => b[1].reads - a[1].reads)),
  };
}

export function resetFsUsageStats() {
  fsUsage.reads = 0;
  fsUsage.writes = 0;
  fsUsage.since = new Date().toISOString();
  fsUsage.byKind.clear();
}

/** @param {string} url @param {string} idToken @param {RequestInit} [init] @param {string} [contextLabel] */
async function fsFetchJson(url, idToken, init = {}, contextLabel = '') {
  try {
    return await fsFetchJsonRaw(url, idToken, init, contextLabel);
  } finally {
    // A document GET costs one read, a 404 (missing document) included. Queries and commits are counted where their size is known.
    if (String(init.method || 'GET').toUpperCase() === 'GET') noteFsUsage(contextLabel || 'get', 1, 0);
  }
}

/** @param {string} url @param {string} idToken @param {RequestInit} [init] @param {string} [contextLabel] */
async function fsFetchJsonRaw(url, idToken, init = {}, contextLabel = '') {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${idToken}`,
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const errObj = Array.isArray(json) ? json[0]?.error : json?.error;
    const rawMsg =
      errObj?.message ||
      (res.status === 401
        ? 'Firebase-Sitzung abgelaufen. Bitte erneut anmelden.'
        : res.status === 403
          ? 'Firestore-Zugriff verweigert (Security Rules). Bitte E-Mail-Verifizierung und Anmeldung prüfen.'
          : `Firestore API Fehler (${res.status})`);
    const msg = contextLabel && res.status === 403 ? `${rawMsg} (${contextLabel})` : rawMsg;
    console.error(`[Firestore ${res.status}]${contextLabel ? ` [${contextLabel}]` : ''}: ${rawMsg}`);
    throw new FirestoreApiError(res.status, msg, json);
  }
  return json;
}

/** @param {string} idToken @param {string} parentPath @param {any} structuredQuery @param {string} [contextLabel] */
async function runQuery(idToken, parentPath, structuredQuery, contextLabel = 'runQuery') {
  const url = `${REST_BASE}/${parentPath}:runQuery`;
  const rows = await fsFetchJson(
    url,
    idToken,
    {
      method: 'POST',
      body: JSON.stringify({ structuredQuery }),
    },
    contextLabel
  );
  const docs = Array.isArray(rows) ? rows.filter((r) => r && r.document) : [];
  noteFsUsage(contextLabel, Math.max(1, docs.length), 0); // an empty result is billed as one read
  return docs.map((r) => decodeDoc(r.document));
}

/**
 * Partition writes into rule-safe & byte-safe batches (`<= MAX_RULE_SAFE_BATCH` writes and `<= MAX_COMMIT_BYTES`).
 * @param {any[]} writes
 * @param {number} [batchSize]
 * @returns {any[][]}
 */
export function partitionWriteBatches(writes, batchSize = MAX_RULE_SAFE_BATCH) {
  const effectiveLimit = Math.max(1, Math.min(batchSize, MAX_RULE_SAFE_BATCH));
  /** @type {any[][]} */
  const batches = [];
  /** @type {any[]} */
  let batch = [];
  let batchBytes = 32;

  for (const w of writes || []) {
    const wBytes = Buffer.byteLength(JSON.stringify(w), 'utf8') + 2;
    if (batch.length > 0 && (batch.length >= effectiveLimit || batchBytes + wBytes > MAX_COMMIT_BYTES)) {
      batches.push(batch);
      batch = [];
      batchBytes = 32;
    }
    batch.push(w);
    batchBytes += wBytes;
  }
  if (batch.length > 0) batches.push(batch);
  return batches;
}

/**
 * Commit Firestore writes in bounded rule-safe batches with limited concurrency.
 * @param {string} idToken
 * @param {any[]} writes
 * @param {number} [batchSize]
 * @param {string} [contextLabel]
 * @param {number} [concurrency]
 */
async function commitWrites(
  idToken,
  writes,
  batchSize = MAX_RULE_SAFE_BATCH,
  contextLabel = 'commit',
  concurrency = 3
) {
  if (!writes.length) return;
  const batches = partitionWriteBatches(writes, batchSize);
  await mapPool(batches, Math.max(1, concurrency), async (batch, idx) => {
    await fsFetchJson(
      COMMIT_URL,
      idToken,
      {
        method: 'POST',
        body: JSON.stringify({ writes: batch }),
      },
      `${contextLabel}#${idx + 1}/${batches.length}`
    );
    noteFsUsage(`${contextLabel}#${idx + 1}/${batches.length}`, 0, batch.length);
  });
}

/** @param {any} cell */
function sanitizeCell(cell) {
  if (cell === null || cell === undefined || cell === '') return '';
  if (cell instanceof Date) return cell.toISOString();
  if (typeof cell === 'boolean' || typeof cell === 'number') return cell;
  return String(cell);
}

/**
 * Convert a 2D sheet matrix (`values[0]` = header row, `values[1..]` = data rows)
 * into blueprint-compliant TableMeta fields and chunked native Row maps.
 * @param {string} tabName
 * @param {any[][]} matrix
 */
export function matrixToTablePayload(tabName, matrix) {
  const rows = Array.isArray(matrix) ? matrix : [];
  const rawHeader = Array.isArray(rows[0]) ? rows[0] : [];
  const headers = rawHeader
    .slice(0, MAX_HEADERS)
    .map((h) => String(h ?? '').trim().slice(0, 128));
  while (headers.length > 0 && headers[headers.length - 1] === '') {
    headers.pop();
  }

  const dataRows = rows.slice(1);
  // Trim trailing completely empty rows
  let lastNonEmpty = dataRows.length;
  while (lastNonEmpty > 0) {
    const r = dataRows[lastNonEmpty - 1];
    const hasVal = Array.isArray(r) && r.some((c) => c !== '' && c !== null && c !== undefined);
    if (hasVal) break;
    lastNonEmpty--;
  }
  const trimmedData = dataRows.slice(0, lastNonEmpty);

  /** @type {Array<{ chunkIndex: number, rows: Array<{ r: number, c: Record<string, any> }>, hash: string }>} */
  const chunks = [];
  /** @type {Array<{ r: number, c: Record<string, any> }>} */
  let currentRows = [];
  let currentBytes = 0;

  const pushChunk = () => {
    if (!currentRows.length) return;
    const chunkIndex = chunks.length;
    const hash = crypto.createHash('sha1').update(JSON.stringify(currentRows)).digest('hex');
    chunks.push({ chunkIndex, rows: currentRows, hash });
    currentRows = [];
    currentBytes = 0;
  };

  for (let i = 0; i < trimmedData.length; i++) {
    const rowArr = trimmedData[i];
    /** @type {Record<string, any>} */
    const cells = {};
    if (Array.isArray(rowArr)) {
      const colLimit = Math.min(rowArr.length, MAX_HEADERS);
      for (let ci = 0; ci < colLimit; ci++) {
        const v = sanitizeCell(rowArr[ci]);
        if (v !== '') cells[String(ci)] = v;
      }
    }
    const encodedRow = { r: i + 1, c: cells };
    const rowBytes = Buffer.byteLength(JSON.stringify(encodedRow), 'utf8') + 64;
    if (currentRows.length > 0 && (currentRows.length >= CHUNK_SIZE || currentBytes + rowBytes > MAX_CHUNK_BYTES)) {
      pushChunk();
    }
    currentRows.push(encodedRow);
    currentBytes += rowBytes;
  }
  pushChunk();

  const cleanName = String(tabName || '').trim().slice(0, 128) || 'Tab';
  const metaHash = crypto
    .createHash('sha1')
    .update(JSON.stringify({ tableName: cleanName, headers, rowCount: trimmedData.length, chunkCount: chunks.length }))
    .digest('hex');

  return {
    tableId: toTableId(cleanName),
    tableName: cleanName,
    headers,
    rowCount: trimmedData.length,
    chunkCount: chunks.length,
    chunkSize: CHUNK_SIZE,
    metaHash,
    chunks,
  };
}

/**
 * Reconstruct a 2D sheet matrix from TableMeta + sorted TableChunks.
 * @param {{ headers: string[], rowCount: number }} meta
 * @param {Array<{ chunkIndex: number, rows: Array<{ r?: number, c?: Record<string, any> }> }>} chunks
 */
export function tableDocsToMatrix(meta, chunks) {
  const headers = Array.isArray(meta.headers) ? meta.headers.map((h) => String(h ?? '')) : [];
  if (!headers.length && !chunks.length) return [];

  /** @type {any[][]} */
  const matrix = headers.length ? [headers] : [];
  const sorted = chunks.slice().sort((a, b) => Number(a.chunkIndex || 0) - Number(b.chunkIndex || 0));

  for (const chunk of sorted) {
    const chunkRows = Array.isArray(chunk.rows) ? chunk.rows : [];
    for (const item of chunkRows) {
      const cells = item && typeof item.c === 'object' && item.c ? item.c : {};
      let maxCol = headers.length;
      for (const k of Object.keys(cells)) {
        const idx = Number(k);
        if (Number.isInteger(idx) && idx + 1 > maxCol) maxCol = idx + 1;
      }
      const rowArr = Array.from({ length: maxCol }, () => '');
      for (const [k, v] of Object.entries(cells)) {
        const idx = Number(k);
        if (Number.isInteger(idx) && idx >= 0 && idx < maxCol) {
          rowArr[idx] = v === null || v === undefined ? '' : v;
        }
      }
      matrix.push(rowArr);
    }
  }
  return matrix;
}

/**
 * Fetch the user's root workspace document (`/users/{uid}`), or null if not initialized yet.
 * @param {string} idToken
 * @param {string} uid
 */
export async function getWorkspaceDoc(idToken, uid) {
  const url = `${REST_BASE}/users/${encodeURIComponent(uid)}`;
  try {
    const doc = await fsFetchJson(url, idToken, { method: 'GET' }, 'getWorkspace');
    return decodeDoc(doc).data;
  } catch (err) {
    if (err instanceof FirestoreApiError && err.status === 404) return null;
    throw err;
  }
}

/**
 * Create or update the root workspace document `/users/{uid}` using server timestamps.
 * @param {string} idToken
 * @param {{ uid: string, email: string, name: string }} user
 * @param {{ sourceSheetId?: string, sourceSheetTitle?: string, tabCount: number, schemaVersion?: number }} meta
 */
export async function upsertWorkspaceDoc(idToken, user, meta) {
  const existing = await getWorkspaceDoc(idToken, user.uid);
  const docName = `${DOCS_ROOT}/users/${user.uid}`;
  const tabCount = Math.max(0, Math.min(200, Math.floor(Number(meta.tabCount) || 0)));
  const schemaVersion = Math.max(1, Math.min(100, Math.floor(Number(meta.schemaVersion) || 1)));

  if (!existing) {
    const fields = encodeFields({
      ownerId: user.uid,
      email: String(user.email || '').slice(0, 254),
      displayName: String(user.name || '').slice(0, 128),
      storageMode: 'firestore',
      sourceSheetId: String(meta.sourceSheetId || '').slice(0, 128),
      sourceSheetTitle: String(meta.sourceSheetTitle || '').slice(0, 200),
      tabCount,
      schemaVersion,
    });
    await commitWrites(
      idToken,
      [
        {
          update: { name: docName, fields },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        },
      ],
      1,
      'createWorkspace',
      1
    );
    return;
  }

  const updateFields =
    meta.sourceSheetId !== undefined || meta.sourceSheetTitle !== undefined
      ? {
          sourceSheetId: String(meta.sourceSheetId ?? existing.sourceSheetId ?? '').slice(0, 128),
          sourceSheetTitle: String(meta.sourceSheetTitle ?? existing.sourceSheetTitle ?? '').slice(0, 200),
          tabCount,
          schemaVersion,
        }
      : { tabCount, schemaVersion };

  await commitWrites(
    idToken,
    [
      {
        update: { name: docName, fields: encodeFields(updateFields) },
        updateMask: { fieldPaths: Object.keys(updateFields) },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      },
    ],
    1,
    'updateWorkspace',
    1
  );
}

/**
 * Run async tasks with bounded concurrency.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
async function mapPool(items, concurrency, worker) {
  /** @type {R[]} */
  const results = new Array(items.length);
  let nextIdx = 0;
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(runners);
  return results;
}

/**
 * Load one TableMeta document plus its chunks into a sheet matrix and the chunk-diff state used by saveTablesToFirestore.
 * @param {string} idToken @param {string} uid @param {{id: string, data: any}} tDoc
 */
async function hydrateTableDoc(idToken, uid, tDoc) {
  const t = tDoc.data;
  const tableId = tDoc.id;
  const chunkCount = Number(t.chunkCount || 0);
  let chunkDocs = [];
  if (chunkCount > 0) {
    chunkDocs = await runQuery(
      idToken,
      `users/${encodeURIComponent(uid)}/tables/${encodeURIComponent(tableId)}`,
      {
        from: [{ collectionId: 'chunks' }],
        where: {
          compositeFilter: {
            op: 'AND',
            filters: [
              {
                fieldFilter: {
                  field: { fieldPath: 'ownerId' },
                  op: 'EQUAL',
                  value: { stringValue: uid },
                },
              },
              {
                fieldFilter: {
                  field: { fieldPath: 'tableId' },
                  op: 'EQUAL',
                  value: { stringValue: tableId },
                },
              },
            ],
          },
        },
        limit: 1000,
      },
      `listChunks:${tableId}`
    );
  }

  const parsedChunks = chunkDocs.map((cDoc) => ({
    chunkIndex: Number(cDoc.data.chunkIndex || 0),
    rows: Array.isArray(cDoc.data.rows) ? cDoc.data.rows : [],
  }));
  const matrix = tableDocsToMatrix(
    { headers: Array.isArray(t.headers) ? t.headers : [], rowCount: Number(t.rowCount || 0) },
    parsedChunks
  );

  const payload = matrixToTablePayload(String(t.tableName || tableId), matrix);
  const chunkHashes = new Map();
  const existingChunks = new Set();
  for (const c of parsedChunks) {
    existingChunks.add(c.chunkIndex);
    const h = crypto.createHash('sha1').update(JSON.stringify(c.rows)).digest('hex');
    chunkHashes.set(c.chunkIndex, h);
  }
  const persisted = {
    exists: true,
    tableName: String(t.tableName || tableId),
    metaHash: payload.metaHash,
    chunkHashes,
    existingChunks,
  };

  return {
    persisted,
    sheetId: 0,
    tableId,
    title: String(t.tableName || tableId),
    rowCount: Math.max(1000, matrix.length + 50),
    colCount: Math.max(26, (matrix[0]?.length || 0) + 5),
    values: matrix,
  };
}

/**
 * Hydrate the full Trainingscoach workspace from Firestore for one verified user.
 * Uses rule-compliant `ownerId == uid` queries bounded by `limit`.
 * @param {string} idToken
 * @param {string} uid
 */
export async function hydrateFirestoreWorkspace(idToken, uid) {
  const readsBefore = fsUsage.reads;
  const startedMs = Date.now();
  try {
    return await hydrateFirestoreWorkspaceInner(idToken, uid);
  } finally {
    noteFsUsage('fullHydrate', 0, 0); // calls of this kind = number of full hydrates
    if (FS_USAGE_LOG) {
      console.log(`[fs-usage] full hydrate: reads=${fsUsage.reads - readsBefore} in ${Date.now() - startedMs} ms`);
    }
  }
}

/** @param {string} idToken @param {string} uid */
async function hydrateFirestoreWorkspaceInner(idToken, uid) {
  const workspace = await getWorkspaceDoc(idToken, uid);
  if (!workspace) return null;

  const tableDocs = await runQuery(
    idToken,
    `users/${encodeURIComponent(uid)}`,
    {
      from: [{ collectionId: 'tables' }],
      where: {
        fieldFilter: {
          field: { fieldPath: 'ownerId' },
          op: 'EQUAL',
          value: { stringValue: uid },
        },
      },
      limit: 200,
    },
    'listTables'
  );

  if (!tableDocs.length) {
    return {
      workspace,
      meta: {
        spreadsheetId: `firestore:${uid}`,
        title: workspace.sourceSheetTitle
          ? `Firestore (${workspace.sourceSheetTitle})`
          : 'Trainingscoach Firestore',
        timeZone: 'Europe/Berlin',
        storageMode: 'firestore',
        sourceSheetId: workspace.sourceSheetId || '',
        sourceSheetTitle: workspace.sourceSheetTitle || '',
        tabs: [],
      },
      tabs: [],
      system: {},
      persistedState: new Map(),
    };
}

/** @type {Map<string, { exists: true, tableName: string, metaHash: string, chunkHashes: Map<number, string>, existingChunks: Set<number> }>} */
const persistedState = new Map();

const hydratedTabs = await mapPool(tableDocs, 8, async (tDoc) => {
  const tab = await hydrateTableDoc(idToken, uid, tDoc);
  persistedState.set(tab.tableId, tab.persisted);
  return tab;
});

// System tables (_sys_*: Script Properties, session snapshots) are server state, not workbook tabs: keep them out of the GAS
// spreadsheet, the export and the sheet sync.
/** @type {Record<string, any[][]>} */
const system = {};
for (let i = hydratedTabs.length - 1; i >= 0; i--) {
  if (isSystemTable(hydratedTabs[i].title)) {
    system[hydratedTabs[i].title] = hydratedTabs[i].values;
    hydratedTabs.splice(i, 1);
  }
}
hydratedTabs.forEach((tab, idx) => {
  tab.sheetId = idx + 1;
});

return {
  workspace,
  meta: {
    spreadsheetId: `firestore:${uid}`,
    title: workspace.sourceSheetTitle
      ? `Firestore (${workspace.sourceSheetTitle})`
      : 'Trainingscoach Firestore',
    timeZone: 'Europe/Berlin',
    storageMode: 'firestore',
    sourceSheetId: workspace.sourceSheetId || '',
    sourceSheetTitle: workspace.sourceSheetTitle || '',
    tabs: hydratedTabs.map((t) => ({
      sheetId: t.sheetId,
      title: t.title,
      rowCount: t.rowCount,
      colCount: t.colCount,
    })),
  },
  tabs: hydratedTabs,
  system,
  persistedState,
};
}

/**
 * Fresh read of a single (system) table, bypassing the per-user runtime cache: device B must see what device A wrote a second ago.
 * @param {string} idToken @param {string} uid @param {string} title
 * @returns {Promise<{values: any[][], persistedState: Map<string, any>}>} empty matrix when the table does not exist yet
 */
export async function loadSingleTable(idToken, uid, title) {
  const tableId = toTableId(title);
  const persistedState = new Map();
  let doc = null;
  try {
    doc = await fsFetchJson(
      `${REST_BASE}/users/${encodeURIComponent(uid)}/tables/${encodeURIComponent(tableId)}`,
      idToken,
      { method: 'GET' },
      `getTable:${tableId}`
    );
  } catch (err) {
    if (err instanceof FirestoreApiError && err.status === 404) return { values: [], persistedState };
    throw err;
  }
  const tab = await hydrateTableDoc(idToken, uid, decodeDoc(doc));
  persistedState.set(tab.tableId, tab.persisted);
  return { values: tab.values, persistedState };
}

/**
 * Persist one or more Trainingscoach tables into Firestore with chunk-level diffing.
 * Always commits TableMeta documents before TableChunk documents so Pillar-1 Master Gate rules pass.
 *
 * @param {string} idToken
 * @param {string} uid
 * @param {Array<{ title: string, values: any[][] }>} tables
 * @param {Map<string, { exists: boolean, tableName: string, metaHash: string, chunkHashes: Map<number, string>, existingChunks: Set<number> }>} persistedState
 */
export async function saveTablesToFirestore(idToken, uid, tables, persistedState) {
  const metaWrites = [];
  const chunkWrites = [];
  const seenTableIds = new Set();
  let totalRows = 0;

  for (const tab of tables) {
    const payload = matrixToTablePayload(tab.title, tab.values);
    if (seenTableIds.has(payload.tableId)) continue;
    seenTableIds.add(payload.tableId);
    totalRows += payload.rowCount;
    const prev = persistedState.get(payload.tableId);
    const metaDocName = `${DOCS_ROOT}/users/${uid}/tables/${payload.tableId}`;

    if (!prev || !prev.exists) {
      metaWrites.push({
        update: {
          name: metaDocName,
          fields: encodeFields({
            ownerId: uid,
            tableName: payload.tableName,
            headers: payload.headers,
            rowCount: payload.rowCount,
            chunkCount: payload.chunkCount,
            chunkSize: payload.chunkSize,
          }),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
    } else if (prev.metaHash !== payload.metaHash) {
      metaWrites.push({
        update: {
          name: metaDocName,
          fields: encodeFields({
            tableName: payload.tableName,
            headers: payload.headers,
            rowCount: payload.rowCount,
            chunkCount: payload.chunkCount,
            chunkSize: payload.chunkSize,
          }),
        },
        updateMask: {
          fieldPaths: ['tableName', 'headers', 'rowCount', 'chunkCount', 'chunkSize'],
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      });
    }

    const prevChunks = prev?.existingChunks || new Set();
    const prevHashes = prev?.chunkHashes || new Map();
    const nextChunks = new Set();
    const nextHashes = new Map();

    for (const chunk of payload.chunks) {
      nextChunks.add(chunk.chunkIndex);
      nextHashes.set(chunk.chunkIndex, chunk.hash);
      const chunkDocName = `${DOCS_ROOT}/users/${uid}/tables/${payload.tableId}/chunks/${toChunkId(chunk.chunkIndex)}`;

      if (!prevChunks.has(chunk.chunkIndex)) {
        chunkWrites.push({
          update: {
            name: chunkDocName,
            fields: encodeFields({
              ownerId: uid,
              tableId: payload.tableId,
              chunkIndex: chunk.chunkIndex,
              rows: chunk.rows,
            }),
          },
          updateTransforms: [
            { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
            { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
          ],
        });
      } else if (prevHashes.get(chunk.chunkIndex) !== chunk.hash) {
        chunkWrites.push({
          update: {
            name: chunkDocName,
            fields: encodeFields({
              rows: chunk.rows,
            }),
          },
          updateMask: { fieldPaths: ['rows'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        });
      }
    }

    // Delete any trailing chunks that are no longer needed after row deletion / clear
    for (const oldIdx of prevChunks) {
      if (!nextChunks.has(oldIdx)) {
        chunkWrites.push({
          delete: `${DOCS_ROOT}/users/${uid}/tables/${payload.tableId}/chunks/${toChunkId(oldIdx)}`,
        });
      }
    }

    persistedState.set(payload.tableId, {
      exists: true,
      tableName: payload.tableName,
      metaHash: payload.metaHash,
      chunkHashes: nextHashes,
      existingChunks: nextChunks,
    });
  }

  // Commit TableMeta docs FIRST so parentTableOwned() passes for every chunk write.
  // Each batch is strictly bounded to <= MAX_RULE_SAFE_BATCH (8 writes = <= 16 rule lookups < 20 limit).
  if (metaWrites.length) {
    await commitWrites(idToken, metaWrites, MAX_RULE_SAFE_BATCH, 'writeTableMeta', 3);
  }
  if (chunkWrites.length) {
    await commitWrites(idToken, chunkWrites, MAX_RULE_SAFE_BATCH, 'writeTableChunks', 3);
  }

  return {
    metaWriteCount: metaWrites.length,
    chunkWriteCount: chunkWrites.length,
    totalRows,
  };
}

/**
 * Flush mutated tabs from an executed GAS runtime back to Firestore incrementally.
 * @param {string} idToken
 * @param {string} uid
 * @param {any} runtime
 * @param {any[]} mutations
 * @param {Map<string, any>} persistedState
 */
export async function flushRuntimeMutationsToFirestore(idToken, uid, runtime, mutations, persistedState) {
  if (!Array.isArray(mutations) || !mutations.length) return { metaWriteCount: 0, chunkWriteCount: 0 };
  const touchedTabs = new Set();
  for (const m of mutations) {
    if (m && m.tab) touchedTabs.add(String(m.tab));
  }
  if (!touchedTabs.size) return { metaWriteCount: 0, chunkWriteCount: 0 };

  const tablesToSave = [];
  for (const tabName of touchedTabs) {
    const sh = runtime.spreadsheet.getSheetByName(tabName);
    if (!sh) continue;
    const matrix = typeof sh._getRawMatrix === 'function' ? sh._getRawMatrix() : [];
    tablesToSave.push({ title: tabName, values: matrix });
  }
  return saveTablesToFirestore(idToken, uid, tablesToSave, persistedState);
}

/**
 * Ensure every schema tab from `webapp/schema/tabs.json` has all required columns
 * in memory (for one-time Google Sheet import or fresh Firestore initialization).
 * @param {Array<{ title: string, values: any[][] }>} tabs
 * @param {Array<{ tab: string, kind: string, columns?: Array<{ name: string }> }>} schemaTabs
 */
export function normalizeTabsWithSchema(tabs, schemaTabs) {
  const byName = new Map(tabs.map((t) => [t.title, { title: t.title, values: (t.values || []).map((r) => r.slice()) }]));

  for (const spec of schemaTabs || []) {
    if (spec.kind === 'U' || spec.kind === 'V' || !Array.isArray(spec.columns) || !spec.columns.length) continue;
    const existing = byName.get(spec.tab);
    if (!existing) {
      byName.set(spec.tab, {
        title: spec.tab,
        values: [spec.columns.map((c) => c.name)],
      });
      continue;
    }
    if (!existing.values.length) {
      existing.values.push(spec.columns.map((c) => c.name));
      continue;
    }
    const hdr = existing.values[0].map((c) => String(c ?? '').trim());
    const missing = spec.columns.map((c) => c.name).filter((name) => !hdr.includes(name));
    for (const colName of missing) {
      const revIdx = hdr.indexOf('Rev');
      if (revIdx >= 0) {
        hdr.splice(revIdx, 0, colName);
        existing.values[0].splice(revIdx, 0, colName);
        for (let i = 1; i < existing.values.length; i++) {
          while (existing.values[i].length < revIdx) existing.values[i].push('');
          existing.values[i].splice(revIdx, 0, '');
        }
      } else {
        hdr.push(colName);
        existing.values[0].push(colName);
      }
    }
  }

  return Array.from(byName.values());
}

/**
 * Build a clean default Trainingscoach dataset for users starting fresh in Firestore without a Sheet.
 * Includes every schema tab from `tabs.json` plus required Config, MuscleGroups, RuleParams, Cycle, and Gyms rows.
 * @param {Array<{ tab: string, kind: string, columns?: Array<{ name: string }> }>} schemaTabs
 */
export function buildDefaultSeedTabs(schemaTabs) {
  const nowIso = new Date().toISOString();
  const todayIso = nowIso.slice(0, 10);
  const tabs = normalizeTabsWithSchema([], schemaTabs);
  const byName = new Map(tabs.map((t) => [t.title, t]));

  /** @param {string} tabName @param {Array<Record<string, any>>} objects */
  const appendObjects = (tabName, objects) => {
    const t = byName.get(tabName);
    if (!t || !t.values.length) return;
    const hdr = t.values[0];
    for (const obj of objects) {
      t.values.push(hdr.map((col) => (obj[col] !== undefined ? obj[col] : '')));
    }
  };

  appendObjects('Config', [
    { Key: 'plan.lower_muscles', Value: '["quads","hamstrings","glutes","calves"]', Type: 'json', Description: 'Unterkörper-Muskelgruppen für Split- und Tagesplanung', Updated_At: nowIso, Rev: 1 },
    { Key: 'outlook_enabled', Value: 'TRUE', Type: 'bool', Description: 'Ausblick-Planung aktivieren', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_budget_eur', Value: '20', Type: 'num', Description: 'Monatsbudget LLM in EUR', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_warn_pct', Value: '80', Type: 'num', Description: 'Warnschwelle LLM-Budget in Prozent', Updated_At: nowIso, Rev: 1 },
    { Key: 'usd_eur', Value: '0.92', Type: 'num', Description: 'USD-EUR Wechselkurs', Updated_At: nowIso, Rev: 1 },
    { Key: 'applog_retention_days', Value: '14', Type: 'int', Description: 'AppLog Aufbewahrungsdauer in Tagen', Updated_At: nowIso, Rev: 1 },
    { Key: 'ops_retention_days', Value: '60', Type: 'int', Description: 'OpsDedup Replay-Schutz in Tagen', Updated_At: nowIso, Rev: 1 },
    { Key: 'screens_retention_days', Value: '14', Type: 'int', Description: 'Screenshot-Aufbewahrung in Tagen', Updated_At: nowIso, Rev: 1 },
    { Key: 'time_cap_default_min', Value: '60', Type: 'int', Description: 'Standard-Zeitbudget in Minuten', Updated_At: nowIso, Rev: 1 },
    { Key: 'nl_budget_ms', Value: '6000', Type: 'int', Description: 'Sync-Budget NL-Aufruf in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'loadcheck_budget_ms', Value: '6000', Type: 'int', Description: 'Sync-Budget Last-Check in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_sync_budget_ms', Value: '8000', Type: 'int', Description: 'Default Sync-Budget LLM in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_job_budget_ms', Value: '200000', Type: 'int', Description: 'Default Job-Budget LLM in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_max_tries', Value: '3', Type: 'int', Description: 'Max. LLM-Versuche je Route', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_timeout_default_s', Value: '50', Type: 'int', Description: 'Standard-Timeout LLM in Sekunden', Updated_At: nowIso, Rev: 1 },
    { Key: 'gemini_base_url', Value: 'https://generativelanguage.googleapis.com/v1beta', Type: 'text', Description: 'Gemini API Basis-URL', Updated_At: nowIso, Rev: 1 },
    { Key: 'followup_poll_ms', Value: '3000', Type: 'int', Description: 'Client Poll-Intervall Folge-Jobs in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'followup_max_polls', Value: '60', Type: 'int', Description: 'Max. Polls Folge-Jobs', Updated_At: nowIso, Rev: 1 },
    { Key: 'screenshot_poll_ms', Value: '2000', Type: 'int', Description: 'Client Poll-Intervall Screenshots in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'screenshot_max_polls', Value: '100', Type: 'int', Description: 'Max. Polls Screenshots', Updated_At: nowIso, Rev: 1 },
    { Key: 'learning_mode', Value: 'shadow', Type: 'text', Description: 'Kontinuierliches Lernen: off|shadow|active', Updated_At: nowIso, Rev: 1 },
    { Key: 'chatlog_retention_days', Value: '90', Type: 'int', Description: 'ChatLog Aufbewahrung in Tagen', Updated_At: nowIso, Rev: 1 },
    { Key: 'research_enabled', Value: 'FALSE', Type: 'bool', Description: 'Monatliche Recherche aktiv', Updated_At: nowIso, Rev: 1 },
    { Key: 'research_day', Value: '1', Type: 'int', Description: 'Monatstag Recherche', Updated_At: nowIso, Rev: 1 },
    { Key: 'post_review_enabled', Value: 'TRUE', Type: 'bool', Description: 'Nach-Einheit-Review aktiv', Updated_At: nowIso, Rev: 1 },
    { Key: 'post_review_notify', Value: 'banner', Type: 'text', Description: 'Benachrichtigung Nach-Einheit-Review', Updated_At: nowIso, Rev: 1 },
    { Key: 'loadcheck_llm', Value: 'FALSE', Type: 'bool', Description: 'Last-Check KI-Erklärung', Updated_At: nowIso, Rev: 1 },
    { Key: 'llm_debug', Value: 'FALSE', Type: 'bool', Description: 'LLM-Debug-Logging', Updated_At: nowIso, Rev: 1 },
    { Key: 'review_reminder', Value: 'TRUE', Type: 'bool', Description: 'Wochenreview-Erinnerung', Updated_At: nowIso, Rev: 1 },
    { Key: 'week_start_day', Value: 'fri', Type: 'text', Description: 'Erster Tag der Trainingswoche für den automatischen Wochenplaner beim App-Start (mon|tue|wed|thu|fri|sat|sun)', Updated_At: nowIso, Rev: 1 },
    { Key: 'safety_keywords', Value: '{"stems_substring":["brustschmerz","herzrasen","atemnot"],"stems_boundary":["ohnmacht","schwindel","fieber"],"phrases":["kaum luft","stechen in der brust"]}', Type: 'json', Description: 'Sicherheits-Schlüsselwörter für das Safety-Gate', Updated_At: nowIso, Rev: 1 },
  ]);

  appendObjects('MuscleGroups', [
    { Muscle: 'Chest', Name_DE: 'Brust', Core: 'TRUE', Display_Order: 1, Rev: 1 },
    { Muscle: 'Back', Name_DE: 'Rücken', Core: 'TRUE', Display_Order: 2, Rev: 1 },
    { Muscle: 'Side Delts', Name_DE: 'Seitliche Schulter', Core: 'TRUE', Display_Order: 3, Rev: 1 },
    { Muscle: 'Rear Delts', Name_DE: 'Hintere Schulter', Core: 'TRUE', Display_Order: 4, Rev: 1 },
    { Muscle: 'Biceps', Name_DE: 'Bizeps', Core: 'TRUE', Display_Order: 5, Rev: 1 },
    { Muscle: 'Triceps', Name_DE: 'Trizeps', Core: 'TRUE', Display_Order: 6, Rev: 1 },
    { Muscle: 'Quads', Name_DE: 'Quadrizeps', Core: 'TRUE', Display_Order: 7, Rev: 1 },
    { Muscle: 'Hamstrings', Name_DE: 'Beinbeuger', Core: 'TRUE', Display_Order: 8, Rev: 1 },
    { Muscle: 'Glutes', Name_DE: 'Gesäß', Core: 'TRUE', Display_Order: 9, Rev: 1 },
    { Muscle: 'Calves', Name_DE: 'Waden', Core: 'TRUE', Display_Order: 10, Rev: 1 },
  ]);

  appendObjects('RuleParams', [
    { Param_ID: 'corridor.target.min', Scope: 'global', Value: 12, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'corridor.target.max', Scope: 'global', Value: 16, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'corridor.ok.min', Scope: 'global', Value: 10, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'corridor.ok.max', Scope: 'global', Value: 20, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'session.group_cap', Scope: 'global', Value: 11, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'cap.week.calves', Scope: 'global', Value: 8, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'hard_set.max_rir', Scope: 'global', Value: 4, Unit: 'rir', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'indirect.weight', Scope: 'global', Value: 0.5, Unit: 'ratio', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'weight.range.min', Scope: 'global', Value: -100, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'weight.range.max', Scope: 'global', Value: 500, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'backoff.pct.default', Scope: 'global', Value: 0.88, Unit: 'ratio', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'backoff.pct.deviation', Scope: 'global', Value: 0.85, Unit: 'ratio', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'top.reps.min', Scope: 'global', Value: 4, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'top.reps.max', Scope: 'global', Value: 6, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'backoff.reps.min', Scope: 'global', Value: 8, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'backoff.reps.max', Scope: 'global', Value: 10, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'backoff.sets', Scope: 'global', Value: 2, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'rir.multi.min', Scope: 'global', Value: 1, Unit: 'rir', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'rir.multi.max', Scope: 'global', Value: 2, Unit: 'rir', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'loadcheck.rir_margin', Scope: 'global', Value: 1, Unit: 'rir', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'inc.assisted', Scope: 'global', Value: 2.5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plate.step.default', Scope: 'global', Value: 2.5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.cap.weekday', Scope: 'global', Value: 60, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.cap.weekend', Scope: 'global', Value: 75, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.set_sec', Scope: 'global', Value: 45, Unit: 'sec', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.rest_sec', Scope: 'global', Value: 120, Unit: 'sec', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.setup_min', Scope: 'global', Value: 3, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
  ]);

  appendObjects('Cycle', [
    { Key: 'phase', Value: 'accumulation', Updated_At: nowIso, Rev: 1 },
    { Key: 'block_week', Value: '1', Updated_At: nowIso, Rev: 1 },
    { Key: 'block_start', Value: todayIso, Updated_At: nowIso, Rev: 1 },
    { Key: 'gate_state', Value: 'green', Updated_At: nowIso, Rev: 1 },
  ]);

  appendObjects('Gyms', [
    { Gym_ID: 'GYM_studio', Name: 'Hauptstudio', Equipment_Class: 'commercial', Has_Rack: 'TRUE', Brands: '', Quirks: '', Known_Devices: '', Active: 'TRUE', Rev: 1 },
  ]);

  return tabs;
}
