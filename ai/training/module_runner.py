"""Trainiert nur einen neuen Adapter. Die Daten früherer Module werden ausschließlich gelesen."""

import gc
import re
import time

import clarify
import english_dialog
import dialog
import drills
import reply
import sleeves
import taps
import threads
import xy


# The model sees the original sentence. Only the tool selector and existing
# consistency checks use these English equivalents. No dimensions are added.
_EN_TERMS = {
    "through hole": "durchgangsbohrung",
    "through holes": "durchgangsbohrungen",
    "blind hole": "sackloch",
    "blind holes": "sacklöcher",
    "pilot hole": "kernloch",
    "pilot holes": "kernlöcher",
    "threaded rod": "gewindestab",
    "threaded rods": "gewindestäbe",
    "external thread": "außengewinde",
    "internal thread": "innengewinde",
    "round nut": "rundmutter",
    "round nuts": "rundmuttern",
    "thread": "gewinde",
    "threads": "gewinde",
    "tap": "gewinde schneiden",
    "plate": "platte",
    "drill": "bohren",
    "bore": "bohren",
    "hole": "loch",
    "holes": "löcher",
    "through": "durch",
    "depth of": "tiefe",
    "depth": "tiefe",
    "deep": "tief",
    "diameter of": "durchmesser",
    "in diameter": "durchmesser",
    "diameter": "durchmesser",
    "pitch": "steigung",
    "length": "länge",
    "height": "höhe",
    "long": "lang",
    "tall": "hoch",
    "left hand": "links",
    "right hand": "rechts",
    "left handed": "links",
    "right handed": "rechts",
    "left": "links",
    "right": "rechts",
    "two": "zwei",
    "multiple": "mehrere",
    "without": "ohne",
    "not": "nicht",
    "check": "prüfe",
    "inspect": "prüfe",
    "measure": "messen",
    "remove": "löschen",
    "delete": "löschen",
    "locked": "gesperrt",
    "bottom": "unten",
    "inch": "zoll",
    "inches": "zoll",
}
_TERMS = re.compile(
    r"\b(?:"
    + "|".join(sorted(_EN_TERMS, key=len, reverse=True)).replace(" ", r"[-\s]+")
    + r")\b",
    re.IGNORECASE,
)


def tool_terms(text):
    return _TERMS.sub(
        lambda m: _EN_TERMS.get(re.sub(r"[-\s]+", " ", m[0].lower()), m[0]), text
    )


def route(text, active):
    if "sleeve" in active and sleeves.matches(text):
        return "sleeve"
    text = tool_terms(text)
    if "xy" in active and xy.matches(text):
        return "xy"
    if "tap" in active and taps.matches(text):
        return "tap"
    previous = drills.route(text, active)
    if previous == "core" and "thread" in active and threads.matches(text):
        return "thread"
    return previous


def parse(rt, raw, kind, text=""):
    if kind == "sleeve":
        return sleeves.parse(raw, text)
    text = tool_terms(text)
    if kind == "xy":
        return xy.parse(raw, text)
    if kind == "tap":
        return taps.parse(raw, text)
    if kind == "thread":
        return threads.parse(raw, text)
    if kind in ("core", "ambiguous"):
        return rt.parse(raw)
    valid, c = drills.parse_drill(raw, kind)
    if c and threads.matches(text):
        return False, None
    return valid, c


