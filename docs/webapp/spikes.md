# P0 spikes: go/no-go record (MIG-04)

Status: **in progress**, started 08.11.2026. Spike code: `webapp/spikes/` (throwaway).
Decision per spike: GO / GO-with-restriction / NO-GO. Advisor call and user approval before P1 only if any spike is NO-GO (08 MIG-04).

| Spike | Result | Date | Device / account | Decision |
|---|---|---|---|---|
| MIG-01 localStorage persistence | Pixel test reported successful by the user (no log pasted); PC reload 50/50 intact | 08.11.2026 | Pixel, Chrome; PC | **GO** (Pixel result user-asserted, not independently seen) |
| MIG-02 LiteLLM reachability/latency | reachable; warm 0,2-0,65 s server, 0,8-1,4 s client; first call up to 3,4 s | 08.11.2026 | Apps Script, consumer account | **GO-with-restriction** (aliases; timeout, budget, large/Claude models untested) |
| MIG-03 Quotas | full-sheet read FAILS (8,7-9,1 s); partial batch read + cache passes (0,9-1,3 s server, ~2 s client); 1-min trigger billed 2,67 s/tick = 64 min/day (fails 50 %) | 08.11.2026 | consumer account | **GO-with-restriction** (partial read mandatory; measured at 2x, not 5x; trigger ran 18 min) |

Overall: P1 may start only with the restrictions below; decision is the user's.

## MIG-01 localStorage persistence (D20)
Page `?page=mig01`. Steps: write 50 entries → check after ~1 h, after Chrome restart, overnight, after a
new version of the same deployment, in Chrome tab and home-screen shortcut. The page shows the iframe
origin, `navigator.storage.persisted()` and `estimate()`, and keeps a local log of every check.
Results: PC reload 50/50 intact (build 3). Pixel (write, ~1 h, Chrome restart, overnight, home-screen shortcut, redeploy):
user stated on 08.11.2026 that the test can be assumed successful; no log was pasted. Decision GO, recorded as user-asserted.

## MIG-02 LiteLLM reachability and latency (D1, D13)
Scope approved 08.11.2026 (reduced): `mistral-medium-3` 10 small + 10 ~3k-token calls; `azure_ai/gpt-5.4-mini`
(fallback) and `mistral-small-3` 3 + 3. The design aliases `mistral-medium-2505`, `gpt-5.4-mini`, `mistral-small-2503`
do not exist on the key (first run 08.11.2026); D13, 04 and 05 must be updated after the go/no-go. Budget per 01/05: 6 s per attempt, 8 s total.
Note on statistics: with n = 10, nearest-rank p95 is the slowest sample.
Note on timeouts: `UrlFetchApp` has no timeout option, so the 6 s cap can only be enforced proxy-side
(LiteLLM request `timeout`); the timeout test checks whether the proxy honours it.

Results (build 4, 08.11.2026; `ms` = server-side fetch, `clientMs` = incl. google.script.run). All calls HTTP 200,
`/v1/models` 200 in 0,94 s. Real aliases on the key: `mistral-small-3`, `mistral-medium-3`, `mistral-large-3`,
`azure_ai/gpt-5.4-mini`, `claude-sonnet-5-5`, `claude-opus-5-5` (also `claude-haiku-5-5`); no OCR model.

| Model | Call | n | server ms (min-max, slowest = p95) | client ms | Note |
|---|---|---|---|---|---|
| mistral-medium-3 | small | 10 | 262-848 | 1014-1912 | first call 848 (cold); warm ≤ 657 |
| mistral-medium-3 | ~4,6k tokens | 10 | 246-3366 | 922-3962 | first call 3366 (cold); warm ≤ 603 |
| azure_ai/gpt-5.4-mini | small | 3 | 236-1993 | 830-2613 | first call 1993 |
| azure_ai/gpt-5.4-mini | ~4,3k tokens | 3 | 235-1145 | 879-1772 | |
| mistral-small-3 | small / ~4,6k | 3 + 3 | 223-516 / 535-1150 | 821-1282 / 1177-1875 | |

Reading: every call is under the 6 s per-attempt budget; the cold first call per model is the slow one (up to 3,4 s
server, 4 s client), so the 8 s total budget leaves room for one retry only if the first attempt is not cold. Client
overhead on top of the fetch is ~0,6-0,9 s.
Findings:
- `azure_ai/gpt-5.4-mini` reports `x-litellm-response-cost` 0.0 (no price in the proxy): `LlmUsage` cost for the
  fallback must be computed locally, not read from the header. Mistral costs are reported.
- Key `x-litellm-key-max-budget` is 100.0; the budget-exhausted path is untested (no small-budget key tested).
- Not covered by the paste: timeout test (does the proxy honour a 6 s `timeout`?), `mistral-large-3`, Claude aliases.
Decision: GO-with-restriction. Restrictions: update D13/04/05 to the real aliases; enforce the 6 s cap proxy-side
(untested, verify in P1 before relying on it); local cost calculation for non-reporting models; budget behaviour
to be tested with a limited key in P1.

## MIG-03 Quotas (D11, consumer account)
### Current Google figures (read 08.11.2026; the quota page shows no "last updated" date)
Source: https://developers.google.com/apps-script/guides/services/quotas (consumer column) unless noted.

