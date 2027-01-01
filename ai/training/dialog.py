"""A separate adapter predicts the ordered fields for a multi-step dialog."""

import json
import random
from pathlib import Path

import clarify

TESTS = json.loads(Path(__file__).with_name("dialog.json").read_text("utf8"))
ORDER = ("x", "y", "diameter", "depth", "mode", "thread")


def exercises(count, seed):
    rng = random.Random(seed)
    pick = rng.choice
    seen = {t.casefold() for t, _, _ in TESTS}
    seen.update(t.casefold() for t, _ in clarify.TESTS)
    rows = []
    for _ in range(count * 100):
        x, y, d, z, m = (
            rng.randint(8, 72),
            rng.randint(8, 52),
            rng.randint(2, 12),
            rng.randint(1, 9),
            pick([6, 8, 10]),
        )
        lead = pick(
            [
                "",
                "",
                "Noch ",
                "Ich brauche ",
                "Bitte ",
                "Ich hätte gerne ",
                "Kannst du mir ",
                "Mach mal ",
                "Für das Teil ",
                "Einmal ",
                "Ich möchte ",
                "Als Nächstes ",
                "Ich bräuchte ",
                "Brauch da noch ",
                "Könntest du bitte ",
            ]
        )
        plate = pick(
            [
                "Platte",
                "auf der Platte",
                "in der Platte",
                "in die Platte",
                "auf meiner Platte",
                "für die Platte",
            ]
        )
        loc = pick(
            [
                f"X{x} Y{y}",
                f"X{x} Y{y}",
                f"Y{y} und X{x}",
                f"X{x} und Y{y}",
                f"X={x} Y={y}",
            ]
        )
        free = pick(
            [
                "an freier Position",
                "freie Position",
                "mit freien Koordinaten",
                "Position noch offen",
                "an einer freien Stelle",
                "außermittig",
                "mit freier Position",
                "an frei wählbarer Position",
            ]
        )
        dia = pick([f"Ø{d}", f"Ø{d} mm", f"Durchmesser {d} mm", f"{d} mm Durchmesser"])
        depth = pick([f"{z} mm tief", f"Tiefe {z} mm", f"{z} mm tief"])
        through = pick(["ganz durch", "durch", "durchgehend", "komplett durch"])
        hand = pick(["", "", " links", " rechts"])
        slot = len(rows) % 16
        fields = []
        if slot < 4:
            pos = pick([f"bei X{x}", f"bei Y{y}", "", free])
            spec = (
                pick(
                    [
                        f"M{m}{hand}",
                        "ein Gewinde",
                        "ein Innengewinde",
                        "Gewinde",
                        "ein Gewinde" + hand,
                    ]
                )
                if not pos or pos == free
                else pick(
                    ["ein Gewinde", "ein Innengewinde", "Gewinde", "ein Gewinde" + hand]
                )
            )
            if not pos or pos == free:
                fields = ["x", "y"]
            elif "X" in pos:
                fields = ["y"]
            else:
                fields = ["x"]
            if not spec.startswith("M"):
                fields.append("thread")
            noun = pick(["Kernloch", "vorhandene Kernloch", "vorgebohrte Kernloch"])
            text = pick(
                [
                    f"{spec} ins {noun} der Platte {pos} schneiden",
                    f"Platte {pos}, {spec} ins Kernloch",
                    f"Das Kernloch {plate} {pos} soll {spec} bekommen",
                    f"Kernloch {plate} {pos} mit {spec} versehen",
                    f"{plate} {spec} in das {noun} {pos}",
                    f"Am Kernloch der Platte {pos} brauche ich {spec}",
                    f"Kernloch der Platte {pos}, {spec} bitte",
                ]
            )
        elif slot < 14:
            axis = pick(["x", "y"])
            coords = pick([f"bei {axis.upper()}{x}", f"{axis.upper()}{x}"])
            center = pick(["mittig", "im Zentrum", "in der Mitte", "", "zentral"])
            if slot in (4, 5, 6):
                pos = pick([f"bei {loc}", loc, center])
            elif slot in (7, 8, 9, 10):
                pos = coords
                fields.append("y" if axis == "x" else "x")
            else:
                pos = free
                fields += ["x", "y"]
            kind = (
                pick(["sack", "hole", "through"]) if fields else pick(["sack", "hole"])
            )
            has_d = (
                bool(fields)
                and (len(fields) > 1 or kind != "through")
                and rng.random() < 0.38
            )
            has_z = (
                bool(fields)
                and (len(fields) > 1 or not has_d)
                and kind != "through"
                and rng.random() < 0.27
            )
            if not has_d:
                fields.append("diameter")
            if kind != "through" and not has_z:
                fields.append("depth" if kind == "sack" else "mode")
            a = dia if has_d else ""
            b = depth if has_z else ""
            noun = (
                pick(["ein Sackloch", "Sackloch", "eine Sacklochbohrung"])
                if kind == "sack"
                else pick(["ein Loch", "eine Bohrung", "Loch", "Bohrung"])
                if kind == "hole"
                else pick(
                    [
                        "ein Durchgangsloch",
                        "Durchgangsbohrung",
                        "ein durchgehendes Loch",
                        "eine Durchgangsbohrung",
                    ]
                )
            )
            text = pick(
                [
                    f"{plate}, {noun} {a} {pos} {b}",
                    f"{noun} {plate} {pos} {a} {b}",
                    f"{plate} {pos} {noun} {b} {a} bohren",
                    f"{pos} {plate} {noun} {a} {b}",
                    f"{plate} {pos}, {noun} {a} {b}",
                    f"{noun} {a} {pos} {plate} {b}",
                    f"Ich brauche {pos} {noun} {plate} {b} {a}",
                    f"{plate} {pos} soll {noun} {a} {b} rein",
                    f"{noun} {pos} {plate} {a} {b} bitte",
                ]
            )
            if kind == "through" and rng.random() < 0.45:
                text = pick(
                    [
                        f"Bohre {pos} {a} durch die Platte",
                        f"{plate} {pos} {a} {through} bohren",
                        f"{pos} ein Loch {a} durch die Platte",
                    ]
                )
        else:
            text = pick(
                [
                    f"Platte {loc} {dia} {through}",
                    f"Platte, Sackloch {dia} {loc}, {depth}",
                    f"Kernloch {plate} {loc} M{m}{hand}",
                    f"Miss die Bohrung der Platte bei {loc}",
                    f"Wie tief ist das Sackloch bei {loc} in der Platte?",
                    f"Bitte nichts {plate} bei X{x} bohren",
                    f"Prüfe das Kernloch der Platte {loc}",
                    f"Platte {loc} nur ansehen",
                    f"{plate} {loc} ein Loch {dia} {depth}",
                ]
            )
        text = " ".join(
            (lead + text + pick(["", ".", " bitte.", "", "?"])).split()
        ).replace(" ,", ",")
        if (
            len(text) > 112
            or text.casefold() in seen
            or set(fields) != clarify.gaps(text, positions=True)
        ):
            continue
        if fields and len(fields) < 2:
            continue
        seen.add(text.casefold())
        rows.append((text, {"ask": fields} if fields else None))
        if len(rows) == count:
            return rows
    raise RuntimeError("Nicht genug verschiedene Dialogübungen.")


