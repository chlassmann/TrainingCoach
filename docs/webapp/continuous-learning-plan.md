# Continuous learning and recursive improvement plan

Status: **plan only — independent specialist review required before implementation**. This document does not change a decided rule, activate a parameter, or authorise automatic writes.

Version: **0.2-review-2 (2026-12-19)**. Review round 1 in PR #69 ended when that PR was merged without any review; this revision opens a fresh review round and does not treat the merge as technical approval.

## 1. Independent review mandate

The reviewer is asked to act independently of the author and to specialise in **continuous learning, recursive system improvement, online/incremental learning, evaluation design, and safe automation**. Review this plan as a critic, not as a proofreader.

Required review questions:

1. Does every input actually change a future recommendation or plan, rather than merely creating a report?
2. Where can the system learn the wrong lesson because of missing data, confounding, small samples, changing context, or reward hacking?
3. Can load, volume, substitution, duration, and session-RPE loops oscillate or reinforce one another?
4. Are manual user edits, automatic in-session adjustments, calibration rows, and safety events distinguished correctly?
5. Are minimum data, comparability, uncertainty, bounded changes, user consent, expiry, outcome measurement, and rollback sufficient?
6. Can research findings change rule logic without citation verification, backtesting, a release, or prospective evaluation?
7. Which concrete failure cases and tests are missing?

Required output: findings labelled `blocker | major | minor`, each with a failure scenario, affected section, and required plan change/test. Explicitly state whether implementation may start. No implementation code may be added until the findings have been addressed and the revised plan has been re-reviewed by the independent specialist. Material scope or risk changes still require explicit user approval.

### Known limitations submitted for review round 2

These are explicit review targets, not assumptions that the current design already solves them:

- Historical rows may not contain enough provenance to distinguish a deliberate user edit from an automatic deviation; the reviewer must say whether such rows must be excluded rather than classified by inference.
- Historic sessions have no trustworthy predicted-minute snapshot. Backfilling one from today's rules would create look-ahead bias, so only prospectively captured snapshots may calibrate duration unless the reviewer approves a safer alternative.
- The proposed sample sizes, clamps, cooldowns, and RPE bands are heuristic product defaults for one user, not validated statistical or clinical thresholds.
- The app's integer session-RPE scale is not necessarily the CR10 scale used in session-load research; cross-study load values must not be compared directly.
- Separate per-scope cooldowns may still allow interacting experiments to confound one another; global experiment limits and washout rules need criticism.
- Automatic expiry must not become an unapproved write path or leave an active parameter affecting plans after its evaluation window.
- Candidate hashes must remain stable across retries but change when the underlying evidence or baseline changes; hash collisions and corrected/source-superseded rows need tests.
- The targeted literature check is not a systematic review, and the conflicting autoregulation syntheses have not undergone full-text risk-of-bias assessment.

## 2. Product goal and non-goals

### Goal

Build a closed, auditable loop:

`measure -> deterministic features -> bounded candidate -> code/safety validation -> user decision -> future plan/session -> measured outcome -> keep, adjust, expire, or roll back`.

“Recursive improvement” means repeated, versioned improvement of plans and parameters from measured outcomes. It does **not** mean an LLM recursively rewriting its own code, prompts, safety rules, or goals.

### Non-goals

- No autonomous writes to logged history, active rules, plans, preferences, or safety configuration.
- No diagnosis, pain-driven exercise preference inference, or LLM override of the code safety gate.
- No optimisation for weight or lower RPE alone. Higher load and lower fatigue are not inherently better outcomes.
- No high-dimensional model fitted to one user's sparse history and presented as scientifically validated AI.
- No automatic deload, nutrition-bound, safety-gate, model-routing, or rule-logic change.

## 3. Current state and gaps

