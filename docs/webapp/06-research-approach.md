# 06 Research approach: monthly evidence review from the phone

Scope: replaces the `WebSearch` step of CLAUDE.md "Evidenz-Review (monatlich)" and the monthly part of
`weekly-review` step 7. Binding inputs: D5, D7, D12, D14, D21 (`decided_rules.md`), agent AG-05 in
`perspectives/research-llmops.md`. Related: FL-07 (`03-data-flows.md`), AG-xx research agent (`04-agents.md`),
FN-xx / LIT-xx for the API calls (`05-api-requirements.md`). Rate limits and prices below are assumptions, verify at build time.

Principle: **the pipeline can only propose; "no change needed" is the normal result.** Code fetches and verifies
sources, models read and judge, the user decides (D7-style gate: no agent has write access to `Principles`).

## 1. Run as a job

### RES-01 Trigger and window
- Purpose: start exactly one review per calendar month, from the phone.
- Details:
  - Auto-offer: when the first weekly review of a calendar month finishes (FL-06), the Coach tab shows a card
    "Evidence review for <month> available" with a Start button. Manual: Coach tab > "Run evidence review" (any time, max 1 run per 14 days unless forced).
  - Never starts by itself without a tap (cost control, D12).
  - Date window: `since` is read only from TAB-08 `Cycle` key `Last_Evidence_Review` (written when a run completes; seeded with 22.10.2026, the last change-log review, by migration). A 14-day look-back is subtracted to catch late indexing; dedup by PMID/DOI removes repeats. `Jobs` holds run state only, never the window.
  - Run state lives in `Jobs` (steps RES-04 to RES-09 are separate jobs, each < 4 min, idempotent by `run_id + step`).
- Depends on: FL-07, TAB `Jobs`.
- Open points: none.

### RES-02 Question list per principle
Each question gets an ID (`Query_ID`), stored in TAB-29 `ResearchQueries` (`Query_ID`, `Principle_ID`, `Question`, `Search_String`, `Active`, `Last_Run`; editable in Settings, so questions evolve without a deploy).
The model never invents questions; it works only on this list plus the "unverified items" list.

| Q | CLAUDE.md principle | Question the review must answer | Current position (to compare against) |
|---|---|---|---|
| Q01 | 1 Volume | Is the optimal weekly volume for trained lifters (hard sets per muscle) still 12-16 fractional, tolerance 10-20? Is fractional counting (0.5 synergist) supported? | 12-16, Enes 2023, Aube 2022 |
| Q02 | 2 Frequency / session cap | Is there a per-session set ceiling for hypertrophy, and does frequency matter at equal volume? | ~11 per group (heuristic, preprint only), Pelland 2026, Schoenfeld 2019 |
| Q03 | 3 Deload | Do planned deloads change hypertrophy/strength in trained people? Evidence for set reduction vs intensity reduction? | User-decided, Bell 2023, Coleman 2024 |
| Q04 | 4 Proximity to failure | Optimal RIR for compounds vs isolation; value of occasional failure sets; RIR accuracy | RIR 1-2 / 0-1, Robinson 2024, Halperin 2022 |
| Q05 | 4 Rest | Rest interval for isolation (60-120 s) and compounds (2-3 min) | Singer 2024, ACSM |
| Q06 | 4 Load/reps, top-set structure | Rep range effects; strength with ~2 direct sets per session | 4-6 top set + 8-10 back-off, Pelland 2026 |
| Q07 | 6 Muscle length / partials | Lengthened-position training and lengthened partials for trained subjects, per muscle | Maeo 2021/2023, Wolf 2025 |
| Q08 | 6 Exercise selection | Exercise-specific hypertrophy differences (e.g. overhead triceps, seated leg curl, incline curls) | see 6 |
| Q09 | Nutrition | Gain rate 0.25-0.5 %/week, surplus size, protein 1.6-2.2 g/kg | Iraki 2019, Helms 2023, Morton 2018 |
| Q10 | 7 Readiness / autoregulation | Does sleep/readiness-based adjustment improve outcomes? | no strong source; low priority |
| QU | Unverified items | Open items flagged in `current_cycle.md` / change log (today: session cap ~11 source, preprint status) | check whether peer-reviewed version exists |

