import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assembleDist } from './webapp/build.mjs';
import { createGasRuntimeFromSnapshot } from './gas_runtime.mjs';
import {
  GoogleApiError,
  applySchemaUpdates,
  applySourceDiff,
  copySpreadsheet,
  diffSpreadsheets,
  extractSpreadsheetId,
  flushMutations,
  getSpreadsheetMeta,
  hydrateSpreadsheet,
  searchSpreadsheets,
} from './sheets_sync.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const MIRROR_TTL_MS = 60_000;

const dist = assembleDist();
const distByName = new Map(dist.files.map((f) => [f.name, f.content]));
const schemaTabs = JSON.parse(fs.readFileSync(path.join(ROOT, 'webapp', 'schema', 'tabs.json'), 'utf8')).tabs || [];

// Per-spreadsheet hydrated runtime cache + per-spreadsheet serial execution queue
/** @type {Map<string, {runtime: any, meta: any, syncedAt: string, syncedMs: number, ownerEmail: string}>} */
const spreadsheetPool = new Map();
/** @type {Map<string, Promise<any>>} */
const sheetQueues = new Map();

function extractBearerToken(req) {
  const auth = String(req.headers.authorization || '').trim();
  const m = /^Bearer\s+(.+)$/i.exec(auth);
  return m ? m[1].trim() : '';
}

function sendError(res, err) {
  if (err instanceof GoogleApiError) {
    return res.status(err.status).json({ error: err.message });
  }
  console.error('[Server Error]', err);
  return res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
}

async function hydrateOrReuse(spreadsheetId, accessToken, ownerEmail, forceRefresh = false) {
  const existing = spreadsheetPool.get(spreadsheetId);
  const now = Date.now();
  if (
    !forceRefresh &&
    existing &&
    existing.ownerEmail === ownerEmail &&
    now - existing.syncedMs < MIRROR_TTL_MS
  ) {
    return existing;
  }
  const snapshot = await hydrateSpreadsheet(accessToken, spreadsheetId);
  const runtime = createGasRuntimeFromSnapshot(dist.files, snapshot, ownerEmail);
  const entry = {
    runtime,
    meta: snapshot.meta,
    syncedAt: new Date().toISOString(),
    syncedMs: Date.now(),
    ownerEmail,
  };
  spreadsheetPool.set(spreadsheetId, entry);
  return entry;
}

function enqueueForSheet(spreadsheetId, task) {
  const prev = sheetQueues.get(spreadsheetId) || Promise.resolve();
  const next = prev.then(task, task);
  const settled = next.catch(() => {});
  sheetQueues.set(spreadsheetId, settled);
  settled.finally(() => {
    if (sheetQueues.get(spreadsheetId) === settled) {
      sheetQueues.delete(spreadsheetId);
    }
  });
  return next;
}

function renderIndex(query) {
  const raw = distByName.get('Index.html') || '';
  // Deep-link whitelisting (matches ApiCore.deepLink without needing a live sheet yet)
  const allowedTabs = new Set(['heute', 'koerper', 'woche', 'ausblick', 'einst']);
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
    '<title>Trainingscoach</title>\n<meta name="description" content="Hypertrophie- und Krafttrainings-Webapp mit Google-Sheets-Live-Datenquelle, Tagesplanung, Trainings-Runner, Wochenvolumen, Körper-Tracking und Ausblick.">\n<meta property="og:title" content="Trainingscoach">\n<meta property="og:description" content="Hypertrophie- und Krafttrainings-Webapp mit Google-Sheets-Live-Datenquelle.">\n<style>body.ws-gated main, body.ws-gated #flow-nav { visibility: hidden; pointer-events: none; }</style>'
  );
  html = html.replace('<body>', '<body class="ws-gated">');

  // Wrap Trainingscoach's main boot IIFE so it runs ONLY after Google Sign-In & Sheet selection.
  // Also expose window.__TC_REBOOTSTRAP__ so manual sync / sheet switch refreshes live data cleanly.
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

  // Inject our bundled Firebase Auth + Drive/Sheets Workspace client right before the first <script> block.
  const wsScriptTag = '<script type="module" src="/workspace_client.js"></script>\n';
  const firstScript = html.indexOf('<script>');
  if (firstScript >= 0) {
    html = html.slice(0, firstScript) + wsScriptTag + html.slice(firstScript);
  } else {
    html = html.replace('</body>', `${wsScriptTag}</body>`);
  }
  return html;
}

