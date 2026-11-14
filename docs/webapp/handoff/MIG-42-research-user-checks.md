# MIG-42 Recherche-Job und Log-Einlesen: Nutzer-Checks

Was die Tests nicht beweisen: alles, was echte Apps-Script-APIs (UrlFetchApp, Sheet, Lock), echte Literatur-APIs oder das Live-Sheet braucht. Code und Logik sind per Node-Test abgedeckt (`npm run check` in `webapp/`).

Vorher: **alle** `webapp/dist/*.gs` zusammen hochladen (`npm run build` in `webapp/`). Neu: `ResearchCore.gs`, `LogparseCore.gs`, `Api_research.gs`; geändert: `AgentsCore.gs`, `Api_jobs.gs`. Teil-Upload zeigt sich als `BUNDLE_STALE`/`NOT_CONFIGURED`.

## Einrichtung (Sheet)
1. Tab `ResearchQueries`: mindestens eine Zeile mit `Active=TRUE`, `Principle_ID` eines Prinzips mit `Status=current` in `Principles`, `Search_String` (PubMed-Syntax). Optional zweite Zeile im Feld `Search_String` mit Präfix `EPMC:` für Europe PMC (sonst gilt derselbe Text).
2. Tab `Cycle`: Schlüssel `Last_Evidence_Review` mit Datum `JJJJ-MM-TT` vorhanden (einzige Quelle des Zeitfensters). Fehlt er oder ist kein Datum, lehnt `api_startResearch` den Start ab (`BAD_INPUT`, es wird kein Datum geraten). Liegt der letzte Review weniger als der Mindestabstand zurück, kommt `TOO_SOON`; `{"force":true}` übergeht das.
3. Tab `Config`: optional `research_mailto` (Kontaktadresse für Crossref/PubMed). Nie ein Standardwert; ohne Eintrag läuft der Job anonym.
4. Tab `ModelRouting`: aktive Zeilen für `AG-05-screen`, `AG-05-synth` und `AG-08` prüfen. Offen: ob für `AG-08` die Route `mistral-medium-3` live existiert (Notfall-Alias `azure_ai/gpt-5.4-mini`); `AG-05-synth` hat laut D80 evtl. keine bepreiste zweite Route, dann gibt es bei Ausfall des ersten Modells keinen Fallback. Alias-Einrichtung im Proxy ist nicht Teil dieser Checks.

## Recherche-Lauf
5. Im Apps-Script-Editor `api_startResearch` mit `{}` (oder `{"force":true}` bei zu kurzem Abstand) über eine Test-Funktion starten (oder die Oberfläche, sobald sie existiert) und warten, bis Jobs `done` sind. Erwartung: ein Job `res-…-q-<QueryID>` je aktiver Zeile, danach ein Abschluss-Job `res-…-done`.
6. `EvidenceLog`: neue Zeilen mit `Review_Month`, Quelle (`pubmed`/`europepmc`), `Source_Ref` (PMID oder DOI), `Status` (`new`/`watch`). Kein Eintrag darf einen nicht verifizierten oder zurückgezogenen DOI als Beleg tragen.
7. `Proposals`: höchstens ein `principle_text`/`principle_logic`-Vorschlag je Frage plus ein `report`-Vorschlag vom Abschluss-Job. Warnungen (Blocker) im Feld `Validation_Json` lesen. Ein unbestätigter DOI ist ein Blocker, nie stillschweigend dabei.
8. Echte API-Antworten prüfen: stimmen Treffer (PubMed `edat`-Fenster, Europe PMC, Crossref `retracted`/`update-to`) mit einer manuellen Suche überein? Die Parser sind nur gegen Beispiel-Antworten getestet.
9. Cycle `Last_Evidence_Review` wird **nur** gesetzt, wenn alle Frage-Jobs `done` sind. Nach einem Lauf mit Fehlern darf der Wert unverändert sein.
10. Nochmal starten (gleiche Frage, gleicher Monat): keine doppelten EvidenceLog-/Proposal-Zeilen.

