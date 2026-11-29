# Coach perspective: where coaching logic lives in the web app

Date: 08.11.2026. Sources: CLAUDE.md principles 1-7, muscle_map.md, preferences.md, training_tools.py, skills.
Principle: **numbers and rules in code, judgment in the LLM.** The LLM never does arithmetic on the log; it
receives pre-computed facts and returns structured proposals that code validates before saving.

## A. Deterministic rules (Apps Script, unit-tested, no LLM)
| Rule | Inputs | Output | Notes / pitfalls covered |
|---|---|---|---|
| Fractional volume | log rows, exercise_map (keyword, direct, indirect), week start | sets per group per week (Fri-Thu) and per session; cap flags (core >11/session, week outside 10-20, calves >8) | direct 1.0, indirect 0.5; first-keyword-wins, case-insensitive; **warm-ups and sets with RIR >4 excluded** (old tool counts Sets only: add a `is_warmup` flag). Manual rebook overrides (e.g. Pull 27-28.10 -> block week 4) need a `week_override` field, not date math alone. Unmapped exercise = hard error, never silent 0. |
| Last-load lookup | exercise, gym | last row (weights/reps/RIR per set, date, New_Device) | Free weights (dumbbell/barbell) look up **across gyms**; machines/cables per gym only. Free-weight test = regex on name minus a gym-bound deny-list ("Machine", "Smith", "(Maschine)"). Better: store `equipment_type` per exercise (free / machine / cable / bodyweight) and stop regexing names. Return ALL sets, never truncated output. |
| Double progression | last sets, rep range, target RIR | next load + rep target | Upper end hit in all sets at target RIR -> smallest increment, reps restart from bottom. Increments per exercise (plate step) in data model. Calibration rows (`New_Device=yes`) excluded from the basis. |
| Top-set / back-off math | anchor, last top set, readiness | top set 4-6 @RIR 1-2; 2 back-offs 8-10 @85-90% of top load, rounded to plate step | Top 6 reps @RIR>=1 -> +2.5 kg upper / +2.5-5 kg lower. Readiness C or 3 -> no increase over last value. Back-off must be recomputed from the **actual** top-set load. |
| e1RM | weight, reps, RIR | Epley with RIR: w x (1+(reps+RIR)/30), only if reps+RIR <=10 | Anchor list excludes Lat Pulldown; no cross-gym machine values. Trend = best e1RM per anchor per week. |
| Readiness adjust | code A/B/C x 1/2/3, optional `!` | plan modifier | A/B x 1/2: as planned; C or 3: no top-set increase; C3: -1 set per exercise, load held; `!` -> safety gate (see below), never auto-resolved by code. 3 of last 5 sessions C/3 -> flag (decision stays with user). |
| Time estimate | planned sets, superset pairs, weekday | minutes + over-limit flag | compound set ~3.5-4 min incl. rest, isolation ~2, superset round 3-4.5, +8-10 for warm-ups/changes. Hard caps Mon-Fri 60, Sat/Sun 75. Fit order when over: pair isolation into supersets, then drop sets from the group with the largest weekly buffer. Calibrate against logged `Session_Min` (open question). |
| Deload set reduction | normal horizon plan, user says "Deload" | sets per group x0.5-0.7, loads held, top set <= last | Post-check: logged sets per group fell 30-50%; intensity-only reduction fails the check (pitfall). |
| Fatigue signals | log, readiness | facts only: C/3 count of last 5; same exercise+gym performance drop over 2+ sessions (New_Device excluded); e1RM drop | Output is a flag, never an automatic deload. |
| Body package | weights, kcal | weekly mean vs prior week (min n per window), % change vs target +0.25-0.5%/wk, back-calculated TDEE = avg kcal - dkg/day x 7700, >8 days stale warning | Trend only with >=2 weeks. |
| Plan validators | any LLM-proposed session/horizon | pass/fail + reasons | Weekly sum per core group 10-20, session <=11, time cap, preferences hard rules (see data fields), no cardio/Hyrox/warm-up lines, sets are numbers (top/back-off structure goes in notes). Proposals failing validation are rejected back to the LLM once, then shown with a warning. |

## B. Judgment tasks (LLM coach agent)
| Task | Inputs (assembled by code) | Output (JSON, schema-validated) |
|---|---|---|
| 2-week horizon planning (weekly job, after weekly package) | preferences (all rules, verbatim), split, week-to-date volume table, last-4-weeks volume per group, anchors with last loads, known travel/gyms/equipment, time caps, deload flag | per session: ordered exercises, sets, rep range, target RIR, rest, superset pairs, est. minutes, per-group fractional sums, assumptions flagged ("gym assumed Full Gym") |
| Daily plan adaptation | horizon session, readiness, gym, time, week-to-date deviations (missed/moved), deterministic load proposals | adapted session + reason per change; redistributed sets so the weekly sum stays in corridor |
| Substitutions | missing exercise, equipment class, gym, target muscle, muscle_map, preferences | 1-3 candidates with same target muscle/pattern, stretch-position preference, new exercise_map keyword proposal (code checks it maps) |
| Weekly review narrative | volume table, e1RM trend, readiness trend, body trend, deviations, fatigue flags, stagnation list (anchor flat ~3 weeks) | short report + recommendations (+2 sets/week only on stagnation and time budget; rotate isolation), questions to user (travel, photos) |
| Monthly evidence review | current principles list | web search results with sources; "no change needed" is valid; changes only as proposals the user approves |
| Safety-gate triage (`!` or free text) | message, session context | classify red flag / MSK-with-warning / MSK-without; recommend care or pain-free variants, no progression. Keyword pre-filter in code may only **escalate**, never dismiss. |
| In-session advice (free-text chat) | current session state JSON + question | text answer + optional structured change request that code validates |