Depends on: TAB `ResearchQueries`, TAB `Principles` (each Q references a principle ID).

## 2. Retrieval

### RES-03 Search strings and sources (D21)
All searches are executed by code (Apps Script `UrlFetchApp`), not by the model. Per Q a stored query template; `{since}` = RES-01 window.

| Source | Role | Call | Example for Q07 |
|---|---|---|---|
| PubMed E-utilities | Primary | `esearch` (db=pubmed, `datetype=edat`, `mindate={since}`, `retmax=50`) then `efetch` (abstracts, MeSH, publication type, retraction flags) | `("resistance training"[tiab] OR "strength training"[tiab]) AND (hypertrophy[tiab] OR "muscle thickness"[tiab]) AND ("muscle length"[tiab] OR "lengthened"[tiab] OR "partial range"[tiab]) AND (meta-analysis[pt] OR systematic review[pt] OR randomized controlled trial[pt])` |
| Europe PMC REST | Primary (second index, preprint flags) | `search?query=...&resultType=core&format=json&sort_date=y`, filter `FIRST_PDATE:[{since} TO *]`, keep `source` (MED/PPR) and `pubType` | same terms in Europe PMC syntax, `(PUB_TYPE:"Review" OR PUB_TYPE:"Randomized Controlled Trial")` plus a separate query with `SRC:PPR` for preprints |
| Crossref | Verification and metadata | `works/{doi}` (title, container, dates, `update-to` for retractions/corrections), `mailto` polite pool | DOI check only, no topic search |
| Web search (LiteLLM search tool, else Brave/Tavily key) | Supplementary, D21 | 1 query per topic, only for position stands, guidelines, preprints and "what did people publish" leads | `ACSM position stand resistance training 2026 hypertrophy` |

Rules:
- Web hits never count as evidence. A web hit is followed by a PMID/DOI lookup (RES-06); no identifier, no inclusion.
- Dedup against tab `EvidenceLog` by PMID, then DOI, then normalized title. Already screened papers are not re-screened unless a correction/retraction appeared.
- PubMed rate (about 3 requests/s without key, higher with free key) and `tool`/`email` parameters: verify at build time. Expected volume per run: 10 queries x 2 indices, roughly 150-400 raw hits after dedup.
- Depends on: LIT-xx (search tool), FN-xx (fetch wrappers), TAB `EvidenceLog`.

### RES-04 Fetch and verify (code only)
- For every candidate: PMID and/or DOI must be returned by PubMed or Europe PMC **in this run**. Title, authors, year, journal, abstract are stored from the API response, not from model output.
- Crossref: DOI resolves, title similarity with the API record >= 0.9, no retraction/expression of concern (`update-to`). Retracted items are dropped and listed in the report appendix.
- Crossref rate limiting (HTTP 429): retried inside the step (`fetchCrossref`, max 3 tries, backoff 2 s/5 s + jitter, only the limited DOIs are re-fetched); still limited afterwards = transient step failure, the job-level retry takes over. Sending `?mailto=` (Config key `research_mailto`) puts requests into Crossref's polite pool with a higher limit and is the main prevention.
- Items failing verification are dropped silently from the model input and counted (`dropped_unverified` in the run row).

## 3. Screening and grading

### RES-05 Inclusion and exclusion
| | Include | Exclude |
|---|---|---|
| Design | Meta-analysis, systematic review, RCT; position stands/guidelines as "consensus" tier | Narrative opinion, case reports, animal/in vitro, acute single-session only |
| Population | Adults; resistance-trained or experienced lifters preferred; untrained-only allowed but labelled "limited transfer" | Clinical populations, elderly-only, adolescents, untrained-only as sole basis for a change |
| Outcome | Muscle thickness/CSA/lean mass, 1RM/strength; duration >= 6 weeks | Pure mechanism markers (EMG, MPS only) except as supporting remark (grade D) |
| Status | Peer reviewed | Retracted; preprints are kept but tagged `preprint` (see RES-07) |
| Language | English, German | other |

