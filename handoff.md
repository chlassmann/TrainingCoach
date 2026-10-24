# Handoff – Trainingscoach (Stand 22.10.2026)

Ziel: Projekt in eine andere Umgebung (anderer Rechner / anderes Claude-Setup) umziehen, ohne Kontext zu verlieren.
**Quelle der Wahrheit ist das Git-Repo** – dieses Dokument ergänzt nur, was nicht im Repo steht.

## 1. Was das Projekt ist
Evidenzbasierter Hypertrophie-/Kraftcoach, vollständig als Claude-Code-Projekt umgesetzt (Sprache: Deutsch).
Claude hält einen 2-Wochen-Plan, erzeugt Tagespläne, loggt Einheiten und steuert Volumen/Progression.
Regeln: `CLAUDE.md` (Rolle, Split, Prinzipien, Workflow, Known pitfalls) – **zuerst lesen**.

## 2. Repo-Inhalt (alles committed, Working Tree clean, Branch `master`, kein Remote konfiguriert)
| Pfad | Zweck |
|---|---|
| `CLAUDE.md` | Projektinstruktionen, Prinzipien, Workflow, Known pitfalls |
| `data/training_log.csv` | Komplette Trainingshistorie (Single Source für Lasten) |
| `data/body_metrics.csv` | Gewicht, Umfänge, kcal/Protein |
| `data/plan_horizon.md` | Rollierender 2-Wochen-Plan |
| `data/next_session_plan.md` | Zuletzt erzeugter Tagesplan (aktuell: Fr 23.10. Pull) |
| `data/current_cycle.md` | Split, Blockstatus, Änderungsprotokoll |
| `data/preferences.md` | Dauerhafte Nutzerregeln (Vorrang vor Standardregeln) |
| `data/muscle_map.md`, `data/exercise_map.csv` | Volumenzählung (fraktional) |
| `data/profile.md` | Basisdaten, Ziele, Ernährung |
| `data/inbox/` (+`processed/`) | Fallback für mobile Logs |
| `tools/training_tools.py`, `tests/` | Deterministische Helfer (`validate`, `append`, `volume`, `last`, `unmapped`) + Tests |
| `docs/gym-floor-chat-addendum.md` | Anweisungen für das mobile Projekt „Gym-Floor Chat“ (muss mit CLAUDE.md synchron bleiben) |
| `.claude/` | Skills (daily-plan, log-workout, sync-inbox, weekly-review, deload-check), Subagents (volume-auditor, progression-analyst), Hooks (SessionStart, PostToolUse für Log), `settings.json` |

Nicht im Repo (per `.gitignore`): `.claude/settings.local.json` (lokale Berechtigungen – in der neuen Umgebung neu erteilen), `__pycache__/`, `handoff-metabolism.md`, `Trainingsplan 2.xlsx` (bereits nach `data/archive/` migriert).
Zusätzliche lokale Branches `claude/tomorrows-training-plan-a8b544`, `claude/upper-body-workout-log-d045a9` (Worktree-Reste, vermutlich bereits in `master` eingeflossen – vor dem Löschen mit `git branch --no-merged master` prüfen).

## 3. Umzug – Schritte
1. **Repo übertragen**: `git bundle create tc.bundle --all` (kein Remote vorhanden) oder Ordner kopieren (inkl. `.git`). Alternativ privates Remote anlegen und pushen.
2. **Voraussetzungen**: Python ≥ 3.10 (hier 3.14.5, nur Stdlib), Git, Claude Code, Bash verfügbar (Hooks nutzen `bash`; unter Windows Git Bash).
3. **Prüfen**: `python -I -m unittest discover -s tests` und `python -I tools/training_tools.py validate`.
4. **Claude Code im Projektordner starten**: SessionStart-Hook gibt Inbox-Hinweis + letzte Logzeilen aus. Berechtigungen (`git add/commit`, `python -I tools/...`) neu freigeben.
5. **Globale Nutzer-Settings** (`~/.claude/CLAUDE.md`) sind nicht Teil des Repos: Relevant sind u. a. „Definition of done = in laufender App verifiziert“, Regressionstest bei entkommenen Bugs, `/code-review high` vor Commit, Batch-Review-Format. Bei Bedarf mitnehmen.
6. **Mobiles Projekt „Gym-Floor Chat“** (claude.ai): Instruktionen aus `docs/gym-floor-chat-addendum.md` – unabhängig vom PC-Umzug, aber Inhalt muss synchron bleiben.
7. Claude-Memory (`~/.claude/projects/<pfad>/memory/`) enthält für dieses Projekt nichts Wesentliches – alle Nutzerregeln stehen in `data/preferences.md`.

## 4. Aktueller Stand
- Letzte geloggte Einheit: **Mi 21.10.2026 Full Body** (Fitness First Frankfurt, Readiness B2). Block 1, Block-Woche 2 (16.–22.10.) abgeschlossen, alle Kern-Gruppen im Korridor (12–16).
- **Nächste Einheit: Fr 23.10.2026 Pull (voll)**, Sportpark Elz, 60 Min, Block-Woche 3. Plan liegt in `data/next_session_plan.md`; Readiness offen (beim Start erfragen).
- Gyms Block-Woche 3: Fr/Sa/Mo Sportpark Elz · So gym100 Limburg · Di–Do (27.–29.10.) Fitness First Frankfurt (Training Mi; Di/Do nur auf Ansage).
- Kein Deload geplant (Entscheidung beim Nutzer). Letzter Deload Aug. 2026.
- Monatlicher Evidenz-Review: erster `weekly-review` im November fällig.
- Letzter Commit: `fcc3c5a status: Review-Korrekturen Plan Block-Woche 3`.

## 5. Offene Punkte / Hinweise
- Körpergewicht diese Woche prüfen (`body_metrics.csv`, letzter dokumentierter Wert im Status: 11.10. 69,0 kg).
- `plan_horizon.md` bei jedem Freitags-Plan auf ~2 Wochen fortschreiben.
- Back Squat nie trainiert (Kalibrierung 3×6–8 @ RIR 2–3 an Gyms mit Rack); gym100 hat kein Rack → Hack Squat.
- Viele neue Geräte am Fitness First (21.10.) – Kalibrierung per `New_Device`/`Notes`, noch keine Progressionsbasis.

## 6. Arbeitsregeln (Kurzfassung, Details in CLAUDE.md)
- Logs nur über `python -I tools/training_tools.py append` (nie von Hand), danach **separater** Commit `log: <Datum>`; Status/Plan-Updates in eigenem Commit.
- Nach jedem Logging ungefragt Plan der nächsten Einheit erzeugen (`next_session_plan.md`).
- Wochen = Fr–Do; Lasten nie in Doku abschreiben, immer `last "<Übung>" --gym "<Gym>"`.
- Neue Nutzerwünsche sofort in `data/preferences.md` (+ Addendum nachziehen).
- Kein Cardio, kein Warm-up im Plan, keine Hyrox-Übungen.
