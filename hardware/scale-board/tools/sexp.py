"""Minimal S-expression parser/writer for KiCad files."""
import re
TOK = re.compile(r'\s*(?:(\()|(\))|("(?:[^"\\]|\\.)*")|([^\s()"]+))')
class Sym(str): pass
def parse(text):
    stack=[[]]; pos=0; n=len(text)
    while pos<n:
        m=TOK.match(text,pos)
        if not m or m.end()==pos:
            if text[pos:].strip()=='' : break
            raise ValueError(f"parse error at {pos}: {text[pos:pos+40]!r}")
        pos=m.end()
        if m.group(1): stack.append([])
        elif m.group(2):
            l=stack.pop(); stack[-1].append(l)
        elif m.group(3):
            s=m.group(3)[1:-1].replace('\\"','"').replace('\\\\','\\'); stack[-1].append(s)
        elif m.group(4): stack[-1].append(Sym(m.group(4)))
    return stack[0]
def q(s): return '"'+str(s).replace('\\','\\\\').replace('"','\\"')+'"'
def dump(x, ind=0):
    if isinstance(x,list):
        if not x: return "()"
        simple=all(not isinstance(e,list) for e in x)
        if simple: return "("+" ".join(dump(e) for e in x)+")"
        head=[]; i=0
        while i<len(x) and not isinstance(x[i],list): head.append(dump(x[i])); i+=1
        s="("+" ".join(head)
        for e in x[i:]: s+="\n"+"\t"*(ind+1)+dump(e,ind+1)
        return s+"\n"+"\t"*ind+")"
    if isinstance(x,Sym): return str(x)
    if isinstance(x,bool): return "yes" if x else "no"
    if isinstance(x,(int,float)):
        if isinstance(x,float):
            r=f"{x:.4f}".rstrip('0').rstrip('.'); return r if r not in("-0","") else "0"
        return str(x)
    return q(x)
def find(x,key): return [e for e in x if isinstance(e,list) and e and e[0]==key]
def find1(x,key):
    r=find(x,key); return r[0] if r else None
