#!/usr/bin/env python3
"""Generate scale-board.kicad_sch from design.py.

Style: every connected pin gets a short wire stub ending in a net label (or a
power symbol for power nets).  Parts are grouped in titled blocks.
"""
import os, sys, uuid, copy
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
from sexp import Sym, dump, find, find1
import mksym
mksym.main()
from libsym import resolved, pins as sym_pins
import design

OUT = os.path.join(HERE, "..", "scale-board.kicad_sch")
PROJECT = "scale-board"
G = 1.27
STUB = 2.54
ROOT_UUID = str(uuid.uuid5(uuid.NAMESPACE_URL, "spoolsync/scale-board/root"))

_n = 0
def uid():
    global _n; _n += 1
    return str(uuid.uuid5(uuid.NAMESPACE_URL, f"spoolsync/scale-board/{_n}"))

def snap(v): return round(round(v / G) * G, 4)
def font(size=1.27, **kw):
    e = [Sym("effects"), [Sym("font"), [Sym("size"), size, size]] + ([[Sym("bold"), Sym("yes")]] if kw.get("bold") else [])]
    if kw.get("justify"): e.append([Sym("justify")] + [Sym(j) for j in kw["justify"].split()])
    if kw.get("hide"): e.append([Sym("hide"), Sym("yes")])
    return e

# ── library symbols ─────────────────────────────────────────────────────────
lib_cache = {}
def libsym(lib_id):
    if lib_id not in lib_cache:
        lib, name = lib_id.split(":")
        s = copy.deepcopy(resolved(lib, name))
        s[1] = lib_id
        for fix_lib, fix_pin, fix_type in design.SYMBOL_PIN_FIXES:
            if fix_lib == lib_id: _set_pin_type(s, fix_pin, fix_type)
        lib_cache[lib_id] = s
    return lib_cache[lib_id]

def _set_pin_type(x, num, typ):
    for e in x:
        if isinstance(e, list):
            if e and e[0] == "pin" and find1(e, "number")[1] == num: e[1] = Sym(typ)
            else: _set_pin_type(e, num, typ)

def pin_list(lib_id):
    return sym_pins(libsym(lib_id))

def sym_bbox(lib_id):
    ps = pin_list(lib_id)
    if not ps: return (-2.54, -2.54, 2.54, 2.54)
    xs = [p["x"] for p in ps]; ys = [-p["y"] for p in ps]
    return (min(xs), min(ys), max(xs), max(ys))

items = []          # top-level schematic items
pwr_count = [0]

def wire(x1, y1, x2, y2):
    items.append([Sym("wire"), [Sym("pts"), [Sym("xy"), x1, y1], [Sym("xy"), x2, y2]],
                  [Sym("stroke"), [Sym("width"), 0], [Sym("type"), Sym("default")]], [Sym("uuid"), uid()]])

def label(net, x, y, ang):
    just = {0: "left bottom", 180: "right bottom", 90: "left bottom", 270: "right bottom"}[ang]
    items.append([Sym("label"), net, [Sym("at"), x, y, ang], font(justify=just), [Sym("uuid"), uid()]])

def no_connect(x, y):
    items.append([Sym("no_connect"), [Sym("at"), x, y], [Sym("uuid"), uid()]])

def text(t, x, y, size=2.0):
    items.append([Sym("text"), t, [Sym("exclude_from_sim"), Sym("no")], [Sym("at"), x, y, 0],
                  font(size, bold=True, justify="left bottom"), [Sym("uuid"), uid()]])

def rect(x1, y1, x2, y2):
    items.append([Sym("rectangle"), [Sym("start"), x1, y1], [Sym("end"), x2, y2],
                  [Sym("stroke"), [Sym("width"), 0], [Sym("type"), Sym("dash")]],
                  [Sym("fill"), [Sym("type"), Sym("none")]], [Sym("uuid"), uid()]])

def prop(name, val, x, y, hide=False, ang=0, justify=None):
    return [Sym("property"), name, val, [Sym("at"), x, y, ang], font(hide=hide, justify=justify)]

