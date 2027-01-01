"""Scene-specific practice. The adapter sees the scene and editable text only."""

import json
from pathlib import Path

SCENES = json.loads(Path(__file__).with_name("workshop.json").read_text("utf8"))[
    "scenes"
]


def describe(scene, pending):
    if scene not in SCENES:
        raise ValueError("Unbekannte Übungsszene.")
    if pending is None:
        return SCENES[scene]
    if (
        scene != "gap"
        or not isinstance(pending, list)
        or len(pending) != 2
        or not all(type(n) is int and 1 <= n <= 200 for n in pending)
    ):
        raise ValueError("Ungültige Rückfrage.")
    return f"Offene Rückfrage zur Hülse Ø{pending[0]}, Länge {pending[1]}"


def ask(rt, tok, load, args):
    key = args.stack["active"].get("workshop")
    if not key:
        raise ValueError("Das ausgewählte Modell enthält keine Szenenübungen.")
    scene = args.workshop
    pending = getattr(args, "wallPair", None)
    description = describe(scene, pending)
    text = args.text
    raw = rt.generate(load(key), tok, [f"Szene: {description}\nAuftrag: {text}"])[0]
    try:
        cmd = json.loads(raw)
    except ValueError:
        cmd = None
    if (
        not isinstance(cmd, list)
        or not 1 <= len(cmd) <= 5
        or not isinstance(cmd[0], str)
        or not all(type(n) in (float, int) and 0 <= n <= 1000 for n in cmd[1:])
    ):
        rt.emit(
            phase="answer", answer="Kein prüfbarer Vorschlag für die Übung.\n" + raw
        )
        return
    rt.emit(
        phase="answer",
        answer="Szenenübung · Modell\n" + raw,
        exercise={"scene": scene, "text": text, "cmd": cmd, "wallPair": pending},
    )
