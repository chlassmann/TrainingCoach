# Katalogbasierte Wochenplanung: Test- und Big-Bang-Plan

Status: umgesetzt auf Branch `integration/catalog-week-planner` (Vertragstests und Integrationsfixes F-B1 bis F-B8 siehe unten); Live-Retrofit und Freischaltung stehen aus. Die Freischaltung erfolgt als ein zusammenhaengendes Release, nicht als Parallelbetrieb zweier Planer.

## Ziel und verbindlicher Rahmen

- Der manuelle Ausblick liefert die Trainingstage, das Gym und das Zeitbudget. Es gibt keine erforderliche Einheitentyp-Auswahl und keine feste Zuordnung von Uebungen zu Wochentagen.
- Der Wochenplaner waehlt konkrete Kataloguebungen und Satzzahlen gemeinsam fuer die offenen Tage. Er beruecksichtigt Wochenvolumen, direkte und indirekte Muskelzuordnung, Trainingshistorie, Geraete, Zeit, Erholung, Praeferenzen und bestehende harte Regeln.
- Dieselbe `Exercise_ID` wird pro Trainingswoche hoechstens in einer Einheit trainiert oder geplant. Mehrere Saetze derselben Uebung in dieser Einheit sind erlaubt. Die bestehende Woche ist Freitag bis Donnerstag.
- Variation nutzt die Historie als Praeferenz, nicht als Vorrang vor Sicherheit, Verfuegbarkeit, Zeit und dem Wochenziel. Identische Eingaben ergeben denselben Plan.
- Ist ein Ziel unter den harten Bedingungen nicht erreichbar, nennt die App die betroffene Muskelgruppe, die verbleibende Luecke und einen nachvollziehbaren Grund; sie verletzt keine harte Regel, um ein Ziel zu erzwingen.
- `WeekPlan` ist die einzige aktive Quelle konkreter geplanter Uebungen; `Sessions`/`Sets` bleiben Quelle der tatsaechlichen Durchfuehrung. Ein beim Start fixierter Plansnapshot ist fuer den spaeteren Soll-Ist-Vergleich unveraenderlich.

Arbeitsannahmen fuer die Umsetzung: Nur explizites `Training=yes` plant einen Tag. `no`, `auto` und fehlende Zeilen sind keine implizite Zusage; `auto` und alte Typ-Overrides werden beim Retrofit nicht als Training interpretiert. Ein fehlendes Gym oder Zeitbudget wird als unvollstaendige Planung sichtbar gemacht, nicht still aus einem alten Split erfunden. Bereits gespeicherte historische Daten bleiben unveraendert. Diese Annahmen im Live-Retrofit vor Aktivierung anzeigen.

## Ausfuehrbares Testset: Rotphase

`node webapp/acceptance/run_catalog_week.js` fuehrt die beiden Vertragssuites und die vorhandenen zugehoerigen Regressionstests aus und gibt bei Nichterfuellung Exit 1. Es maskiert keine Fehlschlaege. Die Vertragssuites bleiben bewusst ausserhalb des automatischen `*_test.js`-Runners: Vor der Implementierung ist Rot erwartet, nicht ein gruener CI-Check. Im Big-Bang-Release in die normale Testsuite uebernehmen und ohne erwartete Fehlschlaege ausfuehren.

| ID | Vertrag |
|---|---|
| A01-A02 | Ausblick: explizite Tage ohne Split, `no`/`auto` ausgeschlossen, letzte Zeile pro Datum gewinnt. |
| A03-A04 | Typ- und vorlagenfreie Woche mit konkreten Kataloguebungen und tatsaechlich erreichten, machbaren Volumenzielen. |
| A05-A07 | Schon trainierte Uebung, Gym-Ausstattung, Zeitbudget und explizite Luecke bei zu kleinem Katalog. |
| A08-A11 | Determinismus; zentraler Validator verbietet Wiederholung zwischen Tagen bzw. gegen Historie, erlaubt mehrere Saetze in einer Einheit. |
| A12-A15 | Retrofit alter Ziel-only-Wochenplaene; keine Abhaengigkeit von alten Vorlagen; Woche-Grenze und Variation bei Alternativen. |
| A16-A17 | Ein alter Split darf keine nicht bestaetigten Tage erzeugen; ein gespeicherter konkreter Wochenplan bleibt wiederverwendbar. |

Der Testvertrag erweitert `planWeek` um konkrete `days[].exercises` mit `exerciseId`, numerischen `sets` und `days[].estMin`; `validatePlan` erhaelt `ctx.weekExerciseDates` als Zuordnung von Uebungs-ID zu ISO-Daten bereits durchgefuehrter Einheiten. `applyToDays([], rows)` liefert explizite Ausblick-Tage; `nextTrainingDay` wertet dieselben Ausblickzeilen aus und liefert ohne Folgetag `null`. Die Wochenansicht gibt die `exerciseId` jeder Uebung aus; Post-Review erhaelt den bei Sessionstart fixierten Inhalt als `planSnapshot`. Diese Schnittstellen sind fuer die Umsetzung festgelegt, nicht bereits implementierte Funktionen.

