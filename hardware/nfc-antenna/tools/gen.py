#!/usr/bin/env python3
"""SpoolSync NFC antenna board — generated end to end.

  python3 tools/gen.py            # board → route → DRC → fab files → renders

13.56 MHz differential loop antenna for the ST25R3916B on the scale board
(connects to scale-board J8 with a ≤10 cm 5-wire JST-PH lead), plus a ring of
8 WS2812B-2020 LEDs inside the coil.

Board 58 × 66 mm, 2 layers, no copper pours (a pour would short the field).
Coil: 44 × 44 mm square spiral, 4 turns, 0.8 mm track / 0.5 mm gap on F.Cu,
≈1.4 µH (modified Wheeler).  Inner end returns on B.Cu.  R1/R2 2.2 Ω damping
resistors in series with each leg set the antenna Q ≈ 23 (ISO 15693 needs
bandwidth; lower R → more range but slower edges).

J1 (JST-PH 5): 1 ANT1, 2 ANT2, 3 GND, 4 LED DIN, 5 +5V  — same order as scale-board J8.
"""
import os, sys, math, json, csv, shutil, subprocess, zipfile
import pcbnew

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, ".."))
NAME = "nfc-antenna"
PCB = os.path.join(ROOT, f"{NAME}.kicad_pcb")
BUILD, FAB, REND = (os.path.join(ROOT, d) for d in ("build", "fab", "renders"))
FPDIR = "/usr/share/kicad/footprints"
JAR = os.path.expanduser("~/.local/share/freerouting/freerouting-2.5.0.jar")

W, H = 58.0, 66.0
COIL = dict(left=7.0, top=7.0, size=44.0, turns=4, width=0.8, gap=0.5)
CX, CY = COIL["left"] + COIL["size"] / 2, COIL["top"] + COIL["size"] / 2
LED_R, CAP_R, N_LED = 11.0, 10.9, 8
R5V, RGND, GAP_DEG = 13.8, 8.2, 12
FEED_Y = COIL["top"] + COIL["size"] + 1.4                 # feed vias just below the coil
mm, V = pcbnew.FromMM, pcbnew.VECTOR2I

def P(x, y): return V(mm(x), mm(y))

# ref: (footprint, value, mpn, {pad: net})
PARTS = {
    "J1": ("Connector_JST:JST_PH_S5B-PH-K_1x05_P2.00mm_Horizontal", "ANT", "JST S5B-PH-K-S",
           {"1": "ANT1", "2": "ANT2", "3": "GND", "4": "DIN", "5": "+5V"}),
    "R1": ("Resistor_SMD:R_0805_2012Metric", "2.2", "0805 2.2R 1%", {"1": "ANT1", "2": "COIL"}),
    "R2": ("Resistor_SMD:R_0805_2012Metric", "2.2", "0805 2.2R 1%", {"1": "ANT2", "2": "COIL"}),
    "C9": ("Capacitor_SMD:C_0805_2012Metric", "10u", "0805 10uF 10V X5R", {"1": "+5V", "2": "GND"}),
    "R3": ("Resistor_SMD:R_0603_1608Metric", "33", "0603 33R 1%", {"1": "DIN", "2": "LD0"}),
}
for i in range(N_LED):
    PARTS[f"D{i+1}"] = ("LED_SMD:LED_WS2812B-2020_PLCC4_2.0x2.0mm", "WS2812B-2020", "Worldsemi WS2812B-2020",
                        {"3": f"LD{i}", "1": f"LD{i+1}" if i < N_LED - 1 else "", "2": "GND", "4": "+5V"})
    if i < N_LED - 1:      # one 100n between each pair of LEDs (the 8th gap is the feed gap)
        PARTS[f"C{i+1}"] = ("Capacitor_SMD:C_0603_1608Metric", "100n", "0603 100nF X7R", {"1": "+5V", "2": "GND"})
HOLES = [(3.5, 3.5), (W - 3.5, 3.5), (3.5, H - 3.5), (W - 3.5, H - 3.5)]