def place_symbol(lib_id, ref, value, x, y, fp="", extra=None, pin_nums=None, power=False, rot=0, vpos=None):
    s = libsym(lib_id)
    bb = sym_bbox(lib_id)
    inst = [Sym("symbol"), [Sym("lib_id"), lib_id], [Sym("at"), x, y, rot], [Sym("unit"), 1],
            [Sym("exclude_from_sim"), Sym("no")], [Sym("in_bom"), Sym("no") if power else Sym("yes")],
            [Sym("on_board"), Sym("no") if power else Sym("yes")], [Sym("dnp"), Sym("no")],
            [Sym("uuid"), uid()]]
    if power:
        inst.append(prop("Reference", ref, x, y + 3.81, hide=True))
        vx, vy, vj = vpos if vpos else (x, y + (3.81 if value == "GND" else -3.81), None)
        inst.append(prop("Value", value, vx, vy, justify=vj))
    else:
        inst.append(prop("Reference", ref, x + bb[2] + 1.27 if bb[2] < 3 else x, y + bb[1] - 2.54 if bb[2] >= 3 else y - 1.27,
                         justify="left" if bb[2] < 3 else None))
        inst.append(prop("Value", value, x + bb[2] + 1.27 if bb[2] < 3 else x, y + bb[3] + 2.54 if bb[2] >= 3 else y + 1.27,
                         justify="left" if bb[2] < 3 else None))
    inst.append(prop("Footprint", fp, x, y, hide=True))
    inst.append(prop("Datasheet", "", x, y, hide=True))
    for k, v in (extra or {}).items():
        inst.append(prop(k, v, x, y, hide=True))
    for pn in (pin_nums or [p["num"] for p in pin_list(lib_id)]):
        inst.append([Sym("pin"), pn, [Sym("uuid"), uid()]])
    inst.append([Sym("instances"), [Sym("project"), PROJECT,
                 [Sym("path"), "/" + ROOT_UUID, [Sym("reference"), ref], [Sym("unit"), 1]]]])
    items.append(inst)

def power_symbol(net, x, y, outward=(0, 1)):
    """Place a power symbol whose body points along `outward` (screen coords)."""
    pwr_count[0] += 1
    gnd = net == "GND"
    # KiCad rotation is CCW on screen; GND body points down, supplies point up.
    rot = ({(0, 1): 0, (1, 0): 90, (0, -1): 180, (-1, 0): 270} if gnd else
           {(0, -1): 0, (-1, 0): 90, (0, 1): 180, (1, 0): 270})[outward]
    dx, dy = outward
    vpos = (snap(x + dx * 4.5), snap(y + dy * 4.5) + (0 if dy else 0.0),
            "left" if dx > 0 else "right" if dx < 0 else None)
    if dy: vpos = (x, snap(y + dy * 4.5), None)
    place_symbol(design.POWER_NETS[net], f"#PWR{pwr_count[0]:03d}", net, x, y, power=True, rot=rot, vpos=vpos)

flag_count = [0]
def pwr_flag(x, y):
    flag_count[0] += 1
    place_symbol("power:PWR_FLAG", f"#FLG{flag_count[0]:02d}", "PWR_FLAG", x, y, power=True)

OUTWARD = {0: (-1, 0), 180: (1, 0), 90: (0, 1), 270: (0, -1)}
LABEL_ANG = {0: 180, 180: 0, 90: 270, 270: 90}