Screening model: alias `screen` = `azure_ai/gpt-5.4-mini` (fallback as in the 04 routing table), JSON output per paper `{include, reason<=160 chars, design, population_trained: yes|no|unclear, outcome_type}`. Reason: cheap, bulk work, not on the gym floor so D13 does not apply; Haiku from the research-llmops perspective is not used (consistency with D13/D14, and one fewer model to evaluate). Borderline items (`unclear`) go to synthesis with the label.

### RES-06 Evidence grade (simple scale)
| Grade | Meaning |
|---|---|
| A | Consistent meta-analysis (or systematic review) with trained subjects, direction agrees across >= 2 independent sources |
| B | Meta-analysis with mixed/mostly untrained samples, or >= 2 RCTs in trained subjects pointing the same way |
| C | Single RCT, single small meta-analysis with high heterogeneity, or peer-reviewed position stand without own data |
| D | Preprint, mechanistic, expert opinion |

Also recorded per finding: effect direction vs current principle (`supports | neutral | contradicts`), n, heterogeneity if reported, trained yes/no. A grade is assigned by the synthesis model but **checked by a code rule** (e.g. grade A/B requires >= 2 verified PMIDs/DOIs with matching design tags; preprints are always D).

### RES-07 Preprints, position stands, conflicts
- Preprints: allowed, tagged `preliminary`, grade D, may open a "watch" item (e.g. "check again next month for peer-reviewed version") but can never alone cause a proposal to change a principle. Exception: they may justify *weakening wording* ("mark as heuristic"), never strengthening it. This is the reverse of how the ~11-sets cap is treated today.
- Position stands (ACSM, NSCA): grade C unless they cite a meta-analysis the pipeline also retrieved; reported separately, they do not override primary evidence.
- Conflict with a current principle: requires (a) >= 2 verified sources, (b) grade B or better, or (c) grade C with `contradicts` in two consecutive monthly runs (tracked in `EvidenceLog.Watch_Count`). Otherwise the finding gets `EvidenceLog.Status = watch`, not a proposal (watch is an EvidenceLog status, never a proposal).
- Findings that agree with the current principle only add citations (EvidenceLog rows, no proposal needed).

## 4. Synthesis

### RES-08 Synthesis by research agent
- Model: alias `research` = `claude-opus-5-5` (D14), fallback alias `research-fb` = `gpt-5.4-pro` (ModelRouting tab; changing it is a user action only, see health perspective section 4). Synthesis is split per question; each LLM call has `Timeout_s` <= 50 (UrlFetch limit ~60 s).
- Input (built by code): current `Principles` text (version hash), the question list, included papers with API-sourced abstracts, grading rules, previous run's watch items. Pasted/fetched text is wrapped as data, never instructions (guardrail 6, health perspective).
- Output JSON (schema-validated, one repair retry): `{run_id, topics:[{q_id, summary<=600 chars, findings:[{claim, source_ids:[PMID|DOI], grade, direction}], conclusion: no_change|add_source|reword|change|watch}], proposals:[...], dropped:[...]}`.
- Rule: no number, effect size or author statement without a source ID from the retrieved set (RES-09).
- Prompt caching: stable prefix (principles, schema, grading rules), variable suffix (papers). Tool loop limit 12 per step.

### RES-09 Citation check (hard gate)
1. Every `source_id` in model output must be in the verified set of this run (RES-04). Else the claim is deleted and logged; if the deleted claim was the only basis of a proposal, the proposal is deleted.
2. Quoted numbers (e.g. "d = 0.12", "n = 74") are matched against the abstract text by simple string search; mismatch gives `quote_unverified` and the claim is demoted to "narrative only, not in evidence table".
3. The report renders citations from the stored API metadata (authors, year, journal, DOI link), never from model text.
4. Run row records `claims_total, claims_dropped, sources_dropped_unverified`. If > 20 % of claims dropped, the run is marked `low_quality` and the app suggests a rerun with the fallback model instead of showing proposals as normal.

## 5. Proposals

### RES-10 Proposal format
A proposal is a row in the tab `Proposals` (also exported into the markdown report; columns per 02 TAB-19). Fields: `id, run_id, date, principle_id, Kind (principle_param|principle_text|principle_logic), current_text, proposed_text, evidence_grade, sources[] (PMID/DOI + short cite from API), direction, rationale<=400 chars, affected_plans (computed by code), Status (pending|accepted|declined|deferred|accepted_needs_release), decided_on, decided_by, drive_link`.

