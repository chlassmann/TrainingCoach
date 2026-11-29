#!/usr/bin/env python3
"""Final catalog: unified internet-standard names, dedup, test-lift removal, migration mapping. Output: Uebungskatalog_final.xlsx"""
import csv, re, os
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

BASE = 'C:/Claude/Private/Training Coach WebApp'
OUT = os.path.join(BASE, 'migration/catalog_review/Uebungskatalog_final_v2.xlsx')

ex = list(csv.DictReader(open(os.path.join(BASE, 'migration/out/Exercises.csv'))))
em = list(csv.DictReader(open(os.path.join(BASE, 'migration/out/ExerciseMuscle.csv'))))
mp = {}
for r in csv.DictReader(open(os.path.join(BASE, 'docs/webapp/handoff/upload/exercises_movement_pattern.tsv')), delimiter='\t'):
    mp[r['Exercise_ID']] = r['Movement_Pattern']
em_by_ex = {}
for r in em:
    em_by_ex.setdefault(r['Exercise_ID'], []).append((r['Muscle'], r['Role']))

# German -> standard English canonical names
DE2EN = {
    'Beinstrecker': 'Leg Extension', 'Beinbeuger': 'Leg Curl', 'Beinpresse': 'Leg Press',
    '45° Beinpresse (Test-Lift)': 'Leg Press 45°', 'Abductors machine': 'Hip Abduction Machine',
    'Adductors machine': 'Hip Adduction Machine', 'Bauchtraining (gym80 3024)': 'Crunch Machine',
    'Kurzhantel-Seitheben hinter dem Körper': 'Leaning-Away Lateral Raise',
    'Lat Covers': 'Lat Pulldown (covers)', 'Schulterdrücken KH': 'Dumbbell Overhead Press',
    'Schulterdrücken (KH)': 'Dumbbell Overhead Press', 'Hammer Strength MTS Bizepsmaschine': 'Hammer Curl Machine',
    'Pectoral Fly (Maschine, Life Fitness)': 'Pec Deck Fly', 'Leg Curl (Technogym, Maschine)': 'Lying Leg Curl',
}
# rows that are NOT real exercises -> drop (mapped to target or removed)
DROP_TO = {
    'EX_45_beinpresse_test_lift': ('EX_leg_press', 'Test-Lift ist keine eigene Uebung'),
    'EX_superset_einarmige_kb_swings_around_the_worlds': ('EX_one_handed_kettlebell_swings', 'Superset-Eintrag, keine Uebung'),
    # manual review column G
    'EX_cable_leg_curl': ('', 'manuell: entfernen'),
    'EX_hamstring_slider_handtuch': ('', 'manuell: entfernen'),
    'EX_sissy_squat': ('', 'manuell: entfernen'),
    'EX_standing_calf_raise': ('', 'manuell: entfernen (Duplikat Wadenheben Maschine)'),
    'EX_farmer_s_walk': ('', 'manuell: entfernen'),
}
# manual review column G: merge targets / keep
REVIEW_MERGE = {
    'EX_beinstrecker': 'EX_leg_extension',
    'EX_cable_lateral_raises': 'EX_cable_lateral_raise',
    'EX_calf_raise_an_der_beinpresse': 'EX_calf_raise_maschine',
    'EX_leg_curls': 'EX_leg_curl',
    'EX_schulterdr_cken_kh_5c59': 'EX_schulterdr_cken_kh',
}
REVIEW_KEEP = {'EX_bulgarian_split_squat_kh'}
# new top60 rows that map onto existing machine exercises instead of new entries
REVIEW_NEW_TO_EXISTING = {
    'EX_hip_abduction': 'EX_abductors_machine',
    'EX_hip_adduction': 'EX_adductors_machine',
}
# variant rows -> generic target (auto: strip parentheses; explicit overrides)
VARIANT_OF = {
    'EX_leg_curl_gleiche_maschine_wie_wk13': 'EX_leg_curls',
    'EX_leg_curl_liegend_ersatz_f_r_sitzend': 'EX_leg_curl_sitzend',
    'EX_leg_curl_liegend_satz_1_3_sitzend_satz_4_5': 'EX_leg_curl_sitzend',
    'EX_leg_curl_technogym_maschine': 'EX_leg_curls',
    'EX_cable_lateral_raises': 'EX_cable_lateral_raise',
    'EX_schulterdr_cken_kh_5c59': 'EX_schulterdr_cken_kh',
    'EX_bulgarian_split_squat_tief_maschine_kh': 'EX_bulgarian_split_squat',
    'EX_bulgarian_split_squat_kh': 'EX_bulgarian_split_squat',
    'EX_calfs_raise_einseitig_2_s_pause_unten_zusatzgewicht': 'EX_calf_raise_maschine',
    'EX_calf_raise_beinpresse_2_s_pause_unten': 'EX_calf_raise_an_der_beinpresse',
    'EX_db_kb_romanian_deadlift_tempo_ab_satz_2': 'EX_romanian_deadlift',
    'EX_romanian_deadlift_einbeinig_leichte_kh': 'EX_romanian_deadlift',
    'EX_romanian_deadlift_lh': 'EX_romanian_deadlift',
    'EX_glute_bridge_einbeinig_fu_erh_ht_kh': 'EX_glute_bridge_einbeinig',
    'EX_split_squat_maschine_tief': 'EX_bulgarian_split_squat',
    'EX_hip_thrust_lh_maschine': 'EX_hip_thrust_lh_maschine',
    'EX_overhead_triceps_extension_kh': 'EX_overhead_dumbbell_triceps_extension',
    'EX_overhead_triceps_extension_einarmig_kh': 'EX_overhead_dumbbell_triceps_extension',
    'EX_unilateral_lat_pulldown_maschine_gewicht_gesamt': 'EX_lat_pulldown',
    'EX_weighted_pull_ups_or_lat_pulldowns': 'EX_lat_pulldown',
    'EX_unilateral_cable_lat_pulldowns': 'EX_lat_pulldown',
    'EX_machine_rows_chest_supported_or_seated': 'EX_t_bar_rows',
    'EX_negative_bench_press_machine': 'EX_chest_press',
    'EX_unilateral_incline_press': 'EX_flat_db_press_chest_press',
    'EX_bauchtraining_gym80_3024': 'EX_bauchtraining_gym80_3024',
    'EX_pull_up': 'EX_pull_up',
}