| Area | Existing capability | Gap this plan closes |
|---|---|---|
| Load progression | `nextLoad` implements double progression, assisted loads, calibration holds, and a too-heavy reduction (D53/D66/D110/D167). | Preserve this as the primary load rule; add provenance, explanation, and outcome tracking instead of a second competing progression algorithm. |
| In-session load check | `loadCheck` suggests at most one bounded change; accepted automatic changes set `Deviation=true` (D132). | Distinguish temporary automatic deviations from deliberate user edits so each influences the next recommendation correctly. |
| Duration | `estimateMinutes` uses fixed rates and overhead. Calibration from `Session_Min` is explicitly deferred (D55/D70). | Learn a bounded, validated calibration from matched predicted/actual durations. |
| Post-session review | `ReviewFactsCore` collects skips, substitutions, unplanned work, RIR outliers, devices, deviations, safety counts, and over-time facts (D133/D134). | Add session RPE, predicted-versus-actual duration, longitudinal patterns, and deterministic learning candidates. |
| Weekly/coaching agents | AG-04/AG-11/AG-12 predominantly produce findings, verdicts, and proposals. | Route code-verified findings into the same candidate/outcome loop; LLM text alone is not learning. |
| Research | AG-05 has retrieval, Crossref, citation, grading, watch, and approval gates (RES-01..RES-19). | Connect accepted evidence to versioned learning-rule revalidation and prospective evaluation, never directly to self-modifying code. |
| Planning/apply | `PlanCore`, `PlanSessions`, `HorizonTargets`, `Preferences`, `RuleParams`, `Proposals`, and `ChangeLog` provide deterministic planning and user-approved apply paths. | Reuse these paths and add an auditable experiment lifecycle rather than a parallel write path. |
| Data | `Sessions.Session_Min`, `Session_RPE`, `Summary_Json`; set-level weight/reps/RIR, `Deviation`, `Substitution_Of`, `New_Device`, `Equipment_ID`, and supersession already exist. | Use existing fields first. Add only the durable experiment record and validated plan-estimate snapshot required for evaluation. |

### Known semantic hazard

Missing RIR is currently treated as `0` in `review_facts_core.js` but as unknown/non-blocking in `nextLoad` after D110. The learning feature layer must use explicit `missing | value` semantics. Missing RIR must never become evidence of failure, excessive effort, or readiness to progress. Affected review facts must be aligned without changing the separate hard-set counting rule silently.

## 4. Evidence base and limits

A targeted narrative check of PubMed/PMC records and abstracts was performed on 2026-12-19. It is not a new systematic review. Full-text risk-of-bias and heterogeneity appraisal remains required before changing rule logic.