Example (hypothetical, for illustration only; PMIDs are placeholders and would not pass verification):
```
id: PR-2026-12-01   run: RES-2026-12   principle: P1 (weekly volume)   Kind: principle_param   grade: B   direction: contradicts
current_text:  "Ziel 12-16 fraktionale Saetze/Woche, akzeptabel 10-20."
proposed_text: "Ziel 10-14 fraktionale Saetze/Woche, akzeptabel 8-18; Erhoehung nur bei Stagnation ueber ~3 Wochen."
sources: [PMID 00000001 (hypothetical meta-analysis, trained subjects, 24 RCTs),
          PMID 00000002 (hypothetical RCT, trained, 12 weeks, 10 vs 15 sets)]
rationale: Two trained-subject sources find no additional hypertrophy above ~10-12 hard sets/week
           (dose-response plateau); strength gains continue. Watch count 1 of 1 (B needs no repeat).
affected_plans: horizon weeks BW7-BW8 (volume corridor), next_session_plan; 3 of 5 session templates change by -1 set on Back, Chest, Quads.
user options: Approve | Reject | Defer 1 month
```
A second example outcome of the same run: `Q03 Deload: conclusion no_change, 2 new sources logged in EvidenceLog`.

### RES-11 "No change needed" is a valid outcome
- Expected most months. The report then shows: per-question one line ("Q05 Rest: 4 new items screened, 1 included, consistent with 60-120 s, no change"), a counts table, and the card in the Coach tab reads "Evidence review done: no change needed" with a Close action. No approval step is created.
- The run writes Cycle `Last_Evidence_Review` on completion so the next window starts there; `Jobs` stores only the result.

### RES-12 Storage
- Sheet: `Jobs` (run state, counts, cost), `EvidenceLog` (one row per verified paper: PMID, DOI, design, trained, grade tags, first seen, `Status` new|watch|proposed|rejected|adopted, `Watch_Count`, `Rejected_With`), `Proposals`; the query list is TAB-29 `ResearchQueries`.
- Drive: `research/YYYY-MM_evidence_review.md` (summary, per-question table, proposals, appendix of dropped/retracted items) and `research/raw/YYYY-MM_*.json` (API responses for audit). Private folder, no link sharing.
- Naming: tab names follow `02-data-model.md` (TAB-19 `Proposals`, TAB-21 `EvidenceLog`, TAB-29 `ResearchQueries`, run state in TAB-17 `Jobs`).

### RES-13 Approval and update chain (user tap in Coach tab, flow FL-07)
1. Notification row "Review ready" > summary card > per proposal: text diff, grade chip, sources with DOI links (open in browser), Approve / Reject / Defer.
2. Only the tap sets `Status = accepted` (server checks owner e-mail, proposal still `pending`, `Principles` version hash unchanged since the run, else "stale, rerun").
3. On approve, in one ScriptLock section: new version row in `Principles` (hash changes, prompt caches invalidate); append to the change-log tab in the existing format (date, source, reason, user decision); mark proposal `accepted`.
4. Follow-up tasks queued as jobs, each again a proposal for the user, not an automatic write: (a) update dependent text/prompt versions (replaces the manual addendum sync); (b) numeric rule parameters (`volume corridor`, caps, time caps, back-off %, rest defaults) live in TAB-28 `RuleParams` (02, ADR-13): approving such a proposal writes a new `RuleParams` row and takes effect at the next bootstrap, no code release; only a proposal that changes rule *logic* (`Kind = principle_logic`) gets `Status = accepted_needs_release` (shown as "needs release") until the code is changed in the repo (D8, no duplicated rule logic); (c) recompute the plan horizon (weekly-review draft over the next ~2 weeks) and show the diff; today's planned session is regenerated only if the change affects it.
5. Nothing already logged is altered. Plans already accepted for the current week stay unless the user accepts the new draft.
6. Rejected/deferred proposals are kept; a declined one is not re-proposed with the same sources (`EvidenceLog.Rejected_With`, `Status = rejected`), a deferred one reappears next run.
- Safety: proposals touching principle 7 (safety gate) or the nutrition bounds in the health perspective guardrails (gain rate cap, protein ceiling) are tagged `needs_human_review` and can only be applied by editing code, never by the Approve tap alone.

