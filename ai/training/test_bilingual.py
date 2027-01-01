"""Routing and geometry checks for English CAD orders, without model weights."""
import json
import unittest
from types import SimpleNamespace
import module_runner as mr


class BilingualOrders(unittest.TestCase):
    active = dict.fromkeys(("through", "blind", "tap", "thread", "xy"))

    def test_selects_tool(self):
        for kind, text in [
            ("core", "Create a cylinder with a diameter of 55 mm."),
            ("through", "A centered through-hole, diameter 6."),
            ("through", "Drill all the way through with an 8 mm bit."),
            ("blind", "I'd like a blind hole, 6 mm diameter and 9 mm deep."),
            ("ambiguous", "Drill through but stop 2 mm deep."),
            ("thread", "A left-handed threaded rod M8, 11 mm long."),
            ("thread", "Make a round nut M6, height 12."),
            ("tap", "Tap M6 through the plate."),
            ("xy", "Tap M6 through the pilot hole at X16 Y15 in the plate."),
            ("xy", "Drill a blind hole in the plate at X40 Y23."),
            ("xy", "Drill through die Platte bei X40 Y23 mit Ø6."),
        ]:
            with self.subTest(text=text):
                self.assertEqual(mr.route(text, self.active), kind)

    def test_numbers_and_contradictions(self):
        cmd = mr.xy.target(["bore", 42, 24, 7, 5])
        raw = json.dumps(cmd)
        text = "Drill Ø7 into the plate at X42 Y24 to a depth of 5 mm"
        self.assertEqual(mr.parse(None, raw, "xy", text), (True, cmd))
        for bad in [
            text + " all the way through",
            text.replace("Y24", "Y23"),
            text.replace("X42", ""),
            text.replace("Ø7", "Ø6"),
            text.replace("plate", "block"),
            "Only measure. " + text,
        ]:
            with self.subTest(text=bad):
                self.assertEqual(mr.parse(None, raw, "xy", bad), (False, None))

    def test_tap_thread_direction(self):
        text = "Tap a left-hand M6 thread through the plate."
        cmd = mr.taps.target(["plate", 6, 1, 0, "left"])
        raw = json.dumps(cmd)
        self.assertEqual(mr.parse(None, raw, "tap", text), (True, cmd))
        self.assertFalse(mr.parse(None, raw, "tap", text.replace("left", "right"))[0])
        self.assertFalse(mr.parse(None, raw, "tap", "Check the M6 left hand thread through the plate.")[0])

    def test_original_input_reaches_network(self):
        calls = []
        text = "I'd like a blind hole Ø6, 7 mm deep."
        events = []
        runtime = SimpleNamespace(
            emit=lambda **event: events.append(event),
            generate=lambda net, tok, inputs: calls.extend(inputs) or ["null"],
        )
        args = SimpleNamespace(stack={"active": self.active, "core": "base"}, text=text)
        mr.ask(runtime, None, lambda _: None, args)
        self.assertEqual(calls, [text])
        self.assertIsNone(events[0]["tap"])


    def test_english_followup(self):
        calls, events = [], []
        active = {**self.active, "clarifyEn": "one", "dialogEn": "many", "replyEn": "answer"}
        def run(text, raw, replying=False):
            rt = SimpleNamespace(
                emit=lambda **event: events.append(event),
                generate=lambda net, tok, inputs: calls.append((net, inputs)) or [json.dumps(raw)],
            )
            args = SimpleNamespace(stack={"active": active, "core": "base"}, text=text,
                                   reply=replying, language="en")
            mr.ask(rt, None, lambda key: key, args)
            return events[-1]

        text = "A blind hole in the plate at X47 Y23, diameter 7."
        event = run(text, {"ask": "depth"})
        self.assertEqual(calls[-1], ("one", [text]))
        self.assertEqual(event["language"], "en")
        self.assertIn("deep", event["answer"])
        self.assertNotIn("questions", run(text, {"ask": "diameter"}))
        text = "A blind hole in the plate at X47."
        event = run(text, {"ask": ["y", "diameter", "depth"]})
        self.assertEqual(calls[-1], ("many", [text]))
        self.assertEqual(len(event["questions"]), 3)
        self.assertNotIn("questions", run(text, {"ask": ["y", "depth"]}))
        self.assertTrue(run("Y23, diameter 7", {"y": 23, "diameter": 7}, True)["reply"])
        self.assertEqual(calls[-1][0], "answer")
        count = len(calls)
        for t in ["Do not drill a blind hole", "Measure the hole", "Drill twice with a 6 mm bit"]:
            self.assertIn("No command", run(t, None)["answer"])
        self.assertEqual(len(calls), count)


if __name__ == "__main__":
    unittest.main()
