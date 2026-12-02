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

import design as _design
R_B = _design.BOARD_R                 # Ø160 mm round board
W = H = 2 * R_B                       # bounding square (origin top-left; centre at (R_B, R_B))
# NFC1 coil around the spool-holder base, LED ring just outside it, copper-free disc
COIL = dict(turns=3, r_out=29.0, w=0.8, s=0.5, feed_deg=4.0, r_pad=31.4, keepout_r=30.6)
RING = dict(n=12, r=33.0, r_gnd=31.8, r_5v=34.3, gap_deg=14.0, r_feed=36.6)
VOID_R = 35.6                       # no pours / planes inside this radius (around the holder centre)
SLOT_W = 1.0                        # radial cut in every plane from the void to the edge (no shorted turn)
SLOT_DEG = 165.0                    # between J7 (150°) and J10 (180°)
# ESP32 module sits inside the circle; its antenna hangs over a notch cut from the top edge
ESP_SHIFT = 7.3                     # module moved this far in from the edge (antenna end 1 mm inside)
NOTCH_HW, NOTCH_V = 11.0, 7.0       # notch half-width and depth (to where the module's pads start)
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
#  y=0 ┌ESP32──┬J9 printer┬───USB-C J1───┬J6 Prusa NFC┬────────────┐
#      │U3 btns│ CAN#2    │  power/3V3   │  CAN#1     │ NFC pwr sw │
#      │       ╭────────── LED ring ──────────╮       │            │
#  J7, │ slot ═│  ╭──── NFC1 coil ────╮       │◄feed  │ NFC reader1│
#  J10 │       │  │  holder base Ø46  │       │       │  + ring buf│
#      │       │  ╰───────────────────╯       │       │            │
#      │       ╰──────────────────────────────╯       │            │
#      │ CELL1 CELL2   NFC reader 2  J8     CELL3 CELL4             │
#  y=H └──────────────────────────────────────────────────────────────┘
HOLDER_C = (W / 2, H / 2)

def place_reader(P, U, caps, Y, Ls, Rcs, ux, uy, horizontal=False):
    """ST25R3916B block around U centred at (ux, uy).  caps in design.nfc_reader order.
    Supplies left, crystal above, RX divider right, VDD_RF/TX/AM row under the chip;
    RF rows (EMC L/C0, matching) below (vertical) or to the right (horizontal)."""
    (c_io, c_vdd1, c_vdd2, c_tx1, c_tx2, c_d1, c_d2, c_a1, c_a2, c_rf1, c_rf2, c_am1, c_am2, c_agd1, c_agd2,
     c_x1, c_x2, c_emc1, c_emc2, m11, m12, m13, m14, m21, m22, m23, m24, rx11, rx12, rx21, rx22) = caps
    P(U, ux, uy, 0, "c")
    for k, ref in enumerate([c_io, c_vdd1, c_vdd2, c_d1, c_d2, c_a1, c_a2]): P(ref, ux - 7.0, uy - 5.4 + 1.5 * k, 0, "tl")
    P(Y, ux - 3.0, uy - 8.0, 0, "tl"); P(c_x1, ux + 1.2, uy - 8.0, 0, "tl"); P(c_x2, ux + 1.2, uy - 6.2, 0, "tl")
    P(Rcs, *((ux - 7.0, uy + 5.6) if horizontal else (ux + 4.6, uy - 8.0)), 0, "tl")
    for k, ref in enumerate([rx11, rx12, rx21, rx22, c_agd1, c_agd2]): P(ref, ux + 4.0, uy - 3.6 + 1.5 * k, 0, "tl")
    x = ux - 3.6
    for ref in [c_tx1, c_tx2, c_rf1, c_rf2, c_am1, c_am2]:
        P(ref, x, uy + 5.6, 90, "tl"); x += 1.7
    rows = [[Ls[0], c_emc1, m11, m12], [Ls[1], c_emc2, m21, m22], [m13, m14, m23, m24]]
    for r, row in enumerate(rows):
        x, y = (ux + 7.8, uy - 4.0 + 2.8 * r) if horizontal else (ux - 7.0, uy + 9.4 + 2.8 * r)
        for ref in row:
            P(ref, x, y, 0, "tl"); x += 3.6 if ref.startswith("L") else 3.2

