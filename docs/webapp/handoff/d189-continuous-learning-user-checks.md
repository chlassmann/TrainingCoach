# D189 – Kontinuierliches Lernen: Live-Migration und Nutzer-Check

Stand 19.12.2026. Die automatisierten Tests ersetzen keinen echten Apps-Script-/Sheet-Lauf. Die Umsetzung erfolgt nicht durch den Agenten am Live-System. `learning_mode` bleibt bis zur ausdrücklichen Aktivierung auf `off`.

## 1. Backup und additive Schema-Migration

1. Zuerst eine Kopie des Live-Sheets anlegen. Bestehende Zeilen nicht überschreiben und keine historischen Schätzwerte nachträglich als verifiziert markieren.
2. In `Sets` hinter `Equipment_ID` zwei Spalten ergänzen:
   - **AO (41): `Feedback_Source`**, optional, Enum `user_manual | automatic_loadcheck | import_legacy | unknown`. Leere Bestandszeilen bedeuten `unknown`.
   - **AP (42): `Substitution_Reason`**, optional, Enum `availability | preference | other | unknown`. Leere Bestandszeilen bedeuten `unknown`.
3. Neue Tabelle **`LearningExperiments`** mit Schlüssel `Experiment_ID+Rev` und genau diesen Spalten **A:V** anlegen:
   `Experiment_ID`, `Rule_ID`, `Rule_Version`, `Scope_Key`, `Proposal_ID`, `Status`, `Baseline_Json`, `Baseline_Revision`, `Evidence_Revision`, `Plan_Revision`, `Hash_Version`, `Change_Json`, `Activated_At`, `Evaluate_After`, `Evaluate_Until`, `Min_Outcomes`, `Outcome_Json`, `Invalidated_At`, `Invalidation_Reason`, `Supersedes_ID`, `Created_At`, `Rev`.
   `Status` ist `active | evaluating | kept | rolled_back | expired | invalidated | inconclusive`. Die Tabelle ist append-only; keine Bestehenden Revisionen überschreiben.
4. In `Jobs.Type` den Wert **`learning_review`** und in `ChangeLog.Entity` den Wert **`learning_experiment`** ergänzen.
5. In `Config` den Schlüssel **`learning_mode`** mit Typ `text`, Wert **`off`** und Beschreibung `off|shadow|active` anlegen.
6. Die optionalen RPE-Parameter **nicht** zur Aktivierung vorausfüllen. Erst nach separater fachlicher Freigabe können `learning.rpe.target_min` und `learning.rpe.target_max` als ganze Zahlen gesetzt werden. Eine Volumen-Erhöhung braucht zusätzlich `learning.rpe.allow_volume_increase=TRUE`; ohne diese drei Werte bleibt CL-04 inaktiv.

Die maschinenlesbare Referenz ist `webapp/schema/tabs.json`; das zugehörige Kit wird mit `node webapp/schema/build_kit.js` erzeugt und nicht manuell editiert.

## 2. Gemeinsames Deployment

Alle Dateien aus `webapp/dist/` gemeinsam hochladen, insbesondere `Api_learning.gs`, `LearningCore.gs`, `Learning_evalCore.gs`, `Learning_hashCore.gs`, `Api_plan.gs`, `Api_jobs.gs`, `Api_proposals.gs`, `Api.gs`, `ProposalCore.gs`, `PlanCore.gs`, `Rules` sowie die geänderten Client-Dateien. Danach Web-App und Apps-Script-Version gemeinsam aktualisieren. Ein gemischter Stand aus altem Client und neuem Lern-Server ist nicht freigeben.

Der Review-Fixstand verwendet `clplan.v2` und bindet `planRevision` in das Kandidaten-Signal. Ältere pending Learning-Proposals und `clplan.v1`-Snapshots nicht freigeben oder als verifiziert übernehmen; nach dem gemeinsamen Deployment neue Proposals und Snapshots erzeugen.

## 3. Pflicht-Checks am Live-System

