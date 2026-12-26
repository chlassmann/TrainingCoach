# 05 API requirements: server API, rules module, LLM gateway, LiteLLM proxy, research APIs, Google services

Binding inputs: `decided_rules.md` (append-only, all rows), `00-outline.md`, perspectives (ui-robustness, research-llmops, health, coach).
Everything marked **verify** (quota, limit, header or endpoint behaviour) must be re-checked at build time against the
current vendor documentation; none of it was measured for this design. D4: design only, no implementation code.
Where a perspective note conflicts with a decision, the decision wins (see section 7).

## 0. Conventions

- IDs: `FN-xx` server functions, `RM-xx` rules functions, `LIT-xx` proxy requirements, `EXT-xx` research APIs, `GS-xx` Google services.
- Public server functions are exposed to the browser via `google.script.run`. Admin/trigger functions end with `_` and are
  not callable from the client. Each public function is wrapped by `guard(fn)` which checks `Session.getActiveUser().getEmail() == owner` (D2),
  writes structured entries to Cloud Logging, measures `ms`, and returns the envelope.
- **Response envelope (all FN; the single definition, outline/01/03 point here):**
  `{ ok: bool, data: any|null, err: null | {code, msg}, retryable: bool, schemaV: int, rulesHash: string, serverTs: ISO }`.
  `retryable` is top-level (not inside `err`); optional field-level detail (`field`, `confirmable`) goes into `data` of a `VALIDATION` response or `err.msg`. Dates are ISO `YYYY-MM-DD` everywhere in payloads.
  Nothing is thrown across the boundary. The client rejects any response whose `schemaV` < `MIN_CLIENT_SCHEMA_V` with code `CLIENT_STALE` (reload banner, never with a non-empty queue); a changed `rulesHash` makes the client re-run `bootstrap` (new `RuleParams`/rules version).
- **Error messages are German (D33).** `err.code` stays an English enum (below), `err.msg` is always a short German sentence for the user with decimal comma, for example `VALIDATION`: "Gewicht muss zwischen 30,0 und 200,0 kg liegen.", `LOCK_BUSY`: "Gerade beschäftigt, ich versuche es nochmal.", `BUDGET`: "Budget erreicht, nur Regeln ohne KI verfügbar.", `GATE_BLOCKED`: the fixed safety text, `STALE_REV`: "Wurde inzwischen geändert, bitte neu laden.". Cloud Logging text and developer detail stay English and are never shown. The client maps `err.code` to a German fallback text when `err.msg` is missing. Server-side texts that reach the user (validation hints, safety texts, plan notes) are German constants or German LLM output (04 guardrail 9).
- **Common error codes:** `FORBIDDEN`, `VALIDATION` (field-level, not retryable), `LOCK_BUSY` (retryable), `TIMEOUT` (retryable),
  `UPSTREAM` (LLM/research API 5xx, retryable), `BUDGET` (D12/D29 hard stop, not retryable), `GATE_BLOCKED` (D7, not retryable),
  `STALE_REV` (returns current record), `CLIENT_STALE`, `NOT_FOUND`, `INTERNAL`.
- **Idempotency:** every mutation carries `opId` (UUID v4 created at tap). Inside the ScriptLock the server checks the `OpsDedup` tab
  (`opId, type, ts, result_json`); a known `opId` returns the stored result without writing (applies to every op). Secondary natural key (02, one definition) **only for ops `set_log` and `set_add`**:
  `Session_ID|Slot_ID|Set_No`, so a re-keyed retry cannot duplicate (pitfall "doppeltes Anhaengen"). `Slot_ID` is the stable per-session exercise-instance ID assigned when the exercise is planned or added; reorder (D18) changes only `Exercise_Order`.
  `set_edit` is **not** deduplicated by natural key: it writes a new `Sets` row with `Supersedes_ID` = `Set_ID` of the corrected row. There is no `attemptNo`.
- **Superseded rows:** every reader (`volumeWeek`, `lastLoad`, e1RM trend, week status) uses only `Sets` rows that no other row supersedes. State tabs written via `baseRev` carry `Rev` (STALE_REV on mismatch).
- **Lock scope:** ScriptLock wraps only the Sheet write section (dedup check, `getLastRow()+1`, batched row/block `setValues`, `SpreadsheetApp.flush()`), target hold 100-300 ms. Ordinary interactive callers wait up to 250 ms; background jobs and batches containing `session_start`, `session_finish`, `session_reopen`, `readiness` or `health_flag_discard` wait up to 8000 ms. Every `LlmUsage` append uses the 8000 ms budget independently of `req.sync`. LLM calls, Drive work and research never run under the lock.
  Job claiming uses a short lock plus a lease token in `Jobs` (35 min expiry).
- **Caching:** `bootstrap` result cached in CacheService keyed by data version; every write bumps the version (invalidates).
- **Validation:** server always validates (reps 0-50, weight parsed per D15, RIR 0-5, enums from `Config`, string caps); free text passes the central
  `toCell(key, value)` formula-injection guard (`safeText`).
- **Latency figures** are p95 targets on the owner's phone including Apps Script overhead (cold start can add 1-3 s, **verify**).

### Op_ID and derived ID conventions

- **Server rule (`ApiCore.idOk`, `webapp/server/api_core.js`):** 1-64 chars of `[A-Za-z0-9_:.-]`, no leading `-` (formula character in CSV/Excel exports). One shared function: queue ops, `api_decideProposal` and every other id-checked endpoint use it. The 64 chars include the `OP_`/`JOB_` prefix that jobs add.
- **Queue ops:** `OP_<uuid>`, created at tap. These are the only Op_IDs that land in `OpsDedup`.
- **Direct-endpoint keys** (idempotency of one endpoint call; they go to `Jobs.Op_ID`, not `OpsDedup`): `OP_nl-` natural-language input, `OP_nld-` and `OP_exm-` (decision and exercise-map calls of `client/flow.js` and `client/exmap.js`: client idempotency keys only, never in `OpsDedup`), `OP_hs-` health sync (`client/health_sync.js`), `OP_drivehs-` Drive health-sync import (`server/drive_import_core.js`). `OP_hc-` appears in older sheet rows but not in the code: legacy, UNVERIFIED (probably an earlier health-sync client).
- **One prefix only:** `JobsCore.ensureOpPrefix(id)` prepends `OP_` only if missing; every site that builds or looks up a job Op_ID uses it (no `OP_OP_`).
- **Learning follow-up:** `LearningCore.learningReviewOpId(proposalId, rev)` = `learning-<12 hex of sha256(proposalId)>-<rev>` (proposalIds reach 128 chars). `LearningCore.learningReviewRef(jobId)` bounds the result ref to 64 chars. Earlier rows keep their old, longer ids; they are not rewritten.
- **Content-hash keys:** `PS_<hash>` plan snapshots (`learning_core.js` `snapshotId`) use the canonical content hash as key on purpose (same content = same snapshot). It is not an Op_ID.
- **Derived row ids:** `S_<opId>` single set, `S_<opId>_<n>` skip/superset rows, `RUL_<opId>` preference rule, `CL_<opId>` chat-log message, `CHG_<opId>` ChangeLog entry, `CH_LE_<hash>` learning-experiment change. Characters outside the id set are stripped.
- **Legacy rows in the live sheet:** `SET_<uuid>` (Sets) and `CH_` (ChangeLog) predate the current prefixes. Do not generate them; leave them as they are.

## 1. Server API (google.script.run)

Summary table (details in the items below).

| ID | Function | Kind | Lock | Max latency p95 | Idempotent via |
|---|---|---|---|---|---|
| FN-01 | `bootstrap(sessionDate, clientVersion)` | read | none | 3 s | n/a (read) |
| FN-02 | `batchWrite(ops[])` | write | ScriptLock | 3 s (ack), 25 s hard | per-op `opId` |
| FN-03 | `getLast(exercise, gym)` | read | none | 1.5 s | n/a |
| FN-04 | `saveReadiness(opId, payload)` | write (via FN-02 op type) | ScriptLock | 2 s | `opId` |
| FN-05 | `safetyCheck(payload)` | read+write gate state | short lock | 2 s (no LLM) | `opId` |
| FN-06 | `addExercise(opId, freeText, ctx)` | write | ScriptLock | 2 s | `opId` |
| FN-07 | `skipOrAdd(opId, action, payload)` | write | ScriptLock | 2 s | `opId` |
| FN-08 | `saveBodyWeek(opId, payload)` | write | ScriptLock | 2 s | `opId` |
| FN-09 | `savePreference(opId, rule, baseRev)` | write (mutable) | ScriptLock | 2 s | `opId` + `baseRev` |
| FN-10 | `enqueueJob(opId, agent, params)` | write | short lock | 2 s | `opId` = `job_id` |
| FN-11 | `getJob(jobId)` | read | none | 1 s | n/a |
| FN-12 | `askCoach(opId, question, sessionState)` | sync LLM | none | 8 s total (6 s per attempt; client gives up at 8 s) | `opId` (result replay) |
| FN-13 | `listProposals(filter)` / `decideProposal(opId, id, decision, baseRev)` | read / write | ScriptLock (decide) | 2 s | `opId` |
| FN-14 | `getWeekStatus(date)` | read | none | 2 s | n/a |
| FN-15 | `exportData(opId, scope)` | job-backed | none (outside lock) | enqueue 2 s | `opId` |
| FN-16 | `logClient(entries[])` | write (Cloud Logging) | none (best effort) | 1 s | none (lossy ok) |
| FN-17 | `proposeMapping(opId, exerciseId)` / `confirmMapping(opId, proposalId, candidateId or newCanonical, baseRev)` | write (confirm via FN-13 decide); confirm writes a TAB-30 `ExerciseAlias` row | ScriptLock | 2 s | `opId` |
| FN-18 | `api_uploadScreenshot(opId, payload)` (D32) | Drive write + enqueue job `screenshot_extract` | short lock (Jobs row only) | 5 s upload and enqueue (**verify**) | `opId` = `job_id` |

