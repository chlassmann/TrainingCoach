"""D114: split a plan line's `Notes` into a training cue (shown in the runner) and an internal note (collapsed).

Deterministic, no model: a note is cut into pieces (' | ', then '; ' / sentence ends; for the leading "Plan: <name>" piece
the parentheses and the comma tail after the name). A piece is a CUE when it only describes how to perform the exercise
(stretch, tempo, pause, position); anything with load numbers, rule references, gym/calibration/superset organisation is
INTERNAL. Unknown = internal (safe: a wrong split changes what the runner shows, never the plan).
Run `python -I migration/classify_notes.py` to (re)write migration/out/PlanSessions_cue_review.csv (the review list) and
docs/webapp/handoff/runner-acd-cue-review.md (exact Plan_Item_ID -> Cue / Notes for the live-sheet step)."""
import csv
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "migration" / "out"

# technique wording (cue) ...
CUE_RE = re.compile(r"dehnung|pause unten|exzentrisch|\b\d+ s halten|oben \d+ s|hinter (dem )?k.rper|sitzend oder stehend|r.ckenlehne|f.hrt|fu. erh.ht|auf der h.fte|\btief\b|dehnungsvariante|gedehnt", re.I)
# ... unless the piece also talks about loads, rules, organisation or calibration
INTERNAL_RE = re.compile(r"\d+([,.]\d+)?\s*(kg|x|×)|\bkg\b|preferences|nutzer|supersatz|solo|kalibr|gleichstand|gym\d*|\belz\b|sheraton|anker|quelle|vorlage|cap\b|statt |neu\b|ger.t|plan_horizon|\bnicht\b|runde \d|wdh\.? senken|ersatz|je gym|last ", re.I)
SENTENCE_SPLIT = re.compile(r";\s+|(?<!Wdh)(?<!\d)\.\s+(?=[A-ZÄÖÜ])|\.$")


def _is_cue(piece):
    p = piece.strip()
    return bool(p) and bool(CUE_RE.search(p)) and not INTERNAL_RE.search(p)


def _lead_pieces(seg):
    """'Plan: Name (a, b), tail; structure' -> (name, structure rest, [(kind, raw, text)]) for the parts after the name."""
    body = re.sub(r"^Plan:\s*", "", seg)
    head, _, rest = body.partition(";")  # the structure part ("Top-Satz 4-6 Wdh., Back-off ...") is internal
    pieces = []
    for m in re.finditer(r"\(([^)]*)\)", head):
        pieces.append(("cue" if _is_cue(m.group(1)) else "int", "(" + m.group(1) + ")", m.group(1).strip()))
    no_paren = re.sub(r"\([^)]*\)", "", head)
    tail = no_paren.split(",", 1)[1] if "," in no_paren else ""
    if tail.strip():
        pieces.append(("cue" if _is_cue(tail) else "int", tail.strip(), tail.strip()))
    return no_paren.split(",")[0].strip(), rest.strip(), pieces


def split_note(notes):
    """@returns (cue, internal): cue pieces joined with '; ' (first letter upper-case), internal = everything else."""
    notes = (notes or "").strip()
    if not notes:
        return "", ""
    cues, internal = [], []
    for k, seg in enumerate(notes.split(" | ")):
        seg = seg.strip()
        if k == 0 and seg.startswith("Plan:"):
            name, rest, pieces = _lead_pieces(seg)
            cues.extend(text for kind, _raw, text in pieces if kind == "cue")
            lead_int = [name] + [raw for kind, raw, _t in pieces if kind == "int"]
            entry = "Plan: " + " ".join(x for x in lead_int if x) + ("; " + rest if rest else "")
            # a bare "Plan: <name>" carries no information (the name is the exercise) unless it holds technique wording or a substitution
            bare = len(lead_int) == 1 and not rest and not CUE_RE.search(name) and not re.search(r"statt|oder| — |neu", name)
            if not bare:
                internal.append(entry)
            continue
        keep = []
        for sent in SENTENCE_SPLIT.split(seg):
            if not sent.strip():
                continue
            if _is_cue(sent):
                cues.append(sent.strip())
            else:
                keep.append(sent.strip())
        if keep:
            internal.append("; ".join(keep))
    cue = "; ".join(dict.fromkeys(c[0].upper() + c[1:] for c in cues if c))
    return cue, " | ".join(internal)


def run(out=OUT, write=True, originals=None):
    """Review list from the generated PlanSessions seed (Cue/Notes already split by the importer): one entry per plan line.
    originals = {Plan_Item_ID: raw note} from import_plan (build_plan()["NotesOriginal"]); without it the original column is empty."""
    originals = originals or {}
    rows = list(csv.DictReader(open(Path(out) / "PlanSessions.csv", encoding="utf-8", newline="")))
    review = [{"Plan_Item_ID": r["Plan_Item_ID"], "Exercise_ID": r["Exercise_ID"], "Cue": r.get("Cue", ""), "Notes_internal": r["Notes"], "Notes_original": originals.get(r["Plan_Item_ID"], "")}
              for r in rows if r["Exercise_ID"]]
    if write:
        with open(Path(out) / "PlanSessions_cue_review.csv", "w", encoding="utf-8", newline="") as f:
            w = csv.DictWriter(f, fieldnames=list(review[0].keys()))
            w.writeheader()
            w.writerows(review)
    return review


def to_markdown(review):
    esc = lambda s: s.replace("|", "\\|")
    lines = ["# runner-acd: Cue review list (generated, do not edit by hand)", "",
             "Generated by `python -I migration/classify_notes.py` from the plan seed (D114). Per line: the proposed `Cue` (shown in the runner) and the remaining internal `Notes`. "
             "Check the rows with a cue first; a wrong split only changes what the runner shows, never the plan.", "",
             "| Plan_Item_ID | Cue | Notes (internal, new) | Notes (original, seed) |", "|---|---|---|---|"]
    for r in review:
        lines.append("| %s | %s | %s | %s |" % (r["Plan_Item_ID"], esc(r["Cue"]) or "–", esc(r["Notes_internal"]) or "–", esc(r["Notes_original"]) or "–"))
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.path.insert(0, str(ROOT / "migration"))
    import import_plan as ip
    rv = run(originals=ip.run()["NotesOriginal"])
    (ROOT / "docs" / "webapp" / "handoff" / "runner-acd-cue-review.md").write_text(to_markdown(rv), encoding="utf-8", newline="\n")
    print("%d lines, %d with a cue" % (len(rv), sum(1 for r in rv if r["Cue"])))
