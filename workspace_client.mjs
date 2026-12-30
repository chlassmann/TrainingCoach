import { initializeApp } from 'firebase/app';
import { getAuth, signInWithPopup, GoogleAuthProvider, onAuthStateChanged, signOut } from 'firebase/auth';
import firebaseConfig from './firebase-applet-config.json';

const SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/spreadsheets',
];

const STORAGE_KEY = 'tc.datasource.v1';
const CACHE_KEYS_TO_CLEAR = [
  'tc.bootstrap.v1',
  'tc.bootstrap.v2',
  'tc.formcatalog.v3',
  'tc.screens.week.v1',
  'tc.screens.inbox.v1',
  'tc.screens.body.v1',
  'tc.screens.readiness.v1',
];

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const provider = new GoogleAuthProvider();
SCOPES.forEach((scope) => provider.addScope(scope));

// Strictly in-memory OAuth access token (never written to localStorage/sessionStorage)
let cachedAccessToken = null;
let isSigningIn = false;

const state = {
  isCheckingAuth: true,
  needsAuth: true,
  isLoggingIn: false,
  authNotice: '',
  user: null,
  activeSheet: loadSavedSheet(),
  appBooted: false,
  wizardOpen: false,
  sheetMenuOpen: false,
  diffModalOpen: false,
  diffSourceInput: '',
  diffLoading: false,
  diffApplying: false,
  diffError: '',
  diffReport: null,
  diffSelectedTabs: new Set(),
  diffApplySchema: true,
  searchQuery: 'Trainingscoach',
  searchLoading: false,
  searchError: '',
  driveFiles: [],
  selectedSource: null,
  urlInput: '',
  urlChecking: false,
  copyNameInput: '',
  wizardNotice: '',
  wizardBusy: false,
  confirmDialog: null,
  syncBusy: false,
};

function loadSavedSheet() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && parsed.spreadsheetId ? parsed : null;
  } catch {
    return null;
  }
}

function saveSheetMeta(sheet) {
  try {
    if (!sheet) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(sheet));
  } catch {
    // ignore storage errors
  }
}