def floorplan(fps):
    """Round board.  Edge blocks are laid out as if they sat on the TOP edge (connector at
    the top, parts below it, u = lateral offset, v = depth from the edge) or the BOTTOM edge,
    then the group is rotated about the centre to its angle in design.EDGE."""
    import math
    cx, cy = HOLDER_C
    top0, bot0 = cy - R_B, cy + R_B
    def T(ref, u, v, rot=0, anchor="tl", box="crtyd"): place(fps[ref], cx + u, top0 + v, rot, anchor, box)
    def B(ref, u, v, rot=0, anchor="tl", box="crtyd"): place(fps[ref], cx + u, bot0 - v, rot, anchor, box)
    def turn(refs, deg):
        for r in refs:
            fps[r].Rotate(pcbnew.VECTOR2I(mm(cx), mm(cy)), pcbnew.EDA_ANGLE(deg, pcbnew.DEGREES_T))
    ang = lambda ref: _design.EDGE[ref][0]
    # ── ESP32 at 90° (top): module antenna overhangs the edge
    esp = [("U3", 9.8, 1.2, 0, "tl", "pads"), ("C5", 4.8, 10.4, 90), ("C6", 7.0, 10.4, 90), ("R8", 4.8, 14.6, 90),
           ("D2", 7.0, 14.6, 90), ("TP1", 1.2, 18.8, 0), ("TP2", 1.2, 21.6, 0), ("TP3", 1.2, 24.4, 0),
           ("R6", 4.8, 19.0, 90), ("C7", 6.6, 19.0, 90), ("R7", 4.8, 23.0, 90), ("SW1", 9.8, 22.0, 0), ("SW2", 18.4, 22.0, 0)]
    for e in esp: T(e[0], e[1] - 19.2, e[2] + ESP_SHIFT, *e[3:])
    # ── USB-C + protection + power mux + 3V3 at 60°
    # (everything but J1 sits deeper than 10 mm so the edge LEDs either side stay clear)
    usb = [("U1", -12.0, 10.2), ("R1", -6.6, 10.6), ("R2", -3.4, 10.6), ("R3", 0.2, 10.6), ("R4", 3.4, 10.6),
           ("C2", 6.6, 10.6), ("C1", -11.6, 14.2), ("F1", -7.2, 13.8), ("U15", -2.4, 13.2), ("C114", 1.0, 13.2),
           ("C115", 4.2, 13.2), ("R34", 7.4, 13.2), ("U2", -11.6, 16.8), ("C3", -6.6, 16.2), ("C4", -3.4, 16.2),
           ("R35", 0.4, 16.0), ("R36", 3.6, 16.0), ("R37", 6.8, 16.0), ("R5", -6.6, 18.6), ("D1", -3.4, 18.6)]
    T("J1", 0, -0.6, 180, "t")
    for r, u, v in usb: T(r, u, v + 2.2)            # room for the USB-C label
    turn(["J1"] + [u[0] for u in usb], ang("J1") - 90)
    # ── Prusa NFC port + CAN#1 + its power switch at 30°
    can1 = [("J6", 69.4, 0.4, 180), ("Y1", 72.2, 11.4, 90), ("C24", 71.8, 15.8, 0), ("C25", 71.8, 17.6, 0),
            ("U8", 76.0, 11.6, 0), ("C26", 82.6, 11.4, 90), ("C29", 84.4, 11.4, 90), ("C27", 75.4, 18.6, 0),
            ("C28", 80.0, 18.6, 0), ("R17", 71.8, 19.8, 0), ("R18", 75.4, 20.8, 0), ("JP1", 78.8, 20.8, 0),
            ("D3", 83.6, 19.4, 0), ("U9", 87.6, 11.2, 0), ("R19", 92.0, 11.2, 90), ("R20", 93.7, 11.2, 90),
            ("C30", 95.4, 11.2, 90), ("R21", 87.6, 15.0, 90), ("D4", 89.3, 15.0, 90), ("C31", 91.0, 15.0, 90)]
    for r, x, y, rot in can1: T(r, x - 75.7, y + (0 if r == "J6" else 3.6), rot)   # room for pin labels
    turn([c[0] for c in can1], ang("J6") - 90)
    # ── printer port + CAN#2 at 120°
    can2 = [("J9", 30.0, 0.4, 180), ("U11", 29.6, 11.6, 0), ("Y3", 36.6, 11.4, 90), ("C66", 40.6, 11.4, 0),
            ("C67", 40.6, 13.2, 0), ("D5", 40.6, 15.4, 0), ("R29", 36.4, 16.0, 0), ("C68", 29.4, 18.6, 0),
            ("C70", 35.4, 18.6, 0), ("C69", 29.4, 20.6, 0), ("C71", 35.4, 20.6, 0), ("R27", 29.4, 22.8, 0),
            ("R28", 29.4, 24.8, 0), ("R30", 32.8, 22.8, 0), ("JP2", 36.6, 22.6, 0), ("JP3", 32.8, 24.8, 0)]
    for r, x, y, rot in can2: T(r, x - 36.3, y + (0 if r == "J9" else 3.6), rot)
    turn([c[0] for c in can2], ang("J9") - 90)
    # ── I2C at 150°, external LED strip at 180°
    T("J7", -5.5, 0.4, 180); T("R22", -1.8, 14.0, 90); T("R23", 0.0, 14.0, 90)
    turn(["J7", "R22", "R23"], ang("J7") - 90)
    T("J10", -4.5, 0.4, 180); T("U13", -2.2, 14.4); T("R26", 2.6, 14.6); T("C64", 6.4, 14.2, 90); T("C65", -6.4, 14.0, 90)
    turn(["J10", "U13", "R26", "C64", "C65"], ang("J10") - 90)
    # ── J8 (external coil) + NFC reader 2 at 210°
    P = lambda ref, *a, **k: place(fps[ref], *a, **k)
    T("J8", -6.5, 0.4, 180)
    caps2 = [f"C{k}" for k in range(32, 63)]
    place_reader(P, "U10", caps2, "Y2", ("L1", "L2"), "R24", cx - 10.0, top0 + 20.0, horizontal=True)
    r2 = ["J8", "U10", "Y2", "L1", "L2", "R24"] + caps2
    turn(r2, ang("J8") - 90)
    # ── NFC reader 1 at 0°, next to the coil feed; ring data buffer under it
    caps1 = [f"C{k}" for k in range(72, 103)]
    place_reader(P, "U14", caps1, "Y4", ("L3", "L4"), "R31", cx + 46.0, cy - 7.6)
    for ref, a in (("R32", COIL["feed_deg"]), ("R33", -COIL["feed_deg"])):
        P(ref, cx + 36.0 * math.cos(math.radians(a)), cy - 36.0 * math.sin(math.radians(a)), 0, "c")
    P("U12", cx + 38.0, cy + 12.6, 0, "tl"); P("R25", cx + 42.8, cy + 13.0, 0, "tl"); P("C63", cx + 46.4, cy + 12.6, 90, "tl")
    # ── load-cell channels, laid out on the bottom edge then turned to their angles
    cw = 11.0
    for n in range(1, 5):
        U, Q, J = f"U{3 + n}", f"Q{n}", f"J{1 + n}"
        refs = [J, U, Q, f"R{7 + 2*n}", f"R{8 + 2*n}", f"C{4 + 4*n}", f"C{5 + 4*n}", f"C{6 + 4*n}", f"C{7 + 4*n}"]
        B(J, -cw / 2, -0.4, 0, "bl")
        B(U, 0, 15.2, 90, "c")                          # pins 1-8 (INA±) face the connector
        x = -cw / 2 + 0.2
        for ref, rot, w in [(Q, 0, 4.0), (f"R{7 + 2*n}", 90, 1.6), (f"R{8 + 2*n}", 90, 1.6), (f"C{4 + 4*n}", 90, 2.0)]:
            B(ref, x, 22.8, rot); x += w
        x = -cw / 2 + 1.0
        for ref in [f"C{5 + 4*n}", f"C{6 + 4*n}", f"C{7 + 4*n}"]:
            B(ref, x, 11.0); x += 3.1
        turn(refs, ang(J) - 270)
    # ── M4 mounting holes inside the edge ring
    for ref, a in zip(["H1", "H2", "H3", "H4"], MOUNT_DEG):
        P(ref, cx + MOUNT_R * math.cos(math.radians(a)), cy - MOUNT_R * math.sin(math.radians(a)), 0, "c")
    # ── spool holder + coil at the centre, LED rings
    for ref in ("H5", "AE1"):
        fps[ref].SetOrientationDegrees(0); fps[ref].SetPosition(pcbnew.VECTOR2I(mm(cx), mm(cy)))
    place_ring(fps)
    place_outer_ring(fps)