def base_name(n):
    n = re.sub(r'\(.*?\)', '', n or '').strip()
    n = re.sub(r'\s+', ' ', n)
    return n

def norm_key(n):
    return re.sub(r'[^a-z0-9]+', '', base_name(n).lower())

# group by normalized base name -> pick canonical representative (shortest id, prefer non-variant)
groups = {}
for r in ex:
    groups.setdefault(norm_key(r['Name_Canonical']), []).append(r)

migration = []   # (old_id, old_name, new_id, new_name, action, reason)
final = []       # dict rows
used_ids = set()

def new_id_for(canon_en):
    s = 'EX_' + re.sub(r'[^A-Za-z0-9]+', '_', canon_en).strip('_').lower()[:60]
    i = 2
    while s in used_ids:
        s = 'EX_' + re.sub(r'[^A-Za-z0-9]+', '_', canon_en).strip('_').lower()[:56] + '_' + str(i); i += 1
    used_ids.add(s)
    return s

for key, members in groups.items():
    # explicit drop first
    reps = [m for m in members if m['Exercise_ID'] not in DROP_TO]
    if not reps:
        continue
    # canonical representative: shortest id not in VARIANT_OF / REVIEW_MERGE / REVIEW_KEEP
    rep = sorted(reps, key=lambda m: (m['Exercise_ID'] in VARIANT_OF or m['Exercise_ID'] in REVIEW_MERGE or m['Exercise_ID'] in REVIEW_KEEP, len(m['Exercise_ID'])))[0]
    canon = rep['Name_Canonical']
    de = rep['Name_DE'] or ''
    if canon in DE2EN:
        de = canon; canon = DE2EN[canon]
    elif de and de in DE2EN:
        canon = DE2EN[de]
    exid = rep['Exercise_ID'] if rep['Exercise_ID'] not in VARIANT_OF else new_id_for(canon)
    used_ids.add(exid)
    mus = em_by_ex.get(rep['Exercise_ID'], [])
    final.append({'Exercise_ID': exid, 'Name_Canonical': canon, 'Name_DE': de, 'Equipment_Type': rep['Equipment_Type'],
                  'Movement_Pattern': mp.get(rep['Exercise_ID'], rep['Movement_Pattern'] or ''),
                  'Muscles_direct': ', '.join(m for m, role in mus if role == 'direct'),
                  'Muscles_indirect': ', '.join(m for m, role in mus if role == 'indirect')})
    migration.append((rep['Exercise_ID'], rep['Name_Canonical'], exid, canon, 'KEEP', 'kanonischer Vertreter'))
    for m in members:
        if m['Exercise_ID'] == rep['Exercise_ID']:
            continue
        if m['Exercise_ID'] in REVIEW_KEEP:
            mus = em_by_ex.get(m['Exercise_ID'], [])
            final.append({'Exercise_ID': m['Exercise_ID'], 'Name_Canonical': m['Name_Canonical'], 'Name_DE': m['Name_DE'] or '',
                          'Equipment_Type': m['Equipment_Type'], 'Movement_Pattern': mp.get(m['Exercise_ID'], m['Movement_Pattern'] or ''),
                          'Muscles_direct': ', '.join(x for x, role in mus if role == 'direct'), 'Muscles_indirect': ', '.join(x for x, role in mus if role == 'indirect')})
            used_ids.add(m['Exercise_ID'])
            migration.append((m['Exercise_ID'], m['Name_Canonical'], m['Exercise_ID'], m['Name_Canonical'], 'KEEP', 'manuell (Spalte G): BEHALTEN'))
            continue
        tgt = REVIEW_MERGE.get(m['Exercise_ID']) or VARIANT_OF.get(m['Exercise_ID']) or exid
        reason = 'manuell (Spalte G)' if m['Exercise_ID'] in REVIEW_MERGE else 'Duplette/Variante von ' + rep['Name_Canonical']
        migration.append((m['Exercise_ID'], m['Name_Canonical'], tgt, canon, 'MERGE', reason))
