import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleDist } from './webapp/build.mjs';
import { SYSTEM_PROPS_TABLE, createGasRuntimeFromSnapshot } from './gas_runtime.mjs';
import {
  FirestoreApiError,
  PROJECT_ID,
  buildDefaultSeedTabs,
  defaultSeedResumeConflict,
  flushRuntimeMutationsToFirestore,
  fsUsageStats,
  getWorkspaceDoc,
  hydrateFirestoreWorkspace,
  isSystemTable,
  listChangedTables,
  listWorkspaceTables,
  loadSingleTableIfChanged,
  loadTableFromMetaDoc,
  normalizeTabsWithSchema,
  saveTablesToFirestore,
  storedMatrix,
  upsertWorkspaceDoc,
  workspaceHasUserData,
} from './firestore_store.mjs';
import {
  GoogleApiError,
  collectHealthSyncDriveTree,
  extractSpreadsheetId,
  findScreensDriveFolder,
  getSpreadsheetMeta,
  hydrateSpreadsheet,
  listDriveFolderFiles,
  searchDriveFolders,
  searchSpreadsheets,
  trashDriveFile,
} from './sheets_sync.mjs';
import { prefetchCatalogResponses } from './catalog_http.mjs';
import { verifyFirebaseIdToken } from './firebase_auth.mjs';
import { createWorkspaceCache } from './workspace_cache.mjs';
import { lazyTablesForRpc } from './rpc_lazy_tables.mjs';
import { CLIENT_STATE_TABLE, applyStatePut, parseStateMatrix, publicEntry, stateToMatrix } from './client_state.mjs';
import { EQUIPMENT_CATALOG_MARKER, applyEquipmentCatalogSeed } from './catalog_seed.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';

const dist = assembleDist();
const distByName = new Map(dist.files.map((f) => [f.name, f.content]));
const schemaJson = JSON.parse(fs.readFileSync(path.join(ROOT, 'webapp', 'schema', 'tabs.json'), 'utf8'));
const schemaTabs = schemaJson.tabs || [];
const schemaVersion = Number(schemaJson.schema_v) || 1;

// Per-user Firestore-hydrated runtime cache (change check instead of periodic full re-read, workspace_cache.mjs) + serial queue
const workspaceCache = createWorkspaceCache({
  hydrate: hydrateFirestoreWorkspace,
  listChanged: listChangedTables,
  loadTableFromMetaDoc,
  loadTableFresh: loadSingleTableIfChanged,
  saveTables: saveTablesToFirestore,
  createRuntime: (snapshot, ownerEmail) => createGasRuntimeFromSnapshot(dist.files, snapshot, ownerEmail),
  isSystemTable,
  systemPropsTable: SYSTEM_PROPS_TABLE,
  notInitialized: () =>
    new FirestoreApiError(
      404,
      'Noch keine Firestore-Datenbank eingerichtet. Bitte zuerst aus einem Google Sheet importieren oder neu starten.'
    ),
});
/** @type {Map<string, Promise<any>>} */
const userQueues = new Map();

function extractBearerToken(req) {
  const auth = String(req.headers.authorization || '').trim();
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  return m ? m[1].trim() : '';
}

// The signature is checked here, not only by Firestore: between change checks an RPC is answered from the cached runtime without
// any Firestore call, so an unverified token would read another user's cached data (tests/firebase_auth_test.mjs).
async function requireFirebaseAuth(req, res) {
  const idToken = extractBearerToken(req);
  if (!idToken) {
    res.status(401).json({ error: 'Nicht angemeldet. Bitte mit Google anmelden.' });
    return null;
  }
  let user = null;
  try {
    user = await verifyFirebaseIdToken(idToken, { projectId: PROJECT_ID });
  } catch (err) {
    console.error('[Auth] Token-Prüfung nicht möglich:', err instanceof Error ? err.message : String(err));
    res.status(503).json({ error: 'Anmeldung kann gerade nicht geprüft werden. Bitte gleich noch einmal versuchen.' });
    return null;
  }
  if (!user) {
    res.status(401).json({ error: 'Ungültiges Firebase-Token. Bitte erneut anmelden.' });
    return null;
  }
  if (!user.emailVerified) {
    res.status(403).json({ error: 'E-Mail-Adresse ist nicht verifiziert.' });
    return null;
  }
  if (!enforceApiRateLimit(res, `uid:${user.uid}`, API_RATE_MAX_PER_UID)) {
    return null;
  }
  return { idToken, user };
}

function sendError(res, err) {
  if (err instanceof GoogleApiError) {
    return res.status(err.status).json({ error: err.message, errorScope: 'google' });
  }
  if (err instanceof FirestoreApiError) {
    return res.status(err.status).json({ error: err.message, errorScope: 'firestore' });
  }
  console.error('[Server Error]', err);
  return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
}

function countTotalRows(tabs) {
  return (tabs || []).reduce((sum, t) => sum + Math.max(0, (t.values?.length || 0) - 1), 0);
}

/** @param {string} uid @param {string} idToken @param {string} ownerEmail @param {boolean} [forceRefresh] @param {string[] | null} [requiredTables] */
async function hydrateOrReuseUser(uid, idToken, ownerEmail, forceRefresh = false, requiredTables = null) {
  await workspaceCache.get(uid, idToken, ownerEmail, { force: forceRefresh });
  return workspaceCache.ensureTables(uid, idToken, requiredTables);
}

/**
 * After a bulk save (seed / import) build the runtime from what was just written instead of reading the whole workspace again.
 * Falls back to a full hydrate when there was no workspace before (no change-check cursor yet).
 * @param {{ idToken: string, user: { uid: string, email: string } }} auth
 * @param {any} before snapshot read before the save (null = fresh workspace)
 * @param {Array<{ title: string, values: any[][] }>} written
 * @param {Map<string, any>} persistedState diff state advanced by saveTablesToFirestore
 * @param {{ sourceSheetId?: string, sourceSheetTitle?: string }} source
 */
