"""Live-sheet upload files (tab-separated, paste into a temporary tab or row 1). The import never updates the live sheet, so each
schema change needs a manual step; these files carry the values, derived from the seed and tabs.json (never typed by hand).
Run `python -I migration/make_upload_files.py` to (re)write docs/webapp/handoff/upload/. Tests: migration/tests/test_import.py."""
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UPLOAD = ROOT / "docs" / "webapp" / "handoff" / "upload"
OUT = ROOT / "migration" / "out"
sys.path.insert(0, str(ROOT / "migration"))


def exercises_movement_pattern():
    """A-1 (D115): Exercise_ID -> Movement_Pattern for every tagged exercise."""
    rows = csv.DictReader(open(OUT / "Exercises.csv", encoding="utf-8", newline=""))
    return "Exercise_ID\tMovement_Pattern\n" + "".join("%s\t%s\n" % (r["Exercise_ID"], r["Movement_Pattern"]) for r in rows if r["Movement_Pattern"])


def plansessions_cue():
    """D-1 (D114): Plan_Item_ID, Notes (original, seed), Cue, Notes (new, internal); empty cell = empty."""
    import classify_notes as cn
    import import_plan as ip
    review = cn.run(write=False, originals=ip.run()["NotesOriginal"])
    return "Plan_Item_ID\tNotes_original\tCue\tNotes_new\n" + "".join(
        "%s\t%s\t%s\t%s\n" % (r["Plan_Item_ID"], r["Notes_original"], r["Cue"], r["Notes_internal"]) for r in review)


def bodymetrics_headers():
    """Package B: the full BodyMetrics header row (reduced tab ID..Note, one row per day), tab-separated = paste into A1."""
    tabs = json.load(open(ROOT / "webapp" / "schema" / "tabs.json", encoding="utf-8"))
    tabs = tabs if isinstance(tabs, list) else tabs["tabs"]
    cols = [c["name"] for c in next(t for t in tabs if t["tab"] == "BodyMetrics")["columns"]]
    return "\t".join(cols) + "\n"


def config_phase_e():
    """Phase E Config keys (E-7/E-8/E-10) + safety_keywords: Key, Value, Type, Description — paste as new rows into the Config
    tab (the import never updates existing rows, so already-set keys are untouched). Defaults mirror settings_core TRIGGER_KEYS;
    safety_keywords is the Config shape {stems_substring, stems_boundary, phrases} (rules/safetyGate.js keywordHit)."""
    rows = [
        ("research_enabled", "FALSE", "bool", "Recherche-Job monatlich (E-8 Trigger)"),
        ("research_day", "1", "int", "Recherche am Monatstag 1-31"),
        ("plan_check_scopes", '["consistency","sense","rule_conformity"]', "json", "Umfang der Plan-Pruefung (AG-03)"),
        ("post_review_enabled", "FALSE", "bool", "Nach-Einheit-Review (E-7/D133); TRUE setzt den post_review-Job nach jeder Einheit frei"),
        ("post_review_notify", "banner+mail", "text", "Review-Benachrichtigung (E-7/D141); mail braucht den script.send_mail-Scope"),
        ("loadcheck_llm", "TRUE", "bool", "Last-Check mit LLM-Erklaerung (Warum?-Tap via AG-01, E-6/D132, aktiviert D154); FALSE = nur deterministische Regel, 0 EUR"),
        ("llm_debug", "FALSE", "bool", "LLM-Rohantworten im AppLog protokollieren und in der WebApp als Pop-up anzeigen"),
        ("review_reminder", "TRUE", "bool", "Wochenreview-Erinnerung"),
        ("outlook_enabled", "TRUE", "bool", "Ausblick-Editor speichern erlaubt (E-10/D139)"),
        ("safety_keywords", '{"stems_substring":["schmerz","stechend"],"stems_boundary":["brenn","kribbel","taub"],"phrases":["schmerzen in der brust","ziehen im gelenk","ziehender schmerz","stechendes ziehen"]}', "json", "Safety-Gate Keywords (JSON); Ausgangsliste, vom User pruefen/ergaenzen"),
    ]
    return "Key\tValue\tType\tDescription\n" + "".join("\t".join(r) + "\n" for r in rows)


def equipmentcatalog_lifefitness_rows():
    """D170: the six Life Fitness rows of the EquipmentCatalog tab, full column set A-N in tabs.json header order (Equipment_ID,
    Manufacturer, ..., Active, Rev), derived from out/EquipmentCatalog.csv — paste as NEW rows at the END of the EquipmentCatalog
    tab (the import never creates or extends the live sheet)."""
    rows = list(csv.reader(open(OUT / "EquipmentCatalog.csv", encoding="utf-8", newline="")))
    header, data = rows[0], [r for r in rows[1:] if r and r[0].startswith("EQ_life_fitness_")]
    if len(data) != 6:
        raise ValueError("expected 6 EQ_life_fitness_ rows in out/EquipmentCatalog.csv, got %d" % len(data))
    return "".join("\t".join(r) + "\n" for r in [header] + data)


def gymequipment_equipment_id_links():
    """D170: Gym_Item_ID -> Equipment_ID for every linked GymEquipment row (the six Sheraton Life Fitness rows) — set column C
    (Equipment_ID) of the existing GymEquipment rows per Gym_Item_ID; the import never updates existing rows."""
    rows = list(csv.DictReader(open(OUT / "GymEquipment.csv", encoding="utf-8", newline="")))
    linked = [r for r in rows if r["Equipment_ID"]]
    if not linked or not all(r["Gym_ID"] == "GYM_sheraton" and r["Equipment_ID"].startswith("EQ_life_fitness_") for r in linked):
        raise ValueError("linked GymEquipment rows must be exactly the Sheraton Life Fitness links")
    return "Gym_Item_ID\tEquipment_ID\n" + "".join("%s\t%s\n" % (r["Gym_Item_ID"], r["Equipment_ID"]) for r in linked)


FILES = {"exercises_movement_pattern.tsv": exercises_movement_pattern, "plansessions_cue.tsv": plansessions_cue,
         "bodymetrics_headers_Q1.tsv": bodymetrics_headers, "config_phase_e.tsv": config_phase_e,
         "equipmentcatalog_lifefitness_rows.tsv": equipmentcatalog_lifefitness_rows,
         "gymequipment_equipment_id_links.tsv": gymequipment_equipment_id_links}

if __name__ == "__main__":
    UPLOAD.mkdir(parents=True, exist_ok=True)
    for name, fn in FILES.items():
        (UPLOAD / name).write_text(fn(), encoding="utf-8", newline="\n")
        print("wrote", name)
