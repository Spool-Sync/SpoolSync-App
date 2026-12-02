#!/usr/bin/env python3
"""Fabrication + assembly outputs for PCBWay.

  python3 tools/fab.py

fab/
  scale-board-gerbers.zip     Gerbers (4 copper, mask, paste, silk, outline) + Excellon drills
  scale-board-BOM.csv         PCBWay BOM template columns
  scale-board-CPL.csv         pick-and-place (top side), PCBWay column names
  gerbers/                    the unzipped files, for inspection

Runs DRC first and refuses to export if there are errors or unconnected items.
"""
import os, sys, csv, json, shutil, subprocess, zipfile, collections
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import design

ROOT = os.path.abspath(os.path.join(HERE, ".."))
PCB = os.path.join(ROOT, "scale-board.kicad_pcb")
FAB = os.path.join(ROOT, "fab")
GERB = os.path.join(FAB, "gerbers")
LAYERS = ["F.Cu", "In1.Cu", "In2.Cu", "B.Cu", "F.Mask", "B.Mask", "F.Paste", "B.Paste",
          "F.Silkscreen", "B.Silkscreen", "Edge.Cuts"]
NOT_ASSEMBLED = ("H", "TP", "JP", "AE")    # holes, test pads, PCB solder jumpers, etched NFC coil
THT = {"J2", "J3", "J4", "J5", "J7", "J8", "J10"}   # JST-PH through-hole connectors

def run(*cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        raise SystemExit(f"failed: {' '.join(cmd)}\n{r.stdout}\n{r.stderr}")
    return r.stdout

def drc_gate():
    out = os.path.join(FAB, "drc.json")
    run("kicad-cli", "pcb", "drc", "--severity-all", "--refill-zones", "--format", "json", "-o", out, PCB)
    d = json.load(open(out))
    errors = [v for v in d["violations"] if v["severity"] == "error"]
    if errors or d["unconnected_items"]:
        raise SystemExit(f"DRC: {len(errors)} errors, {len(d['unconnected_items'])} unconnected — not exporting")
    print(f"DRC ok ({len(d['violations'])} warnings, 0 errors, 0 unconnected)")
    os.remove(out)

def set_origin():
    """Drill/place origin at the board's bottom-left corner, so CPL coordinates
    are positive; Gerbers, drills and CPL all use it."""
    import pcbnew, gen_pcb
    b = pcbnew.LoadBoard(PCB)
    b.GetDesignSettings().SetAuxOrigin(pcbnew.VECTOR2I(0, pcbnew.FromMM(gen_pcb.H)))
    pcbnew.SaveBoard(PCB, b)

def gerbers():
    shutil.rmtree(GERB, ignore_errors=True); os.makedirs(GERB)
    run("kicad-cli", "pcb", "export", "gerbers", "--layers", ",".join(LAYERS),
        "--no-x2", "--subtract-soldermask", "--use-drill-file-origin", "-o", GERB + "/", PCB)
    run("kicad-cli", "pcb", "export", "drill", "--format", "excellon", "--excellon-units", "mm", "--drill-origin", "plot",
        "--excellon-separate-th", "--excellon-oval-format", "alternate",
        "--generate-map", "--map-format", "gerberx2", "-o", GERB + "/", PCB)
    z = os.path.join(FAB, "scale-board-gerbers.zip")
    with zipfile.ZipFile(z, "w", zipfile.ZIP_DEFLATED) as zf:
        for f in sorted(os.listdir(GERB)):
            zf.write(os.path.join(GERB, f), f)
    print("gerbers:", ", ".join(sorted(os.listdir(GERB))))
    return z

def bom():
    groups = collections.OrderedDict()
    for p in design.parts:
        if p["ref"].startswith(NOT_ASSEMBLED): continue
        key = (p["value"], p["fp"], p["mpn"])
        groups.setdefault(key, []).append(p["ref"])
    def refkey(r):
        head = r.rstrip("0123456789"); return (head, int(r[len(head):]))
    path = os.path.join(FAB, "scale-board-BOM.csv")
    with open(path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Item #", "Designator", "Qty", "Manufacturer", "Mfg Part #", "Description / Value",
                    "Package/Footprint", "Type", "Your Instructions / Notes"])
        for i, ((value, fp, mpn), refs) in enumerate(sorted(groups.items(), key=lambda kv: refkey(min(kv[1], key=refkey))), 1):
            refs.sort(key=refkey)
            mfr, part = (mpn.split(" ", 1) if mpn and mpn.split(" ", 1)[0] in
                         ("Espressif", "Microchip", "TI", "STMicro", "onsemi", "Avia", "Molex", "JST", "HRO", "Coilcraft",
                          "XKB", "Littelfuse") else ("", mpn))
            note = ""
            if "(" in part:                              # "TLV75733PDBVR (1 A LDO)" -> part + note
                part, note = part.split("(", 1)
                part, note = part.strip(), note.rstrip(")").strip()
            generic = mpn.startswith(("0603", "0805", "1206", "40 MHz", "MMBT"))
            notes = "; ".join(x for x in (note, "any equivalent OK" if generic else "") if x)
            w.writerow([i, ",".join(refs), len(refs), mfr, part, value, fp.split(":")[1],
                        "THT" if set(refs) & THT else "SMD",
                        notes])
    print(f"BOM: {len(groups)} lines, {sum(len(r) for r in groups.values())} placements")
    return path

def cpl():
    raw = os.path.join(FAB, "pos-raw.csv")
    run("kicad-cli", "pcb", "export", "pos", "--side", "front", "--format", "csv", "--units", "mm",
        "--use-drill-file-origin", "-o", raw, PCB)
    path = os.path.join(FAB, "scale-board-CPL.csv")
    n = 0
    with open(raw) as fi, open(path, "w", newline="") as fo:
        w = csv.writer(fo)
        w.writerow(["Designator", "Mid X", "Mid Y", "Layer", "Rotation"])
        for row in csv.DictReader(fi):
            ref = row["Ref"]
            if ref.startswith(NOT_ASSEMBLED): continue
            w.writerow([ref, f'{float(row["PosX"]):.3f}mm', f'{float(row["PosY"]):.3f}mm',
                        "Top" if row["Side"] == "top" else "Bottom", f'{float(row["Rot"]):.0f}'])
            n += 1
    os.remove(raw)
    print(f"CPL: {n} parts")
    return path

def main():
    os.makedirs(FAB, exist_ok=True)
    drc_gate()
    set_origin()
    z = gerbers(); b = bom(); c = cpl()
    print("\n".join(os.path.relpath(p, ROOT) for p in (z, b, c)))

if __name__ == "__main__":
    main()
