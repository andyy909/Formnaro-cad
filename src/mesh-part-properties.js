import { cadVertexBounds } from './cad-affine.js';
import { meshSurgeryCatalog } from './mesh-surgery.js';

export function meshPartProperties(node, { inspectSolid }) {
  const catalog = meshSurgeryCatalog(node);
  if (
    !catalog.intersections?.complete ||
    catalog.intersections.pairs.length ||
    catalog.topology.boundary ||
    catalog.topology.orientation ||
    catalog.topology.degenerate ||
    catalog.topology.duplicate
  )
    throw Error('Masse benötigt ein geschlossenes, orientiertes und vollständig schnittgeprüftes Netz.');
  const proof = inspectSolid(node),
    world = new Float64Array(node.mesh.verts.length),
    bounds = cadVertexBounds(node.transform, node.mesh.verts, { world }),
    ids = node.mesh.triangles,
    origin = world.subarray(3 * ids[0], 3 * ids[0] + 3),
    a = [0, 0, 0],
    b = [0, 0, 0],
    c = [0, 0, 0],
    moments = [0, 0, 0];
  let signed = 0;
  for (let i = 0; i < ids.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      a[k] = world[3 * ids[i] + k] - origin[k];
      b[k] = world[3 * ids[i + 1] + k] - origin[k];
      c[k] = world[3 * ids[i + 2] + k] - origin[k];
    }
    const v =
      (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) /
      6;
    signed += v;
    for (let k = 0; k < 3; k++) moments[k] += (v * (a[k] + b[k] + c[k])) / 4;
  }
  const volumeMm3 = Math.abs(signed),
    centerMm = moments.map((v, k) => origin[k] + v / signed);
  if (
    !Number.isFinite(volumeMm3) ||
    volumeMm3 <= 0 ||
    centerMm.some((v) => !Number.isFinite(v)) ||
    Math.abs(volumeMm3 - proof.volume) > Math.max(1e-6, proof.volume * 3e-5)
  )
    throw Error('Netzvolumen und unabhängiger Körpernachweis widersprechen sich.');
  return {
    volumeMm3,
    centerMm,
    faceCount: ids.length / 3,
    bounds,
    method: 'Stored triangle volume and first moments; complete intersection audit and Manifold cross-check',
  };
}
