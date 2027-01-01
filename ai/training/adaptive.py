"""Paare mit ähnlichen Maßen, aber unterschiedlichen Aufträgen. Keine Testantworten kopieren."""
import random
import re
from collections import Counter
from examples import box, cylinder, cube, sphere, training

LABELS = ["Dezimalmaß", "Bohrung", "Mehrere Körper", "Messen", "Position", "Widerspruch",
          "Einheit", "Radius", "Hohlkörper", "Bestehendes Teil", "Fehlendes Maß", "Negation",
          "Erklärung", "Bearbeitung", "Datei", "Bewegung"]
RULES = [
    r"\d[.,]\d", r"bohr|loch", r"\bzwei|\bdrei|\bpaar|und eine|und dazu",
    r"miss|vermess|messung|abstand", r"position|mittelpunkt|bei x\s*=",
    r"gleichzeitig|widerspr", r"\bcm\b|zentimeter|\d\s*m\b", r"radius|\br\s*=?\s*\d",
    r"rohr|hohl|hülse", r"bestehend|änder|vorhanden|lösch|reduzier", r"fehlt|ohne höhe",
    r"kein|nicht anlegen", r"erklär|anleitung", r"fase|fräs|nut\b", r"step|export|speicher",
    r"dreh|schieb|bewegen"
]

def focus(results):
    counts=Counter()
    for row in results:
        if row["ok"]:
            continue
        category=row.get("category")
        if category not in LABELS:
            text=row["text"].lower()
            category=next((k for k,rx in zip(LABELS,RULES) if re.search(rx,text)),None)
            if category is None:
                if row["expected"] is None and re.search(r"zylinder|quader|würfel|kugel",text):
                    category="Fehlendes Maß"
                else:
                    continue
        counts[category]+=1
    return dict(counts.most_common())

def make_pair(i,rng,control):
    x=rng.randint(430,950) if control else rng.randint(8,399)
    y=rng.randint(14,290)
    h=rng.randint(3,107)
    d=rng.randint(4,148)
    title=rng.choice(["Bitte", "Als Rohteil", "Für den Entwurf", "Für die Werkstatt", "Neu", "Als Grundkörper"])
    block=f"Quader {x} x {y} x {h}"
    ball=f"Kugel Ø{x}"
    cyl=f"Zylinder Ø{d} mm, Höhe {x}"
    a,b,c=block,ball,cyl
    if control:
        a=f"Block mit X={x}, Y={y} und Z={h} mm"
        b=f"Vollkugel von {x} mm Durchmesser"
        c=f"Vollzylinder von {x} mm Höhe und {d} mm Durchmesser"
    unit=f"Würfel, Kantenmaß {x}"
    pos,cmd,neg=[
        (c,cylinder(d,x),f"Stehender Stab von {x} mm Länge und {d}.75 mm Ø" if control else f"Zylinder Ø{d},5 mm, Höhe {x}"),
        (c,cylinder(d,x),f"Sackloch, Tiefe {x}, Bohrer Ø{d}" if control else f"Bohrung Ø{d} mm, Tiefe {x}"),
        (unit+" mm",cube(x),f"Ein Paar Würfel mit je {x} mm Kante" if control else f"Drei Würfel mit {x} mm Kante"),
        (a,box(x,y,h),f"Stimmen die Abmessungen beim {a}?" if control else f"Vermiss den {a}"),
        (a,box(x,y,h),a+(f" am Punkt ({d},0,0)" if control else f" mit Mittelpunkt bei X={d}")),
        (a,box(x,y,h),a+(f" mit zwei Vorgaben für die Höhe, {h} und {h+2} mm" if control else f" und gleichzeitig {h+2} hoch")),
        (unit+" mm",cube(x),f"Würfel mit {x} Zentimetern Kantenlänge" if control else unit+" cm"),
        (b,sphere(x),f"Eine massive Kugel von {x} mm Radius" if control else f"Kugel R{x}"),
        (c,cylinder(d,x),f"Hohlzylinder, Länge {x}, Außendurchmesser {d}, Wand 1" if control else f"Rohr Ø{d} mm, Höhe {x}"),
        (b,sphere(x),f"Die ausgewählte Kugel auf Durchmesser {x} bringen" if control else f"Bestehende Kugel auf Ø{x} ändern"),
        (c,cylinder(d,x),f"Senkrechter Zylinder Ø{x}, Höhe fehlt" if control else f"Zylinder mit Durchmesser {x} mm"),
        (a,box(x,y,h),f"Auf keinen Fall einen {a}" if control else f"Keinen {a} anlegen"),
        (b,sphere(x),f"Nur die Arbeitsschritte für eine {b} beschreiben" if control else f"Erkläre die Konstruktion einer {b}"),
        (a,box(x,y,h),a+(" mit gefräster Tasche" if control else " mit Fase")),
        (b,sphere(x),f"Speichere die {b} als STEP" if control else f"Exportiere die {b}"),
        (unit+" mm",cube(x),f"Würfel mit {x} mm Kantenmaß um 90 Grad schwenken" if control else f"Würfel {x} mm um 15 Grad drehen"),
    ][i]
    if control:
        return [(pos+".",cmd),(neg+".",None)]
    return [(title+": "+pos,cmd),(title+": "+neg,None)]

def prepare(count,seed,cases,own,weights,past=()):
    rng=random.Random(seed+713)
    reserved={t.casefold() for t,_ in [*cases,*own,*past]}
    reserved_targets=[c for _,c in [*cases,*own,*past] if c]
    def fresh(index,control):
        for _ in range(500):
            pair=make_pair(index,rng,control)
            if any(t.casefold() in reserved or (c and c in reserved_targets) for t,c in pair):
                continue
            reserved.update(t.casefold() for t,_ in pair)
            if control:
                reserved_targets.append(pair[0][1])
            return pair
        raise RuntimeError("Keine freien Aufgabenvarianten verfügbar.")
    probes=[(t,c,label) for i,label in enumerate(LABELS) for t,c in fresh(i,True)]
    rng.shuffle(probes)
    held=[(t,c) for t,c,_ in probes]
    choices=rng.choices(range(len(LABELS)),weights=[1+min(weights.get(k,0),4)*3 for k in LABELS],k=count//5)
    extra=[pair for i in choices for pair in fresh(i,False)]
    rows=training(count-len(extra),seed,[*cases,*own,*held,*extra,*past])
    rows.extend(extra)
    rng.shuffle(rows)
    assert len({t.casefold() for t,_ in held})==32
    assert not {t.casefold() for t,_ in held}&{t.casefold() for t,_ in [*rows,*own]}
    return rows,probes,dict(Counter(LABELS[i] for i in choices))
