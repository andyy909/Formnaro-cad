"""Metrische Prüfgewinde als Gewindestab oder Rundmutter. Keine Änderung vorhandener Teile."""

import json
import random
import re
from pathlib import Path

TESTS = json.loads(
    Path(__file__).with_name("threads.json").read_text(encoding="utf-8-sig")
)
CONTROL = json.loads(
    Path(__file__).with_name("thread-control.json").read_text(encoding="utf-8-sig")
)
PITCHES = {
    int(d): tuple(p)
    for d, p in json.loads(
        Path(__file__).with_name("thread-pitches.json").read_text(encoding="utf-8-sig")
    ).items()
}


def target(v):
    if v is None:
        return None
    kind, d, p, l, h = v
    return {
        "op": "thread",
        "kind": kind,
        "diameter": d,
        "pitch": p,
        "length": l,
        "hand": h,
    }


def matches(text):
    return bool(
        re.search(r"gewinde|rundmutter|\bmutter\b|\bm\s*\d+\b", text.casefold())
    )


def consistent(text, command):
    """Reject explicit contradictions. Never supply or correct predicted dimensions."""
    t = text.casefold()
    number = r"(\d+(?:[.,]\d+)?)"
    if re.search(r"bohr|loch|löcher|sechskant|trapez", t):
        return False
    if ("links" in t and command["hand"] != "left") or (
        "rechts" in t and command["hand"] != "right"
    ):
        return False
    if ("mutter" in t or "innengewinde" in t) and command["kind"] != "nut":
        return False
    if (
        re.search(r"aussengewinde|gewinde(stab|stange|bolzen)", t)
        and command["kind"] != "external"
    ):
        return False
    for field, patterns in {
        "diameter": [r"\bm\s*" + number],
        "pitch": [
            r"\bm\s*\d+\s*[×x]\s*" + number,
            r"(?<!mm )steigung\s*(?:[=:]\s*)?" + number,
            number + r"\s*mm\s*steigung",
        ],
        "length": [
            r"(?:länge|höhe|\bl\s*=)\s*(?:[=:]\s*)?" + number,
            number + r"\s*mm\s*(?:lang|hoch|länge|höhe)(?!\s*\d)",
        ],
    }.items():
        for pattern in patterns:
            if any(
                float(n.replace(",", ".")) != command[field]
                for n in re.findall(pattern, t)
            ):
                return False
    return True


def parse(raw, text=""):
    try:
        v = json.loads(raw)
    except ValueError:
        return False, None
    if v is None:
        return True, None
    if not isinstance(v, dict) or set(v) != {
        "op",
        "kind",
        "diameter",
        "pitch",
        "length",
        "hand",
    }:
        return False, None
    d, p, l = v["diameter"], v["pitch"], v["length"]
    if not (
        v["op"] == "thread"
        and v["kind"] in ("external", "nut")
        and v["hand"] in ("left", "right")
        and type(d) == int
        and type(p) in (float, int)
        and p in PITCHES.get(d, ())
        and type(l) == int
        and 4 <= l <= 24
    ):
        return False, None
    return (True, v) if consistent(text, v) else (False, None)