### FN-01 `bootstrap(sessionDate, clientVersion)`
Purpose: one pre-load call at session start (D3, FL-01); also used for refresh (stale-while-revalidate).
- Params: `sessionDate` (ISO `YYYY-MM-DD` string), `clientVersion {buildId, schemaV}`.
- Response `data`: `{ session: {planned exercises, supersets, est_min, gym, equipment_class, weekday cap (Cycle key `Day_Budget_Min` for the weekday, never above the RuleParams cap 60/75)}, last: {exerciseKey: {gymKey: lastRowSets[]}} (all sets, never truncated),
  preferences (rules), weekVolume (per group, fractional, Fri-Thu incl. Week_Override), readinessState, gateState (Cycle key `Gate_State`: mode none|pain_mode|red_flag, since, event_id), trainingDays (Cycle key `Training_Days`), `exerciseAlias` (TAB-30 `Alias_Norm` -> `Exercise_ID` map for exact lookup), params (active rows of TAB-28 `RuleParams`: corridor, session cap, time caps, back-off %, calves cap; plus plate steps from `Exercises`),
  swapCandidates (2-3 likeliest per exercise, cached), unmapped[] (D19), proposalsOpen (count), budget {month_eur, pct}, serverBuildId, minClientSchemaV }`.
- Reads: a bounded window per tab in one `getRanges` batch, never the whole sheet and no per-row reads (P0 spike). Cache 6 h max (CacheService value limit about 100 KB per key, **verify**; split by section if exceeded).
- Errors: `CLIENT_STALE`, `FORBIDDEN`, `INTERNAL`.
- Max latency: 3 s warm; client shows cached bundle instantly.

### FN-02 `batchWrite(ops[])`
Purpose: the single write path (FL-02). The local queue flushes up to N=20 ops per call. Ordinary kicks are collected for 500 ms and at most 2 s; their promises settle after the actual flush attempt, not merely after enqueueing. `session_start`, `session_finish`, `session_reopen`, `readiness` and `health_flag_discard` flush immediately, as does every explicit `kick(true)` save. `set_log` and `body_week` intentionally remain ordinary batched ops unless the caller explicitly saves. Every op is persisted synchronously to localStorage before `enqueue()` returns; `stop()` cancels timers and a requested single-flight follow-up flush.
- Op shape: `{opId, type, payload, createdAt, baseRev?}`; `type` in
  `set_log | set_edit | set_skip | set_add | exercise_skip | exercise_add | session_start | session_finish | session_reopen | readiness | body_week | health_flag_discard | outlook_save | note | pref_save | proposal_decide`. `ApiCore.OP_TYPES` is the source of truth; `exercise_reorder` (order travels as `exerciseOrder` on set ops), `new_device_baseline` (`set_edit`) and `exercise_free_text` (folded into `exercise_add`) are not op types (P7-0). One handler per implemented type lives in `server/api_ops_core.js`, gated by `tests/api_ops_registry_test.js`.
  Types FN-04, FN-06..FN-09 and FN-13(decide) are thin wrappers that submit one op to this path.
- Behaviour: validate all ops (outside lock), take ScriptLock once, per op: dedup by `opId`, then (`set_log`/`set_add`, and `set_skip`/`exercise_skip` in their own `skip:` namespace) by natural key `Session_ID|Slot_ID|Set_No`, append to its target tab (`set_edit`: new row with `Supersedes_ID`), record in `OpsDedup`, flush, release.
  `exercise_skip` (payload `sessionId, slotId, date, setNos[1..20], …` of one slot) appends one skipped Sets row per set (`Set_ID = S_<opId>_<setNo>`); sets already skipped are left out, all skipped = `duplicate`; `stored.rowRefs` lists the rows. The client sends one op per part (superset slot) instead of N `set_skip`.
  `exercise_add` (payload `sessionId, slotId, exerciseId | exerciseTyped, sets[1..10]`) declares an unplanned exercise slot: it writes ONE `ChangeLog` row (`Entity=plan`, `Action=update`, `Source=user`, `Entity_ID=sessionId`, `After_Json.exerciseAdd`) and NO `Sets` rows, because the volume reader counts every Sets row that is not warmup/skipped/superseded. The sets follow as `set_add` under the same `slotId`. `Change_ID = CHG_ADD_<sessionId>_<slotId>`, so a re-keyed retry is a `duplicate` (`stored.duplicateOf = change_id`). A typed name is resolved by exact `ExerciseAlias` lookup (lower case, whitespace collapsed); `stored.mapped` / `stored.exerciseId` report the result, no hit = unmapped (D19, D26). Without a `ChangeLog` column the op fails `INTERNAL` (retryable).
  Partial failure is allowed: each op gets its own result.
- Response `data`: `{ results: [{opId, status: "acked"|"duplicate"|"rejected"|"failed", err?, stored?: {rowRef, computed?}}], weekVolumeDelta?, dataVersion }`.
  Whole-call errors: `LOCK_BUSY` (retryable, client backoff 2-4-8-16-30 s + jitter), `TIMEOUT`.
- `set_log` computed side effects returned in `stored.computed` (server mirror of the rules module, RM-03/RM-04): back-off load, RIR deviation flag, new-device baseline, so the client can
  reconcile its provisional local values (D3). Weights are parsed by RM-11 `parseWeight`; non-`ok` results (`text`, `multi`, `empty`) are stored raw with `Weight_Parse` set (D15), never rejected; `negative` (assisted) is stored when `Exercises.Assisted_OK = TRUE`, else flagged (not rejected).
- Lock scope: write section only. Max latency: ack < 3 s; hard cap 25 s (client timeout).
- Errors per op: `VALIDATION(field)`, `GATE_BLOCKED` (writes of plans/progression while gate forbids), `STALE_REV`, `NOT_FOUND`.

### FN-03 `getLast(exercise, gym)`
Purpose: last values per exercise and gym on demand (new exercise added mid-session, FL-03) when not in the bundle.
- Params: `exercise` (canonical key or free text), `gym` (key). Uses `RM-02 lastLoad`: KH/LH across gyms, machines/cables per gym (D10 `Equipment_Type`).
- Response `data`: `{ rows: [{date, gym, sets:[{weightRaw, weightNum, reps, rir, role}], new_device, granularity}], crossGym: bool, found: bool }` (all sets, complete).
- Max latency 1.5 s. Errors: `VALIDATION`, `NOT_FOUND` (`found:false` is not an error).

### FN-04 `saveReadiness(opId, {sleep:'A|B|C', energy:1|2|3, flag:bool, sessionId})`
Purpose: store readiness (FL-04) and return the applied modifier.
- Behaviour: writes to `Readiness`; calls `RM-05 applyReadiness` and `RM-10 safetyGate`. Response `data`: `{ readinessCode:'B2', modifier:{noTopSetIncrease, dropSetPerExercise}, gate:{state:'ok'|'red'|'msk_questionnaire', text?}, fatigueFlag }`.
- If `flag` is true the response is `gate.state != 'ok'` and no plan/progression output is produced until FN-05 resolves it.
- Lock: ScriptLock (via FN-02). Max latency 2 s, no LLM.

### FN-05 `safetyCheck({source, text?, answers?, sessionId, opId})`
Purpose: deterministic safety gate (D7). Sources: readiness flag, keyword scan of any free text (also run client-side, escalate only), MSK questionnaire answers.
- Behaviour: `RM-10 safetyGate`. Red flag: fixed German text, blocks session start, override only via explicit logged confirmation (`answers.override='misclick'`). MSK questionnaire (trauma, swelling,
  instability, locking, marked function loss, worsening/unclear): warning sign -> referral text; none -> sets `pain_mode {region}` and returns `branch:'pain_free_variants'`.
  Only on that last branch `askCoach` may be called (with `pain_mode` as hard constraint). Gate outcomes appended to `SafetyEvents` (append-only: timestamp, branch, answers). Gate state lives in Cycle key `Gate_State` (JSON `mode` none|pain_mode|red_flag, `since`, `event_id`); clearing writes a new `SafetyEvents` row `Type = resolved`, never an edit.
