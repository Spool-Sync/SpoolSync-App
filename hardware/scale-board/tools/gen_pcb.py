#!/usr/bin/env python3
"""Build scale-board.kicad_pcb from the schematic's netlist + the placement table.

Placement only (no routing).  Coordinates are mm, origin = board top-left,
y grows downward.  `place()` aligns a footprint's courtyard (or another box)
to a point, so the table reads like a floor plan.
"""
import os, sys, subprocess, tempfile
import pcbnew
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from sexp import parse, find, find1

ROOT = os.path.join(HERE, "..")
SCH = os.path.join(ROOT, "scale-board.kicad_sch")
PCB = os.path.join(ROOT, "scale-board.kicad_pcb")
FPDIR = "/usr/share/kicad/footprints"

W, H = 58.0, 50.0          # board size (antenna of U3 overhangs the top edge)
mm = pcbnew.FromMM

# ── netlist ─────────────────────────────────────────────────────────────────
def read_netlist():
    with tempfile.NamedTemporaryFile(suffix=".net", delete=False) as t:
        path = t.name
    subprocess.run(["kicad-cli", "sch", "export", "netlist", "--format", "kicadsexpr", "-o", path, SCH],
                   check=True, capture_output=True)
    n = parse(open(path).read())[0]
    os.unlink(path)
    comps = {}
    for c in find(find1(n, "components"), "comp"):
        comps[find1(c, "ref")[1]] = dict(value=find1(c, "value")[1], fp=find1(c, "footprint")[1],
                                         fields={f[1][1]: f[2] for f in find(find1(c, "fields") or [], "field")
                                                 if len(f) > 2} if find1(c, "fields") else {})
    pinnet = {}
    nets = []
    for net in find(find1(n, "nets"), "net"):
        name = find1(net, "name")[1]
        nets.append(name)
        for node in find(net, "node"):
            pinnet[(find1(node, "ref")[1], find1(node, "pin")[1])] = name
    return comps, nets, pinnet

# ── placement helpers ───────────────────────────────────────────────────────
def bbox(fp, kind="crtyd"):
    if kind == "crtyd":
        sh = fp.GetCourtyard(pcbnew.F_CrtYd)
        if sh.OutlineCount(): return sh.BBox()
    if kind == "pads":
        b = None
        for p in fp.Pads():
            pb = p.GetBoundingBox()
            if b is None: b = pb
            else: b.Merge(pb)
        return b
    if kind == "fab":
        b = None
        for g in fp.GraphicalItems():
            if g.GetLayer() == pcbnew.F_Fab and g.GetClass() != "PCB_TEXT":
                gb = g.GetBoundingBox()
                if b is None: b = gb
                else: b.Merge(gb)
        if b: return b
    return fp.GetBoundingBox(False, False)

def place(fp, x, y, rot=0, anchor="c", box="crtyd"):
    """Rotate, then move so that `anchor` of `box` lands on (x, y).
    anchor: c, t, b, l, r, tl, tr, bl, br (t = top edge centre, etc.)"""
    fp.SetOrientationDegrees(rot)
    fp.SetPosition(pcbnew.VECTOR2I(0, 0))
    b = bbox(fp, box)
    ax = {"l": b.GetLeft(), "r": b.GetRight()}.get(next((c for c in anchor if c in "lr"), ""), b.GetCenter().x)
    ay = {"t": b.GetTop(), "b": b.GetBottom()}.get(next((c for c in anchor if c in "tb"), ""), b.GetCenter().y)
    fp.SetPosition(pcbnew.VECTOR2I(mm(x) - ax, mm(y) - ay))

