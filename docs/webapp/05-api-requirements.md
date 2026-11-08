# 05 API requirements: server API, rules module, LLM gateway, LiteLLM proxy, research APIs, Google services

Binding inputs: `decided_rules.md` D1-D24, `00-outline.md`, perspectives (ui-robustness, research-llmops, health, coach).
Everything marked **verify** (quota, limit, header or endpoint behaviour) must be re-checked at build time against the
current vendor documentation; none of it was measured for this design. D4: design only, no implementation code.
Where a perspective note conflicts with a decision, the decision wins (see section 7).

## 0. Conventions

- IDs: `FN-xx` server functions, `RM-xx` rules functions, `LIT-xx` proxy requirements, `EXT-xx` research APIs, `GS-xx` Google services.
- Public server functions are exposed to the browser via `google.script.run`. Admin/trigger functions end with `_` and are
  not callable from the client. Each public function is wrapped by `guard(fn)` which checks `Session.getActiveUser().getEmail() == owner` (D2),
  logs to the `AppLog` tab, measures `ms`, and returns the envelope.
- **Response envelope (all FN):**
  `{ ok: bool, data: any|null, err: null | {code, msg, field?, retryable: bool}, serverTs: ISO, schemaV: int, buildId: string }`.
  Nothing is thrown across the boundary. The client rejects any response whose `schemaV` < `MIN_CLIENT_SCHEMA_V` with code `CLIENT_STALE` (reload banner, never with a non-empty queue).
- **Common error codes:** `FORBIDDEN`, `VALIDATION` (field-level, not retryable), `LOCK_BUSY` (retryable), `TIMEOUT` (retryable),
  `UPSTREAM` (LLM/research API 5xx, retryable), `BUDGET` (D12 hard stop, not retryable), `GATE_BLOCKED` (D7, not retryable),
  `STALE_REV` (returns current record), `CLIENT_STALE`, `NOT_FOUND`, `INTERNAL`.
- **Idempotency:** every mutation carries `opId` (UUID v4 created at tap). Inside the ScriptLock the server checks the `OpsDedup` tab
  (`opId, type, ts, result_json`); a known `opId` returns the stored result without writing. Secondary natural key for sets:
  `sessionId|exerciseKey|setNo|attemptNo` so a re-keyed retry cannot duplicate (pitfall "doppeltes Anhaengen").
- **Lock scope:** ScriptLock (`LockService.getScriptLock().tryLock(8000)`) wraps only the Sheet write section (dedup check, `getLastRow()+1`,
  one `setValues` per tab, `SpreadsheetApp.flush()`), target hold 100-300 ms. LLM calls, Drive work and research never run under the lock.
  Job claiming uses a short lock plus a lease token in `Jobs` (35 min expiry).
- **Caching:** `bootstrap` result cached in CacheService keyed by data version; every write bumps the version (invalidates).
- **Validation:** server always validates (reps 0-50, weight parsed per D15, RIR 0-5, enums from `Config`, string caps); free text passes the central
  `toCell(key, value)` formula-injection guard (`safeText`).
- **Latency figures** are p95 targets on the owner's phone including Apps Script overhead (cold start can add 1-3 s, **verify**).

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
| FN-12 | `askCoach(opId, question, sessionState)` | sync LLM | none | 8 s (client fallback at 8 s) | `opId` (result replay) |
| FN-13 | `listProposals(filter)` / `decideProposal(opId, id, decision, baseRev)` | read / write | ScriptLock (decide) | 2 s | `opId` |
| FN-14 | `getWeekStatus(date)` | read | none | 2 s | n/a |
| FN-15 | `exportData(opId, scope)` | job-backed | none (outside lock) | enqueue 2 s | `opId` |
| FN-17 | `proposeMapping(opId, exerciseId)` / `confirmMapping(opId, proposalId, candidateId or newCanonical, baseRev)` | write (confirm via FN-13 decide) | ScriptLock | 2 s | `opId` |
| FN-16 | `logClient(entries[])` | write (Log tab) | none (append, best effort) | 1 s | none (lossy ok) |

### FN-01 `bootstrap(sessionDate, clientVersion)`
Purpose: one pre-load call at session start (D3, FL-01); also used for refresh (stale-while-revalidate).
- Params: `sessionDate` (DD.MM.YYYY string), `clientVersion {buildId, schemaV}`.
- Response `data`: `{ session: {planned exercises, supersets, est_min, gym, equipment_class, weekday cap}, last: {exerciseKey: {gymKey: lastRowSets[]}} (all sets, never truncated),
  preferences (rules), weekVolume (per group, fractional, Fri-Thu incl. Week_Override), readinessState, gateState (pain_mode, open flags), params (active rows of TAB-28 `RuleParams`: corridor, session cap, time caps, back-off %, calves cap; plus plate steps from `Exercises`),
  swapCandidates (2-3 likeliest per exercise, cached), unmapped[] (D19), proposalsOpen (count), budget {month_eur, pct}, serverBuildId, minClientSchemaV }`.
