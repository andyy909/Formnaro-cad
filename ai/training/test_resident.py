import unittest
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import resident


class ResidentTests(unittest.TestCase):
    def make(self):
        cache = resident.Session.__new__(resident.Session)
        cache.current = None
        cache.transfers = 0
        cache.reads = 0
        cache.ram = {}
        cache.keys = {}
        cache.slot = {}
        cache.net = object()
        cache.torch = Mock()
        cache.cuda = True
        cache.sync = cache.torch.cuda.synchronize
        cache.torch.no_grad.return_value = nullcontext()
        cache.rt = SimpleNamespace(adapter_path=lambda root,key: root/key, run=Path("fixture"), read=Mock(return_value={}))
        return cache

    def tensor(self, n=2):
        t = Mock(shape=(n, 4), dtype="float32")
        t.device.type = "cpu"
        t.is_pinned.return_value = True
        return t

    def test_cpu_uses_synchronous_copy(self):
        cache = self.make()
        cache.cuda = False
        cache.sync = lambda: None
        slot, weight = self.tensor(), self.tensor()
        cache.ram = {"A": {"w": weight}}
        cache.slot = {"w": slot}
        cache.activate("A")
        slot.copy_.assert_called_once_with(weight, non_blocking=False)
        cache.torch.cuda.synchronize.assert_not_called()

    def test_only_one_copy_per_switch(self):
        cache = self.make()
        slot = self.tensor()
        a = self.tensor()
        b = self.tensor()
        cache.ram = {"A": {"w": a}, "B": {"w": b}}
        cache.slot = {"w": slot}
        for key in ["A", "A", "B", "B", "A"]:
            self.assertIs(cache.activate(key), cache.net)
        self.assertEqual(cache.transfers, 3)
        self.assertEqual([c.args[0] for c in slot.copy_.call_args_list], [a, b, a])
        self.assertEqual(cache.torch.cuda.synchronize.call_count, 3)

    def test_incomplete_or_wrong_shapes_never_written(self):
        cache = self.make()
        t = self.tensor()
        cache.slot = {"x": t, "y": t}
        for bad in [{"x": t}, {"x": t, "y": self.tensor(3)}]:
            cache.ram = {"bad": bad}
            with self.assertRaises(ValueError):
                cache.activate("bad")
            t.copy_.assert_not_called()
        self.assertIsNone(cache.current)

    def test_failure_after_partial_copy_invalidates_selection(self):
        cache = self.make()
        t = self.tensor()
        cache.current = "old"
        cache.slot = {"w": t}
        t.copy_.side_effect = RuntimeError("GPU")
        cache.ram = {"new": {"w": self.tensor()}}
        with self.assertRaises(RuntimeError):
            cache.activate("new")
        self.assertIsNone(cache.current)

    def test_shared_cpu_modules_are_reused(self):
        core, a, b = [str(i) * 8 + "-aaaa-aaaa-aaaa-aaaaaaaaaaaa" for i in [1, 2, 3]]

        def plan(token):
            return {"stack": {"core": core, "active": {"reply": token}}}

        cache = self.make()
        with (
            patch.object(resident, "validate"),
            patch.object(
                resident,
                "load_adapter",
                side_effect=lambda folder, pin: {"w": self.tensor()},
            ) as load,
        ):
            cache.prepare(plan(a))
            old = cache.ram[core]
            cache.prepare(plan(a))
            cache.prepare(plan(b))
            self.assertIs(cache.ram[core], old)
            self.assertNotIn(a, cache.ram)
            self.assertEqual(load.call_count, 3)
            with self.assertRaises(ValueError):
                cache.prepare(plan("../invalid"))
            load.side_effect = OSError("missing")
            with self.assertRaises(RuntimeError):
                cache.prepare(plan(a))
            self.assertEqual(set(cache.ram), {core, b})
