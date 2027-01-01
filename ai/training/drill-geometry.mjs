import { buildCadRecipe } from '../../src/cad-recipes.js';
import { cadBoolean, cadClassifyPoint, transformCad, validateCadSolid } from '../../src/cad-native-kernel.js';

const plateSize = [100, 80, 30];
export function verifyBore(oc, c) {
  const d = c.diameter,
    depth = c.depth;
  if (
    c.op !== 'drill' ||
    !Number.isInteger(d) ||
    d < 2 ||
    d > 24 ||
    !Number.isInteger(depth) ||
    depth < 0 ||
    depth >= 30
  )
    throw Error('Bohrung außerhalb der Prüfplatte.');
  const z = depth || 30;
  let plate, tool, positioned, part;
  try {
    plate = buildCadRecipe(oc, { type: 'box', size: plateSize });
    const height = z + (depth ? 1 : 2);
    tool = buildCadRecipe(oc, { type: 'cylinder', size: [d, d, height] });
    // Die rechteckige Platte ist um den Ursprung zentriert. Die obere Fläche liegt bei z=15.
    positioned = transformCad(oc, tool, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 16 - height / 2, 1]);
    part = cadBoolean(oc, 'difference', plate, positioned);
    const { solids, bounds, volume } = validateCadSolid(oc, part);
    const removed = 100 * 80 * 30 - volume,
      expected = (Math.PI * d * d * z) / 4;
    const point = (x, h) => cadClassifyPoint(oc, part, [x, 0, h]);
    const open = point(0, 14.75) === 'outside' && point(0, 15 - z + 0.25) === 'outside';
    const base = depth ? point(0, 15 - z - 0.25) === 'inside' : point(0, -14.75) === 'outside';
    const rim = point(d / 2 - 0.1, 14.75) === 'outside' && point(d / 2 + 0.1, 14.75) === 'inside';
    const valid =
      solids === 1 &&
      bounds.size.every((x, i) => Math.abs(x - plateSize[i]) < 1e-4) &&
      Math.abs(removed - expected) < Math.max(1e-5, expected * 1e-5) &&
      open &&
      base &&
      rim;
    return { valid, removed, depth: z, diameter: d, through: depth === 0, open, base, rim };
  } finally {
    for (const shape of [part, positioned, tool, plate]) shape?.delete();
  }
}
