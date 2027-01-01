import { parentPort, workerData } from 'node:worker_threads';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { inspectPart, answerText } from './survey.mjs';

import { inspectDatum, datumAnswer } from './datum.mjs';
const oc = await loadCadKernel({ print() {}, printErr() {} });
const inspect = workerData.datum ? inspectDatum : inspectPart;
const result = await inspect(
  oc,
  workerData,
  (prompt) =>
    new Promise((resolve, reject) => {
      parentPort.once('message', (v) => (v.error ? reject(Error(v.error)) : resolve(v.raw)));
      parentPort.postMessage({ prompt });
    }),
);
if (!result.trace.length) throw Error(result.message);
parentPort.postMessage({
  answer: workerData.datum ? datumAnswer(result) : answerText(result),
  drawing: result.part?.holes ? { part: result.part, selected: result.selected, changed: result.values.changed } : null,
});
