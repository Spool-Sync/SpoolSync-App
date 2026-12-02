#!/usr/bin/env python3
"""Silkscreen clean-up + human-readable labels on the routed board.

- Values are hidden (they're in the BOM).
- Small passives keep their reference only on F.Fab (assembly drawing), so the
  silkscreen stays readable; ICs, connectors, buttons, LEDs keep theirs.
- Adds connector labels (CELL 1-4 with pin order, NFC, I2C, USB, RST/BOOT) and
  a title block on the silkscreen.
"""
import os, sys
import pcbnew
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_pcb

PCB = gen_pcb.PCB
mm, V = pcbnew.FromMM, pcbnew.VECTOR2I
KEEP_ON_SILK = ("U", "SW")                      # connectors get plain-language labels instead
FAB_ONLY = {"U8", "U3", "U9", "U11", "U12", "U13"}                        # crowded by neighbours; module is unmistakable anyway
TEXT_H, TEXT_T = 0.8, 0.12

def text(board, s, x, y, size=1.0, rot=0, layer=pcbnew.F_SilkS, bold=False, width=None):
    t = pcbnew.PCB_TEXT(board)
    t.SetText(s); t.SetLayer(layer)
    t.SetPosition(V(mm(x), mm(y)))
    t.SetTextSize(V(mm(width or size), mm(size))); t.SetTextThickness(mm(max(0.12, size * 0.15)))
    t.SetTextAngleDegrees(rot); t.SetBold(bold)
    board.Add(t)

# ── 3D models ───────────────────────────────────────────────────────────────
SHAPES = os.path.join(gen_pcb.ROOT, "scale-board.3dshapes")
LIB3D = "${KICAD10_3DMODEL_DIR}"
SUBSTITUTE_MODELS = {   # library has an equivalent model under another name
    "VQFN-28-1EP_5x5mm_P0.5mm_EP3.25x3.25mm": LIB3D + "/Package_DFN_QFN.3dshapes/QFN-28-1EP_5x5mm_P0.5mm_EP3.35x3.35mm.step",
}
# Block models for parts KiCad ships no model for: (box list in footprint-local mm,
# measured from the footprint's fab outline: [(x0, y0, x1, y1, z0, z1, rgb)])
def fab_box(lib, name):
    fp = pcbnew.FootprintLoad(f"{gen_pcb.FPDIR}/{lib}.pretty", name)
    xs, ys = [], []
    for g in fp.GraphicalItems():
        if g.GetLayer() == pcbnew.F_Fab and g.GetClass() != "PCB_TEXT":
            bb = g.GetBoundingBox()
            xs += [pcbnew.ToMM(bb.GetLeft()), pcbnew.ToMM(bb.GetRight())]
            ys += [pcbnew.ToMM(bb.GetTop()), pcbnew.ToMM(bb.GetBottom())]
    return min(xs), min(ys), max(xs), max(ys)

IVORY, SILVER, BLACK, DARK = (0.93, 0.91, 0.84), (0.78, 0.79, 0.80), (0.10, 0.10, 0.10), (0.25, 0.25, 0.27)
def block_models():
    m = {}
    x0, y0, x1, y1 = fab_box("Connector_Molex", "Molex_CLIK-Mate_502585-0470_1x04-1MP_P1.50mm_Horizontal")
    m["Molex_CLIK-Mate_502585-0470_1x04-1MP_P1.50mm_Horizontal"] = [(x0, y0, x1, y1, 0, 3.2, IVORY)]
    x0, y0, x1, y1 = fab_box("Connector_USB", "USB_C_Receptacle_HRO_TYPE-C-31-M-12")
    m["USB_C_Receptacle_HRO_TYPE-C-31-M-12"] = [(x0, y0, x1, y1, 0, 3.2, SILVER)]
    x0, y0, x1, y1 = fab_box("Button_Switch_SMD", "SW_Push_1P1T_XKB_TS-1187A")
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    m["SW_Push_1P1T_XKB_TS-1187A"] = [(x0, y0, x1, y1, 0, 1.3, BLACK), (x0, y0, x1, y1, 1.3, 1.5, SILVER),
                                      (cx - 1.2, cy - 1.2, cx + 1.2, cy + 1.2, 1.5, 2.5, DARK)]
    # WS2812B-2020: 2 × 2 × 0.84 mm white body with a clear lens
    m["LED_WS2812B-2020_PLCC4_2.0x2.0mm"] = [(-1, -1, 1, 1, 0, 0.6, (0.93, 0.93, 0.90)),
                                             (-0.75, -0.75, 0.75, 0.75, 0.6, 0.84, (0.97, 0.97, 0.85))]
    return m

