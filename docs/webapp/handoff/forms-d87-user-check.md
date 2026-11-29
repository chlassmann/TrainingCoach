# D87 Dropdowns und Reihenfolge – Live-Check (Nutzer)

Vorher: nur Client-Dateien neu hochladen (Server unverändert): `Index.html` + `js/picker.html`, `js/runner.html`, `js/screens.html`, `js/flow.html` aus `webapp/dist` (`npm run build` in `webapp/`).

1. Schritt 1 „Vor dem Training": Gym ist ein Dropdown, „Anderes Gym" öffnet das ID-Feld, Auswahl bleibt nach Zeit-Tipp stehen.
2. Runner-Start, „Andere Einheit": Einheit als Dropdown, „Rotation" = Standard.
3. Laufender Satz: RIR als Dropdown unter Wdh., „OK" bleibt grau bis ein RIR gewählt ist; Zielbereich ist mit „(Ziel)" markiert.
4. Runner (Reihenfolge): Übung 3 zuerst über den Tab loggen, dann Übung 1 – im Sheet (`Sets.Exercise_Order`) steht 1 für die zuerst geloggte Übung (tatsächliche Reihenfolge, 1-basiert; der Nachtrag schreibt 0-basiert). Außerdem: bei einer noch nicht begonnenen Übung erscheinen „↑ früher / ↓ später"; nach dem ersten geloggten Satz einer Übung lässt sie sich nicht mehr verschieben, der offene Tab bleibt der verschobene.
5. „+ Übung" (Runner): Dropdown zeigt nur Übungen des Typs und Gyms; „alle Übungen" erweitert; „Andere …" nimmt Freitext.
6. Nachtrag auf einen Di/Do: Typ-Dropdown zeigt „wählen …“ (kein Vorgabewert), Speichern ohne Wahl meldet „Bitte den Einheitstyp wählen“. Dann: Datum wählen → Typ-Dropdown springt auf den Wochentag, Übungen aus dem Plan sind vorbefüllt.
7. Nachtrag: Gewicht, Wdh., RIR stehen in einer Zeile; „andere …" im RIR-Dropdown zeigt ein Feld für 0,5.
8. Nachtrag: ↑/↓ ändert die Reihenfolge; nach dem Speichern steht sie so im Sheet (`Sets.Exercise_Order`).
9. Nachtrag: Gym-Dropdown „Anderes Gym" → ID-Feld; Speichern geht durch.
10. Während ein Dropdown offen ist, springt die Ansicht nicht (Satz OK tippen, sofort RIR-Picker öffnen).
11. Handy: Dropdowns lassen sich mit einer Hand bedienen (iOS/Android-Picker öffnet).
