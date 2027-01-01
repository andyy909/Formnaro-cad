"""Lokale Bohrpositionen auf der Prüfplatte. Die Materialprüfung übernimmt der CAD-Kern."""

import json
import random
import re
from pathlib import Path


def read(name):
    return json.loads(Path(__file__).with_name(name + ".json").read_text("utf-8-sig"))


TESTS = read("xy")
CONTROL = read("xy-control")
LANGUAGE = read("xy-language")
HOLES = [(16, 15, 2.5), (64, 15, 3.4), (16, 45, 4.25), (64, 45, 3)]


def target(v):
    if v is None:
        return None
    mode, x, y, d, s = v
    return {
        "op": mode,
        "x": x,
        "y": y,
        "diameter": d,
        ("hand" if mode == "pilot" else "depth"): s,
    }


def matches(t):
    return bool(
        re.search(r"kernloch|kernlöcher", t, re.IGNORECASE)
        or (
            re.search(
                r"bohr|loch|durchgang|ø|durchmesser|gewinde|\bm\s*\d+", t, re.IGNORECASE
            )
            and (
                re.search(r"\by\s*[:=]?\s*[-+]?\d", t, re.IGNORECASE)
                or re.search(
                    r"\b(?:bei|an|position|koordinate|platte)\s*[:,]?\s+x\s*[:=]?\s*[-+]?\d|\bx\s*[:=]\s*[-+]?\d",
                    t,
                    re.IGNORECASE,
                )
                or (
                    re.search("bohr|loch|durchgang", t, re.IGNORECASE)
                    and re.search(r"\bx\s*[:=]?\s*\d", t, re.IGNORECASE)
                    and not re.search(r"\bm\s*\d+|\bx\s*\d+\s*x", t, re.IGNORECASE)
                )
            )
        )
    )


def parse(raw, text):
    try:
        v = json.loads(raw)
    except ValueError:
        return False, None
    if v is None:
        return True, None
    if not isinstance(v, dict) or v.get("op") not in ("pilot", "bore"):
        return False, None
    pilot = v["op"] == "pilot"
    if set(v) != {"op", "x", "y", "diameter", "hand" if pilot else "depth"}:
        return False, None
    t = text.casefold()
    # A declarative request can begin with "Was ich ... bräuchte, wäre ...".
    # Keep questions, negation, measurements and all geometry checks in force.
    if re.match(r"^\s*was\b", t):
        if not re.match(
            r"^\s*was\s+(?:ich|wir)\s+(?:(?:noch|jetzt|hier)\s+){0,2}"
            r"(?:bräuchte[n]?|brauche[n]?|benötige[n]?)\s*,?\s+(?:wäre|ist)\s+"
            r"(?:(?:ein|eine|einmal)\s+)?(?:m\s*\d|bohrung\b|sackloch\b|durchgangsloch\b)",
            t,
        ) or re.search(r"\?|\b(?:kein\w*|ob|prüf\w*|kontroll\w*|mess\w*|wissen|oder|vielleicht|nur|statt)\b", t):
            return False, None
    if "platte" not in t or re.search(
        r"block|zwei|mehrere|jeweils|unten|versetzt|relativ|ecke|kante|von rechts|von links|ab rechts|ab links|rückseite|unterseite|\bcm\b|\bzoll\b|miss\b|prüfe|messen|lösche|gesperrt|ohne|nicht\b|^\s*(ist|wie|wo|welch|hat)",
        t,
    ):
        return False, None
    num = r"([+-]?\d+(?:[.,]\d+)?)"

    def one(pattern, key):
        a = re.findall(pattern, t)
        return (
            len(a) == 1
            and type(v[key]) is int
            and float(a[0].replace(",", ".")) == v[key]
        )

    if not all(one(r"\b" + k + r"\s*[:=]?\s*" + num, k) for k in ("x", "y")):
        return False, None
    if not 0 < v["x"] < 80 or not 0 < v["y"] < 60:
        return False, None
    if pilot:
        if (
            "kernloch" not in t
            or not one(r"\bm\s*" + num, "diameter")
            or v["diameter"] not in (6, 8, 10)
        ):
            return False, None
        if re.search(r"tief|steigung|sack|×|\bm\d+\s*x\s*\d", t) or (
            "links" in t and "rechts" in t
        ):
            return False, None
        if v["hand"] != ("left" if "links" in t else "right"):
            return False, None
    else:
        if re.search(r"gewinde|kernloch|\bm\s*\d", t):
            return False, None
        d = v["diameter"]
        z = v["depth"]
        if type(d) != int or not 2 <= d <= 12 or type(z) != int or not 0 <= z < 10:
            return False, None
        values = re.findall(r"(?:ø|durchmesser)\s*[:=]?\s*" + num, t) + re.findall(
            num + r"\s*mm\s+durchmesser", t
        )
        if len(values) != 1 or float(values[0].replace(",", ".")) != d:
            return False, None
        through = bool(re.search("durch(?!messer)", t))
        depths = re.findall(r"tiefe\s*[:=]?\s*" + num, t) + re.findall(
            num + r"\s*(?:mm\s*)?tief", t
        )
        if through:
            if z != 0 or depths or "sack" in t:
                return False, None
        elif len(depths) != 1 or z == 0 or float(depths[0].replace(",", ".")) != z:
            return False, None
    return True, v