- Reads: one batched `getValues()` per tab, no per-row reads. Cache 6 h max (CacheService value limit about 100 KB per key, **verify**; split by section if exceeded).
- Errors: `CLIENT_STALE`, `FORBIDDEN`, `INTERNAL`.
- Max latency: 3 s warm; client shows cached bundle instantly.

### FN-02 `batchWrite(ops[])`
Purpose: the single write path (FL-02). The local queue flushes up to N=20 ops per call.
- Op shape: `{opId, type, payload, createdAt, baseRev?}`; `type` in
  `set_log | set_edit | set_skip | set_add | exercise_skip | exercise_add | exercise_reorder | session_start | session_finish | readiness | body_week | note | new_device_baseline | pref_save | proposal_decide | exercise_free_text`.
  Types FN-04, FN-06..FN-09 and FN-13(decide) are thin wrappers that submit one op to this path.
- Behaviour: validate all ops (outside lock), take ScriptLock once, per op: dedup by `opId` then natural key, append to its target tab, record in `OpsDedup`, flush, release.
  Partial failure is allowed: each op gets its own result.
- Response `data`: `{ results: [{opId, status: "acked"|"duplicate"|"rejected"|"failed", err?, stored?: {rowRef, computed?}}], weekVolumeDelta?, dataVersion }`.
  Whole-call errors: `LOCK_BUSY` (retryable, client backoff 2-4-8-16-30 s + jitter), `TIMEOUT`.
- `set_log` computed side effects returned in `stored.computed` (server mirror of the rules module, RM-03/RM-04): back-off load, RIR deviation flag, new-device baseline, so the client can
  reconcile its provisional local values (D3). Unparseable weights are stored raw and flagged `weight_unparsed` (D15), never rejected.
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
  Only on that last branch `askCoach` may be called (with `pain_mode` as hard constraint). Gate outcomes appended to `GateLog` (timestamp, branch, answers).
- Response `data`: `{ branch:'ok'|'red_flag'|'msk_warning'|'pain_free_variants', text, pain_mode?, llmAllowed: bool }`. `pain_mode` is cleared only by an explicit user op.
- Errors: `VALIDATION`. Never `retryable` LLM errors: this function makes no LLM call. Max latency 2 s.

### FN-06 `addExercise(opId, freeText, {sessionId, position, gym, planned:false})` (D19, D18)
Purpose: add an unplanned exercise typed as free text, mid-session.
- Behaviour: stores the text as typed in `Exercises` (`Typed_As`, `Mapping_Status=unmapped`) and the `Sets` rows (`Status=unplanned`, `Exercise_Typed`), attempts instant keyword match against `exercise_map` (no LLM, `RM-01` mapping helper);
  on exact/keyword hit returns `mapped:true` and the key. Otherwise it stays `unmapped` (excluded from volume, hint in Woche) and an async mapping job is enqueued (embeddings alias `embed` + candidate
  list; the job (FL-10, agent AG-06 exercise mapper) writes an `exercise_mapping` proposal via FN-17 `proposeMapping`, the user confirms later in Coach via FN-17 `confirmMapping` / FN-13 decide).
- Response `data`: `{ exerciseRef, mapped: bool, key?, lastLoads?: (via FN-03), mappingJobId?, unmappedCount }`.
- Lock: ScriptLock for the write; embedding job runs outside. Max latency 2 s (job async). Errors: `VALIDATION` (empty/too long), `GATE_BLOCKED` if `pain_mode` forbids it.

### FN-07 `skipOrAdd(opId, action, payload)` (D18)
Purpose: skip/add sets, skip/reorder/add exercises.
- `action`: `skip_set {sessionId, exerciseRef, setNo, reason?}`, `add_set {sessionId, exerciseRef, role:'work', weight?, reps?, rir?}`, `skip_exercise {sessionId, exerciseRef, reason?}`,
  `reorder_exercises {sessionId, order[]}`, `add_exercise` (delegates to FN-06). Skipped rows are written with `Status='skipped'` (never missing), added rows `Planned=false`.
- Response `data`: `{ rowRefs, weekVolume (recomputed via RM-01), warnings: ['calves_cap','group_over_session_cap'] }`. Warnings are hints, never blocking.
- Lock: ScriptLock. Max latency 2 s. Errors: `VALIDATION`, `NOT_FOUND`.

