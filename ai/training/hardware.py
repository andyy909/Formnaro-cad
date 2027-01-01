"""Select a working BF16 CUDA device. CPU inference and training use FP32."""


def choose_device(torch, requested, training):
    if requested == "cpu":
        return "cpu", 1
    cuda = torch.cuda
    try:
        count = cuda.device_count() if cuda.is_available() else 0
    except (RuntimeError, OSError, AssertionError):
        return "cpu", 1
    candidates = []
    for index in range(count):
        try:
            cuda.set_device(index)
            if not cuda.is_bf16_supported(including_emulation=False):
                continue
            free = cuda.mem_get_info()[0] // (1024 * 1024)
            # Leave space for the base weights, activations and the CAD viewport.
            if free >= (2304 if training else 1792):
                candidates.append((free, index))
        except (RuntimeError, OSError, AssertionError):
            continue
    for free, index in sorted(candidates, reverse=True):
        try:
            cuda.set_device(index)
            probe = torch.ones((16, 16), dtype=torch.bfloat16, device="cuda")
            if (probe @ probe)[0, 0].item() == 16:
                return "cuda", 8 if free >= 4096 else 4 if free >= 3072 else 1
        except (RuntimeError, OSError, AssertionError):
            continue
    return "cpu", 1


def cuda_failure(exc):
    return any(s in str(exc).lower() for s in (
        "cuda", "cublas", "cudnn", "cusparse", "no kernel image", "nvidia driver"
    ))