function clearBootstrapCache() {
  try {
    for (const key of CACHE_KEYS_TO_CLEAR) localStorage.removeItem(key);
  } catch {
    // ignore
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
  cachedAccessToken = null;
  state.needsAuth = true;
  state.isCheckingAuth = false;
  state.authNotice =
    msg || 'Deine Google-Sitzung ist abgelaufen. Bitte melde dich erneut an – offene Einträge in der Warteschlange bleiben erhalten.';
  renderOverlay();
}

async function apiFetch(url, options = {}) {
  if (!cachedAccessToken) {
    handleUnauthorized('Bitte melde dich mit deinem Google-Konto an.');
    throw new Error('Nicht angemeldet');
  }
  const headers = {
    Authorization: `Bearer ${cachedAccessToken}`,
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(state.activeSheet?.spreadsheetId ? { 'X-Spreadsheet-Id': state.activeSheet.spreadsheetId } : {}),
    ...(state.user?.email ? { 'X-User-Email': state.user.email } : {}),
    ...(options.headers || {}),
  };
  const res = await fetch(url, { ...options, headers });
  const body = await res.json().catch(() => ({}));
  if (res.status === 401) {
    handleUnauthorized(body?.error);
    throw new Error(body?.error || 'Sitzung abgelaufen (401)');
  }
  if (!res.ok) {
    throw new Error(body?.error || `Fehler ${res.status}`);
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

// ---------- Styles (Plates-aligned + official Google Sign-In button) ----------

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
    .ws-list { display: flex; flex-direction: column; gap: var(--tc-gap, 8px); margin: var(--tc-gap, 10px) 0; max-height: 260px; overflow-y: auto; }
    .ws-item {
      display: flex; flex-direction: column; align-items: flex-start; text-align: left; width: 100%;
      padding: var(--tc-card-pad, 10px); margin: 0; border-radius: var(--tc-radius); border: 1.5px solid var(--ln);
      background: var(--card2); color: var(--ink); cursor: pointer;
    }
    .ws-item[aria-pressed="true"] { background: var(--ink); color: var(--bg); border-color: var(--ink); }
    .ws-item[aria-pressed="true"]::before { content: ""; }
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
    .ws-divider { border: 0; border-top: 1px solid var(--ln); margin: var(--tc-gap, 12px) 0; }
    .ws-actions { display: flex; flex-direction: column; gap: var(--tc-gap, 8px); margin-top: var(--tc-gap, 10px); }
    .ws-actions-row { display: flex; flex-wrap: wrap; gap: var(--tc-gap, 8px); margin-top: var(--tc-gap, 10px); }
    .ws-actions-row > button, .ws-actions-row > a { flex: 1 1 140px; margin: 0; text-align: center; }
    .ws-link-btn {
      display: inline-flex; align-items: center; justify-content: center; text-decoration: none;
      min-height: var(--tc-btn-min, 44px); padding: var(--tc-btn-pad, 6px 12px); border-radius: var(--tc-radius);
      border: 1.5px solid var(--ctl-border); background: var(--card); color: var(--ink); font-weight: 600; font-size: var(--tc-font, 15px);
    }
    .ws-meta-box {
      background: var(--card2); border: 1px solid var(--ln); border-radius: var(--tc-radius);
      padding: var(--tc-card-pad, 10px); font-size: var(--tc-font-sm, 14px); margin: var(--tc-gap, 8px) 0; line-height: 1.45;
    }
    .ws-meta-box strong { display: inline-block; min-width: 100px; }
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
    #tc-ws-confirm-backdrop {
      position: fixed; inset: 0; z-index: 350; background: rgba(16, 20, 24, 0.78);
      display: flex; align-items: center; justify-content: center; padding: 16px;
    }
    .ws-diff-list { display: flex; flex-direction: column; gap: var(--tc-gap, 8px); margin: var(--tc-gap, 10px) 0; max-height: 290px; overflow-y: auto; }
    .ws-diff-row {
      display: flex; gap: var(--tc-gap, 10px); align-items: flex-start; padding: var(--tc-card-pad, 10px); border-radius: var(--tc-radius);
      border: 1.5px solid var(--ln); background: var(--card2); cursor: pointer;
    }
    .ws-diff-row input[type="checkbox"] { width: var(--tc-check, 20px); height: var(--tc-check, 20px); margin: 2px 0 0; flex: 0 0 auto; }
    .ws-diff-body { flex: 1 1 auto; min-width: 0; font-size: var(--tc-font-sm, 14px); line-height: 1.4; }
    .ws-diff-title { font-weight: 700; font-size: var(--tc-font-md, 15px); }
    .ws-diff-detail { font-size: var(--tc-font-xs, 13px); color: var(--mu); margin-top: 2px; word-break: break-word; }
    .ws-diff-keys { font-size: var(--tc-font-xs, 12px); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; margin-top: 4px; color: var(--ink); opacity: .88; word-break: break-word; }
    /* Official Google Sign-In button style */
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
    const result = await signInWithPopup(auth, provider);
    const credential = GoogleAuthProvider.credentialFromResult(result);
    if (!credential?.accessToken) {
      throw new Error('Kein Google-Zugriffstoken erhalten.');
    }
    cachedAccessToken = credential.accessToken;
    state.user = result.user;
    state.needsAuth = false;
    state.isCheckingAuth = false;
    await afterSignedIn();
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
  cachedAccessToken = null;
  state.user = null;
  state.needsAuth = true;
  state.sheetMenuOpen = false;
  state.diffModalOpen = false;
  state.wizardOpen = false;
  state.confirmDialog = null;
  state.authNotice = 'Du wurdest abgemeldet.';
  renderHeaderControl();
  renderOverlay();
}

async function afterSignedIn() {
  if (state.activeSheet?.spreadsheetId) {
    state.wizardBusy = true;
    renderOverlay();
    try {
      const res = await apiFetch('/api/workspace/connect', {
        method: 'POST',
        body: JSON.stringify({ spreadsheetId: state.activeSheet.spreadsheetId }),
      });
      state.activeSheet = {
        ...state.activeSheet,
        spreadsheetId: res.spreadsheetId,
        title: res.title,
        webViewLink: res.webViewLink,
        tabCount: res.tabCount,
        lastSyncedAt: res.syncedAt,
      };
      saveSheetMeta(state.activeSheet);
      state.wizardOpen = false;
      state.wizardBusy = false;
      bootOrRefreshApp();
      renderHeaderControl();
      renderOverlay();
      return;
    } catch (err) {
      state.wizardBusy = false;
      state.wizardNotice =
        'Das zuletzt verbundene Google Sheet konnte nicht geöffnet werden (' +
        err.message +
        '). Bitte wähle oder kopiere ein Sheet neu.';
      state.activeSheet = null;
      saveSheetMeta(null);
    }
  }
  state.wizardOpen = true;
  renderOverlay();
  await runDriveSearch(state.searchQuery);
}

async function runDriveSearch(query) {
  state.searchLoading = true;
  state.searchError = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/workspace/drive/search?q=' + encodeURIComponent(query || ''));
    state.driveFiles = Array.isArray(res.files) ? res.files : [];
    // Preselect best Trainingscoach match if nothing selected yet
    if (!state.selectedSource && state.driveFiles.length) {
      const best =
        state.driveFiles.find((f) => /Trainingscoach_DB.*MIG-05/i.test(f.name)) ||
        state.driveFiles.find((f) => /Trainingscoach/i.test(f.name)) ||
        state.driveFiles[0];
      selectSourceFile(best);
    }
  } catch (err) {
    state.searchError = err.message || 'Drive-Suche fehlgeschlagen.';
  } finally {
    state.searchLoading = false;
    renderOverlay();
  }
}

