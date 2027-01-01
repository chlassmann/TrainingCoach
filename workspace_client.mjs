import { initializeApp } from 'firebase/app';
import {
  getAuth,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  signOut,
} from 'firebase/auth';
import {
  getFirestore,
  doc,
  getDoc,
  getDocFromServer,
} from 'firebase/firestore';
import appletConfig from './firebase-applet-config.json';
import dbPin from './firestore-database.json';
import { resolveFirebaseConfig } from './firebase_config.mjs';

// Known pitfall: an OAuth setup can rewrite firebase-applet-config.json without firestoreDatabaseId; the pin file restores it.
const firebaseConfig = resolveFirebaseConfig(appletConfig, dbPin);

const SHEET_IMPORT_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
];
const DRIVE_MANAGE_SCOPES = [
  'https://www.googleapis.com/auth/drive',
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/spreadsheets.readonly',
];

const CACHE_KEYS_TO_CLEAR = [
  'tc.datasource.v1',
  'tc.bootstrap.v1',
  'tc.bootstrap.v2',
  'tc.formcatalog.v3',
  'tc.screens.week.v1',
  'tc.screens.inbox.v1',
  'tc.screens.body.v1',
  'tc.screens.readiness.v1',
];

const OperationType = {
  CREATE: 'create',
  UPDATE: 'update',
  DELETE: 'delete',
  LIST: 'list',
  GET: 'get',
  WRITE: 'write',
};

const app = initializeApp(firebaseConfig);
const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
const auth = getAuth(app);
const googleProvider = new GoogleAuthProvider();

function handleFirestoreError(error, operationType, path) {
  const errInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth.currentUser?.uid,
      email: auth.currentUser?.email,
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
      tenantId: auth.currentUser?.tenantId,
      providerInfo:
        auth.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
  } catch (error) {
    if (error instanceof Error && error.message.includes('the client is offline')) {
      console.error('Please check your Firebase configuration.');
    }
  }
}
if (typeof window !== 'undefined') {
  testConnection();
}

// Short-lived Google Drive/Sheets token held strictly in memory ONLY during optional on-demand Drive/Sheet actions
let sheetImportAccessToken = null;
let driveTokenHasWriteScope = false;
let isSigningIn = false;
let startupHooksFiredForUid = null;

const state = {
  isCheckingAuth: true,
  needsAuth: true,
  isLoggingIn: false,
  authNotice: '',
  user: null,
  workspace: null, // { tabCount, totalRows, sourceSheetTitle, lastSyncedAt }
  appBooted: false,
  setupOpen: false,
  workspaceError: '',
  dbMenuOpen: false,
  importModalOpen: false,
  importBusy: false,
  importNotice: '',
  searchQuery: 'Trainingscoach',
  searchLoading: false,
  searchError: '',
  driveFiles: [],
  selectedSource: null,
  urlInput: '',
  urlChecking: false,
  applySchemaOnImport: true,
  // On-demand Health Sync Drive CSV import modal state
  driveImportModalOpen: false,
  driveFolderQuery: 'Health Sync',
  driveFolderLoading: false,
  driveFolderError: '',
  driveFolders: [],
  selectedDriveFolder: null,
  driveFolderIdInput: '',
  driveImportDaysBack: 2,
  driveImportBusy: false,
  driveImportNotice: '',
  // On-demand maintenance busy states
  screensBusy: false,
  catalogBusy: false,
  jobsBusy: false,
  confirmDialog: null,
  syncBusy: false,
  seedBusy: false,
  exportBusy: false,
  lastImportReport: null,
  // Live server-process Firestore usage counters (0 DB reads via /api/db/usage)
  usageStats: null,
  usageLoading: false,
  usageError: '',
  // PWA installability & connectivity state
  pwaDeferredPrompt: null,
  pwaInstalled: false,
  pwaIsIOS: false,
  pwaIOSGuideOpen: false,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
};

function clearBootstrapCache() {
  try {
    for (const key of CACHE_KEYS_TO_CLEAR) localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

function formatIsoShort(iso) {
  if (!iso) return '';
  try {
    return new Date(iso).toLocaleString('de-DE', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return String(iso).slice(0, 16);
  }
}

function handleUnauthorized(msg) {
  state.needsAuth = true;
  state.isCheckingAuth = false;
  state.authNotice =
    msg || 'Deine Anmeldung ist abgelaufen. Bitte melde dich erneut mit Google an – offene Einträge in der Warteschlange bleiben erhalten.';
  renderOverlay();
}

async function getFreshIdToken(forceRefresh = false) {
  const user = auth.currentUser;
  if (!user) return null;
  try {
    return await user.getIdToken(forceRefresh);
  } catch {
    return null;
  }
}

async function apiFetch(url, options = {}) {
  let idToken = await getFreshIdToken(false);
  if (!idToken) {
    handleUnauthorized('Bitte melde dich mit deinem Google-Konto an.');
    throw new Error('Nicht angemeldet');
  }
  const makeRequest = async (token) => {
    const headers = {
      Authorization: `Bearer ${token}`,
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    };
    return fetch(url, { ...options, headers });
  };

  let res = await makeRequest(idToken);
  if (res.status === 401 && !options.skipAuthLogout) {
    const refreshed = await getFreshIdToken(true);
    if (refreshed) {
      idToken = refreshed;
      res = await makeRequest(idToken);
    }
  }
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) {
    if (!options.skipAuthLogout && body?.errorScope !== 'google') {
      handleUnauthorized(body?.error);
    }
    const err = new Error(body?.error || 'Sitzung abgelaufen (401)');
    err.status = 401;
    err.errorScope = body?.errorScope || '';
    throw err;
  }
  if (!res.ok) {
    const err = new Error(body?.error || `Fehler ${res.status}`);
    err.status = res.status;
    err.errorScope = body?.errorScope || '';
    err.body = body;
    throw err;
  }
  return body;
}

// Install google.script.run bridge before Trainingscoach scripts execute
function installGasBridge() {
  function makeRunner(onOk, onFail) {
    return new Proxy(
      {},
      {
        get(_target, prop) {
          if (prop === 'withSuccessHandler') return (fn) => makeRunner(fn, onFail);
          if (prop === 'withFailureHandler') return (fn) => makeRunner(onOk, fn);
          if (typeof prop !== 'string') return undefined;
          return (...args) => {
            apiFetch('/api/rpc/' + encodeURIComponent(prop), {
              method: 'POST',
              body: JSON.stringify({ args }),
            })
              .then((body) => {
                if (typeof onOk === 'function') onOk(body.result);
              })
              .catch((err) => {
                if (typeof onFail === 'function') onFail(err);
              });
          };
        },
      }
    );
  }
  window.google = window.google || {};
  window.google.script = window.google.script || {};
  window.google.script.run = makeRunner(null, null);
}

installGasBridge();

// Device-independent client state (runner session snapshot, readiness gate) in Firestore via /api/state (client_state.mjs).
// Revs are only remembered from this device's own writes or entries it wrote earlier, so a plain save never silently overwrites a
// session another device owns: that returns {conflict} and the runner asks "hier fortsetzen?" before it re-sends with force.
function installRemoteState() {
  const DEVICE_KEY = 'tc.device.v1';
  let deviceId = '';
  try {
    deviceId = localStorage.getItem(DEVICE_KEY) || '';
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(deviceId)) {
      deviceId = 'dev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
      localStorage.setItem(DEVICE_KEY, deviceId);
    }
  } catch {
    deviceId = deviceId || 'dev_' + crypto.randomUUID().replace(/-/g, '').slice(0, 24);
  }
  /** @type {Record<string, number>} */
  const revs = {};
  /** @type {Promise<Record<string, any>> | null} */
  let inflightLoad = null;
  window.TcRemoteState = {
    deviceId,
    load() {
      if (window.TcOffline && typeof window.TcOffline.isOffline === 'function' && window.TcOffline.isOffline()) {
        return Promise.resolve(null);
      }
      if (inflightLoad) return inflightLoad;
      inflightLoad = apiFetch('/api/state', { method: 'GET', skipAuthLogout: true })
        .then((body) => {
          const items = (body && body.items) || {};
          for (const [k, e] of Object.entries(items)) {
            if (e && e.deviceId === deviceId) revs[k] = Number(e.rev) || 0;
          }
          return items;
        })
        .finally(() => {
          inflightLoad = null;
        });
      return inflightLoad;
    },
    async save(key, value, opts = {}) {
      if (window.TcOffline && typeof window.TcOffline.isOffline === 'function' && window.TcOffline.isOffline()) {
        return { ok: false, offline: true, status: 0, error: 'Offline-Modus aktiv' };
      }
      try {
        const body = await apiFetch('/api/state/' + encodeURIComponent(key), {
          method: 'PUT',
          skipAuthLogout: true,
          body: JSON.stringify({ value: value === undefined ? null : value, deviceId, baseRev: revs[key] || 0, force: !!opts.force }),
        });
        revs[key] = body && body.entry ? Number(body.entry.rev) || 0 : 0;
        return { ok: true, entry: body ? body.entry : null };
      } catch (err) {
        if (err && err.status === 409) return { ok: false, conflict: true, current: err.body ? err.body.current : null };
        return { ok: false, status: err && err.status ? err.status : 0, error: err && err.message ? err.message : String(err) };
      }
    },
  };
}

installRemoteState();

// ---------- Direct Firestore SDK reads (rule-enforced) ----------

async function loadFirestoreWorkspaceSummary(uid) {
  const userPath = `users/${uid}`;
  let wsData = null;
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    wsData = snap.exists() ? snap.data() : null;
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, userPath);
  }
  if (!wsData || Number(wsData.tabCount || 0) <= 0) {
    return null;
  }

  const updatedIso =
    wsData.updatedAt && typeof wsData.updatedAt.toDate === 'function'
      ? wsData.updatedAt.toDate().toISOString()
      : new Date().toISOString();

  // Do NOT list users/{uid}/tables on every page load just to sum rowCount (~35-40 extra reads).
  // totalRows is filled lazily from the server's warm cache (/api/db/status) when the DB menu is opened.
  return {
    tabCount: Number(wsData.tabCount || 0),
    totalRows: null,
    sourceSheetId: String(wsData.sourceSheetId || ''),
    sourceSheetTitle: String(wsData.sourceSheetTitle || ''),
    lastSyncedAt: updatedIso,
  };
}

