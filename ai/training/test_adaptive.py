"""Läuft ohne CUDA oder Sprachmodell mit python -B ai/training/test_adaptive.py."""
import json
import unittest
from collections import Counter
from pathlib import Path
from adaptive import LABELS, focus, prepare
from examples import cube

def fixture(file):
    return json.loads(Path(__file__).with_name(file).read_text(encoding="utf-8"))

CASES=fixture("core.json")
for _,a,ca,b,cb in fixture("pairs.json"):
    CASES.extend([(a,ca),(b,cb)])

class AdaptiveTests(unittest.TestCase):
    def test_errors(self):
        rows=[dict(ok=False,expected=None,text="Sackloch 95 mm"),
              dict(ok=False,expected=None,text="Zylinder Ø23,5"),
              dict(ok=True,expected=None,text="Bohrung"),
              dict(ok=False,category="Messen",text="Würfel prüfen")]
        self.assertEqual(focus(rows),{"Bohrung":1,"Dezimalmaß":1,"Messen":1})

    def test_reproducible(self):
        args=(400,9,CASES,[],{"Radius":4})
        result=prepare(*args)
        self.assertEqual(result,prepare(*args))
        self.assertGreater(result[2]["Radius"],10)
        self.assertNotEqual(result[1],prepare(400,10,*args[2:])[1])

    def test_separation(self):
        own=[("Prüfkörper 561",cube(561))]
        past=[]
        for count in (400,1600,4800,10000):
            rows,probes,mix=prepare(count,44,CASES,own,{"Messen":3},past)
            self.assertEqual(count,len(rows))
            self.assertEqual(sum(mix.values()),count//5)
            self.assertEqual(Counter(k for _,_,k in probes),Counter({k:2 for k in LABELS}))
            self.assertEqual(sum(c is not None for _,c,_ in probes),16)
            held=[(t,c) for t,c,_ in probes]
            self.assertEqual(len({t.casefold() for t,_ in held}),32)
            for batch,blocked in [(held,rows+own+CASES+past),(rows,CASES+own+past)]:
                self.assertTrue({t.casefold() for t,_ in batch}.isdisjoint(t.casefold() for t,_ in blocked))
                self.assertTrue({str(c) for _,c in batch if c}.isdisjoint(str(c) for _,c in blocked if c))
            past+=held

if __name__=="__main__":
    unittest.main()