## C. In-session decision points
| # | Trigger | Handler | Detail |
|---|---|---|---|
| 1 | Top set logged (weight, reps, RIR) | **Instant rule (client JS or one server call, <1 s)** | Back-off = 85-90% x actual top load rounded to plate step, 8-10 reps, RIR 1-2. Top set RIR 0 or reps below 4: back-off to ~85%, flag. Reps >=6 @RIR>=1: log "+2.5 kg next time". |
| 2 | Set RIR off target (>=2 above/below, or RIR 0 on non-isolation) | **Instant rule** | Too easy: +1 plate step for next set (within rep range). Too hard: hold or -1 step, keep reps. Mark `deviation` on row so progression ignores or discounts it. Pure arithmetic, no LLM. |
| 3 | New device (machine/cable, gym never seen; free weights never trigger) | **Instant rule** | Row flagged `New_Device=yes`; suggest conservative start (last similar-pattern value x ~0.7, user-editable), first set = calibration, excluded from progression/fatigue; baseline = first full-quality sets. Rule offers a number; the LLM only names an analog exercise if none exists. |
| 4 | Exercise swap (busy/missing machine) | **LLM call** (cached candidates in the pre-loaded session payload so offline works for the 2-3 likeliest swaps) | Output: replacement + sets/load starting point; code assigns the volume mapping and rechecks weekly sums; substitution written to notes. |
| 5 | Time running out (elapsed + remaining planned > cap) | **Instant rule, LLM optional** | Rule: pair remaining isolation into supersets, then drop sets from the group with the largest weekly buffer (never anchors' top sets). Show resulting weekly group sums. LLM only if the user asks why or wants alternatives. |
| 6 | Readiness `!` at start | **Gate in code -> LLM triage** | Code stops the plan until triage returns; red flag = no session, no progression. |
| 7 | Before closing the last exercise | **Form prompt** | Ask duration and session RPE (user rule 06.11). |
| 8 | Session saved | **Code, then async LLM** | Recompute week volume; queue next-session plan generation (mandatory follow-up step, pitfall "Folgeschritt vergessen"); LLM output is a draft until validators pass. |

Latency budget: 1-3 are computed client-side from the pre-loaded payload (anchors, last loads, plate steps, rules) and mirrored server-side on sync, so poor reception costs nothing. Only 4, 6 and free chat need the proxy.

## D. Coaching data fields the model must hold
- **Exercise catalog**: canonical name (+aliases/German), muscle map (direct, indirect), `equipment_type` (free/machine/cable/bodyweight), `gym_bound` bool, is_anchor, has_e1rm, rep range, plate step/increment, unilateral flag (+ weight convention: per side, total plate weight), superset-eligible, stretch-position variant tag.
- **Gym**: name, equipment class (Full/Basic/Free Weight), has_rack, devices present, machine quirks (e.g. no leg extension+curl superset).
- **Log set rows** (one row per set, not per exercise): client_id (idempotency), session_id, date, week-start, block_week, week_override, exercise, set_no, role (top/backoff/work/warmup), weight, reps, RIR/RPE, superset_group + round, new_device, deviation flag, substitution_of, notes. Session: gym, start/end, Session_Min, session RPE, readiness code, safety flag.
- **Preferences**: structured rules (type, scope exercise/gym/session, value, date, source) plus free-text original; calves cap 8; superset ordering; fixed pairings per session; hard flags (no cardio, no warm-up line).
- **Plan horizon**: session slots with planned sets, per-group fractional sums, est. minutes, gym/equipment assumed or confirmed, status (draft/validated/accepted), generated-at, model + prompt version.
- **Cycle state**: split, block week, deload flag and start date, change log (date, source, reason).
- **Body**: weekly package rows (weights list, circumferences, avg kcal/protein), last-package date, monthly photo reminder date.
- **Evidence log**: review month, sources, outcome, principle changes.
- **Config**: corridor, session cap, time caps, RIR targets, back-off %, increments, readiness rules as editable constants (single place, tested).

## Recommendations / conflicts
- Log granularity should be per set; the CSV tool counts per exercise row and cannot flag warm-ups/RIR >4 or pair-wise supersets.
- 00-context lists "readiness, preferences" as app input; the coach also needs a validator layer between LLM output and saved plan (not mentioned there).
- No conflict with 00-context constraints; note 00-context treats UrlFetch seconds as acceptable, so only decision points 4 and 6 depend on it.
