"""Modulgrenzen und Trainingsdaten prüfen. Läuft lokal ohne GPU."""
import json
from pathlib import Path
import unittest
from drills import TESTS, CONTROL, THROUGH_CONTROL, exercises, parse_drill, route, target

class DrillTests(unittest.TestCase):
    def test_retention(self):
        def read(name):
            return json.loads(Path(__file__).with_name(name+".json").read_text(encoding="utf-8-sig"))
        rows=read("core")+read("retention")
        for _,a,x,b,y in read("pairs"):
            rows.extend([(a,x),(b,y)])
        bodies=[t for t,c in rows if c]
        self.assertEqual(len(set(bodies)),104)
        for t in bodies:
            self.assertEqual(route(t,TESTS),"core",t)
        self.assertEqual(route("Zylinder mit Durchmesser 55, Höhe 14",TESTS),"core")
        self.assertEqual(route("Bohre Ø6 durchgehend, nur 3 mm tief",TESTS),"ambiguous")

    def test_recipes(self):
        held={t.casefold() for cases in TESTS.values() for t,_ in cases}
        held.update(t.casefold() for t,_ in CONTROL+THROUGH_CONTROL)
        self.assertEqual(len(held),112)
        for k,items in TESTS.items():
            self.assertEqual(len(items),24)
            for t,pair in items:
                self.assertEqual(route(t,TESTS),k,t)
                self.assertEqual(parse_drill(json.dumps(target(pair)),k),(True,target(pair)))
            rows=exercises(k,1600,345)
            self.assertEqual(len({t.casefold() for t,_ in rows}),1600)
            for t,c in rows:
                self.assertNotIn(t.casefold(),held)
                self.assertEqual(route(t,TESTS),k,t)
                self.assertEqual(parse_drill(json.dumps(c),k),(True,c))
                if c and k=="blind":
                    self.assertNotIn(c,[target(pair) for _,pair in items+CONTROL])
            self.assertNotEqual(rows,exercises(k,1600,2))

    def test_limits(self):
        for d,z in ((25,0),(0,0),(-1,4),(1,3),(7.5,8),(8,False),(8,1.3),(9,30),(10,-7)):
            for kind in TESTS:
                self.assertFalse(parse_drill(json.dumps(target((d,z))),kind)[0])
        self.assertFalse(parse_drill(json.dumps(target((10,0))),"blind")[0])
        self.assertFalse(parse_drill(json.dumps(target((10,4))),"through")[0])

if __name__=="__main__":
    unittest.main()