function adoptAfterBulkSave(auth, before, written, persistedState, source) {
  const ownerEmail = auth.user.email || 'coach@local.dev';
  if (!before || !before.syncCursor) return hydrateOrReuseUser(auth.user.uid, auth.idToken, ownerEmail, true);
  const byTitle = new Map(before.tabs.map((/** @type {any} */ t) => [t.title, t]));
  for (const t of written) {
    if (isSystemTable(t.title)) continue;
    // round-trip through the storage format, so the runtime holds exactly what a hydrate would read back (sanitized cells)
    byTitle.set(t.title, { title: t.title, values: storedMatrix(t.title, t.values) });
  }
  const tabs = [...byTitle.values()].map((t, idx) => ({
    ...t,
    sheetId: idx + 1,
    rowCount: Math.max(1000, t.values.length + 50),
    colCount: Math.max(26, (t.values[0]?.length || 0) + 5),
  }));
  const sourceSheetTitle = source.sourceSheetTitle ?? before.meta.sourceSheetTitle ?? '';
  const snapshot = {
    ...before,
    meta: {
      ...before.meta,
      title: sourceSheetTitle ? `Firestore (${sourceSheetTitle})` : 'Trainingscoach Firestore',
      sourceSheetId: source.sourceSheetId ?? before.meta.sourceSheetId ?? '',
      sourceSheetTitle,
      tabs: tabs.map((t) => ({ sheetId: t.sheetId, title: t.title, rowCount: t.rowCount, colCount: t.colCount })),
    },
    tabs,
    persistedState,
  };
  return workspaceCache.adopt(auth.user.uid, snapshot, ownerEmail);
}

function enqueueForUser(uid, task) {
  const prev = userQueues.get(uid) || Promise.resolve();
  const next = prev.then(task, task);
  const settled = next.catch(() => {});
  userQueues.set(uid, settled);
  settled.finally(() => {
    if (userQueues.get(uid) === settled) {
      userQueues.delete(uid);
    }
  });
  return next;
}

async function flushEntryMutations(auth, entry, mutations) {
  const propsMatrix =
    typeof entry.runtime.drainScriptPropsChange === 'function' ? entry.runtime.drainScriptPropsChange() : null;
  if ((!mutations || !mutations.length) && !propsMatrix) return;
  try {
    if (mutations && mutations.length) {
      await flushRuntimeMutationsToFirestore(
        auth.idToken,
        auth.user.uid,
        entry.runtime,
        mutations,
        entry.persistedState
      );
    }
    if (propsMatrix) {
      // Script Properties (LLM keys/base URLs, import watermarks) live in the _sys_props system table.
      await saveTablesToFirestore(
        auth.idToken,
        auth.user.uid,
        [{ title: SYSTEM_PROPS_TABLE, values: propsMatrix }],
        entry.persistedState
      );
    }
    if ((mutations || []).some((m) => m && m.op === 'insertSheet')) {
      await upsertWorkspaceDoc(auth.idToken, auth.user, {
        tabCount: entry.runtime.spreadsheet.getSheets().length,
        schemaVersion,
      });
    }
    workspaceCache.touch(auth.user.uid);
  } catch (writeErr) {
    // Keep the edits and save them again instead of re-reading the whole workspace on every call while the error persists:
    // touched tables before the next request, Script Properties with the next flush.
    if (propsMatrix && typeof entry.runtime.markScriptPropsDirty === 'function') entry.runtime.markScriptPropsDirty();
    else if (propsMatrix) workspaceCache.evict(auth.user.uid);
    workspaceCache.markUnsaved(auth.user.uid, new Set((mutations || []).filter((m) => m && m.tab).map((m) => String(m.tab))));
    throw writeErr;
  }
}

function readConfigValue(runtime, key) {
  const sh = runtime.spreadsheet.getSheetByName('Config');
  if (!sh || sh.getLastRow() < 2) return '';
  const values = sh.getDataRange().getValues();
  const header = (values[0] || []).map((c) => String(c || '').trim());
  const keyIdx = header.indexOf('Key');
  const valIdx = header.indexOf('Value');
  if (keyIdx < 0 || valIdx < 0) return '';
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][keyIdx] || '').trim() === key) {
      return String(values[i][valIdx] ?? '').trim();
    }
  }
  return '';
}

function upsertConfigValue(runtime, key, value, description = '') {
  const sh = runtime.spreadsheet.getSheetByName('Config');
  if (!sh) return;
  const values = sh.getLastRow() > 0 ? sh.getDataRange().getValues() : [];
  const header = (values[0] || []).map((c) => String(c || '').trim());
  const keyIdx = header.indexOf('Key');
  const valIdx = header.indexOf('Value');
  if (keyIdx < 0 || valIdx < 0) return;
  const cleanVal = String(value ?? '').trim();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][keyIdx] || '').trim() === key) {
      if (String(values[i][valIdx] ?? '').trim() !== cleanVal) {
        sh.getRange(i + 1, valIdx + 1).setValue(cleanVal);
      }
      return;
    }
  }
  const row = header.map((h) => {
    if (h === 'Key') return key;
    if (h === 'Value') return cleanVal;
    if (h === 'Type') return 'text';
    if (h === 'Description') return description;
    return '';
  });
  sh.appendRow(row);
}

function scheduleBackgroundJobDrain(auth) {
  enqueueForUser(auth.user.uid, async () => {
    const entry = await hydrateOrReuseUser(
      auth.user.uid,
      auth.idToken,
      auth.user.email || 'coach@local.dev',
      false
    );
    const gas = entry.runtime.context;
    const ss = entry.runtime.spreadsheet;
    if (typeof gas.ApiJobs_hasPending_ === 'function' && !gas.ApiJobs_hasPending_(ss)) {
      return;
    }
    entry.runtime.drainMutations();
    if (typeof gas.ApiJobs_drain_ === 'function') {
      gas.ApiJobs_drain_(5);
    } else if (typeof gas.jobsTick_ === 'function') {
      gas.jobsTick_();
    }
    const mutations = entry.runtime.drainMutations();
    await flushEntryMutations(auth, entry, mutations);
  }).catch((err) => {
    console.warn('[On-Demand Jobs Drain]', err instanceof Error ? err.message : String(err));
  });
}

