# Gemini-Prompt: neuer Tab `WeekPlan` für D209 (eingefrorener Wochenplan), Stand 2026-12-28

Basis: das Live-Sheet der Trainingscoach-App. Betroffen: ein neuer Tab `WeekPlan` (TAB-41). Quellen: `webapp/schema/tabs.json`, `docs/webapp/02-data-model.md`, Entscheidung D209 in `docs/webapp/decided_rules.md`.

Ohne den Tab läuft die App weiter wie vor D209 (Wochenplan live berechnet) und zeigt die Warnung `week_freeze_off`. Der Tab darf also nach dem Deploy angelegt werden. Alternative zum Prompt: das Schema-Kit (`webapp/schema/kit/Code.gs`) legt ihn an.

## Prompt (in Google Sheets Gemini einfügen)

Lege einen neuen Tab `WeekPlan` an. Zeile 1 sind genau diese Spaltenüberschriften, in dieser Reihenfolge, als Text, sonst nichts schreiben:

`Week_Start`, `Outlook_Hash`, `Plan_Json`, `Reason`, `Created_At`, `Updated_At`, `Rev`

Formatiere ALLE Spalten als Nur-Text (Format > Zahl > Nur-Text), auch die leeren Zeilen darunter, damit `Week_Start` und die Zeitstempel nicht in Datumswerte umgewandelt werden. Friere Zeile 1 ein. Füge keine Datenzeilen hinzu: die App schreibt sie selbst (eine Zeile je Woche).

Danach nur lesen: Nenne mir die Überschriften der Zeile 1 des Tabs `WeekPlan`.

## Danach

1. Beide `dist/*.gs` deployen (macht nicht Gemini), dann in der App den Wochenplan-Popup öffnen.
2. Erwartet: im Tab `WeekPlan` steht genau eine Zeile für die laufende Woche (`Reason` = `new_week`, `Rev` = 1). Ein zweiter Aufruf ändert die Zeile nicht.
3. Ändere im Ausblick einen Tag dieser Woche (Training, Gym, Minuten oder Typ): beim nächsten Aufruf steigt `Rev` auf 2, `Reason` = `outlook_changed`.

Rücknahme: den Tab löschen oder leeren (dann `new_week` bei jedem Aufruf neu berechnet).

## UNVERIFIED

- Apps-Script-Laufzeit (Lesen/Schreiben des Tabs, Sperre) ist nur im Node-Harness geprüft, nicht live.
