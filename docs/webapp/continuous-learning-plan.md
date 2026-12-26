# Continuous learning and recursive improvement plan

Status: **implementation approved by the user on 2026-12-19; implementation in progress, not deployed**. Default remains `learning_mode=off`; this status does not activate a parameter or authorise autonomous rule writes.

Version: **0.5-implementation-review-fixes (2026-12-19)**. Round 4 resolved R3-1 and R3-2, found no regression in R2-1..R2-8, and reported no remaining blocker, major, or minor finding. The user subsequently approved implementation. Independent implementation review round 1 then reported four high-severity findings: inactive duration artifacts, unbound envelope/experiment revisions, stale verified snapshot caches, and missing plan-content comparison at `session_start`. The fixes and regression tests are implemented and the full local check is green; independent re-review of the new head and live Apps Script checks remain pending.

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

Required output: findings labelled `blocker | major | minor`, each with a failure scenario, affected section, and required plan change/test. Explicitly state whether implementation may start. No implementation code may be added until the findings have been addressed and the revised plan has been re-reviewed by the independent specialist. Even after a successful re-review, separate explicit user implementation approval is required; material scope or risk changes always require fresh approval.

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
| Planning/apply | `PlanCore`, `PlanSessions`, `Preferences`, `RuleParams`, `Proposals`, and `ChangeLog` provide deterministic planning and user-approved apply paths. | Reuse these paths and add an auditable experiment lifecycle rather than a parallel write path. |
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

- `Sets`: actual weight/reps/RIR, role/status, device, deviation, substitution, equipment, notes, supersession, and an explicit additive `Feedback_Source` (`user_manual | automatic_loadcheck | import_legacy | unknown`).
- `Sessions`: type, gym, budget, actual minutes, session RPE, status, plan snapshot, and structured context flags (`interrupted`, `illness`, `unusual_stress`, `travel`). Missing context is unknown, not normal.
- `PlanSessions` / accepted plan payload: planned exercise, sets, rep range, target RIR, and estimate version.
- `Readiness` and `SafetyEvents`: eligibility and hard exclusions, never preference labels.
- `Proposals` and `ChangeLog`: user decisions, before/after values, and applied rule versions.
- `EvidenceLog` / research reports: verified external evidence and its grade.

### 5.2 Eligibility and comparability

A row is excluded from a learning feature when it is superseded, skipped, warm-up, unmapped, numerically invalid, or not comparable. `New_Device` is calibration only. New writes record `Feedback_Source` synchronously. A historical row is classified only when immutable operation metadata proves the source; otherwise it is `unknown`. Unknown and ambiguous import rows are excluded from manual-versus-automatic learning, never classified from weight direction, notes, or likelihood. Only explicit `user_manual` rows are authoritative user feedback. `automatic_loadcheck` rows remain temporary adjustments and never silently become a long-term baseline. Safety/calibration exclusions still apply.

Comparability keys are explicit:

- Load: `exercise + gym/device sharing context + structure + rep range + target RIR`; assisted and loaded work never mix.
- Duration: `session type + gym + weekday/cap context + plan structure`; a scoped model is allowed only after the CL-03 scoped minimums pass, otherwise only the global model is eligible.
- Session RPE: `session type + comparable planned volume/duration + gym/context`; abnormal readiness, safety/context flags, or missing context exclude the session rather than forming a supposedly normal training stratum.
- Substitution: `planned exercise + available alternative + direct muscles/movement pattern + gym`; observed substitutions and confirmed preferences are different evidence types and never share an activation path.

No machine load is compared across gyms unless the existing confirmed shared-device rule applies. No missing duration, RPE, RIR, weight, provenance, or context is mean-imputed or defaulted to normal.

### 5.3 Required plan-estimate snapshot

At `session_start`, store in the existing `Sessions.Summary_Json` a compact snapshot containing at least:

`plan hash, accepted plan/proposal id, estimated minutes, estimate-rule version, relevant RuleParams hash, session type, gym, and time budget`.

The server recomputes the estimate from the accepted plan whenever possible. A client-only value is marked unverified and excluded from calibration. Historic sessions without a trustworthy snapshot are not backfilled with today's rules: that would create look-ahead bias. Only prospectively captured, server-verified snapshots enter duration calibration. The snapshot also carries the learning-experiment and evidence revisions so a cached or corrected plan cannot be paired with the wrong baseline.

