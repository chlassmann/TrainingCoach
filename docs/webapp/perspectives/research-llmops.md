# Perspective: Research methods and LLMOps for the Training Coach web app

Author role: LLM-systems architect / research-methods lead. Date: 08.11.2026. Design only, no code.
Model names come from the 34-model LiteLLM list in `00-context.md`. Their relative speed and cost are my
assumptions and must be confirmed with the eval harness (section 4) and the LiteLLM price table.

## Principle: the LLM proposes, deterministic code decides
Hard rules stay in Apps Script code (ported `training_tools.py`): volume counting, week window Fri-Thu,
validate, dedup, load anchors per gym, readiness mapping, safety gate. The LLM only does language
and judgement: plan assembly from `plan_horizon`, substitutions, review prose, evidence synthesis.
Every LLM output is JSON, validated against a schema, then checked by code (for example volume
corridor, 60/75 min cap, `preferences.md` rules) before anything is written. Failure means one repair
retry, then fallback model, then a visible "could not generate" state and never a silent write.

## 1. Runtime agent set
All agents are stateless calls. The context is built by code from the Sheet: `preferences`, the
relevant plan_horizon slice, `last()` results, and the volume table. The LLM never reads the whole log.

| Agent | Purpose / trigger | Primary -> fallback | Tools (Apps Script functions, OpenAI-style) | Output contract |
|---|---|---|---|---|
| A1 Gym-floor assistant | Mid-session help: swap an exercise (machine busy), set-by-set weight adjustment, baseline on a new device. Trigger: user tap or short chat. Latency is critical (<5 s). | claude-haiku-5.5 -> gpt-5.4-mini -> mistral-small-2503 | `get_last(exercise,gym)`, `get_session_plan(date)`, `get_exercise_map(query)`, `get_preferences()`, `volume_so_far(date)`. Read-only. | `{action: "adjust_load"\|"swap"\|"note", exercise, sets:[{reps,weight,rir}], reason<=200 chars, calibration:bool}`. Client applies it only after a tap. |
| A2 Planner/Coach (daily plan) | Builds the day plan from the horizon, readiness, gym, time budget. Trigger: after the last log of a session (job) or on request. | claude-sonnet-5.5 -> gpt-5.4 -> claude-sonnet-4.6 | Same read tools as A1 plus `week_volume(date)`, `estimate_duration(plan)`. Writing only via `propose_plan`. | Plan JSON: rows with exercise, sets, rep range, target RIR, rest, note, frac_sets_by_group, est_min. Code recomputes volume and duration and rejects on mismatch. |
| A3 Log intake and validator | Turns pasted or free-text logs into rows. Forms are the default path; the LLM runs only for free text or a pasted mobile table. | claude-haiku-5.5 -> gpt-5.4-nano | `parse_candidates` only. `validate`, `append` and dedup stay code. | `{rows:[Log schema], warnings:[], needs_confirmation:[]}`. Code runs `validate`; the user confirms in a form before `append`. |
| A4 Weekly reviewer | Weekly review Fri-Thu, plan horizon roll-forward, body and nutrition trend. Trigger: Thursday evening or Friday morning trigger, async job. | claude-sonnet-5.5 -> claude-opus-4.8 (if quality gate fails) -> gpt-5.4 | `get_volume_table(weeks)`, `get_e1rm_trend(anchors)`, `get_readiness(weeks)`, `get_body_trend()`, `get_deload_signals()`, `get_plan_horizon()` | Review JSON: tables computed by code (the LLM only comments), `recommendations[]` with `type, target, rationale, needs_user_decision`, and `horizon_week_draft`. The draft is shown as a diff, and applying it needs a tap. |
| A5 Research agent | Monthly evidence review (section 3). Trigger: first weekly review of the month, started by the user. Long multi-step job. | Screening: claude-haiku-5.5. Synthesis: claude-opus-5.5 -> claude-sonnet-5.5 -> gpt-5.4-pro | `search_pubmed`, `fetch_abstracts`, `search_europepmc`, `crossref_lookup`, `web_search` (optional), `get_principles()`, `save_note` | Evidence report JSON (section 3). Writes only to Drive `research/` and the sheet `ChangeProposals`, never to `Principles`. |
| S Safety gate | `!` suffix or red-flag keywords in any free text. | **Code, not LLM** | n/a | Fixed decision table from CLAUDE.md principle 7. The LLM may only phrase the follow-up questions. It runs before A1/A2 and blocks plan generation and progression. |

Not used: embeddings (data volume is tiny), audio models, codex models. A fallback model is a different
vendor family where possible, so one provider outage does not take the app down.
Hard rule for A1: no new medical advice. Anything pain-related goes to S.

