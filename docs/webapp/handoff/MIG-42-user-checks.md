# MIG-42 user checks (Handy-Layout, Plan-Fehler)

1. Web-App neu deployen (`npm run build` in `webapp/`, dist nach Apps Script kopieren, neue Version bereitstellen). Neu: `doGet` setzt das Viewport-Meta serverseitig (`addMetaTag`); Apps Script ignoriert das Tag im Template, daher war das Layout auf dem iPhone zu klein und auf dem Pixel zu breit.
2. iPhone und Pixel: Seite laden, kein horizontales Scrollen, Tab-Leiste und "Training starten" voll sichtbar.
3. Fehler `exercise not in catalogue: EX_sissy_squat, EX_glute_bridge_einbeinig_fu_erh_ht_kh, EX_hamstring_slider_handtuch`: Diese drei Zeilen stehen im Seed (`migration/out/Exercises.csv`), fehlen aber im Live-Sheet `Exercises`. Aus `migration/out/Exercises.csv` (+ `ExerciseMuscle.csv`, `ExerciseAlias.csv` fuer dieselben IDs) die fehlenden Zeilen im Sheet ergaenzen oder `importCsvApply` erneut laufen lassen (ueberspringt vorhandene Keys, ergaenzt neue). Danach "Plan neu laden" auf dem Handy.
