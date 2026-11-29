# User check: LlmUsage.Cost_Source enum (new value)

Why: `Cost_Source` gained `price_table_header_rejected` (tabs.json, kit, docs). Live sheets never update existing validations (import skips existing keys), so the dropdown on the live `LlmUsage` tab still lists only the old two values.

## Steps (live Google Sheet, one time)
1. Open the live spreadsheet, tab `LlmUsage`.
2. Select column `Cost_Source` (data rows, not header).
3. Data > Data validation. Edit the rule and add the value `price_table_header_rejected` to the list. Keep `proxy_header` and `price_table`.
4. Save.

## Check
- Enter `price_table_header_rejected` by hand in an empty row: accepted, no warning.
- Clear that test row afterwards.

## Verified in repo (not on the live sheet)
- `node -I` tests: `npm test` in `webapp/` (cost-source enum test, schema doc-equality test) pass.
- `webapp/schema/kit/Code.gs` regenerated with `node schema/build_kit.js`.

## Not verified
- Live sheet validation (manual step above).
- Apps Script WARN log in `Api_llm.gs` (`llm_cost_header`): not executed.

## Status
- **Done (user, 12.11.2026):** live `Cost_Source` dropdown updated; bad live `LlmUsage` row (about 7.08M EUR) corrected.
- **Fixed in code:** `BAD_PRICE` added to the permanent-error lists (`agents_core.js`, `review_core.js`).
- **Fixed in docs:** `decided_rules.md` D80 (3) amended to the current header rule.

## Open
- None from this list.
- **Priced route, no usage:** decided and fixed: a priced route with 0 tokens rejects the header and books 0 (`price_table_header_rejected`, WARN logged). Trade-off: a real cost on such a call is not counted. Unpriced routes (both price cells blank) still keep the header.
- **BAD_PRICE:** new result code (`llm_core.js`) is not in the PERMANENT lists in `agents_core.js:30` and `review_core.js:162`, so it is retried as transient.