function selectSourceFile(file) {
  state.selectedSource = file;
  if (file) {
    const base = String(file.name || 'Trainingscoach').replace(/\s*[–-]\s*Kopie$/i, '');
    state.copyNameInput = `${base} – Kopie`;
  }
  renderOverlay();
}

async function inspectUrlOrId() {
  const raw = state.urlInput.trim();
  if (!raw) return;
  state.urlChecking = true;
  state.wizardNotice = '';
  renderOverlay();
  try {
    const res = await apiFetch('/api/workspace/sheet-meta?input=' + encodeURIComponent(raw));
    selectSourceFile({
      id: res.spreadsheetId,
      name: res.title,
      webViewLink: res.webViewLink,
      tabCount: res.tabCount,
    });
    state.wizardNotice = '';
  } catch (err) {
    state.wizardNotice = err.message || 'Spreadsheet-URL oder ID konnte nicht geladen werden.';
  } finally {
    state.urlChecking = false;
    renderOverlay();
  }
}

function openCopyConfirmation() {
  if (!state.selectedSource) return;
  const targetName = (state.copyNameInput || '').trim() || `${state.selectedSource.name} – Kopie`;
  state.confirmDialog = {
    title: 'Kopie in Google Drive erstellen?',
    body: [
      `Original-Sheet: ${state.selectedSource.name}`,
      `Neue Kopie in deinem Google Drive: ${targetName}`,
      'Alle Tabellenblätter werden vollständig kopiert. Trainingscoach liest und schreibt Trainingsdaten künftig live in diese neue Kopie. Das Original-Sheet bleibt unverändert.',
    ],
    confirmLabel: 'Kopie erstellen & verbinden',
    onConfirm: async () => {
      state.confirmDialog = null;
      state.wizardBusy = true;
      state.wizardNotice = '';
      renderOverlay();
      try {
        const res = await apiFetch('/api/workspace/copy', {
          method: 'POST',
          body: JSON.stringify({
            sourceId: state.selectedSource.id,
            copyName: targetName,
          }),
        });
        state.activeSheet = {
          spreadsheetId: res.spreadsheetId,
          title: res.title,
          sourceId: state.selectedSource.id,
          sourceTitle: state.selectedSource.name,
          webViewLink: res.webViewLink,
          tabCount: res.tabCount,
          lastSyncedAt: res.syncedAt,
        };
        saveSheetMeta(state.activeSheet);
        clearBootstrapCache();
        state.wizardOpen = false;
        state.wizardBusy = false;
        bootOrRefreshApp(true);
        renderHeaderControl();
        renderOverlay();
        if (window.TcNotify) {
          window.TcNotify(`Kopie „${res.title}“ erstellt und als Datenquelle verbunden.`, 'ok');
        }
      } catch (err) {
        state.wizardBusy = false;
        state.wizardNotice = 'Kopie fehlgeschlagen: ' + err.message;
        renderOverlay();
      }
    },
  };
  renderOverlay();
}

