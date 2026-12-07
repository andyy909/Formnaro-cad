from pathlib import Path
import hashlib, shutil, struct, sys, zipfile

src, dst, instructions, arch = sys.argv[1:]
src, dst = Path(src), Path(dst)
assert src.resolve() != dst.resolve()
arch_code, expected = {
    'arm64': (0x100000c, 'be09892ec4dd8e9b626312a9c2bec483690716dcc2bd2ae102c720ef2426273e'),
    'x64': (0x1000007, '772945611f9cafdc0aca3d53b4335536316aebd0f52a00668a96ba4b117b186d'),
}[arch]
def sha(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()
assert sha(src) == expected
fn = 'schraeggetriebe-6zu1.ocad'
note = Path(instructions).read_bytes().decode('utf-8').replace('\r\n','\n').encode('utf-8')
with zipfile.ZipFile(src) as z:
    names = [n for n in z.namelist() if not n.startswith('__MACOSX/')]
    inner, = [n for n in names if n.endswith('/Formnaro.app/Contents/Resources/examples/'+fn)]
    app, = [n for n in names if n.endswith('/Formnaro.app/Contents/MacOS/Formnaro')]
    fixture = z.read(inner)
    with z.open(app) as image:
        assert struct.unpack('<II', image.read(8)) == (0xfeedfacf, arch_code)
assert hashlib.sha256(fixture).hexdigest() == '0f837d9125550c147ebf90109427cddab03e5bf60e95510ee4bff85c9850de00'
tmp = dst.with_suffix('.partial')
shutil.copyfile(src, tmp)
with zipfile.ZipFile(tmp, 'a') as z:
    for name, data in [('START-HIER-macOS.txt', note), ('TEST/' + fn, fixture)]:
        assert name not in z.NameToInfo
        entry = zipfile.ZipInfo(name, date_time=(2026,12,7,0,0,0))
        entry.create_system = 3
        entry.external_attr = 0o100644 << 16
        z.writestr(entry, data, compress_type=zipfile.ZIP_STORED)
with zipfile.ZipFile(tmp) as z:
    assert z.read('START-HIER-macOS.txt') == note
    assert z.read('TEST/'+fn) == z.read(inner) == fixture
tmp.replace(dst)
digest = sha(dst)
dst.with_suffix('.zip.sha256').write_bytes(f'{digest}  {dst.name}\n'.encode('ascii'))
print(f'{digest}  {dst.name}', flush=True)