function renderIndex(query) {
  const raw = distByName.get('Index.html') || '';
  // Deep-link whitelisting (matches ApiCore.deepLink without needing a live DB yet)
  const allowedTabs = new Set(['heute', 'koerper', 'woche', 'ausblick', 'einst', 'trigger', 'llm', 'gyms', 'regeln', 'param', 'prinz', 'konfig', 'daten']);
  const allowedViews = new Set(['woche', 'tabelle', 'verlauf', 'trend']);
  const deepObj = {};
  if (query?.tab && allowedTabs.has(String(query.tab))) deepObj.tab = String(query.tab);
  if (query?.view && allowedViews.has(String(query.view))) deepObj.view = String(query.view);
  if (query?.period && /^(4w|8w|12w|all)$/.test(String(query.period))) deepObj.period = String(query.period);
  const deepJson = JSON.stringify(deepObj).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  let html = raw
    .replace(/<\?!=\s*include_\('([^']+)'\)\s*\?>/g, (_match, name) => {
      const key = name.endsWith('.html') ? name : `${name}.html`;
      return distByName.get(key) || '';
    })
    .replace(/<\?!=\s*typeof deep === "undefined" \? "\{\}" : deep\s*\?>/g, deepJson);

  html = html.replace(
    '<title>Trainingscoach</title>',
    '<title>Trainingscoach</title>\n' +
      '<meta name="description" content="Hypertrophie- und Krafttrainings-Webapp mit Firebase-Firestore-Datenbank, Tagesplanung, Trainings-Runner, Wochenvolumen, Körper-Tracking und Ausblick.">\n' +
      '<meta property="og:title" content="Trainingscoach">\n' +
      '<meta property="og:description" content="Hypertrophie- und Krafttrainings-Webapp mit Firebase-Firestore-Datenbank.">\n' +
      '<link rel="manifest" href="/manifest.json">\n' +
      '<meta name="theme-color" content="#101418">\n' +
      '<meta name="mobile-web-app-capable" content="yes">\n' +
      '<meta name="apple-mobile-web-app-capable" content="yes">\n' +
      '<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">\n' +
      '<meta name="apple-mobile-web-app-title" content="Coach">\n' +
      '<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n' +
      '<link rel="icon" type="image/svg+xml" href="/icon.svg">\n' +
      '<style>body.ws-gated main, body.ws-gated #flow-nav, body.ws-gated #flow-menu-btn { visibility: hidden; pointer-events: none; }</style>'
  );
  html = html.replace('<body>', '<body class="ws-gated">');

  // Wrap Trainingscoach's main boot IIFE so it runs ONLY after Firebase Auth & Firestore workspace readiness.
  const bootMarker = "<script>\n(function () {\n  'use strict';\n  var BUILD_ID =";
  const bootIdx = html.lastIndexOf(bootMarker);
  if (bootIdx >= 0) {
    const before = html.slice(0, bootIdx);
    let bootBlock = html.slice(bootIdx);
    bootBlock = bootBlock.replace(
      "<script>\n(function () {\n  'use strict';\n  var BUILD_ID =",
      "<script>\nwindow.__TC_BOOT_APP__ = function () {\n(function () {\n  'use strict';\n  var BUILD_ID ="
    );
    bootBlock = bootBlock.replace(
      '  bootstrap();\n  renderStatus();',
      '  window.__TC_REBOOTSTRAP__ = function () { bootstrap(); };\n  bootstrap();\n  renderStatus();'
    );
    bootBlock = bootBlock.replace(/\}\)\(\);\s*<\/script>/, '})();\n};\n</script>');
    html = before + bootBlock;
  }

  let wsVer = dist.buildId;
  try {
    wsVer = String(Math.floor(fs.statSync(path.join(ROOT, 'public', 'workspace_client.js')).mtimeMs));
  } catch {
    // fallback to buildId
  }
  const wsScriptTag = `<script type="module" src="/workspace_client.js?v=${encodeURIComponent(wsVer)}"></script>\n`;
  const firstScript = html.indexOf('<script>');
  if (firstScript >= 0) {
    html = html.slice(0, firstScript) + wsScriptTag + html.slice(firstScript);
  } else {
    html = html.replace('</body>', `${wsScriptTag}</body>`);
  }
  return html;
}

const app = express();
// Cloud Run terminates TLS behind a single reverse proxy hop; trust that hop so req.ip reflects the real client IP.
app.set('trust proxy', 1);
app.use(express.json({ limit: '15mb' }));
app.use(
  express.static(path.join(ROOT, 'public'), {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('workspace_client.js')) {
        res.setHeader('Cache-Control', 'no-store');
      } else if (filePath.endsWith('sw.js')) {
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Service-Worker-Allowed', '/');
      } else if (filePath.endsWith('manifest.json')) {
        res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache');
      }
    },
  })
);

app.get('/health', (_req, res) => {
  res.json({ ok: true, storage: 'firestore', buildId: dist.buildId, rulesHash: dist.rulesHash });
});

// Sliding-window API rate limiter (protects Firestore against runaway client loops / scripts without extra Cloud Functions or DB reads).
// Authenticated requests are bucketed by verified Firebase UID (in requireFirebaseAuth) so users behind a shared proxy/NAT never
// throttle each other; a coarser pre-auth IP bucket guards unauthenticated floods.
const API_RATE_WINDOW_MS = 60_000;
const API_RATE_MAX_PER_UID = 120;
const API_RATE_MAX_PER_IP = 300;
/** @type {Map<string, { count: number, resetAt: number }>} */
const apiRateBuckets = new Map();

function enforceApiRateLimit(res, key, maxRequests) {
  const now = Date.now();
  let bucket = apiRateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { count: 0, resetAt: now + API_RATE_WINDOW_MS };
    apiRateBuckets.set(key, bucket);
    if (apiRateBuckets.size > 500) {
      for (const [k, b] of apiRateBuckets) {
        if (now >= b.resetAt) apiRateBuckets.delete(k);
      }
    }
  }
  bucket.count += 1;
  if (bucket.count > maxRequests) {
    const retryAfterSec = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res.status(429).json({
      error: `Zu viele Anfragen (Schutz vor Endlosschleifen). Bitte in ${retryAfterSec} s erneut versuchen.`,
    });
    return false;
  }
  return true;
}

app.use('/api', (req, res, next) => {
  const ipKey = `ip:${String(req.ip || req.socket?.remoteAddress || 'unknown')}`;
  if (!enforceApiRateLimit(res, ipKey, API_RATE_MAX_PER_IP)) return;
  return next();
});

