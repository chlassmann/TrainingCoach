# Gemini-Prompt: Sheet-Voraussetzungen prüfen und sicher korrigieren (2026-12-25)

Basis: Sheet "Trainingscoach DB (MIG-05 Test)" (Name aus dem Movement_Pattern-Prompt übernommen, bitte mit dem Live-Sheet abgleichen). Sollwerte stammen aus `webapp/schema/tabs.json` (schema_v 1), Stand `main` nach P7 (#117, #118, #119, #120).

Warum jetzt: P7 hat drei Ops ergänzt, die Tabs lesen und schreiben, die im Live-Sheet stimmen müssen:
- `pref_save` und `api_listPreferences` brauchen `Preferences` mit Spalte `Rev` (leer zählt als 0) und `Active` als TRUE/FALSE.
- `note` schreibt in `ChatLog` (`Msg_ID`, `Ts`, `Role`, `Text`, `Agent`, `Session_ID`).
- `proposal_decide`, `exercise_add` und `pref_save` schreiben in `OpsDedup`, `ChangeLog`, `Proposals`, `ExerciseAlias`.
Nichts davon ist im laufenden Apps-Script-Deployment geprüft (UNVERIFIED). Zusätzlich gibt es im Admin-Menü den Eintrag "Schema-Check" (`Api_schema_check.gs`), der dieselben Header gegen `tabs.json` prüft und Funde in `DataQuality` schreibt. Läuft der, ist dieser Prompt nur die zweite Meinung; ob er dieselben Regeln anwendet, ist UNVERIFIED.

Vorgehen in zwei Schritten, je ein eigener Prompt. Zuerst A einfügen, den Bericht lesen, dann erst B.

---

## Prompt A (nur prüfen, nichts ändern; ab hier in Google Sheets Gemini einfügen)

Du prüfst dieses Spreadsheet gegen die Sollliste unten. Ändere in diesem Schritt nichts: keine Zelle, keine Formatierung, keine Tabs, kein Sortieren.

Regeln für den Abgleich:
- Der Tab-Name muss exakt übereinstimmen (Groß-/Kleinschreibung, keine Leerzeichen). Ein fehlender Tab ist ein Fund.
- Die Kopfzeile ist Zeile 1. Vergleiche sie mit der Sollliste: Spaltenname exakt, Reihenfolge exakt, keine fehlenden und keine zusätzlichen Spalten. Leere Zellen in Zeile 1 zwischen belegten Spalten sind ein Fund. Gib jeden Unterschied einzeln aus, auch führende oder nachgestellte Leerzeichen.
- Tabs mit Art `S` haben als letzte Spalte `Rev`. Tabs mit Art `E` (append-only) haben kein `Rev`.
- Der Schlüssel (Spalte "Schlüssel") muss in den Datenzeilen eindeutig und nicht leer sein. Bei zusammengesetzten Schlüsseln (`A+B`) gilt die Kombination. Nenne Duplikate und leere Schlüssel mit Tab und Zeilennummer.
- Zusätzliche Tabs, die nicht in der Liste stehen, nur nennen.

Zusatzprüfungen auf Datenwerte (nur lesen, Zeilennummern nennen):
1. `Preferences`: `Active` nur TRUE oder FALSE; `Priority` nur `hard` oder `soft`; `Rev` leer oder ganze Zahl >= 0; `Rule_ID` eindeutig.
2. `ChatLog`: `Msg_ID` eindeutig; `Role` nur `user`, `assistant` oder `system` (andere Werte nur nennen).
3. `ChangeLog`: `Change_ID` eindeutig; `Entity` und `Action` nicht leer.
4. `OpsDedup`: `Op_ID` eindeutig.
5. `Proposals`: `Status` nur `pending`, `accepted`, `declined`, `deferred` oder `accepted_needs_release` (laut `02-data-model.md` TAB-19); `Rev` ganze Zahl (leer nur nennen).
6. `ExerciseAlias`: `Alias_Norm` eindeutig, `Exercise_ID` existiert in `Exercises` (Spalte `Exercise_ID`).
7. Jeder Tab mit Spalte `Date` oder `Ts`: Werte sind echte Datums-/Zeitwerte oder ISO-Text, keine Texte wie "heute"; nur nennen.

Ausgabe: eine Tabelle mit den Spalten `Tab | Befund | Zeile/Spalte | Soll | Ist | Schweregrad (blockiert / Warnung / Hinweis)`. Danach eine Zusammenfassung: Anzahl Tabs geprüft, Anzahl Befunde je Schweregrad, Liste der fehlenden Tabs, Liste der Tabs ohne Befund. Rate nicht: kannst du einen Tab nicht lesen, schreibe "nicht lesbar" statt eines Ergebnisses.

Sollliste (Tab | Art | Schlüssel | Anzahl Spalten | Spalten in Soll-Reihenfolge):

| Tab | Art | Schlüssel | Spalten | Soll-Kopfzeile |
|---|---|---|---|---|
| `Config` | S | `Key` | 6 | Key, Value, Type, Description, Updated_At, Rev |
| `Preferences` | S | `Rule_ID` | 12 | Rule_ID, Priority, Scope_Type, Scope_Value, Rule_Type, Rule_Json, Text_DE, Stated_On, Source, Active, Supersedes, Rev |
| `Gyms` | S | `Gym_ID` | 9 | Gym_ID, Name, Equipment_Class, Has_Rack, Brands, Quirks, Known_Devices, Active, Rev |
| `Exercises` | S | `Exercise_ID` | 21 | Exercise_ID, Name_Canonical, Name_DE, Equipment_Type, Gym_Bound, Assisted_OK, Is_Anchor, Has_E1rm, Rep_Min, Rep_Max, Plate_Step_Kg, Unilateral, Superset_Eligible, Stretch_Variant, Mapping_Status, Mapping_Candidate, Typed_As, Created_At, Created_By, Movement_Pattern, Rev |
| `ExerciseMuscle` | S | `Exercise_ID+Muscle` | 5 | Exercise_ID, Muscle, Role, Confirmed_At, Rev |
| `MuscleGroups` | S | `Muscle` | 5 | Muscle, Name_DE, Core, Display_Order, Rev |
| `Cycle` | S | `Key` | 4 | Key, Value, Updated_At, Rev |
| `PlanSessions` | S | `Plan_Item_ID` | 19 | Plan_Item_ID, Horizon_ID, Plan_Kind, Date, Session_Type, Pos, Exercise_ID, Superset_Group, Sets, Rep_Min, Rep_Max, Structure, Target_RIR, Rest_s, Est_Min, Status, Notes, Cue, Rev |
| `Sessions` | S | `Session_ID` | 19 | Session_ID, Date, Week_Start, Session_Type, Session_Type_Raw, Plan_Item_ID, Gym_ID, Block_Week, Week_Override_ID, Status, Started_At, Ended_At, Time_Budget_Min, Session_Min, Session_RPE, Readiness_ID, Summary_Json, Op_ID, Rev |
| `Sets` | E | `Set_ID (dedup Op_ID)` | 42 | Set_ID, Op_ID, Granularity, Session_ID, Slot_ID, Date, Week_Start, Exercise_ID, Exercise_Typed, Set_No, Sets_Count, Sets_Raw, Reps_Raw, Rest_Raw, Import_Flag, Exercise_Order, Role, Status, Weight_Raw, Weight_Kg, Weight_Parse, Reps, RIR, RPE, Intensity_Raw, RPE_Raw, Session_Min_Raw, Superset_Group, Round, New_Device, Deviation, Substitution_Of, Hard_Set, Week_Override_ID, Supersedes_ID, Phase_Legacy, Block_Week, Notes, Written_At, Equipment_ID, Feedback_Source, Substitution_Reason |
| `Readiness` | E | `Readiness_ID` | 10 | Readiness_ID, Date, Session_ID, Sleep, Energy, Flag, Code, Adjustment_Json, Supersedes_ID, Op_ID |
| `SafetyEvents` | E | `Event_ID` | 13 | Event_ID, Type, Resolves_Event_ID, Date, Session_ID, Readiness_ID, Trigger, Input_Text, Classification, Answers_Json, Outcome, Restrictions_Json, Llm_Usage_ID |
| `BodyMetrics` | E | `ID` | 17 | ID, Date, Weight, BodyFat, Waist, Arm, Thigh, Kcal, Protein, Fat, Carbs, Muscle_Mass, Steps, Chest, Note, Sleep, SleepQuality |
| `Jobs` | S | `Job_ID` | 14 | Job_ID, Type, Status, Params_Json, Result_Ref, Attempts, Max_Attempts, Created_At, Started_At, Finished_At, Lease_Until, Error, Op_ID, Rev |
| `ChangeLog` | E | `Change_ID` | 10 | Change_ID, Ts, Entity, Entity_ID, Action, Before_Json, After_Json, Source, Proposal_ID, Reason |
| `Proposals` | S | `Proposal_ID` | 12 | Proposal_ID, Kind, Status, Payload_Json, Validation_Json, Summary_DE, Job_ID, Llm_Usage_ID, Created_At, Decided_At, Applied_Change_ID, Rev |
| `Principles` | S | `Principle_ID+Version` | 9 | Principle_ID, Version, Title, Text_DE, Evidence_Refs, Valid_From, Status, Drive_File_ID, Rev |
| `EvidenceLog` | E | `Evidence_ID` | 15 | Evidence_ID, Review_Month, Principle_ID, Query_ID, Source_Type, Source_Ref, Title, Year, Grade, Outcome, Status, Watch_Count, Rejected_With, Note_File_ID, Proposal_ID |
| `ModelRouting` | S | `Task_Key+Order` | 12 | Task_Key, Order, Alias, Model, Timeout_s, Max_Tokens, Temperature, Price_In_per_1M, Price_Out_per_1M, Active, Provider, Rev |
| `Prompts` | S | `Prompt_ID+Version` | 8 | Prompt_ID, Version, System_Text, User_Template, Output_Schema_Json, Active, Created_At, Rev |
| `LlmUsage` | E | `Usage_ID` | 18 | Usage_ID, Ts, Task_Key, Model, Fallback_Used, Prompt_ID, Prompt_Version, Tokens_In, Tokens_Out, Cost_EUR, Latency_ms, Status, Cached_Tokens, Cost_Source, Schema_Valid, Repair_Used, Job_ID, Op_ID |
| `OpsDedup` | E | `Op_ID` | 4 | Op_ID, Op_Type, Result_Json, Processed_At |
| `AppLog` | E | `Log_ID` | 9 | Log_ID, Ts, Level, Origin, Fn, Message, Context_Json, App_Version, Schema_V |
| `DataQuality` | E | `DQ_ID` | 9 | DQ_ID, Ts, Tab, Row_Key, Field, Type, Raw_Value, Handling, Status |
| `RuleParams` | S | `Param_ID+Scope` | 8 | Param_ID, Scope, Value, Unit, Principle_ID, Valid_From, Status, Rev |
| `ResearchQueries` | S | `Query_ID` | 7 | Query_ID, Principle_ID, Question, Search_String, Active, Last_Run, Rev |
| `ExerciseAlias` | S | `Alias_Norm` | 5 | Alias_Norm, Exercise_ID, Source, Created_At, Rev |
| `ChatLog` | E | `Msg_ID` | 6 | Msg_ID, Ts, Role, Text, Agent, Session_ID |
| `EquipmentCatalog` | S | `Equipment_ID` | 14 | Equipment_ID, Manufacturer, Product_Line, Model, Equipment_Type, Loading, Unilateral, Primary_Muscles, Movement, Muscles_Verified, Source_URL, Seed_Source, Active, Rev |
| `GymEquipment` | S | `Gym_Item_ID` | 10 | Gym_Item_ID, Gym_ID, Equipment_ID, Generic_Name, Present, Notes, Source, Updated_At, Load_Share, Rev |
| `HorizonTargets` | S | `Week_Start+Session_Type+Muscle` | 6 | Week_Start, Session_Type, Muscle, Target_Sets, Notes, Rev |
| `OutlookDays` | S | `Date` | 9 | Date, Training, Gym_ID, Time_Budget_Min, Session_Type_Override, Note, Source, Updated_At, Rev |
| `LearningExperiments` | S | `Experiment_ID+Rev` | 22 | Experiment_ID, Rule_ID, Rule_Version, Scope_Key, Proposal_ID, Status, Baseline_Json, Baseline_Revision, Evidence_Revision, Plan_Revision, Hash_Version, Change_Json, Activated_At, Evaluate_After, Evaluate_Until, Min_Outcomes, Outcome_Json, Invalidated_At, Invalidation_Reason, Supersedes_ID, Created_At, Rev |
| `ModelCatalog` | S | `Provider+Model` | 10 | Model, Provider, Context_Length, Max_Completion_Tokens, Price_In_per_1M, Price_Out_per_1M, Currency, Source, Fetched_At, Rev |

Nicht geprüft werden die Anzeige-Tabs `Start` und `Wochenstatus` (reine Ansicht).

---

## Prompt B (korrigieren; erst nach Lesen des Berichts aus A einfügen)

Korrigiere jetzt nur die Befunde aus deinem Bericht, die in genau diese Klassen fallen. Alles andere bleibt unverändert und wird nur erneut aufgelistet.

Erlaubt:
1. Kopfzellen in Zeile 1: führende/nachgestellte Leerzeichen entfernen und Groß-/Kleinschreibung auf den Sollwert setzen, wenn der Name sonst eindeutig dieselbe Spalte meint (z. B. `rev ` -> `Rev`). Keine Umbenennung auf inhaltlich andere Namen.
2. Fehlt in einem Tab der Art `S` nur die letzte Spalte `Rev`, hänge `Rev` als neue letzte Kopfzelle an. Datenzellen darunter bleiben leer (leer zählt als 0).
3. Fehlt ein ganzer Tab, lege ihn mit exakt der Soll-Kopfzeile aus der Liste an (Zeile 1, Spalten in Soll-Reihenfolge), ohne Datenzeilen. Seed-Tabs (`Config`, `RuleParams`, `MuscleGroups`, `Cycle`, `Exercises`, `ModelRouting`, `Prompts`) nicht mit Daten füllen, nur nennen, dass sie leer sind.

Verboten: Spalten löschen, umordnen oder in die Mitte einfügen; Datenwerte ändern oder löschen; Duplikate entfernen; Zeilen löschen oder sortieren; Tabs umbenennen oder löschen; Formeln oder Formatierungen ändern; Werte "korrigieren" (z. B. Active, Status, Datum). Befunde in diesen Klassen und alle fehlenden oder zusätzlichen Spalten außerhalb von Punkt 2 nur melden.

Vorgehen: Jede Änderung einzeln ausführen und in einer Liste festhalten (`Tab | Zelle | alt | neu`). Führe danach Prompt A erneut aus und gib den neuen Bericht aus. Rate nicht, wenn etwas nicht eindeutig ist: nicht ändern, melden.

---

## Danach (nicht im Sheet)

- Die gemeldeten, nicht korrigierten Befunde (Reihenfolge, Duplikate, ungültige Werte, fehlende Seed-Daten) entscheiden wir einzeln; sie sind keine Gemini-Aufgabe.
- Danach den Admin-Menüpunkt "Schema-Check" laufen lassen und beide Ergebnisse vergleichen.
- Erst dann die P7-Ops im echten Deployment ausprobieren (`pref_save` anlegen/ändern/deaktivieren, `note`, `proposal_decide`).
