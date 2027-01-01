import { parentPort, workerData } from 'node:worker_threads';
import { verifySleeve } from './sleeve-geometry.mjs';
import { verifyXY } from './xy-geometry.mjs';
import { verifyTap } from './tap-geometry.mjs';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
parentPort.postMessage(
  workerData.op === 'sleeve'
    ? verifySleeve(oc, workerData)
    : workerData.op === 'tap'
      ? verifyTap(oc, workerData)
      : verifyXY(oc, workerData),
);
