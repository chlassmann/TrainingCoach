"""Deterministische Helfer für data/training_log.csv (nur Python-Standardbibliothek).

Befehle:
  validate                    Log prüfen (Spaltenzahl, Duplikate, Sets, Datum, Week-Format)
  append <tabelle.md|->       Markdown-Log-Tabelle korrekt gequotet anhängen (Duplikate werden übersprungen)
  correct <tabelle.md|->      Vorhandene Logzeilen (Match: Datum + Übung) mit der Tabelle überschreiben; nachträgliche Korrektur
  delete <TT.MM.JJJJ> <übung> Genau eine Logzeile (Datum + exakter Übungsname) entfernen
  volume [TT.MM.JJJJ]         Fraktionale Sätze je Muskelgruppe für die Trainingswoche (Fr–Do) des Datums
  last <übung> [--gym NAME] [-n N]   Letzte Ausführungen einer Übung (Teilstring, case-insensitive)
  unmapped                    Übungen im Log ohne Treffer in data/exercise_map.csv
  bodycheck [TT.MM.JJJJ]      Wöchentliches Körperdaten-Paket (fällig samstags): Alter des letzten Gewichts, Wochenmittel, Trend
  horizon [TT.MM.JJJJ] [--weeks N] [--out DATEI] [--force]   HorizonTargets-Zeilen (Sätze je Muskelgruppe und Session) für die Web-App aus dem Log ableiten

Aufruf aus dem Repo-Root: python -I tools/training_tools.py <befehl> ...
"""
import argparse
import csv
import io
import re
import sys
from collections import defaultdict
from datetime import date, datetime, timedelta
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LOG = ROOT / "data" / "training_log.csv"
MAP = ROOT / "data" / "exercise_map.csv"
BODY = ROOT / "data" / "body_metrics.csv"
HORIZON_OUT = ROOT / "data" / "horizon_targets.csv"
HORIZON_COLUMNS = ["Week_Start", "Session_Type", "Muscle", "Target_Sets", "Notes", "Rev"]
HORIZON_TYPES = ["Pull", "Push", "LegsA", "Upper", "FullBody"]  # "Other" (Kurzeinheiten) gehört nicht zum Wochenausblick
CAPPED = {"Calves"}  # Wochen-Cap unter dem Korridor (8): wird nie hochgerampt
BODY_DUE_WEEKDAY = 5  # Samstag (Nutzer 11.11.2026): Wochenpaket immer samstags fällig
MIN_WEIGHTS = 3

COLUMNS = ["Week", "Day", "Training_Phase", "Session_Type", "Exercise", "Sets", "Reps", "Weight",
           "Intensity", "Rest_Period", "Notes", "RPE", "Datum", "Gym", "New_Device", "Session_Min",
           "Readiness"]
CORE = ["Chest", "Back", "Side Delts", "Rear Delts", "Biceps", "Triceps", "Quads", "Hamstrings",
        "Glutes", "Calves"]
INFO = ["Front Delts", "Adductors", "Abductors", "Abs"]
TARGET, ACCEPT, SESSION_CAP = (12, 16), (10, 20), 11
# Felder, die zur Identität einer Logzeile gehören (Duplikat = alle gleich)
IDENTITY = ["Datum", "Session_Type", "Exercise", "Sets", "Reps", "Weight"]

# Freihantel-Übungen (Kurz-/Langhantel): Last gymübergreifend vergleichbar (Nutzerregel 28.10.2026); Maschinen-/Kabelvarianten nie
FREE_WEIGHT_RE = re.compile(r"\b(KH|DB|LH|Kurzhantel\w*|dumbbell\w*|Langhantel\w*|barbell\w*)", re.I)
GYM_BOUND_RE = re.compile(r"maschine|machine|kabel|cable", re.I)

SETS_RE = re.compile(r"^\d+(-\d+)?$")
WEEK_RE = re.compile(r"^\d+\.0$")


def read_log(path=LOG):
    with open(path, encoding="utf-8", newline="") as f:
        return list(csv.reader(f))


def parse_date(s):
    return datetime.strptime(s.strip(), "%d.%m.%Y").date()