function openDirectConnectConfirmation() {
  if (!state.selectedSource) return;
  state.confirmDialog = {
    title: 'Bestehendes Sheet direkt als Datenquelle nutzen?',
    body: [
      `Ausgewähltes Google Sheet: ${state.selectedSource.name}`,
      'Es wird keine Kopie erstellt. Trainingscoach liest und schreibt deine Trainingsdaten künftig direkt live in dieses bestehende Sheet.',
    ],
    confirmLabel: 'Direkt verbinden',
    onConfirm: async () => {
      state.confirmDialog = null;
      state.wizardBusy = true;
      state.wizardNotice = '';
      renderOverlay();
      try {
        const res = await apiFetch('/api/workspace/connect', {
          method: 'POST',
          body: JSON.stringify({ spreadsheetId: state.selectedSource.id }),
        });
        state.activeSheet = {
          spreadsheetId: res.spreadsheetId,
          title: res.title,
          webViewLink: res.webViewLink,
          tabCount: res.tabCount,
          lastSyncedAt: res.syncedAt,
        };
        saveSheetMeta(state.activeSheet);
        clearBootstrapCache();
        state.wizardOpen = false;
        state.wizardBusy = false;
        bootOrRefreshApp(true);
        renderHeaderControl();
        renderOverlay();
        if (window.TcNotify) {
          window.TcNotify(`Datenquelle „${res.title}“ verbunden.`, 'ok');
        }
      } catch (err) {
        state.wizardBusy = false;
        state.wizardNotice = 'Verbindung fehlgeschlagen: ' + err.message;
        renderOverlay();
      }
    },
  };
  renderOverlay();
}

async function handleManualSync() {
  if (!state.activeSheet?.spreadsheetId || state.syncBusy) return;
  state.syncBusy = true;
  renderOverlay();
  try {
    const res = await apiFetch('/api/workspace/sync', { method: 'POST', body: JSON.stringify({}) });
    state.activeSheet = {
      ...state.activeSheet,
      title: res.title || state.activeSheet.title,
      tabCount: res.tabCount,
      lastSyncedAt: res.syncedAt,
    };
    saveSheetMeta(state.activeSheet);
    clearBootstrapCache();
    state.sheetMenuOpen = false;
    renderHeaderControl();
    if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
      window.__TC_REBOOTSTRAP__();
    }
    if (window.TcNotify) {
      window.TcNotify(`Mit Google Sheet „${state.activeSheet.title}“ synchronisiert.`, 'ok');
    }
  } catch (err) {
    if (window.TcNotify) window.TcNotify('Sync fehlgeschlagen: ' + err.message, 'err');
  } finally {
    state.syncBusy = false;
    renderOverlay();
  }
}

function openDiffModal() {
  state.sheetMenuOpen = false;
  state.diffModalOpen = true;
  state.diffError = '';
  state.diffReport = null;
  state.diffSelectedTabs = new Set();
  state.diffApplySchema = true;
  state.diffSourceInput = state.activeSheet?.sourceId || '';
  renderOverlay();
  if (state.diffSourceInput) {
    runSourceDiff(state.diffSourceInput);
  }
}

async function runSourceDiff(sourceInput) {
  const input = String(sourceInput || '').trim();
  if (!input) {
    state.diffError = 'Bitte gib die URL oder ID des Original-Sheets an.';
    renderOverlay();
    return;
  }
  state.diffLoading = true;
  state.diffError = '';
  state.diffReport = null;
  renderOverlay();
  try {
    const report = await apiFetch('/api/workspace/diff-source', {
      method: 'POST',
      body: JSON.stringify({ sourceId: input }),
    });
    state.diffReport = report;
    state.diffSelectedTabs = new Set((report.diffs || []).map((d) => d.tab));
    state.diffApplySchema = (report.schemaFindings || []).length > 0;
    if (state.activeSheet && report.sourceId) {
      state.activeSheet = {
        ...state.activeSheet,
        sourceId: report.sourceId,
        sourceTitle: report.sourceTitle,
      };
      saveSheetMeta(state.activeSheet);
    }
  } catch (err) {
    state.diffError = err.message || 'Vergleich fehlgeschlagen.';
  } finally {
    state.diffLoading = false;
    renderOverlay();
  }
}

