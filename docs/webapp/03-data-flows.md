# 03 Data flows (FL-01 to FL-11)

Binding inputs: `decided_rules.md` (append-only), `00-outline.md`, perspectives (ux, coach, ui-robustness, health, research-llmops).
Tab names are generic placeholders (final names and columns in `02-data-model.md`): Sets, Sessions, Readiness, SafetyEvents,
BodyMetrics, PlanSessions, Preferences, Exercises, ExerciseAlias, ExerciseMuscle, MuscleGroups, RuleParams, Cycle, ResearchQueries, EvidenceLog, Gyms, Principles, Proposals, ChangeLog, Jobs, LlmUsage, ModelRouting, OpsDedup, AppLog (Altbestand), Config.
All latency figures are p95 targets and must be confirmed with Cloud Logging timing entries. Quotas: verify on the current Google quota page.

## Conventions used in every flow
- **Envelope**: every server answer is the envelope defined only in `05-api-requirements.md`: `{ok, data, err:{code,msg}, retryable, schemaV, rulesHash, serverTs}`. A failed `withSuccessHandler` is never assumed.
- **Op ID**: UUID v4 created at tap time; all mutations carry it; server dedups via the OpsDedup tab inside the ScriptLock (D3, ui-robustness section 4).
- **Rules module** (D8): same pure JS on client and server. Client result is instant and provisional; the server recomputes on write and may overwrite only unconfirmed values.
- **Locking**: ScriptLock only around the write path. Ordinary interactive batches wait 250 ms; batches containing `session_start`, `session_finish`, `session_reopen`, `readiness` or `health_flag_discard`, background jobs and every `LlmUsage` append wait up to 8000 ms. LLM calls, Drive and research run outside it. Busy lock gives retryable `LOCK_BUSY`.
- **Proposals** (D7, health 4): LLM output is schema-validated, then checked by `validatePlan` / `safetyGate`, stored in Proposals as `pending`. Only a user tap writes the target tab. Rejection or ignore changes nothing.
- **Queue states**: `pending > inflight > acked | failed-retryable | failed-permanent`. Backoff 2, 4, 8, 16, 30 s with jitter; unlimited while offline; 8 attempts on server errors; validation errors never retry.
- **No connectivity or timing UI in the runner** (D17): the save dot and the "N offen" chip appear only when something is unsaved.

---

