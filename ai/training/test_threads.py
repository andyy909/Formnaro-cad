import json
import unittest

import drills
import module_runner
import threads


class ThreadTests(unittest.TestCase):
    def test_examples_are_distinct_and_training_excludes_evaluation_targets(self):
        rows = threads.exercises(10000, 12)
        self.assertEqual(len({t.casefold() for t, _ in rows}), 10000)
        self.assertEqual(threads.exercises(400, 12), rows[:400])
        held = {t.casefold() for t, _ in threads.TESTS}
        targets = [threads.target(v) for _, v in threads.TESTS if v]
        self.assertEqual((len(held), len(targets)), (24, 16))
        held.update(t.casefold() for t, _ in threads.CONTROL)
        targets.extend(threads.target(v) for _, v in threads.CONTROL if v)
        kinds = set()
        for text, command in rows:
            self.assertNotIn(text.casefold(), held)
            self.assertNotIn(command, targets)
            self.assertEqual(threads.parse(json.dumps(command), text), (True, command))
            if command:
                kinds.add((command["kind"], command["hand"]))
                self.assertEqual(
                    module_runner.route(text, ["through", "blind", "thread"]), "thread"
                )
        self.assertEqual(len(kinds), 4)

    def test_routing_keeps_previous_drill_requests(self):
        prev = ["through", "blind"]
        active = prev + ["thread"]
        for tasks in [*drills.TESTS.values(), drills.CONTROL, drills.THROUGH_CONTROL]:
            for t, _ in tasks:
                self.assertEqual(
                    module_runner.route(t, active), drills.route(t, prev), t
                )
        for t, v in threads.TESTS:
            self.assertEqual(module_runner.route(t, active), "thread")
            expected = threads.target(v)
            self.assertEqual(threads.parse(json.dumps(expected), t), (True, expected))
        t = "Sackloch Ø9 mm, 5 mm tief mit Innengewinde"
        self.assertEqual(module_runner.route(t, active), "blind")
        self.assertEqual(
            module_runner.parse(None, json.dumps(drills.target([9, 5])), "blind", t),
            (False, None),
        )
        self.assertEqual(module_runner.parse(None, "null", "blind", t), (True, None))

    def test_invalid_is_distinct_from_abstention(self):
        c = threads.target(["external", 8, 1.25, 12, "right"])
        for update in (
            {"hand": "both"},
            {"kind": "hex"},
            {"pitch": True},
            {"length": 4.5},
            {"diameter": 7},
            {"extra": 0},
            {"length": 25},
            {"pitch": 1.5},
        ):
            self.assertEqual(threads.parse(json.dumps({**c, **update})), (False, None))
        for text in (
            "M8×1, Länge 12 mm",
            "Gewindebolzen M8, Länge 11",
            "M8 links",
            "Rundmutter M8",
            "Gewindebohrung M8",
            "M8 mit Steigung 4 mm",
            "Gewindestab M6",
        ):
            self.assertEqual(threads.parse(json.dumps(c), text), (False, None), text)
        self.assertEqual(threads.parse("null"), (True, None))
        self.assertEqual(threads.parse("M8"), (False, None))


if __name__ == "__main__":
    unittest.main()
