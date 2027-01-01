import hashlib
import json
from pathlib import Path
import tempfile
import unittest
from release_guard import check_release, check_adapter


class ReleaseGuardTest(unittest.TestCase):
    def test_tamper(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            modules, base = root / "modules", root / "model"
            modules.mkdir()
            base.mkdir()
            digest = hashlib.sha256(b"{}").hexdigest()
            config = base / "config.json"
            config.write_bytes(b"{}")
            adapter = modules / "adapter_config.json"
            adapter.write_bytes(b"{}")
            (root / "release-files.json").write_text(json.dumps({
                "model": {config.name: digest}, "adapters": {adapter.name: digest}
            }))
            check_release(base, modules, root / "release-files.json")
            for path in (config, adapter, base / "adapter_config.json"):
                path.write_bytes(b"[]")
                with self.assertRaises(ValueError):
                    check_release(base, modules, root / "release-files.json")
                if path.parent == base and path != config:
                    path.unlink()
                else:
                    path.write_bytes(b"{}")
            adapter.write_text('{"peft_type":"LORA"}')
            (modules / "adapter_model.bin").touch()
            with self.assertRaises(ValueError):
                check_adapter(modules)