def ask(rt, tok, load, args):
    if getattr(args, "survey", False):
        key = args.stack["active"]["datum" if getattr(args, "datum", False) else "survey"]
        raw = rt.generate(load(key), tok, [args.text])[0]
        rt.emit(phase="answer", answer=raw)
        return
    if getattr(args, "workshop", None):
        import workshop

        return workshop.ask(rt, tok, load, args)
    active = args.stack["active"]
    core = args.stack["core"]
    if getattr(args, "reply", False):
        if getattr(args, "language", None) == "en" and "replyEn" in active:
            active = {**active, "reply": active["replyEn"]}
        reply.ask(rt, tok, load, active, args.text)
        return
    if "sleeve" in active and sleeves.matches(args.text):
        raw = rt.generate(load(active["sleeve"]), tok, [args.text])[0]
        valid, c = sleeves.parse(raw, args.text)
        status = (
            "Vorschlag" if c else "Kein Befehl" if valid else "Ungültiger Vorschlag"
        )
        rt.emit(phase="answer", answer=f"Hülse · {status}\n{raw}", sleeve=c)
        return
    if english_dialog.ask(rt, tok, load, active, args.text, tool_terms):
        return
    if re.search(r"\b(?:zweimal|dreimal|mehrfach)\b", args.text, re.I) and re.search(
        r"bohr|loch", args.text, re.I
    ):
        rt.emit(
            phase="answer",
            answer="Kein Befehl · Bitte pro Auftrag nur eine Bohrung angeben.",
        )
        return
    if dialog.ask(rt, tok, load, active, args.text):
        return
    if clarify.ask(rt, tok, load, active, args.text):
        return
    route_id = route(args.text, active)
    if route_id == "ambiguous":
        rt.emit(
            phase="answer",
            answer="Bohrart unklar · Durchgang oder eindeutige Tiefe angeben.",
        )
        return
    model = load(core if route_id == "core" else active[route_id])
    raw = rt.generate(model, tok, [args.text])[0]
    valid, c = parse(rt, raw, route_id, args.text)
    if route_id == "xy" and "clarifyEn" in active and (not valid or c is None):
        alternate = english_dialog.pilot_retry(args.text)
        if alternate:
            raw = rt.generate(model, tok, [alternate])[0]
            valid, c = parse(rt, raw, route_id, args.text)
    label = {
        "through": "Durchgangsbohrung",
        "blind": "Sackloch",
        "core": "Grundkörper",
        "thread": "Gewinde",
        "tap": "Gewindeschnitt",
        "xy": "Bohrposition",
    }[route_id]
    status = (
        "Ungültiger Vorschlag"
        if not valid
        else "Kein Befehl"
        if c is None
        else "Vorschlag"
    )
    rt.emit(
        phase="answer",
        answer=f"{label} · {status}\n{raw}",
        primitive=c if valid and route_id == "core" else None,
        tap=c if valid and route_id in ("tap", "xy") else None,
    )
    return


