"""MIG-06 (mechanical part), MIG-08, MIG-09, MIG-10: offline import of the legacy repo data.

Reads data/training_log.csv, data/body_metrics.csv, data/exercise_map.csv and writes tab-ready CSVs
(column names and order from webapp/schema/tabs.json) plus reconcile.json and review_equipment.csv
to migration/out/. Never writes to the Sheet. Python 3 standard library only.

Run from anywhere:  python -I migration/import_history.py [--out DIR]

Deterministic: no clock, no randomness. Same input twice = byte-identical output.
"""
import csv
import hashlib
import json
import re
import sys
from collections import Counter, OrderedDict, defaultdict
from datetime import date, datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
# `python -I` drops the script directory and PYTHONPATH from sys.path: add tools/ explicitly.
sys.path.insert(0, str(ROOT / "fixtures" / "legacy-snapshot" / "tools"))
sys.path.insert(0, str(HERE))
import training_tools as tt  # noqa: E402  (legacy matcher, not modified)
import seed_rules  # noqa: E402

SCHEMA_FILE = ROOT / "webapp" / "schema" / "tabs.json"
IMPORT_TS = "2026-11-08T00:00:00+01:00"  # fixed: output must not depend on the clock

OUT_TABS = ["Sets", "Sessions", "Readiness", "BodyMetrics", "GymEquipment",
            "Exercises", "ExerciseMuscle", "ExerciseAlias", "Gyms", "Principles", "RuleParams", "Preferences"]

# Static seed tabs (no legacy source file): their initial rows ARE the former code fallbacks/defaults, so the
# Sheet becomes the single source of truth and the code reads strictly (missing key = CONFIG_MISSING, no fallback).
# TAB-07 MuscleGroups (was ScreensCore.FALLBACK_GROUPS), TAB-01 Config (code defaults), TAB-08 Cycle (initial state).
MUSCLE_GROUPS_SEED = [
    ("Chest", "Brust"), ("Back", "Rücken"), ("Side Delts", "Seitliche Schulter"), ("Rear Delts", "Hintere Schulter"),
    ("Biceps", "Bizeps"), ("Triceps", "Trizeps"), ("Quads", "Quadrizeps"), ("Hamstrings", "Beinbeuger"),
    ("Glutes", "Gesäß"), ("Calves", "Waden"),
]

CONFIG_SEED = [
    ("outlook_enabled", "TRUE", "bool", "Ausblick-Editor speichern erlaubt (E-10/D139); fehlender Key = CONFIG_MISSING"),
    ("llm_budget_eur", "30", "int", "LLM-Monatsbudget in EUR (D12); fehlender Key = CONFIG_MISSING"),
    ("llm_warn_pct", "80", "int", "Warnschwelle in % des LLM-Budgets; fehlender Key = CONFIG_MISSING"),
    ("llm_debug", "FALSE", "bool", "LLM-Rohantworten im AppLog protokollieren und in der WebApp als Pop-up anzeigen; Standard FALSE"),
    ("SCHEMA_V", "1", "int", "Schema-Version des Sheets (= webapp/schema/tabs.json schema_v)"),
    ("plan.split_by_days", '{"1":["Full Body A"],"2":["Full Body A","Full Body B"],"3":["Full Body A","Full Body B","Full Body C"],"4":["FB Push A","FB Pull A","FB Push B","FB Pull B"],"5":["Push","Pull","Legs A","Upper","Lower"],"6":["Push A","Pull A","Legs A","Push B","Pull B","Legs B"],"7":["Push A","Pull A","Legs A","Push B","Pull B","Legs B","Gaps"]}', "json", "D208 automatische Split-Wahl: Anzahl Trainingstage der Woche -> Einheiten-Folge (Variante A/B/C = andere Session derselben Einheit); fehlt = Typen aus split_json/Ausblick bleiben"),
    ("plan.unit_groups", '{"Full Body":"*","Gaps":"*","FB Push":["Chest","Triceps","Side Delts","Front Delts","Quads","Calves"],"FB Pull":["Back","Lats","Upper Back","Traps","Erector Spinae","Biceps","Rear Delts","Hamstrings","Glutes"],"Push":["Chest","Triceps","Side Delts","Front Delts"],"Pull":["Back","Lats","Upper Back","Traps","Biceps","Rear Delts"],"Legs A":["Quads","Hamstrings","Glutes","Calves","Adductors","Abductors","Erector Spinae"],"Lower":["Quads","Hamstrings","Glutes","Calves","Adductors","Abductors","Erector Spinae"],"Upper":["Chest","Back","Lats","Upper Back","Traps","Side Delts","Front Delts","Rear Delts","Biceps","Triceps"]}', "json", "D208 Muskelgruppen je Einheit (\"*\" = alle); Einheiten ohne Vorlage planen nur diese Gruppen; fehlt = nur Ober-/Unterkoerper-Trennung"),
    ("plan.lower_muscles", '["Quads","Hamstrings","Glutes","Calves","Adductors","Abductors"]', "json", "Muskelgruppen mit Region 'lower' (Plan-Label regionOf in PlanCore); fehlt/leer = CONFIG_MISSING, kein Code-Default"),
    ("safety_keywords", '{"stems_substring":["schmerz","stechend"],"stems_boundary":["brenn","kribbel","taub"],"phrases":["schmerzen in der brust","ziehen im gelenk","ziehender schmerz","stechendes ziehen"]}',
     "json", "Safety-Gate Keywords (JSON; rules/safetyGate.js keywordHit); Ausgangsliste, vom User pruefen/ergaenzen"),
    ("time_estimate_calibration", "{}", "json", "Zeit-Kalibrierung (D70/D189: nur freigeschaltete Learning-Experimente wirken zur Laufzeit)"),
    ("learning_mode", "shadow", "text", "Kontinuierliches Lernen: off|shadow|active (D189/D212); Standard shadow (sammelt Daten ohne Planwirkung), aktive Overrides nur nach Proposal-Freigabe"),
]

CYCLE_SEED = [
    ("split_json", '{"Fri":"Pull","Sat":"Push","Sun":"LegsA","Tue":"Upper","Wed":"FullBody"}'),
    ("block_no", "1"),
    ("block_week", "1"),
    ("deload_active", "FALSE"),
    ("Gate_State", '{"mode":"none"}'),
    ("Training_Days", '["Fri","Sat","Sun","Tue","Wed"]'),
    ("Day_Budget_Min", '{"Mon":60,"Tue":60,"Wed":60,"Thu":60,"Fri":60,"Sat":75,"Sun":75}'),
    ("Last_Evidence_Review", "2026-11-08"),
]

SEED_TABS = ["MuscleGroups", "Config", "Cycle"]

# Rebooking source: data/preferences.md "Wochenzaehlung" (decision 26.10.2026). Needs user confirmation (MIG-09).
WEEK_OVERRIDES = [
    {"date": "2026-10-27", "session_type": "Pull", "week_start_override": "2026-10-30",
     "reason": "Pull 27.-28.10.2026 zaehlt zu Block-Woche 4 (preferences.md, Entscheidung 26.10.2026)",
     "stated_on": "2026-10-26"},
    {"date": "2026-10-28", "session_type": "Pull", "week_start_override": "2026-10-30",
     "reason": "Pull 27.-28.10.2026 zaehlt zu Block-Woche 4 (preferences.md, Entscheidung 26.10.2026)",
     "stated_on": "2026-10-26"},
]

# Gym seed: names from plan_horizon.md gym table / preferences.md. id, equipment class, rack, quirks (all DRAFT).
GYM_SEED = {
    "Sportpark Elz": ("GYM_elz", "full", "TRUE", ""),
    "gym100 Limburg": ("GYM_gym100", "full", "TRUE",
                       "Rack vorhanden (Nutzer 09.11.2026); Leg Extension und Leg Curl nicht im Supersatz"),
    "Fitness First Frankfurt": ("GYM_ff", "full", "", "Hack Squat: Gewichtsangabe = Plattengewicht gesamt (preferences.md)"),
    "Sheraton Frankfurt": ("GYM_sheraton", "basic", "FALSE",
                           "Hotel: keine Langhanteln, keine Beinbeugermaschine, keine Beinstrecker-Maschine, kein Hip-Thrust-Geraet; Life-Fitness-Liste 10.11.2026, KH bis 25 kg"),
    "Fremdes Gym (unbenannt)": ("GYM_fremd", "basic", "", "low-trust alias: unbenanntes fremdes Gym"),
}