def week_start(d):
    """Freitag der Trainingswoche (Fr–Do), in der d liegt."""
    return d - timedelta(days=(d.weekday() - 4) % 7)


def parse_sets(s):
    """'3' -> 3, '3-4' -> 3 (konservativ untere Grenze). Ungültig -> None."""
    s = s.strip()
    if not SETS_RE.match(s):
        return None
    return int(s.split("-")[0])


def load_map(path=MAP):
    with open(path, encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    split = lambda v: [m.strip() for m in v.split(";") if m.strip()]
    return [(r["keyword"].lower(), split(r["direct"]), split(r["indirect"])) for r in rows]


def match_exercise(name, mapping):
    """Erster Keyword-Treffer gewinnt (Reihenfolge in exercise_map.csv ist bedeutsam)."""
    low = name.lower()
    for kw, direct, indirect in mapping:
        if kw in low:
            return direct, indirect
    return None


def validate(rows):
    """Liefert Liste von Problemen (leer = ok)."""
    problems = []
    if not rows or rows[0] != COLUMNS:
        return [f"Header weicht ab: {rows[0] if rows else '<leer>'}"]
    seen = {}
    for i, r in enumerate(rows[1:], start=2):
        if len(r) != len(COLUMNS):
            problems.append(f"Zeile {i}: {len(r)} statt {len(COLUMNS)} Felder (ungequotetes Komma?)")
            continue
        rec = dict(zip(COLUMNS, r))
        if parse_sets(rec["Sets"]) is None:
            problems.append(f"Zeile {i}: Sets '{rec['Sets']}' nicht numerisch")
        try:
            parse_date(rec["Datum"])
        except ValueError:
            problems.append(f"Zeile {i}: Datum '{rec['Datum']}' nicht TT.MM.JJJJ")
        if not WEEK_RE.match(rec["Week"]):
            problems.append(f"Zeile {i}: Week '{rec['Week']}' nicht im Format n.0")
        key = tuple(r)
        if key in seen:
            problems.append(f"Zeile {i}: exaktes Duplikat von Zeile {seen[key]}")
        else:
            seen[key] = i
    return problems


WARN_FROM = date(2026, 11, 12)  # Warnungen 12/18 gelten ab hier (Bestand 07.-11.11.: 7 New_Device-Zeilen ohne Notes-Hinweis, siehe reports/pitfall-guards.md)
CALIBRATION_HINT_RE = re.compile(r"kalibr|progressionsbasis|neu(?:es|e|er)?\s+ger|keine\s+(?:vor)?historie", re.I)


def log_warnings(rows, since=WARN_FROM):
    """Nicht-fatale Hinweise (Pitfalls 'Kalibrierung nicht markiert', 'Training_Phase mit Block-Woche verwechselt').

    Nur Zeilen ab `since`; rows = Header + Zeilen (Dateireihenfolge = Chronologie).
    - New_Device = ja ohne Hinweis in Notes (Kalibrierung / keine Progressionsbasis).
    - Training_Phase wechselt gegenüber der Vorzeile (typisch: Block-Woche statt `Block 1` eingetragen).
    """
    warnings = []
    prev_phase = None
    for i, r in enumerate(rows[1:], start=2):
        if len(r) != len(COLUMNS):
            continue
        rec = dict(zip(COLUMNS, r))
        try:
            day = parse_date(rec["Datum"])
        except ValueError:
            continue
        phase = rec["Training_Phase"].strip()
        if day >= since:
            if rec["New_Device"].strip().lower() == "ja" and not CALIBRATION_HINT_RE.search(rec["Notes"]):
                warnings.append(f"Zeile {i}: {rec['Datum']} {rec['Exercise']}: New_Device = ja ohne Kalibrierungs-Hinweis in Notes "
                                "(Progressionsbasis ja/nein vermerken)")
            if prev_phase is not None and phase != prev_phase:
                warnings.append(f"Zeile {i}: {rec['Datum']} {rec['Exercise']}: Training_Phase '{phase}' weicht von der Vorzeile "
                                f"'{prev_phase}' ab (Block-Woche statt Block eingetragen? Gegen current_cycle.md prüfen; Deload/neuer Block ist ok)")
        prev_phase = phase
    return warnings


def refuse_chat_export(source):
    """Pitfall 'Chat-Exporte im Inbox-Ordner': *_chat_export.md ist kein Log (erste Tabelle = Plantabelle)."""
    if source != "-" and Path(source).name.lower().endswith("_chat_export.md"):
        raise ValueError(f"{Path(source).name} ist ein Chat-Export, kein Log: nicht per append/correct einlesen, "
                         "unverändert nach data/inbox/processed/ verschieben")


def parse_markdown_table(text):
    """Erste Markdown-Tabelle -> Liste von Dicts (Header aus der ersten Tabellenzeile).

    Weitere Tabellen im Text (z. B. Volumen-Zusammenfassung des mobilen Exports) werden ignoriert."""
    lines = []
    for l in text.splitlines():
        l = l.strip()
        if l.startswith("|"):
            lines.append(l)
        elif lines:
            break  # erste Tabelle zu Ende
    if len(lines) < 2:
        raise ValueError("keine Markdown-Tabelle gefunden")
    cells = lambda l: [c.strip() for c in l.strip().strip("|").split("|")]
    header = cells(lines[0])
    out = []
    for l in lines[1:]:
        c = cells(l)
        if all(set(x) <= set("-: ") for x in c):
            continue  # Trennzeile |---|
        if len(c) != len(header):
            raise ValueError(f"Zeile hat {len(c)} statt {len(header)} Zellen: {l}")
        out.append(dict(zip(header, c)))
    return out


def normalize(rec):
    row = {c: rec.get(c, "").strip() for c in COLUMNS}
    unknown = set(rec) - set(COLUMNS)
    if unknown:
        raise ValueError(f"unbekannte Spalten: {sorted(unknown)}")
    if re.fullmatch(r"\d+", row["Week"]):
        row["Week"] = row["Week"] + ".0"
    if parse_sets(row["Sets"]) is None:
        raise ValueError(f"{row['Exercise']}: Sets '{row['Sets']}' muss eine Zahl sein "
                         "(Top-Set/Back-off gehört in Notes)")
    parse_date(row["Datum"])
    return row


def append(records, path=LOG):
    """Hängt Records an; überspringt exakte Duplikate. Gibt (angehängt, übersprungen, warnungen) zurück."""
    rows = read_log(path)
    problems = validate(rows)
    if problems:
        raise ValueError("Log ist vor dem Anhängen inkonsistent:\n" + "\n".join(problems))
    existing = [dict(zip(COLUMNS, r)) for r in rows[1:]]
    ident = {tuple(e[k] for k in IDENTITY) for e in existing}
    by_day_ex = {(e["Datum"], e["Exercise"]) for e in existing}
    new, skipped, warnings = [], [], []
    for rec in records:
        row = normalize(rec)
        key = tuple(row[k] for k in IDENTITY)
        if key in ident:
            skipped.append(row["Exercise"])
            continue
        if (row["Datum"], row["Exercise"]) in by_day_ex:
            warnings.append(f"{row['Datum']} {row['Exercise']}: Übung an diesem Tag schon geloggt "
                            "(andere Werte) — angehängt, bitte prüfen, ob gewollt")
        ident.add(key)
        new.append([row[c] for c in COLUMNS])
    if new:
        raw = path.read_bytes()
        buf = io.StringIO()
        csv.writer(buf, lineterminator="\n").writerows(new)
        with open(path, "a", encoding="utf-8", newline="") as f:
            if raw and not raw.endswith(b"\n"):
                f.write("\n")
            f.write(buf.getvalue())
    return len(new), skipped, warnings


def _write_log(rows, path):
    """Schreibt das Log atomar (Temp-Datei + replace) mit gequoteten Feldern.

    Unveränderte Zeilen behalten ihre Originalzeile samt Zeilenende (das Log mischt LF/CRLF; sonst würde jede
    Korrektur die ganze Datei im Diff umschreiben). Nur neue/geänderte Zeilen werden mit LF geschrieben."""
    import difflib
    old_rows = read_log(path)
    with open(path, encoding="utf-8", newline="") as f:
        raw = f.read().splitlines(keepends=True)
    keep = len(raw) == len(old_rows)
    out = []
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=[tuple(r) for r in old_rows], b=[tuple(r) for r in rows], autojunk=False).get_opcodes():
        if tag == "equal" and keep:
            out.extend(raw[i1:i2])
        elif tag in ("replace", "insert", "equal"):
            buf = io.StringIO()
            csv.writer(buf, lineterminator="\n").writerows(rows[j1:j2])
            out.append(buf.getvalue())
    tmp = path.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8", newline="") as f:
        f.write("".join(out))
    tmp.replace(path)


