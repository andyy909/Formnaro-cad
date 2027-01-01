import { parentPort, workerData } from 'node:worker_threads';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { exercise } from './workshop.mjs';
const kernel = await loadCadKernel({ print() {}, printErr() {} });
try {
  parentPort.postMessage(exercise(kernel, workerData));
} catch (e) {
  parentPort.postMessage({ kind: 'Abgelehnt', message: e.message });
}
