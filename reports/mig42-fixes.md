# mig42-fixes
Status: done, committed e59259d on branch `claude/mig42-fixes-dd12d1` (not master, no code review run). `npm run check` in webapp/ passes.
Fixed (failing test first, `webapp/tests/research_core_test.js`): (1) final report also after transient failure with attempts used up; (2) EvidenceLog written before Proposal, retry restores counts from `payload.runStats`; (4) numbers in proposed_text/rationale_de checked (warning `proposal_numbers_unverified`, severity `warn`, not a blocker); (5) accept crash repair (finishes same proposal, never a third version); (6) force re-run reuses same-month/same-window question results, `Evidence_ID` hashes the full ref; (7) Europe PMC cap detected, report names capped queries.
Deferred: (3) Watch_Count reset (needs adopted UI + live EvidenceLog write). Remaining: final job running parallel to an unfinished question.
Files: webapp/server/research_core.js, Api_research.gs, tests/research_core_test.js, tests/german_output_test.js (exceptions for research msg strings; base branch already failed it), docs/webapp/handoff/MIG-42-research-user-checks.md (steps 15-20, gaps rewritten).
Open: make `proposal_numbers_unverified` a blocker? Live checks 15-20 need the Sheet.
Merged master, check green: HEAD b9ce401

## Runde 3 (HEAD b1de161, check gruen, nicht in master gemergt)
- #1 findReusableResult: nur cap=0, lq=0, c!=unknown (flaglose Alt-Ergebnisse werden neu bezahlt).
- #2 tick: optionaler io.onExhausted; ResearchCore.exhaustedFollowUp legt fuer die letzte Frage den Abschluss-Job an; Api_jobs.gs verdrahtet. Live-Check 21.
- #3 Evidenzzeilen tragen _ownProposalId; ApiResearch_appendEvidence_ schreibt Zeilen eines abgebrochenen Versuchs um (keine verwaiste Proposal_ID). Doppelte LLM-Kosten bei Abbruch vor dem Proposal NICHT vermieden, im Handoff als Luecke.
- #5 acceptPrinciple-Repair: ctx.loggedChangeId, kein zweiter ChangeLog-Eintrag; Adapter sucht vorhandene Zeile.
- #4, #6-#8 nur als Hinweise im Handoff (Checks 21-23, Luecken).
- Tests: #1/#3/#5 rot->gruen in research_core_test; #2 Tick-Test in agents_core_test nachtraeglich (nach dem Fix geschrieben, nicht rot gezeigt).