def _find(rows, datum, exercise):
    return [i for i, r in enumerate(rows) if i > 0 and len(r) == len(COLUMNS)
            and r[COLUMNS.index("Datum")] == datum and r[COLUMNS.index("Exercise")] == exercise]


def correct(records, path=LOG):
    """Überschreibt je Record die Zeile mit gleichem Datum + Übung (genau ein Treffer nötig).

    Alles oder nichts: bei Fehler (kein/mehrdeutiger Treffer, Log danach inkonsistent) bleibt das Log unverändert.
    Gibt Liste der korrigierten (Datum, Übung) zurück."""
    rows = read_log(path)
    problems = validate(rows)
    if problems:
        raise ValueError("Log ist vor der Korrektur inkonsistent:\n" + "\n".join(problems))
    done = []
    for rec in records:
        row = normalize(rec)
        hits = _find(rows, row["Datum"], row["Exercise"])
        if not hits:
            raise ValueError(f"{row['Datum']} {row['Exercise']}: keine Zeile gefunden (Neuanlage: append)")
        if len(hits) > 1:
            raise ValueError(f"{row['Datum']} {row['Exercise']}: {len(hits)} Zeilen, Korrektur mehrdeutig")
        if (row["Datum"], row["Exercise"]) in done:
            raise ValueError(f"{row['Datum']} {row['Exercise']}: mehrfach in der Korrekturtabelle")
        rows[hits[0]] = [row[c] for c in COLUMNS]
        done.append((row["Datum"], row["Exercise"]))
    problems = validate(rows)
    if problems:
        raise ValueError("Korrektur ergäbe inkonsistentes Log:\n" + "\n".join(problems))
    _write_log(rows, path)
    return done


