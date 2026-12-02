import sys,os,copy
sys.path.insert(0,os.path.dirname(__file__))
from sexp import *
LIB="/usr/share/kicad/symbols"
_cache={}
PROJECT_LIB=os.path.join(os.path.dirname(os.path.abspath(__file__)),"..","scale-board.kicad_sym")
def lib(name):
    if name not in _cache:
        path=PROJECT_LIB if name=="scale-board" else f"{LIB}/{name}.kicad_sym"
        _cache[name]=parse(open(path).read())[0]
    return _cache[name]
def raw_symbol(libname,sym):
    for s in find(lib(libname),'symbol'):
        if s[1]==sym: return s
    raise KeyError(f"{libname}:{sym}")
def resolved(libname,sym):
    """Return flattened symbol (handles extends) named libname:sym."""
    s=copy.deepcopy(raw_symbol(libname,sym))
    ext=find1(s,'extends')
    if ext:
        base=resolved(libname,ext[1])
        # base: replace properties with derived's, rename subunits
        out=[Sym('symbol'),sym]
        props={p[1]:p for p in find(s,'property')}
        for e in base[2:]:
            if isinstance(e,list) and e[0]=='property' and e[1] in props: out.append(props.pop(e[1]))
            elif isinstance(e,list) and e[0]=='symbol':
                e=copy.deepcopy(e); e[1]=e[1].replace(ext[1]+"_",sym+"_",1) if e[1].startswith(ext[1]+"_") else e[1]; out.append(e)
            else: out.append(e)
        for p in props.values(): out.insert(2,p)
        s=out
    return s
def pins(s):
    res=[]
    def walk(x,unit=None):
        for e in x:
            if isinstance(e,list):
                if e[0]=='symbol' and isinstance(e[1],str):
                    u=e[1].rsplit('_',2); walk(e,int(u[-2]) if len(u)>=3 and u[-2].isdigit() else unit)
                elif e[0]=='pin':
                    at=find1(e,'at'); nm=find1(e,'name')[1]; num=find1(e,'number')[1]
                    res.append(dict(num=num,name=nm,type=str(e[1]),x=float(at[1]),y=float(at[2]),rot=float(at[3]) if len(at)>3 else 0,unit=unit))
    walk(s); return res
if __name__=="__main__":
    l,n=sys.argv[1].split(":")
    s=resolved(l,n)
    fp=[p for p in find(s,'property') if p[1]=='Footprint']
    print(n,"FP=",fp[0][2] if fp else None)
    for p in sorted(pins(s),key=lambda p:(p['unit'] or 0,p['num'].zfill(4))): print(f"  u{p['unit']} {p['num']:>4} {p['name']:<14} {p['type']:<14} ({p['x']},{p['y']}) r{p['rot']:.0f}")
