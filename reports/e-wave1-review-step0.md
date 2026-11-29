# Review of 33ab818 (Sonnet, /code-review high); NOT yet fixed (work paused)
1. proposal_core.js decide(): accept ignores review.verdict==='reject' / offered===false (only the inbox hides the button). Fix: refuse accept in decide. Reproduced.
2. applyHorizon(): week-sum check loops over ALL weeks/muscles in ctx.horizonTargets; one over-limit week blocks every proposal. Fix: check only touched (week, muscle) pairs. Reproduced.
3. Crash-replay not idempotent for `delta` edits and Rev bumps (rows already updated, proposal still pending). Fix: derive idempotency from Applied_Change_ID/ChangeLog or treat delta as absolute at propose time.
4. HorizonTargets read as 600-row tail window: older rows look new (duplicate append / refused delta / incomplete week sum). Fix: read by Week_Start filter or full tab (small).
5. decide accepts session_edit by direct call (no write, clientApply unused); inbox never offers it. Fix: refuse or consume clientApply.
6. Supersedes only checked for existence: an inactive/already superseded rule can be superseded again. Fix: require Active TRUE.