## 2. Calling LiteLLM from Apps Script
- **Transport.** `UrlFetchApp.fetch(url, {method:'post', contentType:'application/json', headers:{Authorization:'Bearer '+key}, muteHttpExceptions:true, payload})`.
  The key lives in Script Properties. The fetch timeout is not configurable (about 60 s observed, not documented, to verify). Keep each call
  under 25 s by capping `max_tokens` and setting `timeout` and `num_retries` on the LiteLLM side.
  Quotas change, so re-check the current limits in the Apps Script quota page: UrlFetch calls/day (20k consumer, 100k Workspace), 30 simultaneous fetches,
  6 min execution (Workspace may allow more). Our use is a few hundred calls per day at most.
- **No streaming.** `UrlFetchApp` returns the full body. The UI therefore shows a progress state instead of tokens. Design rules:
  short outputs (A1 <=300 tokens), JSON mode or tool-forced output, one call per step.
- **Sync vs async.** Sync (`google.script.run`) only for A1 and A3, budget about 8 s end to end, with a client-side fallback to a local rule-based suggestion when it times out.
  Everything else is async: the client writes a row in the tab `Jobs` (`job_id` = idempotent client ID, `agent`, `input_ref`, `status` queued/running/done/failed,
  `result_ref`, `attempts`, `created`). A time-driven trigger (1 min is the minimum; accept up to 1 min latency)
  claims queued jobs under `LockService`, runs one job per execution, and writes the result. The client polls `getJob(job_id)` every 3-5 s.
  For snappier jobs, the web app can also call `processNextJob()` itself right after enqueue, so the trigger is only the safety net.
  Long jobs (A5) are split into steps (search, screen, synthesize), each its own job with state in `Jobs` or Drive, so no step exceeds about 4 min.