def load(fpid):
    lib, name = fpid.split(":")
    fp = pcbnew.FootprintLoad(f"{FPDIR}/{lib}.pretty", name)
    fp.SetFPID(pcbnew.LIB_ID(lib, name))
    return fp

def place_center(fp, x, y, rot):
    fp.SetOrientationDegrees(rot); fp.SetPosition(V(0, 0))
    c = fp.GetBoundingBox(False, False).GetCenter() if fp.GetReference().startswith("J") else fp.GetPosition()
    fp.SetPosition(V(mm(x) - c.x, mm(y) - c.y))

def track(board, net, pts, width, layer=pcbnew.F_Cu):
    for (x1, y1), (x2, y2) in zip(pts, pts[1:]):
        t = pcbnew.PCB_TRACK(board); t.SetStart(P(x1, y1)); t.SetEnd(P(x2, y2))
        t.SetWidth(mm(width)); t.SetLayer(layer); t.SetNet(net); t.SetLocked(True); board.Add(t)

def via(board, net, x, y, d=0.8, drill=0.4):
    v = pcbnew.PCB_VIA(board); v.SetPosition(P(x, y)); v.SetWidth(mm(d)); v.SetDrill(mm(drill))
    v.SetNet(net); v.SetLocked(True); board.Add(v)

def orient(fp, x, y, score):
    """Place fp centred at (x, y) with the rotation (0.5° steps) that maximises score(pads)."""
    best = None
    for k in range(720):
        place_center(fp, x, y, k / 2)
        pads = {p.GetNumber(): (pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y)) for p in fp.Pads()}
        sc = score(pads)
        if best is None or sc > best[0]: best = (sc, k / 2)
    place_center(fp, x, y, best[1])

def polar(r, a): return CX + r * math.cos(a), CY + r * math.sin(a)
def radius(pt): return math.hypot(pt[0] - CX, pt[1] - CY)
def angle(pt): return math.atan2(pt[1] - CY, pt[0] - CX)

def ring(board, fps, net):
    """WS2812B-2020 ring inside the coil.  +5V and GND are OPEN arcs (a closed
    copper ring inside the antenna is a shorted turn); each LED/cap pad gets a
    radial stub to its arc; the data chain hops between LEDs on B.Cu."""
    # The 2020 footprint's handedness puts DOUT on the counter-clockwise side
    # once VDD/DOUT face outward, so the chain runs counter-clockwise (on screen).
    step = -2 * math.pi / N_LED
    a0 = math.pi / 2 + step / 2                     # first LED just past the feed gap
    stubs = {"+5V": [], "GND": []}
    for i in range(N_LED):
        a = a0 + i * step
        nxt = polar(LED_R, a + step)
        def led_score(p, nxt=nxt):
            return (radius(p["4"]) + radius(p["1"]) - radius(p["2"]) - radius(p["3"])
                    - 0.5 * math.dist(p["1"], nxt) + 0.5 * math.dist(p["3"], nxt))
        orient(fps[f"D{i+1}"], *polar(LED_R, a), led_score)
        caps = [fps[f"C{i+1}"]] if f"C{i+1}" in fps else []
        for c in caps:
            orient(c, *polar(CAP_R, a + step / 2), lambda p: radius(p["1"]) - radius(p["2"]))
        for fp in [fps[f"D{i+1}"]] + caps:
            for p in fp.Pads():
                n = p.GetNetname()
                if n in stubs:
                    pt = (pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y))
                    stubs[n].append((angle(pt), pt))
    gap = math.radians(GAP_DEG)
    for n, r, w in (("+5V", R5V, 0.4), ("GND", RGND, 0.4)):
        for ang, pt in stubs[n]:
            track(board, net(n), [pt, polar(r, ang)], w)
        # arc from just past the gap all the way round to just before it, with a vertex at every stub
        lo = math.pi / 2 + gap
        angs = sorted({(x - lo) % (2 * math.pi) for x, _ in stubs[n]} |
                      {k * math.radians(7.5) for k in range(int((2 * math.pi - 2 * gap) / math.radians(7.5)) + 1)} |
                      {2 * math.pi - 2 * gap})
        angs = [x for x in angs if x <= 2 * math.pi - 2 * gap + 1e-9]
        st = [(x - lo) % (2 * math.pi) for x, _ in stubs[n]]
        # keep the feed end (+5V: start, GND: end); stop the other end at the last stub (no dangling copper)
        angs = [x for x in angs if (x <= max(st) + 1e-9 if n == "+5V" else x >= min(st) - 1e-9)]
        arc = [polar(r, lo + x) for x in angs]
        track(board, net(n), arc, w)
        # feed: from one arc end straight down under the coil on B.Cu (the
        # router only joins the via below the coil to J1)
        ex, ey = arc[0] if n == "+5V" else arc[-1]
        via(board, net(n), ex, ey)
        track(board, net(n), [(ex, ey), (ex, FEED_Y)], w, pcbnew.B_Cu)
        via(board, net(n), ex, FEED_Y)
    # data chain DOUT(i) → DIN(i+1): via beside each pad, chord on B.Cu
    for i in range(N_LED - 1):
        do = next(p for p in fps[f"D{i+1}"].Pads() if p.GetNumber() == "1")
        di = next(p for p in fps[f"D{i+2}"].Pads() if p.GetNumber() == "3")
        n = net(f"LD{i+1}")
        pts = []
        for p, toward in ((do, di), (di, do)):
            x, y = pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y)
            tx, ty = pcbnew.ToMM(toward.GetPosition().x), pcbnew.ToMM(toward.GetPosition().y)
            d = math.hypot(tx - x, ty - y); vx, vy = x + (tx - x) / d * 1.3, y + (ty - y) / d * 1.3
            track(board, n, [(x, y), (vx, vy)], 0.25)
            via(board, n, vx, vy, 0.6, 0.3)
            pts.append((vx, vy))
        track(board, n, pts, 0.25, pcbnew.B_Cu)