def delete(datum, exercise, path=LOG):
    """Entfernt genau eine Zeile (Datum + exakter Übungsname)."""
    parse_date(datum)
    rows = read_log(path)
    hits = _find(rows, datum, exercise)
    if len(hits) != 1:
        raise ValueError(f"{datum} {exercise}: {len(hits)} Treffer, erwartet genau 1")
    del rows[hits[0]]
    _write_log(rows, path)


HARD_RIR_MAX = 4  # muscle_map.md Zählregel: harter Satz = Arbeitssatz mit <= 4 RIR


def hard_sets(sets, intensity):
    """Harte Sätze (K1): Sätze mit RIR > 4 zählen nicht. Pro-Satz-RIR steht in Intensity als
    'RIR 2;1;RIR 6' (Bereich '4-6' -> untere Grenze). Kein RIR-Format (leer, '-', Prozent) oder
    weniger RIR-Werte als Sätze: übrige Sätze zählen als hart (Altzeilen)."""
    m = re.match(r"\s*RIR(.*)$", intensity or "", re.I)
    if not m:
        return sets
    soft = 0
    for part in m.group(1).split(";")[:sets]:
        v = re.search(r"\d+", part)
        if v and int(v.group()) > HARD_RIR_MAX:
            soft += 1
    return sets - soft


