"""Check the AI delivered in the actual Windows ZIP, independently of staging."""
from pathlib import Path
import hashlib
import json
import sys
import zipfile


def verify(archive):
    base = "Programmdateien/resources/local-ai/"
    root = Path("packaging/ai-modules")
    manifest = json.loads((root / "modules.json").read_bytes())
    ids = set(manifest["hashes"])
    assert len(ids) == 16
    with zipfile.ZipFile(archive) as z:
        names = {name[len(base):] for name in z.namelist() if name.startswith(base)}
        assert not any(n.startswith("modules/") for n in names)
        assert not any(n.startswith("python/Lib/site-packages/torch/lib/") and n.lower().endswith(".lib")
                       for n in names)
        assert not any(n.endswith((".fnpack", ".safetensors")) for n in z.namelist())
        for name in ("worker/cuda_setup.py", "worker/runner.py", "worker/release_guard.py",
                     "lab/ai/training/runner.py", "lab/ai/training/release_guard.py",
                     "python/python.exe", "python/LICENSE.txt", "python/Lib/site-packages/torch/lib/torch_cpu.dll"):
            assert z.getinfo(base + name).file_size > 0, name
        assert json.loads(z.read(base + "modules.json")) == manifest
        pins = json.loads(z.read(base + "release-files.json"))
        assert pins["model"] == {f["name"]: f["sha256"] for f in
                                  json.loads(Path("backend/local-ai-files.json").read_bytes())}
        assert pins["adapters"] == {k: v["sha256"] for k, v in manifest["files"].items()}
        deps = json.loads(z.read(base + "licenses.json"))
        assert {p for p, _ in deps} == set(Path("ai/training/requirements-cpu.txt").read_text().splitlines())
        for _, paths in deps:
            assert paths and all("python/Lib/site-packages/" + p in names for p in paths)
        forbidden = {"model.safetensors", "torch_cuda.dll", "runtime-path.txt", "record.json",
                     "ai-settings.json", "ai-bridge.json", "eigene.json", "plan.json"}
        assert not {Path(name).name.lower() for name in z.namelist()} & forbidden
    print(f"{archive.name}: checked 16 adapter pins and absence of bundled examples and weights, training, CPU runtime and {len(deps)} package notices")


if __name__ == "__main__":
    if len(sys.argv) > 1:
        archive = Path(sys.argv[1])
    else:
        archive, = Path("output").glob("Formnaro-v*/Formnaro-*-Windows.zip")
    verify(archive)

