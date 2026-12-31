# Firestore optimisation: official guidance mapped to this code (2026-12-31)

Starting point: tens of thousands of reads in a short time (analysis 2026-12-31, commit 3cec7cd adds `FS_USAGE_LOG` / `GET /api/db/usage`).
Free quota (Spark / no-cost tier): 50,000 reads, 20,000 writes, 20,000 deletes per day ([quotas](https://firebase.google.com/docs/firestore/quotas)).

## What the docs say (relevant to us)

| # | Guidance | Source |
|---|---|---|
| G1 | Billed: every document read/written/deleted plus index entries read by queries. | [pricing](https://firebase.google.com/docs/firestore/pricing) |
| G2 | Every query costs at least 1 read, even with 0 results; these do not show in the usage dashboard. | [pricing](https://firebase.google.com/docs/firestore/pricing), [billing questions](https://cloud.google.com/firestore/docs/billing-questions) |
| G3 | `get()`/`exists()` in rules are billed reads, also on denied requests; one read per dependent doc per request; limit 10 (single doc/query) / 20 (batch, transaction) lookups. | [rules conditions](https://firebase.google.com/docs/firestore/security/rules-conditions), [pricing](https://firebase.google.com/docs/firestore/pricing) |
| G4 | Write latency and storage are driven by index fan-out: exempt large arrays/maps you never query (limit 40,000 index entries per document). | [best practices](https://firebase.google.com/docs/firestore/best-practices), [index overview](https://firebase.google.com/docs/firestore/query-data/index-overview) |
| G5 | Use cursors, not offsets (skipped docs are billed). | [best practices](https://firebase.google.com/docs/firestore/best-practices) |
| G6 | High sustained write rates to one document cause hotspots/contention; the limit depends on the workload. | [reads/writes at scale](https://firebase.google.com/docs/firestore/understand-reads-writes-scale) |
| G7 | TTL policies delete expired docs (usually within 24 h); TTL deletes are billed (~$0.01 per 100k), not covered by the free quota. | [TTL](https://firebase.google.com/docs/firestore/ttl) |
| G8 | Monitoring: usage dashboard, Query Insights (top queries by billable reads), Cloud Monitoring metric `document/read_ops_count`, budget alerts (alert only, no cap). | [monitor usage](https://firebase.google.com/docs/firestore/monitor-usage), [query insights](https://cloud.google.com/firestore/docs/query-insights) |
| G9 | Security: deny by default, test rules in the emulator. | [security checklist](https://firebase.google.com/support/guides/security-checklist) |

Already fine / not applicable: no offsets (G5), no `onSnapshot` listeners, default-deny rules (G9), queries bounded by `limit`.

## Mapping to the code, ranked by expected saving

### Reads
1. **Full re-hydrate every 120 s** (`server.mjs` `hydrateOrReuseUser`, `MIRROR_TTL_MS`). Replace with a version check: one GET on `users/{uid}` (`updatedAt` bumped by every server write); unchanged → keep the cache; changed → query only `tables` with `updatedAt > lastSync` and reload only their chunks (chunks also carry `updatedAt`). Idle cost drops from ~100+ reads/2 min to 1 read per check. Biggest lever; risk: every write path must bump the stamp.
2. **Cache dropped on every write error** (`flushEntryMutations` → `userPool.delete`) = full hydrate on every following call. Reload only the touched tables, with backoff.
3. **`/api/state` reads meta + all chunks per GET and PUT** (`loadSingleTable`). Keep the table cached and use a commit precondition (`currentDocument.updateTime`) for conflict safety instead of read-before-write (optimistic concurrency, official REST feature).
4. **Rules lookups** (G3): `parentWorkspaceOwned` / `parentTableOwned` cost 1 extra read per single GET and per commit batch per parent. Path-bound `isOwner(userId)` plus `ownerId == uid` in the data already guarantee ownership → remove both (update `firestore.rules.test.ts`). Side effect: the 20-lookup limit no longer caps batches, so `MAX_RULE_SAFE_BATCH` (8) can rise toward 500 writes per commit → far fewer requests (same billed writes, lower latency).
5. **Import / seed hydrate twice, export ignores the cache** (`/api/db/import-sheet`, `/seed-default`, `/export`). Reuse the persisted state after the write; export from the warm cache.
6. **Client pollers keep the clock running**: `debug.js` polls every 5 s without `document.hidden`, retries `api_getSettings` forever; `health_sync.js` refreshes every 5 s while a sync is `done` without result. Gate on visibility, back off, stop on terminal states.

### Writes
7. **Index fan-out on chunk docs** (G4): `rows` (array of up to 150 row maps) and `headers` are indexed by default but never queried. Add single-field index exemptions (new `firestore.indexes.json` `fieldOverrides`, deploy via Firebase CLI/console). Lower write latency and index storage, no behaviour change.
8. **Log tables rewrite all chunks on retention**: deleting rows at the top (`Api_retention.gs`) shifts every row, so every chunk hash changes. Options: (a) retention deletes only whole leading chunks (stable chunk ids, keep an offset), (b) later: logs as one document per entry with a TTL field (G7) and no hydrate at all.
9. **Append-heavy tables** (AppLog, OpsDedup, LlmUsage, ChangeLog) grow the hydrate size over time; with (1) they are read once and then only when changed.

### Monitoring
10. Budget alert in the Google Cloud console; Cloud Monitoring alert on `document/read_ops_count`; check Query Insights for the top read queries; run the server with `FS_USAGE_LOG=1` before/after each step.

## Proposed order
- **Step 1 (quick wins, low risk):** 2, 5, 6, 7 (file only; deploy is a user step), measurement baseline with `FS_USAGE_LOG=1`.
- **Step 2 (rules):** 4 incl. rules tests; rules deploy is a user step.
- **Step 3 (largest saving, design-heavy):** 1 and 3 (version stamp + incremental reload, precondition writes).
- **Step 4 (separate decision):** 8/9 log storage model.
