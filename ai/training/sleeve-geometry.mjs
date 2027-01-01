import { buildCadRecipe } from '../../src/cad-recipes.js';
import {
  cadBoolean,
  cadClassifyPoint,
  cadRayHits,
  validateCadSolid,
  writeCadBrep,
} from '../../src/cad-native-kernel.js';

export function verifySleeve(oc, c, exportResult) {
  const { outer, length } = c;
  const wallMode = Object.hasOwn(c, 'wall');
  const inner = wallMode ? outer - 2 * c.wall : c.inner;
  if (
    c.op !== 'sleeve' ||
    wallMode === Object.hasOwn(c, 'inner') ||
    ![outer, length, inner, wallMode ? c.wall : inner].every(Number.isInteger) ||
    outer < 12 ||
    outer > 60 ||
    inner < 4 ||
    inner > outer - 2 ||
    length < 5 ||
    length > 80
  )
    return { valid: false, error: 'Maße der Hülse außerhalb des Prüfbereichs.' };
  const make = (d, h) => buildCadRecipe(oc, { type: 'cylinder', size: [d, d, h] });
  let stock, tool, part;
  try {
    stock = make(outer, length);
    tool = make(inner, length + 2);
    part = cadBoolean(oc, 'difference', stock, tool);
    const { solids, bounds, volume } = validateCadSolid(oc, part);
    const expected = (Math.PI * (outer ** 2 - inner ** 2) * length) / 4;
    const through = cadRayHits(oc, part, { origin: [0, 0, -length / 2 - 1], direction: [0, 0, 1] }).length === 0;
    const profile = [-length / 2 + 0.1, 0, length / 2 - 0.1].every((z) =>
      [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
      ].every(([x, y]) => {
        const at = (r) => cadClassifyPoint(oc, part, [x * r, y * r, z]);
        return (
          at(inner / 2 - 0.05) === 'outside' &&
          at(inner / 2 + 0.05) === 'inside' &&
          at(outer / 2 - 0.05) === 'inside' &&
          at(outer / 2 + 0.05) === 'outside'
        );
      }),
    );
    const valid =
      solids === 1 &&
      through &&
      profile &&
      Math.abs(volume - expected) < expected * 1e-5 &&
      bounds.size.every((a, i) => Math.abs(a - [outer, outer, length][i]) < 1e-4);
    if (!valid) return { valid: false, error: 'Durchgang, Wand, Volumen oder Außenmaße nicht bestätigt.' };
    if (exportResult) exportResult(writeCadBrep(oc, part));
    return { valid, outer, inner, wall: (outer - inner) / 2, length, volume, expected, through, profile, solids };
  } finally {
    for (const shape of [part, tool, stock]) shape?.delete();
  }
}