const app = express();
app.use(express.json({ limit: '15mb' }));
app.use(express.static(path.join(ROOT, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, buildId: dist.buildId, rulesHash: dist.rulesHash });
});

// Search Google Spreadsheets in the signed-in user's Drive
app.get('/api/workspace/drive/search', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  try {
    const files = await searchSpreadsheets(token, String(req.query.q || ''));
    return res.json({ files });
  } catch (err) {
    return sendError(res, err);
  }
});

// Inspect a Google Spreadsheet by URL or ID
app.get('/api/workspace/sheet-meta', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const id = extractSpreadsheetId(String(req.query.input || ''));
  if (!id) return res.status(400).json({ error: 'Ungültige Google-Sheet-URL oder Spreadsheet-ID.' });
  try {
    const meta = await getSpreadsheetMeta(token, id);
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

// Create a full copy of an existing Google Sheet in the user's Drive and hydrate it as the active data source
app.post('/api/workspace/copy', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const sourceId = extractSpreadsheetId(String(req.body?.sourceId || ''));
  const copyName = String(req.body?.copyName || '').trim();
  const ownerEmail = String(req.headers['x-user-email'] || process.env.OWNER_EMAIL || 'coach@local.dev');
  if (!sourceId) return res.status(400).json({ error: 'Quell-Spreadsheet-ID fehlt oder ist ungültig.' });
  try {
    const copied = await copySpreadsheet(token, sourceId, copyName);
    const entry = await hydrateOrReuse(copied.spreadsheetId, token, ownerEmail, true);
    return res.json({
      spreadsheetId: copied.spreadsheetId,
      title: copied.title,
      webViewLink: copied.webViewLink,
      method: copied.method,
      tabCount: entry.meta.tabs.length,
      syncedAt: entry.syncedAt,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Connect to an existing Google Sheet and hydrate its tabs
app.post('/api/workspace/connect', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const spreadsheetId = extractSpreadsheetId(String(req.body?.spreadsheetId || ''));
  const ownerEmail = String(req.headers['x-user-email'] || process.env.OWNER_EMAIL || 'coach@local.dev');
  if (!spreadsheetId) return res.status(400).json({ error: 'Spreadsheet-ID fehlt oder ist ungültig.' });
  try {
    const entry = await hydrateOrReuse(spreadsheetId, token, ownerEmail, true);
    return res.json({
      spreadsheetId: entry.meta.spreadsheetId,
      title: entry.meta.title,
      webViewLink: entry.meta.webViewLink,
      tabCount: entry.meta.tabs.length,
      syncedAt: entry.syncedAt,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Force a fresh re-sync of the active connected Google Sheet
app.post('/api/workspace/sync', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const spreadsheetId = extractSpreadsheetId(String(req.headers['x-spreadsheet-id'] || req.body?.spreadsheetId || ''));
  const ownerEmail = String(req.headers['x-user-email'] || process.env.OWNER_EMAIL || 'coach@local.dev');
  if (!spreadsheetId) return res.status(400).json({ error: 'Keine aktive Datenquelle ausgewählt.' });
  try {
    const entry = await hydrateOrReuse(spreadsheetId, token, ownerEmail, true);
    return res.json({
      spreadsheetId: entry.meta.spreadsheetId,
      title: entry.meta.title,
      tabCount: entry.meta.tabs.length,
      syncedAt: entry.syncedAt,
    });
  } catch (err) {
    return sendError(res, err);
  }
});

// Compare an original Source Sheet against the active copied Google Sheet + PR #167 schema (tabs.json)
app.post('/api/workspace/diff-source', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const targetId = extractSpreadsheetId(String(req.headers['x-spreadsheet-id'] || req.body?.targetId || ''));
  const sourceId = extractSpreadsheetId(String(req.body?.sourceId || ''));
  if (!targetId) return res.status(400).json({ error: 'Keine aktive Datenquelle ausgewählt.' });
  if (!sourceId) return res.status(400).json({ error: 'Bitte gib eine gültige Original-Sheet-URL oder ID an.' });
  if (sourceId === targetId) {
    return res.status(400).json({ error: 'Original-Sheet und aktive Datenquelle sind identisch.' });
  }
  try {
    const [sourceSnap, targetSnap] = await Promise.all([
      hydrateSpreadsheet(token, sourceId),
      hydrateSpreadsheet(token, targetId),
    ]);
    const report = diffSpreadsheets(sourceSnap, targetSnap, schemaTabs);
    return res.json(report);
  } catch (err) {
    return sendError(res, err);
  }
});

// Apply selected differing tabs from the Source Sheet and/or missing tabs.json schema updates into the active copied Sheet
app.post('/api/workspace/apply-source-diff', async (req, res) => {
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const targetId = extractSpreadsheetId(String(req.headers['x-spreadsheet-id'] || req.body?.targetId || ''));
  const sourceId = extractSpreadsheetId(String(req.body?.sourceId || ''));
  const selectedTabs = Array.isArray(req.body?.tabs) ? req.body.tabs.map(String) : [];
  const runSchema = Boolean(req.body?.applySchema);
  const ownerEmail = String(req.headers['x-user-email'] || process.env.OWNER_EMAIL || 'coach@local.dev');

  if (!targetId) return res.status(400).json({ error: 'Keine aktive Datenquelle ausgewählt.' });
  if (!selectedTabs.length && !runSchema) {
    return res.status(400).json({ error: 'Keine Änderungen zum Übertragen ausgewählt.' });
  }
  if (selectedTabs.length && (!sourceId || sourceId === targetId)) {
    return res.status(400).json({ error: 'Ungültige Original-Sheet-ID für die Übertragung.' });
  }

  try {
    const summary = await enqueueForSheet(targetId, async () => {
      let updatedTabs = [];
      let schemaApplied = [];

      if (selectedTabs.length) {
        const [sourceSnap, targetSnap] = await Promise.all([
          hydrateSpreadsheet(token, sourceId),
          hydrateSpreadsheet(token, targetId),
        ]);
        const resCopy = await applySourceDiff(token, targetId, sourceSnap, targetSnap, selectedTabs);
        updatedTabs = resCopy.updatedTabs;
      }

      if (runSchema) {
        const freshTarget = await hydrateSpreadsheet(token, targetId);
        const resSchema = await applySchemaUpdates(token, targetId, freshTarget, schemaTabs);
        schemaApplied = resSchema.applied;
      }

      spreadsheetPool.delete(targetId);
      const entry = await hydrateOrReuse(targetId, token, ownerEmail, true);
      return {
        updatedTabs,
        schemaApplied,
        tabCount: entry.meta.tabs.length,
        syncedAt: entry.syncedAt,
      };
    });
    return res.json(summary);
  } catch (err) {
    spreadsheetPool.delete(targetId);
    return sendError(res, err);
  }
});

// Live Google Sheets-backed GAS RPC endpoint
app.post('/api/rpc/:fn', async (req, res) => {
  const fnName = String(req.params.fn || '');
  if (!/^api_[A-Za-z0-9_]+$/.test(fnName)) {
    return res.status(404).json({ error: `Unbekannte API-Funktion: ${fnName}` });
  }
  const token = extractBearerToken(req);
  if (!token) return res.status(401).json({ error: 'Nicht angemeldet.' });
  const spreadsheetId = extractSpreadsheetId(String(req.headers['x-spreadsheet-id'] || ''));
  if (!spreadsheetId) return res.status(400).json({ error: 'Kein Google Sheet als Datenquelle verbunden.' });
  const ownerEmail = String(req.headers['x-user-email'] || process.env.OWNER_EMAIL || 'coach@local.dev');
  const args = Array.isArray(req.body?.args) ? req.body.args : [];

  try {
    const result = await enqueueForSheet(spreadsheetId, async () => {
      const entry = await hydrateOrReuse(spreadsheetId, token, ownerEmail, false);
      const gas = entry.runtime.context;
      if (typeof gas[fnName] !== 'function') {
        throw new GoogleApiError(404, `Unbekannte API-Funktion: ${fnName}`);
      }
      // Clear any leftover mutations before executing this RPC
      entry.runtime.drainMutations();
      const out = gas[fnName](...args);
      const mutations = entry.runtime.drainMutations();
      if (mutations.length > 0) {
        try {
          await flushMutations(token, spreadsheetId, mutations, entry.runtime.tabMetaMap);
          entry.syncedAt = new Date().toISOString();
          entry.syncedMs = Date.now();
        } catch (writeErr) {
          // Discard local mirror on write failure so next call re-hydrates ground truth from Google Sheets
          spreadsheetPool.delete(spreadsheetId);
          throw writeErr;
        }
      }
      return out;
    });
    return res.json({ result });
  } catch (err) {
    return sendError(res, err);
  }
});

app.get('/', (req, res) => {
  res.type('html').send(renderIndex(req.query));
});

app.listen(PORT, HOST, () => {
  console.log(`Trainingscoach server running at http://${HOST}:${PORT} (BUILD_ID=${dist.buildId})`);
});
