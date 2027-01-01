import json
import unittest
from unittest.mock import Mock

import clarify
import dialog


class TestDialog(unittest.TestCase):
    def test_examples(self):
        held = {t.casefold() for t, k, v in dialog.TESTS}
        self.assertEqual(len(held), 32)
        rows = dialog.exercises(4800, 7265)
        self.assertEqual(len({t.casefold() for t, _ in rows}), 4800)
        for t, k in rows:
            self.assertNotIn(t.casefold(), held)
            self.assertEqual(set(k["ask"] if k else []), clarify.gaps(t, True))
        for t, k, v in dialog.TESTS:
            if k:
                self.assertEqual(dialog.approved(json.dumps({"ask": k}), t), k)
                self.assertEqual(len(k), len(v))
            else:
                self.assertFalse(dialog.approved("null", t))

    def test_exact_plan_or_stop(self):
        t = "Platte, Sackloch bei X36 Y24"
        rt = Mock()
        load = Mock()
        for bad in [
            None,
            {"ask": ["diameter"]},
            {"ask": ["x", "depth"]},
            {"ask": ["depth", "depth"]},
            {"op": "bore"},
            {"ask": ["depth", "diameter"], "op": "bore"},
        ]:
            rt.generate.return_value = [json.dumps(bad)]
            self.assertTrue(dialog.ask(rt, None, load, {"dialog": "id"}, t))
            self.assertNotIn("questions", rt.emit.call_args.kwargs)
            self.assertTrue(
                rt.emit.call_args.kwargs["answer"].startswith("Kein Befehl")
            )
        rt.generate.return_value = ['{"ask":["diameter","depth"]}']
        self.assertTrue(dialog.ask(rt, None, load, {"dialog": "id"}, t))
        self.assertEqual(
            [x["field"] for x in rt.emit.call_args.kwargs["questions"]],
            ["diameter", "depth"],
        )

    def test_single_question_fallback(self):
        rt = Mock()
        rt.generate.side_effect = [["null"], ['{"ask":"diameter"}']]
        t = "Platte bei X34 Y27 bohren. Den Durchmesser nenne ich später."
        self.assertTrue(
            dialog.ask(rt, None, Mock(), {"dialog": "d", "clarify": "c"}, t)
        )
        self.assertEqual(rt.emit.call_args.kwargs["questionField"], "diameter")
        rt.generate.side_effect = [["null"]]
        self.assertTrue(
            dialog.ask(
                rt,
                None,
                Mock(),
                {"dialog": "d", "clarify": "c"},
                "Sackloch auf der Platte, freie Position.",
            )
        )
        self.assertNotIn("questionField", rt.emit.call_args.kwargs)

    def test_no_interference(self):
        self.assertEqual(
            clarify.gaps(
                "Loch auf der Platte bei X23 Y34. Als Durchmesser nehmen wir 5 mm.",
                True,
            ),
            {"mode"},
        )
        rt = Mock()
        for text in [
            "Platte, Sackloch bei X36 Y24, Ø6",
            "Platte X30 Y25 Durchgang Ø6",
            "Sackloch X30 Y25 durchgehend",
            "Quader 40 x 20 x 10",
            "Platte nur ansehen",
        ]:
            self.assertFalse(dialog.ask(rt, None, None, {"dialog": "id"}, text))
        self.assertFalse(dialog.ask(rt, None, None, {}, "Platte, Sackloch bei X36 Y24"))
        rt.generate.assert_not_called()