def exercises(count, seed):
    rng = random.Random(seed)
    pick = rng.choice
    seen = {t.casefold() for t, v in TESTS + CONTROL + LANGUAGE}
    held = {tuple(v) for t, v in TESTS + CONTROL + LANGUAGE if v}
    rows = []
    for _ in range(count * 60):
        x = rng.randint(7, 73)
        y = rng.randint(7, 53)
        pilot = rng.random() < 0.42
        d = pick([6, 8, 10]) if pilot else rng.randint(2, 12)
        z = (
            pick(["right", "right", "left"])
            if pilot
            else (0 if rng.random() < 0.47 else rng.randint(1, 9))
        )
        pair = ("pilot" if pilot else "bore", x, y, d, z)
        if pair in held:
            continue
        # The network proposes coordinates. Hole availability is deliberately not encoded in the adapter.
        if not pilot and any(
            (x - i) ** 2 + (y - j) ** 2 < (d / 2 + r + 1) ** 2 for i, j, r in HOLES
        ):
            continue
        sep = pick(["", "", " ", "="])
        a = f"X{sep}{x}"
        b = f"Y{sep}{y}"
        loc = pick(
            [
                a + " " + b,
                a + " " + b,
                a + " und " + b,
                a + " " + b,
                b + " " + a,
                b + " und " + a,
            ]
        )
        dest = pick(
            [
                "in die Platte",
                "auf der Platte",
                "Platte",
                "in der Platte",
                "Platte",
                "in die vorhandene Platte",
            ]
        )
        lead = pick(
            [
                "",
                "",
                "",
                "Bitte ",
                "Mach bitte ",
                "Erzeuge ",
                "Für mein Modell ",
                "Einmal ",
                "Ich brauche ",
                "Setze ",
                "Kannst du ",
                "Von oben ",
            ]
        )
        if pilot:
            turn = (
                pick(["links", "linksgängig", "als Linksgewinde", "linksgehend"])
                if z == "left"
                else pick(["rechts", "", "", "rechtsgängig", "", ""])
            )
            noun = pick(
                [
                    "Kernloch",
                    "vorhandenes Kernloch",
                    "Kernloch",
                    "das vorhandene Kernloch",
                    "das Kernloch",
                ]
            )
            spec = pick(
                [
                    f"M{d}",
                    f"Gewinde M{d}",
                    f"M{d}-Gewinde",
                    f"Innengewinde M{d}",
                    f"M{d}",
                ]
            )
            if rng.random() < 0.23:
                spec = f"M{d}-" + ("Linksgewinde" if z == "left" else "Rechtsgewinde")
            t = pick(
                [
                    f"{dest} bei {loc} {spec} {turn} ins Kernloch schneiden",
                    f"{dest}, {noun} {loc}, {spec} {turn}",
                    f"{spec} {turn} in {noun} der Platte bei {loc} schneiden",
                    f"{noun} in der Platte bei {loc}, {spec} {turn}",
                    f"Platte {loc}, {noun} mit {spec} {turn} versehen",
                    f"{dest} {spec} {turn} in das Kernloch bei {loc}",
                    f"Schneide {spec} {turn} ins Kernloch bei {loc} auf der Platte",
                ]
            )
        else:
            dia = pick(
                [
                    f"Ø{d}",
                    f"Ø{d} mm",
                    f"Durchmesser {d} mm",
                    f"Ø {d}",
                    f"Ø{d}",
                    f"{d} mm Durchmesser",
                ]
            )
            how = (
                pick([f"{z} mm tief", f"Tiefe {z} mm", f"{z} mm tief", f"Tiefe {z}"])
                if z
                else pick(["durchgehend", "durch", "durchgehend", "ganz durch"])
            )
            noun = (
                pick(["Sackloch", "Bohrung", "Loch", "Sackloch"])
                if z
                else pick(["Durchgangsbohrung", "Durchgang", "Durchgangsloch"])
            )
            t = pick(
                [
                    f"{dest} bei {loc} bohren, {dia}, {how}",
                    f"{dest} {loc}, {noun} {dia}" + (f", {how}" if z else ""),
                    f"Bohrung {dia} {dest} bei {loc}, {how}",
                    f"{dia} bei {loc} {dest}, {how}",
                    f"{noun} {dia} {dest} bei {loc}" + (f", {how}" if z else ""),
                    f"bei {loc} {how} bohren, {dia} {dest}",
                    f"{dest}, {noun} {dia}, {loc}" + (f", {how}" if z else ""),
                ]
            )
            if not z and rng.random() < 0.2:
                t = pick(
                    [
                        f"{dia} bei {loc} durch die Platte bohren",
                        f"Bohre durch die Platte bei {loc} mit {dia}",
                    ]
                )
        c = target(pair)
        if rng.random() < 0.22:
            c = None
            t = pick(
                [
                    f"Miss {t}",
                    f"Zwei {t}",
                    f"von unten {t}",
                    f"{t} löschen",
                    f"Wie tief ist {t}?",
                    f"Kernloch M{d} {dest} bei {a}",
                    f"{dest} bei {loc} ein Kernloch, Größe offen",
                    f"Platte {loc}, Sackloch Ø{d} ohne Tiefenangabe",
                    f"Durchgangsbohrung Ø{d} bei {b} {dest}",
                    f"Platte, Loch bei {loc}, Durchmesser offen",
                    f"Platte {loc} Ø{d}, 14 mm tief",
                    f"Kernloch bei {loc} mit M{d}",
                ]
            )
        text = " ".join((lead + t + pick(["", ".", " bitte."])).split())
        if text.casefold() in seen or len(text) > 160 or not matches(text):
            continue
        if c and not parse(json.dumps(c), text)[0]:
            continue
        seen.add(text.casefold())
        rows.append((text, c))
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug Positionsaufgaben.")


