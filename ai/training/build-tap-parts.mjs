import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../../src/cad-recipes.js';
import { cadBoolean, transformCad, writeValidatedCadBrep } from '../../src/cad-native-kernel.js';
import { writeFileSync } from 'node:fs';
const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
const shift = (shape, x, y, z) => transformCad(oc, shape, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]);
const parts = {};
for (const [id, size, center] of [
  ['plate', [72, 48, 10], [-52, 9, 5]],
  ['block', [48, 40, 12], [32, -13, 6]],
]) {
  const a = buildCadRecipe(oc, { type: 'box', size }),
    b = buildCadRecipe(oc, { type: 'cylinder', size: [6, 6, 20] });
  const stock = shift(a, ...center),
    tool = shift(b, center[0] + 14, center[1] + 7, center[2]);
  const cut = cadBoolean(oc, 'difference', stock, tool);
  const { brep, stats } = writeValidatedCadBrep(oc, cut);
  parts[id] = { size, center, brep };
  console.log(id, stats.volume, typeof brep, brep.length);
  for (const s of [cut, stock, tool, a, b]) s.delete();
}
writeFileSync(new URL('./tap-parts.json', import.meta.url), JSON.stringify(parts, null, 2) + '\n');
