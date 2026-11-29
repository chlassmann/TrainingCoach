# User check: Formular-Vereinfachung (D86)

Why: new feature (D86). Only tested with Node and a fake DOM / vm, never against the real Apps Script app and Sheet.

## Deploy first
Upload ALL `webapp/dist/*.gs` together (incl. `PlanCore.gs`, `FormCore.gs`, `Api_forms.gs`, `Api_plan.gs`, `Api_jobs.gs`) plus `Index.html` and `js/picker.html` (and the other `js/*.html`), then reload the app. A partial upload gives `BUNDLE_STALE`.

## Steps
1. Run `api_formCatalog` once (Apps Script editor or the app's first load): ok:true with gyms, sessionTypes, exercises and templates; NO `BUNDLE_STALE`; browser console and network clean.
2. Woche > "Einheit nachtragen": the date picker is limited to today minus 26 weeks through today.
3. Picking a Fr/Sa/So/Mo/Mi date preselects Pull/Push/Legs A/Upper/Full Body. A Di/Do date: untouched template rows disappear and the type chip clears; after editing a row the previous type stays. Changing the date to another session weekday after editing asks inline before the type switches (Behalten keeps type and rows).
4. With type and gym set, template rows appear with set counts, reps and last weights. Changing type or gym after editing shows an inline question in the form (Übernehmen / Behalten); Behalten keeps your rows. A type or gym without template removes untouched planned rows.
5. Saving without touching a prefilled exercise (all values valid, RIR prefilled from the plan target) shows an inline box "Unverändert aus Plan: ... – so speichern?" with "So speichern" / "Zurück" (no browser dialog); a missing field is reported first with the exercise name. "✓ wie geplant" marks it as confirmed.
6. RIR chips 0-5 work; "andere" opens a text field (0,5 possible). "Satz +" copies weight, reps and RIR.
7. The exercise list hides exercises with GymEquipment Present=no at the chosen gym; "alle Übungen" shows them marked. With type "Andere" the list is not empty. "Andere..." free text saves as unmapped.
8. Runner "+ Übung" shows the same picker; "Andere Einheit" shows chips (Rotation = empty) and starting with a chip uses that type.
9. Gym chips come from the Gyms sheet; "Anderes Gym" still works.
10. If `api_formCatalog` fails (e.g. BUNDLE_STALE), the picker shows "Übungsliste nicht geladen: <reason>" (retry after about 60 s); free text still works.
11. Typing into the search or a weight field right after opening the form: the text and focus survive when the catalogue arrives late.
