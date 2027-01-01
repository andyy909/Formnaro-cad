import { compareModelSurfaces, createDistanceTree } from './model-deviation.js';
import { buildMeshSelectionTopology, meshSelectionGeometryDigest } from './mesh-selection-data.js';
import { inspectMeshTopology } from './mesh-inspector.js';
import { validateMeshReduceOptions, MESH_REDUCE_LIMIT } from './mesh-reduce.js';
import { cadVertexBounds } from './cad-affine.js';
const fail = (message, code = 'MESH_REDUCE') => {
    throw Object.assign(Error(message), { code });
  },
  abort = (signal) => {
    if (signal?.aborted) throw Object.assign(Error('Vereinfachung abgebrochen.'), { name: 'AbortError' });
  };
const bad = ['duplicate', 'degenerate', 'orientation', 'nonmanifoldEdge', 'nonmanifoldVertex'];
const check = (topology) => {
  const r = inspectMeshTopology(topology, { smallTriangleLimit: 0 });
  if (bad.some((k) => r.categories[k].count)) fail('Beschädigte oder mehrdeutige Topologie zuerst reparieren.');
  return r;
};
const boundary = (topology) =>
  [...topology.edges.values()]
    .filter((e) => e.incidents.length === 1)
    .map((e) =>
      e.vertices
        .map((id) => topology.mesh.verts.slice(id * 3, id * 3 + 3).join(','))
        .sort()
        .join('|'),
    )
    .sort();
const normal = (v, a, b, c) => {
  const u = [0, 1, 2].map((k) => v[b * 3 + k] - v[a * 3 + k]),
    w = [0, 1, 2].map((k) => v[c * 3 + k] - v[a * 3 + k]),
    n = [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]],
    l = Math.hypot(...n);
  return n.map((x) => x / l);
};

// Endpoints alone cannot protect a crease: changing either adjacent triangle
// can create or erase one. Compare in the original welded vertex numbering.
function features(world, indices, signal) {
  const pending = new Map(),
    creases = new Map(),
    stride = world.length / 3,
    cos = Math.cos((35 * Math.PI) / 180);
  for (let i = 0; i < indices.length; i += 3) {
    if (!(i % 3072)) abort(signal);
    const n = normal(world, indices[i], indices[i + 1], indices[i + 2]);
    for (let j = 0; j < 3; j++) {
      const a = indices[i + j],
        b = indices[i + ((j + 1) % 3)],
        c = indices[i + ((j + 2) % 3)];
      const key = Math.min(a, b) * stride + Math.max(a, b),
        first = pending.get(key);
      if (!first) {
        pending.set(key, { a, b, c, n });
        continue;
      }
      pending.delete(key);
      if (n[0] * first.n[0] + n[1] * first.n[1] + n[2] * first.n[2] < cos) creases.set(key, [a, b, c, first.c]);
    }
  }
  // Single-sided edges are fixed boundaries. The full topology check below
  // independently rejects non-manifold candidates before they can be used.
  for (const [key, { a, b, c }] of pending) creases.set(key, [a, b, c]);
  return creases;
}