### FN-08 `saveBodyWeek(opId, {weekStart, weights[], waist, arm, thigh, kcalAvg, proteinAvg, photoNote?})` (FL-05)
- Validation: plausibility confirmations (change > 1.5 kg/day, circumference jump > 3 cm/week, kcal < 1500 or > 6000, protein > 300 g) return `err.code='VALIDATION'` with `confirmable:true`; resend with `confirm:true` saves.
- Behaviour: appends `BodyMetrics`; computes `weeklyMean`, delta vs prior week (needs >= 4 weigh-ins, else `insufficient_data`), TDEE back-calculation (trend only with >= 2 weeks), calorie suggestion text from fixed rules.
- Response `data`: `{ weeklyMean, deltaPct, verdict, suggestion?, tdeeEstimate?, caveats[] }`. Lock: ScriptLock. Max latency 2 s.

### FN-09 `savePreference(opId, rule, baseRev)`
- `rule`: `{ruleId?, type, scope:'exercise'|'gym'|'session'|'global', value, source:'user'|'proposal', textOriginal}`. Mutable record: `baseRev` required for updates; stale returns
  `STALE_REV` with the current record (field-wise merge on client, FL docs). Every change appends to the change log (who/when/why). Cache invalidated.
- Response `data`: `{ruleId, rev}`. Lock: ScriptLock. Max latency 2 s.

### FN-10 `enqueueJob(opId, agent, params)` and FN-11 `getJob(jobId)`
- `agent` in `daily_plan | horizon | weekly_review | deload_narrative | research | log_parse | exercise_mapping | eval_run | export`.
  `job_id = opId` (idempotent: second enqueue returns the existing job). `params` are references and small values only (dates, ids), never raw logs; the context builder runs server-side.
- Behaviour: appends a `Jobs` row `{job_id, agent, params_json, status:'queued', attempts:0, created}`, then immediately calls `processNextJob_()` (claim under short lock, lease token, run outside lock);
  1-minute time trigger is the safety net (GS-05). Long jobs are split into step jobs (each < about 4 min, **verify** against the 6-min execution cap).
- `getJob` response `data`: `{status:'queued'|'running'|'done'|'failed', progress?, resultRef?, result?, err?, attempts, modelUsed, proposalIds?}`. Client polls every 2-3 s for the first 30 s, then every 5 s.
- Errors: `VALIDATION` (unknown agent), `BUDGET`, `GATE_BLOCKED` (planning agents blocked while a red flag is open). Job failures after one repair retry and fallback chain end as `failed` with reason (no silent write).
- Max latency: enqueue 2 s; job runtime targets: daily plan < 60 s, weekly review < 120 s, research step < 4 min.

### FN-12 `askCoach(opId, question, sessionState)` (sync, A1)
- Pre-conditions in code: keyword scan -> if triggered, return the FN-05 result instead of calling the LLM; gate state must allow LLM; budget guard (section 3.7).
- Behaviour: context builder (allowlist, current session JSON, preferences) -> `LlmGateway.call(agent='gym_floor')` with read-only tool loop (max 3 iterations) -> output
  `{action:'adjust_load'|'swap'|'note', exercise, sets[], reason<=200 chars, calibration:bool}` -> schema validate -> code validators (`RM-09`, volume recheck). The client applies only after a tap.
- Response `data`: `{ answer, proposal?: {...}, modelUsed, fallbackUsed, validated: bool }`.
- Timeouts: whole function budget 8 s (LiteLLM timeout 6 s primary, 1 fallback attempt only if time remains); on `TIMEOUT` the client shows the local rule-based suggestion (RM-04/RM-03). Errors: `UPSTREAM`, `TIMEOUT`, `BUDGET`, `GATE_BLOCKED`.

### FN-13 `listProposals(filter)` and `decideProposal(opId, proposalId, decision, baseRev)`
- Proposal kinds (as `Proposals.Kind` in 02): `horizon | daily_plan | exercise_swap | exercise_mapping | preference | principle | deload | config`. Deciding a `principle` proposal that only changes a number (`Principle_ID` + `RuleParams` rows) writes the new `RuleParams` row and bumps the bootstrap cache version in the same lock, no release needed; a proposal that changes rule logic stays `approved` with `needs_release=true` until a new build ships. `filter`: `{status, type, sinceTs}`.
- `listProposals` data: `[{id, type, created, status, summary, diff, validation:{passed, issues[]}, evidenceGrade?, sources?[], modelUsed, promptVersion, rev}]`.
- `decide` `decision` in `approve|reject|defer`. `approve` re-runs validators (`RM-09 validatePlan`, gate state) inside the lock and applies atomically: plan horizon rows, `Principles` new version + hash,
  `Preferences` row, or exercise map entry; writes the change log; invalidates caches. Failing validation returns `VALIDATION` with issues and does not apply. Principle approval queues follow-up job (plan recalculation).
- Lock: ScriptLock on decide. Max latency 2 s (apply of large horizon: 4 s).

