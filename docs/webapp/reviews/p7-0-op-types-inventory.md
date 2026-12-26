# P7-0 inventory: 8 unimplemented OP_TYPES

Status: P7 complete 2026-12-25. All decided ops are built and merged (section 6). Not verified in the live Apps Script deployment.
Sources: `webapp/server/api_core.js:49-51` (OP_TYPES / IMPLEMENTED), `docs/webapp/03-data-flows.md` (FL-03, FL-10), `05-api-requirements.md` (FN-02, FN-06..FN-09, FN-13, FN-17), `02-data-model.md` (TAB-03, 12, 13, 18, 19, 25, 30, 31), `07-frontend.md`, `webapp/client/runner.js`, `screens.js`, `flow.js`.
Caveat: line numbers are from the working tree, which has uncommitted changes on `fix/p5-followups-routing-dq-weeksheet` (`api_core.js`, `Api.gs` are modified there).

## 1. Summary

| # | op_type | Proposed UI name (DE) | Existing trigger in client | Target | Schema change | Size | Recommendation |
|---|---|---|---|---|---|---|---|
| 1 | `exercise_skip` | Übung überspringen | Yes: runner.js:1298, but sends N `set_skip` ops (runner.js:893) | Sets (Status=skipped) | none | S | Build; one op replaces N ops |
| 2 | `exercise_add` | Übung hinzufügen | Yes: runner.js:1482 / doadd 2203, sends `set_add` per set | Sets (Status=unplanned), ExerciseAlias (read) | none | M | Build; absorb #3 |
| 3 | `exercise_free_text` | Freitext-Übung hinzufügen | Yes: "+ Übung" free text, runner.js:967 | as #2 | none | S (if folded into #2) | Fold into #2 (same op, typed name or catalogue id) |
| 4 | `exercise_reorder` | Reihenfolge ändern | Yes: ↑ früher / ↓ später, runner.js:1301 (client-only `moveExercise`, runner.js:1041) | Sets.Exercise_Order | none, but conflicts with append-only Sets | M | Decide storage first (section 3) |
| 5 | `note` | Notiz speichern | No | UNVERIFIED (see 3.5) | open | S–M | Blocked: target undefined in docs |
| 6 | `new_device_baseline` | Gerät bekannt | Yes, client-only: setDeviceKnown, runner.js:1147 | Sets.New_Device (via `set_edit`) | none | S | Fold into `set_edit`; no new op |
| 7 | `pref_save` | Regel speichern | No form exists (only chat proposal path) | Preferences (TAB-03), ChangeLog | none | M backend + M UI | Build after UI decision |
| 8 | `proposal_decide` | Übernehmen / Ablehnen / Später | Yes, but NOT queued: direct `api_decideProposal` (screens.js:609, flow.js:443, runner.js:1880) | Proposals + target tabs | none | M | Thin op wrapper only if idempotency is needed |

## 2. Per-type notes

**1. exercise_skip.** Story: skip an exercise mid-session; the plan is a suggestion (D18). Behavior: mark all still-pending sets of the slot as `skipped`, one op. Payload: `sessionId, slotId, setNos[]`. Idempotency: OpsDedup by `opId`. Natural-key dedup covers only `set_log`/`set_add` and superseding-less `set_skip` (api_core.js:430), so a retry with a new opId would re-append rows: add a per-set key check. No lock beyond ScriptLock.

**2. exercise_add.** *(Superseded, see §6 "exercise_add design".)* Story: add an unplanned exercise (catalogue entry or typed name). Behavior as first proposed: append N `Sets` rows (1–10) under a new `Slot_ID`, `Status=unplanned`. Typed name is matched by exact `ExerciseAlias` lookup only (D26); no hit leaves `Exercise_ID=''` and the exercise counts as unmapped (D19). Payload: `sessionId, slotId, exerciseId | exerciseTyped, sets, exerciseOrder, supersetGroup`. Read needed: TAB-30 ExerciseAlias, so `Api.gs:93` read window and PlanState change. Slot_ID: generate from opId (same pattern as runner.js:978). Overlap with #3 is the main ambiguity.

**3. exercise_free_text.** Same as #2 with `exerciseTyped` only, plus `mapped`/`key` in the response (FN-06). Recommendation: one op `exercise_add` with `exerciseId` or `exerciseTyped`. Mapping by the user stays in the existing `api_aliasExercise` / `api_createExercise` (D171, Api_proposals.gs:173, 322).

**4. exercise_reorder.** Story: move an exercise earlier or later (↑/↓). Today the order is client state; it reaches the server only as `exerciseOrder` on each later set op (runner.js:578). An exercise with no logged set has no server trace. Conflict: FL-10 step 2 and 02 TAB-13 say reorder "changes Exercise_Order", but Sets is append-only (`Supersedes_ID`). Options: (a) re-append one row per set with `Supersedes_ID` (heavy, many rows); (b) one marker row per slot in a tab (needs schema); (c) drop the op and rely on `exerciseOrder` (simplest). Decide before building.

