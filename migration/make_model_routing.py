"""MIG-40 seed: ModelRouting.csv (TAB-22) from docs/webapp/04-agents.md section 3.2, with the REAL proxy model names.

The design aliases (gym-floor, planner, ...) do not exist on the key (spikes.md MIG-02); the confirmed names are used as Alias. Rows whose
model is not confirmed on the key or whose price is `tbd` in 04 are NOT seeded (no invented prices): they are listed in PENDING and added by the
user in the sheet once the price/alias is known. Pure functions; `python -I migration/make_model_routing.py` writes migration/out/ModelRouting.csv."""
import csv
import sys
from pathlib import Path

CONFIRMED = {"mistral-small-3", "mistral-medium-3", "mistral-large-3", "azure_ai/gpt-5.4-mini", "claude-sonnet-5-5", "claude-opus-5-5"}  # spikes.md MIG-02, 08.11.2026
GEMINI = {"gemini-3.6-flash", "gemini-3.5-flash-lite"}  # direct Gemini (Provider = gemini), model list from the user 12.11.2026; prices unknown -> pending until entered in the sheet
COLUMNS = ["Task_Key", "Order", "Alias", "Model", "Timeout_s", "Max_Tokens", "Temperature", "Price_In_per_1M", "Price_Out_per_1M", "Active", "Provider", "Rev"]

# (Task_Key, Order, model, Timeout_s, Max_Tokens, Temperature, price_in, price_out, Active); price None = `tbd` in 04. Prices are ASSUMPTIONS of 04 3.3 until the proxy price table is read.
DESIGN = [
    ("AG-01", 1, "mistral-medium-3", 6, 400, 0.3, 0.4, 2, True),
    ("AG-01", 2, "azure_ai/gpt-5.4-mini", 6, 400, 0.3, 0.3, 1.2, True),
    ("AG-01", 3, "mistral-small-3", 6, 400, 0.3, None, None, False),
    ("AG-01", 4, "mistral-large-3", 6, 400, 0.3, 0.5, 1.5, False),
    # E-2.2 D130/D131: AG-10 NL input = copy of the AG-01 rows (mistral-medium-3, fallback azure_ai/gpt-5.4-mini), 6 s sync, no new proxy alias
    ("AG-10", 1, "mistral-medium-3", 6, 400, 0.3, 0.4, 2, True),
    ("AG-10", 2, "azure_ai/gpt-5.4-mini", 6, 400, 0.3, 0.3, 1.2, True),
    ("AG-02", 1, "mistral-large-3", 50, 4000, 0.2, 0.5, 1.5, True),
    ("AG-02", 2, "gpt-5.4", 50, 4000, 0.2, None, None, True),
    ("AG-03", 1, "claude-sonnet-5-5", 50, 1200, 0, 3, 15, True),
    ("AG-03", 2, "gpt-5.4", 50, 1200, 0, None, None, True),
    ("AG-04", 1, "claude-sonnet-5-5", 50, 2500, 0.2, 3, 15, True),
    ("AG-04", 2, "gpt-5.4", 50, 2500, 0.2, None, None, True),
    ("AG-05-screen", 1, "azure_ai/gpt-5.4-mini", 50, 1500, 0, 0.3, 1.2, True),
    ("AG-05-synth", 1, "claude-opus-5-5", 50, 6000, 0.2, 5, 25, True),
    ("AG-05-synth", 2, "gpt-5.4-pro", 50, 6000, 0.2, None, None, True),
    ("AG-06-embed", 1, "text-embedding-3-small", 6, None, None, 0.02, 0, True),
    ("AG-06-pick", 1, "mistral-medium-3", 6, 300, 0, 0.4, 2, True),
    ("AG-06-pick", 2, "azure_ai/gpt-5.4-mini", 6, 300, 0, 0.3, 1.2, True),
    ("AG-07", 1, "mistral-medium-3", 50, 1200, 0.2, 0.4, 2, True),
    ("AG-07", 2, "azure_ai/gpt-5.4-mini", 50, 1200, 0.2, 0.3, 1.2, True),
    # E-7 D133: AG-11 post-session review = copy of the AG-07 rows (cheapest route, no new proxy alias; ~0.0016 EUR/session)
    ("AG-11", 1, "mistral-medium-3", 50, 1200, 0.2, 0.4, 2, True),
    ("AG-11", 2, "azure_ai/gpt-5.4-mini", 50, 1200, 0.2, 0.3, 1.2, True),
    ("AG-08", 1, "mistral-medium-3", 6, 1200, 0, 0.4, 2, True),
    ("AG-08", 2, "azure_ai/gpt-5.4-mini", 6, 1200, 0, 0.3, 1.2, True),
    ("AG-09", 1, "gemini-3.6-flash", 50, 3000, 0, None, None, True),  # D32 OCR on a private Gemini key (D84); price from the Google price page
    ("AG-09", 2, "gemini-3.5-flash-lite", 50, 3000, 0, None, None, True),
]


def split(design=DESIGN, confirmed=CONFIRMED | GEMINI):
    """-> (rows, pending): rows are complete and seedable; pending = (Task_Key, Order, model, reason)."""
    rows, pending = [], []
    for task, order, model, tmo, mx, temp, pin, pout, active in design:
        if model not in confirmed:
            pending.append((task, order, model, "model not confirmed on the key"))
        elif pin is None or pout is None:
            pending.append((task, order, model, "price tbd in 04"))
        else:
            rows.append({"Task_Key": task, "Order": order, "Alias": model, "Model": model, "Timeout_s": tmo,
                         "Max_Tokens": "" if mx is None else mx, "Temperature": "" if temp is None else temp,
                         "Price_In_per_1M": pin, "Price_Out_per_1M": pout, "Active": "TRUE" if active else "FALSE", "Rev": 1,
                         "Provider": "gemini" if model in GEMINI else ""})
    return rows, pending


def main(out_dir):
    rows, pending = split()
    out = Path(out_dir)
    out.mkdir(parents=True, exist_ok=True)
    with open(out / "ModelRouting.csv", "w", encoding="utf-8", newline="") as f:
        w = csv.writer(f, lineterminator="\n")
        w.writerow(COLUMNS)
        for r in rows:
            w.writerow([r[c] for c in COLUMNS])
    print("ModelRouting.csv: %d rows; pending (not seeded): %d" % (len(rows), len(pending)))
    for p in pending:
        print("  pending %s order %s %s: %s" % p)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else Path(__file__).resolve().parent / "out")
