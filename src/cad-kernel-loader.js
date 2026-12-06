import integrity from '../cad-kernel-build/runtime/integrity.json' with { type: 'json' };
// One native kernel shared by test threads and the dedicated CAD Worker.
import initialize from '../cad-kernel-build/runtime/formnaro_cad.js';
import { cadNativeCapabilities } from './cad-native-kernel.js';
import { cadKernelFailure, isCadKernelPoisoned } from './cad-kernel-fatal.js';
import { installCadMemoryGuard } from './cad-memory-guard.js';
const wasmUrl = new URL('../cad-kernel-build/runtime/formnaro_cad.wasm', import.meta.url);
// After a native trap the heap and function table are damaged. Running native
// destructors during cleanup traps again and replaces the original error, so a
// poisoned kernel leaks its handles until the worker that owns it retires.
function keepDamagedHeapUntouched(oc) {
  const handle = Object.getPrototypeOf(oc.TopoDS_Shape.prototype),
    release = handle.delete;
  handle.delete = function () {
    if (isCadKernelPoisoned(oc)) return;
    return release.call(this);
  };
}
// Deleting a boolean builder handle does not free its native intersection data; only
// Clear() does. Without it every boolean keeps its whole working set reserved until
// the worker retires. The result shape is an own handle and survives Clear().
function releaseBooleansOnDelete(oc) {
  const prototype = oc.BRepAlgoAPI_Algo.prototype,
    release = prototype.delete;
  prototype.delete = function () {
    if (this.isDeleted() || isCadKernelPoisoned(oc)) return release.call(this);
    try {
      this.Clear();
    } catch (error) {
      throw cadKernelFailure(oc, error);
    } finally {
      release.call(this);
    }
  };
}
export async function loadCadKernel(options = {}) {
  const oc = await initialize({
    ...options,
    locateFile: (name) => (name.endsWith('.wasm') ? wasmUrl.href : new URL(name, import.meta.url).href),
  });
  oc.formnaroRuntimeVersion =
    integrity.files['formnaro_cad.js'].sha256 + ':' + integrity.files['formnaro_cad.wasm'].sha256;
  keepDamagedHeapUntouched(oc);
  releaseBooleansOnDelete(oc);
  installCadMemoryGuard(oc);
  const capabilities = cadNativeCapabilities(oc);
  for (const name of [
    'stepAssembly',
    'exactBounds',
    'generalAffine',
    'rayHits',
    'directWriteNoTriangles',
    'solidPointClassification',
    'doubleExportMesh',
    'displayFaceMapping',
  ])
    if (!capabilities[name]) throw Error(`Der gemeinsame CAD-Kern besitzt die notwendige Schnittstelle ${name} nicht.`);
  return oc;
}
export default loadCadKernel;