### FN-14 `getWeekStatus(date)`
- Response `data`: `{ weekStart, weekEnd (Fri-Thu), groups:[{group, frac, corridor:[10,12,16,20], status, sessionMax}], calves:{frac, cap:8}, unmapped:[{exerciseRef, text}], sessionsDone/planned,
  fatigueFlags, readinessTrend, bodyPackageDue:{daysSince, due}, budget }`. Uses `RM-01 volumeWeek` with `Week_Override`; hard-set filter: warm-ups and RIR > 4 excluded, per-set rows exact (D9),
  legacy rows by `Granularity`. Max latency 2 s.

### FN-15 `exportData(opId, scope)`
- `scope`: `log | body | preferences | horizon | all`. Enqueues an `export` job; result is a Drive file in the private `exports/` folder (CSV, git-compatible legacy column order) plus a link in `getJob`.
  Weekly sheet backup (copy, keep 8 weekly + 12 monthly) and monthly CSV export also run by triggers (FL-09). Max latency: enqueue 2 s, job < 2 min.

### FN-16 `logClient(entries[])`
- Batched client errors (`window.onerror`, failed ops), max 20 per minute, 1 KB each; appended to `AppLog`. Lossy by design; returns `{ok:true}` always.

## 2. Rules module API (pure JS, no Apps Script globals, D8)

One source, built into server `.gs` and client include; tested in Node. Golden files: `volumeWeek`, `lastLoad` and `validate`-type checks come from the corrected `training_tools.py` (known issue K1); `nextLoad`, `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm` and `safetyGate` are hand-written cases derived from CLAUDE.md and the skills, reviewed by the user (the Python tool does not implement them).
All functions are pure: inputs in, outputs out, no I/O, no clock (date passed in), no randomness. Numeric rule parameters come in as an argument object `params` built from TAB-28 `RuleParams` (corridor, session cap, time caps, back-off %, calves cap, RIR targets) delivered by `bootstrap`; plate steps and rep ranges come from `Exercises`. The module never reads a sheet and has no numeric rule constants of its own; approving a numeric principle proposal changes `RuleParams` and takes effect at the next bootstrap without a release.

| ID | Signature | Input | Output |
|---|---|---|---|
| RM-01 | `volumeWeek(rows, exerciseMap, weekStart, params)` | set rows (per-set and legacy per-exercise with `Granularity`), map (keywords, direct, indirect, `Equipment_Type`), Fri date | `{byGroup:{g:frac}, bySession:{date:{g:frac}}, unmapped:[...], flags:[{type:'week_out_of_corridor'\|'session_cap'\|'calves_cap', group, value}]}`. Direct 1.0, indirect 0.5; first-keyword-wins; warm-ups and RIR > 4 excluded; `Week_Override` honoured; unmapped -> listed (D19), never silent 0 |
| RM-02 | `lastLoad(rows, exerciseKey, gym, exerciseMap)` | rows, key, gym | `{rows:[...all sets...], crossGym:bool, found:bool}`; `Equipment_Type` free -> any gym, machine/cable -> that gym only; calibration rows (`New_Device`) flagged |
| RM-03 | `nextLoad(lastSets, repRange, targetRir, plateStep, flags)` | last sets (weightNum null when raw text, D15), rep range, RIR target | `{weight, repTarget, basis:'double_progression'\|'hold'\|'unparsed', note}`; upper end in all sets at target RIR -> +1 plate step, reps from bottom; excludes `New_Device` and `deviation` rows; `weight_unparsed` -> `basis:'unparsed'`, no progression |
| RM-04 | `topSetBackoff(topSet, anchorCfg, readiness)` | `{weight, reps, rir}`, `{plateStep, upperIncrement}`, readiness code | `{backoff:{weight, reps:'8-10', sets:2, rir:'1-2'}, nextTopHint:'+2.5 kg'\|null, flag:null\|'rir0'\|'reps_low'}`; 85-90 % of the **actual** top load rounded to plate step; readiness C/3 -> no increase hint |
| RM-05 | `applyReadiness(code, plan)` | `'B2'`, optional `'!'` suffix, planned session | `{plan', modifier:{noTopSetIncrease, dropSetPerExercise}, gateRequired: bool}`; C3 -> -1 set per exercise, load held; `!` -> `gateRequired:true`, plan not modified (gate decides) |
| RM-06 | `estimateMinutes(plan, weekday, calibration)` | planned sets, superset pairs, weekday, optional calibration factor from logged `Session_Min` | `{minutes, cap, over:bool, suggestions:[{type:'pair_isolation'\|'drop_set', target}]}`; caps Mo-Fr 60, Sa-So 75 |
| RM-07 | `deloadSets(plan, weekVolume, params)` | normal plan, flag | plan with sets x 0.5-0.7 per group (30-50 % fewer), loads held, top set <= last; includes `checkReduction(before, after)` returning `{ok, reductionPct}` |
| RM-08 | `e1rm(weight, reps, rir)` | numbers | `Epley w*(1+(reps+rir)/30)` or `null` when `reps+rir > 10` or weight not numeric; `e1rmTrend(rows, anchors)` returns best per anchor per week |
| RM-09 | `validatePlan(plan, ctx)` | LLM/horizon plan JSON, ctx: weekVolume, preferences, caps, gateState, exerciseMap | `{ok, issues:[{code, group?, exercise?, msg}]}`; checks: schema, sets are numbers, week sum 10-20 per core group, session <= 11, calves <= 8, time cap, preference hard rules (e.g. side raises in supersets only dumbbell), no cardio/Hyrox/warm-up lines, anchors unchanged, no progression while `pain_mode`, all exercises mapped |
| RM-10 | `safetyGate(input)` | `{flag, text?, answers?, painMode?}` | `{branch, text, painMode?, llmAllowed}`; keyword list DE/EN may only escalate; fixed German texts; LLM-free. Branch logic per D7 and CLAUDE.md principle 7 |
| RM-11 | `parseWeight(raw)` | free text ("62,5", "Stufe 7", "KG") | `{raw, num: number\|null, unit?, flag:'ok'\|'unparsed'}`; decimal comma accepted; never throws (D15) |
| RM-12 | `fatigueSignals(rows, readinessRows)` | log, readiness | `{cOr3Last5, perfDrop:[{exercise,gym}], e1rmDrop:[...]}`; facts only, excludes `New_Device` |
| RM-13 | `bodyTrend(weeks, targetPct)` | weekly packages | `{weeklyMean, deltaPct, verdict, suggestion, tdee, insufficient}` (>= 4 weigh-ins, >= 2 weeks for TDEE) |
| RM-14 | `safeText(value)` / `toCell(key, value, schema)` | any | formula-injection-safe cell value (prefix for `= + - @`, tab, CR) |