### FL-01 Session start and pre-load
**Purpose.** Make the whole session executable with zero network after open; stale-while-revalidate (D3).
**Trigger.** App open (Heute), or "Vorladen" button; refresh again when the user taps "Training starten".
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant R as Rules module
  participant A as Apps Script API
  participant S as Sheet
  U->>C: open app
  C->>C: render Heute from cached bundle (if any)
  C->>A: api_bootstrap(clientVersion, schemaV)
  A->>S: one batched read per tab (PlanSessions for the day's slot, Sets, Sessions, Preferences, Exercises, ExerciseAlias, ExerciseMuscle, MuscleGroups, Gyms, Config, RuleParams, Readiness, SafetyEvents, Cycle)
  A->>R: volumeWeek, lastLoad per exercise and gym, estimateMinutes
  A-->>C: bundle {session, lastLoads, prefs, params, catalogue, weekVolume, gateState, flags, buildId, schemaV}
  C->>C: store bundle + timestamp
  U->>C: Training starten
  C->>C: Readiness sheet (FL-04 gate), then Session runner
```
**Steps.**
1. Show cached Heute card at once; fetch bundle in background (CacheService on server, invalidated by every write).
2. Bundle carries: planned session, last loads (all sets, never truncated), preferences, catalogue incl. `Equipment_Type`, plate steps, top-3 swap candidates per exercise, week volume, body-package age, open proposals count, `buildId`, `schemaV`.
3. Client compares `buildId`/`schemaV`; mismatch gives a reload banner shown only between sets, never auto-reload with a non-empty queue.
4. The KH/LH cross-gym load rule is applied inside `lastLoad`, silently (D16).
**Failure/retry.** Bootstrap fails: keep cached bundle, retry on `online`/visibilitychange; no cache at all gives a blocking "Bitte einmal online laden" screen (only case with a full-screen state).
**Latency.** Cached Heute under 2 s; bootstrap under 3 s.
**Tabs touched.** Read: PlanSessions (day's slot), Sets, Sessions, Preferences, Exercises, ExerciseAlias, ExerciseMuscle, MuscleGroups, Gyms, Config, RuleParams, Readiness, SafetyEvents, Cycle (`Gate_State`), Proposals. Write: none.

### FL-02 Set logging, local queue and dedup
**Purpose.** One row per set (D9), optimistic, never lost, never duplicated.
**Trigger.** Tap on the check button of a set (or superset round).
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant Q as Local queue
  participant A as Apps Script API
  participant S as Sheet
  U->>C: confirm set (weight text, reps, RIR)
  C->>C: parse weight (FL-11), run rules (FL-03), pre-fill next row
  C->>Q: enqueue {opId, type:set, payload} (localStorage, sync)
  C-->>U: grey dot, next row ready (<100 ms)
  Q->>A: api_batchWrite(ops[]) after 500 ms batching (max 2 s), immediately for critical/explicit saves, on online / 30 s / start
  A->>A: validate every op (types, ranges, enums, safeText)
  A->>S: ScriptLock, dedup via OpsDedup, one setValues append to Sets
  A-->>Q: per-op results (acked | dup | err)
  Q->>C: mark rows acked (green) or failed (red, tap to retry)
```
**Steps.**
1. Enqueue is synchronous and persisted before any UI feedback; inflight items are reloaded as pending after a page reload.
2. The flusher batches up to 20 ops. Ordinary kicks share a 500 ms collection window capped at 2 s; critical ops and explicit saves bypass it. A normal kick promise resolves after the flush attempt, while localStorage persistence still completes before `enqueue()` returns.
3. Server per op: validate, dedup by `opId`, for `set_log`/`set_add` only, secondary natural key `Session_ID|Slot_ID|Set_No` (`Slot_ID` is stable per exercise instance, reorder never changes it), append; result stored in OpsDedup (replay returns stored result).
4. Edits of a saved set are `set_edit` ops that append a new Sets row with `Supersedes_ID` = `Set_ID` of the corrected row (append-only; readers use only rows not superseded, `Op_ID` kept for audit). `set_edit` is not natural-key deduplicated.
5. `Granularity=set` for new rows; legacy per-exercise rows stay readable (D9).
6. Op types in the same batch path (as in 05 FN-02): `set_log`, `set_edit`, `set_skip`, `set_add`, `exercise_skip`, `exercise_add`, `session_start`, `session_finish`, `readiness`; session start and finish are ops like sets, not separate endpoints.
**Failure/retry.** Partial batch failure returns per-op results, only failed ops stay queued. `failed-permanent` shows a red dot and an entry in the queue screen; export-to-clipboard as last resort. `beforeunload` hint if queue non-empty. Finish sheet says "Alles gesichert" or "N Sätze offen, App nicht schließen".
**Latency.** Local commit under 50 ms; server ack under 3 s, never blocking.
**Tabs touched.** Sets (append), OpsDedup (append), Sessions (upsert on first set); errors go to Cloud Logging.

### FL-03 In-session weight adaptation and new-device baseline
**Purpose.** Instant, deterministic adjustments; server confirms in background (D3, D8).
**Trigger.** A confirmed set deviates (RIR 2+ off target, reps below range, RIR 0 early), a top set is logged, or a machine/cable with no log at this gym is opened.
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant R as Rules module
  participant A as Apps Script API
  participant S as Sheet
  U->>C: confirm top set (actual weight, reps, RIR)
  C->>R: topSetBackoff(actual) , nextLoad(deviation)
  R-->>C: back-off 85-90 % rounded to plate step, flags
  C-->>U: next rows re-filled, chip "Back-off aus 65,0 kg"
  C->>A: set op via FL-02 (flags: deviation, provisional)
  A->>R: recompute same rules on server
  A-->>C: confirmed suggestion (overwrites only unconfirmed rows)
  Note over C,R: New device: first set = "Einstellen", start = other gym -15 %
  U->>C: confirm set 1, tap "Basis passt"
  C->>R: nextLoad(baseline) for sets 2-3 (<1 s)
  C->>A: mark New_Device=ja, excluded from progression and fatigue
```
**Steps.**
1. Back-off recomputed from the actual top-set load with RuleParams `backoff.pct.default` (0.88); top set RIR 0 or reps below 4 uses `backoff.pct.deviation` (0.85) and a `deviation` flag.
2. RIR off target: too easy gives +1 plate step within the rep range, too hard holds or -1 step. Row marked `deviation` so progression discounts it.
3. New device = `Equipment_Type` machine/cable and no log at this gym; free weights never trigger (rule applied silently, D16). Legacy rows without Gym are excluded from `lastLoad` only for `Gym_Bound` exercises (D25); barbell, dumbbell and bodyweight rows without Gym always count. The first app session at a machine that has only gym-less rows is `New_Device=ja` by default, and the runner offers "Gerät bekannt" which sets `New_Device=nein`. Conservative start from the other gym or analogue, editable.
4. Baseline confirmation recomputes sets 2-3 locally; rows 2-3 keep `New_Device=ja` for the exercise at this gym once.
5. Time running out (instant rule): `estimateMinutes` on remaining sets; offers pairing isolation into supersets, then dropping sets from the group with largest weekly buffer, never anchor top sets. No timing bar is shown (D17); the hint appears only when the cap would be exceeded.
6. Unparsed weights (FL-11) disable adaptation for that exercise and show no suggestion rather than a wrong one.
**Correction of a saved set.** "Anpassen" on an already saved set (for example the new-device base) sends `set_edit` semantics (new Sets row with `Supersedes_ID`, FL-02) and the row shows "korrigiert".
**Failure/retry.** Server unreachable: client result stays provisional (no UI marker), server recompute happens on flush. If server disagrees with an already-used value, the logged set stays as entered; only suggestions change.
**Latency.** Pre-fill under 300 ms, baseline re-suggestion under 1 s local, server refine up to 5 s.
**Tabs touched.** Sets (flags `Role`, `Deviation`, `New_Device`), Exercises/Gyms (read: plate step, equipment type).

### FL-04 Safety gate (code)
**Purpose.** Red flags and MSK warning signs are decided by fixed rules and texts (D7); the LLM can never lift a block. **Status P4-6:** the client keeps gate decisions in localStorage only — no SafetyEvents/Gate_State writes happen; this flow describes the design, the persisted log (TAB-15) is manual.
**Trigger.** `!` on the readiness sheet, or red-flag/pain keyword in any free text (chat, notes, swap reason, new exercise name); the keyword list is the Config key `safety_keywords` (`stems_substring`, `stems_boundary`, `phrases`).
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant R as Rules module
  participant A as Apps Script API
  participant S as Sheet
  participant G as LlmGateway
  participant L as LiteLLM
  U->>C: readiness code (e.g. B2!) or free text
  C->>R: applyReadiness(code), safetyGate(text, answers)
  alt red flag
    R-->>C: BLOCK_RED (fixed German text, 112 hint)
    C->>A: gate event op (branch, answers)
    A->>S: append SafetyEvents, set Cycle Gate_State
    C-->>U: no training and no progression, override only via explicit "Fehlklick" confirm (logged)
  else MSK with warning sign
    R-->>C: BLOCK_MSK (assessment before loading)
  else MSK without warning sign
    R-->>C: PAIN_MODE(region), no progression
    C->>A: set pain_mode flag op
    A->>G: swap request with hard constraint pain_mode
    G->>L: chat completion (pain-free variants only)
    L-->>G: JSON candidates
    A->>A: validate, keep only pain-free, no load increase
    A-->>C: proposals, user picks
  end
```
**Steps.**
1. Order: gate runs before any plan adaptation, before any LLM call. Keyword pre-filter in code may only escalate, never dismiss; DE and EN lists in `Config`.
2. Questionnaire is yes/no chips: red flags first, then trauma, swelling, instability, locking, marked loss of function, worsening or unclear cause.
3. Any warning sign gives the fixed referral text; no model is called. No warning gives `pain_mode` with region; `nextLoad` refuses increases while it is set; only the user clears it.
4. Server enforces too: `api_batchWrite` and plan-proposal acceptance reject writes that the stored gate state forbids (code, not prompt).
5. Gate answers are stored with timestamp and branch; free-text pain description may then go to LiteLLM only on the PAIN_MODE branch (D5, D7).
**Failure/retry.** Client rules work offline; the gate event op uses the normal queue. Server and client run the same `safetyGate`; if they disagree, the stricter result wins.
**Latency.** Gate decision local, under 100 ms; pain-free swap list (LLM) up to 20 s with progress text, or cached candidates filtered by rules when offline.
**Tabs touched.** Readiness (append), SafetyEvents (append, a clearing writes a new row `Type = resolved`), Cycle (`Gate_State`), Config (keywords, texts, read), OpsDedup, LlmUsage (only on PAIN_MODE branch).

### FL-05 Weekly body data
**Purpose.** Replace `bodycheck` and the CSV hand-off with one weekly package form (Körper).
**Trigger.** User submits the form; banner "Paket fehlt seit N Tagen" appears when last package is over 8 days old.
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant R as Rules module
  participant Q as Local queue
  participant A as Apps Script API
  participant S as Sheet
  U->>C: 7 weights, 3 circumferences, kcal, protein, note
  C->>R: plausibility (weight > 1,5 kg off previous weigh-in asks confirm, kcal, protein)
  R-->>C: confirm chips for outliers
  C->>Q: enqueue {opId, type:bodyWeek}
  Q->>A: api_batchWrite
  A->>S: validate, append BodyMetrics (Supersedes_ID if the week exists), recompute weekly mean and trend
  A-->>C: mean (only with 4+ weigh-ins), change %, vs 0,25-0,5 %/week, TDEE note
```
**Screenshot intake (D32, optional start of the same form).** Scale-app or nutrition-tracker screenshots can prefill the form instead of typing:
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant A as Apps Script API
  participant D as Drive screens
  participant J as Jobs runner
  participant L as LlmGateway AG-09
  U->>C: Körper, Screenshot hinzufügen, pick 1 or more images
  C->>C: downscale to 1568 px long edge, JPEG
  C->>A: api_uploadScreenshot opId and base64 JPEGs (FN-18)
  A->>D: store files in screens
  A->>J: enqueue Job screenshot_extract
  A-->>C: jobId
  J->>L: images plus expected fields
  L-->>J: schema JSON with values, dates, unit, confidence per field
  C->>A: poll getJob (FN-11)
  A-->>C: extraction result
  C->>C: prefill form, check X25 plausibility, highlight low confidence
  U->>C: confirm or edit, Übernehmen
  C->>A: normal saveBodyWeek with Source screenshot and Source_File_ID
```
1. In Körper the user taps "Screenshot hinzufügen" and picks one or more screenshots. 2. The client downscales each to a 1568 px long edge (JPEG) and uploads them (FN-18). 3. The server stores the files in Drive `screens/` and enqueues a `screenshot_extract` job. 4. AG-09 returns schema JSON (04), the client polls it and prefills the form with a per-field confidence. 5. The user confirms or edits, then the normal body-package write follows (queue, `Source = screenshot`, `Source_File_ID`). 6. **Nothing is written without that confirmation.** Fields with low confidence (below 0,8, a RuleParams value) or values that fail the X25 plausibility rule (weight more than 1,5 kg off the previous weigh-in, outside 30-200 kg, kcal and protein bounds) are highlighted with "Bitte prüfen" and must be touched or confirmed. Dates come from the image: a value whose date falls outside the displayed week is shown as a mismatch, never moved silently. While the job runs or when it fails ("Screenshot konnte nicht gelesen werden, bitte manuell eintragen") the manual form stays fully usable. Screenshots are an exception to D6/D30, which still apply to physique photos.

**Steps.** Decimal comma parsed locally; one plausibility rule: a morning weight differing more than 1,5 kg from the previous weigh-in asks a confirm tap, outside 30-200 kg is rejected; server repeats the check. Saving an existing week appends a new row with `Supersedes_ID`; readers take the latest non-superseded row per `Week_Start`. Photos are out of scope (D30). The weekly mean is shown only with at least 4 weigh-ins; trend needs 4 weigh-ins per week and 2 weeks for TDEE back-calculation, otherwise "zu wenig Daten". Calorie advice is a suggestion with numbers only; changes of targets are Proposals (FL-06).
**Failure/retry.** Normal queue.
**Latency.** Save ack under 3 s; trend result shown from local rules module instantly.
**Tabs touched.** BodyMetrics (append), OpsDedup, Config (read); with screenshot intake also Jobs, LlmUsage, Drive `screens/`.

### FL-05b Drive-CSV import (Health Sync exports, D177)
**Purpose.** The third-party Health Sync app keeps writing Health Connect CSVs into its Drive folder (per-category subfolders); the web app reads the data FROM there instead of relying on a phone-side sync.
**Trigger.** Daily 06:00 time trigger `ApiDriveImport_run_` (lookback 2 days) plus one manual backfill after setup; editor entries (parameterless, no trailing underscore, so they appear in the editor dropdown): `ApiDriveImport_installTrigger`, `ApiDriveImport_backfill` (14-day quick backfill) and `ApiDriveImport_backfill40` (40-day backfill, chunked per 5 weeks so it survives the 6-minute execution limit; re-run after a timeout, opIds dedup); `ApiDriveImport_removeTrigger_` stays private.
1. The adapter reads the folder id from script property `HEALTHSYNC_DRIVE_FOLDER_ID` (fail closed with an instruction when unset) and scans the subfolders: Gewicht, Ernaehrung, Schlaf, Schritte are mapped (`DriveImportCore.categoryOfFolder`); Puls, Sauerstoffsaettigung, Verbrannte Energie have no `Days_Json` field and are skipped (counted in the Cloud Logging summary). `.fit` files are ignored (binary, redundant next to the CSV). 2. `DriveImportCore.collect` parses the CSVs into per-day values (Ernaehrung re-syncs deduped by value columns; Schritte use the Health Connect copy when present so Huawei duplicates don't double the count). 3. `DriveImportCore.buildOps` groups the days into Friday weeks (future days dropped) and builds one `body_week` op per week, `opId = drivehs-<weekStart>-<hash8(content)>` — unchanged CSVs dedup via OpsDedup, changed CSVs merge (D121). 4. The ops go through the normal `Api_batchWriteImpl_` path: RANGE validation, plausibility, lock, `Source = healthsync`, `Source_File_ID = drive:<id>...` (max 5).
**Failure/retry.** Any error is logged to Cloud Logging (`driveImport`) and retried on the next daily trigger; the content-hash opId makes re-runs idempotent. Missing script property aborts with an instruction, nothing is written.
**Tabs touched.** BodyMetrics (append), OpsDedup; Drive (read only). Logs go to Cloud Logging.

### FL-06 Weekly review, horizon proposal, accept

> **Status (P4, 2026-12-23):** historical design. The PlanHorizon header tab left the schema (dead at runtime, refactoring decision 2026-12-22); daily planning is autonomous via PlanSessions templates (FL-08) and OutlookDays/HorizonTargets. `PlanHorizon` mentions below describe the pre-P4 state.
**Purpose.** Replace `weekly-review` skill and manual `plan_horizon.md` maintenance.
**Trigger.** Thursday evening/Friday trigger or user tap in Coach; needs the weekly body package or a flagged "fehlt".
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant A as Apps Script API
  participant J as Jobs runner
  participant R as Rules module
  participant G as LlmGateway
  participant L as LiteLLM
  participant S as Sheet
  U->>C: "Wochenreview starten"
  C->>A: api_enqueueJob(opId, weeklyReview)
  A->>S: append Jobs (queued), then start runner immediately
  C->>A: poll api_getJob(jobId) every 3-5 s
  J->>R: volumeWeek, e1rm trend, fatigue flags, body trend, deloadSets (facts)
  J->>G: draft horizon (mistral-large-3, facts + preferences verbatim)
  G->>L: completion, JSON schema
  L-->>G: horizon draft
  J->>R: validatePlan (corridor, session cap, time cap, preferences, safety state)
  J->>G: review pass (claude-sonnet-5-5) and narrative
  J->>S: write Proposals (pending), LlmUsage, Jobs done
  C-->>U: inbox card with diff and per-session sums
  U->>C: Annehmen / Ablehnen
  C->>A: decideProposal(opId, id, accept)
  A->>S: on accept: upsert plan rows and append ChangeLog, on decline: Status declined  (P4: historical — the PlanHorizon header tab is gone; the app plans daily from PlanSessions templates)
```
**Steps.**
1. Facts are computed by code (rules module), the LLM never does arithmetic (coach A). Context builder passes only allowlisted fields.
2. Validator failure: one repair retry to the same model, then the fallback model, then the proposal is shown with a visible warning and cannot be accepted until fixed or manually edited.
3. Accept uses `baseRev` on PlanHorizon; a stale revision shows a diff before merge. Deload is never proposed automatically, only flagged; "Deload" starts only after user choice (CLAUDE.md principle 3).
4. Acceptance may trigger FL-08 for the next session.
**Failure/retry.** Job states queued/running/done/failed; runner claims under lock, one job per execution; safety-net trigger (>= 2 min, P0) is the safety net, attempts capped at 3. Poll timeout shows "läuft noch, du kannst die App schließen".
**Latency.** Whole job under about 3 min; enqueue ack under 3 s; poll result under 5 s after done.
**Tabs touched.** Jobs, Proposals, PlanHorizon (on accept), ChangeLog, LlmUsage, ModelRouting/Config (read), Sets/BodyMetrics/Readiness (read).

### FL-07 Monthly research, principle proposal, accept
**Purpose.** Mobile evidence review (D21) that can only propose changes to the principles text.
**Trigger.** User taps "Evidenz-Review" (first weekly review of the calendar month).
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant A as Apps Script API
  participant J as Jobs runner
  participant X as External research APIs
  participant G as LlmGateway
  participant L as LiteLLM
  participant S as Sheet
  participant D as Drive
  U->>C: start review
  C->>A: api_enqueueJob(opId, research)
  A->>S: Jobs: steps search, screen, synthesize
  J->>X: PubMed E-utilities, Europe PMC, Crossref (per principle question)
  J->>L: optional web search tool (hits lead to a primary source only)
  J->>G: screening (cheap model), then synthesis (claude-opus-5-5)
  J->>D: save notes and source list (Drive `research/` folder, EvidenceLog rows)
  J->>S: Proposals (principle change or "no change needed"), EvidenceLog, Cycle Last_Evidence_Review, LlmUsage
  C-->>U: proposal card with sources, grade, old vs new wording
  U->>C: Annehmen
  C->>A: decideProposal
  A->>S: new Principles version (hash), ChangeLog entry, flag affected PlanHorizon rows stale
  A->>D: archive approved principles text
```
**Steps.** The query list comes from `ResearchQueries` (TAB-29) and the window starts at Cycle `Last_Evidence_Review`. Each step is its own job (under about 4 min), synthesis is split per question, and every LLM call inside a job has `Timeout_s` <= 50. Research agent has no write tools; fetched text is data, never instructions. "No change needed" is a valid result and also stored. Accepted change bumps the principles version hash so cached prompt prefixes refresh; plan changes follow through a normal FL-06 horizon proposal, never silently.
**Failure/retry.** Per-step retry up to 3, external API 429/5xx with backoff; partial result is saved and the review can be resumed; if an API is down the report names the missing source. Budget stop (D12) ends the job with a visible reason.
**Latency.** Whole review 5-15 min asynchronous; user may close the app; polling resumes on open.
**Tabs touched.** Jobs, Proposals, Principles, ChangeLog, LlmUsage, Config, Cycle, ResearchQueries; EvidenceLog, Drive `research/` and `principles/`.

### FL-08 Daily plan generation after session end

> `PlanHorizon` mentions below are pre-P4 wording; the deterministic fallback template comes from PlanSessions (the only template source since P4).
**Purpose.** Mandatory follow-up step after logging (pitfall "Folgeschritt vergessen"): the next session plan exists without being asked.
**Trigger.** Session saved: the duration and session-RPE sheet opens when the last set of the last exercise becomes active (user rule 06.11.2026, D31), can be skipped, and its values go into the `session_finish` op; the flow starts when that op is acked.
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant A as Apps Script API
  participant R as Rules module
  participant J as Jobs runner
  participant G as LlmGateway
  participant S as Sheet
  U->>C: last set of last exercise becomes active, sheet with duration and session RPE (skippable)
  C->>A: api_batchWrite([session_finish]) via queue (FN-02, Sessions closed)
  A->>R: recompute week volume, fatigue flags
  A->>S: Jobs: daily_plan (idempotent per session), start runner
  J->>R: deterministic base (PlanHorizon session, loads, readiness unknown, gym from horizon)
  J->>G: adapt plan (mistral-large-3) with reasons per change
  J->>R: validatePlan, estimateMinutes
  J->>S: Proposals(plan draft) or direct "planned" status if unchanged vs PlanHorizon
  C-->>U: summary: week volume per group, next session card
```
**Steps.** The plan reviewer (AG-03) runs on every horizon draft but on daily plans only when validation produced warnings or repairs (cost choice); the deterministic checks (`validatePlan`) run always. If the draft equals the PlanHorizon session after validation, it is stored as the next planned session without a proposal; any deviation (redistributed sets, substitutions) becomes a proposal with reasons. Unknown inputs (readiness, gym) are marked "offen", never asked first. Heute at next open shows the card; readiness is applied client-side at start (FL-01/04), so the plan stays valid.
**Failure/retry.** LLM or validator failure falls back to the deterministic PlanHorizon session ("Plan aus Horizont") so a plan always exists; job retried by the safety-net trigger (>= 2 min, P0); failure is written to Cloud Logging and shown in Coach only.
**Latency.** For this asynchronous FL-08 job: enqueue ack under 3 s; plan ready usually under 60 s; not on the gym-floor critical path. The separate D186-D188 post-readiness suggestion path (only on a deviation from the week plan, D205) is synchronous: after the daily check-in it reviews the deterministic candidate with history, readiness, outlook and an explicit experienced-coach approval question (25 s budget, issue #141; Config `plan.review_budget_ms`, clamped 6-60 s). A hard code failure first gets a deterministic repair; a negative review gets one bounded 30 s AG-02 revision followed by fresh code and AG-03 checks. Only an approved revision may start; an unresolved revision is blocked. An initial gateway failure returns the deterministic plan marked „nicht KI-geprüft“.
**Tabs touched.** Sessions, Jobs, Proposals, PlanHorizon (read), Sets/Readiness (read), LlmUsage. D186-D188 additionally reads OutlookDays and writes review, planner and terminal-revision replays to OpsDedup (`plan_day_review`, `plan_day_planner`, `plan_day_revision`).

### FL-09 Backup and export
**Purpose.** Recoverable, portable data (health 7); replaces git-committed CSVs.
**Trigger.** Weekly time-driven trigger (copy); monthly trigger (CSV export); manual "Jetzt sichern" in Settings.
```mermaid
sequenceDiagram
  participant T as Time trigger
  participant J as Jobs runner
  participant S as Sheet
  participant D as Drive
  participant A as Apps Script API
  T->>J: run backup job (claims lock lease)
  J->>S: flush, read tab list
  J->>D: copy spreadsheet to dated Backups folder
  J->>D: monthly: write CSV per tab (Sets, BodyMetrics, Preferences, PlanHorizon, ...)
  J->>D: prune (keep last 8 weekly, 12 monthly)
  J->>S: Jobs done, Cloud Logging entry
  A-->>A: Settings shows last backup date and status
```
**Steps.** Job runs outside the write lock with a maintenance lease (token plus expiry) so a long copy never blocks logging; if a write arrives meanwhile it is simply in the backup of next week (append-only). Restore test once after migration (08). Retention changes are Config edits.
**Failure/retry.** Drive quota or timeout: retry next trigger, warning chip in Coach after one missed week. Pruning only after a successful copy.
**Latency.** Not interactive; under 5 min per run.
**Tabs touched.** Jobs, Config (retention); all tabs read; Drive Backups and Exports. Status goes to Cloud Logging.

### FL-10 Add or skip set or exercise, free-text new exercise and later mapping
**Purpose.** Plans are suggestions: skip, reorder and add are first-class and logged correctly (D18, D19).
**Trigger.** In the runner: "Satz überspringen", "Übung überspringen", "Satz hinzufügen", "Übung hinzufügen", reorder; free-text name field on "Übung hinzufügen".
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant R as Rules module
  participant Q as Local queue
  participant A as Apps Script API
  participant S as Sheet
  participant J as Jobs runner
  participant G as LlmGateway
  participant L as LiteLLM
  U->>C: skip set / add exercise "Kabel Pullover" (free text)
  C->>R: lookup ExerciseAlias by exact normalised name
  alt known exercise
    R-->>C: mapped, volume counts at once
  else unknown text
    R-->>C: unmapped (stored as typed)
  end
  C->>Q: enqueue op {set_skip | exercise_skip | set_add (Status=unplanned) | exercise_add (declares the slot)}
  Q->>A: api_batchWrite
  A->>S: append Sets rows (Status=skipped | unplanned), ChangeLog row for exercise_add (no Sets rows), Exercises candidate (Mapping_Status=unmapped)
  A->>S: enqueue Jobs (Type=exercise_mapping, agent AG-06, when unmapped, FN-06/FN-10)
  J->>G: embed name, rank against Exercises (text-embedding-3-small), optional LLM label
  J->>S: Proposals(mapping: top-3 candidates, muscles, Equipment_Type)
  U->>C: Coach/Woche: confirm mapping (or "neu anlegen")
  C->>A: confirmMapping (FN-17, decide via FN-13)
  A->>S: ExerciseAlias row added (Source=user), Sets rows re-linked, volume recomputed
```
**Steps.**
1. **Skip** is a logged row with `Status=skipped` (no weight/reps), never a missing row; skipped sets do not count towards volume, progression ignores them. Skipping an anchor's top set shows the effect on the weekly group sum (rules module), no block.
2. **Add set/exercise** is logged with `Status=unplanned`; added sets count to volume once mapped; `validatePlan` runs as warning only (session cap about 11 per group, time cap) because the user's action wins. Reorder (`exerciseOrder` on the set ops, no separate op) changes `Exercise_Order` and superset grouping, nothing else.
3. **Free text** keeps the typed name verbatim (through `safeText`); the Exercises row carries `Mapping_Status=unmapped`. Unmapped exercises are excluded from volume and Woche shows a visible hint "1 Übung nicht zugeordnet" with a tap to resolve (D19).
4. Mapping job: exact alias match first (deterministic, TAB-30 `ExerciseAlias`), else embedding similarity; the user always confirms (proposal `Kind = exercise_alias`), nothing maps automatically. Confirmation writes an `ExerciseAlias` row and re-links earlier rows with the same text. Catalogue entry needs `Equipment_Type`; if unknown the proposal asks one chip question.
5. The first-keyword-wins collision pitfall ("Maschine" contains "chin") is avoided because runtime matching is exact alias only, never substring (`exercise_map.csv` keywords are used once at import).
**Failure/retry.** Skip/add ops use the standard queue; mapping job failure leaves the exercise unmapped (safe default), retried by trigger, visible in Woche. Offline: add/skip works fully, mapping waits.
**Latency.** Skip/add UI under 100 ms; mapping proposal usually under 60 s; not blocking.
**Tabs touched.** Sets (append), Sessions (counts), Exercises (candidate, then mapping), ExerciseAlias (append on confirm), ExerciseAlias (append on confirm), Jobs, Proposals, LlmUsage, ChangeLog (accepted mapping).

### FL-11 Free-text weight parsing
**Purpose.** Accept whatever the user types (D15) without breaking numeric logic.
**Trigger.** Any edit of the weight field (numeric keyboard by default, steppers as shortcut), also by API for Op replay.
```mermaid
sequenceDiagram
  actor U as User
  participant C as Client SPA
  participant R as Rules module
  participant Q as Local queue
  participant A as Apps Script API
  participant S as Sheet
  U->>C: types "62,5" or "Stufe 7" or "KG"
  C->>R: parseWeight(text)
  R-->>C: {raw, value|null, unit, parse: ok|text|multi|empty|negative}
  C-->>U: parsed shows kg value, unparsed shows neutral chip "Text, nicht in Progression"
  C->>Q: enqueue set op with Weight_Raw and Weight_Kg (null if unparsed)
  Q->>A: api_batchWrite
  A->>R: parseWeight again (same module), mismatch: server value wins
  A->>S: append Sets (Weight_Raw text, Weight_Kg number or empty, Weight_Parse flag)
```
**Rules (parse table).**
| Input | Result | Note |
|---|---|---|
| `62,5`, `62.5`, `62,5 kg`, `62,5kg` | 62.5 kg | decimal comma and point; unit suffix accepted |
| `2x20`, `20+20` | `Weight_Parse = multi`, value null | ambiguous (per side vs total); stays raw, flagged |
| `-20`, `-17,5 kg` | negative value, `Weight_Parse = negative` | assisted load (assistance in kg), valid only for `Assisted_OK` exercises, else flagged (D28) |
| `-`, `–` | `Weight_Parse = empty` | a bare dash is empty |
| `Stufe 7`, `KG`, `Körpergewicht`, `BW` | null, raw kept | no number invented; `KG` is text, not kilogram |
| empty | null | allowed, set still loggable |
| plausible range | -100…500 kg when parsed | negatives only for `Assisted_OK` exercises; outside range or a negative on a non-assisted exercise: flag plus confirm chip, never reject |
**Steps.** Stored value is always a number or empty, never a comma string (CSV decimal-comma pitfall); raw text stored verbatim and passed through `safeText`. Unparsed values are flagged: excluded from `nextLoad`, `topSetBackoff`, e1RM, and volume counting continues (set count is independent of weight). Next row shows last raw text as hint without a suggestion. Weekly review lists exercises with unparsed weights as a data-quality note.
**Failure/retry.** Parsing never fails the write; the only retry path is the normal queue. Client and server share `parseWeight` (D8), so a divergence is a regression test case.
**Latency.** Under 50 ms local.
**Tabs touched.** Sets (columns Weight_Raw, Weight_Kg, Weight_Parse); client/server mismatches go to Cloud Logging.

---

## Cross-flow summary
| Flow | Sync/job | LLM | Writes user data without tap |
|---|---|---|---|
| FL-01 | sync | none | none |
| FL-02 | queue | none | Sets (user's own entries) |
| FL-03 | local | none | flags on Sets |
| FL-04 | local | only PAIN_MODE branch | SafetyEvents |
| FL-05 | queue (screenshot intake: job) | AG-09 vision extraction, prefill only | BodyMetrics (user's own entries, after confirmation) |
| FL-06 | job | Mistral draft, Sonnet review | none (Proposals only) |
| FL-07 | job | screening, Opus synthesis | none (Proposals only) |
| FL-08 | job | Mistral | none, except unchanged plan copy |
| FL-09 | trigger | none | Drive copies |
| FL-10 | queue + job | embeddings (mapping) | Sets rows, unmapped Exercises candidate |
| FL-11 | local | none | Sets |

## Open points
- Spike result (D20: localStorage persistence overnight) decides whether FL-02 needs the clipboard-export fallback as a main path.
- Exact rule for multi-number weight text (`2x20`, per-side loads) is deliberately unparsed in v1; user may want a per-exercise convention (unilateral flag in Exercises).
- Whether FL-08 proposals for unchanged plans are skipped is a UX choice to confirm in `07-frontend.md`.
- Gate keyword list: decided, it is the Config key `safety_keywords` (02 TAB-01), reviewed with the monthly evidence review. Matching rule: long unambiguous German stems match as substring (compounds such as "Schulterschmerzen"), short stems and English words only with a left word boundary ("Brustpresse" must not trigger); both directions are tested (mock-up `tests/rules.test.cjs`).