for old, (tgt, reason) in DROP_TO.items():
    nm = next((r['Name_Canonical'] for r in ex if r['Exercise_ID'] == old), old)
    migration.append((old, nm, tgt, '', 'DROP', reason))

# --- top60 additions (internet-standard names), skip if base name already present ---
TOP60 = [
    ('Back Squat', 'Kniebeuge (Langhantel)', 'barbell', 'squat', ['Quads', 'Glutes'], ['Back']),
    ('Front Squat', 'Frontkniebeuge', 'barbell', 'squat', ['Quads'], ['Glutes']),
    ('Goblet Squat', 'Goblet-Kniebeuge', 'kettlebell', 'squat', ['Quads', 'Glutes'], []),
    ('Walking Lunge', 'Ausfallschritt gehend', 'dumbbell', 'lunge', ['Quads', 'Glutes'], []),
    ('Step-up', 'Step-up', 'dumbbell', 'lunge', ['Quads', 'Glutes'], []),
    ('Barbell Hip Thrust', 'Hip Thrust (Langhantel)', 'barbell', 'hinge', ['Glutes'], ['Hamstrings']),
    ('Deadlift', 'Kreuzheben', 'barbell', 'hinge', ['Back', 'Glutes', 'Hamstrings'], []),
    ('Sumo Deadlift', 'Sumo-Kreuzheben', 'barbell', 'hinge', ['Glutes', 'Adductors'], ['Back']),
    ('Good Morning', 'Good Morning', 'barbell', 'hinge', ['Back'], ['Hamstrings']),
    ('Standing Calf Raise', 'Wadenheben stehend', 'machine', 'calf', ['Calves'], []),
    ('Seated Calf Raise', 'Wadenheben sitzend', 'machine', 'calf', ['Calves'], []),
    ('Barbell Bench Press', 'Bankdrücken (Langhantel)', 'barbell', 'horizontal_push', ['Chest'], ['Triceps', 'Front Delts']),
    ('Dumbbell Bench Press', 'Kurzhantel-Bankdrücken', 'dumbbell', 'horizontal_push', ['Chest'], ['Triceps']),
    ('Incline Barbell Press', 'Schrägbankdrücken (Langhantel)', 'barbell', 'horizontal_push', ['Chest'], ['Front Delts', 'Triceps']),
    ('Push-up', 'Liegestütz', 'bodyweight', 'horizontal_push', ['Chest'], ['Triceps', 'Abs']),
    ('Dips', 'Dips', 'bodyweight', 'vertical_push', ['Chest', 'Triceps'], []),
    ('Dumbbell Fly', 'Kurzhantel-Fliegende', 'dumbbell', 'isolated', ['Chest'], []),
    ('Pec Deck', 'Butterfly (Maschine)', 'machine', 'isolated', ['Chest'], []),
    ('Cable Crossover', 'Kabel-Crossover', 'cable', 'isolated', ['Chest'], []),
    ('Barbell Overhead Press', 'Schulterdrücken (Langhantel)', 'barbell', 'vertical_push', ['Front Delts', 'Side Delts'], ['Triceps']),
    ('Arnold Press', 'Arnold Press', 'dumbbell', 'vertical_push', ['Front Delts', 'Side Delts'], ['Triceps']),
    ('Pike Push-up', 'Pike Push-up', 'bodyweight', 'vertical_push', ['Front Delts'], ['Triceps']),
    ('Front Raise', 'Frontheben', 'dumbbell', 'isolated', ['Front Delts'], []),
    ('Shrugs', 'Schulterzucken', 'barbell', 'isolated', ['Back'], []),
    ('Reverse Dumbbell Fly', 'Reverse Flys (Kurzhantel)', 'dumbbell', 'horizontal_pull', ['Rear Delts'], ['Back']),
    ('Bent-Over Barbell Row', 'Langhantelrudern vorgebeugt', 'barbell', 'horizontal_pull', ['Back'], ['Biceps', 'Rear Delts']),
    ('One-Arm Dumbbell Row', 'Einarmiges Kurzhantelrudern', 'dumbbell', 'horizontal_pull', ['Back'], ['Biceps']),
    ('Pull-up', 'Klimmzug', 'bodyweight', 'vertical_pull', ['Back'], ['Biceps']),
    ('Dumbbell Curl', 'Kurzhantel-Bizepscurls', 'dumbbell', 'isolated', ['Biceps'], []),
    ('Preacher Curl', 'Scott-Curls', 'machine', 'isolated', ['Biceps'], []),
    ('Skull Crusher', 'Langhantel-Skullcrusher', 'barbell', 'isolated', ['Triceps'], []),
    ('Plank', 'Plank', 'bodyweight', 'isolated', ['Abs'], []),
    ('Side Plank', 'Side Plank', 'bodyweight', 'isolated', ['Abs'], []),
    ('Crunch', 'Crunches', 'bodyweight', 'isolated', ['Abs'], []),
    ('Hanging Leg Raise', 'Hängendes Beinheben', 'bodyweight', 'isolated', ['Abs'], []),
    ('Russian Twist', 'Russian Twists', 'bodyweight', 'isolated', ['Abs'], []),
    ('Pallof Press', 'Pallof Press', 'cable', 'isolated', ['Abs'], []),
    ("Farmer's Walk", "Farmer's Walk", 'dumbbell', 'carry', ['Back'], ['Abs']),
    ('Hip Abduction', 'Hip Abduction (Maschine)', 'machine', 'isolated', ['Abductors'], []),
    ('Hip Adduction', 'Hip Adduction (Maschine)', 'machine', 'isolated', ['Adductors'], []),
    ('Landmine Press', 'Landmine Press', 'barbell', 'horizontal_push', ['Chest'], ['Front Delts']),
    ('Dumbbell Pullover', 'Pullover (Kurzhantel)', 'dumbbell', 'horizontal_pull', ['Back'], ['Chest']),
]
existing_keys = {norm_key(f['Name_Canonical']) for f in final} | {norm_key(f['Name_DE']) for f in final if f['Name_DE']}
new_rows = []
for (canon, de, eq, pat, direct, indirect) in TOP60:
    if norm_key(canon) in existing_keys:
        continue
    tentative = new_id_for(canon)
    if tentative in REVIEW_NEW_TO_EXISTING:
        migration.append(('', canon + ' (neu)', REVIEW_NEW_TO_EXISTING[tentative], canon, 'MERGE', 'manuell (Spalte G): auf bestehende Maschine mappen'))
        used_ids.discard(tentative)
        continue
    exid = tentative
    new_rows.append({'Exercise_ID': exid, 'Name_Canonical': canon, 'Name_DE': de, 'Equipment_Type': eq,
                     'Movement_Pattern': pat, 'Muscles_direct': ', '.join(direct), 'Muscles_indirect': ', '.join(indirect)})
    migration.append(('', canon + ' (neu)', exid, canon, 'NEW', 'Top-60 Standarduebung'))
