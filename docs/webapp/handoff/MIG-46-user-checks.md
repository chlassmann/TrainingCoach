# MIG-46 user checks (Drive `screens/` Aufbewahrung, 14 Tage, D108)

Stubs beweisen nur die Verdrahtung, nicht das Verhalten von DriveApp. Diese Schritte pruefst nur du.

1. Web-App neu bauen und deployen (`npm run build` in `webapp/`, **alle** `dist/*.gs` in Apps Script, inkl. neu `RetentionCore.gs` und `Api_retention.gs`).
2. Drive: Ordner `Trainingscoach/screens/` existiert genau einmal. Sonst Script-Property `SCREENS_FOLDER_ID` setzen (Ordner-ID aus der URL).
3. Editor: `screensRetentionTestFolderLog` ausfuehren (legt einen Wegwerf-Ordner mit 3 Dateien und eine Kontrolldatei an, raeumt am Ende auf). Ausfuehrungsprotokoll muss `PASS` zeigen. Bei `FAIL` den JSON-Rest an Claude geben.
4. Editor: `screensRetentionDryRunLog` ausfuehren: loggt "Probelauf: N Dateien, M abgelaufen", loescht nichts. Zahlen gegen den echten Ordner pruefen (solange MIG-44 nichts hochlaedt: 0 Dateien).
5. Editor: `screensRetentionInstallTrigger` **einmal** ausfuehren. Unter "Trigger" erscheint `screensRetentionTick`, taeglich 03-04 Uhr. Erneutes Ausfuehren ersetzt ihn (kein Duplikat). Entfernen: `screensRetentionRemoveTrigger`.
6. Neu: Scope `drive` in `appsscript.json` (DriveApp). Beim ersten Lauf bzw. nach dem Deploy fragt Google einmal nach Drive-Zugriff; zustimmen. Die Web-App braucht danach eine neue Bereitstellung.
7. Nach dem ersten echten Lauf: Tab `AppLog`, Origin `server`, Fn `screens_retention` (nur bei Loeschungen oder Fehlern). Geloeschte Dateien liegen 30 Tage im Drive-Papierkorb.
