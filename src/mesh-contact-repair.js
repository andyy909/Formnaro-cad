import { Vector3 } from 'three';
import { buildMeshSelectionTopology } from './mesh-selection-data.js';
import { meshData } from './mesh-engine/geometry.js';
import { createDistanceTree } from './model-deviation.js';
import { MESH_EDIT_TRIANGLES } from './mesh-edit-limits.js';

// Manifold can represent two fans at identical positions by separate vertex
// indices. STL cannot. Move just the coincident vertices along each fan's
// angle-weighted normal. Convex wedges retract, reflex wedges expand.
export function separateContactEdges(mesh, scale) {
  const { representatives, edges, diagnostics } = buildMeshSelectionTopology(mesh);
  if (!diagnostics.nonmanifoldCount || diagnostics.nonmanifoldCount > 256) return null;
  const { triangles, verts } = mesh;
  const point = (v) => new Vector3().fromArray(verts, 3 * v);
  const corner = ({ face, side }, i) => triangles[3 * face + ((side + i) % 3)];
  const turns = new Map(),
    normals = new Map();
  for (const { incidents } of edges.values()) {
    if (incidents.length === 2) continue;
    if (incidents.length !== 4) return null;
    for (const side of incidents) {
      if (side.direction !== 1) continue;
      const a = corner(side, 0),
        b = corner(side, 1);
      const mate = incidents.find((s) => corner(s, 0) === b && corner(s, 1) === a);
      if (!mate) return null;
      const origin = point(a);
      const normal = point(b)
        .sub(origin)
        .cross(point(corner(side, 2)).sub(origin))
        .normalize();
      const turn = normal.dot(point(corner(mate, 2)).sub(origin).normalize());
      for (const v of [a, b]) {
        if (Math.abs(turn) > Math.abs(turns.get(v) ?? 0)) turns.set(v, turn);
      }
    }
  }
  for (let i = 0; i < representatives.length; i++) {
    const v = representatives[i];
    if (v === i) continue;
    for (const id of [i, v]) {
      if (!turns.has(id)) return null;
      normals.set(id, new Vector3());
    }
  }
  if (!normals.size) return null;
  for (let i = 0; i < triangles.length; i++) {
    const v = triangles[i],
      normal = normals.get(v);
    if (!normal) continue;
    const base = i - (i % 3);
    const u = point(triangles[base + ((i + 1) % 3)]).sub(point(v));
    const w = point(triangles[base + ((i + 2) % 3)]).sub(point(v));
    const angle = u.angleTo(w);
    normal.addScaledVector(u.cross(w).normalize(), angle);
  }
  const out = [...verts];
  for (const [v, normal] of normals) {
    const shifted = point(v).addScaledVector(normal.normalize(), (0.0001 / scale) * Math.sign(turns.get(v)));
    shifted.toArray(out, 3 * v);
  }
  return { verts: out.map(Math.fround), triangles };
}

