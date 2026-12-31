const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const SHEETS_API = 'https://sheets.googleapis.com/v4/spreadsheets';

export class GoogleApiError extends Error {
  /** @param {number} status @param {string} message @param {any} [details] */
  constructor(status, message, details) {
    super(message);
    this.name = 'GoogleApiError';
    this.status = status;
    this.details = details;
  }
}

/** @param {string} tabName */
export function quoteTab(tabName) {
  return `'${String(tabName).replace(/'/g, "''")}'`;
}

/** @param {string} url @param {string} accessToken @param {RequestInit} [init] */
async function googleFetchJson(url, accessToken, init = {}) {
  const res = await fetch(url, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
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
    const msg =
      json?.error?.message ||
      (res.status === 401
        ? 'Google-Sitzung abgelaufen. Bitte erneut anmelden.'
        : res.status === 403
          ? 'Kein Zugriff auf diese Google-Datei. Bitte Berechtigungen prüfen.'
          : res.status === 404
            ? 'Das angegebene Google Sheet wurde nicht gefunden.'
            : `Google API Fehler (${res.status})`);
    throw new GoogleApiError(res.status, msg, json);
  }
  return json;
}

/** @param {string} input */
export function extractSpreadsheetId(input) {
  const s = String(input || '').trim();
  if (!s) return '';
  const m = /\/spreadsheets\/d\/([A-Za-z0-9_-]{10,})/.exec(s);
  if (m) return m[1];
  if (/^[A-Za-z0-9_-]{15,}$/.test(s)) return s;
  return '';
}

/**
 * Search Google Spreadsheets in the user's Drive.
 * @param {string} accessToken
 * @param {string} [query]
 */
export async function searchSpreadsheets(accessToken, query = '') {
  const trimmed = String(query || '').trim();
  const escaped = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  let q = "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false";
  if (escaped) q += ` and name contains '${escaped}'`;
  const params = new URLSearchParams({
    q,
    orderBy: 'modifiedTime desc',
    pageSize: '25',
    fields: 'files(id,name,modifiedTime,webViewLink)',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });
  const data = await googleFetchJson(`${DRIVE_API}/files?${params.toString()}`, accessToken);
  return Array.isArray(data?.files) ? data.files : [];
}

/**
 * Fetch spreadsheet title, timezone, and tab metadata.
 * @param {string} accessToken
 * @param {string} spreadsheetId
 */