- Response `data`: `{ branch:'ok'|'red_flag'|'msk_warning'|'pain_free_variants', text, pain_mode?, llmAllowed: bool }`. `pain_mode` is cleared only by an explicit user op.
- Errors: `VALIDATION`. Never `retryable` LLM errors: this function makes no LLM call. Max latency 2 s.

### FN-06 `addExercise(opId, freeText, {sessionId, position, gym})` (D19, D18)
Purpose: add an unplanned exercise typed as free text, mid-session.
- Behaviour (as built in P7-3 by the FN-02 op `exercise_add`): declares the slot with one `ChangeLog` row and no `Sets` rows; the typed text is stored as typed in the later `set_add` rows (`Status=unplanned`, `Exercise_Typed`, the declared `Slot_ID`, `Mapping_Status=unmapped`). Retro sessions (client/screens.js) write `set_add` without a declaration. It attempts an **exact alias lookup** (`lower-case, trimmed, single spaces` -> TAB-30 `ExerciseAlias.Alias_Norm`; no substring/keyword matching at runtime, no LLM);
  on a hit returns `mapped:true` and the key. Otherwise it stays `unmapped` (excluded from volume, hint in Woche) and an async mapping job is enqueued (embeddings alias `embed` + candidate
  list; the job (FL-10, agent AG-06 exercise mapper) writes an `exercise_mapping` proposal via FN-17 `proposeMapping`, the user confirms later in Coach via FN-17 `confirmMapping` / FN-13 decide).
- Response `data`: `{ exerciseRef, mapped: bool, key?, lastLoads?: (via FN-03), mappingJobId?, unmappedCount }`.
- Lock: ScriptLock for the write; embedding job runs outside. Max latency 2 s (job async). Errors: `VALIDATION` (empty/too long), `GATE_BLOCKED` if `pain_mode` forbids it.

### FN-07 `skipOrAdd(opId, action, payload)` (D18)
Purpose: skip/add sets, skip/reorder/add exercises.
- `action`: `skip_set {sessionId, exerciseRef, setNo, reason?}`, `add_set {sessionId, exerciseRef, role:'work', weight?, reps?, rir?}`, `skip_exercise {sessionId, exerciseRef, reason?}`,
  `reorder_exercises {sessionId, order[]}`, `exercise_add` (see FN-02). Skipped rows are written with `Status='skipped'` (never missing), added rows `Status='unplanned'` (no `Planned` flag).
- Response `data`: `{ rowRefs, weekVolume (recomputed via RM-01), warnings: ['calves_cap','group_over_session_cap'] }`. Warnings are hints, never blocking.
- Lock: ScriptLock. Max latency 2 s. Errors: `VALIDATION`, `NOT_FOUND`.

### FN-08 `saveBodyWeek(opId, {weekStart, weights[], waist, arm, thigh, kcalAvg, proteinAvg, supersedes?, source?, sourceFileId?})` (FL-05)
- `source` enum `manual|screenshot` (default `manual`) and `sourceFileId` are written to `BodyMetrics.Source` / `Source_File_ID` (D32). A `screenshot` source is only accepted after the user confirmed the prefilled form in the client; the server cannot tell, so the rule is enforced by the UI (no auto-save of extraction results) and `AG-09` has no write path.
- No photo upload or storage (D6, D30): no photo field, no photos folder. The monthly marker `Photo` (bool, "Foto gemacht") stays as a plain flag in `BodyMetrics`.
- Validation: plausibility confirmations (a morning weight differing > 1.5 kg from the previous weigh-in, circumference jump > 3 cm/week, kcal < 1500 or > 6000, protein > 300 g) return `err.code='VALIDATION'` with `data.confirmable:true`; resend with `confirm:true` saves. Hard reject outside 30-200 kg.
- Behaviour: appends `BodyMetrics` (a correction is a new row with `Supersedes_ID`; readers take the latest non-superseded row per `Week_Start`); computes `weeklyMean`, delta vs prior week (needs >= 4 weigh-ins, else `insufficient_data`), TDEE back-calculation (trend only with >= 2 weeks), calorie suggestion text from fixed rules.
- Response `data`: `{ weeklyMean, deltaPct, verdict, suggestion?, tdeeEstimate?, caveats[] }`. Lock: ScriptLock. Max latency 2 s.

### FN-09 `savePreference(opId, rule, baseRev)`
- `rule`: `{ruleId?, type, scopeType:'global'|'exercise'|'superset'|'muscle'|'week_count'|'session_type', value, source:'chat'|'app'|'migration'|'proposal', textOriginal}` (enums per 02). Mutable record: `baseRev` required for updates; stale returns
  `STALE_REV` with the current record (field-wise merge on client, FL docs). Every change appends to the change log (who/when/why). Cache invalidated.
- Response `data`: `{ruleId, rev}`. Lock: ScriptLock. Max latency 2 s.

### FN-10 `enqueueJob(opId, agent, params)` and FN-11 `getJob(jobId)`
- `type` (the `Jobs.Type` enum, 02; parameter named `agent` in older text) in `daily_plan | horizon_update | plan_review | weekly_review | research_run | exercise_mapping | log_parse | nightly_explain | backup_export | eval_run | screenshot_extract`.
  `job_id = opId` (idempotent: second enqueue returns the existing job). `params` are references and small values only (dates, ids), never raw logs; the context builder runs server-side.
- Behaviour: appends a `Jobs` row `{job_id, type, params_json, status:'queued', attempts:0, created}`, then immediately calls `processNextJob_()` (claim under short lock, lease token, run outside lock);
  safety-net time trigger (>= 2 min, P0) is the safety net (GS-05). Long jobs are split into step jobs (each < about 4 min, **verify** against the 6-min execution cap). Every LLM call inside a job has `Timeout_s` <= 50 (UrlFetch ends at about 60 s and is not configurable); `research_run` synthesis runs **per question** (one call per `ResearchQueries` topic), never one call for all topics.
- `getJob` response `data`: `{status:'queued'|'running'|'done'|'failed', progress?, resultRef?, result?, err?, attempts, modelUsed, proposalIds?}`. Client polls every 2-3 s for the first 30 s, then every 5 s.
- Errors: `VALIDATION` (unknown agent), `BUDGET`, `GATE_BLOCKED` (planning agents blocked while a red flag is open). Job failures after one repair retry and fallback chain end as `failed` with reason (no silent write).
- Max latency: enqueue 2 s; job runtime targets: daily plan < 60 s, weekly review < 120 s, research step < 4 min.

### FN-12 `askCoach(opId, question, sessionState)` (sync, AG-01)
- Pre-conditions in code: keyword scan -> if triggered, return the FN-05 result instead of calling the LLM; gate state must allow LLM; budget guard (section 3.7).
- Behaviour: context builder (allowlist, current session JSON, preferences) -> `LlmGateway.call(task='AG-01')` (ModelRouting `Task_Key`) with read-only tool loop (max 3 iterations) -> output
  `{action:'adjust_load'|'swap'|'note', exercise, sets[], reason<=200 chars, calibration:bool}` -> schema validate -> code validators (`RM-09`, volume recheck). The client applies only after a tap.
- Response `data`: `{ answer, proposal?: {...}, modelUsed, fallbackUsed, validated: bool }`.
- Timeouts: **6 s per attempt, 8 s total** including at most one fallback attempt (only if >= 2 s remain; `Timeout_s` = 6 for sync tasks in ModelRouting); the client gives up at 8 s. On `TIMEOUT` or `BUDGET` the client shows the local rule-based suggestion (RM-04/RM-03, catalogue swap list). At 100 % budget the proxy blocks the call and the app runs code-only (D29): there is no LLM exemption; the safety gate is code and stays unaffected. Errors: `UPSTREAM`, `TIMEOUT`, `BUDGET`, `GATE_BLOCKED`.

### FN-13 `listProposals(filter)` and `decideProposal(opId, proposalId, decision, baseRev)`
- `Proposals.Kind` enum (02): `daily_plan | horizon | deload | principle_param | principle_text | principle_logic | exercise_alias | report`. `Proposals.Status` enum: `pending | accepted | declined | deferred | accepted_needs_release`. (`watch` is an `EvidenceLog` status, not a proposal.) Deciding a `principle_param` proposal (`Principle_ID` + `RuleParams` rows) writes the new `RuleParams` row and bumps the bootstrap cache version in the same lock, no release needed; a `principle_logic` proposal ends as `accepted_needs_release` until a new build ships; `principle_text` writes a new `Principles` version. `exercise_alias` (from AG-06/FL-10) writes a TAB-30 `ExerciseAlias` row (`Source = mapper`/`user`) on accept. `filter`: `{status, kind, sinceTs}`.
- `listProposals` data: `[{id, kind, created, status, summary, diff, validation:{passed, issues[]}, evidenceGrade?, sources?[], modelUsed, promptVersion, rev}]`.
- `decide` `decision` in `accept|decline|defer`. `accept` re-runs validators (`RM-09 validatePlan`, gate state) inside the lock and applies atomically: plan horizon rows, `Principles` new version + hash,
  `RuleParams` row, or alias row; writes the change log; invalidates caches. Failing validation returns `VALIDATION` with issues and does not apply. Principle approval queues follow-up job (plan recalculation).
