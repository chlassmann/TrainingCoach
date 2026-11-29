#!/usr/bin/env python3
"""Build Uebungskatalog_vorschlag.xlsx: merge manufacturer-specific variants, add top-60 standard exercises, muscle mapping."""
import csv, re, os
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment
from openpyxl.utils import get_column_letter

BASE = 'C:/Claude/Private/Training Coach WebApp'
OUT = os.path.join(BASE, 'migration/catalog_review/Uebungskatalog_vorschlag.xlsx')
os.makedirs(os.path.dirname(OUT), exist_ok=True)

ex = list(csv.DictReader(open(os.path.join(BASE, 'migration/out/Exercises.csv'))))
em = list(csv.DictReader(open(os.path.join(BASE, 'migration/out/ExerciseMuscle.csv'))))
al = list(csv.DictReader(open(os.path.join(BASE, 'migration/out/ExerciseAlias.csv'))))
mp = {}
for r in csv.DictReader(open(os.path.join(BASE, 'docs/webapp/handoff/upload/exercises_movement_pattern.tsv')), delimiter='\t'):
    mp[r['Exercise_ID']] = r['Movement_Pattern']

em_by_ex = {}
for r in em:
    em_by_ex.setdefault(r['Exercise_ID'], []).append((r['Muscle'], r['Role']))

MANUF = ['technogym', 'life fitness', 'gym80', 'hammer strength', 'mts', 'test-lift', 'gleiche maschine', 'ersatz f', 'tempo ab satz', '2 s pause', 'satz 1-3', 'tief, maschine', 'fu erh', 'pulter', 'pullover']
def generic_target(r):
    n = (r['Name_Canonical'] or '').lower()
    if any(m in n for m in MANUF):
        base = re.sub(r'\(.*?\)', '', r['Name_Canonical']).strip()
        for c in ex:
            if c['Exercise_ID'] == r['Exercise_ID']:
                continue
            cb = re.sub(r'\(.*?\)', '', c['Name_Canonical']).strip().lower()
            if cb == base.lower() and not any(m in (c['Name_Canonical'] or '').lower() for m in MANUF):
                return c['Exercise_ID']
        return 'KEEP_AS_GENERIC'
    return None

DUP_PAIRS = [
    ('EX_cable_lateral_raise', 'EX_cable_lateral_raises'),
    ('EX_schulterdr_cken_kh', 'EX_schulterdr_cken_kh_5c59'),
]
dup_map = {}
for a, b in DUP_PAIRS:
    keep, drop = (a, b) if len(a) <= len(b) else (b, a)
    dup_map[drop] = keep

