"""Innengewinde in genau einem benannten Laborbauteil, mittig von oben."""

import json
import random
import re
from pathlib import Path

import threads

TESTS = json.loads(
    Path(__file__).with_name("taps.json").read_text(encoding="utf-8-sig")
)
CONTROL = json.loads(
    Path(__file__).with_name("tap-control.json").read_text(encoding="utf-8-sig")
)
PARTS = {"plate": ("Platte", 10), "block": ("Block", 12)}
PITCHES = {d: p for d, p in threads.PITCHES.items() if d <= 12}


def target(v):
    if not v:
        return None
    part, d, p, z, h = v
    return {
        "op": "tap",
        "target": part,
        "diameter": d,
        "pitch": p,
        "depth": z,
        "hand": h,
    }


def matches(text):
    t = text.casefold()
    return bool(
        re.search(r"\b(platte|block)\b", t)
        and (threads.matches(t) or re.search(r"\bm\s*\d+x\d", t))
    )


def consistent(text, c):
    """Prüfung verwirft Widersprüche, ergänzt keine fehlenden Modellwerte."""
    t = text.casefold()
    names = [
        k
        for k, (name, _) in PARTS.items()
        if re.search(r"\b" + name.casefold() + r"\b", t)
    ]
    if names != [c["target"]] or not re.search(r"\bm\s*\d+", t):
        return False
    if re.search(
        r"\b(?:zwei|mehrere|jeweils|beide|unten|seitlich|rand|versetzt|miss|messen|löschen|sperren|gesperrt\w*|kein|ohne)\b|mutter|gewindestab|gewindestange|aussengewinde|gewindebolzen|bohrungen|löcher|trapez",
        t,
    ):
        return False
    # Distinguish an enquiry about an existing feature from a request to create it.
    if re.search(
        r"^\s*(?:ist|sind|war|wurde|hat|gibt es|wie|welch\w*|wo|was|wäre)\b|\b(?:noch nichts|nicht (?:ändern|schneiden|ausführen)|nur prüfen|kontrolliere|prüfe)\b",
        t,
    ):
        return False
    if len(re.findall(r"\bm\s*\d+", t)) != 1 or len(re.findall(r"\beinmal\b", t)) > 1:
        return False
    if re.search(
        r"\b\d+(?:[.,]\d+)?\s*(?:mm\s*)?(?:oder|bis|und|/)\s*(?:einmal\s+)?\d+(?:[.,]\d+)?\s*(?:mm\s*)?tief",
        t,
    ):
        return False
    if not threads.consistent(
        re.sub(r"bohr|loch|löcher", "", t), {**c, "kind": "nut", "length": c["depth"]}
    ):
        return False
    through = bool(re.search(r"durch(?!messer)|komplett hindurch", t))
    depths = re.findall(
        r"tiefe\s*[:=]?\s*(\d+(?:[.,]\d+)?)|(\d+(?:[.,]\d+)?)\s*(?:mm\s*)?tief", t
    )
    if through:
        return not depths and c["depth"] == 0 and "sack" not in t
    return (
        bool(depths)
        and c["depth"] > 0
        and all(float((a or b).replace(",", ".")) == c["depth"] for a, b in depths)
    )


def parse(raw, text=""):
    try:
        v = json.loads(raw)
    except ValueError:
        return False, None
    if v is None:
        return True, None
    if not isinstance(v, dict) or set(v) != {
        "op",
        "target",
        "diameter",
        "pitch",
        "depth",
        "hand",
    }:
        return False, None
    d, p, z, part = v["diameter"], v["pitch"], v["depth"], v["target"]
    if not (
        v["op"] == "tap"
        and isinstance(part, str)
        and part in PARTS
        and type(d) == int
        and type(p) in (float, int)
        and p in PITCHES.get(d, ())
        and type(z) == int
        and (z == 0 or 4 <= z < PARTS[part][1])
        and v["hand"] in ("left", "right")
        and (not text or consistent(text, v))
    ):
        return False, None
    return True, v


def category(v):
    if not v:
        return "reject"
    return "through" if v["depth"] == 0 else "blind"


def focus(rows):
    errors = {"through": 0, "blind": 0, "reject": 0}
    for r in rows:
        if r["group"] == "tap" and not r["ok"]:
            errors[category(r["expected"])] += 1
    return errors