def draw_part(p, x, y):
    lib_id = p["sym"]
    plist = pin_list(lib_id)
    place_symbol(lib_id, p["ref"], p["value"], x, y, p["fp"],
                 extra={"MPN": p["mpn"]} if p["mpn"] else None)
    done = set()
    for pin in plist:
        px, py = snap(x + pin["x"]), snap(y - pin["y"])
        key = (px, py)
        net = p["pins"].get(pin["num"])
        if key in done: continue
        # pins sharing a location (e.g. USB-C GND×4) must agree on the net
        sharing = [q for q in plist if (snap(x + q["x"]), snap(y - q["y"])) == key]
        nets = {p["pins"].get(q["num"]) for q in sharing} - {None}
        if len(nets) > 1: raise ValueError(f"{p['ref']}: pins at same point with nets {nets}")
        net = nets.pop() if nets else None
        done.add(key)
        if net is None:
            if pin["type"] != "no_connect": no_connect(px, py)
            continue
        dx, dy = OUTWARD[int(pin["rot"]) % 360]
        ex, ey = snap(px + dx * STUB), snap(py + dy * STUB)
        wire(px, py, ex, ey)
        if net in design.POWER_NETS:
            power_symbol(net, ex, ey, (dx, dy))
        else:
            label(net, ex, ey, LABEL_ANG[int(pin["rot"]) % 360])
    # sanity: every mapped pin exists on the symbol
    nums = {q["num"] for q in plist}
    missing = set(p["pins"]) - nums
    if missing: raise ValueError(f"{p['ref']}: unknown pins {missing}")

def part_extent(p):
    x0, y0, x1, y1 = sym_bbox(p["sym"])
    lab = max([len(n) for n in p["pins"].values()] + [4]) * 1.1 + STUB + 2
    return (x0 - lab, y0 - 6, x1 + lab, y1 + 6)

def layout():
    PAGE_W, MARGIN = 820, 20
    bx, by, row_h = MARGIN, MARGIN + 10, 0
    parts_by_ref = {p["ref"]: p for p in design.parts}
    for title, refs in design.blocks:
        # lay parts out left→right inside the block, wrapping at max width
        maxw = 380 if len(refs) > 6 else 260
        cx, cy, line_h, bw = 0, 12, 0, 0
        placed = []
        for r in refs:
            p = parts_by_ref[r]
            e = part_extent(p)
            w, h = e[2] - e[0], e[3] - e[1]
            if cx > 0 and cx + w > maxw:
                cx, cy, line_h = 0, cy + line_h, 0
            placed.append((p, cx - e[0], cy - e[1]))
            cx += w; line_h = max(line_h, h); bw = max(bw, cx)
        bh = cy + line_h + 4
        if bx > MARGIN and bx + bw > PAGE_W - MARGIN:
            bx, by, row_h = MARGIN, by + row_h + 12, 0
        rect(snap(bx), snap(by), snap(bx + bw + 4), snap(by + bh))
        text(title, snap(bx + 2), snap(by + 6))
        for p, ox, oy in placed:
            draw_part(p, snap(bx + 2 + ox), snap(by + oy))
        bx += bw + 16; row_h = max(row_h, bh)
    return by + row_h

def main():
    bottom = layout()
    # PWR_FLAGs in the corner
    for i, net in enumerate(design.PWR_FLAG_NETS):
        x, y = snap(30 + i * 20), snap(bottom + 20)
        pwr_flag(x, y); wire(x, y, x, snap(y + 5.08))
        if net in design.POWER_NETS: power_symbol(net, x, snap(y + 5.08), (0, 1))
        else: label(net, x, snap(y + 5.08), 270)
    used = sorted({p["sym"] for p in design.parts} | set(design.POWER_NETS.values()) | {"power:PWR_FLAG"})
    doc = [Sym("kicad_sch"), [Sym("version"), 20250114], [Sym("generator"), "eeschema"],
           [Sym("generator_version"), "9.0"], [Sym("uuid"), ROOT_UUID], [Sym("paper"), "A1"],
           [Sym("title_block"), [Sym("title"), "SpoolSync scale board"], [Sym("rev"), "A"],
            [Sym("comment"), 1, "ESP32-S3 + 4x HX711 + ST25R3916B NFC reader + MCP251863 CAN-FD for Prusa FDM-M-NFC (PUB6)"],
            [Sym("comment"), 2, "Generated by tools/gen_sch.py from tools/design.py"]],
           [Sym("lib_symbols")] + [libsym(u) for u in used]] + items + [
           [Sym("sheet_instances"), [Sym("path"), "/", [Sym("page"), "1"]]], [Sym("embedded_fonts"), Sym("no")]]
    with open(OUT, "w") as f:
        f.write(dump(doc) + "\n")
    print("wrote", os.path.relpath(OUT), "parts:", len(design.parts))

if __name__ == "__main__":
    main()
