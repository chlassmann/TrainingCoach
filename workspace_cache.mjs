// Per-user runtime cache with a cheap change check instead of a periodic full re-read of the whole workspace.
//
// Before: every 120 s (and after every write error) the server re-read every table and every chunk (~100+ reads), kept alive by the
// client's 5 s pollers. Now: at most every CHECK_INTERVAL_MS (60 s, raised from 15 s) one query "tables with updatedAt > cursor"
// (1 read when nothing changed); only tables another writer changed are reloaded. Every table write bumps its meta `updatedAt`
// (saveTablesToFirestore), our own writes are recognised by the `updatedAt` the commit returned. Without the composite index
// (firestore.indexes.json) the check fails with 400/412 and the cache falls back to a periodic full hydrate (FULL_REFRESH_MS = 30 min).
// Write errors no longer drop the cache: the tables of the failed flush are saved again before the next request (after
// MAX_SAVE_RETRIES failures the cache is rebuilt). A full hydrate every SAFETY_HYDRATE_MS (4 h, raised from 30 min) catches tables
// deleted or renamed elsewhere — deliberately trading up to 4 h delay on rare external table deletes/renames for far fewer reads.

export const CHECK_INTERVAL_MS = 60_000;
export const FULL_REFRESH_MS = 30 * 60_000; // fallback while composite index is missing/unavailable (raised from 2 min to avoid runaway reads)
export const CHECK_RETRY_MS = 10 * 60_000;
/** Safety net: a full hydrate every 4 h (deliberately raised from 30 min) catches tables deleted or renamed elsewhere. */
export const SAFETY_HYDRATE_MS = 4 * 60 * 60_000;
/** The change query looks this far behind the cursor: `updatedAt` is the time a write was received, which can be a little before
 * it became visible. Re-seen tables are skipped by their known `updatedAt`, so the overlap costs at most a few reads. */
export const CURSOR_OVERLAP_MS = 10_000;
/** A failed flush is retried before each request; after this many failures the cache is rebuilt from Firestore. */
export const MAX_SAVE_RETRIES = 3;
export const CHANGE_QUERY_LIMIT = 200;

/**
 * @typedef {{
 *   runtime: any, meta: any, persistedState: Map<string, any>, syncedAt: string, syncedMs: number, ownerEmail: string,
 *   syncCursor: string, lastCheckMs: number, hydratedMs: number, unsavedTables: Set<string>, saveFailures: number
 * }} CacheEntry
 */

/**
 * @param {{
 *   hydrate: (idToken: string, uid: string) => Promise<any>,
 *   listChanged: (idToken: string, uid: string, sinceIso: string) => Promise<{ docs: Array<{id: string, data: any}>, readTime: string }>,
 *   loadTableFromMetaDoc: (idToken: string, uid: string, doc: {id: string, data: any}, previous?: any) => Promise<{ tableId: string, title: string, values: any[][], persisted: any }>,
 *   saveTables: (idToken: string, uid: string, tables: Array<{ title: string, values: any[][] }>, persistedState: Map<string, any>) => Promise<any>,
 *   createRuntime: (snapshot: any, ownerEmail: string) => any,
 *   isSystemTable: (title: string) => boolean,
 *   systemPropsTable: string,
 *   notInitialized: () => Error,
 *   now?: () => number,
 *   log?: { warn: (...a: any[]) => void },
 * }} deps
 */
