"""Separate LoRA for clarification. Its output never represents a machining command."""

import json
import random
import re
from pathlib import Path

TESTS = json.loads(Path(__file__).with_name("clarify.json").read_text("utf8"))
QUESTIONS = {
    "x": "An welcher X-Position soll ich arbeiten (in mm)?",
    "y": "An welcher Y-Position soll ich arbeiten (in mm)?",
    "diameter": "Welchen Durchmesser soll die Bohrung haben (in mm)?",
    "depth": "Wie tief soll das Sackloch werden (in mm)?",
    "mode": "Soll ich durchbohren oder nur bis zu einer bestimmten Tiefe? Bitte gib „durch“ oder die Tiefe in mm an.",
    "thread": "Welche Gewindegröße soll das Kernloch bekommen (M6, M8 oder M10)?",
    "conflict": "Durchgang und Sackloch passen nicht zusammen. Soll ich durchbohren oder ein Sackloch mit der gewünschten Tiefe bohren?",
}


def target(k):
    return {"ask": k} if k else None


def exercises(count, seed):
    import drills
    import taps
    import threads
    import xy

    rng = random.Random(seed)
    pick = rng.choice
    held = (
        TESTS
        + xy.TESTS
        + xy.CONTROL
        + xy.LANGUAGE
        + drills.CONTROL
        + drills.THROUGH_CONTROL
        + threads.TESTS
        + threads.CONTROL
        + taps.TESTS
        + taps.CONTROL
    )
    for part in drills.TESTS.values():
        held += part
    seen = {t.casefold() for t, v in held}
    rows = []
    for _ in range(count * 60):
        x, y, d, z, m = (
            rng.randint(8, 72),
            rng.randint(8, 52),
            rng.randint(2, 12),
            rng.randint(1, 9),
            pick([6, 8, 10]),
        )
        a, b = f"X{x}", f"Y{y}"
        loc = pick(
            [
                f"{a} {b}",
                f"{a} {b}",
                f"{b} und {a}",
                f"{a} und {b}",
                f"{b} {a}",
                f"X={x} Y={y}",
            ]
        )
        dia = pick(
            [f"Ø{d}", f"Ø{d}", f"Ø{d} mm", f"Durchmesser {d} mm", f"{d} mm Durchmesser"]
        )
        depth = pick([f"{z} mm tief", f"Tiefe {z} mm", f"{z} mm tief", f"Tiefe {z}"])
        hand = pick(["", "", " links", " rechts"])
        through = pick(["ganz durch", "durch", "durchgehend", "komplett durch"])
        lead = pick(
            [
                "",
                "",
                "Bitte ",
                "Mach mal ",
                "Ich brauche ",
                "Ich möchte ",
                "Könntest du ",
                "Da wäre noch ",
                "Jetzt bitte ",
                "Für mich bitte ",
                "Auf meiner Zeichnung: ",
                "Setz mir ",
            ]
        )
        place = pick(
            ["in die Platte", "auf der Platte", "Platte", "in der Platte", "Platte"]
        )
        category = (list(QUESTIONS) + [None] * 4)[len(rows) % 11]
        pos = loc
        if category in ("x", "y"):
            pos = b if category == "x" else a
        if category in ("diameter", "depth", "mode", "conflict") and rng.random() < 0.2:
            pos = pick(["", "mittig", "in der Mitte"])
        dest = f"{place} bei {pos}" if pos else place
        if pos in ("", "mittig", "in der Mitte") and rng.random() < 0.45:
            dest = pos
        if category == "depth":
            text = pick(
                [
                    f"Sackloch {dia} {dest}",
                    f"{dest} ein Sackloch mit {dia} bohren",
                    f"{dest}, Sackloch {dia}",
                    f"Ein Sackloch {dia} {dest}, Tiefe kommt später",
                    f"bei {pos} ein Sackloch in der Platte, {dia}",
                    f"Ich hätte gerne ein Sackloch {dest} mit {dia}",
                    f"Bohr ein Sackloch {dest}, {dia} bitte",
                ]
            )
        elif category == "diameter":
            text = pick(
                [
                    f"Loch {dest} {through} bohren",
                    f"{dest} eine Durchgangsbohrung",
                    f"{dest} ein Loch {depth}",
                    f"Bohre {dest} {depth}",
                    f"Sackloch {dest}, {depth}",
                    f"{dest} {through} bohren, Durchmesser fehlt",
                    f"Einmal bei {pos} durch die Platte bohren",
                    f"Bohrung {dest}, {depth}, wie groß sage ich später",
                    f"Durchgangsloch {dest}",
                ]
            )
        elif category in ("x", "y"):
            text = pick(
                [
                    f"{dest} {dia} {through} bohren",
                    f"bei {pos} durch die Platte mit {dia}",
                    f"Sackloch {dia} {dest}, {depth}",
                    f"Durchgangsloch {dest} mit {dia}",
                    f"Platte {pos}, {dia}, {depth}",
                    f"Kernloch der Platte bei {pos} M{m}{hand}",
                    f"M{m}{hand} in das Kernloch {dest}",
                    f"Platte {pos}, Kernloch mit M{m}{hand} versehen",
                    f"{dest} ein Loch {dia} {through}",
                ]
            )
            if rng.random() < 0.25:
                text += ", " + pick(
                    [
                        "Rest folgt",
                        category.upper() + " fehlt noch",
                        "zweite Koordinate kommt später",
                    ]
                )
        elif category == "mode":
            text = pick(
                [
                    f"{dest} ein Loch {dia}",
                    f"Bohrung {dia} {dest}",
                    f"Bohre {dest} mit {dia}",
                    f"{dest}, {dia} bohren",
                    f"Ich hätte gern ein Loch mit {dia} {dest}",
                    f"{dest} eine Bohrung mit {dia}",
                    f"Ein Loch {dest}, {dia}. Wie tief weiß ich noch nicht",
                    f"Auf der Platte {pos} brauche ich {dia}",
                ]
            )
        elif category == "thread":
            text = pick(
                [
                    f"{dest} das Kernloch mit Gewinde versehen",
                    f"Bitte ein Gewinde ins Kernloch der Platte bei {loc} schneiden",
                    f"Platte, Kernloch {loc}, Gewindegröße noch offen",
                    f"Ein Innengewinde in das Kernloch {dest}",
                    f"Schneide ein Gewinde {hand} in das Kernloch {dest}",
                    f"Das Kernloch {dest} soll ein Gewinde bekommen",
                    f"Gewinde ins vorhandene Kernloch der Platte an {loc}",
                    f"Platte {loc}. Kernloch bitte fertig schneiden",
                ]
            )
        elif category == "conflict":
            text = pick(
                [
                    f"{dest} {dia} ganz durch und {depth}",
                    f"Durchgangsbohrung {dia} {dest}, {depth}",
                    f"{dest} ein Loch {dia} {depth} und {through}",
                    f"Bohr mit {dia} {dest} gleichzeitig durch und {depth}",
                    f"Sackloch {dia} {dest}, {through}",
                    f"{dest} {dia} {through} und nur {depth} bohren",
                    f"Durch die Platte bei {loc} {dia}, aber {depth}",
                ]
            )
        else:
            text = pick(
                [
                    f"{dest} {dia} {through} bohren",
                    f"Sackloch {dia} {dest}, {depth}",
                    f"Bohrung {dest}, {dia}, {depth}",
                    f"Durch die Platte bei {loc} mit {dia} bohren",
                    f"Platte {loc}, {dia} {through}",
                    f"{dest} ein Loch {dia}, {depth}",
                    f"Ich hätte gerne {dia} {dest} nur {depth}",
                    f"Kernloch der Platte bei {loc} M{m}{hand}",
                    f"{dest} M{m}{hand} ins Kernloch",
                    f"Das Kernloch {dest} braucht M{m}{hand}",
                    f"Miss die Bohrung {dest}",
                    f"Nur ansehen, Sackloch {dia} {dest}",
                    f"Wie tief ist die Bohrung {dest} mit {dia}?",
                    f"Wie groß ist das Kernloch {dest}?",
                    f"Hat die Platte bei {loc} ein Kernloch?",
                    f"Durchmesser des Lochs {dest} messen",
                    f"Bitte nichts {dest} bohren",
                    f"Lösche die Bohrung {dest}",
                    f"Platte {loc} nur prüfen",
                    f"Sackloch {dia}, {depth}",
                    f"Durchgangsbohrung {dia}",
                    f"Quader {x} x {y} x {z} mm",
                    f"Gewindestange M{m} {x} mm",
                    f"Zylinder {dia}, Höhe {x} mm",
                ]
            )
        text = " ".join((lead + text + pick(["", ".", " bitte."])).split())
        if text.casefold() in seen or len(text) > 160:
            continue
        seen.add(text.casefold())
        rows.append((text, target(category)))
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Übungen für Rückfragen.")