final.extend(new_rows)

# --- workbook ---
wb = Workbook()
hdr_fill = PatternFill('solid', fgColor='1F3864'); hdr_font = Font(color='FFFFFF', bold=True)
new_fill = PatternFill('solid', fgColor='FFF2CC'); drop_fill = PatternFill('solid', fgColor='F8CBAD'); merge_fill = PatternFill('solid', fgColor='FCE4D6')

def sheet(ws, headers, rows, widths):
    ws.append(headers)
    for c in ws[1]:
        c.fill = hdr_fill; c.font = hdr_font
    for r in rows: ws.append(r)
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = 'A2'

ws = wb.active; ws.title = 'Exercises_final'
rows = [[f['Exercise_ID'], f['Name_Canonical'], f['Name_DE'], f['Equipment_Type'], f['Movement_Pattern'], 'mapped', f['Muscles_direct'], f['Muscles_indirect']] for f in final]
sheet(ws, ['Exercise_ID', 'Name_Canonical', 'Name_DE', 'Equipment_Type', 'Movement_Pattern', 'Mapping_Status', 'Muscles_direct', 'Muscles_indirect'], rows, [34, 34, 32, 14, 18, 14, 24, 24])
newids = {n['Exercise_ID'] for n in new_rows}
for i, f in enumerate(final, 2):
    if f['Exercise_ID'] in newids:
        for c in ws[i]: c.fill = new_fill