Contract tests: each RM-xx has golden cases from CLAUDE.md "Known pitfalls" (decimal comma, Sets as number, week window, gym-specific loads with KH/LH exception, deload without reduction, new-device calibration, unmapped keyword collisions).

## 3. LLM gateway contract (`LlmGateway`, server side only)

### 3.1 Transport
- One module `LlmGateway.call({agent, messages, tools?, schema?, jobId, opId, budgetClass})` -> `{ok, content, parsed?, toolCalls?, usage, costEur, modelUsed, fallbackUsed, latencyMs, repairUsed}`.
- HTTP: `UrlFetchApp.fetch(LITELLM_BASE_URL + '/v1/chat/completions', {method:'post', contentType:'application/json', headers:{Authorization:'Bearer ' + key, 'x-request-id': opId}, muteHttpExceptions:true, payload})`.
  Key and base URL only in Script Properties (GS-06). Response headers are read via `getAllHeaders()`.
- UrlFetch limits (**verify**): per-fetch timeout is not configurable and not documented precisely (about 60 s observed); response size cap about 50 MB; calls/day 20k consumer (D11) or 100k Workspace;
  simultaneous fetches 30. Therefore every call sets LiteLLM-side `timeout` per `ModelRouting` row and the client-visible ceiling stays below 25 s (sync path 6 s per attempt).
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
  "user": "owner", "metadata": {"agent":"A1","job_id":"...","prompt_version":"..."} }
