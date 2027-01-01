import json
import unittest
from unittest.mock import Mock

import clarify
import drills
import taps
import threads
import xy


class TestClarify(unittest.TestCase):
    def test_examples(self):
        cases = clarify.TESTS
        self.assertEqual(len(cases), 48)
        self.assertEqual(sum(bool(v) for t, v in cases), 28)
        held = {t.casefold() for t, k in cases + xy.LANGUAGE + xy.CONTROL + xy.TESTS}
        for t, k in cases:
            self.assertEqual(clarify.accept(json.dumps(clarify.target(k)), t), k, t)
            self.assertEqual(clarify.gaps(t), {k} if k else set(), t)
        rows = clarify.exercises(4800, 4321)
        self.assertEqual(len({t.casefold() for t, v in rows}), 4800)
        self.assertFalse(held.intersection(t.casefold() for t, v in rows))
        for t, v in rows:
            self.assertTrue(clarify.decode(json.dumps(v))[0])

    def test_no_interference(self):
        for items in [
            xy.TESTS,
            xy.CONTROL,
            xy.LANGUAGE,
            threads.TESTS,
            threads.CONTROL,
            taps.TESTS,
            taps.CONTROL,
            *drills.TESTS.values(),
            drills.CONTROL,
            drills.THROUGH_CONTROL,
            xy.read("core"),
            xy.read("retention"),
        ]:
            for t, v in items:
                if v:
                    self.assertFalse(clarify.gaps(t), t)

    def test_bounded_reply(self):
        text = "Platte, Sackloch Ø6 bei X37 Y24"
        for raw in [
            "null",
            "invalid",
            "[]",
            '{"op":"drill"}',
            '{"ask":"y"}',
            '{"ask":"depth","extra":0}',
            '{"ask":{}}',
        ]:
            self.assertIsNone(clarify.accept(raw, text))
        self.assertEqual(clarify.accept('{"ask":"depth"}', text), "depth")
        rt = Mock()
        load = Mock()
        self.assertFalse(clarify.ask(rt, None, load, {}, text))
        self.assertFalse(
            clarify.ask(rt, None, load, {"clarify": "id"}, text + ", 5 mm tief")
        )
        load.assert_not_called()
        for raw in ('{"ask":"depth"}', '{"ask":"x"}', "null"):
            rt.generate.return_value = [raw]
            self.assertTrue(clarify.ask(rt, None, load, {"clarify": "id"}, text))
            self.assertEqual(
                rt.emit.call_args.kwargs.get("questionField"),
                "depth" if "depth" in raw else None,
            )
            self.assertNotIn("tap", rt.emit.call_args.kwargs)