def coil_points():
    """Square spiral on F.Cu.  Outer end on the bottom edge at XS, steps one
    pitch inward on the right side each turn, inner end at (XI, bottom - n·p)."""
    c = COIL; p = c["width"] + c["gap"]
    L, T = c["left"] + c["width"] / 2, c["top"] + c["width"] / 2
    R, B = c["left"] + c["size"] - c["width"] / 2, c["top"] + c["size"] - c["width"] / 2
    XS, XI = CX - 6.0, CX + 6.0
    pts = [(XS, B)]
    for k in range(c["turns"]):
        a = k * p
        pts += [(L + a, B - a), (L + a, T + a), (R - a, T + a), (R - a, B - a - p)]
    pts.append((XI, B - c["turns"] * p))
    return pts, (XS, B), (XI, B - c["turns"] * p)

def wheeler_uH():
    c = COIL; n, w, s, do = c["turns"], c["width"], c["gap"], c["size"]
    di = do - 2 * (n * w + (n - 1) * s); davg = (do + di) / 2; rho = (do - di) / (do + di)
    return 2.34 * 4e-7 * math.pi * n * n * davg * 1e-3 / (1 + 2.75 * rho) * 1e6

def build():
    board = pcbnew.BOARD()
    board.SetCopperLayerCount(2)
    nets = {}
    def net(n):
        if n not in nets:
            ni = pcbnew.NETINFO_ITEM(board, n); board.Add(ni); nets[n] = ni
        return nets[n]
    fps = {}
    for ref, (fpid, val, mpn, pins) in PARTS.items():
        fp = load(fpid); fp.SetReference(ref); fp.SetValue(val)
        board.Add(fp)
        for pad in fp.Pads():
            if pins.get(pad.GetNumber()): pad.SetNet(net(pins[pad.GetNumber()]))
        fps[ref] = fp
    for i, (hx, hy) in enumerate(HOLES):
        fp = load("MountingHole:MountingHole_3.2mm_M3"); fp.SetReference(f"H{i+1}"); fp.SetValue("M3")
        board.Add(fp); fp.SetPosition(P(hx, hy)); fps[f"H{i+1}"] = fp
    # connector on the bottom edge (opening faces out), damping resistors above it
    J = fps["J1"]; J.SetOrientationDegrees(0); J.SetPosition(V(0, 0))
    bb = J.GetCourtyard(pcbnew.F_CrtYd).BBox()
    J.SetPosition(V(mm(CX) - bb.GetCenter().x, mm(H + 0.4) - bb.GetBottom()))
    pads = {p.GetNumber(): p.GetPosition() for p in J.Pads()}
    pin_y = pcbnew.ToMM(pads["1"].y)
    place_center(fps["R1"], CX - 8.0, 54.6, 90)
    place_center(fps["R2"], CX + 8.0, 54.6, 90)
    place_center(fps["R3"], CX + 3.2, 54.2, 0)
    place_center(fps["C9"], CX - 3.4, 54.6, 0)
    # LED ring (placed + routed here, not by the router: see ring())
    ring(board, fps, net)
    # coil (locked copper; the router leaves it alone)
    pts, outer, inner = coil_points()
    # one net for the whole winding: the coil joins R1 and R2 (KiCad would
    # otherwise flag the inductor as a short between two nets)
    track(board, net("COIL"), pts, COIL["width"])
    ra = {p.GetNumber(): p.GetPosition() for p in fps["R1"].Pads()}
    rb = {p.GetNumber(): p.GetPosition() for p in fps["R2"].Pads()}
    track(board, net("COIL"), [outer, (pcbnew.ToMM(ra["2"].x), pcbnew.ToMM(ra["2"].y))], COIL["width"])
    via(board, net("COIL"), *inner)
    track(board, net("COIL"), [inner, (inner[0], pcbnew.ToMM(rb["2"].y))], COIL["width"], pcbnew.B_Cu)
    via(board, net("COIL"), inner[0], pcbnew.ToMM(rb["2"].y))
    # outline
    r = pcbnew.PCB_SHAPE(board, pcbnew.SHAPE_T_RECTANGLE); r.SetStart(P(0, 0)); r.SetEnd(P(W, H))
    r.SetLayer(pcbnew.Edge_Cuts); r.SetWidth(mm(0.1)); board.Add(r)
    ds = board.GetDesignSettings()
    ds.m_TrackMinWidth = mm(0.15); ds.m_MinClearance = mm(0.15); ds.m_ViasMinSize = mm(0.6)
    ds.m_MinThroughDrill = mm(0.3); ds.m_CopperEdgeClearance = mm(0.3); ds.m_HoleClearance = mm(0.2)
    nc = ds.m_NetSettings.GetDefaultNetclass()
    nc.SetTrackWidth(mm(0.25)); nc.SetClearance(mm(0.2)); nc.SetViaDiameter(mm(0.6)); nc.SetViaDrill(mm(0.3))
    pwr = pcbnew.NETCLASS("Power"); pwr.SetTrackWidth(mm(0.4)); pwr.SetClearance(mm(0.2))
    pwr.SetViaDiameter(mm(0.8)); pwr.SetViaDrill(mm(0.4))
    ds.m_NetSettings.SetNetclass("Power", pwr)
    for n in ("+5V", "GND", "ANT1", "ANT2", "COIL"):
        ds.m_NetSettings.SetNetclassPatternAssignment(n, "Power")
    return board, fps

