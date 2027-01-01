import { MESH_EDIT_TRIANGLES, MESH_EDIT_LABEL } from './mesh-edit-limits.js';
import { buildMeshSelectionTopology } from './mesh-selection-data.js';
import { inspectMeshTopology } from './mesh-inspector.js';
import { auditMeshIntersections } from './mesh-smooth.js';

// An incomplete audit must never count as a clean bill of health.
const incomplete = (reason) => ({ code: 'incomplete', reason });
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const det = (a, b, c) =>
  a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0]);

// For disjoint closed surfaces, one vertex suffices to classify the entire
// shell. Sum oriented solid angles instead of casting a ray through an edge.
function shellIssue(components, ids, points) {
  const relative = (face, origin) => ids[face].map((id) => points[id].map((x, k) => x - origin[k]));
  const shells = components.map((faces) => {
    const point = points[ids[faces[0]][0]],
      min = [...point],
      max = [...point];
    let volume6 = 0;
    for (const f of faces) {
      volume6 += det(...relative(f, point));
      for (const id of ids[f])
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k], points[id][k]);
          max[k] = Math.max(max[k], points[id][k]);
        }
    }
    return { point, faces, min, max, sign: Math.sign(volume6) };
  });
  // Hollowing creates many inner shells within the same large exterior.
  // Bound shell enumeration separately from triangle solid-angle sums.
  let shellPairs = 1_000_000,
    remainingFaces = 3_000_000;
  for (const inner of shells) {
    let depth = 0;
    for (const outer of shells) {
      if (--shellPairs < 0) return incomplete('Zu viele Schalen für eine vollständige Prüfung.');
      if (inner === outer || inner.min.some((x, k) => x < outer.min[k] || inner.max[k] > outer.max[k])) continue;
      remainingFaces -= outer.faces.length;
      if (remainingFaces < 0)
        return incomplete('Die Prüfung der verschachtelten Schalen überschreitet das Arbeitsbudget.');
      let sum = 0;
      for (const f of outer.faces) {
        const [a, b, c] = relative(f, inner.point);
        const x = Math.hypot(...a),
          y = Math.hypot(...b),
          z = Math.hypot(...c);
        sum += 2 * Math.atan2(det(a, b, c), x * y * z + dot(a, b) * z + dot(b, c) * x + dot(c, a) * y);
      }
      const winding = Math.abs(sum) / (4 * Math.PI);
      if (Math.abs(winding - 1) < 1e-5) depth++;
      else if (!(winding < 1e-5)) return incomplete('Die Lage der Schalen ist nicht eindeutig bestimmbar.');
    }
    if (depth === 0 && inner.sign < 0)
      return {
        code: shells.length === 1 ? 'inward' : 'orientation',
        reason: 'Eine geschlossene Außenhülle ist nach innen gerichtet.',
      };
    if (inner.sign !== (depth % 2 ? -1 : 1))
      return {
        code: 'orientation',
        reason: depth
          ? 'Verschachtelte Schalen haben widersprüchliche Materialrichtungen. Hohlraum oder Vereinigung festlegen.'
          : 'Das Schalenvolumen ist nicht eindeutig.',
      };
  }
  return null;
}

export function solidGeometryIssue(mesh, topology) {
  if (mesh.triangles.length / 3 > MESH_EDIT_TRIANGLES)
    return incomplete(`Schnittprüfung bis ${MESH_EDIT_LABEL} Dreiecke möglich.`);
  const t = topology ?? buildMeshSelectionTopology(mesh);
  if (t.diagnostics.boundaryCount) return { code: 'open', reason: 'Das Netz hat offene Randkanten.' };
  if (Object.values(t.diagnostics).some(Boolean))
    return { code: 'topology', reason: 'Das Netz enthält fehlerhafte Flächen oder Kanten.' };
  const { components, categories } = inspectMeshTopology(t, { smallTriangleLimit: 0, includeComponents: true });
  if (categories.nonmanifoldVertex.count)
    return { code: 'pinch', reason: 'Problematische Punktverbindung. Teilkörper trennen oder gezielt verbinden.' };
  const ids = Array.from({ length: t.triangles }, (_, i) =>
    mesh.triangles.slice(i * 3, i * 3 + 3).map((v) => t.representatives[v]),
  );
  const points = Array.from({ length: mesh.verts.length / 3 }, (_, i) => mesh.verts.slice(i * 3, i * 3 + 3));
  try {
    auditMeshIntersections(ids, points);
  } catch (e) {
    if (e.code === 'MESH_REMESH_INTERSECTION') return { code: 'intersection', reason: e.message };
    if (e.code === 'MESH_REMESH_LIMIT' || e.code === 'MESH_REMESH_NUMERIC') return incomplete(e.message);
    throw e;
  }
  return shellIssue(components, ids, points);
}