function openApplyDiffConfirmation() {
  if (!state.diffReport) return;
  const tabs = Array.from(state.diffSelectedTabs);
  const doSchema = state.diffApplySchema && (state.diffReport.schemaFindings || []).length > 0;
  if (!tabs.length && !doSchema) return;

  const lines = [
    `Original-Sheet: ${state.diffReport.sourceTitle}`,
    `Ziel-Sheet (deine Kopie): ${state.diffReport.targetTitle}`,
  ];
  if (tabs.length) {
    lines.push(`Ausgewählte Tabs (${tabs.length}) werden aus dem Original-Sheet in deine Kopie übernommen: ${tabs.join(', ')}.`);
  }
  if (doSchema) {
    lines.push('Fehlende Schema-Spalten & Validierungen aus PR #167 (z. B. Sessions.Plan_Snapshot_Json, WeekPlan.Reason) werden ergänzt.');
  }

  state.confirmDialog = {
    title: 'Änderungen in deine Kopie übernehmen?',
    body: lines,
    confirmLabel: 'Jetzt übertragen',
    onConfirm: async () => {
      state.confirmDialog = null;
      state.diffApplying = true;
      state.diffError = '';
      renderOverlay();
      try {
        const res = await apiFetch('/api/workspace/apply-source-diff', {
          method: 'POST',
          body: JSON.stringify({
            sourceId: state.diffReport.sourceId,
            tabs,
            applySchema: doSchema,
          }),
        });
        state.activeSheet = {
          ...state.activeSheet,
          tabCount: res.tabCount,
          lastSyncedAt: res.syncedAt,
        };
        saveSheetMeta(state.activeSheet);
        clearBootstrapCache();
        state.diffApplying = false;
        state.diffModalOpen = false;
        state.diffReport = null;
        renderHeaderControl();
        renderOverlay();
        if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
          window.__TC_REBOOTSTRAP__();
        }
        if (window.TcNotify) {
          const parts = [];
          if (res.updatedTabs?.length) parts.push(`${res.updatedTabs.length} Tab(s) übertragen`);
          if (res.schemaApplied?.length) parts.push(`${res.schemaApplied.length} Schema-Update(s)`);
          window.TcNotify(`Änderungen übernommen (${parts.join(', ') || 'aktuell'}).`, 'ok');
        }
      } catch (err) {
        state.diffApplying = false;
        state.diffError = 'Übertragung fehlgeschlagen: ' + err.message;
        renderOverlay();
      }
    },
  };
  renderOverlay();
}

function bootOrRefreshApp(switchedSheet = false) {
  if (!state.appBooted) {
    state.appBooted = true;
    clearBootstrapCache();
    if (typeof window.__TC_BOOT_APP__ === 'function') {
      window.__TC_BOOT_APP__();
    }
  } else if (switchedSheet) {
    if (typeof window.__TC_REBOOTSTRAP__ === 'function') {
      window.__TC_REBOOTSTRAP__();
    } else {
      location.reload();
    }
  }
}

// ---------- UI Rendering ----------