async function refreshWorkspaceSummaryFromServerCache() {
  if (!state.workspace || state.workspace.totalRows != null) return;
  try {
    const status = await apiFetch('/api/db/status', { method: 'GET', skipAuthLogout: true });
    if (status && status.initialized && state.workspace) {
      state.workspace = {
        ...state.workspace,
        tabCount: Number(status.tabCount || state.workspace.tabCount || 0),
        totalRows: typeof status.totalRows === 'number' ? status.totalRows : state.workspace.totalRows,
        lastSyncedAt: status.syncedAt || state.workspace.lastSyncedAt,
      };
      if (state.dbMenuOpen) renderOverlay();
    }
  } catch {
    // non-fatal: modal stays open with tabCount
  }
}

async function loadFirestoreUsageStats() {
  if (state.usageLoading) return;
  state.usageLoading = true;
  state.usageError = '';
  if (state.dbMenuOpen) renderOverlay();
  try {
    const stats = await apiFetch('/api/db/usage', { method: 'GET', skipAuthLogout: true });
    state.usageStats = stats;
  } catch (err) {
    state.usageError = err?.message || 'Zähler konnten nicht geladen werden.';
  } finally {
    state.usageLoading = false;
    if (state.dbMenuOpen) renderOverlay();
  }
}

const USAGE_KIND_DE = {
  fullHydrate: 'Voll-Hydrate',
  checkChangedTables: 'Änderungs-Check',
  loadSingleTable: 'Einzeltabelle (Check)',
  loadTableFromMeta: 'Geänderte Tabelle laden',
  saveTables: 'Tabellen speichern',
  getWorkspaceDoc: 'Workspace-Kopf lesen',
  upsertWorkspaceDoc: 'Workspace-Kopf schreiben',
};

// ---------- PWA Lifecycle (Service Worker, Install Prompt, Offline Indicator) ----------

function initPwaLifecycle() {
  if (typeof window === 'undefined') return;
  const standalone =
    (typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches) ||
    window.navigator.standalone === true;
  state.pwaInstalled = Boolean(standalone);
  const ua = String(window.navigator.userAgent || '');
  state.pwaIsIOS = /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && Number(window.navigator.maxTouchPoints || 0) > 1);
  state.isOnline = window.navigator.onLine !== false;

  window.addEventListener('beforeinstallprompt', (ev) => {
    ev.preventDefault();
    state.pwaDeferredPrompt = ev;
    renderHeaderControl();
    if (state.dbMenuOpen) renderOverlay();
  });

  window.addEventListener('appinstalled', () => {
    state.pwaInstalled = true;
    state.pwaDeferredPrompt = null;
    state.pwaIOSGuideOpen = false;
    renderHeaderControl();
    if (state.dbMenuOpen) renderOverlay();
    if (window.TcNotify) window.TcNotify('Trainingscoach wurde als App installiert.', 'ok');
  });

  const syncOnline = () => {
    state.isOnline = window.navigator.onLine !== false;
    renderOfflineBar();
  };
  window.addEventListener('online', syncOnline);
  window.addEventListener('offline', syncOnline);
  window.addEventListener('tc-offline-change', renderOfflineBar);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch((err) => {
      console.warn('Service Worker registration skipped:', err?.message || err);
    });
  }
}

async function triggerPwaInstall() {
  if (state.pwaInstalled) return;
  if (state.pwaDeferredPrompt) {
    const promptEv = state.pwaDeferredPrompt;
    try {
      await promptEv.prompt();
      const choice = await promptEv.userChoice;
      if (choice && choice.outcome === 'accepted') {
        state.pwaInstalled = true;
        state.pwaDeferredPrompt = null;
      }
    } catch {
      // ignore cancelled/unsupported prompt
    }
    renderHeaderControl();
    if (state.dbMenuOpen) renderOverlay();
    return;
  }
  if (state.pwaIsIOS) {
    state.pwaIOSGuideOpen = true;
    renderOverlay();
  }
}

function renderOfflineBar() {
  if (typeof document === 'undefined' || !document.body) return;
  const manualOff = Boolean(window.TcOffline && typeof window.TcOffline.isManualOffline === 'function' && window.TcOffline.isManualOffline());
  const offlineNow = !state.isOnline || manualOff;
  let bar = document.getElementById('tc-pwa-offline-bar');
  if (!offlineNow) {
    if (bar) bar.remove();
    return;
  }
  const text = manualOff
    ? 'Offline-Modus aktiv – Training wird rein lokal gespeichert'
    : 'Offline – gespeicherte Daten & Warteschlange aktiv';
  if (!bar) {
    bar = el(
      'div',
      { id: 'tc-pwa-offline-bar', role: 'status', 'aria-live': 'polite' },
      el('span', { className: 'pwa-off-dot', 'aria-hidden': 'true' }),
      el('span', { className: 'pwa-off-txt' }, text)
    );
    document.body.appendChild(bar);
  } else {
    const txt = bar.querySelector('.pwa-off-txt');
    if (txt) txt.textContent = text;
  }
}

// ---------- Styles ----------