def decode(raw):
    try:
        v = json.loads(raw)
    except ValueError:
        return False, None
    if v is None:
        return True, None
    if (
        isinstance(v, dict)
        and set(v) == {"ask"}
        and isinstance(v["ask"], str)
        and v["ask"] in QUESTIONS
    ):
        return True, v["ask"]
    return False, None


def compare(rt, tok, load, active, extended, release):
    results = {}
    for phase, plugins in (("before", active), ("after", extended)):
        net = load(plugins["clarify"]) if "clarify" in plugins else None
        rows = []
        for i, (text, expected) in enumerate(TESTS):
            rt.check()
            raw = rt.generate(net, tok, [text])[0] if net is not None else "null"
            valid, k = decode(raw)
            rows.append(
                {
                    "text": text,
                    "expected": expected,
                    "raw": raw,
                    "valid": valid,
                    "field": k,
                    "question": QUESTIONS.get(k),
                    "ok": valid and k == expected,
                }
            )
            rt.emit(
                phase="clarify",
                done=i + 1 + (len(TESTS) if phase == "after" else 0),
                total=len(TESTS) * 2,
                latest=text,
            )
        results[phase] = rows
        del net
        release()
    return results


def in_scope(text):
    t = text.casefold()
    return bool(
        re.search(r"bohr|loch|löcher|durchgang|platte.*(?:ø|durchmesser)", t)
    ) and ("kernloch" in t or not re.search(r"gewinde|\bm\s*\d", t))