def volume(rows, ref, mapping):
    """Fraktionale Sätze je Gruppe für die Woche von ref, plus Session-Cap-Verstöße und Unmapped."""
    start = week_start(ref)
    end = start + timedelta(days=6)
    week = defaultdict(float)
    per_session = defaultdict(lambda: defaultdict(float))
    unmapped = set()
    for r in rows[1:]:
        rec = dict(zip(COLUMNS, r))
        d = parse_date(rec["Datum"])
        if not (start <= d <= end):
            continue
        n = hard_sets(parse_sets(rec["Sets"]) or 0, rec["Intensity"])
        m = match_exercise(rec["Exercise"], mapping)
        if m is None:
            unmapped.add(rec["Exercise"])
            continue
        direct, indirect = m
        for g in direct:
            week[g] += n
            per_session[rec["Datum"]][g] += n
        for g in indirect:
            week[g] += 0.5 * n
            per_session[rec["Datum"]][g] += 0.5 * n
    over_cap = [(day, g, v) for day, gs in per_session.items() for g, v in gs.items()
                if g in CORE and v > SESSION_CAP]
    return start, end, dict(week), over_cap, sorted(unmapped)


def bodycheck(path=BODY, today=None):
    """Prüft das wöchentliche Körperdaten-Paket. Liefert (Textzeilen, veraltet:bool).
    Trend: Mittel der letzten 7 Tage bis zur letzten Messung vs. die 7 Tage davor, nur mit >= MIN_WEIGHTS Werten je Fenster."""
    today = today or date.today()
    def num(v):
        try:
            return float((v or "").strip().replace(",", "."))
        except ValueError:
            return None
    weights, skipped = [], 0
    days = {}  # D120: Datum -> Spalten mit Wert (Tageswerte je Trainingswoche Fr-Do); neue Spalten sind optional
    latest = {}  # Spalte -> (Datum, Wert) des neuesten Werts (KFA, Brust)
    with open(path, encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            try:
                d, w = parse_date(r.get("Datum") or ""), num(r.get("Gewicht_kg"))
            except ValueError:
                skipped += 1
                continue
            if w is not None and d <= today:
                weights.append((d, w))
            if d <= today:
                for col in BODY_DAY_COLS:
                    v = num(r.get(col))
                    if v is not None:
                        days.setdefault(d, set()).add(col)
                        if col not in latest or d >= latest[col][0]:
                            latest[col] = (d, v)
    weights.sort()
    note = [f"Hinweis: {skipped} Zeile(n) mit ungültigem Datum übersprungen."] if skipped else []
    if not weights:
        return ["Keine Gewichtsdaten vorhanden."] + note, True
    last = weights[-1][0]
    age = (today - last).days
    due = today - timedelta(days=(today.weekday() - BODY_DUE_WEEKDAY) % 7)  # letzter Samstag <= heute
    stale = last < due - timedelta(days=1)  # Gewichte bis Freitag vor dem Samstag gehören zum Paket
    lines = [f"Letztes Gewicht: {last:%d.%m.%Y} (vor {age} Tagen)"
             + (f" — Körperdaten der Woche (fällig samstags, zuletzt {due:%d.%m.}) fehlen: Tageswerte Gewicht, KFA, kcal/Makros und Umfänge erfragen" if stale else "")]
    window = lambda lo, hi: [w for d, w in weights if lo <= (last - d).days <= hi]
    cur, prev = window(0, 6), window(7, 13)
    if len(cur) >= MIN_WEIGHTS and len(prev) >= MIN_WEIGHTS:
        a, b = sum(cur) / len(cur), sum(prev) / len(prev)
        lines.append(f"Wochenmittel (7 Tage bis {last:%d.%m.}, n={len(cur)}): {fmt(round(a, 2))} kg vs. Vorwoche "
                     f"{fmt(round(b, 2))} kg (n={len(prev)}; {fmt(round((a - b) / b * 100, 2))} %; Ziel +0,25–0,5 %/Woche)")
    else:
        lines.append(f"Kein Wochenvergleich möglich (je Woche >= {MIN_WEIGHTS} Morgengewichte nötig, "
                     f"vorhanden: {len(cur)} / {len(prev)}).")
    lines += body_day_lines(days, latest, today)
    return lines + note, stale


BODY_DAY_COLS = ("Gewicht_kg", "kcal", "Protein_g", "Kohlenhydrate_g", "Fett_g", "KFA_pct", "Brust_cm")


def body_day_lines(days, latest, today):
    """Tageswerte-Abdeckung der laufenden und der letzten Trainingswoche (Fr-Do) plus neueste KFA/Brust (D120)."""
    out = []
    cur = week_start(today)
    for label, ws in (("Woche ab", cur), ("Letzte Woche (ab", cur - timedelta(days=7))):
        win = [cols for d, cols in days.items() if ws <= d < ws + timedelta(days=7)]
        if not win and ws != cur:
            continue
        n = lambda *c: sum(1 for cols in win if any(x in cols for x in c))
        head = f"{label} {ws:%d.%m.}" + (")" if "(" in label else "")
        out.append(f"{head}: Gewicht {n('Gewicht_kg')}/7, kcal {n('kcal')}/7, Makros {n('Protein_g', 'Kohlenhydrate_g', 'Fett_g')}/7, KFA {n('KFA_pct')}/7")
    if "KFA_pct" in latest:
        out.append(f"KFA {fmt(latest['KFA_pct'][1])} % ({latest['KFA_pct'][0]:%d.%m.})")
    if "Brust_cm" in latest:
        out.append(f"Brust {fmt(latest['Brust_cm'][1])} cm ({latest['Brust_cm'][0]:%d.%m.})")
    return out


def horizon_type(name):
    """Log-Session_Type (viele Schreibweisen) -> Typ des HorizonTargets-Tabs; None = Kurzeinheit/unbekannt."""
    low = (name or "").lower()
    if "kurz" in low:
        return None
    if "full" in low:
        return "FullBody"
    if "upper" in low:
        return "Upper"
    if "pull" in low:
        return "Pull"
    if "push" in low:
        return "Push"
    if "leg" in low or "lower" in low:
        return "LegsA"
    return None


def horizon_targets(rows, ref, mapping, weeks=2):
    """Zeilen für HorizonTargets (Web-App): Woche 1 = fraktionale Sätze je Gruppe der zuletzt geloggten Einheit je Session-Typ
    (Kerngruppen, K1-Hard-Sets). Jede weitere Woche hebt jede Gruppe, deren Wochensumme unter dem Korridor-Minimum liegt, um 1 Satz
    in der Session an, die den größten Anteil trägt (min. 3 Sätze). Calves nie. Gibt (Zeilen, Hinweise) zurück."""
    latest = {}  # Typ -> (Datum, {Gruppe: Sätze})
    for r in rows[1:]:
        rec = dict(zip(COLUMNS, r))
        t = horizon_type(rec["Session_Type"])
        if t not in HORIZON_TYPES:
            continue
        try:
            d = parse_date(rec["Datum"])
        except ValueError:
            continue  # kaputte Zeile: `validate` meldet sie, der Ausblick überspringt sie
        m = match_exercise(rec["Exercise"], mapping)
        if m is None:
            continue
        ws = week_start(d)  # ganze Trainingswoche (Fr–Do): eine auf zwei Tage geteilte Einheit zählt komplett
        if t not in latest or ws > latest[t][0]:
            latest[t] = (ws, defaultdict(float))
        if ws != latest[t][0]:
            continue
        n = hard_sets(parse_sets(rec["Sets"]) or 0, rec["Intensity"])
        for g in m[0]:
            latest[t][1][g] += n
        for g in m[1]:
            latest[t][1][g] += 0.5 * n
    types = [t for t in HORIZON_TYPES if t in latest]
    notes = [f"keine geloggte Einheit für {t}" for t in HORIZON_TYPES if t not in latest]
    cur = {t: {} for t in types}
    cum, given = defaultdict(float), defaultdict(int)  # Restrundung über die Sessions: Summe der Ganzzahlen = gerundete Gesamtsumme
    for t in types:
        for g in sorted(latest[t][1]):
            if g not in CORE:
                continue
            cum[g] += latest[t][1][g]
            n = int(cum[g] + 0.5) - given[g]
            if n > 0:
                cur[t][g] = n
                given[g] += n
    base = {t: dict(v) for t, v in cur.items()}
    out = []
    first = week_start(ref)
    for w in range(weeks):
        wk = (first + timedelta(days=7 * w)).isoformat()
        if w:
            cur = {t: dict(v) for t, v in cur.items()}
            total = defaultdict(int)
            for t in types:
                for g, v in cur[t].items():
                    total[g] += v
            for g in sorted(total):
                if g in CAPPED or total[g] >= TARGET[0]:
                    continue
                carriers = sorted(((cur[t][g], -types.index(t), t) for t in types if g in cur[t]), reverse=True)
                if 3 <= carriers[0][0] < SESSION_CAP:  # nie über den Session-Cap
                    cur[carriers[0][2]][g] += 1
        for t in types:
            for g in sorted(cur[t]):
                note = "Start = letzte Einheit" if w == 0 else ("Wochenaufbau +1 (unter Korridor-Minimum)" if cur[t][g] > base[t].get(g, 0) else "")
                out.append({"Week_Start": wk, "Session_Type": t, "Muscle": g, "Target_Sets": cur[t][g], "Notes": note, "Rev": 1})
    return out, notes


def write_horizon(rows, path=HORIZON_OUT):
    with open(path, "w", encoding="utf-8", newline="") as f:
        w = csv.DictWriter(f, fieldnames=HORIZON_COLUMNS)
        w.writeheader()
        w.writerows(rows)


def classify(v):
    if v < ACCEPT[0]:
        return "unter 10"
    if v < TARGET[0]:
        return "10–12"
    if v <= TARGET[1]:
        return "Ziel 12–16"
    if v <= ACCEPT[1]:
        return "16–20"
    return "über 20"


def fmt(v):
    return f"{v:g}".replace(".", ",")


def is_free_weight(name):
    return bool(FREE_WEIGHT_RE.search(name)) and not GYM_BOUND_RE.search(name)


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):  # Windows-Pipes sind cp1252, Notes enthalten "→" u. a.
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd", required=True)
    sub.add_parser("validate")
    a = sub.add_parser("append")
    a.add_argument("source", help="Markdown-Datei mit Log-Tabelle oder '-' für stdin")
    c = sub.add_parser("correct")
    c.add_argument("source", help="Markdown-Datei mit korrigierten Zeilen oder '-' für stdin")
    d = sub.add_parser("delete")
    d.add_argument("datum", help="TT.MM.JJJJ")
    d.add_argument("exercise", help="exakter Übungsname")
    v = sub.add_parser("volume")
    v.add_argument("datum", nargs="?", help="TT.MM.JJJJ (Standard: heute)")
    l = sub.add_parser("last")
    l.add_argument("exercise")
    l.add_argument("--gym")
    l.add_argument("-n", type=int, default=3)
    sub.add_parser("unmapped")
    b = sub.add_parser("bodycheck")
    b.add_argument("datum", nargs="?", help="TT.MM.JJJJ (Standard: heute)")
    h = sub.add_parser("horizon")
    h.add_argument("datum", nargs="?", help="TT.MM.JJJJ: Trainingswoche dieses Datums ist Woche 1 (Standard: heute)")
    h.add_argument("--weeks", type=int, default=2)
    h.add_argument("--force", action="store_true", help="vorhandene CSV überschreiben (Handanpassungen gehen verloren)")
    h.add_argument("--out", default=str(HORIZON_OUT))
    args = p.parse_args(argv)

    if args.cmd == "validate":
        log_rows = read_log()
        problems = validate(log_rows)
        print("\n".join(problems) if problems else f"OK: {len(log_rows) - 1} Zeilen")
        for w in log_warnings(log_rows):
            print("WARNUNG:", w)
        return 1 if problems else 0

    if args.cmd in ("append", "correct"):
        try:
            refuse_chat_export(args.source)
        except ValueError as e:
            print("FEHLER:", e)
            return 1

    if args.cmd == "append":
        text = sys.stdin.read() if args.source == "-" else Path(args.source).read_text(encoding="utf-8")
        added, skipped, warnings = append(parse_markdown_table(text))
        print(f"angehängt: {added}" + (f", übersprungen (exakte Duplikate): {', '.join(skipped)}" if skipped else ""))
        for w in warnings:
            print("WARNUNG:", w)
        after = read_log()
        problems = validate(after)
        for w in log_warnings(after):
            print("WARNUNG:", w)
        if problems:
            print("\n".join(problems))
            return 1
        return 0

    if args.cmd == "correct":
        text = sys.stdin.read() if args.source == "-" else Path(args.source).read_text(encoding="utf-8")
        try:
            done = correct(parse_markdown_table(text))
        except ValueError as e:
            print("FEHLER:", e)
            return 1
        print(f"korrigiert: {len(done)} (" + "; ".join(f"{d} {x}" for d, x in done) + ")")
        return 0

    if args.cmd == "delete":
        try:
            delete(args.datum, args.exercise)
        except ValueError as e:
            print("FEHLER:", e)
            return 1
        print(f"gelöscht: {args.datum} {args.exercise}")
        return 0

    if args.cmd == "bodycheck":
        lines, stale = bodycheck(today=parse_date(args.datum) if args.datum else None)
        print("\n".join(lines))
        return 1 if stale else 0

    rows = read_log()
    mapping = load_map()

    if args.cmd == "horizon":
        if args.weeks < 1:
            p.error("--weeks muss ≥ 1 sein")
        if Path(args.out).exists() and not args.force:
            print(f"{args.out} existiert (evtl. handangepasst) – mit --force überschreiben oder anderen --out wählen.", file=sys.stderr)
            return 1
        ref = parse_date(args.datum) if args.datum else date.today()
        out, notes = horizon_targets(rows, ref, mapping, args.weeks)
        write_horizon(out, Path(args.out))
        per = defaultdict(lambda: defaultdict(int))
        for r in out:
            per[r["Week_Start"]][r["Muscle"]] += r["Target_Sets"]
        for wk, tot in per.items():
            print(wk, ", ".join(f"{g} {v}" for g, v in sorted(tot.items(), key=lambda x: -x[1])))
        for n in notes:
            print("HINWEIS:", n)
        print(f"{len(out)} Zeilen -> {args.out}")
        return 0

    if args.cmd == "volume":
        ref = parse_date(args.datum) if args.datum else date.today()
        start, end, week, over_cap, unmapped = volume(rows, ref, mapping)
        print(f"Trainingswoche {start:%d.%m.%Y} (Fr) – {end:%d.%m.%Y} (Do), fraktional")
        print("| Gruppe | Sätze | Einordnung |\n|---|---|---|")
        for g in CORE:
            print(f"| {g} | {fmt(week.get(g, 0))} | {classify(week.get(g, 0))} |")
        for g in INFO:
            if week.get(g):
                print(f"| {g} (kein Ziel) | {fmt(week[g])} | — |")
        for day, g, val in over_cap:
            print(f"Session-Cap überschritten: {day} {g} {fmt(val)} > {SESSION_CAP}")
        for u in unmapped:
            print(f"Nicht im Mapping (nicht gezählt): {u}")
        return 0

    if args.cmd == "last":
        recs = [dict(zip(COLUMNS, r)) for r in rows[1:] if args.exercise.lower() in r[4].lower()]
        if args.gym:
            # Gym-Spalte hat Vorrang; nur ältere Zeilen ohne Gym werden über Notes zugeordnet
            # Kurz-/Langhantel sind überall gleich: Zeilen anderer Gyms bleiben drin, markiert
            recs = [r for r in recs if args.gym.lower() in (r["Gym"] or r["Notes"]).lower()
                    or is_free_weight(r["Exercise"])]
        recs.sort(key=lambda r: parse_date(r["Datum"]))
        for r in recs[-args.n:]:
            other = args.gym and args.gym.lower() not in (r["Gym"] or r["Notes"]).lower()
            print(f"{r['Datum']} | {r['Gym'] or '?'}{' [KH/LH gymübergreifend]' if other else ''} | {r['Exercise']} | "
                  f"{r['Sets']}× {r['Reps']} @ {r['Weight']} | "
                  f"{r['Intensity']} | RPE {r['RPE']} | neu: {r['New_Device'] or '?'} | {r['Notes']}")
        return 0 if recs else 1

    if args.cmd == "unmapped":
        names = sorted({r[4] for r in rows[1:] if match_exercise(r[4], mapping) is None})
        print("\n".join(names) if names else "alle Übungen gemappt")
        return 1 if names else 0


if __name__ == "__main__":
    sys.exit(main())