TOP60 = [
    ('Kniebeuge (Langhantel)', 'Back Squat', 'barbell', 'squat', ['Quads', 'Glutes'], ['Back']),
    ('Frontkniebeuge', 'Front Squat', 'barbell', 'squat', ['Quads'], ['Glutes']),
    ('Goblet-Kniebeuge', 'Goblet Squat', 'kettlebell', 'squat', ['Quads', 'Glutes'], []),
    ('Ausfallschritt gehend', 'Walking Lunge', 'dumbbell', 'lunge', ['Quads', 'Glutes'], []),
    ('Step-up', 'Step-up', 'dumbbell', 'lunge', ['Quads', 'Glutes'], []),
    ('Hip Thrust (Langhantel)', 'Barbell Hip Thrust', 'barbell', 'hinge', ['Glutes'], ['Hamstrings']),
    ('Kreuzheben', 'Deadlift', 'barbell', 'hinge', ['Back', 'Glutes', 'Hamstrings'], []),
    ('Sumo-Kreuzheben', 'Sumo Deadlift', 'barbell', 'hinge', ['Glutes', 'Adductors'], ['Back']),
    ('Good Morning', 'Good Morning', 'barbell', 'hinge', ['Back'], ['Hamstrings']),
    ('Wadenheben stehend', 'Standing Calf Raise', 'machine', 'calf', ['Calves'], []),
    ('Wadenheben sitzend', 'Seated Calf Raise', 'machine', 'calf', ['Calves'], []),
    ('Bankdrücken (Langhantel)', 'Barbell Bench Press', 'barbell', 'horizontal_push', ['Chest'], ['Triceps', 'Front Delts']),
    ('Kurzhantel-Bankdrücken', 'Dumbbell Bench Press', 'dumbbell', 'horizontal_push', ['Chest'], ['Triceps']),
    ('Schrägbankdrücken (Langhantel)', 'Incline Barbell Press', 'barbell', 'horizontal_push', ['Chest'], ['Front Delts', 'Triceps']),
    ('Liegestütz', 'Push-up', 'bodyweight', 'horizontal_push', ['Chest'], ['Triceps', 'Abs']),
    ('Dips', 'Dips', 'bodyweight', 'vertical_push', ['Chest', 'Triceps'], []),
    ('Kurzhantel-Fliegende', 'Dumbbell Fly', 'dumbbell', 'isolated', ['Chest'], []),
    ('Butterfly (Maschine)', 'Pec Deck', 'machine', 'isolated', ['Chest'], []),
    ('Kabel-Crossover', 'Cable Crossover', 'cable', 'isolated', ['Chest'], []),
    ('Schulterdrücken (Langhantel)', 'Barbell Overhead Press', 'barbell', 'vertical_push', ['Front Delts', 'Side Delts'], ['Triceps']),
    ('Arnold Press', 'Arnold Press', 'dumbbell', 'vertical_push', ['Front Delts', 'Side Delts'], ['Triceps']),
    ('Pike Push-up', 'Pike Push-up', 'bodyweight', 'vertical_push', ['Front Delts'], ['Triceps']),
    ('Seitheben (Kurzhantel)', 'Dumbbell Lateral Raise', 'dumbbell', 'isolated', ['Side Delts'], []),
    ('Frontheben', 'Front Raise', 'dumbbell', 'isolated', ['Front Delts'], []),
    ('Schulterzucken', 'Shrugs', 'barbell', 'isolated', ['Back'], []),
    ('Reverse Flys (Kurzhantel)', 'Reverse Dumbbell Fly', 'dumbbell', 'horizontal_pull', ['Rear Delts'], ['Back']),
    ('Langhantelrudern vorgebeugt', 'Bent-Over Barbell Row', 'barbell', 'horizontal_pull', ['Back'], ['Biceps', 'Rear Delts']),
    ('Einarmiges Kurzhantelrudern', 'One-Arm Dumbbell Row', 'dumbbell', 'horizontal_pull', ['Back'], ['Biceps']),
    ('Klimmzug', 'Pull-up', 'bodyweight', 'vertical_pull', ['Back'], ['Biceps']),
    ('Kurzhantel-Bizepscurls', 'Dumbbell Curl', 'dumbbell', 'isolated', ['Biceps'], []),
    ('Scott-Curls', 'Preacher Curl', 'machine', 'isolated', ['Biceps'], []),
    ('Langhantel-Skullcrusher', 'Skull Crusher', 'barbell', 'isolated', ['Triceps'], []),
    ('Plank', 'Plank', 'bodyweight', 'isolated', ['Abs'], []),
    ('Side Plank', 'Side Plank', 'bodyweight', 'isolated', ['Abs'], []),
    ('Crunches', 'Crunch', 'bodyweight', 'isolated', ['Abs'], []),
    ('Hängendes Beinheben', 'Hanging Leg Raise', 'bodyweight', 'isolated', ['Abs'], []),
    ('Russian Twists', 'Russian Twist', 'bodyweight', 'isolated', ['Abs'], []),
    ('Pallof Press', 'Pallof Press', 'cable', 'isolated', ['Abs'], []),
    ("Farmer's Walk", "Farmer's Walk", 'dumbbell', 'carry', ['Back'], ['Abs']),
    ('Hip Abduction (Maschine)', 'Hip Abduction', 'machine', 'isolated', ['Abductors'], []),
    ('Hip Adduction (Maschine)', 'Hip Adduction', 'machine', 'isolated', ['Adductors'], []),
    ('Landmine Press', 'Landmine Press', 'barbell', 'horizontal_push', ['Chest'], ['Front Delts']),
    ('Pullover (Kurzhantel)', 'Dumbbell Pullover', 'dumbbell', 'horizontal_pull', ['Back'], ['Chest']),
]

existing_names = {re.sub(r'\s+', ' ', (r['Name_Canonical'] or '')).strip().lower() for r in ex}
existing_de = {re.sub(r'\s+', ' ', (r['Name_DE'] or '')).strip().lower() for r in ex if r['Name_DE']}

def slug(s):
    s = re.sub(r'[^A-Za-z0-9]+', '_', s).strip('_').lower()
    return 'EX_' + s[:60]

new_exercises = []
for (de, canon, eq, pat, direct, indirect) in TOP60:
    key = re.sub(r'\s+', ' ', canon).strip().lower()
    if key in existing_names or key in existing_de:
        continue
    exid = slug(canon)
    i = 2
    while any(r['Exercise_ID'] == exid for r in ex) or any(n[0] == exid for n in new_exercises):
        exid = slug(canon) + '_' + str(i); i += 1
    new_exercises.append((exid, de, canon, eq, pat, direct, indirect))

wb = Workbook()
hdr_fill = PatternFill('solid', fgColor='1F3864'); hdr_font = Font(color='FFFFFF', bold=True)
new_fill = PatternFill('solid', fgColor='FFF2CC'); merge_fill = PatternFill('solid', fgColor='FCE4D6')

