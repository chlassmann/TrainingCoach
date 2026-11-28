# Nutzer-Checks: Session-Feedback 28.11.2026 (D159–D166)

Umgesetzt im Harness (`npm run check` grün, 28.11.2026); NICHT verifiziert in Apps Script / Live-Sheet / am Handy.
Deploy: **alle** `webapp/dist/*.gs` zusammen hochladen (Bundle neu bauen, Pitfall BUNDLE_STALE), danach neue Version deployen und das Handy neu laden (BUILD_ID-Check in `api_bootstrap`).

1. **Tagesplan übernehmen (D159)**: Woche-Tab → Vorschlag eines einwandfreien Tagesplans zeigt jetzt „Übernehmen / Später / Verwerfen". Übernehmen schreibt die PlanSessions-Vorlage (Control: ChangeLog-Zeile `plan/create`, nächste Planung für das Datum pickt genau diesen Plan).
2. **Übung zuordnen (D160)**: Karte „Übung EX_… existiert nicht im Katalog" → Katalogübung wählen → „Zuordnen" legt die fehlende Exercises-Zeile direkt gemappt an + ExerciseAlias. Kontrolle: Exercises-Tab hat danach die neue ID (Mapping_Status=mapped), Wochenvolumen zählt.
3. **Reduktionsvorschlag ab Satz 2 (D161)**: absichtlich zu schweren Back-off-Satz loggen → Banner „Zu schwer … Vorschlag: − eine Plattenstufe". KEIN Vorschlag, wenn der Back-off zu leicht ist.
4. **Supersatz Teil 2 (D162)**: Supersatz-Übung öffnen → je Teil eine Zeile „A1 Name · zuletzt: …" und „A2 Name · zuletzt: …", Cue je Teil.
5. **Supersatz nachträglich (D163)**: Einheit mit einer laufenden Einzelübung → „Supersatz bilden" ist sichtbar, Liste zeigt nur ungestartete Singles; gemergte Runden: geloggte Sätze bleiben solo A1 (Satznummern/ops unverändert), neue Runden loggen A1+A2.
6. **Vorschlag verstehen + Anpassen (D164)**: Karte zeigt „Inhalt (n)" (Übungen, Sätze, Wdh., RIR, geschätzte Minuten). „Anpassen …" → Text → „Anpassen senden": neuer Revisions-Vorschlag (Kosten: eine Planner-LLM-Runde) erscheint in den Vorschlägen und durchläuft die Prüfung.
7. **KI-Prüfung (D165)**: Karte eines noch nicht geprüften Tagesplans → „KI-Prüfung" → after ein paar Minuten „Prüfung: …"-Zeile + Findings; Handlungsoptionen wie gehabt (Übernehmen / Anpassen / Verwerfen).
8. **Schlafdauer vorbelegt (D166)**: Handy-Sync (Health Connect) → Web-App neu laden → Start-Gate zeigt Schlaf/Frische vorausgewählt (nur wenn heute noch kein lokales Ergebnis und die Readiness noch keine Session hat).

Nicht im Harness prüfbar (Nutzer-Check): echte LLM-Runden von D164/D165 (Kosten, Latenz, Antwortqualität), Live-Sheet-Schreibpfade (Exercises-Append via decideProposal), Verhalten der App nach App-Kill während eines D163-Merges.