function renderHeaderControl() {
  const header = document.querySelector('header.top');
  if (!header) return;
  let btn = document.getElementById('tc-ws-header-btn');
  if (state.needsAuth || !state.activeSheet) {
    if (btn) btn.remove();
    return;
  }
  if (!btn) {
    btn = document.createElement('button');
    btn.id = 'tc-ws-header-btn';
    btn.type = 'button';
    btn.addEventListener('click', () => {
      state.sheetMenuOpen = true;
      renderOverlay();
    });
    const status = document.getElementById('status');
    header.insertBefore(btn, status || null);
  }
  btn.textContent = '';
  btn.appendChild(el('span', { className: 'ws-dot', 'aria-hidden': 'true' }));
  btn.appendChild(document.createTextNode(state.activeSheet.title || 'Google Sheet'));
  btn.title = `Aktive Datenquelle: ${state.activeSheet.title}`;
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
    ...dlg.body.map((p) => el('p', { className: 'ws-sub' }, p)),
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

  const shouldGate = state.isCheckingAuth || state.needsAuth || !state.activeSheet || state.wizardOpen;
  document.body.classList.toggle('ws-gated', shouldGate);
  renderHeaderControl();

  if (!shouldGate && !state.sheetMenuOpen && !state.diffModalOpen) {
    renderConfirmModal();
    return;
  }

  const backdrop = el('div', {
    id: 'tc-ws-backdrop',
    className: (state.sheetMenuOpen || state.diffModalOpen) && !shouldGate ? 'modal-mode' : '',
  });

  if (state.isCheckingAuth) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card' },
        el('div', { className: 'ws-kicker' }, 'Trainingscoach'),
        el('h1', { className: 'ws-title' }, 'Verbindung wird geprüft …'),
        el('p', { className: 'ws-sub' }, 'Anmeldestatus wird geladen.')
      )
    );
  } else if (state.needsAuth) {
    backdrop.appendChild(
      el(
        'div',
        { className: 'ws-card' },
        el('div', { className: 'ws-kicker' }, 'Trainingscoach · Google Workspace'),
        el('h1', { className: 'ws-title' }, 'Mit Google Sheet verbinden'),
        el(
          'p',
          { className: 'ws-sub' },
          'Melde dich mit deinem Google-Konto an, um dein Trainingscoach-Spreadsheet in Google Drive zu finden, eine vollständige Kopie anzulegen und deine Trainingsdaten live zu lesen und zu speichern.'
        ),
        state.authNotice ? el('div', { className: 'ws-notice' }, state.authNotice) : null,
        el(
          'div',
          { className: 'ws-meta-box' },
          el('div', null, el('strong', null, 'Google Drive:'), 'Original-Sheet suchen & Kopie erstellen'),
          el('div', null, el('strong', null, 'Google Sheets:'), 'Alle 36 Tabs live lesen & Änderungen speichern')
        ),
        createGoogleSignInButton(state.isLoggingIn, handleGoogleLogin)
      )
    );
  } else if (state.wizardOpen || !state.activeSheet) {
    const searchInput = el('input', {
      type: 'search',
      className: 'ws-input',
      value: state.searchQuery,
      placeholder: 'Name in Google Drive suchen (z. B. Trainingscoach) …',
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
    const copyField = el('input', {
      type: 'text',
      className: 'ws-input',
      value: state.copyNameInput,
      placeholder: 'Name der neuen Kopie in Google Drive',
      onInput: (e) => {
        state.copyNameInput = e.target.value;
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
              'Keine passenden Google Sheets gefunden. Probiere einen anderen Suchbegriff oder füge unten direkt die URL ein.'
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
                    onClick: () => selectSourceFile(f),
                  },
                  el('span', { className: 'ws-item-name' }, f.name),
                  el('span', { className: 'ws-item-meta' }, 'Zuletzt geändert: ' + formatIsoShort(f.modifiedTime))
                )
              )
            );

    const card = el(
      'div',
      { className: 'ws-card' },
      el('div', { className: 'ws-kicker' }, `Angemeldet als ${state.user?.email || ''}`),
      el('h1', { className: 'ws-title' }, 'Datenquelle kopieren & verbinden'),
      el(
        'p',
        { className: 'ws-sub' },
        'Wähle dein Original-Spreadsheet (z. B. Trainingscoach_DB (MIG-05 Test)) aus Google Drive oder füge den Link ein. Die App erstellt eine vollständige Kopie mit allen Tabs und nutzt sie live als Datenquelle.'
      ),
      state.wizardNotice ? el('div', { className: 'ws-notice err' }, state.wizardNotice) : null,
      state.wizardBusy ? el('div', { className: 'ws-notice' }, 'Spreadsheet wird kopiert und synchronisiert …') : null,
      el('label', { className: 'ws-label' }, '1. Original-Sheet in Google Drive suchen'),
      el(
        'div',
        { className: 'ws-row' },
        searchInput,
        el('button', { type: 'button', disabled: state.searchLoading, onClick: () => runDriveSearch(state.searchQuery) }, 'Suchen'),
        el(
          'button',
          {
            type: 'button',
            disabled: state.searchLoading,
            onClick: () => {
              state.searchQuery = '';
              runDriveSearch('');
            },
          },
          'Alle'
        )
      ),
      listBox,
      el('label', { className: 'ws-label' }, 'Oder Google-Sheet-URL / ID direkt einfügen'),
      el(
        'div',
        { className: 'ws-row' },
        urlField,
        el('button', { type: 'button', disabled: state.urlChecking, onClick: inspectUrlOrId }, state.urlChecking ? 'Prüfe …' : 'Laden')
      ),
      el('hr', { className: 'ws-divider' }),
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
            el('label', { className: 'ws-label' }, '2. Name für die Kopie in deinem Google Drive'),
            copyField,
            el(
              'div',
              { className: 'ws-actions' },
              el(
                'button',
                {
                  type: 'button',
                  className: 'primary',
                  disabled: state.wizardBusy,
                  onClick: openCopyConfirmation,
                },
                'Kopie erstellen & als Datenquelle verbinden'
              ),
              el(
                'button',
                {
                  type: 'button',
                  disabled: state.wizardBusy,
                  onClick: openDirectConnectConfirmation,
                },
                'Ausgewähltes Sheet direkt verbinden (ohne Kopie)'
              )
            )
          )
        : el('p', { className: 'ws-sub' }, 'Wähle oben ein Spreadsheet aus, um eine Kopie anzulegen.'),
      el(
        'div',
        { className: 'ws-actions-row' },
        state.activeSheet
          ? el(
              'button',
              {
                type: 'button',
                onClick: () => {
                  state.wizardOpen = false;
                  renderOverlay();
                },
              },
              'Zurück zur App'
            )
          : null,
        el('button', { type: 'button', onClick: handleSignOut }, 'Abmelden')
      )
    );
    backdrop.appendChild(card);
  } else if (state.diffModalOpen && state.activeSheet) {
    const rep = state.diffReport;
    const sourceField = el('input', {
      type: 'text',
      className: 'ws-input',
      value: state.diffSourceInput,
      placeholder: 'Original-Sheet URL oder ID (z. B. Trainingscoach_DB)',
      onInput: (e) => {
        state.diffSourceInput = e.target.value;
      },
      onKeydown: (e) => {
        if (e.key === 'Enter') runSourceDiff(state.diffSourceInput);
      },
    });

    const diffListNodes = [];
    if (rep) {
      if (!rep.diffs.length && !(rep.schemaFindings || []).length) {
        diffListNodes.push(
          el('div', { className: 'ws-notice ok' }, `Alle ${rep.unchangedCount} Tabs sind identisch mit dem Original-Sheet und entsprechen dem aktuellen Schema (PR #167).`)
        );
      } else {
        diffListNodes.push(
          el(
            'div',
            { className: 'ws-meta-box' },
            el('div', null, el('strong', null, 'Original:'), rep.sourceTitle),
            el('div', null, el('strong', null, 'Deine Kopie:'), rep.targetTitle),
            el('div', null, el('strong', null, 'Ergebnis:'), `${rep.diffs.length} Tab(s) mit Abweichungen, ${rep.unchangedCount} unverändert`)
          )
        );
      }

      if (rep.diffs.length) {
        const list = el('div', { className: 'ws-diff-list' });
        for (const d of rep.diffs) {
          const checked = state.diffSelectedTabs.has(d.tab);
          const parts = [];
          if (d.status === 'missing_in_target') {
            parts.push(`Neuer Tab (${d.sourceRows} Zeilen)`);
          } else {
            if (d.addedCols?.length) parts.push(`Neue Spalten: ${d.addedCols.join(', ')}`);
            if (d.removedCols?.length) parts.push(`Entfernte Spalten: ${d.removedCols.join(', ')}`);
            if (d.headerChanged && !d.addedCols?.length && !d.removedCols?.length) parts.push('Header-Reihenfolge geändert');
            const rowParts = [];
            if (d.addedRows) rowParts.push(`+${d.addedRows} neu`);
            if (d.modifiedRows) rowParts.push(`~${d.modifiedRows} geändert`);
            if (d.removedRows) rowParts.push(`-${d.removedRows} entfernt`);
            if (rowParts.length) parts.push(`Zeilen: ${rowParts.join(', ')}`);
          }
          const cb = el('input', {
            type: 'checkbox',
            checked: checked ? true : false,
            onChange: (e) => {
              if (e.target.checked) state.diffSelectedTabs.add(d.tab);
              else state.diffSelectedTabs.delete(d.tab);
              renderOverlay();
            },
          });
          list.appendChild(
            el(
              'label',
              { className: 'ws-diff-row' },
              cb,
              el(
                'div',
                { className: 'ws-diff-body' },
                el('div', { className: 'ws-diff-title' }, d.tab),
                el('div', { className: 'ws-diff-detail' }, parts.join(' · ') || 'Inhalt abweichend'),
                d.sampleKeys?.length ? el('div', { className: 'ws-diff-keys' }, d.sampleKeys.join('  |  ')) : null
              )
            )
          );
        }
        diffListNodes.push(list);
      }

      if ((rep.schemaFindings || []).length) {
        const schemaSummary = rep.schemaFindings
          .map((f) => (f.type === 'missing_tab' ? `${f.tab} (Tab fehlt)` : `${f.tab}: ${f.columns.join(', ')}`))
          .join('; ');
        const cbSchema = el('input', {
          type: 'checkbox',
          checked: state.diffApplySchema ? true : false,
          onChange: (e) => {
            state.diffApplySchema = e.target.checked;
            renderOverlay();
          },
        });
        diffListNodes.push(
          el(
            'label',
            { className: 'ws-diff-row' },
            cbSchema,
            el(
              'div',
              { className: 'ws-diff-body' },
              el('div', { className: 'ws-diff-title' }, 'Schema-Update (PR #167) ergänzen'),
              el('div', { className: 'ws-diff-detail' }, schemaSummary)
            )
          )
        );
      }
    }

    const canApply =
      rep &&
      !state.diffApplying &&
      (state.diffSelectedTabs.size > 0 || (state.diffApplySchema && (rep.schemaFindings || []).length > 0));

    const card = el(
      'div',
      { className: 'ws-card', role: 'dialog', 'aria-modal': 'true' },
      el('div', { className: 'ws-kicker' }, 'Original-Sheet vergleichen'),
      el('h2', { className: 'ws-title' }, 'Änderungen aus Original-Sheet'),
      el(
        'p',
        { className: 'ws-sub' },
        'Vergleicht dein Original-Sheet mit deiner aktuellen Kopie sowie dem PR-#167-Schema und überträgt ausgewählte Tabs gezielt.'
      ),
      state.diffError ? el('div', { className: 'ws-notice err' }, state.diffError) : null,
      state.diffLoading ? el('div', { className: 'ws-notice' }, 'Lade beide Google Sheets und vergleiche Tabs …') : null,
      state.diffApplying ? el('div', { className: 'ws-notice' }, 'Übertrage Änderungen in deine Kopie …') : null,
      el('label', { className: 'ws-label' }, 'Original-Sheet (URL oder ID)'),
      el(
        'div',
        { className: 'ws-row' },
        sourceField,
        el(
          'button',
          {
            type: 'button',
            disabled: state.diffLoading || state.diffApplying,
            onClick: () => runSourceDiff(state.diffSourceInput),
          },
          state.diffLoading ? 'Prüfe …' : 'Vergleichen'
        )
      ),
      ...diffListNodes,
      el(
        'div',
        { className: 'ws-actions' },
        canApply
          ? el(
              'button',
              {
                type: 'button',
                className: 'primary',
                disabled: state.diffApplying,
                onClick: openApplyDiffConfirmation,
              },
              `Ausgewählte Änderungen übernehmen (${state.diffSelectedTabs.size} Tab${state.diffSelectedTabs.size === 1 ? '' : 's'})`
            )
          : null,
        el(
          'button',
          {
            type: 'button',
            disabled: state.diffApplying,
            onClick: () => {
              state.diffModalOpen = false;
              renderOverlay();
            },
          },
          'Schließen'
        )
      )
    );
    backdrop.appendChild(card);
  } else if (state.sheetMenuOpen && state.activeSheet) {
    const s = state.activeSheet;
    const card = el(
      'div',
      { className: 'ws-card', role: 'dialog', 'aria-modal': 'true' },
      el('div', { className: 'ws-kicker' }, 'Aktive Live-Datenquelle'),
      el('h2', { className: 'ws-title' }, s.title || 'Google Sheet'),
      el(
        'div',
        { className: 'ws-meta-box' },
        el('div', null, el('strong', null, 'Konto:'), state.user?.email || ''),
        el('div', null, el('strong', null, 'Sheet-ID:'), s.spreadsheetId),
        s.sourceTitle ? el('div', null, el('strong', null, 'Kopiert von:'), s.sourceTitle) : null,
        s.tabCount ? el('div', null, el('strong', null, 'Tabellenblätter:'), String(s.tabCount)) : null,
        s.lastSyncedAt ? el('div', null, el('strong', null, 'Letzter Sync:'), formatIsoShort(s.lastSyncedAt)) : null
      ),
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
          state.syncBusy ? 'Synchronisiere …' : 'Jetzt mit Google Sheet synchronisieren'
        ),
        el(
          'button',
          {
            type: 'button',
            onClick: openDiffModal,
          },
          'Änderungen aus Original-Sheet prüfen & übernehmen'
        ),
        el(
          'a',
          {
            className: 'ws-link-btn',
            href: s.webViewLink || `https://docs.google.com/spreadsheets/d/${s.spreadsheetId}`,
            target: '_blank',
            rel: 'noopener noreferrer',
          },
          'In Google Sheets öffnen'
        ),
        el(
          'button',
          {
            type: 'button',
            onClick: () => {
              state.sheetMenuOpen = false;
              state.wizardOpen = true;
              state.selectedSource = null;
              renderOverlay();
              runDriveSearch(state.searchQuery);
            },
          },
          'Datenquelle wechseln / neu kopieren'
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
              state.sheetMenuOpen = false;
              renderOverlay();
            },
          },
          'Schließen'
        ),
        el('button', { type: 'button', onClick: handleSignOut }, 'Abmelden')
      )
    );
    backdrop.appendChild(card);
  }

  document.body.appendChild(backdrop);
  renderConfirmModal();
}

// ---------- Boot Auth Listener ----------

function startAuthWatcher() {
  renderOverlay();
  onAuthStateChanged(auth, (user) => {
    if (user && cachedAccessToken) {
      state.user = user;
      state.needsAuth = false;
      state.isCheckingAuth = false;
      renderOverlay();
    } else if (!isSigningIn) {
      cachedAccessToken = null;
      state.user = null;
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
