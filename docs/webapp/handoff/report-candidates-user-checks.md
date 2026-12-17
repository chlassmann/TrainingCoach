# User-Checks: D182 Report-Kandidaten (AG-02 bringt Report-Profis aktiv auf)

Nicht im Harness verifizierbar — bitte live in der Apps-Script-Deployten App prüfen.

## Voraussetzungen
1. Alle `webapp/dist/*.gs` zusammen hochladen (sonst fehlt `report_data.gs` im Live-Projekt; `ApiJobs_loadEvidencePack_` liefert dann `null` und AG-02 plant ohne Kandidaten — fail-soft).
2. `npm run check` grün (Harness: Schema, Allowlist-Filter, Proposal-Erzeugung, Dedupe, `applyRuleParam`).

## Live-Schritte
1. Nächste `daily_plan`-/Horizont-Job-Enqueue auslösen (z. B. nach einer Session, FL-08) und in `Proposals` prüfen: Neben dem Plan-Vorschlag (`Kind` daily_plan/horizon) erscheinen ggf. eigene pending-Zeilen mit IDs `PR_<job>_rec_<kandidat>` (z. B. `..._rec_RPT-VOL-HARDSET`), `Summary_DE` beginnt mit "Report-Vorschlag [".
2. Inbox öffnen: Kandidaten werden mit "Übernehmen / Später / Verwerfen" angeboten (bei `review_finding`-Notizen nur "Gelesen"-Acknowledge). Noch nicht entscheiden, nur Sichtbarkeit prüfen.
3. Test-Aktivierung (am besten ein `none`-Kandidat, z. B. RPT-VOL-CONFIRM): "Übernehmen" -> Status accepted, ChangeLog-Eintrag, kein Daten- write außer Status.
4. Test `principle_param` (RPT-VOL-HARDSET, RIR 4 -> 3): "Übernehmen" -> RuleParams-Zeile `hard_set.max_rir|global` ist in place aktualisiert (Value 3, Rev+1, Valid_From heute), ChangeLog `Entity=rule_param`. **Achtung:** danach zählen weniger Sätze als hart (RIR>3) — Volumen-Goldens und Woche-Anzeige prüfen; ggf. zurücknehmen (manuelle Korrektur in RuleParams, nächster Rev).
5. Dedupe: denselben Job erneut laufen lassen (Retry) -> keine doppelte `*_rec_*`-Zeile für offene Kandidaten.
6. Gate: bei `Gate_State` red_flag/msk_warning läuft AG-02 nicht (GATE_BLOCKED) — es entstehen auch keine Kandidaten-Vorschläge.