def write_wrl(path, boxes):
    u = 1 / 2.54          # KiCad VRML unit = 0.1 inch; model y axis points up
    out = ["#VRML V2.0 utf8"]
    for x0, y0, x1, y1, z0, z1, rgb in boxes:
        out.append("Transform { translation %.4f %.4f %.4f children [ Shape { appearance Appearance { material "
                   "Material { diffuseColor %.2f %.2f %.2f specularColor 0.3 0.3 0.3 shininess 0.4 } } "
                   "geometry Box { size %.4f %.4f %.4f } } ] }"
                   % ((x0 + x1) / 2 * u, -(y0 + y1) / 2 * u, (z0 + z1) / 2 * u, *rgb,
                      (x1 - x0) * u, (y1 - y0) * u, (z1 - z0) * u))
    open(path, "w").write("\n".join(out) + "\n")

def assign_models(board):
    os.makedirs(SHAPES, exist_ok=True)
    blocks = block_models()
    for name, boxes in blocks.items():
        write_wrl(os.path.join(SHAPES, name + ".wrl"), boxes)
    for fp in board.GetFootprints():
        name = fp.GetFPID().GetLibItemName().wx_str() if hasattr(fp.GetFPID().GetLibItemName(), "wx_str") else str(fp.GetFPID().GetLibItemName())
        fn = SUBSTITUTE_MODELS.get(name) or (("${KIPRJMOD}/scale-board.3dshapes/%s.wrl" % name) if name in blocks else None)
        if fn:
            fp.Models().clear()
            m = pcbnew.FP_3DMODEL(); m.m_Filename = fn
            fp.Models().push_back(m)

# ── connector outlines + pin labels ─────────────────────────────────────────
PIN_LABELS = {
    "J2": ["E+", "E-", "S-", "S+"], "J3": ["E+", "E-", "S-", "S+"],
    "J4": ["E+", "E-", "S-", "S+"], "J5": ["E+", "E-", "S-", "S+"],
    "J6": ["-", "+", "G", "5V"],         # CAN-, CAN+, GND, +5V (Prusa PUB pin order)
    "J7": ["3V3", "GND", "SDA", "SCL"],
    "J8": ["A1", "A2", "G", "DI", "5V"],  # antenna board: RF pair, GND, LED data, +5V
    "J9": ["-", "+", "G", "5V"],         # printer PUB port (same pinout as J6)
    "J10": ["5V", "DI", "G"],            # external WS2812 strip
}
CONN_NAMES = {"J6": "NFC", "J7": "I2C", "J8": "ANT", "J9": "PRINTER", "J10": "LED"}
EDGE_INSET = 0.2

def outline_connector(board, fp):
    """Replace the footprint's own silkscreen (which runs off the board edge)
    with an outline of its body, clipped just inside the board and broken
    wherever it would cross a pad.  Returns the outline box."""
    xs, ys = [], []
    for g in fp.GraphicalItems():
        if g.GetLayer() == pcbnew.F_SilkS and g.GetClass() not in ("PCB_TEXT", "PCB_FIELD"):
            g.SetLayer(pcbnew.Dwgs_User)
        if g.GetLayer() == pcbnew.F_Fab and g.GetClass() not in ("PCB_TEXT", "PCB_FIELD"):
            bb = g.GetBoundingBox()
            xs += [pcbnew.ToMM(bb.GetLeft()), pcbnew.ToMM(bb.GetRight())]
            ys += [pcbnew.ToMM(bb.GetTop()), pcbnew.ToMM(bb.GetBottom())]
    W, H = gen_pcb.W, gen_pcb.H
    x0, y0 = max(min(xs), EDGE_INSET), max(min(ys), EDGE_INSET)
    x1, y1 = min(max(xs), W - EDGE_INSET), min(max(ys), H - EDGE_INSET)
    keep = 0.25 + 0.075                                  # silk-to-pad gap + half line width
    pads = []
    for p in fp.Pads():
        bb = p.GetBoundingBox()
        pads.append((pcbnew.ToMM(bb.GetLeft()) - keep, pcbnew.ToMM(bb.GetTop()) - keep,
                     pcbnew.ToMM(bb.GetRight()) + keep, pcbnew.ToMM(bb.GetBottom()) + keep))
    def draw(ax, ay, bx, by):
        horiz = ay == by
        lo, hi = (min(ax, bx), max(ax, bx)) if horiz else (min(ay, by), max(ay, by))
        cuts = []
        for l, t, r, b in pads:
            if horiz and t <= ay <= b: cuts.append((l, r))
            if not horiz and l <= ax <= r: cuts.append((t, b))
        pieces, cur = [], lo
        for c0, c1 in sorted(cuts):
            if c0 > cur: pieces.append((cur, min(c0, hi)))
            cur = max(cur, c1)
        if cur < hi: pieces.append((cur, hi))
        for u0, u1 in pieces:
            if u1 - u0 < 0.3: continue
            seg = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_SEGMENT)
            if horiz: seg.SetStart(V(mm(u0), mm(ay))); seg.SetEnd(V(mm(u1), mm(ay)))
            else: seg.SetStart(V(mm(ax), mm(u0))); seg.SetEnd(V(mm(ax), mm(u1)))
            seg.SetLayer(pcbnew.F_SilkS); seg.SetWidth(mm(0.15))
            board.Add(seg)
    draw(x0, y0, x1, y0); draw(x0, y1, x1, y1); draw(x0, y0, x0, y1); draw(x1, y0, x1, y1)
    return x0, y0, x1, y1

