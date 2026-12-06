#!/usr/bin/env python3
"""Import a STEP file with CadQuery/OCP and report its native topology."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import cadquery

if len(sys.argv) != 2:
    raise SystemExit("Usage: verify-step-import.py <file.step>")
path = Path(sys.argv[1])
shape = cadquery.importers.importStep(str(path)).val()
solids = list(shape.Solids())
report = {
    "file": str(path),
    "bytes": path.stat().st_size,
    "valid": bool(shape.isValid()),
    "solids": len(solids),
    "closed": all(shell.Closed() and shell.isValid() for shell in shape.Shells()),
    "shellsClosed": all(shell.Closed() and shell.isValid() for shell in shape.Shells()),
    "volumeMm3": float(shape.Volume()),
    "faces": len(shape.Faces()),
}
print(json.dumps(report, indent=2))
if not (report["valid"] and report["closed"] and report["shellsClosed"] and report["solids"]):
    raise SystemExit(1)
