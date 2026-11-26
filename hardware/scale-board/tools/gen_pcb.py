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

W, H = 65.0, 65.0          # square; M4 holes in the corners          # board size (antenna of U3 overhangs the top edge)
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
    HOLE = 4.8                                   # M4 hole centre inset from each edge
    # ── top band: hole | ESP32 (antenna overhangs) | J7 I2C | J6 NFC | hole
    P("U3", 9.8, 1.2, 0, "tl", "pads")
    P("J7", 29.6, 0.4, 180, "tl"); P("R22", 29.8, 9.4, 0, "tl"); P("R23", 33.6, 9.4, 0, "tl")
    P("J6", 41.0, 0.4, 180, "tl")
    # left column under H1: 3V3 bulk next to the module's 3V3 pin, status LED, test pads, reset RC
    P("C5", 4.8, 10.4, 90, "tl"); P("C6", 7.0, 10.4, 90, "tl")
    P("R8", 4.8, 14.6, 90, "tl"); P("D2", 7.0, 14.6, 90, "tl")
    P("TP1", 1.2, 18.8, 0, "tl"); P("TP2", 1.2, 21.6, 0, "tl"); P("TP3", 1.2, 24.4, 0, "tl")
    P("R6", 4.8, 19.0, 90, "tl"); P("C7", 6.6, 19.0, 90, "tl"); P("R7", 4.8, 23.0, 90, "tl")
    # buttons under the module
    P("SW1", 9.8, 22.0, 0, "tl"); P("SW2", 18.4, 22.0, 0, "tl")
    # NFC power row under J6, CAN ESD at its right end
    x = 40.6
    for ref, rot, w in [("R21", 90, 1.7), ("D4", 90, 1.7), ("R19", 90, 1.8), ("U9", 0, 4.5),
                        ("R20", 90, 1.7), ("C30", 90, 1.7), ("C31", 90, 1.7)]:
        P(ref, x, 11.6, rot, "tl"); x += w
    P("D3", 56.4, 11.5, 0, "tl")
    # CAN-FD controller + crystal (below J7), termination toward the NFC side
    P("Y1", 30.6, 18.4, 90, "tl"); P("C24", 30.4, 23.4, 0, "tl"); P("C25", 30.4, 25.2, 0, "tl")
    P("U8", 35.6, 17.8, 0, "tl"); P("R17", 35.6, 24.4, 0, "tl")
    P("C26", 42.0, 17.8, 90, "tl"); P("C27", 42.0, 21.2, 90, "tl")
    P("C28", 43.8, 17.8, 90, "tl"); P("C29", 45.6, 17.8, 90, "tl")
    P("JP1", 48.6, 18.2, 0, "tl"); P("R18", 52.0, 18.4, 0, "tl")
    # USB-C on the right edge + input protection; 3V3 regulator to its left
    P("J1", W + 0.6, 31.0, 90, "r")
    P("U1", 51.0, 26.6, 0, "tl")
    P("R1", 42.0, 28.6, 0, "tl"); P("R2", 42.0, 30.4, 0, "tl")
    P("R3", 45.2, 28.6, 0, "tl"); P("R4", 45.2, 30.4, 0, "tl")
    P("C2", 42.0, 32.4, 0, "tl"); P("C1", 45.2, 32.4, 0, "tl"); P("F1", 49.6, 32.8, 0, "tl")
    P("U2", 32.6, 29.6, 0, "tl"); P("C3", 37.0, 29.6, 90, "tl"); P("C4", 38.8, 29.6, 90, "tl")
    P("R5", 28.0, 29.6, 0, "tl"); P("D1", 28.0, 31.4, 0, "tl")
    # ── load-cell channels along the bottom edge (HX711 inputs face the connector)
    n_ch, cw, gap = 4, 11.0, 0.6
    x0 = (W - (n_ch * cw + (n_ch - 1) * gap)) / 2
    for n in range(1, 5):
        xl = x0 + (n - 1) * (cw + gap)
        U, Q, J = f"U{3 + n}", f"Q{n}", f"J{1 + n}"
        P(J, xl, H + 0.4, 0, "bl")
        P(U, xl + cw / 2, H - 15.2, 90, "c")    # pins 1-8 (INA±) face the connector
        x = xl + 0.2
        for ref, rot, w in [(Q, 0, 4.0), (f"R{7 + 2*n}", 90, 1.6), (f"R{8 + 2*n}", 90, 1.6), (f"C{4 + 4*n}", 90, 2.0)]:
            P(ref, x, H - 22.8, rot, "tl"); x += w
        x = xl + 1.0
        for ref in [f"C{5 + 4*n}", f"C{6 + 4*n}", f"C{7 + 4*n}"]:
            P(ref, x, H - 11.0, 0, "tl"); x += 3.1
    # ── M4 holes in the four corners
    for ref, (hx, hy) in zip(["H1", "H2", "H3", "H4"],
                             [(HOLE, HOLE), (W - HOLE, HOLE), (HOLE, H - HOLE), (W - HOLE, H - HOLE)]):
        P(ref, hx, hy, 0, "c")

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
