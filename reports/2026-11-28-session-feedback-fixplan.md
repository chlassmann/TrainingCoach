# Fix-Workorder: Session-Feedback 28.11.2026 (8 Punkte)

Priorisiertes Umsetzungs-Paket für das Feedback aus der Gym-Session vom 28.11.2026 (Screenshots yhduW8B5, n4JNRm9j, 6FVsO6IL, HbhIpWqQ).
Basis: Screenshots + Master-Stand lt. `handoff.md` (Phase E, D133–D155). Alle Punkte betreffen Dateien, die im
GitHub-Import aktuell fehlen (`runner.js`, `runner_core.js`, `Api_runner.gs`, `api_core.js`, `Api_jobs.gs`,
`jobs_core.js`, `client/flow.js`, `Index.html`, `build.mjs`, `package.json`) — Umsetzung daher im lokalen
Hauptprojekt; dieses Dokument ist der Workorder dafuer.

Priorisierung: P8/Schlaf und P1/P2 sind Trainings-Alltagsblocker (A), P3/P5 kleine Runner-/Inbox-UI-Arbeiten (B),
P4/P6/P7 Proposal-/Review-UX (C). Alle Punkte sind unabhaengig voneinander in separaten Streams umsetzbar;
Decision-IDs: naechste freie D-ID per `grep` in `decided_rules.md` reservieren (Vorschlag D156+, je Stream eine).

---

## A1 (Punkt 8): Schlafdauer beim Session-Start vorbelegen

**Beobachtung:** Beim Start des Trainings ist die Schlafdauer trotz vorherigem Sync nicht vorbelegt.
**Root-Cause-Verdacht:** Der Bootstrap liefert den letzten Readiness-Status (`Api.gs:346-368`: `readinessState`
mit `sleep` aus der neuesten nicht superseded Readiness-Zeile des Tages). Zwei moegliche Luecken:
1. Der Screen-Sync (Health/Apple-Watch-Import) schreibt eine **neue** Readiness-Zeile fuer heute, der Runner-Cache
   (`api_bootstrap`, 6 h TTL, `Api.gs:30-47`) dient aber noch die alte Payload ohne `sleep` aus — kein
   `dataVersion`-Bump nach dem Sync (`D150`: nur Admin-Menu bumped manuell).
2. Der Runner-Prefill zieht `readinessState` nur beim *Wiedereinstieg* (aktive Session), nicht beim frischen Start,
   obwohl heute bereits eine Readiness-Zeile existiert (z. B. aus dem Vortages-Abend-Sync).

**Umsetzung:**
- `runner_core.js` / `runner.js` (Start-Gate `setPlanInput`/`canStart`): Prefill `ui.sleepMin` (bzw. das
  Readiness-Eingabefeld) aus `boot.readinessState.sleep`, wenn `readinessState.sessionId` leer ist — Tag gleich,
  noch keine Session gestartet, aber Readiness vorhanden.
- Sync-Pfad (`Api_health.gs` / Readiness-Upsert): nach erfolgreichem Readiness-Write `Api_bumpDataVersion_()`
  aufrufen (gleiches Muster wie D150-Admin), damit der 6-h-Bootstrap-Cache die Schlafstunde sofort liefert.
- Guard gegen Server-UTC- vs. Handy-Tag (`today_guard_test.js`): nur vorbelegen, wenn `Rules.isoDateCell` der
  Readiness-Zeile dem lokalen Sessionstag entspricht.

**Tests:** Runner-Test: Boot mit `readinessState.sleep = 7.2`, keine aktive Session → Eingabefeld vorbelegt;
Boot ohne Readiness → Feld leer; Readiness von gestern → nicht vorbelegt. Adapter-Test: Readiness-Write bumped
`dataVersion`.
**Nutzer-Check:** Live: Sync, App-Neustart, Start-Screen zeigt Schlafstunde vorbelegt.

---

## A2 (Punkt 1): Back-off-Vorschlag auch ab Satz 2 (Gewicht zu hoch)

