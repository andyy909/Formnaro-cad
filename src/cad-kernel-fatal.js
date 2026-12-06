// A WebAssembly trap or an embind binding failure means the native heap and
// function table can no longer be trusted. Continuing with the same kernel can
// return fabricated geometry or crash a later request, so such failures must
// never be swallowed by a boolean/retry fallback. The worker owns the kernel
// instance and retires it after a fatal reply.
const poisoned = new WeakSet();

export function isCadKernelFatal(error) {
  return (
    error instanceof WebAssembly.RuntimeError ||
    error?.name === 'BindingError' ||
    // Older embind builds surface the same state as a plain error.
    (error instanceof Error && /^(table|memory) (index|access) out of bounds/.test(error.message))
  );
}

export function assertCadKernelUsable(oc) {
  if (!oc || !poisoned.has(oc)) return;
  throw Object.assign(Error('Der CAD-Kern ist nach einem fatalen WebAssembly-Fehler nicht mehr verwendbar.'), {
    code: 'CAD_KERNEL_FATAL',
  });
}

/** Records a native failure. Returns the original error for use in `throw`. */
export function cadKernelFailure(oc, error) {
  if (!isCadKernelFatal(error) || !oc) return error;
  poisoned.add(oc);
  if (!error.code) error.code = 'CAD_KERNEL_FATAL';
  return error;
}

export function isCadKernelPoisoned(oc) {
  return !!oc && poisoned.has(oc);
}

/** Marks a kernel as unusable after an externally classified fatal failure. */
export function poisonCadKernel(oc) {
  if (oc) poisoned.add(oc);
}