def exercises(count, seed):
    rng = random.Random(seed)
    pick = rng.choice
    held = {tuple(pair) for _, pair in TESTS + CONTROL if pair}
    seen = {t.casefold() for t, _ in TESTS + CONTROL}
    rows = []
    for _ in range(count * 60):
        d = pick(list(PITCHES))
        pitches = PITCHES[d]
        p = pitches[0] if rng.random() < 0.67 else pick(pitches)
        l = rng.randint(4, 24)
        h = "left" if rng.random() < 0.26 else "right"
        kind = pick(["external", "nut"])
        v = (kind, d, p, l, h)
        if v in held:
            continue
        lead = pick(
            [
                "",
                "",
                "",
                "Bitte ",
                "Einmal ",
                "Ich möchte ",
                "Erzeuge ",
                "Für mein Modell ",
                "Ich brauche ",
                "Mach bitte ",
                "Zeichne ",
                "Erstelle bitte ",
                "Lege an: ",
            ]
        )
        turn = (
            pick(["links", "linksgängig", "mit Linksgewinde", "linksgehend"])
            if h == "left"
            else pick(
                [
                    "rechts",
                    "rechtsgängig",
                    "mit Rechtsgewinde",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                    "",
                ]
            )
        )
        pitch = str(p).replace(".", pick([",", ",", "."]))
        nom = f"M{d}"
        spec = nom + pick(["×", "x", " x ", " × "]) + pitch
        if p == pitches[0] and rng.random() < 0.62:
            spec = nom
        elif rng.random() < 0.24:
            spec = nom + pick(
                [
                    f" mit Steigung {pitch} mm",
                    f", Steigung {pitch}",
                    f" mit {pitch} mm Steigung",
                ]
            )
        if kind == "external":
            noun = pick(
                [
                    "Gewindestange",
                    "Gewindestab",
                    "Gewindebolzen",
                    "Außengewinde",
                    "Außengewinde",
                    "Aussengewinde",
                ]
            )
            size = pick(
                [
                    f"Länge {l}",
                    f"{l} mm lang",
                    f"Länge {l} mm",
                    f"{l} mm Länge",
                    f"L={l} mm",
                    f"mit {l} mm Länge",
                ]
            )
        else:
            noun = pick(
                [
                    "Rundmutter",
                    "Rundmutter",
                    "runde Mutter",
                    "Rundmutter mit Innengewinde",
                    "Innengewinde in Rundmutter",
                    "Innengewinde",
                ]
            )
            size = pick(
                [
                    f"Höhe {l}",
                    f"{l} mm hoch",
                    f"Höhe {l} mm",
                    f"{l} mm Höhe",
                    f"Mutternhöhe {l} mm",
                    f"{l} mm lang",
                    f"Länge {l} mm",
                ]
            )
        obj = pick(
            [
                f"{noun} {spec}",
                f"{spec}-{noun}",
                f"{noun} {spec}",
                f"{spec} {noun}",
                f"{noun} mit {spec}",
            ]
        )
        t = pick(
            [
                f"{obj}, {size}",
                f"{obj} {size}",
                f"{size}, {obj}",
                f"{noun}, {size}, {spec}",
                f"{obj}, {size}",
            ]
        )
        if turn:
            t = pick(
                [
                    f"{turn} {t}",
                    f"{t}, {turn}",
                    f"{obj} {turn}, {size}",
                    f"{obj}, {size}, {turn}",
                ]
            )
        out = target(v)
        if rng.random() < 0.18:
            shape = "Gewindestab" if kind == "external" else "Rundmutter"
            dim = "lang" if kind == "external" else "hoch"
            t = pick(
                [
                    f"Kannst du mir {shape} {spec} {turn} machen? {l} mm {dim}.",
                    f"{shape} {spec}, {turn}, bitte {l} Millimeter {dim}.",
                    f"Der Auftrag ist {shape} {spec} {turn}. Das Teil soll {l} mm {dim} sein.",
                    f"Ich brauche {shape}, {l} mm {dim}, mit {spec} {turn}.",
                ]
            )
        # Include short valid prompts with explicit pitch and size to balance rejected variants.
        if rng.random() < 0.14:
            noun = (
                pick(
                    [
                        "Rundmutter",
                        "Runde Mutter mit Innengewinde",
                        "Rundmutter mit Gewinde",
                    ]
                )
                if kind == "nut"
                else pick(["Gewindestange", "Außengewinde", "Gewindestab"])
            )
            dim = (
                pick([f"Höhe {l} mm", f"{l} mm hoch", f"{l} mm Höhe"])
                if kind == "nut"
                else pick([f"Länge {l} mm", f"{l} mm lang", f"{l} mm Länge"])
            )
            t = f"{noun} {nom}×{pitch}, {dim} {turn}".strip()
        if rng.random() < 0.13:
            out = None
            bad = pick([3, 4, 5, 6])
            t = pick(
                [
                    f"{noun} {nom} mit Steigung {bad} mm, {size}",
                    f"{noun} {nom}×{bad}, {size}",
                    f"{noun} {nom} mit {bad} mm Steigung und {size}",
                    f"{noun} {spec}, {l},5 mm hoch",
                    f"{noun} {spec} mit {l},5 mm Höhe",
                    f"{noun} {nom} mit {l},5 mm Länge",
                    f"{noun} M{pick([7, 9, 11, 13, 14, 18, 20])}×{pitch}, {size}",
                    f"{noun} M{pick([7, 9, 11, 13, 14, 18, 20])}, {size}",
                    f"{noun} {nom}, Länge {rng.randint(25, 60)} mm",
                ]
            )
        elif rng.random() < 0.20:
            out = None
            t = pick(
                [
                    f"{noun} {spec}",
                    f"{noun}, {size}, Durchmesser offen",
                    f"Gewinde {spec}",
                    f"{noun} M{pick([7, 9, 11, 13, 14, 18, 20])}, {size}",
                    f"{noun} {nom}×{rng.randint(3, 8)}, {size}",
                    f"{obj}, Länge {l},5 mm",
                    f"{obj} mit {l + 24} mm Länge",
                    f"Miss das {t}",
                    f"Wie fertige ich {t}?",
                    f"Ändere das vorhandene {t}",
                    f"{t} löschen",
                    f"Zwei {t}",
                    f"Gewindestab {spec} und Mutter {spec}, {size}",
                    f"Gewindeloch {nom} durchgehend",
                    f"Gewindebohrung {nom}, {l} mm tief",
                    f"Sackloch mit Gewinde {nom}, Tiefe {l}",
                    f"Trapezgewinde Tr{d}×{pitch}, {size}",
                    f"Gewinde {nom} in vorhandene Platte schneiden",
                    f"Sechskantmutter {nom}, {l} mm hoch",
                ]
            )
        text = (lead + t + pick(["", "", ".", " bitte."])).strip()
        if text.casefold() in seen or len(text) > 160:
            continue
        seen.add(text.casefold())
        rows.append((text, out))
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Gewindeaufgaben.")
