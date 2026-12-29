# 02 Data model: sheet tabs and Drive layout

Status: design, 08.11.2026. Binding inputs: `decided_rules.md` (append-only, all rows), review fixes `review/2026-11-08-fix-brief.md` (X-decisions), `00-outline.md`, perspectives `coach.md` (section D) and `ui-robustness.md`.
No code in this round (D4). Language English; sheet column names are ASCII `Snake_Case` (no umlauts), values/UI copy German.

## 1. Conventions (apply to every tab)
- **Spreadsheet** "Trainingscoach DB" is the system of record. Row 1 = header, frozen. Code addresses columns **by header name**, never by position (section 6).
- **Types**: `text`, `int`, `num`, `bool` (TRUE/FALSE), `date` (ISO `YYYY-MM-DD`, Europe/Berlin), `ts` (ISO 8601 with offset), `enum(a|b)`, `json` (string, schema-validated on write), `id`.
- **Two tab kinds**: **E** = append-only event/log tab (rows never edited; a correction is a new row with `Supersedes_ID`, reads take the latest per key). **S** = state tab (one row per key, updated in place by server functions only; every change also writes a row to TAB-18 ChangeLog unless noted).
- **IDs**: server-generated `Prefix_yyyymmddhhmmss_rand4` (e.g. `SET_20261108183012_k3f9`); client-generated `Op_ID` = UUID v4 (D3 idempotency).
- **Numbers**: stored as real numbers (locale-independent write); UI shows decimal comma. Free text (`Weight_Raw`) is stored verbatim in a plain-text-formatted column.
- **Cell formats**: central append/update writers apply plain text only to columns classified by `ApiCore.textColumns`; date, number, boolean and revision columns keep their typed format instead of being converted row-wide. Coverage is cached per sheet, tab, header and row range for the remainder of one Apps Script execution; a new execution checks again. Live verification on a sheet copy remains required.
- **Write path**: only `api_batchWrite` under ScriptLock (FN in 05); event rows carry `Op_ID` and `Written_At`. No hand editing (protected ranges with warning; single user D2).
- **Week** = Fri-Thu; `Week_Start` (date of the Friday) is the aggregation key, never the `Week` number (pitfall "Week nicht eindeutig").
- Req = server rejects the row without it; empty = optional.
- **`Rev`**: every S tab carries `Rev int, req` (last column, not repeated in each tab definition below). It is incremented on every write. A write that passes `baseRev` and finds another value fails with `STALE_REV` (05 FN-09/FN-13). E tabs have no `Rev`.
- **Natural key of a set row** (one definition, used by 03/05): `Session_ID|Slot_ID|Set_No`. `Slot_ID` is the stable per-session exercise instance ID, assigned when the exercise is planned or added in the session. Reordering (D18) changes only `Exercise_Order`, never `Slot_ID`. Natural-key dedup applies only to the ops `set_log` and `set_add`. The op `set_edit` writes a **new** Sets row whose `Supersedes_ID` is the `Set_ID` of the corrected row. Every reader (`volumeWeek`, `lastLoad`, `nextLoad`, tonnage) uses only rows that no other row supersedes. `Op_ID` dedup (TAB-25) applies to every op.
- **Legacy rows** (`Granularity=legacy_exercise`, synthetic sessions from the import): `Sessions.Gym_ID`, `Sessions.Started_At`, `Sessions.Time_Budget_Min` and `Sets.New_Device` may be empty (D23, no invented values).

## 2. Tab overview
| ID | Tab | Kind | Key | Purpose |
|---|---|---|---|---|
| TAB-01 | Config | S | Key | Editable constants, SCHEMA_V, flags |
| TAB-03 | Preferences | S | Rule_ID | Durable user rules as rows (priority, scope) |
| TAB-04 | Gyms | S | Gym_ID | Gyms, equipment class, quirks |
| TAB-05 | Exercises | S | Exercise_ID | Catalog: Equipment_Type, Gym_Bound, assisted flag, mapping status (aliases live in TAB-30) |
| TAB-06 | ExerciseMuscle | S | Exercise_ID+Muscle | Direct/indirect muscle mapping |
| TAB-07 | MuscleGroups | S | Muscle | Group list, core flag, display order (no numbers, see TAB-28) |
| TAB-08 | Cycle | S | Key | Split, block week, deload state, gate state, training days, day budgets |
| TAB-11 | PlanSessions | S | Plan_Item_ID | Planned session slots and exercise lines |
| TAB-12 | Sessions | S | Session_ID | One actual session |
| TAB-13 | Sets | E | Set_ID (dedup Op_ID) | One row per set, plus legacy per-exercise rows |
| TAB-14 | Readiness | E | Readiness_ID | Pre-session code incl. `!` |
| TAB-15 | SafetyEvents | E | Event_ID | Safety gate decisions (code, D7) |
| TAB-16 | BodyMetrics | E | ID | One row per day |
| TAB-17 | Jobs | S | Job_ID | LLM/background jobs |
| TAB-18 | ChangeLog | E | Change_ID | Audit of state changes |
| TAB-19 | Proposals | S | Proposal_ID | LLM proposals awaiting a user tap |
| TAB-20 | Principles | S | Principle_ID+Version | Approved principles text |
| TAB-21 | EvidenceLog | E | Evidence_ID | Monthly research sources and outcomes |
| TAB-22 | ModelRouting | S | Task_Key+Order | Task to model primary/fallback |
| TAB-23 | Prompts | S | Prompt_ID+Version | Prompt templates and output schemas |
| TAB-24 | LlmUsage | E | Usage_ID | Tokens, cost, latency per call |
| TAB-25 | OpsDedup | E | Op_ID | Processed client ops |
| TAB-26 | AppLog | E | Log_ID | Error-only sheet log (D204): ERROR entries, max 20 rows per execution, pruned by `applog_retention_days`; info/warn go to Cloud Logging (D203) |
| TAB-27 | DataQuality | E | DQ_ID | Visible flags on rows |
| TAB-28 | RuleParams | S | Param_ID+Scope | The only source of numeric rule parameters (corridor, caps, time limits, back-off %, increments), read by the rules module via bootstrap |
| TAB-29 | ResearchQueries | S | Query_ID | Search questions of the monthly research job, per principle |
| TAB-30 | ExerciseAlias | S | Alias_Norm | Exact-match alias to Exercise_ID (the only runtime name matching) |
| TAB-31 | ChatLog | E | Msg_ID | Coach and gym-floor chat messages |
| TAB-32 | EquipmentCatalog | S | Equipment_ID | Equipment models by manufacturer (descriptive; seeds in `docs/webapp/equipment/`) |
| TAB-33 | GymEquipment | S | Gym_Item_ID | Equipment declared per gym (present or known absent); gym-to-brand link via `Manufacturer` |
| TAB-35 | OutlookDays | S | Date | Per-day outlook (gym, training yes/no/auto, time budget, note) for the next weeks; history days read-only (E-10, D139) |
| TAB-36 | LearningExperiments | S | Experiment_ID+Rev | Append-only revision chain of user-approved learning experiments, frozen baselines, outcomes and rollback state |
| TAB-37 | Start | U | - | App-managed UI tab (menuStart_, 16x2 links/labels); no schema columns (P4) |
| TAB-38 | Wochenstatus | U | - | App-managed UI tab (menuDashboard_, weekly KPI table); no schema columns (P4) |
| TAB-40 | ModelCatalog | S | Provider+Model | Live model metadata (limits, prices) synced monthly; price truth for the routing editor prefill and drift check |
| TAB-41 | WeekPlan | S | Week_Start | Frozen week plan (D209): the split and `planWeek` result computed once per week, recomputed only on a new week or a changed outlook/split config |