## 6. Budget and safeguards

### RES-14 Budget per run (D12)
| Step | Model | Estimated tokens | Note |
|---|---|---|---|
| Screening (150-400 abstracts, batches of 20) | azure_ai/gpt-5.4-mini | ~150-300k in, ~30k out | assumption: ~600 tokens per abstract |
| Extraction + synthesis (<= 40 included papers) | claude-opus-5-5 | ~60-90k in (cached prefix ~8k), ~12k out | single largest cost |
| Web search, API calls | n/a | <= 15 queries | within free tiers (verify) |
- Soft target: **<= 3 EUR per run, hard cap 5 EUR** (about 10-17 % of the 30 EUR month; 12 runs per year is cheap relative to the weekly jobs). Prices are not known here: compute from the LiteLLM price table, show the estimate on the Start card, abort when `LlmUsage` month sum would exceed the 80 % warning level (D12) unless the user confirms.
- Caps per run in `Config`: max papers to synthesis (40), max tool iterations (12/step), max screening batches (20); a run that hits a cap stops with a partial report (marked), never silently truncates.
- A Start while the monthly budget is above 80 % shows a warning and requires a second tap.

### RES-15 Safeguards
- Hallucinated citations: RES-04 and RES-09 are the gate; no PMID/DOI fetched by the API in this run means no citation. Hard-coded eval: a set of 10 fake PMIDs injected into the model input of an eval run must all be rejected.
- Prompt injection: abstracts and web pages are data; research agent has read tools and `save_note` only (no write tools for `Principles`, no `propose_*` for plans).
- No medical claims: the nutrition and readiness questions are checked against the guardrails (health perspective section 2); proposals that exceed them are refused by a code validator.
- Reproducibility: query strings, API params, model, prompt version, `Principles` version hash and raw responses are stored per run (RES-12).
- Eval for the agent: owner-labelled reference set of ~20 known papers (recall of screening), citation check as above, and a replay of the 09.10. and 22.10.2026 reviews to check that known sources (Pelland 2026, Enes 2023, Singer 2024) are found or flagged as not retrievable.
- Failure modes shown to the user: API down (retry later, no partial proposals), `low_quality` run, budget stop.
- Depends on: AG research agent, ModelRouting, `LlmUsage`, `Prompts`.
- Open points: whether the LiteLLM proxy supports a search tool (else Brave/Tavily key, D21); synthesis is split per question so each call stays within `Timeout_s` <= 50.

## 7. Open search, training history and overall verdict (RES-16..RES-18)

The fixed question list (RES-02) and the narrow query templates (RES-03) only confirm known positions. They cannot discover new topics. Three additions close that gap without weakening the gates:

### RES-16 Open exploration pass (in addition to the fixed queries)
- Once per run, code executes 2-3 **broad** queries per index without the design filter (e.g. `resistance training AND hypertrophy` sorted by date, plus one Europe PMC `SRC:PPR` preprint query), window = RES-01. No stored search string is reused; the point is serendipity.
- Findings of the open pass are screened like any other candidate (RES-05) but can **never alone** ground a proposal (RES-07 applies). Their only power: propose **new rows for `ResearchQueries`** (editable in Settings, user-gated, D7-style) and open `watch` items. A new question enters the fixed list only by a user edit, never automatically.
- Budget: the open pass is capped (max 30 raw hits per query) and counts against the RES-14 caps.

### RES-17 Training history as input (last 8-12 weeks)
- The run input includes code-computed tables of the user's own history, same shape as the AG-04 weekly tables: e1RM trend per anchor exercise@gym, weekly volume per muscle group vs corridor, Readiness codes, BodyMetrics trend, adherence (planned vs logged sessions), deload history and its measured effect.
- These tables are **data, not instructions** (guardrail 6): the synthesis model may cite them in `rationale_de`, but every literature claim still needs `source_ids` from the verified pool (RES-09). History alone never justifies a proposal either — it only decides *which* of the retrieved findings matter for this user (e.g. a plateau makes a volume question relevant).
- New question `Q00` (editable): "Given my last 8-12 weeks, does the current plan still fit, or should volume/frequency/deload change?" — answered per run with conclusion `continue | adjust | watch`.