# D48 (user, 09.11.2026): brands per gym for Gyms.Brands; Elz is mixed, no mapping (empty).
GYM_BRANDS = {
    "GYM_gym100": ["Gym80"],
    "GYM_ff": ["EGYM", "Hammer Strength", "Glutebuilder", "Technogym"],
    "GYM_sheraton": ["Life Fitness"],  # D79 (user, 10.11.2026) replaces Technogym (D49)
}
GYM_EQUIPMENT_SEED = Path(__file__).resolve().parent / "gym_equipment_seed.csv"

SESSION_ORDER = ["Pull", "Push", "LegsA", "Upper", "FullBody", "Other"]


# ----------------------------------------------------------------------------- schema / formatting
def load_columns(path=SCHEMA_FILE):
    with open(path, encoding="utf-8") as f:
        return {t["tab"]: [c["name"] for c in t["columns"]] for t in json.load(f)["tabs"]}


def num(x):
    """Number -> text without decimal comma, no trailing .0."""
    if x is None or x == "":
        return ""
    if isinstance(x, bool):
        return "TRUE" if x else "FALSE"
    if isinstance(x, int):
        return str(x)
    if float(x) == int(x):
        return str(int(x))
    return repr(float(x))


def cell(v):
    if v is None:
        return ""
    if isinstance(v, bool):
        return "TRUE" if v else "FALSE"
    if isinstance(v, (int, float)):
        return num(v)
    return str(v)


def h(*parts, n=16):
    return hashlib.sha1("\x1f".join(str(p) for p in parts).encode("utf-8")).hexdigest()[:n]


def norm_name(s):
    return " ".join(s.lower().split())


PREFIX_RE = re.compile(r"^([A-H])(\d)?\s+(\S.*)$")


def strip_prefix(name):
    """'A1 Incline DB Curl' -> ('Incline DB Curl', 'A', 1). No prefix -> (name.strip(), None, None)."""
    m = PREFIX_RE.match(name.strip())
    if not m:
        return name.strip(), None, None
    return m.group(3).strip(), m.group(1), int(m.group(2)) if m.group(2) else None


def session_type_enum(raw):
    r = raw.strip().lower()
    if r.startswith("pull"):
        return "Pull"
    if r.startswith("push"):
        return "Push"
    if r.startswith("legs"):
        return "LegsA"
    if r.startswith("upper"):
        return "Upper"
    if r.startswith("full body"):
        return "FullBody"
    return "Other"


def iso(d):
    return d.isoformat() if d else ""


# ----------------------------------------------------------------------------- parsing rules (08 section 4.2)
NUM_RE = r"\d+(?:[.,]\d+)?"
WEIGHT_OK_RE = re.compile(r"^([+-]?)\s*(" + NUM_RE + r")\s*(?:kg)?$", re.I)
WEIGHT_MULTI_RE = re.compile(r"^" + NUM_RE + r"\s*[x×]\s*" + NUM_RE + r"$", re.I)
WEIGHT_MIN, WEIGHT_MAX = -100.0, 500.0


def to_float(s):
    return float(s.strip().replace(",", "."))


def parse_weight(raw):
    """(weight_kg|None, parse) with parse in ok|text|multi|empty|negative. Bare '-'/en dash/blank = empty."""
    s = (raw or "").strip()
    if s in ("", "-", "–", "—"):
        return None, "empty"
    if ";" in s or WEIGHT_MULTI_RE.match(s):
        return None, "multi"
    m = WEIGHT_OK_RE.match(s)
    if not m:
        return None, "text"
    v = to_float(m.group(2))
    if m.group(1) == "-" and v != 0:
        return -v, "negative"
    return v, "ok"


def parse_rir(elem):
    """'RIR 1-2' / '1' / 'RIR2' -> (value|None, ok). A range becomes its midpoint."""
    s = re.sub(r"(?i)^rir\s*", "", elem.strip())
    m = re.match(r"^(" + NUM_RE + r")(?:\s*-\s*(" + NUM_RE + r"))?$", s)
    if not m:
        return None, False
    a = to_float(m.group(1))
    return (a if not m.group(2) else (a + to_float(m.group(2))) / 2), True


def clean_rpe(elem):
    """-> (cleaned text, mangled:bool). Empty / bare '-' = empty without flag; any other odd char = mangled."""
    s = elem.strip()
    if s in ("", "-", "–"):
        return "", False
    if re.fullmatch(r"[0-9.,\-– ]+", s):
        return s.replace(",", ".").replace("–", "-").replace(" ", ""), False
    return "", True


def split_list(s):
    return [x.strip() for x in (s or "").split(";")]


TOP_RE = re.compile(r"top-?\s?set|top-?satz", re.I)
BACK_RE = re.compile(r"back-?\s?offs?", re.I)
SESSION_RPE_RE = re.compile(r"Session-Anstrengung\s*(" + NUM_RE + r")\s*/\s*10", re.I)
READINESS_RE = re.compile(r"^([ABC])([123])(!?)$")

ASSISTED_RE = re.compile(r"\bdips?\b|assist", re.I)
# D115 (replaces D112's Pull_Pattern/Overhead_Triceps): one Movement_Pattern per exercise, set from explicit ids (no keyword matching, pitfall "Maschine"/"chin");
# a new exercise stays without a pattern until it is listed here. Ambiguous ones stay empty on purpose. validatePlan only warns on vertical_pull / horizontal_pull / triceps_overhead, the rest are tags (test A6 in webapp/tests/server_plan_test.js).
MOVEMENT_PATTERN = {}
for _id in (
    "EX_lat_pulldown",
    "EX_unilateral_cable_lat_pulldowns",
    "EX_unilateral_lat_pulldown_maschine_gewicht_gesamt",
    "EX_weighted_pull_ups_or_lat_pulldowns",
    "EX_lat_covers",
):
    MOVEMENT_PATTERN[_id] = "vertical_pull"
for _id in (
    "EX_barbell_rows",
    "EX_close_grip_dumbbell_rows",
    "EX_machine_rows_chest_supported_or_seated",
    "EX_seated_cable_row",
    "EX_t_bar_rows",
):
    MOVEMENT_PATTERN[_id] = "horizontal_pull"
for _id in (
    "EX_barbell_bench_press",
    "EX_chest_press",
    "EX_flat_db_press_chest_press",
    "EX_negative_bench_press_machine",
    "EX_triangle_push_ups",
    "EX_incline_dumbbell_press",
    "EX_unilateral_incline_press",
):
    MOVEMENT_PATTERN[_id] = "horizontal_push"
for _id in (
    "EX_barbell_overhead_press",
    "EX_machine_overhead_press",
    "EX_schulterdr_cken_kh",
    "EX_schulterdr_cken_kh_5c59",
):
    MOVEMENT_PATTERN[_id] = "vertical_push"
for _id in (
    "EX_overhead_cable_triceps_extension",
    "EX_overhead_dumbbell_triceps_extension",
    "EX_overhead_triceps_extension_einarmig_kh",
    "EX_overhead_triceps_extension_kh",
):
    MOVEMENT_PATTERN[_id] = "triceps_overhead"
for _id in (
    "EX_cable_triceps_pushdowns",
    "EX_reverse_triceps_pushdown_kabel_untergriff",
    "EX_unilateral_reverse_cable_pushdowns",
):
    MOVEMENT_PATTERN[_id] = "triceps_pushdown"
for _id in (
    "EX_incline_db_curl",
    "EX_bayesian_cable_curl",
):
    MOVEMENT_PATTERN[_id] = "biceps_lengthened"
for _id in (
    "EX_hammer_strength_mts_bizepsmaschine",
):
    MOVEMENT_PATTERN[_id] = "biceps_shortened"
for _id in (
    "EX_hammer_curls_dumbbell",
    "EX_hammer_cable_curls",
    "EX_barbell_reverse_curls",
):
    MOVEMENT_PATTERN[_id] = "brachialis"
for _id in (
    "EX_tricep_dips",
):
    MOVEMENT_PATTERN[_id] = "dip"
for _id in (
    "EX_reverse_pec_deck",
    "EX_cable_reverse_fly",
):
    MOVEMENT_PATTERN[_id] = "rear_delt"

