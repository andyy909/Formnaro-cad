"""English questions for the three optional dialogue adapters.

The adapters see the original text. The independent scope check can reject
predictions, but it never chooses a missing field or supplies a number.
"""
import re

import clarify
import dialog

QUESTIONS = {
    "x": "What is the X position in mm?",
    "y": "What is the Y position in mm?",
    "diameter": "What diameter should the hole have in mm?",
    "depth": "How deep should the blind hole be in mm?",
    "mode": "Should the hole go all the way through, or how deep should it be in mm?",
    "thread": "Which thread size should I use for the pilot hole (M6, M8 or M10)?",
    "conflict": "A through hole cannot also have a blind depth. Please correct the original request.",
}
_ENGLISH = re.compile(r"\b(?:holes?|drill|bore|drilled|tapped|tapping|tap)\b", re.I)
_STOP = re.compile(
    r"\b(?:measure|check|inspect|verify|test|show|remove|delete|move|resize|"
    r"two|three|pair|twice|several|multiple|each|both|cancel|never|not|no|without|instead|skip|avoid|"
    r"don['’]t|or|maybe|either|radius|underside|bottom|inches|inch|cm)\b"
    r"|^\s*(?:where|what|is|are|does|how|has|which)\b",
    re.I,
)


def pilot_retry(text):
    """For a simple completed pilot-hole dialog, reuse the existing German XY adapter."""
    m = re.fullmatch(
        r"Tap (M(?:6|8|10)) in the pilot hole at (X\d{1,2}) (Y\d{1,2}) in the plate[.]?",
        text, re.I,
    )
    if m:
        return f"Platte, bitte ein Gewinde ins vorhandene Kernloch schneiden, {m[2]}, {m[3]}, {m[1]}"
    return None


def gaps(text, terms):
    """Match the lab's hole fields, accepting units on either side of a value."""
    t = terms(text)
    t = re.sub(r"\b(?:off[- ]cent(?:er|re)|away from the cent(?:er|re)|position still open)\b",
               "freie Position", t, flags=re.I)
    t = re.sub(r"\b(?:with\s+)?(?:a\s+)?(\d+)\s*mm\s+(?:bit|drill bit|bohren bit)\b",
               r"Durchmesser \1", t, flags=re.I)
    t = re.sub(r"\b(\d+)\s*mm\s+(?=sackloch|durchgangsbohrung|loch\b)",
               r"Durchmesser \1 ", t, flags=re.I)
    t = re.sub(r"\bblind bore\b|\bblind bohren\b", "Sackloch", t, flags=re.I)
    # Drilling to a known depth is not a request for a second diameter.
    t = re.sub(r"\b(tiefe|durchmesser)\s+(?:is|of)\s+", r"\1 ", t, flags=re.I)
    return clarify.gaps(t, positions=True)


def ask(rt, tok, load, active, text, terms):
    if "clarifyEn" not in active or not _ENGLISH.search(text):
        return False
    if _STOP.search(text):
        rt.emit(phase="answer", answer="No command. Please specify one drilling operation.")
        return True
    missing = gaps(text, terms)
    if not missing:
        return False
    multiple = len(missing) > 1 and "conflict" not in missing
    key = "dialogEn" if multiple else "clarifyEn"
    fields = []
    if key in active:
        raw = rt.generate(load(active[key]), tok, [text])[0]
        if multiple:
            fields = dialog.decode(raw) or []
        else:
            valid, field = clarify.decode(raw)
            if valid and field:
                fields = [field]
    if not fields or set(fields) != missing:
        rt.emit(phase="answer", answer="No command. Please clarify the missing or conflicting details.")
        return True
    steps = [{"field": k, "question": QUESTIONS[k]} for k in fields]
    rt.emit(phase="answer", answer=steps[0]["question"], questionField=fields[0],
            sourceText=text, questions=steps, language="en")
    return True
