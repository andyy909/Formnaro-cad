"""Bilingual training prompts for single plain sleeves."""

import random
from sleeves import TESTS


def norm(t):
    return " ".join(t.casefold().split()).strip(" .!")


def exercises(n, seed):
    r = random.Random(seed)
    p = r.choice
    rand = r.randint
    rows = {}
    banned = {norm(t) for t, _ in TESTS}
    held = {tuple(sorted(c.items())) for _, c in TESTS if c}
    while len(rows) < n:
        en = bool(rand(0, 1))
        o = rand(12, 60)
        l = rand(5, 80)
        wall = bool(rand(0, 1))
        k = "wall" if wall else "inner"
        v = rand(1, min(12, (o - 4) // 2)) if wall else rand(4, o - 2)
        if (
            tuple(sorted(dict(op="sleeve", outer=o, **{k: v}, length=l).items()))
            in held
        ):
            continue
        t = (
            p(
                [
                    "Sleeve",
                    "Spacer sleeve",
                    "Bushing",
                    "Sleeve spacer",
                    "Spacer",
                    "Please make a sleeve",
                    "Create a bushing",
                    "I need a spacer sleeve",
                    "Make a sleeve with",
                    "Please create a sleeve",
                    "Give me a sleeve",
                    "Build a spacer",
                ]
            )
            if en
            else p(
                [
                    "Hülse",
                    "Distanzhülse",
                    "Buchse",
                    "Abstandshülse",
                    "Bitte eine Hülse",
                    "Mach mir eine Distanzhülse",
                    "Ich brauche eine Hülse",
                    "Erzeuge eine Buchse",
                    "Eine Hülse mit",
                    "Bitte Distanzhülse",
                    "Erstelle eine Hülse",
                    "Hülse bitte",
                ]
            )
        )
        impossible = rand(1, 10) == 1
        if impossible:
            v = rand((o + 1) // 2, 40) if wall else rand(o, 70)

        def fmt(num):
            return str(num) + p(["", " mm", "", "mm"])

        a, b, h = fmt(o), fmt(v), fmt(l)
        if en:
            outer = (
                p(
                    [
                        "outer Ø",
                        "outside diameter",
                        "OD",
                        "outer diameter",
                        "outer",
                        "OD",
                        "outer diameter of",
                        "outer Ø",
                    ]
                )
                + " "
                + a
            )
            inner = (
                p(
                    [
                        "inner Ø",
                        "inside diameter",
                        "ID",
                        "inner diameter",
                        "inner",
                        "ID",
                        "inner diameter of",
                        "inner Ø",
                    ]
                )
                + " "
                + b
            )
            thick = p(
                [
                    "wall thickness " + b,
                    "wall " + b,
                    b + " wall",
                    b + " wall thickness",
                    "wall thickness of " + b,
                ]
            )
            length = p(["length " + h, "length of " + h, h + " long", "length " + h])
        else:
            outer = (
                p(
                    [
                        "Außen-Ø",
                        "außen Ø",
                        "Außendurchmesser",
                        "außen",
                        "Außenmaß",
                        "Außen-Ø",
                        "Außen Ø",
                        "Ø",
                    ]
                )
                + " "
                + a
            )
            inner = (
                p(
                    [
                        "Innen-Ø",
                        "innen Ø",
                        "Innendurchmesser",
                        "innen",
                        "Innenmaß",
                        "Innen-Ø",
                        "Innen Ø",
                    ]
                )
                + " "
                + b
            )
            thick = p(
                [
                    "Wanddicke " + b,
                    "Wand " + b,
                    b + " Wand",
                    b + " Wandstärke",
                    "Wandstärke " + b,
                    b + " Wanddicke",
                ]
            )
            length = p(["Länge " + h, "Länge " + h, h + " lang", "Länge " + h])
        if rand(0, 3) == 0 and not en:
            outer = p([a + " außen", "Ø" + a + " außen", a + " Außendurchmesser"])
            inner = p([b + " innen", "Ø" + b + " innen", b + " Innendurchmesser"])
        fields = [outer, thick if wall else inner, length]
        c = dict(op="sleeve", outer=o, **{k: v}, length=l)
        neg = rand(0, 99)
        if impossible:
            c = None
        elif neg < 28:
            if neg < 13:
                fields.pop(rand(0, 2))
            elif neg < 25:
                t = (
                    p(
                        [
                            "Only inspect ",
                            "Just measure ",
                            "Check ",
                            "Do not create ",
                            "Delete ",
                            "Two ",
                            "Resize ",
                            "Show ",
                            "Verify ",
                            "No ",
                            "Copy ",
                            "Move ",
                        ]
                    )
                    + "the "
                    + p(["sleeve", "bushing", "spacer sleeve"])
                    if en
                    else p(
                        [
                            "Prüfe nur die ",
                            "Nur messen: ",
                            "Keine ",
                            "Zwei ",
                            "Lösche die ",
                            "Verschiebe die ",
                            "Zeige die ",
                            "Miss die ",
                            "Kontrolliere die ",
                            "Verlängere die ",
                        ]
                    )
                    + p(["Hülse", "Distanzhülse", "Buchse"])
                )
            else:
                fields.append(
                    p(
                        [
                            inner if wall else thick,
                            ("radius " if en else "Radius ") + a,
                            ("length " if en else "Länge ") + b,
                            ("with flange" if en else "mit Flansch"),
                            ("threaded" if en else "mit Gewinde"),
                        ]
                    )
                )
            c = None
        r.shuffle(fields)
        if c and not wall and rand(0, 4) == 0:
            fields = ["Ø" + str(o) + "/" + str(v) + p([" x ", " × ", "x", "×"]) + h]
        if c and rand(0, 4) == 0:
            fields.append("open at both ends" if en else "beidseitig offen")
        t = (
            t
            + p([" ", ": ", ", ", " "])
            + p([", ", ", ", " · ", " ", "; "]).join(fields)
            + p(["", ".", "", "."])
        )
        if norm(t) not in banned:
            rows[t] = c
            banned.add(norm(t))
    return list(rows.items())
