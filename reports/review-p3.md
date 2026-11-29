# Review P3 (uncommitted webapp changes, MIG-31..34) - read-only

Method: static code reading of client/runner.js, screens.js, safety.js, shot.js, Index.html, build.mjs, server/api_core.js, Api.gs, Api_screens.gs, Api_shot.gs, screens_core.js, shot_core.js, rules/safetyGate.js, schema/tabs.json. Nothing was run. Line numbers are approximate (from the reading session).

## Findings (most severe first)

1. HIGH (conf. high) - body_week from shot and screens is rejected permanently when prevWeighIn is missing.
   shot.js:309 reads prevWeighIn from boot, but Api_buildBootstrap_ (Api.gs:287-366) never returns prevWeighIn or body. Server plausibility checks that need confirmation then reject the op with no confirm path. The op goes to tc.rejected.v1 while the UI already said "gespeichert". Same in screens.js doSave (408-428) when st.body is not loaded (offline first start). Scenario: user saves a weekly package that deviates >X kg from the last one, phone is offline, queue syncs later, package silently lost.

2. HIGH (high) - shot and screens are full-replace writers that don't know each other.
   shot.js starts a blank form and buildPayload (163-172) sends null for empty fields, no date, no note; planBodyWeek (screens_core.js:179-195) supersedes via state.currentMetricId. A screenshot save wipes weights/note/waist entered via screens, and screens' optimistic copy (st.body.prev may be null) shows stale data after a shot save. Fix: prefill from current package and merge, or merge server-side (non-null wins).

3. HIGH (high) - Mock vision result ships in production.
   Api_shot.gs / shot_core.js:50-60 ShotCore.mockResult is returned for any JPEG; mapResult notes are never rendered (shot.js). The user can confirm and save fabricated numbers as Source=screenshot. Gate behind a flag or return an explicit "not available" error.

4. HIGH (high) - Red-flag block can be bypassed with "Zurueck".
   safety.js:303-308: on the blocked/saved screen the button sets current=null and returns to stepSelect, with no confirm and no log. Combined with finding 8 (Heute start button always enabled), a red flag does not stop a session.

5. HIGH (high) - Safety events and overrides are never persisted although the UI says they are.
   safety.js onEvent and checkText exist but nobody subscribes/calls them; TEXTS.okOverridden claims "protokolliert". Misclick override leaves no trace. Either persist (op or log) or fix the text.

6. HIGH (high) - Runner ignores readiness modifiers, pain mode and no-progression (Prinzip 7).
   runner.js prefillWeight (66-80) uses nextLoad with no readiness or pain check: C or 3 should not raise the top set, C3 should drop one set per exercise, "!" without red flag should force pain-free variants and no progression. None is applied in the runner.

7. MEDIUM-HIGH (med-high) - painMode lost across days.
   safety.js restore() (184-191) keeps painMode, but evaluate() is never called with painMode, so the pain-free restriction vanishes on the next evaluation.

8. HIGH (high) - start() overwrites an active session; double tap creates two.
   runner.js start() (625-640) checks ctx.canStart but not an existing st. screens.js readinessCard (294-297): with safetyOwnsReadiness the "Training starten" button is always enabled and always dispatches tc:start-session (Index.html:158-163). Starting a second time silently replaces the running session state; sets already logged stay in queue under the old sessionId.

9. HIGH (med-high) - resume() has no date or gate check.
   runner.js resume() (641-646): a stale session from a previous day resumes as-is; "close" appears only when all done, so a stale session blocks starting a new one. A red flag reported mid-session does not stop logging.

10. MEDIUM-HIGH (med-high) - Full innerHTML re-render after kick wipes open inputs.
    runner.js sync() (619-623) renders after ctx.kick(); an open set sheet loses typed values and focus when the sync tick lands.

11. HIGH (high) - Api.gs:79-82 swallows a state.body read failure and accepts the body_week op without checks or supersede.
    Comment says "rejected", behaviour is accept. Duplicate current rows and no plausibility check. Should return failed (retryable) for that op.

12. MEDIUM (med) - Crash between BodyMetrics append and OpsDedup append (Api.gs:85-90, data first, dedup second).
    On retry the op is re-planned with currentMetricId = its own Metric_ID, so Supersedes_ID == Metric_ID; latestBodyWeeks (screens_core.js:202-215) then hides the row and the week disappears. Fix: detect existing Metric_ID 'B_'+opId before planning, or append dedup first for body ops.

13. MEDIUM-LOW (med) - Every batch now hard-depends on the BodyMetrics tab and header (Api.gs:70-72, api_core.js:29 TYPED_COLUMNS). A missing or renamed tab breaks set/session writes too. Read BodyMetrics only when the batch contains body_week ops.

14. MEDIUM (high) - Double tap on "Ueberspringen" skips two sets.
    runner.js skipRow (310, 668) has no guard; second tap advances to the next slot and skips it as well.

15. MEDIUM (med) - Shot save of a dirty but emptied form is rejected as empty by the server after the UI reported saved (shot.js saveState dirty flag 147-156, save 248-256).

16. LOW (high) - Shot weekStart (311) and confMin are read once at init; a page left open across Friday/Thursday boundary saves into the wrong week.

17. MEDIUM (med-high) - lsSet (Index.html:79) swallows localStorage errors, so the try/catch in runner and safety never fires. Quota or private-mode failure loses session state with no banner.

18. MEDIUM (med) - TcSafety.checkText is never called for free text (add_exercise name, notes), so "Brustschmerz" typed in a note does not trigger the gate.

19. LOW (med) - blockWeek is sent raw in payloadFor (runner.js:222-232) and not validated on set ops; NaN/string possible.

20. LOW (med) - Auto-finish plus saveFinish send duplicate finish ops (runner.js:193-219); sheet opens early (D31); a set_edit loses the 'unplanned' status. Volume code counts unplanned rows (volumeWeek.js:54 only excludes warmup/skipped) so the volume impact is nil, but the status in the Sheet is wrong.

21. LOW (high) - banner('gate') is never cleared (Index.html), stale gate message stays after a successful answer.

22. LOW (med) - api_weekVolume and api_bodyState (Api_screens.gs) have no CLIENT_STALE check; weekVolume silently undercounts if the week lies outside the 800-row Sets tail window.

## Verified OK (no finding)
- XSS: esc() used consistently in runner via renderHtml; other modules use textContent.
- Runner op payloads vs ApiCore.validateOp and tabs.json enums (Role, Status, Weight_Parse).
- Natural key sessionId|slotId|setNo and the 'skip:' namespace; S_ + opId supersede ids.
- body_week payload shape vs ScreensCore.validateBodyWeek; per-op rejection inside a batch does not poison other ops.
- build.mjs naming and the wrapScript guard against "</script" and "<!--".
- Api_screens.gs / Api_shot.gs: bounded tail reads, Api_ss_ / TEST_SS_ID usage, script property names.
- Shot size limits (3 files, 1572864 b64 chars) consistent between client and server.
- Queue semantics (acked/duplicate removed, rejected to tc.rejected.v1, failed retained).

## Could not verify
- tests/* contents and whether they cover the above; no test was run.
- Specs MIG-31..34, FN-18, decided_rules.md were only skimmed (unplanned status per 05-api-requirements.md:106 and 115).
- Real Sheet: BodyMetrics tab and header presence, Apps Script runtime behaviour, appsscript.json scopes, lock and CacheService behaviour under quotas.
- Running UI: no browser or on-device check, so findings 8-10, 14 and 17 are by code reading only.