MOUNT_R, MOUNT_DEG = 68.5, (41.25, 138.75, 243.75, 333.75)   # half-way between edge-ring LEDs

def place_outer_ring(fps):
    """Edge ring at design.OUTER angles, r = OUTER_RING_R: same rule as the inner ring
    (rotation = angle − 90°), 100 nF radially just inboard of each LED."""
    import math
    cx, cy = HOLDER_C
    pol = lambda r, d: (cx + r * math.cos(math.radians(d)), cy - r * math.sin(math.radians(d)))
    for k, a in enumerate(_design.OUTER):
        place(fps[f"D{7 + _design.N_RING + k}"], *pol(_design.OUTER_RING_R, a), (a - 90) % 360, "c", "pads")
        place(fps[f"C{200 + k}"], *pol(_design.OUTER_RING_R - 3.4, a), (a - 180) % 360, "c", "pads")

def ring_angles():
    """LED angles (screen degrees, 0 = right, counter-clockwise positive), evenly over the
    ring with the gap (coil + LED feeds) centred on 0°."""
    g, n = RING["gap_deg"], RING["n"]
    return [g + (360 - 2 * g) * k / (n - 1) for k in range(n)]

def place_ring(fps):
    """Inner WS2812B-2020 ring at r = RING.r.  Rotation = angle − 90°: the footprint's top
    (DOUT, VDD) faces outward and DOUT faces the next LED counter-clockwise, so every LED
    sits square to the circle.  100 nF caps radial (pad 1 = +5V outward) between neighbours."""
    import math
    cx, cy = HOLDER_C
    pol = lambda r, d: (cx + r * math.cos(math.radians(d)), cy - r * math.sin(math.radians(d)))
    angs = ring_angles()
    for k, a in enumerate(angs):
        place(fps[f"D{7 + k}"], *pol(RING["r"], a), (a - 90) % 360, "c", "pads")
        if k + 1 < len(angs):
            m = (a + angs[k + 1]) / 2
            place(fps[f"C{103 + k}"], *pol(RING["r"], m), (m - 180) % 360, "c", "pads")

