#!/usr/bin/env python3
"""Project symbol library (scale-board.kicad_sym) for parts KiCad doesn't ship.

  ST25R3916B  ST NFC reader, UFQFPN32 — pinout from datasheet DS13541 Rev 11, Table 2.
              ST25R3919B is pin-compatible except pins 17-19 (NC); we leave those
              unconnected, so either part fits.

Run by gen_sch.py; libsym.py resolves "scale-board:<name>" from this file.
"""
import os, sys
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from sexp import Sym, dump

OUT = os.path.join(HERE, "..", "scale-board.kicad_sym")

def font(): return [Sym("effects"), [Sym("font"), [Sym("size"), 1.27, 1.27]]]

def prop(k, v, x, y, hide=False):
    p = [Sym("property"), k, v, [Sym("at"), x, y, 0], font()]
    if hide: p[-1].append([Sym("hide"), Sym("yes")])
    return p

def pin(num, name, typ, x, y, rot):
    return [Sym("pin"), Sym(typ), Sym("line"), [Sym("at"), x, y, rot], [Sym("length"), 2.54],
            [Sym("name"), name, font()], [Sym("number"), str(num), font()]]

def box_symbol(name, value, fp, datasheet, desc, left, right, top, bottom, half_w=15.24, pitch=2.54):
    """left/right: lists of (num, name, type) or None for a gap, top→bottom.
    top/bottom: lists left→right."""
    rows = max(len(left), len(right))
    half_h = (rows + 1) * pitch / 2
    half_h = round(half_h / 2.54 + 0.4999) * 2.54
    pins = []
    def col(lst, x, rot):
        y = (len(lst) - 1) * pitch / 2
        for e in lst:
            if e: pins.append(pin(*e, x, round(y / 1.27) * 1.27, rot))
            y -= pitch
    def row(lst, y, rot):
        x = -(len(lst) - 1) * pitch / 2
        for e in lst:
            if e: pins.append(pin(*e, round(x / 1.27) * 1.27, y, rot))
            x += pitch
    col(left, -half_w - 2.54, 0)
    col(right, half_w + 2.54, 180)
    row(top, half_h + 2.54, 270)
    row(bottom, -half_h - 2.54, 90)
    return [Sym("symbol"), name, [Sym("pin_names"), [Sym("offset"), 1.016]],
            [Sym("exclude_from_sim"), Sym("no")], [Sym("in_bom"), Sym("yes")], [Sym("on_board"), Sym("yes")],
            prop("Reference", "U", -half_w, half_h + 3.81),
            prop("Value", value, half_w - 10, half_h + 3.81),
            prop("Footprint", fp, 0, -half_h - 7, hide=True),
            prop("Datasheet", datasheet, 0, -half_h - 9, hide=True),
            prop("Description", desc, 0, 0, hide=True),
            [Sym("symbol"), f"{name}_0_1",
             [Sym("rectangle"), [Sym("start"), -half_w, half_h], [Sym("end"), half_w, -half_h],
              [Sym("stroke"), [Sym("width"), 0.254], [Sym("type"), Sym("default")]],
              [Sym("fill"), [Sym("type"), Sym("background")]]]],
            [Sym("symbol"), f"{name}_1_1"] + pins]

ST25R3916B = box_symbol(
    "ST25R3916B", "ST25R3916B",
    "Package_DFN_QFN:UFQFPN-32-1EP_5x5mm_P0.5mm_EP3.5x3.5mm",
    "https://www.st.com/resource/en/datasheet/st25r3916b.pdf",
    "NFC reader / HF RFID (ISO 14443, ISO 15693 / NFC-V), SPI or I2C, UFQFPN32 5x5",
    left=[(29, "BSS", "input"), (30, "SCLK", "input"), (31, "MOSI", "input"), (32, "MISO", "tri_state"),
          (27, "IRQ", "output"), (28, "MCU_CLK", "output"), (20, "I2C_EN", "input"), None,
          (5, "XTI", "input"), (4, "XTO", "output"), None, (2, "TAD1", "output"), (25, "TAD2", "passive")],
    right=[(3, "VDD_D", "power_out"), (7, "VDD_A", "power_out"), (24, "AGDC", "passive"),
           (9, "VDD_RF", "power_out"), (14, "VDD_DR", "power_in"), (11, "VDD_AM", "power_out"), None,
           (13, "RFO1", "output"), (15, "RFO2", "output"), (22, "RFI1", "input"), (23, "RFI2", "input"), None,
           (17, "EXT_LM", "output"), (18, "AAT_A", "output"), (19, "AAT_B", "output")],
    top=[(1, "VDD_IO", "power_in"), (8, "VDD", "power_in"), (10, "VDD_TX", "power_in")],
    bottom=[(6, "GND_D", "power_in"), (26, "GND_A", "power_in"), (21, "VSS", "power_in"),
            (12, "GND_DR1", "power_in"), (16, "GND_DR2", "power_in"), (33, "EP", "power_in")])

def main():
    doc = [Sym("kicad_symbol_lib"), [Sym("version"), 20241209], [Sym("generator"), "scale-board-mksym"],
           [Sym("generator_version"), "10.0"], ST25R3916B]
    open(OUT, "w").write(dump(doc) + "\n")

if __name__ == "__main__":
    main(); print("wrote", os.path.relpath(OUT))