function injectStyles() {
  if (document.getElementById('tc-ws-styles')) return;
  const st = document.createElement('style');
  st.id = 'tc-ws-styles';
  st.textContent = `
    body.ws-gated main, body.ws-gated #flow-nav { visibility: hidden; pointer-events: none; }
    #tc-ws-backdrop {
      position: fixed; inset: 0; z-index: 300; background: var(--bg); color: var(--ink);
      overflow-y: auto; padding: 20px 14px 40px; display: flex; align-items: flex-start; justify-content: center;
    }
    #tc-ws-backdrop.modal-mode { background: rgba(16, 20, 24, 0.72); align-items: center; }
    .ws-card {
      width: 100%; max-width: 560px; background: var(--card); border: 2px solid var(--ink);
      border-radius: var(--tc-radius-lg); padding: var(--tc-card-pad, 14px); box-shadow: 0 10px 30px rgba(0,0,0,.22);
      margin: auto 0;
    }
    .ws-kicker {
      font-family: var(--disp); font-size: var(--tc-font-xs, 12px); font-weight: 700; letter-spacing: .08em;
      text-transform: uppercase; color: var(--mu); margin-bottom: 4px;
    }
    .ws-title {
      font-family: var(--disp); font-size: var(--tc-font-2xl, 24px); font-weight: 700; letter-spacing: .03em;
      text-transform: uppercase; margin: 0 0 var(--tc-gap, 8px); line-height: 1.15;
    }
    .ws-sub { color: var(--mu); font-size: var(--tc-font-md, 15px); margin: 0 0 var(--tc-gap, 10px); line-height: 1.45; }
    .ws-notice {
      padding: var(--tc-card-pad, 10px); border-radius: var(--tc-radius); margin: 0 0 var(--tc-gap, 10px); font-size: var(--tc-font-sm, 14px); font-weight: 600;
      background: var(--amber-bg); color: var(--amber); border-left: 5px solid var(--amber);
    }
    .ws-notice.err { background: var(--banner-bg); color: var(--red); border-left-color: var(--red); }
    .ws-notice.ok { background: var(--ok-bg); color: var(--ok); border-left-color: var(--ok); }
    .ws-list { display: flex; flex-direction: column; gap: var(--tc-gap, 8px); margin: var(--tc-gap, 10px) 0; max-height: 240px; overflow-y: auto; }
    .ws-item {
      display: flex; flex-direction: column; align-items: flex-start; text-align: left; width: 100%;
      padding: var(--tc-card-pad, 10px); margin: 0; border-radius: var(--tc-radius); border: 1.5px solid var(--ln);
      background: var(--card2); color: var(--ink); cursor: pointer;
    }
    .ws-item[aria-pressed="true"] { background: var(--ink); color: var(--bg); border-color: var(--ink); }
    .ws-item-name { font-weight: 700; font-size: var(--tc-font-md, 15px); word-break: break-word; }
    .ws-item-meta { font-size: var(--tc-font-xs, 12px); opacity: .82; margin-top: 2px; }
    .ws-row { display: flex; gap: var(--tc-gap, 8px); align-items: stretch; margin: var(--tc-gap, 8px) 0; }
    .ws-row input { flex: 1 1 auto; min-width: 0; }
    .ws-input {
      width: 100%; min-height: var(--tc-ctl-h, 44px); font: inherit; font-size: var(--tc-font, 15px); padding: var(--tc-btn-pad, 6px 10px);
      border: 1.5px solid var(--ctl-border); border-radius: var(--tc-radius);
      background: var(--field-bg); color: var(--ink);
    }
    .ws-label { display: block; font-weight: 700; font-size: var(--tc-font-sm, 14px); margin: var(--tc-gap, 10px) 0 4px; }
    .ws-check-row {
      display: flex; gap: 10px; align-items: flex-start; padding: 10px; border-radius: var(--tc-radius);
      border: 1.5px solid var(--ln); background: var(--card2); margin: 8px 0; cursor: pointer; font-size: var(--tc-font-sm, 14px);
    }
    .ws-check-row input { width: 20px; height: 20px; margin: 2px 0 0; flex: 0 0 auto; }
    .ws-divider { border: 0; border-top: 1px solid var(--ln); margin: var(--tc-gap, 12px) 0; }
    .ws-actions { display: flex; flex-direction: column; gap: var(--tc-gap, 8px); margin-top: var(--tc-gap, 10px); }
    .ws-actions-row { display: flex; flex-wrap: wrap; gap: var(--tc-gap, 8px); margin-top: var(--tc-gap, 10px); }
    .ws-actions-row > button { flex: 1 1 140px; margin: 0; text-align: center; }
    .ws-meta-box {
      background: var(--card2); border: 1px solid var(--ln); border-radius: var(--tc-radius);
      padding: var(--tc-card-pad, 10px); font-size: var(--tc-font-sm, 14px); margin: var(--tc-gap, 8px) 0; line-height: 1.45;
    }
    .ws-meta-box strong { display: inline-block; min-width: 112px; }
    #tc-ws-header-btn {
      display: inline-flex; align-items: center; gap: 6px; margin: 0; min-height: var(--tc-btn-sm, 34px);
      padding: var(--tc-btn-pad, 4px 10px); font-size: var(--tc-font-sm, 13px); font-weight: 700; max-width: 55vw;
      overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
      border: 1.5px solid var(--ctl-border); border-radius: var(--tc-radius);
      background: var(--card2); color: var(--ink);
    }
    #tc-ws-header-btn .ws-dot {
      width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex: 0 0 auto;
    }
    #tc-pwa-install-btn {
      display: inline-flex; align-items: center; gap: 5px; margin: 0; min-height: var(--tc-btn-sm, 34px);
      padding: var(--tc-btn-pad, 4px 10px); font-size: var(--tc-font-sm, 13px); font-weight: 700;
      border: 1.5px solid var(--ink); border-radius: var(--tc-radius);
      background: var(--plate); color: var(--plate-ink); white-space: nowrap;
    }
    body.running #tc-pwa-install-btn, body.running #tc-pwa-offline-bar { display: none; }
    #tc-pwa-offline-bar {
      position: fixed; bottom: calc(10px + env(safe-area-inset-bottom, 0px)); left: 10px; right: 10px; max-width: 420px;
      z-index: 190; display: flex; align-items: center; gap: 8px;
      padding: 8px 12px; border-radius: var(--tc-radius);
      background: var(--amber-bg); color: var(--amber); border: 1.5px solid var(--amber);
      font-size: var(--tc-font-sm, 14px); font-weight: 700; box-shadow: 0 4px 14px rgba(0,0,0,.22);
    }
    #tc-pwa-offline-bar .pwa-off-dot {
      width: 8px; height: 8px; border-radius: 50%; background: var(--amber); flex: 0 0 auto;
    }
    .ws-usage-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin: 8px 0; }
    .ws-usage-kpi { background: var(--card); border: 1px solid var(--ln); border-radius: var(--tc-radius); padding: 6px 8px; }
    .ws-usage-kpi b { display: block; font-size: var(--tc-font-lg, 18px); font-variant-numeric: tabular-nums; }
    .ws-usage-kpi span { font-size: var(--tc-font-xs, 12px); color: var(--mu); }
    #tc-ws-confirm-backdrop {
      position: fixed; inset: 0; z-index: 350; background: rgba(16, 20, 24, 0.78);
      display: flex; align-items: center; justify-content: center; padding: 16px;
    }
    .gsi-material-button {
      -moz-user-select: none; -webkit-user-select: none; -ms-user-select: none;
      background-color: #FFFFFF; background-image: none; border: 1px solid #747775;
      border-radius: 4px; box-sizing: border-box; color: #1f1f1f; cursor: pointer;
      font-family: 'Roboto', system-ui, sans-serif; font-size: 15px; font-weight: 500;
      height: 48px; letter-spacing: 0.25px; outline: none; overflow: hidden;
      padding: 0 16px; position: relative; text-align: center; width: 100%;
      transition: background-color .218s, border-color .218s, box-shadow .218s;
      display: inline-flex; align-items: center; justify-content: center;
    }
    .gsi-material-button:hover:not(:disabled) {
      box-shadow: 0 1px 2px 0 rgba(60, 64, 67, .30), 0 1px 3px 1px rgba(60, 64, 67, .15);
      background-color: #f8faff;
    }
    .gsi-material-button .gsi-material-button-content-wrapper {
      align-items: center; display: flex; flex-direction: row; flex-wrap: nowrap;
      height: 100%; justify-content: center; position: relative; width: 100%; gap: 12px;
    }
    .gsi-material-button .gsi-material-button-icon {
      height: 20px; width: 20px; min-width: 20px;
    }
  `;
  document.head.appendChild(st);
}

function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  if (attrs) {
    Object.entries(attrs).forEach(([k, v]) => {
      if (v === undefined || v === null || v === false) return;
      if (k === 'className') node.className = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else if (v === true) node.setAttribute(k, '');
      else node.setAttribute(k, String(v));
    });
  }
  children.flat().forEach((c) => {
    if (c === undefined || c === null || c === false) return;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  });
  return node;
}

function createGoogleSignInButton(disabled, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'gsi-material-button';
  btn.disabled = !!disabled;
  btn.innerHTML = `
    <div class="gsi-material-button-state"></div>
    <div class="gsi-material-button-content-wrapper">
      <div class="gsi-material-button-icon">
        <svg version="1.1" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" style="display:block;width:20px;height:20px;">
          <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"></path>
          <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"></path>
          <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"></path>
          <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"></path>
          <path fill="none" d="M0 0h48v48H0z"></path>
        </svg>
      </div>
      <span class="gsi-material-button-contents">${disabled ? 'Anmeldung läuft …' : 'Sign in with Google'}</span>
    </div>
  `;
  btn.addEventListener('click', onClick);
  return btn;
}

// ---------- Actions ----------

async function handleGoogleLogin() {
  state.isLoggingIn = true;
  state.authNotice = '';
  renderOverlay();
  try {
    isSigningIn = true;
    const result = await signInWithPopup(auth, googleProvider);
    state.user = result.user;
    state.needsAuth = false;
    state.isCheckingAuth = false;
    await afterSignedIn(result.user);
  } catch (err) {
    console.error('Google Sign-In failed:', err);
    state.authNotice =
      'Anmeldung abgebrochen oder Pop-up blockiert. Bitte Pop-ups zulassen und erneut versuchen.';
  } finally {
    isSigningIn = false;
    state.isLoggingIn = false;
    renderOverlay();
  }
}

async function handleSignOut() {
  await signOut(auth);
  sheetImportAccessToken = null;
  driveTokenHasWriteScope = false;
  startupHooksFiredForUid = null;
  state.user = null;
  state.workspace = null;
  state.needsAuth = true;
  state.dbMenuOpen = false;
  state.importModalOpen = false;
  state.driveImportModalOpen = false;
  state.setupOpen = false;
  state.workspaceError = '';
  state.confirmDialog = null;
  state.authNotice = 'Du wurdest abgemeldet.';
  renderHeaderControl();
  renderOverlay();
}

function describeWorkspaceError(err) {
  const raw = String(err && err.message ? err.message : err || '');
  if (/quota exceeded|resource-exhausted|free daily/i.test(raw)) {
    return 'Das tägliche Firestore-Lesekontingent ist ausgeschöpft. Es wird täglich um Mitternacht (Pacific Time, ca. 9:00 Uhr MEZ) zurückgesetzt.';
  }
  if (/offline|failed to fetch|unavailable|network/i.test(raw)) {
    return 'Firestore ist momentan nicht erreichbar (Netzwerk/Offline). Bitte Verbindung prüfen und erneut versuchen.';
  }
  if (/permission-denied|insufficient permissions|403/i.test(raw)) {
    return 'Zugriff auf Firestore verweigert. Bitte E-Mail-Verifizierung und Anmeldung prüfen.';
  }
  return 'Der Firestore-Status konnte vorübergehend nicht geladen werden. Deine Daten bleiben unverändert – bitte erneut versuchen.';
}

async function afterSignedIn(user) {
  state.isCheckingAuth = true;
  state.workspaceError = '';
  state.setupOpen = false;
  renderOverlay();
  try {
    let summary = null;
    try {
      summary = await loadFirestoreWorkspaceSummary(user.uid);
    } catch (directErr) {
      // Fallback to server cache (/api/db/status costs 0 Firestore reads when warm) before failing.
      try {
        const status = await apiFetch('/api/db/status', { method: 'GET', skipAuthLogout: true });
        if (status && status.initialized) {
          summary = {
            tabCount: Number(status.tabCount || 0),
            totalRows: typeof status.totalRows === 'number' ? status.totalRows : null,
            sourceSheetId: String(status.workspace?.sourceSheetId || ''),
            sourceSheetTitle: String(status.workspace?.sourceSheetTitle || ''),
            lastSyncedAt: status.syncedAt || new Date().toISOString(),
          };
        } else if (status && status.initialized === false) {
          summary = null;
        } else {
          throw directErr;
        }
      } catch {
        throw directErr;
      }
    }
    if (summary && summary.tabCount > 0) {
      state.workspace = summary;
      state.setupOpen = false;
      state.workspaceError = '';
      state.isCheckingAuth = false;
      bootOrRefreshApp(false);
      renderHeaderControl();
      renderOverlay();
      return;
    }
    state.workspace = null;
    state.setupOpen = true;
    state.workspaceError = '';
    state.isCheckingAuth = false;
    renderOverlay();
  } catch (err) {
    console.error('Workspace check failed:', err);
    state.isCheckingAuth = false;
    // Never show the "empty database / create new" screen when reading the status failed.
    state.setupOpen = false;
    state.workspaceError = describeWorkspaceError(err);
    renderOverlay();
  }
}