def add_void(board):
    """Copper-free disc around the coil + LED ring, and a radial cut in every plane from the
    disc to the board edge so no plane forms a closed turn around the coil."""
    import math
    cx, cy = HOLDER_C
    def rule(pts, tracks):
        z = pcbnew.ZONE(board)
        z.SetIsRuleArea(True)
        z.SetDoNotAllowZoneFills(True); z.SetDoNotAllowTracks(not tracks); z.SetDoNotAllowVias(not tracks)
        z.SetDoNotAllowPads(False); z.SetDoNotAllowFootprints(False)
        ls = pcbnew.LSET()
        for l in (pcbnew.F_Cu, pcbnew.In1_Cu, pcbnew.In2_Cu, pcbnew.B_Cu): ls.AddLayer(l)
        z.SetLayerSet(ls)
        o = z.Outline(); o.NewOutline()
        for x, y in pts: o.Append(mm(x), mm(y))
        board.Add(z)
    rule([(cx + VOID_R * math.cos(2 * math.pi * k / 96), cy + VOID_R * math.sin(2 * math.pi * k / 96)) for k in range(96)], True)
    t = math.radians(SLOT_DEG); ux, uy = math.cos(t), -math.sin(t); nx, ny = -uy, ux
    r0, r1, hw = VOID_R - 0.5, R_B + 0.5, SLOT_W / 2
    rule([(cx + ux * r + nx * w, cy + uy * r + ny * w) for r, w in ((r0, -hw), (r1, -hw), (r1, hw), (r0, hw))], True)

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
    # Prusa CORE One spool holder: base outline + keep-out courtyard, 4 M3 holes with a copper
    # keep-out under the screw heads, and slots for the two locating keys
    import math
    def ring(cx, cy, r, n=24):
        return " ".join(f"(xy {cx + r * math.cos(a * 2 * math.pi / n):.3f} {cy + r * math.sin(a * 2 * math.pi / n):.3f})" for a in range(n))
    holes = [(sx * 13.0, sy * 13.0) for sx in (-1, 1) for sy in (-1, 1)]
    body = ['(footprint "SpoolHolder_CoreOne" (version 20241229) (generator "scale-board") (layer "F.Cu")',
            '(descr "Prusa CORE One spool holder (printables 1167816 spool-holder-r1): Ø46.4 base, 4x M3 on 26 mm square, 2 key slots. No parts under the base.")',
            '(attr exclude_from_pos_files exclude_from_bom)',
            '(property "Reference" "H5" (at 0 -24.6 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))',
            '(property "Value" "CORE One spool holder" (at 0 0 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))',
            '(fp_circle (center 0 0) (end 23.2 0) (stroke (width 0.15) (type solid)) (fill no) (layer "F.SilkS"))',
            '(fp_circle (center 0 0) (end 23.7 0) (stroke (width 0.05) (type solid)) (fill no) (layer "F.CrtYd"))',
            '(fp_circle (center 0 0) (end 23.2 0) (stroke (width 0.1) (type solid)) (fill no) (layer "F.Fab"))']
    for x, y in holes:
        body.append(f'(pad "" np_thru_hole circle (at {x} {y}) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))')
        body.append('(zone (net 0) (net_name "") (layers "F.Cu" "In1.Cu" "In2.Cu" "B.Cu") (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.25)'
                    ' (keepout (tracks not_allowed) (vias not_allowed) (pads allowed) (copperpour not_allowed) (footprints allowed))'
                    f' (fill (thermal_gap 0.5) (thermal_bridge_width 0.5)) (polygon (pts {ring(x, y, 3.2)})))')
        body.append(f'(fp_circle (center {x} {y}) (end {x + 2.95} {y}) (stroke (width 0.15) (type solid)) (fill no) (layer "F.SilkS"))')
    for y in (-13.7, 13.7):
        body.append(f'(pad "" np_thru_hole oval (at 0 {y}) (size 8 3) (drill oval 8 3) (layers "*.Cu" "*.Mask"))')
    open(os.path.join(LOCAL_LIB_DIR, "SpoolHolder_CoreOne.kicad_mod"), "w").write("\n".join(body) + "\n)\n")
    # NFC1 coil around the holder base: 3-turn spiral on F.Cu, inner end returns on B.Cu.
    # Net-tie footprint (pads 1/2 joined by its own copper), with a keep-out disc so the
    # router stays off the winding.
    c = COIL
    pitch = c["w"] + c["s"]
    r0 = c["r_out"] - c["w"] / 2                     # centreline of the outer turn
    a0, a1 = math.radians(c["feed_deg"]), -math.radians(c["feed_deg"])
    sweep = c["turns"] * 2 * math.pi - (a0 - a1)     # start at +feed, end at -feed
    pts, steps = [], 360
    for k in range(steps + 1):
        t = sweep * k / steps
        r = r0 - pitch * t / (2 * math.pi)
        pts.append((r * math.cos(a0 - t), -r * math.sin(a0 - t)))
    r_end = r0 - pitch * sweep / (2 * math.pi)
    fx = lambda r, ang: (r * math.cos(ang), -r * math.sin(ang))
    p1, p2, pin = fx(c["r_pad"], a0), fx(c["r_pad"], a1), pts[-1]
    line = lambda a, b, layer: (f'(fp_line (start {a[0]:.4f} {a[1]:.4f}) (end {b[0]:.4f} {b[1]:.4f}) '
                                f'(stroke (width {c["w"]}) (type solid)) (layer "{layer}"))')
    body = ['(footprint "NFC_Coil_Holder" (version 20241229) (generator "scale-board") (layer "F.Cu")',
            f'(descr "13.56 MHz loop: {c["turns"]} turns, r_out {c["r_out"]} mm, {c["w"]}/{c["s"]} mm, around the CORE One holder base")',
            '(attr exclude_from_pos_files exclude_from_bom)',
            '(net_tie_pad_groups "1,2")',
            '(property "Reference" "AE1" (at 0 25.5 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))',
            '(property "Value" "NFC coil" (at 0 27 0) (layer "F.Fab") (effects (font (size 1 1) (thickness 0.15))))']
    body += [line(pts[k], pts[k + 1], "F.Cu") for k in range(steps)]
    body.append(line(fx(r0, a0), p1, "F.Cu"))                                   # outer start → pad 1
    body.append(line(pin, p2, "B.Cu"))                                          # inner end → pad 2 (under the turns)
    body.append(f'(pad "1" smd circle (at {p1[0]:.4f} {p1[1]:.4f}) (size 1.2 1.2) (layers "F.Cu" "F.Mask"))')
    body.append(f'(pad "2" thru_hole circle (at {pin[0]:.4f} {pin[1]:.4f}) (size 0.9 0.9) (drill 0.4) (layers "*.Cu"))')
    body.append(f'(pad "2" thru_hole circle (at {p2[0]:.4f} {p2[1]:.4f}) (size 1.2 1.2) (drill 0.5) (layers "*.Cu" "*.Mask"))')
    body.append('(zone (net 0) (net_name "") (layers "F.Cu" "In1.Cu" "In2.Cu" "B.Cu") (hatch edge 0.5) (connect_pads (clearance 0)) (min_thickness 0.25)'
                ' (keepout (tracks not_allowed) (vias not_allowed) (pads allowed) (copperpour not_allowed) (footprints allowed))'
                f' (fill (thermal_gap 0.5) (thermal_bridge_width 0.5)) (polygon (pts {ring(0, 0, c["keepout_r"], 72)})))')
    open(os.path.join(LOCAL_LIB_DIR, "NFC_Coil_Holder.kicad_mod"), "w").write("\n".join(body) + "\n)\n")
    for old in ("SpoolHolder_M3", "SpoolHolder_Key"):
        f = os.path.join(LOCAL_LIB_DIR, old + ".kicad_mod")
        if os.path.exists(f): os.remove(f)