# ── floor plan ──────────────────────────────────────────────────────────────
#  y=0  ┌──ESP32 antenna overhangs──┬── J7 I2C ──┬──── J6 NFC ────┐
#       │  U3 ESP32-S3-WROOM-1      │  CAN-FD    │  NFC power     │
#       │                           │  U8 + Y1   │  U9      USB-C ├ J1
#       │  SW1 SW2  (buttons)       │  power: U2 F1 U1            │
#       ├── HX711 ×4 (U4–U7) with their Q / R / C columns ────────┤
#  y=H  └── J2 ─────── J3 ─────── J4 ─────── J5 (load cells) ─────┘
def floorplan(fps):
    P = lambda ref, *a, **k: place(fps[ref], *a, **k)
    # ── MCU: topmost pads 1.2 mm below the board edge → antenna fully off-board
    P("U3", 1.0, 1.2, 0, "tl", "pads")
    P("SW1", 1.0, 20.8, 0, "tl"); P("SW2", 9.4, 20.8, 0, "tl")
    P("R6", 18.2, 22.8, 90, "tl"); P("C7", 19.8, 22.8, 90, "tl"); P("R7", 21.4, 22.8, 90, "tl")
    P("C5", 20.6, 7.0, 90, "tl"); P("C6", 22.6, 7.0, 90, "tl")
    P("R8", 20.6, 10.8, 90, "tl"); P("D2", 22.6, 10.8, 90, "tl")
    P("TP1", 20.6, 14.2, 0, "tl"); P("TP2", 20.6, 16.8, 0, "tl"); P("TP3", 20.6, 19.4, 0, "tl")
    # ── top edge: I2C (J7) + NFC (J6), cable side up
    P("J7", 26.5, 0.4, 180, "tl"); P("R22", 26.5, 9.2, 0, "tl"); P("R23", 30.3, 9.2, 0, "tl")
    P("J6", 38.6, -0.3, 180, "tl")
    # NFC power row under J6: R21 D4 R19 U9 R20 C30 C31, then CAN ESD + termination
    x = 37.6
    for ref, rot, w in [("R21", 90, 1.6), ("D4", 90, 1.6), ("R19", 90, 1.7), ("U9", 0, 4.3),
                        ("R20", 90, 1.6), ("C30", 90, 1.6), ("C31", 90, 1.6)]:
        P(ref, x, 11.0, rot, "tl"); x += w
    P("D3", 52.4, 10.9, 0, "tl")
    P("JP1", 42.2, 15.0, 0, "tl"); P("R18", 45.6, 15.2, 0, "tl")
    # ── CAN-FD controller
    P("U8", 29.5, 12.5, 0, "tl")
    P("Y1", 25.0, 13.0, 90, "tl"); P("C24", 25.0, 17.8, 0, "tl"); P("C25", 25.0, 19.6, 0, "tl")
    P("C26", 36.0, 12.5, 90, "tl"); P("C27", 36.0, 15.8, 90, "tl"); P("C28", 37.8, 15.4, 90, "tl")
    P("C29", 39.6, 15.4, 90, "tl"); P("R17", 29.0, 18.8, 0, "tl")
    # ── USB-C (right edge) + power
    P("J1", W + 0.6, 21.5, 90, "r")
    P("U1", 44.5, 18.8, 0, "tl")
    P("R1", 37.0, 19.0, 0, "tl"); P("R2", 37.0, 20.8, 0, "tl")
    P("R3", 40.2, 19.0, 0, "tl"); P("R4", 40.2, 20.8, 0, "tl")
    P("C2", 37.0, 22.6, 0, "tl"); P("C1", 40.2, 22.6, 0, "tl"); P("F1", 44.2, 23.0, 0, "tl")
    P("U2", 29.0, 21.0, 0, "tl"); P("C3", 33.3, 21.0, 90, "tl"); P("C4", 35.0, 21.0, 90, "tl")
    P("R5", 25.0, 22.6, 0, "tl"); P("D1", 25.0, 24.4, 0, "tl")
    # ── load-cell channels: connector on the bottom edge, HX711 lying above it,
    #    a passive row above the HX711 (Q, R, R, C10u) and below it (3x 100n)
    n_ch, cw, gap = 4, 11.0, 0.6
    x0 = (W - (n_ch * cw + (n_ch - 1) * gap)) / 2
    for n in range(1, 5):
        xl = x0 + (n - 1) * (cw + gap)
        U, Q, J = f"U{3 + n}", f"Q{n}", f"J{1 + n}"
        P(J, xl, H + 0.4, 0, "bl")
        P(U, xl + cw / 2, 34.8, 90, "c")    # pins 1-8 (INA±) face the connector
        x = xl + 0.2
        for ref, rot, w in [(Q, 0, 4.0), (f"R{7 + 2*n}", 90, 1.6), (f"R{8 + 2*n}", 90, 1.6), (f"C{4 + 4*n}", 90, 2.0)]:
            P(ref, x, 27.2, rot, "tl"); x += w
        x = xl + 1.0
        for ref in [f"C{5 + 4*n}", f"C{6 + 4*n}", f"C{7 + 4*n}"]:
            P(ref, x, 39.0, 0, "tl"); x += 3.1
    # ── M2.5 holes in the corners (top-left one sits beside the module)
    P("H1", 23.2, 3.2, 0, "c"); P("H2", W - 3.2, 3.2, 0, "c")
    P("H3", 3.0, H - 3.0, 0, "c"); P("H4", W - 3.0, H - 3.0, 0, "c")

UNPLACED = set()

def main():
    comps, nets, pinnet = read_netlist()
    board = pcbnew.BOARD()
    board.SetCopperLayerCount(4)
    ds = board.GetDesignSettings()
    ds.SetBoardThickness(mm(1.6))
    netinfo = {}
    for name in nets:
        ni = pcbnew.NETINFO_ITEM(board, name)
        board.Add(ni); netinfo[name] = ni
    fps = {}
    for ref, c in sorted(comps.items()):
        if ref in UNPLACED: continue
        lib, name = c["fp"].split(":")
        fp = pcbnew.FootprintLoad(f"{FPDIR}/{lib}.pretty", name)
        if fp is None: raise SystemExit(f"footprint not found: {c['fp']}")
        fp.SetFPID(pcbnew.LIB_ID(lib, name))
        fp.SetReference(ref); fp.SetValue(c["value"])
        board.Add(fp)
        for pad in fp.Pads():
            net = pinnet.get((ref, pad.GetNumber()))
            if net: pad.SetNet(netinfo[net])
        fps[ref] = fp
    floorplan(fps)
    # board outline
    r = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE)
    r.SetStart(pcbnew.VECTOR2I(0, 0)); r.SetEnd(pcbnew.VECTOR2I(mm(W), mm(H)))
    r.SetLayer(pcbnew.Edge_Cuts); r.SetWidth(mm(0.1))
    board.Add(r)
    board.Save(PCB)
    print(f"wrote {os.path.relpath(PCB)}  {W} x {H} mm, {len(fps)} footprints")

if __name__ == "__main__":
    main()
