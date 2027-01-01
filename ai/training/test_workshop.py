import unittest
from types import SimpleNamespace

import workshop


class Exercises(unittest.TestCase):
    def run_prompt(self, text, response, **fields):
        args = SimpleNamespace(
            text=text,
            stack={"active": {"workshop": "new", "sleeve": "old"}},
            **fields,
        )
        events = []
        calls = []

        def generate(key, tokenizer, prompts):
            calls.append((key, prompts))
            return [response]

        rt = SimpleNamespace(generate=generate, emit=lambda **e: events.append(e))
        workshop.ask(rt, None, lambda key: key, args)
        self.assertEqual(len(events), 1)
        return calls, events[0]

    def test_only_scene_and_edited_request_go_to_adapter(self):
        calls, answer = self.run_prompt(
            "Wand 5", '["wall",5]', workshop="gap", wallPair=[36, 74]
        )
        self.assertEqual(
            calls,
            [
                (
                    "new",
                    [
                        "Szene: Offene Rückfrage zur Hülse Ø36, Länge 74\nAuftrag: Wand 5"
                    ],
                )
            ],
        )
        self.assertEqual(answer["exercise"]["cmd"], ["wall", 5])
        self.assertEqual(answer["exercise"]["wallPair"], [36, 74])

    def test_unrelated_or_invalid_follow_up_rejected(self):
        for scene, pair in [
            ("empty", [1, 2]),
            ("gap", [1]),
            ("gap", [False, 1]),
            ("unknown", None),
        ]:
            with self.subTest(scene=scene, pair=pair), self.assertRaises(ValueError):
                workshop.describe(scene, pair)

    def test_invalid_predictions_do_not_reach_geometry_worker(self):
        for response in [
            "null",
            "text",
            "{}",
            '["wall",true]',
            '["wall",-3]',
            '["wall",NaN]',
        ]:
            with self.subTest(response=response):
                _, answer = self.run_prompt("Wand 3", response, workshop="gap")
                self.assertNotIn("exercise", answer)