NETCLASSES = {
    # name: (track, clearance, via_dia, via_drill, patterns)
    # 0.4 mm outer 1 oz ≈ 1.2 A at +10 °C; worst-case board draw is ~0.9 A
    "Power":  (0.40, 0.20, 0.8, 0.4, ["+5V", "VBUS", "/V_NFC", "/V_PRINTER*", "GND"]),
    # 3V3 peaks ~0.5 A (ESP32 TX); 0.3 mm ≈ 1 A and fits the 0.5 mm-pitch QFN pins
    "Supply3V3": (0.30, 0.15, 0.6, 0.3, ["+3V3", "/NFC?_VDD_*", "/NFC?_AGD"]),
    # NFC antenna drive: ~140 mA rms per side at 13.56 MHz
    "RF":     (0.30, 0.20, 0.6, 0.3, ["/NFC?_RFO*", "/NFC?_EMC*", "/NFC?_ANT*", "/NFC?_COIL*"]),
    "Analog": (0.30, 0.15, 0.6, 0.3, ["/AVDD*", "/CELL*"]),
    "CAN":    (0.30, 0.15, 0.6, 0.3, ["/CANH", "/CANL", "/CAN2H", "/CAN2L"]),
    "USB":    (0.30, 0.15, 0.6, 0.3, ["/USB_DP", "/USB_DN"]),
}
# Stack-up: F.Cu signal | In1.Cu solid GND plane | In2.Cu solid +5V plane | B.Cu signal + GND pour
PLANES = {pcbnew.In1_Cu: "GND", pcbnew.In2_Cu: "+5V"}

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
    import math
    for k in range(180):
        t = 2 * math.pi * k / 180
        o.Append(mm(R_B + (R_B - inset) * math.cos(t)), mm(R_B + (R_B - inset) * math.sin(t)))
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
    # circle with a notch under the ESP32 antenna at the top
    import math
    t0 = math.asin(NOTCH_HW / R_B)
    pts = [(R_B + R_B * math.sin(t), R_B - R_B * math.cos(t)) for t in
           [t0 + (2 * math.pi - 2 * t0) * k / 359 for k in range(360)]]
    pts += [(R_B - NOTCH_HW, NOTCH_V), (R_B + NOTCH_HW, NOTCH_V)]
    r = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_POLY)
    r.SetPolyPoints([pcbnew.VECTOR2I(mm(x), mm(y)) for x, y in pts])
    r.SetFilled(False)
    r.SetLayer(pcbnew.Edge_Cuts); r.SetWidth(mm(0.1))
    board.Add(r)
    setup_rules(board)
    for layer, net in PLANES.items():
        add_zone(board, layer, net)
    add_void(board)
    pcbnew.SaveBoard(PCB, board)
    write_project(PCB.replace(".kicad_pcb", ".kicad_pro"))
    print(f"wrote {os.path.relpath(PCB)}  {W} x {H} mm, {len(fps)} footprints")

if __name__ == "__main__":
    main()
