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
