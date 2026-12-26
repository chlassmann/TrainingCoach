Status: done (P7-0 inventory, read-only, no code changed). Doc: docs/webapp/reviews/p7-0-op-types-inventory.md (73 lines).
Files touched: docs/webapp/reviews/p7-0-op-types-inventory.md (new), reports/p7-0-inventory.md (new). Nothing else edited; no commit; no branch switch.
Tests run: none (inventory only).
Findings: 8 op types confirmed unimplemented (api_core.js:49-51). No schema change needed for 6 of 8. `new_device_baseline` and `proposal_decide` are already covered by client-side or existing endpoints, so they may not need new ops.
Open questions for user: (1) fold exercise_free_text into exercise_add? (2) reorder storage: append rows vs marker row vs drop op (Sets is append-only). (3) target tab for `note` (no spec exists). (4) fold new_device_baseline into set_edit? (5) proposal_decide: op wrapper or keep direct endpoint? (6) pref_save needs a new form; confirm.
Blocking: api_core.js and Api.gs are dirty on fix/p5-followups-routing-dq-weeksheet; base P7 PRs on main after that branch lands.
