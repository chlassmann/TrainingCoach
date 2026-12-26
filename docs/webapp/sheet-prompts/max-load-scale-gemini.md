# Gemini-Prompt: Max-Load-Skalierungen und skalierte Historie im Sheet nachrechnen

Basis: Sheet "Trainingscoach DB (MIG-05 Test)". Der Prompt **liest** die Tabs `ChangeLog`, `Sets`, `Exercises`, `RuleParams` und baut daraus einen **neuen Hilfs-Tab `MaxLoadCheck`**. Er ändert keine App-Tabs, löscht nichts und schreibt nichts in `ChangeLog`.

Wozu: Die App skaliert frühere Arbeitsgewichte einer Übung nach einem gemessenen Max-Load (Faktor = neues e1RM / altes e1RM). Das Sheet speichert nur die Skalierungs-Ereignisse, nie die skalierten Gewichte. Mit dem Hilfs-Tab prüfst du (a) ob die gespeicherten Faktoren zu den Sätzen passen und (b) welches Gewicht die App für einen alten Satz heute rechnet.

Regeln, die der Prompt nachbildet (Quelle: `webapp/rules/loadScale.js`, `webapp/server/load_scale_core.js`, `webapp/rules/e1rm.js`):
- Eine Skalierung ist eine Zeile in `ChangeLog`: `Entity` = `exercise`, `Action` = `update`, `Change_ID` beginnt mit `CHG_ls_`, `After_Json` enthält `"kind":"load_scale"` mit `date`, `factor`, `old_e1rm`, `new_e1rm`, `weight_kg`, `reps`, `rir`.
- Rückgängig = eigene Zeile mit `Change_ID` ab `CHG_lsu_` und `After_Json` mit `"kind":"load_scale_undo"` und `"cancels":"<Change_ID der Skalierung>"`. Eine so aufgehobene Skalierung zählt nicht mehr.
- Eine aktive Skalierung wirkt auf Sätze derselben `Exercise_ID` mit `Date` **strikt vor** `date` der Skalierung. Mehrere Skalierungen multiplizieren sich. Nur Zeilen mit numerischem `Weight_Kg` werden skaliert.
- Skaliertes Gewicht = `Weight_Kg` × Produkt der Faktoren, gerundet auf `Plate_Step_Kg` der Übung (leer oder 0 = 0,5), danach auf 3 Nachkommastellen.
- e1RM eines Satzes = `Weight_Kg` × (1 + (`Reps` + `RIR`) / 30); leere `RIR` zählt als 0; `Reps` = 1 und `RIR` = 0 ergibt `Weight_Kg`; unbrauchbar (leer), wenn `Reps` + `RIR` größer als `RuleParams` `e1rm.max_reps_rir` (live 12) oder Gewicht/Reps leer.
- Alter Basiswert beim Messen = bestes e1RM der Übung in den 28 Tagen **vor** dem Messtag (Messtag selbst ausgeschlossen), auf der bereits skalierten Historie, ohne `Role` = `warmup`, ohne `Status` = `skipped`, ohne ersetzte Sätze (`Supersedes_ID` verweist auf `Set_ID`).

Was UNVERIFIED ist (nicht gegen Gemini getestet): jede Funktion unten (`QUERY`, `FILTER` mit mehreren Bedingungen, `REGEXEXTRACT`, `NUMBERVALUE`, `MROUND`, `LET`, `ARRAYFORMULA`) und ob Gemini sie in genau dieser Form in Zellen schreibt. Deshalb steht jede Formel im Prompt ausgeschrieben; Gemini soll sie unverändert übernehmen und bei einem Fehler melden, nicht umbauen. Ob die Sheet-Prüfung der App (Admin-Menü) einen unbekannten Tab `MaxLoadCheck` meldet, ist ebenfalls UNVERIFIED; im Zweifel den Tab nach der Prüfung löschen.

---

## Prompt (ab hier in Google Sheets Gemini einfügen)

Du arbeitest im Spreadsheet mit den Tabs `ChangeLog`, `Sets`, `Exercises`, `RuleParams`. Lege einen **neuen Tab `MaxLoadCheck`** an (falls er existiert: leeren und neu aufbauen). Ändere, sortiere, filtere oder lösche in keinem anderen Tab etwas.

**Schritt 0: Spalten prüfen (nicht raten).** Lies die Kopfzeile (Zeile 1) von `ChangeLog`, `Sets`, `Exercises`. Erwartet:
- `ChangeLog`: A `Change_ID`, B `Ts`, C `Entity`, D `Entity_ID`, E `Action`, F `Before_Json`, G `After_Json`, H `Source`.
- `Sets`: F `Date`, H `Exercise_ID`, Q `Role`, R `Status`, S `Weight_Raw`, T `Weight_Kg`, V `Reps`, W `RIR`. Außerdem die Spalten `Set_ID` und `Supersedes_ID` (Buchstaben aus der Kopfzeile ablesen).
- `Exercises`: A `Exercise_ID`, K `Plate_Step_Kg`.
Wenn ein Buchstabe abweicht, verwende in allen Formeln unten den Buchstaben aus der Kopfzeile und nenne die Abweichung im Bericht.

