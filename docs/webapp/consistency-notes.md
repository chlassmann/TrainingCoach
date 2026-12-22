# Consistency notes (collected from writer reports, resolved in the merge pass)

- [resolved: 03/04/05/06 renamed to 02 names] C1 (06) Tab name: outline "Proposals" vs perspective "ChangeProposals" → use **Proposals** everywhere.
- [resolved: 04 and 06 gpt-5.4-mini screening, Opus 5.5 synthesis] C2 (06) Research screening model: mistral-large-3 (no Haiku, D13 spirit) → OK, align 04.
- [resolved: 02 TAB-28, 01 ADR-13, 05 FN-01/FN-13/section 2, 06 RES follow-ups] C3 (06) `approved_pending_release`: corridor/caps as code constants would need a release after approval.
  Preferred fix: rules module reads numeric parameters (corridor, session cap, time caps, back-off %,
  RIR targets) from a Principles/RuleParams tab, passed in via bootstrap; approval takes effect without
  a code release. Only logic changes need a release. Check 01/02/05 for this.
- [resolved: D19 wins, 04 AG-06] C4 (06/04) Embeddings: D19 uses text-embedding-3-small for exercise matching; perspective said none → D19 wins.
- [resolved: 06 cost section and 04 cost table consistent (<= 3 EUR target, 5 EUR cap)] C5 (06) Research budget: target ≤ 3 EUR, cap 5 EUR per run, inside D12 (< 30 EUR/month) → check 04 cost table.
- [resolved: 03 aligned to 02 (Exercise_Order added in 02 TAB-13)] C6 (03) Field names in flows (Status, Order_No, Mapped, Weight_Raw, Weight_Value/Weight_Parsed, Deviation, Role, Op_ID, Granularity, GateEvents, ResearchNotes) → align to 02 names (02 wins; D15 says Weight_Raw + Weight_Kg).
- [resolved: 04 AG-06, 05 FN-06/FN-17, 03 FL-10] C7 (03) FL-10 mapping job → 04 must have Exercise mapper agent (briefed), 05 needs addExercise + mapping proposal function.
- [open: in README (items 1-3)] C8 (03) Open: per-exercise load convention for "2x20"/per-side loads (FL-11); gate keyword list owner/review cadence; FL-08 skip proposal if plan unchanged.
- [resolved: 01 ARCH-09 formatting fixed] C9 (01) ARCH-09 section possibly malformed after a sed trim → check headings/table in 01. ADR-12 keeps training_tools.py temporarily as golden-file generator (consistent with 08/K1).
- [open: in README (item 9)] C10 (01/05) Open: trigger + self-started processNextJob latency spike; LiteLLM per-key spend/cost headers; mistral-medium p95 latency (D13 eval).
- [resolved: 03 FL-02 step 6 and FL-08 use batchWrite ops; -fb aliases kept as in 05 LIT-05] C11 (05) Session start/finish + reorder modelled as ops in batchWrite (FN-02/FN-07) → check 03 uses the same. Optional `-fb` fallback aliases → align with 04 routing table.
- [open: in README (items 4-6)] C12 (05) Open: hard budget stop vs safety/gym-floor exemption at 100 %; app-created DB spreadsheet → `drive.file` scope; EUR vs USD in LiteLLM budget.
- [resolved: gpt-5.4-mini in 04 and 06] C13 (04/06) Research screening model differs: 04 gpt-5.4-mini vs 06 mistral-large-3 → pick one (proposal: gpt-5.4-mini, cheaper for screening; Opus synthesis unchanged) and align both.
- [resolved: 04 AG-08, 08 section on log parsing] C14 (04) AG-08 Log intake parser: after cut-over the app logs directly → scope AG-08 to one-time legacy backfill + paste fallback only; check 08 uses it that way.
- [resolved: 04 and 05 use gpt-5.4 as reviewer fallback] C15 (04) Reviewer fallback opus-4.8 is same vendor as Sonnet → change to gpt-5.4 (cross-vendor fallback principle).
- [resolved: 03 FL-08] C16 (04) AG-03 plan reviewer runs on every horizon draft, on daily plans only with warnings/repairs (cost choice) → keep, mention in 03 FL-08.
- [resolved: 03/04/05/06/08 renamed] C17 (02) Canonical names: tabs TAB-01..27 in 02 are authoritative (Proposals, SafetyEvents, Sets with Weight_Raw/Weight_Kg/Weight_Parse, Status, Op_ID, Granularity, Hard_Set). Replace GateEvents→SafetyEvents, ResearchNotes→EvidenceLog (+ Drive), Weight_Value/Weight_Parsed→Weight_Kg/Weight_Parse in 03/04/05/06.
- [open: in README (items 7-8)] C18 (02) Open: Session_Min vs per-exercise timestamps for estimateMinutes; OpsDedup monthly compaction (accept). Historical AppLog compaction is no longer open because AppLog receives no new entries and is removed by retention.
- [resolved: 02 TAB-28, 01 ADR-13, 05, 06] C19 (02) C3 not covered: no numeric rule-parameter tab. Add TAB-28 RuleParams (Param_ID, Value, Unit, Principle_ID, Valid_From, Status) read by bootstrap → rules module; reference it in 01/05/06.
- [resolved: 00-outline now D1-D24] C20 (08) Outline line "D1–D24" → update to D1–D24.
- [resolved: 01 ADR-03 and test section, 05 section 2] C21 (08) Goldens for nextLoad/topSetBackoff/applyReadiness/estimateMinutes/deloadSets/e1rm/safetyGate come from CLAUDE.md + skills (hand-written cases, user review), not from training_tools.py. Check 01/05 say the same.
- [resolved: 02 TAB-13 legacy columns, TAB-27 types; D22/D23 decide semantics] C22 (08/02) Legacy data quirks: Intensity semantics changed (percent vs "RIR n" lists), mangled RPE characters, Session_Min "k.A.", negative dip weights (assisted?), missing Gym Oct 2026 → 02 needs legacy columns (Intensity_Raw, RPE_Raw) and DataQuality rules.
- [resolved: D24 (3 training days, app only logging path, one-way export), 08 P5] C23 (08) Parallel run = app is the only logging path + one-way export to legacy CSV shape (no double entry). Ask user: OK? 2 weeks enough?
- [resolved: negative dips D22, Gym backfill D23; oracle archiving open: in README (item 10)] C24 (08) Open user questions: negative dips = assisted?; Gym backfill table for Oct 2026; keep training_tools.py as frozen oracle (proposal: archive after P6, keep in git).
