"""Run with the patched FreeCAD interpreter and the bundled Pyodide wheel."""
from base64 import urlsafe_b64encode
from hashlib import sha256
from io import BytesIO
from pathlib import Path
import PIL
from PIL import Image, ImageMath, _imagingmath

# Check the actual binary before exercising the upstream regression case.
expected = {
    "12.0.0": "5f92bf413b9b8b01c698cb7dcb36ed7206e931314630e9407f4613be069ca845",
    "13.0.0": "ba860ce2af2915aad73d5cdc811429e46fe944ae6d3110c95569d620d3e96e89",
}
extension = Path(_imagingmath.__file__)
if sha256(extension.read_bytes()).hexdigest() != expected[PIL.__version__]:
    raise RuntimeError(f"Unexpected Pillow ImageMath binary: {extension}")

if PIL.__version__ == "12.0.0":
    record = extension.parents[1] / "pillow-12.0.0.dist-info" / "RECORD"
    digest = urlsafe_b64encode(bytes.fromhex(expected[PIL.__version__])).decode().rstrip("=")
    rows = [r for r in record.read_text().splitlines() if r.startswith(f"PIL/{extension.name},")]
    assert rows == [f"PIL/{extension.name},sha256={digest},{extension.stat().st_size}"]

# Pillow #10641 plus ordinary negative operands and zero divisors.
a = Image.new("I", (5, 1))
b = Image.new("I", a.size)
a.putdata([-(2**31), -7, 7, 9, 3])
b.putdata([-1, 3, -3, 0, -1])
quotient = ImageMath.lambda_eval(lambda x: x["a"] / x["b"], a=a, b=b)
remainder = ImageMath.lambda_eval(lambda x: x["a"] % x["b"], a=a, b=b)
assert [quotient.getpixel((i, 0)) for i in range(5)] == [-(2**31), -2, -2, 0, -3]
assert [remainder.getpixel((i, 0)) for i in range(5)] == [0, -1, 1, 0, 0]
for fmt in ("PNG", "JPEG", "WEBP", "TIFF"):
    stream = BytesIO()
    Image.new("RGB", (8, 6), (50, 100, 150)).save(stream, format=fmt)
    with Image.open(stream) as decoded:
        decoded.load()
        assert decoded.size == (8, 6) and decoded.mode == "RGB"
print("Pillow", PIL.__version__, extension, "ImageMath and image codecs OK")