# P8: lower-body patterns for the weekly top-set minimum (squat, hinge); explicit ids like above
for _id in (
    "EX_leg_press",
    "EX_45_beinpresse_test_lift",
    "EX_hack_squat_maschine_tief",
    "EX_sissy_squat",
):
    MOVEMENT_PATTERN[_id] = "squat"
for _id in (
    "EX_bulgarian_split_squat",
    "EX_bulgarian_split_squat_kh",
    "EX_bulgarian_split_squat_tief_maschine_kh",
    "EX_split_squat_maschine_tief",
    "EX_walking_lunges",
):
    MOVEMENT_PATTERN[_id] = "lunge"
for _id in (
    "EX_romanian_deadlift",
    "EX_romanian_deadlift_lh",
    "EX_romanian_deadlift_einbeinig_leichte_kh",
    "EX_db_kb_romanian_deadlift_tempo_ab_satz_2",
):
    MOVEMENT_PATTERN[_id] = "hinge"
for _id in (
    "EX_hip_thrust_lh_maschine",
    "EX_glute_bridge_einbeinig",
    "EX_glute_bridge_einbeinig_fu_erh_ht_kh",
):
    MOVEMENT_PATTERN[_id] = "hip_extension"


# D116: tags for formerly untagged / `isolated` / `hip_thrust` exercises (hip_thrust merged into hip_extension). Only ids of this import; live-only catalogue rows are tagged in webapp/catalog_data.gs and the sheet (docs/webapp/sheet-prompts/gemini-movement-pattern-update-2026-12-26.md).
for _id in (
    "EX_hyperextension",
):
    MOVEMENT_PATTERN[_id] = "back_extension"
for _id in (
    "EX_barbell_curls",
):
    MOVEMENT_PATTERN[_id] = "biceps_curl"
for _id in (
    "EX_calf_raise_an_der_beinpresse",
    "EX_calf_raise_einseitig_2_s_pause_unten_zusatzgewicht",
    "EX_calf_raise_maschine",
):
    MOVEMENT_PATTERN[_id] = "calf"
for _id in (
    "EX_unilateral_seated_leg_raises",
):
    MOVEMENT_PATTERN[_id] = "core_flexion"
for _id in (
    "EX_one_handed_kettlebell_swings",
):
    MOVEMENT_PATTERN[_id] = "hinge"
for _id in (
    "EX_abductors_machine",
):
    MOVEMENT_PATTERN[_id] = "hip_abduction"
for _id in (
    "EX_adductors_machine",
):
    MOVEMENT_PATTERN[_id] = "hip_adduction"
for _id in (
    "EX_glute_builder",
    "EX_kneeling_glute_isolator",
):
    MOVEMENT_PATTERN[_id] = "hip_extension"
for _id in (
    "EX_cable_chest_flies",
    "EX_cable_fly_low_to_high",
    "EX_pectoral_fly_maschine_life_fitness",
):
    MOVEMENT_PATTERN[_id] = "horizontal_adduction"
for _id in (
    "EX_beinstrecker",
    "EX_leg_extension",
):
    MOVEMENT_PATTERN[_id] = "knee_extension"
for _id in (
    "EX_leg_curl",
    "EX_leg_curl_liegend_ersatz_f_r_sitzend",
    "EX_leg_curls",
    "EX_nordic_curl_assistiert",
    "EX_unilateral_seated_leg_curls",
):
    MOVEMENT_PATTERN[_id] = "knee_flexion"
for _id in (
    "EX_cable_lateral_raise",
    "EX_cable_lateral_raises",
    "EX_dumbbell_lateral_raise",
    "EX_machine_lateral_raise",
):
    MOVEMENT_PATTERN[_id] = "lateral_raise"
for _id in (
    "EX_face_pulls",
):
    MOVEMENT_PATTERN[_id] = "rear_delt"

ANCHOR_RE = re.compile(r"^(barbell bench press|barbell overhead press|barbell rows?|lat pulldown|"
                       r"weighted pull-ups.*|romanian deadlift \(lh\)|back squat)$", re.I)
UNILATERAL_RE = re.compile(r"unilateral|einarmig|einseitig|je seite|einbeinig", re.I)

EQUIP_RES = OrderedDict([
    ("machine", re.compile(r"maschine|machine|hammer strength|pec deck|leg press|beinpresse|leg extension|"
                           r"beinstrecker|leg curl|beincurler|beinbeuger|hack squat|glute builder|glute isolator|"
                           r"abduct|abdukt|adduct|addukt|brustpresse|butterfly|bizepsmaschine|technogym|gym80|"
                           r"life fitness|t-bar|split squat maschine|chest press|lat covers", re.I)),
    ("cable", re.compile(r"cable|kabel|pushdown|pulldown|face pull|latzug|seilzug", re.I)),
    ("kettlebell", re.compile(r"kettlebell|\bkb\b", re.I)),
    ("dumbbell", re.compile(r"\b(kh|db|dumbbells?|kurzhantel\w*)\b", re.I)),
    ("barbell", re.compile(r"barbell|langhantel|\blh\b|romanian deadlift", re.I)),
    ("bodyweight", re.compile(r"push-?\s?ups?|\bdips?\b|pull-?\s?ups?|\bchin-?\s?ups?\b|klimmzug|hyperextension|nordic|sissy|"
                              r"bodyweight|bauch|leg raise", re.I)),
])


def propose_equipment(name, negative_seen=False):
    """DRAFT only (08 MIG-06): (Equipment_Type, Gym_Bound, Assisted_OK, confidence, reason). The user confirms."""
    hits = [k for k, rx in EQUIP_RES.items() if rx.search(name)]
    if not hits:
        eq, conf, reason = "machine", "low", "no name pattern matched; defaulted to machine (gym-bound, conservative)"
    elif len(hits) == 1:
        eq, conf, reason = hits[0], "high", "name pattern: " + hits[0]
    else:
        eq, conf, reason = hits[0], "low", "name matches several classes (" + ", ".join(hits) + "); first wins"
    assisted = bool(ASSISTED_RE.search(name))
    if assisted:
        reason += "; dips/assist in name -> Assisted_OK"
    elif negative_seen:
        reason += "; NEGATIVE weight in log but name is not dips/assist: confirm Assisted_OK"
        conf = "low"
    if re.search(r"pull-?\s?ups?|\bchin-?\s?ups?\b", name, re.I) and not assisted:
        reason += "; pull-up: set Assisted_OK only if done with assistance"
    return eq, eq in ("machine", "cable"), assisted, conf, reason


# ----------------------------------------------------------------------------- build
MERGE_STATUS = {"proposed", "confirmed", "open", "rejected"}


def resolve_merges(merges, pre_id):
    """merges = [{'Source_Exercise_ID', 'Target_Exercise_ID', ...}] (pre-merge IDs) -> ({source norm: target norm}, report).
    Chains are followed to the final target; unknown IDs, self-merges and cycles raise ValueError."""
    norm_of = {v: k for k, v in pre_id.items()}
    direct = {}
    for m in merges:
        s_id, t_id = (m.get("Source_Exercise_ID") or "").strip(), (m.get("Target_Exercise_ID") or "").strip()
        for x in (s_id, t_id):
            if x not in norm_of:
                raise ValueError("merges: unknown Exercise_ID %r" % x)
        if s_id == t_id:
            raise ValueError("merges: self-merge %r" % s_id)
        status = (m["Status"] if "Status" in m else "proposed")
        status = (status or "").strip().lower()
        if status not in MERGE_STATUS:
            raise ValueError("merges: %s -> %s has Status %r, expected one of %s" % (s_id, t_id, m.get("Status"), sorted(MERGE_STATUS)))
        if status not in ("proposed", "confirmed"):
            continue  # open / rejected: validated above, not applied
        if s_id in direct and direct[s_id] != t_id:
            raise ValueError("merges: %r merged into two targets" % s_id)
        direct[s_id] = t_id
    final, report = {}, OrderedDict()
    for s_id in direct:
        seen, cur = [s_id], direct[s_id]
        while cur in direct:
            if cur in seen:
                raise ValueError("merges: cycle at %r" % cur)
            seen.append(cur)
            cur = direct[cur]
        final[norm_of[s_id]] = norm_of[cur]
        report[s_id] = {"target": cur, "muscles_same_as_target": None}
    return final, report


