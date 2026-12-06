// GPU flags for launching the packaged app in the macOS test drivers.
//
// The hosted Intel runners have no usable Metal device, so their runs pass
// SwANGLE. A Rosetta run on Apple Silicon must keep the default Metal backend:
// FORMNARO_LAUNCH_ARGS='' removes the flags, any other value replaces them.
export function gpuArguments() {
  return (process.env.FORMNARO_LAUNCH_ARGS
    ?? '--use-angle=swiftshader --enable-unsafe-swiftshader --disable-gpu-sandbox')
    .split(/\s+/)
    .filter(Boolean);
}
