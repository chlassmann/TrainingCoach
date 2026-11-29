# Muskelgruppen & Satzzählung (Single Source of Truth für Volumenzählung)

Wird von `daily-plan`, `weekly-review`, `volume-auditor` und `docs/gym-floor-chat-addendum.md`
genutzt. Gezählt wird deterministisch mit `python -I tools/training_tools.py volume [TT.MM.JJJJ]`
(Mapping: `data/exercise_map.csv`).

## Zählregel (fraktionale Sätze)
- Harter Satz = Arbeitssatz mit ≤ 4 RIR. Aufwärmsätze zählen nicht.
  Umsetzung `hard_sets()` in `tools/training_tools.py` (Spalte `Intensity`, je Satz ein RIR-Wert, `;`-getrennt):
  RIR-Bereich (`RIR 1-2`) → Untergrenze; weniger RIR-Werte als Sätze → übrige Sätze hart; überzählige Werte
  werden auf `Sets` gekürzt; `Intensity` ohne Präfix `RIR` (leer, `-`, Zahl, Freitext) → alle Sätze hart.
- **Direkt = 1,0**: Muskel ist der primäre Zielmuskel der Übung.
- **Indirekt = 0,5**: Muskel arbeitet als relevanter Synergist mit (z. B. Trizeps beim Bankdrücken).
- Nicht gelistete Muskeln = 0.
- Quelle: Pelland et al. (2026, Meta-Regression, 67 Studien): die "fraktionale" Zählung
  (indirekt = 0,5) erklärt Hypertrophie- und Kraftzuwächse besser als "nur direkt" oder
  "alles = 1". Die 0,5 ist ein Populations-Mittelwert, keine exakte Konstante — die Zahlen
  hier sind ein Arbeitsmodell, kein Messwert.

## Muskelgruppen — Definition und Evidenzbasis
Gruppen sind so geschnitten, dass (a) es eine eigenständige Hauptfunktion gibt und (b) es
Belege gibt, dass sie über *andere* Übungen wachsen als die Nachbargruppe. Wo diese Belege
fehlen, ist die Gruppe bewusst zusammengefasst.

| Gruppe | Wochenziel | Begründung der Abgrenzung |
|---|---|---|
| Chest | Kern | Horizontales Drücken + Flys. Flach + schräg mischen (regionale Unterschiede plausibel, Evidenz begrenzt). |
| Back (Lats + oberer Rücken) | Kern | Zusammengefasst: getrenntes Wachstum Lat vs. oberer Rücken nach Zugrichtung ist kaum direkt belegt. Regel: pro Woche ≥ 1 vertikaler und ≥ 1 horizontaler Zug. |
| Side Delts | Kern | Durch Drückübungen nur schwach belastet → braucht direkte Seitheben-Arbeit (funktionelle Anatomie/EMG; direkte Hypertrophie-Daten begrenzt). |
| Rear Delts | Kern | Horizontale Abduktion; Rows liefern indirekt 0,5. |
| Front Delts | **kein eigenes Ziel** | Wird über Bank/Schrägbank/OHP ausreichend mitbelastet. Nur beobachten, nicht direkt aufstocken. |
| Biceps (inkl. Brachialis/Brachioradialis) | Kern | Hammer-/Reverse-Curls zählen hier mit (pragmatisch). |
| Triceps | Kern | Überkopf-Varianten wachsen am langen Kopf deutlich stärker als neutrale Pushdowns (Maeo et al. 2023: +28,5 % vs. +19,6 % Volumen langer Kopf) → mind. 1 Überkopf-Übung/Woche. |
| Quads | Kern | Kniebeuge/Beinpresse wachsen den Rectus femoris kaum (Kubo et al. 2019) → zusätzlich Leg Extension (Rectus femoris). |
| Hamstrings | Kern | Kniebeugen wachsen Hamstrings praktisch nicht (Kubo 2019) → eigene Knieflexion + Hüftstreckung nötig. Sitzender > liegender Leg Curl (Maeo et al. 2021, längere Muskellänge). |
| Glutes | Kern | Tiefe Kniebeuge wächst Glutes ähnlich wie Hip Thrust (Kubo 2019; Plotkin et al. 2023) → tiefe Kniebeuge/Split Squat zählen hier ausnahmsweise **direkt 1,0**. |
| Calves | Kern, **Cap 8 direkte Sätze/Woche** | Isoliert, keine nennenswerte Mitbelastung durch andere Übungen. Nutzerentscheidung 05.11.2026: Ausnahme vom Korridor, 8/Woche sind das Maximum (kein Auffüllen auf 10). |
| Adductors | **kein eigenes Ziel** | Wachsen über tiefe Kniebeugen/Beinpresse mit (Kubo 2019; Beinpresse → Adduktor magnus ca. +6 %); nur indirekt zählen. |
| Abductors (Gluteus medius/minimus) | **kein eigenes Ziel** | Squat und Hip Thrust wachsen sie kaum; direkte Hypertrophie-Evidenz für Abduktoren-Maschinen fehlt. Nur Info-Zählung (nicht in Glutes). |