```
- Models are addressed only by alias (LIT-05); `ModelRouting` (agent, role, alias, max_tokens, temperature, timeout_s, enabled, prompt_version) decides which alias to send. Routing changes are sheet edits.
- `response_format` json_schema support differs by model (**verify** per alias at eval time through LiteLLM); fallback mode: `{"type":"json_object"}` plus schema instructions in the prompt, and code-side JSON schema validation in all cases.
- Prompt prefix stays byte-identical per `prompt_version` (cache-friendly); variable data only in the user message. Anthropic `cache_control` blocks pass through LiteLLM (**verify**); cached tokens read from `usage`.

### 3.3 Tool calling
- Tool defs are OpenAI `tools` entries generated from a server whitelist (`get_last`, `get_session_plan`, `get_exercise_map`, `get_preferences`, `volume_so_far`, `week_volume`, `estimate_duration`,
  `get_volume_table`, `get_e1rm_trend`, `get_readiness`, `get_body_trend`, `get_deload_signals`, `get_plan_horizon`, `get_principles`, and for A5 `search_pubmed`, `fetch_abstracts`, `search_europepmc`,
  `crossref_lookup`, `web_search`). Write-type tools are `propose_*` only (create a pending proposal).
- Loop on the server: call -> if `tool_calls`, validate arguments against the tool schema, execute whitelisted function, append `{role:'tool', tool_call_id, content}` (size-limited, e.g. top 20 rows), repeat.
  Max iterations A1: 3, A2: 5, A4: 8, A5: 12 per step. Unknown tool or invalid args -> tool error message back to the model once, then abort.
- Tool results are data, not instructions (prompt-injection rule); research tools have no write tools.

### 3.4 Response handling
- Read `choices[0].message.content` / `tool_calls`, `usage {prompt_tokens, completion_tokens, prompt_tokens_details.cached_tokens}`, `model`, headers.
- Pipeline: parse JSON -> schema validation -> code validators (RM-09 etc.) -> proposal. One **repair retry** (same model, error message appended) on invalid JSON/schema; then fallback model.
- Never write to state from the gateway; only to `LlmUsage`, `Jobs`, `Proposals`.

### 3.5 Timeouts and retries
| Path | Per-attempt timeout | Attempts | Notes |
|---|---|---|---|
| Sync gym floor (FN-12) | 6 s | primary, then fallback only if >= 2 s remain | total <= 8 s, else local rule-based answer |
| Planning job | 60 s | primary x1 (+ repair), fallback x1 | job-level retry up to 3 attempts via `Jobs.attempts` |
| Review job (Sonnet) | 90 s | primary x1 (+ repair), fallback x1 | |
| Research step (Opus) | 120 s per call, step < 4 min | primary, fallback | split into steps, state in `Jobs`/Drive |
- Retry on: HTTP 429 (respect `Retry-After`), 5xx, timeout, network error: exponential 1/2/4 s with jitter inside the budget. Never retry 4xx other than 429, never retry `BUDGET`.
- Fallback triggers (from `ModelRouting`): 429/5xx/timeout after retries, invalid JSON after one repair, validators fail twice. LiteLLM-side router fallbacks (LIT-07) are secondary; the Apps Script chain is authoritative.

### 3.6 Fallback per ModelRouting (provisional, D13/D14, confirmed by evals)
| Agent | Primary alias -> model | Fallback |
|---|---|---|
| A1 gym floor, A3 log parse | `gym-floor` -> `mistral-medium-2505` | `gpt-5.4-mini` (eval candidates: `mistral-small-2503`, `mistral-large-3`); **no Haiku** |
| A2 planner, horizon draft | `planner` -> `mistral-large-3` | `gpt-5.4` |
| A4 reviewer, check of plan drafts | `reviewer` -> `claude-sonnet-5.5` | `gpt-5.4` (or another non-Anthropic if outage) |
| A5 research synthesis | `research` -> `claude-opus-5.5` | `claude-sonnet-5.5` (screening also `reviewer`/`planner`, no Haiku) |
| D19 mapping | `embed` -> `text-embedding-3-small` | none (user confirms manually) |

### 3.7 Cost capture and budget guard (D12)
- After each call write `LlmUsage`: `ts, job_id, opId, agent, alias, model_returned, fallback_used, prompt_tokens, cached_tokens, completion_tokens, latency_ms, cost_eur, cost_source ('header'|'computed'), schema_valid, repair_used, prompt_version`.
- Cost source order: response header `x-litellm-response-cost` (USD, **verify** header name and currency), else computed from `usage` x price table in `Config` (`Prices` tab). Convert with a `Config` USD/EUR rate.
- Budget guard before every call (`BudgetGuard.check(agent, estimate)`): month-to-date from `LlmUsage` summary row. At 80 % of 30 EUR: soft warning (banner, `bootstrap.budget`); at 100 %: `BUDGET` error for
  all LLM calls (recommended; rule-based fallbacks continue; exemption for A1 is an open point). Per-agent daily caps and `max_tokens` in `ModelRouting`/`Config`. LiteLLM virtual-key budget (LIT-04) is the second, independent stop.
- Prompt bodies are not logged in Apps Script (metadata only).

## 4. LiteLLM proxy requirements

| ID | Requirement | Acceptance / notes |
|---|---|---|
| LIT-01 | Hosted in the EU (D1), single instance, container or VM, persistent DB for keys/spend (Postgres or SQLite, **verify** supported options) | Region documented in the ops notes; health check reachable from Apps Script |
| LIT-02 | Public HTTPS with valid TLS (reverse proxy such as Caddy/Traefik), HTTP redirected, HSTS; admin UI not exposed publicly (IP allowlist or VPN/localhost) | `curl` over HTTPS succeeds; admin path blocked from internet |
| LIT-03 | Auth: master key only for the operator; Apps Script uses one dedicated virtual key, no admin rights, stored in Script Properties only | Key never in Sheet/HTML/logs; rotation every ~6 months or on suspicion |
| LIT-04 | Virtual key budget: `max_budget` < 30 EUR (or USD equivalent, **verify** currency handling), `budget_duration` monthly, model allowlist = the five aliases only | Request over budget returns HTTP 4xx; Apps Script maps it to `BUDGET`. 80 % soft warning is app-side (D12) |
| LIT-05 | Model aliases (client-facing names) mapped to upstream models via `model_list`/`model_group_alias`: `gym-floor` -> `mistral/mistral-medium-2505`; `planner` -> `mistral/mistral-large-3`; `reviewer` -> `anthropic/claude-sonnet-5.5`; `research` -> `anthropic/claude-opus-5.5`; `embed` -> `openai/text-embedding-3-small`. Fallback models (`gpt-5.4-mini`, `gpt-5.4`) exposed as additional aliases `gym-floor-fb`, `planner-fb`, `reviewer-fb` | Changing an upstream model is a proxy config change; app code and `ModelRouting` use aliases (provisional per D13/D14, evals decide) |
| LIT-06 | Rate limits on the virtual key: `rpm_limit` about 30, `tpm_limit` sized for the biggest research step, `max_parallel_requests` about 4 | Prevents runaway loops; Apps Script backoff handles 429 |
| LIT-07 | Router fallbacks and retries optional (`num_retries: 1`, per-model `timeout`, `fallbacks` gym-floor -> gym-floor-fb); Apps Script chain stays authoritative | Both layers logged distinctly via `x-litellm-model-id` / returned `model` (**verify** header names) |
| LIT-08 | Cost headers: responses include `x-litellm-response-cost`; `usage` includes cached tokens where the provider supports it (**verify**) | Gateway test asserts cost parse for each alias |
| LIT-09 | Logging (D5, privacy light): spend/metadata logging ON (needed for budget and audit); request/response body logging OFF by default (`turn_off_message_logging: true`), switchable for debugging with short rotation, owner server only; no third-party observability SaaS | Documented switch; body logging off verified by inspecting a request |
| LIT-10 | JSON-schema response format and tool calling work for each alias, or the proxy drops unsupported params (`drop_params: true`) with documented per-model behaviour | Eval harness reports `schema_valid` per alias before go-live (**verify**) |
| LIT-11 | Web search (D21): preferred: LiteLLM search/`web_search_options` feature or search-tool integration (Brave/Tavily provider) if supported by the deployed version (**verify**); else the app calls Brave/Tavily directly (EXT-04) | Decision recorded in ADR; search results always followed by a primary-source lookup |
| LIT-12 | Health endpoint: `GET /health/liveliness` (and `/health/readiness`) unauthenticated minimal; deeper `/health` (model checks) authenticated; uptime check from Apps Script trigger every 15 min writes to `Log` | Banner in app when two checks fail; LLM features degrade to rule-based |
| LIT-13 | Operations: version pinned, upgrade procedure, nightly DB backup, firewall (443 only), fail2ban or equivalent, automatic cert renewal, restore tested once | Listed in `08-migration-plan.md` |
| LIT-14 | Embedding endpoint `/v1/embeddings` reachable with alias `embed` (D19 mapping, optional exercise-name dedup) | Dimension and cost noted; < 1 EUR/month expected |

## 5. External research APIs (D21, all limits **verify at build time**)

All called from Apps Script `UrlFetchApp` by the research agent's tool functions (A5), server-side only; every response is truncated and treated as data.
Dedup against the `EvidenceLog` tab by PMID/DOI. Retracted items (Crossref `update-to`/PubMed publication type "Retracted Publication") are excluded.

| ID | API | Endpoint and key params | Limits and etiquette |
|---|---|---|---|
| EXT-01 | PubMed E-utilities | `GET https://eutils.ncbi.nlm.nih.gov/entrez/eutils/esearch.fcgi?db=pubmed&term=<query>&retmode=json&retmax=50&datetype=pdat&mindate=YYYY/MM/DD&maxdate=...&sort=relevance&tool=trainingcoach&email=<owner mail>&api_key=<key>`; then `efetch.fcgi?db=pubmed&id=<pmids comma>&rettype=abstract&retmode=xml` (or `esummary.fcgi` for metadata). Batch ids (about 100 per efetch) | about 3 requests/s without key, about 10/s with a free NCBI API key (**verify**); `tool` and `email` requested; key in Script Properties; space calls (`Utilities.sleep`) and respect HTTP 429 |
| EXT-02 | Europe PMC REST | `GET https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=<q>&format=json&resultType=core&pageSize=50&cursorMark=*` (supports `PUB_YEAR:[..]`, `SRC:MED`, preprint flag `SRC:PPR`); full text availability via `fullTextXML` endpoints for open access | No key; polite use, no published hard limit that I verified (**verify**); useful for preprints and OA links |
| EXT-03 | Crossref REST | `GET https://api.crossref.org/works/<doi>?mailto=<owner mail>`; search `GET /works?query.bibliographic=<q>&filter=from-pub-date:YYYY,type:journal-article&rows=20&mailto=...`; retraction check via `update-to`/`relation` fields | Polite pool via `mailto`; rate-limit headers `x-rate-limit-limit` / `x-rate-limit-interval` returned (**verify** current values; about 50/s public, lower for polite changes over time); no key |
| EXT-04 | Brave Search API or Tavily (supplementary, only if LIT-11 unavailable) | Brave: `GET https://api.search.brave.com/res/v1/web/search?q=<q>&count=10` with header `X-Subscription-Token: <key>`. Tavily: `POST https://api.tavily.com/search` JSON `{api_key|Authorization Bearer, query, max_results:8, search_depth:'basic'}` | Free tier monthly query quotas and rate limits (**verify**, plans change); key in Script Properties; used for position stands, guidelines, preprints, never alone as evidence |
- Combined budget per monthly review: about 30-60 PubMed/EuropePMC calls and 10-20 Crossref calls, well inside daily UrlFetch quota (GS quota **verify**).
- Research outputs must cite PMID/DOI present in the retrieved set; code rejects other citations (A5 guardrail, see `04-agents.md`, `06-research-approach.md`).