Implementation review round 1 hardened this contract as `clplan.v2`: the snapshot ID covers the verification state and current learning-context key; cached plans are accepted only for the exact current key, including `off`; and reused OpsDedup snapshots must match their recomputed ID, canonical bytes and outer/inner verification state. `session_start` carries the shared `Rules.planContent` projection, which the server hashes again and compares with the stored plan hash. Inside the batch lock it also recomputes the current learning context. Missing content, `clplan.v1`, a stale/unavailable context, `learning_mode=off`, a content mismatch or any inconsistent cache state marks the session unverified and excludes it from learning without blocking the training itself. Locally cached bootstrap data is always marked unverified until a fresh server response arrives. A readiness-dependent replan awaits the client queue flush before calling `api_planDay`, so the readiness row is present in the snapshot context instead of racing the subsequent `session_start`; a partially flushed queue produces a retry message and no plan request.

### 5.4 Durable experiment record

Add one additive, append-only `LearningExperiments` tab; raw signals remain derivable from the source tabs, while the accepted baseline and evidence revision are immutable snapshots. Proposed fields:

`Experiment_ID, Rule_ID, Rule_Version, Scope_Key, Proposal_ID, Status, Baseline_Json, Baseline_Revision, Evidence_Revision, Plan_Revision, Hash_Version, Change_Json, Activated_At, Evaluate_After, Evaluate_Until, Min_Outcomes, Outcome_Json, Invalidated_At, Invalidation_Reason, Supersedes_ID, Created_At, Rev`.

Statuses: `active | evaluating | kept | rolled_back | expired | invalidated | inconclusive`. Pending/declined candidates remain in `Proposals`. Acceptance creates the experiment through the existing locked proposal-apply path.

`Baseline_Revision` and `Evidence_Revision` identify the exact ordered source-row IDs, content versions, supersession chain, and canonical payload used for the decision. They never mutate in place. Every plan read, proposal apply, and outcome evaluation recomputes the current revisions inside one ScriptLock. A correction or supersession that changes either revision makes the experiment immediately ineligible by derived state, appends an `invalidated` successor row plus its ChangeLog entry atomically when the lock is available, and marks its outcome inconclusive. A new candidate is required; the old baseline is never silently edited. Failure to write the status cannot leave the experiment active because eligibility is also derived from the revision comparison.

Candidate identity uses the normative machine-readable [`clhash.v1` specification](specs/clhash-v1.json): full SHA-256 over canonical UTF-8 JSON with an explicit `rule version + scope + evidence revision + baseline revision + canonical signal` envelope. The specification fixes arbitrary-precision decimal parsing, a maximum of 30 significant digits and 12 fractional digits without rounding, exponent expansion, signed zero, NFC/UTF-8 and key order, enum case, ISO date/UTC timestamp conversion, optional-null equivalence, duplicate-key rejection, size/depth limits, test vectors, and cross-host replay. Binary floats and non-finite numbers are rejected. Identical retries are idempotent; open duplicates are suppressed; declined identical candidates are not respammed; deferred candidates have a cooldown. Identical digest with different canonical bytes quarantines both candidates. Materially new evidence or a corrected baseline creates a new revision and candidate.

The canonical signal also carries `planRevision`. Apply rejects any mismatch among the envelope, outer experiment and current evidence/baseline/plan revisions, and enforces the exclusive mappings `CL-02 → substitution_preference`, `CL-03 → duration_calibration`, `CL-04 → volume_adjust`. A duration artifact must have `activation === true`, no rejection reasons, matching evidence/baseline revisions and a valid self-digest; its digest must also equal the candidate's `holdoutArtifactDigest`. The central runtime gate repeats the rule/change, artifact and revision checks so an invalid stored row cannot remain effective. These checks apply even when an attacker consistently recomputes all outer hashes.

## 6. Learning rules

### CL-01 Load and reps: next-session double progression

**Signals:** actual weight, reps, RIR, rep range, target RIR, plate step, device/calibration/deviation provenance, and deliberate user edits.

**Behaviour:**

