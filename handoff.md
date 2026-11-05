# Handoff – Copilot→Claude Log-Übergabe per Markdown + Watcher (05.11.2026, rekonstruiert)

**Done** (Quelle: Dateien/git, HEAD `f4ce2af`, Branch `master`)
- Konzept `docs/copilot/concept_claude_to_copilot.md` geschrieben (uncommittet, Stand VOR den Entscheidungen unten → veraltet).
- Uncommittet: `.md`→`.txt`-Pack-Umbau (`build_copilot_pack.py`, README, 1 Test, `CLAUDE.md` Z. 51). Nichts weiter umgesetzt.

**Contract**
- Copilot kann keine bestehenden Dateien bearbeiten, nur neue anlegen. Claude liest, schreibt nie in Copilot-Dateien.

**Decisions (Nutzerwortlaut, 05.11.)**
1. Unilateral Incline Press: **je Seite einheitlich**; Elz-Eintrag 31.10. (45 kg gesamt) nachträglich umrechnen; Regel steht schon in `data/preferences.md` Z. 18–20 (Gewicht je Seite), Elz-Umrechnung noch offen (unconfirmed: Rechenwert 22,5 kg je Seite).
2. **02 entfällt komplett**; alleinige Regel-/Plan-Quelle für Copilot ist `04` als Markdown. Keine einschränkenden Berechtigungen nötig.
3. **07 (xlsx) wird nie von Copilot geschrieben** → xlsx-Importer entfällt. Körperdaten laufen weiter über das wöchentliche Paket (`body_metrics.csv`) (unconfirmed: so abgeleitet).
5. Ablageort der Copilot-Logs: **OneDrive-Ordner** (Working Store): `C:\Users\c.lassmann\OneDrive - Accenture\Private\Training\Working Store` (existiert; enthält 01, 03, 06, 07.xlsx, noch kein 02/04/Log-Ordner).
4. Neuer Logweg: Copilot legt nach jedem Training eine **neue Logdatei (Markdown)** an; ein **Shell-Script prüft periodisch** auf neue Dateien und startet eine `claude`-CLI-Session, die das Log einliest (`log-workout`/`append`).

**Update (Watcher gebaut, uncommittet)**
- Entscheidung: Logs in `Working Store\logs\JJJJ-MM-TT_log.md`, Format = Tabelle wie `data/inbox/*_log.md`, verarbeitet nach `logs\processed\`.
- `tools/watch_copilot_logs.ps1`: kopiert neue Logs nach `data/inbox/`, archiviert Quelle, startet `claude -p` (sync-inbox). Dry-run getestet (leer/Name/zu neu/ok); echter Lauf + `claude -p`-Berechtigungen NICHT getestet. Task-Scheduler-Eintrag fehlt noch.

**Open**
- Unterordner für Logs (z. B. `logs/`) und Dateiname/Format der Logdatei (Tabelle wie `data/inbox/*_log.md`?) — nicht festgelegt. Watcher muss OneDrive-Platzhalter (Files-on-Demand) und halb synchronisierte Dateien abfangen.
- Watcher-Plattform: Windows (Task Scheduler + PowerShell/Bash) vs. Git-Bash-Loop; Intervall; Schutz gegen Doppelverarbeitung (nach `processed/` verschieben), `claude -p`-Berechtigungen, Fehler-/Benachrichtigungsweg.
- Konzept-Doc überarbeiten: Importer-Teil (`import-xlsx`) und 02-Bezüge streichen; `04`-Generator bleibt (Plan/Regeln als Markdown).
- Unverändert offen: Mapping-Merge (ae/ue-Aliase, `pectoral press`, `reverse flies`-Reihenfolge, Kneeling Glute Isolator in 06), Backfill 31.10.–05.11., `plan_horizon.md` neu, Session_Min=50-Platzhalter, "Block 4"-Labels.
- Vor Umsetzung: Pack-Umbau committen oder verwerfen. `CLAUDE.md` nur auf `main` ändern (aktuell `master`).

**Next**
1. Format/Ablageort der Logdatei mit Nutzer festlegen; Go/No-Go: Beispiel-Logdatei von Copilot erzeugen lassen.
2. Watcher-Script (Dry-run-Modus zuerst) + Test; Anbindung an `sync-inbox` (existiert bereits für `data/inbox/*_log.md`, evtl. wiederverwendbar).
3. Konzept kürzen, dann Mapping-Fixes mit Regressionstest, Backfill, Plan neu, `/code-review high` in frischem Kontext.
- Zu lesen: `docs/copilot/concept_claude_to_copilot.md`, `data/preferences.md`, `tools/training_tools.py`, `.claude/skills/sync-inbox`.

**Verified**
- git status/log, Existenz von `data/inbox/` (nur bis 29.10.), `preferences.md`-Incline-Regel. Transcript-Tail zeigte nur diese Session (alte Session nicht separat auffindbar).
- Nicht verifiziert: alles Copilot-seitige (OneDrive-Sync, Dateierstellung), Tests nicht gelaufen.
