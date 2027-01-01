import { buildMeshSelectionTopology, meshSelectionGeometryDigest } from './mesh-selection-data.js';
import { solidGeometryIssue } from './mesh-solid-audit.js';
import { meshProtectionRegions } from './mesh-protection.js';
import { holeFillCatalog } from './mesh-hole-fill.js';
import { repairStlMesh } from './mesh-engine/mesh-stl-repair.js';
import { meshData } from './mesh-engine/geometry.js';
import { cadWorldVertices } from './cad-affine.js';
import { Matrix4 } from 'three';
import { measureSurfaceDeviation } from './mesh-outer-skin.js';
import { contactPlane, rebuildContactPlane, separateContactEdges, vertexDeviation } from './mesh-contact-repair.js';
import { MESH_EDIT_TRIANGLES, MESH_EDIT_LABEL } from './mesh-edit-limits.js';

// Explicit command only. The import and Easy background pass deliberately
// leave open rims alone. Every attempt runs on a private candidate in the
// worker. Only the final audited body enters the project and Undo.
export function quickRepair(source, { kernel, inspectSolid, simpleRepair, closeHole }) {
  if (meshProtectionRegions(source).length)
    throw Object.assign(Error('Das Netz enthält geschützte Flächen. Gezielte Reparatur verwenden.'), {
      code: 'MESH_PROTECTION',
    });
  const original = source.mesh,
    beforeTriangles = original.triangles.length / 3;
  const unchanged = (status, reason) => ({
    report: { status, reason, beforeTriangles, afterTriangles: beforeTriangles },
  });
  if (beforeTriangles > MESH_EDIT_TRIANGLES)
    return unchanged('incomplete', 'Vollständige Schnittprüfung bis ' + MESH_EDIT_LABEL + ' Dreiecke möglich.');
  // The STL exporter writes world coordinates and reverses the winding for
  // mirrors. A local proof alone can miss precision loss at this placement.
  const placement = new Matrix4().fromArray(source.transform);
  function exportIssue(mesh) {
    if (placement.equals(new Matrix4())) return null;
    const verts = cadWorldVertices(source.transform, mesh.verts);
    const triangles = [...mesh.triangles];
    if (placement.determinant() < 0) {
      for (let i = 0; i < triangles.length; i += 3)
        [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
    }
    return solidGeometryIssue({ verts, triangles });
  }
  const initial = solidGeometryIssue(original);
  if (!initial) {
    const issue = exportIssue(original);
    if (issue) return unchanged('incomplete', issue.reason);
    inspectSolid(source);
    return unchanged('healthy');
  }
  if (initial.code === 'incomplete' || initial.code === 'orientation') return unchanged(initial.code, initial.reason);
  const seen = new Set([meshSelectionGeometryDigest(original)]);
  let last = initial;
  function accept(mesh, steps) {
    if (!mesh || !mesh.triangles.length) return null;
    const digest = meshSelectionGeometryDigest(mesh);
    if (seen.has(digest)) return null;
    seen.add(digest);
    const local = solidGeometryIssue(mesh);
    if (local?.code === 'inward' && !steps.includes('reverse')) {
      const triangles = [...mesh.triangles];
      for (let i = 0; i < triangles.length; i += 3)
        [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
      return accept({ ...mesh, triangles }, [...steps, 'reverse']);
    }
    const issue = local ?? exportIssue(mesh);
    if (issue) {
      last = issue;
      return null;
    }
    const { volume } = inspectSolid({ ...source, mesh });
    return {
      mesh,
      report: {
        status: 'repaired',
        steps,
        beforeTriangles,
        afterTriangles: mesh.triangles.length / 3,
        volume,
        solidProven: true,
      },
    };
  }
  // Prefer existing coordinates. In particular never remove whole components
  // on the basis of size, or invert the inner shells of a hollow part.
  let mesh = original;
  const steps = [];
  if (initial.code === 'inward') {
    const triangles = [...mesh.triangles].reverse();
    return accept({ ...mesh, triangles }, ['reverse']) ?? unchanged('unrepairable', last.reason);
  }
  if (['open', 'topology'].includes(initial.code)) {
    for (let pass = 0; pass < 4; pass++) {
      try {
        const fixed = simpleRepair(
          { ...source, mesh },
          {
            method: 'simple-v1',
            geometryDigest: meshSelectionGeometryDigest(mesh),
            removeDegenerate: true,
            removeDuplicates: true,
            orient: true,
            repairPlanarSeam: pass > 0,
            smallTriangleLimit: 0,
            removeComponents: [],
          },
        );
        mesh = fixed.node.mesh;
        steps.push(fixed.report.repairedPlanarSeams ? 'seam' : 'clean');
        const result = accept(mesh, steps);
        if (result) return result;
      } catch (error) {
        if (error.code === 'MESH_REPAIR_NO_CHANGE' && pass === 0) continue;
        if (['MESH_REPAIR_NO_CHANGE', 'MESH_OUTER_SKIN_BUDGET', 'MESH_SIMPLE_REPAIR'].includes(error.code)) break;
        throw error;
      }
    }
    // The tolerant import may already have removed the zero-area faces
    // which used to identify these T-junctions.
    for (let i = 0; i < 4; i++) {
      const split = splitStraightRims(buildMeshSelectionTopology(mesh));
      if (!split) break;
      steps.push('split');
      mesh = split;
      const result = accept(mesh, steps);
      if (result) return result;
    }
    // Try the original as well: an exactly collinear triangle can still
    // identify the neighbour to split, even if cleanup has removed it.
    if (beforeTriangles <= 40000) {
      try {
        const fixed = repairStlMesh(original, { fillSmallHoles: true });
        if (fixed.report.changed) {
          const result = accept(fixed.mesh, ['stitch']);
          if (result) return result;
        }
      } catch (error) {
        if (!['STL_LIMIT', 'STL_REPAIR_FAILED'].includes(error.code)) throw error;
      }
    }
    // Each cap changes the digest and the ring IDs. Re-discover the next
    // planar rim and check collisions on the current candidate.
    for (let i = 0; i < 16; i++) {
      const topology = buildMeshSelectionTopology(mesh);
      if (!topology.diagnostics.boundaryCount) break;
      const catalog = holeFillCatalog(topology);
      if (catalog.total > 16 - i) break;
      const ring = catalog.rings.find((r) => r.eligible);
      if (!ring) break;
      try {
        mesh = closeHole(
          { ...source, mesh },
          { method: 'planar-cap-v1', geometryDigest: catalog.geometryDigest, ringId: ring.id },
        ).node.mesh;
        steps.push('cap');
      } catch (error) {
        if (error.code !== 'MESH_HOLE_FILL') throw error;
        break;
      }
    }
    if (steps.includes('cap')) {
      const result = accept(mesh, steps);
      if (result) return result;
    }
  }
  // Manifold can stitch round-off cracks and resolve overlapping positive
  // solids. A cavity must never be treated as an additive part.
  const result = resolveShells(mesh, kernel, source.transform, (candidate, step) =>
    accept(candidate, [...steps, step]),
  );
  if (result) return result;
  if (initial.code === 'topology' || initial.code === 'open') {
    const fixed = repairContacts(original, kernel, source.transform, accept);
    if (fixed) return fixed;
  }
  return unchanged('unrepairable', initial.reason);
}

// A long edge and the shorter, opposite edges have the same endpoints.
// Only subdivide when the entire path lies exactly on the segment.
function splitStraightRims({ mesh, boundaryAt, representatives, diagnostics }) {
  if (!diagnostics.boundaryCount || diagnostics.boundaryCount > 8192) return null;
  const { verts, triangles } = mesh,
    replacements = new Map();
  const delta = (id, a) => [0, 1, 2].map((k) => verts[3 * id + k] - verts[3 * a + k]);
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  let budget = 100000;
  for (const [a, edges] of boundaryAt) {
    for (const edge of edges) {
      const { face, side, direction } = edge.incidents[0];
      if (replacements.has(face) || edge.vertices[direction === 1 ? 0 : 1] !== a) continue;
      const b = edge.vertices[direction === 1 ? 1 : 0],
        d = delta(b, a),
        length2 = dot(d, d);
      const apex = representatives[triangles[3 * face + ((side + 2) % 3)]];
      const chain = [a];
      let progress = 0;
      while (chain.at(-1) !== b) {
        const p = chain.at(-1);
        let next = null,
          t = 0;
        for (const e of boundaryAt.get(p) ?? []) {
          if (--budget < 0) return null;
          if (e === edge || e.vertices[e.incidents[0].direction === 1 ? 1 : 0] !== p) continue;
          const v = e.vertices[0] === p ? e.vertices[1] : e.vertices[0],
            x = delta(v, a),
            dist = dot(x, d);
          if (
            v === apex ||
            dist <= progress ||
            dist > length2 ||
            x[0] * d[1] !== x[1] * d[0] ||
            x[1] * d[2] !== x[2] * d[1] ||
            x[2] * d[0] !== x[0] * d[2]
          )
            continue;
          if (next !== null) {
            next = null;
            break;
          }
          next = v;
          t = dist;
        }
        if (next === null) break;
        chain.push(next);
        progress = t;
      }
      if (chain.at(-1) === b && chain.length > 2) replacements.set(face, { chain, apex });
    }
  }
  if (!replacements.size) return null;
  const out = [];
  for (let i = 0; i < triangles.length; i += 3) {
    const change = replacements.get(i / 3);
    if (!change) out.push(triangles[i], triangles[i + 1], triangles[i + 2]);
    else for (let j = 1; j < change.chain.length; j++) out.push(change.chain[j - 1], change.chain[j], change.apex);
  }
  return { verts, triangles: out };
}

// Bound the largest stretch by the maximum row and column sums.
function repairScale(transform) {
  return Math.max(
    1,
    ...[0, 1, 2].flatMap((i) => [
      Math.abs(transform[i]) + Math.abs(transform[i + 4]) + Math.abs(transform[i + 8]),
      Math.abs(transform[4 * i]) + Math.abs(transform[4 * i + 1]) + Math.abs(transform[4 * i + 2]),
    ]),
  );
}

function repairContacts(mesh, kernel, transform, accept) {
  const topology = buildMeshSelectionTopology(mesh);
  if (!topology.diagnostics.nonmanifoldCount) return null;
  const scale = repairScale(transform),
    plane = contactPlane(topology, scale);
  if (topology.diagnostics.boundaryCount && !plane) return null;
  const closed = plane?.mesh ?? mesh;
  const input = new kernel.Mesh({
    numProp: 3,
    vertProperties: Float32Array.from(closed.verts),
    triVerts: Uint32Array.from(closed.triangles),
  });
  input.merge();
  const determinant = Math.abs(new Matrix4().fromArray(transform).determinant());
  function verify(reference, candidate, steps, volume, budget) {
    const fixed = accept(candidate, steps);
    if (!fixed || Math.abs(fixed.report.volume - volume * determinant) > volume * determinant * 0.0002) return null;
    const world = (m) => ({ verts: cadWorldVertices(transform, m.verts), triangles: m.triangles });
    const a = world(reference),
      b = world(fixed.mesh);
    const vertices = Math.max(vertexDeviation(a, b, budget), vertexDeviation(b, a, budget));
    if (!(vertices <= budget)) return null;
    const proof = measureSurfaceDeviation({
      reference: a,
      candidate: b,
      samples: steps.includes('rebuild-plane') ? 50000 : 12000,
      exactWorst: 4,
      budget,
      skipInsideMaterial: false,
    });
    const deviation = Math.max(vertices, proof.referenceToCandidate.maximum, proof.candidateToReference.maximum);
    if (!(deviation <= budget)) return null;
    fixed.report.sampledDeviationMm = deviation;
    return fixed;
  }
  let body,
    joined,
    parts = [];
  try {
    body = new kernel.Manifold(input);
    if (body.status() !== 'NoError' || body.isEmpty()) return null;
    parts = body.decompose();
    if (!parts.length || parts.length > 128) return null;
    if (!topology.diagnostics.boundaryCount && parts.every((p) => p.volume() > 0)) {
      joined = parts.length === 1 ? body : kernel.Manifold.union(parts);
      if (joined.status() === 'NoError' && !joined.isEmpty() && joined.numTri() <= MESH_EDIT_TRIANGLES) {
        const reference = meshData(joined);
        const steps = parts.length === 1 ? ['separate'] : ['union', 'separate'];
        const fixed = verify(reference, separateContactEdges(reference, scale), steps, joined.volume(), 0.001);
        if (fixed) return fixed;
      }
    }
    if (!plane) return null;
    for (const depth of plane.depths) {
      const rebuilt = rebuildContactPlane(body, parts, { ...plane, depth }, scale);
      if (!rebuilt) continue;
      const separated = separateContactEdges(rebuilt, scale);
      const steps = separated ? ['rebuild-plane', 'separate'] : ['rebuild-plane'];
      const fixed = verify(mesh, separated ?? rebuilt, steps, body.volume(), 0.01);
      if (fixed) return fixed;
    }
    return null;
  } catch (error) {
    if (error.name === 'ManifoldError' || /not manifold/i.test(error.message)) return null;
    throw error;
  } finally {
    if (joined !== body) joined?.delete();
    for (const part of parts) part.delete();
    body?.delete();
  }
}

function resolveShells(mesh, kernel, transform, accept) {
  const input = new kernel.Mesh({
    numProp: 3,
    vertProperties: Float32Array.from(mesh.verts),
    triVerts: Uint32Array.from(mesh.triangles),
  });
  input.merge();
  let body,
    parts = [],
    joined,
    clean;
  try {
    try {
      body = new kernel.Manifold(input);
    } catch (error) {
      if (error.name === 'ManifoldError' || /not manifold/i.test(error.message)) return null;
      throw error;
    }
    if (body.status() !== 'NoError' || body.isEmpty()) return null;
    parts = body.decompose();
    if (!parts.length || parts.length > 128 || parts.some((p) => !(p.volume() > 0))) return null;
    joined = parts.length === 1 ? body : kernel.Manifold.union(parts);
    if (joined.status() !== 'NoError' || joined.isEmpty()) return null;
    const before = body.boundingBox(),
      volume = joined.volume();
    function check(solid, step) {
      if (
        solid.status() !== 'NoError' ||
        solid.isEmpty() ||
        solid.numTri() > MESH_EDIT_TRIANGLES ||
        Math.abs(solid.volume() - volume) > Math.max(1e-8, volume * 1e-5)
      )
        return null;
      const bounds = solid.boundingBox();
      if (['min', 'max'].some((key) => before[key].some((x, i) => Math.abs(x - bounds[key][i]) > 0.001))) return null;
      return accept(meshData(solid), step);
    }
    const result = check(joined, parts.length === 1 ? 'merge' : 'union');
    if (result) return result;
    clean = joined.simplify(0);
    const retriangulated = check(clean, parts.length === 1 ? 'retriangulate' : 'union-retriangulate');
    if (retriangulated) return retriangulated;
    // Last resort for microscopic slivers left after exact stitching.
    // Limit local tolerance by the linear transform's maximum row/column sums.
    const fine = joined.simplify(0.001 / repairScale(transform));
    try {
      const fixed = check(fine, parts.length === 1 ? 'micro' : 'union-micro');
      if (!fixed) return null;
      const count = (solid) => {
        const shells = solid.decompose();
        try {
          return shells.length;
        } finally {
          for (const shell of shells) shell.delete();
        }
      };
      if (count(joined) !== count(fine)) return null;
      const world = (m) => ({ verts: cadWorldVertices(transform, m.verts), triangles: m.triangles });
      const proof = measureSurfaceDeviation({
        reference: world(meshData(joined)),
        candidate: world(fixed.mesh),
        samples: 12000,
        exactWorst: 4,
        budget: 0.001,
        skipInsideMaterial: false,
      });
      const sampled = Math.max(proof.referenceToCandidate.maximum, proof.candidateToReference.maximum);
      if (!(sampled <= 0.001)) return null;
      fixed.report.sampledDeviationMm = sampled;
      return fixed;
    } finally {
      fine.delete();
    }
  } finally {
    clean?.delete();
    if (joined !== body) joined?.delete();
    for (const part of parts) part.delete();
    body?.delete();
  }
}