**5. note.** UNVERIFIED: no spec defines a `note` op. Candidates found: pain text "as a note" (07-frontend.md:93, after the fixed gate); Sets.Notes (already written by `set_log`, runner.js:579); BodyMetrics Notes and OutlookDays.Note (own ops exist). TAB-12 Sessions has no notes column. Closest existing home: ChatLog (TAB-31, Role=user, Session_ID), no schema change. Blocked until you name the target.

**6. new_device_baseline.** Story: confirm the first set on a new machine as baseline; sets 2–3 then compute on the baseline (FL-03). Today: the client toggles `newDevice` locally (runner.js:1147) and sends it inside `set_log` (runner.js:579). No server write of its own. Recommendation: no new op; a correction of set 1 goes through existing `set_edit`. Only if you want device-level memory: a GymEquipment (TAB-33) flag, which is a schema change (S→M).

**7. pref_save.** Story: save a rule as a durable row (e.g. "Seitheben im Supersatz nur mit Kurzhanteln"; 07-frontend.md:90 "must persist"). Behavior: insert new `Rule_ID`, or update with `baseRev` (STALE_REV on mismatch); deactivate via `Active=FALSE`, never delete (TAB-03). Target: Preferences (exists), ChangeLog Entity=`preference` (exists). Trigger: none; a preference form is missing (UI work, M). UNVERIFIED: FN-09 `savePreference` has no endpoint in the code (grep for `savePreference` / `api_savePreference` found none). Test fixture server_core_test.js:149 uses `pref_save` as the "unimplemented" example and must change when this is built.

**8. proposal_decide.** Story: accept, decline or defer an inbox proposal (FN-13). Built already as `api_decideProposal` (Api_proposals.gs:137), applying preference / horizon / review_finding; other kinds return APPLY_UNAVAILABLE (05 line 152). Gap: `opId` is only logged, not deduplicated, so a retried accept relies on `baseRev`. Recommendation: do not add a second write path. If you want the op for queue/idempotency: thin wrapper over the same decide function with OpsDedup. `planBatch` is pure, so the decide logic must come in via ctx (like `screensCore` / `outlookCore`, api_core.js:303, 392), not inline.

## 3. Contradictions and ambiguities in the docs

- Three names for skip/add/reorder: 05 FN-02 (separate ops), 05 FN-07 (one `skipOrAdd` action with sub-actions), 03 FL-10 (`set_skip | exercise_skip`).
- Decision 6 says "implement all 8", but full-review D1 (`reviews/full-review-2026-12-22.md:95`) says "prune or implement", and the client sends `set_skip`/`set_add` only.
- Reorder vs append-only Sets (section 2, item 4).
- FN-09 `savePreference` and FN-06 `addExercise` have no matching endpoint in code; `api_createExercise` / `api_aliasExercise` do exist (D171).
- FL-03 step 4 implies a server confirmation of the baseline; the client sends none.
- proposal_decide: the apply list in 05 (FN-13) is the target; the built list is smaller.

## 4. Build order and parallel work

