import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PIN_FILE, resolveFirebaseConfig } from './firebase_config.mjs';
import { EQUIPMENT_CATALOG_MARKER, catalogReviewSeedValues, equipmentCatalogSeedValues } from './catalog_seed.mjs';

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
export const LAZY_HYDRATE_TABLES = new Set(['AppLog', 'OpsDedup', 'LlmUsage', 'ChangeLog']);
/** @param {string} title */
export function isSystemTable(title) {
  return String(title || '').startsWith(SYSTEM_TABLE_PREFIX);
}
export const MAX_HEADERS = 80;
export const MAX_CHUNK_BYTES = 420_000; // Safe margin under Firestore's 1 MiB document limit after protobuf overhead
export const MAX_COMMIT_BYTES = 2_500_000; // Safe margin under Firestore's 10 MiB documents:commit request limit
// Old Security Rules (parentWorkspaceOwned/parentTableOwned) allow at most 20 exists()/get() calls per batched write; each
// TableMeta/TableChunk rule invoked exists() + get() (2 calls), so 8 writes = at most 16 calls <= 20. The current rules use no
// lookups, so batches can be large (fewer requests, same billed writes); commitWrites falls back to 8 while old rules are live.
export const MAX_RULE_SAFE_BATCH = 8;
export const MAX_FAST_BATCH = 200;
export const MAX_COMMIT_WRITES = 500; // Firestore limit per commit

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

/**
 * Run a structured query; also returns the server read time (the "as of" moment of the result, used as the next change-check cursor).
 * @param {string} idToken @param {string} parentPath @param {any} structuredQuery @param {string} [contextLabel]
 * @returns {Promise<{ docs: Array<{id: string, name: string, data: any}>, readTime: string }>}
 */
async function runQueryWithReadTime(idToken, parentPath, structuredQuery, contextLabel = 'runQuery') {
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
  const list = Array.isArray(rows) ? rows : [];
  const docs = list.filter((r) => r && r.document);
  noteFsUsage(contextLabel, Math.max(1, docs.length), 0); // an empty result is billed as one read
  const readTime = String(list.find((r) => r && r.readTime)?.readTime || '');
  return { docs: docs.map((r) => decodeDoc(r.document)), readTime };
}

/** @param {string} idToken @param {string} parentPath @param {any} structuredQuery @param {string} [contextLabel] */
async function runQuery(idToken, parentPath, structuredQuery, contextLabel = 'runQuery') {
  return (await runQueryWithReadTime(idToken, parentPath, structuredQuery, contextLabel)).docs;
}

/**
 * Partition writes into count- and byte-bounded batches (`<= batchSize` (max 500) writes and `<= MAX_COMMIT_BYTES`).
 * @param {any[]} writes
 * @param {number} [batchSize]
 * @returns {any[][]}
 */