`catalog_week_integration.js` fuehrt zusaetzlich reale Plan-Adapter in einer In-Memory-Sheet-Umgebung aus und prueft Teile von B01-B03, B06-B10 und B12-B16. Die Core-Vertragssuite deckt bereits Teile von B03-B06, B10-B12 und B17 ab, darunter die Donnerstag/Freitag-Grenze und einen unvollstaendigen versionierten Plan. Die existierenden Regressionstests werden durch den Runner ebenfalls ausgefuehrt. Das ist keine echte Apps-Script-/Live-Sheet-Umgebung.

Stand der Rotphase: 19 Core- und 15 Integrationsvertraege schlagen fehl; sieben Vertragstests sowie alle 28 ausgewaehlten bestehenden Regressionstestdateien bestehen. Die roten Tests beschreiben das noch nicht implementierte Zielverhalten und ersetzen nicht die unten genannten, noch zu automatisierenden Gate-Details.

## Zusaetzliche automatisierte Release-Gates

Die folgenden Gates beschreiben den vollstaendigen Umfang. Wie oben genannt sind nur Teile bereits ausfuehrbar; die verbleibenden Faelle muessen **im Rahmen der Entwicklung noch implementiert** werden. Bestehende Tests sind nur dann ein Ersatz, wenn sie den jeweils genannten neuen Datenfluss tatsaechlich ausfuehren; alte und neue Assertions nicht parallel als widerspruechliche Vertraege stehen lassen.

| ID | Ebene | Konkreter Nachweis |
|---|---|---|
| B01 | Outlook/API | Montag `yes` trotz altem Split; andere Tage `no`, `auto` oder unbelegt; nur Montag in Planung, Job und Anzeige. Drei Wochen UI-Vorschau ohne gespeicherte Zeilen ist kein gespeicherter Plan. |
| B02 | Outlook/API | Fehlendes/ungueltiges Gym oder Budget, doppeltes Datum, unlesbares Datum und fehlender naechster Tag fuehren zu sichtbarer Diagnose; keine still erfundenen Tage. |
| B03 | Wochenplaner | Drei Tage, zwei Gyms und unterschiedliche Budgets: alle gewaehlten Uebungen sind am jeweiligen Tag verfuegbar; die vorhandene Zeitschaetzung samt Supersaetzen passt zu jedem Budget; Muskelvolumen inkl. indirekter Anteile und Caps ist messbar korrekt. |
| B04 | Wochenplaner | Unmoeglicher Zielkorridor: Luecken mit Gruppe, verbleibenden Saetzen und Grund; weder Wiederholung noch Ueberzeit oder Cap-Ueberschreitung als Erfolg ausgeben. |
| B05 | Validator | Gleiche ID in mehreren geplanten Tagen, abgeschlossener Einheit und KI-Entwurf wird jeweils abgewiesen; mehrere Saetze am selben Tag sind erlaubt. Freitag/Donnerstag und die Grenze zur Folgewoche explizit pruefen. |
| B06 | Historie | Korrigierte/superseded, geloeschte, ausgelassene und Aufwaermsaetze sowie Alias-Zuordnung nach bestehender Datenkonvention pruefen; keine Doppelzaehlung. Unaufgeloeste Historie sichtbar machen statt Eindeutigkeit zu behaupten. |
| B07 | Neuplanung | Verpasster Tag, veraenderter Ausblick, Gym/Budget, absolvierte Abweichung und veraenderte Regeln/Geraete: offene Restwoche wird neu geplant; geloggte und laufende Einheit sowie ihr Snapshot bleiben unveraendert. |
| B08 | Konsistenz | `api_weekPlan`, `api_planDay`, Bootstrap, Runner und nach Neuladen angezeigter Plan liefern dieselben IDs, Saetze und Gym/Budget fuer dieselbe gespeicherte Version. |
| B09 | Revision/Bedienung | KI-Revision, akzeptierter Vorschlag, Tausch und manuelles Hinzufuegen gegen bereits trainierte und kuenftig reservierte IDs pruefen. Konflikt sichtbar ablehnen oder Restwoche konsistent neu planen; keine parallelen Planquellen. |
| B10 | Sicherheit | Hard-Praeferenzen, Ruhezeiten ueber Wochengrenze, Gate/Readiness, Wochen- und Session-Caps, nicht verfuegbares Geraet und Deload bleiben wirksam. Bestehende Regressionstests adaptieren, nicht loeschen. |
| B11 | Variante | Zwei gleichwertige Alternativen und bekannte Historie: bevorzugt weniger kuerzlich trainierte Uebung; ohne Alternative bleibt vorherige Woche wieder zulaessig. Gleicher Eingabezustand erzeugt stets denselben Plan. |
| B12 | Persistenz | Alter `Plan_Json` ohne konkrete Uebungen wird einmal neu berechnet; Wiederholungsaufruf nutzt die neue Version. Beschaedigter Plan, konkurrierende Schreibvorgaenge, Lock-Busy, Wiederholung und Schreibfehler liefern keine scheinbar gespeicherte Version. |
| B13 | Retrofit | Bestehende `PlanSessions`, `Cycle`, `OutlookDays`, laufende Sessions, alte Vorschlaege/Jobs und `ChangeLog` bleiben lesbar. Nicht uebernommene `auto`-Tage/Typ-Overrides und noetige manuelle Ausblick-Eintraege sichtbar ausweisen; Wiederholung der Migration ist idempotent. |
| B14 | Offline | Alte gecachte Kataloge und ausstehende Operationen: Update/Schemawechsel erkannt; Replay idempotent, kein Ueberschreiben neuerer Planung und kein doppelter Satz. Ohne Verbindung keine falsche Aussage, dass eine Neuplanung gespeichert wurde. |
| B15 | Post-Review/Learning | Fuer eine abgeschlossene Session den beim Start verwendeten Snapshot vergleichen, auch nach spaeterer Wochen-Neuplanung; Learning-Revision und Cache invalidieren bei relevanten Eingaben ohne alte Vorlagen als aktive Quelle. |
| B16 | Jobs/Deload | Folgejob verwendet naechsten expliziten Ausblick-Tag; ohne solchen keinen erfundenen Job. Wochen-Trigger, manuelle Neuplanung und Deload beziehen sich auf dieselbe Planung und erhalten ihre bisherigen Sicherheitsregeln. |
| B17 | Fehler und Grenzen | Leerer/zu kleiner Katalog, fehlendes Mapping, unbekannte Ausruestung, unvollstaendige History, grosse Datenmenge und fehlende Konfiguration: begruendete Fehler/Warnungen, keine falsche Erfolgsmeldung. |
| B18 | Deployment/Performance | Ein Wochenplan-Read statt unabhaengiger Neuberechnung pro Tag; unveraenderte Requests/Ansichten erzeugen keine unnoetigen Schreibvorgaenge oder Hintergrundjobs. Ablauf und Deploy-Guards aus #163 bleiben bestehen. |

