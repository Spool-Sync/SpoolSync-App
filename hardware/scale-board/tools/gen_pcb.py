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

ROOT = os.path.abspath(os.path.join(HERE, ".."))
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
    P("U8", 35.6, 17.8, 0, "tl")
    # decoupling above (VDD pin 26) and below (VIO 14 / VCC 13) the QFN; right side kept free for CAN pins
    P("C26", 37.2, 15.6, 0, "tl")
    P("C27", 34.4, 24.4, 0, "tl"); P("C28", 34.4, 26.2, 0, "tl"); P("C29", 40.6, 24.4, 0, "tl")   # gap under pins 10-12 for escape vias
    P("R17", 30.4, 27.0, 0, "tl")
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

MIN_DRILL, MIN_PAD = 0.3, 0.6
LOCAL_LIB = "scale-board"
LOCAL_LIB_DIR = os.path.join(ROOT, "scale-board.pretty")

def make_local_footprints():
    """Project-library copies of footprints we modify (edited as S-expressions;
    KiCad 10's Python bindings can't save footprint libraries)."""
    from sexp import dump, Sym
    os.makedirs(LOCAL_LIB_DIR, exist_ok=True)
    tbl = os.path.join(ROOT, "fp-lib-table")
    open(tbl, "w").write('(fp_lib_table\n  (version 7)\n  (lib (name "%s")(type "KiCad")(uri "${KIPRJMOD}/scale-board.pretty")(options "")(descr "Project footprints"))\n)\n' % LOCAL_LIB)
    src = parse(open(f"{FPDIR}/RF_Module.pretty/ESP32-S3-WROOM-1.kicad_mod").read())[0]
    name = "ESP32-S3-WROOM-1_Via0.3mm"
    src[1] = name
    for e in src:
        if isinstance(e, list) and e and e[0] == "descr":
            e[1] = "ESP32-S3-WROOM-1; ground-pad thermal vias enlarged 0.2 -> 0.3 mm drill (PCBWay standard). " + e[1]
        if isinstance(e, list) and e and e[0] == "pad":
            dr, sz = find1(e, "drill"), find1(e, "size")
            if dr and len(dr) > 1 and float(dr[1]) < MIN_DRILL:
                dr[1] = MIN_DRILL
                if sz and float(sz[1]) < MIN_PAD: sz[1] = MIN_PAD; sz[2] = MIN_PAD
    open(os.path.join(LOCAL_LIB_DIR, name + ".kicad_mod"), "w").write(dump(src) + "\n")

NETCLASSES = {
    # name: (track, clearance, via_dia, via_drill, patterns)
    # 0.4 mm outer 1 oz ≈ 1.2 A at +10 °C; worst-case board draw is ~0.9 A
    "Power":  (0.40, 0.20, 0.8, 0.4, ["+5V", "VBUS", "/V_NFC", "GND"]),
    # 3V3 peaks ~0.5 A (ESP32 TX); 0.3 mm ≈ 1 A and fits the 0.5 mm-pitch QFN pins
    "Supply3V3": (0.30, 0.15, 0.6, 0.3, ["+3V3"]),
    "Analog": (0.30, 0.15, 0.6, 0.3, ["/AVDD*", "/CELL*"]),
    "CAN":    (0.30, 0.15, 0.6, 0.3, ["/CANH", "/CANL"]),
    "USB":    (0.30, 0.15, 0.6, 0.3, ["/USB_DP", "/USB_DN"]),
}
# Stack-up: F.Cu signal | In1.Cu solid GND plane | In2.Cu signal + power traces | B.Cu signal + GND pour
PLANES = {pcbnew.In1_Cu: "GND"}