export function partitionWriteBatches(writes, batchSize = MAX_RULE_SAFE_BATCH) {
  const effectiveLimit = Math.max(1, Math.min(Number(batchSize) || 1, MAX_COMMIT_WRITES));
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

// Large batches need rules without per-write get()/exists() (limit: 20 lookups per batch). Until those rules are deployed a large
// batch is refused with 403; the batch is then retried in rule-safe batches of 8 and later batches stay small for a while. A commit is
// atomic, so the refused batch wrote nothing; a genuine permission error fails again in the small batches and surfaces as before.
// The fallback lasts 30 min, then large batches are tried again (a single genuine 403 must not slow every write until restart).
let ruleSafeBatchesUntil = 0;
const RULE_SAFE_FALLBACK_MS = 30 * 60_000;

/** @param {number} [batchSize] */
function effectiveBatchSize(batchSize = MAX_FAST_BATCH) {
  return Date.now() < ruleSafeBatchesUntil ? Math.min(batchSize, MAX_RULE_SAFE_BATCH) : batchSize;
}

/** @param {any} write @returns {string} */
function writeTarget(write) {
  const name = String(write?.update?.name || write?.delete || '');
  const match = /\/tables\/([^/]+)(?:\/chunks\/([^/]+))?$/.exec(name);
  if (!match) return '';
  const operation = write?.delete ? 'delete' : (write?.updateTransforms || []).some((t) => t.fieldPath === 'createdAt') ? 'create' : 'update';
  return `${operation} ${match[1]}${match[2] ? `/${match[2]}` : ''}`;
}

/**
 * Commit Firestore writes in bounded batches with limited concurrency.
 * @param {string} idToken
 * @param {any[]} writes
 * @param {number} [batchSize]
 * @param {string} [contextLabel]
 * @param {number} [concurrency]
 * @param {((inputIndexes: number[]) => void) | null} [onBatch] called after each committed batch with the input indexes it held
 * @returns {Promise<any[]>} the WriteResult of each write, in input order (transformResults hold server timestamps)
 */
async function commitWrites(idToken, writes, batchSize = MAX_FAST_BATCH, contextLabel = 'commit', concurrency = 3, onBatch = null) {
  /** @type {any[]} */
  const results = new Array(writes.length).fill(null);
  if (!writes.length) return results;
  const indexed = writes.map((w, i) => ({ w, i }));
  /** @param {Array<{w: any, i: number}>} batch @param {string} label */
  const send = async (batch, label) => {
    let res;
    try {
      res = await fsFetchJson(
        COMMIT_URL,
        idToken,
        { method: 'POST', body: JSON.stringify({ writes: batch.map((x) => x.w) }) },
        label
      );
    } catch (err) {
      if (err instanceof FirestoreApiError && err.status === 403) {
        const targets = batch.map((x) => writeTarget(x.w)).filter(Boolean).slice(0, 3);
        if (targets.length) err.message += ` [${targets.join(', ')}]`;
      }
      throw err;
    }
    noteFsUsage(label, 0, batch.length);
    const wr = Array.isArray(res?.writeResults) ? res.writeResults : [];
    batch.forEach((x, k) => {
      results[x.i] = wr[k] || null;
    });
    if (onBatch) onBatch(batch.map((x) => x.i));
  };
  const batches = partitionWriteBatches(indexed, effectiveBatchSize(batchSize));
  await mapPool(batches, Math.max(1, concurrency), async (batch, idx) => {
    const label = `${contextLabel}#${idx + 1}/${batches.length}`;
    try {
      await send(batch, label);
    } catch (err) {
      if (!(err instanceof FirestoreApiError) || err.status !== 403 || batch.length <= MAX_RULE_SAFE_BATCH) throw err;
      if (Date.now() >= ruleSafeBatchesUntil) {
        console.warn('[Firestore] Großer Batch abgelehnt (alte Rules mit get()/exists()?): 30 min lang Batches zu 8.');
      }
      ruleSafeBatchesUntil = Date.now() + RULE_SAFE_FALLBACK_MS;
      const small = partitionWriteBatches(batch, MAX_RULE_SAFE_BATCH);
      for (let k = 0; k < small.length; k++) await send(small[k], `${label}.${k + 1}`);
    }
  });
  return results;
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
/**
 * Hash of a chunk's content. Only the cells count: older chunks also stored an absolute row number `r` (never read), which changed
 * for every row when rows were deleted at the top; ignoring it keeps unchanged chunks unchanged without a one-time rewrite.
 * @param {Array<{ c?: Record<string, any> }>} rows
 */
export function chunkHash(rows) {
  return crypto
    .createHash('sha1')
    .update(JSON.stringify((rows || []).map((x) => (x && typeof x.c === 'object' && x.c ? x.c : {}))))
    .digest('hex');
}

/**
 * Chunk layout to keep from the previous save, so rows keep their chunk: `start` = index of the first chunk, `sizes` = row count of
 * each leading chunk (all but the last old chunk; the last one and any appended rows are sliced normally after them).
 * @typedef {{ start: number, sizes: number[] }} ChunkLayout
 */

/** Above this first index the layout is dropped and chunks are renumbered from 0 (rules allow chunkIndex <= 1000). */
const MAX_LAYOUT_START = 500;
const MAX_CHUNK_INDEX = 1000;

/**
 * The layout for the next save from the persisted diff state, optionally after `headDeleted` data rows were removed at the top
 * (log retention): fully deleted leading chunks disappear, the first remaining one shrinks, every later chunk keeps its rows and
 * index, so only the first chunk is rewritten instead of every chunk.
 * @param {{ chunkSizes?: Map<number, number> } | undefined} prev @param {number} [headDeleted]
 * @returns {ChunkLayout | null}
 */
export function layoutFromPrevious(prev, headDeleted = 0) {
  const sizes = prev?.chunkSizes;
  if (!sizes || !sizes.size) return null;
  const order = [...sizes.entries()].filter((e) => e[1] > 0).sort((a, b) => a[0] - b[0]); // empty chunks carry no rows
  let k = Math.max(0, Math.floor(Number(headDeleted) || 0));
  while (order.length && k >= order[0][1]) {
    k -= order[0][1];
    order.shift();
  }
  if (!order.length) return null;
  order[0] = [order[0][0], order[0][1] - k];
  if (order[0][1] <= 0) order.shift();
  if (!order.length) return null;
  const start = order[0][0];
  if (start > MAX_LAYOUT_START) return null;
  // consecutive indices only (a gap means an unexpected state: fall back to plain slicing)
  for (let i = 1; i < order.length; i++) if (order[i][0] !== start + i) return null;
  return { start, sizes: order.slice(0, -1).map((e) => e[1]) };
}

/** @param {string} tabName @param {any[][]} matrix @param {ChunkLayout | null} [layout] */
export function matrixToTablePayload(tabName, matrix, layout = null) {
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

  /** @type {Array<{ chunkIndex: number, rows: Array<{ c: Record<string, any> }>, hash: string }>} */
  const chunks = [];
  /** @type {Array<{ c: Record<string, any> }>} */
  let currentRows = [];
  let currentBytes = 0;
  // Leading chunks follow the previous layout while it fits (same rows -> same chunk -> no write); it is dropped when the table
  // got shorter than the layout or a planned chunk would exceed the byte limit.
  let layoutSizes = layout ? layout.sizes.slice() : [];
  const layoutRows = layoutSizes.reduce((a, b) => a + b, 0);
  if (layoutRows > lastNonEmpty) layoutSizes = [];
  let nextIndex = layout ? layout.start : 0; // the start index stays even when the sizes no longer fit (no renumbering)

  const pushChunk = () => {
    if (!currentRows.length) return;
    chunks.push({ chunkIndex: nextIndex++, rows: currentRows, hash: chunkHash(currentRows) });
    currentRows = [];
    currentBytes = 0;
    if (layoutSizes.length) layoutSizes.shift();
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
    const encodedRow = { c: cells };
    const rowBytes = Buffer.byteLength(JSON.stringify(encodedRow), 'utf8') + 64;
    if (currentRows.length > 0) {
      const planned = layoutSizes.length ? layoutSizes[0] : 0;
      const tooBig = currentBytes + rowBytes > MAX_CHUNK_BYTES;
      if (planned && tooBig) layoutSizes = []; // a planned chunk outgrew the byte limit: plain slicing from here
      if (planned && !tooBig ? currentRows.length >= planned : currentRows.length >= CHUNK_SIZE || tooBig) pushChunk();
    }
    currentRows.push(encodedRow);
    currentBytes += rowBytes;
  }
  pushChunk();
  // The rules allow chunkIndex <= MAX_CHUNK_INDEX: a layout that started late and grew past it is renumbered from 0 (one rewrite).
  if (layout && chunks.length && chunks[chunks.length - 1].chunkIndex > MAX_CHUNK_INDEX) {
    return matrixToTablePayload(tabName, matrix, null);
  }

  const cleanName = String(tabName || '').trim().slice(0, 128) || 'Tab';
  const chunkIndexes = chunks.map((chunk) => chunk.chunkIndex);
  const metaHash = crypto
    .createHash('sha1')
    .update(JSON.stringify({ tableName: cleanName, headers, rowCount: trimmedData.length, chunkCount: chunks.length, chunkIndexes }))
    .digest('hex');

  return {
    tableId: toTableId(cleanName),
    tableName: cleanName,
    headers,
    rowCount: trimmedData.length,
    chunkCount: chunks.length,
    chunkIndexes,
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
 * @param {any} workspace
 * @param {{tabs?: any[]}|null} [snapshot]
 * @returns {boolean}
 */
export function workspaceHasUserData(workspace, snapshot = null) {
  return Boolean(Number(workspace?.tabCount || 0) > 0 || (snapshot?.tabs || []).length > 0);
}

export async function listWorkspaceTables(idToken, uid) {
  return runQuery(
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
      limit: 1000,
    },
    'checkWorkspaceTables'
  );
}

export function defaultSeedResumeConflict(seedTabs, tableDocs, snapshot) {
  const expected = new Map();
  for (const tab of seedTabs) {
    expected.set(toTableId(tab.title), { title: tab.title, values: storedMatrix(tab.title, tab.values) });
  }
  const docs = new Map((tableDocs || []).map((doc) => [doc.id, doc]));
  const tabs = new Map((snapshot?.tabs || []).map((tab) => [tab.tableId || toTableId(tab.title), tab]));
  if (Object.keys(snapshot?.system || {}).length) return true;
  for (const id of tabs.keys()) if (!docs.has(id)) return true;
  for (const [id, doc] of docs) {
    const exp = expected.get(id);
    const tab = tabs.get(id);
    if (!exp || !tab || String(doc.data?.tableName || id) !== exp.title) return true;
    if (Number(doc.data?.rowCount || 0) !== exp.values.length - 1) return true;
    const actual = Array.isArray(tab.values) ? tab.values : [];
    if (actual.length > exp.values.length) return true;
    for (let i = 0; i < actual.length; i++) {
      if (JSON.stringify(actual[i] || []) !== JSON.stringify(exp.values[i] || [])) return true;
    }
  }
  return false;
}

/**
 * Create or update the root workspace document `/users/{uid}` using server timestamps.
 * @param {string} idToken
 * @param {{ uid: string, email: string, name: string }} user
 * @param {{ sourceSheetId?: string, sourceSheetTitle?: string, tabCount: number, schemaVersion?: number, defaultSeedStartedAt?: string }} meta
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
      ...(meta.defaultSeedStartedAt !== undefined ? { defaultSeedStartedAt: String(meta.defaultSeedStartedAt).slice(0, 40) } : {}),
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

  const updateFields = {
    ...(meta.sourceSheetId !== undefined || meta.sourceSheetTitle !== undefined
      ? {
          sourceSheetId: String(meta.sourceSheetId ?? existing.sourceSheetId ?? '').slice(0, 128),
          sourceSheetTitle: String(meta.sourceSheetTitle ?? existing.sourceSheetTitle ?? '').slice(0, 200),
        }
      : {}),
    tabCount,
    schemaVersion,
    ...(meta.defaultSeedStartedAt !== undefined ? { defaultSeedStartedAt: String(meta.defaultSeedStartedAt).slice(0, 40) } : {}),
  };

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
 * @param {string} idToken @param {string} uid @param {{id: string, data: any}} tDoc @param {any} [previous]
 */
async function hydrateTableDoc(idToken, uid, tDoc, previous = null) {
  const t = tDoc.data;
  const tableId = tDoc.id;
  const chunkCount = Number(t.chunkCount || 0);
  const readChunks = async (sinceIso = '', label = 'listChunks') => {
    const filters = [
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
    ];
    if (sinceIso) {
      filters.push({
        fieldFilter: {
          field: { fieldPath: 'updatedAt' },
          op: 'GREATER_THAN',
          value: { timestampValue: sinceIso },
        },
      });
    }
    return runQuery(
      idToken,
      `users/${encodeURIComponent(uid)}/tables/${encodeURIComponent(tableId)}`,
      {
        from: [{ collectionId: 'chunks' }],
        where: { compositeFilter: { op: 'AND', filters } },
        limit: 1000,
      },
      `${label}:${tableId}`
    );
  };
  const parseChunk = (cDoc) => ({
    chunkIndex: Number(cDoc.data.chunkIndex || 0),
    rows: Array.isArray(cDoc.data.rows) ? cDoc.data.rows : [],
  });
  const declaredChunkIndexes = Array.isArray(t.chunkIndexes) ? t.chunkIndexes.map(Number) : null;
  const validDeclaredChunkIndexes =
    declaredChunkIndexes &&
    declaredChunkIndexes.length === chunkCount &&
    new Set(declaredChunkIndexes).size === declaredChunkIndexes.length &&
    declaredChunkIndexes.every((idx) => Number.isInteger(idx) && idx >= 0 && idx <= 1000);
  let parsedChunks = null;

  if (
    validDeclaredChunkIndexes &&
    previous?.chunks instanceof Map &&
    previous.chunks.size > 1 &&
    previous.chunkReadAt &&
    Number.isFinite(Date.parse(previous.chunkReadAt))
  ) {
    let changedDocs = [];
    if (declaredChunkIndexes.length) {
      try {
        changedDocs = await readChunks(String(previous.chunkReadAt), 'listChangedChunks');
      } catch (err) {
        if (![400, 412].includes(err?.status)) throw err;
        changedDocs = await readChunks();
      }
    }
    if (changedDocs.length < 1000) {
      const merged = new Map(previous.chunks);
      const declared = new Set(declaredChunkIndexes);
      for (const idx of merged.keys()) {
        if (!declared.has(idx)) merged.delete(idx);
      }
      for (const cDoc of changedDocs) {
        const chunk = parseChunk(cDoc);
        merged.set(chunk.chunkIndex, chunk);
      }
      const expected = declaredChunkIndexes.slice().sort((a, b) => a - b);
      if (merged.size === expected.length && expected.every((idx) => merged.has(idx))) {
        parsedChunks = expected.map((idx) => merged.get(idx));
      }
    }
  }

  if (!parsedChunks) {
    const chunkDocs = chunkCount > 0 ? await readChunks() : [];
    parsedChunks = chunkDocs.map(parseChunk);
  }

  const matrix = tableDocsToMatrix(
    { headers: Array.isArray(t.headers) ? t.headers : [], rowCount: Number(t.rowCount || 0) },
    parsedChunks
  );

  const chunkHashes = new Map();
  const existingChunks = new Set();
  /** @type {Map<number, number>} */
  const chunkSizes = new Map();
  for (const c of parsedChunks) {
    existingChunks.add(c.chunkIndex);
    chunkHashes.set(c.chunkIndex, chunkHash(c.rows));
    chunkSizes.set(c.chunkIndex, c.rows.length);
  }
  // metaHash with the stored layout, so chunkCount matches what the next save produces (no spurious meta write)
  const payload = matrixToTablePayload(String(t.tableName || tableId), matrix, layoutFromPrevious({ chunkSizes }));
  const chunkIndexes = parsedChunks.map((c) => c.chunkIndex).sort((a, b) => a - b);
  const persisted = {
    exists: true,
    tableName: String(t.tableName || tableId),
    metaHash: payload.metaHash,
    metaUpdatedAt: String(t.updatedAt || ''),
    chunkReadAt: String(t.updatedAt || ''),
    metaLayoutStored: Boolean(validDeclaredChunkIndexes),
    chunkHashes,
    existingChunks,
    chunkSizes,
    chunkIndexes,
    chunks: new Map(parsedChunks.length > 1 ? parsedChunks.map((c) => [c.chunkIndex, c]) : []),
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
export async function hydrateFirestoreWorkspace(idToken, uid, options = {}) {
  const readsBefore = fsUsage.reads;
  const startedMs = Date.now();
  try {
    return await hydrateFirestoreWorkspaceInner(idToken, uid, options);
  } finally {
    noteFsUsage('fullHydrate', 0, 0); // calls of this kind = number of full hydrates
    if (FS_USAGE_LOG) {
      console.log(`[fs-usage] full hydrate: reads=${fsUsage.reads - readsBefore} in ${Date.now() - startedMs} ms`);
    }
  }
}

/** @param {string} idToken @param {string} uid */
async function hydrateFirestoreWorkspaceInner(idToken, uid, options) {
  const workspace = await getWorkspaceDoc(idToken, uid);
  const lazyTables = options.lazyTables === undefined ? LAZY_HYDRATE_TABLES : new Set(options.lazyTables);
  if (!workspace) return null;

  // readTime = change-check cursor: every later write to a table bumps its meta `updatedAt` past this moment.
  const { docs: tableDocs, readTime: syncCursor } = await runQueryWithReadTime(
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
      syncCursor,
    };
}

/** @type {Map<string, { exists: true, tableName: string, metaHash: string, chunkHashes: Map<number, string>, existingChunks: Set<number> }>} */
const persistedState = new Map();

const hydratedTabs = await mapPool(tableDocs, 8, async (tDoc) => {
  const title = String(tDoc.data?.tableName || tDoc.id);
  if (!isSystemTable(title) && lazyTables.has(title)) {
    const headers = Array.isArray(tDoc.data.headers) ? tDoc.data.headers.map((h) => String(h ?? '')) : [];
    return {
      sheetId: 0,
      tableId: tDoc.id,
      title,
      values: headers.length ? [headers] : [],
      rowCount: Math.max(1000, Number(tDoc.data.rowCount || 0) + 51),
      colCount: Math.max(26, headers.length + 5),
      storedRowCount: Number(tDoc.data.rowCount || 0) + (headers.length ? 1 : 0),
      lazy: true,
      metaDoc: tDoc,
    };
  }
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
  syncCursor,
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
 * The matrix exactly as a hydrate would read it back after saving `values` (cells sanitized, trailing empties trimmed).
 * @param {string} title @param {any[][]} values
 */
export function storedMatrix(title, values) {
  const payload = matrixToTablePayload(title, values);
  return tableDocsToMatrix({ headers: payload.headers, rowCount: payload.rowCount }, payload.chunks);
}

/**
 * Change check: table meta docs whose `updatedAt` is after `sinceIso` (every write to a table bumps it, see saveTablesToFirestore).
 * Costs one read when nothing changed. Needs the composite index tables(ownerId ASC, updatedAt ASC) from firestore.indexes.json;
 * without it Firestore answers 400 FAILED_PRECONDITION and the caller falls back to the periodic full hydrate.
 * @param {string} idToken @param {string} uid @param {string} sinceIso
 * @returns {Promise<{ docs: Array<{id: string, name: string, data: any}>, readTime: string }>}
 */
export async function listChangedTables(idToken, uid, sinceIso) {
  return runQueryWithReadTime(
    idToken,
    `users/${encodeURIComponent(uid)}`,
    {
      from: [{ collectionId: 'tables' }],
      where: {
        compositeFilter: {
          op: 'AND',
          filters: [
            { fieldFilter: { field: { fieldPath: 'ownerId' }, op: 'EQUAL', value: { stringValue: uid } } },
            { fieldFilter: { field: { fieldPath: 'updatedAt' }, op: 'GREATER_THAN', value: { timestampValue: sinceIso } } },
          ],
        },
      },
      limit: 200,
    },
    'checkChangedTables'
  );
}

/**
 * Load one table from an already fetched meta doc (change check result): its chunks become a sheet matrix plus diff state.
 * @param {string} idToken @param {string} uid @param {{id: string, data: any}} tDoc @param {any} [previous]
 */
export async function loadTableFromMetaDoc(idToken, uid, tDoc, previous = null) {
  const tab = await hydrateTableDoc(idToken, uid, tDoc, previous);
  return { tableId: tab.tableId, title: tab.title, values: tab.values, persisted: tab.persisted };
}

/**
 * Like loadSingleTable, but returns `cached` unchanged (no chunk reads) when the table's meta `updatedAt` still matches it.
 * @param {string} idToken @param {string} uid @param {string} title
 * @param {{ values: any[][], persistedState: Map<string, any> } | null} cached
 * @param {string} [tableId] existing document ID, when it differs from the title-derived ID
 * @returns {Promise<{ values: any[][], persistedState: Map<string, any>, unchanged: boolean }>}
 */
export async function loadSingleTableIfChanged(idToken, uid, title, cached, tableId = toTableId(title)) {
  let doc = null;
  try {
    doc = await fsFetchJson(
      `${REST_BASE}/users/${encodeURIComponent(uid)}/tables/${encodeURIComponent(tableId)}`,
      idToken,
      { method: 'GET' },
      `getTable:${tableId}`
    );
  } catch (err) {
    if (err instanceof FirestoreApiError && err.status === 404) return { values: [], persistedState: new Map(), unchanged: false };
    throw err;
  }
  const meta = decodeDoc(doc);
  const known = cached?.persistedState.get(tableId)?.metaUpdatedAt;
  if (cached && known && known === String(meta.data.updatedAt || '')) {
    return { values: cached.values, persistedState: cached.persistedState, unchanged: true };
  }
  const tab = await hydrateTableDoc(idToken, uid, meta, cached?.persistedState.get(tableId) || null);
  return { values: tab.values, persistedState: new Map([[tab.tableId, tab.persisted]]), unchanged: false };
}

/**
 * Persist one or more Trainingscoach tables into Firestore with chunk-level diffing.
 * Always commits TableMeta documents before TableChunk documents so Pillar-1 Master Gate rules pass.
 *
 * @param {string} idToken
 * @param {string} uid
 * @param {Array<{ title: string, values: any[][], headDeleted?: number }>} tables  headDeleted: data rows removed at the top since the last save
 * @param {Map<string, { exists: boolean, tableName: string, metaHash: string, chunkHashes: Map<number, string>, existingChunks: Set<number>, chunkSizes?: Map<number, number>, metaUpdatedAt?: string, chunkReadAt?: string, chunkIndexes?: number[], metaLayoutStored?: boolean, chunks?: Map<number, any> }>} persistedState
 */
export async function saveTablesToFirestore(idToken, uid, tables, persistedState) {
  /** New TableMeta docs: committed first (old rules: parentTableOwned() needs the meta doc before its chunks). */
  const createWrites = [];
  /** New chunk docs: their create rule still looks up the parent (2 lookups each, max 20 per batch) -> rule-safe batches. */
  const chunkCreateWrites = [];
  /** @type {Array<{ tableId: string, chunkIndex: number, size: number }>} aligned with chunkCreateWrites */
  const chunkCreateInfo = [];
  /** @type {Array<{ tableId: string, tableName: string }>} aligned with createWrites */
  const createInfo = [];
  /** Chunk updates/deletes: no rule lookups -> large batches. */
  const chunkWrites = [];
  /** @type {Map<number, { tableId: string, chunkIndex: number }>} deletes by chunkWrites index */
  const chunkDeleteInfo = new Map();
  /** Updates/touches of existing TableMeta docs: committed LAST, so a reader that sees the new `updatedAt` also sees the new chunks. */
  const metaUpdateWrites = [];
  /** @type {Array<{ tableId: string, next: any, writeRef: { list: any[], idx: number, tIdx: number } | null }>} */
  const pending = [];
  const seenTableIds = new Set();
  let totalRows = 0;

  for (const tab of tables) {
    const prevForLayout = persistedState.get(toTableId(String(tab.title || '').trim().slice(0, 128) || 'Tab'));
    const payload = matrixToTablePayload(tab.title, tab.values, layoutFromPrevious(prevForLayout, tab.headDeleted));
    if (seenTableIds.has(payload.tableId)) continue;
    seenTableIds.add(payload.tableId);
    totalRows += payload.rowCount;
    const prev = persistedState.get(payload.tableId);
    const metaDocName = `${DOCS_ROOT}/users/${uid}/tables/${payload.tableId}`;
    const chunkWritesBefore = chunkWrites.length + chunkCreateWrites.length;

    const prevChunks = prev?.existingChunks || new Set();
    const prevHashes = prev?.chunkHashes || new Map();
    const nextChunks = new Set();
    const nextHashes = new Map();
    /** @type {Map<number, number>} */
    const nextSizes = new Map();

    for (const chunk of payload.chunks) {
      nextChunks.add(chunk.chunkIndex);
      nextHashes.set(chunk.chunkIndex, chunk.hash);
      nextSizes.set(chunk.chunkIndex, chunk.rows.length);
      const chunkDocName = `${DOCS_ROOT}/users/${uid}/tables/${payload.tableId}/chunks/${toChunkId(chunk.chunkIndex)}`;

      if (!prevChunks.has(chunk.chunkIndex)) {
        chunkCreateWrites.push({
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
        chunkCreateInfo.push({ tableId: payload.tableId, chunkIndex: chunk.chunkIndex, size: chunk.rows.length });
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
        chunkDeleteInfo.set(chunkWrites.length, { tableId: payload.tableId, chunkIndex: oldIdx });
        chunkWrites.push({
          delete: `${DOCS_ROOT}/users/${uid}/tables/${payload.tableId}/chunks/${toChunkId(oldIdx)}`,
        });
      }
    }
    const chunksChanged = chunkWrites.length + chunkCreateWrites.length > chunkWritesBefore;

    /** @type {{ list: any[], idx: number, tIdx: number } | null} */
    let writeRef = null;
    if (!prev || !prev.exists) {
      createWrites.push({
        update: {
          name: metaDocName,
          fields: encodeFields({
            ownerId: uid,
            tableName: payload.tableName,
            headers: payload.headers,
            rowCount: payload.rowCount,
            chunkCount: payload.chunkCount,
            chunkIndexes: payload.chunkIndexes,
            chunkSize: payload.chunkSize,
          }),
        },
        updateTransforms: [
          { fieldPath: 'createdAt', setToServerValue: 'REQUEST_TIME' },
          { fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' },
        ],
      });
      createInfo.push({ tableId: payload.tableId, tableName: payload.tableName });
      writeRef = { list: createWrites, idx: createWrites.length - 1, tIdx: 1 };
      if (payload.chunks.length) {
        // The create is committed before its chunks (old rules need the parent): touch the meta again after them, so another
        // instance that saw the bare create reloads the table once the rows are there.
        metaUpdateWrites.push({
          update: { name: metaDocName, fields: encodeFields({ tableName: payload.tableName }) },
          updateMask: { fieldPaths: ['tableName'] },
          updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
        });
        writeRef = { list: metaUpdateWrites, idx: metaUpdateWrites.length - 1, tIdx: 0 };
      }
    } else if (
      prev.metaHash !== payload.metaHash ||
      !prev.metaLayoutStored ||
      !Array.isArray(prev.chunkIndexes) ||
      prev.chunkIndexes.length !== payload.chunkIndexes.length ||
      prev.chunkIndexes.some((idx, i) => idx !== payload.chunkIndexes[i])
    ) {
      metaUpdateWrites.push({
        update: {
          name: metaDocName,
          fields: encodeFields({
            tableName: payload.tableName,
            headers: payload.headers,
            rowCount: payload.rowCount,
            chunkCount: payload.chunkCount,
            chunkIndexes: payload.chunkIndexes,
            chunkSize: payload.chunkSize,
          }),
        },
        updateMask: {
          fieldPaths: ['tableName', 'headers', 'rowCount', 'chunkCount', 'chunkIndexes', 'chunkSize'],
        },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      });
      writeRef = { list: metaUpdateWrites, idx: metaUpdateWrites.length - 1, tIdx: 0 };
    } else if (chunksChanged) {
      // Touch: only `updatedAt` changes (tableName is rewritten with its own value), so the change check
      // (tables with updatedAt > cursor) also sees row edits that leave rowCount/headers unchanged.
      metaUpdateWrites.push({
        update: { name: metaDocName, fields: encodeFields({ tableName: payload.tableName }) },
        updateMask: { fieldPaths: ['tableName'] },
        updateTransforms: [{ fieldPath: 'updatedAt', setToServerValue: 'REQUEST_TIME' }],
      });
      writeRef = { list: metaUpdateWrites, idx: metaUpdateWrites.length - 1, tIdx: 0 };
    }

    if (writeRef) {
      pending.push({
        tableId: payload.tableId,
        writeRef,
        next: {
          exists: true,
          tableName: payload.tableName,
          metaHash: payload.metaHash,
          metaLayoutStored: true,
          chunkHashes: nextHashes,
          existingChunks: nextChunks,
          chunkSizes: nextSizes,
          chunkIndexes: payload.chunkIndexes,
          chunks: new Map(payload.chunks.length > 1 ? payload.chunks.map((chunk) => [chunk.chunkIndex, chunk]) : []),
          metaUpdatedAt: prev?.metaUpdatedAt || '',
          chunkReadAt: prev?.chunkReadAt || '',
        },
      });
    }
  }

  // The full diff state is only advanced after every commit succeeded: after a failure the old state makes the next save rewrite
  // the affected chunks (idempotent) instead of trusting writes that never landed. Creates are the exception: a doc that exists
  // must never be "created" again (the update rule refuses a new createdAt), so each committed create batch is recorded at once,
  // with an empty hash/metaHash that forces a plain update of that doc on the retry. Create stages run one batch at a time.
  const createResults = await commitWrites(idToken, createWrites, MAX_RULE_SAFE_BATCH, 'createTableMeta', 1, (idxs) => {
    for (const i of idxs) {
      const info = createInfo[i];
      if (persistedState.get(info.tableId)?.exists) continue;
      persistedState.set(info.tableId, {
        exists: true,
        tableName: info.tableName,
        metaHash: '',
        chunkHashes: new Map(),
        existingChunks: new Set(),
        chunkSizes: new Map(),
        metaUpdatedAt: '',
      });
    }
  });
  await commitWrites(idToken, chunkCreateWrites, MAX_RULE_SAFE_BATCH, 'createTableChunks', 1, (idxs) => {
    for (const i of idxs) {
      const info = chunkCreateInfo[i];
      const cur = persistedState.get(info.tableId);
      if (!cur) continue;
      persistedState.set(info.tableId, {
        ...cur,
        chunkHashes: new Map(cur.chunkHashes).set(info.chunkIndex, ''),
        existingChunks: new Set(cur.existingChunks).add(info.chunkIndex),
        chunkSizes: new Map(cur.chunkSizes || []).set(info.chunkIndex, info.size),
      });
    }
  });
  await commitWrites(idToken, chunkWrites, MAX_FAST_BATCH, 'writeTableChunks', 3, (idxs) => {
    for (const i of idxs) {
      const info = chunkDeleteInfo.get(i);
      if (!info) continue;
      const cur = persistedState.get(info.tableId);
      if (!cur) continue;
      const next = {
        ...cur,
        chunkHashes: new Map(cur.chunkHashes),
        existingChunks: new Set(cur.existingChunks),
        chunkSizes: new Map(cur.chunkSizes || []),
        chunkIndexes: Array.isArray(cur.chunkIndexes) ? cur.chunkIndexes.slice() : cur.chunkIndexes,
        chunks: cur.chunks instanceof Map ? new Map(cur.chunks) : cur.chunks,
      };
      next.chunkHashes.delete(info.chunkIndex);
      next.existingChunks.delete(info.chunkIndex);
      next.chunkSizes.delete(info.chunkIndex);
      if (Array.isArray(next.chunkIndexes)) next.chunkIndexes = next.chunkIndexes.filter((idx) => idx !== info.chunkIndex);
      if (next.chunks instanceof Map) next.chunks.delete(info.chunkIndex);
      persistedState.set(info.tableId, next);
    }
  });
  const updateResults = await commitWrites(idToken, metaUpdateWrites, MAX_FAST_BATCH, 'writeTableMeta', 3);

  for (const p of pending) {
    const results = p.writeRef.list === createWrites ? createResults : updateResults;
    const tr = results[p.writeRef.idx]?.transformResults?.[p.writeRef.tIdx];
    p.next.metaUpdatedAt = String(tr?.timestampValue || results[p.writeRef.idx]?.updateTime || p.next.metaUpdatedAt || '');
    persistedState.set(p.tableId, p.next);
  }

  return {
    metaWriteCount: createWrites.length + metaUpdateWrites.length,
    chunkWriteCount: chunkWrites.length + chunkCreateWrites.length,
    totalRows,
  };
}

/**
 * Data rows removed at the top of a table in this flush (log retention deletes the oldest rows from row 2 on), or 0 when the
 * table had any other structural change (delete elsewhere, clear): then the previous layout is kept without a shift.
 * @param {any[]} mutations @param {string} tabName
 */
export function headDeletedRows(mutations, tabName) {
  let k = 0;
  for (const m of mutations) {
    if (!m || m.tab !== tabName) continue;
    if (m.op === 'deleteRows') {
      if (Number(m.startRow) !== 2) return 0;
      k += Math.max(0, Number(m.howMany) || 0);
    } else if (m.op === 'clearSheet') {
      return 0;
    }
  }
  return k;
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
    tablesToSave.push({ title: tabName, values: matrix, headDeleted: headDeletedRows(mutations, tabName) });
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
 * @param {string} [nowIso]
 */
export function buildDefaultSeedTabs(schemaTabs, nowIso = new Date().toISOString()) {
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
    { Key: EQUIPMENT_CATALOG_MARKER, Value: '1', Type: 'text', Description: 'Einmaliger EquipmentCatalog-Standardseed', Updated_At: nowIso, Rev: 1 },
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
    { Key: 'plan.review_budget_ms', Value: '25000', Type: 'int', Description: 'Zeitbudget für die KI-Planprüfung in ms', Updated_At: nowIso, Rev: 1 },
    { Key: 'plan.revision_budget_ms', Value: '90000', Type: 'int', Description: 'Zeitbudget für die KI-Planüberarbeitung (AG-02) in ms', Updated_At: nowIso, Rev: 1 },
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
    { Param_ID: 'plan.max_sets', Scope: 'global', Value: 4, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plan.default_rep_min', Scope: 'global', Value: 8, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plan.default_rep_max', Scope: 'global', Value: 12, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plan.default_rest_sec', Scope: 'global', Value: 120, Unit: 'sec', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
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
    { Param_ID: 'loadcheck.step_pct', Scope: 'global', Value: 8, Unit: '%', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'inc.assisted', Scope: 'global', Value: 2.5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'inc.top.lower.min', Scope: 'global', Value: 2.5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'inc.top.lower.max', Scope: 'global', Value: 5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'inc.top.upper', Scope: 'global', Value: 2.5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plate.step.default', Scope: 'global', Value: 2.5, Unit: 'kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.cap.weekday', Scope: 'global', Value: 60, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.cap.weekend', Scope: 'global', Value: 75, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'time.util.min_ratio', Scope: 'global', Value: 0.85, Unit: 'ratio', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'est.multi.min', Scope: 'global', Value: 3.75, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'est.iso.min', Scope: 'global', Value: 2, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'est.superset_round.min', Scope: 'global', Value: 3.75, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'est.overhead.min', Scope: 'global', Value: 8, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'deload.load.pct', Scope: 'global', Value: 0.2, Unit: 'ratio', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'deload.reps.add.min', Scope: 'global', Value: 3, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'deload.reps.add.max', Scope: 'global', Value: 5, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'deload.reps.cap', Scope: 'global', Value: 15, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'deload.sleep_drop_min', Scope: 'global', Value: 30, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'e1rm.max_reps_rir', Scope: 'global', Value: 6, Unit: 'reps', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plateau.weeks', Scope: 'global', Value: 3, Unit: 'weeks', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'plateau.tol_pct', Scope: 'global', Value: 2, Unit: '%', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'week.replan.load_sets', Scope: 'global', Value: 2, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'week.replan.time_min', Scope: 'global', Value: 15, Unit: 'min', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'learning.rpe_mod.sets', Scope: 'global', Value: 1, Unit: 'sets', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'learning.rpe_mod.weeks', Scope: 'global', Value: 3, Unit: 'weeks', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'learning.rpe_mod.threshold', Scope: 'global', Value: 9, Unit: 'rpe', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'learning.rpe_mod.min_sessions', Scope: 'global', Value: 2, Unit: 'sessions', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'nutrition.protein_g_per_kg.min', Scope: 'global', Value: 1.6, Unit: 'g/kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'nutrition.protein_g_per_kg.max', Scope: 'global', Value: 2.2, Unit: 'g/kg', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'nutrition.surplus_kcal.min', Scope: 'global', Value: 200, Unit: 'kcal', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
    { Param_ID: 'nutrition.surplus_kcal.max', Scope: 'global', Value: 500, Unit: 'kcal', Principle_ID: '', Valid_From: todayIso, Status: 'active', Rev: 1 },
  ]);

  appendObjects('Preferences', [
    {
      Rule_ID: 'PREF_calf_legpress',
      Priority: 'soft',
      Scope_Type: 'superset',
      Scope_Value: '',
      Rule_Type: 'pairing',
      Rule_Json: '{"pair":["calf raise","leg press"]}',
      Text_DE: 'Wadenheben und Beinpresse als Supersatz paaren',
      Stated_On: todayIso,
      Source: 'app',
      Active: 'TRUE',
      Supersedes: '',
      Rev: 1,
    },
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

  for (const tabName of ['Exercises', 'ExerciseMuscle', 'ExerciseAlias']) {
    const tab = byName.get(tabName);
    if (tab) tab.values = catalogReviewSeedValues(schemaTabs, tabName, nowIso, tab.values[0] || []);
  }
  const equipmentCatalog = byName.get('EquipmentCatalog');
  if (equipmentCatalog) equipmentCatalog.values = equipmentCatalogSeedValues(schemaTabs, equipmentCatalog.values[0] || []);

  return tabs;
}