**Beobachtung:** Ist das Gewicht beim 2. Satz zu hoch (Ziel-Wiederholungen klar verfehlt), wird nur beim 1. Satz
eine Reduktion vorgeschlagen (Screenshot yhduW8B5: Top-Set 67,5 kg × 4 statt 6+, Back-off-Vorschlag kam nur
nach Satz 1).
**Root-Cause-Verdacht:** `nextLoad`/`topSetBackoff` (`rules/nextLoad.js`, `rules/topSetBackoff.js`) wird nur fuer
den Prefill des **naechsten Satzes desselben Slots** herangezogen; ein mid-set Korrekturvorschlag existiert nur im
`loadCheck` (`rules/loadCheck.js`, E-6) fuer den ersten Satz bzw. nur als Hinweis, nicht als Reduktions-Prefill
fuer Satz 2+. Evtl. bricht die Logik ab, weil nach Satz 1 ein Back-off-Slot generiert wurde und der Vorschlag nur
auf Top-Slots wirkt.

**Umsetzung:**
- `loadCheck`-Runner-Wiring (E-6 Runner-Hint): Reduktionsvorschlag (Ziellast = letzte Last × Abweichungs-Faktor
  bzw. `backoff.pct.deviation`) nicht nur bei Satz 1, sondern bei **jedem** Satz des Slots, wenn das Kriterium
  (Ziel-Wdh verfehlt + RIR 0) greift; Vorschlag = anpassbarer Prefill, kein Auto-Write.
- Param `loadcheck.max_changes` beachten: pro Satz max. 1 Aenderung vorschlagen, Vorschlagshistorie im
  Session-State halten, damit nicht bei jedem Satz erneut gedraengt wird.
- Uebergang Top-Set → Back-off: Auch fuer Back-off-Slots gilt die Pruefung (Screenshot: Back-off 57,5 × 6 statt
  8-10 waere Reduktionskandidat).

**Tests:** Verlaengert den E-6-Test: Satz 1 erfuellt (kein Vorschlag), Satz 2 unter Ziel-Wdh/RIR 0 → Vorschlag
mit konkreter reduzierter Last als Prefill; Top- **und** Back-off-Formen (Known Pitfall D110/D111:
"Progression still blockiert" — jede Plan-Form bis zum Prefill testen).
**Nutzer-Check:** Gym-Session mit absichtlich zu hohem 2. Satz.

---

## A3 (Punkt 2): Supersatz — Anleitung & Historie fuer die 2. Uebung

**Beobachtung:** Beim Supersatz (Screenshot n4JNRm9j: A1 Kurzhantel-Seitheben + A2 Cable Chest Flies) werden
Anleitung (Cue/interne Notiz) und Historie (letzte Sätze) nur fuers A1-Teil angezeigt.
**Root-Cause-Verdacht:** Runner rendert Anleitung/Historie nur fuer den **aktiven** Slot; im Supersatz-Round-Modus
(A1/A2 zusammen in einer Runde, Eingabefelder fuers beide da — Screenshot 6FVsO6IL) holt `runner_core.js`
`history`/`cue` nur einmal pro Gruppe statt pro Uebung.

**Umsetzung:**
- `runner_core.js`: pro Supersatz-Runde **pro Teil** (A1, A2) `exerciseHistory(exerciseId)` und Cue/Notiz aus dem
  Boot ziehen; `runner.js` rendert je Teil einen eigenen Abschnitt (Ziel, zuletzt, interne Notiz, Historie-Zeile
  "zuletzt: …") — gleiche Struktur wie beim Einzel-Slot.
- Cue-Anzeige pro Teil war bereits als offenes Review-Item notiert ("superset cue per part",
  `WORKSTREAMS.md` Stream runner-acd) — hiermit abarbeiten.
- Anzeige-Reihenfolge: Teil A1 zuerst, A2 direkt darunter, ohne dass der aktive Eingabefokus springt.