async function handleSeedDefaultDatabase() {
  if (state.seedBusy) return;
  state.seedBusy = true;
  state.importNotice = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/seed-default', { method: 'POST', body: JSON.stringify({}) });
    state.workspace = {
      tabCount: res.tabCount,
      totalRows: res.totalRows,
      sourceSheetId: '',
      sourceSheetTitle: '',
      lastSyncedAt: res.syncedAt,
    };
    clearBootstrapCache();
    state.setupOpen = false;
    state.seedBusy = false;
    bootOrRefreshApp(true);
    renderHeaderControl();
    renderOverlay();
    if (window.TcNotify) {
      window.TcNotify(`Firestore-Datenbank mit ${res.tabCount} Tabellen initialisiert.`, 'ok');
    }
  } catch (err) {
    state.seedBusy = false;
    state.importNotice = 'Initialisierung fehlgeschlagen: ' + err.message;
    renderOverlay();
  }
}

async function handleManualSync() {
  if (!state.workspace || state.syncBusy) return;
  state.syncBusy = true;
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/sync', { method: 'POST', body: JSON.stringify({}) });
    state.workspace = {
      ...state.workspace,
      tabCount: res.tabCount,
      totalRows: res.totalRows,
      sourceSheetTitle: res.sourceSheetTitle || state.workspace.sourceSheetTitle,
      lastSyncedAt: res.syncedAt,
    };
    clearBootstrapCache();
    state.dbMenuOpen = false;
    renderHeaderControl();
    if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
      window.__TC_REBOOTSTRAP__();
    }
    if (window.TcNotify) {
      window.TcNotify(`Firestore synchronisiert (${res.tabCount} Tabellen, ${res.totalRows} Einträge).`, 'ok');
    }
  } catch (err) {
    if (window.TcNotify) window.TcNotify('Sync fehlgeschlagen: ' + err.message, 'err');
  } finally {
    state.syncBusy = false;
    renderOverlay();
  }
}