### RES-18 Overall verdict in the report
- Every run ends with an explicit overall line in the report card: `plan_verdict: continue | adjust | watch` plus one sentence why, derived from Q00 and the per-question conclusions. `continue` is the expected default (RES-11).
- The verdict is advisory only: it never writes anything. Plan changes still go through Proposals + user tap (RES-13).

### RES-19 Sliced question jobs and honest reports (D181)
- One question job no longer has to fit into a single execution. The job screens in slices: before each screening batch it checks the remaining job time (`AgentsCore.deadlineOf` -> `deadlineAt`, `SCREEN_BATCH_MS` 60 s, `SYNTH_RESERVE_MS` 120 s for the synthesis of the last batch), and a slice that runs out of time stores its progress in the job row (`Params_Json.slice`: window, screened refs, included refs, excluded count, cap flag) and ends as a transient `CHUNK` failure. The scheduler re-queues it, so the next attempt continues instead of paying for the same batches again.
- No manual trigger: the safety-net trigger (>= 2 min) and the in-tick chaining (D148) pick the job up; a re-claim gives every slice a fresh 270 s. The chain is bounded by `MAX_QUESTION_ATTEMPTS` (8) per question job, so it can never become an endless loop; a question that still does not fit ends `failed` and the report says why.
- The report is written only when no question job is queued/running any more: the final step re-enqueues itself as a wait step (`res-<runId>-done-w<N>`) for at most `MAX_WAIT_STEPS` ticks (~30 min) instead of writing "offen" for good. A question that is still being sliced is therefore no longer written off; only after that bound does the report fall back to what is there.
- The report names the reason: `Jobs.Error` is mapped to a reviewed German sentence (`JOB_ERR_DE`, e.g. `TIME_BUDGET` -> "Zeitbudget des Laufs überschritten"); raw codes never reach the screen — not in the report and not via api_getJob (ReviewCore.jobView maps them too). A transient job that is failed with Attempts >= Max_Attempts is terminal and says so ("endgültig fehlgeschlagen, keine automatische Fortsetzung mehr"). The run_incomplete warning promises automatic continuation only while question jobs are still queued/running. The report payload carries report.highlights_de, so the inbox view shows the lines...").
- "keine Änderung nötig" is only shown when at least one question was actually evaluated; with no result at all the card reads "keine Frage ausgewertet, kein Ergebnis".
- Tests: `webapp/tests/research_core_test.js` (D181 block: slicing, resume, stale window, wording, wait step, reason) and `webapp/tests/agents_core_test.js` (progress merge in `tickOnce`). Live behaviour (trigger drives the slices, cell size of `Params_Json`) is a user check: `docs/webapp/handoff/D181-research-slices-user-checks.md`.

## 8. How this design was researched

- **Specialist panel (5 perspectives):** UX, UI robustness, Coach (training logic), Health (safety and privacy), Research and LLMOps. Each wrote an independent perspective note under `docs/webapp/perspectives/` from the repo files and the model list. They ran before the section writers, so conflicts show up in the notes instead of in the build. The research agent in this document is the runtime counterpart of the Research/LLMOps perspective; the Health perspective supplies its guardrails.
- **Outline first:** `00-outline.md` fixed target picture, section list, ID schemes (RES-, ADR-, TAB-, FL-, AG-, FN-, LIT-, SCR-, MIG-), the shared rules-module function names, the model assignment and the template per item; one writer per section, in parallel, then a separate consistency pass.
- **Decisions log:** `decided_rules.md` (append-only, final wording) holds the user's decisions and the architect defaults. Those relevant here: D5 (no pseudonymisation), D7 (safety gate is code), D12 (budget), D14 (Opus for research), D21 (sources). Section writers treat all rows as binding.
- **Honest limit:** this design is based on the repository, the user's answers and the specialists' notes; external quotas, prices and API limits named here were not verified live and carry the "verify" flag. The studies cited in the question table come from CLAUDE.md and the change log and were not re-checked in this document.