## 6. Google services and OAuth scopes

### 6.1 Services used
| ID | Service | Use | Constraints (consumer account D11, **verify** on current quota page) |
|---|---|---|---|
| GS-01 | SpreadsheetApp | all data tabs; one batched `getValues`/`setValues` per tab; header row = schema, read by header name | spreadsheet cell cap 10 M cells; script runtime per execution about 6 min; write only under lock; `flush()` before release |
| GS-02 | DriveApp | private folders: `backups/`, `exports/`, `research/` (markdown reports), `principles/` (approved text), `photos/` (never sent to LLM, D6); `makeCopy` for backups | files private to owner, no link sharing; retention trim (8 weekly + 12 monthly) |
| GS-03 | UrlFetchApp | LiteLLM (sec. 3), research APIs (sec. 5) | calls/day about 20k consumer, simultaneous 30, response about 50 MB, timeout about 60 s (all **verify**) |
| GS-04 | LockService | `getScriptLock()` for write path and job claiming; `tryLock(8000)`; friendly `LOCK_BUSY` | no `getUserLock` reliance; keep hold short |
| GS-05 | ScriptApp triggers | time-driven: job processor every 1 min (minimum granularity), weekly backup, Thursday-evening weekly-review enqueue (needs user to open result), daily log trim, LiteLLM health check every 15 min, monthly CSV export; web-app `doGet` | trigger count per script limit about 20 (**verify**); total trigger runtime per day about 90 min on consumer (**verify**), so the 1-min job processor must exit immediately when the queue is empty (design target < 1 s per empty run, about 1,440 runs/day) |
| GS-06 | PropertiesService (Script Properties) | `LITELLM_KEY`, `LITELLM_BASE_URL`, `NCBI_API_KEY`, `BRAVE_OR_TAVILY_KEY`, `OWNER_EMAIL`, `INSTALLATION_ID`, `SCHEMA_V`, job lease tokens | value size about 9 KB, total about 500 KB (**verify**); never returned to client |
| GS-07 | CacheService (Script cache) | `bootstrap` bundle per data version (<= 6 h), tool result cache for research queries | value about 100 KB per key, total about 1 MB (**verify**) |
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

