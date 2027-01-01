// Device-independent client state (training session snapshot, readiness gate) stored in the Firestore system table
// _sys_client_state. Pure helpers here; server.mjs does the I/O. One row per key: Key | Value (JSON text) | Device_ID | Updated_At | Rev.
// Conflict policy (user decision 31.12.2026): a device that is not the last writer and holds a stale Rev gets a 409; it then asks the
// user "hier fortsetzen?" and re-sends with force=true (takeover). The previous device sees the 409 on its next save and stops.

export const CLIENT_STATE_TABLE = '_sys_client_state';
export const CLIENT_STATE_KEYS = new Set(['runner', 'safety']);
export const MAX_STATE_CHARS = 300_000; // one Firestore chunk holds <= 420 kB; the runner snapshot is typically 5-40 kB
const HEAD = ['Key', 'Value', 'Device_ID', 'Updated_At', 'Rev'];
const DEVICE_RE = /^[A-Za-z0-9_-]{8,64}$/;

/** @typedef {{value: string, deviceId: string, updatedAt: string, rev: number}} StateEntry */

/** @param {any[][]} matrix @returns {Map<string, StateEntry>} */
export function parseStateMatrix(matrix) {
  /** @type {Map<string, StateEntry>} */
  const out = new Map();
  if (!Array.isArray(matrix) || matrix.length < 2) return out;
  const head = (matrix[0] || []).map((c) => String(c || '').trim());
  const ix = Object.fromEntries(HEAD.map((h) => [h, head.indexOf(h)]));
  if (ix.Key < 0 || ix.Value < 0) return out;
  for (let i = 1; i < matrix.length; i++) {
    const r = matrix[i] || [];
    const key = String(r[ix.Key] ?? '').trim();
    if (!key) continue;
    out.set(key, {
      value: String(r[ix.Value] ?? ''),
      deviceId: ix.Device_ID >= 0 ? String(r[ix.Device_ID] ?? '') : '',
      updatedAt: ix.Updated_At >= 0 ? String(r[ix.Updated_At] ?? '') : '',
      rev: ix.Rev >= 0 ? Number(r[ix.Rev]) || 0 : 0,
    });
  }
  return out;
}

/** @param {Map<string, StateEntry>} map @returns {any[][]} */
export function stateToMatrix(map) {
  const rows = [HEAD.slice()];
  for (const k of Array.from(map.keys()).sort()) {
    const e = /** @type {StateEntry} */ (map.get(k));
    rows.push([k, e.value, e.deviceId, e.updatedAt, e.rev]);
  }
  return rows;
}

/** @param {StateEntry} e */
export function publicEntry(e) {
  let value = null;
  try {
    value = e.value ? JSON.parse(e.value) : null;
  } catch {
    value = null;
  }
  return { value, deviceId: e.deviceId, updatedAt: e.updatedAt, rev: e.rev };
}

/**
 * Validate and apply one PUT. value === null deletes the key.
 * @param {Map<string, StateEntry>} map mutated on success
 * @param {string} key
 * @param {{value?: any, deviceId?: any, baseRev?: any, force?: any}} body
 * @param {string} nowIso
 * @returns {{ok: true, entry: ReturnType<typeof publicEntry>|null, unchanged?: boolean} | {ok: false, status: number, error: string, current?: any}}
 */
export function applyStatePut(map, key, body, nowIso) {
  if (!CLIENT_STATE_KEYS.has(key)) return { ok: false, status: 404, error: `Unbekannter Zustandsschlüssel: ${key}` };
  const deviceId = String((body && body.deviceId) || '');
  if (!DEVICE_RE.test(deviceId)) return { ok: false, status: 400, error: 'Geräte-ID fehlt oder ist ungültig.' };
  const hasValue = body && body.value !== undefined && body.value !== null;
  const text = hasValue ? JSON.stringify(body.value) : '';
  if (text.length > MAX_STATE_CHARS) return { ok: false, status: 413, error: 'Zustand zu groß für die Datenbank.' };
  const cur = map.get(key);
  const baseRev = Number(body && body.baseRev) || 0;
  if (cur && !(body && body.force === true) && cur.deviceId !== deviceId && cur.rev !== baseRev) {
    return { ok: false, status: 409, error: 'Auf einem anderen Gerät geändert.', current: publicEntry(cur) };
  }
  if (!hasValue) {
    if (!cur) return { ok: true, entry: null, unchanged: true };
    map.delete(key);
    return { ok: true, entry: null };
  }
  if (cur && cur.deviceId === deviceId && cur.value === text) {
    return { ok: true, entry: publicEntry(cur), unchanged: true };
  }
  const entry = { value: text, deviceId, updatedAt: nowIso, rev: (cur ? cur.rev : 0) + 1 };
  map.set(key, entry);
  return { ok: true, entry: publicEntry(entry) };
}
