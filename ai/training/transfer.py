"""Additional language tests are scored separately from the native CAD tasks."""

import gc

import drills
import taps
import threads
import xy


def questions(active):
    groups = [
        ("through", drills.THROUGH_CONTROL, drills.target),
        ("blind", drills.CONTROL, drills.target),
        ("thread", threads.CONTROL, threads.target),
        ("tap", taps.CONTROL, taps.target),
        ("xy", xy.CONTROL, xy.target),
    ]
    return [
        (g, t, convert(v))
        for g, items, convert in groups
        if g in active
        for t, v in items
    ]


def check_languages(rt, tok, load, core, old, new, more=()):
    from module_runner import parse, route

    tasks = questions(new) + list(more)

    def evaluate(active, phase):
        rows = [
            {"group": g, "text": t, "expected": v, "route": route(t, active)}
            for g, t, v in tasks
        ]
        done = 0
        for kind, idx in [("core", core), *active.items(), ("ambiguous", None)]:
            group = [r for r in rows if r["route"] == kind]
            if not group:
                continue
            net = load(idx) if idx else None
            for i in range(0, len(group), 8):
                rt.check()
                batch = group[i : i + 8]
                raws = (
                    rt.generate(net, tok, [r["text"] for r in batch])
                    if net is not None
                    else ["null"] * len(batch)
                )
                for r, raw in zip(batch, raws, strict=True):
                    valid, c = parse(rt, raw, kind, r["text"])
                    r.update(
                        raw=raw, valid=valid, command=c, ok=valid and c == r["expected"]
                    )
                done += len(batch)
                rt.emit(
                    phase="transfer",
                    done=done + phase * len(tasks),
                    total=2 * len(tasks),
                    latest=batch[-1]["text"],
                )
            del net
            gc.collect()
            if rt.CUDA: rt.torch.cuda.empty_cache()
        assert done == len(rows)
        return rows

    return {"before": evaluate(old, 0), "after": evaluate(new, 1)}