// Check Firestore workspace initialization status (0 Firestore reads when the user's cache is warm)
app.get('/api/db/status', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    const cached = workspaceCache.peek(auth.user.uid);
    if (cached) {
      const sheets = cached.runtime.spreadsheet.getSheets().map((/** @type {any} */ sh) => {
        const lazy = cached.lazyTables?.get(sh.getName());
        if (lazy && !lazy.loaded) return { rowCount: Math.max(0, lazy.storedRowCount - 1) };
        const values = typeof sh._getRawMatrix === 'function' ? sh._getRawMatrix() : [];
        return { rowCount: Math.max(0, values.length - 1) };
      });
      return res.json({
        initialized: true,
        tabCount: sheets.length,
        totalRows: sheets.reduce((sum, sheet) => sum + sheet.rowCount, 0),
        syncedAt: cached.syncedAt,
        fromCache: true,
      });
    }
    const workspace = await getWorkspaceDoc(auth.idToken, auth.user.uid);
    if (!workspace || Number(workspace.tabCount || 0) <= 0) {
      return res.json({ initialized: false, workspace: workspace || null });
    }
    return res.json({
      initialized: true,
      workspace,
      tabCount: Number(workspace.tabCount || 0),
      totalRows: null,
      syncedAt: workspace.updatedAt || new Date().toISOString(),
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Firestore reads/writes this server process made since it started (billing diagnosis; rule lookups not included).
app.get('/api/db/usage', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  return res.json(fsUsageStats());
});

// Force a fresh re-hydration of the active user's Firestore database
app.post('/api/db/sync', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    const entry = await enqueueForUser(auth.user.uid, () =>
      hydrateOrReuseUser(auth.user.uid, auth.idToken, auth.user.email || 'coach@local.dev', true)
    );
    const tabs = entry.runtime.spreadsheet.getSheets().map((sh) => ({
      title: sh.getName(),
      values: typeof sh._getRawMatrix === 'function' ? sh._getRawMatrix() : [],
    }));
    return res.json({
      ok: true,
      title: entry.meta.title,
      tabCount: tabs.length,
      totalRows: countTotalRows(tabs),
      sourceSheetTitle: entry.meta.sourceSheetTitle || '',
      syncedAt: entry.syncedAt,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Initialize a brand-new Firestore database from webapp/schema/tabs.json defaults (no Sheet required)
app.post('/api/db/seed-default', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    const summary = await enqueueForUser(auth.user.uid, async () => {
      const existingWorkspace = await getWorkspaceDoc(auth.idToken, auth.user.uid);
      const pendingSeedAt = String(existingWorkspace?.defaultSeedStartedAt || '');
      const resuming = Boolean(pendingSeedAt) && Number(existingWorkspace?.tabCount || 0) === 0 && Number.isFinite(Date.parse(pendingSeedAt));
      const seedStartedAt = resuming ? pendingSeedAt : new Date().toISOString();
      const seedTabs = buildDefaultSeedTabs(schemaTabs, seedStartedAt);
      if (!resuming && workspaceHasUserData(existingWorkspace)) {
        throw new FirestoreApiError(409, 'Die Firestore-Datenbank ist bereits initialisiert. Der Standard-Seed würde vorhandene Daten überschreiben.');
      }
      const existingTables = await listWorkspaceTables(auth.idToken, auth.user.uid);
      if (!resuming && existingTables.length) {
        throw new FirestoreApiError(409, 'Die Firestore-Datenbank enthält bereits Tabellen. Der Standard-Seed wurde nicht ausgeführt.');
      }
      const existingSnap = await hydrateFirestoreWorkspace(auth.idToken, auth.user.uid, { lazyTables: [] });
      if (!resuming && workspaceHasUserData(existingWorkspace, existingSnap)) {
        throw new FirestoreApiError(409, 'Die Firestore-Datenbank enthält bereits Tabellen. Der Standard-Seed wurde nicht ausgeführt.');
      }
      if (resuming && defaultSeedResumeConflict(seedTabs, existingTables, existingSnap)) {
        throw new FirestoreApiError(409, 'Der unvollständige Standard-Seed wurde zwischenzeitlich verändert. Die vorhandenen Daten wurden nicht überschrieben.');
      }
      await upsertWorkspaceDoc(auth.idToken, auth.user, {
        sourceSheetId: '',
        sourceSheetTitle: '',
        tabCount: 0,
        schemaVersion,
        defaultSeedStartedAt: seedStartedAt,
      });
      const persistedState = existingSnap?.persistedState || new Map();
      const writeRes = await saveTablesToFirestore(auth.idToken, auth.user.uid, seedTabs, persistedState);
      await upsertWorkspaceDoc(auth.idToken, auth.user, {
        sourceSheetId: '',
        sourceSheetTitle: '',
        tabCount: seedTabs.length,
        schemaVersion,
        defaultSeedStartedAt: '',
      });
      const entry = await adoptAfterBulkSave(auth, existingSnap, seedTabs, persistedState, {
        sourceSheetId: '',
        sourceSheetTitle: '',
      });
      return {
        initialized: true,
        tabCount: seedTabs.length,
        totalRows: writeRes.totalRows,
        title: entry.meta.title,
        syncedAt: entry.syncedAt,
      };
    });
    return res.json(summary);
  } catch (err) {
    if (!(err instanceof FirestoreApiError && err.status === 409)) workspaceCache.evict(auth.user.uid);
    return sendError(res, err);
  }
});

// Export the user's entire Firestore workspace as a JSON backup snapshot
app.get('/api/db/export', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    // From the (change-checked, fresh to the second) runtime cache instead of re-reading every chunk.
    const out = await enqueueForUser(auth.user.uid, async () => {
      const entry = await workspaceCache.get(auth.user.uid, auth.idToken, auth.user.email || 'coach@local.dev', {
        maxStaleMs: 0,
      });
      await workspaceCache.ensureTables(auth.user.uid, auth.idToken, null);
      return {
        sourceSheetTitle: entry.meta.sourceSheetTitle || '',
        tables: entry.runtime.spreadsheet.getSheets().map((/** @type {any} */ sh) => {
          // as stored (trailing blank rows trimmed, cells sanitized), so rowCount matches the database
          const values = storedMatrix(sh.getName(), typeof sh._getRawMatrix === 'function' ? sh._getRawMatrix() : []);
          return { tableName: sh.getName(), rowCount: Math.max(0, values.length - 1), values };
        }),
      };
    });
    return res.json({
      exportedAt: new Date().toISOString(),
      storageMode: 'firestore',
      schemaVersion,
      ...out,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Optional one-time Google Sheet search (googleAccessToken passed in POST JSON body — never X-Google-* headers which GFE strips)
app.post('/api/db/sheet/search', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const googleToken = String(req.body?.googleAccessToken || '').trim();
  if (!googleToken) {
    return res.status(401).json({
      error: 'Google-Drive-Leseberechtigung fehlt für den Import.',
      errorScope: 'google',
    });
  }
  try {
    const files = await searchSpreadsheets(googleToken, String(req.body?.query || ''));
    return res.json({ files });
  } catch (err) {
    return sendError(res, err);
  }
});

// Optional one-time Google Sheet metadata lookup by URL or ID
app.post('/api/db/sheet/meta', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const googleToken = String(req.body?.googleAccessToken || '').trim();
  if (!googleToken) {
    return res.status(401).json({
      error: 'Google-Sheets-Leseberechtigung fehlt für den Import.',
      errorScope: 'google',
    });
  }
  const id = extractSpreadsheetId(String(req.body?.input || ''));
  if (!id) return res.status(400).json({ error: 'Ungültige Google-Sheet-URL oder Spreadsheet-ID.' });
  try {
    const meta = await getSpreadsheetMeta(googleToken, id);
    return res.json({
      spreadsheetId: meta.spreadsheetId,
      title: meta.title,
      webViewLink: meta.webViewLink,
      tabCount: meta.tabs.length,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// One-time migration: read an existing Google Sheet and persist all tabs into Firestore
app.post('/api/db/import-sheet', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const googleToken = String(req.body?.googleAccessToken || '').trim();
  if (!googleToken) {
    return res.status(401).json({
      error: 'Google-Sheets-Leseberechtigung fehlt für den Import.',
      errorScope: 'google',
    });
  }
  const sourceId = extractSpreadsheetId(String(req.body?.sourceId || ''));
  const applySchema = req.body?.applySchema !== false;
  if (!sourceId) {
    return res.status(400).json({ error: 'Quell-Spreadsheet-ID fehlt oder ist ungültig.' });
  }

  try {
    const summary = await enqueueForUser(auth.user.uid, async () => {
      const sheetSnap = await hydrateSpreadsheet(googleToken, sourceId);
      const rawTabs = sheetSnap.tabs.map((t) => ({ title: t.title, values: t.values }));
      const finalTabs = applySchema ? normalizeTabsWithSchema(rawTabs, schemaTabs) : rawTabs;

      const existingWorkspace = await getWorkspaceDoc(auth.idToken, auth.user.uid);
      if (!existingWorkspace) {
        // Create root workspace with tabCount: 0 first so parentWorkspaceOwned() passes without marking a partial import complete
        await upsertWorkspaceDoc(auth.idToken, auth.user, {
          sourceSheetId: sheetSnap.meta.spreadsheetId,
          sourceSheetTitle: sheetSnap.meta.title,
          tabCount: 0,
          schemaVersion,
        });
      }

      const existingFs = await hydrateFirestoreWorkspace(auth.idToken, auth.user.uid, { lazyTables: [] });
      const persistedState = existingFs?.persistedState || new Map();
      const writeRes = await saveTablesToFirestore(auth.idToken, auth.user.uid, finalTabs, persistedState);

      // Finalize workspace metadata only after every table & chunk succeeded
      await upsertWorkspaceDoc(auth.idToken, auth.user, {
        sourceSheetId: sheetSnap.meta.spreadsheetId,
        sourceSheetTitle: sheetSnap.meta.title,
        tabCount: finalTabs.length,
        schemaVersion,
      });

      const entry = await adoptAfterBulkSave(auth, existingFs, finalTabs, persistedState, {
        sourceSheetId: sheetSnap.meta.spreadsheetId,
        sourceSheetTitle: sheetSnap.meta.title,
      });
      return {
        initialized: true,
        sourceId: sheetSnap.meta.spreadsheetId,
        sourceTitle: sheetSnap.meta.title,
        tabCount: finalTabs.length,
        totalRows: writeRes.totalRows,
        metaWriteCount: writeRes.metaWriteCount,
        chunkWriteCount: writeRes.chunkWriteCount,
        importedTabs: finalTabs.map((t) => ({
          title: t.title,
          rows: Math.max(0, (t.values || []).length - 1),
        })),
        syncedAt: entry.syncedAt,
      };
    });
    return res.json(summary);
  } catch (err) {
    workspaceCache.evict(auth.user.uid);
    return sendError(res, err);
  }
});

// App-Start background maintenance hooks:
// 1. logRetentionTick (every App Start, non-blocking from client)
// 2. ApiJobs_weekPlanRun_("catchup"): on Config.week_start_day, or later in the week when no job of this week exists yet
// 3. jobsTick_ (on-demand drain if pending jobs exist)
app.post('/api/db/startup-hooks', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    const report = await enqueueForUser(auth.user.uid, async () => {
      const entry = await hydrateOrReuseUser(
        auth.user.uid,
        auth.idToken,
        auth.user.email || 'coach@local.dev',
        false
      );
      const gas = entry.runtime.context;
      const ss = entry.runtime.spreadsheet;
      entry.runtime.drainMutations();

      const equipmentCatalog = applyEquipmentCatalogSeed(entry.runtime, schemaTabs);
      if (equipmentCatalog.seed) {
        const seedMutations = entry.runtime.drainMutations();
        await flushEntryMutations(auth, entry, seedMutations);
      }
      if (equipmentCatalog.mark) {
        upsertConfigValue(entry.runtime, EQUIPMENT_CATALOG_MARKER, '1', 'Einmaliger EquipmentCatalog-Standardseed');
      }

      let logRetention = { ran: false };
      try {
        if (typeof gas.ApiRetention_logRun_ === 'function') {
          logRetention = { ran: true, ...(gas.ApiRetention_logRun_(false) || {}) };
        } else if (typeof gas.logRetentionTick === 'function') {
          gas.logRetentionTick();
          logRetention = { ran: true };
        }
      } catch (e) {
        logRetention = { ran: false, error: e instanceof Error ? e.message : String(e) };
      } finally {
        try {
          if (typeof gas.Api_flushErrorLog_ === 'function') gas.Api_flushErrorLog_();
        } catch {
          // ignore
        }
      }

      let weekPlan = { triggered: false };
      try {
        if (typeof gas.ApiJobs_weekPlanRun_ === 'function') {
          weekPlan = gas.ApiJobs_weekPlanRun_('catchup') || { triggered: false };
        } else if (typeof gas.weekPlanTick_ === 'function') {
          weekPlan = gas.weekPlanTick_() || { triggered: false };
        }
      } catch (e) {
        weekPlan = { triggered: false, error: e instanceof Error ? e.message : String(e) };
      }

      let jobs = { processed: 0, ran: false };
      try {
        const hasPending = typeof gas.ApiJobs_hasPending_ === 'function' ? gas.ApiJobs_hasPending_(ss) : false;
        if (hasPending) {
          if (typeof gas.ApiJobs_drain_ === 'function') {
            jobs = { ran: true, ...(gas.ApiJobs_drain_(5) || {}) };
          } else if (typeof gas.jobsTick_ === 'function') {
            jobs = { ran: true, ...(gas.jobsTick_() || {}) };
          }
        }
      } catch (e) {
        jobs = { ran: false, error: e instanceof Error ? e.message : String(e) };
      }

      const mutations = entry.runtime.drainMutations();
      await flushEntryMutations(auth, entry, mutations);
      return { ok: true, equipmentCatalog, logRetention, weekPlan, jobs };
    });
    return res.json(report);
  } catch (err) {
    return sendError(res, err);
  }
});

// Search Google Drive folders for on-demand Health Sync CSV import
app.post('/api/db/drive/folders', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const googleToken = String(req.body?.googleAccessToken || '').trim();
  if (!googleToken) {
    return res.status(401).json({
      error: 'Google-Drive-Leseberechtigung fehlt.',
      errorScope: 'google',
    });
  }
  try {
    const [folders, savedFolderId] = await Promise.all([
      searchDriveFolders(googleToken, String(req.body?.query || '')),
      enqueueForUser(auth.user.uid, async () => {
        const entry = await hydrateOrReuseUser(
          auth.user.uid,
          auth.idToken,
          auth.user.email || 'coach@local.dev',
          false
        );
        return readConfigValue(entry.runtime, 'healthsync_drive_folder_id');
      }).catch(() => ''),
    ]);
    return res.json({ folders, savedFolderId });
  } catch (err) {
    return sendError(res, err);
  }
});

// Manual on-demand Health Sync Drive CSV import (replaces scheduled ApiDriveImport_run_ trigger)
app.post('/api/db/drive-import', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const googleToken = String(req.body?.googleAccessToken || '').trim();
  if (!googleToken) {
    return res.status(401).json({
      error: 'Google-Drive-Leseberechtigung fehlt für den Health-Sync-Import.',
      errorScope: 'google',
    });
  }
  const requestedFolderId = String(req.body?.folderId || '').trim();
  // Körper-tab button: explicit day list (like the health_sync job); the menu dialog sends daysBack.
  let days = null;
  if (req.body?.days !== undefined) {
    const raw = Array.isArray(req.body.days) ? req.body.days.map((d) => String(d)) : [];
    if (!raw.length || raw.length > 62 || raw.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d + 'T00:00:00Z')))) {
      return res.status(400).json({ error: 'Ungültige Tagesliste für den Health-Sync-Import.' });
    }
    days = raw;
  }

  try {
    const entryPre = await enqueueForUser(auth.user.uid, () =>
      hydrateOrReuseUser(auth.user.uid, auth.idToken, auth.user.email || 'coach@local.dev', false)
    );
    if (days) {
      // Same rules as the health_sync job (real calendar days, not in the future, deduped, sorted).
      const pre = entryPre.runtime.context;
      const norm = pre.HealthSyncCore.normalizeDays(days, pre.ApiJobs_todayIso_());
      if (!norm.ok) return res.status(400).json({ error: 'Ungültige Tagesliste: ' + String(norm.msg || '') });
      days = Array.from(norm.days, String);
    }
    const daysBack = days
      ? Math.max(2, Math.min(90, Math.ceil((Date.now() - Date.parse(days[0] + 'T00:00:00Z')) / 86400000) + 2))
      : Math.max(1, Math.min(90, Number(req.body?.daysBack) || 2));
    const folderId = requestedFolderId || readConfigValue(entryPre.runtime, 'healthsync_drive_folder_id');
    if (!folderId || !/^[A-Za-z0-9_-]{5,128}$/.test(folderId)) {
      return res.status(400).json({ error: 'Bitte einen gültigen Health-Sync-Ordner in Google Drive auswählen.' });
    }

    const driveTree = await collectHealthSyncDriveTree(googleToken, folderId, daysBack);

    const summary = await enqueueForUser(auth.user.uid, async () => {
      const entry = await hydrateOrReuseUser(
        auth.user.uid,
        auth.idToken,
        auth.user.email || 'coach@local.dev',
        false
      );
      const gas = entry.runtime.context;
      entry.runtime.drainMutations();
      entry.runtime.mountDriveTree(driveTree.root);
      entry.runtime.setScriptProperty('HEALTHSYNC_DRIVE_FOLDER_ID', folderId);
      try {
        upsertConfigValue(
          entry.runtime,
          'healthsync_drive_folder_id',
          folderId,
          'Google-Drive-Ordner-ID für manuellen Health-Sync-CSV-Import'
        );
        // runExclusive_ directly: ApiDriveImport_run_ would queue a job on a busy lease, and a job has no Drive under Node.
        let out;
        try {
          out =
            gas.ApiDriveImport_runExclusive_(
              days ? { runId: 'drive-days-' + Date.now(), days } : { runId: 'drive-' + Date.now(), daysBack }
            ) || {};
        } catch (e) {
          // The day-list path has no own try/catch: keep the summary shape and still flush what was written.
          out = { error: String(e instanceof Error ? e.message : e).slice(0, 200) };
        }
        if (out.deferred && !out.error) out.error = 'Health Sync läuft bereits – bitte in ein paar Minuten erneut versuchen.';
        const mutations = entry.runtime.drainMutations();
        await flushEntryMutations(auth, entry, mutations);
        return {
          ok: !out.error,
          days: days || undefined,
          result: !out.error && gas.HealthSyncCore ? gas.HealthSyncCore.jobResult(out) : undefined,
          finishedAt: new Date().toISOString(),
          folderId,
          folderName: driveTree.root.name,
          daysBack,
          files: Number(out.files || 0),
          folders: Number(out.folders || 0),
          ops: Number(out.ops || 0),
          processed: Number(out.processed || 0),
          held: Number(out.held || 0),
          skippedDecided: Number(out.skippedDecided || 0),
          truncated: Boolean(driveTree.truncated),
          error: out.error || '',
        };
      } finally {
        entry.runtime.resetDriveMount();
      }
    });
    return res.json(summary);
  } catch (err) {
    return sendError(res, err);
  }
});

// Manual on-demand Drive screens/ retention (dry-run preview + confirmed trash only)
app.post('/api/db/screens-retention', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const googleToken = String(req.body?.googleAccessToken || '').trim();
  if (!googleToken) {
    return res.status(401).json({
      error: 'Google-Drive-Berechtigung fehlt für die Screenshot-Bereinigung.',
      errorScope: 'google',
    });
  }
  const dryRun = req.body?.dryRun !== false;
  const requestedFolderId = String(req.body?.folderId || '').trim();
  if (requestedFolderId && !/^[A-Za-z0-9_-]{5,128}$/.test(requestedFolderId)) {
    return res.status(400).json({ error: 'Ungültige Google-Drive-Ordner-ID.' });
  }
  const confirmedIds = Array.isArray(req.body?.confirmedFileIds)
    ? req.body.confirmedFileIds.map((x) => String(x || '').trim()).filter((x) => /^[A-Za-z0-9_-]{5,128}$/.test(x))
    : [];

  try {
    const entryPre = await enqueueForUser(auth.user.uid, () =>
      hydrateOrReuseUser(auth.user.uid, auth.idToken, auth.user.email || 'coach@local.dev', false)
    );
    const savedScreensFolderId = requestedFolderId || readConfigValue(entryPre.runtime, 'screens_folder_id');
    const folder = await findScreensDriveFolder(googleToken, savedScreensFolderId);
    const listed = await listDriveFolderFiles(googleToken, folder.id, 2000);
    const fileById = new Map(listed.files.map((f) => [f.id, f]));

    const evalRes = await enqueueForUser(auth.user.uid, async () => {
      const entry = await hydrateOrReuseUser(
        auth.user.uid,
        auth.idToken,
        auth.user.email || 'coach@local.dev',
        false
      );
      const gas = entry.runtime.context;
      entry.runtime.drainMutations();
      entry.runtime.mountDriveTree({
        id: folder.id,
        name: folder.name,
        files: listed.files,
        folders: [],
      });
      entry.runtime.setScriptProperty('SCREENS_FOLDER_ID', folder.id);
      try {
        const preview = gas.ApiRetention_run_(true) || {};
        const mutations = entry.runtime.drainMutations();
        await flushEntryMutations(auth, entry, mutations);
        return preview;
      } finally {
        entry.runtime.resetDriveMount();
      }
    });

    if (evalRes.error) {
      return res.json({
        ok: false,
        dryRun,
        folderId: folder.id,
        folderName: folder.name,
        scanned: Number(evalRes.scanned || 0),
        due: Number(evalRes.due || 0),
        dueFiles: [],
        error: String(evalRes.error),
      });
    }

    const dueIds = Array.isArray(evalRes.dueIds) ? evalRes.dueIds : [];
    const dueFiles = dueIds.map((id) => {
      const meta = fileById.get(id);
      return {
        id,
        name: meta?.name || id,
        createdTime: meta?.createdTime || '',
      };
    });

    if (dryRun) {
      return res.json({
        ok: true,
        dryRun: true,
        folderId: folder.id,
        folderName: folder.name,
        scanned: Number(evalRes.scanned || listed.files.length),
        due: dueFiles.length,
        truncated: Boolean(evalRes.truncated || listed.truncated),
        dueFiles,
      });
    }

    if (!confirmedIds.length) {
      return res.status(400).json({ error: 'Keine bestätigten Dateien zum Verschieben in den Papierkorb angegeben.' });
    }
    const dueSet = new Set(dueIds);
    const toTrash = confirmedIds.filter((id) => dueSet.has(id));
    let trashed = 0;
    let failed = 0;
    for (const id of toTrash) {
      try {
        await trashDriveFile(googleToken, id);
        trashed++;
      } catch {
        failed++;
      }
    }

    await enqueueForUser(auth.user.uid, async () => {
      const entry = await hydrateOrReuseUser(
        auth.user.uid,
        auth.idToken,
        auth.user.email || 'coach@local.dev',
        false
      );
      const gas = entry.runtime.context;
      entry.runtime.drainMutations();
      if (typeof gas.Api_log_ === 'function') {
        const msg = `Aufbewahrung (manuell): ${Number(evalRes.scanned || listed.files.length)} Dateien, ${dueIds.length} abgelaufen, ${trashed} in den Papierkorb, ${failed} Fehler.`;
        gas.Api_log_(failed ? 'WARN' : 'INFO', 'screens_retention', msg, {
          scanned: Number(evalRes.scanned || listed.files.length),
          trashed,
          failed,
        });
      }
      const mutations = entry.runtime.drainMutations();
      await flushEntryMutations(auth, entry, mutations);
    });

    return res.json({
      ok: failed === 0,
      dryRun: false,
      folderId: folder.id,
      folderName: folder.name,
      scanned: Number(evalRes.scanned || listed.files.length),
      due: dueIds.length,
      trashed,
      failed,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// On-demand / manual model catalog sync persisted to Firestore ModelCatalog tab
app.post('/api/db/catalog-sync', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    const result = await enqueueForUser(auth.user.uid, async () => {
      const entry = await hydrateOrReuseUser(
        auth.user.uid,
        auth.idToken,
        auth.user.email || 'coach@local.dev',
        false
      );
      const gas = entry.runtime.context;
      const ss = entry.runtime.spreadsheet;
      const responses = await prefetchCatalogResponses(entry.runtime, { includeOpenRouter: true });
      entry.runtime.setHttpResponses(responses);
      entry.runtime.drainMutations();
      try {
        let out = gas.ApiCat_sync_(ss);
        if (out && !out.ok && out.code === 'NOT_CONFIGURED' && typeof gas.ApiCat_fetchSource_ === 'function') {
          const orRes = gas.ApiCat_fetchSource_('openrouter');
          if (orRes && orRes.ok && Array.isArray(orRes.models) && orRes.models.length) {
            const syncOr = gas.ApiCat_syncProviderModels_(ss, 'openrouter', orRes.models);
            if (syncOr && syncOr.ok) {
              out = {
                ok: true,
                source: 'openrouter',
                inserted: syncOr.inserted,
                updated: syncOr.updated,
                unchanged: syncOr.unchanged,
                currency: gas.ApiCat_usdEur_(ss) ? 'EUR' : 'USD',
                errors: ['Kein privater Provider-Key konfiguriert; öffentlicher OpenRouter-Katalog in Firestore gespeichert.'],
              };
            }
          }
        }
        const mutations = entry.runtime.drainMutations();
        await flushEntryMutations(auth, entry, mutations);
        return out;
      } finally {
        entry.runtime.clearHttpResponses();
      }
    });
    return res.json(result);
  } catch (err) {
    return sendError(res, err);
  }
});

// Device-independent client state (training session snapshot, readiness gate): reads reuse the fresh cache for 10 s (coalescing
// parallel runner+safety boot loads into 1 Firestore read); writes always check the table's meta doc in Firestore so cross-device
// conflict detection (Rev / 409) stays strict, and skip Firestore writes completely when the payload is unchanged.
const CLIENT_STATE_GET_TTL_MS = 10_000;
/** @type {Map<string, { values: any[][], persistedState: Map<string, any>, checkedAt: number }>} */
const clientStateCache = new Map();

/** @param {{ idToken: string, user: { uid: string } }} auth @param {{ maxStaleMs?: number }} [opts] */
async function loadClientState(auth, opts = {}) {
  const cached = clientStateCache.get(auth.user.uid) || null;
  const maxStaleMs = Number(opts.maxStaleMs || 0);
  if (cached && maxStaleMs > 0 && Date.now() - cached.checkedAt < maxStaleMs) {
    return cached;
  }
  const fresh = await loadSingleTableIfChanged(auth.idToken, auth.user.uid, CLIENT_STATE_TABLE, cached);
  const entry = { values: fresh.values, persistedState: fresh.persistedState, checkedAt: Date.now() };
  clientStateCache.set(auth.user.uid, entry);
  return entry;
}

app.get('/api/state', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  try {
    // not queued behind RPCs/job drains: a read is safe without the lock (validated within CLIENT_STATE_GET_TTL_MS)
    const { values } = await loadClientState(auth, { maxStaleMs: CLIENT_STATE_GET_TTL_MS });
    /** @type {Record<string, any>} */
    const items = {};
    for (const [k, e] of parseStateMatrix(values)) items[k] = publicEntry(e);
    return res.json({ items, serverTs: new Date().toISOString() });
  } catch (err) {
    return sendError(res, err);
  }
});

app.put('/api/state/:key', async (req, res) => {
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const key = String(req.params.key || '');
  try {
    const out = await enqueueForUser(auth.user.uid, async () => {
      const { values, persistedState } = await loadClientState(auth, { maxStaleMs: 0 });
      const map = parseStateMatrix(values);
      const r = applyStatePut(map, key, req.body || {}, new Date().toISOString());
      if (!r.ok || r.unchanged) return r;
      const nextValues = stateToMatrix(map);
      // a copy of the diff state: on a failed save the cache keeps the old one and the next call re-checks Firestore
      const nextState = new Map(persistedState);
      try {
        await saveTablesToFirestore(auth.idToken, auth.user.uid, [{ title: CLIENT_STATE_TABLE, values: nextValues }], nextState);
      } catch (err) {
        clientStateCache.delete(auth.user.uid);
        throw err;
      }
      clientStateCache.set(auth.user.uid, {
        values: storedMatrix(CLIENT_STATE_TABLE, nextValues),
        persistedState: nextState,
        checkedAt: Date.now(),
      });
      return r;
    });
    if (!out.ok) return res.status(out.status).json({ error: out.error, current: out.current || null });
    return res.json({ ok: true, entry: out.entry, unchanged: Boolean(out.unchanged) });
  } catch (err) {
    return sendError(res, err);
  }
});

// Live Firestore-backed Trainingscoach RPC endpoint
app.post('/api/rpc/:fn', async (req, res) => {
  const fnName = String(req.params.fn || '');
  if (!/^api_[A-Za-z0-9_]+$/.test(fnName)) {
    return res.status(404).json({ error: `Unbekannte API-Funktion: ${fnName}` });
  }
  const auth = await requireFirebaseAuth(req, res);
  if (!auth) return;
  const args = Array.isArray(req.body?.args) ? req.body.args : [];

  try {
    let shouldDrainJobs = false;
    const result = await enqueueForUser(auth.user.uid, async () => {
      const entry =
        (fnName === 'api_llmDebug' && workspaceCache.peek(auth.user.uid)) ||
        (await hydrateOrReuseUser(
          auth.user.uid,
          auth.idToken,
          auth.user.email || 'coach@local.dev',
          false,
          lazyTablesForRpc(fnName)
        ));
      const gas = entry.runtime.context;
      const ss = entry.runtime.spreadsheet;
      if (typeof gas[fnName] !== 'function') {
        throw new FirestoreApiError(404, `Unbekannte API-Funktion: ${fnName}`);
      }

      let prefetched = false;
      if (fnName === 'api_listModels') {
        const prov = String(args[0] || '').trim().toLowerCase();
        const forceRefresh = Boolean(args[1]);
        const hasPersisted =
          !forceRefresh && typeof gas.ApiCat_listPersisted_ === 'function' && Boolean(gas.ApiCat_listPersisted_(ss, prov));
        if (forceRefresh || !hasPersisted) {
          const responses = await prefetchCatalogResponses(entry.runtime, {
            provider: prov,
            includeOpenRouter: true,
          });
          entry.runtime.setHttpResponses(responses);
          prefetched = true;
        }
      } else if (fnName === 'api_modelMeta') {
        const prov = String(args[0] || '').trim().toLowerCase() || 'litellm';
        const model = String(args[1] || '').trim();
        const usdEur = typeof gas.ApiCat_usdEur_ === 'function' ? gas.ApiCat_usdEur_(ss) : undefined;
        const hasPersisted =
          typeof gas.ApiCat_findPersisted_ === 'function' && Boolean(gas.ApiCat_findPersisted_(ss, prov, model, usdEur));
        if (!hasPersisted) {
          const responses = await prefetchCatalogResponses(entry.runtime, {
            provider: prov,
            includeOpenRouter: true,
          });
          entry.runtime.setHttpResponses(responses);
          prefetched = true;
        }
      } else if (fnName === 'api_saveRouting') {
        const responses = await prefetchCatalogResponses(entry.runtime, { includeOpenRouter: false });
        entry.runtime.setHttpResponses(responses);
        prefetched = true;
      }

      entry.runtime.drainMutations();
      let out;
      try {
        out = gas[fnName](...args);
      } finally {
        if (prefetched) entry.runtime.clearHttpResponses();
      }
      const mutations = entry.runtime.drainMutations();
      await flushEntryMutations(auth, entry, mutations);
      const lazyMutations = await workspaceCache.applyLazyAppends(auth.user.uid, auth.idToken);
      await flushEntryMutations(auth, entry, lazyMutations);

      if (
        (fnName === 'api_enqueueJob' || fnName === 'api_uploadScreenshot') &&
        out &&
        out.ok !== false &&
        typeof gas.ApiJobs_hasPending_ === 'function' &&
        gas.ApiJobs_hasPending_(ss)
      ) {
        shouldDrainJobs = true;
      }
      return out;
    });

    if (shouldDrainJobs) {
      scheduleBackgroundJobDrain(auth);
    }
    return res.json({ result });
  } catch (err) {
    return sendError(res, err);
  }
});

app.get('/', (req, res) => {
  res.type('html').send(renderIndex(req.query));
});

app.listen(PORT, HOST, () => {
  console.log(`Trainingscoach Firestore server running at http://${HOST}:${PORT} (BUILD_ID=${dist.buildId})`);
});
