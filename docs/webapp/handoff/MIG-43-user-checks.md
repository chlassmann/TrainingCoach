# MIG-43 user checks: AG-09 on a direct Gemini key (D84, supersedes the LiteLLM `ocr`/`ocr-fb` aliases)

Nothing here was run by the agent. The code side (gateway `Provider` column) is tested offline only. Decision: `docs/webapp/decided_rules.md` D84.

## 1. Gemini key
Create an API key in Google AI Studio and set a **spend cap on the key/project** there: the app-side 30 EUR budget only counts what the price table books.
Apps Script editor -> Project settings -> Script properties: add `GEMINI_KEY` = the key. Optional `GEMINI_BASE_URL` (default `https://generativelanguage.googleapis.com/v1beta`; if set it must end in `/v1beta`, an old value ending in `/openai` gives 404). Never paste the key into chat or the sheet.

## 2. Live sheet tab `ModelRouting` (import never updates existing rows, add by hand)
1. Add a column `Provider` before `Rev` (position does not matter to the code; `Rev` stays last by convention).
2. Rows for AG-09 (both `Active=TRUE`, `Provider=gemini`, `Timeout_s 50`, `Max_Tokens 1500`, `Temperature 0`, `Rev 1`):
   - `Order 1`, `Alias` and `Model` = `gemini-3.6-flash`
   - `Order 2`, `Alias` and `Model` = `gemini-3.5-flash-lite`
3. Set `Active=FALSE` on any old AG-09 Mistral rows (`mistral-medium-3`, `mistral-small-3`) so the order is clean.
4. Prices: read the current EUR/USD price per 1M input/output tokens from the Google price page and enter them in `Price_In_per_1M` / `Price_Out_per_1M` (`usd_eur` in `Config` is only for the proxy cost header; here enter EUR values; Google's page is in USD, convert it with your current rate). Format the cells as plain number (German locale turns `0.4` into a date, see the "Zahlenfeld wird Datum" pitfall). A Gemini row with an empty price cell is not used at all (the gateway refuses it, `BAD_PRICE`), so spend can never go unbooked.

## 3. Vision check (LIT-15 equivalent), once per model
**Status: PASSED for `gemini-3.6-flash` and `gemini-3.5-flash-lite`** (user run: the direct Gemini image response matched the screenshot). Not captured: `usage` numbers and raw responses; `llmLog` output not reported.
First run the editor entry `llmLog`: it sends a text prompt per active row (`ok`, `Cost_EUR` > 0), which proves key, model name and price cells but not the image path. For the image check, send one real screenshot (scale app; later a nutrition app), JPEG, long edge <= 1568 px, as an `inlineData` part (base64) next to a text part, with a small JSON schema (weight kg + date) as `generationConfig.responseJsonSchema` (`responseMimeType` `application/json`), by POST to `<GEMINI_BASE_URL>/models/<model>:generateContent` with header `x-goog-api-key` and `model` = each of the two names. `GEMINI_BASE_URL` must end in `/v1beta`; the `/chat/completions` (OpenAI-compatible) path returned 404 for this key. The app's direct route converts `image_url` data URLs into this same `inlineData` form. Script used: `scale_check.py` (stdlib only, reads the key and base URL from env vars).
Pass per model: HTTP 200, `finishReason` `STOP`, schema-valid JSON, values matching the screenshot (usage numbers are in the response's `usageMetadata`; the script does not print them yet). Thinking models may count reasoning tokens against `max_tokens`: if the answer comes back empty or cut off, raise `Max_Tokens` for the row (e.g. 4000). A Gemini 4xx (bad schema, retired model) moves to the next row; the app has no hard timeout for Gemini calls. If Gemini rejects `responseJsonSchema` or the `inlineData` part, tell me the HTTP status and message (not the base64): the payload for `Provider=gemini` is adjusted in `llm_core.js` (`geminiPayload`).
Save raw responses under `data/test-results/mig43-<model>.json` and give me the path (CLAUDE.md, Testergebnisse).

## 4. Privacy
Screenshots contain your body and nutrition data and go to Google under your private key. Check the key's data-use terms (paid tier vs. free tier training use) before the first real upload.

## 5. Report back
Per model PASS/FAIL, the `usage` numbers, and the `LlmUsage` row (`Cost_Source = price_table`, `Cost_EUR` > 0). MIG-44 (`screenshot_extract`, AG-09) needs both models passing.

Always upload ALL `webapp/dist/*.gs` together (clasp push or copy every file). A new `Api_llm.gs` with an old `LlmCore.gs` makes AG-09 calls fail with `BUNDLE_STALE` (the log line `call failed BUNDLE_STALE`); on 12.11.2026 an old `LlmCore.gs` sent Gemini rows to the proxy.
