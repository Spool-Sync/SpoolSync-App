#!/usr/bin/env python3
"""Autoroute scale-board.kicad_pcb with Freerouting, then fill zones.

  python3 tools/route.py [--passes N]

Steps: export Specctra DSN → Freerouting (headless) → import SES → add GND
pours on F/B → fill all zones → save.  Run gen_pcb.py first; this script
routes whatever placement is in the .kicad_pcb.
"""
import os, sys, subprocess, argparse, shutil
import pcbnew
HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import gen_pcb

ROOT = os.path.abspath(os.path.join(HERE, ".."))
PCB = os.path.join(ROOT, "scale-board.kicad_pcb")
WORK = os.path.join(ROOT, "build")
JAR = os.path.expanduser("~/.local/share/freerouting/freerouting-2.5.0.jar")

PLANE_NETS = ("GND", "+5V")
# Fine-pitch pins the router can't escape on its own: give them a stub + via too.
# MCP251863: RXCAN(1)->RXD(11) and TXCAN(28)->TXD(20) cross the package; MISO(24).
ESCAPE_PADS = {(u, n) for u in ("U8", "U11") for n in ("1", "11", "20", "24", "28")}
ESCAPE_W = 0.2
VIA_D, VIA_DRILL, STUB_W, CLR = 0.6, 0.3, 0.3, 0.2

