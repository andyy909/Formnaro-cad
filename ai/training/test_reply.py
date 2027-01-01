import unittest
from unittest.mock import Mock

import reply


class ReplyTests(unittest.TestCase):
    def test_examples(self):
        rows = reply.exercises(4800, 13841)
        self.assertEqual(len(reply.TESTS), 48)
        texts = {t.casefold() for t, v in rows}
        self.assertEqual(len(texts), 4800)
        self.assertFalse(texts.intersection(t.casefold() for t, v in reply.TESTS))
        self.assertGreater(sum(v is None for t, v in rows), 500)
        self.assertGreater(sum(v is not None and len(v) > 1 for t, v in rows), 2500)

    def test_refine(self):
        rows = reply.refine(1600, 539)
        unique = {t.casefold() for t, v in rows}
        self.assertEqual(len(unique), 1600)
        self.assertFalse(unique.intersection(t.casefold() for t, v in reply.TESTS))
        self.assertGreater(sum(v is None for t, v in rows), 340)
        self.assertGreater(sum(set(v or []) == {"x", "y"} for t, v in rows), 70)

    def test_retry(self):
        for phrase in ["X64 oder Y15", "X64 und X15", "X64, Y15", "X64 oder X50, Y15"]:
            self.assertEqual(reply.separate_axes(phrase), phrase)
        self.assertEqual(reply.separate_axes("X64 und Y15"), "X64, Y15")
        self.assertEqual(reply.separate_axes("Y25 X44 und Ø7"), "Y25, X44 und Ø7")
        for text in [
            "Nicht X34 und Y23 nehmen.",
            "X45 Y22, durch und 6 mm tief",
            "X31 Y21, Radius 4",
            "X30 Y20, Durchmesser 6 oder 8.",
        ]:
            self.assertEqual(reply.separate_axes(text), text)
        self.assertEqual(
            reply.separate_axes("X 30 mm und Y 23 mm, den Durchmesser später."),
            "X30, Y23",
        )
        rt = Mock()
        rt.generate.side_effect = [["null"], ['{"x":64,"y":15}']]
        self.assertEqual(
            reply.predict(rt, None, None, "X64 und Y15"),
            ('{"x":64,"y":15}', "X64, Y15"),
        )
        self.assertEqual(rt.generate.call_count, 2)

    def test_decode(self):
        for raw in [
            '{"x":true}',
            "[]",
            "{}",
            '{"op":"bore"}',
            '{"thread":"M6"}',
            '{"x":2.5}',
            "halb",
        ]:
            self.assertEqual(reply.decode(raw), (False, None))
        self.assertEqual(reply.decode("null"), (True, None))
        self.assertEqual(
            reply.decode('{"x":47,"depth":0}'), (True, {"x": 47, "depth": 0})
        )
