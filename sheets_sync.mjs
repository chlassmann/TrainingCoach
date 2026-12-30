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

/** @param {number} col 1-based */
export function colToLetters(col) {
  let n = col;
  let out = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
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

/**
 * Copy an existing Google Spreadsheet in Google Drive, preserving all tabs & structure.
 * Falls back to Sheets API copy if Drive files.copy is blocked by permissions.
 * @param {string} accessToken
 * @param {string} sourceId
 * @param {string} copyName
 */
export async function copySpreadsheet(accessToken, sourceId, copyName) {
  const cleanName = String(copyName || '').trim() || 'Trainingscoach – Kopie';
  try {
    const copied = await googleFetchJson(
      `${DRIVE_API}/files/${encodeURIComponent(sourceId)}/copy?supportsAllDrives=true&fields=id,name,webViewLink,modifiedTime`,
      accessToken,
      {
        method: 'POST',
        body: JSON.stringify({ name: cleanName }),
      }
    );
    return {
      spreadsheetId: String(copied.id),
      title: String(copied.name || cleanName),
      webViewLink: String(copied.webViewLink || `https://docs.google.com/spreadsheets/d/${copied.id}`),
      modifiedTime: copied.modifiedTime || new Date().toISOString(),
      method: 'drive.copy',
    };
  } catch (err) {
    if (!(err instanceof GoogleApiError) || err.status !== 403) throw err;
    // Fallback: clone tabs and values via Google Sheets API v4
    const snap = await hydrateSpreadsheet(accessToken, sourceId);
    const created = await googleFetchJson(SHEETS_API, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        properties: { title: cleanName, timeZone: snap.meta.timeZone || 'Europe/Berlin' },
        sheets: snap.tabs.map((t, index) => ({
          properties: {
            title: t.title,
            index,
            gridProperties: {
              rowCount: Math.max(t.rowCount || 1000, t.values.length + 50),
              columnCount: Math.max(t.colCount || 26, (t.values[0]?.length || 0) + 5),
            },
          },
        })),
      }),
    });
    const newId = String(created.spreadsheetId);
    const valueUpdates = snap.tabs
      .filter((t) => t.values.length > 0)
      .map((t) => ({
        range: `${quoteTab(t.title)}!A1`,
        majorDimension: 'ROWS',
        values: t.values,
      }));
    const BATCH = 15;
    for (let i = 0; i < valueUpdates.length; i += BATCH) {
      await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(newId)}/values:batchUpdate`, accessToken, {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: valueUpdates.slice(i, i + BATCH),
        }),
      });
    }
    return {
      spreadsheetId: newId,
      title: cleanName,
      webViewLink: String(created.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${newId}`),
      modifiedTime: new Date().toISOString(),
      method: 'sheets.clone',
    };
  }
}

/**
 * Flush recorded in-memory sheet mutations back to Google Sheets API v4.
 * @param {string} accessToken
 * @param {string} spreadsheetId
 * @param {Array<any>} mutations
 * @param {Map<string, {sheetId:number, rowCount:number, colCount:number}>} tabMetaMap
 */
