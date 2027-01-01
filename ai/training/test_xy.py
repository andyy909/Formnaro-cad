import json
import unittest

import drills
import module_runner
import taps
import threads
import transfer
import xy


class PositionTests(unittest.TestCase):
    def test_targets_and_holdout(self):
        held = xy.TESTS + xy.CONTROL
        self.assertEqual(len({t.casefold() for t, v in held}), 44)
        for t, v in held:
            self.assertEqual(
                module_runner.route(t, ["through", "blind", "thread", "tap", "xy"]),
                "xy",
                t,
            )
            c = xy.target(v)
            self.assertEqual(xy.parse(json.dumps(c), t), (True, c), t)
        rows = xy.exercises(4800, 132)
        self.assertEqual(len({t.casefold() for t, _ in rows}), 4800)
        for t, c in rows:
            self.assertNotIn(t.casefold(), {s.casefold() for s, v in held})
            self.assertNotIn(c, [xy.target(v) for s, v in held if v])
            self.assertTrue(xy.matches(t))
            self.assertEqual(xy.parse(json.dumps(c), t), (True, c), t)

    def test_older_tasks_keep_their_modules(self):
        active = ["through", "blind", "thread", "tap"]
        for tasks in [
            *drills.TESTS.values(),
            threads.TESTS,
            taps.TESTS,
            threads.CONTROL,
            taps.CONTROL,
            drills.CONTROL,
            drills.THROUGH_CONTROL,
            xy.read("core"),
            xy.read("retention"),
        ]:
            for t, v in tasks:
                self.assertEqual(
                    module_runner.route(t, active),
                    module_runner.route(t, active + ["xy"]),
                    t,
                )
        self.assertEqual(len(transfer.questions(active + ["xy"])), 124)

    def test_partial_position(self):
        for text in [
            "Platte, Ø5 durch bei X38",
            "Platte Ø4 mm an X 27 durch",
            "Ø8 durch die Platte, X=30",
        ]:
            self.assertTrue(xy.matches(text))
        self.assertFalse(xy.matches("Rundling Ø34 x 83"))
        self.assertFalse(xy.matches("Gewindebohrung M8 x 1 durch die Platte."))

    def test_no_silent_repair(self):
        raw = json.dumps(xy.target(["bore", 23, 14, 6, 0]))
        for text in [
            "Platte X14 Y23 Ø6 durch",
            "Platte X23 Y14 Ø6 Tiefe 7",
            "Platte X23 Y14 Ø6 durch von unten",
            "Platte X23 Y14 Ø6 durch und 5 mm tief",
            "Platte X23 Y14 Ø6 durch und X43 Y35",
            "Platte X23,5 Y14 Ø6 durch",
            "Platte X23 Y14 Ø8 durch",
            "Platte X23 Y14 Ø6 durch von rechts gemessen",
            "Platte X23 Y14 Ø6 durch ab oberer Ecke",
            "Platte X23 Y14 Ø6 durch relativ zur Mitte",
            "Platte X23 cm Y14 cm Ø6 durch",
        ]:
            self.assertEqual(xy.parse(raw, text), (False, None), text)
        self.assertEqual(xy.parse("null", ""), (True, None))

    def test_indirect_requests_preserve_safety_checks(self):
        value = xy.target(["pilot", 16, 45, 10, "right"])
        raw = json.dumps(value)
        valid = "Was wir jetzt brauchen, ist M10 für das Kernloch auf der Platte X16 Y45."
        self.assertEqual(xy.parse(raw, valid), (True, value))
        for t in [
            valid + " Oder doch nicht?",
            valid.replace("M10", "kein M10"),
            valid.replace("Y45", "Y46"),
            valid.replace("X16", ""),
            valid.replace("M10", "M6"),
            valid.replace("M10", "M10 nur prüfen"),
            "Was ist mit M10 für das Kernloch auf der Platte X16 Y45?",
            "Was ich wissen möchte, ist M10 im Kernloch der Platte X16 Y45 vorhanden?",
        ]:
            self.assertEqual(xy.parse(raw, t), (False, None), t)

    def test_language_holdout(self):
        held = xy.TESTS + xy.CONTROL + xy.LANGUAGE
        texts = {t.casefold() for t, _ in held}
        targets = [xy.target(v) for _, v in held if v]
        self.assertEqual(len(texts), 88)
        for t, v in xy.LANGUAGE:
            self.assertTrue(xy.matches(t), t)
            c = xy.target(v)
            self.assertEqual(xy.parse(json.dumps(c), t), (True, c), t)
        for count in (400, 1600, 4800, 10000):
            rows = xy.language_exercises(count, 53)
            self.assertEqual(len({t.casefold() for t, _ in rows}), count)
            for t, c in rows:
                self.assertNotIn(t.casefold(), texts)
                self.assertNotIn(c, targets)
                self.assertTrue(xy.matches(t), t)
                self.assertEqual(xy.parse(json.dumps(c), t), (True, c), t)

    def test_consolidation(self):
        rows = xy.consolidation(14)
        self.assertEqual(len(rows), 400)
        self.assertEqual(len(dict(rows)), 400)
        self.assertEqual(rows, xy.consolidation(14))
        held = xy.LANGUAGE + xy.TESTS + xy.CONTROL
        target = [xy.target(c) for _, c in held if c]
        for text, cmd in rows:
            self.assertNotIn(text, dict(held))
            self.assertNotIn(cmd, target)
            self.assertEqual(xy.parse(json.dumps(cmd), text), (True, cmd))
        self.assertEqual(sum(not c for _, c in rows[160:]), 60)

    def test_individual_language_comparison(self):
        from unittest.mock import Mock

        rt = Mock()
        load = Mock(side_effect=lambda idx: idx)
        release = Mock()

        def infer(net, tok, texts):
            self.assertEqual(len(texts), 1)
            return [
                json.dumps(xy.target(dict(xy.LANGUAGE)[texts[0]]))
                if net == "new"
                else "null"
            ]

        rt.generate.side_effect = infer
        rows = module_runner.compare_language(
            rt, None, load, {"xy": "old"}, {"xy": "new"}, release
        )
        self.assertEqual(rt.generate.call_count, 88)
        self.assertEqual(release.call_count, 2)
        self.assertEqual(sum(r["ok"] for r in rows["before"]), 19)
        self.assertEqual(sum(r["ok"] for r in rows["after"]), 44)
        self.assertEqual(rt.emit.call_args.kwargs["done"], 88)
        self.assertEqual(
            [r["group"] for r in rows["after"]],
            ["repeat"] * 12 + ["free"] * 16 + ["stop"] * 16,
        )
