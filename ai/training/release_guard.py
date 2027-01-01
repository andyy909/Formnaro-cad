"""Only read the fixed Qwen release and local safetensors in portable mode."""
import hashlib
import json
from pathlib import Path


def check_release(base, modules, manifest):
    expected = json.loads(manifest.read_text("utf8"))
    names = {p.name for p in base.iterdir() if not p.name.endswith(".part")}
    if names != set(expected["model"]):
        raise ValueError("Unerwartete Dateien im Qwen-Modellordner.")
    for root, group in [(base, "model"), (modules, "adapters")]:
        for name, digest in expected[group].items():
            file = root / name
            if file.is_symlink() or not file.is_file():
                raise ValueError("Ungültige KI-Datei: " + name)
            with file.open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != digest:
                    raise ValueError("Prüfsumme der KI-Datei stimmt nicht: " + name)


def check_adapter(folder):
    config = folder / "adapter_config.json"
    weights = folder / "adapter_model.safetensors"
    if (not weights.is_file() or weights.is_symlink() or config.is_symlink()
            or json.loads(config.read_text("utf8")).get("peft_type") != "LORA"):
        raise ValueError("Lokaler LoRA-Adapter fehlt oder ist ungültig.")