- Lock: ScriptLock on decide. Max latency 2 s (apply of large horizon: 4 s).
- **Built so far (E wave 1 step 0, D145):** `api_decideProposal` applies `preference`, `horizon` with `payload.changes` and `review_finding`, acknowledges `session_edit` and `principle_logic`; all other kinds (plan drafts, `principle_param/text`, `exercise_alias`) return `APPLY_UNAVAILABLE` (decline/defer work). The inbox (`api_listProposals`) carries `rev` and `decide[]` per item. The apply list above is the target, the D145 row in `decided_rules.md` is the current scope.

### FN-14 `getWeekStatus(date)`
- Response `data`: `{ weekStart, weekEnd (Fri-Thu), groups:[{group, frac, corridor:[10,12,16,20] or null for capped groups, cap?, status, sessionMax}] (groups with a `RuleParams` row `cap.week.<group>` carry only `cap`, status is `ok` when `frac <= cap`, never amber below 10, X1), calves:{frac, cap:8}, unmapped:[{exerciseRef, text}], sessionsDone/planned,
  fatigueFlags, readinessTrend, bodyPackageDue:{daysSince, due}, budget }`. Uses `RM-01 volumeWeek` with `Week_Override`; hard-set filter: warm-ups and RIR > 4 excluded, per-set rows exact (D9),
  legacy rows by `Granularity`. Max latency 2 s.

### FN-18 `api_uploadScreenshot(opId, {files, context})` (D32, FL-05)
Purpose: receives 1 to 3 screenshots from Körper, stores them in Drive and starts the extraction job. Nothing is written to `BodyMetrics` here.
- **Payload:** `files: [{name, mime:'image/jpeg', dataB64, w, h}]`, base64-encoded JPEG already downscaled by the client to a 1568 px long edge (quality about 0,8). `context: {weekStart:'YYYY-MM-DD', kind:'body'|'nutrition'|'auto'}`. No other mime type is accepted.
- **Size limit:** a screenshot at 1568 px is roughly 200-500 KB as JPEG and about a third more as base64. Proposed hard limit 1,5 MB of base64 per call and 3 files per call, enforced client-side and server-side. **Verify the `google.script.run` payload limit** (not documented precisely, large calls may fail or be slow on mobile) and Apps Script request size limits at build time, then adjust the limit or send one file per call.
- **Behaviour:** validates (mime, size, magic bytes of the JPEG, count), under no lock saves each file to Drive `Trainingscoach/screens/<opId>_<n>.jpg` (private), then enqueues a Jobs row `Type = screenshot_extract` with `Params_Json = {fileIds[], weekStart, kind}` via FN-10 (short lock, `job_id = opId`) (MIG-44, D109: the upload does NOT run the job; the client fires `api_processJobs`, the 5-min trigger is the fallback; `api_getJob` returns `result` from Drive; needs the Drive OAuth scope). The client polls `getJob` (FN-11); `result` holds the AG-09 JSON (04) and `Result_Ref` the Drive ID of the stored result file.
- **Response `data`:** `{jobId, created}`.
- **Idempotency:** `opId` = `job_id`; a retried call returns the existing `jobId` and does not store the files again.
- **Errors:** `VALIDATION` (wrong type, too large, more than 3 files, empty file), `BUDGET` (D29: at 100 % the proxy blocks the call, the manual form stays available), `UPSTREAM` (job later ends `failed`), `FORBIDDEN`. German `err.msg` per the error-message rules above.
- Lock: none for the Drive write, short lock for the Jobs row. Max latency: upload and enqueue under 5 s on mobile (**verify**), extraction target at most 2 min per job (several screenshots), at most 50 s per model call (UrlFetch limit, X22).
- Privacy: images go to the Mistral vision model through the EU proxy (D5). Screenshots are the only images in the system (D6/D30 keep body photos out of scope). Retention in 02 section 5.

### FN-15 `exportData(opId, scope)`
- `scope`: `log | body | preferences | horizon | all`. Enqueues a `backup_export` job (Jobs `Type`); result is a Drive file in the private `Trainingscoach/exports/` area (CSV in legacy column order but a **separate file** `app_export_<date>.csv`, never written into `training_log.csv`) plus a link in `getJob`.
  Weekly sheet backup (copy, keep 8 weekly + 12 monthly) and monthly CSV export also run by triggers (FL-09). Max latency: enqueue 2 s, job < 2 min.

### FN-16 `logClient(entries[])`
- Batched client errors (`window.onerror`, failed ops), max 20 per minute, 1 KB each; written to Cloud Logging as a JSON string with bounded metadata. Lossy by design; returns `{ok:true}` always. Real Editor/Cloud Logging payload behaviour is a mandatory live user check.

### FN-17 `proposeMapping(opId, exerciseId)` / `confirmMapping(opId, proposalId, candidateId | newCanonical, baseRev)` (D19)
Purpose: AG-06 exercise mapping flow for exercises typed as free text (FN-06). Mapping is by **exact alias** (TAB-30 `ExerciseAlias`, key `Alias_Norm`); `exercise_map.csv` keywords are used only once at migration import.
- `proposeMapping`: called by the `exercise_mapping` job (or sync "Zuordnen" lookup); creates a `Proposals` row (`Kind = exercise_alias`, `Status = pending`) with up to 3 ranked candidates (embedding score, model name stored with the cache) or `suggest_new_entry`. Never auto-confirms.
- `confirmMapping`: the user decision (via FN-13 `decide`, `accept`); writes one `ExerciseAlias` row `{Alias_Norm, Exercise_ID, Source: 'mapper'|'user', Created_At}` (or a new `Exercises` row when `newCanonical`, muscle chosen by the user), re-labels the unmapped `Sets` rows of that typed name via `Exercise_ID` lookup at read time (no row rewrite), bumps the bootstrap version. Idempotent via `opId`; `baseRev` is the proposal `Rev`.
- Lock: ScriptLock on confirm. Max latency 2 s. Errors: `VALIDATION` (unknown candidate, alias already maps to another exercise), `STALE_REV`, `NOT_FOUND`.
- **Built so far (D171):** the sync "Zuordnen" path exists in two endpoints, both reachable from the mapping sheet (`client/exmap.js`) and both editing only the catalogue:
  `api_aliasExercise(opId, typedName, candidateId)` maps a logged free-text name with ONE `ExerciseAlias` row (`Alias_Norm` = lower-case/trimmed/single-spaced, `Source` = `user`); an existing row for the same target is idempotent, a different target is refused (`VALIDATION`, "Der Name ist schon ... zugeordnet") — never a silent re-point. `api_createExercise(opId, name, muscle, aliasFor, muscleRoles, aliasName)` creates the `Exercises` row plus one `ExerciseMuscle` row per entry of `muscleRoles` (`[{muscle, role:'direct'|'indirect'}]`) and aliases either a plan-side id (`aliasFor`, via `ProposalCore.applyExerciseAlias`) or a typed name (`aliasName`). The AG-06 embedding mapper (`proposeMapping`, `exercise_mapping` job) is NOT built: `exercise_mapping` is only a job type, there is no worker, so no proposal is created by itself.

## 2. Rules module API (pure JS, no Apps Script globals, D8)

One source, built into server `.gs` and client include; tested in Node. Golden files: `volumeWeek`, `lastLoad` and `validate`-type checks come from the corrected `training_tools.py` (known issue K1); `nextLoad`, `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm`, `validatePlan`, `parseWeight` and `safetyGate` are hand-written cases (in repo `webapp/tests/golden/`) derived from CLAUDE.md and the skills, reviewed by the user (the Python tool does not implement them).
All functions are pure: inputs in, outputs out, no I/O, no clock (date passed in), no randomness. Numeric rule parameters come in as an argument object `params` built from TAB-28 `RuleParams` (corridor, session cap, time caps, back-off %, per-group caps `cap.week.<group>`, top-set increments `inc.top.upper`/`inc.top.lower`, RIR targets) delivered by `bootstrap`; plate steps and rep ranges come from `Exercises`. The module never reads a sheet and has no numeric rule constants of its own; approving a numeric principle proposal changes `RuleParams` and takes effect at the next bootstrap without a release.