**Tests:** Runner-Render-Test: Boot mit Supersatz-Gruppe (2 Uebungen mit eigener Historie + Cue) → beide
Historien und Cues im DOM (`assertRendered`), keine leeren Abschnitte.
**Nutzer-Check:** Live-Supersatz: beide Anleitungen sichtbar.

---

## B1 (Punkt 3): Supersatz — 2. Uebung nachtraeglich hinzufuegen

**Beobachtung:** Laeuft eine Uebung solo, kann die zweite Supersatz-Uebung nicht hinzugefuegt werden ("Satz +"
existiert nur als "Satz + A1", Screenshot n4JNRm9j).
**Umsetzung:**
- `runner_core.js` + `runner.js`: Aktion "Uebung zum Supersatz hinzufuegen" (z. B. Button im Uebungs-Header):
  Oeffnet den Uebungs-Picker (`client/picker.js`, gleiche Quelle wie Formulare/Planner — nur Katalog-Uebungen
  mit Superset-Tauglichkeit), danach Session-Op `makeSuperset` (existiert bereits: Client-Runner-Test 1181
  "combination accept applies locally via the runner session ops (makeSuperset)") mit beiden Exercise-IDs.
- Nur erlaubt, solange die Ziel-Uebung noch keine eigenen Saetze in dieser Session hat oder beide Teile
  geleerte/uebersprungene Slots haben; sonst Inline-Hinweis, kein `alert` (Pitfall: `no-alert`).
- Persistenz: Supersatz-Gruppierung als Session-Op (bestehender `makeSuperset`-Ops-Typ) via `api_batchWrite`,
  nicht nur lokal — sonst nach App-Kill weg (Pitfall: Zustand persistieren).

**Tests:** Runner-Test: Solo-Uebung + Picker-Auswahl → `makeSuperset`-Op enqueued, beide Teile in einer Runde;
Ablehnung, wenn der 2. Teil bereits Saetze hat.
**Nutzer-Check:** Live: Solo-Runde, 2. Uebung hinzufuegen, App-Neustart, Gruppierung bleibt.

---

## B2 (Punkt 5): Plan bestätigen koennen, wenn kein Vorschlag

**Beobachtung:** Tagesplan "ohne Einwand" (Screenshot HbhIpWqQ: "Tagesplan … Pruefung: ohne Einwand") kann nur
verworfen, nicht bestaetigt werden.
**Umsetzung:**
- Client-Inbox/Plan-Detail (`screens.js`/`flow.js`): Bei einem `daily_plan`-Proposal mit `validation.passed`
  und ohne Warnungen gibt es **zwei** Primär-Aktionen: "Uebernehmen" (→ `api_decideProposal(opId, proposalId,
  accept=true, baseRev)`, danach Session/Runner-Prefill) und "Verwerfen" (accept=false). Heute fehlt der
  Accept-Pfad, wenn kein Alias-/Review-Anhaengsel existiert.
- Proposal-Status danach `accepted`; das Proposal bleibt als Tagesplan-Quelle erhalten (Runner laedt den Plan
  aus der akzeptierten Proposal, nicht nur aus dem Sheet-Umriss).
- `HANDLUNGSBEDARF: Nichts zu tun` (Screenshot) ist irrefuehrend → Textersatz: "Plan ist ok — uebernehmen oder
  verwerfen".

**Tests:** Screens-/Flow-Test: daily_plan-Proposal ohne Warnungen zeigt beide Buttons; Accept ruft
`api_decideProposal` mit `accept=true` und schliesst die Inbox-Ansicht.
**Nutzer-Check:** Live-Annahme eines Einwand-freien Plans.

---

## C1 (Punkt 4): Vorschlag erklaeren & per Prompt annehmen/anpassen

**Beobachtung:** Vor dem Annehmen muss verstaendlich sein, **was** der Vorschlag enthaelt, und er soll per
Eingabe (Prompt) angepasst werden koennen.

