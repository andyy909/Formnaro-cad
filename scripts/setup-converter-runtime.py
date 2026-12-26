"""Build the Windows STL converter from the locked Python environment."""
from importlib import metadata
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import json
import re
import shutil
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
CONVERTER = ROOT / "converter"
EXE = "Formnaro-Konverter.exe"
NOTICE = re.compile(r"^(license|licence|copying|notice|copyright|authors)([._-]|$)", re.I)


def collect_licenses(runtime):
    licenses = runtime / "Lizenzen"
    licenses.mkdir()
    packages = {}
    for dist in metadata.distributions():
        name = dist.metadata["Name"]
        key = re.sub(r"[-_.]+", "-", name).lower()
        folder = licenses / key
        folder.mkdir()
        files = []
        for member in dist.files or ():
            if ".." in member.parts or not (NOTICE.match(member.name) or "licenses" in member.parts):
                continue
            source = dist.locate_file(member)
            if source.is_file():
                target = folder / member
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, target)
                files.append(member.as_posix())
        packages[name] = {"version": dist.version, "notices": sorted(files)}
        package_metadata = dist.read_text("METADATA")
        if package_metadata:
            (folder / "METADATA").write_text(package_metadata, encoding="utf-8")
    occt = licenses / "cadquery-ocp"
    for name in ("OCCT-LICENSE_LGPL_21.txt", "OCCT-Exception.txt"):
        shutil.copyfile(ROOT / "licenses" / name, occt / name)
    candidates = (Path(sys.base_prefix) / "LICENSE.txt", Path(sys.base_prefix) / "Lib" / "LICENSE.txt")
    python_license = next((file for file in candidates if file.is_file()), None)
    if python_license is None:
        raise RuntimeError("CPython-Lizenz fehlt in der Installation.")
    shutil.copyfile(python_license, licenses / "Python313-LICENSE.txt")
    (licenses / "pakete.json").write_text(json.dumps(packages, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def smoke_test(runtime, scratch):
    scratch.mkdir()
    shutil.copyfile(CONVERTER / "examples/quader-mit-drei-radien.stl", scratch / "input.stl")
    (scratch / "request.json").write_text(json.dumps({
        "version": 2, "action": "convert",
        "options": {"mode": "auto", "rounds": "keep", "samples": 500},
    }), encoding="utf-8")
    conversion = subprocess.run([str(runtime / EXE), str(scratch)], timeout=90, check=False)
    result_path = scratch / "response.json"
    result = json.loads(result_path.read_text(encoding="utf-8")) if result_path.is_file() else {}
    if conversion.returncode or result.get("ok") is not True:
        raise RuntimeError(f"Konverter-Probelauf fehlgeschlagen ({conversion.returncode}): {result}")
    with (scratch / "result.step").open("rb") as step:
        digest = hashlib.file_digest(step, "sha256").hexdigest()
    if digest != result.get("step_sha256"):
        raise RuntimeError("Konverter-Probelauf meldet einen abweichenden STEP-Hash.")


def main():
    if sys.platform != "win32" or struct.calcsize("P") != 8 or sys.version_info[:3] != (3, 13, 3):
        raise SystemExit("Windows x64 und CPython 3.13.3 erforderlich.")
    pins = json.loads((CONVERTER / "provenance.json").read_text(encoding="utf-8"))
    runtime_directory = pins["runtimeDirectory"]
    if not re.fullmatch(r"runtime-v010(?:-[a-z0-9]+)*", runtime_directory):
        raise SystemExit("Ungültiges Konverter-Laufzeitverzeichnis.")
    destination = CONVERTER / runtime_directory
    if destination.exists():
        raise SystemExit(f"Konverterverzeichnis existiert bereits: {destination}. Für einen Neubau einen frischen Klon verwenden.")
    with TemporaryDirectory(prefix=".converter-source-", dir=CONVERTER) as folder:
        scratch = Path(folder)
        subprocess.run([
            sys.executable, "-I", "-m", "PyInstaller", "--noconfirm",
            "--distpath", str(scratch / "dist"), "--workpath", str(scratch / "build"),
            str(CONVERTER / "Formnaro-Konverter.spec"),
        ], cwd=ROOT, check=True)
        runtime = scratch / "dist" / "Formnaro-Konverter"
        if any(runtime.rglob("_imagingmath*.pyd")):
            raise RuntimeError("Unexpected Pillow ImageMath extension in headless converter.")
        smoke_test(runtime, scratch / "smoke")
        collect_licenses(runtime)
        shutil.copyfile(CONVERTER / "README.md", runtime / "README.md")
        subprocess.run(["node", "scripts/converter-build-manifest.mjs", str(runtime)], cwd=ROOT, check=True)
        runtime.rename(destination)
    print(destination)


if __name__ == "__main__":
    main()