def pin_labels(board, fp, labels, box, name=None):
    """One small label per pin, just inboard of the connector (visible once the
    housing is fitted); optional connector name at the start of the row."""
    pads = sorted([p for p in fp.Pads() if p.GetNumber().isdigit()], key=lambda p: int(p.GetNumber()))
    W, H = gen_pcb.W, gen_pcb.H
    xs = [pcbnew.ToMM(p.GetPosition().x) for p in pads]
    if max(xs) - min(xs) < 0.1:                       # vertical row: connector on the left/right edge
        left = xs[0] < W / 2
        far = max if left else min
        pad_edge = far(pcbnew.ToMM(p.GetBoundingBox().GetRight() if left else p.GetBoundingBox().GetLeft()) for p in pads)
        inner = far(box[2] if left else box[0], pad_edge)
        x = inner + (1.3 if left else -1.3)
        for p, lab in zip(pads, labels):
            text(board, lab, x, pcbnew.ToMM(p.GetPosition().y), 0.8, width=0.6)
        if name:
            ys = [pcbnew.ToMM(p.GetPosition().y) for p in pads]
            text(board, name, x, min(ys) - 2.0, 0.8, width=0.7, bold=True)
        return
    top_edge = pcbnew.ToMM(pads[0].GetPosition().y) < H / 2
    pad_far = max if top_edge else min
    pad_edge = pad_far(pcbnew.ToMM(p.GetBoundingBox().GetBottom() if top_edge else p.GetBoundingBox().GetTop()) for p in pads)
    inner = pad_far(box[3] if top_edge else box[1], pad_edge)
    y = inner + (0.6 if top_edge else -0.6)
    for p, lab in zip(pads, labels):
        text(board, lab, pcbnew.ToMM(p.GetPosition().x), y, 0.8, width=0.6)
    if name:
        xs = [pcbnew.ToMM(p.GetPosition().x) for p in pads]
        text(board, name, min(xs) - 2.2, y, 0.8, width=0.7, bold=True)

def fp_center_bottom(fp):
    b = fp.GetCourtyard(pcbnew.F_CrtYd).BBox()
    return pcbnew.ToMM(b.GetCenter().x), pcbnew.ToMM(b.GetTop()), pcbnew.ToMM(b.GetBottom())

# ── round-board labels ──────────────────────────────────────────────────────
# Edge connectors: (name, per-pin labels, inward offset of the pin labels, of the name).
CONNECTORS = {
    "J1":  ("USB-C", None, 0, 2.6),
    "J2":  ("CELL 1", ["E+", "E-", "S-", "S+"], 2.4, 19.4), "J3": ("CELL 2", ["E+", "E-", "S-", "S+"], 2.4, 19.4),
    "J4":  ("CELL 3", ["E+", "E-", "S-", "S+"], 2.4, 19.4), "J5": ("CELL 4", ["E+", "E-", "S-", "S+"], 2.4, 19.4),
    "J6":  ("PRUSA NFC", ["-", "+", "G", "5V"], 2.0, 3.8),         # CAN-, CAN+, GND, +5V
    "J9":  ("PRINTER", ["-", "+", "G", "5V"], 2.0, 3.8),
    "J7":  ("I2C", ["3V3", "GND", "SDA", "SCL"], 2.4, 4.4),
    "J8":  ("EXT ANTENNA", ["A1", "A2", "GND", "LED", "5V"], 2.4, 4.4),
    "J10": ("LED STRIP", ["5V", "DATA", "GND"], 2.4, 4.4),
}
def upright(a):
    """Text rotation for a label sitting at board angle a (deg): tangential, never upside down."""
    a %= 360
    return a + 90 if 180 < a < 360 else a - 90

