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
FAB_ONLY = {"U8", "U3"}                         # crowded by neighbours; module is unmistakable anyway
TEXT_H, TEXT_T = 0.8, 0.12

def text(board, s, x, y, size=1.0, rot=0, layer=pcbnew.F_SilkS, bold=False):
    t = pcbnew.PCB_TEXT(board)
    t.SetText(s); t.SetLayer(layer)
    t.SetPosition(V(mm(x), mm(y)))
    t.SetTextSize(V(mm(size), mm(size))); t.SetTextThickness(mm(max(0.12, size * 0.15)))
    t.SetTextAngleDegrees(rot); t.SetBold(bold)
    board.Add(t)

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
    # connector labels sit inside each connector's body outline (no copper there)
    for n in range(1, 5):
        cx, top, bot = fp_center_bottom(board.FindFootprintByReference(f"J{n + 1}"))
        text(board, f"CELL {n}", cx, bot - 2.6, 0.9, bold=True)
    for ref, label in [("J6", "NFC"), ("J7", "I2C")]:
        cx, top, bot = fp_center_bottom(board.FindFootprintByReference(ref))
        text(board, label, cx, top + 3.0, 0.9, bold=True)
    for ref, label in [("SW1", "RST"), ("SW2", "BOOT")]:
        cx, top, bot = fp_center_bottom(board.FindFootprintByReference(ref))
        text(board, label, cx, bot + 0.8, 0.8)
    # free band between the middle section and the load-cell channels
    text(board, "SpoolSync scale  rev A", W / 2, H - 27.6, 1.2, bold=True)
    text(board, "ESP32-S3 / 4x HX711 / CAN-FD (Prusa PUB6)", W / 2, H - 25.8, 0.8)
    text(board, "load cells: 1 E+  2 E-  3 S-  4 S+    NFC: 1 CAN-  2 CAN+  3 GND  4 +5V", W / 2, H - 24.1, 0.8)
    pcbnew.SaveBoard(PCB, board)
    print("silkscreen finished")

if __name__ == "__main__":
    main()
