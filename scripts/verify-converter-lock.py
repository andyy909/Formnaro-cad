#!/usr/bin/env python3
"""Check the Intel macOS converter resolution without changing the lock file.

The converter lock is universal: the five Intel-only pins are selected through
platform markers and must not alter any package version used by another
platform.  This check uses uv's frozen dry run for macOS x86_64/Python 3.13,
compares every other lock entry with the r3 baseline, and confirms that every
resolved package has a compatible macOS x86_64 wheel.
"""
from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tomllib
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CONVERTER = ROOT / "converter"
PINS = {
    "numba": "0.61.2",
    "llvmlite": "0.44.0",
    "nlopt": "2.9.1",
    "numpy": "2.2.6",
    "scipy": "1.15.3",
}
PROJECT = "stl-to-step-local"
EXPECTED_PACKAGES = 59


def fail(messages: list[str]) -> None:
    for message in messages:
        print("FAIL " + message)
    raise SystemExit(1)


def wheel_is_intel_macos_cp313(filename: str) -> bool:
    if not filename.endswith(".whl"):
        return False
    stem = filename[:-4]
    parts = stem.split("-")
    if len(parts) < 5:
        return False
    python_tag, abi_tag, platform_tag = parts[-3], parts[-2], parts[-1]
    abi_ok = abi_tag in {"none", "abi3", "cp313"}
    python_ok = python_tag in {"cp313", "py3", "py2.py3"} or (
        abi_tag == "abi3" and bool(re.match(r"^cp3\d+$", python_tag))
    )
    platform_ok = platform_tag == "any" or any(
        part.startswith("macosx_")
        and (part.endswith("_x86_64") or part.endswith("_intel") or part.endswith("_universal2"))
        for part in platform_tag.split(".")
    )
    return python_ok and abi_ok and platform_ok


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--uv", default="uv", help="uv executable")
    parser.add_argument("--report", type=Path, help="write the JSON report here")
    args = parser.parse_args()

    lock = tomllib.loads((CONVERTER / "uv.lock").read_text(encoding="utf-8"))
    baseline = json.loads((CONVERTER / "uv-lock-baseline.json").read_text(encoding="utf-8"))
    pyproject = tomllib.loads((CONVERTER / "pyproject.toml").read_text(encoding="utf-8"))
    failures: list[str] = []

    declared = "\n".join(pyproject["project"]["dependencies"])
    for name, version in PINS.items():
        marker = f"{name}=={version}; sys_platform == 'darwin' and platform_machine == 'x86_64'"
        if marker not in declared:
            failures.append(f"pyproject is missing the Intel marker for {name}=={version}")

    dry = subprocess.run(
        [args.uv, "sync", "--frozen", "--dry-run", "--python-platform", "x86_64-apple-darwin",
         "--python", "3.13", "--extra", "dev"],
        cwd=CONVERTER, text=True, capture_output=True, check=False,
    )
    if dry.returncode != 0:
        fail([f"uv frozen dry run failed: {(dry.stderr or dry.stdout).strip()}"])
    resolved: dict[str, str] = {}
    for line in (dry.stdout + "\n" + dry.stderr).splitlines():
        match = re.match(r"^\s*\+\s+([A-Za-z0-9_.-]+)==([^\s]+)\s*$", line)
        if match and match.group(1) != PROJECT:
            resolved[match.group(1)] = match.group(2)
    if len(resolved) != EXPECTED_PACKAGES:
        failures.append(
            f"Intel macOS resolution has {len(resolved)} packages, expected {EXPECTED_PACKAGES}"
        )
    for name, version in PINS.items():
        if resolved.get(name) != version:
            failures.append(f"Intel resolution uses {name} {resolved.get(name)}, expected {version}")
    for name in ("cadquery", "cadquery-ocp"):
        expected = "2.8.0" if name == "cadquery" else "7.9.3.1.1"
        if resolved.get(name) != expected:
            failures.append(f"Intel resolution uses {name} {resolved.get(name)}, expected {expected}")

    versions: dict[str, set[str]] = {}
    wheels: dict[tuple[str, str], list[str]] = {}
    for package in lock["package"]:
        versions.setdefault(package["name"], set()).add(package["version"])
        wheels[(package["name"], package["version"])] = [
            row["url"].rsplit("/", 1)[-1] for row in package.get("wheels", [])
        ]

    for name, old_versions in baseline.items():
        current = versions.get(name, set())
        missing = sorted(set(old_versions) - current)
        if missing:
            failures.append(f"non-Intel lock entry disappeared: {name} {', '.join(missing)}")
        extras = sorted(current - set(old_versions))
        allowed = {PINS[name]} if name in PINS else set()
        unexpected = [version for version in extras if version not in allowed]
        if unexpected:
            failures.append(
                f"unexpected version change for another platform: {name} {', '.join(unexpected)}"
            )

    missing_wheels: list[str] = []
    for name, version in sorted(resolved.items()):
        candidates = wheels.get((name, version), [])
        if not any(wheel_is_intel_macos_cp313(name_) for name_ in candidates):
            missing_wheels.append(f"{name}=={version}")
    if missing_wheels:
        failures.append(
            "no cp313 macOS x86_64/universal2 wheel for: " + ", ".join(missing_wheels)
        )

    report = {
        "ok": not failures,
        "expectedPackages": EXPECTED_PACKAGES,
        "resolvedPackages": len(resolved),
        "pins": PINS,
        "cadquery": resolved.get("cadquery"),
        "cadqueryOcp": resolved.get("cadquery-ocp"),
        "baselinePackages": len(baseline),
        "baselineVersionsPreserved": all(
            set(old) <= versions.get(name, set()) for name, old in baseline.items()
        ),
        "wheelsPresent": len(resolved) - len(missing_wheels),
        "resolved": dict(sorted(resolved.items())),
        "failures": failures,
    }
    text = json.dumps(report, indent=2, ensure_ascii=False) + "\n"
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(text, encoding="utf-8")
    print(text)
    if failures:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