def label_board(board):
    import math, design
    cx, cy = gen_pcb.HOLDER_C
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        fp.Value().SetVisible(False)
        r = fp.Reference()
        r.SetTextSize(V(mm(TEXT_H), mm(TEXT_H))); r.SetTextThickness(mm(TEXT_T))
        if ref in FAB_ONLY or not ref.startswith(("U",)) or ref.startswith("U3"):
            r.SetLayer(pcbnew.F_Fab)
    assign_models(board)
    pos = lambda p: (pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y))
    for ref, (name, pins, d_pin, d_name) in CONNECTORS.items():
        fp = board.FindFootprintByReference(ref)
        a = design.EDGE[ref][0]
        ix, iy = -math.cos(math.radians(a)), math.sin(math.radians(a))          # toward the centre
        pads = sorted([p for p in fp.Pads() if p.GetNumber().isdigit()], key=lambda p: int(p.GetNumber()))
        if ref == "J1": pads = [p for p in fp.Pads()]
        mx = sum(pos(p)[0] for p in pads) / len(pads); my = sum(pos(p)[1] for p in pads) / len(pads)
        rot = upright(a)
        if pins:
            for p, lab in zip(pads, pins):
                x, y = pos(p)
                text(board, lab, x + ix * d_pin, y + iy * d_pin, 0.7, rot=rot, width=0.55)
        text(board, name, mx + ix * d_name, my + iy * d_name, 1.0, rot=rot, bold=True)
    def near(ref, dx, dy, s, size=0.8):
        fp = board.FindFootprintByReference(ref); c = fp.GetPosition()
        text(board, s, pcbnew.ToMM(c.x) + dx, pcbnew.ToMM(c.y) + dy, size)
    # buttons, LEDs and test pads of the ESP32 block (not rotated)
    for ref, label in (("SW1", "RESET"), ("SW2", "BOOT")):
        b = board.FindFootprintByReference(ref).GetCourtyard(pcbnew.F_CrtYd).BBox()
        text(board, label, pcbnew.ToMM(b.GetCenter().x), pcbnew.ToMM(b.GetBottom()) + 0.9, 0.9, bold=True)
    for ref, label in (("TP1", "TX"), ("TP2", "RX"), ("TP3", "GND")):
        near(ref, -2.6, 0, label, 0.7)
    # jumpers + power LED (labels follow their block's angle)
    for ref, label, a in (("JP1", "TERM", 30), ("JP2", "TERM", 120), ("JP3", "PRN 5V", 120), ("D1", "PWR", 60)):
        fp = board.FindFootprintByReference(ref); c = fp.GetPosition()
        ix, iy = -math.cos(math.radians(a)), math.sin(math.radians(a))
        text(board, label, pcbnew.ToMM(c.x) + ix * 2.0, pcbnew.ToMM(c.y) + iy * 2.0, 0.7, rot=upright(a), width=0.55)
    # title, between the coil and the load-cell channels
    text(board, "SpoolSync scale  rev A", cx, cy + 43.0, 1.6, bold=True)
    text(board, "ESP32-S3  /  4x HX711  /  2x ST25R3916B NFC  /  2x CAN-FD", cx, cy + 45.6, 0.9)

def main():
    """Label the routed board (build/routed.kicad_pcb → scale-board.kicad_pcb).
    --placement: label the current, unrouted board in place (for preview renders)."""
    import shutil
    if "--placement" not in sys.argv:
        shutil.copy(os.path.join(gen_pcb.ROOT, "build", "routed.kicad_pcb"), PCB)
    board = pcbnew.LoadBoard(PCB)
    label_board(board)
    pcbnew.SaveBoard(PCB, board)
    print("silkscreen finished")

if __name__ == "__main__":
    main()