0. You confirm the 8 items and the 4 open decisions (merge #3 into #2; #6 as `set_edit`; reorder storage; note target).
1. **Prep PR (no behavior change):** move each op branch out of `planBatch` into a handler module injected via ctx, following the `screensCore`/`outlookCore` pattern. Add the gate test from the plan (OP_TYPES ↔ IMPLEMENTED 1:1). It fails now with 8 missing, which gives the red test for the phase.
2. `exercise_skip` (S): reuses the `set_skip` code path.
3. `exercise_add` incl. free text (M): first op that reads a new tab (ExerciseAlias), so it changes `Api.gs:93`.
4. `exercise_reorder` (M, after storage decision).
5. `proposal_decide` (M, optional).
6. `pref_save` (M backend + UI form).
7. `new_device_baseline` (S, if folded) and `note` (after target).

Parallel: each server op PR touches the same hot spots: `api_core.js:49-51` (arrays), the `planBatch` dispatch, `Api.gs:93` (read window), and the matching tests. So at most one server-side op PR in flight at a time. Client-only work (pref_save form, free-text UI in runner.js) can run in parallel with one server PR, provided it does not touch `runner.js` lines that a server PR also changes (none planned). Both `api_core.js` and `Api.gs` are dirty on the p5 branch: base all P7 PRs on `main` after that branch lands.

Gaps not covered: no tests run (inventory only); behavior of `api_decideProposal` under retry not tested.

## 5. Confirmation checklist (user)

Confirm name and one-line behavior for each. Mark ✅ confirm, ✏️ change (say how), or ❌ drop.

- [x] 1 `exercise_skip` / "Übung überspringen": skips all pending sets of one exercise in one op. **Confirmed.**
- [x] 2 `exercise_add` / "Übung hinzufügen": adds an unplanned exercise (catalogue or typed name) with 1–10 sets; typed name stays unmapped until confirmed. **Confirmed.**
- [x] 3 `exercise_free_text` / "Freitext-Übung hinzufügen": **Yes, folded into #2.**
- [x] 4 `exercise_reorder` / "Reihenfolge ändern": **Option c:** no new op; the order travels as `exerciseOrder` on set ops.
- [x] 5 `note` / "Notiz speichern": **ChatLog** (TAB-31).
- [x] 6 `new_device_baseline` / "Gerät bekannt": **Yes, via `set_edit`; no new op.**
- [x] 7 `pref_save` / "Regel speichern": save a rule from a new form; deactivate, never delete. **Confirmed.**
- [x] 8 `proposal_decide` / "Übernehmen": **Add an op** (wrapper over the decide function, with OpsDedup).

## 6. Decisions (2026-12-24)

- Ops to build: `exercise_skip`, `exercise_add` (absorbs free text), `proposal_decide` (wrapper), `pref_save` (with new form), `note` (ChatLog).
- No op: `new_device_baseline` (uses `set_edit`), `exercise_reorder` (order via `exerciseOrder`).
- Consequence of option c: an exercise with no logged set has no server-side order.
- My choice, not yet confirmed: existing direct callers of `api_decideProposal` (screens.js, flow.js, runner.js) stay on the direct endpoint until the op exists.
- Build order: P7-1 prep PR, then `exercise_skip`, `exercise_add`, `proposal_decide`, `pref_save`, `note`.
- Build status: P7-1 merged (PR #111). `exercise_skip` built in P7-2 (payload as above plus the shared set fields; Set_ID `S_<opId>_<setNo>`; per-set dedup via the `skip:` natural key; `Api_naturalKeys_` reads it; runner `skipExercise` sends one op per part).
- exercise_add design (P7-3, user choice 2026-12-25 "ChangeLog declaration"): the first-proposed placeholder Sets rows are NOT written, because `rules/volumeWeek.js` counts every Sets row that is not `warmup`/`skipped`/superseded (empty rows would inflate weekly volume). The op writes one `ChangeLog` row (`Entity=plan`, `Action=update` because the Action enum has no `add`, `Source=user`, `Change_ID=CHG_ADD_<sessionId>_<slotId>`) and no Sets rows; the sets still arrive as `set_add`. Typed names are resolved via `ExerciseAlias` (`Api.gs` reads it only for batches with `exercise_add`); the result is informational. Built in P7-3 (payload `sessionId, slotId, exerciseId | exerciseTyped, sets`; client `addExercise` enqueues it with the part `slotId`; `Api.gs` now loads ChangeLog for `outlook_save`, plan override and `exercise_add` independently). Not verified in the running app / Apps Script deployment.
- proposal_decide built in P7-4 (payload `proposalId, decision, baseRev`; handler `proposalDecide` in `api_ops_core.js` calls `ctx.decideProposal`, injected by `Api.gs` as `ApiProp_decideLocked_`, the lock-free body of `ApiProp_decide_`; bump and learning follow-up run after the batch lock is released via `ApiProp_afterDecide_`). OpsDedup by `opId`; decide errors (STALE_REV, CONFLICT, NOT_FOUND, VALIDATION, APPLY_UNAVAILABLE) come back as `rejected`, LOCK_BUSY/exceptions as retryable `failed`. Direct callers (screens.js, flow.js, runner.js) unchanged. Not verified in the running Apps Script deployment.
- pref_save built in P7-5 (stacked on P7-4). Payload = TAB-03 column names `Rule_ID` (update only), `Priority`, `Scope_Type`, `Scope_Value`, `Rule_Type`, `Rule_Json`, `Text_DE`, `Active`, `Supersedes` (create only) plus `baseRev` (update only, required). Create: `Rule_ID = RUL_<opId>`, Source `app`, Rev 1; update: `baseRev` must equal the stored `Rev` (empty = 0), else `STALE_REV`; every change is Rev+1. Deactivate = `Active=false` (ChangeLog Action `deactivate`), never a delete. ChangeLog Entity `preference`, Change_ID `CHG_<opId>`; a retry after a crash finds that row and answers duplicate. Read side `api_listPreferences()` returns `{rules:[TAB-03 columns, Active boolean, rev]}` where `rev` = the `Rev` column. `Api.gs` reads Preferences and ChangeLog only for batches with `pref_save`. Not verified in the running Apps Script deployment.
- note built in P7-6 (stacked on P7-5). Payload `text` (required, max 1000) and optional `sessionId`. Appends one ChatLog row (TAB-31: Msg_ID `CL_<opId>`, Role `user`, Agent `note`, Session_ID), no schema change. OpsDedup by `opId`; a retry after a crash finds the Msg_ID in the ChatLog tail and answers duplicate. `Api.gs` reads the ChatLog Msg_ID tail only for batches with a `note`. All OP_TYPES are now implemented. Not verified in the running Apps Script deployment.
- Merge status (2026-12-25): P7-1 #111, P7-2 #112, P7-3 #115, P7-4 `proposal_decide` #117, P7-5 `pref_save` + `api_listPreferences` #118, P7-6 `note` #120, client preference form #119 (Einstellungen, card "Regeln"). All merged into `main`. Open: nothing verified in the running Apps Script deployment (lock inside `batchWrite`, Sheets semantics); `pref_save` opIds must be <=55 chars of `[A-Za-z0-9_.:-]`; the form's exercise scope value is a raw ID field (no picker); existing direct `api_decideProposal` callers (screens.js, flow.js, runner.js) still bypass the queue.