def language_exercises(count, seed):
    """Continue the selected XY adapter using old task types and new phrasings."""
    rng = random.Random(seed)
    pick = rng.choice
    held = TESTS + CONTROL + LANGUAGE
    seen = {t.casefold() for t, _ in held}
    reserved = {tuple(v) for _, v in held if v}
    # Standard examples use the same generator, with fresh dimensions.
    rows = exercises(count * 3 // 10, seed)
    seen.update(t.casefold() for t, _ in rows)
    first = len(rows)
    for _ in range(count * 60):
        x, y = rng.randint(8, 72), rng.randint(8, 52)
        d = rng.randint(2, 12)
        m = pick((6, 8, 10))
        z = rng.randint(1, 9)
        a, b = f"X{x}", f"Y{y}"
        loc = pick([f"{a} {b}", f"{a} {b}", f"{a} und {b}", f"{b} {a}", f"{b} und {a}"])
        dia = pick([f"Ø{d}", f"Ø{d}", f"{d} mm Durchmesser", f"Durchmesser {d} mm"])
        lead = pick(
            [
                "",
                "",
                "Du, ",
                "Könntest du bitte ",
                "Noch was: ",
                "Ach ja, ",
                "Bitte ",
                "Für die Zeichnung: ",
                "Jetzt noch ",
            ]
        )
        slot = (len(rows) - first) % 7
        v = None
        if slot < 2 or slot == 2 and rng.random() < 0.45:
            if min(x, 80 - x, y, 60 - y) < d / 2 + 1 or any(
                (x - i) ** 2 + (y - j) ** 2 < (d / 2 + r + 1) ** 2 for i, j, r in HOLES
            ):
                continue
            depth = 0 if slot == 0 else z
            how = (
                pick(
                    [
                        "ganz durch",
                        "komplett durch",
                        "durchgehend",
                        "einmal durch",
                        "bis durch",
                    ]
                )
                if not depth
                else pick(
                    [
                        f"nur {z} mm tief",
                        f"{z} mm tief",
                        f"Tiefe {z} mm",
                        f"bloß {z} mm tief",
                    ]
                )
            )
            t = pick(
                [
                    f"Ich hätte auf der Platte gern ein Loch bei {loc} mit {dia}, {how}.",
                    f"Kriegst du mir {dia} in die Platte an {loc}? {how} soll es werden.",
                    f"Wir brauchen bei {loc} auf der Platte noch eine Bohrung. {dia}, {how} bitte.",
                    f"Bohr mir mal bei {loc} in die Platte. Nimm {dia}, und zwar {how}.",
                    f"Auf der Platte bei {loc} bitte {dia}, aber {how}.",
                    f"An {loc} fehlt noch ein Loch in der Platte. Mach das mal {how}, {dia}.",
                    f"Die Platte soll bei {loc} ein Loch mit {dia} bekommen, {how} reicht.",
                    f"Kannst du die Platte bitte {how} bohren? Bei {loc}, mit {dia}.",
                    f"Für die Platte, da wäre bei {loc} noch {dia} zu bohren. {how}.",
                    f"Es geht um die Platte. Da hätte ich gerne {dia} bei {loc}. {how} bohren.",
                    f"Platte {loc}. Mach mir da doch mal ein Loch rein, {how} mit {dia}.",
                    f"Nimm für die Platte {dia}. Bei {loc} soll das Loch {how} sein.",
                ]
            )
            v = ("bore", x, y, d, depth)
        elif slot < 4:
            hand = pick(["left", "right", "right"])
            size = f"M{m}" + (
                pick([" links", " als Linksgewinde", " linksgängig", "-Linksgewinde"])
                if hand == "left"
                else pick(["", " rechts", " als Rechtsgewinde", " rechtsgängig", ""])
            )
            t = pick(
                [
                    f"Ich hätte gern {size} im Kernloch bei {loc} auf der Platte.",
                    f"Das Kernloch auf der Platte bei {loc} soll jetzt {size} bekommen.",
                    f"Kannst du in das Kernloch der Platte bei {loc} mal {size} reinmachen?",
                    f"Für die Platte fehlt mir noch {size}. Ins Kernloch bei {loc} bitte.",
                    f"Auf der Platte ist bei {loc} schon ein Kernloch. Da soll {size} rein.",
                    f"Mach aus dem Kernloch der Platte an {loc} bitte {size}.",
                    f"Bei {loc} soll die Platte im Kernloch nachher {size} haben.",
                    f"Die Platte braucht noch ein Gewinde. Nimm das Kernloch an {loc} für {size}.",
                    f"Platte {loc}. In das Kernloch kommt dann {size}.",
                ]
            )
            v = ("pilot", x, y, m, hand)
        else:
            t = pick(
                [
                    f"Die Platte bei {loc} durchbohren. Den Durchmesser sage ich dir später.",
                    f"Bitte bei {loc} ein Loch in die Platte bohren, {z} mm tief.",
                    f"Bohr mal die Platte bei {loc} durch. Wie groß, ist noch offen.",
                    f"Auf der Platte bei {loc} ein Sackloch {dia}. Die Tiefe fehlt noch.",
                    f"Die Platte braucht ein Loch bei {loc}, {dia}.",
                    f"Ich hätte gern {dia} durch die Platte an {a}.",
                    f"Bei {b} in der Platte bitte ein Loch {dia} durch, X fehlt noch.",
                    f"Mach {dia} bei {loc} in die Platte, ganz durch und {z} mm tief.",
                    f"Bohr bei {loc} mit {dia} durch die Platte, aber nur {z} mm tief.",
                    f"Bei {loc} soll das Loch in der Platte {z} mm tief werden und durchgehen, {dia}.",
                    f"Auf der Platte bei {loc} entweder Ø{d} oder Ø{d + 1} durch.",
                    f"Platte bei {loc}, {dia}, Tiefe {z} oder {z + 1} mm. Ich weiß noch nicht.",
                    f"Was hat das Loch bei {loc} in der Platte für einen Durchmesser?",
                    f"Weißt du ob das Kernloch der Platte an {loc} für M{m} passt?",
                    f"M{m} ins Kernloch der Platte bei {b}, mehr weiß ich noch nicht.",
                    f"Schneide M{m} ins Kernloch der Platte, {a}.",
                    f"Das Kernloch bei {loc} in der Platte braucht noch ein Gewinde.",
                    f"Platte, Kernloch {loc}. M{m} rechts oder links, das klären wir später.",
                    f"Noch nicht bohren, ich überlege nur. Platte {loc} {dia} durch.",
                    f"Bei {loc} auf der Platte wollte ich {dia} durch bohren. Bitte warten.",
                    f"Schneide am Kernloch auf der Platte bei {loc} M{m} oder M{pick([i for i in (6, 8, 10) if i != m])}.",
                ]
            )
        text = " ".join((lead + t).split())
        if (
            v in reserved
            or text.casefold() in seen
            or len(text) > 160
            or not matches(text)
        ):
            continue
        c = target(v)
        if c and not parse(json.dumps(c), text)[0]:
            continue
        rows.append((text, c))
        seen.add(text.casefold())
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Sprachübungen.")


def consolidation(seed, count=400):
    """Mix concise commands, changed word order and incomplete counterexamples."""
    rng = random.Random(seed)
    pick = rng.choice
    held = TESTS + CONTROL + LANGUAGE
    reserved = {tuple(v) for _, v in held if v}
    # Rehearse a representative mix, including blind bores and rejected requests.
    rows = language_exercises(count, seed)
    rng.shuffle(rows)
    rows = rows[: count * 4 // 10]
    seen = {t.casefold() for t, _ in held + rows}
    for _ in range(count * 30):
        x, y = rng.randint(8, 72), rng.randint(8, 52)
        d = rng.randint(2, 12)
        m = pick((6, 8, 10))
        z = rng.randint(1, 9)
        loc = pick([f"X{x} Y{y}", f"X{x} Y{y}", f"Y{y} X{x}", f"X{x} und Y{y}"])
        dia = pick([f"Ø{d}", f"Ø{d} mm", f"Durchmesser {d} mm"])
        lead = pick(
            ["", "", "Mal ", "Mach mir ", "Bitte ", "Noch eine ", "Ich hätte gern "]
        )
        slot = len(rows) % 8
        if slot < 3:
            if any(
                (x - i) ** 2 + (y - j) ** 2 < (d / 2 + r + 1) ** 2 for i, j, r in HOLES
            ):
                continue
            v = ("bore", x, y, d, 0)
            t = pick(
                [
                    f"Bohrung durch die Platte an {loc} mit {dia}",
                    f"Loch durch die Platte, {loc}, {dia}",
                    f"Bei {loc} soll {dia} durch die Platte gehen",
                    f"An {loc} bitte {dia} durch die Platte",
                    f"Bei {loc} möchte ich {dia} durch die Platte bohren",
                    f"Durch die Platte ein Loch {dia} bei {loc}",
                    f"Bohrung {loc}, {dia} ganz durch die Platte",
                    f"{dia} als Loch durch die Platte bei {loc}",
                    f"Für die Platte, {loc}, {dia} durch",
                ]
            )
        elif slot == 3:
            if any(
                (x - i) ** 2 + (y - j) ** 2 < (d / 2 + r + 1) ** 2 for i, j, r in HOLES
            ):
                continue
            v = ("bore", x, y, d, z)
            t = pick(
                [
                    f"Die Platte braucht ein Loch mit {dia} bei {loc}, nur {z} mm tief",
                    f"Bei {loc} auf der Platte hätte ich {dia} gern nur {z} mm tief",
                    f"Die Platte soll bei {loc} eine Bohrung mit {dia} haben, aber nur {z} mm tief",
                    f"Auf der Platte bei {loc} ein Loch {dia}. Das soll {z} mm tief sein",
                ]
            )
        elif slot < 6:
            hand = pick(["right", "right", "left"])
            turn = " links" if hand == "left" else pick(["", " rechts", ""])
            v = ("pilot", x, y, m, hand)
            t = pick(
                [
                    f"M{m}{turn} in der Platte ins vorgebohrte Kernloch bei {loc}",
                    f"M{m}{turn} in das Kernloch der Platte {loc}",
                    f"M{m}{turn} auf der Platte in das vorhandene Kernloch {loc}",
                    f"Am Kernloch der Platte {loc} ein M{m}{turn}",
                    f"Beim Kernloch auf der Platte an {loc} jetzt M{m}{turn}",
                    f"Platte {loc}. In das Kernloch ein M{m}{turn} bitte",
                ]
            )
        else:
            v = None
            t = pick(
                [
                    f"An {loc} die Platte durchbohren und gleichzeitig {z} mm tief, {dia}",
                    f"Platte bei {loc} mit {dia} durch und {z} mm tief bohren",
                    f"Auf der Platte bei {loc} {dia} als Durchgang und {z} mm tiefes Sackloch",
                    f"Ein Loch in die Platte bei {loc}, {dia}, Tiefe weiß ich noch nicht",
                    f"Durch die Platte bei {loc}, den Durchmesser habe ich nicht",
                    f"Bei {loc} in die Platte, {z} mm tief und durchgehen soll es auch, {dia}",
                ]
            )
        text = lead + t + pick(["", ".", " bitte."])
        if v in reserved or text.casefold() in seen or not matches(text):
            continue
        command = target(v)
        if command and not parse(json.dumps(command), text)[0]:
            continue
        rows.append((text, command))
        seen.add(text.casefold())
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Wiederholungsaufgaben.")
