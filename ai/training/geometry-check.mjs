import { parentPort } from 'node:worker_threads';
import { verifySleeve } from './sleeve-geometry.mjs';
import { verifyXY } from './xy-geometry.mjs';
import { verifyTap } from './tap-geometry.mjs';
import { verifyThread } from './thread-geometry.mjs';
import { verifyBore } from './drill-geometry.mjs';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../../src/cad-recipes.js';
import { validateCadSolid } from '../../src/cad-native-kernel.js';
const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
function check(c) {
  if (c.op === 'sleeve') return verifySleeve(oc, c);
  if (c.op === 'pilot' || c.op === 'bore') return verifyXY(oc, c);
  if (c.op === 'tap') return verifyTap(oc, c);
  if (c.op === 'thread') return verifyThread(oc, c);
  if (c.op === 'drill') return verifyBore(oc, c);
  const { size, type } = c,
    shape = buildCadRecipe(oc, { type, size });
  try {
    const { solids, bounds, volume } = validateCadSolid(oc, shape);
    const target = size.reduce((n, x) => n * x, 1) * { box: 1, sphere: Math.PI / 6, cylinder: Math.PI / 4 }[type];
    const valid =
      solids === 1 &&
      Math.abs(volume - target) < target * 1e-5 &&
      size.every((n, i) => Math.abs(n - bounds.size[i]) < 1e-4);
    return { valid, size: bounds.size, volume };
  } finally {
    shape.delete();
  }
}
parentPort.on('message', (c) => {
  if (c === null) parentPort.close();
  else parentPort.postMessage(check(c));
});