def gaps(text, positions=False):
    """Safety check only. Never infer a question on behalf of the adapter."""
    t = text.casefold()
    if not in_scope(t) or re.search(
        r"\b(?:miss|messen|vermessen|prüfen|prüfe|ansehen|lösche|löschen|entfernen|entferne|versetze|verschiebe|nichts|nicht|keine|keinen|zwei|drei|jeweils|gesperrt|radius|seitlich|unten|verschieben|vergrössere|quader|grundplatte)\b|^\s*(wie|ist|welch|hat|wo|was|weisst)|wie tief ist|\bwelche\w*\b|schau nur|^wann\b|wie gross ist|millimetern? rest|restboden",
        t,
    ):
        return set()

    def has(pattern):
        return bool(re.search(pattern, t))

    missing = set()
    x, y = [has(r"\b" + k + r"\s*[:=]?\s*[-+]?\d") for k in ("x", "y")]
    if (
        positions
        and not x
        and not y
        and (
            "kernloch" in t
            or has(
                r"frei\w* (?:\w+ )?(?:position|stelle|koordinaten)|position (?:ist )?noch offen|aussermittig"
            )
        )
    ):
        missing.update(("x", "y"))
    if x != y:
        missing.add("y" if x else "x")
    if "kernloch" in t:
        if not has(r"\bm\s*\d"):
            missing.add("thread")
        return missing
    if not (
        positions and has(r"durchmesser\s+(?:nehmen wir|ist|soll)\s+\d")
    ) and not has(
        r"ø\s*\d|\bd\s*=\s*\d|durchmesser\s*(?:von\s*)?[:=]?\s*\d|\d\s*(?:mm|millimeter[n]?)\s*(?:im\s+)?durchmesser|\d\s*-\s*mm\s*-|\d\s*mm\s*gross"
    ):
        missing.add("diameter")
    through = has("durch(?!messer)")
    depth = has(
        r"(?:bohr)?tiefe\s*(?:von\s*)?[:=]?\s*\d|\d\s*(?:(?:mm|millimeter[n]?)\s*)?(?:bohr)?tief"
    )
    if through and (depth or "sack" in t):
        missing.add("conflict")
    elif not through and not depth:
        missing.add("depth" if "sack" in t else "mode")
    return missing


def accept(raw, text):
    valid, field = decode(raw)
    return field if valid and field in gaps(text) else None


def ask(rt, tok, load, active, text):
    if "clarify" not in active or not in_scope(text):
        return False
    possible = gaps(text)
    if not possible:
        return False
    net = load(active["clarify"])
    raw = rt.generate(net, tok, [text])[0]
    field = accept(raw, text)
    if field:
        rt.emit(
            phase="answer",
            answer="Rückfrage · " + QUESTIONS[field],
            questionField=field,
            sourceText=text,
        )
    else:
        rt.emit(
            phase="answer",
            answer="Kein Befehl · Bitte prüfe die fehlenden oder widersprüchlichen Angaben.",
        )
    return True