def execute(rt, tok, cases):
    args = rt.args
    stack = args.stack
    core = stack["core"]
    active = stack["active"]
    add = getattr(args, "add", None)

    def fresh_base():
        rt.check()
        return rt.AutoModelForCausalLM.from_pretrained(
            rt.base,
            local_files_only=True,
            dtype=rt.DTYPE,
            use_safetensors=True,
        ).to(rt.DEVICE)

    def release():
        gc.collect()
        if rt.CUDA: rt.torch.cuda.empty_cache()

    def load(id, trainable=False):
        net = rt.PeftModel.from_pretrained(
            fresh_base(),
            rt.adapter_path(rt.run.parent,id),
            local_files_only=True,
            is_trainable=trainable,
        )
        net.eval()
        return net

    rt.emit(phase="loaded", gpu=rt.device_name())
    if args.mode == "ask":
        return ask(rt, tok, load, args)
    extended = dict(active)
    if add:
        extended[add] = rt.run.name
    extras = rt.read(rt.HERE / "retention.json")
    tasks = [(t, c, "fixed") for t, c in cases] + [(t, c, "free") for t, c in extras]
    for key, tests in {
        **drills.TESTS,
        "thread": threads.TESTS,
        "tap": taps.TESTS,
        "xy": xy.TESTS,
        "sleeve": sleeves.TESTS,
    }.items():
        if key in extended:
            target = {
                "xy": xy.target,
                "sleeve": lambda value: value,
                "tap": taps.target,
                "thread": threads.target,
            }.get(key, drills.target)
            tasks.extend((t, target(pair), key) for t, pair in tests)

    def evaluate(phase, plugins):
        start = time.perf_counter()
        rows = []
        batches = {}
        for i, (text, c, group) in enumerate(tasks):
            kind = route(text, plugins)
            rows.append({"text": text, "expected": c, "group": group, "route": kind})
            batches.setdefault((kind, group), []).append(i)
        done = hits = 0
        for kind, id in [("core", core), *plugins.items(), ("ambiguous", None)]:
            indices = [group for (k, _), group in batches.items() if k == kind]
            if not indices:
                continue
            net = load(id) if id else None
            for group in indices:
                for i in range(0, len(group), 8):
                    rt.check()
                    idx = group[i : i + 8]
                    raw = (
                        rt.generate(net, tok, [rows[j]["text"] for j in idx])
                        if id
                        else ["null"] * len(idx)
                    )
                    for j, s in zip(idx, raw, strict=True):
                        valid, c = parse(rt, s, kind, rows[j]["text"])
                        hit = valid and c == rows[j]["expected"]
                        rows[j].update(raw=s, valid=valid, command=c, ok=hit)
                        done += 1
                        hits += int(hit)
                    rt.emit(
                        phase=phase,
                        done=done,
                        total=len(tasks),
                        correct=hits,
                        seconds=time.perf_counter() - start,
                        latest=rows[idx[-1]]["text"],
                    )
            del net
            release()
        assert done == len(tasks)
        rt.save(phase + ".json", rows[: len(cases)])
        rt.save("extra-" + phase + ".json", rows[len(cases) :])
        return rows

    # In a control run compare the original alone with the assembled model.
    previous = evaluate("before", active if add else {})
    if add:
        from sleeve_examples import exercises as sleeve_exercises

        resume_xy = add == "xy" and "xy" in active
        resume_reply = add == "reply" and "reply" in active
        rows = (
            sleeve_exercises(args.count, args.seed)
            if add == "sleeve"
            else reply.refine(args.count, args.seed)
            if resume_reply
            else reply.exercises(args.count, args.seed)
            if add == "reply"
            else dialog.exercises(args.count, args.seed)
            if add == "dialog"
            else clarify.exercises(args.count, args.seed)
            if add == "clarify"
            else xy.consolidation(args.seed)
            if resume_xy and args.count == 400
            else xy.language_exercises(args.count, args.seed)
            if resume_xy
            else xy.exercises(args.count, args.seed)
            if add == "xy"
            else taps.exercises(
                args.count, args.seed, taps.focus(previous) if add in active else None
            )
            if add == "tap"
            else threads.exercises(args.count, args.seed)
            if add == "thread"
            else drills.exercises(add, args.count, args.seed)
        )
        rt.save("examples.json", rows)
        rt.check()
        resume = resume_xy or resume_reply or (add == "sleeve" and add in active)
        base_model = load(active[add], trainable=True) if resume else fresh_base()
        net = rt.train(base_model, tok, rows, resume=resume)
        del base_model
        del net
        release()
    final = evaluate("after", extended)
    if add == "tap":
        rt.save(
            "tap-focus.json",
            {
                "errors": taps.focus(final),
                "mix": {
                    k: sum(taps.category(v) == k for _, v in rows)
                    for k in ("through", "blind", "reject")
                },
            },
        )
    if "tap" in extended or "xy" in extended:
        from transfer import check_languages

        rt.save(
            "transfer.json",
            check_languages(rt, tok, load, core, active if add else {}, extended),
        )

    if "clarify" in extended:
        rt.save(
            "clarification.json",
            clarify.compare(rt, tok, load, active, extended, release),
        )
    if "dialog" in extended:
        rt.save("dialog.json", dialog.evaluate(rt, tok, load, extended, release))
    if "reply" in extended:
        rt.save("reply.json", reply.evaluate(rt, tok, load, extended, release))
    if add in ("xy", "clarify", "dialog", "reply") and "xy" in active:
        rt.save(
            "xy-language.json",
            compare_language(rt, tok, load, active, extended, release),
        )


def compare_language(rt, tok, load, old, new, release):
    """Match the interactive path: decode each held-out request by itself."""
    start = time.perf_counter()
    cases = xy.LANGUAGE
    result = {}
    for phase, active in (("before", old), ("after", new)):
        net = load(active["xy"])
        rows = []
        for i, (text, v) in enumerate(cases):
            rt.check()
            if route(text, active) != "xy":
                raise ValueError("Sprachprobe erreicht das Positionsmodul nicht.")
            raw = rt.generate(net, tok, [text])[0]
            valid, c = parse(rt, raw, "xy", text)
            expected = xy.target(v)
            rows.append(
                {
                    "text": text,
                    "raw": raw,
                    "route": "xy",
                    "expected": expected,
                    "command": c,
                    "valid": valid,
                    "ok": valid and c == expected,
                    "group": "repeat" if i < 12 else "free" if v else "stop",
                }
            )
            rt.emit(
                phase="language",
                done=len(rows) + (len(cases) if phase == "after" else 0),
                total=len(cases) * 2,
                seconds=time.perf_counter() - start,
                latest=text,
            )
        result[phase] = rows
        del net
        release()
    return result
