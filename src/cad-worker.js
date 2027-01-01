import { loadCadKernel } from './cad-kernel-loader.js';
import { createCadWorkerRuntime } from './cad-worker-runtime.js';
const runtime = createCadWorkerRuntime({
  createKernel: () => loadCadKernel({ print: () => {}, printErr: () => {} }),
  createStepWorker: () => new Worker(new URL('./cad-step-mesh-worker.js', import.meta.url), { type: 'module' }),
  postMessage: (data) => self.postMessage(data),
});
self.onmessage = (event) => runtime.receive(event.data);
