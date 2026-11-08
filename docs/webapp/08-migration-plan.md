# 08 Migration plan: repo (Claude Code + CSV) to Google Sheets web app

Status: design, 08.11.2026. No implementation code (D4). Binding: `decided_rules.md` D1-D24.
Read with `00-outline.md` (K1), `perspectives/coach.md`, `perspectives/ui-robustness.md`.
Table names are generic; `02-data-model.md` (TAB-xx) is authoritative for exact column names. Where
this file and `02` disagree on a name, `02` wins and this file is corrected.
Numbers taken from the data (row counts etc.) are snapshots; the reconcile report (MIG-13) prints
the real ones, nothing in this file is a gate.

## 1. Findings from the current data (drive the design of the import)
| # | Finding | Consequence |
|---|---|---|
| F1 | Two log formats in one CSV. Old rows (Jul-Sep 2026, `Hypertrophy Focus` etc.): one row per exercise, `Sets` = plan range (`3-4`, `2-3`), `Reps` = plan range (`10-12`), `Weight` = single number (`45.0`), `Intensity` = percent (`65.0`), `RPE` = range (`7-8`), `Gym/New_Device/Session_Min/Readiness` empty. New rows (since ~10.10.2026): `Sets` = integer, `Reps`, `Weight`, `Intensity`, `RPE` = `;`-separated per-set lists. | Old rows become `Granularity=legacy_exercise` (D9), new rows are exploded to `Granularity=set`. No per-set RIR is invented for old rows. |
| F2 | Column `Intensity` changed meaning: numeric percent in old rows, `RIR 0;RIR 1;RIR 0` in new rows. | Parse by shape: number -> `Legacy_Intensity_Pct`; `RIR n` list -> per-set `RIR`. |
| F3 | Decimal comma inside quoted lists: `"12;12,5;12,5"`, `"62,5;52,5"`; old rows use dot (`27.5`). | One parser `parseWeight` (D15): accepts comma and dot, keeps `Weight_Raw`, parsed `Weight_Num`, `Weight_Parse` in {ok, text, empty}. |
| F4 | Negative weights (`-50.0`, `-40`) on dips rows = assisted dips, assistance in kg (D22). | Import as negative `Weight_Kg` (`Weight_Parse=negative`) with note "assisted"; e1RM/progression treat them as assisted load, never as a normal weight. |
| F5 | `Week` is not unique (each block restarts at 1.0), `Training_Phase` mixes legacy phase names and `Block 1`. | `Block_Week` and `Training_Phase` stored as informational columns only; every aggregation uses `Date` -> `Week_Start` (Fri) plus `Week_Override`. |
| F6 | `Gym`, `New_Device`, `Session_Min`, `Readiness` are empty for all rows before 01.11.2026 and partly empty after; `Session_Min` also contains `k.A.`; `RPE` contains a mangled character (encoding damage of an en dash). | Empty -> null, never default values. `k.A.` -> null + flag. Mangled RPE kept in `RPE_Raw`, parsed value null, flagged. |
| F7 | Rows without Gym (Oct 2026). | No backfill (D23): import with Gym empty, `DataQuality` type `gym_missing`; ignored for gym-specific last-load and progression, still counted in volume. |
| F8 | Manual rebooking (Pull 27.-28.10.2026 counts to block week 4; Fr 30.10. not trained) lives only in `data/preferences.md` prose. | Becomes explicit `Week_Override` values on the affected sessions (D10), created in MIG-09. |
| F9 | K1: `volume()` counts the `Sets` column; hard-set filter (<= 4 RIR) from `muscle_map.md` is not applied. For old rows RIR is unknown. | Corrected reference (MIG-20/21): per-set RIR>4 and warm-ups excluded where RIR exists; legacy rows count as hard sets (documented assumption, lower bound of a `Sets` range as today). |
| F10 | `exercise_map.csv` is first-keyword-wins on substrings; the order carries meaning. | `Exercises` tab stores an explicit `Match_Order`; unmapped = hard error (never silent 0), D19 flow for new free-text names. |

## 2. Phases overview
| Phase | Goal | Exit gate | Rough effort |
|---|---|---|---|
| P0 | Spikes: persistence, LiteLLM reachability, quotas | Three go/no-go results written to `docs/webapp/spikes.md` | 1-1.5 days incl. waiting for the overnight test |
| P1 | Sheet + import of all history, reconcile | Reconcile report green, user signs off exceptions | 3-4 days |
| P2 | Rules module port with golden tests | Golden suite green in Node, K1 regression test in place | 4-5 days |
| P3 | Web app incl. session runner (SCR-04), bootstrap, queue | Used in the gym for 1 session without data loss | 8-12 days |
| P4 | Coach, jobs, agents, research | Weekly review + horizon proposal + accept, one full cycle | 6-9 days |
| P5 | Parallel run, 3 training days (D24) | Comparison criteria met (MIG-50..53) | 3 training days elapsed, ~1 day effort |
| P6 | Cut-over | Checklist done, user declares web app system of record | 0.5 day |
| P7 | Retirement, archive | Retirement checklist done, scheduled task gone | 1 day |