- Keep `nextLoad` as the only load-selection algorithm. Upper rep bound in all usable sets with sufficient RIR -> one plate step up and reps restart at the bottom.
- Clearly too heavy -> one plate step down; assisted work moves in the opposite assistance direction. Pain mode blocks raises, not reductions.
- An explicit `user_manual` weight change becomes the newest eligible baseline. The next recommendation uses that weight together with actual reps and RIR; it does not revert to an older planned weight. Unknown historical provenance never receives this treatment.
- `automatic_loadcheck`/`Deviation` values remain visible as temporary adjustments and do not silently train a permanent preference. Any correction that changes the evidence revision invalidates the affected active experiment before another recommendation is generated.
- e1RM is a secondary comparability check within its valid rep/RIR bounds, never the sole reward and never a reason to exceed one plate step.

**Initial guardrail:** existing one-step limit; no additional longitudinal load escalation. A new load *rule version* requires at least three comparable exposures in replay before activation.

**Outcome:** on the next comparable exposure, target reps and RIR are achieved without a too-heavy flag or safety event. “Heavier” alone is failure-prone and is not success.

### CL-02 Repeated exercise substitutions

**Signals:** `Substitution_Of`, planned/actual exercise, availability, direct muscles, movement pattern, gym, and subsequent reverse swaps.

**Behaviour:**

- Observed substitutions and confirmed preferences are separate evidence types. One swap never becomes a permanent preference, and historical substitutions never directly activate one.
- Proposed question threshold only: at least three observed substitutions of the same planned exercise within the last five planned exposures and across at least two distinct weeks. This may create a focused question, not an active plan override.
- New swaps carry a structured reason (`availability | preference | other`). Comfort/pain wording goes only through the safety path. Availability-caused swaps are excluded from preference learning and may only inform a separate equipment-availability review.
- Only an explicit `user_manual` confirmation can become preference evidence. The resulting soft preference still requires the normal user-approved apply path before it changes future `PlanCore` selection.
- Alternatives must preserve required muscles/patterns and equipment constraints. Anchors, hard preferences, and safety restrictions cannot be replaced by this loop.

**Outcome:** for confirmed preferences only, accepted plan adherence, fewer unwanted reverse swaps, preserved weekly muscle/pattern coverage, and no increase in safety events. Reduced swaps alone is not success if availability forced them.

### CL-03 Duration calibration

**Signals:** the stored predicted minutes and rule version versus completed `Session_Min`, with plan/gym/type context and interruption/outlier flags.

**Behaviour:**

- Start with one robust additive residual (`actual - predicted`), using the median rather than a high-dimensional per-exercise model. Only server-verified prospective snapshots are eligible.
- Conservative starting minimum: at least 12 training sessions, 12 latest contiguous temporal holdout sessions, and six distinct holdout weeks. A scope-specific model must meet every minimum inside that scope; fewer sessions/weeks means `insufficient`, no bootstrap, and no activation. These are product guardrails, not a claim of statistical sufficiency.
- Use the normative machine-readable [`clboot.v1` specification](specs/clboot-v1.json), never a random split. It defines session/week eligibility, exact MAE/bias/P90 variables and sign conventions, nearest-rank percentiles, a two-week circular moving-block bootstrap over Friday–Thursday weeks, 10,000 replicates, counter-based SHA-256 index generation with rejection sampling, immutable revision seeds, 80% nearest-rank intervals, degenerate-interval rejection, and a versioned outcome artifact/digest. Activation requires point MAE improvement ≥2 minutes **and** ≥10%, positive absolute-bias improvement, bootstrap q10 MAE improvement >0, point and q90 P90 worsening ≤1 minute, and no degenerate condition. Six holdouts alone can never activate.
- Proposed clamp: at most ±10 minutes and ±20% of the baseline estimate. Time caps, anchor protection, and volume corridors do not change.
- Abort on a safety/time-cap guardrail failure or two consecutive worse prospective evaluation windows. Expiry, evidence revision, and rollback gates in sections 5.4 and 7 apply before every estimate is used.
- The calibrated estimate feeds `estimateMinutes`, plan validation, and the next weekly/daily plan. It does not merely appear in a report.

