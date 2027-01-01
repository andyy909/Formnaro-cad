"""Synthetische Eingaben. Maße in mm, X = Länge, Y = Breite, Z = Höhe."""
import random



def box(x,y,z):
    return dict(op="create",type="box",size=[x,y,z])
def cylinder(d,h):
    return dict(op="create",type="cylinder",size=[d,d,h])
def sphere(d):
    return dict(op="create",type="sphere",size=[d,d,d])
def cube(a):
    return box(a,a,a)

def training(count,seed,cases):
    rng=random.Random(seed)
    pick=rng.choice
    reserved=[c for _,c in cases if c]
    blocked={t.casefold() for t,_ in cases}
    rows={}
    while len(rows)<count:
        x,y,z=[rng.randint(2,180) for _ in range(3)]
        typ=rng.randrange(13)
        if typ<3:
            label=pick(["Quader","Block","Platte","Grundplatte","Flachstück"])
            text=pick([f"{label} {x} {pick(['x','×','mal'])} {y} {pick(['x','×','mal'])} {z} mm",
                       f"{label} {x}x{y}x{z}",f"{label} mit den Maßen {x} × {y} × {z}",
                       f"{label}, {x} mm lang, {y} mm breit, {z} mm hoch",
                       f"{label} Länge {x} Breite {y} Höhe {z}",f"{label} {x} auf {y} mm, {z} mm dick",
                       f"{label} mit X={x}, Y={y}, Z={z} mm"])
            target=box(x,y,z)
        elif typ==3:
            values=pick([[f"{x} mm lang",f"{y} mm breit",f"{z} mm hoch"],
                         [f"Länge {x}",f"Breite {y}",f"Höhe {z}"]])
            rng.shuffle(values)
            text=pick(["Quader","Block","Platte"])+" "+", ".join(values)
            target=box(x,y,z)
        elif typ==4:
            text=pick([f"Würfel {x}",f"Würfel mit Kantenlänge {x} mm",f"Kubus {x} mm",f"Würfel, Kante {x}",f"{x} mm Würfel"])
            target=cube(x)
        elif typ<8:
            label=pick(["Zylinder","Vollzylinder","Rundstab","Scheibe","Rundmaterial"])
            diam=pick([f"Durchmesser {x} mm",f"Ø{x}",f"Ø {x} mm",f"D={x}",f"{x} mm Durchmesser"])
            height=pick([f"Höhe {z}",f"{z} mm hoch",f"H={z}",f"{z} mm dick",f"{z} mm lang"])
            text=pick([f"{label} {diam}, {height}",f"{label} mit {diam} und {height}",f"{label} {height}, {diam}",f"{diam} {label} {height}",f"{label} Ø{x} x {z}"])
            target=cylinder(x,z)
        elif typ==8:
            text=pick([f"Kugel Durchmesser {x} mm",f"Kugel Ø{x}",f"Kugel mit {x} mm Durchmesser",f"Vollkugel D={x}",f"Kugel, Ø {x} mm",f"{x} mm Durchmesser für eine Kugel"])
            target=sphere(x)
        elif typ==9:
            text=pick([f"Rohr D{x}, {z} lang", f"Durchgangsloch Ø{x} mm",f"Bohr bitte Ø{x} mm",f"Buchse, {x} mm außen, Länge {z}",f"Rundstab mit Innenbohrung, Ø{x} x {z}"])
            target=None
        elif typ==10:
            text=pick([f"Kugel R{x}",f"Zylinder r={x} H={z}",f"Block {x}x{y}x{z} cm",f"Würfel, {x} Zentimeter",f"Kugel Ø{x},5",f"Platte {x}x{y}x{z} mit Loch",f"Block {x}x{y}x{z} mit Fase"])
            target=None
        elif typ==11:
            text=pick([f"Miss die Kugel Ø{x}",f"Würfel {x} und Würfel {y}",f"Kopiere den Quader {x}x{y}x{z}",f"Ändere die Kugel auf Ø{x}",f"Zwei Zylinder Ø{x} H{z}",f"Verschiebe den Würfel {x} mm",f"Keinen Würfel mit {x} mm erzeugen"])
            target=None
        else:
            text=pick([f"Quader {x} x {y}",f"Zylinder Ø{x}",f"Bohrung Ø{x}",f"Gewinde M{x}",f"Lösche Teil {x}",f"Exportiere Teil {x}",f"Kugel Radius {x}",f"Zylinder Radius {x} Höhe {y}",f"Verschiebe um {x} mm",f"Platte {x}x{y}x{z} mit Bohrung",f"Würfel {x} cm",f"Quader {x}x{y}x{z} bei X={x}",f"Rohr Ø{x} Höhe {y}",f"Fase {x} mm",f"Zahnrad mit {x} Zähnen","Kugel","Quader","Zylinder","Würfel","Platte"])
            target=None
        prefix=pick(["","","","Bitte ","Erstelle ","Formnaro, ","Ich brauche ","Mach mir ","Zeichne ","Konstruiere ","Neu: ","Baue "])
        text=prefix+text+pick(["","","","."," bitte"])
        if rng.random()<.2: text=text.lower()
        if target not in reserved and text.casefold() not in blocked: rows[text]=target
    result=list(rows.items())
    rng.shuffle(result)
    return result


