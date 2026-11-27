# E-6 user checks: load check (D132), spec E-6-load-check

Merged into master (77b7f7b), deployed @51 BUILD_ID 926a24b44747; runner banner wired since 23.11. (`runner.js:642-704`). The rule is pure and tested offline (`tests/loadCheck_test.js`, `migration/tests/test_seed_rules.py`); the LLM explanation ("Warum?" tap, AG-01) is spec-optional and stays off while `loadcheck_llm=FALSE` (default, seeded in `config_phase_e.tsv`).

## Runner (phone, real gym session)
1. Log a working set clearly too heavy (reps below the plan's rep range or RIR below target − margin) -> after the set, a banner offers one plate step DOWN (assisted exercises: more assistance). Accept -> the remaining sets of this exercise prefill lower, the set row carries a `Lastanpassung:` note and `Deviation=true` (visible in the Sheet), `nextLoad` does not read it as progression.
2. Clearly too light (reps at/above range max AND RIR above target + margin) -> banner offers one plate step UP. Suppressed when readiness is C/3 or the top-set rule forbids a raise (no banner).
3. Warmup set, New_Device exercise, back-off set, missing RIR, unknown plate step -> no banner.
4. Max one change per exercise+session, max one plate step, never negative; the banner appears once per logged set (first off-target part wins).
5. Decline the banner -> nothing changes, nothing written.

## Sheet
6. Accepted change: the `Sets` row of the following set shows lower `Weight_Kg`, `Deviation` TRUE, `Notes` contains `Lastanpassung:`; `nextLoad` for the next session ignores it (no progression jump).

## Config + "Warum?"-Tap (D154)
7. Einstellungen -> Trigger: `loadcheck_llm` default **TRUE** (D154, seeded via `config_phase_e.tsv`); FALSE = nur deterministische Regel, 0 EUR.
8. Im Runner nach einem abweichenden Satz: Banner mit "Übernehmen"/"Bleibt"/"Warum?". "Warum?" tippen -> 1-2 deutsche Sätze (AG-01, ~0,0005 EUR/Tap, sync 6 s) erscheinen im Banner; bei Gateway-Fehler erscheint stattdessen die Regel-Begruendung (`reason_de`). Doppelt tippen -> eine Antwort (opId-idempotent, OpsDedup).

NOT verified by the agent: real phone rendering of the banner, real Sheet write under lock contention — covered by the checks above.
