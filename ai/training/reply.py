"""Learn typed values in German replies independently from CAD commands."""

import json
import random
import re
from pathlib import Path

TESTS = json.loads(Path(__file__).with_name("reply.json").read_text("utf8"))
ORDER = ("x", "y", "diameter", "depth", "thread")


def exercises(count, seed):
    rng = random.Random(seed)
    pick = rng.choice
    held = {s.casefold() for s, v in TESTS}
    rows = []
    for _ in range(count * 70):
        x, y, d, z, m = (
            rng.randint(10, 70),
            rng.randint(9, 51),
            rng.randint(2, 12),
            rng.randint(1, 9),
            pick([6, 8, 10]),
        )
        through = rng.random() < 0.26
        values = {
            "x": x,
            "y": y,
            "diameter": d,
            "depth": 0 if through else z,
            "thread": m,
        }
        kind = rng.random()
        if kind < 0.20:
            text = pick(
                [
                    f"X{x} oder X{x + 2}, Y{y}",
                    f"X{x} Y{y} X{x - 1}",
                    f"Y{y}, Y{y + 1}, X{x}",
                    f"Ø{d} oder Ø{d + 1}",
                    f"bei X{x} Y{y} nur prüfen",
                    f"X{x} Y{y} nicht bohren",
                    f"Nicht X{x} Y{y}",
                    f"bei X{x} bis X{x + 2} und Y{y}",
                    f"{x} und {y}",
                    f"X{x} und {y}",
                    f"X{x} Y{y} durch und {z} mm tief",
                    f"X{x} Y{y} Radius {d}",
                    f"X-{x} Y{y}",
                    f"X{x},5 Y{y}",
                    f"X{x} Y{y + 61}",
                    f"bei X{x} Y{y} etwa Ø{d}",
                    f"Wie tief ist es an X{x} Y{y}?",
                    f"Ø{d} und Ø{d + 2}",
                    f"X{x} Y{y} in cm",
                    f"X{x}, Y weiß ich noch nicht",
                    f"Platte bei X{x} Y{y} löschen",
                    f"Abbrechen bei X{x}",
                    f"X{x} und Y{y}, M12",
                    f"X{x} Y{y} vielleicht",
                    f"nicht Ø{d}",
                ]
            )
            target = None
        else:
            if kind < 0.33:
                keys = pick(
                    [
                        ("x", "y", "thread"),
                        ("x", "thread"),
                        ("y", "thread"),
                        ("thread",),
                    ]
                )
            else:
                keys = rng.sample(ORDER[:4], pick([1, 2, 2, 2, 3, 3, 4, 4]))
            target = {k: values[k] for k in ORDER if k in keys}

            def word(k, n):
                mm = pick(["", "", " mm", ""])
                if k in ("x", "y"):
                    a = k.upper()
                    return pick(
                        [
                            f"{a}{n}",
                            f"{a}{n}",
                            f"{a} {n}{mm}",
                            f"{a}={n}",
                            f"{a} = {n}{mm}",
                            f"{a} ist {n}{mm}",
                            f"{a} auf {n}{mm}",
                            f"{a} soll {n}{mm} sein",
                            f"{a}: {n}",
                            f"bei {a}{n}",
                        ]
                    )
                if k == "thread":
                    return pick([f"M{n}", f"M{n}", f"M {n}", f"Gewinde M{n}"])
                if k == "diameter":
                    return pick(
                        [
                            f"Ø{n}",
                            f"Ø{n}",
                            f"Ø {n}{mm}",
                            f"D={n}",
                            f"Durchmesser {n}{mm}",
                            f"{n} mm Durchmesser",
                            f"{n} mm im Durchmesser",
                            f"Durchmesser soll {n}{mm} sein",
                            f"Durchmesser ist {n}",
                            f"Durchmesser machen wir {n}{mm}",
                            f"Durchmesser von {n} mm",
                            f"{n} mm breit",
                        ]
                    )
                if not n:
                    return pick(
                        [
                            "durch",
                            "durchgehend",
                            "ganz durch",
                            "komplett durch",
                            "durchbohren",
                            "Durchgang",
                        ]
                    )
                return pick(
                    [
                        f"Tiefe {n}{mm}",
                        f"{n} mm tief",
                        f"{n} mm tief",
                        f"{n} tief",
                        f"Tiefe ist {n}{mm}",
                        f"{n} mm Tiefe",
                        f"Tiefe soll {n}{mm} sein",
                        f"Tiefe wäre {n} mm",
                        f"{n} Millimeter tief",
                    ]
                )

            parts = [word(k, values[k]) for k in keys]
            text = parts[0] + "".join(
                pick([" ", ", ", ", ", " und ", " und ", " mit ", " dann ", " / "]) + p
                for p in parts[1:]
            )
            text += pick(
                [
                    "",
                    "",
                    "",
                    " bitte",
                    " bitte.",
                    "",
                    " bohren",
                    ". Den Rest später.",
                    ".",
                    " passt.",
                ]
            )
        text = (
            pick(
                [
                    "",
                    "",
                    "",
                    "Bitte ",
                    "Nimm ",
                    "Ich möchte ",
                    "Korrektur: ",
                    "Doch lieber ",
                    "Bei ",
                    "Mach mal ",
                    "Ändere ",
                    "Also ",
                    "Ich nehme ",
                    "Setze ",
                    "Für mich bitte ",
                    "Bitte auf ",
                ]
            )
            + text
        )
        if len(text) > 124 or text.casefold() in held:
            continue
        held.add(text.casefold())
        rows.append((text, target))
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Antworten.")