// A flat outer face may fold back over its own rim. Only consider a proven
// plane close to every defect, never an arbitrary cross-section of a part.
export function contactPlane({ mesh, edges, diagnostics }, scale) {
  if (
    !diagnostics.nonmanifoldCount ||
    diagnostics.nonmanifoldCount > 256 ||
    diagnostics.degenerateCount ||
    diagnostics.duplicateCount ||
    diagnostics.orientationCount ||
    ![0, 4].includes(diagnostics.boundaryCount)
  )
    return null;
  const { verts, triangles } = mesh,
    defects = [],
    rim = new Map();
  for (const {
    incidents,
    vertices: [a, b],
  } of edges.values()) {
    if (incidents.length === 2) continue;
    if (incidents.length === 1) {
      if (incidents[0].direction === 1) rim.set(b, a);
      else rim.set(a, b);
    } else if (incidents.length !== 4) return null;
    defects.push(a, b);
  }
  const depth = 0.01 / scale;
  for (let axis = 0; axis < 3; axis++) {
    const coord = (id) => verts[3 * id + axis];
    for (const sign of [1, -1]) {
      let limit = Infinity;
      for (let j = axis; j < verts.length; j += 3) limit = Math.min(limit, sign * verts[j]);
      if (defects.some((v) => sign * coord(v) - limit > 3 * depth)) continue;
      const support = new Map();
      for (let j = 0; j < triangles.length; j += 3) {
        const x = coord(triangles[j]);
        if (sign * x - limit <= depth / 2 && coord(triangles[j + 1]) === x && coord(triangles[j + 2]) === x)
          support.set(x, (support.get(x) ?? 0) + 1);
      }
      const [plane, count] = [...support].sort((a, b) => b[1] - a[1])[0] ?? [];
      if (!(count >= 2)) continue;
      // Start with a shallower cut when all contacts are close to the plane.
      // A section may leave genuine edge contacts to separate afterwards.
      const depths = defects.every((v) => Math.abs(coord(v) - plane) <= depth) ? [depth / 2, depth] : [depth];
      if (!diagnostics.boundaryCount) return { mesh, axis, sign, plane, depths };
      // Temporarily close one small, planar four-edge rim so the kernel
      // can section the shell. This cap is discarded by the cut below.
      if (rim.size !== 4 || [...rim.keys()].some((v) => Math.abs(coord(v) - plane) * scale > 1e-8)) continue;
      const loop = [rim.keys().next().value];
      while (loop.length < 4) loop.push(rim.get(loop.at(-1)));
      if (new Set(loop).size !== 4 || rim.get(loop[3]) !== loop[0]) continue;
      const p = (i) => new Vector3().fromArray(verts, 3 * loop[i]);
      const diag = (i) => p(i).distanceTo(p(i + 2));
      if (Math.max(diag(0), diag(1)) * scale > 1) continue;
      if (diag(0) > diag(1)) loop.push(loop.shift());
      const [a, b, c, d] = loop;
      return { mesh: { verts, triangles: [...triangles, a, b, c, a, c, d] }, axis, sign, plane, depths };
    }
  }
  return null;
}

// Exclude detached islands and internal shells, including tiny cavities.
// Only zero-thickness fragments sharing vertices with the main skin qualify.
function oneSkin(parts, scale) {
  if (!parts.length || parts.length > 128) return false;
  const [main, ...rest] = [...parts].sort((a, b) => b.volume() - a.volume());
  if (!(main.volume() > 0) || rest.some((s) => Math.abs(s.volume()) * scale ** 3 > 1e-6)) return false;
  if (!rest.length) return true;
  const positions = (solid) => {
    const { verts } = meshData(solid);
    return Array.from({ length: verts.length / 3 }, (_, v) => verts.slice(3 * v, 3 * v + 3).join());
  };
  const outer = new Set(positions(main));
  return rest.every((s) => positions(s).some((key) => outer.has(key)));
}

export function rebuildContactPlane(body, parts, { axis, sign, plane, depth }, scale) {
  if (!oneSkin(parts, scale)) return null;
  const normal = [0, 0, 0],
    offset = sign * plane + depth;
  normal[axis] = sign;
  const cut = body.trimByPlane(normal, offset);
  let clean,
    shells = [];
  try {
    if (cut.status() !== 'NoError' || cut.isEmpty() || cut.numTri() > MESH_EDIT_TRIANGLES) return null;
    clean = cut.simplify(0.00005 / scale);
    if (clean.status() !== 'NoError' || clean.isEmpty()) return null;
    shells = clean.decompose();
    if (shells.length !== 1) return null;
    const result = meshData(clean);
    // Keep the original supporting plane rather than shortening the part.
    const level = Math.fround(sign * offset);
    for (let i = axis; i < result.verts.length; i += 3) {
      if (result.verts[i] === level) result.verts[i] = Math.fround(plane);
    }
    return result;
  } finally {
    for (const s of shells) s.delete();
    clean?.delete();
    cut.delete();
  }
}

// Area-weighted samples alone may miss a thin protrusion or slit.
export function vertexDeviation(source, target, budget) {
  const tree = createDistanceTree({ vertices: target.verts, triangles: target.triangles });
  let maximum = 0;
  for (let i = 0; i < source.verts.length; i += 3) {
    maximum = Math.max(maximum, tree.nearest(source.verts.slice(i, i + 3)).distance);
    if (maximum > budget) break;
  }
  return maximum;
}
