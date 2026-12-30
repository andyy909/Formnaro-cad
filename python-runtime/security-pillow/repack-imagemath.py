"""Repackage the audited baseline wheel with the separately built WASM module."""
import base64
import hashlib
import sys
import zipfile
from pathlib import Path

base, module, output = map(Path, sys.argv[1:])
extension = "PIL/_imagingmath.cpython-314-wasm32-emscripten.so"
record = "pillow-13.0.0.dist-info/RECORD"
if hashlib.sha256(base.read_bytes()).hexdigest() != "c045e1d6d8732aad11eeaf8307b8195a5a63eef542bed93c2ef0c72de30df2c2":
    raise ValueError("Expected the pinned Formnaro 0.172.0-r9 Pillow wheel")
data = module.read_bytes()
digest = base64.urlsafe_b64encode(hashlib.sha256(data).digest()).rstrip(b"=")
with zipfile.ZipFile(base) as src, zipfile.ZipFile(output, "x") as dst:
    rows = src.read(record).splitlines(keepends=True)
    index, = [i for i, row in enumerate(rows) if row.startswith(extension.encode() + b",")]
    rows[index] = extension.encode() + b",sha256=" + digest + b"," + str(len(data)).encode() + b"\n"
    changes = {extension: data, record: b"".join(rows)}
    for entry in src.infolist():
        content = changes.pop(entry.filename) if entry.filename in changes else src.read(entry)
        dst.writestr(entry, content)
    if changes:
        raise ValueError("Incomplete wheel")
print(hashlib.sha256(output.read_bytes()).hexdigest(), output)