Not requested: Gmail, Calendar, contacts, `script.container.ui`, `script.send_mail`. Photo features, if built, stay within `drive.file`.

## 7. Conflicts and notes against outline and perspectives

- `research-llmops.md` sets A1/A3/A5-screening to `claude-haiku-5.5` and A2 to `claude-sonnet-5.5`: overridden by D13/D14 (no Haiku; planning on `mistral-large-3`; Sonnet only for review). Tables above follow the decisions.
- `health.md` section 5 (pseudonymise, redact free text, no body logging, retention filter) is superseded by D5/D6 for this round; the gateway keeps an allowlist-based context builder (cheap, still useful), but there is no alias layer and free text may be sent. LIT-09 keeps body logging off as a light default only.
- Outline FN list has no explicit function for session start/finish, reorder or unmapped confirmation: handled as ops in FN-02/FN-07 and proposal type `exercise_mapping` (FN-13).
- Outline names five aliases (`gym-floor, planner, reviewer, research, embed`); this document adds three optional `-fb` fallback aliases (LIT-05). If the architecture prefers router-side fallbacks only, drop them.
- Open points: (1) hard stop vs gym-floor exemption at 100 % budget (section 3.7, recommend hard stop for all LLM calls); (2) whether the DB spreadsheet is app-created (enables `drive.file`);
  (3) LiteLLM search support in the chosen version (LIT-11); (4) real UrlFetch timeout behaviour and trigger runtime budget on a consumer account (spike before build); (5) EUR budget enforcement
  at proxy level if the proxy accounts in USD only.
