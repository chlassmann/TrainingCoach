# Perspective: UI robustness and flexibility (Apps Script HtmlService)

Scope: client architecture, offline bridging, write path, deploy, tests. Builds on `00-context.md`.

## 1. Client architecture
- One single-page app, one `doGet` (no `?view=` HTML blobs as JS string constants like the example). `doGet` returns
  `HtmlService.createTemplateFromFile('index').evaluate()` with viewport meta and `XFrameOptionsMode` left default.
- Split sources into files and stitch with `<?!= include('css/app') ?>` / `include('js/store')`. Files, by module:
  `css/app`, `js/core` (state store, event bus, router), `js/api` (the only place that calls `google.script.run`),
  `js/queue` (write queue), `js/screens/{today,session,body,prefs,coach}`, `js/format`. Plain ES2017 modules via
  IIFE namespaces (no bundler needed, no `import` inside HtmlService). `include()` must use `getContent()` only
  (never `evaluate()` on user data) to avoid template injection.
- Screens are state-driven render functions over one store; no screen talks to the server directly.
- Wrap `google.script.run` in a Promise with timeout (default 25 s) plus `withFailureHandler`; never trust
  `withSuccessHandler` to fire (page unload, sandbox reload). Server returns a uniform envelope
  `{ok, data, err:{code,msg,retryable}, serverTs, schemaV}`; throw nothing across the boundary except via envelope.

## 2. Pre-load bundle (session start)
- One call `bootstrap(clientVersion)` returns: today's session plan, last values per exercise and gym (`last --gym`
  logic), preferences, week volume, readiness state, open flags, schemaV, server build id. Target 1 call, <3 s,
  built from one batched `getValues()` per tab (never per-row reads). Cache the bundle server-side in
  CacheService (6 h max, key per data version) and invalidate on every write.
- Client stores bundle + timestamp in storage; on start show cached bundle instantly (stale-while-revalidate),
  then refresh. If `build id` differs from the loaded client, show "reload" banner (see section 8).
- Mid-session set logging needs no server read: all values come from the bundle; only weight-adaptation and
  new-device baseline need a round trip, and those degrade to local rules when offline (flagged "provisional").

## 3. Local write queue
- Storage choice: `localStorage` is the default (works in the sandbox iframe, synchronous, ~5 MB, enough for a day of
  sets as small JSON). IndexedDB is available in the googleusercontent iframe but can be blocked by browser
  privacy settings and partitioned storage; treat both as best-effort: feature-detect, fall back to in-memory plus
  a visible "unsaved data" warning. Keep a mirror: write queue to `localStorage` on every enqueue, then flush.
  Open question: storage partitioning may isolate by deployment URL; a new deployment URL = empty queue (see 8).
- Queue item: `{opId (UUID v4, created at tap), type, payload, createdAt, attempts, state}`. States: `pending ->
  inflight -> acked | failed-retryable | failed-permanent`. Persist `inflight` as `pending` on reload.
- Flush triggers: enqueue, `online` event, visibilitychange, timer (15 s). Single flusher (tab lock via a
  `localStorage` lease with timestamp) so two tabs never double-send; ordering preserved per session.
- `beforeunload` cannot rely on async; the persisted queue is the safety net. Export-to-clipboard as last resort.

## 4. Idempotency and server dedup
- Every mutation carries `opId`. Server keeps an `Ops` tab (or hidden column on event log): `opId, type, ts, result`.
  Dedup check inside the lock: if `opId` exists return the stored result, do not write again. Same principle as the
  repo pitfall "doppeltes Anhaengen" (`append` skips exact duplicates).
- Deterministic natural key for sets: `sessionId|exercise|setNo` as secondary key, so a re-keyed retry still cannot duplicate.
- Retry/backoff: exponential 2, 4, 8, 16, 30 s with jitter, cap 30 s, unlimited while offline, max 8 attempts for
  server errors then mark `failed-permanent` and surface it. Retry only `retryable` errors (lock busy, timeout, 5xx);
  validation errors never retry.
- Conflicts: single user, but two devices possible. Writes are events (append), so no conflict. For mutable
  records (preferences, plan) use `rev` counter: client sends `baseRev`; server rejects stale with current record,
  client shows a diff and merges field-wise (last-writer-wins per field is acceptable for one user).

## 5. Optimistic UI and latency budget
- Set row states: saved-local (grey tick) -> acked (solid tick) -> failed (red, tap to retry). UI never blocks on
  the network; inputs stay editable until acked (edit becomes a new op referencing the same natural key).
- Budgets (p95, mobile): tap-to-visual feedback <100 ms; set log local commit <50 ms; ack <3 s; bootstrap <3 s;
  weight-adaptation / baseline answer <4 s (pure deterministic server code, no LLM); LLM chat/review streaming
  not available in Apps Script, so show a progress state and poll an async job (trigger or `UrlFetchApp` within
  the 6-min cap) rather than hold one call open; poll every 2-3 s with a job id.
- Show a global sync pill: "all saved / 3 pending / offline / error (tap)".

## 6. Sheet write strategy
- Primary data = append-only event tabs (`Sets`, `BodyWeek`, `Readiness`, `Ops`), one row per event, never rewritten.
  Current state (preferences, plan horizon, config) = small keyed tabs with upsert by key. Derived views (volume,
  last values) are computed or cached, not hand-maintained. Append-only fits LockService: the lock is held ~100-300 ms.
