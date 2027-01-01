import unittest
from unittest.mock import patch
from types import SimpleNamespace
import cuda_setup


class CudaSetupTests(unittest.TestCase):
    def probe(self, version=13000, arch=8, memory=6144, count=1, init=0):
        def set_value(pointer, value):
            pointer._obj.value = value
            return 0

        driver = SimpleNamespace(
            cuInit=lambda flags: init,
            cuDriverGetVersion=lambda ptr: set_value(ptr, version),
            cuDeviceGetCount=lambda ptr: set_value(ptr, count),
            cuDeviceGet=lambda ptr, index: set_value(ptr, index),
            cuDeviceGetAttribute=lambda ptr, attr, device: set_value(ptr, arch),
            cuDeviceTotalMem_v2=lambda ptr, device: set_value(ptr, memory * 2**20),
            cuDeviceGetName=lambda buf, size, device: setattr(buf, "value", b"RTX test"),
        )
        with patch.object(cuda_setup.c, "WinDLL", return_value=driver, create=True), patch("builtins.print") as out:
            cuda_setup.detect()
            return out.call_args

    def test_supported(self):
        self.assertEqual(self.probe().args, ("RTX test",))

    def test_not_offered(self):
        for config in (dict(version=12080), dict(version=12999), dict(arch=7), dict(memory=2048), dict(count=0), dict(init=100)):
            with self.subTest(config=config):
                self.assertIsNone(self.probe(**config))

