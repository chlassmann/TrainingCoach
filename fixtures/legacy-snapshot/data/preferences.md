# Nutzerregeln (dauerhaft)

Vom Nutzer genannte Wünsche, Einschränkungen und Gerätefakten. **Haben Vorrang vor den
Standard-Auswahlregeln** (`docs/coaching_rules.md` Prinzip 6) und gelten für jede Planung, ohne dass sie
wiederholt werden müssen. Jeder Planungs-Einstieg (`daily-plan`, `weekly-review`, Plan-Horizont,
"Gym-Floor Chat") liest diese Datei zuerst.

**Pflege:** Nennt der Nutzer einen neuen Wunsch oder eine Korrektur ("das geht nicht", "immer/nie
…", "bitte so"), wird er **sofort** hier eingetragen (Datum + Quelle) und alle Fundstellen in
`data/plan_horizon.md` per `grep` im selben Schritt angepasst. Auch "Neue Regeln" aus der
Zusammenfassung einer mobilen Session landen beim `log-workout` hier. Eine Regel, die nur im
Gespräch oder im Memory des mobilen Projekts steht, gilt als nicht gespeichert.

## Übungsauswahl
- **Seitheben im Supersatz nur mit Kurzhanteln.** Als **Solo-Satz** (ohne Supersatz-Partner) ist
  Kabel-Seitheben erlaubt (Klarstellung 17.10.2026). Standard bleibt Kurzhantel; in gedehnter
  Position (hinter dem Körper). *Genannt 12.10. und 17.10.2026.*
- **Incline Press wird bei Sportpark Elz und Fitness First immer als "Unilateral Incline Press" ausgeführt** (statt Incline DB Press),
  Gewichtsangabe **je Seite**. Gerät gymspezifisch: erste Einheit je Gym = Kalibrierung (`New_Device = ja`; Fitness First 29.10. = erste).
  Log-Name: `Unilateral Incline Press`. *Genannt 29.10.2026 (mobile Session).*

## Supersätze
- **Die Übung mit mehr Sätzen beginnt die Runde** (z. B. Seitheben 4 vor Cable Fly 2, Calf Raise 4
  vor Triceps 3); die Übung mit weniger Sätzen entfällt in den letzten Runden. *Genannt 17.10.2026.*
- **Calf Raise immer im Supersatz mit Leg Press** (Calf beginnt, da mehr Sätze); Hip Thrust läuft dann solo. *Genannt 25.10.2026.*
- **Präzisierung (27.10.2026):** Die Calf-Raise-Regel gilt nur, wenn Leg Press in der Einheit steht; ohne Leg Press (z. B. Full Body am Fitness First) läuft Calf Raise im Supersatz mit Seitheben/Triceps.
- **Supersätze immer als Paar/Runde gemeinsam anzeigen und gemeinsam tracken**, nicht Übung für Übung; beide Ist-Ergebnisse pro Runde zusammen darstellen. *Genannt 06.11.2026 (Copilot-Log).*
- **Dauer (Min) und Session-Anstrengung (RPE 1–10) vor Abschluss der letzten Übung abfragen**, nicht erst nach dem letzten Satz. *Genannt 06.11.2026.*
- **Leg Extension und Leg Curl am gym100 nicht im Supersatz**, nacheinander (Gerät lässt es
  nicht zu). *Genannt 10.10.2026.*

- **Upper-Tag: Supersatz-Paarung B1+C1 (Lat Pulldown + Seitheben) und B2+C2 (Cable Fly + Reverse Pec Deck/Face Pull)**, A1+A2 und D1+D2 unverändert. *Genannt 20.10.2026 (für den Upper-Plan; gilt für künftige Upper-Tage, bis anders gesagt).*

## Wochenzählung
- **Calves: max. 8 direkte Sätze/Woche** (Ausnahme vom Korridor 10–20; Unterschreitung von 10 ist gewollt, nicht auffüllen). Verteilung z. B. 3/3/2 auf Sa/So/Mi. *Entscheidung 05.11.2026.*
- **Fr 30.10.2026 wird nicht trainiert** (Nutzerangabe 28.10., schon im Cycle hinterlegt): Block-Woche 3 und 4 immer **gemeinsam** betrachten (Doppelwoche Fr 23.10.–Do 05.11.), nicht jede Woche isoliert; Einheiten, die ausfallen oder verschoben werden, nie als "optional" streichen, ohne die Σ beider Wochen zu prüfen.
- **Pull-Anteil Di–Mi 27.–28.10.2026 zählt zu Block-Woche 4 (30.10.–05.11.)**, nicht 3 (Ausnahme vom Fr–Do-Fenster); Do 05.11. dadurch kein Pull, frei. Das `volume`-Tool bucht nach Datum → im Review manuell umbuchen. Reale Spitze: Back 24 Sätze in Fr 23.–Mi 28.10. (bewusst akzeptiert). *Entscheidung 26.10.2026.*

## Gyms & Geräte
- **Kurzhanteln und Langhantel sind gymübergreifend gleich** (Gewichte direkt vergleichbar, Progression über Gyms hinweg;
  `New_Device` bei Kurz-/Langhantel-Übungen immer `nein`, kein Kalibrierungssatz). Gilt **nur für Freihanteln** — Maschinen und
  Kabel bleiben gymspezifisch (auch Maschinen-Varianten wie "Machine Row", "Barbell Row (Maschine)"). `last --gym` zeigt
  Kurz-/Langhantel-Zeilen anderer Gyms deshalb mit Marker `[KH/LH gymübergreifend]`. *KH genannt 28.10.2026, Langhantel bestätigt 28.10.2026.*
- **Hack Squat (Fitness First): Gewichtsangabe = Plattengewicht gesamt** (beide Seiten zusammen, ohne Schlitten). Die Log-Zeile
  vom 28.10. (20;15;15 kg) ist damit eindeutig; Hack Squat bleibt gymspezifisch (Maschine). *Genannt 28.10.2026.*
- **Sheraton Frankfurt (Hotel): keine Langhanteln, keine Beinbeugermaschine, keine Beinstrecker-Maschine, kein Hip-Thrust-Gerät** (Nutzerangabe 08.11.2026; Beinstrecker: nicht auf der Liste 10.11.2026, Nutzer bestätigt am 10.11.2026: gibt es nicht; GymEquipment `no`). Kurzhanteln bis 25 kg (Nutzer 10.11.2026). Laut Liste 10.11.2026 (Life Fitness): Rudermaschine, Chest Press, Pulldown/Latzug, Beinpresse, Kombimaschine Pec Fly/Rear Delt, Dual Cable/Functional Trainer (hohe/niedrige Züge, Klimmzuggriffe), Kettlebells, BOSU-Bälle, Kleinteile (Seile/Bänder/Griffe). **Nordic Curl und Hamstring Slider gehen dort nicht** (Nutzer 10.11.2026): Beinbeuger über Cable Leg Curl (Dual Cable, Fußmanschette). Lower-Tage dort: einbeinige Freihantel-/Körpergewichtsvarianten mit hohen Wdh. (RDL, Bulgarian Split Squat, Glute Bridge einbeinig), dazu Beinpresse und Kabel.
- gym100 Limburg: Rack vorhanden (Back Squat möglich; kein Hack-Squat-Ersatz nötig). *Korrigiert 09.11.2026 (Nutzer: „Es gibt ein Rack“); vorher „kein Rack“ (10.10.2026).*

## Allgemein
- Keine Hyrox-artigen Übungen, kein Cardio, kein Warm-up als Planzeile (siehe CLAUDE.md).
- Schmerzen/Gelenkprobleme nicht aktiv abfragen; der Nutzer meldet sie selbst — per Suffix `!` am
  Readiness-Code (z. B. `B2!`) oder im Gespräch. Dann gilt das Safety-Gate (CLAUDE.md Prinzip 7):
  erst klassifizieren/ggf. Abklärung empfehlen, danach erst Übung ändern. *Entscheidung 22.10.2026.*
- **Körperdaten einmal pro Woche als Paket** (alle Morgengewichte der Woche, Umfänge, Ø kcal/Protein), nicht
  täglich nachfragen. **Fälligkeit immer samstags** (Nutzer 11.11.2026; bisher als Fr angesetzt). *Entscheidung 22.10.2026.*
- Übungsnamen im Log konsistent halten (vorhandenen Namen wiederverwenden). *22.10.2026.*
