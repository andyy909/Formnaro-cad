import { Worker } from 'node:worker_threads';
import { createCadController } from '../../src/cad-controller.js';

export function controller() {
  const native = new Worker(new URL('./cad-node-worker.mjs', import.meta.url));
  const adapter = {
    postMessage: (data) => native.postMessage(data),
    terminate: () => native.terminate(),
  };
  native.on('message', data => adapter.onmessage?.({ data }));
  native.on('error', error => adapter.onerror?.(error));
  return createCadController({ createWorker: () => adapter });
}

export const runtime = () => ({ signal: new AbortController().signal, createController: controller });