ws = wb.create_sheet('Migration')
mrows = [list(m) for m in migration]
sheet(ws, ['alte_Exercise_ID', 'alter_Name', 'neue_Exercise_ID', 'neuer_Name', 'Aktion', 'Grund'], mrows, [42, 44, 34, 34, 10, 44])
for i, m in enumerate(mrows, 2):
    fill = drop_fill if m[4] == 'DROP' else merge_fill if m[4] == 'MERGE' else new_fill if m[4] == 'NEW' else None
    if fill:
        for c in ws[i]: c.fill = fill

ws = wb.create_sheet('ExerciseMuscle_final')
mrows = []
for f in final:
    for m in f['Muscles_direct'].split(', '):
        if m: mrows.append([f['Exercise_ID'], m, 'direct', '2026-11-28', 1])
    for m in f['Muscles_indirect'].split(', '):
        if m: mrows.append([f['Exercise_ID'], m, 'indirect', '2026-11-28', 1])
sheet(ws, ['Exercise_ID', 'Muscle', 'Role', 'Confirmed_At', 'Rev'], mrows, [40, 18, 12, 22, 8])

ws = wb.create_sheet('ExerciseAlias_final')
seen = set(); arows = []
for (old, oldname, newid, newname, action, reason) in migration:
    if action in ('MERGE', 'DROP') and oldname:
        k = oldname.lower().strip()
        if k in seen: continue
        seen.add(k)
        arows.append([k, newid, 'catalog_review', '2026-11-28', 1])
sheet(ws, ['Alias_Norm', 'Exercise_ID', 'Source', 'Created_At', 'Rev'], arows, [52, 34, 16, 22, 8])

ws = wb.create_sheet('Uebersicht')
n_merge = sum(1 for m in migration if m[4] == 'MERGE'); n_drop = sum(1 for m in migration if m[4] == 'DROP'); n_new = sum(1 for m in migration if m[4] == 'NEW')
for r in [
    ['Katalog final — vereinheitlichte Namen (Internet-Standard), Migration vorbereitet', ''],
    ['Eintraege alt', len(ex)],
    ['Duplikate/Varianten gemerged', n_merge],
    ['Ungueltige Eintraege entfernt (Test-Lift, Superset)', n_drop],
    ['Katalog konsolidiert', len(final) - len(new_rows)],
    ['Neu aus Top-60 (gelb)', len(new_rows)],
    ['Gesamt final', len(final)],
    ['', ''],
    ['Migration', 'Blatt Migration: alte ID -> neue ID; ExerciseAlias_final mappt alte Namen, damit Logs/Plaene weiter zaehlen.'],
]: ws.append(r)
ws.column_dimensions['A'].width = 52; ws.column_dimensions['B'].width = 95
ws['A1'].font = Font(bold=True, size=13)

wb.save(OUT)
print('written', OUT)
print('final', len(final), 'merged', n_merge, 'dropped', n_drop, 'new', len(new_rows))
