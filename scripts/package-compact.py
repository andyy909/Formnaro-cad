"""Create independently installable Windows runtime ZIPs from a verified full package."""
from pathlib import Path
import argparse
import hashlib
import json
import re
import shutil
import zipfile

ROOT = 'Programmdateien/resources/'
ADDONS = {'converter': 'Formnaro-Konverter.exe', 'local-ai': 'modules.json', 'freecad': 'manifest.json'}


def digest(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def describe(file):
    with file.open('rb') as f:
        return dict(name=file.name, bytes=file.stat().st_size, sha256=digest(f))


def write_verified(source, target, entries, extra):
    hashes = {}
    with zipfile.ZipFile(target, 'x', zipfile.ZIP_DEFLATED, compresslevel=6) as out:
        for original, name in entries:
            if not name or name in hashes or name.startswith('/') or '..' in name.split('/') or re.search(r'[\\:]', name):
                raise ValueError(name)
            with source.open(original) as src, out.open(name, 'w') as dst:
                h = hashlib.sha256()
                while buf := src.read(1024 * 1024):
                    h.update(buf)
                    dst.write(buf)
                hashes[name] = h.hexdigest()
        for name, data in extra.items():
            out.writestr(name, data)
            hashes[name] = hashlib.sha256(data).hexdigest()
    with zipfile.ZipFile(target) as z:
        assert len(z.namelist()) == len(hashes)
        for name in z.namelist():
            with z.open(name) as f:
                assert digest(f) == hashes[name], name
    print(target.name, target.stat().st_size, flush=True)
    return hashes


def split(source, dest, tag):
    info = dict(tag=tag, packages={})
    for key, marker in ADDONS.items():
        prefix = ROOT + key + '/'
        source.getinfo(prefix + marker)
        file = dest / f'Formnaro-{tag}-{key}.zip'
        entries = [(p, p[len(prefix):]) for p in source.namelist() if p.startswith(prefix) and not p.endswith('/')]
        hashes = write_verified(source, file, entries, {})
        info['packages'][key] = dict(describe(file), files={name: [source.getinfo(p).file_size, hashes[name]] for p, name in entries})
    info['freecadManifest'] = hashlib.sha256(source.read(ROOT+'freecad/manifest.json')).hexdigest()
    (dest/'compact.json').write_text(json.dumps(info, indent=2), encoding='utf8')


def compact(source, dest, tag, app):
    catalog = json.loads((dest/'compact.json').read_bytes())
    assert catalog['tag'] == tag
    for package in catalog['packages'].values():
        assert describe(dest/package['name']) == {k: package[k] for k in ('name', 'bytes', 'sha256')}
        assert package['files']
    prefix = tuple(ROOT + key + '/' for key in ADDONS)
    readme = f"""Formnaro {tag} Kompakt · Windows x64

ZIP vollständig in einen beschreibbaren Ordner entpacken und „Formnaro starten“ öffnen.
CAD-Kern und Python für Skripte sind enthalten. Die Schaltfläche „Zusatzpakete“ in den
KI-Einstellungen bietet FreeCAD, STL-Konverter und lokales KI-Labor separat an.
Beim Aufruf eines Werkzeugs kann auch ein bereits vorhandenes passendes ZIP gewählt werden.
Qwen, CAD-Module, CUDA und Beispiele sind weitere optionale Downloads.
Die FreeCAD-Quellen werden separat bereitgestellt.

Extract the entire archive to a writable folder and open “Formnaro starten”.
Use AI settings to install optional packages from a download or a matching local ZIP.
"""
    entries = [(p,p) for p in source.namelist() if not p.startswith(prefix) and p not in
               (ROOT+'app.asar', 'LIES-MICH-ZUERST.txt') and not p.endswith('/')]
    write_verified(source, dest/f'Formnaro-{tag}-Kompakt-Windows.zip', entries,
                   {ROOT+'app.asar':app.read_bytes(), 'LIES-MICH-ZUERST.txt':readme.encode('utf8'),
                    'Programmdateien/Daten/':b'', 'Programmdateien/Projekte/':b''})


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('archive', type=Path)
    parser.add_argument('dest', type=Path)
    parser.add_argument('tag')
    parser.add_argument('--app', type=Path)
    args = parser.parse_args()
    if not re.fullmatch(r'v\d+\.\d+\.\d+-r\d+', args.tag):
        parser.error('Invalid tag')
    args.dest.mkdir(exist_ok=True, parents=True)
    with zipfile.ZipFile(args.archive) as source:
        if args.app:
            compact(source, args.dest, args.tag, args.app)
        else:
            split(source, args.dest, args.tag)