def decode(raw):
    try:
        v = json.loads(raw)
    except ValueError:
        return None
    if v is None:
        return []
    if not isinstance(v, dict) or set(v) != {"ask"}:
        return None
    keys = v["ask"]
    if (
        not isinstance(keys, list)
        or not 1 <= len(keys) <= 4
        or any(k not in ORDER for k in keys)
        or len(set(keys)) != len(keys)
    ):
        return None
    return keys


def approved(raw, text):
    keys = decode(raw)
    if not keys or set(keys) != clarify.gaps(text, positions=True):
        return []
    return keys


def evaluate(rt, tok, load, active, release):
    net = load(active["dialog"])
    rows = []
    for i, (text, expected, _) in enumerate(TESTS):
        rt.check()
        raw = rt.generate(net, tok, [text])[0]
        keys = decode(raw)
        rows.append(
            {
                "text": text,
                "raw": raw,
                "fields": keys,
                "expected": expected,
                "ok": keys is not None and set(keys) == set(expected),
            }
        )
        rt.emit(phase="dialog", done=i + 1, total=len(TESTS), latest=text)
    del net
    release()
    return rows


def ask(rt, tok, load, active, text):
    if "dialog" not in active:
        return False
    gaps = clarify.gaps(text, positions=True)
    if len(gaps) < 2 or "conflict" in gaps:
        return False
    model = load(active["dialog"])
    raw = rt.generate(model, tok, [text])[0]
    fields = approved(raw, text)
    if not fields:
        # Keep the older single-question path only if it sees the same gaps.
        # It must never silently drop an unresolved free position.
        del model
        if gaps == clarify.gaps(text) and clarify.ask(rt, tok, load, active, text):
            return True
        rt.emit(
            phase="answer",
            answer="Kein Befehl · Die fehlenden Angaben waren nicht eindeutig. Bitte ergänze den Auftrag.",
        )
        return True
    steps = [{"field": k, "question": clarify.QUESTIONS[k]} for k in fields]
    rt.emit(
        phase="answer",
        answer="Rückfrage 1 von " + str(len(fields)) + " · " + steps[0]["question"],
        questionField=fields[0],
        sourceText=text,
        questions=steps,
    )
    return True
