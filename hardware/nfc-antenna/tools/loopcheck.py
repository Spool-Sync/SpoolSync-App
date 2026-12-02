#!/usr/bin/env python3
"""Fail if any net forms a closed copper loop (a shorted turn inside the coil).
Counts independent cycles per net: tracks are edges; track ends, vias and pads
are nodes (ends inside a pad/via are merged into it)."""
import sys, pcbnew
def cycles(path):
    b = pcbnew.LoadBoard(path)
    out = {}
    pads = [p for fp in b.GetFootprints() for p in fp.Pads()]
    vias = [t for t in b.GetTracks() if t.GetClass() == "PCB_VIA"]
    tracks = [t for t in b.GetTracks() if t.GetClass() == "PCB_TRACK"]
    nets = {t.GetNetname() for t in tracks}
    for net in nets:
        objs = [p for p in pads if p.GetNetname() == net] + [v for v in vias if v.GetNetname() == net]
        parent = {}
        def find(a):
            while parent.setdefault(a, a) != a: a = parent[a]
            return a
        def node(pt, layer):
            for i, o in enumerate(objs):
                if o.HitTest(pt) and (o.GetClass() == "PCB_VIA" or o.IsOnLayer(layer)): return ("o", i)
            return ("p", layer, round(pt.x / 1000), round(pt.y / 1000))
        E = 0; cyc = 0
        for t in tracks:
            if t.GetNetname() != net: continue
            na, nc = node(t.GetStart(), t.GetLayer()), node(t.GetEnd(), t.GetLayer())
            if na == nc: continue                      # stub inside one pad/via
            a, c = find(na), find(nc)
            if a == c: cyc += 1
            else: parent[a] = c
        if cyc: out[net] = cyc
    return out
def holes(path):
    """Second, geometric check: union each net's copper (both layers projected,
    pads + tracks + vias) and count enclosed holes.  Conservative: an F/B
    crossing without a via also shows up."""
    b = pcbnew.LoadBoard(path)
    res = {}
    by = {}
    for t in b.GetTracks():
        by.setdefault(t.GetNetname(), []).append(t)
    for fp in b.GetFootprints():
        for p in fp.Pads(): by.setdefault(p.GetNetname(), []).append(p)
    for net, items in by.items():
        if not net: continue
        ps = pcbnew.SHAPE_POLY_SET()
        for it in items:
            for layer in (pcbnew.F_Cu, pcbnew.B_Cu):
                if it.IsOnLayer(layer):
                    it.TransformShapeToPolygon(ps, layer, 0, pcbnew.FromMM(0.005), pcbnew.ERROR_INSIDE)
        ps.Simplify()
        h = sum(ps.HoleCount(i) for i in range(ps.OutlineCount()))
        if h: res[net] = h
    return res

if __name__ == "__main__":
    r = cycles(sys.argv[1]); h = holes(sys.argv[1])
    print("loops:", r or "none", "| enclosed holes:", h or "none"); sys.exit(1 if r or h else 0)