def refine(count, seed):
    """Retain the general vocabulary, emphasize short groups and alternatives."""
    rng = random.Random(seed)
    pick = rng.choice
    rows = exercises(count // 4, seed + 1)
    seen = {t.casefold() for t, v in TESTS + rows}
    for _ in range(count * 30):
        x, y, d, z, m = (
            rng.randint(10, 72),
            rng.randint(9, 53),
            rng.randint(2, 12),
            rng.randint(1, 9),
            pick([6, 8, 10]),
        )
        a, b = (
            pick([f"X{x}", f"X {x}", f"X={x}", f"X{x}"]),
            pick([f"Y{y}", f"Y {y}", f"Y={y}", f"Y{y}"]),
        )
        dia = pick([f"Ø{d}", f"Durchmesser {d}", f"{d} mm Durchmesser", f"Ø{d}"])
        deep = pick([f"{z} mm tief", f"Tiefe {z}", f"{z} tief", f"Tiefe {z} mm"])
        join = pick([", ", ", ", " ", " und ", " "])
        loc = join.join([a, b])
        lead = pick(
            [
                "",
                "",
                "Bitte ",
                "Ich möchte ",
                "Setz auf ",
                "Nimm bitte ",
                "Also ",
                "Mach ",
                "Noch ",
                "Dann bitte ",
            ]
        )
        if rng.random() < 0.38:
            target = None
            bad = pick(
                [
                    f"{a} oder {x + 3}, {b}",
                    f"{a}, {b} oder {y + 2}, {dia}",
                    f"{loc}, {dia} oder {d + 1}",
                    f"{loc}, {dia}, {deep} oder {z + 1} mm",
                    f"{loc}, {z} bis {z + 2} mm tief",
                    f"{loc}, {dia}, aber X{x + 3}",
                    f"{loc}, {deep}, Y{y + 4}",
                    f"{loc}, {dia}, {deep}, aber Y{y + 1}",
                    f"{loc} zweimal",
                    f"Nicht {loc}, {dia}, {deep}",
                    f"{loc} {dia} nicht bohren",
                    f"{loc} nur nachmessen",
                    f"Was ist an {loc}?",
                    f"Bitte bei {loc} nur prüfen",
                    f"{loc} in Zoll",
                    f"{loc} in Zentimetern",
                    f"{loc}, {dia} in cm",
                    f"{a} von rechts {b}",
                    f"Gegenüber von {loc}",
                    f"{a} von der Kante und {b}",
                    f"{a} relativ zu {b}",
                    f"{loc} + 4 mm",
                    f"{loc} Abstand {z}",
                    f"{loc} und {deep}, durch",
                    f"{a} oder {b}",
                    f"{a} und vielleicht {b}",
                    f"{loc}, {dia}, {z} mm oder {z + 1} mm tief",
                    f"{a} {b}, Ø{d} bis Ø{d + 2}",
                    f"{a} oder {x + 2}, {b}, {dia}, {deep}",
                    f"{a} {b} M{m} oder M12",
                    f"Versetze {loc} um {z} mm",
                    f"X{x},5 Y{y} Ø{d}",
                ]
            )
            text = lead + bad
        else:
            lead = pick(
                [
                    "",
                    "",
                    "",
                    "Bitte ",
                    "Bitte ",
                    "Für mich ",
                    "Korrektur, ",
                    "Korrektur: ",
                    "Korrektur ",
                    "Doch lieber ",
                    "Ändere auf ",
                    "Erst mal nur ",
                    "Erstmal ",
                    "Mach es bei ",
                    "Ich meine ",
                    "Dann ",
                    "Ich hätte gerne ",
                    "Nehmen wir ",
                ]
            )
            keys = pick(
                [
                    "xy",
                    "xy",
                    "xy",
                    "xy",
                    "xy",
                    "xyd",
                    "xyz",
                    "xydz",
                    "xydz",
                    "xydz",
                    "dz",
                    "dz",
                    "xd",
                    "yd",
                    "yz",
                    "yz",
                    "xz",
                    "xym",
                    "xym",
                    "ym",
                    "xm",
                    "x",
                    "y",
                    "d",
                    "z",
                    "d0",
                    "xy0",
                    "xyd0",
                ]
            )
            vals = {
                "x": x,
                "y": y,
                "diameter": d,
                "depth": 0 if "0" in keys else z,
                "thread": m,
            }
            names = {
                "x": "x",
                "y": "y",
                "d": "diameter",
                "z": "depth",
                "0": "depth",
                "m": "thread",
            }
            forms = {
                "x": a,
                "y": b,
                "d": dia,
                "z": deep,
                "m": f"M{m}",
                "0": pick(["durch", "durchgehend", "ganz durch"]),
            }
            target = {k: v for k, v in vals.items() if k in {names[c] for c in keys}}
            parts = [forms[c] for c in keys]
            if rng.random() < 0.48:
                rng.shuffle(parts)
            text = (
                lead + join.join(parts) + pick(["", "", "", ".", " bitte", " bitte."])
            )
        if text.casefold() in seen:
            continue
        rows.append((text, target))
        seen.add(text.casefold())
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Ergänzungen.")


def decode(raw):
    try:
        v = json.loads(raw)
    except ValueError:
        return False, None
    if v is None:
        return True, None
    if (
        not isinstance(v, dict)
        or not v
        or not set(v).issubset(ORDER)
        or any(type(n) != int for n in v.values())
    ):
        return False, None
    return True, v


def evaluate(rt, tok, load, active, release):
    net = load(active["reply"])
    rows = []
    for text, expected in TESTS:
        rt.check()
        raw = rt.generate(net, tok, [text])[0]
        valid, v = decode(raw)
        rows.append(
            {
                "text": text,
                "expected": expected,
                "raw": raw,
                "ok": valid and v == expected,
            }
        )
        rt.emit(phase="reply", done=len(rows), total=len(TESTS), latest=text)
    del net
    release()
    return rows


def separate_axes(text):
    """Retry only an explicit pair of coordinates, never a choice or a negation."""
    pair = re.fullmatch(
        r"(?:bitte\s+)?([xy])\s*[:=]?\s*(\d{1,2})(?:\s*mm)?"
        r"(?:\s*,\s*|\s+(?:und\s+|sowie\s+)?)"
        r"([xy])\s*[:=]?\s*(\d{1,2})(?:\s*mm)?"
        r"(?:(?:\s*,\s*|\s+(?:und\s+)?)"
        r"((?:ø|durchmesser|tiefe|m)\s*\d{1,2}(?:\s*mm)?|\d{1,2}\s*mm\s+tief)"
        r"|[,\s]+(?:(?:den|die)\s+)?(?:durchmesser|tiefe)\s+später)?[.!]?",
        text.strip(),
        re.IGNORECASE,
    )
    if not pair or pair[1].lower() == pair[3].lower():
        return text
    # Deliberately deferred dimensions have no number. Never remove a value.
    axes = f"{pair[1].upper()}{pair[2]}, {pair[3].upper()}{pair[4]}"
    return axes + (" und " + pair[5] if pair[5] else "")


def predict(rt, tok, net, text):
    raw = rt.generate(net, tok, [text])[0]
    retry = separate_axes(text)
    if raw.strip() == "null" and retry != text:
        return rt.generate(net, tok, [retry])[0], retry
    return raw, None


def ask(rt, tok, load, active, text):
    net = load(active["reply"])
    raw, _ = predict(rt, tok, net, text)
    rt.emit(phase="answer", answer=raw, reply=True)
