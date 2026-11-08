# 02 Data model: sheet tabs and Drive layout

Status: design, 08.11.2026. Binding inputs: `decided_rules.md` D1-D24, `00-outline.md`, perspectives `coach.md` (section D) and `ui-robustness.md`.
No code in this round (D4). Language English; sheet column names are ASCII `Snake_Case` (no umlauts), values/UI copy German.

## 1. Conventions (apply to every tab)
- **Spreadsheet** "Trainingscoach DB" is the system of record. Row 1 = header, frozen. Code addresses columns **by header name**, never by position (section 6).
- **Types**: `text`, `int`, `num`, `bool` (TRUE/FALSE), `date` (ISO `YYYY-MM-DD`, Europe/Berlin), `ts` (ISO 8601 with offset), `enum(a|b)`, `json` (string, schema-validated on write), `id`.
- **Two tab kinds**: **E** = append-only event/log tab (rows never edited; a correction is a new row with `Supersedes_ID`, reads take the latest per key). **S** = state tab (one row per key, updated in place by server functions only; every change also writes a row to TAB-18 ChangeLog unless noted).
- **IDs**: server-generated `Prefix_yyyymmddhhmmss_rand4` (e.g. `SET_20261108183012_k3f9`); client-generated `Op_ID` = UUID v4 (D3 idempotency).
- **Numbers**: stored as real numbers (locale-independent write); UI shows decimal comma. Free text (`Weight_Raw`) is stored verbatim in a plain-text-formatted column.
- **Write path**: only `api_batchWrite` under ScriptLock (FN in 05); event rows carry `Op_ID` and `Written_At`. No hand editing (protected ranges with warning; single user D2).
- **Week** = Fri-Thu; `Week_Start` (date of the Friday) is the aggregation key, never the `Week` number (pitfall "Week nicht eindeutig").
- Req = server rejects the row without it; empty = optional.

## 2. Tab overview
| ID | Tab | Kind | Key | Purpose |
|---|---|---|---|---|
| TAB-01 | Config | S | Key | Editable constants, SCHEMA_V, flags |
| TAB-02 | Profile | S | Key | Body base, goals, nutrition targets |
| TAB-03 | Preferences | S | Rule_ID | Durable user rules as rows (priority, scope) |
| TAB-04 | Gyms | S | Gym_ID | Gyms, equipment class, quirks |
| TAB-05 | Exercises | S | Exercise_ID | Catalog: Equipment_Type, aliases, mapping status |
| TAB-06 | ExerciseMuscle | S | Exercise_ID+Muscle | Direct/indirect muscle mapping |
| TAB-07 | MuscleGroups | S | Muscle | Groups, corridor, session cap, user caps |
| TAB-08 | Cycle | S | Key | Split, block week, deload state |
| TAB-09 | WeekOverride | E | Override_ID | Manual rebooking into a block week |
| TAB-10 | PlanHorizon | S | Horizon_ID | Rolling 2-week plan header per version |
| TAB-11 | PlanSessions | S | Plan_Item_ID | Planned session slots and exercise lines |
| TAB-12 | Sessions | S | Session_ID | One actual session |
| TAB-13 | Sets | E | Set_ID (dedup Op_ID) | One row per set, plus legacy per-exercise rows |
| TAB-14 | Readiness | E | Readiness_ID | Pre-session code incl. `!` |
| TAB-15 | SafetyEvents | E | Event_ID | Safety gate decisions (code, D7) |
| TAB-16 | BodyMetrics | E | Metric_ID | Weekly body package |
| TAB-17 | Jobs | S | Job_ID | LLM/background jobs |
| TAB-18 | ChangeLog | E | Change_ID | Audit of state changes |
| TAB-19 | Proposals | S | Proposal_ID | LLM proposals awaiting a user tap |
| TAB-20 | Principles | S | Principle_ID+Version | Approved principles text |
| TAB-21 | EvidenceLog | E | Evidence_ID | Monthly research sources and outcomes |
| TAB-22 | ModelRouting | S | Task_Key | Task to model primary/fallback |
| TAB-23 | Prompts | S | Prompt_ID+Version | Prompt templates and output schemas |
| TAB-24 | LlmUsage | E | Usage_ID | Tokens, cost, latency per call |
| TAB-25 | OpsDedup | E | Op_ID | Processed client ops |
| TAB-26 | AppLog | E | Log_ID | Server/client errors and events |
| TAB-27 | DataQuality | E | DQ_ID | Visible flags on rows |
| TAB-28 | RuleParams | S | Param_ID | Numeric rule parameters (corridor, caps, time limits, back-off %) read by the rules module via bootstrap |