**Regression:** gezielt mindestens `server_plan_test`, `outlook_core_test`, `api_outlook_test`, `week_freeze_test`, `plan_input_hardening_test`, `agents_stage2_test`, `plan_revision_core_test`, `proposal_core_test`, `client_outlook_test`, `client_picker_test`, `client_runner_test`, `client_flow_test`, `client_screens_test`, `learning_core_test`, `learning_adapter_test`, `review_facts_test`, `write_paths_test`, `migrate_live_test` und Bundle-/Schema-Tests ausfuehren; danach `cd webapp && npm run check` und `npm run build`. Tests, die den alten Split oder Vorlagen als Planungsquelle voraussetzen, auf den neuen Vertrag umstellen; weiterhin benoetigte Sicherheits- und Historienassertions behalten. Private Import-Fixtures koennen fehlen: Skips getrennt ausweisen, nicht als vollstaendige Abdeckung bezeichnen.

## Big-Bang-Entwicklungsplan

1. **Vertrag und Retrofit fixieren.** Konkretes versioniertes `WeekPlan.Plan_Json` und Session-Snapshot definieren; Eindeutigkeitsregel fuer identifizierte, tatsaechlich absolvierte Arbeitssaetze und nicht mehr aktive Korrekturen an den bestehenden Datenregeln ausrichten. Dateninventur fuer alte Ausblick-`auto`-Zeilen, Overrides, laufende Einheiten, alte Jobs und gespeicherte Plaene erstellen. Kein Live-Sheet ohne Backup veraendern.
2. **Gemeinsame Eingaben aufbauen.** Einen Aufloeser fuer explizite Ausblick-Tage implementieren und in Tages-, Wochen-, Folgejob- und Deload-Pfad verwenden. Validierung der unvollstaendigen Eingaben und eine klare Meldung bei leerem Planungshorizont einfuehren.
3. **Wochenplaner und Validator ersetzen.** Katalog, Historie und alle geplanten Tage gemeinsam auswerten, konkrete Satzzahlen und Tagesplaene innerhalb der Budget- und Sicherheitsgrenzen erzeugen; vorhandene Volumen-, Zeit-, Geraete- und Praeferenzregeln wiederverwenden. Eindeutigkeit zentral validieren. Zielkonflikte und begrenzte Historienlesefenster explizit behandeln; bei unvollstaendiger Datenbasis keine garantierte Eindeutigkeit vortaeuschen.
4. **Persistenz und Restwochenplanung umstellen.** Versionsgebundenes Speichern mit Lock, relevanter Eingabeversion und idempotentem Wiederanlauf. Laufende/abgeschlossene Einheiten nicht ueberschreiben. Wochenansicht und Start lesen dieselben gespeicherten konkreten Einheiten. Alte Ziel-only-Plaene als unbrauchbar erkennen, einmal neu berechnen; Fehler sichtbar lassen.
5. **Alle Aenderungs- und Folgepfade migrieren.** Runner-Tausch und manuelle Ergaenzung, KI-Review/Revision, Vorschlaege, Jobs und Deload gegen dieselbe Regel und Planversion pruefen. Post-Review und Learning auf den zum Start fixierten Snapshot umstellen. Keine neuen `PlanSessions`-Vorlagen als Nebeneffekt akzeptierter Plaene erzeugen; Wiederholungs-/Crash-Replay alter Schreibvorgaenge gesondert absichern.
6. **UI, Offline und Altcode bereinigen.** Einheitentyp-Wahl und Split-Defaults aus dem aktiven Planungsfluss entfernen; Katalogpicker ohne Vorlagentypen bedienen. Offline-Cache und Warteschlangen versionieren. Erst nach Umstellung aller Aufrufer `assignSplit`, `weekdaySplitFromCycle`, Rotations-Fallbacks, vorlagenbasierte Planung und ungenutzte Konfiguration entfernen; belegte Historien-, Import- und Kompatibilitaetspfade nicht blind loeschen. Schema-Drops sind nicht Voraussetzung fuer den ersten Release.
7. **Alle Gates gemeinsam erfuellen.** A01-A17 gruen und B01-B18 automatisiert, Regression und vollstaendiger Build gruen. Mit reprasentativem Sheet-Abzug die Ausblick-Vollstaendigkeit, Datenkonvertierung, Zeitgrenzen, freie Geraete, Snapshot-Konsistenz und Replan pruefen. Offene Skips und echte Live-Grenzen separat protokollieren.
8. **Einmalig ausrollen.** Vorher Sheet- und Deployment-Backup und Rueckfallverfahren pruefen; aktive Sessions und Pending-Jobs beruecksichtigen. #163 deployt bei Push auf `main` automatisch: Zusammenfuehren erst nach allen Gates und Retrofit-Freigabe. Schema/Apps-Script-Bundle/Client und Datenumstellung als ein koordiniertes Release mit kontrolliertem Umschaltpunkt bereitstellen; Kompatibilitaet waehrend des Umschaltens testen. Danach Live-Smoke fuer Ausblick, Woche, Start, Abschluss, Neuplanung und Offline-Replay. Bei Fehler auf gesicherte Version zurueckstellen, ohne nach dem Umschaltpunkt entstandene Trainingsdaten zu ueberschreiben.