1. **Off/Default:** Mit `learning_mode=off` laufen Planen, Starten, Logging und Abschluss unverändert. Es entstehen keine `learning_review`-Jobs und keine Lern-Overrides.
2. **Prospektive Snapshots:** Eine neue Einheit planen und starten. In `OpsDedup` muss ein `plan_snapshot` mit `specVersion=clplan.v2` liegen; `session_start` referenziert dessen ID und sendet den Planinhalt. Der Server muss denselben Inhalts-Hash und denselben aktuellen Lernkontext bestätigen; erst dann enthält `Sessions.Summary_Json` den Server-Snapshot mit `verified=true`. Alte Einheiten, alte Snapshot-Versionen und lokale Bootstrap-Kopien bleiben von der Kalibrierung ausgeschlossen.
3. **Kontext und Provenienz:** Beim Abschluss Dauer/RPE sowie die Kontextfragen beantworten. Ein manueller Satz trägt `Feedback_Source=user_manual`; eine akzeptierte automatische Lastanpassung `automatic_loadcheck`. Ein Tauschgrund wird strukturiert gespeichert. Fehlender Kontext darf nicht als „normal“ gewertet werden.
4. **Shadow:** Auf `shadow` umstellen und nach einer abgeschlossenen Einheit den deterministischen `learning_review`-Job beobachten. Kandidaten können als Proposals erscheinen, haben aber keine Planwirkung und können erst nach Wechsel auf `active` über den normalen Freigabe-Pfad angenommen werden.
5. **Aktive Freigabe:** Auf `active` umstellen und genau einen geprüften Kandidaten annehmen. Erwartung: eine neue Rev-1-Zeile in `LearningExperiments` plus ChangeLog; **keine** Kopie des Overrides in `RuleParams` oder `Preferences`. Der nächste Plan muss die freigeschaltete Änderung tatsächlich zeigen und weiterhin `validatePlan` bestehen.
6. **Duration-Scope:** Die Kalibrierung bleibt auf höchstens ±10 Minuten und ±20 % begrenzt. Bei einem Plan außerhalb des Scope erscheint der Hinweis `learning_scope_mismatch`; die App muss einen neu validierten Basisplan ohne diese Kalibrierung verwenden.
7. **Expiry/Korrektur:** Ein Experiment mit erreichtem `Evaluate_Until` darf keinen Override mehr ableiten. Dasselbe gilt nach Korrektur oder Supersession einer Zeile aus `Baseline_Json.sourceRows`. Eine neue, unbeteiligte Outcome-Zeile darf das Experiment dagegen nicht invalidieren.
8. **Safety-Stop:** Ein ungelöstes Safety-Ereignis stops alle gelernten Overrides sofort. Nach dem Lösen wird nicht automatisch ein alter Draft als aktuell akzeptiert; der Plan wird mit aktuellem Kontext neu erzeugt.
9. **Substitution:** Verfügbarkeitsbedingte Tauschungen erzeugen keine Präferenz. Erst drei explizite Bestätigungen mit `preference` können einen kompatiblen Kandidaten erzeugen. Muskeln, Bewegungsmuster, Anker, harte Preferences und Geräteverfügbarkeit müssen weiter gelten.
10. **Outcome und Retry:** Erst frische, verifizierte Outcome-Sessions dürfen `active → evaluating → kept` weiterführen. Denselben Job wiederholen: keine doppelten Proposals, Experiment-Revisionen, ChangeLog- oder OpsDedup-Zeilen und kein Sprung ohne neue Outcomes. Bei Guardrail-Verletzung muss `rolled_back` den Override auch dann stoppen, wenn der anschließende Status-Schreibvorgang fehlschlägt.
11. **RPE erst nach Freigabe:** Zielband und Volumenflag setzen, dann leichte und harte vergleichbare Einheiten prüfen. Keine gleichzeitige Last- und Volumen-Erhöhung; Muskel-Caps, Wochenkorridor und Session-Cap bleiben maßgeblich.
12. **Research:** Ein `accepted_needs_release`-Research-Proposal darf weder Code noch Prompts oder Safety-Regeln selbstständig verändern.
13. **Review-Regressionen:** Ein Duration-Artefakt mit `activation=false` darf weder beim Apply noch zur Laufzeit wirken, auch nicht mit neu berechneten Hashes. Envelope-/Experiment-Revisions und Rule/Change-Type müssen zusammenpassen. Nach einer Kontext-, Safety- oder Modusänderung darf ein alter `verified=true`-Snapshot nicht mehr gelten; ein veränderter Planinhalt an `session_start` muss zu `verified=false` führen.
14. **Readiness-Race:** Nach dem Absenden der Bereitschaft darf `api_planDay` erst nach erfolgreichem Queue-Flush laufen. Bei einem Retry mit verbleibenden Ops darf keine Plananfrage entstehen; nach dem Flush müssen Plan-Snapshot und späterer `session_start` denselben Kontext haben.

## 4. Laufzeit und Pilot

- Shadow/active liest die revisionsrelevanten Tabs vollständig, damit alte Korrekturen nicht durch ein Tail-Window übersehen werden. Die Duration-Prüfung führt normativ 10.000 Bootstrap-Replikate aus. Deshalb `learning_review`-Dauer, Jobs-Lease, Timeouts und Sheet-Lesezugriffe beim ersten echten Lauf messen; bei Überschreitung nicht still auf eine kleinere Stichprobe oder ungeprüfte Tail Reads ausweichen.
- Mit **einer Regelgruppe und einem Experiment gleichzeitig** starten. Vorher Baseline, Zielband, Guardrails, Mindest-Outcomes und Expiry notieren. Die ersten Ergebnisse sind explorativ und kein statistisch oder medizinisch validierter Trainingsnachweis.
- Für den Pilot bitte sichtbare Planänderung, `Experiment_ID+Rev`, Quell-Session-IDs, Outcome-Artfakt/Digest und etwaige Warnungen je Schritt protokollieren.