**Outcome:** the `clboot.v1` artifact stores prospective MAE difference, median-bias difference, P90 difference, both 80% intervals, activation/rejection reasons, source revisions, session/week IDs, and its canonical digest; percentage within ±5 minutes remains secondary. Initial activation is reversible and a later prospective window must confirm it before `kept`; no improvement claim from in-sample fit.

### CL-04 Session RPE and holistic plan adjustment

> **Status (D206, 2026-12-26):** removed from the code. Its only output was a `volume_adjust` on the `HorizonTargets` tab, which left the schema; the `learning.rpe.*` params were never seeded, so the rule never ran. The design below is kept as history.

**Signals:** session RPE, actual/estimated duration, app-specific session load (`minutes × RPE`), set-level RIR/reps, readiness, structured context, completed volume, and subsequent outcomes.

**Hard activation eligibility:** complete duration/RPE/set data and a verified plan snapshot are required. Readiness C/3 or flag, safety events, illness, unusual stress, travel, interruption, missing context, or a recent confounding plan change excludes the session from an active RPE experiment. Unknown context permits at most a user question, never activation. The integer app RPE scale is used only for within-app longitudinal comparison; session load is secondary and is never compared directly with CR10 study values.

**Decision matrix:**

| Pattern | Allowed candidate | Forbidden shortcut |
|---|---|---|
| High session RPE + low set RIR/missed reps | Existing bounded load reduction; ask about readiness/deload where indicated. | Do not also cut volume in the same step. |
| High session RPE + on-target set RIR + duration much over estimate | Duration calibration or a time-fit plan proposal. | Do not label the weight too heavy from session RPE alone. |
| Repeated high session RPE + comparable duration/volume + on-target set RIR | Ask for a one-set volume reduction in one eligible muscle group or a user deload decision. | No automatic deload and no safety/nutrition change. |
| Low session RPE + high RIR + upper reps | Existing load progression. | No increase from low session RPE alone. |
| Persistently low session RPE after load progression, with fresh set-level evidence | Optionally propose one additional set if corridor, time, recovery, and stagnation rules allow. | No simultaneous load and volume increase. |

**Initial guardrail:** at least three clean comparable recent sessions plus a personal clean baseline of at least six sessions. A single hard/easy session creates no longitudinal change. The global scheduler in section 7 permits only one active experiment during the pilot; the earlier two-global-experiment allowance is withdrawn. The RPE target band is user-configurable and starts inactive until reviewed; no universal “optimal RPE” is inferred.

**Outcome:** later session RPE moves toward the user's band while reps/RIR, performance, volume caps, and safety remain acceptable. Lower RPE by itself is not success.

### CL-05 Daily coaching and weekly review

AG-11/AG-12 and AG-04 supply context and German explanations, but deterministic code computes every number and candidate. Code-first candidates need no LLM call. An LLM may phrase an already validated candidate or propose only from an allowlist; it cannot invent loads, compute effects, or bypass minimum data.

Every accepted coaching recommendation links to a `LearningExperiments` row and changes a future plan through `nextLoad`, `estimateMinutes`, `PlanCore`, or `Preferences`.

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
- A deterministic **global experiment scheduler** replaces independent per-scope decisions. Priority is: safety stop, explicit user input, too-heavy/load correction, time-cap/duration integrity, equipment availability, RPE/volume adjustment, then preference optimisation. Ties use the oldest stable candidate ID; no LLM arbitrates.
- Load, volume, RPE, duration, and substitution form a dependency graph because each can change the others' outcomes. During the pilot only **one active experiment globally** is allowed. Later, at most two may run only in proven independent components. Shadow evaluation may continue but has no plan effect.
- A new experiment waits until the previous one reached its outcome count or expired, plus a washout of seven days and one clean comparable exposure. RPE/volume candidates additionally require two clean exposures after any load, volume, or substitution change. Manual edits, safety/context events, and evidence corrections restart the washout.
- A direction reversal in the same scope within two evaluations is an oscillation/confound stop: no further candidate is generated and a baseline-restoration proposal is required.
- **Central transactional expiry/stale gate:** every plan generation, cached-draft read, proposal apply, and outcome evaluation checks `now >= Evaluate_Until`, current evidence/baseline/plan revisions, safety state, and scheduler ownership inside one ScriptLock. Expired, invalidated, or stale experiments are ignored immediately even if a status write fails. Cached/generated drafts carrying an old revision or expired override are neither shown as current nor applied; the deterministic baseline is regenerated. Rollback revalidates the recorded baseline instead of trusting a stale draft.
- Every candidate shows before/after, reason, source session IDs, sample count, comparability, confidence, expected outcome, expiry, and rollback value in German.
- Confidence is computed from completeness, sample count, comparability, consistency, uncertainty, and prospective replication. Research evidence grade and personal confidence are displayed separately.
- Missing data produces `insufficient`, never a default hard/easy classification.
- User decline is respected; identical candidates are not regenerated unless the signal or rule version materially changes.
- Active experiments have a predeclared minimum outcome count and expiry. Expiry automatically removes their influence; rollback restores the recorded baseline through the user-approved apply path.
- A global kill switch disables all learning candidate generation and learned overrides while leaving the deterministic baseline app operational, including during LLM budget exhaustion.

