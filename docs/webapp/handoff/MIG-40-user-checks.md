# MIG-40 user checks (LLM gateway), stand 11.11.2026

Agent-side "done" = Node tests only (`npm run check`, `python -I -m unittest discover -s migration/tests`). Nothing ran in Apps Script, no real proxy call was made by the agent.
The proxy exists and was reachable on 08.11.2026 (spikes.md MIG-02); budget, timeout and Claude/large models were never tested against it.

1. `python -I migration/make_model_routing.py` -> `migration/out/ModelRouting.csv` (the script prints the row count and the list of pending rows). Upload it to a Drive folder as `ModelRouting.csv`, set `IMPORT_FOLDER_ID` in `webapp/schema/importCsv.js` (kit: `Code.gs`), run `importRoutingDryRun`, then `importRoutingApply` twice (second run must report 0 new rows). ModelRouting is not in the general import order, so only the routing functions load it. Import never updates existing keys.
2. Sheet `Config`: add the row `usd_eur` (USD to EUR rate, e.g. 0,92). Without it the proxy cost header is ignored and the price table is used.
3. Script properties: `LITELLM_BASE_URL` (no trailing path) and `LITELLM_KEY` (the dedicated virtual key). Never in a Sheet or file.
4. `node build.mjs`, `npx @google/clasp push -f` from `webapp/`.
5. Editor: run `llmLog`. Expect one JSON line per distinct alias with `ok:true`; note any `ok:false` code. `LlmUsage` gets one row per call; `Cost_EUR` > 0 (0 means the model is unpriced in both header and table).
6. Editor: run `llmFallbackLog`. The AG-01 primary is simulated as down (503, no real call to it); expect `fallbackUsed:true` and rows `[primary, error, false]` x3 then `[azure_ai/gpt-5.4-mini, ok, true]` (~3 s of backoff).
7. Editor: run `llmBudgetLog`; `usdEurConfigured` must be true.
8. Open, not testable by the agent: (a) does the proxy honour `timeout` 6 s; (b) the budget-exhausted response body of a small-budget key (the classifier matches the word "budget" in the body of 429/400/401/403: confirm with a limited key); (c) the real prices for the pending rows; (d) whether `azure_ai/gpt-5.4-mini` still reports cost 0.0.

## Review findings (code-review high)
All 10 fixed (11.11.2026): LlmUsage typed columns, 408 = timeout, decimal comma in Config, usage-write failure no longer discards a billed answer, blank lease = expired, Jobs.Rev, usage write under the script lock, schema validator (minimum/maximum/minItems/maxItems/minLength/maxLength/const/anyOf; other keywords are rejected as unsupported), `JobsCore.holdsLease` (MIG-41 adapter must call it under lock before complete/fail), empty 200 is retried/falls back.
Not verifiable here (Apps Script only): whether `ApiLlm_writeUsage_` may be called while the same execution already holds the script lock; check when MIG-41 wires the first job.
