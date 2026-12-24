# Phase 5 — Modellkatalog + Routing-Prefill (Handoff)

Datum: 2026-12-23 · Vorgänger: `gemini-phase5-handoff-2026-12-23.md` · Plan: `docs/webapp/reviews/refactoring-plan-2026-12-22.md` (Status-Block Phase 5)

## Done (gepusht: main b8348e2, PR #108 merged, Clasp-Deploy grün)
- P5-1 `bfdc1e8` parseModelList-Metadaten · P5-tab `107fd22` TAB-40 ModelCatalog + CatalogCore + Jobtyp · P5-2 `152b56c` api_modelMeta, catalog_sync, Monatstrigger, Menü · P5-3 `eefcdbe` Editor-Prefill · P5-4 `acf0481` Drift nach api_saveRouting (+ Dezimalkomma-Fix).
- Frischer-Kontext-Review (Sonnet-Subagent, ein Review über die ganze Phase, nicht pro Commit; `/code-review high` lief NICHT pro Commit): 10 Befunde, behoben: Sync überschrieb bekannte Preise mit Leerwerten bei ausgefallener Quelle (jetzt Keep-if-blank), Drift-Check nach Speichern wartet nur noch kurz auf den Lock, Meta-Cache-Key enthält usd_eur, Drift-DQ_ID enthält Modell-Hash, Modell-IDs mit führendem `=+@-` werden übersprungen, Client-taskMax folgt Nutzereingaben.
- Bewusst offen (niedrig): DQ-Tail-Fenster 800 Zeilen kann alte offene price_drift-Zeile verlieren (einmalige Doppel-ID), ModelCatalog ohne Pruning/Fenster 1500, Monatskey in Spreadsheet-TZ statt Trigger-TZ, LiteLLM-Mehrfach-Deployments: nur das erste zählt.

## Decisions
1. TAB-40 = kind S (Rev nötig für In-Place-Upsert), Spalten `Price_In/Out_per_1M` + `Currency`, `Fetched_At` (statt `*_EUR`/`Updated_At`).
2. EUR-Preise nur mit Config `usd_eur` (nie geraten); ohne Kurs: USD-Zeilen, Drift übersprungen, Prefill nur Limits + Hinweis.
3. `catalog_sync` flaggt nur (DataQuality `price_drift`), korrigiert nichts. LLM-Modelle-Tab (TAB-39) per Nutzer-Entscheid 2026-12-23 aus dem Schema entfernt (ID reserviert); der Menüpunkt „Entfernte Tabs löschen (P4 — zuerst Backup!)“ löscht das Live-Tab mit.
4. Cache 6 h (CacheService-Maximum) statt 24 h; ein Cache-Eintrag pro Modell (100-KB-Limit).
5. P5-5 ist Nutzeraktion (siehe Open) — kein Code schreibt Preise ins Live-Sheet.

## Open (Nutzer, nach Deploy)
① Menü „Modellkatalog synchronisieren (P5)" einmal laufen lassen (Config `usd_eur` vorher pflegen), ② optional `catalogSyncInstallTrigger` (Monatstrigger), ③ Drift-Befunde in DataQuality lesen und die Preise im Routing-Editor korrigieren (gpt-6.2-sol, gemini-flash-lite), ④ Zeilen AG-06-embed + Fallbacks AG-01/02/04/05 im Editor anlegen (Prefill), ⑤ `usd_eur` pflegt der Nutzer selbst (entschieden 2026-12-23); den Menüpunkt „Entfernte Tabs löschen“ nach Backup einmal laufen lassen (entfernt nun auch `LLM-Modelle`, sonst `schema_orphan_tab`).

## Next
Phase 7 (OP_TYPES) erst nach „go". Phase 6 (Template-freier Pool) ist mit-gemergt, Grenzen in `docs/webapp/09-plan-generator.md`.

## Verified
- `npm run check` grün (Typecheck, ESLint, alle Testdateien, check:py bekannte Skips); `node schema/test_schema.js`; minify_guard: nur 9 vorbestehende FAILs in `.sunfire/`-Reports (unverändert ohne meine Änderungen).
- Tests: catalog_core, api_model_catalog (inkl. Prefill, Drift 10×/<20 %, Idempotenz, Save-Drift), client_routing_prefill (Fake-DOM).
- NICHT geprüft: laufende App / echter Routing-Editor im Browser, Live-Sheet, echte Upstream-Antworten (nur Fixtures).
- Live-Sheet-Schritte (Nutzer, 2026-12-23): Backup, Entfernte Tabs löschen, `usd_eur`, Katalog-Sync, Preise/Routing-Zeilen — vom Nutzer als erledigt gemeldet. Stolperstein: Tab `ModelCatalog` muss vorher per Schema-Kit (Wegwerf-Projekt, `LIVE_SS_ID` + `setSs`) oder von Hand (Header = Spalten TAB-40) angelegt werden; die App legt keine Tabs an.