**Schritt 1: Block "Skalierungen" in `MaxLoadCheck`, Zelle A1 abwärts.**
- A1: Überschrift `Skalierungen (aus ChangeLog)`.
- A2 bis H2 Kopfzeile: `Change_ID`, `Exercise_ID`, `Datum`, `Faktor`, `Aufgehoben`, `Aktiv`, `Altes e1RM`, `Neues e1RM`.
- A3 (eine Formel, die nach unten ausläuft): `=IFERROR(QUERY(ChangeLog!A2:G, "select A, D where C = 'exercise' and A starts with 'CHG_ls_' and G contains 'load_scale'", 0), "")`
  Das füllt A3:B. Zeilen mit `CHG_lsu_` (Rückgängig) sind durch `starts with 'CHG_ls_'` ausgeschlossen.
- C3: `=ARRAYFORMULA(IF(A3:A="", "", DATEVALUE(REGEXEXTRACT(INDEX(ChangeLog!G2:G, MATCH(A3:A, ChangeLog!A2:A, 0)), """date"":""(\d{4}-\d{2}-\d{2})"""))))`
- D3: `=ARRAYFORMULA(IF(A3:A="", "", NUMBERVALUE(REGEXEXTRACT(INDEX(ChangeLog!G2:G, MATCH(A3:A, ChangeLog!A2:A, 0)), """factor"":([0-9.]+)"), ".", ",")))`
- E3: `=ARRAYFORMULA(IF(A3:A="", "", COUNTIF(ChangeLog!G2:G, "*""cancels"":""" & A3:A & """*") > 0))`
- F3: `=ARRAYFORMULA(IF(A3:A="", "", NOT(E3:E)))`
- G3: `=ARRAYFORMULA(IF(A3:A="", "", NUMBERVALUE(REGEXEXTRACT(INDEX(ChangeLog!G2:G, MATCH(A3:A, ChangeLog!A2:A, 0)), """old_e1rm"":([0-9.]+)"), ".", ",")))`
- H3: `=ARRAYFORMULA(IF(A3:A="", "", NUMBERVALUE(REGEXEXTRACT(INDEX(ChangeLog!G2:G, MATCH(A3:A, ChangeLog!A2:A, 0)), """new_e1rm"":([0-9.]+)"), ".", ",")))`
Wichtig: `NUMBERVALUE(..., ".", ",")` ist Absicht, weil der Faktor im JSON mit Punkt steht und das Sheet-Gebietsschema ein Komma erwartet.

**Schritt 2: Block "Satzprüfung" ab Zelle J1.**
- J1: Überschrift `Skalierte Historie (Rechenweg der App)`.
- J2 bis R2 Kopfzeile: `Set_ID`, `Datum`, `Exercise_ID`, `Weight_Kg roh`, `Faktor gesamt`, `Plate-Step`, `Weight_Kg skaliert`, `Differenz`, `e1RM skaliert`.
- J3 (Satzliste, nur Zeilen mit numerischem Gewicht): `=IFERROR(QUERY(Sets!A2:W, "select A, F, H, T where T is not null and T > 0", 0), "")`
  (`A` = `Set_ID`; falls `Set_ID` nicht in Spalte A steht: Buchstaben aus Schritt 0 nehmen.) Das füllt J3:M.
- N3 (Faktor gesamt, Produkt aller **aktiven** Skalierungen derselben Übung, deren Datum nach dem Satzdatum liegt): `=ARRAYFORMULA(IF(J3:J="", "", MAP(L3:L, K3:K, LAMBDA(ex, d, IFERROR(PRODUCT(FILTER($D$3:$D, $B$3:$B = ex, $C$3:$C > d, $F$3:$F = TRUE)), 1)))))`
  `K` enthält das Satzdatum; falls `Sets!F` als Text kommt, vorher mit `DATEVALUE` in ein echtes Datum umwandeln.