| Source | What it supports | Limit for this system |
|---|---|---|
| [ACSM position stand, PMID 19204579](https://pubmed.ncbi.nlm.nih.gov/19204579/), DOI `10.1249/MSS.0b013e3181915670` | Progressive overload; when the current workload is exceeded by about 1–2 reps, a 2–10% load increase is recommended in the appropriate RM context. | Consensus/position stand, not a personalised optimum. Existing plate-step double progression remains bounded by exercise, reps, RIR, and user caps. |
| [Load/volume autoregulation meta-analysis, PMID 35038063](https://pubmed.ncbi.nlm.nih.gov/35038063/), DOI `10.1186/s40798-021-00404-9` | Fifteen studies; autoregulated and standardised load prescription produced similar strength improvements on average. | Does not justify claiming that autoregulation is always superior; hypertrophy evidence was limited. |
| [2025 network meta-analysis, PMID 40791980](https://pubmed.ncbi.nlm.nih.gov/40791980/), DOI `10.1016/j.jesf.2025.07.006` | Reports APRE/VBRT/RPE superior to percentage-based prescription for maximal strength in that analysis. | Conflicts with a simpler average conclusion above; indirect comparisons and study heterogeneity require full-text appraisal. It is a research candidate, not an activation trigger. |
| [RIR-based RPE review, PMC4961270](https://pmc.ncbi.nlm.nih.gov/articles/PMC4961270/) | RIR can guide intensity, but novices need practice and progression should not rely solely on inaccurate RIR. | Set-level reps, load, RIR, and observed outcomes must agree; missing or implausible RIR reduces confidence. |
| [RIR reliability study, PMID 36135029](https://pubmed.ncbi.nlm.nih.gov/36135029/), DOI `10.1519/JSC.0000000000003952` | High test-retest reliability for bench press and deadlift in the studied young novice population. | Reliability in two exercises/populations does not establish accuracy for every exercise or this user. |
| [RIR scoping review, PMC11127506](https://pmc.ncbi.nlm.nih.gov/articles/PMC11127506/), DOI `10.1177/00315125241241785` | RIR is contextually useful; accuracy tends to be better near failure, with higher loads and fewer reps. | RIR error is context-dependent; no universal correction factor may be learned across all exercises. |
| [Session-RPE monitoring review, PMC5673663](https://pmc.ncbi.nlm.nih.gov/articles/PMC5673663/), DOI `10.3389/fnins.2017.00612` | Session load commonly combines duration and perceived intensity (`duration × session RPE`). | The app stores integer RPE 1–10, not necessarily the original CR10 scale. Its product is an app-specific monitoring signal, not a validated universal calorie/fatigue measure. |

All numerical sample sizes, clamps, cooldowns, and target bands below are **proposed engineering guardrails**, not medical prescriptions or effects claimed from these papers. They start disabled, are reviewable, and must pass historical replay plus prospective evaluation.

## 5. Data contract and feature construction

### 5.1 Source-of-truth inputs

- `Sets`: actual weight/reps/RIR, role/status, device, deviation, substitution, equipment, notes, and supersession.
- `Sessions`: type, gym, budget, actual minutes, session RPE, status, and plan snapshot.
- `PlanSessions` / accepted plan payload: planned exercise, sets, rep range, target RIR, and estimate version.
- `Readiness` and `SafetyEvents`: eligibility and hard exclusions, never preference labels.
- `Proposals` and `ChangeLog`: user decisions, before/after values, and applied rule versions.
- `EvidenceLog` / research reports: verified external evidence and its grade.

### 5.2 Eligibility and comparability

A row is excluded from a learning feature when it is superseded, skipped, warm-up, unmapped, numerically invalid, or not comparable. `New_Device` is calibration only. Automatic `Deviation` rows are reported separately and do not silently become a new long-term baseline. Deliberate user `set_edit`/`set_log` values are authoritative user feedback and must be eligible unless a safety/calibration exclusion applies.

Comparability keys are explicit:

- Load: `exercise + gym/device sharing context + structure + rep range + target RIR`; assisted and loaded work never mix.
- Duration: `session type + gym + weekday/cap context + plan structure`; global fallback only with shrinkage.
- Session RPE: `session type + comparable planned volume/duration + gym/context`; readiness abnormality is a separate stratum.
- Substitution: `planned exercise + available alternative + direct muscles/movement pattern + gym`.

No machine load is compared across gyms unless the existing confirmed shared-device rule applies. No missing duration, RPE, RIR, or weight is mean-imputed.

### 5.3 Required plan-estimate snapshot

At `session_start`, store in the existing `Sessions.Summary_Json` a compact snapshot containing at least:

`plan hash, accepted plan/proposal id, estimated minutes, estimate-rule version, relevant RuleParams hash, session type, gym, and time budget`.

The server recomputes the estimate from the accepted plan whenever possible. A client-only value is marked unverified and excluded from calibration. This prevents comparing actual duration with a retrospectively recomputed estimate that the user never saw.

### 5.4 Durable experiment record

Add one additive, append-only `LearningExperiments` tab; raw signals remain derivable from the source tabs and are not duplicated. Proposed fields:

`Experiment_ID, Rule_ID, Rule_Version, Scope_Key, Proposal_ID, Status, Baseline_Json, Change_Json, Activated_At, Evaluate_After, Evaluate_Until, Min_Outcomes, Outcome_Json, Supersedes_ID, Created_At, Rev`.

Statuses: `active | evaluating | kept | rolled_back | expired | inconclusive`. Pending/declined candidates remain in `Proposals`. Acceptance creates the experiment through the existing locked proposal-apply path. Expiry is derived from `Evaluate_Until`, so an inconclusive experiment stops influencing recommendations even if a status-write job fails.

Candidate identity is deterministic: `rule id + rule version + scope + signal hash + baseline hash`. Open duplicates are suppressed; declined identical candidates are not respammed; deferred candidates have a cooldown; materially new evidence creates a new version.

## 6. Learning rules

### CL-01 Load and reps: next-session double progression

**Signals:** actual weight, reps, RIR, rep range, target RIR, plate step, device/calibration/deviation provenance, and deliberate user edits.

**Behaviour:**

- Keep `nextLoad` as the only load-selection algorithm. Upper rep bound in all usable sets with sufficient RIR -> one plate step up and reps restart at the bottom.
- Clearly too heavy -> one plate step down; assisted work moves in the opposite assistance direction. Pain mode blocks raises, not reductions.
- A deliberate user weight change becomes the newest eligible baseline. The next recommendation uses that weight together with actual reps and RIR; it does not revert to an older planned weight.
- Automatic in-session `Deviation` values remain visible as temporary adjustments and do not silently train a permanent preference.
- e1RM is a secondary comparability check within its valid rep/RIR bounds, never the sole reward and never a reason to exceed one plate step.

**Initial guardrail:** existing one-step limit; no additional longitudinal load escalation. A new load *rule version* requires at least three comparable exposures in replay before activation.

**Outcome:** on the next comparable exposure, target reps and RIR are achieved without a too-heavy flag or safety event. “Heavier” alone is failure-prone and is not success.

### CL-02 Repeated exercise substitutions

**Signals:** `Substitution_Of`, planned/actual exercise, availability, direct muscles, movement pattern, gym, and subsequent reverse swaps.

**Behaviour:**

- One swap never becomes a permanent preference.
- Proposed starting threshold: at least three substitutions of the same planned exercise within the last five planned exposures and across at least two distinct weeks.
- The system then asks a focused question: prefer the alternative, rotate both, keep the original, or was availability the cause? Only an accepted soft preference changes future `PlanCore` selection.
- Alternatives must preserve required muscles/patterns and equipment constraints. Anchors, hard preferences, and safety restrictions cannot be replaced by this loop.
- Pain/symptom text goes only through the safety path and is never mined as a preference. Busy/unavailable equipment is not automatically interpreted as dislike.

**Outcome:** accepted plan adherence, fewer unwanted reverse swaps, preserved weekly muscle/pattern coverage, and no increase in safety events. Reduced swaps alone is not success if availability forced them.

### CL-03 Duration calibration

**Signals:** the stored predicted minutes and rule version versus completed `Session_Min`, with plan/gym/type context and interruption/outlier flags.

**Behaviour:**

- Start with one robust additive residual (`actual - predicted`), using the median rather than a high-dimensional per-exercise model.
- Proposed starting minimum: six matched completed sessions over at least three weeks. Scope-specific estimates require their own minimum; otherwise shrink strongly toward the global estimate.
- Proposed clamp: at most ±10 minutes and ±20% of the baseline estimate. Time caps, anchor protection, and volume corridors do not change.
- Use rolling-origin evaluation: fit on earlier sessions, test on later unseen sessions. Activate only if holdout MAE improves and bias does not move materially in the opposite direction.
- The calibrated estimate feeds `estimateMinutes`, plan validation, and the next weekly/daily plan. It does not merely appear in a report.

**Outcome:** prospective MAE, median bias, and percentage within ±5 minutes versus the frozen baseline. No improvement claim from in-sample fit.

### CL-04 Session RPE and holistic plan adjustment

**Signals:** session RPE, actual/estimated duration, app-specific session load (`minutes × RPE`), set-level RIR/reps, readiness, completed volume, and subsequent outcomes.

**Decision matrix:**

| Pattern | Allowed candidate | Forbidden shortcut |
|---|---|---|
| High session RPE + low set RIR/missed reps | Existing bounded load reduction; ask about readiness/deload where indicated. | Do not also cut volume in the same step. |
| High session RPE + on-target set RIR + duration much over estimate | Duration calibration or a time-fit plan proposal. | Do not label the weight too heavy from session RPE alone. |
| Repeated high session RPE + comparable duration/volume + on-target set RIR | Ask for a one-set volume reduction in one eligible muscle group or a user deload decision. | No automatic deload and no safety/nutrition change. |
| Low session RPE + high RIR + upper reps | Existing load progression. | No increase from low session RPE alone. |
| Persistently low session RPE after load progression, with fresh set-level evidence | Optionally propose one additional set if corridor, time, recovery, and stagnation rules allow. | No simultaneous load and volume increase. |

**Initial guardrail:** at least three comparable recent sessions plus a personal baseline of at least six sessions; one variable per scope, at most one active experiment per exercise and two globally, and a seven-day cooldown. A single hard/easy session creates no longitudinal change. The RPE target band is user-configurable and starts inactive until reviewed; no universal “optimal RPE” is inferred.

**Outcome:** later session RPE moves toward the user's band while reps/RIR, performance, volume caps, and safety remain acceptable. Lower RPE by itself is not success.

### CL-05 Daily coaching and weekly review

AG-11/AG-12 and AG-04 supply context and German explanations, but deterministic code computes every number and candidate. Code-first candidates need no LLM call. An LLM may phrase an already validated candidate or propose only from an allowlist; it cannot invent loads, compute effects, or bypass minimum data.

Every accepted coaching recommendation links to a `LearningExperiments` row and changes a future plan through `nextLoad`, `estimateMinutes`, `PlanCore`, `HorizonTargets`, or `Preferences`.

### CL-06 Research-review feedback

1. AG-05 retrieves and verifies sources under RES-03/04/09; web hits alone remain non-evidence.
2. A research finding identifies affected learning rule IDs and whether it concerns global evidence or this user's personalisation.
3. Global rule-logic changes use `accepted_needs_release`, a normal code PR, versioned tests, and historical backtest. Numeric parameter changes still require user acceptance.
4. Before activation, the new rule runs in shadow mode on temporal holdout data. Personal history selects relevance; it does not substitute for external evidence.
5. After acceptance, prospective outcomes decide keep/adjust/rollback exactly as for other experiments.

Conflicting autoregulation reviews are the initial test case: the system must open/update a watch item, not choose the newest or most convenient paper automatically.

## 7. Cross-loop safety and anti-oscillation controls

- Code safety gate and deterministic `validatePlan` always win. Any safety event suspends the affected learning scope and makes its active experiment ineligible for recommendations pending review.
- No candidate may change safety gates, red-flag handling, nutrition bounds, hard caps, deload rules, or logged history.
- At most one primary variable changes per comparability scope in a seven-day window. Load and volume cannot escalate together.
- Every candidate shows before/after, reason, source session IDs, sample count, comparability, confidence, expected outcome, expiry, and rollback value in German.
- Confidence is computed from completeness, sample count, comparability, consistency, and prospective replication. Research evidence grade and personal confidence are displayed separately.
- Missing data produces `insufficient`, never a default hard/easy classification.
- User decline is respected; identical candidates are not regenerated unless the signal or rule version materially changes.
- Active experiments have a predeclared minimum outcome count and expiry. Expiry automatically removes their influence; rollback restores the recorded baseline through the user-approved apply path.
- A global kill switch disables all learning candidate generation and learned overrides while leaving the deterministic baseline app operational, including during LLM budget exhaustion.

## 8. Evaluation and acceptance criteria

### Offline/replay

- Temporal train/validation/test splits; no future set, corrected row, or later rule version leaks into an earlier recommendation.
- Golden tests for every example in section 6 plus missing RIR/RPE/duration, new device, assisted load, cross-gym machine, user edit, automatic deviation, pain/safety event, readiness C/3, reversed substitution, and conflicting research.
- Prove behaviour, not documentation: for each accepted candidate, assert the exact next load/plan/estimate/preference differs as intended and all hard validators still pass.
- Report coverage, false-candidate rate on clean histories, oscillation rate, holdout error, and outcome counts. Small single-user samples are labelled exploratory, not statistically proven.

### Prospective pilot

Enable one rule family at a time, initially in shadow mode. Predeclare baseline, primary outcome, guardrails, minimum outcomes, and expiry before activation. Compare against the frozen baseline on later comparable sessions.

- **Keep:** primary outcome improves and no guardrail worsens.
- **Adjust:** a new bounded version is proposed; the old and new versions are never silently blended.
- **Rollback/expiry:** guardrail worsens, user rejects, or the evaluation window ends without enough evidence.
- **Inconclusive:** no further escalation and no claim of improvement.

### Definition of done

The feature is not done when feedback is stored or summarized. It is done only when an accepted signal verifiably changes a subsequent recommendation, its outcome is measured, and keep/rollback behaviour is tested end to end.

## 9. Implementation slices after review approval

1. **Instrumentation and shadow core:** plan-estimate snapshots, explicit missing-data semantics, provenance-aware features, `LearningCore`, experiment schema, deterministic dedup, and replay tests. No active behaviour change.
2. **CL-01 + CL-03:** connect load explanations/outcomes and duration calibration to `nextLoad` and `estimateMinutes`; user-approved proposals and expiry/rollback.
3. **CL-02 + CL-04:** substitution-pattern and session-RPE candidates connected to `PlanCore`/horizon/preferences; optional structured swap reason and interruption feedback.
4. **CL-05 + CL-06:** coaching/research orchestration, shadow evaluation, prospective dashboard, and release gates.
5. **Live user checks:** additive sheet migration, disabled-by-default activation, real Apps Script replay, German UI, and a small prospective pilot.

Likely touch points: new `server/learning_core.js`; focused changes to `review_facts_core.js`, `agents_core.js`, `Api_jobs.gs`, `Api_plan.gs`, `api_core.js`, `proposal_core.js`, `plan_core.js`, `rules/estimateMinutes.js`, `rules/nextLoad.js`, runner snapshot/provenance payloads, `schema/tabs.json`, seed rules, documentation, and new unit/adapter/client/replay tests. Existing proposal kinds and apply paths are preferred over a parallel proposal system.

## 10. Review disposition

| Round | Result |
|---|---|
| PR #69 / version 0.1 | Merged without reviews or review comments; not accepted as independent technical approval. |
| Version 0.2-review-2 | Independent specialist review **requested**; findings not yet incorporated. |
| Revised-plan re-review | **Pending**. |
| Implementation | **Not authorised**. |