## 3. Tab definitions
### TAB-01 Config
Purpose: tested constants and flags in one place (coach.md "Config"). Kind S, key `Key`. Columns (name: type, req, example): `Key` text, req, `cap_min_sat_sun`; `Value` text, req, `75`; `Type` enum(int|num|text|bool|json), req; `Description` text; `Updated_At` ts, req.
Seed keys: `SCHEMA_V`, `llm_budget_eur=30`, `llm_warn_pct=80`, `time_estimate_calibration` (json), `safety_keywords` (json: `stems_substring`, `stems_boundary`, `phrases`; the keyword list of the safety gate, FL-04; owned in Config, changes are reviewed together with the monthly evidence review and are never LLM-written), `plan.lower_muscles` (json array: muscle groups labelled region 'lower' in plan rows; missing/invalid = CONFIG_MISSING, no code default), `plan.split_by_days` (D208, optional json: training-day count -> session sequence; missing = split_json/outlook types unchanged) and `plan.unit_groups` (D208, optional json: unit -> muscle groups or "*"; missing = only the lower/non-lower scope), `plan.review_budget_ms` (issue #141, optional number: time budget of the synchronous AG-03 day review in ms, clamped 6000-60000; missing/invalid = 25000) and feature flags. **No rule numbers here**: corridor, caps, time limits, back-off %, hard-set RIR, indirect weight and `bodycheck.stale_days` live only in TAB-28 RuleParams. LLM usage totals are computed on read from TAB-24, never stored in Config.
### TAB-03 Preferences
Purpose: durable user rules as rows (replaces `preferences.md`); read first by every planning job; validators enforce `hard` rules. Kind S; original wording always kept.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Rule_ID | id | yes | `PR_007` | stable |
| Priority | enum(hard\|soft) | yes | `hard` | hard = validator rejects violating plans |
| Scope_Type | enum(global\|exercise\|superset\|muscle\|week_count\|session_type) | yes | `exercise` | gym facts live in TAB-04 `Quirks`, not here |
| Scope_Value | text | no | `EX_lateral_raise` | Exercise_ID, Muscle or Session_Type enum value; empty for global/superset/week_count |
| Rule_Type | enum(exclude\|require\|pairing\|order\|cap\|ui\|note\|rest_min_hours) | yes | `pairing` | |
| Rule_Json | json | no | `{"in_superset":"dumbbell_only"}` | machine form, empty for `note` |
| Text_DE | text | yes | Seitheben im Supersatz nur mit Kurzhanteln | verbatim user wording |
| Stated_On | date | yes | `2026-10-12` | |
| Source | enum(chat\|app\|migration\|proposal) | yes | `chat` | |
| Active | bool | yes | TRUE | deactivate, never delete |
| Supersedes | id | no | `PR_003` | |
Rev (appended automatically, section 1): optimistic-lock counter; empty reads as 0. `api_listPreferences` returns it as `rev`; `pref_save` updates must send it as `baseRev` (`STALE_REV` on mismatch).
### TAB-04 Gyms
Kind S, key `Gym_ID`. Columns: `Gym_ID` id, req, `GYM_elz`; `Name` text, req, `Sportpark Elz` (equals legacy `Gym` text); `Equipment_Class` enum(full|basic|free_weight), req; `Has_Rack` bool; `Brands` json, manufacturers present at the gym (user-entered; empty = not yet known; item rows in TAB-33 refine it); `Quirks` text, `Leg Extension/Curl not in superset` (feeds pairing validator); `Known_Devices` json, cache from Sets for the new-device test; `Active` bool, req.
### TAB-05 Exercises
Purpose: catalog; the only place deciding gym-bound vs free (D10); replaces name regex. Kind S.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Exercise_ID | id | yes | `EX_unilat_incline_press` | |
| Name_Canonical | text | yes | `Unilateral Incline Press` | log name |
| Name_DE | text | no | Einarmiges Schrägbankdrücken | |
| Equipment_Type | enum(barbell\|dumbbell\|machine\|cable\|bodyweight\|kettlebell) | yes | `machine` | barbell/dumbbell loads are gym-independent |
| Gym_Bound | bool | yes | TRUE | default derived from Equipment_Type; the only flag that makes a gym-less row ignorable for `lastLoad` (D23, D25) |
| Assisted_OK | bool | yes | FALSE | TRUE only for assisted exercises (dips/pull-ups with assistance); negative weights are valid only here, else flagged (D28) |
| Is_Anchor / Has_E1rm | bool | yes | FALSE / FALSE | Lat Pulldown: anchor, no e1RM |
| Rep_Min / Rep_Max | int | no | 8 / 15 | double-progression range |
| Plate_Step_Kg | num | no | 2.5 | |
| Unilateral | bool | no | TRUE | weight per side |
| Superset_Eligible / Stretch_Variant | bool | no | TRUE / TRUE | selection rule 6 |
| Mapping_Status | enum(mapped\|unmapped\|pending_confirm) | yes | `unmapped` | D19: unmapped is excluded from volume, hint in Woche |
| Mapping_Candidate | id | no | `EX_cable_fly` | embedding suggestion awaiting confirm; confirming writes a TAB-30 row (`Source=user`) |
| Typed_As | text | no | `Seilzug Flys schräg` | first free-text entry (names are matched through TAB-30, never by substring) |
| Created_At / Created_By | ts / enum(seed\|user\|migration) | yes | | |
| Movement_Pattern | enum(hip_abduction\|hip_adduction\|horizontal_push\|biceps_curl\|vertical_push\|brachialis\|horizontal_pull\|biceps_lengthened\|lunge\|horizontal_adduction\|lateral_raise\|triceps_pushdown\|calf\|hinge\|squat\|biceps_shortened\|hip_extension\|vertical_pull\|knee_flexion\|knee_extension\|triceps_overhead\|core_flexion\|shoulder_flexion\|scapular_elevation\|core_anti_extension\|core_anti_lateral_flexion\|core_rotation\|core_anti_rotation\|carry\|dip\|rear_delt\|upright_row\|lat_isolation\|back_extension\|wrist_flexion\|ankle_dorsiflexion) | no | `vertical_pull` | D115 (replaces D112's Pull_Pattern/Overhead_Triceps): one movement pattern per exercise, seeded from explicit ids, empty = untagged (ambiguous). The week validator warns only about vertical_pull, horizontal_pull and triceps_overhead; the other values are tags |
### TAB-06 ExerciseMuscle
Purpose: muscle mapping, one row per exercise and muscle (single volume source with the `muscle_map.md` counting rule). Kind S.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Exercise_ID | id | yes | `EX_bench_press` | |
| Muscle | text | yes | `Triceps` | FK TAB-07 |
| Role | enum(direct\|indirect) | yes | `indirect` | direct 1.0, indirect 0.5 (`indirect_weight`) |
| Confirmed_At | ts | no | | empty while Mapping_Status is not `mapped` |
Migration: `exercise_map.csv` keyword rows (keyword, direct, indirect, note) are expanded into Exercises + rows here. The keywords are used **only at import** to resolve each distinct legacy log name to an exercise, producing one TAB-30 row per name (08 MIG-06). Keyword collisions ("Maschine" contains "chin") disappear because runtime matching is exact alias only.
### TAB-07 MuscleGroups
Kind S, key `Muscle`. Columns: `Muscle` text, req, `Calves` (the group ID); `Name_DE` text, req, `Waden`; `Core` bool, req (counts for corridor checks, Abs: no corridor); `Display_Order` int, req. **No numeric columns**: corridor, session cap and user caps are TAB-28 RuleParams rows (`corridor.*`, `session.group_cap`, `cap.week.<group>` with `Scope` = this `Muscle`).
### TAB-08 Cycle
Purpose: split and cycle state, kind S. Columns: `Key` text, req; `Value` text, req; `Updated_At` ts, req. Keys: `deload_active` (`FALSE`), `split_json` (the ONLY source of the weekly split at runtime - the app has no hard-coded copy; missing/empty = CONFIG_MISSING), `block_no`, `block_week`, `deload_start`, `Last_Evidence_Review` (date, the only source of the research window `since`), `Training_Days` (json, weekdays e.g. `["Fri","Sat","Sun","Tue","Wed"]`), `Day_Budget_Min` (json, minutes per weekday, may be lower than the RuleParams caps `time.cap.weekday`/`time.cap.weekend`, never higher; the settings field maximum = the cap), `Gate_State` (json `{"mode":"none|pain_mode|red_flag","since":"<ts>","event_id":"<Event_ID>"}`, set manually in the sheet; P4-6: the client safety gate does not write it (its decisions stay in localStorage), so a human sets/clears it — `mode=none` re-enables learning; any other mode or an unparseable value blocks learning and the AG jobs fail closed).
### TAB-11 PlanSessions
Purpose: planned slots and exercise lines per horizon; `Plan_Kind=daily` holds the adapted day plan (replaces `next_session_plan.md`). **Since Phase 6 documented as the "exercise templates" tab** (Übungsvorlagen: per session type the latest-date-wins exercise skeleton for `planDay`); the tab name is unchanged and it stays tab-read (`ApiPlan_readPlanInputs_`, `api_formCatalog`). A session type without any row is no longer an error: `planDay` falls back to the exercise pool (see 09-plan-generator.md).
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Plan_Item_ID | id | yes | `PI_...` | |
| Horizon_ID | id | yes | | |
| Plan_Kind | enum(horizon\|daily) | yes | `daily` | |
| Date | date | yes | `2026-11-09` | |
| Session_Type | enum(Pull\|Push\|LegsA\|Upper\|FullBody\|FBPush\|FBPull\|Lower\|Gaps\|Other) | yes | `Upper` | the one Session_Type enum for TAB-11/12/13; display labels ("Legs A", "Full Body") are UI text. Short units are `Other`. |
| Pos | int | yes | 3 | order; 0 = slot header row |
| Exercise_ID | id | line | `EX_lat_pulldown` | empty on header |
| Superset_Group | text | no | `A` | the member with more sets starts the round |
| Sets / Rep_Min / Rep_Max | int | line | 3 / 8 / 10 | numbers only, top/back-off goes to `Structure` |
| Structure | enum(topset_backoff\|straight) | no | `topset_backoff` | |
| Target_RIR / Rest_s | text / int | no | `1-2` / 120 | |
| Est_Min | int | header | 58 | `estimateMinutes` |
| Status | enum(planned\|done\|skipped\|moved) | yes | `planned` | |
| Notes | text | no | | |
| Cue | text | no | `volle Dehnung vorn` | D114: training cue shown in the runner; `Notes` is internal (collapsed). Split by `migration/classify_notes.py`. |
### TAB-12 Sessions
Purpose: one actual session; state row written at start and finish.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Session_ID | id | yes | `SES_20261108_a` | |
| Date / Week_Start | date | yes | `2026-11-08` / `2026-11-06` | |
| Session_Type | enum(Pull\|Push\|LegsA\|Upper\|FullBody\|FBPush\|FBPull\|Lower\|Gaps\|Other) | yes | `LegsA` | same enum as TAB-11; legacy free text maps via an alias list, raw text kept in `Session_Type_Raw` |
| Session_Type_Raw | text | no | `Pull (Back, Biceps, Rear Delts)` | legacy import only, verbatim |
| Plan_Item_ID | id | no | | planned origin |
| Gym_ID | id | yes (legacy: no) | | empty for legacy rows without Gym (D23) |
| Block_Week | int | no | 7 | |
| Week_Override_ID | id | no | | |
| Status | enum(open\|finished\|aborted) | yes | `finished` | |
| Started_At / Ended_At | ts | yes / no | | legacy: empty |
| Time_Budget_Min | int | yes | 75 | legacy: empty |
| Session_Min / Session_RPE | int / num | no | 62 / 8 | asked when the last set of the last exercise becomes active (user rule 06.11.2026, D31), skippable, written by the `session_finish` op |
| Readiness_ID | id | no | | FK TAB-14 (readiness is never stored in Sessions columns) |
| Summary_Json | json | no | `{"done":18,"skipped":2,"unplanned":1}` | |
| Op_ID | text | yes | | |
| Plan_Snapshot_Json | json | no | `{"date":"2026-12-28","exercises":[{"exerciseId":"EX_bench","sets":3,"targetRir":"1-2"}]}` | plan shown at session start; the post-review compares against it |
### TAB-13 Sets
Purpose: **one row per set** (D9, D18). Legacy per-exercise rows are migrated with `Granularity=legacy_exercise`. Kind E.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Set_ID | id | yes | `SET_...` | |
| Op_ID | text | yes | UUID | dedup key; migration uses `mig-<row hash>` |
| Granularity | enum(set\|legacy_exercise) | yes | `set` | legacy: `Sets_Count`, no invented per-set RIR (D9) |
| Session_ID | id | yes | | legacy: synthetic session per Datum+Session_Type |
| Slot_ID | id | yes | `SL_20261108_03` | stable per-session exercise instance (see natural key in section 1); assigned at plan or add time, never changed by reorder. Legacy rows: derived from the import hash |
| Date / Week_Start | date | yes | | `Week_Start` after override |
| Exercise_ID | id | yes | | unmapped exercises get an `unmapped` Exercises row (D19) |
| Exercise_Typed | text | yes | `Unilateral Incline Press` | name as logged or typed (legacy: the raw log name), kept after mapping |
| Set_No / Sets_Count | int | set / legacy | 2 / 3 | |
| Sets_Raw / Reps_Raw / Rest_Raw | text | no | `3-4` / `10-12` / `2-3 Min` | legacy only, verbatim (plan ranges and rest text); `Sets_Count` = lower bound of the range |
| Import_Flag | text | no | `list_length_mismatch` | P4-9 dual semantics: live queue rows carry the weight-parse flag class (`weight_unparsed`/`weight_multi`/`weight_negative`, via parseWeight), legacy import rows keep their one-time import reason; the parse verdict itself lives in `Weight_Parse` |
| Exercise_Order | int | no | 3 | position of the exercise in the session (D18 reorder: set ops carry `exerciseOrder`, there is no reorder op) |
| Role | enum(top\|backoff\|work\|warmup) | yes | `top` | warmup excluded from volume |
| Status | enum(done\|skipped\|unplanned) | yes | `done` | D18: skipped is logged, not missing; unplanned = added in session |
| Weight_Raw | text | done/unplanned | `62,5` / `Stufe 7` / `KG` | D15 verbatim, never rejected; legacy `62,5;52,5` stays raw |
| Weight_Kg | num | no | 62.5 | parsed or empty; empty is flagged and excluded from progression. Valid range `weight.range.min`..`weight.range.max` (RuleParams, -100..500 kg), out of range is flagged not rejected (D15) |
| Weight_Parse | enum(ok\|text\|multi\|empty\|negative) | yes | `text` | one `parseWeight` spec (05): accepts decimal comma, optional `kg`, leading minus. `multi` = semicolon list or `2x20`. `empty` = blank or a bare `-`/`–`. `negative` = assisted load (assistance in kg, D22/D28), allowed only when `Exercises.Assisted_OK = TRUE`, else flagged. Assisted rows: `e1rm` returns null, back-offs keep the top-set assistance, progression lowers the assistance by `inc.assisted` |
| Reps | text | done | `5` | legacy keeps ranges like `10-12` |
| RIR | num | no | 1.5 | empty in legacy |
| RPE | text | no | `7-8` | legacy range text |
| Intensity_Raw | text | no | `RIR 1-2` / `75%` | legacy only, verbatim: semantics changed over time (percent vs "RIR n" lists); a percent value stays here, only `RIR n` lists are parsed into per-set `RIR` |
| RPE_Raw | text | no | `7?8` | legacy only, verbatim: mangled characters (encoding) kept as-is, `RPE` holds the cleaned range if unambiguous |
| Session_Min_Raw | text | no | `k.A.` | legacy only, verbatim: non-numeric values stay here, `Sessions.Session_Min` stays empty |
| Superset_Group / Round | text / int | no | `A` / 2 | |
| New_Device | bool | yes (legacy: no) | FALSE | KH/LH never TRUE; rule applied silently (D16). Legacy rows: empty, not "no". A gym-bound exercise whose only earlier rows have no gym starts as `ja` (calibration), the runner offers "Gerät bekannt" to set `nein` (D25) |
| Deviation | bool | no | FALSE | RIR off target, progression discounts |
| Substitution_Of | id | no | `EX_lat_pulldown` | |
| Hard_Set | bool | yes | TRUE | derived: not warmup, not skipped, and (RIR empty or RIR <= 4). **A null RIR counts as hard** (legacy rows, fixes K1) |
| Week_Override_ID / Supersedes_ID | id | no | | `Supersedes_ID` = `Set_ID` of the row corrected by a `set_edit`; superseded rows are ignored by every reader |
| Phase_Legacy / Block_Week | text / num | no | `Hypertrophy Focus` / 1.0 | migration only |
| Notes | text | no | | |
| Written_At | ts | yes | | |
| Equipment_ID | id | no | `EQ_gym80_3001` | E-9 (D137/D142): device actually used, written by the runner when the exercise has a linked device at the session's gym; empty on historic rows, never backfilled by guess |
| Feedback_Source | enum(user_manual\|automatic_loadcheck\|import_legacy\|unknown) | no | `user_manual` | Explicit provenance for learning; missing historic values or legacy-client writes mean `unknown` and are excluded from manual-versus-automatic learning |
| Substitution_Reason | enum(availability\|preference\|other\|unknown) | no | `availability` | Structured swap reason; availability is never preference evidence and missing values mean `unknown` |
### TAB-14 Readiness
Kind E. Columns: `Readiness_ID` id, req; `Date` date, req; `Session_ID` id; `Sleep` enum(A|B|C), req, `B`; `Energy` enum(1|2|3), req, `2`; `Flag` bool, req (`!` suffix: pain or illness, triggers TAB-15); `Code` text, req, `B2!` as typed (legacy import: letter+digit, `!` sets `Flag`, empty readiness = no row); `Adjustment_Json` json, req (legacy: empty), `{"topset_up":true,"sets_delta":0}` (`applyReadiness` output); `Supersedes_ID` id (a correction is a new row, readers take the latest non-superseded row per `Date`); `Op_ID` text, req.
### TAB-15 SafetyEvents
Purpose: manual safety log (D7). **Status P4-6 (user decision 2026-12-22):** no code writer exists — the client safety gate keeps its decisions in localStorage — so this tab is a manual log; the learning gate no longer reads it (blocking is exclusively Cycle `Gate_State`). Manually logged rows still flow into the LLM proposal context (`ctx.safetyEvents`) and exclude their sessions from RPE learning outcomes. Kind E, append-only (no in-place edit). Columns: `Event_ID` id, req; `Type` enum(event|resolved), req (clearing pain mode or a red flag writes a new row `Type=resolved` with `Resolves_Event_ID`; the live state is Cycle key `Gate_State`); `Resolves_Event_ID` id (only for `resolved`); `Date` date, req; `Session_ID`/`Readiness_ID` id; `Trigger` enum(readiness_flag|free_text|user_menu), req (`resolved`: `user_menu`); `Input_Text` text, `Schulter zieht beim Drücken` (may go to LiteLLM, D5); `Classification` enum(red_flag|msk_warning|msk_no_warning), req for `event` (keyword pre-filter may only escalate); `Answers_Json` json, fixed question set; `Outcome` enum(blocked|care_advised|pain_free_variants), req for `event`; `Restrictions_Json` json, `{"no_progression":true}` applied to the plan; `Llm_Usage_ID` id (only for the pain-free-variant branch).
### TAB-16 BodyMetrics
Purpose: body measurements, ONE ROW PER DAY (human-readable: one row per Date, one column per tracked value, no JSON columns). Kind E. Columns: `ID` id, req; `Date` date, req; `Weight` num; `BodyFat` num; `Waist` num; `Arm` num; `Thigh` num; `Kcal` int; `Protein` int; `Fat` num; `Carbs` num; `Muscle_Mass` num; `Steps` int; `Chest` num; `Note` text; `Sleep` int (minutes); `SleepQuality` int (0-100, deep+REM share of asleep).
All value columns are optional; circumferences and `Muscle_Mass` are in cm/kg, `Steps` is a daily count. `Note` is a week-level note (maximum 500 characters, formula-guarded), repeated on the written day rows; the last row of the week wins, including an explicit clear, and a note alone does not make an empty body package valid. The week (Friday start) is derived from `Date` by the readers, never stored; the tab holds ONE row per day — a re-save UPDATES the existing row by Date (upsert via plan.updates, keyCol Date), never a second row. Weekly means (weight mean with >= 4 weigh-ins, Kcal/Protein/Carbs/Fat/BodyFat averages) are derived from the day rows by the readers, never stored. Plausibility (params in TAB-28): weight jump > weight.body.confirm_delta_kg (1.5) vs the previous weigh-in asks for confirmation, outside weight.body.min..max (30-200 kg) rejected.
### TAB-17 Jobs
Purpose: background jobs, started right after enqueue, safety-net trigger (>= 2 min, P0) as safety net, client polls. Kind S. Columns: `Job_ID` id, req; `Type` enum(daily_plan|horizon_update|plan_review|weekly_review|research_run|exercise_mapping|log_parse|nightly_explain|backup_export|eval_run|screenshot_extract|post_review|session_assess|learning_review|health_sync|catalog_sync), req (the one job enum, 05 refers here); `Status` enum(queued|running|done|failed|cancelled), req; `Params_Json` json; `Result_Ref` text (Proposal_ID, Drive file ID or compact JSON summary for health_sync); `Attempts`/`Max_Attempts` int, req, 1/3; `Created_At` ts, req; `Started_At`/`Finished_At` ts; `Lease_Until` ts (prevents double pickup); `Error` text; `Op_ID` text, req (enqueue is idempotent).
### TAB-18 ChangeLog
Kind E. Columns: `Change_ID` id, req; `Ts` ts, req; `Entity` enum(config|preference|principle|horizon|exercise|exercise_alias|gym|cycle|rule_param|research_query|model_routing|prompt|outlook|learning_experiment|plan|sheet), req (`sheet` = the P4 drop-menu audit row for a deleted tab); `Entity_ID` text, req, `PRI_rest`; `Action` enum(create|update|deactivate|accept|reject|delete), req (`delete` = a tab dropped via the P4 menu); `Before_Json`/`After_Json` json; `Source` enum(user|proposal|migration|system), req; `Proposal_ID` id; `Reason` text (source, date, rationale; required for principle changes per CLAUDE.md).
### TAB-19 Proposals
Purpose: schema-validated LLM output; only a user tap applies it. Kind S. Columns: `Proposal_ID` id, req; `Kind` enum(daily_plan|horizon|deload|principle_param|principle_text|principle_logic|exercise_alias|report|preference|session_edit|review_finding), req (`preference` = a `Preferences` row on accept, D131; `session_edit` = a session change the client applies as a runner op, the server only records the decision; `review_finding` = E-7 finding whose `suggested_change` is applied like a `horizon` delta or `preference`, D134; `horizon` with a `changes` list = `HorizonTargets` edits, a plan draft without it has no apply path yet; `principle_param` writes a TAB-28 row, `principle_text` a TAB-20 version, `principle_logic` needs a code release; `report` = read-only weekly review text, nothing to apply, D82); `Status` enum(pending|accepted|declined|deferred|accepted_needs_release), req (`watch` is an EvidenceLog status, not a proposal status; a draft that fails the validator after the one auto-retry stays `pending` with the warning in `Validation_Json`); `Payload_Json`/`Validation_Json` json, req; `Summary_DE` text, req (Coach inbox text); `Job_ID`/`Llm_Usage_ID` id; `Created_At` ts, req; `Decided_At` ts; `Applied_Change_ID` id (link to TAB-18).
### TAB-20 Principles
Purpose: approved principles text, versioned (Drive copy in section 5). Kind S. Columns: `Principle_ID` id, req, `PRI_volume` (one per CLAUDE.md principle 1-7 plus nutrition); `Version` int, req, 4; `Title`/`Text_DE` text, req, verbatim wording; `Evidence_Refs` json, `["doi:10.1234/x"]`; `Valid_From` date, req; `Status` enum(current|superseded), req; `Drive_File_ID` text.
### TAB-21 EvidenceLog
Kind E. Columns: `Evidence_ID` id, req; `Review_Month` text, req, `2026-11`; `Principle_ID` id, req; `Query_ID` id (FK TAB-29); `Source_Type` enum(pubmed|europepmc|crossref|web), req (web never counts alone, D21); `Source_Ref`/`Title` text, `Year` int, req; `Grade` text (scheme in 06); `Outcome` enum(no_change|proposal), req ("no change" is valid); `Status` enum(new|watch|proposed|rejected|adopted), req; `Watch_Count` int (how many reviews the item stayed on watch); `Rejected_With` text (reason, when `Status=rejected`); `Note_File_ID` text (Drive note); `Proposal_ID` id. Research window `since` = Cycle key `Last_Evidence_Review` only; PubMed queries use `datetype=edat`.
### TAB-22 ModelRouting
**D80 (11.11.2026, MIG-40): the alias names below are design names; the live `ModelRouting.Alias` holds the real proxy model names (spikes.md MIG-02), `tbd`-price and unconfirmed-model rows are not seeded, and cost/budget rules differ in detail. See D80 in decided_rules.md.**
Purpose: routing in a sheet, not in code (D13, D14). Kind S, key `Task_Key`+`Order`. Columns: `Task_Key` text, req, `AG-01` (agent ID per 04 §3.2; sub-tasks `AG-05-screen`, `AG-05-synth`, `AG-06-embed`, `AG-06-pick`; equals `Prompts.Prompt_ID` where a prompt exists); `Order` int, req (1 = primary, 2.. = fallbacks); `Alias` text, req (LiteLLM alias, must be on the proxy allowlist LIT-04); `Model` text, req (informational, the alias resolves it); `Timeout_s` int, req (sync tasks 6, job calls at most 50); `Max_Tokens` int; `Temperature` num; `Price_In_per_1M`/`Price_Out_per_1M` num, req (EUR, price source for `Cost_EUR` when the proxy header is missing; mandatory for `Provider` rows, a blank price disables that row); `Active` bool, req; `Provider` text (optional, D84: blank = LiteLLM proxy, `gemini` = direct Gemini endpoint with Script Property `GEMINI_KEY`). Aliases: `gym-floor`, `gym-floor-fb`, `planner`, `planner-fb`, `reviewer`, `reviewer-fb`, `research`, `research-fb`, `screen`, `embed`, `eval-small`, `eval-large`, `ocr`, `ocr-fb` (D32 design names; D84: AG-09 runs on direct Gemini rows instead). There is **no embedding fallback**: the embedding cache (Drive `cache/exercise_embeddings.json`) stores the model name and is re-embedded when it changes.
### TAB-23 Prompts
Kind S. Columns: `Prompt_ID` text, req, `plan_horizon`; `Version` int, req, 3 (latest `Active` wins); `System_Text`/`User_Template` text, req (placeholders filled by code, numbers pre-computed); `Output_Schema_Json` json, optional (validated before saving; empty = free-text answer, e.g. `loadcheck_why`); `Active` bool, req; `Created_At` ts, req. **P4-3:** the tab is the audit target for `LlmUsage.Prompt_ID/Prompt_Version`; it is seeded/updated from the inline code constants by the admin menu item „Prompts: aus Code befüllen" (registry: `PromptCore`, `server/prompt_core.js` — the system texts are hoisted module constants, so a seeded row is byte-identical to what the builder sends).
### TAB-24 LlmUsage
Kind E. Columns: `Usage_ID` id, req; `Ts` ts, req; `Task_Key` text, req, `AG-02`; `Model` text, req, `mistral-large-3`; `Fallback_Used` bool, req; `Prompt_ID`/`Prompt_Version` text/int; `Tokens_In`/`Tokens_Out` int, req, 3200/410; `Cost_EUR` num, req, `0.0042` (LiteLLM cost header); `Latency_ms` int, req; `Status` enum(ok|schema_fail|timeout|error), req; `Cached_Tokens` int; `Cost_Source` enum(proxy_header|price_table|price_table_header_rejected), req; `Schema_Valid` bool; `Repair_Used` bool; `Job_ID`/`Op_ID`. Monthly sum (computed on read) against `llm_budget_eur`, soft warning at 80 % (D12).
### TAB-25 OpsDedup
Kind E, key `Op_ID`. Columns: `Op_ID` text, req, UUID; `Op_Type` text, req, `set_add`; `Result_Json` json, `{"Set_ID":"SET_..."}` (returned again on replay); `Processed_At` ts, req (rows older than 90 days may be compacted into `exports/`).
### TAB-26 AppLog
Legacy only: no new entries since structured Cloud Logging was introduced; retention removes historical rows only. Columns: `Log_ID` id, req; `Ts` ts, req; `Level` enum(info|warn|error), req; `Origin` enum(server|client), req; `Fn` text, req, `api_batchWrite`; `Message` text, req; `Context_Json` json (throttled, no secrets); `App_Version` text; `Schema_V` int.
### TAB-27 DataQuality
Purpose: visible flags instead of silent drops (unmapped is never a silent 0). Kind E. Columns: `DQ_ID` id, req; `Ts` ts, req; `Tab`/`Row_Key`/`Field` text, req, `Sets`/`SET_...`/`Weight_Raw`; `Type` enum(weight_unparsed|weight_multi|weight_negative|exercise_unmapped|legacy_no_rir|legacy_intensity_semantics|legacy_rpe_mangled|legacy_session_min_na|gym_missing|import_flag|week_override|stale_bodycheck|duplicate_skipped|schema_missing_tab|schema_missing_column|schema_enum_violation|schema_empty_required|schema_orphan_tab|price_drift|other), req; `Raw_Value` text, req, `Stufe 7`; `Handling` text, req, `excluded from progression` (rules: `weight_negative` = kept as assisted load per D22/D28, or flagged when `Assisted_OK = FALSE`; `gym_missing` = a row without Gym is ignored for last-load/progression **only when `Exercises.Gym_Bound = TRUE`** (D23, D25); barbell, dumbbell and bodyweight rows always count; volume always counts; `import_flag` = a legacy row kept as `legacy_exercise`, reason in `Raw_Value`); `Status` enum(open|resolved|ignored), req. `schema_missing_tab`/`schema_missing_column`/`schema_enum_violation`/`schema_empty_required`/`schema_orphan_tab` = findings of the read-only schema check (M8, menu item „Schema-Check“, `SchemaCheckCore` + `Api_schema_check.gs`): the sheet is compared against `tabs.json` (missing tabs/columns, enum violations, empty required fields, orphan tabs) and each finding is appended as an `open` row; re-runs skip findings that are still open (dedup by Tab/Row_Key/Field/Type/Raw_Value), never correct the sheet automatically.
### TAB-28 RuleParams
Purpose: **the only source of numeric rule parameters** (D27); no other tab holds them. Kind S. Columns: `Param_ID` text, req, `cap.week.calves`; `Scope` text, req, `global` or a TAB-07 `Muscle` ID, `Calves`; `Value` num, req, `8`; `Unit` text, req, `sets_per_week`; `Principle_ID` id, req, FK TAB-20, `PRI_volume`; `Valid_From` date, req; `Status` enum(active|superseded), req (a changed value is a new row, the old one becomes `superseded`, one ChangeLog row per change). Key = `Param_ID`+`Scope` of the active row.
Initial rows (`Scope=global` unless stated): `corridor.target.min` 12, `corridor.target.max` 16, `corridor.ok.min` 10, `corridor.ok.max` 20, `session.group_cap` 11, `time.cap.weekday` 90, `time.cap.weekend` 90, `backoff.pct.default` 0.88 and `backoff.pct.deviation` 0.85 (used instead of the default when the top-set RIR is 0 or its reps are below 4), `screenshot.conf_min` 0.8 (OCR fields below this confidence are marked "Bitte prüfen" and block saving until confirmed), `hard_set.max_rir` 4, `indirect.weight` 0.5, `rir.multi.min`/`.max` 1/2, `rir.iso.min`/`.max` 0/1, `inc.top.upper` 2.5, `inc.top.lower.min` 2.5, `inc.top.lower.max` 5, `inc.assisted` 2.5 (kg less assistance per progression step), `weight.range.min` -100, `weight.range.max` 500, `weight.body.min` 30, `weight.body.max` 200, `weight.body.confirm_delta_kg` 1.5, `weighins.min_for_mean` 4, `bodycheck.stale_days` 8, `cap.week.calves` with `Scope=Calves` = 8 (user cap 05.11.2026), and D185 (research report 2026-12): `nutrition.protein_g_per_kg.min`/`.max` 1.6/2.2, `nutrition.surplus_kcal.min`/`.max` 200/500 (evidence bands, report Kap. 5), `deload.sleep_drop_min` 30 (sleep-drop signal threshold, review_core.js).
**Cap rule (X1):** a group with a `cap.week.<group>` row is checked only against `<= cap`, with no lower bound and no amber below the corridor; this holds for RM-01 warnings, RM-09, the AG-02 guardrails and the Woche colours. All other groups use the corridor rows (target 12-16, acceptable 10-20).
Use: bootstrap delivers the active rows as `params` to the rules module (05 FN-01); the rules module has no constants of its own. Approving a numeric principle proposal (`Proposals.Kind=principle_param`) writes a new row here and a TAB-20 text version without a code release; only a change of rule *logic* (`principle_logic`) needs a release.
### TAB-29 ResearchQueries
Purpose: the search questions of the monthly research job, so queries are data not code. Kind S. Columns: `Query_ID` id, req, `RQ_volume_01`; `Principle_ID` id, req, FK TAB-20; `Question` text, req, `Does weekly set volume above 20 add hypertrophy in trained lifters?`; `Search_String` text, req (PubMed/Europe PMC query, date filter added by the job with `datetype=edat`); `Active` bool, req; `Last_Run` ts.
### TAB-30 ExerciseAlias
Purpose: the **only runtime name matcher**: exact match of a normalised name to an exercise (D26). No substring or keyword matching at runtime. Kind S. Columns: `Alias_Norm` text, req, key (lower-case, trimmed, single spaces, `lat pulldown eng`); `Exercise_ID` id, req, FK TAB-05; `Source` enum(import|user|mapper|catalog_review), req (`import` = created by the one-time legacy keyword run, `user` = confirmed in the app, `mapper` = proposed by AG-06 and confirmed, `catalog_review` = the manual catalog review load, P4-8); `Created_At` ts, req. An unknown name has no row and the exercise is `unmapped` (D19) until a row is added by a confirmed proposal (`Proposals.Kind=exercise_alias`).
### TAB-31 ChatLog
Purpose: coach and gym-floor chat messages (replaces the chat files). Kind E. Columns: `Msg_ID` id, req; `Ts` ts, req; `Role` enum(user|assistant|system), req; `Text` text, req; `Agent` text, `AG-01`; `Session_ID` id (set when the chat belongs to a session).

### TAB-32 EquipmentCatalog
Purpose: descriptive catalogue of equipment models per manufacturer (D34; E-9 D137: a TAB-32 row IS the device entity — a device without a gym; links to gyms are TAB-33 rows with `Equipment_ID` set, sharing via `Load_Share`). seeds from `docs/webapp/equipment/*.csv`, later a manufacturer lookup adds rows without a schema change). Does not drive rule logic: gym-bound vs free stays in TAB-05 `Equipment_Type`, which is the same vocabulary used here. Kind S, key `Equipment_ID`. Columns: `Equipment_ID` id, req; `Manufacturer` text (empty = generic); `Product_Line` text; `Model` text, req; `Equipment_Type` enum(barbell|dumbbell|machine|cable|bodyweight|kettlebell), req; `Loading` enum(selectorised|plate|digital|free|unknown), req; `Unilateral` enum(yes|no|true|false|unknown), req (P4-8: `true`/`false` are the seed importer's values — the column is descriptive, no code reads it; schema follows the data); `Primary_Muscles` text (comma list of TAB-07 `Muscle` values); `Movement` text; `Muscles_Verified` bool, req (seed "(unverified)" = FALSE; the importer strips the suffix); `Source_URL` text; `Seed_Source` text (`catalog_gym80.csv`, `catalog_technogym.csv`, `user`); `Active` bool, req.

### TAB-33 GymEquipment
Purpose: what each gym has, entered by the user over time (e.g. Sheraton: no barbell, D43; `unknown` until recorded). Gym-to-brand is `Gyms.Brands` (TAB-04); item rows refine it, no separate link tab. `Known_Devices` (TAB-04) is not replaced: it stays a derived cache from Sets for the new-device test, a different fact (logged vs declared). Kind S, key `Gym_Item_ID`. Columns: `Gym_Item_ID` id, req; `Gym_ID` id, req, FK TAB-04; `Equipment_ID` id, FK TAB-32 (empty = generic item); `Generic_Name` text (required when `Equipment_ID` is empty, e.g. `Langhantel`); `Present` enum(yes|no|unknown), req (no = known absent; unknown = not yet recorded, the default); `Notes` text; `Source` enum(user|seed|log), req; `Updated_At` ts, req; `Load_Share` enum(own|shared), req (default `own`; `shared` only on rows with `Equipment_ID` and only after the user confirms the link once, D142 — never inferred; free weights stay shared by rule regardless)

### TAB-35 OutlookDays
Purpose: per-day outlook for the next ~3 weeks (E-10, D139/D140/D143): gym, training yes/no/auto, time budget and note per calendar day. One row per day, key `Date`; rows older than today are kept as read-only history. The daily plan reads the day row for gym/minutes/"kein Training" defaults; the horizon generator (`assembleHorizonInput`) reads it to know how many sessions and minutes each week really has. A session moved into another block week keeps its stored `Week_Start` (the dashboard counts by it); the removed WeekOverride tab is no longer read. Kind S, key `Date`.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Date | date | yes | `2026-11-24` | calendar day; < today = history, read-only |
| Training | enum(yes\|no\|auto) | yes | `yes` | `auto` = split default (weekday rule) |
| Gym_ID | id | no | `GYM_sheraton` | empty = default gym of the weekday |
| Time_Budget_Min | int | no | `45` | 30..90 (Cap aus RuleParams `time.cap.*`, Fallback 90); über Cap rejected |
| Session_Type_Override | enum(Pull\|Push\|LegsA\|Upper\|FullBody\|FBPush\|FBPull\|Lower\|Gaps\|Other) | no | `Pull` | empty = split default |
| Note | text | no | `Schulter gereizt` | free text, formula-guarded |
| Source | enum(user\|proposal) | yes | `user` | |
| Updated_At | ts | yes | | |

### TAB-36 LearningExperiments
Purpose: durable, append-only revision chain for continuous learning (D189). A new outcome, expiry, invalidation or rollback appends a row with the same `Experiment_ID` and the next `Rev`; the composite key makes retries idempotent. Active overrides are derived centrally from the latest revision and are never copied into `RuleParams` or `Preferences`. Kind S, key `Experiment_ID+Rev`.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Experiment_ID | id | yes | `LE_01J...` | Stable identity across revisions |
| Rule_ID | id | yes | `CL-03` | Learning rule CL-01..CL-06 |
| Rule_Version | int | yes | 1 | Immutable rule version |
| Scope_Key | text | yes | `duration|Pull|G1|A|60` | Comparability and scheduler scope |
| Proposal_ID | id | yes | `PR_LE_...` | User decision in TAB-19 |
| Status | enum(active\|evaluating\|kept\|rolled_back\|expired\|invalidated\|inconclusive) | yes | `active` | Only active/evaluating/kept can derive an override, subject to every gate |
| Baseline_Json | json | yes | `{"sourceRows":{...}}` | Frozen source manifest, baseline values and rollback information |
| Baseline_Revision | text | yes | `clhash...` | Scoped clhash.v1 digest of the exact source rows; later unrelated outcomes do not change it |
| Evidence_Revision | text | yes | `clhash...` | Accepted coaching/research evidence digest |
| Plan_Revision | text | yes | `clhash...` | Base plan/catalogue/parameter digest |
| Hash_Version | text | yes | `clhash.v1` | Candidate identity specification |
| Change_Json | json | yes | `{"type":"duration_calibration","minutes":3}` | Bounded allowlisted runtime change |
| Activated_At | ts | yes | | User acceptance time |
| Evaluate_After | ts | yes | | Start of the prospective outcome window |
| Evaluate_Until | ts | yes | | Hard expiry; influence ends even if this status write fails |
| Min_Outcomes | int | yes | 12 | Predeclared minimum prospective outcomes |
| Outcome_Json | json | no | `{"duration_evaluation":{...},"metrics":{...}}` | Versioned outcome artifact; the clboot.v1 activation artifact is preserved across later outcome revisions |
| Invalidated_At | ts | no | | Expiry, correction, rollback or inconclusive time |
| Invalidation_Reason | text | no | `stale_revision` | Machine-readable reason |
| Supersedes_ID | id | no | | Optional predecessor experiment |
| Created_At | ts | yes | | Row creation time |

### TAB-37 Start
App-managed UI tab, written by `menuStart_` (16x2 labels/links, layout owned by the app). Kind U, no schema columns; documented here so the schema check does not flag it as an orphan tab (P4). The app rewrites it only when it recognises its own marker in A1.
### TAB-38 Wochenstatus
App-managed UI tab, written by `menuDashboard_` (weekly KPI table Soll/Ist). Kind U, no schema columns; documented here so the schema check does not flag it as an orphan tab (P4).

### TAB-40 ModelCatalog
P5: live model catalog, one row per provider+model, written only by the `catalog_sync` job (monthly trigger + admin menu item) and never by hand. Kind S, key `Provider`+`Model`. Columns: `Model` text, req, `gpt-6.2-sol`; `Provider` text, req, `litellm` (the proxy; `gemini` = direct); `Context_Length` int; `Max_Completion_Tokens` int; `Price_In_per_1M`/`Price_Out_per_1M` num (blank = no source states a price, never guessed; Gemini lists limits but no prices); `Currency` enum(EUR|USD) (`EUR` only when Config `usd_eur` is a positive number, else `USD`; blank when no price); `Source` text, `litellm+openrouter` (sources that contributed, in priority order); `Fetched_At` ts, req (an unchanged row is rewritten only when the fetch day changes, so a rerun on the same day is a no-op). The routing editor prefills from it and the drift check compares ModelRouting prices (EUR) against it, only for EUR rows: deviation above 20 percent either way raises a `price_drift` DataQuality row.

### TAB-41 WeekPlan
Purpose (D209): the week plan is computed once per week and reused by every `planDay`/`api_weekPlan` call; one row per week, key `Week_Start`. Written by `ApiPlan_freezeWeek_` (Api_plan.gs) under the script lock, never by hand. No seed rows.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Week_Start | date | yes | `2026-12-25` | Friday of the week (`Rules.weekOf`) |
| Outlook_Hash | text | yes | `1a2b3c4d5e6f7a8b.9c8d7e6f5a4b3c2d` | `<outlookHash>.<configHash>` from `PlanCore.weekInputHash`: OutlookDays rows of the week (Date, Training, Gym_ID, Time_Budget_Min, Session_Type_Override) and Config `plan.split_by_days` / `plan.unit_groups`; Note and Rev are not part of it |
| Plan_Json | json | yes | `{"weekPlan":[...],"planWeek":{...}}` | split days `[{date,type,gymId,minutes}]` plus the `PlanCore.planWeek` result; cell cap 50000 chars, longer is not stored |
| Reason | enum(new_week\|outlook_changed\|config_changed\|invalid_stored\|deviation_load\|deviation_readiness\|deviation_gym\|deviation_time) | yes | `new_week` | why the row was (re)computed last |
| Created_At | ts | yes | | first computation of the week |
| Updated_At | ts | yes | | last recompute |

## 4. Entity relationships
```mermaid
erDiagram
  Exercises ||--o{ ExerciseMuscle : maps
  MuscleGroups ||--o{ ExerciseMuscle : receives
  Exercises ||--o{ Sets : performed_as
  Gyms ||--o{ Sessions : at
  Sessions ||--o{ Sets : contains
  Sessions ||--o| Readiness : starts_with
  Readiness ||--o| SafetyEvents : raises
  PlanSessions ||--o| Sessions : realised_by
  Jobs ||--o| Proposals : produces
  Proposals ||--o| ChangeLog : applied_as
  Principles ||--o{ EvidenceLog : reviewed_by
  Principles ||--o{ RuleParams : parameterised_by
  ModelRouting }o--|| Prompts : uses
  LlmUsage }o--o| Jobs : billed_to
  Sets ||--o{ DataQuality : flagged_by
  OpsDedup ||--o{ Sets : guards
  Exercises ||--o{ ExerciseAlias : named_by
  Principles ||--o{ ResearchQueries : asks
  ResearchQueries ||--o{ EvidenceLog : yields
  Sets ||--o| Sets : superseded_by
  Sessions ||--o{ ChatLog : discussed_in
```

## 5. Drive folder layout
Root `Trainingscoach/` (owner only, not shared):
- `db/` the Sheet "Trainingscoach DB" (Apps Script source lives in the repo via clasp).
- `backups/` weekly full copies `Trainingscoach DB_yyyy-mm-dd` (keep the last 8 weekly and 12 monthly) plus the permanent pre-migration copy (FL-09).
- `cache/` `exercise_embeddings.json` (vectors plus the embedding model name, re-embedded when the model changes).
- `exports/` monthly CSV per event tab (`Sets_2026-11.csv`, `BodyMetrics_2026-11.csv`, ...) in a stable column order, as archive.
- `screens/` uploaded body-data and nutrition screenshots (JPEG, downscaled to a 1568 px long edge on the phone, D32) plus the AG-09 result JSON per job. Retention (D108, confirmed by the user: 14 days): a daily maintenance trigger moves the files to the Drive trash 14 days after the user confirmed the prefilled package, and uploads that were never confirmed 14 days after upload. Confirmation no longer runs via BodyMetrics columns (P4-7: `Source`/`Source_File_ID` left the schema); the health-sync flow parks each imported day as a `DQ-HS-*` DataQuality row that the user resolves or discards (`api_resolveHealthFlag` / `api_healthFlagDiscard`), and the retention job tolerates the missing columns (nothing is confirmed via BodyMetrics). Body (physique) photos stay out of scope (D6, D30).
- `research/` `yyyy-mm_<principle>.md` research notes (sources, grading, synthesis), referenced by `EvidenceLog.Note_File_ID`.
- `principles/` `principles_v<n>.md` per approved version plus `principles_current.md`, mirrors TAB-20.
- `legacy/` read-only originals as imported: `training_log.csv`, `body_metrics.csv`, `exercise_map.csv`, `preferences.md`, `plan_horizon.md`, `current_cycle.md`, `profile.md`, `muscle_map.md`.
Secrets (LiteLLM key, optional search key) live only in Script Properties, never in a tab or file.

## 6. Schema versioning and migrations
- `SCHEMA_V` (int) lives in TAB-01 and is compiled into the code as `EXPECTED_SCHEMA_V`. Every API envelope carries `schemaV`; a mismatch returns `retryable:false` plus a reload banner (never auto-reload with a non-empty queue).
- **Additive only**: a migration may add tabs, append columns, add enum values and Config keys. It never renames, reorders, retypes or deletes columns; obsolete columns stay and are marked "(deprecated)" in the header note.
- **Header-by-name**: every read builds `{name: index}` from row 1. Missing optional column = default value; missing required column = fail fast with a Cloud Logging error and DataQuality row. Writes address columns by name, so hand-added columns do not break anything.
- Migrations are numbered functions `migrate_<n>()` run by an owner-only `api_migrate`: idempotent, back up the Sheet first, one ChangeLog row per step, `SCHEMA_V` set last. A dry-run mode returns the planned diff without writing.
- Event tabs are not rewritten by migrations except the one-time legacy import (MIG in 08): `Granularity=legacy_exercise`, `Op_ID=mig-<hash>`; re-running skips existing hashes.
- Rollback = restore the pre-migration copy; golden-file tests compare `volumeWeek` before and after.

## 7. Open points
- Whether `Sessions.Session_Min` suffices to calibrate `estimateMinutes` or per-exercise timestamps are needed (left out for now).
- Retention of `OpsDedup` (proposal: compact monthly into `exports/`); historical `AppLog` rows are deleted by the configured retention without compaction. Sheets cell limits: verify on the current Google limits page.
- `PlanSessions` keeps header and lines in one tab (`Pos=0` header); splitting into two tabs is possible if reads get slow.