def fanout(board):
    """Give every SMD pad on a plane net a short stub + via to its inner plane.
    Freerouting doesn't drop plane vias by itself.  Stubs/vias are locked so
    the router keeps them."""
    mm, V = pcbnew.FromMM, pcbnew.VECTOR2I
    W, H = gen_pcb.W, gen_pcb.H
    obstacles = []          # (x, y, radius_mm, netname) — pads approximated by circles/boxes below
    pads = [p for fp in board.GetFootprints() for p in fp.Pads()]
    # most constrained first: escape pads, then plane pads
    pads.sort(key=lambda p: (p.GetParentFootprint().GetReference(), p.GetNumber()) not in ESCAPE_PADS)
    def pad_box(p):
        bb = p.GetBoundingBox()
        return (pcbnew.ToMM(bb.GetLeft()), pcbnew.ToMM(bb.GetTop()), pcbnew.ToMM(bb.GetRight()), pcbnew.ToMM(bb.GetBottom()))
    boxes = [(pad_box(p), p.GetNetname(), p) for p in pads]
    # copper keep-outs (spool-holder screw heads): block them for every net
    for z in list(board.Zones()) + [z for fp in board.GetFootprints() for z in fp.Zones()]:
        if z.GetIsRuleArea():
            bb = z.GetBoundingBox()
            boxes.append(((pcbnew.ToMM(bb.GetLeft()), pcbnew.ToMM(bb.GetTop()),
                           pcbnew.ToMM(bb.GetRight()), pcbnew.ToMM(bb.GetBottom())), "<keepout>", z))
    vias = []
    stubs = []              # (x1, y1, x2, y2, net)
    def seg_clear(x1, y1, x2, y2, net, own, stub_w=STUB_W):
        """Stub from pad centre to via must clear other-net pads, vias and stubs."""
        n = max(2, int(((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5 / 0.05))
        need = stub_w / 2 + 0.15
        for i in range(n + 1):
            x, y = x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n
            for (l, t, rr, b), nn, p in boxes:
                if p is own or nn == net: continue
                dx = max(l - x, 0, x - rr); dy = max(t - y, 0, y - b)
                if (dx * dx + dy * dy) ** 0.5 < need: return False
            for sx1, sy1, sx2, sy2, sn in stubs:
                if sn == net: continue
                # point-to-segment distance
                vx, vy = sx2 - sx1, sy2 - sy1; L = vx * vx + vy * vy or 1e-9
                u = max(0, min(1, ((x - sx1) * vx + (y - sy1) * vy) / L))
                if ((x - sx1 - u * vx) ** 2 + (y - sy1 - u * vy) ** 2) ** 0.5 < STUB_W + 0.15: return False
        return True
    def free(x, y, net, own):
        r = VIA_D / 2 + CLR
        if not (1.0 < x < W - 1.0 and 1.0 < y < H - 1.0): return False
        for (l, t, rr, b), n, p in boxes:
            if p is own: continue
            dx = max(l - x, 0, x - rr); dy = max(t - y, 0, y - b)
            need = r if n != net else VIA_D / 2 + 0.05
            if (dx * dx + dy * dy) ** 0.5 < need: return False
        for vx, vy, vn in vias:
            if ((vx - x) ** 2 + (vy - y) ** 2) ** 0.5 < VIA_D + (CLR if vn != net else 0.1): return False
        return True
    added = skipped = 0
    for p in pads:
        net = p.GetNetname()
        fp = p.GetParentFootprint()
        escape = (fp.GetReference(), p.GetNumber()) in ESCAPE_PADS
        if (net not in PLANE_NETS and not escape) or p.HasHole() or not p.IsOnLayer(pcbnew.F_Cu): continue
        stub_w = ESCAPE_W if escape else STUB_W
        if fp.GetReference() == "U3" and p.GetNumber() == "41": continue   # has its own thermal vias
        px, py = pcbnew.ToMM(p.GetPosition().x), pcbnew.ToMM(p.GetPosition().y)
        cx, cy = pcbnew.ToMM(fp.GetPosition().x), pcbnew.ToMM(fp.GetPosition().y)
        l, t, rr, b = pad_box(p)
        hw, hh = (rr - l) / 2, (b - t) / 2
        # prefer pointing away from the footprint centre, along the pad's long axis
        dirs = []
        if hh >= hw: dirs += [(0, 1 if py >= cy else -1), (0, -1 if py >= cy else 1)]
        dirs += [(1 if px >= cx else -1, 0), (-1 if px >= cx else 1, 0)]
        if hw > hh: dirs += [(0, 1 if py >= cy else -1), (0, -1 if py >= cy else 1)]
        dirs += [(0.7, 0.7), (-0.7, 0.7), (0.7, -0.7), (-0.7, -0.7)]
        done = False
        for d in (0.55, 0.8, 1.1, 1.5, 2.0, 2.6):
            for dx, dy in dirs:
                ext = (hw if dx else 0) * abs(dx) + (hh if dy else 0) * abs(dy)
                vx, vy = px + dx * (ext + d), py + dy * (ext + d)
                if free(vx, vy, net, p) and seg_clear(px, py, vx, vy, net, p, stub_w):
                    via = pcbnew.PCB_VIA(board); via.SetPosition(V(mm(vx), mm(vy)))
                    via.SetWidth(mm(VIA_D)); via.SetDrill(mm(VIA_DRILL)); via.SetNet(p.GetNet()); via.SetLocked(True)
                    board.Add(via)
                    t = pcbnew.PCB_TRACK(board); t.SetStart(p.GetPosition()); t.SetEnd(V(mm(vx), mm(vy)))
                    t.SetWidth(mm(stub_w)); t.SetLayer(pcbnew.F_Cu); t.SetNet(p.GetNet()); t.SetLocked(True)
                    board.Add(t)
                    stubs.append((px, py, vx, vy, net))
                    vias.append((vx, vy, net)); boxes.append(((vx - VIA_D/2, vy - VIA_D/2, vx + VIA_D/2, vy + VIA_D/2), net, via))
                    added += 1; done = True; break
            if done: break
        if not done:
            skipped += 1
            print(f"  fanout: no room next to {fp.GetReference()}.{p.GetNumber()} ({net}) — left to the router")
    print(f"fanout: {added} plane/escape vias, {skipped} pads left to the router")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--passes", type=int, default=100)
    ap.add_argument("--strategy", default=None, help="Freerouting -us: greedy | global | hybrid")
    args = ap.parse_args()
    os.makedirs(WORK, exist_ok=True)
    dsn, ses = os.path.join(WORK, "scale-board.dsn"), os.path.join(WORK, "scale-board.ses")
    # always start from a freshly generated, unrouted board (removing tracks via
    # the Python API corrupts later footprint lookups in KiCad 10's SWIG bindings)
    gen_pcb.main()
    board = pcbnew.LoadBoard(PCB)
    fanout(board)
    if not pcbnew.ExportSpecctraDSN(board, dsn):
        raise SystemExit("DSN export failed")
    if os.path.exists(ses): os.remove(ses)
    cmd = ["java", "-jar", JAR, "-de", dsn, "-do", ses, "-mp", str(args.passes), "--gui.enabled=false"] + (["-us", args.strategy] if args.strategy else [])
    print("running:", " ".join(cmd))
    # stream Freerouting's output to build/freerouting.log (tail -f it to watch progress)
    log = os.path.join(WORK, "freerouting.log")
    with open(log, "w") as lf:
        subprocess.run(cmd, stdout=lf, stderr=subprocess.STDOUT)
    print(f"freerouting log: {os.path.relpath(log)}", flush=True)
    if not os.path.exists(ses):
        print(open(log).read()[-3000:])
        raise SystemExit("Freerouting produced no session file")
    if not pcbnew.ImportSpecctraSES(board, ses):
        raise SystemExit("SES import failed")
    # Freerouting necks tracks down to fit small pads; keep everything >= 0.15 mm
    widened = 0
    for t in board.GetTracks():
        if t.GetClass() == "PCB_TRACK" and t.GetWidth() < pcbnew.FromMM(0.15):
            t.SetWidth(pcbnew.FromMM(0.15)); widened += 1
    print(f"widened {widened} necked-down track segments to 0.15 mm")
    # GND pours on the outer layers (lower priority than nothing else; fills around traces)
    for layer in (pcbnew.F_Cu, pcbnew.B_Cu):
        gen_pcb.add_zone(board, layer, "GND", inset=0.0, priority=0, solid=True)
    filler = pcbnew.ZONE_FILLER(board)
    filler.Fill(board.Zones())
    pcbnew.SaveBoard(PCB, board)
    shutil.copy(PCB, os.path.join(WORK, "routed.kicad_pcb"))   # finish.py starts from this
    n_tracks = sum(1 for t in board.GetTracks() if t.GetClass() == "PCB_TRACK")
    n_vias = sum(1 for t in board.GetTracks() if t.GetClass() == "PCB_VIA")
    print(f"routed: {n_tracks} track segments, {n_vias} vias; log: {os.path.relpath(log)}")

if __name__ == "__main__":
    main()