| ID | Signature | Input | Output |
|---|---|---|---|
| RM-01 | `volumeWeek(rows, aliasMap, exerciseMap, weekStart, params)` | non-superseded set rows (per-set and legacy per-exercise with `Granularity`), TAB-30 alias map (exact `Alias_Norm` -> `Exercise_ID`), map (direct, indirect, `Equipment_Type`), Fri date | `{byGroup:{g:frac}, bySession:{date:{g:frac}}, unmapped:[...], flags:[{type:'week_out_of_corridor'\|'session_cap'\|'group_over_cap', group, value}]}`. Direct 1.0, indirect 0.5; exact alias lookup only (no substring/first-keyword matching at runtime); rows superseded by a later `Supersedes_ID` row are ignored; warm-ups and RIR > 4 excluded (null RIR in legacy rows counts as hard); `Week_Override` honoured; unmapped -> listed (D19), never silent 0. **Warnings:** groups with a user cap (`RuleParams` row `cap.week.<group>`, calves = 8) are checked only `value <= cap`, no lower bound and no amber below 10; all other groups: target 12-16, acceptable 10-20 |
| RM-02 | `lastLoad(rows, exerciseKey, gym, exerciseMap)` | non-superseded rows, key, gym | `{rows:[...all sets...], crossGym:bool, found:bool}`; `Equipment_Type` free -> any gym, machine/cable -> that gym only; the D23 `gym_missing` exclusion applies **only to `Gym_Bound = TRUE` exercises** (barbell/dumbbell/bodyweight rows without Gym always count, golden test: a gym-less DB row is the last load for any gym); gym-less machine rows are not a load anchor and make the first app session at that machine `New_Device=ja` by default (runner offers "Gerät bekannt" -> `New_Device=nein`); calibration rows (`New_Device`) flagged |
| RM-03 | `nextLoad(lastSets, repRange, targetRir, plateStep, flags)` | last sets (`Weight_Kg` is null when `Weight_Parse` is `text`, `multi` or `empty`; `negative` rows carry the signed value, D15/D28), rep range, RIR target | `{weight, repTarget, basis:'double_progression'\|'hold'\|'unparsed'\|'assisted', note}`; upper end in all sets at target RIR -> +1 plate step, reps from bottom; excludes `New_Device` and `deviation` rows; `Weight_Parse` text/multi/empty -> `basis:'unparsed'`, no progression. **Assisted branch** (`Weight_Parse = negative`): progression = reduce assistance by the smallest step (2,5 kg), `basis:'assisted'` |
| RM-04 | `topSetBackoff(topSet, anchorCfg, readiness)` | `{weight, reps, rir}`, `{plateStep, upperIncrement}` (from RuleParams `inc.top.upper` = 2,5 kg for upper-body anchors; `inc.top.lower` 2,5-5 kg via `inc.top.lower.min`/`.max` for lower-body anchors), readiness code | `{backoff:{weight, reps:'8-10', sets:2, rir:'1-2'}, nextTopHint:'+2.5 kg'\|'+2.5-5 kg'\|null, flag:null\|'rir0'\|'reps_low'}`; back-off = **actual** top load x RuleParams `backoff.pct.default` (0.88), rounded to plate step; **deviation rule:** when the top-set RIR is 0 or its reps are below 4, `backoff.pct.deviation` (0.85) is used and `flag` is `rir0`/`reps_low`; both values come from RuleParams, not literals; readiness C/3 -> no increase hint. **Assisted branch** (`weight < 0`): back-off keeps the top-set assistance (never less assistance on back-offs); next-top hint = reduce assistance |
| RM-05 | `applyReadiness(code, plan)` | `'B2'`, optional `'!'` suffix, planned session | `{plan', modifier:{noTopSetIncrease, dropSetPerExercise}, gateRequired: bool}`; C3 -> -1 set per exercise, load held; `!` -> `gateRequired:true`, plan not modified (gate decides). Optional weekly **RIR-0 isolation calibration set** (max 1 per week, one isolation set to muscle failure) may be included in the plan and is dropped at readiness C or 3 |
| RM-06 | `estimateMinutes(plan, weekday, calibration)` | planned sets, superset pairs, weekday, optional calibration factor from logged `Session_Min` | `{minutes, cap, over:bool, suggestions:[{type:'pair_isolation'\|'drop_set', target}]}`; caps Mo-Fr 60, Sa-So 75 |
| RM-07 | `deloadSets(plan, weekVolume, params)` | normal plan, flag | **D74:** same sets, weight x (1 - `deload.load.pct`) to the nearest plate step (assisted: more assistance), reps + `deload.reps.add.min`, top set <= last; includes `checkDeload(before, after)` returning `{ok, issues}` (supersedes the 30-50 % set cut and `checkReduction`) |
| RM-08 | `e1rm(weight, reps, rir)` | numbers | `Epley w*(1+(reps+rir)/30)`, except a measured true 1RM (`reps === 1 && rir === 0`) returns `w` unchanged (D192); `null` when `reps+rir > 10`, weight not numeric, or **assisted (weight < 0, no bodyweight math in v1)**; `e1rmTrend(rows, anchors)` returns best per anchor per week and excludes assisted rows |
| RM-09 | `validatePlan(plan, ctx)` | LLM/horizon plan JSON, ctx: weekVolume, preferences, caps, gateState, exerciseMap | `{ok, issues:[{code, group?, exercise?, msg}]}`; checks: schema, sets are numbers, week sum 10-20 per core group **without a user cap** (groups with `cap.week.<group>`, calves 8, checked only `<= cap`, no lower bound), session <= 11, time cap (`Day_Budget_Min`, never above 60/75), preference hard rules (e.g. side raises in supersets only dumbbell), no cardio/Hyrox/warm-up lines, anchors unchanged, no progression while `pain_mode`, all exercises mapped. **Warnings (soft):** >= 1 vertical and >= 1 horizontal pull per week; >= 1 overhead triceps exercise per week **D57 extension:** ctx also carries `lastLoads`, `flags.deload`, `basePlan` (sessions may list `anchors`); output also has `warnings` (soft, `ok` unaffected: `no_vertical_pull`, `no_overhead_triceps`); issue codes `pain_mode_progression`, `deload_sets_cut`, `deload_load_not_reduced`, `deload_reps_not_raised`, `anchor_changed` (goldens `webapp/tests/golden/hand_written/validatePlan.json`). |
| RM-10 | `safetyGate(input)` | `{flag, text?, answers?, painMode?}` | `{branch, text, painMode?, llmAllowed}`; keyword list DE/EN may only escalate; fixed German texts; LLM-free. Branch logic per D7 and CLAUDE.md principle 7 |
| RM-11 | `parseWeight(raw, assistedOk)` | free text ("62,5", "62,5 kg", "-20", "Stufe 7", "2x20", "-") | `{raw, num: number\|null, parse: 'ok'\|'text'\|'multi'\|'empty'\|'negative', flag?: 'out_of_range'\|'negative_not_allowed'}`; the one parser spec (`Weight_Parse` enum, 02). Rules: decimal comma accepted; optional trailing `kg`; leading minus -> `negative` (= assisted, assistance in kg, `num` negative); `2x20` and other multi-value forms -> `multi` (num null); free words ("Stufe 7", "KG") -> `text`; empty, bare `-` or `–` -> `empty`. Valid range -100...500 kg; a `negative` value is accepted only when `Exercises.Assisted_OK = TRUE`, else flagged `negative_not_allowed` (flag, not reject, D15); out-of-range flagged. Never throws |
| RM-12 | `fatigueSignals(rows, readinessRows)` | log, readiness | `{cOr3Last5, perfDrop:[{exercise,gym}], e1rmDrop:[...]}`; facts only, excludes `New_Device` |
| RM-13 | `bodyTrend(weeks, targetPct)` | weekly packages | `{weeklyMean, deltaPct, verdict, suggestion, tdee, insufficient}` (>= 4 weigh-ins, >= 2 weeks for TDEE) |
| RM-14 | `safeText(value)` / `toCell(key, value, schema)` | any | formula-injection-safe cell value (prefix for `= + - @`, tab, CR) |