def sheet(ws, headers, rows, widths=None):
    ws.append(headers)
    for c in ws[1]:
        c.fill = hdr_fill; c.font = hdr_font; c.alignment = Alignment(vertical='center')
    for r in rows:
        ws.append(r)
    for i, w in enumerate(widths or [18] * len(headers), 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    ws.freeze_panes = 'A2'

ws = wb.active; ws.title = 'Exercises'
headers = ['Exercise_ID', 'Name_Canonical', 'Name_DE', 'Equipment_Type', 'Movement_Pattern', 'Mapping_Status', 'Muscles_direct', 'Muscles_indirect', 'Aktion']
rows = []
merged_away = set(dup_map) | {r['Exercise_ID'] for r in ex if generic_target(r) not in (None, 'KEEP_AS_GENERIC')}
for r in ex:
    if r['Exercise_ID'] in merged_away:
        continue
    mus = em_by_ex.get(r['Exercise_ID'], [])
    rows.append([r['Exercise_ID'], r['Name_Canonical'], r['Name_DE'], r['Equipment_Type'], mp.get(r['Exercise_ID'], r['Movement_Pattern'] or ''), r['Mapping_Status'],
                 ', '.join(m for m, role in mus if role == 'direct'), ', '.join(m for m, role in mus if role == 'indirect'), 'bestehend'])
for (exid, de, canon, eq, pat, direct, indirect) in new_exercises:
    rows.append([exid, canon, de, eq, pat, 'mapped', ', '.join(direct), ', '.join(indirect), 'NEU aus Top60'])
sheet(ws, headers, rows, [34, 38, 34, 14, 18, 14, 22, 22, 16])
for i, r in enumerate(rows, 2):
    if r[8].startswith('NEU'):
        for c in ws[i]: c.fill = new_fill

ws = wb.create_sheet('Merge-Vorschlaege')
mrows = []
for r in ex:
    t = generic_target(r)
    if t and t != 'KEEP_AS_GENERIC':
        mrows.append([r['Exercise_ID'], r['Name_Canonical'], t, 'herstellerspezifisch -> generisch', 'MERGE'])
    elif t == 'KEEP_AS_GENERIC':
        mrows.append([r['Exercise_ID'], r['Name_Canonical'], '', 'herstellerspezifisch, keine generische Basis -> eigene generische Uebung', 'ALS_GENERISCH'])
for drop, keep in dup_map.items():
    nm = next((r['Name_Canonical'] for r in ex if r['Exercise_ID'] == drop), drop)
    mrows.append([drop, nm, keep, 'Dublette (Name identisch)', 'MERGE'])
sheet(ws, ['Exercise_ID_alt', 'Name_alt', 'Exercise_ID_neu', 'Grund', 'Aktion'], mrows, [40, 44, 34, 44, 16])
for i in range(2, len(mrows) + 2):
    for c in ws[i]: c.fill = merge_fill

ws = wb.create_sheet('ExerciseMuscle_neu')
mrows = []
for (exid, de, canon, eq, pat, direct, indirect) in new_exercises:
    for m in direct:
        mrows.append([exid, m, 'direct', '2026-11-28', 1])
    for m in indirect:
        mrows.append([exid, m, 'indirect', '2026-11-28', 1])
sheet(ws, ['Exercise_ID', 'Muscle', 'Role', 'Confirmed_At', 'Rev'], mrows, [40, 18, 12, 22, 8])

ws = wb.create_sheet('ExerciseAlias_neu')
arows = []
for r in ex:
    t = generic_target(r)
    if t and t != 'KEEP_AS_GENERIC':
        arows.append([(r['Name_Canonical'] or '').lower().strip(), t, 'catalog_review', '2026-11-28', 1])
for drop, keep in dup_map.items():
    nm = next((r['Name_Canonical'] for r in ex if r['Exercise_ID'] == drop), drop)
    arows.append([nm.lower().strip(), keep, 'catalog_review', '2026-11-28', 1])
sheet(ws, ['Alias_Norm', 'Exercise_ID', 'Source', 'Created_At', 'Rev'], arows, [50, 34, 16, 22, 8])

ws = wb.create_sheet('Uebersicht')
srows = [
    ['Katalog Ueberarbeitung — Vorschlag zur Pruefung vor dem Load', ''],
    ['Bestehende Uebungen', len(ex)],
    ['Davon herstellerspezifisch/Dubletten (Merge-Vorschlag)', len(merged_away)],
    ['Konsolidierter Katalog', len(ex) - len(merged_away)],
    ['Neue Uebungen aus Top-60-Recherche', len(new_exercises)],
    ['Gesamt neu', len(ex) - len(merged_away) + len(new_exercises)],
    ['', ''],
    ['Hinweis', 'Gelb = neue Uebung aus Top60; Merge-Vorschlaege als Alias, damit bestehende Logs/Planungen weiter zaehlen.'],
]
for r in srows: ws.append(r)
ws.column_dimensions['A'].width = 55; ws.column_dimensions['B'].width = 90
ws['A1'].font = Font(bold=True, size=13)

wb.save(OUT)
print('written', OUT)
print('existing', len(ex), 'merged', len(merged_away), 'new', len(new_exercises), 'total', len(ex) - len(merged_away) + len(new_exercises))
for n in new_exercises: print(' NEU', n[0], '|', n[1])