- Batch: client flushes up to N queued ops in one `batchWrite(ops[])` call; server takes the ScriptLock once
  (`tryLock(8000)`), dedups, then one `setValues` on a contiguous range via `getLastRow()+1` computed inside the lock.
  Avoid per-cell `setValue`, avoid `appendRow` in loops, call `SpreadsheetApp.flush()` before releasing.
- Lock scope: write path only. LLM calls, Drive work and reviews run outside the lock (the example's maintenance
  lease with token and 35-min expiry is the right pattern for long jobs). Return a retryable `LOCK_BUSY` instead of throwing text.
- Quotas: 30 concurrent executions, so the queue must serialize per client; UrlFetch daily quota matters only for LLM.

## 7. Input validation and injection
- Validate on server, always (client validation is UX only): types, ranges (reps 0-50, weight 0-500, RIR 0-5), enums
  from config, string length caps, known exercise or flagged "new exercise". Reject with field-level error codes.
- Formula injection: every free-text cell passes `safeText` (prefix zero-width/apostrophe when starting with
  `= + - @` and also tab/CR). Apply in one central `toCell(key, value)` driven by the header schema, not per call site.
- Never render user text via `innerHTML`; use `textContent`. Escape on server-side templates (`<?= ?>` auto-escapes, `<?!= ?>` does not).
- Single-user: deploy "execute as me, access only myself"; still validate the `Session.getActiveUser()` equals owner,
  and keep the LiteLLM key only in Script Properties, never in the bundle.

## 8. Versioning, deploy, migrations
- Use a versioned deployment for the phone URL (stable `/exec`), updated by "manage deployments -> new version" via
  `clasp deploy -i <id>`; keep `/dev` (HEAD) only for the owner's testing. Never edit-and-forget on HEAD: HEAD changes
  instantly and can break a mid-session client. The deploy id stays constant, so localStorage survives.
- Embed `BUILD_ID` and `SCHEMA_V` in server and client; every envelope returns them. Mismatch in client: finish
  the current set, then show a reload banner; never auto-reload with a non-empty queue.
- Version in git (clasp), not in function names. Rollback = redeploy previous version.
- Schema migrations: header row is the schema. `migrate()` runs once under lock, steps numbered (`M003_add_Readiness`),
  records applied steps in a `Meta` tab, only additive changes (add columns at the end, never rename or reorder);
  read columns by header name, never by index. Take a Drive copy of the spreadsheet before any destructive step.
  Server rejects clients whose `schemaV` is older than the minimum supported.

## 9. Error reporting and telemetry
- `Log` tab (append-only, capped by a daily trim trigger): `ts, build, level, area, opId, code, msg, ctx(json)`.
  Client `window.onerror` / `unhandledrejection` / failed ops go through `logClient()` (batched, queued, throttled to
  20 per minute, truncated to 1 KB). Server wraps each public function in `guard(fn)` that logs and returns the envelope.
- Data-quality tab (example's `Datenqualitaet`) = validation findings per record with priority and treatment; keep it,
  but separate from the runtime log. Add per-action timing (`ms`) to size the latency budget with real data.

## 10. Automated tests
- Layer 1: pure logic (volume, double progression, readiness, dedup, validation, `safeText`) lives in files with no
  Apps Script globals, exported via a guarded `if (typeof module !== 'undefined')`, tested in Node with `node:test`.
  Ports of `training_tools.py` get golden-file tests against the Python output (same CSV in, same numbers out).
- Layer 2: Node harness with mocks for `SpreadsheetApp`, `LockService`, `CacheService`, `PropertiesService`,
  `Utilities.getUuid`, `UrlFetchApp`, loaded through `vm` so the real `.gs` files run. Cover: duplicate `opId`, lock busy,
  batch partial failure, migration idempotence, schema additions.
- Layer 3: `QA_Systemtest` pattern kept, but as an in-sheet `RUN_SYSTEMTEST()` writing PASS/FAIL rows to a tab against a
  throwaway test spreadsheet (never prod), plus a client test page (Playwright with a stubbed `google.script.run`)
  that kills the network and checks queue replay. Definition of done = also click through the deployed app.
- Each escaped bug gets a regression test (user's global rule) and a line in the Known-pitfalls list.

## 11. Lessons from the example Code.gs
Keep: `HEADERS` objects per tab (as schema source); `withLock` with short `tryLock` and friendly error; token-based
maintenance lease for long jobs; central `safeText`/`cell` guard; `requireMenuContext` to keep admin functions
unreachable from `google.script.run` (also: end admin function names with `_`); `Datenqualitaet` and `QA_Systemtest` tabs; UUID row ids; `Properties`-held
installation id. Avoid: ~3,900 lines in one file; versioned function suffixes (`V5`, `V711`, `V7201`) which make every
fix a rename and hide dead code (use git and `BUILD_ID`); HTML embedded as JS string constants and `replace('</body>')`
routing hacks; upsert with row scans for hot paths; `withPropsLock` falling back to unlocked writes; shared passphrase
tokens in CacheService (unneeded for single user); sync-to-coach-sheet machinery (not needed).

## Open questions
- Is IndexedDB actually reliable on the owner's phone browser inside the `googleusercontent` iframe (test early)?
- Can the LiteLLM job pattern use time-driven triggers (min 1 min granularity) or must it be an in-call `UrlFetch` poll?
- Acceptable to require a one-time online reload after each deploy?

## Conflicts with 00-context.md
- None blocking. Note: "idempotent client IDs" is extended to a server-side `Ops` dedup tab; "localStorage/IndexedDB" is narrowed to localStorage-first.