def strict_bool(v, what="value"):
    t = str(v).strip().lower()
    if t in ("true", "1", "yes", "ja"):
        return True
    if t in ("false", "0", "no", "nein"):
        return False
    raise ValueError("%s: not a boolean: %r" % (what, v))


def load_equipment_enum(path=SCHEMA_FILE):
    with open(path, encoding="utf-8") as f:
        for t in json.load(f)["tabs"]:
            for c in t["columns"]:
                if t["tab"] == "Exercises" and c["name"] == "Equipment_Type":
                    return list(c["enum"])
    raise ValueError("Exercises.Equipment_Type enum not found in schema")


def check_equipment_overrides(equipment, final_ids, enum, taken_norms):
    """Validate user override rows against the FINAL (post-merge) exercise IDs; raises ValueError on any problem.
    taken_norms = {normalised name: Exercise_ID} of every known log name. Returns {eid: cleaned row}."""
    out, new_norms = {}, {}
    for eid, ov in equipment.items():
        if eid not in final_ids:
            raise ValueError("equipment_overrides: %r is not a final Exercise_ID (unknown or merged away)" % eid)
        et = (ov.get("Equipment_Type") or "").strip().lower()
        if et not in enum:
            raise ValueError("equipment_overrides: %s Equipment_Type %r not in %s" % (eid, ov.get("Equipment_Type"), enum))
        row = dict(ov)
        row["Equipment_Type"] = et
        row["Gym_Bound"] = strict_bool(ov.get("Gym_Bound"), eid + " Gym_Bound")
        row["Assisted_OK"] = strict_bool(ov.get("Assisted_OK"), eid + " Assisted_OK")
        nm = (ov.get("Name_Canonical") or "").strip()
        row["Name_Canonical"] = nm
        if nm:
            n = norm_name(nm)
            other = taken_norms.get(n)
            if (other is not None and other != eid) or new_norms.get(n, eid) != eid:
                raise ValueError("equipment_overrides: rename of %s to %r collides with another exercise" % (eid, nm))
            new_norms[n] = eid
        out[eid] = row
    return out


def mapping_from_rows(map_rows):
    split = lambda v: [m.strip() for m in (v or "").split(";") if m.strip()]
    return [(r["keyword"].lower(), split(r["direct"]), split(r["indirect"])) for r in map_rows]


