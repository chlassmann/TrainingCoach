"""MIG-23 oracle + comparator. The JS side (Apps Script `crosscheckVolume`) logs {"kind":"volume_crosscheck","weeks":{<Friday>:{<group>:<sets>}}}.
  python -I migration/crosscheck_volume.py oracle [out.json]      Python oracle in the identical shape, from data/training_log.csv
  python -I migration/crosscheck_volume.py compare <pasted_log.txt> [oracle.json]   PASS/FAIL per week, <= 20 lines
The pasted file may be the raw execution-log text (timestamps, level prefixes); the first JSON object with "weeks" is used."""
import json
import sys
from datetime import date
from pathlib import Path

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")
ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "fixtures" / "legacy-snapshot" / "tools"))
try:
    import training_tools as tt  # noqa: E402
except ModuleNotFoundError:
    # fixtures/legacy-snapshot/tools/training_tools.py fehlt (lokale Daten, nicht im oeffentlichen Repo);
    # oracle() ist dann nicht aufrufbar, die reinen Vergleichsfunktionen bleiben nutzbar.
    tt = None

TOL = 1e-6
MAX_LINES = 20


def oracle(log_path=None, map_path=None):
    rows = tt.read_log(log_path or tt.LOG)
    mapping = tt.load_map(map_path or tt.MAP)
    hdr = rows[0]
    di = hdr.index("Datum")
    starts = sorted({tt.week_start(tt.parse_date(r[di])) for r in rows[1:]})
    weeks = {}
    for ws in starts:
        _, _, vol, _, _ = tt.volume(rows, ws, mapping)
        weeks[ws.isoformat()] = {g: v for g, v in sorted(vol.items()) if v}
    return {"kind": "volume_crosscheck_oracle", "weeks": weeks}


def extract_json(text):
    dec = json.JSONDecoder()
    i = text.find("{")
    while i != -1:
        try:
            obj, _ = dec.raw_decode(text, i)
            if isinstance(obj, dict) and isinstance(obj.get("weeks"), dict):
                return obj
        except ValueError:
            pass
        i = text.find("{", i + 1)
    raise ValueError('no JSON object with "weeks" found in the pasted log')


def compare(sheet, orc, tol=TOL):
    """-> (week -> list of diff strings, empty list = PASS), over the union of weeks."""
    out = {}
    sw, ow = sheet["weeks"], orc["weeks"]
    for w in sorted(set(sw) | set(ow)):
        if w not in sw:
            out[w] = ["week missing in sheet result"]
            continue
        if w not in ow:
            out[w] = ["week missing in oracle"]
            continue
        diffs = []
        for g in sorted(set(sw[w]) | set(ow[w])):
            a, b = float(sw[w].get(g, 0)), float(ow[w].get(g, 0))
            if abs(a - b) > tol:
                diffs.append("%s sheet=%g oracle=%g" % (g, a, b))
        out[w] = diffs
    return out


def report(result, sheet=None):
    bad = {w: d for w, d in result.items() if d}
    lines = ["%d/%d weeks PASS" % (len(result) - len(bad), len(result))]
    ok = not bad
    if not result:
        lines.append("FAIL: no weeks compared")
        ok = False
    if sheet is not None and sheet.get("kind") != "volume_crosscheck":
        lines.append('FAIL: input is not a Sheet log (kind != "volume_crosscheck"), oracle JSON pasted?')
        ok = False
    if sheet:
        if sheet.get("week_start_mismatch"):
            lines.append("note: week_start_mismatch=%s (Sheet Week_Start differs from Fri-Thu bucketing)" % sheet["week_start_mismatch"])
        t = sheet.get("volume_ms_total"), sheet.get("volume_ms_max")
        if t[0] is not None:
            lines.append("volumeWeek time: total %s ms, max %s ms per call, read %s ms, rules %s" % (
                t[0], t[1], sheet.get("read_ms"), str(sheet.get("rules_hash", ""))[:8]))
        if sheet.get("unmapped"):
            lines.append("WARN unmapped in sheet (excluded from counts on both sides): %s" % ", ".join(sheet["unmapped"][:5]))
    for w, d in bad.items():
        lines.append("FAIL %s: %s" % (w, "; ".join(d[:4]) + (" ..." if len(d) > 4 else "")))
    if len(lines) > MAX_LINES:
        lines = lines[:MAX_LINES - 1] + ["... %d more lines" % (len(lines) - MAX_LINES + 1)]
    return lines, ok


def main(argv):
    if argv[:1] == ["oracle"]:
        text = json.dumps(oracle(), separators=(",", ":"))
        if argv[1:]:
            Path(argv[1]).write_text(text, encoding="utf-8")
            print("wrote %s (%d weeks)" % (argv[1], len(json.loads(text)["weeks"])))
        else:
            print(text)
        return 0
    if len(argv) >= 2 and argv[0] == "compare":
        sheet = extract_json(Path(argv[1]).read_text(encoding="utf-8-sig"))
        orc = json.loads(Path(argv[2]).read_text(encoding="utf-8")) if len(argv) > 2 else oracle()
        lines, ok = report(compare(sheet, orc), sheet)
        print("\n".join(lines))
        return 0 if ok else 1
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
