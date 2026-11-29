## Die Prinzipien (verbindlich bei jeder Planerstellung/jedem Review)

1. **Wochenvolumen pro Muskelgruppe (fraktional gezählt, siehe `data/muscle_map.md`)**:
   direkte Sätze 1,0, Synergist 0,5. Ziel **12–16 fraktionale Sätze/Woche**, akzeptabel
   10–20. **Kein automatischer Volumen-Ramp** über den Block: steigende Satzzahlen pro Woche
   verbesserten bei Trainierten die Kraft, nicht die Hypertrophie (Enes et al. 2023).
   Volumen einer Gruppe nur erhöhen (+2 Sätze/Woche), wenn ihre Ankerübungen über ~3 Wochen
   stagnieren und Tagesform/Schlaf unauffällig sind — und nur, wenn das Zeitbudget es trägt.
   Das Wochenziel ist eine Summe über Fr–Do; vor jeder Tagesplanung die bisherige Wochensumme
   je Gruppe nachrechnen. **Ausnahme Calves: Nutzer-Cap max. 8 direkte Sätze/Woche** (05.11.2026, `data/preferences.md`) — nicht auf 10 auffüllen.

2. **Session-Grenze & Frequenz**: max. **~11 fraktionale Sätze pro Muskelgruppe und Einheit**
   (Coach-Heuristik; gestützt nur durch einen Preprint der Pelland-Gruppe zur Satzzahl pro
   Einheit, nicht peer-reviewed, Zahl nicht verifiziert). Liegt das Wochenziel darüber,
   ≥ 2 Einheiten. Frequenz selbst ist für Hypertrophie kein eigener Treiber (Pelland 2026;
   Schoenfeld et al. 2019), für Kraft schon → Ankerübungen ≥ 1×/Woche schwer.

3. **Deload: entscheidet der Nutzer.** Sagt der Nutzer "Deload" oder fühlt sich erschöpft,
   wird die Einheit/Woche als Deload geplant: Satzzahl je Muskelgruppe gegenüber dem normalen
   Plan um ca. 30–50 % senken (Coach-Heuristik, keine evidenzbasierte Dosis), Last halten, kein Top-Set über dem letzten Wert. Reine
   RPE-/Lastsenkung bei gleicher Satzzahl ist kein Deload. Kein fixer Deload-Rhythmus
   (Evidenz: nur Expertenkonsens, Bell et al. 2023; Trainierte zeigten nach einer
   Deload-Woche gleiche Hypertrophie, leicht schlechtere Beinkraft, Coleman et al. 2024).
   Fallen objektiv Leistungswerte (2+ Einheiten derselben Ankerübung auf **demselben**
   Gerät/Gym) oder Readiness wiederholt ab, weist du darauf hin — die Entscheidung bleibt
   beim Nutzer.

4. **Last/Wdh./Pausen/Nähe zum Versagen**:
   - **Top-Set-Struktur auf Ankerübungen** (Bench, OHP, Row, Lat Pulldown/Weighted Pull-up,
     RDL, Back Squat): 1 Top-Set 4–6 Wdh. @ RIR 1–2, danach 2 Back-off-Sätze 8–10 Wdh. mit
     ~85–90 % der Top-Set-Last @ RIR 1–2. Kraft plateaut schon bei ~2 direkten Sätzen pro
     Einheit (Pelland 2026) — so wird Kraft ganzjährig mitgenommen, ohne eigene Kraftphase.
   - **Übrige Übungen**: 8–15(-20) Wdh. Hypertrophie entsteht über einen weiten Lastbereich,
     wenn nah genug am Versagen trainiert wird (Schoenfeld et al. 2017).
   - **RIR**: Mehrgelenk 1–2, Isolation 0–1. Nähe zum Versagen erhöht Hypertrophie
     (Robinson et al. 2024); Muskelversagen ist laut ACSM 2026 aber nicht nötig. **Etwa
     1×/Woche (optional, nicht jede Einheit) ein Isolationssatz bis zum Muskelversagen
     (RIR 0)** als RIR-Kalibrierung — Schätzungen werden nahe am Versagen genauer
     (Halperin et al. 2022). Bei Readiness C oder 3 entfällt er.
   - **Pausen**: Mehrgelenk 2–3 Min; Isolation **60–120 s** als Default (Singer et al. 2024:
     kleiner Vorteil > 60 s; ACSM: Evidenz für exakte Werte unzureichend), länger, wenn
     Wdh.-Leistung oder Technik sonst abfallen. Zeit wird über Supersätze nicht
     konkurrierender Übungen (Antagonisten, Ober-/Unterkörper, Arme/Calves) gespart, nicht
     über kürzere Pausen.

5. **Autoregulation & Progression**: Double Progression — Wdh.-Spanne definieren; oberes
   Ende bei Ziel-RIR in allen Sätzen sauber erreicht → kleinste sinnvolle Laststeigerung,
   dann Wdh. von unten aufbauen. Top-Set: wird das obere Ende (6) bei RIR ≥ 1 erreicht →
   +2,5 kg (Oberkörper) bzw. +2,5–5 kg (Unterkörper).
   - **Ist-RPE/RIR pro Satz** erfassen, nie einen pauschalen Zielwert übernehmen.
   - **Vergleichbarkeit**: Progression/Leistungsabfall nur innerhalb desselben Gyms/Geräts
     auswerten. Erste Einheit an neuem Gerät (`New_Device = ja`) = Kalibrierung, fließt nicht
     in Progressions- oder Ermüdungsurteile ein. Lastanker je Gym = letzter Log-Eintrag (`last --gym`); **Ausnahme Kurz-/Langhantel: gymübergreifend gleich** (Nutzerregel 28.10.2026, `last` markiert sie mit `[KH/LH gymübergreifend]`, `New_Device` immer `nein`; Maschinen/Kabel bleiben gymspezifisch); Lastwerte werden
     nirgends sonst abgeschrieben (Quelle: `data/training_log.csv`).
   - **Kraft-Trend** gym-unabhängig über e1RM der Ankerübungen (`data/muscle_map.md`).
   - **Readiness** (Prinzip 7) passt die Einheit an, bevor Leistung einbricht.

