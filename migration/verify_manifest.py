"""Checks a downloaded Drive copy of Trainingscoach/ against legacy/migration_out/MANIFEST_UPLOAD.csv (MIG-11).
Usage: python -I migration/verify_manifest.py <path-to-downloaded-Trainingscoach-folder>
Exit 0 only if every manifest file exists with the right SHA-256 and no unexpected files are present."""
import csv, hashlib, sys
from pathlib import Path

MANIFEST_REL = "legacy/migration_out/MANIFEST_UPLOAD.csv"


def verify(root):
    root = Path(root)
    manifest = root / MANIFEST_REL
    if not manifest.exists():
        return ["manifest missing: " + MANIFEST_REL], 0
    with open(manifest, encoding="utf-8", newline="") as f:
        rows = list(csv.DictReader(f))
    problems = []
    listed = {MANIFEST_REL}
    for r in rows:
        rel = r["path"]
        listed.add(rel)
        p = root / rel
        if not p.is_file():
            problems.append("missing: " + rel)
        elif hashlib.sha256(p.read_bytes()).hexdigest() != r["sha256"]:
            problems.append("hash mismatch: " + rel)
    for p in sorted(root.rglob("*")):
        if p.is_file():
            rel = p.relative_to(root).as_posix()
            if rel not in listed:
                problems.append("unexpected: " + rel)
    return problems, len(rows)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    problems, n = verify(sys.argv[1])
    for line in problems:
        print(line)
    print("%d manifest files checked, %d problem(s)" % (n, len(problems)))
    sys.exit(1 if problems else 0)
