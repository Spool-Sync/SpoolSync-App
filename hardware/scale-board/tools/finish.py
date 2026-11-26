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
FAB_ONLY = {"U8", "U3", "U9"}                         # crowded by neighbours; module is unmistakable anyway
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
}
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
    H = gen_pcb.H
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

def main():
    # start from the routed, unlabelled board route.py left in build/ (re-runnable)
    import shutil
    shutil.copy(os.path.join(gen_pcb.ROOT, "build", "routed.kicad_pcb"), PCB)
    board = pcbnew.LoadBoard(PCB)
    for fp in board.GetFootprints():
        ref = fp.GetReference()
        fp.Value().SetVisible(False)
        r = fp.Reference()
        r.SetTextSize(V(mm(TEXT_H), mm(TEXT_H))); r.SetTextThickness(mm(TEXT_T))
        if ref in FAB_ONLY or ref.startswith("H") or ref.startswith("TP") or not ref.startswith(KEEP_ON_SILK):
            r.SetLayer(pcbnew.F_Fab)
    W, H = gen_pcb.W, gen_pcb.H
    # connectors (not USB): outline inside the board edge + per-pin labels
    for ref, labels in PIN_LABELS.items():
        fp = board.FindFootprintByReference(ref)
        box = outline_connector(board, fp)
        pin_labels(board, fp, labels, box, {"J6": "NFC", "J7": "I2C"}.get(ref))
    # I2C pull-ups sit right under the J7 pin labels: drop their silk marks
    for ref in ("R22", "R23"):
        for g in board.FindFootprintByReference(ref).GraphicalItems():
            if g.GetLayer() == pcbnew.F_SilkS and g.GetClass() not in ("PCB_TEXT", "PCB_FIELD"):
                g.SetLayer(pcbnew.F_Fab)
    # load-cell names: above each channel column, in the free strip
    for n in range(1, 5):
        cx, top, bot = fp_center_bottom(board.FindFootprintByReference(f"J{n + 1}"))
        text(board, f"CELL {n}", cx, H - 24.1, 1.0, bold=True)
    assign_models(board)
    for ref, label in [("SW1", "RST"), ("SW2", "BOOT")]:
        cx, top, bot = fp_center_bottom(board.FindFootprintByReference(ref))
        text(board, label, cx, bot + 0.8, 0.8)
    # free band between the middle section and the load-cell channels
    text(board, "SpoolSync scale  rev A", W / 2, H - 29.4, 1.2, bold=True)
    text(board, "ESP32-S3 / 4x HX711 / CAN-FD (Prusa PUB6)", W / 2, H - 27.6, 0.8)
    pcbnew.SaveBoard(PCB, board)
    print("silkscreen finished")

if __name__ == "__main__":
    main()