## 8. Evaluation and acceptance criteria

### Offline/replay

- Temporal train/validation/test splits; no future set, corrected row, or later rule version leaks into an earlier recommendation.
- Golden tests for every example in section 6 plus missing RIR/RPE/duration/context/provenance, new device, assisted load, cross-gym machine, explicit user edit, automatic deviation, unknown import origin, pain/safety event, readiness C/3, availability substitution, confirmed preference, reversed substitution, and conflicting research.
- Required R2 regression matrix: retry idempotency; corrected set and superseded plan rows; evidence/baseline revision changes; hash canonicalisation and collisions; interacting candidates and exact seven-day boundaries; duration holdout length/minimum improvement/uncertainty; availability versus preference; RPE missingness/confounding; exact expiry with cached drafts, stale apply, crash, and retry.
- Required R3 regression matrix: every `clhash.v1` test vector and cross-host case, including decimal scale, signed zero, exponents, Unicode, timezone, optional null, enum case, duplicate keys and changed revisions; every `clboot.v1` golden for no effect, exact two-minute/10% boundaries, autocorrelation, same-week sessions, changing plan structure, fewer than six and 6–11 holdouts, degenerate intervals, and byte-identical replay/artifact digests.
- Prove behaviour, not documentation: for each accepted candidate, assert the exact next load/plan/estimate/preference differs as intended and all hard validators still pass. For every stale/expired case, assert that no learned override reaches the user or write path.
- Report coverage, false-candidate rate on clean histories, oscillation rate, holdout error, and outcome counts. Small single-user samples are labelled exploratory, not statistically proven.

### Prospective pilot

Enable one rule family at a time, initially in shadow mode. Predeclare baseline, primary outcome, guardrails, minimum outcomes, and expiry before activation. Compare against the frozen baseline on later comparable sessions.

- **Keep:** primary outcome improves and no guardrail worsens; duration calibration also needs its uncertainty gate and a confirming prospective window.
- **Adjust:** a new bounded version is proposed; the old and new versions are never silently blended.
- **Rollback/expiry:** guardrail worsens, user rejects, or the evaluation window ends without enough evidence.
- **Inconclusive:** no further escalation and no claim of improvement.

### Definition of done

The feature is not done when feedback is stored or summarized. It is done only when an accepted signal verifiably changes a subsequent recommendation, its outcome is measured, and keep/rollback behaviour is tested end to end.

## 9. Implementation slices after review approval

1. **Instrumentation and shadow core:** plan-estimate snapshots, explicit missing-data/context semantics, `Feedback_Source`, immutable evidence/baseline revisions, `clhash.v1` candidate hashes, `clboot.v1` duration evaluation, `LearningCore`, experiment schema, global scheduler, central expiry/stale gate, deterministic dedup, and the R2/R3 replay matrices. No active behaviour change.
2. **CL-01 + CL-03:** connect load explanations/outcomes and duration calibration to `nextLoad` and `estimateMinutes`; user-approved proposals and expiry/rollback.
3. **CL-02 + CL-04:** substitution-pattern and session-RPE candidates connected to `PlanCore`/horizon/preferences; optional structured swap reason and interruption feedback.
4. **CL-05 + CL-06:** coaching/research orchestration, shadow evaluation, prospective dashboard, and release gates.
5. **Live user checks:** additive sheet migration, disabled-by-default activation, real Apps Script replay, German UI, and a small prospective pilot.

