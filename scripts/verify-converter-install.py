#!/usr/bin/env python3
"""Prove that the frozen converter environment is native and usable."""
from __future__ import annotations

import argparse
import importlib.metadata
import json
import platform
import sys

import cadquery
import llvmlite
import nlopt
import numba
import numpy
import OCP
import scipy
from OCP.BRepPrimAPI import BRepPrimAPI_MakeBox

parser = argparse.ArgumentParser()
parser.add_argument("--arch", choices=["x86_64", "arm64"], default="x86_64")
args = parser.parse_args()

base = {"cadquery": "2.8.0", "cadquery-ocp": "7.9.3.1.1"}
intel = {
    "numpy": "2.2.6",
    "scipy": "1.15.3",
    "numba": "0.61.2",
    "llvmlite": "0.44.0",
    "nlopt": "2.9.1",
}
expected = {**base, **(intel if args.arch == "x86_64" else {})}
actual = {
    "numpy": numpy.__version__,
    "scipy": scipy.__version__,
    "numba": numba.__version__,
    "llvmlite": llvmlite.__version__,
    "nlopt": nlopt.__version__,
    "cadquery": cadquery.__version__,
    "cadquery-ocp": importlib.metadata.version("cadquery-ocp"),
    "OCP": OCP.__version__,
}
errors = []
if platform.machine() != args.arch:
    errors.append(f"interpreter architecture is {platform.machine()}, expected {args.arch}")
for name, version in expected.items():
    if actual[name] != version:
        errors.append(f"{name} is {actual[name]}, expected {version}")
box = BRepPrimAPI_MakeBox(10, 20, 30).Shape()
box_valid = cadquery.Shape.cast(box).isValid()
if not box_valid:
    errors.append("native OCP box is invalid")
report = {
    "ok": not errors,
    "python": sys.version.split()[0],
    "machine": platform.machine(),
    "versions": actual,
    "nativeOcpBox": {"valid": box_valid},
    "errors": errors,
}
print(json.dumps(report, indent=2))
if errors:
    raise SystemExit(1)
