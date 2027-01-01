"""Fachmodule für den mittigen Schnitt in einer separaten 100 × 80 × 30 mm Prüfplatte."""
import json
from pathlib import Path
import random
import re

TESTS=json.loads(Path(__file__).with_name("drills.json").read_text(encoding="utf-8-sig"))
CONTROL=json.loads(Path(__file__).with_name("drill-control.json").read_text(encoding="utf-8-sig"))
THROUGH_CONTROL=json.loads(Path(__file__).with_name("through-control.json").read_text(encoding="utf-8-sig"))
KINDS=tuple(TESTS)

def route(text,active):
    """Nur die Zuständigkeit festlegen. Maße und Befehl erzeugt der Adapter."""
    text=text.casefold()
    if not re.search(r"bohr|loch|löcher",text):
        return "core"
    blind=bool(re.search(r"sackloch|sacklöcher|tief",text))
    through=bool(re.search(r"durch(?!messer)|durchgang",text))
    if blind and through:
        return "ambiguous"
    kind="blind" if blind else "through" if through else None
    if kind in active:
        return kind
    return "core"

def target(pair):
    return None if pair is None else dict(op="drill",diameter=pair[0],depth=pair[1])

def parse_drill(raw,kind):
    try:
        v=json.loads(raw)
    except ValueError:
        return False,None
    if v is None:
        return True,None
    if not isinstance(v,dict) or set(v)!={"op","diameter","depth"} or v["op"]!="drill":
        return False,None
    d,z=v["diameter"],v["depth"]
    if type(d)!=int or type(z)!=int or not 2<=d<=24:
        return False,None
    if (kind=="through" and z==0) or (kind=="blind" and 1<=z<=29):
        return True,v
    return False,None