Likely touch points: new `server/learning_core.js`; focused changes to `review_facts_core.js`, `agents_core.js`, `Api_jobs.gs`, `Api_plan.gs`, `api_core.js`, `proposal_core.js`, `plan_core.js`, `rules/estimateMinutes.js`, `rules/nextLoad.js`, runner snapshot/provenance payloads, `schema/tabs.json`, seed rules, documentation, and new unit/adapter/client/replay tests. Existing proposal kinds and apply paths are preferred over a parallel proposal system.

## 10. Review disposition

### R2 finding traceability

| Finding | Plan response | Required verification |
|---|---|---|
| R2-1 historical provenance | Sections 5.1/5.2 and CL-01: explicit `Feedback_Source`; unknown/ambiguous history excluded. | User, automatic, unknown import, superseded, and safety cases. |
| R2-2 stale baselines | Section 5.4: immutable revisions, locked comparison, atomic invalidation, inconclusive outcome. | Correction, retry, plan supersession, evidence/baseline change. |
| R2-3 cross-loop confounding | Section 7 and CL-04: global priority/dependency scheduler, one active pilot experiment, washout, oscillation stop. | Interacting candidates and exact seven-day boundaries. |
| R2-4 duration calibration | CL-03: larger temporal holdout, scoped minimums, minimum effect, uncertainty, abort and confirmation rules. | Holdout length, MAE/bias/P90, bootstrap interval, worse-window rollback. |
| R2-5 substitution confounding | CL-02: observed swaps separated from explicit confirmed preferences; availability excluded. | Availability, user confirmation, reverse swap, safety text. |
| R2-6 RPE confounding | CL-04: hard missingness/context/comparability gates and within-app scale only. | Readiness, illness/stress/travel/interruption, missing context. |
| R2-7 expiry/rollback | Sections 5.4/7/8: central transactional read/apply gate and stale-draft rejection. | Exact expiry, cache, stale apply, crash and retry end to end. |
| R2-8 candidate hash | Section 5.4: `clhash.v1`, canonical JSON, full SHA-256, revisions and collision quarantine. | Retry stability, canonicalisation, evidence change and collision tests. |

### R3 finding traceability

| Finding | Plan response | Required verification |
|---|---|---|
| R3-1 bootstrap reproducibility | CL-03 and normative `specs/clboot-v1.json`: 12 holdouts/six weeks minimum, exact metrics/signs, week blocks, 10,000 counter-based SHA-256 replicates, intervals, degeneracy rejection and artifact digest. | No effect, exact 2-minute/10% boundaries, autocorrelation, same week, changing structure, insufficient holdouts, degeneracy and cross-host replay. |
| R3-2 hash canonicalisation | Section 5.4 and normative `specs/clhash-v1.json`: exact decimal, signed-zero, exponent, Unicode, temporal, enum, null, duplicate-key, limit and collision policies with digest test vectors. | Every valid/invalid vector and identical canonical bytes/digest across supported hosts. |

| Round | Result |
|---|---|
| PR #69 / version 0.1 | Merged without reviews or review comments; not accepted as independent technical approval. |
| Version 0.2-review-2 | R2-1..R2-8 received as a PR comment authored by the owner account, not as a Copilot review event. Verdict: implementation must not start. |
| Version 0.3-re-review | Round 3 resolved R2-1/2/3/5/6/7; R3-1 major and R3-2 minor remained open. Verdict: implementation must not start. |
| Version 0.4-re-review-2 | Round 4: R3-1 and R3-2 resolved; no R2 regression and no remaining blocker, major, or minor finding. Technically cleared for a separate user implementation decision. |
| Revised-plan re-review | **Complete** (round 4, PR comment `7862751301`). |
| Implementation review round 1 | **Four high-severity findings received** (inactive duration artifact acceptance, unbound revisions, stale verified snapshot caches, missing plan-content comparison). Fixes and manipulation regression tests implemented; `npm run check` green. |
| Implementation re-review | **Pending on the fix head**. Independent code re-review against both normative specifications and the R2 matrix, plus live user checks, are still required before activation. |