**Umsetzung (2 Teile):**
1. **Vorschlags-Detail statt Ja/Nein:** Inbox-Karte oeffnet ein Proposal-Detail (Payload + `Summary_DE` +
   Differenz zum Ist-Zustand: geaenderte Uebungen, Saetze, Lasten, Begruendung aus `Validation_Json` bzw.
   `Llm_Usage`). Erst danach "Uebernehmen / Verwerfen".
2. **Prompt-basierte Anpassung (NL-Route):** Freitextfeld "Vorschlag anpassen …" im Detail nutzt die bestehende
   E-2.2-NL-Route (`nl_core.js`, AG-05/AG-11-Pipeline): Der Prompt + der aktuelle Proposal-Payload gehen als
   Kontext an einen Anpassungs-Agenten (neuer Task `proposal_adjust`, Schema = Plan-/Payload-Schema des
   Proposal-Kind, Antwort = neuer Proposal-Entwurf mit Status `pending` + `sourceProposal`-Referenz), danach
   dieselbe `validatePlan`/`plan_review`-Chain wie beim `daily_plan` (agents_core.js). Ergebnis wieder als
   Proposal mit Detail-Ansicht; alte Proposal wird `superseded`, nie still ueberschrieben (D134: Findings sind
   Proposals, nichts ohne Nutzer-Tap).
   - Kostengruende: `sync:false`, bestehendes Model-Routing; Budget wie `plan_review` (`maxTotalMs: 120000`).
   - Prompt-Injection-Guard: Nutzer-Freitext nur als Datenfeld ins Prompt, nie als System-Rolle (`llm_core.js`
     Nachrichten-Trennung beachten).

**Tests:** nl_core-Test: Prompt "reduziere Satz 3 auf 2 Saetze" + Proposal-Payload → neuer Proposal-Entwurf mit
geaendertem Payload, Quelle referenziert; Schema-Fail → Repair-Loop wie AG-02 (max. 2), dann Flag.
**Nutzer-Check:** Live: Vorschlag oeffnen, per Prompt anpassen, Ergebnis uebernehmen.

---

## C2 (Punkt 6): Fehlende / inkorrekte Uebungen zuordnen

**Beobachtung:** "Zuordnung: Uebung EX_kurzhantel_seitheben_hinter_dem_koerper existiert nicht im Katalog (128
geladen)" (Screenshot HbhIpWqQ) — aber keine Zuweisung moeglich.
**Bestandsaufnahme:** D151 erzeugt je `unmapped_exercise`-Warnung bereits ein actionable `exercise_alias`-Proposal
(`agents_core.js:437`, Summary "… -> Kandidat uebernehmen?"). Der Nutzer sieht die Karte, kann sie aber nicht
annehmen → der **Anwendungspfad fehlt im Client bzw. `api_decideProposal` unterstuetzt Kind `exercise_alias`
nicht/vollstaendig** (Alias-Tab-Write `ExerciseAlias`, danach Re-Validate des Quell-Plans, damit
`unmapped_exercise` verschwindet).

**Umsetzung:**
- `api_core.js` (`api_decideProposal`): Kind `exercise_alias` bei `accept=true`: Zeile in Tab `ExerciseAlias`
  (Alias → Katalog-Exercise_ID) schreiben + ChangeLog; danach den Quell-Plan (`sourceProposal`) neu validieren
  bzw. `plan_review` re-enqueue, damit die Warnung auslaeuft. Bei `accept=false`: Proposal `rejected`, Warnung
  bleibt sichtbar.
- Client: Alias-Proposal-Karte wird zur Auswahlliste (Katalog-Uebung per Picker aendern, Payload
  `candidateId` vor Accept ueberschreibbar) — deckt "inkorrekte Zuordnung": nicht nur Kandidat uebernehmen,
  sondern jede Katalog-Uebung waehlbar.
- ID-Guard bleibt: Proposal_ID ASCII-whitelist (`agents_core.js:455-456`), Alias-Text via `safeText` in den
  Sheet-Write (Pitfall Schreibpfad-Guard `write_paths_test.js`: neue schreibende Stelle registrieren).