- O3 (Plate-Step): `=ARRAYFORMULA(IF(J3:J="", "", MAP(L3:L, LAMBDA(ex, IFERROR(IF(VLOOKUP(ex, Exercises!A:K, 11, FALSE) > 0, VLOOKUP(ex, Exercises!A:K, 11, FALSE), 0.5), 0.5)))))`
- P3 (skaliertes Gewicht): `=ARRAYFORMULA(IF(J3:J="", "", ROUND(MROUND(M3:M * N3:N, O3:O), 3)))`
- Q3 (Differenz zum Rohwert): `=ARRAYFORMULA(IF(J3:J="", "", P3:P - M3:M))`
- R3 (e1RM auf der skalierten Basis; nur für Sätze mit Reps und RIR): ergänze Hilfsspalten `Reps` und `RIR` per `=ARRAYFORMULA(IF(J3:J="", "", INDEX(Sets!V2:V, MATCH(J3:J, Sets!A2:A, 0))))` bzw. `... INDEX(Sets!W2:W, ...)` in T3 und U3 (RIR leer = 0), dann `=ARRAYFORMULA(IF(J3:J="", "", IF((T3:T + U3:U > VALUE(INDEX(RuleParams!B:B, MATCH("e1rm.max_reps_rir", RuleParams!A:A, 0)))) + (T3:T = 0), "", IF((T3:T = 1) * (U3:U = 0), P3:P, P3:P * (1 + (T3:T + U3:U) / 30)))))`
  (`RuleParams`: `Param_ID` in Spalte A und `Value` in Spalte B laut Kopfzeile prüfen.)

**Schritt 3: Block "Gegenprobe der Faktoren" ab Zelle T1** (nur für Skalierungen, deren Messsatz im `After_Json` steht):
- T2 bis X2: `Change_ID`, `e1RM aus Messsatz`, `Bester alter e1RM (28 Tage, skaliert, vor dem Messtag)`, `Faktor neu berechnet`, `Abweichung zum gespeicherten Faktor`.
- Pro Zeile der Skalierungsliste (A3 abwärts, eine Formel je Zeile, nicht Array):
  - `e1RM aus Messsatz` = `weight_kg × (1 + (reps + rir) / 30)` mit den Werten `weight_kg`, `reps`, `rir` aus `After_Json` (gleiche `REGEXEXTRACT`/`NUMBERVALUE`-Technik wie oben; `reps` = 1 und `rir` = 0 ergibt `weight_kg`).
  - `Bester alter e1RM` = `MAXIFS` über die e1RM-Spalte R des Blocks 2, mit den Bedingungen: gleiche `Exercise_ID`, Datum >= Messtag − 28 und Datum < Messtag, `Role` <> `warmup`, `Status` <> `skipped`, `Set_ID` nicht in `Sets!Supersedes_ID`. Hinweis: Dieser Wert muss mit `Altes e1RM` aus H/G des Skalierungsblocks (gerundet auf 1 Nachkommastelle) übereinstimmen. Achtung: Die Skalierungen, die **zeitlich vor** diesem Messtag liegen, gehören in die Basis; spätere Skalierungen dürfen nicht einfließen (der Messtag-Faktor in Spalte N wäre sonst zu hoch). Setze dafür für diese Rechnung den Faktor aus Spalte N nur aus Skalierungen mit Datum <= Messtag.
  - `Faktor neu berechnet` = `ROUND(e1RM aus Messsatz / Bester alter e1RM, 4)`.
  - `Abweichung` = neu berechnet − gespeicherter Faktor. Alles ungleich 0 rot markieren (bedingte Formatierung, nur in diesem Tab).
  Wenn dir eine dieser Rechnungen mit Array-Formeln nicht gelingt, lasse Schritt 3 leer und schreibe das in den Bericht: Schritt 1 und 2 reichen für die Prüfung der skalierten Gewichte.

**Schritt 4: Bericht als Tabelle ausgeben** (nur lesen):
1. Anzahl Skalierungen gesamt, davon aktiv und aufgehoben.
2. Pro Übung mit aktiver Skalierung: Anzahl Sätze mit `Differenz` ungleich 0, kleinster und größter Faktor gesamt.
3. Die 5 Sätze mit der größten absoluten `Differenz`.
4. Alle Skalierungen, deren `Abweichung` in Schritt 3 ungleich 0 ist, mit Change_ID.
5. Jede Formel, die einen Fehler lieferte, mit Zelle und Fehlertext.
6. Jede Spalte, deren Buchstabe von Schritt 0 abwich.

Nichts außerhalb von `MaxLoadCheck` verändern. Keine Zeilen in `ChangeLog` hinzufügen oder löschen.

---

## Danach (nicht im Sheet)

- Stimmt `Differenz` für einen Satz nicht mit dem überein, was die App anzeigt: erst App neu laden (Bootstrap ist gecacht), dann `Plate_Step_Kg` der Übung prüfen.
- Die App findet Skalierungen über `Change_ID` mit Präfix `CHG_ls`. Eine von Hand ins `ChangeLog` geschriebene Skalierung ohne dieses Präfix wird von der App nicht gesehen.
- Nicht prüfbar mit diesem Prompt: der Zeitpunkt, an dem die App die Skalierung in einer LLM-Eingabe anwendet (Review, Lernen). Das prüft der Test `tests/load_scale_test.js` im Repo.