function changedCreases(original, current) {
  const affected = new Set();
  function findMissing(from, to) {
    for (const [key, ids] of from) if (!to.has(key)) for (const id of ids) affected.add(id);
  }
  findMissing(original, current);
  findMissing(current, original);
  return affected;
}
// Unchanged triangles coincide exactly. On the changed patches check every
// vertex, edge midpoint and centroid in both directions, including narrow slivers.
function checkPatches(world, source, result, tolerance, affected, signal) {
  const vertices = Array.from(world),
    faceKeys = (indices) => {
      const keys = [];
      for (let i = 0; i < indices.length; i += 3)
        keys.push(
          indices
            .slice(i, i + 3)
            .sort((a, b) => a - b)
            .join(','),
        );
      return keys;
    };
  const before = faceKeys(source),
    after = faceKeys(result);
  let maximum = 0,
    points = 0;
  function probe(indices, keys, target, targetKeys) {
    const unchanged = new Set(targetKeys),
      seen = new Set(),
      tree = createDistanceTree({ vertices, triangles: target }, { budget: () => abort(signal) });
    for (let i = 0; i < indices.length; i += 3) {
      if (!(i % 3072)) abort(signal);
      if (unchanged.has(keys[i / 3])) continue;
      const ids = indices.slice(i, i + 3),
        p = ids.map((id) => vertices.slice(3 * id, 3 * id + 3));
      function sample(point) {
        const hit = tree.nearest(point);
        if (!Number.isFinite(hit.distance)) fail('Abstand konnte nicht bestimmt werden.');
        points++;
        maximum = Math.max(maximum, hit.distance);
        if (hit.distance > tolerance + 1e-9) {
          ids.forEach((id) => affected.add(id));
          for (let k = 0; k < 3; k++) affected.add(target[3 * hit.triangleId + k]);
        }
      }
      for (let j = 0; j < 3; j++) {
        const a = ids[j],
          b = ids[(j + 1) % 3];
        if (!seen.has(a)) {
          seen.add(a);
          sample(p[j]);
        }
        const edge = a < b ? a + ',' + b : b + ',' + a;
        if (!seen.has(edge)) {
          seen.add(edge);
          sample(p[j].map((x, k) => (x + p[(j + 1) % 3][k]) / 2));
        }
      }
      sample(p[0].map((x, k) => (x + p[1][k] + p[2][k]) / 3));
    }
  }
  probe(source, before, result, after);
  probe(result, after, source, before);
  return { maximum, points };
}
export async function reduceCurvedMesh(
  node,
  options,
  { signal, optimizerFraction = 0.5, attempt = 0, verifyStoredDigest } = {},
) {
  if (options?.method !== 'curved-v1') fail('Gekrümmte Netzvereinfachung ausdrücklich wählen.');
  const o = validateMeshReduceOptions(options),
    mesh = node.mesh;
  abort(signal);
  if (mesh.triangles.length / 3 > MESH_REDUCE_LIMIT)
    fail('Gekrümmte Vereinfachung unterstützt höchstens 150.000 Dreiecke.', 'MESH_REDUCE_LIMIT');
  const topology = buildMeshSelectionTopology(mesh, { signal });
  if (o.geometryDigest !== topology.geometryDigest)
    fail('Die Netzgeometrie wurde geändert. Werkzeug und Auswahl erneut öffnen.', 'MESH_REDUCE_STALE');
  const before = check(topology),
    count = topology.triangles,
    regions = node.metadata?.meshProtection?.regions ?? [],
    protectedFaces = new Set(),
    chosen = new Set(o.triangleIds);
  for (const r of regions) {
    if (r.geometryDigest !== topology.geometryDigest || r.triangleIds.some((id) => id >= count))
      fail('Veralteten Schutzbereich neu festlegen.');
    for (const id of r.triangleIds) protectedFaces.add(id);
  }
  if (o.triangleIds.some((id) => id >= count)) fail('Die Flächenauswahl ist veraltet.');
  const scope = Array.from({ length: count }, (_, id) => o.scope === 'all' || chosen.has(id)),
    scopeCount = scope.filter(Boolean).length,
    scopeTarget = o.targetMode === 'count' ? o.target : Math.ceil((scopeCount * o.target) / 100);
  if (scopeTarget >= scopeCount) fail('Eine kleinere Zielzahl wählen.', 'MESH_REDUCE_NO_CHANGE');
  const verts = mesh.verts,
    welded = mesh.triangles.map((id) => topology.representatives[id]),
    world = new Float64Array(verts.length);
  const { min, max } = cadVertexBounds(node.transform, verts, {
    world,
    tick: (i) => {
      if (!(i % 3072)) abort(signal);
    },
  });
  const center = min.map((v, k) => (v + max[k]) / 2),
    positions = new Float32Array(world.length);
  let coordinateError = 0;
  for (let i = 0; i < world.length; i++) {
    const value = world[i] - center[i % 3];
    positions[i] = value;
    coordinateError = Math.max(coordinateError, Math.abs(value - positions[i]));
  }
  if (coordinateError * 4 > o.maxDeviation)
    fail('Das Abweichungsbudget ist für die numerische Auflösung dieser Modellgröße zu klein.');
  const lock = new Uint8Array(verts.length / 3),
    selected = [],
    outside = [],
    faceMap = new Map();
  let fixedInScope = 0;
  for (let f = 0; f < count; f++) {
    if (!(f % 1024)) abort(signal);
    const ids = welded.slice(f * 3, f * 3 + 3);
    if (!scope[f] || protectedFaces.has(f)) {
      faceMap.set(f, outside.length / 3);
      outside.push(...ids);
      ids.forEach((id) => (lock[id] = 1));
      if (scope[f]) fixedInScope++;
    } else selected.push(...ids);
  }
  const originalFeatures = features(world, welded, signal),
    featureEdges = originalFeatures.size;
  for (const [a, b] of originalFeatures.values()) lock[a] = lock[b] = 1;
  if (!selected.length) fail('Alle gewählten Dreiecke sind geschützt.', 'MESH_REDUCE_NO_CHANGE');
  const [{ MeshoptSimplifier }, { inspectImportTopology }] = await Promise.all([
    import('three/addons/libs/meshopt_simplifier.module.js'),
    import('./mesh-import-core.js'),
  ]);
  await MeshoptSimplifier.ready;
  abort(signal);
  const initialPinned = lock.reduce((n, v) => n + v, 0);
  const maxLocalRetries = 12;
  const sourceMetrics = inspectImportTopology({ verts, triangles: welded });
  for (let retry = 0; ; retry++) {
    const target = Math.max(1, scopeTarget - fixedInScope) * 3,
      errorBudget = Math.max(0, (o.maxDeviation - coordinateError * 4) * optimizerFraction),
      [candidate, error] = MeshoptSimplifier.simplifyWithAttributes(
        Uint32Array.from(selected),
        positions,
        3,
        new Float32Array(0),
        0,
        [],
        lock,
        target,
        errorBudget,
        ['LockBorder', 'ErrorAbsolute'],
      );
    abort(signal);
    if (!Number.isFinite(error) || error > Math.fround(errorBudget))
      fail('Das geschätzte Abweichungsbudget wurde überschritten.');
    if (candidate.length >= selected.length)
      fail('Innerhalb von Schutz- und Abweichungsgrenzen keine Reduktion möglich.', 'MESH_REDUCE_NO_CHANGE');
    const indices = [...outside, ...candidate],
      used = [...new Set(indices)].sort((a, b) => a - b),
      map = new Map(used.map((v, i) => [v, i])),
      result = {
        verts: used.flatMap((id) => verts.slice(id * 3, id * 3 + 3)),
        triangles: indices.map((id) => map.get(id)),
      },
      resultMetrics = inspectImportTopology(result);
    const closed = topology.diagnostics.boundaryCount === 0,
      volumeChange = closed
        ? Math.abs(resultMetrics.volume - sourceMetrics.volume) / Math.abs(sourceMetrics.volume)
        : null;
    if (closed && (!Number.isFinite(volumeChange) || volumeChange > 0.01))
      fail('Die Volumenänderung überschreitet 1 %. Kleineres Abweichungsbudget wählen.');
    // Replay can verify an exact pre-guard result, never use it for a new preview.
    const replay = verifyStoredDigest && meshSelectionGeometryDigest(result) === verifyStoredDigest;
    const affected = replay ? new Set() : changedCreases(originalFeatures, features(world, indices, signal));
    let patchCheck, sampledDeviation;
    // Keep the original first-pass distance check before local retries so
    // old recipes that needed a smaller budget still replay in the same order.
    if (!retry || !affected.size) {
      const deviation = compareModelSurfaces({
        left: { vertices: Array.from(world), triangles: welded },
        right: {
          vertices: used.flatMap((id) => Array.from(world.slice(id * 3, id * 3 + 3))),
          triangles: result.triangles,
        },
        maxSamples: 6000,
      });
      if (deviation.sampledMaximum > o.maxDeviation + 1e-9) {
        if (!retry && attempt < 3)
          return reduceCurvedMesh(node, options, {
            signal,
            optimizerFraction: optimizerFraction / 2,
            attempt: attempt + 1,
            verifyStoredDigest,
          });
        fail(
          'Die zusätzlich gemessenen Oberflächenabstände (' +
            deviation.sampledMaximum.toFixed(6) +
            ' mm) überschreiten das Budget (' +
            o.maxDeviation +
            ' mm). Kleineres Budget wählen.',
        );
      }
      sampledDeviation = {
        ...deviation,
        directions: deviation.directions.map((direction) => {
          const stats = { ...direction };
          delete stats.values;
          return stats;
        }),
      };

      if (!replay && !affected.size)
        patchCheck = checkPatches(world, welded, indices, o.maxDeviation, affected, signal);
    }
    if (affected.size) {
      if (retry >= maxLocalRetries)
        fail('Knickkanten oder Oberflächenabstände würden die Schutzgrenzen verletzen. Mehr Dreiecke beibehalten.');
      const previousPinned = lock.reduce((n, v) => n + v, 0);
      // Pin a one-ring neighbourhood on the original, never simplify a candidate twice.
      for (let i = 0; i < welded.length; i += 3) {
        const a = welded[i],
          b = welded[i + 1],
          c = welded[i + 2];
        if (affected.has(a) || affected.has(b) || affected.has(c)) lock[a] = lock[b] = lock[c] = 1;
      }
      // When all offending neighbours are already locked, a smaller budget
      // is the only way to avoid generating the same candidate again.
      if (lock.reduce((n, v) => n + v, 0) === previousPinned) optimizerFraction /= 2;
      continue;
    }
    const afterTopology = buildMeshSelectionTopology(result, { signal }),
      after = check(afterTopology);
    if (
      before.componentCount !== after.componentCount ||
      sourceMetrics.euler !== resultMetrics.euler ||
      JSON.stringify(boundary(topology)) !== JSON.stringify(boundary(afterTopology))
    )
      fail('Bestandteile, Topologie oder Öffnungsränder würden verändert.');
    // Outside and protected faces were copied verbatim before optimization; verify their ordered coordinates independently of optimizer flags.
    for (const [old, id] of faceMap)
      for (let j = 0; j < 3; j++)
        for (let k = 0; k < 3; k++)
          if (verts[mesh.triangles[old * 3 + j] * 3 + k] !== result.verts[result.triangles[id * 3 + j] * 3 + k])
            fail('Eine geschützte oder nicht ausgewählte Fläche wurde verändert.');
    const protection = regions.length
        ? {
            format: 'FormnaroMeshProtection',
            version: 1,
            regions: regions.map((r) => ({
              ...structuredClone(r),
              geometryDigest: afterTopology.geometryDigest,
              triangleIds: r.triangleIds.map((id) => faceMap.get(id)).sort((a, b) => a - b),
            })),
          }
        : null,
      afterCount = indices.length / 3,
      scopeAfter = scopeCount - count + afterCount;

    abort(signal);
    return {
      mesh: result,
      protection,
      retainedOriginalFaceIds: [...faceMap.keys()],
      report: {
        method: o.method,
        optimizerFraction,
        adaptiveAttempts: attempt + retry + 1,
        patchCheck,
        additionalPinnedVertices: lock.reduce((n, v) => n + v, 0) - initialPinned,
        beforeTriangles: count,
        afterTriangles: afterCount,
        removedTriangles: count - afterCount,
        reductionPercent: ((count - afterCount) / count) * 100,
        scopeBeforeTriangles: scopeCount,
        scopeAfterTriangles: scopeAfter,
        requestedScopeTriangles: scopeTarget,
        targetReached: scopeAfter <= scopeTarget,
        limitedBySafety: scopeAfter > scopeTarget,
        coordinatesMoved: false,
        protectedTriangles: protectedFaces.size,
        protectedGeometryExact: true,
        unselectedGeometryExact: true,
        pinnedVertices: lock.reduce((n, v) => n + v, 0),
        featureEdges,
        componentCount: after.componentCount,
        boundaryEdges: afterTopology.diagnostics.boundaryCount,
        errorEstimateMm: error + coordinateError * 4,
        requestedErrorMm: o.maxDeviation,
        errorIsGlobalDistanceProof: false,
        sampledDeviation,
        coordinateErrorMm: coordinateError,
        boundsBefore: { min, max },
        boundsDifference: null,
        volumePercentChange: volumeChange === null ? null : volumeChange * 100,
        topologyChecked: true,
      },
    };
  }
}
