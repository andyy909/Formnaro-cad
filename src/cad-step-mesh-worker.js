import { loadCadKernel } from './cad-kernel-loader.js';
import { cadDisplayMeshFromBrep } from './cad-native-kernel.js';

// A dedicated one-shot worker. Its private BRep copy may be tessellated
// without changing the model kernel's shape, tolerances or native proofs.
self.onmessage = async ({ data: { brep, quality } }) => {
  try {
    const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
    self.postMessage(cadDisplayMeshFromBrep(oc, brep, quality));
  } catch {
    self.postMessage(null);
  } finally {
    self.close();
  }
};