Alle Kern-Gruppen sind gleich priorisiert (Nutzerentscheidung 09.10.2026).

## Wochenkorridor und Session-Grenzen
- **Woche (Kern-Gruppen): Ziel 12–16 fraktionale Sätze, akzeptabel 10–20.**
  Begründung: Schoenfeld et al. 2017 (≥ 10 Sätze/Woche > weniger); Aube et al. 2022
  (Trainierte: 18 > 12 und 24 Sätze/Woche); Pelland et al. 2026 (Zuwachs steigt mit
  abnehmendem Grenznutzen, keine messbare Überlegenheit mehr ab ~31 fraktionalen
  Sätzen/Woche). Die praktische Obergrenze setzt hier das Zeitbudget (Mo–Fr 60, Sa/So 75 Min), nicht
  die Biologie.
- **Session: max. ~11 fraktionale Sätze pro Muskelgruppe** (Coach-Heuristik; gestützt nur durch
  einen Preprint der Pelland-Gruppe zur Satzzahl pro Einheit, nicht peer-reviewed, Zahl nicht
  verifiziert — im nächsten Evidenz-Review prüfen). Folge: liegt das Wochenziel über ~11, ist ≥ 2×/Woche nötig.
  Frequenz an sich hat laut Pelland 2026 keinen konsistenten Hypertrophie-Effekt.

## Übungs-Mapping
Maschinenlesbar in **`data/exercise_map.csv`** (Spalten keyword, direct, indirect, note;
mehrere Gruppen mit `;`). Zuordnung: Teilstring des Übungsnamens, case-insensitive, **erster
Treffer gewinnt** — spezifische Keywords stehen deshalb vor generischen ("leg curl" vor "curl",
"reverse fly" vor "fly", "calf" vor "leg press"). Deutsche und alte Log-Namen sind als eigene
Keywords enthalten. Neue Übung → Keyword an passender Stelle ergänzen und
`python -I tools/training_tools.py unmapped` laufen lassen (muss "alle Übungen gemappt" melden).
Kurzfassung der Logik: Drücken → Chest 1 / Triceps + Front Delts 0,5; OHP → Front Delts 1 /
Side Delts + Triceps 0,5; vertikaler Zug → Back 1 / Biceps 0,5; Rows → Back 1 / Rear Delts +
Biceps 0,5; Kniebeuge/Split Squat → Quads + Glutes 1 / Adductors 0,5; Beinpresse → Quads 1 /
Glutes + Adductors 0,5; RDL → Hamstrings 1 / Glutes 0,5; Isolation → nur Zielmuskel 1.

## Ankerübungen
- **Top-Set-Übungen** (1 Top-Set 4–6 + 2 Back-off 8–10): Bench Press, Overhead Press (LH),
  Barbell Row, Lat Pulldown oder Weighted Pull-up, Romanian Deadlift (LH), Back Squat.
- **e1RM-Tracking (gym-unabhängig)**: dieselben, aber **ohne Lat Pulldown** (Maschine).
  Maschinen/Kabelzüge sind zwischen Gyms nicht vergleichbar und gehen nicht ins e1RM.
e1RM = Gewicht × (1 + (Wdh. + RIR) / 30) (Epley mit RIR-Korrektur), nur für Sätze mit
Wdh. + RIR ≤ 10 — darüber wird die Schätzung unzuverlässig.
