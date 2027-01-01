"""Verify the assembled Windows AI runtime using the bundled interpreter."""
from importlib.metadata import distributions
from pathlib import Path
import json
import re
import sys

root = Path(sys.executable).parent.parent
lib = root / "python/Lib/site-packages"
expected = Path("ai/training/requirements-cpu.txt").read_text("utf8").splitlines()
rows, pins = [], []
for dist in distributions(path=[str(lib)]):
    name = re.sub(r"[-_.]+", "-", dist.metadata["Name"]).lower()
    pin = f"{name}=={dist.version}"
    pins.append(pin)
    notices = sorted(str(f) for f in dist.files or [] if
                     ".dist-info/" in str(f) and f.name.lower().startswith(("license", "copying", "licence", "notice"))
                     and (lib / f).is_file())
    if not notices and pin in {"tokenizers==0.23.3", "kernels==0.19.3"}:
        notices = ["Apache-2.0.txt"]
        assert (lib / notices[0]).is_file()
    if not notices:
        raise ValueError(f"License missing for {pin}")
    rows.append([pin, notices])
if sorted(pins) != sorted(expected):
    raise ValueError(f"Unexpected Python packages: {set(pins) ^ set(expected)}")
for file in ("python/LICENSE.txt", "worker/runner.py", "worker/cuda_setup.py",
             "lab/ai/training/runner.py", "lab/ai/training/hardware.py", "modules.json"):
    assert (root / file).is_file(), file
for file in root.rglob("*"):
    if file.suffix in {".fnpack", ".safetensors"} or file.name.lower() in {"record.json", "ai-bridge.json", "ai-settings.json", "runtime-path.txt",
                             "eigene.json", "model.safetensors", "torch_cuda.dll", "plan.json"}:
        raise ValueError(f"Unexpected private or external asset: {file}")
(root / "licenses.json").write_text(json.dumps(sorted(rows), indent=2), encoding="utf8")
import torch
import transformers
import peft
assert torch.__version__ == "2.14.1+cpu" and torch.version.cuda is None
print(f"Verified {len(pins)} CPU packages, license inventory and training workers")