export async function flushMutations(accessToken, spreadsheetId, mutations, tabMetaMap) {
  if (!mutations || !mutations.length) return;

  // 1. Structural changes first: newly inserted sheets
  const newSheets = mutations.filter((m) => m.op === 'insertSheet');
  if (newSheets.length) {
    const res = await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        requests: newSheets.map((m) => ({
          addSheet: { properties: { title: m.tab } },
        })),
      }),
    });
    (res?.replies || []).forEach((rep, idx) => {
      const props = rep?.addSheet?.properties;
      if (props) {
        tabMetaMap.set(newSheets[idx].tab, {
          sheetId: Number(props.sheetId),
          rowCount: Number(props.gridProperties?.rowCount ?? 1000),
          colCount: Number(props.gridProperties?.columnCount ?? 26),
        });
      }
    });
  }

  // 2. Process remaining mutations in chronological order (grouping contiguous value writes into batchUpdate)
  const ops = mutations.filter((m) => m.op !== 'insertSheet');
  let pendingValues = [];

  const ensureCapacity = async (tab, endRow, endCol) => {
    const meta = tabMetaMap.get(tab);
    if (!meta) return;
    const reqs = [];
    if (endRow > meta.rowCount) {
      const addRows = endRow - meta.rowCount + 50;
      reqs.push({ appendDimension: { sheetId: meta.sheetId, dimension: 'ROWS', length: addRows } });
      meta.rowCount += addRows;
    }
    if (endCol > meta.colCount) {
      const addCols = endCol - meta.colCount + 5;
      reqs.push({ appendDimension: { sheetId: meta.sheetId, dimension: 'COLUMNS', length: addCols } });
      meta.colCount += addCols;
    }
    if (reqs.length) {
      await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, accessToken, {
        method: 'POST',
        body: JSON.stringify({ requests: reqs }),
      });
    }
  };

  const flushPendingValues = async () => {
    if (!pendingValues.length) return;
    for (const item of pendingValues) {
      await ensureCapacity(item.tab, item.endRow, item.endCol);
    }
    await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: pendingValues.map((item) => ({
          range: item.range,
          majorDimension: 'ROWS',
          values: item.values,
        })),
      }),
    });
    pendingValues = [];
  };

  for (const m of ops) {
    if (m.op === 'setValues') {
      const startCol = colToLetters(m.col);
      const endCol = colToLetters(m.col + m.colCount - 1);
      const endRow = m.row + m.rowCount - 1;
      const range = `${quoteTab(m.tab)}!${startCol}${m.row}:${endCol}${endRow}`;
      pendingValues.push({
        tab: m.tab,
        range,
        endRow,
        endCol: m.col + m.colCount - 1,
        values: m.values,
      });
    } else if (m.op === 'clearSheet') {
      await flushPendingValues();
      await googleFetchJson(
        `${SHEETS_API}/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(quoteTab(m.tab))}:clear`,
        accessToken,
        { method: 'POST', body: JSON.stringify({}) }
      );
    } else if (m.op === 'deleteRows') {
      await flushPendingValues();
      const meta = tabMetaMap.get(m.tab);
      if (meta) {
        await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(spreadsheetId)}:batchUpdate`, accessToken, {
          method: 'POST',
          body: JSON.stringify({
            requests: [
              {
                deleteDimension: {
                  range: {
                    sheetId: meta.sheetId,
                    dimension: 'ROWS',
                    startIndex: m.startRow - 1,
                    endIndex: m.startRow - 1 + m.howMany,
                  },
                },
              },
            ],
          }),
        });
        meta.rowCount = Math.max(1, meta.rowCount - m.howMany);
      }
    }
  }

  await flushPendingValues();
}

function trimRowTrailing(row) {
  const arr = Array.isArray(row) ? row.map((v) => (v === null || v === undefined ? '' : v)) : [];
  let end = arr.length;
  while (end > 0 && arr[end - 1] === '') end--;
  return arr.slice(0, end);
}

function normalizeMatrix(rows) {
  const out = (Array.isArray(rows) ? rows : []).map(trimRowTrailing);
  while (out.length > 0 && out[out.length - 1].length === 0) out.pop();
  return out;
}

function cellEq(a, b) {
  const sa = a === null || a === undefined ? '' : String(a);
  const sb = b === null || b === undefined ? '' : String(b);
  return sa === sb;
}

function rowEq(r1, r2) {
  const len = Math.max(r1.length, r2.length);
  for (let i = 0; i < len; i++) {
    if (!cellEq(r1[i], r2[i])) return false;
  }
  return true;
}

/**
 * Compare a Source Google Sheet snapshot against a Target (copied) Google Sheet snapshot
 * and also evaluate the Target Sheet against the current schema (tabs.json).
 *
 * @param {Awaited<ReturnType<typeof hydrateSpreadsheet>>} sourceSnap
 * @param {Awaited<ReturnType<typeof hydrateSpreadsheet>>} targetSnap
 * @param {Array<{tab:string, kind:string, key:string, columns:Array<{name:string, type:string, enum?:string[]}>}>} [schemaTabs]
 */
export function diffSpreadsheets(sourceSnap, targetSnap, schemaTabs = []) {
  const schemaByTab = new Map((schemaTabs || []).map((t) => [t.tab, t]));
  const targetByTab = new Map((targetSnap?.tabs || []).map((t) => [t.title, t]));
  const sourceByTab = new Map((sourceSnap?.tabs || []).map((t) => [t.title, t]));

  const diffs = [];
  let unchangedCount = 0;

  for (const sTab of sourceSnap?.tabs || []) {
    const tTab = targetByTab.get(sTab.title);
    const sMat = normalizeMatrix(sTab.values);
    const spec = schemaByTab.get(sTab.title);

    if (!tTab) {
      diffs.push({
        tab: sTab.title,
        status: 'missing_in_target',
        sourceRows: Math.max(0, sMat.length - 1),
        targetRows: 0,
        addedCols: sMat[0] || [],
        removedCols: [],
        addedRows: Math.max(0, sMat.length - 1),
        modifiedRows: 0,
        removedRows: 0,
        sampleKeys: [],
      });
      continue;
    }

    const tMat = normalizeMatrix(tTab.values);
    const sHdr = (sMat[0] || []).map((c) => String(c).trim());
    const tHdr = (tMat[0] || []).map((c) => String(c).trim());
    const tHdrSet = new Set(tHdr.filter(Boolean));
    const sHdrSet = new Set(sHdr.filter(Boolean));
    const addedCols = sHdr.filter((c) => c && !tHdrSet.has(c));
    const removedCols = tHdr.filter((c) => c && !sHdrSet.has(c));
    const headerChanged = !rowEq(sHdr, tHdr);

    const sData = sMat.slice(1);
    const tData = tMat.slice(1);

    let addedRows = 0;
    let modifiedRows = 0;
    let removedRows = 0;
    const sampleKeys = [];

    const keyColName = spec && spec.key && spec.key !== '-' ? spec.key : '';
    const sKeyIdx = keyColName ? sHdr.indexOf(keyColName) : -1;
    const tKeyIdx = keyColName ? tHdr.indexOf(keyColName) : -1;

    if (sKeyIdx >= 0 && tKeyIdx >= 0) {
      // Build key -> rows maps (only use keyed diff if keys are unique on both sides)
      const sMap = new Map();
      const tMap = new Map();
      let unique = true;
      for (const r of sData) {
        const k = String(r[sKeyIdx] ?? '').trim();
        if (!k || sMap.has(k)) { unique = false; break; }
        sMap.set(k, r);
      }
      if (unique) {
        for (const r of tData) {
          const k = String(r[tKeyIdx] ?? '').trim();
          if (!k || tMap.has(k)) { unique = false; break; }
          tMap.set(k, r);
        }
      }
      if (unique) {
        for (const [k, sr] of sMap.entries()) {
          if (!tMap.has(k)) {
            addedRows++;
            if (sampleKeys.length < 8) sampleKeys.push(`+ ${k}`);
          } else if (!rowEq(sr, tMap.get(k))) {
            modifiedRows++;
            if (sampleKeys.length < 8) sampleKeys.push(`~ ${k}`);
          }
        }
        for (const k of tMap.keys()) {
          if (!sMap.has(k)) {
            removedRows++;
            if (sampleKeys.length < 8) sampleKeys.push(`- ${k}`);
          }
        }
      } else {
        const maxLen = Math.max(sData.length, tData.length);
        for (let i = 0; i < maxLen; i++) {
          if (i >= tData.length) addedRows++;
          else if (i >= sData.length) removedRows++;
          else if (!rowEq(sData[i], tData[i])) modifiedRows++;
        }
      }
    } else {
      const maxLen = Math.max(sData.length, tData.length);
      for (let i = 0; i < maxLen; i++) {
        if (i >= tData.length) addedRows++;
        else if (i >= sData.length) removedRows++;
        else if (!rowEq(sData[i], tData[i])) modifiedRows++;
      }
    }

    if (headerChanged || addedRows > 0 || modifiedRows > 0 || removedRows > 0) {
      diffs.push({
        tab: sTab.title,
        status: 'changed',
        sourceRows: sData.length,
        targetRows: tData.length,
        headerChanged,
        addedCols,
        removedCols,
        addedRows,
        modifiedRows,
        removedRows,
        sampleKeys,
      });
    } else {
      unchangedCount++;
    }
  }

  const onlyInTarget = (targetSnap?.tabs || [])
    .filter((t) => !sourceByTab.has(t.title))
    .map((t) => t.title);

  // Check Target Sheet against current webapp/schema/tabs.json
  const schemaMissingCols = [];
  for (const spec of schemaTabs || []) {
    if (spec.kind === 'U' || spec.kind === 'V' || !Array.isArray(spec.columns) || !spec.columns.length) continue;
    const tTab = targetByTab.get(spec.tab);
    if (!tTab) {
      schemaMissingCols.push({ tab: spec.tab, type: 'missing_tab', columns: spec.columns.map((c) => c.name) });
      continue;
    }
    const tHdr = (tTab.values?.[0] || []).map((c) => String(c).trim());
    const tHdrSet = new Set(tHdr);
    const missing = spec.columns.map((c) => c.name).filter((name) => !tHdrSet.has(name));
    if (missing.length) {
      schemaMissingCols.push({ tab: spec.tab, type: 'missing_columns', columns: missing });
    }
  }

  return {
    sourceTitle: sourceSnap.meta.title,
    sourceId: sourceSnap.meta.spreadsheetId,
    targetTitle: targetSnap.meta.title,
    targetId: targetSnap.meta.spreadsheetId,
    diffs,
    unchangedCount,
    onlyInTarget,
    schemaFindings: schemaMissingCols,
  };
}

/**
 * Copy selected tabs' exact contents from sourceSnap into targetSpreadsheetId.
 *
 * @param {string} accessToken
 * @param {string} targetSpreadsheetId
 * @param {Awaited<ReturnType<typeof hydrateSpreadsheet>>} sourceSnap
 * @param {Awaited<ReturnType<typeof hydrateSpreadsheet>>} targetSnap
 * @param {string[]} selectedTabNames
 */
export async function applySourceDiff(accessToken, targetSpreadsheetId, sourceSnap, targetSnap, selectedTabNames) {
  const sourceByTab = new Map((sourceSnap?.tabs || []).map((t) => [t.title, t]));
  const targetMetaByTab = new Map(
    (targetSnap?.tabs || []).map((t) => [
      t.title,
      { sheetId: t.sheetId, rowCount: t.rowCount, colCount: t.colCount },
    ])
  );

  const validTabs = (selectedTabNames || []).filter((name) => sourceByTab.has(name));
  if (!validTabs.length) return { updatedTabs: [] };

  // 1. Create any tabs that do not exist yet in target
  const toCreate = validTabs.filter((name) => !targetMetaByTab.has(name));
  if (toCreate.length) {
    const res = await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        requests: toCreate.map((name) => {
          const src = sourceByTab.get(name);
          const rows = src.values || [];
          const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
          return {
            addSheet: {
              properties: {
                title: name,
                gridProperties: {
                  rowCount: Math.max(src.rowCount || 1000, rows.length + 50),
                  columnCount: Math.max(src.colCount || 26, maxCols + 5),
                },
              },
            },
          };
        }),
      }),
    });
    (res?.replies || []).forEach((rep, idx) => {
      const props = rep?.addSheet?.properties;
      if (props) {
        targetMetaByTab.set(toCreate[idx], {
          sheetId: Number(props.sheetId),
          rowCount: Number(props.gridProperties?.rowCount ?? 1000),
          colCount: Number(props.gridProperties?.columnCount ?? 26),
        });
      }
    });
  }

  // 2. Ensure grid dimensions on existing tabs are large enough
  const resizeReqs = [];
  for (const name of validTabs) {
    const src = sourceByTab.get(name);
    const meta = targetMetaByTab.get(name);
    if (!meta) continue;
    const rows = src.values || [];
    const maxCols = rows.reduce((m, r) => Math.max(m, r.length), 1);
    if (rows.length > meta.rowCount) {
      const addRows = rows.length - meta.rowCount + 50;
      resizeReqs.push({ appendDimension: { sheetId: meta.sheetId, dimension: 'ROWS', length: addRows } });
      meta.rowCount += addRows;
    }
    if (maxCols > meta.colCount) {
      const addCols = maxCols - meta.colCount + 5;
      resizeReqs.push({ appendDimension: { sheetId: meta.sheetId, dimension: 'COLUMNS', length: addCols } });
      meta.colCount += addCols;
    }
  }
  if (resizeReqs.length) {
    await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({ requests: resizeReqs }),
    });
  }

  // 3. Clear target tabs and write exact source values in batches
  const existingToClear = validTabs.filter((name) => !toCreate.includes(name));
  if (existingToClear.length) {
    await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}/values:batchClear`, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        ranges: existingToClear.map((name) => quoteTab(name)),
      }),
    });
  }

  const valueUpdates = [];
  for (const name of validTabs) {
    const src = sourceByTab.get(name);
    const rows = Array.isArray(src.values) ? src.values : [];
    if (rows.length > 0) {
      valueUpdates.push({
        range: `${quoteTab(name)}!A1`,
        majorDimension: 'ROWS',
        values: rows,
      });
    }
  }

  const BATCH = 15;
  for (let i = 0; i < valueUpdates.length; i += BATCH) {
    await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}/values:batchUpdate`, accessToken, {
      method: 'POST',
      body: JSON.stringify({
        valueInputOption: 'RAW',
        data: valueUpdates.slice(i, i + BATCH),
      }),
    });
  }

  return { updatedTabs: validTabs };
}

/**
 * Safely apply missing schema columns/tabs & enum validations from webapp/schema/tabs.json
 * (e.g., Sessions.Plan_Snapshot_Json before Rev, WeekPlan.Reason deviation_* enum) without overwriting existing data.
 *
 * @param {string} accessToken
 * @param {string} targetSpreadsheetId
 * @param {Awaited<ReturnType<typeof hydrateSpreadsheet>>} targetSnap
 * @param {Array<{tab:string, kind:string, columns:Array<{name:string, type:string, enum?:string[]}>}>} schemaTabs
 */
export async function applySchemaUpdates(accessToken, targetSpreadsheetId, targetSnap, schemaTabs) {
  const targetByTab = new Map((targetSnap?.tabs || []).map((t) => [t.title, t]));
  const applied = [];

  for (const spec of schemaTabs || []) {
    if (spec.kind === 'U' || spec.kind === 'V' || !Array.isArray(spec.columns) || !spec.columns.length) continue;
    let tTab = targetByTab.get(spec.tab);
    if (!tTab) {
      // Create missing schema tab with header row
      const res = await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}:batchUpdate`, accessToken, {
        method: 'POST',
        body: JSON.stringify({
          requests: [
            {
              addSheet: {
                properties: {
                  title: spec.tab,
                  gridProperties: { rowCount: 1000, columnCount: Math.max(26, spec.columns.length + 5), frozenRowCount: 1 },
                },
              },
            },
          ],
        }),
      });
      const props = res?.replies?.[0]?.addSheet?.properties;
      await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}/values:batchUpdate`, accessToken, {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: [{ range: `${quoteTab(spec.tab)}!A1`, majorDimension: 'ROWS', values: [spec.columns.map((c) => c.name)] }],
        }),
      });
      tTab = {
        sheetId: Number(props?.sheetId ?? 0),
        title: spec.tab,
        rowCount: 1000,
        colCount: Math.max(26, spec.columns.length + 5),
        values: [spec.columns.map((c) => c.name)],
      };
      targetByTab.set(spec.tab, tTab);
      applied.push(`${spec.tab}: Tab angelegt`);
      continue;
    }

    const hdr = (tTab.values?.[0] || []).map((c) => String(c).trim());
    const missing = spec.columns.map((c) => c.name).filter((name) => !hdr.includes(name));
    for (const colName of missing) {
      const revIdx = hdr.indexOf('Rev');
      let targetCol1Based;
      if (revIdx >= 0) {
        // Insert column right before Rev (matches migrateLive.js)
        await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}:batchUpdate`, accessToken, {
          method: 'POST',
          body: JSON.stringify({
            requests: [
              {
                insertDimension: {
                  range: {
                    sheetId: tTab.sheetId,
                    dimension: 'COLUMNS',
                    startIndex: revIdx,
                    endIndex: revIdx + 1,
                  },
                  inheritFromBefore: true,
                },
              },
            ],
          }),
        });
        hdr.splice(revIdx, 0, colName);
        targetCol1Based = revIdx + 1;
      } else {
        targetCol1Based = hdr.length + 1;
        if (targetCol1Based > tTab.colCount) {
          await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}:batchUpdate`, accessToken, {
            method: 'POST',
            body: JSON.stringify({
              requests: [{ appendDimension: { sheetId: tTab.sheetId, dimension: 'COLUMNS', length: 5 } }],
            }),
          });
          tTab.colCount += 5;
        }
        hdr.push(colName);
      }
      const colLet = colToLetters(targetCol1Based);
      await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}/values:batchUpdate`, accessToken, {
        method: 'POST',
        body: JSON.stringify({
          valueInputOption: 'RAW',
          data: [{ range: `${quoteTab(spec.tab)}!${colLet}1`, majorDimension: 'ROWS', values: [[colName]] }],
        }),
      });
      applied.push(`${spec.tab}.${colName}: Spalte ergänzt`);
    }

    // Update WeekPlan.Reason dropdown validation if present so PR #159 deviation_* values are valid
    if (spec.tab === 'WeekPlan') {
      const reasonSpec = spec.columns.find((c) => c.name === 'Reason' && Array.isArray(c.enum));
      const reasonIdx = hdr.indexOf('Reason');
      if (reasonSpec && reasonIdx >= 0) {
        await googleFetchJson(`${SHEETS_API}/${encodeURIComponent(targetSpreadsheetId)}:batchUpdate`, accessToken, {
          method: 'POST',
          body: JSON.stringify({
            requests: [
              {
                setDataValidation: {
                  range: {
                    sheetId: tTab.sheetId,
                    startRowIndex: 1,
                    endRowIndex: Math.max(2, tTab.rowCount),
                    startColumnIndex: reasonIdx,
                    endColumnIndex: reasonIdx + 1,
                  },
                  rule: {
                    condition: {
                      type: 'ONE_OF_LIST',
                      values: reasonSpec.enum.map((v) => ({ userEnteredValue: v })),
                    },
                    strict: true,
                    showCustomUi: true,
                  },
                },
              },
            ],
          }),
        });
        applied.push('WeekPlan.Reason: Enum-Validierung aktualisiert');
      }
    }
  }

  return { applied };
}