async function handleExportJson() {
  if (state.exportBusy) return;
  state.exportBusy = true;
  renderOverlay();
  try {
    const data = await apiFetch('/api/db/export', { method: 'GET' });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `trainingscoach-firestore-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    if (window.TcNotify) {
      window.TcNotify('JSON-Backup aus Firestore heruntergeladen.', 'ok');
    }
  } catch (err) {
    if (window.TcNotify) window.TcNotify('Backup fehlgeschlagen: ' + err.message, 'err');
  } finally {
    state.exportBusy = false;
    renderOverlay();
  }
}

// ---------- Optional One-Time Google Sheet Import ----------

async function authorizeGoogleDriveAccess(options = {}) {
  const { forceConsent = false, needWrite = false } = options;
  state.searchError = '';
  state.importNotice = '';
  state.driveFolderError = '';
  state.driveImportNotice = '';
  renderOverlay();
  try {
    isSigningIn = true;
    const importProvider = new GoogleAuthProvider();
    const scopes = needWrite ? DRIVE_MANAGE_SCOPES : SHEET_IMPORT_SCOPES;
    scopes.forEach((s) => importProvider.addScope(s));
    importProvider.setCustomParameters(
      forceConsent || needWrite
        ? { include_granted_scopes: 'true', prompt: 'consent' }
        : { include_granted_scopes: 'true' }
    );
    const result = await signInWithPopup(auth, importProvider);
    const cred = GoogleAuthProvider.credentialFromResult(result);
    if (!cred?.accessToken) {
      throw new Error('Kein Google-Drive-Zugriff erhalten.');
    }
    sheetImportAccessToken = cred.accessToken;
    if (needWrite) driveTokenHasWriteScope = true;
    state.user = result.user;
    return true;
  } catch (err) {
    const msg =
      err?.message || 'Google-Drive-Freigabe abgebrochen. Bitte Pop-up zulassen und erneut versuchen.';
    state.searchError = msg;
    state.driveFolderError = msg;
    renderOverlay();
    return false;
  } finally {
    isSigningIn = false;
  }
}

async function authorizeOneTimeSheetRead(forceConsent = false) {
  return authorizeGoogleDriveAccess({ forceConsent, needWrite: false });
}

async function openSheetImportModal() {
  state.dbMenuOpen = false;
  state.importModalOpen = true;
  state.importNotice = '';
  state.searchError = '';
  state.selectedSource = null;
  renderOverlay();
  if (!sheetImportAccessToken) {
    const ok = await authorizeOneTimeSheetRead(false);
    if (!ok) return;
  }
  await runDriveSearch(state.searchQuery);
}

async function runDriveSearch(queryText) {
  if (!sheetImportAccessToken) {
    const ok = await authorizeOneTimeSheetRead(Boolean(state.searchError));
    if (!ok) return;
  }
  state.searchLoading = true;
  state.searchError = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/sheet/search', {
      method: 'POST',
      skipAuthLogout: true,
      body: JSON.stringify({
        query: queryText || '',
        googleAccessToken: sheetImportAccessToken,
      }),
    });
    state.driveFiles = Array.isArray(res.files) ? res.files : [];
    if (!state.selectedSource && state.driveFiles.length) {
      const best =
        state.driveFiles.find((f) => /Trainingscoach_DB/i.test(f.name)) ||
        state.driveFiles.find((f) => /Trainingscoach/i.test(f.name)) ||
        state.driveFiles[0];
      state.selectedSource = best;
    }
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      sheetImportAccessToken = null;
      state.searchError =
        'Google-Drive-Leseberechtigung fehlt oder abgelaufen. Klicke auf „Suchen“, um den Lesezugriff erneut freizugeben.';
    } else {
      state.searchError = err.message || 'Drive-Suche fehlgeschlagen.';
    }
  } finally {
    state.searchLoading = false;
    renderOverlay();
  }
}

async function inspectUrlOrId() {
  const raw = state.urlInput.trim();
  if (!raw) return;
  if (!sheetImportAccessToken) {
    const ok = await authorizeOneTimeSheetRead(Boolean(state.importNotice));
    if (!ok) return;
  }
  state.urlChecking = true;
  state.importNotice = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/sheet/meta', {
      method: 'POST',
      skipAuthLogout: true,
      body: JSON.stringify({
        input: raw,
        googleAccessToken: sheetImportAccessToken,
      }),
    });
    state.selectedSource = {
      id: res.spreadsheetId,
      name: res.title,
      webViewLink: res.webViewLink,
      tabCount: res.tabCount,
    };
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      sheetImportAccessToken = null;
    }
    state.importNotice = err.message || 'Spreadsheet-URL oder ID konnte nicht geladen werden.';
  } finally {
    state.urlChecking = false;
    renderOverlay();
  }
}

function openImportConfirmation() {
  if (!state.selectedSource) return;
  const src = state.selectedSource;
  state.confirmDialog = {
    title: 'Einmalig nach Firestore importieren?',
    body: [
      `Quelle (nur lesend): ${src.name}`,
      'Alle Tabellenblätter und Trainingsdaten werden in deine eigene Firebase-Firestore-Datenbank übertragen. Danach arbeitet Trainingscoach vollständig ohne Google Sheet.',
      state.applySchemaOnImport
        ? 'Fehlende Spalten aus dem aktuellen Schema (tabs.json) werden beim Import automatisch ergänzt.'
        : 'Tabellen werden unverändert übernommen.',
    ],
    confirmLabel: 'Jetzt nach Firestore importieren',
    onConfirm: async () => {
      state.confirmDialog = null;
      if (!sheetImportAccessToken) {
        const ok = await authorizeOneTimeSheetRead(true);
        if (!ok) return;
      }
      state.importBusy = true;
      state.importNotice = '';
      renderOverlay();
      try {
        const res = await apiFetch('/api/db/import-sheet', {
          method: 'POST',
          skipAuthLogout: true,
          body: JSON.stringify({
            sourceId: src.id,
            applySchema: state.applySchemaOnImport,
            googleAccessToken: sheetImportAccessToken,
          }),
        });
        // Discard Google Drive/Sheets token immediately after migration
        sheetImportAccessToken = null;
        state.workspace = {
          tabCount: res.tabCount,
          totalRows: res.totalRows,
          sourceSheetId: res.sourceId,
          sourceSheetTitle: res.sourceTitle,
          lastSyncedAt: res.syncedAt,
        };
        state.lastImportReport = {
          sourceTitle: res.sourceTitle,
          tabCount: res.tabCount,
          totalRows: res.totalRows,
          importedTabs: Array.isArray(res.importedTabs) ? res.importedTabs : [],
        };
        clearBootstrapCache();
        state.importBusy = false;
        state.importModalOpen = false;
        state.setupOpen = false;
        bootOrRefreshApp(true);
        renderHeaderControl();
        renderOverlay();
        if (window.TcNotify) {
          window.TcNotify(
            `Komplettimport abgeschlossen: ${res.tabCount} Tabellen (${res.totalRows} Einträge) jetzt in Firestore.`,
            'ok'
          );
        }
      } catch (err) {
        if (err.errorScope === 'google' && (err.status === 401 || err.status === 403)) {
          sheetImportAccessToken = null;
        }
        state.importBusy = false;
        state.importNotice = 'Import fehlgeschlagen: ' + err.message;
        renderOverlay();
      }
    },
  };
  renderOverlay();
}

// ---------- App-Start Background Hooks & On-Demand Maintenance ----------

function fireStartupHooksOnce() {
  const uid = state.user?.uid;
  if (!uid || !state.workspace || startupHooksFiredForUid === uid) return;
  startupHooksFiredForUid = uid;
  // Run completely non-blocking in the background after App Start:
  // - logRetentionTick (every App Start)
  // - week plan (on Config.week_start_day, or caught up later in the week if that day was missed)
  // - jobsTick_ (only if pending jobs exist)
  apiFetch('/api/db/startup-hooks', {
    method: 'POST',
    skipAuthLogout: true,
    body: JSON.stringify({}),
  })
    .then((res) => {
      if (res?.weekPlan?.triggered && !res?.weekPlan?.alreadyQueued && window.TcNotify) {
        window.TcNotify(
          res.weekPlan.caughtUp
            ? `Woche ab ${res.weekPlan.weekStart || 'heute'}: Wochenplanung nachgeholt (Wochenstart-Tag war die App nicht offen).`
            : `Wochenstart (${res.weekPlan.weekStart || 'heute'}): Wochenplaner wurde automatisch angestoßen.`,
          'ok'
        );
        if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
          window.__TC_REBOOTSTRAP__();
        }
      }
    })
    .catch((err) => {
      console.warn('Startup hooks warning:', err?.message || err);
    });
}

async function openDriveImportModal() {
  state.dbMenuOpen = false;
  state.driveImportModalOpen = true;
  state.driveImportNotice = '';
  state.driveFolderError = '';
  renderOverlay();
  if (!sheetImportAccessToken) {
    const ok = await authorizeGoogleDriveAccess({ forceConsent: false, needWrite: false });
    if (!ok) return;
  }
  await runDriveFolderSearch(state.driveFolderQuery);
}

async function runDriveFolderSearch(queryText) {
  if (!sheetImportAccessToken) {
    const ok = await authorizeGoogleDriveAccess({ forceConsent: Boolean(state.driveFolderError), needWrite: false });
    if (!ok) return;
  }
  state.driveFolderLoading = true;
  state.driveFolderError = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/drive/folders', {
      method: 'POST',
      skipAuthLogout: true,
      body: JSON.stringify({
        query: queryText || '',
        googleAccessToken: sheetImportAccessToken,
      }),
    });
    state.driveFolders = Array.isArray(res.folders) ? res.folders : [];
    if (res.savedFolderId && !state.driveFolderIdInput) {
      state.driveFolderIdInput = res.savedFolderId;
    }
    if (!state.selectedDriveFolder) {
      const savedMatch = res.savedFolderId
        ? state.driveFolders.find((f) => f.id === res.savedFolderId)
        : null;
      const nameMatch = state.driveFolders.find((f) => /health\s*sync/i.test(f.name));
      state.selectedDriveFolder = savedMatch || nameMatch || state.driveFolders[0] || null;
    }
  } catch (err) {
    if (err.status === 401 || err.status === 403) {
      sheetImportAccessToken = null;
      driveTokenHasWriteScope = false;
      state.driveFolderError =
        'Google-Drive-Leseberechtigung fehlt oder ist abgelaufen. Klicke auf „Suchen“, um den Zugriff freizugeben.';
    } else {
      state.driveFolderError = err.message || 'Drive-Ordnersuche fehlgeschlagen.';
    }
  } finally {
    state.driveFolderLoading = false;
    renderOverlay();
  }
}

async function handleRunDriveImport() {
  if (state.driveImportBusy) return;
  const folderId = (state.driveFolderIdInput || '').trim() || state.selectedDriveFolder?.id || '';
  if (!folderId) {
    state.driveImportNotice = 'Bitte zuerst einen Google-Drive-Ordner auswählen oder eine Ordner-ID eintragen.';
    renderOverlay();
    return;
  }
  if (!sheetImportAccessToken) {
    const ok = await authorizeGoogleDriveAccess({ forceConsent: false, needWrite: false });
    if (!ok) return;
  }
  state.driveImportBusy = true;
  state.driveImportNotice = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/drive-import', {
      method: 'POST',
      skipAuthLogout: true,
      body: JSON.stringify({
        folderId,
        daysBack: Number(state.driveImportDaysBack) || 2,
        googleAccessToken: sheetImportAccessToken,
      }),
    });
    state.driveImportBusy = false;
    if (!res.ok && res.error) {
      state.driveImportNotice = 'Import meldet Fehler: ' + res.error;
      renderOverlay();
      return;
    }
    state.driveImportModalOpen = false;
    clearBootstrapCache();
    renderOverlay();
    if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
      window.__TC_REBOOTSTRAP__();
    }
    if (window.TcNotify) {
      window.TcNotify(
        `Health-Sync-Import abgeschlossen (${res.folderName || folderId}): ${res.files} CSVs, ${res.processed} Tage verarbeitet, ${res.ops} Schreibvorgänge.`,
        'ok'
      );
    }
  } catch (err) {
    if (err.errorScope === 'google' && (err.status === 401 || err.status === 403)) {
      sheetImportAccessToken = null;
      driveTokenHasWriteScope = false;
    }
    state.driveImportBusy = false;
    state.driveImportNotice = 'Health-Sync-Import fehlgeschlagen: ' + err.message;
    renderOverlay();
  }
}

// Körper-tab "Jetzt synchronisieren" (webapp/client/health_sync.js): under Node a health_sync job has no Google Drive, so the
// button imports the given days through the Drive route with the user's Drive token. Resolves {ok, result, finishedAt} or
// {ok:false, error}; never throws. Without a saved folder it opens the folder dialog.
window.TcHealthSyncViaDrive = async function (days) {
  if (!sheetImportAccessToken) {
    const ok = await authorizeGoogleDriveAccess({ forceConsent: false, needWrite: false });
    if (!ok) return { ok: false, error: 'Google-Drive-Zugriff wurde nicht erteilt. Bitte Pop-up zulassen und erneut versuchen.' };
  }
  try {
    const res = await apiFetch('/api/db/drive-import', {
      method: 'POST',
      skipAuthLogout: true,
      body: JSON.stringify({ days: Array.isArray(days) ? days : [], googleAccessToken: sheetImportAccessToken }),
    });
    if (!res?.ok) return { ok: false, error: 'Health-Sync-Import meldet Fehler: ' + (res?.error || 'unbekannt') };
    clearBootstrapCache();
    return { ok: true, result: res.result || { days: res.processed, held: res.held, files: res.files, ops: res.ops }, finishedAt: res.finishedAt };
  } catch (err) {
    if (err?.errorScope === 'google' && (err.status === 401 || err.status === 403)) {
      sheetImportAccessToken = null;
      driveTokenHasWriteScope = false;
      return { ok: false, error: 'Google-Drive-Zugriff ist abgelaufen. Bitte erneut auf „Jetzt synchronisieren“ tippen.' };
    }
    if (err?.status === 400 && /Ordner/.test(String(err.message || ''))) {
      openDriveImportModal();
      return { ok: false, error: 'Bitte zuerst den Health-Sync-Ordner in Google Drive auswählen.' };
    }
    return { ok: false, error: 'Health-Sync-Import fehlgeschlagen: ' + (err?.message || String(err)) };
  }
};

async function handleScreensRetentionPreview() {
  if (state.screensBusy) return;
  if (!sheetImportAccessToken || !driveTokenHasWriteScope) {
    const ok = await authorizeGoogleDriveAccess({ forceConsent: true, needWrite: true });
    if (!ok) return;
  }
  state.screensBusy = true;
  renderOverlay();
  try {
    const preview = await apiFetch('/api/db/screens-retention', {
      method: 'POST',
      skipAuthLogout: true,
      body: JSON.stringify({
        dryRun: true,
        googleAccessToken: sheetImportAccessToken,
      }),
    });
    state.screensBusy = false;
    if (preview.error) {
      if (window.TcNotify) window.TcNotify('Screenshot-Prüfung: ' + preview.error, 'err');
      renderOverlay();
      return;
    }
    const dueFiles = Array.isArray(preview.dueFiles) ? preview.dueFiles : [];
    if (dueFiles.length === 0) {
      if (window.TcNotify) {
        window.TcNotify(
          `Screenshots geprüft (${preview.scanned} Dateien in „${preview.folderName}“): Keine abgelaufenen Screenshots vorhanden.`,
          'ok'
        );
      }
      renderOverlay();
      return;
    }
    const previewNames = dueFiles
      .slice(0, 8)
      .map((f) => `• ${f.name}${f.createdTime ? ' (' + formatIsoShort(f.createdTime) + ')' : ''}`)
      .join('\n');
    const moreLine = dueFiles.length > 8 ? `\n… sowie ${dueFiles.length - 8} weitere Dateien.` : '';
    state.confirmDialog = {
      title: `${dueFiles.length} abgelaufene Screenshots in den Papierkorb verschieben?`,
      body: [
        `Geprüfter Drive-Ordner: ${preview.folderName} (${preview.scanned} Dateien insgesamt).`,
        'Folgende abgelaufene Dateien werden in den Google-Drive-Papierkorb verschoben (dort 30 Tage wiederherstellbar):',
        previewNames + moreLine,
      ],
      confirmLabel: `${dueFiles.length} Dateien in Papierkorb verschieben`,
      onConfirm: async () => {
        state.confirmDialog = null;
        state.screensBusy = true;
        renderOverlay();
        try {
          const exec = await apiFetch('/api/db/screens-retention', {
            method: 'POST',
            skipAuthLogout: true,
            body: JSON.stringify({
              dryRun: false,
              folderId: preview.folderId,
              confirmedFileIds: dueFiles.map((f) => f.id),
              googleAccessToken: sheetImportAccessToken,
            }),
          });
          state.screensBusy = false;
          state.dbMenuOpen = false;
          renderOverlay();
          if (window.TcNotify) {
            window.TcNotify(
              `Screenshots aufgeräumt: ${exec.trashed} in den Papierkorb verschoben${exec.failed ? `, ${exec.failed} Fehler` : ''}.`,
              exec.failed ? 'err' : 'ok'
            );
          }
        } catch (err) {
          if (err.errorScope === 'google' && (err.status === 401 || err.status === 403)) {
            sheetImportAccessToken = null;
            driveTokenHasWriteScope = false;
          }
          state.screensBusy = false;
          renderOverlay();
          if (window.TcNotify) window.TcNotify('Screenshot-Bereinigung fehlgeschlagen: ' + err.message, 'err');
        }
      },
    };
    renderOverlay();
  } catch (err) {
    if (err.errorScope === 'google' && (err.status === 401 || err.status === 403)) {
      sheetImportAccessToken = null;
      driveTokenHasWriteScope = false;
    }
    state.screensBusy = false;
    renderOverlay();
    if (window.TcNotify) window.TcNotify('Screenshot-Prüfung fehlgeschlagen: ' + err.message, 'err');
  }
}

async function handleManualCatalogSync() {
  if (state.catalogBusy) return;
  state.catalogBusy = true;
  renderOverlay();
  try {
    const res = await apiFetch('/api/db/catalog-sync', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    state.catalogBusy = false;
    renderOverlay();
    if (!res.ok) {
      if (window.TcNotify) window.TcNotify('Modellkatalog: ' + (res.msg || 'Abruf fehlgeschlagen.'), 'err');
      return;
    }
    if (window.TcNotify) {
      window.TcNotify(
        `Modellkatalog in Firestore gespeichert: +${res.inserted || 0} neu, ~${res.updated || 0} aktualisiert, ${res.unchanged || 0} unverändert (${res.currency || 'USD'}).`,
        'ok'
      );
    }
  } catch (err) {
    state.catalogBusy = false;
    renderOverlay();
    if (window.TcNotify) window.TcNotify('Modellkatalog-Sync fehlgeschlagen: ' + err.message, 'err');
  }
}

async function handleRunPendingJobsNow() {
  if (state.jobsBusy) return;
  state.jobsBusy = true;
  renderOverlay();
  try {
    const res = await apiFetch('/api/rpc/api_processJobs', {
      method: 'POST',
      body: JSON.stringify({ args: [5] }),
    });
    state.jobsBusy = false;
    renderOverlay();
    const data = res?.result?.data || {};
    if (window.TcNotify) {
      window.TcNotify(
        data.ran
          ? `Offene Jobs verarbeitet (${data.processed || 1} Job${(data.processed || 1) === 1 ? '' : 's'}).`
          : 'Aktuell sind keine offenen Jobs in der Warteschlange.',
        'ok'
      );
    }
    if (data.ran && typeof window.__TC_REBOOTSTRAP__ === 'function') {
      clearBootstrapCache();
      window.__TC_REBOOTSTRAP__();
    }
  } catch (err) {
    state.jobsBusy = false;
    renderOverlay();
    if (window.TcNotify) window.TcNotify('Job-Verarbeitung fehlgeschlagen: ' + err.message, 'err');
  }
}

function bootOrRefreshApp(forceRebootstrap = false) {
  if (!state.appBooted) {
    state.appBooted = true;
    clearBootstrapCache();
    if (typeof window.__TC_BOOT_APP__ === 'function') {
      window.__TC_BOOT_APP__();
    }
  } else if (forceRebootstrap) {
    if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
      window.__TC_REBOOTSTRAP__();
    } else {
      location.reload();
    }
  }
  fireStartupHooksOnce();
}

// ---------- UI Rendering ----------

function renderHeaderControl() {
  const header = document.querySelector('header.top');
  if (!header) return;
  const status = document.getElementById('status');

  // In-app PWA install button (hidden automatically when already running in standalone mode)
  let pwaBtn = document.getElementById('tc-pwa-install-btn');
  const canShowInstall = !state.pwaInstalled && (Boolean(state.pwaDeferredPrompt) || state.pwaIsIOS);
  if (!canShowInstall) {
    if (pwaBtn) pwaBtn.remove();
  } else {
    if (!pwaBtn) {
      pwaBtn = document.createElement('button');
      pwaBtn.id = 'tc-pwa-install-btn';
      pwaBtn.type = 'button';
      pwaBtn.addEventListener('click', triggerPwaInstall);
      header.insertBefore(pwaBtn, status || null);
    }
    pwaBtn.textContent = state.pwaDeferredPrompt ? 'App installieren' : 'Auf iPhone installieren';
    pwaBtn.title = 'Trainingscoach auf dem Startbildschirm installieren';
  }

  let btn = document.getElementById('tc-ws-header-btn');
  if (state.needsAuth || !state.workspace) {
    if (btn) btn.remove();
    return;
  }
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'tc-ws-header-btn';
    btn.type = 'button';
    btn.addEventListener('click', () => {
      state.dbMenuOpen = true;
      renderOverlay();
      refreshWorkspaceSummaryFromServerCache();
    });
    header.insertBefore(btn, status || null);
  }
  btn.textContent = '';
  btn.appendChild(el('span', { className: 'ws-dot', 'aria-hidden': 'true' }));
  btn.appendChild(
    document.createTextNode(
      state.workspace.tabCount ? `Firestore · ${state.workspace.tabCount} Tab.` : 'Firestore'
    )
  );
  btn.title = 'Aktive Datenbank: Firebase Firestore';
}

function renderConfirmModal() {
  const existing = document.getElementById('tc-ws-confirm-backdrop');
  if (existing) existing.remove();
  if (!state.confirmDialog) return;

  const dlg = state.confirmDialog;
  const card = el(
    'div',
    { className: 'ws-card', role: 'alertdialog', 'aria-modal': 'true' },
    el('div', { className: 'ws-kicker' }, 'Bestätigung erforderlich'),
    el('h2', { className: 'ws-title' }, dlg.title),
    ...dlg.body.map((p) => el('p', { className: 'ws-sub', style: 'white-space:pre-line' }, p)),
    el(
      'div',
      { className: 'ws-actions-row' },
      el(
        'button',
        {
          type: 'button',
          className: 'primary',
          style: 'margin:0',
          onClick: () => dlg.onConfirm(),
        },
        dlg.confirmLabel
      ),
      el(
        'button',
        {
          type: 'button',
          onClick: () => {
            state.confirmDialog = null;
            renderOverlay();
          },
        },
        'Abbrechen'
      )
    )
  );
  document.body.appendChild(el('div', { id: 'tc-ws-confirm-backdrop' }, card));
}

function renderOverlay() {
  injectStyles();
  const existing = document.getElementById('tc-ws-backdrop');
  if (existing) existing.remove();

  const shouldGate =
    state.isCheckingAuth ||
    state.needsAuth ||
    Boolean(state.workspaceError) ||
    (!state.workspace && !state.importModalOpen) ||
    state.setupOpen;
  document.body.classList.toggle('ws-gated', shouldGate);
  renderHeaderControl();

  if (!shouldGate && !state.dbMenuOpen && !state.importModalOpen && !state.driveImportModalOpen && !state.pwaIOSGuideOpen) {
    renderConfirmModal();
    return;
  }

  const backdrop = el('div', {
    id: 'tc-ws-backdrop',
    className:
      (state.dbMenuOpen || state.importModalOpen || state.driveImportModalOpen || state.pwaIOSGuideOpen) && state.workspace
        ? 'modal-mode'
        : '',
  });

  if (state.isCheckingAuth) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card' },
        el('div', { className: 'ws-kicker' }, 'Trainingscoach · Firebase Firestore'),
        el('h1', { className: 'ws-title' }, 'Datenbank wird geladen …'),
        el('p', { className: 'ws-sub' }, 'Anmeldung und Firestore-Workspace werden geprüft.')
      )
    );
  } else if (state.needsAuth) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card' },
        el('div', { className: 'ws-kicker' }, 'Trainingscoach · Firebase Firestore'),
        el('h1', { className: 'ws-title' }, 'Anmelden'),
        el(
          'p',
          { className: 'ws-sub' },
          'Deine Trainingsdaten werden direkt in deiner persönlichen Firebase-Firestore-Datenbank gespeichert – schnell, ohne Sheet-Abhängigkeit und ohne ablaufende Drive-Tokens.'
        ),
        state.authNotice ? el('div', { className: 'ws-notice' }, state.authNotice) : null,
        el(
          'div',
          { className: 'ws-meta-box' },
          el('div', null, el('strong', null, 'Datenbank:'), 'Firebase Firestore (privat, pro Konto isoliert)'),
          el('div', null, el('strong', null, 'Migration:'), 'Bestehendes Google Sheet einmalig importierbar')
        ),
        createGoogleSignInButton(state.isLoggingIn, handleGoogleLogin)
      )
    );
  } else if (state.importModalOpen) {
    const searchInput = el('input', {
      type: 'search',
      className: 'ws-input',
      value: state.searchQuery,
      placeholder: 'Sheet in Google Drive suchen (z. B. Trainingscoach) …',
      onInput: (e) => {
        state.searchQuery = e.target.value;
      },
      onKeydown: (e) => {
        if (e.key === 'Enter') runDriveSearch(state.searchQuery);
      },
    });
    const urlField = el('input', {
      type: 'text',
      className: 'ws-input',
      value: state.urlInput,
      placeholder: 'https://docs.google.com/spreadsheets/d/… oder Sheet-ID',
      onInput: (e) => {
        state.urlInput = e.target.value;
      },
    });

    const listBox = state.searchLoading
      ? el('p', { className: 'ws-sub' }, 'Durchsuche Google Drive nach Spreadsheets …')
      : state.searchError
        ? el('div', { className: 'ws-notice err' }, state.searchError)
        : state.driveFiles.length === 0
          ? el(
              'p',
              { className: 'ws-sub' },
              'Keine passenden Google Sheets gefunden. Gib oben einen Suchbegriff ein oder füge unten die Sheet-URL ein.'
            )
          : el(
              'div',
              { className: 'ws-list' },
              ...state.driveFiles.map((f) =>
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'ws-item',
                    'aria-pressed': state.selectedSource?.id === f.id ? 'true' : 'false',
                    onClick: () => {
                      state.selectedSource = f;
                      renderOverlay();
                    },
                  },
                  el('span', { className: 'ws-item-name' }, f.name),
                  el('span', { className: 'ws-item-meta' }, 'Zuletzt geändert: ' + formatIsoShort(f.modifiedTime))
                )
              )
            );

    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card', role: 'dialog', 'aria-modal': 'true' },
        el('div', { className: 'ws-kicker' }, 'Einmaliger Umzug nach Firestore'),
        el('h2', { className: 'ws-title' }, 'Aus Google Sheet importieren'),
        el(
          'p',
          { className: 'ws-sub' },
          'Wähle dein bestehendes Trainingscoach-Sheet (nur Lesezugriff). Alle Tabellen und Daten werden nach Firestore kopiert; danach wird das Sheet nicht mehr benötigt.'
        ),
        state.importNotice ? el('div', { className: 'ws-notice err' }, state.importNotice) : null,
        state.importBusy
          ? el('div', { className: 'ws-notice' }, 'Importiere alle Tabellen nach Firebase Firestore …')
          : null,
        el('label', { className: 'ws-label' }, '1. Sheet in Google Drive suchen'),
        el(
          'div',
          { className: 'ws-row' },
          searchInput,
          el(
            'button',
            { type: 'button', disabled: state.searchLoading || state.importBusy, onClick: () => runDriveSearch(state.searchQuery) },
            'Suchen'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.searchLoading || state.importBusy,
              onClick: () => {
                state.searchQuery = '';
                runDriveSearch('');
              },
            },
            'Alle'
          )
        ),
        listBox,
        el('label', { className: 'ws-label' }, 'Oder Google-Sheet-URL / ID einfügen'),
        el(
          'div',
          { className: 'ws-row' },
          urlField,
          el(
            'button',
            { type: 'button', disabled: state.urlChecking || state.importBusy, onClick: inspectUrlOrId },
            state.urlChecking ? 'Prüfe …' : 'Laden'
          )
        ),
        state.selectedSource
          ? el(
              'div',
              null,
              el(
                'div',
                { className: 'ws-meta-box' },
                el('div', null, el('strong', null, 'Ausgewählt:'), state.selectedSource.name),
                el('div', null, el('strong', null, 'Sheet-ID:'), state.selectedSource.id)
              ),
              el(
                'label',
                { className: 'ws-check-row' },
                el('input', {
                  type: 'checkbox',
                  checked: state.applySchemaOnImport ? true : false,
                  onChange: (e) => {
                    state.applySchemaOnImport = e.target.checked;
                    renderOverlay();
                  },
                }),
                el('span', null, 'Fehlende Spalten & Tabellen gemäß aktuellem Schema (tabs.json) automatisch ergänzen')
              )
            )
          : null,
        el(
          'div',
          { className: 'ws-actions' },
          state.selectedSource
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'primary',
                  disabled: state.importBusy,
                  onClick: openImportConfirmation,
                },
                state.importBusy ? 'Import läuft …' : 'Jetzt nach Firestore importieren'
              )
            : null,
          el(
            'button',
            {
              type: 'button',
              disabled: state.importBusy,
              onClick: () => {
                state.importModalOpen = false;
                renderOverlay();
              },
            },
            'Zurück'
          )
        )
      )
    );
  } else if (state.workspaceError && !state.workspace) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card' },
        el('div', { className: 'ws-kicker' }, `Angemeldet als ${state.user?.email || ''}`),
        el('h1', { className: 'ws-title' }, 'Firestore-Status nicht erreichbar'),
        el('div', { className: 'ws-notice err' }, state.workspaceError),
        el(
          'div',
          { className: 'ws-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'primary',
              onClick: () => {
                if (state.user) afterSignedIn(state.user);
              },
            },
            'Erneut versuchen'
          )
        ),
        el(
          'div',
          { className: 'ws-actions-row' },
          el('button', { type: 'button', onClick: handleSignOut }, 'Abmelden')
        )
      )
    );
  } else if (state.setupOpen || !state.workspace) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card' },
        el('div', { className: 'ws-kicker' }, `Angemeldet als ${state.user?.email || ''}`),
        el('h1', { className: 'ws-title' }, 'Firestore-Datenbank einrichten'),
        el(
          'p',
          { className: 'ws-sub' },
          'Deine Firestore-Datenbank ist noch leer. Du kannst entweder einmalig alle Daten aus deinem bisherigen Google Sheet übernehmen oder direkt mit einer sauberen neuen Datenbank starten.'
        ),
        state.importNotice ? el('div', { className: 'ws-notice err' }, state.importNotice) : null,
        state.seedBusy ? el('div', { className: 'ws-notice' }, 'Initialisiere neue Firestore-Datenbank …') : null,
        el(
          'div',
          { className: 'ws-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'primary',
              disabled: state.seedBusy,
              onClick: openSheetImportModal,
            },
            'Aus Google Sheet einmalig importieren'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.seedBusy,
              onClick: handleSeedDefaultDatabase,
            },
            state.seedBusy ? 'Wird erstellt …' : 'Neu mit leerer Firestore-Datenbank starten'
          )
        ),
        el(
          'div',
          { className: 'ws-actions-row' },
          el('button', { type: 'button', onClick: handleSignOut }, 'Abmelden')
        )
      )
    );
  } else if (state.driveImportModalOpen && state.workspace) {
    const folderQueryInput = el('input', {
      type: 'search',
      className: 'ws-input',
      value: state.driveFolderQuery,
      placeholder: 'Ordner in Google Drive suchen (z. B. Health Sync) …',
      onInput: (e) => {
        state.driveFolderQuery = e.target.value;
      },
      onKeydown: (e) => {
        if (e.key === 'Enter') runDriveFolderSearch(state.driveFolderQuery);
      },
    });
    const folderIdInput = el('input', {
      type: 'text',
      className: 'ws-input',
      value: state.driveFolderIdInput,
      placeholder: 'Oder Google-Drive-Ordner-ID direkt eingeben',
      onInput: (e) => {
        state.driveFolderIdInput = e.target.value;
      },
    });
    const daysSelect = el(
      'select',
      {
        className: 'ws-input',
        onChange: (e) => {
          state.driveImportDaysBack = Number(e.target.value) || 2;
        },
      },
      ...[
        { v: 2, label: 'Letzte 2 Tage (Standard)' },
        { v: 7, label: 'Letzte 7 Tage (Backfill)' },
        { v: 21, label: 'Letzte 21 Tage (großer Backfill)' },
      ].map((opt) =>
        el('option', { value: String(opt.v), selected: state.driveImportDaysBack === opt.v ? true : false }, opt.label)
      )
    );

    const folderList = state.driveFolderLoading
      ? el('p', { className: 'ws-sub' }, 'Durchsuche Google Drive nach Ordnern …')
      : state.driveFolderError
        ? el('div', { className: 'ws-notice err' }, state.driveFolderError)
        : state.driveFolders.length === 0
          ? el('p', { className: 'ws-sub' }, 'Keine passenden Ordner gefunden. Suchbegriff ändern oder Ordner-ID unten eintragen.')
          : el(
              'div',
              { className: 'ws-list' },
              ...state.driveFolders.map((f) =>
                el(
                  'button',
                  {
                    type: 'button',
                    className: 'ws-item',
                    'aria-pressed':
                      (state.driveFolderIdInput || state.selectedDriveFolder?.id) === f.id ? 'true' : 'false',
                    onClick: () => {
                      state.selectedDriveFolder = f;
                      state.driveFolderIdInput = f.id;
                      renderOverlay();
                    },
                  },
                  el('span', { className: 'ws-item-name' }, f.name),
                  el('span', { className: 'ws-item-meta' }, 'Zuletzt geändert: ' + formatIsoShort(f.modifiedTime))
                )
              )
            );

    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card', role: 'dialog', 'aria-modal': 'true' },
        el('div', { className: 'ws-kicker' }, 'Manueller On-Demand-Import'),
        el('h2', { className: 'ws-title' }, 'Health-Sync-CSVs aus Drive'),
        el(
          'p',
          { className: 'ws-sub' },
          'Importiert Health-Sync-CSV-Dateien aus deinem Google-Drive-Ordner direkt in die Firestore-Tabelle BodyMetrics. Der gewählte Ordner wird in Config gespeichert.'
        ),
        state.driveImportNotice ? el('div', { className: 'ws-notice err' }, state.driveImportNotice) : null,
        state.driveImportBusy
          ? el('div', { className: 'ws-notice' }, 'Lade CSVs aus Google Drive und importiere nach Firestore …')
          : null,
        el('label', { className: 'ws-label' }, '1. Health-Sync-Ordner in Google Drive suchen'),
        el(
          'div',
          { className: 'ws-row' },
          folderQueryInput,
          el(
            'button',
            {
              type: 'button',
              disabled: state.driveFolderLoading || state.driveImportBusy,
              onClick: () => runDriveFolderSearch(state.driveFolderQuery),
            },
            'Suchen'
          )
        ),
        folderList,
        el('label', { className: 'ws-label' }, '2. Ordner-ID (wird aus Auswahl übernommen)'),
        folderIdInput,
        el('label', { className: 'ws-label' }, '3. Zeitraum'),
        daysSelect,
        el(
          'div',
          { className: 'ws-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'primary',
              disabled: state.driveImportBusy,
              onClick: handleRunDriveImport,
            },
            state.driveImportBusy ? 'Import läuft …' : 'Health-Sync-CSVs jetzt importieren'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.driveImportBusy,
              onClick: () => {
                state.driveImportModalOpen = false;
                state.dbMenuOpen = true;
                renderOverlay();
              },
            },
            'Zurück'
          )
        )
      )
    );
  } else if (state.pwaIOSGuideOpen) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card', role: 'dialog', 'aria-modal': 'true' },
        el('div', { className: 'ws-kicker' }, 'Handy-App (PWA)'),
        el('h2', { className: 'ws-title' }, 'Auf iPhone / iPad installieren'),
        el(
          'div',
          { className: 'ws-meta-box' },
          el('div', null, '1. Tippe unten in Safari auf das ', el('strong', { style: 'min-width:0' }, 'Teilen-Symbol'), '.'),
          el('div', null, '2. Scrolle nach unten und tippe auf ', el('strong', { style: 'min-width:0' }, 'Zum Home-Bildschirm'), '.'),
          el('div', null, '3. Mit ', el('strong', { style: 'min-width:0' }, 'Hinzufügen'), ' bestätigen – Trainingscoach startet danach im Vollbild wie eine native App.')
        ),
        el(
          'div',
          { className: 'ws-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'primary',
              onClick: () => {
                state.pwaIOSGuideOpen = false;
                renderOverlay();
              },
            },
            'Verstanden'
          )
        )
      )
    );
  } else if (state.dbMenuOpen && state.workspace) {
    const w = state.workspace;
    const usage = state.usageStats;
    const usageEntries = usage && usage.byKind ? Object.entries(usage.byKind).sort((a, b) => (b[1].reads + b[1].writes) - (a[1].reads + a[1].writes)) : [];
    const usageDetails = el(
      'details',
      {
        className: 'ws-meta-box',
        open: usage || state.usageLoading || state.usageError ? true : false,
        onToggle: (e) => {
          if (e.target.open && !state.usageStats && !state.usageLoading) {
            loadFirestoreUsageStats();
          }
        },
      },
      el('summary', { style: 'cursor:pointer;font-weight:700;' }, 'Firestore-Zugriffe seit Serverstart (0 DB-Reads)'),
      state.usageLoading
        ? el('p', { className: 'ws-sub', style: 'margin:8px 0 0;' }, 'Lade Server-Zähler …')
        : state.usageError
          ? el('div', { className: 'ws-notice err', style: 'margin:8px 0 0;' }, state.usageError)
          : usage
            ? el(
                'div',
                { style: 'margin-top:8px;' },
                el(
                  'div',
                  { className: 'ws-usage-grid' },
                  el('div', { className: 'ws-usage-kpi' }, el('b', null, String(usage.reads ?? 0)), el('span', null, 'Lesezugriffe')),
                  el('div', { className: 'ws-usage-kpi' }, el('b', null, String(usage.writes ?? 0)), el('span', null, 'Schreibzugriffe'))
                ),
                usage.since ? el('div', { style: 'font-size:12px;color:var(--mu);margin-bottom:6px;' }, 'Seit ' + formatIsoShort(usage.since)) : null,
                usageEntries.length
                  ? el(
                      'div',
                      { style: 'font-size:13px;max-height:130px;overflow-y:auto;' },
                      ...usageEntries.map(([k, v]) =>
                        el('div', null, `${USAGE_KIND_DE[k] || k}: ${v.reads || 0} R / ${v.writes || 0} W (${v.calls || 0}×)`)
                      )
                    )
                  : el('div', { style: 'font-size:13px;color:var(--mu);' }, 'Noch keine Operationen gezählt.'),
                el(
                  'button',
                  {
                    type: 'button',
                    style: 'margin-top:8px;width:100%;',
                    disabled: state.usageLoading,
                    onClick: loadFirestoreUsageStats,
                  },
                  'Zähler aktualisieren'
                )
              )
            : el('p', { className: 'ws-sub', style: 'margin:8px 0 0;' }, 'Aufklappen zum Laden der Live-Zähler.')
    );

    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card', role: 'dialog', 'aria-modal': 'true' },
        el('div', { className: 'ws-kicker' }, 'Aktive Datenbank'),
        el('h2', { className: 'ws-title' }, 'Firebase Firestore'),
        el(
          'div',
          { className: 'ws-meta-box' },
          el('div', null, el('strong', null, 'Konto:'), state.user?.email || ''),
          el('div', null, el('strong', null, 'Speicher:'), 'Firebase Firestore (kein Live-Sheet)'),
          el('div', null, el('strong', null, 'Tabellen:'), String(w.tabCount || 0)),
          el('div', null, el('strong', null, 'Datensätze:'), w.totalRows != null ? String(w.totalRows) : 'nach Sync sichtbar'),
          w.sourceSheetTitle ? el('div', null, el('strong', null, 'Importiert von:'), w.sourceSheetTitle) : null,
          w.lastSyncedAt ? el('div', null, el('strong', null, 'Letzter Sync:'), formatIsoShort(w.lastSyncedAt)) : null
        ),
        usageDetails,
        state.lastImportReport && state.lastImportReport.importedTabs.length
          ? el(
              'details',
              { className: 'ws-meta-box' },
              el(
                'summary',
                { style: 'cursor:pointer;font-weight:700;' },
                `Importprotokoll: ${state.lastImportReport.tabCount} Tabellen (${state.lastImportReport.totalRows} Zeilen)`
              ),
              el(
                'div',
                { style: 'margin-top:8px;max-height:180px;overflow-y:auto;font-size:13px;' },
                ...state.lastImportReport.importedTabs.map((t) =>
                  el('div', null, `${t.title}: ${t.rows} Zeilen`)
                )
              )
            )
          : null,
        el(
          'div',
          { className: 'ws-actions' },
          el(
            'button',
            {
              type: 'button',
              className: 'primary',
              disabled: state.syncBusy,
              onClick: handleManualSync,
            },
            state.syncBusy ? 'Synchronisiere …' : 'Jetzt aus Firestore neu laden'
          ),
          el(
            'button',
            {
              type: 'button',
              onClick: openSheetImportModal,
            },
            'Aus Google Sheet importieren / aktualisieren'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.exportBusy,
              onClick: handleExportJson,
            },
            state.exportBusy ? 'Exportiere …' : 'Backup als JSON herunterladen'
          )
        ),
        !state.pwaInstalled && (state.pwaDeferredPrompt || state.pwaIsIOS)
          ? el(
              'div',
              null,
              el('hr', { className: 'ws-divider' }),
              el('div', { className: 'ws-kicker' }, 'Handy-App (PWA)'),
              el(
                'div',
                { className: 'ws-actions' },
                el(
                  'button',
                  {
                    type: 'button',
                    onClick: triggerPwaInstall,
                  },
                  state.pwaDeferredPrompt ? 'Als App auf diesem Gerät installieren' : 'Anleitung: Auf iPhone installieren'
                )
              )
            )
          : null,
        el('hr', { className: 'ws-divider' }),
        el('div', { className: 'ws-kicker' }, 'Wartung & On-Demand-Aktionen'),
        el(
          'div',
          { className: 'ws-actions' },
          el(
            'button',
            {
              type: 'button',
              onClick: openDriveImportModal,
            },
            'Health-Sync-CSVs aus Drive importieren'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.screensBusy,
              onClick: handleScreensRetentionPreview,
            },
            state.screensBusy ? 'Prüfe Drive-Screenshots …' : 'Screenshots aufräumen (Drive)'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.catalogBusy,
              onClick: handleManualCatalogSync,
            },
            state.catalogBusy ? 'Lade Modellkatalog …' : 'Modellkatalog aktualisieren (in DB speichern)'
          ),
          el(
            'button',
            {
              type: 'button',
              disabled: state.jobsBusy,
              onClick: handleRunPendingJobsNow,
            },
            state.jobsBusy ? 'Prüfe offene Jobs …' : 'Offene Jobs jetzt ausführen'
          )
        ),
        el(
          'div',
          { className: 'ws-actions-row' },
          el(
            'button',
            {
              type: 'button',
              onClick: () => {
                state.dbMenuOpen = false;
                renderOverlay();
              },
            },
            'Schließen'
          ),
          el('button', { type: 'button', onClick: handleSignOut }, 'Abmelden')
        )
      )
    );
  }

  document.body.appendChild(backdrop);
  renderConfirmModal();
}

// ---------- Boot Auth Listener ----------

function startAuthWatcher() {
  initPwaLifecycle();
  renderOfflineBar();
  renderOverlay();
  onAuthStateChanged(auth, (user) => {
    if (isSigningIn) return;
    if (user) {
      const sameLoadedUser = state.user?.uid === user.uid && state.workspace && state.appBooted && !state.workspaceError;
      state.user = user;
      state.needsAuth = false;
      if (!sameLoadedUser) afterSignedIn(user);
    } else {
      sheetImportAccessToken = null;
      state.user = null;
      state.workspace = null;
      state.needsAuth = true;
      state.isCheckingAuth = false;
      renderOverlay();
    }
  });
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', startAuthWatcher);
} else {
  startAuthWatcher();
}
