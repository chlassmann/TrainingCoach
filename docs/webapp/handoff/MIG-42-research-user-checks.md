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

## Nachbesserungen aus dem Code-Review (per Node-Test belegt, im Live-Sheet zu prüfen)
Zusätzlich zu den Punkten oben, nach dem Hochladen aller `dist/*.gs`:
15. **Abschlussbericht nach endgültigem Fehler**: Eine Frage-Zeile mit absichtlich kaputtem `Principle_ID` (nicht in `Principles`) als letzte aktive Zeile, Lauf starten. Erwartung: Frage-Job `failed`, trotzdem ein Abschluss-Job `res-…-done` mit `report`-Vorschlag, Blocker `run_incomplete`, `Last_Evidence_Review` unverändert. (Transiente Fehler nach 3 Versuchen laufen über denselben Pfad; nicht gezielt auslösbar.)
16. **EvidenceLog vor Proposal**: Nach einem Lauf haben die neuen `EvidenceLog`-Zeilen `Proposal_ID` = ID des Vorschlags der Frage. `Evidence_ID` hat jetzt das Muster `EV_<Monat>_<Frage>_<Ref gekürzt>_<8 Hex>`. Zeilen früherer Läufe (altes Muster) bleiben; ein Wiederholungslauf im selben Monat kann sie einmalig doppelt anlegen.
17. **Zahlenprüfung im Vorschlagstext**: Ein Vorschlag mit einer Zahl, die weder in den zitierten Abstracts noch im aktuellen Prinzip steht, trägt in `Validation_Json` die Warnung `proposal_numbers_unverified` (Stufe `warn`, **kein** Blocker: Annehmen bleibt möglich, Text vorher gegen die Quelle lesen).
18. **Annehmen nach Abbruch**: Nicht gezielt auslösbar. Falls `Principles` nach einem Fehler zwei `current`-Zeilen derselben ID hat: `api_acceptPrincipleProposal` für **denselben** Vorschlag erneut aufrufen. Erwartung: nur die ältere Zeile wird `superseded`, kein Eintrag mit Version +2, `ChangeLog` ergänzt (Grund endet auf „fortgesetzt“), Vorschlag `accepted`. Bei zwei `current`-Zeilen ohne passenden Vorschlag lehnt das Annehmen mit „mehrere aktuelle Versionen“ ab.
19. **`force`-Neustart im selben Monat**: Nach einem vollständigen Lauf Cycle `Last_Evidence_Review` auf das alte Datum zurücksetzen (gleiches Suchfenster), `api_startResearch({"force":true})`. Erwartung: Frage-Jobs `done` ohne neue `LlmUsage`-Zeilen und ohne neuen Vorschlag; `Result_Ref` enthält `"reused":1`. Ein anderes Fenster oder ein gedeckelter Lauf wird neu bezahlt.
20. **Gedeckelter Lauf**: Bericht nennt die betroffenen Fragen (`counts.cappedQueries`), auch wenn nur Europe PMC (`hitCount` über 50) zu viele Treffer liefert.

21. **Zeitlimit-Abbruch der letzten Frage**: Nicht gezielt auslösbar. Erwartung, falls der Frage-Job `failed` mit Attempts = Max_Attempts endet, ohne dass er zurückkehrte (Apps-Script-Zeitlimit): der nächste Worker-Tick legt trotzdem den Abschluss-Job `res-…-done` an (Hook `onExhausted`).
22. **Abgebrochener Frage-Schritt vor dem Proposal**: Nicht gezielt auslösbar. Falls `EvidenceLog`-Zeilen eine `Proposal_ID` tragen, die in `Proposals` fehlt, schreibt ein erneuter Lauf derselben Frage sie um (leer oder die neue ID).
23. **Annehmen nach Abbruch, ChangeLog**: Beim Fortsetzen (Check 18) entsteht keine zweite `ChangeLog`-Zeile für denselben Vorschlag; `Applied_Change_ID` zeigt auf die vorhandene.