- Live-Sheet: Tab `ExerciseAlias` existiert im Schema-Kit? Pruefen + ggf. `tabs.json`/Kit/Importer ergaenzen
  (Pitfall "Neue Sheet-Spalten erreichen das Live-Sheet nicht" → Nutzer-Check mit Spaltenbuchstaben).

**Tests:** api_core-Test: Accept `exercise_alias` schreibt Alias-Zeile, Quell-Proposal wird re-validiert (Warnung
weg); Reject laesst Warnung; Umlaut-ID-Slug-Case. Write-path-Test registriert den neuen Write.
**Nutzer-Check:** Live: Alias-Karte fuer EX_kurzhantel_seitheben_hinter_dem_koerper annehmen (oder Kandidat per
Picker aendern), danach Tagesplan ohne Warnung.

---

## C3 (Punkt 7): Trigger fuers KI-Review des Trainingsplans

**Beobachtung:** KI-Review laeuft bisher nur geplant/verkettet (plan_review nach daily_plan, `agents_core.js:626`,
`plan_review` nach jedem Planner-Job); ein manueller "Review jetzt" fehlt, Ergebnis nicht sichtbar/auswaehlbar.
**Umsetzung:**
- **Trigger:** Settings/Outlook-Screen (`screens.js`): Button "Plan per KI pruefen" je Tagesplan, analog D155
  (manueller `research_run`-Trigger ist Praezedenzfall, `review_core.js:21` CLIENT_JOB_TYPES erweitern um
  `plan_review`) → `api_enqueueJob('plan_review', { proposalId })` bzw. fuer den **gesamten Trainingsplan**
  (Horizont/Woche) neuer Kontext-Input statt nur Tages-Proposal.
- **Ergebnis sichtbar:** Das `plan_review` schreibt sein Ergebnis bereits in `Validation_Json` des Proposals
  (`review_core.js:148`, "writes the review INTO its Validation_Json") → Inbox-Karte zeigt die Review-Findings
  als Liste; je Finding eine Aktion: "so uebernehmen" (Accept Proposal), "per Prompt anpassen" (siehe C1),
  "verwerfen".
- Findings mit `severity:'blocker'` (siehe agents_core.js Kopfkommentar) werden rot markiert und blockieren
  Accept, bis bestaetigt.
- Kostentransparenz: `Llm_Usage` (Model, EUR) im Detail anzeigen (bestehende usage-Daten, `api_llm_why_test.js`).

**Tests:** review_core-Test: manueller Trigger enqueued `plan_review` fuer beliebige Proposal-ID (idempotent per
Op-ID `rev-<id>`), Findings landen im Validation_Json; CLIENT_JOB_TYPES-Guard-Test erweitern.
**Nutzer-Check:** Live: Review-Button, Ergebnis in der Inbox, Finding-Aktion auswaehlen.

---

## Reihenfolge & Verifikation

1. A1 (Schlaf-Prefill) + A3 (Supersatz-Anzeige) — kleine, dedizierte Runner-Aenderungen.
2. A2 (loadCheck Satz 2+) — nutzt E-6-Infrastruktur.
3. B2 (Plan bestaetigen) + B1 (Supersatz-2.-Uebung) — Inbox-/Runner-UI.
4. C2 (Alias-Accept) — schliesst den D151-Kreis, High-Value.
5. C1 (Prompt-Anpassung) + C3 (Review-Trigger) — NL-/Job-Infrastruktur, groesster Aufwand.

Vor jedem "fertig": `npm run check` (inkl. `check:py`); Bundle neu bauen und **alle** `dist/*.gs` zusammen
hochladen (Pitfall Bundle-Stale); Live-Sheet-Schritte (neue Tabs/Spalten: ExerciseAlias) als Nutzer-Check in
`docs/webapp/handoff/` dokumentieren. Nicht als verifiziert melden, was nur im Harness lief.