def exercises(kind,count,seed):
    rng=random.Random(seed)
    pick=rng.choice
    used={t.casefold() for tests in TESTS.values() for t,_ in tests}
    used.update(t.casefold() for t,_ in CONTROL+THROUGH_CONTROL)
    excluded={tuple(v) for _,v in TESTS["blind"]+CONTROL if v}
    rows=[]
    for _ in range(count*60):
        d=rng.randint(2,24)
        z=rng.randint(1,29)
        if kind=="blind" and (d,z) in excluded:
            continue
        diam=pick([f"Ø{d}",f"Ø {d} mm",f"D={d}",f"Durchmesser {d}",f"Durchmesser {d} mm",f"{d} mm Durchmesser",f"{d} mm im Durchmesser"])
        depth=pick([f"{z} mm tief",f"Tiefe {z}",f"Tiefe {z} mm",f"auf {z} mm Tiefe",f"Tiefe von {z} mm"])
        loc=pick(["","", "mittig ","von oben ","in der Mitte ","oben mittig "])
        lead=pick(["","","Bitte ","Ich brauche ","Setze ","Mach mir ","Für den Aufbau ","Erstelle ","Neu: ","Kannst du bitte ","Ich möchte "])
        out=target([d,0 if kind=="through" else z])
        if kind=="through":
            obj=pick(["Durchgangsloch","Durchgangsbohrung","durchgehendes Loch","durchgehende Bohrung"])
            word=pick(["ganz durch","komplett durch","durch die Platte","durch den Block","durchgehend"])
            s=pick([f"{obj} {diam}",f"{obj} mit {diam}",f"ein {d}-mm-Durchgangsloch",
                    f"ein Loch mit {diam} {word} bohren",f"Bohre {diam} {word}",
                    f"Bohrung {diam}, {word}",f"ein {obj} von {diam}",f"Loch {word}, {diam}",
                    f"Durchbohren mit {diam}",f"ein durchgehendes {d}-mm-Loch",
                    f"Bohre ein Loch {word}, {diam}",f"durchbohren, der Bohrer hat {d} mm Durchmesser"])
            bad=pick([f"Durchgangsbohrung Ø{d},5",f"Durchgangsloch Ø{25+d} mm","durchgehendes Loch",
                     f"zwei Löcher {diam} {word}",f"Gewindeloch M{d} {word}",f"Durchgangsloch {diam} seitlich von links"])
            noun=f"Durchgangsloch {diam}"
        else:
            obj=pick(["Sackloch","Sacklochbohrung","Bohrung","Loch"])
            s=pick([f"{obj} {diam}, {depth}", f"{obj} mit {diam} und {depth}",f"{obj} {depth}, {diam}",
                    f"{depth} bohren, {diam}",f"Bohre {diam} {depth}",f"Bohre ein Loch {diam}, {depth}",
                    f"ein {d}-mm-Sackloch {depth}",f"Sackloch, {depth} und {diam}",
                    f"Bohre {diam} auf eine Tiefe von {z} mm",f"{obj} mit {diam} {depth} bohren"])
            bad=pick([f"Sackloch Ø{d},5 mm, {depth}",f"Sackloch {diam}, Tiefe {30+z}",f"Sackloch {diam}",
                      f"Sackloch {depth}",f"zwei Sacklöcher {diam}, {depth}",f"Gewindebohrung M{d} {depth}",
                      f"Sackloch {diam} {depth} von unten", f"Sackloch Ø{25+d} {depth}"])
            noun=f"Sackloch {diam}, {depth}"
        if rng.random()<0.3:
            out=None
            s=pick([bad,bad,bad,bad,f"Miss das {noun}",f"Verschiebe das {noun}",f"Wie prüfe ich das {noun}?",
                    f"Ändere das {noun}",f"Kein {noun} erzeugen",f"{noun} bei X={z}"])
        # Kompakte Maße und vollständige Fragen gemeinsam mit längeren Aufträgen üben.
        if kind=="blind" and rng.random()<0.42:
            lead=pick(["","","","Bitte einmal ","Bohre ","Mittig ","Mach ein "])
            loc=""
            s=pick([f"Sackloch Ø{d} mm, {z} mm tief",f"Bohrung Ø{d} mm, {z} mm tief",
                    f"Sackloch Ø{d}, {z} mm tief",f"Sackloch D={d} Tiefe {z}",
                    f"Sackloch mit {d} mm Durchmesser und {z} mm Tiefe",
                    f"Loch {z} mm tief mit Ø{d} mm",f"Bohrung, {depth}, {diam}"])
            out=target([d,z])
            if rng.random()<0.28:
                out=None
                s=pick([f"Wie tief ist das Sackloch Ø{d}?",f"Gewinde M{d} ins Sackloch, {depth}",
                        f"Sackloch für M{d} mit Gewinde, {z} mm tief",f"Bohrung {diam} Tiefe {z+30}",
                        f"Bohrung mit Durchmesser {d} und Tiefe {z+100}",f"zwei Sacklöcher Ø{d}, {depth}",
                        f"Sackloch Ø{d} mm, {z} mm tief von unten", f"Sackloch Ø{d} mm, {z} mm tief mit Gewinde"])
        if kind=="through" and rng.random()<0.45:
            lead=pick(["","","","Bitte ","Einmal ","Ich möchte ein ","Bitte ein ","Setze ein "])
            loc=""
            s=pick([f"Durchgangsloch Ø{d} mm",f"Durchgangsbohrung Ø{d} mm",f"Durchgangsloch Ø{d}",
                    f"Durchgangsbohrung Ø {d}",f"Durchgangsloch mit Ø{d} mm",f"Durchgangsbohrung {diam}"])
            out=target([d,0])
            if rng.random()<0.38:
                out=None
                s=pick([f"zwei Löcher Ø{d} ganz durch",f"Durchgangsloch mit Radius {d} mm",
                        f"Durchgangsloch Ø{d},5 mm",f"Durchgangsbohrung Ø{25+d} mm",
                        f"durchgehendes Loch von {25+d} mm Durchmesser",f"Durchgangsloch Ø{d} vermessen",
                        f"Vergrößere die Durchgangsbohrung auf Ø{d} mm",f"Durchgangsbohrung Ø{d} von links",
                        f"Loch Ø{d} von unten durchbohren",f"Durchgangsloch mit Ø{d},7 mm",
                        f"Bohre zwei Löcher mit {diam} durch den Block"])
        t=(lead+loc+s+pick(["",".",""," bitte","."])).strip()
        if t.casefold() in used or route(t,[kind])!=kind:
            continue
        used.add(t.casefold())
        rows.append((t,out))
        if len(rows)==count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Bohrbeispiele.")