## 3. Tab definitions
### TAB-01 Config
Purpose: tested constants and flags in one place (coach.md "Config"). Kind S, key `Key`. Columns (name: type, req, example): `Key` text, req, `cap_min_sat_sun`; `Value` text, req, `75`; `Type` enum(int|num|text|bool|json), req; `Description` text; `Updated_At` ts, req.
Seed keys: `SCHEMA_V`, `cap_min_mon_fri=60`, `cap_min_sat_sun=75`, `corridor_target=12-16`, `corridor_ok=10-20`, `session_group_cap=11`, `hard_set_max_rir=4`, `indirect_weight=0.5`, `backoff_pct=0.85-0.90`, `llm_budget_eur=30`, `llm_warn_pct=80`, `bodycheck_stale_days=8`, `time_estimate_calibration` (json).
### TAB-02 Profile
Purpose: physiological base and goals (`profile.md`). Kind S, key `Key`. Columns: `Key` text, req, `weight_gain_pct_week` (also height, goal, protein_g_per_kg); `Value` text, req, `0.25-0.5`; `Source` text, `profile.md`; `Updated_At` ts, req.
### TAB-03 Preferences
Purpose: durable user rules as rows (replaces `preferences.md`); read first by every planning job; validators enforce `hard` rules. Kind S; original wording always kept.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Rule_ID | id | yes | `PR_007` | stable |
| Priority | enum(hard\|soft) | yes | `hard` | hard = validator rejects violating plans |
| Scope_Type | enum(global\|exercise\|gym\|session\|muscle) | yes | `exercise` | |
| Scope_Value | text | no | `EX_lateral_raise` | Exercise_ID, Gym_ID, Session_Type or Muscle |
| Rule_Type | enum(exclude\|require\|pairing\|order\|cap\|ui\|note) | yes | `pairing` | |
| Rule_Json | json | no | `{"in_superset":"dumbbell_only"}` | machine form, empty for `note` |
| Text_DE | text | yes | Seitheben im Supersatz nur mit Kurzhanteln | verbatim user wording |
| Stated_On | date | yes | `2026-10-12` | |
| Source | enum(chat\|app\|migration) | yes | `chat` | |
| Active | bool | yes | TRUE | deactivate, never delete |
| Supersedes | id | no | `PR_003` | |
### TAB-04 Gyms
Kind S, key `Gym_ID`. Columns: `Gym_ID` id, req, `GYM_elz`; `Name` text, req, `Sportpark Elz` (equals legacy `Gym` text); `Equipment_Class` enum(full|basic|free_weight), req; `Has_Rack` bool; `Quirks` text, `Leg Extension/Curl not in superset` (feeds pairing validator); `Known_Devices` json, cache from Sets for the new-device test; `Active` bool, req.
### TAB-05 Exercises
Purpose: catalog; the only place deciding gym-bound vs free (D10); replaces name regex. Kind S.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Exercise_ID | id | yes | `EX_unilat_incline_press` | |
| Name_Canonical | text | yes | `Unilateral Incline Press` | log name |
| Name_DE | text | no | Einarmiges Schrägbankdrücken | |
| Aliases | json(text[]) | no | `["Incline DB Press"]` | matched exactly, case-insensitive; holds legacy names and user free text (D19) |
| Equipment_Type | enum(barbell\|dumbbell\|machine\|cable\|bodyweight\|kettlebell) | yes | `machine` | barbell/dumbbell loads are gym-independent |
| Gym_Bound | bool | yes | TRUE | default derived from Equipment_Type |
| Is_Anchor / Has_E1rm | bool | yes | FALSE / FALSE | Lat Pulldown: anchor, no e1RM |
| Rep_Min / Rep_Max | int | no | 8 / 15 | double-progression range |
| Plate_Step_Kg | num | no | 2.5 | |
| Unilateral | bool | no | TRUE | weight per side |
| Superset_Eligible / Stretch_Variant | bool | no | TRUE / TRUE | selection rule 6 |
| Mapping_Status | enum(mapped\|unmapped\|pending_confirm) | yes | `unmapped` | D19: unmapped is excluded from volume, hint in Woche |
| Mapping_Candidate | id | no | `EX_cable_fly` | embedding suggestion awaiting confirm |
| Typed_As | text | no | `Seilzug Flys schräg` | first free-text entry |
| Created_At / Created_By | ts / enum(seed\|user\|migration) | yes | | |
### TAB-06 ExerciseMuscle
Purpose: muscle mapping, one row per exercise and muscle (single volume source with the `muscle_map.md` counting rule). Kind S.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Exercise_ID | id | yes | `EX_bench_press` | |
| Muscle | text | yes | `Triceps` | FK TAB-07 |
| Role | enum(direct\|indirect) | yes | `indirect` | direct 1.0, indirect 0.5 (`indirect_weight`) |
| Confirmed_At | ts | no | | empty while Mapping_Status is not `mapped` |
Migration: `exercise_map.csv` keyword rows (keyword, direct, indirect, note) are expanded into Exercises + Aliases + rows here; keyword collisions ("Maschine" contains "chin") disappear because matching is by exact alias.
### TAB-07 MuscleGroups
Kind S, key `Muscle`. Columns: `Muscle` text, req, `Calves`; `Core` bool, req (counts for corridor checks, Abs: no corridor); `Week_Target_Min`/`Week_Target_Max` num, req, 12/16; `Week_Ok_Min`/`Week_Ok_Max` num, req, 10/20; `Session_Cap` num, req, 11; `User_Cap` num, `8` (calves cap, 05.11.2026).
### TAB-08 Cycle
Purpose: split and cycle state, kind S. Columns: `Key` text, req, `deload_active` (also `split_json`, `block_no`, `block_week`, `deload_start`, `last_evidence_review`); `Value` text, req, `FALSE`; `Updated_At` ts, req.
### TAB-09 WeekOverride
Purpose: `Week_Override` (D10), manual rebooking of a date into a block week (e.g. Pull 27-28.10.2026 into block week 4). Kind E. Columns: `Override_ID` id, req, `WO_001`; `Date` date, req, `2026-10-27`; `Session_ID` id; `Week_Start_Override` date, req, Friday of the window it counts into; `Reason` text, req; `Stated_On` date, req. `volumeWeek` applies the override before date math; the ID is copied to `Sets.Week_Override_ID`.
### TAB-10 PlanHorizon
Purpose: header per horizon version (~2 weeks); at most one `accepted`.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Horizon_ID | id | yes | `HZ_20261106_1` | |
| From_Date / To_Date | date | yes | `2026-11-06` / `2026-11-19` | |
| Status | enum(draft\|validated\|accepted\|superseded\|rejected) | yes | `accepted` | |
| Generated_By | enum(rules\|llm\|user) | yes | `llm` | |
| Model / Prompt_Version | text | no | `mistral-large-3` / `plan_horizon@3` | |
| Job_ID / Proposal_ID | id | no | | |
| Validation_Json | json | yes | `{"ok":true,"warnings":[]}` | `validatePlan` output |
| Group_Sums_Json | json | yes | `{"Chest":13.5}` | fractional per group and week |
| Assumptions | text | no | Gym assumed Full Gym | flagged in UI |
| Created_At / Accepted_At | ts | yes / no | | |
### TAB-11 PlanSessions
Purpose: planned slots and exercise lines per horizon; `Plan_Kind=daily` holds the adapted day plan (replaces `next_session_plan.md`).
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Plan_Item_ID | id | yes | `PI_...` | |
| Horizon_ID | id | yes | | |
| Plan_Kind | enum(horizon\|daily) | yes | `daily` | |
| Date | date | yes | `2026-11-09` | |
| Session_Type | enum(Pull\|Push\|LegsA\|Upper\|FullBody\|Short\|Other) | yes | `Upper` | |
| Gym_ID / Gym_Confirmed | id / bool | no / yes | `GYM_elz` / FALSE | |
| Pos | int | yes | 3 | order; 0 = slot header row |
| Exercise_ID | id | line | `EX_lat_pulldown` | empty on header |
| Superset_Group | text | no | `A` | the member with more sets starts the round |
| Sets / Rep_Min / Rep_Max | int | line | 3 / 8 / 10 | numbers only, top/back-off goes to `Structure` |
| Structure | enum(topset_backoff\|straight) | no | `topset_backoff` | |
| Target_RIR / Rest_s | text / int | no | `1-2` / 120 | |
| Est_Min | int | header | 58 | `estimateMinutes` |
| Status | enum(planned\|done\|skipped\|moved) | yes | `planned` | |
| Notes | text | no | | |
### TAB-12 Sessions
Purpose: one actual session; state row written at start and finish.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Session_ID | id | yes | `SES_20261108_a` | |
| Date / Week_Start | date | yes | `2026-11-08` / `2026-11-06` | |
| Session_Type | text | yes | `Legs A` | |
| Plan_Item_ID | id | no | | planned origin |
| Gym_ID | id | yes | | |
| Block_Week | int | no | 7 | |
| Week_Override_ID | id | no | | |
| Status | enum(open\|finished\|aborted) | yes | `finished` | |
| Started_At / Ended_At | ts | yes / no | | |
| Time_Budget_Min | int | yes | 75 | |
| Session_Min / Session_RPE | int / num | no | 62 / 8 | asked before the last exercise closes (user rule 06.11) |
| Readiness_ID | id | no | | |
| Summary_Json | json | no | `{"done":18,"skipped":2,"unplanned":1}` | |
| Op_ID | text | yes | | |
### TAB-13 Sets
Purpose: **one row per set** (D9, D18). Legacy per-exercise rows are migrated with `Granularity=legacy_exercise`. Kind E.
| Column | Type | Req | Example | Note |
|---|---|---|---|---|
| Set_ID | id | yes | `SET_...` | |
| Op_ID | text | yes | UUID | dedup key; migration uses `mig-<row hash>` |
| Granularity | enum(set\|legacy_exercise) | yes | `set` | legacy: `Sets_Count`, no invented per-set RIR (D9) |
| Session_ID | id | yes | | legacy: synthetic session per Datum+Session_Type |
| Date / Week_Start | date | yes | | `Week_Start` after override |
| Exercise_ID | id | yes | | unmapped exercises get an `unmapped` Exercises row (D19) |
| Exercise_Typed | text | yes | `Unilateral Incline Press` | name as logged or typed, kept after mapping |
| Set_No / Sets_Count | int | set / legacy | 2 / 3 | |
| Exercise_Order | int | no | 3 | position of the exercise in the session (D18 reorder via `exercise_reorder` op) |
| Role | enum(top\|backoff\|work\|warmup) | yes | `top` | warmup excluded from volume |
| Status | enum(done\|skipped\|unplanned) | yes | `done` | D18: skipped is logged, not missing; unplanned = added in session |
| Weight_Raw | text | done/unplanned | `62,5` / `Stufe 7` / `KG` | D15 verbatim, never rejected; legacy `62,5;52,5` stays raw |
| Weight_Kg | num | no | 62.5 | parsed or empty; empty is flagged and excluded from progression |
| Weight_Parse | enum(ok\|text\|multi\|empty\|negative) | yes | `text` | `multi` = legacy semicolon list; `negative` = legacy negative value = assisted dip (assistance in kg, D22); `Weight_Kg` stays negative, e1RM/progression treat it as assisted load |
| Reps | text | done | `5` | legacy keeps ranges like `10-12` |
| RIR | num | no | 1.5 | empty in legacy |
| RPE | text | no | `7-8` | legacy range text |
| Intensity_Raw | text | no | `RIR 1-2` / `75%` | legacy only, verbatim: semantics changed over time (percent vs "RIR n" lists); never parsed into RIR |
| RPE_Raw | text | no | `7?8` | legacy only, verbatim: mangled characters (encoding) kept as-is, `RPE` holds the cleaned range if unambiguous |
| Session_Min_Raw | text | no | `k.A.` | legacy only, verbatim: non-numeric values stay here, `Sessions.Session_Min` stays empty |
| Superset_Group / Round | text / int | no | `A` / 2 | |
| New_Device | bool | yes | FALSE | KH/LH never TRUE; rule applied silently (D16) |
| Deviation | bool | no | FALSE | RIR off target, progression discounts |
| Substitution_Of | id | no | `EX_lat_pulldown` | |
| Hard_Set | bool | yes | TRUE | derived: not warmup, not skipped, RIR <= 4 (fixes K1) |
| Week_Override_ID / Supersedes_ID | id | no | | |
| Phase_Legacy / Block_Week | text / num | no | `Hypertrophy Focus` / 1.0 | migration only |
| Notes | text | no | | |
| Written_At | ts | yes | | |
### TAB-14 Readiness
Kind E. Columns: `Readiness_ID` id, req; `Date` date, req; `Session_ID` id; `Sleep` enum(A|B|C), req, `B`; `Energy` enum(1|2|3), req, `2`; `Flag` bool, req (`!` suffix: pain or illness, triggers TAB-15); `Code` text, req, `B2!` as typed; `Adjustment_Json` json, req, `{"topset_up":true,"sets_delta":0}` (`applyReadiness` output); `Op_ID` text, req.
### TAB-15 SafetyEvents
Purpose: audit of the safety gate (D7); decision is code with fixed texts, the LLM is only reachable on the no-warning branch. Kind E. Columns: `Event_ID` id, req; `Date` date, req; `Session_ID`/`Readiness_ID` id; `Trigger` enum(readiness_flag|free_text|user_menu), req; `Input_Text` text, `Schulter zieht beim Drücken` (may go to LiteLLM, D5); `Classification` enum(red_flag|msk_warning|msk_no_warning), req (keyword pre-filter may only escalate); `Answers_Json` json, fixed question set; `Outcome` enum(blocked|care_advised|pain_free_variants), req; `Restrictions_Json` json, `{"no_progression":true}` applied to the plan; `Llm_Usage_ID` id (only for the pain-free-variant branch); `Resolved_At` ts.
### TAB-16 BodyMetrics
Purpose: weekly package, one row per week. Kind E. Columns: `Metric_ID` id, req; `Date`/`Week_Start` date, req, `2026-11-06`; `Weights_Json` json, req, `[{"d":"2026-11-01","kg":68.4}]` (legacy single `Gewicht_kg` rows become one-element lists); `Weight_Mean_Kg` num, req, derived; `Waist_cm`/`Arm_cm`/`Thigh_cm` num, `78.5`; `Kcal_Avg`/`Protein_g_Avg` int, `3050`/`135`; `Photo` bool (monthly mark only; photos are not stored or sent, D6); `Note` text; `Op_ID` text, req.
### TAB-17 Jobs
Purpose: background jobs, started right after enqueue, 1-min trigger as safety net, client polls. Kind S. Columns: `Job_ID` id, req; `Type` enum(daily_plan|horizon|weekly_review|research|deload_narrative|plan_check|exercise_mapping|log_parse|backup|export), req; `Status` enum(queued|running|done|failed|cancelled), req; `Params_Json` json; `Result_Ref` text (Proposal_ID or Drive file ID); `Attempts`/`Max_Attempts` int, req, 1/3; `Created_At` ts, req; `Started_At`/`Finished_At` ts; `Lease_Until` ts (prevents double pickup); `Error` text; `Op_ID` text, req (enqueue is idempotent).
### TAB-18 ChangeLog
Kind E. Columns: `Change_ID` id, req; `Ts` ts, req; `Entity` enum(config|preference|principle|horizon|exercise|gym|cycle|model_routing|prompt), req; `Entity_ID` text, req, `PRI_rest`; `Action` enum(create|update|deactivate|accept|reject), req; `Before_Json`/`After_Json` json; `Source` enum(user|proposal|migration|system), req; `Proposal_ID` id; `Reason` text (source, date, rationale; required for principle changes per CLAUDE.md).
### TAB-19 Proposals
Purpose: schema-validated LLM output; only a user tap applies it. Kind S. Columns: `Proposal_ID` id, req; `Kind` enum(horizon|daily_plan|exercise_swap|exercise_mapping|preference|principle|deload|config), req; `Status` enum(draft|validated|rejected_by_validator|pending|accepted|declined|expired), req; `Payload_Json`/`Validation_Json` json, req (one auto-retry, then shown with warning); `Summary_DE` text, req (Coach inbox text); `Job_ID`/`Llm_Usage_ID` id; `Created_At` ts, req; `Decided_At` ts; `Applied_Change_ID` id (link to TAB-18).
### TAB-20 Principles
Purpose: approved principles text, versioned (Drive copy in section 5). Kind S. Columns: `Principle_ID` id, req, `PRI_volume` (one per CLAUDE.md principle 1-7 plus nutrition); `Version` int, req, 4; `Title`/`Text_DE` text, req, verbatim wording; `Evidence_Refs` json, `["doi:10.1234/x"]`; `Valid_From` date, req; `Status` enum(current|superseded), req; `Drive_File_ID` text.
### TAB-21 EvidenceLog
Kind E. Columns: `Evidence_ID` id, req; `Review_Month` text, req, `2026-11`; `Principle_ID` id, req; `Source_Type` enum(pubmed|europepmc|crossref|web), req (web never counts alone, D21); `Source_Ref`/`Title` text, `Year` int, req; `Grade` text (scheme in 06); `Outcome` enum(no_change|proposal), req ("no change" is valid); `Note_File_ID` text (Drive note); `Proposal_ID` id.
### TAB-22 ModelRouting
Purpose: routing in a sheet, not in code (D13, D14). Kind S. Columns: `Task_Key` text, req, `gym_floor_chat` (also `log_parse`, `daily_plan`, `horizon`, `weekly_review`, `plan_check`, `research`, `embedding`, `safety_branch`); `Mode` enum(sync|job), req; `Primary`/`Fallback` text, req, `mistral-medium-2505`/`gpt-5.4-mini` (LiteLLM aliases); `Timeout_s`/`Max_Retries` int, req, 25/1; `Max_Tokens`/`Temperature`; `Prompt_ID` text, req (FK TAB-23); `Enabled` bool, req; `Eval_Status` enum(provisional|evaluated), req.
### TAB-23 Prompts
Kind S. Columns: `Prompt_ID` text, req, `plan_horizon`; `Version` int, req, 3 (latest `Active` wins); `System_Text`/`User_Template` text, req (placeholders filled by code, numbers pre-computed); `Output_Schema_Json` json, req (validated before saving); `Active` bool, req; `Created_At` ts, req.
### TAB-24 LlmUsage
Kind E. Columns: `Usage_ID` id, req; `Ts` ts, req; `Task_Key` text, req, `daily_plan`; `Model` text, req, `mistral-large-3`; `Fallback_Used` bool, req; `Prompt_ID`/`Prompt_Version` text/int; `Tokens_In`/`Tokens_Out` int, req, 3200/410; `Cost_EUR` num, req, `0.0042` (LiteLLM cost header); `Latency_ms` int, req; `Status` enum(ok|schema_fail|timeout|error), req; `Job_ID`/`Op_ID`. Monthly sum against `llm_budget_eur`, soft warning at 80 % (D12).
### TAB-25 OpsDedup
Kind E, key `Op_ID`. Columns: `Op_ID` text, req, UUID; `Op_Type` text, req, `set_add`; `Result_Json` json, `{"Set_ID":"SET_..."}` (returned again on replay); `Processed_At` ts, req (rows older than 90 days may be compacted into `exports/`).
### TAB-26 AppLog
Kind E. Columns: `Log_ID` id, req; `Ts` ts, req; `Level` enum(info|warn|error), req; `Origin` enum(server|client), req; `Fn` text, req, `api_batchWrite`; `Message` text, req; `Context_Json` json (throttled, no secrets); `App_Version` text; `Schema_V` int.
### TAB-27 DataQuality
Purpose: visible flags instead of silent drops (unmapped is never a silent 0). Kind E. Columns: `DQ_ID` id, req; `Ts` ts, req; `Tab`/`Row_Key`/`Field` text, req, `Sets`/`SET_...`/`Weight_Raw`; `Type` enum(weight_unparsed|weight_multi|weight_negative|exercise_unmapped|legacy_no_rir|legacy_intensity_semantics|legacy_rpe_mangled|legacy_session_min_na|gym_missing|week_override|stale_bodycheck|duplicate_skipped|other), req; `Raw_Value` text, req, `Stufe 7`; `Handling` text, req, `excluded from progression` (rules: `weight_negative` = kept as assisted load per D22; `gym_missing` = ignored for gym-specific last-load/progression, counted in volume per D23); `Status` enum(open|resolved|ignored), req.
### TAB-28 RuleParams
Purpose: numeric rule parameters live in data, not in code (consistency C3/C19). Kind S. Columns: `Param_ID` text, req, `corridor_min`; `Value` num, req, `12`; `Unit` text, req, `sets_per_week`; `Principle_ID` id, req, FK TAB-20, `PRI_volume`; `Valid_From` date, req; `Status` enum(active|superseded), req (a changed value is a new row, the old one becomes `superseded`; ChangeLog row per change).
Initial rows: `corridor_min` 12, `corridor_max` 16, `session_cap` 11, `time_cap_weekday` 60, `time_cap_weekend` 75, `backoff_pct_min` 0.85, `backoff_pct_max` 0.90, `calves_cap` 8 (plus acceptable corridor 10/20 and RIR targets as further rows).
Use: bootstrap delivers the active rows as `params` to the rules module (see 05 FN-01). Approving a numeric principle proposal (`Proposals.Kind=principle`) writes a new row here and updates TAB-20 text without a code release; only a change of rule *logic* needs a release.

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
  PlanHorizon ||--o{ PlanSessions : has
  PlanSessions ||--o| Sessions : realised_by
  WeekOverride ||--o{ Sets : rebooks
  Jobs ||--o| Proposals : produces
  Proposals ||--o| ChangeLog : applied_as
  Proposals ||--o| PlanHorizon : may_create
  Principles ||--o{ EvidenceLog : reviewed_by
  Principles ||--o{ RuleParams : parameterised_by
  ModelRouting }o--|| Prompts : uses
  LlmUsage }o--o| Jobs : billed_to
  Sets ||--o{ DataQuality : flagged_by
  OpsDedup ||--o{ Sets : guards
```

## 5. Drive folder layout
Root `Trainingscoach/` (owner only, not shared):
- `db/` the Sheet "Trainingscoach DB" (Apps Script source lives in the repo via clasp).
- `backups/` weekly full copies `Trainingscoach DB_yyyy-mm-dd` (keep last 8) plus the permanent pre-migration copy (FL-09).
- `exports/` monthly CSV per event tab (`Sets_2026-11.csv`, `BodyMetrics_2026-11.csv`, ...) in a stable column order, as archive.
- `research/` `yyyy-mm_<principle>.md` research notes (sources, grading, synthesis), referenced by `EvidenceLog.Note_File_ID`.
- `principles/` `principles_v<n>.md` per approved version plus `principles_current.md`, mirrors TAB-20.
- `legacy/` read-only originals as imported: `training_log.csv`, `body_metrics.csv`, `exercise_map.csv`, `preferences.md`, `plan_horizon.md`, `current_cycle.md`, `profile.md`, `muscle_map.md`.
Secrets (LiteLLM key, optional search key) live only in Script Properties, never in a tab or file.

## 6. Schema versioning and migrations
- `SCHEMA_V` (int) lives in TAB-01 and is compiled into the code as `EXPECTED_SCHEMA_V`. Every API envelope carries `schemaV`; a mismatch returns `retryable:false` plus a reload banner (never auto-reload with a non-empty queue).
- **Additive only**: a migration may add tabs, append columns, add enum values and Config keys. It never renames, reorders, retypes or deletes columns; obsolete columns stay and are marked "(deprecated)" in the header note.
- **Header-by-name**: every read builds `{name: index}` from row 1. Missing optional column = default value; missing required column = fail fast with AppLog error and DataQuality row. Writes address columns by name, so hand-added columns do not break anything.
- Migrations are numbered functions `migrate_<n>()` run by an owner-only `api_migrate`: idempotent, back up the Sheet first, one ChangeLog row per step, `SCHEMA_V` set last. A dry-run mode returns the planned diff without writing.
- Event tabs are not rewritten by migrations except the one-time legacy import (MIG in 08): `Granularity=legacy_exercise`, `Op_ID=mig-<hash>`; re-running skips existing hashes.
- Rollback = restore the pre-migration copy; golden-file tests compare `volumeWeek` before and after.

## 7. Open points
- Whether `Sessions.Session_Min` suffices to calibrate `estimateMinutes` or per-exercise timestamps are needed (left out for now).
- Retention of `AppLog` and `OpsDedup` (proposal: compact monthly into `exports/`); Sheets cell limits: verify on the current Google limits page.
- `PlanSessions` keeps header and lines in one tab (`Pos=0` header); splitting into two tabs is possible if reads get slow.
