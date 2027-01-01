import json
import unittest

import module_runner
from sleeve_examples import exercises
from sleeves import TESTS, parse


class Sleeves(unittest.TestCase):
    def test_examples(self):
        for text, cmd in TESTS + exercises(1600, 112):
            self.assertEqual(
                module_runner.route(text, {"sleeve": "id", "xy": "x"}), "sleeve"
            )
            self.assertEqual(parse(json.dumps(cmd), text), (True, cmd), text)
        self.assertFalse({t for t, _ in TESTS} & {t for t, _ in exercises(4800, 84)})

    def test_binding(self):
        c = dict(op="sleeve", outer=22, wall=2, length=35)
        text = "Hülse Ø22 außen, 2 mm Wand, 35 lang, beidseitig offen."
        self.assertEqual(parse(json.dumps(c), text), (True, c))
        for bad in [
            dict(c, outer=23),
            dict(c, wall=True),
            dict(c, inner=18),
            dict(c, length=34),
            dict(c, wall=18),
            dict(c, op="bore"),
        ]:
            self.assertEqual(parse(json.dumps(bad), text), (False, None))
        for invalid in [
            "Nur messen: " + text,
            "Keine " + text,
            text + " Gewinde",
            text.replace("22", "22,5"),
            text.replace("35", "-35"),
            text.replace("mm", "cm"),
            text.replace("Wand", "innen"),
            text.replace("Hülse", "Zwei Hülsen"),
            text + " or length 35",
            text + " und eine Buchse",
            text.replace("2 mm", "2 inch"),
        ]:
            self.assertEqual(parse(json.dumps(c), invalid), (False, None), invalid)
        self.assertFalse(
            parse('{"op":"sleeve","outer":9,"outer":22,"wall":2,"length":35}', text)[0]
        )
        self.assertFalse(parse("{}", text)[0])
        self.assertFalse(parse("not json", text)[0])
        self.assertTrue(parse("null", text)[0])

    def test_purpose(self):
        c = dict(op="sleeve", outer=35, inner=26, length=25)
        for t in [
            "Für die Führung eine Buchse, außen 35, innen 26, Länge 25",
            "For my guide, a sleeve OD 35 ID 26 length 25",
        ]:
            self.assertEqual(parse(json.dumps(c), t), (True, c))
            self.assertFalse(parse(json.dumps(c), t + " with a flange")[0])
            self.assertFalse(parse(json.dumps(c), "Inspect " + t)[0])

    def test_polite(self):
        c = dict(op="sleeve", outer=34, inner=18, length=52)
        for t in [
            "Ich hätte gerne eine Hülse Ø34/18 x 52",
            "I would like to have a sleeve OD34 ID18 length 52",
        ]:
            self.assertEqual(parse(json.dumps(c), t), (True, c))
            self.assertFalse(parse(json.dumps(c), t + " with a slot")[0])
            self.assertFalse(parse(json.dumps(c), t + " in cm")[0])

    def test_packed(self):
        cmd = dict(op="sleeve", outer=34, inner=17, length=28)
        self.assertEqual(parse(json.dumps(cmd), "Bushing Ø34/17 x 28 mm"), (True, cmd))
        self.assertFalse(parse(json.dumps(cmd), "Bushing Ø34/28 x 17 mm")[0])
        self.assertFalse(parse(json.dumps(cmd), "Bushing Ø34/17 x 28 cm")[0])
        self.assertFalse(parse(json.dumps(cmd), "Bushing 34/17 x 28 mm")[0])