## Annehmen eines Prinzip-Vorschlags
11. `api_acceptPrincipleProposal(<Proposal_ID>)` für einen Testvorschlag: in `Principles` entsteht Version +1 (`Status=current`), die alte Zeile wird `superseded`, `ChangeLog` bekommt eine Zeile (`Entity=principle`, `Action=accept`, `Source=proposal`), der Vorschlag wird `accepted`. Bei `principle_logic`: Status `accepted_needs_release`, keine Änderung an `Principles`.
12. Vorschläge mit Blocker oder Prüfpflicht (`PRI_readiness`/`PRI_nutrition`) lassen sich nicht annehmen; ein zweites Annehmen derselben Version wird als veraltet abgelehnt.

## Log-Einlesen (AG-08)
13. `api_startLogParse(<eingefügte Alt-Tabelle>, <opId>)` mit einer echten Datei aus `data/inbox/processed/*_log.md`: Job `done`, `Proposals` enthält einen `report` mit `reportType=log_parse` und den Kandidaten. Es wird nichts ins Log geschrieben (Anhängen ist nicht Teil von MIG-42).
14. Zeilen vergleichen: Übung, Wiederholungen, Gewicht, Datum stimmen mit der Datei überein; `weight_raw` ist unverändert. Bei ausgefallenem Modell steht in den Hinweisen „regelbasiert eingelesen".

## Nicht verifiziert (nur im Live-Sheet möglich)
- UrlFetchApp-Verhalten (Limits, Rate-Limits von NCBI ohne API-Key: höchstens 3 Anfragen/s), Zeitlimit der Job-Schritte.
- Sperr-/Schreibpfade (Lock, `Api_append_`, Zellformat) im echten Sheet; Absturz mitten in „Annehmen" lässt den Vorschlag als „veraltet" zurück (kein zweites Version-Anlegen).
- Noch nicht gebaut (bewusst zurückgestellt): Oberfläche zum Starten/Annehmen, `Watch_Count`-Übergang `adopted`, Drive-Notizen, `RuleParams`-Änderungen für `principle_param`, `ResearchQueries.Last_Run`, Bestätigungsformular für AG-08.

## Bekannte Lücken aus dem Code-Review (bewusst nicht behoben)
- Fällt ein Frage-Job nach 3 Versuchen wegen eines vorübergehenden Fehlers (Zeitlimit, Crossref 5xx) endgültig aus, entsteht ggf. kein Abschlussbericht und das Fenster bleibt unverändert: Lauf mit `force` neu starten. Läuft der Abschluss-Job parallel zu einem noch laufenden Frage-Job, meldet er „unvollständig" (Fenster bleibt unverändert).
- Wiederholung nach verlorener Lease: war der Vorschlag schon geschrieben, die EvidenceLog-Zeilen aber nicht, fehlen diese Zeilen; der Bericht zeigt dann 0 Treffer.
- `Watch_Count` zählt das Maximum je Prinzip und wird beim Annehmen nicht zurückgesetzt; ausgeschlossene Studien werden im Folgelauf erneut gesichtet.
- Zahlen-/Quellenprüfung gilt für `claim_de`, nicht für `proposed_text` und `rationale_de`: Vorschlagstext vor dem Annehmen selbst lesen.
- Annehmen ist nicht absturzsicher (zwei `current`-Zeilen möglich, wenn der Lauf zwischen Anhängen und „superseded" abbricht): nach einem Fehler `Principles` prüfen.
- Ein zweiter Start am selben Tag erzeugt mit `force` eine neue runId und bezahlt alle Fragen erneut; EvidenceLog-IDs können bei sehr langen Referenzen kollidieren.
- PubMed/Europe PMC liefern höchstens 50 Treffer je Frage; mehr Treffer setzen `capped` (Fenster bleibt unverändert, Suche enger fassen).