**Implemented contract (MIG-22, D62-D75; code `webapp/rules/*.js`, tests `node webapp/tests/run_goldens.js`).** Every function is `fn(input, params)` (D67); `params` = TAB-28 values by key. This block wins over the table above where they differ.
- **RM-01** output `{byGroup, bySession, unmapped, flags, partial}`; flags `group_over_session_cap {group,date,value,cap}`, `group_over_week_cap {group,value,cap}`, `week_out_of_corridor {group,value,bound,limit}` (10-20, core groups without user cap only; raised only if optional `asOf` is after the week's Thursday, else `partial:true`). Resolution: `Exercise_ID`, then `aliasMap` on the typed name. `core_groups` is passed by the adapter from TAB `MuscleGroups.Core`, not a RuleParams row.
- **RM-02** `Gym_Bound` decides (no `Equipment_Type free`); `rows` = all sets of the latest qualifying session, each with `calibration:true` if `New_Device`; `crossGym` = any returned row's Gym differs from the asked gym (gym-less rows count).
- **RM-03** `basis` also `calibration` (all last sets new-device) and `hold` (assisted held); `basis:'assisted'` only when assistance is reduced. **RM-04** assisted `nextTopHint {kind:'assist_delta', delta}`; `anchorCfg {plateStep, region}`; `reps_low` threshold = `top.reps.min`; back-off rounds to the nearest plate step; `flag` is a single value.
- **RM-05** output `{plan, modifier, gateRequired}`; under `!` the plan is untouched. **RM-06** optional `weekBuffer`; `minutes == cap` is not over; suggestions `{type, target, with?, group?}`.
- **RM-07 (D74)** a deload keeps all sets, lowers weight by `deload.load.pct` (nearest plate step) and raises reps by `deload.reps.add.min` (3; accepted window +3..+5 = `deload.reps.add.max`, capped at `deload.reps.cap` 15, D76); `checkDeload` returns `{ok, issues:[{code, exerciseId}]}` with codes `sets_cut`, `load_not_reduced`, `reps_not_raised`, `reps_too_high`. Replaces the 30-50 % set band (D56/D73).
- **RM-09** `{ok, issues, warnings}`; issue codes `over_time, group_over_session_cap, group_over_week_cap, cardio_or_hyrox, preference_violation, pain_mode_progression, anchor_changed, deload_sets_cut, deload_load_not_reduced, deload_reps_not_raised, deload_reps_too_high, week_below_corridor, sets_not_number, unmapped_exercise, unknown_weekday`; warnings `no_vertical_pull, no_horizontal_pull, no_overhead_triceps`. Catalogue fields `Category`, `Family`, `Movement_Pattern` (D115; the warnings read vertical_pull, horizontal_pull, triceps_overhead); TAB-03 `Scope_Type` gains `family`. `plan.kind` `week|daily` (daily skips the lower corridor bound and the warnings).
- **Review fixes (D75):** `safetyGate` reads the override from `input.override` or `answers.override` and it clears only the red flag (an answered MSK warning still wins); `deloadSets`/`checkDeload` treat a dropped exercise as `sets_cut`, deload assisted (negative) weights with more assistance, and take the default plate step from RuleParams `plate.step.default` (2.5); `lastLoad` treats an exercise missing from `exerciseMap` as gym-bound; `estimateMinutes`/`validatePlan` accept English/German weekday names (`Sat`, `Sa`, `Samstag`), an unknown name is the issue `unknown_weekday` (estimateMinutes throws); `volumeWeek` and `validatePlan` check the session cap for the core groups only (oracle behaviour) when `core_groups`/`ctx.coreGroups` is given, and `validatePlan` counts plan sets through `volumeWeek` and uses the same `cap.week.<group>` key (`weekCapKey`).
- **RM-10** `branch` in `ok|red_flag|msk_warning|pain_free_variants|needs_answers`; `llmAllowed` true on `ok` and `pain_free_variants`; override `answers.override='misclick'` gives `ok` with `overridden:true` (adapter logs a SafetyEvent). **RM-11** negative keeps `num` and sets flag `negative_not_allowed` on non-assisted; `out_of_range` keeps `parse` and `num`.


Contract tests: each RM-xx has golden cases from CLAUDE.md "Known pitfalls" (decimal comma, Sets as number, week window, gym-specific loads with KH/LH exception, deload without reduction, new-device calibration, unmapped names never matched by substring, e.g. "Maschine"/"chin").

## 3. LLM gateway contract (`LlmGateway`, server side only)

### 3.1 Transport
- One module `LlmGateway.call({task, messages, tools?, schema?, jobId, opId, budgetClass})` (`task` = ModelRouting `Task_Key`, e.g. `AG-01`) -> `{ok, content, parsed?, toolCalls?, usage, costEur, modelUsed, fallbackUsed, latencyMs, repairUsed}`.
- HTTP: `UrlFetchApp.fetch(LITELLM_BASE_URL + '/v1/chat/completions', {method:'post', contentType:'application/json', headers:{Authorization:'Bearer ' + key, 'x-request-id': opId}, muteHttpExceptions:true, payload})`.
  Key and base URL only in Script Properties (GS-06). Response headers are read via `getAllHeaders()`.
- UrlFetch limits (**verify**): per-fetch timeout is not configurable and not documented precisely (about 60 s observed); response size cap about 50 MB; calls/day 20k consumer (D11) or 100k Workspace;
  simultaneous fetches 30. Therefore every call sets LiteLLM-side `timeout` from the `ModelRouting` `Timeout_s` column: sync tasks 6 s per attempt (8 s total, client gives up at 8 s); job calls <= 50 s (below the ~60 s UrlFetch end), so a long job is split into several calls, never one long call.
- No streaming in UrlFetch: `stream:false` always.

### 3.2 Request (OpenAI-compatible)
```
POST /v1/chat/completions
{ "model": "<alias from ModelRouting, e.g. gym-floor>",
  "messages": [{"role":"system","content": "<stable prefix: guardrails + principles hash + schema>"},
               {"role":"user","content": "<variable context + task>"}],
  "temperature": 0.2, "max_tokens": 300, "stream": false,
  "response_format": {"type":"json_schema","json_schema":{"name":"<schema>","strict":true,"schema":{...}}},
  "tools": [...], "tool_choice": "auto",
  "user": "owner", "metadata": {"agent":"AG-01","job_id":"...","prompt_version":"..."} }
```
- Vision tasks (AG-09, D32): `messages[].content` is an array of parts, text plus `{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,..."}}`, passed through by the proxy (LIT-15, **verify**); `LlmGateway.call` accepts `images?` (Drive file IDs read server-side, never logged).
- Models are addressed only by alias (LIT-05); TAB-22 `ModelRouting` (`Task_Key`, `Order` (1 = primary, 2.. = fallbacks), `Alias`, `Model`, `Timeout_s`, `Max_Tokens`, `Temperature`, `Price_In_per_1M`, `Price_Out_per_1M`, `Active`) decides which alias to send, in `Order`. Routing changes are sheet edits. Prompt versions live in `Prompts`.
- `response_format` json_schema support differs by model (**verify** per alias at eval time through LiteLLM); fallback mode: `{"type":"json_object"}` plus schema instructions in the prompt, and code-side JSON schema validation in all cases.
- Prompt prefix stays byte-identical per `prompt_version` (cache-friendly); variable data only in the user message. Anthropic `cache_control` blocks pass through LiteLLM (**verify**); cached tokens read from `usage`.

### 3.3 Tool calling
- Tool defs are OpenAI `tools` entries generated from a server whitelist (`get_last`, `get_session_plan`, `get_exercise_map`, `get_preferences`, `volume_so_far`, `week_volume`, `estimate_duration`,
  `get_volume_table`, `get_e1rm_trend`, `get_readiness`, `get_body_trend`, `get_deload_signals`, `get_plan_horizon`, `get_principles`, and for AG-05 `search_pubmed`, `fetch_abstracts`, `search_europepmc`,
  `crossref_lookup`, `web_search`). Write-type tools are `propose_*` only (create a pending proposal).
- Loop on the server: call -> if `tool_calls`, validate arguments against the tool schema, execute whitelisted function, append `{role:'tool', tool_call_id, content}` (size-limited, e.g. top 20 rows), repeat.
  Max iterations AG-01: 3, AG-02: 5, AG-04: 8, AG-05: 12 per step. Unknown tool or invalid args -> tool error message back to the model once, then abort.
- Tool results are data, not instructions (prompt-injection rule); research tools have no write tools.

### 3.4 Response handling
- Read `choices[0].message.content` / `tool_calls`, `usage {prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens}`, `model`, headers.
- Pipeline: parse JSON -> schema validation -> code validators (RM-09 etc.) -> proposal. One **repair retry** (same model, error message appended) on invalid JSON/schema; then fallback model.
- Never write to state from the gateway; only to `LlmUsage`, `Jobs`, `Proposals`.

### 3.5 Timeouts and retries
| Path | Per-attempt timeout | Attempts | Notes |
|---|---|---|---|
| Sync gym floor (FN-12), AG-08 | 6 s | primary, then fallback only if >= 2 s remain | total <= 8 s (client gives up at 8 s), else local rule-based answer |
| Planning job (AG-02) | <= 50 s | primary x1 (+ repair), fallback x1 | job-level retry up to 3 attempts via `Jobs.attempts`; each attempt a separate call, each call < 50 s |
| Review job (AG-03/AG-04, Sonnet) | <= 50 s | primary x1 (+ repair), fallback x1 | |
| Research synthesis (AG-05, Opus) | <= 50 s per call | primary, fallback | **one synthesis call per question** (`ResearchQueries` row), steps < 4 min, state in `Jobs`/Drive |
- Retry on: HTTP 429 (respect `Retry-After`), 5xx, timeout, network error: exponential 1/2/4 s with jitter inside the budget. Never retry 4xx other than 429, never retry `BUDGET`.
- Fallback triggers (from `ModelRouting`): 429/5xx/timeout after retries, invalid JSON after one repair, validators fail twice. LiteLLM-side router fallbacks (LIT-07) are secondary; the Apps Script chain is authoritative.

### 3.6 Fallback per ModelRouting (provisional, D13/D14, confirmed by evals)
**D80 (11.11.2026, MIG-40): the alias names below are design names; the live `ModelRouting.Alias` holds the real proxy model names (spikes.md MIG-02), `tbd`-price and unconfirmed-model rows are not seeded, and cost/budget rules differ in detail. See D80 in decided_rules.md.**
Every routed model has a LiteLLM alias (LIT-05) and is on the key allowlist (LIT-04); `ModelRouting.Alias` is the only name the app sends.
| Agent | Primary alias -> model | Fallback alias -> model |
|---|---|---|
| AG-01 gym floor, AG-07, AG-08 log parse | `gym-floor` -> `mistral-medium-3` | `gym-floor-fb` -> `azure_ai/gpt-5.4-mini` (eval aliases `eval-small` -> `mistral-small-3`, `eval-large` -> `mistral-large-3`); **no Haiku** |
| AG-09 screenshot extraction (D32) | `ocr` -> `mistral-medium-3` (vision) | `ocr-fb` -> `mistral-small-3`; a dedicated `mistral-ocr` is not in the package |
| AG-02 planner, horizon draft | `planner` -> `mistral-large-3` | `planner-fb` -> `gpt-5.4` |
| AG-03/AG-04 reviewer | `reviewer` -> `claude-sonnet-5-5` | `reviewer-fb` -> `gpt-5.4` (cross-vendor, so an Anthropic outage does not stop reviews) |
| AG-05 research synthesis | `research` -> `claude-opus-5-5` | `research-fb` -> `gpt-5.4-pro` |
| AG-05 screening | `screen` -> `azure_ai/gpt-5.4-mini` | none (screen is rerun later) |
| AG-06 mapping | `embed` -> `text-embedding-3-small` | **none** (user maps manually; the embedding cache `Trainingscoach/cache/exercise_embeddings.json` stores the model name and is re-embedded on a model change) |

### 3.7 Cost capture and budget guard (D12)
- After each call write `LlmUsage` (TAB-24): `ts, job_id, opId, agent, alias, model_returned, fallback_used, prompt_tokens, cached_tokens (Cached_Tokens), completion_tokens, latency_ms, cost_eur, cost_source (Cost_Source: 'proxy_header'|'price_table'|'price_table_header_rejected'), schema_valid (Schema_Valid), repair_used (Repair_Used), prompt_version`.
- Cost source order: response header `x-litellm-response-cost` (USD, **verify** header name and currency), else computed from `usage` x `Price_In_per_1M`/`Price_Out_per_1M` of the used `ModelRouting` row. Convert with a `Config` USD/EUR rate.
- Budget guard before every call (`BudgetGuard.check(task, estimate)`): month-to-date is **computed on read** from `LlmUsage` (no rollup stored in Config). At 80 % of 30 EUR: soft warning (banner, `bootstrap.budget`); at 100 % (D29): the proxy blocks every key call, the gateway returns `BUDGET` and the app runs **code only** (instant rules, catalogue swap list; the safety gate is code and unaffected). There is no LLM exemption. Per-task daily caps and `Max_Tokens` in `ModelRouting`/`Config`. LiteLLM virtual-key budget (LIT-04) is the second, independent stop.
- Prompt bodies are not logged in Apps Script (metadata only).

## 4. LiteLLM proxy requirements

| ID | Requirement | Acceptance / notes |
|---|---|---|
| LIT-01 | Hosted in the EU (D1), single instance, container or VM, persistent DB for keys/spend (Postgres or SQLite, **verify** supported options) | Region documented in the ops notes; health check reachable from Apps Script |
| LIT-02 | Public HTTPS with valid TLS (reverse proxy such as Caddy/Traefik), HTTP redirected, HSTS; admin UI not exposed publicly (IP allowlist or VPN/localhost) | `curl` over HTTPS succeeds; admin path blocked from internet |
| LIT-03 | Auth: master key only for the operator; Apps Script uses one dedicated virtual key, no admin rights, stored in Script Properties only | Key never in Sheet/HTML/logs; rotation every ~6 months or on suspicion |
| LIT-04 | Virtual key budget: `max_budget` < 30 EUR (or USD equivalent, **verify** currency handling), `budget_duration` monthly, model allowlist = exactly the aliases of LIT-05 (`gym-floor`, `gym-floor-fb`, `planner`, `planner-fb`, `reviewer`, `reviewer-fb`, `research`, `research-fb`, `screen`, `embed`, `eval-small`, `eval-large`, `ocr`, `ocr-fb`) | Request over budget returns HTTP 4xx; Apps Script maps it to `BUDGET`. 80 % soft warning is app-side (D12) |
| LIT-05 | Model aliases (client-facing names) mapped to upstream models via `model_list`/`model_group_alias`: `gym-floor` -> `mistral/mistral-medium-3`; `gym-floor-fb` -> `openai/azure_ai/gpt-5.4-mini`; `planner` -> `mistral/mistral-large-3`; `planner-fb` -> `openai/gpt-5.4`; `reviewer` -> `anthropic/claude-sonnet-5-5`; `reviewer-fb` -> `openai/gpt-5.4`; `research` -> `anthropic/claude-opus-5-5`; `research-fb` -> `openai/gpt-5.4-pro`; `screen` -> `openai/azure_ai/gpt-5.4-mini`; `embed` -> `openai/text-embedding-3-small` (no embedding fallback); `eval-small` -> `mistral/mistral-small-3`; `eval-large` -> `mistral/mistral-large-3`; `ocr` -> `mistral/mistral-medium-3` (vision input, LIT-15); `ocr-fb` -> `mistral/mistral-small-3` (vision input). Every model that `ModelRouting` can route has an alias and is on the LIT-04 allowlist | Changing an upstream model is a proxy config change; app code and `ModelRouting` use aliases (provisional per D13/D14, evals decide) |
| LIT-06 | Rate limits on the virtual key: `rpm_limit` about 30, `tpm_limit` sized for the biggest research step, `max_parallel_requests` about 4 | Prevents runaway loops; Apps Script backoff handles 429 |
| LIT-07 | Router fallbacks and retries optional (`num_retries: 1`, per-model `timeout`, `fallbacks` gym-floor -> gym-floor-fb); Apps Script chain stays authoritative | Both layers logged distinctly via `x-litellm-model-id` / returned `model` (**verify** header names) |
| LIT-08 | Cost headers: responses include `x-litellm-response-cost`; `usage` includes cached tokens where the provider supports it (**verify**) | Gateway test asserts cost parse for each alias |
| LIT-09 | Logging (D5, privacy light): spend/metadata logging ON (needed for budget and audit); request/response body logging OFF by default (`turn_off_message_logging: true`), switchable for debugging with short rotation, owner server only; no third-party observability SaaS | Documented switch; body logging off verified by inspecting a request |
| LIT-10 | JSON-schema response format and tool calling work for each alias, or the proxy drops unsupported params (`drop_params: true`) with documented per-model behaviour | Eval harness reports `schema_valid` per alias before go-live (**verify**) |
| LIT-11 | Web search (D21): preferred: LiteLLM search/`web_search_options` feature or search-tool integration (Brave/Tavily provider) if supported by the deployed version (**verify**); else the app calls Brave/Tavily directly (EXT-04) | Decision recorded in ADR; search results always followed by a primary-source lookup |
| LIT-12 | Health endpoint: `GET /health/liveliness` (and `/health/readiness`) unauthenticated minimal; deeper `/health` (model checks) authenticated; uptime check from Apps Script trigger every 15 min writes to Cloud Logging | Banner in app when two checks fail; LLM features degrade to rule-based |
| LIT-13 | Operations: version pinned, upgrade procedure, nightly DB backup, firewall (443 only), fail2ban or equivalent, automatic cert renewal, restore tested once | Listed in `08-migration-plan.md` |
| LIT-14 | Embedding endpoint `/v1/embeddings` reachable with alias `embed` (D19 mapping, optional exercise-name dedup) | Dimension and cost noted; < 1 EUR/month expected |
| LIT-15 | Vision input (D32): the proxy passes OpenAI-style `image_url` content parts (`{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,..."}}`) in `messages[].content` unchanged to Mistral for aliases `ocr` and `ocr-fb`, and returns JSON-schema output for them | Test with one real screenshot per alias before go-live (**verify**). Image token usage appears in `usage` and the cost header. A dedicated `mistral-ocr` model is not in the package (open point) |

## 5. External research APIs (D21, all limits **verify at build time**)

All called from Apps Script `UrlFetchApp` by the research agent's tool functions (AG-05), server-side only; every response is truncated and treated as data.
The search window `since` is the Cycle key `Last_Evidence_Review` only; query strings come from TAB-29 `ResearchQueries` (`Active` rows). Dedup against the `EvidenceLog` tab by PMID/DOI (`Status` new|watch|proposed|rejected|adopted). Retracted items (Crossref `update-to`/PubMed publication type "Retracted Publication") are excluded.

| ID | API | Endpoint and key params | Limits and etiquette |
|---|---|---|---|
| EXT-01 | PubMed E-utilities | `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=<query>&retmode=json&retmax=50&datetype=edat&mindate=YYYY/MM/DD&maxdate=...&sort=relevance&tool=trainingcoach&email=<owner mail>&api_key=<key>`; then `efetch.fcgi?db=pubmed&id=<pmids comma>&rettype=abstract&retmode=xml` (or `esummary.fcgi` for metadata). Batch ids (about 100 per efetch) | about 3 requests/s without key, about 10/s with a free NCBI API key (**verify**); `tool` and `email` requested; key in Script Properties; space calls (`Utilities.sleep`) and respect HTTP 429 |
| EXT-02 | Europe PMC REST | `GET https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=<q>&format=json&resultType=core&pageSize=50&cursorMark=*` (supports `PUB_YEAR:[..]`, `SRC:MED`, preprint flag `SRC:PPR`); full text availability via `fullTextXML` endpoints for open access | No key; polite use, no published hard limit that I verified (**verify**); useful for preprints and OA links |
| EXT-03 | Crossref REST | `GET https://api.crossref.org/works/<doi>?mailto=<owner mail>`; search `GET /works?query.bibliographic=<q>&filter=from-pub-date:YYYY,type:journal-article&rows=20&mailto=...`; retraction check via `update-to`/`relation` fields | Polite pool via `mailto`; rate-limit headers `x-rate-limit-limit` / `x-rate-limit-interval` returned (**verify** current values; about 50/s public, lower for polite changes over time); no key |
| EXT-04 | Brave Search API or Tavily (supplementary, only if LIT-11 unavailable) | Brave: `GET https://api.search.brave.com/res/v1/web/search?q=<q>&count=10` with header `X-Subscription-Token: <key>`. Tavily: `POST https://api.tavily.com/search` JSON `{api_key|Authorization Bearer, query, max_results:8, search_depth:'basic'}` | Free tier monthly query quotas and rate limits (**verify**, plans change); key in Script Properties; used for position stands, guidelines, preprints, never alone as evidence |
- Combined budget per monthly review: about 30-60 PubMed/EuropePMC calls and 10-20 Crossref calls, well inside daily UrlFetch quota (GS quota **verify**).
- Research outputs must cite PMID/DOI present in the retrieved set; code rejects other citations (AG-05 guardrail, see `04-agents.md`, `06-research-approach.md`).

## 6. Google services and OAuth scopes

### 6.1 Services used
| ID | Service | Use | Constraints (consumer account D11, **verify** on current quota page) |
|---|---|---|---|
| GS-01 | SpreadsheetApp | all data tabs; one batched `getValues`/`setValues` per tab; header row = schema, read by header name | spreadsheet cap 20 M cells or 100 MB; script runtime per execution about 6 min; write only under lock; `flush()` before release |
| GS-02 | DriveApp | private folders under the Drive root `Trainingscoach/` (names as in 02 section 5): `db/`, `backups/`, `exports/`, `screens/` (D32 screenshots, retention in 02), `research/` (markdown reports), `principles/` (approved text), `cache/` (`exercise_embeddings.json`), `legacy/`; no photos or attachments (D6, D30); `makeCopy` for backups | files private to owner, no link sharing; retention trim (8 weekly + 12 monthly) |
| GS-03 | UrlFetchApp | LiteLLM (sec. 3), research APIs (sec. 5) | calls/day about 20k consumer, simultaneous 30, response about 50 MB, timeout about 60 s (all **verify**) |
| GS-04 | LockService | `getScriptLock()` for write path and job claiming; 250 ms ordinary interactive / 8000 ms critical, background and `LlmUsage` wait; friendly `LOCK_BUSY` | no `getUserLock` reliance; keep hold short |
| GS-05 | ScriptApp triggers | time-driven: job processor every >= 2 min (P0: 1 min exceeds the 50 % budget), weekly backup, Thursday-evening weekly-review enqueue (needs user to open result), daily log trim, LiteLLM health check every 15 min, monthly CSV export; web-app `doGet` | trigger count per script limit about 20 (**verify**); total trigger runtime per day about 90 min on consumer (**verify**), so the 1-min job processor must exit immediately when the queue is empty (design target < 1 s per empty run, about 1,440 runs/day) |
| GS-06 | PropertiesService (Script Properties) | `LITELLM_KEY`, `LITELLM_BASE_URL`, `NCBI_API_KEY`, `BRAVE_OR_TAVILY_KEY`, `OWNER_EMAIL`, `INSTALLATION_ID`, `SCHEMA_V`, job lease tokens | value size about 9 KB, total about 500 KB (**verify**); never returned to client |
| GS-07 | CacheService (Script cache) | `bootstrap` bundle per data version (<= 6 h), tool result cache for research queries, owner-only LLM debug raw responses (max 20 entries, <= 1 h; Cloud Logging receives metadata only) | value 100 KB per key, cap 1,000 items (verified 08.11.2026) |
| GS-08 | HtmlService | `doGet` -> `createTemplateFromFile('index').evaluate()`; `include()` uses `getContent()` only | deploy "execute as me", access "only myself"; versioned `/exec` deployment (stable URL) |
| GS-09 | Session / Utilities | `Session.getActiveUser().getEmail()` owner check, `Utilities.getUuid()`, `Utilities.sleep`, `Utilities.formatDate` (Europe/Berlin) | `getActiveUser` can be empty in some contexts: fail closed (**verify** behaviour for "only myself" deployments) |

### 6.2 Minimal OAuth scope list (declare explicitly in `appsscript.json` `oauthScopes`; avoid autodetected broad scopes)
| Scope | Why | Narrower alternative |
|---|---|---|
| `https://www.googleapis.com/auth/spreadsheets` | read/write the DB spreadsheet (standalone project, `openById`) | `spreadsheets.currentonly` only for container-bound scripts: not applicable (standalone, outline) |
| `https://www.googleapis.com/auth/drive.file` | files created by the app (backups, exports, research notes, DB copies) | `drive` only if the app must read or copy files it did not create; if the DB spreadsheet is created outside the app, `makeCopy` of it needs `drive` (**verify**); preference: let the app create/own the DB or accept `drive` |
| `https://www.googleapis.com/auth/script.external_request` | UrlFetchApp | none |
| `https://www.googleapis.com/auth/script.scriptapp` | create/delete triggers (ScriptApp) | none |
| `https://www.googleapis.com/auth/userinfo.email` | `Session.getActiveUser().getEmail()` for the owner guard | none |

Not requested: Gmail, Calendar, contacts, `script.container.ui`, `script.send_mail`.

## 7. Conflicts and notes against outline and perspectives

- `research-llmops.md` sets AG-01/AG-08/AG-05-screen to `claude-haiku-5.5` and AG-02 to `claude-sonnet-5-5`: overridden by D13/D14 (no Haiku; planning on `mistral-large-3`; Sonnet only for review). Tables above follow the decisions.
- `health.md` section 5 (pseudonymise, redact free text, no body logging, retention filter) is superseded by D5/D6 for this round; the gateway keeps an allowlist-based context builder (cheap, still useful), but there is no alias layer and free text may be sent. LIT-09 keeps body logging off as a light default only.
- Outline FN list has no explicit function for session start/finish, reorder or unmapped confirmation: handled as ops in FN-02/FN-07 and proposal type `exercise_mapping` (FN-13).
- Outline names five aliases (`gym-floor, planner, reviewer, research, embed`); this document adds `-fb` fallback, `screen` and `eval-*` aliases (all aliases in LIT-05, including `ocr` and `ocr-fb` for D32; X9). If the architecture prefers router-side fallbacks only, drop the `-fb` ones.
- Open points: (1) resolved by D29: hard stop for all LLM calls at 100 %, code-only mode (section 3.7); (2) whether the DB spreadsheet is app-created (enables `drive.file`);
  (3) LiteLLM search support in the chosen version (LIT-11); (4) real UrlFetch timeout behaviour and trigger runtime budget on a consumer account (spike before build); (5) EUR budget enforcement
  at proxy level if the proxy accounts in USD only; (6) D32: a dedicated `mistral-ocr` model is **not in the package** (add alias or stay with `ocr`/`ocr-fb` after the eval, 04 open point 0), plus the `google.script.run` payload limit for FN-18 and `image_url` pass-through (LIT-15).
