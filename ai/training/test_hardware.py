import unittest
from unittest.mock import Mock
from hardware import choose_device, cuda_failure


class DeviceTests(unittest.TestCase):
    def make(self, memory=5000):
        torch = Mock()
        cuda = torch.cuda
        cuda.device_count.return_value = 1
        cuda.mem_get_info.return_value = (memory * 1024**2, 0)
        class Probe:
            def __matmul__(self, _):
                return {(0, 0): Mock(item=lambda: 16)}
        torch.ones.return_value = Probe()
        return torch

    def test_auto_or_force_cpu(self):
        torch = self.make()
        self.assertEqual(choose_device(torch, "cpu", True), ("cpu", 1))
        torch.cuda.is_available.assert_not_called()
        self.assertEqual(choose_device(torch, "auto", True), ("cuda", 8))
        torch.cuda.is_available.return_value = False
        self.assertEqual(choose_device(torch, "auto", False), ("cpu", 1))

    def test_probe_and_driver(self):
        torch = self.make()
        torch.cuda.is_bf16_supported.return_value = False
        self.assertEqual(choose_device(torch, "auto", True), ("cpu", 1))
        torch.cuda.is_bf16_supported.return_value = True
        torch.ones.side_effect = RuntimeError("CUDA error")
        self.assertEqual(choose_device(torch, "auto", False), ("cpu", 1))
        torch.cuda.is_available.side_effect = OSError("driver")
        self.assertEqual(choose_device(torch, "auto", True), ("cpu", 1))

    def test_memory(self):
        self.assertEqual(choose_device(self.make(2000), "auto", True), ("cpu", 1))
        self.assertEqual(choose_device(self.make(3200), "auto", True), ("cuda", 4))
        self.assertEqual(choose_device(self.make(1400), "auto", False), ("cpu", 1))

    def test_multiple_devices(self):
        torch = self.make()
        torch.cuda.device_count.return_value = 2
        torch.cuda.mem_get_info.side_effect = [(3100 * 1024**2, 0),(5000 * 1024**2, 0)]
        self.assertEqual(choose_device(torch, "auto", True), ("cuda", 8))
        torch.cuda.set_device.assert_called_with(1)

    def test_retry_only_for_gpu_errors(self):
        self.assertTrue(cuda_failure(RuntimeError("CUDA out of memory")))
        self.assertFalse(cuda_failure(RuntimeError("Modul fehlt")))