def gym_equipment_rows():
    """D48: declared item presence per gym, seeded from migration/gym_equipment_seed.csv (user-entered)."""
    if not GYM_EQUIPMENT_SEED.exists():
        return []
    rows = []
    with open(GYM_EQUIPMENT_SEED, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            slug = re.sub(r"[^a-z0-9]+", "_", r["Generic_Name"].lower()).strip("_")
            load_share = (r.get("Load_Share") or "own").strip().lower()
            if load_share not in ("own", "shared"):
                raise ValueError("gym_equipment_seed.csv %s/%s: Load_Share=%r (own|shared)" % (r["Gym_ID"], r["Generic_Name"], load_share))
            if load_share == "shared" and not (r.get("Equipment_ID") or "").strip():
                raise ValueError("gym_equipment_seed.csv %s/%s: Load_Share=shared needs an Equipment_ID (never inferred, D142)" % (r["Gym_ID"], r["Generic_Name"]))
            rows.append({"Gym_Item_ID": "GI_%s_%s" % (r["Gym_ID"][4:], slug), "Gym_ID": r["Gym_ID"],
                         "Equipment_ID": (r.get("Equipment_ID") or "").strip(), "Generic_Name": r["Generic_Name"],
                         "Present": r["Present"], "Notes": r.get("Notes", ""), "Source": r["Source"],
                         "Updated_At": r["Updated_At"], "Load_Share": load_share, "Rev": 1})
    return rows


# MIG-35: hard rule "Seitheben im Supersatz nur mit Kurzhanteln" (data/preferences.md, genannt 12.10. und 17.10.2026). Scope_Type 'family' is not in the
# schema enum, so the rule is scoped per exercise id. The ids are DERIVED from the built catalogue (every non-dumbbell lateral raise), never hard-coded:
# a rename or merge changes the id and the rule follows. The gym100 Leg Extension/Curl quirk lives in Gyms.Quirks.
LATERAL_RE = re.compile(r"lateral raise|side raise|seitheben|seiten ?heben|seitlich heben", re.I)


def preference_rows(ex_rows, require=False):
    rows = []
    for e in ex_rows:
        if not LATERAL_RE.search(e["Name_Canonical"]) or str(e["Equipment_Type"]).lower() == "dumbbell":
            continue
        rows.append({"Rule_ID": "RUL_lateral_raise_db_" + re.sub(r"^EX_", "", e["Exercise_ID"]), "Priority": "hard", "Scope_Type": "exercise",
                     "Scope_Value": e["Exercise_ID"], "Rule_Type": "pairing",
                     "Rule_Json": json.dumps({"in_superset": "dumbbell_only"}, separators=(",", ":")),
                     "Text_DE": "Seitheben im Supersatz nur mit Kurzhanteln (solo erlaubt)", "Stated_On": "2026-10-17", "Source": "migration",
                     "Active": True, "Supersedes": "", "Rev": 1})
    if require and not rows:
        raise ValueError("no non-dumbbell lateral raise in the catalogue: the dumbbell-only superset rule would be inactive")
    return rows


def build(log_rows, body_rows, map_rows, overrides=WEEK_OVERRIDES, import_ts=IMPORT_TS, columns=None, merges=None, equipment=None, principles_text=None, extra_names=None):
    """log_rows = tt.read_log() shape (header + records), body_rows = list of dicts, map_rows = list of dicts.
    Returns {'tabs': {tab: [row dict]}, 'reconcile': {...}, 'review_equipment': [row dict]}."""
    columns = columns or load_columns()
    mapping = mapping_from_rows(map_rows)
    flags = []

    def flag(cls, severity, line, reason, raw="", tab="Sets", key=""):
        flags.append({"class": cls, "severity": severity, "tab": tab, "log_line": line, "row_key": key,
                      "reason": reason, "raw": raw})

    # ---- pass 1: records
    recs = []
    header_ok = bool(log_rows) and log_rows[0] == tt.COLUMNS
    for i, r in enumerate(log_rows[1:], start=2):
        r = list(r)
        bad = len(r) != len(tt.COLUMNS)
        r = (r + [""] * len(tt.COLUMNS))[:len(tt.COLUMNS)]
        rec = dict(zip(tt.COLUMNS, r))
        rec["_line"], rec["_bad_cols"] = i, bad
        try:
            rec["_date"] = tt.parse_date(rec["Datum"])
        except ValueError:
            rec["_date"] = None
        rec["_clean"], rec["_group"], rec["_pos"] = strip_prefix(rec["Exercise"])
        rec["_norm"] = norm_name(rec["_clean"])
        rec["_stype"] = session_type_enum(rec["Session_Type"])
        recs.append(rec)

    # ---- Exercises / ExerciseMuscle / ExerciseAlias (one canonical exercise per distinct normalised name)
    names = OrderedDict()  # norm -> {"canonical", "raws": set, "rows": n, "neg": bool}
    for rec in recs:
        e = names.setdefault(rec["_norm"], {"canonical": rec["_clean"], "raws": set(), "rows": 0, "neg": False})
        e["raws"].add(rec["Exercise"])
        e["rows"] += 1
        if parse_weight(rec["Weight"])[1] == "negative" or any(
                parse_weight(w)[1] == "negative" for w in split_list(rec["Weight"])):
            e["neg"] = True

    # MIG-35: exercises that only occur in plan templates (no log row yet, e.g. Sheraton variants); same ID/alias/muscle path
    for nm in extra_names or []:
        names.setdefault(norm_name(nm), {"canonical": nm.strip(), "raws": set(), "rows": 0, "neg": False})

    # pre-merge IDs (one per distinct normalised name; unchanged by merges, so unmerged IDs stay stable)
    used_ids, pre_id = set(), {}
    for nrm in names:
        slug = re.sub(r"[^a-z0-9]+", "_", nrm).strip("_") or "x"
        eid = "EX_" + slug
        if eid in used_ids:
            eid = "EX_" + slug + "_" + h(nrm, n=4)
        used_ids.add(eid)
        pre_id[nrm] = eid
    target_of, merge_report = resolve_merges(merges or [], pre_id)
    groups = OrderedDict()  # target norm -> merged entry (canonical name = the target's own name)
    for nrm, e in names.items():
        t = target_of.get(nrm, nrm)
        g = groups.setdefault(t, {"canonical": names[t]["canonical"], "raws": set(), "rows": 0, "neg": False, "members": []})
        g["raws"] |= e["raws"]
        g["rows"] += e["rows"]
        g["neg"] = g["neg"] or e["neg"]
        g["members"].append(nrm)

    equipment = check_equipment_overrides(
        equipment or {}, {pre_id[t] for t in groups}, load_equipment_enum(),
        {n: pre_id[target_of.get(n, n)] for n in names})
    ex_id_of, ex_info = {}, {}
    unmapped, collisions, prefix_diffs = [], [], []
    ex_rows, em_rows, alias_rows, review = [], [], [], []
    for nrm, e in groups.items():
        eid = pre_id[nrm]
        for member in e["members"]:
            ex_id_of[member] = eid
        low = e["canonical"].lower()
        hits = [(kw, d, ind) for kw, d, ind in mapping if kw in low]
        m = tt.match_exercise(e["canonical"], mapping)  # the legacy matcher decides
        assert (m is None) == (not hits)
        # parity with the Python volume() which matched the raw (prefixed) name (each against its own name's mapping)
        for member in e["members"]:
            m_own = tt.match_exercise(names[member]["canonical"], mapping)
            for raw in sorted(names[member]["raws"]):
                if tt.match_exercise(raw, mapping) != m_own:
                    prefix_diffs.append({"raw": raw, "canonical": names[member]["canonical"]})
            if member != nrm:
                merge_report[pre_id[member]]["muscles_same_as_target"] = (m_own == m)
        if len(hits) > 1:
            outcomes = {(tuple(d), tuple(ind)) for _, d, ind in hits}
            collisions.append({"name": e["canonical"], "winning_keyword": hits[0][0],
                               "winning_direct": hits[0][1], "winning_indirect": hits[0][2],
                               "matching_keywords": [k for k, _, _ in hits], "outcomes_differ": len(outcomes) > 1})
        status = "mapped" if m else "unmapped"
        if not m:
            unmapped.append(e["canonical"])
        eq, gb, asst, conf, reason = propose_equipment(e["canonical"], e["neg"])
        ov = equipment.get(eid)
        display_name = e["canonical"]
        if ov:  # user-confirmed row of migration/equipment_overrides.csv wins over the name-pattern guess
            eq, gb, asst = ov["Equipment_Type"], ov["Gym_Bound"], ov["Assisted_OK"]
            display_name = ov["Name_Canonical"] or display_name
            conf, reason = "confirmed", "user-confirmed: " + (ov.get("Reason") or "")
        anchor = bool(ANCHOR_RE.match(e["canonical"]))
        ex_info[eid] = {"assisted": asst, "name": e["canonical"], "status": status}
        ex_rows.append({
            "Exercise_ID": eid, "Name_Canonical": display_name, "Name_DE": "", "Equipment_Type": eq,
            "Gym_Bound": gb, "Assisted_OK": asst, "Is_Anchor": anchor,
            "Has_E1rm": anchor and not re.match(r"lat pulldown", e["canonical"], re.I),
            "Rep_Min": "", "Rep_Max": "", "Plate_Step_Kg": "", "Unilateral": bool(UNILATERAL_RE.search(e["canonical"])),
            "Superset_Eligible": "", "Stretch_Variant": "", "Movement_Pattern": MOVEMENT_PATTERN.get(eid, ""), "Mapping_Status": status, "Mapping_Candidate": "",
            "Typed_As": "" if m else e["canonical"], "Created_At": import_ts, "Created_By": "migration", "Rev": 1})
        if m:
            for role, muscle_groups in (("direct", m[0]), ("indirect", m[1])):
                for g in muscle_groups:
                    em_rows.append({"Exercise_ID": eid, "Muscle": g, "Role": role, "Confirmed_At": import_ts, "Rev": 1})
        for member in e["members"]:
            alias_rows.append({"Alias_Norm": member, "Exercise_ID": eid, "Source": "import",
                               "Created_At": import_ts, "Rev": 1})
        if norm_name(display_name) not in e["members"]:  # D26: the displayed name must resolve by exact alias too
            alias_rows.append({"Alias_Norm": norm_name(display_name), "Exercise_ID": eid, "Source": "import",
                               "Created_At": import_ts, "Rev": 1})
        review.append({"Exercise_ID": eid, "Exercise": e["canonical"], "Equipment_Type": eq, "Gym_Bound": gb,
                       "Assisted_OK": asst, "Confidence": conf, "Log_Rows": e["rows"], "Reason": reason})
        if not m:
            flag("exercise_unmapped", "review", 0, "no keyword in exercise_map.csv matches", e["canonical"],
                 tab="Exercises", key=eid)
    ex_rows.sort(key=lambda r: r["Exercise_ID"])
    em_rows.sort(key=lambda r: (r["Exercise_ID"], r["Role"] != "direct", r["Muscle"]))
    alias_rows.sort(key=lambda r: r["Alias_Norm"])
    review.sort(key=lambda r: (r["Confidence"] != "low", r["Exercise"].lower()))

    # ---- Gyms
    gym_names = list(GYM_SEED)
    for rec in recs:
        g = rec["Gym"].strip()
        if g and g not in gym_names:
            gym_names.append(g)
    gym_id, gym_rows = {}, []
    for g in gym_names:
        seed = GYM_SEED.get(g)
        gid = seed[0] if seed else "GYM_" + (re.sub(r"[^a-z0-9]+", "_", g.lower()).strip("_") or h(g, n=6))
        gym_id[g] = gid
        gym_rows.append({"Gym_ID": gid, "Name": g, "Equipment_Class": seed[1] if seed else "full",
                         "Has_Rack": seed[2] if seed else "", "Quirks": seed[3] if seed else "",
                         "Brands": json.dumps(GYM_BRANDS[gid], ensure_ascii=False) if gid in GYM_BRANDS else "",
                         "Known_Devices": "", "Active": True, "Rev": 1})
    gym_rows.sort(key=lambda r: r["Gym_ID"])

    # ---- sessions: one per (date, Session_Type enum)
    sess = OrderedDict()
    for rec in recs:
        key = (iso(rec["_date"]), rec["_stype"])
        sess.setdefault(key, []).append(rec)
    skeys = sorted(sess, key=lambda k: (k[0], SESSION_ORDER.index(k[1])))

    # P4: the WeekOverride tab left the schema; the override ids still land on Sessions.Week_Override_ID (stored week attribution)
    ov_of_session = {}
    for n_, ov in enumerate(sorted(overrides, key=lambda o: (o["date"], o["session_type"])), start=1):
        key = (ov["date"], ov["session_type"])
        sid = "SES_%s_%s" % (ov["date"].replace("-", ""), ov["session_type"]) if key in sess else ""
        if not sid:
            flag("other", "review", 0, "week override without matching session", json.dumps(ov), tab="Sessions")
        oid = "WO_%03d" % n_
        if date.fromisoformat(ov["week_start_override"]).weekday() != 4:
            flag("other", "review", 0, "week override target is not a Friday", ov["week_start_override"], tab="Sessions", key=sid)
        if sid:
            ov_of_session[key] = (oid, ov["week_start_override"])
            flag("week_override", "info", 0, "rebooked into week %s" % ov["week_start_override"], ov["date"] + " " + ov["session_type"],
                 tab="Sessions", key=sid)

    session_rows, readiness_rows, week_assignment = [], [], defaultdict(list)
    sess_info = {}
    for key in skeys:
        d_iso, st = key
        rs = sess[key]
        d = rs[0]["_date"]
        sid = "SES_%s_%s" % (d_iso.replace("-", ""), st) if d else "SES_unknown_" + st
        natural = iso(tt.week_start(d)) if d else ""
        oid, wso = ov_of_session.get(key, ("", ""))
        week_start = wso or natural
        raws = list(OrderedDict.fromkeys(r["Session_Type"] for r in rs))
        gyms = list(OrderedDict.fromkeys(r["Gym"].strip() for r in rs if r["Gym"].strip()))
        if len(gyms) > 1:
            flag("other", "review", rs[0]["_line"], "session has several gyms; Gym_ID left empty", "|".join(gyms), tab="Sessions", key=sid)
            gid = ""
        elif gyms:
            gid = gym_id[gyms[0]]
        else:
            gid = ""
            flag("gym_missing", "info", rs[0]["_line"], "no Gym in any row of the session (D23/D25: no backfill)", "", tab="Sessions", key=sid)
        mins = []
        for r in rs:
            v = r["Session_Min"].strip()
            if re.fullmatch(r"\d+", v):
                mins.append(int(v))
        session_min = mins[0] if mins else ""
        if len(set(mins)) > 1:
            flag("other", "review", rs[0]["_line"], "Session_Min differs between rows of the session: %s" % sorted(set(mins)), tab="Sessions", key=sid)
        rpe_s = ""
        for r in rs:
            m = SESSION_RPE_RE.search(r["Notes"])
            if m:
                rpe_s = to_float(m.group(1))
                break
        bw = ""
        for r in rs:
            if re.fullmatch(r"\d+(\.\d+)?", r["Week"].strip()):
                wf = float(r["Week"])
                if wf == int(wf):
                    bw = int(wf)
                else:   # Sessions.Block_Week is int: never truncate, leave empty and flag; Sets.Block_Week keeps the raw number
                    flag("other", "review", r["_line"], "Week not an integer; Sessions.Block_Week left empty", r["Week"], tab="Sessions")
                break
        # readiness: one row per session
        codes = list(OrderedDict.fromkeys(r["Readiness"].strip() for r in rs if r["Readiness"].strip()))
        rid = ""
        if codes:
            if len(codes) > 1:
                flag("other", "review", rs[0]["_line"], "several Readiness codes in one session; first used", "|".join(codes), tab="Readiness", key=sid)
            m = READINESS_RE.match(codes[0])
            if m:
                rid = "RD_" + h(d_iso, st, codes[0], n=12)
                readiness_rows.append({"Readiness_ID": rid, "Date": d_iso, "Session_ID": sid, "Sleep": m.group(1),
                                       "Energy": m.group(2), "Flag": bool(m.group(3)), "Code": codes[0],
                                       "Adjustment_Json": "", "Supersedes_ID": "", "Op_ID": "mig-rd-" + h(d_iso, st, codes[0])})
            else:
                flag("other", "review", rs[0]["_line"], "Readiness code not parsable; no Readiness row", codes[0], tab="Readiness", key=sid)
        if any(("min" in c.lower()) for c in ()):  # placeholder to keep structure simple
            pass
        session_rows.append({
            "Session_ID": sid, "Date": d_iso, "Week_Start": week_start, "Session_Type": st,
            "Session_Type_Raw": " | ".join(raws), "Plan_Item_ID": "", "Gym_ID": gid, "Block_Week": bw,
            "Week_Override_ID": oid, "Status": "finished", "Started_At": "", "Ended_At": "", "Time_Budget_Min": "",
            "Session_Min": session_min, "Session_RPE": rpe_s, "Readiness_ID": rid, "Summary_Json": "",
            "Op_ID": "mig-ses-" + h(d_iso, st), "Rev": 1})
        sess_info[key] = {"sid": sid, "week_start": week_start, "oid": oid, "gid": gid}
        week_assignment[week_start].append({"date": d_iso, "session_type": st, "session_id": sid,
                                            "natural_week_start": natural, "override": oid or None})

    # ---- Sets
    set_rows, occ = [], Counter()
    order_in_session = Counter()
    for rec in recs:
        d_iso = iso(rec["_date"])
        key = (d_iso, rec["_stype"])
        si = sess_info[key]
        line = rec["_line"]
        order_in_session[key] += 1
        ident = (rec["Datum"], rec["Session_Type"], rec["Exercise"], rec["Weight"], rec["Reps"])
        k_occ = occ[ident]
        occ[ident] += 1
        occ_sfx = ("-%d" % k_occ) if k_occ else ""
        slot = "SL_%s_%s" % (d_iso.replace("-", "") or "unknown", h(*ident, k_occ, n=8))
        eid = ex_id_of[rec["_norm"]]
        reasons = []   # reasons stored in Import_Flag
        if rec["_bad_cols"]:
            reasons.append("bad_column_count")
            flag("import_flag", "review", line, "row has wrong field count", tab="Sets")
        if rec["_date"] is None:
            reasons.append("date_unparsable")
            flag("import_flag", "review", line, "Datum not TT.MM.JJJJ", rec["Datum"])
        if ex_info[eid]["status"] == "unmapped":
            reasons.append("exercise_unmapped")

        sets_raw = rec["Sets"].strip()
        n = tt.parse_sets(sets_raw)
        is_range = "-" in sets_raw
        W, R, I, P = (split_list(rec[c]) for c in ("Weight", "Reps", "Intensity", "RPE"))
        any_list = any(";" in rec[c] for c in ("Weight", "Reps", "Intensity", "RPE"))
        granular, legacy_reason, broadcast = False, "", []
        if n is None:
            legacy_reason = "sets_unparsable"
        elif is_range:
            legacy_reason = "sets_range_with_lists" if any_list else "plan_range"
        elif len(R) == n and (n > 1 or re.fullmatch(r"\d+", R[0])):
            bad = [name for name, lst in (("Weight", W), ("Intensity", I), ("RPE", P)) if len(lst) not in (1, n)]
            if bad:
                legacy_reason = "list_length_mismatch:" + ",".join(bad)
            else:
                granular = True
                broadcast = [name for name, lst in (("Weight", W), ("Intensity", I), ("RPE", P)) if n > 1 and len(lst) == 1]
        elif any_list:
            legacy_reason = "list_length_mismatch:Reps"
        elif n > 1:
            legacy_reason = "list_length_mismatch:Reps"   # integer Sets>1 without a Reps list of equal length (MIG-08 4.2)
        else:
            legacy_reason = "plan_range"
        if legacy_reason and legacy_reason != "plan_range":
            reasons.append(legacy_reason)
            flag("import_flag", "review", line, legacy_reason, "Sets=%s Reps=%s Weight=%s" % (rec["Sets"], rec["Reps"], rec["Weight"]))
        if broadcast:
            flag("other", "info", line, "single value broadcast to all sets: " + ",".join(broadcast))

        # row-level info flags (once per log row)
        has_rir = "rir" in rec["Intensity"].lower()
        if not has_rir:
            flag("legacy_no_rir", "info", line, "no per-set RIR available", rec["Intensity"])
            if rec["Intensity"].strip() not in ("", "-"):
                flag("legacy_intensity_semantics", "info", line, "Intensity is not an 'RIR n' list; kept in Intensity_Raw only", rec["Intensity"])
        if any(clean_rpe(x)[1] for x in P):
            reasons.append("rpe_mangled")
            flag("legacy_rpe_mangled", "review", line, "RPE contains damaged characters; RPE left empty, RPE_Raw kept", rec["RPE"])
        if rec["Session_Min"].strip() and not re.fullmatch(r"\d+", rec["Session_Min"].strip()):
            reasons.append("session_min_na")
            flag("legacy_session_min_na", "info", line, "Session_Min not numeric; Sessions.Session_Min empty, raw kept", rec["Session_Min"])
        nd = rec["New_Device"].strip().lower()
        new_device = True if nd == "ja" else False if nd == "nein" else ""
        if nd not in ("", "ja", "nein"):
            flag("other", "review", line, "New_Device value not ja/nein", rec["New_Device"])

        def weight_cols(raw, rs):
            kg, parse = parse_weight(raw)
            if kg is not None and not (WEIGHT_MIN <= kg <= WEIGHT_MAX):
                rs.append("weight_out_of_range")
                flag("other", "review", line, "weight outside -100..500 kg", raw)
            return kg, parse

        def row_common(cols):
            base = {c: "" for c in columns["Sets"]}
            base.update({
                "Session_ID": si["sid"], "Slot_ID": slot, "Date": d_iso, "Week_Start": si["week_start"],
                "Exercise_ID": eid, "Exercise_Typed": rec["Exercise"], "Rest_Raw": rec["Rest_Period"],
                "Exercise_Order": order_in_session[key], "Status": "done", "Session_Min_Raw": rec["Session_Min"].strip(),
                "Superset_Group": rec["_group"] or "", "New_Device": new_device,
                "Week_Override_ID": si["oid"], "Phase_Legacy": rec["Training_Phase"],
                "Block_Week": to_float(rec["Week"]) if re.fullmatch(r"\d+(\.\d+)?", rec["Week"].strip()) else "",
                "Notes": rec["Notes"], "Written_At": import_ts, "Rev": ""})
            base.update(cols)
            return base

        if granular:
            for i in range(n):
                pick = lambda lst: lst[i] if len(lst) == n else lst[0]
                w_raw, r_raw, i_raw, p_raw = pick(W), R[i], pick(I), pick(P)
                sreasons = list(reasons)   # per-set flags: row-level reasons plus this set's own
                kg, parse = weight_cols(w_raw, sreasons)
                rir = None
                if has_rir:
                    rir, ok = parse_rir(i_raw)
                    if not ok:
                        sreasons.append("rir_unparsable")
                        flag("import_flag", "review", line, "RIR element not parsable", i_raw)
                if parse == "negative" and not ex_info[eid]["assisted"]:
                    sreasons.append("weight_negative_unassisted")
                role = "work"
                if n >= 2 and TOP_RE.search(rec["Notes"]):
                    role = "top" if i == 0 else ("backoff" if BACK_RE.search(rec["Notes"]) else "work")
                op = "mig-" + h(rec["Datum"], rec["Session_Type"], rec["Exercise"], i + 1, rec["Weight"], rec["Reps"]) + occ_sfx
                set_rows.append(row_common({
                    "Set_ID": "SET_mig_" + h(op, n=12), "Op_ID": op, "Granularity": "set", "Set_No": i + 1,
                    "Role": role, "Weight_Raw": w_raw, "Weight_Kg": kg if kg is not None else "", "Weight_Parse": parse,
                    "Reps": r_raw, "RIR": rir if rir is not None else "", "RPE": clean_rpe(p_raw)[0],
                    "Intensity_Raw": i_raw, "RPE_Raw": p_raw, "Round": (i + 1) if rec["_group"] else "",
                    "Hard_Set": rir is None or rir <= 4, "Import_Flag": "|".join(dict.fromkeys(sreasons))}))
        else:
            kg, parse = weight_cols(rec["Weight"], reasons)
            if parse == "negative" and not ex_info[eid]["assisted"]:
                reasons.append("weight_negative_unassisted")
            op = "mig-" + h(rec["Datum"], rec["Session_Type"], rec["Exercise"], "", rec["Weight"], rec["Reps"]) + occ_sfx
            set_rows.append(row_common({
                "Set_ID": "SET_mig_" + h(op, n=12), "Op_ID": op, "Granularity": "legacy_exercise",
                "Sets_Count": n if n is not None else "", "Sets_Raw": sets_raw, "Reps_Raw": rec["Reps"], "Role": "work",
                "Weight_Raw": rec["Weight"], "Weight_Kg": kg if kg is not None else "", "Weight_Parse": parse,
                "Reps": rec["Reps"], "RPE": "|".join(x for x in (clean_rpe(p)[0] for p in P) if x) if len(P) > 1 else clean_rpe(rec["RPE"])[0],
                "Intensity_Raw": rec["Intensity"], "RPE_Raw": rec["RPE"], "Hard_Set": True,
                "Import_Flag": "|".join(dict.fromkeys(reasons))}))
        # weight class flags, once per log row
        wk = parse_weight(rec["Weight"])[1] if not granular else None
        classes = {parse_weight(w)[1] for w in W} if granular else {wk}
        if "text" in classes or "empty" in classes:
            flag("weight_unparsed", "review", line, "weight is text/empty: excluded from progression and tonnage", rec["Weight"])
        if "multi" in classes:
            flag("weight_multi", "review", line, "weight is a list/multi value", rec["Weight"])
        if "negative" in classes:
            sev = "info" if ex_info[eid]["assisted"] else "review"
            flag("weight_negative", sev, line, "negative weight (assisted load)" if sev == "info"
                 else "negative weight on a non-Assisted_OK exercise", rec["Weight"])
    for r in set_rows:
        r.pop("Rev", None)

    # ---- BodyMetrics
    bm_rows, weighins_total, bm_bad = [], 0, []
    weeks = defaultdict(list)
    for i, br in enumerate(body_rows, start=2):
        try:
            d = tt.parse_date(br.get("Datum") or "")
        except ValueError:
            flag("other", "review", i, "body_metrics Datum invalid; row not imported", br.get("Datum", ""), tab="BodyMetrics")
            bm_bad.append(i)
            continue
        weeks[iso(tt.week_start(d))].append((d, br, i))

    def bopt(v, line, what):
        x = bnum(v, line, what)
        return x if x is not None else ""

    def bnum(v, line, what):
        v = (v or "").strip()
        if not v:
            return None
        try:
            return to_float(v)
        except ValueError:
            flag("other", "review", line, "%s not numeric" % what, v, tab="BodyMetrics")
            return None

    for ws in sorted(weeks):
        items = sorted(weeks[ws], key=lambda x: x[0])
        for d, br, ln in items:
            iso_d = iso(d)
            kg = bnum(br.get("Gewicht_kg"), ln, "Gewicht_kg")
            if kg is not None:
                weighins_total += 1
            waist = bnum(br.get("Taille_cm"), ln, "Taille_cm")
            chest = bnum(br.get("Brust_cm"), ln, "Brust_cm")
            arm = bnum(br.get("Oberarm_cm"), ln, "Oberarm_cm")
            thigh = bnum(br.get("Oberschenkel_cm"), ln, "Oberschenkel_cm")
            note = (br.get("Notiz") or "").strip()
            bm_rows.append({
                "ID": "BM_" + iso_d.replace("-", ""), "Date": iso_d,
                "Weight": kg if kg is not None else "",
                "BodyFat": bopt(br.get("KFA_pct"), ln, "KFA_pct"),
                "Waist": waist if waist is not None else "",
                "Arm": arm if arm is not None else "",
                "Thigh": thigh if thigh is not None else "",
                "Kcal": bopt(br.get("kcal"), ln, "kcal"),
                "Protein": bopt(br.get("Protein_g"), ln, "Protein_g"),
                "Fat": bopt(br.get("Fett_g"), ln, "Fett_g"),
                "Carbs": bopt(br.get("Kohlenhydrate_g"), ln, "Kohlenhydrate_g"),
                "Muscle_Mass": "", "Steps": "",
                "Chest": chest if chest is not None else "", "Note": note, "Sleep": "", "SleepQuality": ""}) # legacy CSV has no sleep columns

    tabs = {"Sets": set_rows, "Sessions": session_rows, "Readiness": readiness_rows, "BodyMetrics": bm_rows,
            "Exercises": ex_rows, "ExerciseMuscle": em_rows, "ExerciseAlias": alias_rows,
            "Gyms": gym_rows, "GymEquipment": gym_equipment_rows(), "Preferences": preference_rows(ex_rows),
            "Principles": seed_rules.principles_from_text(principles_text) if principles_text else [],
            "RuleParams": seed_rules.rule_param_rows()}

    # ---- reconcile
    sess_csv = Counter()
    for rec in recs:
        sess_csv[sess_info[(iso(rec["_date"]), rec["_stype"])]["sid"]] += tt.parse_sets(rec["Sets"]) or 0
    sess_out = Counter()
    for r in set_rows:
        sess_out[r["Session_ID"]] += 1 if r["Granularity"] == "set" else (r["Sets_Count"] or 0)
    set_mismatch = [{"session_id": s, "csv_sets": sess_csv[s], "output_sets": sess_out[s]}
                    for s in sorted(set(sess_csv) | set(sess_out)) if sess_csv[s] != sess_out[s]]

    # volume parity (MIG-13, by natural Fri-Thu week): Python volume() vs fractional sums from the output tabs
    muscles = defaultdict(list)
    for r in em_rows:
        muscles[r["Exercise_ID"]].append((r["Muscle"], 1.0 if r["Role"] == "direct" else 0.5))
    tab_vol = defaultdict(lambda: defaultdict(float))
    for r in set_rows:
        if not r["Date"]:
            continue
        w = iso(tt.week_start(date.fromisoformat(r["Date"])))
        cnt = 1 if r["Granularity"] == "set" else (r["Sets_Count"] or 0)
        for g, f in muscles.get(r["Exercise_ID"], []):
            tab_vol[w][g] += f * cnt
    parity = []
    for w in sorted(tab_vol):
        _, _, py, _, _ = tt.volume(log_rows, date.fromisoformat(w), mapping)
        for g in sorted(set(py) | set(tab_vol[w])):
            if abs(py.get(g, 0) - tab_vol[w].get(g, 0)) > 1e-9:
                parity.append({"week_start": w, "group": g, "python": py.get(g, 0), "tabs": tab_vol[w].get(g, 0)})

    cls_counts = Counter(f["class"] for f in flags)
    sub = Counter()
    for f in flags:
        if f["class"] == "import_flag":
            sub[f["reason"].split(":")[0]] += 1
    reconcile = OrderedDict([
        ("header_ok", header_ok),
        ("log_rows", len(recs)),
        ("counts_per_tab", OrderedDict((t, len(tabs[t])) for t in OUT_TABS)),
        ("sets_per_granularity", dict(Counter(r["Granularity"] for r in set_rows))),
        ("import_flag_classes", dict(sorted(cls_counts.items()))),
        ("import_flag_reasons", dict(sorted(sub.items()))),
        ("legacy_reasons_unflagged", {"plan_range": sum(1 for r in set_rows if r["Granularity"] == "legacy_exercise" and not r["Import_Flag"])}),
        ("flagged_rows", flags),
        ("unmapped", unmapped),
        ("keyword_collisions", collisions),
        ("prefix_mapping_differs", prefix_diffs),
        ("alias_rows_equal_distinct_names", len({a["Alias_Norm"] for a in alias_rows}) == len(alias_rows)
         and set(names) <= {a["Alias_Norm"] for a in alias_rows}),
        ("merges_applied", merge_report),
        ("distinct_normalised_names", len(names)),
        ("set_count_check", {"sessions_checked": len(sess_csv), "mismatches": set_mismatch}),
        ("volume_parity_natural_weeks", {"weeks_checked": len(tab_vol), "mismatches": parity}),
        ("body", {"weigh_ins": weighins_total, "csv_rows_with_weight": sum(1 for b in body_rows if (b.get("Gewicht_kg") or "").strip()),
                  "weeks": len(weeks), "day_rows": len(bm_rows), "unparsed_rows": bm_bad}),
        ("week_assignment", [{"week_start": w, "sessions": week_assignment[w]} for w in sorted(week_assignment)]),
    ])
    return {"tabs": tabs, "reconcile": reconcile, "review_equipment": review, "columns": columns}


# ----------------------------------------------------------------------------- io
REVIEW_COLS = ["Exercise_ID", "Exercise", "Equipment_Type", "Gym_Bound", "Assisted_OK", "Confidence", "Log_Rows", "Reason"]


def write_csv(path, cols, rows):
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(cols)
        for r in rows:
            w.writerow([cell(r.get(c, "")) for c in cols])


def seed_tab_rows(columns):
    """Initial rows of the static seed tabs (MuscleGroups/Config/Cycle) in tabs.json column order."""
    out = {}
    mg = [{"Muscle": m, "Name_DE": n, "Core": "TRUE", "Display_Order": str(i), "Rev": "1"}
          for i, (m, n) in enumerate(MUSCLE_GROUPS_SEED, start=1)]
    out["MuscleGroups"] = (columns["MuscleGroups"], mg)
    cfg = [{"Key": k, "Value": v, "Type": t, "Description": d, "Updated_At": IMPORT_TS, "Rev": "1"}
           for k, v, t, d in CONFIG_SEED]
    out["Config"] = (columns["Config"], cfg)
    cy = [{"Key": k, "Value": v, "Updated_At": IMPORT_TS, "Rev": "1"} for k, v in CYCLE_SEED]
    out["Cycle"] = (columns["Cycle"], cy)
    return out


def write_outputs(result, out):
    out = Path(out)
    out.mkdir(parents=True, exist_ok=True)
    for t in OUT_TABS:
        write_csv(out / (t + ".csv"), result["columns"][t], result["tabs"][t])
    for name, (cols, rows) in seed_tab_rows(result["columns"]).items():
        write_csv(out / (name + ".csv"), cols, rows)
    write_csv(out / "review_equipment.csv", REVIEW_COLS, result["review_equipment"])
    with open(out / "reconcile.json", "w", encoding="utf-8", newline="") as f:
        json.dump(result["reconcile"], f, indent=1, ensure_ascii=False)
        f.write("\n")


def stale_pattern_ids(ex_rows):
    """A6/D115: an id merge/rename must not silently drop the Movement_Pattern attribute."""
    stale = sorted(set(MOVEMENT_PATTERN) - {r["Exercise_ID"] for r in ex_rows})
    if stale:
        raise ValueError("MOVEMENT_PATTERN: not a final Exercise_ID: %s" % ", ".join(stale))


def run(root=ROOT, out=None):
    root = Path(root)
    log_rows = tt.read_log(root / "fixtures" / "legacy-snapshot" / "data" / "training_log.csv")
    with open(root / "fixtures" / "legacy-snapshot" / "data" / "body_metrics.csv", encoding="utf-8", newline="") as f:
        body = list(csv.DictReader(f))
    with open(root / "fixtures" / "legacy-snapshot" / "data" / "exercise_map.csv", encoding="utf-8", newline="") as f:
        mp = list(csv.DictReader(f))
    mpath = root / "migration" / "merges.csv"
    merges = []
    if mpath.exists():
        with open(mpath, encoding="utf-8-sig", newline="") as f:
            merges = list(csv.DictReader(f))
    epath = root / "migration" / "equipment_overrides.csv"
    equipment = {}
    if epath.exists():
        with open(epath, encoding="utf-8-sig", newline="") as f:
            for r in csv.DictReader(f):
                eid = (r.get("Exercise_ID") or "").strip()
                if eid in equipment:
                    raise ValueError("equipment_overrides: duplicate Exercise_ID %r" % eid)
                equipment[eid] = r
    # Principles v1 come from the frozen copy of the signed-off text (CLAUDE.md "Die Prinzipien" as of e016106);
    # CLAUDE.md no longer holds principles 1-6 (moved to docs/coaching_rules.md, db3bb0d).
    cpath = root / "migration" / "sources" / "principles_v1.md"
    if not cpath.exists():
        raise FileNotFoundError("%s missing: Principles v1 cannot be seeded (RuleParams reference them)" % cpath)
    principles_text = cpath.read_text(encoding="utf-8")
    xpath = root / "migration" / "plan_exercises.csv"
    extra = []
    if xpath.exists():
        with open(xpath, encoding="utf-8-sig", newline="") as f:
            extra = [r["Name_Canonical"] for r in csv.DictReader(f) if (r.get("Name_Canonical") or "").strip()]
    result = build(log_rows, body, mp, merges=merges, equipment=equipment, principles_text=principles_text,
                   extra_names=extra)
    stale_pattern_ids(result["tabs"]["Exercises"])  # A6: loud on real data only (small test fixtures legitimately lack these exercises)
    preference_rows(result["tabs"]["Exercises"], require=True)  # loud: an empty rule set would silently disable the planner rule
    write_outputs(result, out or (HERE / "out"))
    return result


def main(argv=None):
    argv = list(sys.argv[1:] if argv is None else argv)
    out = argv[argv.index("--out") + 1] if "--out" in argv else None
    res = run(out=out)
    rc = res["reconcile"]
    print("counts:", json.dumps(rc["counts_per_tab"]))
    print("granularity:", json.dumps(rc["sets_per_granularity"]))
    print("flag classes:", json.dumps(rc["import_flag_classes"]))
    print("unmapped:", len(rc["unmapped"]), "| set-count mismatches:", len(rc["set_count_check"]["mismatches"]),
          "| volume parity mismatches:", len(rc["volume_parity_natural_weeks"]["mismatches"]))
    bad_merges = [k for k, v in rc["merges_applied"].items() if not v["muscles_same_as_target"]]
    if bad_merges:
        print("merges that change the muscle mapping:", bad_merges)
    ok = not (rc["set_count_check"]["mismatches"] or rc["volume_parity_natural_weeks"]["mismatches"] or bad_merges)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
