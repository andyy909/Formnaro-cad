#!/usr/bin/env python3
"""Collects the license files of the installed converter dependencies.

The macOS PyInstaller build runs in a fresh virtual environment, so the
Windows-generated Lizenzen folder is not available. Walk the installed
distribution metadata and copy every bundled license/notice text into
<output>/<distribution>/ plus a machine-readable summary.
"""
import importlib.metadata as metadata
import json
import pathlib
import re
import shutil
import sys

if len(sys.argv) != 2:
    raise SystemExit('Usage: python collect-licenses.py <output-dir>')
output = pathlib.Path(sys.argv[1])
output.mkdir(parents=True, exist_ok=True)
name_pattern = re.compile(r'(^|/)(LICEN[CS]E|COPYING|NOTICE|COPYRIGHT)([./_-]|$)', re.IGNORECASE)
summary = []
for dist in metadata.distributions():
    name = (dist.metadata.get('Name') or '').strip()
    if not name:
        continue
    slug = re.sub(r'[^A-Za-z0-9._-]+', '_', name)
    target = output / slug
    copied = []
    for file in dist.files or []:
        text = str(file)
        if text.startswith('..') or name_pattern.search(text) is None:
            continue
        source = dist.locate_file(file)
        try:
            if not source.is_file() or source.stat().st_size > 5 * 1024 * 1024:
                continue
        except OSError:
            continue
        destination = target / pathlib.PurePosixPath(text)
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, destination)
        copied.append(text)
    if copied:
        (target / 'DISTRIBUTION.json').write_text(json.dumps({
            'name': name,
            'version': dist.version,
            'license': dist.metadata.get('License') or dist.metadata.get('License-Expression'),
            'files': sorted(copied),
        }, indent=2) + '\n', encoding='utf-8')
    summary.append({'name': name, 'version': dist.version, 'files': len(copied)})
(output / 'INSTALLIERTE-PAKETE.json').write_text(
    json.dumps({'distributions': sorted(summary, key=lambda row: row['name'].lower())}, indent=2) + '\n',
    encoding='utf-8',
)
print(json.dumps({'ok': True, 'output': str(output), 'distributions': len(summary)}, ensure_ascii=False))