- **Prompt caching.** Keep prompts as stable prefix (system prompt with principles, schema, preferences) plus variable suffix (today's data).
  Anthropic caching needs `cache_control` blocks, which LiteLLM passes through; confirm per model in LiteLLM and check cached-token counts in the usage response.
  The prefix must stay byte-identical, and the principles text is loaded from the `Principles` tab with a version hash.
  Short prefixes under the provider minimum will not cache, which is fine for A1.
- **Token budgets.** Per agent: `max_input_tokens` (context builder truncates oldest data first, never preferences), `max_tokens` output,
  max tool-loop iterations (A1: 3, A2: 5, A4: 8, A5: 12 per step), plus a daily and monthly EUR cap in `Config`. Exceeding a cap stops the call and shows why.
- **Tool loop.** The server-side loop runs in Apps Script: call, execute tool functions from a whitelist (no generic eval, arguments validated), append results, repeat.
  Tool results are size-limited (for example top 20 rows) and write tools are not exposed to the model, only `propose_*` that create a pending item.
- **Cost tab `LLMUsage`.** One row per call: ts, job_id, agent, model, fallback_used, prompt/cached/completion tokens, latency_ms, cost (from the LiteLLM response header
  `x-litellm-response-cost` or computed from the price table), schema_valid, repair_used, prompt_version. A summary row per day and month feeds budget checks.
- **Routing tab `ModelRouting`.** Columns: agent, role (primary/fallback1/fallback2), model, max_tokens, temperature, timeout_s, enabled, prompt_version.
  Changing a model is a sheet edit and needs no deploy. Fallback triggers: HTTP 429/5xx/timeout, invalid JSON after one repair, failed code checks twice.
  Optionally configure LiteLLM-side fallbacks too, but keep the Apps Script list authoritative because it knows schema failures.
- **Secrets and privacy.** Body data and training logs are personal health data. The LiteLLM proxy must have auth and rate limits. Send only the slices needed, no names.

## 3. Research approach: monthly evidence review, fully from mobile
Replaces the `WebSearch`-based step in CLAUDE.md ("Evidenz-Review (monatlich)"). Same topics: volume, frequency, deload, proximity to failure,
rest, muscle length, exercise selection, nutrition, plus the "not verified" items in `current_cycle.md` (for example the session cap source).
- **Sources and APIs.** PubMed E-utilities (`esearch` then `efetch`/`esummary`; about 3 requests/s without an API key, about 10/s with a free key, and
  an `email`/`tool` parameter is requested). Europe PMC REST (`/search`, no key, returns abstracts, preprint flags, open-access full text links).
  Crossref (DOI metadata, retractions via `update-to`, use the `mailto` polite pool). Optional Brave or Tavily through LiteLLM search or a tool, only for
  guidelines (ACSM position stands) and not for primary evidence. Verify these limits again at build time.
- **Search strategy.** Per topic a stored query (tab `ResearchQueries`), for example `(resistance training OR strength training) AND (hypertrophy) AND
  (systematic review OR meta-analysis OR randomized controlled trial) AND [topic terms]` with date filter since last review. Dedup by PMID/DOI against the tab `Evidence`.
- **Inclusion criteria.** Meta-analyses, systematic reviews, RCTs; resistance-trained or at least trained participants (untrained-only studies are marked
  "limited transfer"); outcomes: muscle thickness/CSA/lean mass, strength; duration >= 6 weeks; human adults. Exclude: animal, acute-only, pure untrained
  samples as sole basis, retracted papers (Crossref check), preprints (allowed as "preliminary", never alone a reason for change).
- **Pipeline.** (1) code runs searches and collects titles and abstracts; (2) Haiku screens against the criteria as JSON with a reason per paper;
  (3) Opus/Sonnet extracts per included paper: design, n, population, intervention, effect, limitations; (4) synthesis per topic compared with the current principle in `Principles`.
  The LLM sees only retrieved text and must cite PMID/DOI for every claim. Code rejects claims without a citation that exists in the retrieved set.
- **Evidence grading.** Simple, explicit grade per proposal: A = consistent meta-analysis(es) in trained subjects; B = meta-analysis with mixed or mostly untrained samples, or >= 2 RCTs in trained
  subjects; C = single RCT or preprint; D = expert consensus/mechanistic only. Also record effect direction, heterogeneity, and conflict with current principle.
  Default outcome is "no change needed" (as in CLAUDE.md).
- **Storage.** Report as markdown in Drive `research/YYYY-MM_evidence_review.md` (sources table, per-topic summary, proposals). Sheet tab `ChangeProposals`:
  id, date, principle_id, current_text, proposed_text, evidence_grade, sources (PMIDs/DOIs), rationale, status (proposed/approved/rejected/deferred), decided_on, decided_by, drive_link.
  Approved changes are appended to the change log tab (same fields as `current_cycle.md` Änderungsprotokoll: source, date, reason).
- **Approval gate.** Only status `approved`, set by an explicit tap in the app, copies `proposed_text` into `Principles` (new version, hash changes, caches invalidate)
  and queues the follow-up tasks (addendum or prompt text update, plan recalculation). Agents read only the `Principles` tab, never `ChangeProposals`, so a proposal cannot leak into plans.
  Mobile flow: notification row "Review ready" -> summary card -> per-proposal Approve/Reject/Defer with the sources one tap away.

## 4. Evaluation and regression
- **Golden cases from history.** Replay past weeks from `training_log.csv` (Fri-Thu windows) with the data as known on that day. Test sets in a `Golden` tab or Drive JSON:
  input snapshot + expected properties (not exact text). Cases to include: each Known pitfall in CLAUDE.md (duplicate append, decimal comma, Sets not numeric,
  week-window drift, gym-specific loads with KH/LH exception, deload without set reduction, new-device calibration, `!` safety gate, RDL the day after RDL).
- **Deterministic checks (cheap, run on every case):** JSON schema valid; weekly fractional volume inside 10-20; session <= 11 per group; estimated time within cap;
  `preferences.md` rules respected (for example side raises in supersets only with dumbbells); load progression equals the rule-based `progression` result from code
  within tolerance; no cardio/Hyrox exercises; anchor exercises unchanged; no progression after red flags.
- **LLM-as-judge (secondary, other model family than the agent):** coach quality rubric (clarity, justified substitutions, tone), run only on changed prompts. Judge scores are advisory.
- **Prompt regression.** Prompts live in a `Prompts` tab with `prompt_version`; every change runs the Golden set against primary and fallback models, writes a run row
  (pass rate, cost, latency) to `EvalRuns`, and must not drop below the previous pass rate. Production rows log `prompt_version` so a bad version can be rolled back by sheet edit.
  Eval runs are async jobs on the same queue, so the whole loop works from the phone; heavy offline eval can also run from a PC script against LiteLLM with the same Golden file.
- **Online monitoring.** `LLMUsage` shows schema failure rate, repair rate, fallback rate, latency p95, cost per week; thresholds raise a banner in the app. Model changes in `ModelRouting` run the Golden set first.
- **Research agent eval.** Fixed set of known papers for recall of screening (includes/excludes labelled by the owner once), plus a citation check that every claim maps to a retrieved PMID.

## Open questions
1. Workspace or consumer Google account (quotas, execution limit, trigger runtime)? Affects job design.
2. Does the LiteLLM proxy support search tools, caching pass-through and cost headers? Needed for 2 and 3.
3. Budget per month in EUR for LLM calls (sets routing, Opus use).
4. Acceptable latency for A1 on poor reception; is a purely rule-based offline fallback enough?