export function createWorkspaceCache(deps) {
  const now = deps.now || Date.now;
  const log = deps.log || console;
  /** @type {Map<string, CacheEntry>} */
  const pool = new Map();
  let checkDisabledUntil = 0;

  /** @param {string} uid @param {any} snapshot @param {string} ownerEmail */
  function adopt(uid, snapshot, ownerEmail) {
    const t = now();
    /** @type {CacheEntry} */
    const entry = {
      runtime: deps.createRuntime(snapshot, ownerEmail),
      meta: snapshot.meta,
      persistedState: snapshot.persistedState,
      syncedAt: new Date(t).toISOString(),
      syncedMs: t,
      ownerEmail,
      syncCursor: String(snapshot.syncCursor || ''),
      lastCheckMs: t,
      hydratedMs: t,
      unsavedTables: new Set(),
      saveFailures: 0,
    };
    pool.set(uid, entry);
    return entry;
  }

  /** @param {string} uid @param {string} idToken @param {string} ownerEmail */
  async function fullHydrate(uid, idToken, ownerEmail) {
    const snapshot = await deps.hydrate(idToken, uid);
    if (!snapshot || !snapshot.tabs.length) {
      pool.delete(uid);
      throw deps.notInitialized();
    }
    return adopt(uid, snapshot, ownerEmail);
  }

  /**
   * Save the tables of a failed flush again from the runtime (the in-memory edits are the truth; the diff state was not advanced,
   * so every changed chunk and the meta touch are sent again). Reloading them from Firestore instead could read a torn state
   * (chunks written, meta not) and drop the edits.
   * @param {CacheEntry} entry @param {string} idToken @param {string} uid
   */
  async function retryUnsaved(entry, idToken, uid) {
    const tables = [];
    for (const title of entry.unsavedTables) {
      const sh = entry.runtime.spreadsheet.getSheetByName(title);
      if (sh) tables.push({ title, values: sh._getRawMatrix() });
    }
    await deps.saveTables(idToken, uid, tables, entry.persistedState);
    entry.unsavedTables.clear();
    entry.saveFailures = 0;
  }

  /**
   * @param {CacheEntry} entry @param {string} idToken @param {string} uid
   * @returns {Promise<'ok' | 'full'>} 'full' = a change the cache cannot apply in place (Script Properties): hydrate everything
   */
  async function applyChanges(entry, idToken, uid) {
    const sinceMs = Date.parse(entry.syncCursor);
    const since = Number.isFinite(sinceMs) ? new Date(sinceMs - CURSOR_OVERLAP_MS).toISOString() : entry.syncCursor;
    const { docs, readTime } = await deps.listChanged(idToken, uid, since);
    if (docs.length >= CHANGE_QUERY_LIMIT) return 'full'; // more changes than one query returns: do not skip the rest
    for (const doc of docs) {
      const known = entry.persistedState.get(doc.id)?.metaUpdatedAt;
      if (known && known === String(doc.data?.updatedAt || '')) continue; // our own write
      const title = String(doc.data?.tableName || doc.id);
      if (deps.isSystemTable(title)) {
        if (title === deps.systemPropsTable) return 'full';
        continue; // other system tables (client state) are not part of the runtime
      }
      const tab = await deps.loadTableFromMetaDoc(idToken, uid, doc, entry.persistedState.get(doc.id) || null);
      entry.runtime.replaceSheetData(tab.title, tab.values);
      entry.persistedState.set(tab.tableId, tab.persisted);
    }
    if (readTime) entry.syncCursor = readTime;
    return 'ok';
  }

  /**
   * The user's runtime, fresh to within `maxStaleMs`.
   * @param {string} uid @param {string} idToken @param {string} ownerEmail
   * @param {{ force?: boolean, maxStaleMs?: number }} [opts]
   * @returns {Promise<CacheEntry>}
   */
  async function get(uid, idToken, ownerEmail, opts = {}) {
    const entry = pool.get(uid);
    if (entry && entry.unsavedTables.size && (opts.force || entry.ownerEmail !== ownerEmail)) {
      // a forced reload must not silently drop edits whose save failed: one more save attempt first
      try {
        await retryUnsaved(entry, idToken, uid);
      } catch (err) {
        if (/** @type {any} */ (err)?.status === 401) throw err;
        log.warn('[Cache] Ungespeicherte Änderungen vor dem Neuladen nicht speicherbar, verworfen:', err instanceof Error ? err.message : String(err));
      }
    }
    if (opts.force || !entry || entry.ownerEmail !== ownerEmail) return fullHydrate(uid, idToken, ownerEmail);

    if (entry.unsavedTables.size) {
      try {
        await retryUnsaved(entry, idToken, uid);
      } catch (err) {
        const status = /** @type {any} */ (err)?.status;
        if (status === 401) throw err;
        entry.saveFailures += 1;
        if (entry.saveFailures < MAX_SAVE_RETRIES) throw err; // the request fails like the flush did; the edits stay in memory
        log.warn('[Cache] Speichern wiederholt gescheitert, verwerfe ungespeicherte Änderungen und lade neu:', err instanceof Error ? err.message : String(err));
        pool.delete(uid);
        return fullHydrate(uid, idToken, ownerEmail);
      }
    }

    const t = now();
    if (t - entry.hydratedMs >= SAFETY_HYDRATE_MS) return fullHydrate(uid, idToken, ownerEmail);
    const maxStale = opts.maxStaleMs ?? CHECK_INTERVAL_MS;
    if (t - entry.lastCheckMs < maxStale) return entry;

    if (!entry.syncCursor || t < checkDisabledUntil) {
      // no change check possible: the old behaviour (periodic full hydrate)
      if (t - entry.syncedMs >= FULL_REFRESH_MS) return fullHydrate(uid, idToken, ownerEmail);
      return entry;
    }

    try {
      if ((await applyChanges(entry, idToken, uid)) === 'full') return fullHydrate(uid, idToken, ownerEmail);
      entry.lastCheckMs = t;
      return entry;
    } catch (err) {
      const status = /** @type {any} */ (err)?.status;
      if (status === 401) throw err;
      if (status === 400 || status === 403 || status === 412) {
        // index not deployed yet (FAILED_PRECONDITION) or rules refuse the query: periodic full hydrate for a while
        checkDisabledUntil = t + CHECK_RETRY_MS;
        log.warn(`[Cache] Änderungsprüfung nicht verfügbar (${status}), alle ${FULL_REFRESH_MS / 1000} s komplett neu laden. Index aus firestore.indexes.json deployt?`);
        if (t - entry.syncedMs >= FULL_REFRESH_MS) return fullHydrate(uid, idToken, ownerEmail);
        return entry;
      }
      log.warn('[Cache] Änderungsprüfung fehlgeschlagen, nutze den Cache:', err instanceof Error ? err.message : String(err));
      entry.lastCheckMs = t; // retry in CHECK_INTERVAL_MS, not on every request (each try is a billed read)
      return entry;
    }
  }

  return {
    get,
    adopt,
    /** @param {string} uid */
    peek: (uid) => pool.get(uid) || null,
    /** @param {string} uid */
    evict: (uid) => {
      pool.delete(uid);
    },
    /** Tables whose flush failed: saved again before the next request instead of dropping the whole cache. @param {string} uid @param {Iterable<string>} titles */
    markUnsaved(uid, titles) {
      const entry = pool.get(uid);
      if (!entry) return;
      for (const t of titles) entry.unsavedTables.add(t);
    },
    /** @param {string} uid */
    touch(uid) {
      const entry = pool.get(uid);
      if (!entry) return;
      entry.syncedMs = now(); // fallback mode: like before, a successful write postpones the periodic full hydrate
      entry.syncedAt = new Date(entry.syncedMs).toISOString();
    },
  };
}
