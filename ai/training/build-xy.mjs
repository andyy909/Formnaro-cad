import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../../src/cad-recipes.js';
import { cadBoolean, transformCad, writeValidatedCadBrep } from '../../src/cad-native-kernel.js';
import { writeFileSync } from 'node:fs';
const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
const make = (type, size, x, y) => {
  const shape = buildCadRecipe(oc, { type, size });
  try {
    return transformCad(oc, shape, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 5, 1]);
  } finally {
    shape.delete();
  }
};
let part = make('box', [80, 60, 10], 40, 30);
try {
  for (const [x, y, d] of [
    [16, 15, 5],
    [64, 15, 6.8],
    [16, 45, 8.5],
    [64, 45, 6],
  ]) {
    const drill = make('cylinder', [d, d, 12], x, y);
    try {
      const result = cadBoolean(oc, 'difference', part, drill);
      part.delete();
      part = result;
    } finally {
      drill.delete();
    }
  }
  writeFileSync(
    new URL('./xy-part.json', import.meta.url),
    JSON.stringify({ brep: writeValidatedCadBrep(oc, part).brep }) + '\n',
  );
} finally {
  part.delete();
}