| Resource | Current figure (consumer) | Value assumed in 01 ARCH-07 | Consequence |
|---|---|---|---|
| Script runtime | 6 min / execution | 6 min | unchanged |
| Simultaneous executions | 30 / user | 30 | unchanged |
| Triggers | 20 / user / script | 20 | unchanged |
| Trigger total runtime | 90 min / day | ~90 min | 1-min trigger = 1440 ticks/day; must stay < 45 min/day (50 %) → empty tick must average < ~1,9 s, see measurement |
| URL Fetch calls | 20,000 / day | 20,000 | unchanged |
| URL Fetch response / POST size | 50 MB / call each | not stated | no constraint for LLM payloads or screenshots |
| URL Fetch headers | 100 / call, 8 KB / call; URL 2 KB | not stated | no constraint |
| URL Fetch timeout | **not stated on the page** | ~60 s, not configurable | stays an assumption; sync budget must be enforced proxy-side |
| Properties | 9 KB / value, 500 KB / store; 50,000 read/write / day | 9 KB, ~500 KB | read key once per execution, no data in properties |
| Spreadsheets created | 250 / day | "consumer limits apply" | weekly backup copy is far below |
| Versions per script | 200 / script | not stated | **new**: every deployment version counts; delete old versions occasionally |
| CacheService | 100 KB / key, key ≤ 250 chars, max 21600 s (6 h), cap 1,000 items (https://developers.google.com/apps-script/reference/cache/cache) | 100 KB, 6 h | **new**: 1,000-item cap, bundle slices must stay few |
| Sheets size | **20 million cells or 100 MB** (https://support.google.com/drive/answer/37603) | 10 M cells | 01 is conservative; update 01 ARCH-07 after the go/no-go |
| LockService | no numeric limits on the overview page | not stated | measured instead (30-row write) |

Quotas are per user and reset 24 h after the first request; the page notes that limits may change without notice.

### Measurements (page `?page=mig03`, test sheet at 5x scale; 1x ≈ one year of per-set logging)
Acceptance (08): bootstrap < 3 s at 5x data; planned daily consumption < 50 % of every limit.

**Caveat: the paste shows the sheet at scale 2 (Sets 11,000 rows, 572,064 cells), not 5x** (`scaleFromSets` 2 / 2,03;
base 5,500 Sets rows). Full-sheet figures therefore understate 5x by roughly 2,5x. The partial read below reads a fixed
window (72,012 cells), so it should be scale-independent only if the window is bounded by design (verify in P1).

| Test (build 4) | Result | Verdict |
|---|---|---|
| Full bootstrap, all 15 tabs (4,9 MB JSON) | server 8,7-9,1 s, client 9,9-10,1 s; Sets alone 2,0-2,6 s | **FAIL** (< 3 s) |
| Reduced read, per-tab (72k cells) | server 3,6-4,6 s, client 4,6-5,9 s | FAIL |
| Reduced read, one `getRanges` batch (72k cells, 532 KB) | server 0,93-1,34 s, client 2,0-2,2 s | pass |
| Batch read + payload to browser | server 0,7-1,4 s, client 1,9-2,8 s | pass, margin small (2,8 s max) |
| CacheService put (6 chunks, 532 KB) | 1,1 s | ok |
| CacheService hit (12 keys) | server 69-146 ms, client 0,77-1,1 s | pass |
| Write 30 rows under lock | 0,67-1,2 s, lock wait 43-292 ms | pass |
| Write 30 rows, parallel | 0,87-2,5 s, lock wait up to 1,2 s | pass (acceptable) |
| Empty tick from web app | 0,47-1,18 s | pass |
| Real 1-min trigger, handler-reported | 19 ticks over ~18 min, avg 1,17 s → ×1440 = ~28 min/day | superseded by billed figure |
| Real 1-min trigger, **billed (Executions page, 18:10-18:28)** | 19 ticks: avg 2,67 s, median 2,10 s, min 1,31 s, max 7,70 s → ×1440 = **~64 min/day = 71 %** of 90 min (median: 50 min = 56 %) | **FAIL** (< 45 min; needs avg < 1,9 s) |

Billed durations from the Executions page (user screenshot, 08.11.2026) are ~2,3x the handler-reported time
(cold start and runtime overhead): web-app calls billed 0,9-1,8 s for an empty tick, 1,6-1,9 s for the batch read,
1,3-2,3 s for the payload call, 0,37-0,63 s for a cache read, 5,3 s for `sheetInfo`. The 1-min trigger therefore
exceeds the 50 % budget. Restriction: poll interval must be ≥ 2 min (billed avg 2,67 s → ~32 min/day = 36 %; 5 min → 13 min/day),
or the tick must be skipped cheaply when there is no work. Gaps: trigger ran 18 min, not the planned ≥ 30; 5x scale not
run. Decision: GO-with-restriction.

## Design fixes to carry into the design documents (not yet applied)
- **Bootstrap (01 ARCH-06):** never read the whole sheet. Read a bounded window with one `getRanges` batch and serve
  repeats from CacheService (hit ~0,1 s). Target stays < 3 s; the measured 1,9-2,8 s client leaves little headroom.
- **Model aliases (D13, 04, 05):** replace `mistral-medium-2505`, `gpt-5.4-mini`, `mistral-small-2503` with
  `mistral-medium-3`, `azure_ai/gpt-5.4-mini`, `mistral-small-3`; `mistral-large-3`, `claude-sonnet-5-5`, `claude-opus-5-5`
  exist. No OCR model (D32). Local cost calculation where the proxy returns 0.0.
- **Timeout:** UrlFetch has no timeout option and Google states no figure; enforce 6 s proxy-side and test it.
- **Sheets limit (01 ARCH-07):** 20 M cells or 100 MB (was assumed 10 M).
- **CacheService:** 1,000-item cap in addition to 100 KB / key; keep bundle slices few (532 KB = 6 chunks).
- **Versions:** 200 per script; every deployment version counts, prune old ones.
- **Trigger budget (D11, 01 ARCH-07):** billed 1-min trigger ≈ 64 min/day (71 % of 90 min) → fails 50 %. Use a ≥ 2-min
  interval (≈ 32 min/day) or longer; budget on billed durations, not handler-reported times.