def setup_rules(board):
    ds = board.GetDesignSettings()
    ds.m_TrackMinWidth = mm(0.15)
    ds.m_MinClearance = mm(0.15)
    ds.m_ViasMinSize = mm(0.6)
    ds.m_ViasMinAnnularWidth = mm(0.13)
    ds.m_MinThroughDrill = mm(0.3)
    ds.m_HoleToHoleMin = mm(0.25)
    ds.m_HoleClearance = mm(0.2)
    ds.m_CopperEdgeClearance = mm(0.3)
    ns = ds.m_NetSettings
    d = ns.GetDefaultNetclass()
    d.SetTrackWidth(mm(0.2)); d.SetClearance(mm(0.15)); d.SetViaDiameter(mm(0.6)); d.SetViaDrill(mm(0.3))
    ns.ClearNetclassPatternAssignments()
    for name, (tw, cl, vd, vdr, pats) in NETCLASSES.items():
        nc = pcbnew.NETCLASS(name)
        nc.SetTrackWidth(mm(tw)); nc.SetClearance(mm(cl)); nc.SetViaDiameter(mm(vd)); nc.SetViaDrill(mm(vdr))
        ns.SetNetclass(name, nc)
        for pat in pats:
            ns.SetNetclassPatternAssignment(pat, name)
    for layer in (pcbnew.In1_Cu, pcbnew.In2_Cu):
        board.SetLayerType(layer, pcbnew.LT_POWER if layer in PLANES else pcbnew.LT_SIGNAL)

def write_project(path):
    """Net classes + design rules live in the .kicad_pro (KiCad 6+)."""
    import json
    pro = json.load(open(path)) if os.path.exists(path) else {}
    pro.setdefault("meta", {"filename": os.path.basename(path), "version": 3})
    def cls(name, tw, cl, vd, vdr, prio):
        return {"name": name, "track_width": tw, "clearance": cl, "via_diameter": vd, "via_drill": vdr,
                "microvia_diameter": 0.3, "microvia_drill": 0.1, "diff_pair_width": 0.2, "diff_pair_gap": 0.25,
                "diff_pair_via_gap": 0.25, "wire_width": 6, "bus_width": 12, "line_style": 0,
                "pcb_color": "rgba(0, 0, 0, 0.000)", "schematic_color": "rgba(0, 0, 0, 0.000)", "priority": prio}
    classes = [cls("Default", 0.2, 0.15, 0.6, 0.3, 2147483647)]
    patterns = []
    for i, (name, (tw, cl, vd, vdr, pats)) in enumerate(NETCLASSES.items()):
        classes.append(cls(name, tw, cl, vd, vdr, i))
        patterns += [{"netclass": name, "pattern": p} for p in pats]
    pro["net_settings"] = {"classes": classes, "meta": {"version": 4}, "net_colors": None,
                           "netclass_assignments": None, "netclass_patterns": patterns}
    rules = pro.setdefault("board", {}).setdefault("design_settings", {}).setdefault("rules", {})
    rules.update({"min_clearance": 0.15, "min_track_width": 0.15, "min_via_diameter": 0.6,
                  "min_via_annular_width": 0.13, "min_through_hole_diameter": 0.3, "min_hole_to_hole": 0.25,
                  "min_hole_clearance": 0.2, "min_copper_edge_clearance": 0.3, "min_connection": 0.0,
                  "min_silk_clearance": 0.0, "min_text_height": 0.8, "min_text_thickness": 0.12,
                  "solder_mask_to_copper_clearance": 0.0, "min_microvia_diameter": 0.2, "min_microvia_drill": 0.1})
    json.dump(pro, open(path, "w"), indent=2)

def add_zone(board, layer, netname, inset=0.0, priority=0, solid=False):
    z = pcbnew.ZONE(board)
    z.SetLayer(layer)
    z.SetNet(board.FindNet(netname))
    z.SetAssignedPriority(priority)
    o = z.Outline()
    o.NewOutline()
    for x, y in [(inset, inset), (W - inset, inset), (W - inset, H - inset), (inset, H - inset)]:
        o.Append(mm(x), mm(y))
    z.SetMinThickness(mm(0.2))
    z.SetLocalClearance(mm(0.25))
    z.SetPadConnection(pcbnew.ZONE_CONNECTION_FULL if solid else pcbnew.ZONE_CONNECTION_THERMAL)
    z.SetThermalReliefGap(mm(0.3)); z.SetThermalReliefSpokeWidth(mm(0.4))
    board.Add(z)
    return z

def main():
    make_local_footprints()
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
        libdir = LOCAL_LIB_DIR if lib == LOCAL_LIB else f"{FPDIR}/{lib}.pretty"
        fp = pcbnew.FootprintLoad(libdir, name)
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
    setup_rules(board)
    for layer, net in PLANES.items():
        add_zone(board, layer, net)
    pcbnew.SaveBoard(PCB, board)
    write_project(PCB.replace(".kicad_pcb", ".kicad_pro"))
    print(f"wrote {os.path.relpath(PCB)}  {W} x {H} mm, {len(fps)} footprints")

if __name__ == "__main__":
    main()
