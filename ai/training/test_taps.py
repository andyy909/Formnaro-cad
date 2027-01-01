import json
import unittest

import module_runner
import taps
import transfer

ACTIVE = ["through", "blind", "thread", "tap"]


class TapTests(unittest.TestCase):
    def test_reserved_questions_are_never_training_material(self):
        held = taps.TESTS + taps.CONTROL
        self.assertEqual(len({t for t, _ in held}), 44)
        self.assertEqual(len(transfer.questions(ACTIVE)), 104)
        for t, p in held:
            self.assertEqual(module_runner.route(t, ACTIVE), "tap", t)
            c = taps.target(p)
            self.assertEqual(taps.parse(json.dumps(c), t), (True, c), t)
        samples = taps.exercises(4800, 3, {"through": 3, "blind": 2, "reject": 2})
        self.assertEqual(len({t.casefold() for t, _ in samples}), 4800)
        seen = {t.casefold() for t, _ in held}
        targets = [taps.target(p) for _, p in held if p]
        for t, c in samples:
            self.assertNotIn(t.casefold(), seen)
            self.assertNotIn(c, targets)
            self.assertEqual(module_runner.route(t, ACTIVE), "tap", t)
            self.assertEqual(taps.parse(json.dumps(c), t), (True, c))

    def test_selection_bounds_and_depth(self):
        c = taps.target(["plate", 8, 1.25, 9, "right"])
        s = json.dumps(c)
        for t in [
            "M8, 9 mm tief",
            "In den Block M8 9 mm tief",
            "M8 von unten in die Platte, 9 mm tief",
            "Durch die Platte M8, 9 mm tief",
            "Platte M8",
            "M8 in die Platte 8 mm tief",
            "M8 in die Platte, 9 mm tief, links",
            "M8 x 1 in die Platte, 9 mm tief",
            "M8 in den Block und die Platte, 9 mm tief",
            "M8 in die gesperrte Platte, 9 mm tief",
        ]:
            self.assertEqual(taps.parse(s, t), (False, None), t)
        for edit in [
            {"depth": 10},
            {"depth": -3},
            {"depth": 2},
            {"depth": 4.5},
            {"hand": "other"},
            {"target": "cover"},
            {"diameter": 16},
            {"target": []},
            {"extra": 3},
            {"pitch": True},
        ]:
            self.assertEqual(taps.parse(json.dumps({**c, **edit})), (False, None))
        self.assertEqual(taps.parse("null"), (True, None))
        self.assertEqual(module_runner.route("Platte 20 x 10 x 4", ACTIVE), "core")
        self.assertEqual(
            module_runner.route("Sackloch in die Platte 8 mm tief", ACTIVE), "blind"
        )
        self.assertEqual(
            module_runner.route("Rundmutter M6, Höhe 8 mm", ACTIVE), "thread"
        )
        self.assertNotEqual(
            module_runner.route("Ein durchgehendes Innengewinde M6", ACTIVE), "tap"
        )

    def test_inspection_and_ambiguous_measurements_do_not_request_cuts(self):
        for text, depth in [
            ("Ist das M8 in der Platte schon durchgehend?", 0),
            ("Block oben, M8, einmal 4 und einmal 9 mm tief.", 9),
            ("In den Block M8 4 oder 9 mm tief", 9),
            ("Wurde in die Platte M8 durchgehend geschnitten?", 0),
        ]:
            part = "block" if "Block" in text else "plate"
            c = taps.target([part, 8, 1.25, depth, "right"])
            self.assertEqual(taps.parse(json.dumps(c), text), (False, None))
        self.assertTrue(
            taps.parse(
                json.dumps(taps.target(["plate", 8, 1.25, 0, "right"])),
                "Kannst du M8 durch die Platte schneiden?",
            )[0]
        )

    def test_focus_changes_distribution_without_replaying_questions(self):
        bogus = [{"group": "thread", "expected": None, "ok": False}]
        self.assertEqual(sum(taps.focus(bogus).values()), 0)

        def through(errors):
            return sum(
                taps.category(c) == "through"
                for _, c in taps.exercises(1600, 12, errors)
            )

        self.assertGreater(through({"through": 6}), through({"blind": 6}))