Keine verdeckte Legacy-Fallback-Planung: Historische Daten und explizit dokumentierte Migrations-/Replay-Adapter sind nicht gleichbedeutend mit einem zweiten aktiven Planer.

## Integrationsfixes F-B1 bis F-B8 (Branch `integration/catalog-week-planner`)

Diese Punkte sind Ergebnisse des Integrations-Reviews und nicht mit den Vertragszeilen B01-B18 oben identisch. Wo ein Vertrag davon abweicht, ist die Abweichung hier festgehalten.

- **F-B1 Fingerabdruck:** Die gespeicherte Wochenplan-Version haengt am Fingerabdruck der relevanten Eingaben; geaenderte Regeln, Geraete oder Historie erzeugen eine Neuplanung der offenen Restwoche.
- **F-B2 Plan ab heute:** Geplant wird ab dem heutigen Tag; vergangene, nicht trainierte Tage werden nicht mehr neu belegt.
- **F-B3 Feste Tage:** Bereits gespeicherte Trainingstage bleiben fest; eine Neuplanung verschiebt sie nicht.
- **F-B7 Warnen statt abweisen:** Eine manuell hinzugefuegte Uebung, die in dieser Woche schon trainiert wurde, wird mit Warnung `week_repeat` gespeichert und nicht abgelehnt (Abweichung von B09: Tatsachen werden nie verworfen; die Oberflaeche fragt einmal nach).
- **F-B8 Wochenhistorie offline:** Der Runner haelt die Wochenhistorie im Bootstrap nach jedem Satz aktuell (Bootstrap-Key `tc.bootstrap.v2`), damit spaetere Ergaenzungen auch offline den Konflikt sehen.
- F-B4, F-B5 und F-B6 stehen in `reports/cat-b4.md`, `reports/cat-b578.md` und `reports/cat-b6.md`.
