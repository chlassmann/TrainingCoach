# D186 – tägliche LLM-Planprüfung: Nutzer-Check

Stand 18.12.2026. Die automatisierten Tests prüfen Kontext, Request-Verdrahtung und Fallbacks; ein echter Apps-Script-/LLM-Lauf ist damit nicht verifiziert.

1. **Deploy:** Alle Dateien aus `webapp/dist/` gemeinsam in das Apps-Script-Projekt hochladen (besonders `Api_plan.gs`, `Plan_reviewCore.gs`, `ReviewCore.gs`, `LlmCore.gs` und die Client-Dateien). Danach die Web-App neu laden.
2. **Vor der Eingabe:** Heute öffnen, bevor Schlaf/Frische bestätigt werden. Es darf kein `llmReview` und kein AG-03-Aufruf für den Background-Preload entstehen.
3. **Nach der Eingabe:** Gym und Zeit wählen, Tageszustand bestätigen. Der Plan zeigt zunächst „Plan wird mit Tageskontext und Coach-Blick geprüft …“ und erst danach das Review vor der Übungsliste. In `LlmUsage` erscheint ein AG-03-Eintrag mit `Prompt_ID=ag03_review`, `Prompt_Version=3`.
4. **Kontext:** Mit mehreren abgeschlossenen Einheiten und Outlook-Einträgen für die nächsten Tage wiederholen. Das Review muss sichtbare Bezüge zu Verlauf, heutigem Code und Ausblick haben und ausdrücklich als „Coach-Urteil (KI)“ anzeigen, ob eine Absegnung, Überarbeitung oder keine Absegnung empfohlen wird. Das ist keine menschliche Coach-Freigabe. Gelöschte/superseded Sätze und offene Einheiten dürfen nicht als absolvierte Leistung erscheinen.
5. **Änderung:** „Vor dem Training ändern“, anderen Bereitschaftscode bestätigen. Es muss ein neuer Plan-Request mit dem neuen Code erfolgen; der alte Plan darf nicht mehr gestartet werden.
6. **Fallback:** Bei nicht konfiguriertem/budgetiertem LLM oder Timeout muss der deterministische Plan weiterhin mit ausdrücklichem Hinweis „nicht KI-geprüft“ erscheinen. Bei roter Flagge/offener Sicherheitsfrage darf kein Review-Aufruf stattfinden und der Start bleibt gesperrt.
7. **Dedup:** Denselben unveränderten Plan-Kontext erneut laden. Das erfolgreiche Review darf aus `OpsDedup` kommen (`Op_Type=plan_day_review`) und keinen zweiten bezahlten AG-03-Call auslösen. Ein fehlgeschlagener Call wird nicht zwischengespeichert.