export async function getSpreadsheetMeta(accessToken, spreadsheetId) {
  const fields = 'spreadsheetId,spreadsheetUrl,properties(title,timeZone),sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))';
  const url = `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}?fields=${encodeURIComponent(fields)}`;
  const data = await googleFetchJson(url, accessToken);
  const tabs = (data?.sheets || []).map((s) => ({
    sheetId: Number(s?.properties?.sheetId ?? 0),
    title: String(s?.properties?.title || ''),
    rowCount: Number(s?.properties?.gridProperties?.rowCount ?? 1000),
    colCount: Number(s?.properties?.gridProperties?.columnCount ?? 26),
  }));
  return {
    spreadsheetId: String(data?.spreadsheetId || spreadsheetId),
    title: String(data?.properties?.title || 'Trainingscoach'),
    timeZone: String(data?.properties?.timeZone || 'Europe/Berlin'),
    webViewLink: String(data?.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}`),
    tabs,
  };
}

/**
 * Hydrate all tabs of a live Google Spreadsheet via batched reads.
 * @param {string} accessToken
 * @param {string} spreadsheetId
 */
export async function hydrateSpreadsheet(accessToken, spreadsheetId) {
  const meta = await getSpreadsheetMeta(accessToken, spreadsheetId);
  const tabData = new Map();
  const nonEmptyTabs = meta.tabs.filter((t) => t.title);

  // Batch up to 40 tabs per request to keep URL length well within limits.
  const CHUNK = 40;
  for (let i = 0; i < nonEmptyTabs.length; i += CHUNK) {
    const slice = nonEmptyTabs.slice(i, i + CHUNK);
    const params = new URLSearchParams({
      valueRenderOption: 'UNFORMATTED_VALUE',
      dateTimeRenderOption: 'FORMATTED_STRING',
    });
    for (const tab of slice) {
      params.append('ranges', quoteTab(tab.title));
    }
    const url = `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchGet?${params.toString()}`;
    const res = await googleFetchJson(url, accessToken);
    const valueRanges = Array.isArray(res?.valueRanges) ? res.valueRanges : [];
    slice.forEach((tab, idx) => {
      const vr = valueRanges[idx];
      const rows = Array.isArray(vr?.values) ? vr.values : [];
      tabData.set(tab.title, rows);
    });
  }

  return {
    meta,
    tabs: meta.tabs.map((t) => ({
      ...t,
      values: tabData.get(t.title) || [],
    })),
  };
}

/** @param {string} url @param {string} accessToken */
async function googleFetchText(url, accessToken) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const text = await res.text();
  if (!res.ok) {
    throw new GoogleApiError(
      res.status,
      res.status === 401
        ? 'Google-Sitzung abgelaufen. Bitte erneut anmelden.'
        : res.status === 403
          ? 'Kein Zugriff auf diese Google-Drive-Datei.'
          : `Google Drive Fehler (${res.status})`
    );
  }
  return text;
}

/**
 * Search Google Drive folders (non-trashed).
 * @param {string} accessToken
 * @param {string} [query]
 */
export async function searchDriveFolders(accessToken, query = '') {
  const trimmed = String(query || '').trim();
  const escaped = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  let q = "mimeType='application/vnd.google-apps.folder' and trashed=false";
  if (escaped) q += ` and name contains '${escaped}'`;
  const params = new URLSearchParams({
    q,
    orderBy: 'modifiedTime desc',
    pageSize: '25',
    fields: 'files(id,name,modifiedTime)',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });
  const data = await googleFetchJson(`${DRIVE_API}/files?${params.toString()}`, accessToken);
  return Array.isArray(data?.files) ? data.files : [];
}

/**
 * Fetch metadata for a single Google Drive folder.
 * @param {string} accessToken
 * @param {string} folderId
 */
export async function getDriveFolderMeta(accessToken, folderId) {
  const url = `${DRIVE_API}/files/${encodeURIComponent(folderId)}?fields=id,name,mimeType,trashed&supportsAllDrives=true`;
  const data = await googleFetchJson(url, accessToken);
  if (!data || data.trashed || data.mimeType !== 'application/vnd.google-apps.folder') {
    throw new GoogleApiError(404, 'Der angegebene Google-Drive-Ordner wurde nicht gefunden.');
  }
  return { id: String(data.id), name: String(data.name || '') };
}

/**
 * Paginated listing of direct children inside a Google Drive folder.
 * @param {string} accessToken
 * @param {string} folderId
 * @param {string} extraFilter
 * @param {string} fields
 * @param {number} maxItems
 */
async function listDriveChildren(accessToken, folderId, extraFilter, fields, maxItems) {
  const escapedId = String(folderId).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  let q = `'${escapedId}' in parents and trashed=false`;
  if (extraFilter) q += ` and ${extraFilter}`;
  const files = [];
  let pageToken = '';
  let truncated = false;

  while (files.length < maxItems) {
    const remaining = maxItems - files.length;
    const params = new URLSearchParams({
      q,
      pageSize: String(Math.min(100, remaining)),
      fields: `nextPageToken,files(${fields})`,
      includeItemsFromAllDrives: 'true',
      supportsAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const data = await googleFetchJson(`${DRIVE_API}/files?${params.toString()}`, accessToken);
    const batch = Array.isArray(data?.files) ? data.files : [];
    files.push(...batch);
    if (!data?.nextPageToken) break;
    if (files.length >= maxItems) {
      truncated = true;
      break;
    }
    pageToken = data.nextPageToken;
  }
  return { files, truncated };
}

/**
 * Download Health Sync CSV files (root + immediate subfolders) modified within `daysBack` days.
 * @param {string} accessToken
 * @param {string} rootFolderId
 * @param {number} [daysBack]
 */
export async function collectHealthSyncDriveTree(accessToken, rootFolderId, daysBack = 2) {
  const MAX_CSV_FILES = 120;
  const CONCURRENCY = 6;
  const back = Math.max(1, Math.min(90, Number(daysBack) || 2));
  const sinceIso = new Date(Date.now() - (back + 1) * 86400000).toISOString();

  const rootMeta = await getDriveFolderMeta(accessToken, rootFolderId);
  const { files: subFolderEntries } = await listDriveChildren(
    accessToken,
    rootMeta.id,
    "mimeType='application/vnd.google-apps.folder'",
    'id,name',
    50
  );

  const csvFilter = `mimeType!='application/vnd.google-apps.folder' and modifiedTime >= '${sinceIso}'`;
  const csvFields = 'id,name,mimeType,createdTime,modifiedTime,parents';

  const folderEntries = [
    { id: rootMeta.id, name: rootMeta.name, isRoot: true },
    ...subFolderEntries.map((f) => ({ id: String(f.id), name: String(f.name || ''), isRoot: false })),
  ];

  const folderFileMap = new Map();
  const toDownload = [];
  let truncated = false;

  for (const folder of folderEntries) {
    if (toDownload.length >= MAX_CSV_FILES) {
      truncated = true;
      folderFileMap.set(folder.id, []);
      continue;
    }
    const { files, truncated: folderTrunc } = await listDriveChildren(
      accessToken,
      folder.id,
      csvFilter,
      csvFields,
      Math.max(1, MAX_CSV_FILES - toDownload.length)
    );
    if (folderTrunc) truncated = true;
    const csvs = files.filter((f) => /\.csv$/i.test(String(f.name || '')));
    const items = csvs.map((f) => ({
      id: String(f.id),
      name: String(f.name || ''),
      mimeType: String(f.mimeType || 'text/csv'),
      createdTime: String(f.createdTime || f.modifiedTime || new Date().toISOString()),
      modifiedTime: String(f.modifiedTime || f.createdTime || new Date().toISOString()),
      parents: Array.isArray(f.parents) ? f.parents.map(String) : [folder.id],
      text: '',
    }));
    folderFileMap.set(folder.id, items);
    toDownload.push(...items);
  }

  let cursor = 0;
  async function worker() {
    while (cursor < toDownload.length) {
      const item = toDownload[cursor++];
      item.text = await googleFetchText(
        `${DRIVE_API}/files/${encodeURIComponent(item.id)}?alt=media&supportsAllDrives=true`,
        accessToken
      );
    }
  }
  const workers = Array.from({ length: Math.min(CONCURRENCY, toDownload.length) }, () => worker());
  await Promise.all(workers);

  return {
    root: {
      id: rootMeta.id,
      name: rootMeta.name,
      files: folderFileMap.get(rootMeta.id) || [],
      folders: subFolderEntries.map((sub) => ({
        id: String(sub.id),
        name: String(sub.name || ''),
        files: folderFileMap.get(String(sub.id)) || [],
        folders: [],
      })),
    },
    truncated,
  };
}

/**
 * Locate the unique `Trainingscoach/screens` folder (or validate an explicit folderId named `screens`).
 * @param {string} accessToken
 * @param {string} [folderIdOpt]
 */
export async function findScreensDriveFolder(accessToken, folderIdOpt = '') {
  const explicitId = String(folderIdOpt || '').trim();
  if (explicitId) {
    const meta = await getDriveFolderMeta(accessToken, explicitId);
    if (meta.name !== 'screens') {
      throw new GoogleApiError(
        400,
        `Ordner "${meta.name}" heißt nicht "screens". Aus Sicherheitsgründen wird nichts gelöscht.`
      );
    }
    return meta;
  }

  const rootParams = new URLSearchParams({
    q: "mimeType='application/vnd.google-apps.folder' and name='Trainingscoach' and trashed=false",
    pageSize: '5',
    fields: 'files(id,name)',
    includeItemsFromAllDrives: 'true',
    supportsAllDrives: 'true',
  });
  const roots = await googleFetchJson(`${DRIVE_API}/files?${rootParams.toString()}`, accessToken);
  const rootList = Array.isArray(roots?.files) ? roots.files : [];
  if (rootList.length !== 1) {
    throw new GoogleApiError(
      404,
      rootList.length === 0
        ? 'Ordner "Trainingscoach" in Google Drive nicht gefunden.'
        : `Ordner "Trainingscoach" ist nicht eindeutig (${rootList.length} Treffer).`
    );
  }
  const { files: subs } = await listDriveChildren(
    accessToken,
    String(rootList[0].id),
    "mimeType='application/vnd.google-apps.folder' and name='screens'",
    'id,name',
    5
  );
  if (subs.length !== 1) {
    throw new GoogleApiError(
      404,
      subs.length === 0
        ? 'Unterordner "Trainingscoach/screens" in Google Drive nicht gefunden.'
        : `Unterordner "screens" ist nicht eindeutig (${subs.length} Treffer).`
    );
  }
  return { id: String(subs[0].id), name: String(subs[0].name || 'screens') };
}

/**
 * List non-trashed files inside a Google Drive folder (for screens retention).
 * @param {string} accessToken
 * @param {string} folderId
 * @param {number} [maxFiles]
 */
export async function listDriveFolderFiles(accessToken, folderId, maxFiles = 2000) {
  const { files, truncated } = await listDriveChildren(
    accessToken,
    folderId,
    "mimeType!='application/vnd.google-apps.folder'",
    'id,name,mimeType,createdTime,modifiedTime,parents',
    maxFiles
  );
  return {
    files: files.map((f) => ({
      id: String(f.id),
      name: String(f.name || ''),
      mimeType: String(f.mimeType || 'application/octet-stream'),
      createdTime: String(f.createdTime || f.modifiedTime || new Date().toISOString()),
      modifiedTime: String(f.modifiedTime || f.createdTime || new Date().toISOString()),
      parents: Array.isArray(f.parents) ? f.parents.map(String) : [folderId],
    })),
    truncated,
  };
}

/**
 * Move a single Google Drive file to the Drive trash (recoverable for 30 days).
 * @param {string} accessToken
 * @param {string} fileId
 */
export async function trashDriveFile(accessToken, fileId) {
  return googleFetchJson(
    `${DRIVE_API}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true&fields=id,trashed`,
    accessToken,
    {
      method: 'PATCH',
      body: JSON.stringify({ trashed: true }),
    }
  );
}


