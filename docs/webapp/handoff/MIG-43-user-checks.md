# MIG-43 user checks: LiteLLM aliases `ocr` / `ocr-fb` and vision check (D32, LIT-05, LIT-15)

Nothing here was run by the agent. Proxy and sheet are yours. Source of truth: `docs/webapp/05-api-requirements.md` rows LIT-04, LIT-05, LIT-15 and `docs/webapp/04-agents.md` AG-09.

## 1. Proxy config (LiteLLM host, `config.yaml` or the admin UI; not in this repo)
Under `model_list` add (names as in LIT-05):
- `model_name: ocr` -> `litellm_params.model: mistral/mistral-medium-3` (vision input)
- `model_name: ocr-fb` -> `litellm_params.model: mistral/mistral-small-3` (vision input)

Same Mistral API key as the existing `mistral/...` entries.

## 2. Key allowlist (LIT-04, LiteLLM admin UI or `/key/update`)
On the app's virtual key, `models` must be exactly these 14 aliases, no more, no less:
`gym-floor, gym-floor-fb, planner, planner-fb, reviewer, reviewer-fb, research, research-fb, screen, embed, eval-small, eval-large, ocr, ocr-fb`.
Only `ocr` and `ocr-fb` are new. Leave `max_budget` (< 30 EUR) and `budget_duration` (monthly) unchanged.

## 3. Vision check (LIT-15), once per alias
POST to the proxy `/chat/completions` with the app key, `model` = `ocr`, then again with `ocr-fb`:
- one real screenshot (scale app; later one nutrition app), JPEG, long edge <= 1568 px, as `{"type":"image_url","image_url":{"url":"data:image/jpeg;base64,..."}}` next to a text part;
- `response_format` = a JSON schema (any small one, e.g. weight kg + date).

Pass per alias: HTTP 200, the answer parses as schema-valid JSON, `usage.prompt_tokens` is clearly larger than the text alone (image tokens counted), the cost shows up in the proxy spend log.
Do not paste the base64 or raw responses into the chat: save them under `data/test-results/mig43-<alias>.json` and tell me the path (CLAUDE.md, Testergebnisse).

## 4. Sheet tabs / files to change (app side)
| Where | What | Needed now? |
|---|---|---|
| Live sheet tab `ModelRouting` | Two rows must exist and be `Active=TRUE`: `AG-09`, `Order 1`, `Alias ocr`, `Model mistral-medium-3`, `Timeout_s 50`, `Max_Tokens 1500`, `Temperature 0`, `Price_In_per_1M 0.4`, `Price_Out_per_1M 2`; and `AG-09`, `Order 2`, `Alias ocr-fb`, `Model mistral-small-3`, same timeout/tokens/temperature, prices still empty ("tbd" until the eval). Import never updates existing rows, so add or fix by hand. | Check now; rows only matter from MIG-44 |
| Same tab, price cells | Enter prices with the cell format set to plain number (German locale turns `0.4` or `1.2` into a date and breaks cost, see the "Zahlenfeld wird Datum" pitfall). Leave `ocr-fb` prices empty rather than a guess. | When you know the prices |
| `migration/make_model_routing.py` lines 35-36 | Seed source of the two AG-09 rows (`migration/out/ModelRouting.csv` is generated from it). Change only if the eval changes model or prices; then update the sheet by hand. | No |
| Tab `LlmUsage` | Nothing to edit. After the vision check through the app (MIG-44) one row per call appears. | No |
| Tab `Config` | Nothing for MIG-43. | No |

## 5. Report back
Per alias PASS/FAIL, the `usage` numbers, and whether the allowlist now lists exactly the 14 aliases. MIG-44 (`screenshot_extract`, AG-09) needs both aliases passing.
