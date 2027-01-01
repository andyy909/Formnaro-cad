"""Probe the Windows driver independently of the bundled CPU-only PyTorch."""
import ctypes as c
import sys
from pathlib import Path


def detect():
    driver = c.WinDLL("nvcuda.dll", winmode=0x800)
    count, device, value = c.c_int(), c.c_int(), c.c_int()
    if driver.cuInit(0) or driver.cuDriverGetVersion(c.byref(value)) or value.value < 13000:
        return
    if driver.cuDeviceGetCount(c.byref(count)):
        return
    for i in range(count.value):
        memory = c.c_size_t()
        name = c.create_string_buffer(256)
        if driver.cuDeviceGet(c.byref(device), i):
            continue
        if driver.cuDeviceGetAttribute(c.byref(value), 75, device) or value.value not in (8, 9, 10, 12):
            continue
        if driver.cuDeviceTotalMem_v2(c.byref(memory), device) or memory.value < 2304 * 2**20:
            continue
        if not driver.cuDeviceGetName(name, len(name), device):
            print(name.value.decode("ascii", "replace"))
            return


def install(wheel, stage):
    import zipfile
    with zipfile.ZipFile(wheel) as archive:
        archive.extractall(stage)
    sys.path.insert(0, stage)
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    import torch
    from hardware import choose_device
    if (torch.__version__ != "2.14.1+cu130" or torch.version.cuda != "13.0"
            or choose_device(torch, "auto", False)[0] != "cuda"):
        raise RuntimeError("CUDA-Test fehlgeschlagen. Grafikspeicher freigeben und erneut versuchen.")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        detect()
    else:
        install(*sys.argv[1:])
