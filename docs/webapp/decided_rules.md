# Decided rules: web-app architecture (final wording, append-only)

| # | Date | Decision |
|---|---|---|
| D1 | 08.11.2026 | LLM access via self-hosted LiteLLM proxy, public HTTPS, hosted in the EU. |
| D2 | 08.11.2026 | Single user only (owner). Web app executes as owner, access "only myself". |
| D3 | 08.11.2026 | Online-first: saves and updates asap (weight adaptation, baseline). Pre-load at session start + local write queue only as a buffer for poor reception. |
| D4 | 08.11.2026 | This round delivers design package + migration plan, no implementation code. |
| D5 | 08.11.2026 | Data privacy is no major concern (user). Free text (notes, chat, pain description) may go to LiteLLM; no pseudonymisation layer required. Provider retention/training terms: not relevant for now. |
| D6 | 08.11.2026 | Photos are not sent to any model for now (not in scope). |
| D7 | 08.11.2026 | Safety gate = code. Red flags and musculoskeletal warning signs are decided by fixed rules/texts; the LLM is reachable only on the "no warning signs → pain-free variant" branch and can never lift a block. |
| D8 | 08.11.2026 | One shared pure-JS rules module (volume, last load, progression, top-set/back-off, readiness, time estimate, deload, e1RM), built into both `.gs` (server) and an `include()`-able script (client), and tested in Node. No duplicated rule logic. |
| D9 | 08.11.2026 | Logging granularity becomes one row per set; legacy per-exercise rows stay readable via a `Granularity` flag (no invented per-set RIR). |
| D10 | 08.11.2026 | Defaults set by architect: stored `Equipment_Type` per exercise, `Week_Override` field for manual rebookings, time estimate calibrated from logged `Session_Min`. |
| D11 | 08.11.2026 | Google account is a private (consumer) account → consumer Apps Script quotas apply (verify on the current quota page). |
| D12 | 08.11.2026 | LLM budget < 30 EUR/month, enforced by a LiteLLM virtual-key budget plus a cost tab with a soft warning at 80 %. |
| D13 | 08.11.2026 | No Haiku on the gym floor (user: poor results in the past). Gym-floor assistant + log parsing: `mistral-medium-2505` primary, `gpt-5.4-mini` fallback; eval compares against `mistral-small-2503` (latency) and `mistral-large-3` (quality) before go-live. |
| D14 | 08.11.2026 | Planning (daily plan, horizon update, first draft of proposals) runs on Mistral (`mistral-large-3`) in the initial round. `claude-sonnet-5.5` is used only for review tasks (weekly review, check of Mistral plan drafts). Research synthesis stays `claude-opus-5.5`. |
| D15 | 08.11.2026 | Scope: Session runner (SCR-04) and its flows. Weight is a free-text field (numeric keyboard by default, ± steppers stay as shortcut). Accepts decimal comma and non-numeric values (e.g. "Stufe 7", "KG"); parsed to a number where possible, raw text kept, unparsed values flagged for progression/volume, never rejected. |
| D16 | 08.11.2026 | Scope: SCR-04. No equipment hint text like "(Langhantel: nie neu)"; the KH/LH rule is applied silently by the rules module. |
| D17 | 08.11.2026 | Scope: SCR-04 header. No connectivity indicator ("online/schwach/offline") and no session elapsed/budget timing bar. Rest timer stays. Save state is only shown when something is unsaved (per-set dot + "N offen" chip appears only then). |
| D18 | 08.11.2026 | Scope: SCR-04 + data model. User can skip or add sets and skip, reorder or add exercises during a session; skipped items are logged as skipped (not as missing), added items as unplanned. |
| D19 | 08.11.2026 | Scope: SCR-04 + data model + agents. New exercises can be entered as free text. Stored as typed; matching to the exercise map (embeddings + user confirm) happens afterwards; until mapped, the exercise is flagged "unmapped" and excluded from volume with a visible hint in Woche. |
| D20 | 08.11.2026 | Target device: Android, Google Pixel, Chrome. Local write queue in localStorage of the HtmlService iframe; persistence still verified by a short spike (write, close app, reopen next day) before build. |
| D21 | 08.11.2026 | Research sources: all reasonable ones combined. Primary: PubMed E-utilities and Europe PMC (study search, abstracts), Crossref (metadata/DOI). Supplementary: LiteLLM web search where the proxy supports it, else a Brave or Tavily key as tool (for preprints, position stands, guidelines). Web hits never count as evidence on their own; they lead to a primary source. |
| D22 | 08.11.2026 | Negative dip weights in the legacy log mean assisted dips (assistance in kg). Import as Weight_Kg negative with Equipment note "assisted"; e1RM/progression treat them as assisted load. |
| D23 | 08.11.2026 | Legacy rows without Gym (Oct 2026): no backfill, import with Gym empty and ignore them for gym-specific last-load/progression. |
| D24 | 08.11.2026 | Parallel run = 3 training days (not 2 weeks). App is the only logging path; one-way export to the legacy CSV shape during that window. |
| D25 | 08.11.2026 | Architect default after review (user may override). Clarifies D23: rows without Gym are mostly Jun–Sep 2026 plus 19 Oct rows. The exclusion applies only to gym-bound exercises (machine/cable). Dumbbell, barbell and bodyweight rows without Gym always count for last load and progression. |
| D26 | 08.11.2026 | Architect default after review. Exercises are matched to the catalogue by exact alias only (tab ExerciseAlias). The keywords in `exercise_map.csv` are used once at import to create one alias per legacy name. |
| D27 | 08.11.2026 | Architect default after review. All numeric rule parameters live only in RuleParams. Calves and any other user-capped group are checked only against the cap, with no lower bound. |
| D28 | 08.11.2026 | Architect default after review. Assisted (negative) loads: no e1RM; back-offs keep the top-set assistance; progression lowers the assistance by 2,5 kg. A bare "-" is empty. |
| D29 | 08.11.2026 | Architect default after review. At 100 % of the LLM budget every model call is blocked, including the gym floor. The app runs on code only (rules, catalogue swap list, safety gate). |
| D30 | 08.11.2026 | Architect default after review. Body photos are out of scope: no upload, no Drive folder. |
| D31 | 08.11.2026 | Architect default after review, implements the user rule of 06.11.2026. The duration and session-RPE prompt opens when the last set of the last exercise becomes active, and can be skipped. |
| D32 | 08.11.2026 | User: body data and calorie/protein intake may also arrive as **screenshots** (e.g. scale app, nutrition tracker). A Mistral vision model extracts the values (OCR plus structuring). Default `mistral-medium-2505` with fallback `mistral-small-2503`; a dedicated `mistral-ocr` model is not in the LiteLLM package (open: add it). The extracted values only prefill the Körper form; the user confirms before anything is written. These screenshots are an exception to D6/D30, which still apply to body (physique) photos. |
| D33 | 08.11.2026 | User: **the app is in German.** This covers all UI text, error and safety messages, and everything the LLM shows the user (coach chat, plans, proposals, review texts, swap suggestions). Display uses decimal comma and dates in TT.MM.JJJJ. Storage stays ISO, and design docs stay English. Every prompt asks for German output. Internal enum values and IDs stay English. |