def silk(board, fps):
    def text(t, x, y, size=1.0, layer=pcbnew.F_SilkS, bold=False):
        s = pcbnew.PCB_TEXT(board); s.SetText(t); s.SetPosition(P(x, y)); s.SetLayer(layer)
        s.SetTextSize(V(mm(size), mm(size))); s.SetTextThickness(mm(size * (0.2 if bold else 0.15)))
        board.Add(s)
    for fp in fps.values():
        fp.Value().SetVisible(False)
        fp.Reference().SetVisible(False)
    pads = sorted(fps["J1"].Pads(), key=lambda p: p.GetNumber())
    for p, lbl in zip([q for q in pads if q.GetNumber().isdigit()], ["A1", "A2", "G", "DI", "5V"]):
        text(lbl, pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y) - 2.0, 0.8)
    text("SpoolSync", 12.0, H - 7.0, 1.2, bold=True)
    text("NFC antenna rev A", 12.0, H - 5.2, 0.8)
    text(f"13.56 MHz ~{wheeler_uH():.2f} uH", 12.0, H - 3.8, 0.8)

def models():
    """KiCad ships no WS2812B-2020 model: a 2×2×0.84 mm white block with a lens."""
    d = os.path.join(ROOT, f"{NAME}.3dshapes"); os.makedirs(d, exist_ok=True)
    u = 1 / 2.54
    boxes = [(-1, -1, 1, 1, 0, 0.6, (0.93, 0.93, 0.90)), (-0.75, -0.75, 0.75, 0.75, 0.6, 0.84, (0.97, 0.97, 0.85))]
    out = ["#VRML V2.0 utf8"] + ["Transform { translation %.4f %.4f %.4f children [ Shape { appearance Appearance { "
           "material Material { diffuseColor %.2f %.2f %.2f } } geometry Box { size %.4f %.4f %.4f } } ] }"
           % ((x0 + x1) / 2 * u, -(y0 + y1) / 2 * u, (z0 + z1) / 2 * u, *c, (x1 - x0) * u, (y1 - y0) * u, (z1 - z0) * u)
           for x0, y0, x1, y1, z0, z1, c in boxes]
    open(os.path.join(d, "WS2812B-2020.wrl"), "w").write("\n".join(out) + "\n")
    b = pcbnew.LoadBoard(PCB)
    for fp in b.GetFootprints():
        if fp.GetReference().startswith("D"):
            fp.Models().clear(); m = pcbnew.FP_3DMODEL()
            m.m_Filename = "${KIPRJMOD}/%s.3dshapes/WS2812B-2020.wrl" % NAME; fp.Models().push_back(m)
    pcbnew.SaveBoard(PCB, b)

