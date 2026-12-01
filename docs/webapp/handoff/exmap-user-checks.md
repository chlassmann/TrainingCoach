# Nutzer-Check: Übungs-Zuordnung als Popup (D171)

Was der Harness **nicht** prüfen kann: echtes Browser-Layout, Fokus/Tastatur, das Live-Sheet. Stand: 01.12.2026, gebaut in `webapp/client/exmap.js` + `Api_proposals.gs`.

Voraussetzung: alle `webapp/dist/*.gs` zusammen hochladen (`node build.mjs`, `npx @google/clasp push -f`) und ein neues Deployment — `client/exmap.js` fällt im alten Stand still auf „Popup erscheint nicht" zurück, es gibt keinen Fehlerbanner.

## 1. Popup öffnet beim Anlegen (Kernfall)
1. Training starten, `+ Übung` → einen Namen tippen, den der Katalog nicht kennt (z. B. `LifeFitness Pulldown`), `Hinzufügen`.
2. Erwartet: Die Karte erscheint und **direkt danach** das Sheet „Übung zuordnen: LifeFitness Pulldown" mit den Modi „Im Katalog" / „Neu anlegen".
3. Erwartet: „Im Katalog" zeigt Suchfeld + Auswahlliste aus dem Katalog (`api_exerciseOptions`), „Neu anlegen" ein Namensfeld (vorbelegt), eine Pflicht-Muskelgruppe (direkt) und Chips für „auch indirekt gezählt".

## 2. Zuordnen zu einer Katalogübung
1. Suchbegriff tippen (z. B. `pulld`), passende Übung wählen, `Zuordnen`.
2. Erwartet: Sheet schließt, die gelbe Zeile in der Karte („nicht zugeordnet: zählt noch nicht …") ist weg, keine Fehlermeldung.
3. Kontrolle im Sheet: `ExerciseAlias` hat **genau eine** neue Zeile `Alias_Norm = lifefitness pulldown`, `Exercise_ID = <Katalog-ID>`, `Source = user`, plus eine `ChangeLog`-Zeile. `Exercises` bleibt unverändert.

## 3. Neu anlegen mit Muskelgruppen
1. Sheet erneut öffnen (gelbe Zeile → `Zuordnen`), Modus „Neu anlegen", Namen ändern, Muskelgruppe wählen, ein, zwei Chips „auch indirekt" antippen, `Anlegen & zuordnen`.
2. Erwartet im Sheet: eine neue `Exercises`-Zeile (`Mapping_Status = mapped`, `Created_By = user`) und **je Muskelgruppe eine** `ExerciseMuscle`-Zeile mit `Role = direct` bzw. `indirect` (niemals `primary`). Früher überschrieb die zweite Zeile die erste — hier muss die Anzahl stimmen.

## 4. „Später" und später bearbeiten
1. Popup mit `Später` schließen (ohne Auswahl).
2. Erwartet: kein Schreibvorgang im Sheet, kein Fehler; die gelbe Zeile in der Karte bleibt mit `Zuordnen`-Button — Tippen öffnet dasselbe Sheet erneut, mit demselben Namen.
3. Einheit beenden, einen Satz loggen, dann Tab **Woche**: oben steht „1 Übung ist nicht zugeordnet …" mit dem Namen als Button. Tippen öffnet das Sheet erneut; nach dem Zuordnen und `Aktualisieren` ist der Hinweis weg und die Sätze zählen im Volumen (Rücken 1 direkt, Bizeps 0,5 indirekt bei `EX_lat_pulldown`).

## 5. Fehlerfälle
1. Flugmodus an, Sheet öffnen, `Zuordnen` mit Auswahl: Erwartet „Keine Verbindung: Zuordnung nicht gespeichert.", Sheet bleibt offen.
2. Namen in einer zweiten Sitzung auf eine **andere** Übung mappen: Erwartet `Der Name ist schon <ID> zugeordnet.` (kein stilles Umhängen), Sheet bleibt offen.
3. Ohne Auswahl `Zuordnen`: „Bitte zuerst eine Übung aus dem Katalog wählen.", kein Serveraufruf.

## Bekannte Grenzen
- Kein automatischer Vorschlag (AG-06/Embeddings ist nicht gebaut): die Auswahl kommt aus dem Katalog, nicht aus einem Ranking.
- Zuordnungen sind **nicht** offline-fähig (Katalogsache, bewusst nicht in die Warteschlange gelegt).
- Die Sätze behalten ihren getippten Namen in `Sets.Exercise_Typed`; umgeschrieben wird nichts.