Effort is in focused working days of one developer with Claude assistance, +/-50 %. Total about
25-35 days effort. P3 and P4 are the large uncertain blocks.

## 3. Phases in detail
### P0 Spikes (go/no-go before any build)
### MIG-01 localStorage persistence spike (D20)
Purpose: confirm the write queue survives app close and next-day reopen on the target device.
- Deploy a 20-line test web app (same deployment type as the real one: HtmlService, execute as owner, access only myself).
- On a Pixel with Chrome: write 50 dummy queue entries with op IDs, close the tab, swipe the app away, also test "installed as home-screen shortcut" and plain Chrome tab; reopen after about 1 h, after the phone has been idle overnight, and after a Chrome restart.
- Also check: iframe storage partitioning (opening via the `script.google.com/macros/s/.../exec` URL vs the `googleusercontent` iframe origin), behaviour when the Google account chooser re-prompts, and clearing by "free up space".
- Acceptance: all 50 entries intact after the overnight test in both modes. If lost in either: fall back to server-first writes with an IndexedDB mirror, or a PWA wrapper; this changes `01` ADR on the queue and blocks P3. Result recorded as GO / GO-with-restriction / NO-GO.
### MIG-02 LiteLLM reachability and latency from Apps Script (D1, D13)
- From a scratch Apps Script project (private account), `UrlFetchApp.fetch` to the proxy `/v1/chat/completions` and `/v1/models`, with the virtual key (D12) in Script Properties.
- Measure per model (`mistral-medium-2505`, `gpt-5.4-mini`, `mistral-small-2503`, `mistral-large-3`, `claude-sonnet-5.5`, `claude-opus-5.5`): 10 calls each with a small and a ~3k-token prompt; record p50/p95 total latency, first-token not available (no streaming in UrlFetchApp), error codes, timeout behaviour, max response size.
- Check: Google Apps Script does not publish an egress IP range; if the proxy has an IP allow-list this fails. Test with the real firewall/TLS settings; test the JSON schema output / tool-calling mode per model.
- Acceptance: p95 for the gym-floor model within the budget set in `01` (proposal: <= 8 s for the sync assistant, else it is demoted to a job); fallback model reachable; virtual key budget cap proven by a deliberate over-budget call that returns an error the gateway can handle. NO-GO for a model = routing row changed, not a design change.
### MIG-03 Quota check (D11, consumer account)
- Verify on the current Google quota page (do not rely on memory): script runtime per execution, daily trigger runtime, `UrlFetchApp` calls per day, triggers per script, LockService, CacheService limits, URL fetch response size, Sheets cell/row limits for the expected data volume (see section 7 for the growth estimate).
- Measure instead of estimate: one `bootstrap` equivalent reading all tabs with `getValues()` on a Sheet filled with 5x the expected history; one `api_batchWrite` of 30 rows under `ScriptLock`.
- Acceptance: bootstrap < 3 s at 5x data; daily quota consumption of the planned jobs (1-min trigger safety net is the main consumer) below 50 % of every limit. If the 1-min trigger is too costly: trigger only while `Jobs` has open rows (install/delete trigger dynamically).
### MIG-04 Go/no-go record
`docs/webapp/spikes.md`: result, date, device, decision. Advisor call and user approval before P1 only if any spike is NO-GO.
### P1 Sheet and import
### MIG-05 Create the sheet from the spec
Create "Trainingscoach DB" with tabs and header rows exactly per `02` (script from a JSON schema file kept in the repo under `webapp/schema/`, so tabs can be recreated). Data validation on enums (`Granularity`, `Role`, `Equipment_Type`). Protected header rows.
Acceptance: schema script is idempotent (second run changes nothing); header diff against `02` empty.
### MIG-06 Reference data: Exercises, MuscleGroups, Gyms
- `exercise_map.csv` -> `Exercises` (one row per keyword rule, `Match_Order` = file order). Add `Equipment_Type` (free / machine / cable / bodyweight) per canonical exercise, derived once from the name regexes `FREE_WEIGHT_RE`/`GYM_BOUND_RE` and then confirmed by the user in a batch table (10-15 per round). The regexes are NOT ported.
- Distinct `Exercise` values in the log -> alias table `ExerciseAliases` (log name -> canonical exercise), including Copilot spelling variants covered by the existing mapping tests.
- `Gyms`: distinct `Gym` values plus the gym table of `plan_horizon.md`; `Fremdes Gym (unbenannt)` kept as a low-trust alias; equipment class (Full Gym / Basic Gym / Free Weight) per gym.
Acceptance: every distinct log exercise resolves to exactly one canonical exercise or is on an explicit "unmapped" list that is empty at the end of P1; collision check (keyword substring hits more than one canonical exercise, as "Maschine"/"chin") prints zero unreviewed collisions.
### MIG-07 Preferences, profile, config, principles
Section 4 of this file. Batch review rounds with the user (10-15 rules per round, exceptions only); the final wording is appended to `decided_rules.md`.
Acceptance: each rule row in `Preferences` has `Source_Text` (verbatim original line from `preferences.md`) and a `Type`; a coverage check shows every bullet of `preferences.md` maps to at least one row (script counts bullets vs rows, difference listed).
### MIG-08 Import script (offline, repo side, idempotent)
- A script in `migration/` (not in `tools/`, which is retired) reads `training_log.csv`, `body_metrics.csv`, `exercise_map.csv`, writes tab-ready CSVs to `migration/out/` and a `reconcile.json`. It never writes to the Sheet directly: the files are uploaded to a Drive folder and a one-off `admin_importCsv(folderId)` Apps Script function appends them under `ScriptLock` (no OAuth setup on the PC).
- Parsing rules in section 4.2. Idempotency: `Op_ID` for imported rows = `mig-` + hash of (Date, Session_Type, Exercise, set_no, raw weight list, raw reps list) plus occurrence index for exact repeats; re-running the import skips existing Op_IDs (same dedup tab as the live path).
- Rows that cannot be parsed (list lengths differ from `Sets`, unknown shapes) are NOT dropped: they are imported as `legacy_exercise` with `Import_Flag` = reason, and listed in the review sheet.
Acceptance: dry run twice, the second run produces zero new rows; reconcile.json lists every flag class with counts.
### MIG-09 Session-level data: Sessions, week overrides
- `Sessions` rows from distinct (Date, Session_Type); `Session_Min`, `Readiness_Code`, `Gym_ID`, session RPE where present. A second session on the same day (extra short units exist in October) stays a separate session.
- `Week_Override` for the rebooked sessions of F8 (27.-28.10.2026 Pull -> block week 4); the list is built from `preferences.md` and confirmed by the user.
- Gym stays empty for rows without Gym (F7, D23); no backfill table.
Acceptance: every training date in the log has exactly one `Sessions` row per session type; Fr-Thu week assignment of every session printed and checked against `volume` output of the old tool for the last 8 weeks.
### MIG-10 Body metrics
`body_metrics.csv` -> `BodyMetrics` (one row per date, `Week_Start` derived, `Package_Complete` flag for the weekly package). Decimal comma/dot both accepted; empty fields stay null. Notes (scale time, body fat) kept as text.
Acceptance: row count equal; 7-day mean weight per week identical to a hand check of two weeks.
### MIG-11 Drive layout and archive
Create the Drive folders from `02` (backups, exports, research, principles). Upload: `training_log.csv`, `training_log.xlsx`, `data/archive/Trainingsplan_2.xlsx`, `data/inbox/processed/*` (raw mobile logs, evidence for the import), a frozen copy of `CLAUDE.md`, `profile.md`, `muscle_map.md`, `current_cycle.md`, `plan_horizon.md`, `docs/gym-floor-chat-addendum.md`. Tag the repo (`pre-webapp-cutover` later at P6).
Acceptance: Drive listing matches a manifest with SHA-256 per file.
### MIG-12 Principles text
Approved principles text (CLAUDE.md "Die Prinzipien" and numbers) -> `Principles` tab versioned rows (v1 = imported verbatim, marked "imported, not re-reviewed") plus the numeric constants into `Config` (corridor 12-16 / 10-20, session cap 11, calves cap 8, time caps, back-off 85-90 %). The rules module reads `Config`; constants never live in code.
Acceptance: a test compares the constants in `Config` seed with the values asserted in the Python tests (corridor, cap, calves) - they match.
### MIG-13 Reconcile report (P1 exit gate)
Compare, for the last 8 training weeks and for the full history: fractional volume per group per week from (a) corrected `training_tools.py` on the CSV, (b) a plain sheet formula/Node script on the imported tabs. Also: row counts per Granularity, sum of weights x reps per exercise, set counts per session.
Acceptance: differences are zero, or each difference is explained by a documented rule (e.g. lower-bound of `Sets` ranges, hard-set filter). User signs off the flagged-row list (F4, F6, F7).
### P2 Rules module with golden tests
### MIG-20 K1 regression test first (project rule: bug -> failing test first)
- In the repo (main branch only, tests live in `tests/`): add a test with a small fixture where one exercise has per-set `Intensity` = `RIR 2;RIR 1;RIR 6` (and `Sets=3`) and assert hard sets = 2. Show it failing against the current `volume()` (it counts 3). Then fix `volume()` (parse per-set RIR from `Intensity`, skip RIR > 4; rows without RIR count as hard). Show it passing, then run the whole suite.
- Add the bug class to "Known pitfalls" in the project CLAUDE.md ("volume counted a column the rule definition said to filter; rule text and counting code drifted") - main branch only.
Acceptance: test red before, green after; `python -I -m unittest discover -s tests` green; code review in a fresh context before the commit (user rule).
### MIG-21 Golden fixtures
- Freeze the corrected Python as the reference oracle. Generate golden JSON files (inputs + expected outputs) into `webapp/test/golden/` from: (1) the full real log (volume per week for every training week, cap violations, unmapped list); (2) synthetic cases for each function; (3) the cases already covered by `tests/` (section 6).
- Functions in scope (names fixed in the outline): `volumeWeek`, `lastLoad`, `nextLoad`, `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm`, `validatePlan`, `safetyGate`. Python today has only part of them (`volume`, `last`, `bodycheck`, `validate`, `append`, `normalize`, `is_free_weight`); `nextLoad`, `topSetBackoff`, `applyReadiness`, `estimateMinutes`, `deloadSets`, `e1rm`, `safetyGate` are specified in CLAUDE.md/skills only. Their golden cases are written from the principle text and reviewed by the user (coach table in `coach.md`), not generated from code.
Acceptance: each function has at least the cases from section 6 plus boundary cases (RIR exactly 4, week boundary Thu/Fri, 6 reps at RIR 1, C3 readiness, `!` suffix).
### MIG-22 Port to the shared JS module (D8)
- One source file set under `webapp/rules/`, built into a server `.gs` and a client include; tested in Node with the golden files. No logic in two places. `training_tools.py` is NOT translated line by line: functions that parse the CSV (`parse_markdown_table`, `normalize`, `append`, `validate` column checks, `bodycheck` file access) are replaced by import/sheet code; only rule logic is ported.
- Data adapters: `Sets` rows (per set) and `legacy_exercise` rows both feed `volumeWeek` (legacy: `Sets_Count` lower bound, hard by assumption).
Acceptance: Node suite green (all goldens); a CI-like script runs the golden suite against both the `.gs` build and the client build (double build identical outputs); a deliberate edit in the shared source flips tests in both builds.
### MIG-23 Rules-vs-sheet cross check
Run the ported `volumeWeek` against the real imported Sheet through the server (Apps Script) and compare with the Python oracle for all weeks.
Acceptance: identical numbers for all weeks in the history; time for one call recorded (feeds NFR in `01`).
### P3 Web app session runner
### MIG-30 App skeleton, envelope, bootstrap, queue
`doGet`, `bootstrap`, `api_batchWrite`, `OpsDedup` dedup, localStorage queue (spike result applied). Clasp deploy pipeline with build id.
Acceptance: write 20 sets with the phone in airplane mode, reconnect, rows appear once; replay of the same op IDs adds nothing; build-id mismatch shows the reload banner.
### MIG-31 Session runner (SCR-04, D15-D19)
Set card, superset card, rest timer, free-text weight with D15 parsing, skip/add sets and exercises (skipped vs unplanned flags), free-text new exercise flagged "unmapped", finish sheet. No connectivity/timing header (D17).
Acceptance: one real session in the gym; afterwards the console is clean, no row lost, per-set rows in the Sheet equal the user's own count, the finish sheet values (Session_Min, RPE, readiness) land in `Sessions`.
### MIG-32 Today / Woche / Körper / settings screens
Woche shows volume vs corridor with the D19 "unmapped excluded" hint; Körper takes the weekly package form (FL-05).
Acceptance: Woche numbers equal MIG-23 oracle numbers for the current week after logging.
### MIG-33 Safety gate in code (D7)
Red-flag and `!` paths as fixed texts; LLM only on the no-warning branch.
Acceptance: golden tests for each branch; manual run of `!` flow on the phone.
### P4 Coach, jobs, agents
### MIG-40 LlmGateway, Jobs, routing sheet
Gateway with schema validation, retries, fallback model, cost tab with 80 % soft warning (D12). Routing in a sheet tab (D13, D14).
Acceptance: forced failure of the primary model returns the fallback result; cost row written per call; an invalid JSON answer is rejected once, then flagged.
### MIG-41 Plan and review agents with `validatePlan`
Daily plan job after session end (FL-08, replaces the "Schlussschritt" of `log-workout`), weekly review, horizon proposal, deload proposal. All outputs are proposals; user tap applies.
Acceptance: for the last 4 real weeks, replay the planning inputs and run `validatePlan` on the generated drafts: no draft with a corridor, cap or preference violation reaches the proposal inbox without a warning.
### MIG-42 Research job (D21) and log parsing
Monthly review via PubMed/Europe PMC/Crossref; proposal format of `06`. AG-08 log intake parser (`mistral-medium-2505`), scoped to the one-time legacy backfill and the paste fallback only (the app logs directly after cut-over), only for pasted old-style tables, with the same parser as the import (section 4.2) as the deterministic fallback.
Acceptance: one research run produces a principle proposal with DOIs checked by Crossref lookup; accepting it writes a `Principles` version and a `ChangeLog` row.
### P5 Parallel run (3 training days, D24)
Operating mode (D24): the web app is the **only logging path in the gym**; the repo stays alive read-only for comparison. A one-way export (`export_legacy_csv`) turns new `Sets` rows back into the legacy CSV shape (per-exercise rows, `;` lists, decimal comma quoted) so `training_tools.py volume/last` and the skills can run on the same data. Double entry in the gym is rejected as unrealistic.
Fallback inside P5: if the app fails on the floor, the user logs in the old way (notes, Copilot, Gym-Floor Chat) and the rows are back-filled through the idempotent import (same Op_ID rule); incident noted in `WORKSTREAMS.md`/`decided_rules.md`.
The old watcher task and `sync-inbox` stay active during P5 (they are the safety net); nothing is deleted.
### MIG-50 Daily comparison: last loads
After each session compare `lastLoad` (app) against `training_tools.py last "<exercise>" --gym ...` on the exported CSV for every exercise of the next session, including free weights across gyms.
Acceptance: identical weights/reps/RIR for 100 % of lookups, or a documented, intended difference.
### MIG-51 Weekly comparison: volume
Each Thursday evening: app `volumeWeek` vs corrected Python `volume` for the finished week, including the manual overrides.
Acceptance: zero differences for all core groups and session caps for the weeks touched by the 3 training days (volume compared per session instead of only on Thursday).
### MIG-52 Plan comparison
For the next session: app plan (job) vs `daily-plan` skill output (same inputs). Compare structure, not wording: exercise list, set counts, superset pairs, estimated minutes, preference compliance (calves cap, superset rules, KH side raises).
Acceptance: user judges the app plan at least as usable on at least 2 of the 3 sessions; every preference violation is fixed or documented before cut-over; `validatePlan` flags zero hard violations on accepted plans.
### MIG-53 Data-loss and ops audit
Count sets entered (user's own count for 2 random sessions) vs rows; `OpsDedup` duplicates; queue dead letters; error log; LiteLLM cost vs budget; quota consumption.
Acceptance: zero lost sets, zero duplicates, no unexplained error-log entries, monthly cost trajectory below 30 EUR.
### P6 Cut-over
### MIG-60 Cut-over checklist
1. Final import of anything logged the old way since the last export; reconcile green (MIG-13 again).
2. Backup of the Sheet to Drive (FL-09) and a full CSV export; verify a restore into a scratch Sheet works (rollback source, section 8).
3. Freeze: repo tag `pre-webapp-cutover`; last legacy plan written to `data/next_session_plan.md`.
4. Switch statement in the repo README/CLAUDE.md on the main branch: "system of record = Sheet; repo = archive".
5. User confirms in chat; decision appended to `decided_rules.md`.
Acceptance: the first session after cut-over runs entirely in the app with no repo access.
### P7 Retirement
### MIG-70 Retirement (section 5) after at least 2 clean weeks post cut-over
Acceptance: section 5 checklist ticked item by item with command output pasted into a handoff note.

## 4. Mapping tables
### 4.1 Tabular files -> tabs
| Source | Column | Target tab | Target column | Rule |
|---|---|---|---|---|
| training_log.csv | Datum (TT.MM.JJJJ) | Sessions, Sets | `Date` (ISO), `Week_Start` | parse strictly; Week_Start = Friday of the Fri-Thu window; `Week_Override` wins if set |
| | Day | Sessions | (dropped, derived from Date) | German/English mixed; keep in `Legacy_Day` only if it disagrees with Date |
| | Week | Sessions | `Block_Week` (informational), `Legacy_Week_Raw` | never an aggregation key (F5) |
| | Training_Phase | Sessions | `Training_Phase` | informational; legacy phase names kept as text |
| | Session_Type | Sessions | `Session_Type` | normalise `Pull (Back, Biceps, Rear Delts)` -> `Pull` via alias list, raw kept |
| | Exercise | Sets | `Exercise_Raw`, `Exercise_ID` | alias table (MIG-06); `A1/A2/B` superset prefixes parsed into `Superset_Group`/`Position`, not part of the name |
| | Sets | Sets | `Sets_Count` (legacy rows), exploded rows (new rows) | range `2-3` -> lower bound 2 with `Sets_Raw`; new rows: integer must equal list length, else import flag |
| | Reps | Sets | `Reps` (per set) or `Reps_Raw` (legacy range) | `;` list split per set; range stays text for legacy |
| | Weight | Sets | `Weight_Raw`, `Weight_Num`, `Weight_Parse` | section 4.2 |
| | Intensity | Sets | `RIR` (per set) or `Legacy_Intensity_Pct` | by shape (F2) |
| | Rest_Period | Sets | `Rest_Raw` | text (`2-3 Min`, `90 s`) |
| | Notes | Sets | `Notes` | one text per exercise copied to each exploded set row marked `Notes_Scope=exercise`; also source of `Substitution_Of`, `Top/Backoff` role hints (not auto-parsed beyond `Top-Set`/`Back-off` keywords, rest left as text) |
| | RPE | Sets | `RPE` (per set) or `RPE_Raw` | damaged characters -> null + flag (F6) |
| | Gym | Sessions | `Gym_ID` | via Gyms alias; empty -> null, no backfill (D23) |
| | New_Device | Sets | `New_Device` (bool) | empty -> null (not "no"); KH/LH rows are forced `false` by rule, not by import |
| | Session_Min | Sessions | `Session_Min` | `k.A.` -> null; feeds `estimateMinutes` calibration (D10) only when present |
| | Readiness | Sessions | `Readiness_Code`, `Safety_Flag` | letter+digit, `!` suffix -> flag; empty -> null |
| body_metrics.csv | Datum | BodyMetrics | `Date`, `Week_Start` | |
| | Gewicht_kg, Taille_cm, Oberarm_cm, Oberschenkel_cm | BodyMetrics | `Weight_Kg`, `Waist_Cm`, `Arm_Cm`, `Thigh_Cm` | decimal comma and dot accepted |
| | kcal, Protein_g, Foto, Notiz | BodyMetrics | `Kcal_Avg`, `Protein_G`, `Photo_Note`, `Note` | package-level values stored on the package row |
| exercise_map.csv | keyword, direct, indirect, note | Exercises | `Match_Keyword`, `Direct_Groups`, `Indirect_Groups`, `Note`, `Match_Order` | `;` lists -> normalised group IDs; new columns `Equipment_Type`, `Plate_Step` (user input) |
| inbox/processed/*.md | raw tables | Drive archive | file | evidence only, not re-imported (already in CSV) |
### 4.2 Parsing rules for the import (and for D15 live input)
- `Weight_Raw` is always stored. `Weight_Num`: replace `,` by `.`, strip units (`kg`), accept a leading minus; else null with `Weight_Parse=text` (e.g. `Stufe 7`, `KG`). Text and empty weights are excluded from progression and from tonnage, never from set counts for volume (D15).
- List explosion: split `Weight`, `Reps`, `Intensity`, `RPE` on `;`. If `Sets` is an integer and all present lists have that length -> `Granularity=set`, `Set_No` 1..n. If a list has a different length, or `Weight` is a single value with `Sets=3`: broadcast the single value only when `Reps` is also a list of equal length; otherwise `legacy_exercise` + `Import_Flag`.
- Superset order and rounds come from Notes/Exercise prefixes (`A1`/`A2`); stored when parsable, otherwise null.
- Unilateral exercises ("je Seite", `Unilateral Incline Press`): weight per side is a flag on the exercise, not a conversion.
- Hack Squat (Fitness First) "plate weight total" and "KH per dumbbell" semantics: `Weight_Semantics` on the exercise, copied from `preferences.md` rules.
- `Week` vs date: every weekly query uses `Week_Start`; `Block_Week` is displayed, never summed over.
- Empty Gym/Readiness: null, shown as "-" in the app; rules treat null Gym as "unknown gym" (machine lookup then needs user pick, free weights unaffected).
### 4.3 Prose files -> structured rows vs Drive markdown
| File | Content | Target | Reason |
|---|---|---|---|
| `data/preferences.md` | User rules (exercise selection, superset order, calves cap, gym facts, rebooking, "ask not about pain") | `Preferences` rows: `Type` (selection / superset / weekcount / gym_fact / general), `Scope` (exercise, gym, session), `Value`, `Date`, `Source`, `Source_Text`; rebooking items also as `Week_Override` | Rules must be machine-checkable by `validatePlan` and loaded into every planning prompt verbatim |
| `data/profile.md` | Body stats, goals, energy figures, nutrition targets | `Config` key-value (height, age, protein range, target weight gain %) + `Profile` free-text rows; the BMR/TDEE narrative -> Drive markdown | Numbers feed the weekly body review, narrative is background |
| `data/muscle_map.md` | Group definitions, corridors, anchor exercises, counting rule | `MuscleGroups` rows (group, core flag, corridor, caps) + `Config` (counting 1.0/0.5, hard-set RIR<=4) + `Exercises.Is_Anchor`; evidence text -> Drive markdown `principles/` | Single source of truth for volume stays in data, not in code |
| `data/current_cycle.md` | Split, block structure, status history | split -> `Config` (training days) + `Principles`; current status -> `ChangeLog` rows; old status sections -> Drive archive | Status prose goes stale (pitfall: loads copied into docs) |
| `data/plan_horizon.md` | Rolling 2-week plan, gym table, travel | `PlanHorizon` rows only for sessions not yet done; gym/travel -> `Gyms`/`PlanHorizon.Gym_ID`; completed sections -> Drive archive | Loads in plan files are start values, real loads come from `Sets` |
| `data/next_session_plan.md` | Last generated daily plan | not migrated | derived, regenerated by FL-08 |
| `CLAUDE.md` | Role, split, principles 1-7, nutrition, evidence review, workflow, output format, pitfalls | `Principles` (versioned text) + `Config` (numbers) + `Prompts` tab (role text, output format) ; pitfalls -> section 7 and the project CLAUDE.md of the archive | Principles text is what the monthly research flow proposes changes to |
| `docs/gym-floor-chat-addendum.md` | Mobile mirror of principles | not migrated (superseded by single source) | duplicate by design, source of drift |
| `docs/copilot/*` | Copilot pack | Drive archive only | retired |

## 5. Retirement list (P7, after MIG-60 and 2 clean weeks)
Order matters: stop the automation first, delete files last.
| # | Item | Action |
|---|---|---|
| R1 | Windows scheduled task `TrainingCoachLogWatcher` (created by `tools/register_log_watcher_task.ps1`, runs `watch_copilot_logs_events.ps1` hidden at logon, restart up to 999 times) | Check, stop, unregister, verify (commands below). Do this BEFORE deleting any script, otherwise the task keeps restarting a missing file every minute. |
| R2 | `tools/watch_copilot_logs.ps1`, `tools/watch_copilot_logs_events.ps1`, `tools/register_log_watcher_task.ps1` | Delete from the working tree after R1 (stay in git history) |
| R3 | OneDrive "Working Store" (`...\Private\Training\Working Store\logs`) | Stop writing logs there; keep as archive or delete after the Drive archive of MIG-11 |
| R4 | Claude Code skills `.claude/skills/{daily-plan,deload-check,log-workout,sync-inbox,weekly-review}` | Remove from the active tree (archive branch), because their functions are now FN/AG in the app |
| R5 | `sync-inbox`, `data/inbox/` (+ `processed/`) | Archived to Drive (MIG-11), folder removed |
| R6 | Hooks `.claude/hooks/session_start.sh` (runs sync-inbox) and `post_write_training_log.sh` plus their entries in `.claude/settings.json`; agents `volume-auditor`, `progression-analyst` | Remove entries and files |
| R7 | `tools/build_copilot_pack.py`, `docs/copilot/`, M365 Copilot notebook, "Gym-Floor Chat" claude.ai project | Delete/close; note final state in Drive archive |
| R8 | `docs/gym-floor-chat-addendum.md` | Archive, delete from tree |
| R9 | `tools/training_tools.py` + tests of retired artefacts (`TestCopilotPack`, text-consistency tests) | `training_tools.py` stays as the **frozen oracle** until the golden files no longer need regeneration, then archive; rule tests live on as golden tests |
| R10 | Repo | Kept as archive: README with "archived, system of record = Sheet", tag `pre-webapp-cutover`, tag `archived`, `data/` kept read-only |

Commands for R1 (PowerShell, user runs them; not executed by this plan):
```powershell
# 1. Does the task exist, is it running, when did it last run?
Get-ScheduledTask -TaskName 'TrainingCoachLogWatcher' -ErrorAction SilentlyContinue |
  Select-Object TaskName, State, @{n='Run';e={(Get-ScheduledTaskInfo $_).LastRunTime}}
# 2. Any watcher process still alive?
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'watch_copilot_logs' } |
  Select-Object ProcessId, CommandLine
# 3. Stop and remove
Stop-ScheduledTask -TaskName 'TrainingCoachLogWatcher'
Unregister-ScheduledTask -TaskName 'TrainingCoachLogWatcher' -Confirm:$false
#    (equivalent, supported by the script itself: powershell -File tools\register_log_watcher_task.ps1 -Unregister)
# 4. Kill leftovers if step 2 still lists a process: Stop-Process -Id <ProcessId> -Force
# 5. Verify: both must return nothing / error "not found"
Get-ScheduledTask -TaskName 'TrainingCoachLogWatcher' -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'watch_copilot_logs' }
```
Also check Task Scheduler for tasks of the same name under another user or a stale lock file left by the watcher (see header comments of `watch_copilot_logs.ps1`).

## 6. Test inventory: what exists and what happens to it
| Existing test class (`tests/test_training_tools.py`) | Fate |
|---|---|
| `TestDuplicateAppend`, `TestQuotingAndSchema` (CSV append, quoting, schema) | Replaced by Op_ID dedup tests and `parseWeight`/import tests (MIG-08, MIG-30); decimal-comma fixtures reused as golden inputs |
| `TestLast`, `TestLastOutput` (gym filter, KH/LH shared, machines per gym, barbell row machine variant, UTF-8 output) | Ported as `lastLoad` goldens: shared free weights, gym-bound machines, "Barbell Row (Maschine)" stays gym-bound; output test dropped (no stdout) but "returns all sets, never truncated" asserted |
| `TestVolume` (Fri-Thu window, fractional 09.10., tricky names, hack squat, Copilot spellings, whole log mapped) | Ported as `volumeWeek` goldens; K1 test added first (MIG-20); "whole log mapped" becomes the unmapped=error import check |
| `TestAbductorsAndBodycheck` | Abductor rule ported to `Exercises`; bodycheck becomes the "weekly package missing > 8 days" rule on `BodyMetrics` |
| `TestSafetyGate` (text present in CLAUDE.md/addendum) | Replaced by `safetyGate` golden tests (code, D7) |
| `TestDocConsistency`, `TestUserRulesAndPlanHandover` (file text, plan newer than log) | Replaced: constants-vs-Config check (MIG-12), "plan job exists after last session" check in FL-08 test |
| `TestCopilotPack` | Retired with the pack |

New goldens without a Python predecessor are listed in MIG-21.

## 7. CLAUDE.md "Known pitfalls" -> design element
| Pitfall | Design element that addresses it |
|---|---|
| Duplicate appends of logs | `Op_ID` on every row, `OpsDedup` dedup tab, `api_batchWrite` under ScriptLock; import uses deterministic `mig-` IDs (MIG-08, MIG-30) |
| Decimal comma in CSV shifts columns | No CSV in the write path; typed Sheet cells; `parseWeight` accepts comma and dot, raw kept (D15, 4.2) |
| `Sets` must be a number (structure belongs in Notes) | Per-set rows (D9), `Role` column (top/backoff/work/warmup), `Sets_Count` only for legacy rows |
| `Week` not unique | `Week_Start` from the date, `Block_Week` informational, `Week_Override` (D10) |
| Training week is Fri-Thu, manual rebookings | `weekStart` in the shared rules module + `Week_Override`; rebookings entered in MIG-09 |
| Cross-gym machine loads | `Equipment_Type` per exercise, `lastLoad` rule: free weights shared, machines/cables per gym |
| Deload without set reduction | `deloadSets` computes the 30-50 % cut; `validatePlan` rejects a deload plan without it |
| Day-by-day drift | `bootstrap` always carries `volumeWeek`; `validatePlan` checks every proposal against the horizon and weekly corridor |
| Loads copied to several places | Loads exist only in `Sets`; `PlanHorizon` and `Principles` hold no load columns; `lastLoad` is the only reader |
| Contradicting rules in docs | One `Principles` + `Preferences` + `Config` source; addendum, Copilot pack and skills retired (R4, R7, R8) |
| Log commit with foreign changes | Append-only event tabs separate from state tabs; no git in the data path |
| Calibration/deviation not marked | `New_Device` and `Deviation` flags on the row, set by instant rules (FL-03); calibration rows excluded in `nextLoad` |
| User wish stored only in chat | Every wish becomes a `Preferences` row through an app function or accepted proposal; chat alone changes nothing |
| Follow-up step forgotten (plan after log) | FL-08: job enqueued automatically at session end, 1-min trigger safety net, test for a stale plan |
| Windows stdout encoding truncates output | No console tools; UTF-8 Sheets; rules return complete arrays; Node golden tests compare full output |
| Filter hides shared resources | `Equipment_Type` makes shared resources explicit; golden case "dumbbell from another gym is returned" |
| Mobile chat plans without the PC plan | One database and one planner; the gym-floor assistant reads the same `bootstrap` |
| `Week` confused with `Training_Phase` | Separate columns with separate meaning; import maps legacy phase names to text only |
| Chat exports in the inbox | No inbox; chat stored in a Coach log tab; imports only through MIG-08 (typed files) |
| Keyword mapping collisions | `Match_Order`, collision check in MIG-06, unmapped = error, D19 confirm step for new names |
| K1 (volume ignores hard-set filter) | MIG-20 regression test first, per-set RIR/role in the data model |

## 8. Rollback plan
| Situation | Action |
|---|---|
| P0 spike NO-GO | Change queue/transport design (ADR) before P3; no data touched |
| Import wrong (P1) | Sheet is rebuilt from `migration/out/` by the idempotent script; repo CSV untouched |
| App fails on the gym floor in P5 | Log the old way (paper, notes, Copilot, Gym-Floor Chat); back-fill later through the import; repo skills still available |
| Sheet corrupted or rows lost | Restore from the latest Drive backup/CSV export (FL-09); the restore was rehearsed in MIG-60 |
| Post cut-over, app unusable for days | `export_legacy_csv` regenerates `training_log.csv` from the Sheet; check out tag `pre-webapp-cutover`, re-run skills; re-register the watcher task with `tools\register_log_watcher_task.ps1` only if the Copilot route is needed |
| LiteLLM down | Deterministic rules keep working (instant rules, safety gate); jobs queue; fallback model; plan from the last accepted horizon |
| Retirement regret | R-items were archived to a branch/Drive, not destroyed; the 2-clean-weeks condition precedes P7 |
Point of no return: P7, not P6. Until P7 the legacy path can be resumed within a day.

## 9. Risks
| Risk | Impact | Mitigation |
|---|---|---|
| localStorage cleared by Chrome/OS | Lost sets in the gym | MIG-01 as gate; server-first writes online (D3); queue only a buffer |
| Apps Script quotas on a consumer account (D11) | Jobs stall | MIG-03 measurement; dynamic trigger; job chunking |
| LLM latency on the gym floor | Assistant unusable | MIG-02; demote to job; instant rules cover the core path |
| Legacy data ambiguity (F4 negative weights, F6 damaged RPE, F7 missing gyms) | Wrong progression or volume | flags, user review, excluded from progression until resolved |
| Rules drift between the Python oracle and JS | Wrong numbers | goldens from one oracle, double-build identical test (MIG-22), parallel run (MIG-51) |
| Oracle itself wrong (K1, `Sets` range lower bound) | Golden tests lock in a bug | K1 fixed first, documented assumptions, user reviews coach-table cases |
| Parallel run short (3 training days, D24) to see rare cases (deload, travel gym, `!` flow) | Late surprise | scripted scenario sessions (dry runs) for deload, `!`, new device, free-text exercise before cut-over; extend P5 if one is untested |
| Scope creep in P4 (agents, research) | Cut-over delayed | cut-over needs only P3 + weekly plan job; research job may follow after cut-over |
| Single developer/assistant availability, long sessions | Slipping plan | one handoff note per phase (`handoff/P<n>.md`), WORKSTREAMS.md |
| Watcher task left running after files deleted | Silent error loop each minute | R1 before R2, verification commands |
| Budget overrun (D12) | > 30 EUR | virtual key budget, 80 % warning, routing in a sheet |