def route(board):
    os.makedirs(BUILD, exist_ok=True)
    dsn, ses = os.path.join(BUILD, f"{NAME}.dsn"), os.path.join(BUILD, f"{NAME}.ses")
    if not pcbnew.ExportSpecctraDSN(board, dsn): raise SystemExit("DSN export failed")
    if os.path.exists(ses): os.remove(ses)
    r = subprocess.run(["java", "-jar", JAR, "-de", dsn, "-do", ses, "-mp", "60", "--gui.enabled=false"],
                       capture_output=True, text=True)
    open(os.path.join(BUILD, "freerouting.log"), "w").write(r.stdout + r.stderr)
    if not os.path.exists(ses) or not pcbnew.ImportSpecctraSES(board, ses): raise SystemExit("routing failed")
    for t in board.GetTracks():
        if t.GetClass() == "PCB_TRACK" and t.GetWidth() < mm(0.2): t.SetWidth(mm(0.2))

def run(*cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode: raise SystemExit(f"failed: {' '.join(cmd)}\n{r.stdout}{r.stderr}")
    return r.stdout

def drc():
    out = os.path.join(BUILD, "drc.json")
    run("kicad-cli", "pcb", "drc", "--severity-all", "--format", "json", "-o", out, PCB)
    d = json.load(open(out))
    errs = [v for v in d["violations"] if v["severity"] == "error"]
    for v in d["violations"]: print("  drc:", v["severity"], v["type"], v["description"][:70])
    if errs or d["unconnected_items"]:
        raise SystemExit(f"DRC: {len(errs)} errors, {len(d['unconnected_items'])} unconnected")
    print(f"DRC ok ({len(d['violations'])} warnings)")

def fab():
    gerb = os.path.join(FAB, "gerbers"); shutil.rmtree(gerb, ignore_errors=True); os.makedirs(gerb)
    b = pcbnew.LoadBoard(PCB); b.GetDesignSettings().SetAuxOrigin(P(0, H)); pcbnew.SaveBoard(PCB, b)
    run("kicad-cli", "pcb", "export", "gerbers", "--layers",
        "F.Cu,B.Cu,F.Mask,B.Mask,F.Paste,F.Silkscreen,B.Silkscreen,Edge.Cuts",
        "--no-x2", "--subtract-soldermask", "--use-drill-file-origin", "-o", gerb + "/", PCB)
    run("kicad-cli", "pcb", "export", "drill", "--format", "excellon", "--excellon-units", "mm",
        "--drill-origin", "plot", "--excellon-separate-th", "-o", gerb + "/", PCB)
    with zipfile.ZipFile(os.path.join(FAB, f"{NAME}-gerbers.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        for f in sorted(os.listdir(gerb)): z.write(os.path.join(gerb, f), f)
    groups = {}
    for ref, (fpid, val, mpn, _) in PARTS.items(): groups.setdefault((val, fpid, mpn), []).append(ref)
    key = lambda r: (r.rstrip("0123456789"), int(r[len(r.rstrip("0123456789")):]))
    with open(os.path.join(FAB, f"{NAME}-BOM.csv"), "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Item #", "Designator", "Qty", "Manufacturer", "Mfg Part #", "Description / Value",
                    "Package/Footprint", "Type", "Your Instructions / Notes"])
        for i, ((val, fpid, mpn), refs) in enumerate(sorted(groups.items(), key=lambda kv: key(min(kv[1], key=key))), 1):
            refs.sort(key=key)
            mfr, part = mpn.split(" ", 1) if mpn.split(" ", 1)[0] in ("JST", "Worldsemi") else ("", mpn)
            w.writerow([i, ",".join(refs), len(refs), mfr, part, val, fpid.split(":")[1],
                        "THT" if refs[0].startswith("J") else "SMD",
                        "any equivalent OK" if mpn.startswith(("0603", "0805")) else ""])
    raw = os.path.join(BUILD, "pos.csv")
    run("kicad-cli", "pcb", "export", "pos", "--side", "front", "--format", "csv", "--units", "mm",
        "--use-drill-file-origin", "-o", raw, PCB)
    with open(raw) as fi, open(os.path.join(FAB, f"{NAME}-CPL.csv"), "w", newline="") as fo:
        w = csv.writer(fo); w.writerow(["Designator", "Mid X", "Mid Y", "Layer", "Rotation"])
        for row in csv.DictReader(fi):
            if row["Ref"].startswith("H"): continue
            w.writerow([row["Ref"], f'{float(row["PosX"]):.3f}mm', f'{float(row["PosY"]):.3f}mm', "Top",
                        f'{float(row["Rot"]):.0f}'])
    print("fab:", ", ".join(sorted(os.listdir(FAB))))

def renders():
    os.makedirs(REND, exist_ok=True)
    for name, args in [("top", ["--side", "top"]), ("bottom", ["--side", "bottom"]),
                       ("iso", ["--side", "top", "--rotate", "-35,0,-25", "--zoom", "0.9"])]:
        run("kicad-cli", "pcb", "render", "-o", os.path.join(REND, f"{name}.png"), "--quality", "high",
            "--width", "1600", "--height", "1600", "--background", "opaque", *args, PCB)

def main():
    for d in (BUILD, FAB): os.makedirs(d, exist_ok=True)
    board, fps = build()
    silk(board, fps)
    route(board)
    pcbnew.SaveBoard(PCB, board)
    print(f"coil ≈ {wheeler_uH():.2f} uH")
    drc()
    sys.path.insert(0, HERE); import loopcheck
    loops = {k: v for k, v in loopcheck.holes(PCB).items() if k != "COIL"}   # the spiral itself encloses area
    loops.update(loopcheck.cycles(PCB))
    if loops: raise SystemExit(f"closed copper loops inside the antenna: {loops}")
    print("loop check ok (no shorted turns)")
    models(); fab(); renders()

if __name__ == "__main__":
    main()
