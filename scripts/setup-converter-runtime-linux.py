"""Build the native Linux STL converter from the locked Python environment."""
from importlib import metadata
from pathlib import Path
from tempfile import TemporaryDirectory
import hashlib
import json
import os
import re
import shutil
import struct
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
CONVERTER = ROOT / "converter"
EXE = "Formnaro-Konverter"
DESTINATION = CONVERTER / "runtime-v010-linux"
NOTICE = re.compile(r"^(license|licence|copying|notice|copyright|authors)([._-]|$)", re.I)


def copy_license_files(runtime):
    licenses = runtime / "Lizenzen"
    licenses.mkdir()
    packages = []
    for dist in sorted(metadata.distributions(), key=lambda item: (item.metadata["Name"] or "").lower()):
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
        package_metadata = dist.read_text("METADATA")
        if package_metadata:
            (folder / "METADATA").write_text(package_metadata, encoding="utf-8")
        packages.append({
            "name": name,
            "version": dist.version,
            "license_expression": dist.metadata.get("License-Expression"),
            "license_files": sorted(files),
            "project_urls": sorted(f"{entry[0]}, {entry[1]}" for entry in (dist.metadata.get_all("Project-URL") or [])),
        })
    occt = licenses / "cadquery-ocp"
    for name in ("OCCT-LICENSE_LGPL_21.txt", "OCCT-Exception.txt"):
        shutil.copyfile(ROOT / "licenses" / name, occt / name)
    candidates = (Path(sys.base_prefix) / "LICENSE.txt", Path(sys.prefix) / "LICENSE.txt",
                  Path("/usr/lib") / f"python{sys.version_info.major}.{sys.version_info.minor}" / "LICENSE.txt")
    python_license = next((file for file in candidates if file.is_file()), None)
    if python_license is None:
        raise RuntimeError("CPython-Lizenz fehlt in der Installation.")
    shutil.copyfile(python_license, licenses / f"Python{sys.version_info.major}{sys.version_info.minor}-LICENSE.txt")
    (licenses / "pakete.json").write_text(json.dumps(packages, indent=2, sort_keys=True) + "\n", encoding="utf-8")


def smoke_test(runtime, scratch):
    scratch.mkdir()
    shutil.copyfile(CONVERTER / "examples/quader-mit-drei-radien.stl", scratch / "input.stl")
    (scratch / "request.json").write_text(json.dumps({
        "version": 2, "action": "convert",
        "options": {"mode": "auto", "rounds": "keep", "samples": 500},
    }), encoding="utf-8")
    conversion = subprocess.run([str(runtime / EXE), str(scratch)], timeout=120, check=False)
    result_path = scratch / "response.json"
    result = json.loads(result_path.read_text(encoding="utf-8")) if result_path.is_file() else {}
    if conversion.returncode or result.get("ok") is not True:
        raise RuntimeError(f"Konverter-Probelauf fehlgeschlagen ({conversion.returncode}): {result}")
    with (scratch / "result.step").open("rb") as step:
        digest = hashlib.file_digest(step, "sha256").hexdigest()
    if digest != result.get("step_sha256"):
        raise RuntimeError("Konverter-Probelauf meldet einen abweichenden STEP-Hash.")


def main():
    if sys.platform != "linux" or struct.calcsize("P") != 8:
        raise SystemExit("Linux x64 erforderlich.")
    if not (3, 11) <= sys.version_info[:2] < (3, 14):
        raise SystemExit("Python 3.11 bis 3.13 erforderlich.")
    if DESTINATION.exists() or DESTINATION.is_symlink():
        raise SystemExit(f"Konverterverzeichnis existiert bereits: {DESTINATION}. Für einen Neubau einen frischen Klon verwenden.")
    output_root = DESTINATION
    try:
        output_root.resolve().relative_to(ROOT.resolve())
    except ValueError:
        raise SystemExit("Konverterziel muss im Quellbaum liegen.")
    with TemporaryDirectory(prefix=".converter-source-linux-", dir=CONVERTER) as folder:
        scratch = Path(folder)
        environment = dict(os.environ)
        environment["PYTHONDONTWRITEBYTECODE"] = "1"
        environment["PYTHONPATH"] = os.pathsep.join((str(CONVERTER), str(CONVERTER / "headless-vtk")))
        subprocess.run([
            sys.executable, "-m", "PyInstaller", "--noconfirm", "--clean",
            "--distpath", str(scratch / "dist"), "--workpath", str(scratch / "build"),
            str(CONVERTER / "Formnaro-Konverter-linux.spec"),
        ], cwd=ROOT, env=environment, check=True)
        runtime = scratch / "dist" / "Formnaro-Konverter"
        smoke_test(runtime, scratch / "smoke")
        copy_license_files(runtime)
        shutil.copyfile(CONVERTER / "README.md", runtime / "README.md")
        shutil.copytree(CONVERTER / "examples", runtime / "examples")
        subprocess.run(["node", "scripts/converter-build-manifest-linux.mjs", str(runtime)], cwd=ROOT, check=True)
        runtime.rename(DESTINATION)
    print(DESTINATION)


if __name__ == "__main__":
    main()