def exercises(count, seed, errors=None):
    rng = random.Random(seed)
    pick = rng.choice
    held = {tuple(v) for _, v in TESTS + CONTROL if v}
    import drills

    seen = {
        t.casefold()
        for t, _ in TESTS
        + CONTROL
        + threads.TESTS
        + threads.CONTROL
        + drills.CONTROL
        + drills.THROUGH_CONTROL
    }
    rows = []
    errors = errors or {}
    # Modest oversampling, so a failed class cannot replace the rest of the syllabus.
    ratio = 0.43 + 0.025 * max(
        -5, min(5, errors.get("through", 0) - errors.get("blind", 0))
    )
    for _ in range(60 * count):
        part = pick(list(PARTS))
        name, H = PARTS[part]
        loc = (
            pick(
                [
                    "in die Platte",
                    "in der Platte",
                    "in die vorhandene Platte",
                    "in die Platte",
                    "Platte",
                ]
            )
            if part == "plate"
            else pick(
                [
                    "in den Block",
                    "im Block",
                    "in den vorhandenen Block",
                    "in den Block",
                    "Block",
                ]
            )
        )
        d = pick(list(PITCHES))
        p = PITCHES[d][0] if rng.random() < 0.66 else pick(PITCHES[d])
        depth = 0 if rng.random() < ratio else rng.randrange(4, H)
        hand = "left" if rng.random() < 0.24 else "right"
        pair = (part, d, p, depth, hand)
        if pair in held:
            continue
        command = target(pair)
        turn = (
            pick(["links", "linksgängig", "linksgehend", "als Linksgewinde"])
            if hand == "left"
            else pick(["rechts", "rechtsgängig", "", "", "", "", "", ""])
        )
        lead = pick(
            [
                "",
                "",
                "",
                "Bitte ",
                "Schneide ",
                "Erzeuge ",
                "Setze ",
                "Mach bitte ",
                "Ich brauche ",
                "Füge ein: ",
                "Könntest du ",
                "Bohre ",
                "Für meine Konstruktion ",
            ]
        )
        where = pick(
            [
                "",
                "",
                "",
                "",
                "mittig",
                "von oben",
                "mittig von oben",
                "oben in der Mitte",
            ]
        )
        P = str(p).replace(".", pick([",", ",", "."]))
        nom = f"M{d}"
        spec = (
            nom
            if p == PITCHES[d][0] and rng.random() < 0.62
            else nom + pick(["×", " x ", "x", "×", " × "]) + P
        )
        if spec != nom and rng.random() < 0.16:
            spec = nom + pick([f" mit Steigung {P} mm", f" mit {P} mm Steigung"])
        noun = pick(
            ["Gewindebohrung", "Gewinde", "Innengewinde", "Gewindeloch", "Innengewinde"]
        )
        obj = pick(
            [
                f"{noun} {spec}",
                f"{spec}-{noun}",
                f"{noun} {spec}",
                f"{spec} schneiden",
                f"{spec} einschneiden",
                f"{noun} {spec}",
            ]
        )
        z = (
            pick(
                [
                    f"{depth} mm tief",
                    f"Tiefe {depth} mm",
                    f"mit {depth} mm Tiefe",
                    f"Tiefe {depth}",
                    f"{depth} mm tief",
                ]
            )
            if depth
            else pick(
                [
                    "durchgehend",
                    "ganz durch",
                    "durchgehend",
                    "durchgehend",
                    "komplett durch",
                ]
            )
        )
        if depth and rng.random() < 0.13:
            obj = f"Gewindesackloch {spec}"
        t = pick(
            [
                f"{obj} {loc}, {z}",
                f"{loc} ein {obj}, {z}",
                f"{name}, {obj}, {z}",
                f"{obj} {loc}, {z}",
                f"{loc} {obj} {z}",
                f"{loc} bitte {obj} schneiden, {z}",
                f"{name} mit {obj} versehen, {z}",
            ]
        )
        if rng.random() < 0.21:
            if depth:
                t = pick(
                    [
                        f"{loc} ein {depth} mm tiefes {noun} {spec}",
                        f"{obj} {loc} schneiden. {depth} mm tief bitte.",
                        f"{noun} {spec}, {z} {loc}",
                    ]
                )
            else:
                t = pick(
                    [
                        f"{loc} ein durchgehendes {noun} {spec}",
                        f"{noun} {spec} durch {'die Platte' if part == 'plate' else 'den Block'}",
                        f"{loc} ein {spec}-Durchgangsgewinde",
                    ]
                )
        if rng.random() < 0.32:
            into = "die Platte" if part == "plate" else "den Block"
            plain = nom + pick(["×", " x "]) + P
            if depth:
                t = pick(
                    [
                        f"{noun} {spec} in {into}, {z}",
                        f"{name}, Gewindesackloch {spec}, {z}",
                        f"Gewindesackloch {loc}, {spec}, {z}",
                        f"{name} mit {spec} versehen, {z}",
                        f"In {into} ein {nom} mit Steigung {P} mm und {depth} mm Tiefe schneiden",
                    ]
                )
            else:
                t = pick(
                    [
                        f"{noun} {plain} durch {into}",
                        f"{name}, {plain} als Durchgangsgewinde",
                        f"{loc} ein durchgehendes Innengewinde {spec}",
                        f"{noun} {spec} durch {'die ganze Platte' if part == 'plate' else 'den ganzen Block'}",
                        f"{name} mit {plain} versehen, durchgehend",
                    ]
                )
        if turn:
            t = pick([f"{turn} {t}", f"{t}, {turn}", f"{obj} {turn} {loc}, {z}"])
        if rng.random() < 0.15:
            other = "die Platte" if part == "plate" else "den Block"
            t = pick(
                [
                    f"{noun} {spec} in {other}, {z}",
                    f"In {other} soll ein {noun} {spec}, {z}.",
                    f"{loc} ein {spec}-Gewinde, {z}",
                    f"{spec} in {other} schneiden? {z} reicht.",
                ]
            )
            if turn:
                t += " " + turn
        if rng.random() < 0.29:
            command = None
            bad = pick([3, 5, 7])
            t = pick(
                [
                    f"{loc} ein {obj}",
                    f"{obj} {loc}",
                    f"{name}, {noun} ohne Größe {z}",
                    f"{noun} {nom} {loc} {H + rng.randint(0, 20)} mm tief",
                    f"{noun} {nom} {loc}, 2 mm tief",
                    f"{noun} M{pick([7, 9, 11, 14, 18])} {loc}, {z}",
                    f"{noun} {nom}×{bad} {loc}, {z}",
                    f"{noun} {nom} mit Steigung {bad} mm {loc}, {z}",
                    f"{obj} {loc}, {bad},5 mm tief",
                    f"zwei {t}",
                    f"von unten {t}",
                    f"seitlich {t}",
                    f"am Rand {t}",
                    f"miss {t}",
                    f"wie ist {t} aufgebaut?",
                    f"{t} löschen",
                    f"{name} gesperrt, {t}",
                    f"{noun} {spec} in die Platte und den Block, {z}",
                    f"{loc} {noun} {nom} durchgehend und {bad} mm tief",
                ]
            )
            if rng.random() < 0.13:
                t = pick(
                    [
                        f"Links und rechts {loc} je ein {noun} {spec}, {z}",
                        f"{name} mit {spec} schneiden, {bad},5 mm tief",
                        f"{noun} {nom} mit {bad} mm Steigung {loc}, {z}",
                    ]
                )
            if rng.random() < min(0.46, 0.20 + errors.get("reject", 0) * 0.08):
                t = pick(
                    [
                        f"{loc} ein {noun} {spec} {turn} einfügen",
                        f"ein {noun} {nom} {turn} {loc}",
                        f"{noun} {spec} {loc}, {rng.randint(H, H + 6)} mm tief",
                        f"{loc} soll eine Gewindebohrung {nom} mit {rng.randint(H, H + 10)} mm Tiefe",
                        f"{name} braucht ein Gewinde {nom}.",
                        f"{noun} {spec} {loc} mit {rng.randint(H, H + 8)} mm Tiefe",
                    ]
                )
        text = " ".join(
            (lead + where + " " + t + pick(["", ".", "", " bitte."])).split()
        )
        if text.casefold() in seen or len(text) > 160:
            continue
        if command and not consistent(text, command):
            continue
        seen.add(text.casefold())
        rows.append((text, command))
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Gewindeschnitte.")