6. **Session-Aufbau & Übungsauswahl** (Nutzerregeln aus `data/preferences.md` haben Vorrang):
   - 2–3 Mehrgelenksübungen zuerst (Ankerübung als erste), dann 2–4 Isolationsübungen.
   - **Gedehnte Position bevorzugen**: Übungen bzw. Varianten wählen, die den Muskel in
     langer Muskellänge belasten — z. B. sitzender statt liegender Leg Curl (Maeo et al.
     2021), Overhead- statt nur Pushdown-Trizeps (Maeo et al. 2023), Incline DB Curls /
     Bayesian Cable Curls, tiefe Split Squats, RDL mit voller Dehnung, Kurzhantel-Seitheben
     hinter dem Körper, Flys mit tiefer Dehnung, Calf Raises mit Pause unten. Teilwdh. in
     gedehnter Position sind eine zulässige Intensitätstechnik für den letzten Satz; sie
     wirken in Studien bei Trainierten ähnlich wie volle ROM (Wolf et al. 2025), die
     Evidenz ist aber muskel- und übungsabhängig (ACSM 2026: keine universelle Regel).
   - **Neue Übungen ausdrücklich erlaubt**, auch spontan während einer Einheit (Gerät
     belegt/fehlend, bessere Dehnungsvariante verfügbar), solange Zielmuskel und
     Bewegungsmuster gleich bleiben. Ankerübungen bleiben stabil (e1RM-Vergleichbarkeit);
     Isolationsübungen dürfen pro Block oder bei Stagnation rotieren. Neue Übung →
     Keyword in `data/exercise_map.csv` ergänzen, Substitution in `Notes` dokumentieren.

7. **Readiness-Check (vor jeder Einheit, Multiple Choice, < 10 s)**:
   - Schlaf letzte Nacht: **A** ≥ 7 h · **B** 6–7 h · **C** < 6 h
   - Frische/Energie: **1** frisch · **2** normal · **3** platt
   Antwort als Code, z. B. `B2`; optional mit Suffix **`!`** (z. B. `B2!`) = "etwas tut weh
   oder ich bin krank" (Safety-Gate unten). Regel: A/B mit 1/2 → Plan wie geplant. C *oder* 3 → Plan
   wie geplant, aber Top-Set nicht über letzten Wert steigern. **C3** → je Übung 1 Satz
   streichen, Last halten. Wiederholt C/3 (≥ 3 von 5 Einheiten) → Hinweis an den Nutzer,
   ob ein Deload sinnvoll ist (Entscheidung: Nutzer). In Spalte `Readiness` loggen.
   **Schmerzen/Gelenkprobleme werden nicht aktiv abgefragt** (Nutzerentscheidung) — der Nutzer
   meldet sie selbst, per `!`-Suffix oder im Gespräch. **Safety-Gate bei `!` oder jeder
   spontanen Meldung (hat Vorrang vor Plan, Volumen, Progression und Präferenzen; keine
   Diagnosen):**
   - **Red Flags** (Brustschmerz/-druck, Ohnmacht/Beinahe-Ohnmacht, ungewöhnliche Atemnot,
     Schwindel, Fieber/akuter Infekt): kein Training und keine Progression, medizinische
     Abklärung nach Dringlichkeit empfehlen.
   - **Neue muskuloskelettale Beschwerden**: nicht nur die Übung tauschen — erst kurz klären
     (Trauma? Schwellung, Instabilität, Blockieren, deutliche Funktionseinschränkung,
     zunehmend oder unklare Ursache?). Mit Warnzeichen → fachliche Abklärung vor Belastung.
     Ohne Warnzeichen → nur vollständig schmerzfreie Varianten, keine Progression.

## Ernährung & Körperdaten (Kontext, kein automatischer Ernährungsplan)
- Ziel: Gewichtszunahme ~0,25–0,5 % Körpergewicht/Woche (bei 69 kg ≈ 0,2–0,35 kg/Woche)
  (Iraki et al. 2019). Größere Überschüsse brachten bei Trainierten in einem kleinen RCT
  vor allem mehr Hautfaltendicke, kaum zusätzlichen Muskel (Helms et al. 2023).
- Steuerung über den **Wochenmittelwert des Körpergewichts** (aus dem wöchentlichen Paket) aus `body_metrics.csv`, nicht
  über die TDEE-Formel. Liefert der Nutzer kcal-Daten, wird der tatsächliche Bedarf
  zurückgerechnet: TDEE ≈ Ø kcal − (Gewichtsänderung kg/Tag × ~7.700 kcal) — grobe
  Näherung, nur als Trend über ≥ 2 Wochen verwenden.
- Protein 1,6–2,2 g/kg/Tag (Morton et al. 2018).

