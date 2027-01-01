"""Plain through sleeves. Validate the adapter output against the original text."""

import json
from pathlib import Path
import re

TESTS = json.loads(Path(__file__).with_name("sleeves.json").read_text("utf8"))
NOUN = re.compile(
    r"\b(?:(?:distanz|abstands)?hülsen?|buchse[n]?|sleeves?|bushings?|spacers?)\b", re.I
)
LABELS = {
    "outer": r"(?:aussen(?:durchmesser|mass|\s*-?\s*ø)?|o(?:utside|uter)(?:\s+diameter|\s*ø)?|od|ø)",
    "inner": r"(?:innen(?:durchmesser|mass|\s*-?\s*ø)?|i(?:nside|nner)(?:\s+diameter|\s*ø)?|id)",
    "wall": r"(?:wand(?:stärke|dicke)?|wall(?:\s+thickness)?)",
    "length": r"(?:länge|length)",
}
SUFFIX = {**LABELS, "length": r"(?:lang|long|länge|length)"}
# Unlabelled values are allowed only as a complete ØOD/ID x L expression.
PACKED = re.compile(r"ø\s*(\d+)\s*/\s*(\d+)\s*[x×]\s*(\d+)\s*(?:mm\b)?")
WORDS = set(
    """a the an one for my me with make create build give please i need want
would like can you could and of is should have it open at both ends thin shaft
sleeve spacer bushing mit ich mir eine die der für bitte hätte gern gerne brauche erstelle
erzeuge mach mache noch kannst du und soll haben lang beidseitig offen dünne achse
hülse distanzhülse abstandshülse buchse machen mich welle montage neue
new assembly""".split()
)


def matches(text):
    return bool(NOUN.search(text))


def purpose(text):
    # A purpose before the noun does not specify another part to be edited.
    return re.sub(
        r"^(?:für (?:die|meine) (?:führung|welle|montage)|for (?:the|my) (?:guide|shaft|assembly))\s*,?\s+(?=(?:eine|a|an|one)\s)",
        "",
        text.strip(),
        count=1,
    )


def values_match(text, cmd):
    t = purpose(text.casefold()).replace("’", "'").replace("i'd", "i would")
    t = re.sub(r"^i would like to have\b", "i would like", t)
    t = re.sub(r"\bspacer\s+sleeve\b|\bsleeve\s+spacer\b", "sleeve", t)
    if len(NOUN.findall(t)) != 1 or re.search(r"\d\s*[.,]\d|[-+−]\s*\d", t):
        return False
    if len(re.findall(r"\d+", t)) != 3:
        return False
    packed = PACKED.search(t)
    if packed:
        if [cmd.get(k) for k in ("outer", "inner", "length")] != list(
            map(int, packed.groups())
        ):
            return False
        t = t[: packed.start()] + " " + t[packed.end() :]
    else:
        # Match complete dimension phrases, allowing labels before or after a value.
        # Explore both orders so "Länge 20 innen 8" cannot be read as "20 innen".
        def consume(rest, keys):
            if not keys:
                return [rest]
            results = []
            key = keys[0]
            number = rf"(?<!\d){cmd[key]}(?!\d)\s*(?:mm\b)?"
            for pattern in (
                rf"(?<!\w){LABELS[key]}\s*(?:of\s+|[:=]\s*)?{number}",
                rf"(?:ø\s*)?{number}\s*{SUFFIX[key]}(?!\w)",
            ):
                for m in re.finditer(pattern, rest):
                    results.extend(
                        consume(rest[: m.start()] + " # " + rest[m.end() :], keys[1:])
                    )
            return results

        keys = ["length", "wall" if "wall" in cmd else "inner", "outer"]
        return any(clean(rest) for rest in consume(t, keys))
    return clean(t)


def clean(rest):
    return all(word in WORDS for word in re.sub(r"[\s.,;:!?·#]+", " ", rest).split())


def unique_fields(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise ValueError("Duplicate sleeve measurement")
    return result


def parse(raw, text):
    try:
        c = json.loads(raw, object_pairs_hook=unique_fields)
    except ValueError:
        return False, None
    if c is None:
        return True, None
    if not isinstance(c, dict) or c.get("op") != "sleeve":
        return False, None
    keys = {"outer", "length", "wall" if "wall" in c else "inner"}
    if set(c) != keys | {"op"} or not all(type(c[k]) is int and c[k] > 0 for k in keys):
        return False, None
    inner = c.get("inner", c["outer"] - 2 * c.get("wall", 0))
    if not (
        12 <= c["outer"] <= 60
        and 4 <= inner <= c["outer"] - 2
        and 5 <= c["length"] <= 80
    ):
        return False, None
    if not values_match(text, c):
        return False, None
    return True, c
