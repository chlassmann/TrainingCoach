# P0 spikes: go/no-go record (MIG-04)

Status: **in progress**, started 08.11.2026. Spike code: `webapp/spikes/` (throwaway).
Decision per spike: GO / GO-with-restriction / NO-GO. Advisor call and user approval before P1 only if any spike is NO-GO (08 MIG-04).

| Spike | Result | Date | Device / account | Decision |
|---|---|---|---|---|
| MIG-01 localStorage persistence | pending (overnight test on the Pixel) | | Pixel, Chrome | |
| MIG-02 LiteLLM reachability/latency | pending (needs proxy URL + key in Script Properties) | | Apps Script, consumer account | |
| MIG-03 Quotas | documentation part done; measurements pending | 08.11.2026 | consumer account | |

## MIG-01 localStorage persistence (D20)
Page `?page=mig01`. Steps: write 50 entries → check after ~1 h, after Chrome restart, overnight, after a
new version of the same deployment, in Chrome tab and home-screen shortcut. The page shows the iframe
origin, `navigator.storage.persisted()` and `estimate()`, and keeps a local log of every check.
Results: pending.

## MIG-02 LiteLLM reachability and latency (D1, D13)
Scope approved 08.11.2026 (reduced): `mistral-medium-3` 10 small + 10 ~3k-token calls; `azure_ai/gpt-5.4-mini`
(fallback) and `mistral-small-3` 3 + 3. The design aliases `mistral-medium-2505`, `gpt-5.4-mini`, `mistral-small-2503`
do not exist on the key (first run 08.11.2026); D13, 04 and 05 must be updated after the go/no-go. Budget per 01/05: 6 s per attempt, 8 s total.
Note on statistics: with n = 10, nearest-rank p95 is the slowest sample.
Note on timeouts: `UrlFetchApp` has no timeout option, so the 6 s cap can only be enforced proxy-side
(LiteLLM request `timeout`); the timeout test checks whether the proxy honours it.
Results: pending.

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
Pending. Acceptance (08): bootstrap < 3 s at 5x data; planned daily consumption < 50 % of every limit.