## Bekannte Lücken (bewusst nicht behoben)
- Läuft der Abschluss-Job parallel zu einem noch laufenden Frage-Job (die letzte Frage endet vor einer anderen), meldet er „unvollständig“ (Fenster bleibt unverändert) und wird nicht aktualisiert: Lauf mit `force` wiederholen (fertige Fragen werden dank Wiederverwendung nicht neu bezahlt).
- `Watch_Count` zählt das Maximum je Prinzip und wird beim Annehmen nicht zurückgesetzt; ausgeschlossene Studien werden im Folgelauf erneut gesichtet. Zurückgestellt: braucht den `adopted`-Übergang samt Oberfläche und einen Schreibpfad auf `EvidenceLog`, beides nur live prüfbar.
- Die Zahlenprüfung des Vorschlagstexts warnt nur (`warn`), blockiert nicht; ausgeschriebene Zahlen („vierzehn“) werden nicht geprüft.
- Ein Ergebnis mit `cap` wird bei `force` bewusst neu bezahlt (die Suche soll enger gefasst werden). Eine Frage, die der Code-Fix als wiederverwendbar erkennt, braucht denselben Suchfenster-Beginn (`w` in `Result_Ref`); Läufe vor diesem Fix haben keinen und werden neu bezahlt.
- Ein Frage-Schritt, der nach dem Schreiben der EvidenceLog-Zeilen, aber vor dem Proposal abbricht, sichtet bei der Wiederholung erneut und bezahlt Screening und Synthese ein zweites Mal (begrenzt: ein Wiederholungsversuch, Fenster nur zwischen den beiden Schreibvorgängen). Verwaiste `Proposal_ID` werden umgeschrieben (Check 22), die Kosten nicht vermieden.
- Alte `Evidence_ID`-Muster (vor MIG-42-Nachbesserung, ohne Hash) sind nicht mit den neuen identisch: ein `force`-Neustart im selben Monat legt für dieselben Studien einmalig zweite Zeilen an. Nicht bereinigt.
- Europe PMC `hitCount` über 50 ohne `SRC`-Filter ist Rauschen (Preprints, Patente, Agrar usw.) und löst den Deckel (`cap`) aus, obwohl PubMed vollständig war. Suche mit `SRC:MED` im `EPMC:`-Text enger fassen.
- `Result_Ref` wird auf 480 Zeichen gekürzt (`encodeResult`); lange `sum`-Texte werden abgeschnitten. Eine wiederverwendete Frage (`reused`) nennt die Proposal-ID des alten Laufs, nicht des neuen.
- Die Zahlenprüfung vergleicht als Teilstring: „27“ gilt als belegt, wenn „127“ im Abstract steht. Nur Warnung, daher bewusst belassen.

## Review Runde 3 (clean-context Review von b1de161)
- Behoben: `onExhausted` wird einmal wiederholt (der Job ist schon `failed` und wird nie wieder geclaimt; ein einmaliger LOCK_BUSY hätte den Abschlussbericht dauerhaft verhindert). Rest-Risiko: scheitert auch der zweite Versuch, fehlt `res-…-done`; Recovery: `api_enqueueJob('research_run', {runId:'<RunId>', final:true}, 'res-<RunId>-done')` oder `force`-Lauf.
- Nur live prüfbar: Check 22 (Umschreiben verwaister `Proposal_ID`) und Check 23 (keine zweite `ChangeLog`-Zeile; `Proposal_ID`-Spalte von `ChangeLog` muss dabei gefüllt sein). Das Umschreiben passiert in `ApiResearch_appendEvidence_` (Apps Script, nicht offline getestet).
- PLAUSIBEL, nicht behoben: Das Umschreiben greift auch bei leerer alter `Proposal_ID` eines ANDEREN Jobs desselben Monats und derselben Frage (zweiter Lauf, gleiche Studie): die `no_change`-Zeile bekommt dann die Proposal-ID des neuen Laufs. Folge gering (Evidenz zeigt auf den aktuellen Vorschlag).
- PLAUSIBEL, nicht behoben: Die Bedingung `n === of` für „letzte Frage" steht dreimal (questionStep, executeJob, exhaustedFollowUp); bei Änderung alle angleichen.
