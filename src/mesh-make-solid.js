import { boundaryRings, fillPlanarHole } from './mesh-hole-fill.js';
import { Triangle, Vector3 } from 'three';
import { solidGeometryIssue } from './mesh-solid-audit.js';
import { MESH_EDIT_TRIANGLES, MESH_EDIT_VERTICES, MESH_VERTEX_LABEL, MESH_EDIT_LABEL } from './mesh-edit-limits.js';
import { buildMeshSelectionTopology } from './mesh-selection-data.js';
import { inspectMeshTopology } from './mesh-inspector.js';

export const MESH_MAKE_SOLID_LIMIT = MESH_EDIT_TRIANGLES;
export const MESH_MAKE_SOLID_GRID_LIMIT = 500000;
const AXIS_LIMIT = 160,
  VERTEX_LIMIT = MESH_EDIT_VERTICES,
  OUTPUT_LIMIT = 150000,
  RASTER_LIMIT = 3000000,
  GRID_WORK_LIMIT = 25000000,
  SDF_LIMIT = 4000000;
const fail = (message, code = 'MESH_MAKE_SOLID') => {
  throw Object.assign(Error(message), { code });
};
const abort = (signal) => {
  if (signal?.aborted) throw Object.assign(Error('Make Solid abgebrochen.'), { name: 'AbortError' });
};
const tick = (i, signal) => {
  if (!(i % 512)) abort(signal);
};
const sub = (a, b) => a.map((v, k) => v - b[k]);
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a) => Math.hypot(...a);
const mean = (ps) => [0, 1, 2].map((k) => ps.reduce((s, p) => s + p[k], 0) / ps.length);
function bounds(ps) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (const p of ps)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  return { min, max };
}
function placement(m) {
  if (
    !Array.isArray(m) ||
    m.length !== 16 ||
    m.some((v) => typeof v !== 'number' || !Number.isFinite(v)) ||
    m[3] !== 0 ||
    m[7] !== 0 ||
    m[11] !== 0 ||
    m[15] !== 1
  )
    fail('Eine gültige affine Objektlage wird benötigt.');
  const a = m[0],
    b = m[4],
    c = m[8],
    d = m[1],
    e = m[5],
    f = m[9],
    g = m[2],
    h = m[6],
    i = m[10],
    det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  if (!det || !Number.isFinite(det)) fail('Die Objektlage ist nicht sicher invertierbar.');
  const inverse = [
    (e * i - f * h) / det,
    (c * h - b * i) / det,
    (b * f - c * e) / det,
    (f * g - d * i) / det,
    (a * i - c * g) / det,
    (c * d - a * f) / det,
    (d * h - e * g) / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
  if (inverse.some((v) => !Number.isFinite(v))) fail('Die Objektlage ist nicht sicher invertierbar.');
  return {
    det,
    direction: (p) => [0, 1, 2].map((k) => m[k] * p[0] + m[k + 4] * p[1] + m[k + 8] * p[2]),
    inverse: (p) => [0, 1, 2].map((k) => dot(inverse.slice(k * 3, k * 3 + 3), p)),
    world: (p) => [0, 1, 2].map((k) => m[k] * p[0] + m[k + 4] * p[1] + m[k + 8] * p[2] + m[k + 12]),
  };
}
export function validateMeshMakeSolidOptions(o) {
  if (
    !o ||
    Object.getPrototypeOf(o) !== Object.prototype ||
    Object.keys(o).some((k) => !['method', 'geometryDigest', 'resolution', 'closingRadius', 'offset'].includes(k)) ||
    !['precision-wrap-v2', 'voxel-wrap-v2', 'voxel-wrap-v1'].includes(o.method) ||
    !/^[a-f0-9]{64}$/.test(o.geometryDigest ?? '') ||
    typeof o.resolution !== 'number' ||
    !Number.isFinite(o.resolution) ||
    o.resolution <= 0 ||
    o.resolution > 1e6 ||
    typeof o.closingRadius !== 'number' ||
    !Number.isFinite(o.closingRadius) ||
    o.closingRadius < 0 ||
    o.closingRadius > 3 * o.resolution * (1 + Number.EPSILON * 8) ||
    typeof o.offset !== 'number' ||
    !Number.isFinite(o.offset) ||
    Math.abs(o.offset) > 3 * o.resolution * (1 + Number.EPSILON * 8)
  )
    fail(
      'Ungültige Make-Solid-Optionen. Positive Rasterweite bis 1.000.000 mm, Schließradius 0 bis 3 Rasterweiten und Versatz von −3 bis +3 Rasterweiten wählen.',
    );
  const maximum = 3 * o.resolution;
  return {
    ...o,
    closingRadius: Math.min(o.closingRadius, maximum),
    offset: Math.max(-maximum, Math.min(maximum, o.offset)),
  };
}
function summary(t) {
  const r = inspectMeshTopology(t, { smallTriangleLimit: 0 });
  return {
    componentCount: r.componentCount,
    boundaryEdges: t.diagnostics.boundaryCount,
    categories: Object.fromEntries(Object.entries(r.categories).map(([k, c]) => [k, c.count])),
  };
}
function triangleBox(p, center, half) {
  const v = p.map((q) => sub(q, center)),
    edges = [sub(v[1], v[0]), sub(v[2], v[1]), sub(v[0], v[2])],
    axes = [[1, 0, 0], [0, 1, 0], [0, 0, 1], cross(edges[0], edges[1])];
  for (const e of edges) axes.push([0, e[2], -e[1]], [-e[2], 0, e[0]], [e[1], -e[0], 0]);
  for (const axis of axes) {
    if (!axis.some((x) => x !== 0)) continue;
    const ds = v.map((q) => dot(q, axis)),
      r = half * axis.reduce((s, x) => s + Math.abs(x), 0);
    if (Math.min(...ds) > r || Math.max(...ds) < -r) return false;
  }
  return true;
}
function createGrid(box, o, signal) {
  const h = o.resolution,
    padding = Math.ceil(o.closingRadius / h) + Math.ceil(Math.abs(o.offset) / h) + 4,
    origin = box.min.map((v) => v - padding * h),
    dimensions = box.max.map((v, k) => Math.ceil((v - box.min[k]) / h) + padding * 2 + 1),
    count = dimensions.reduce((n, v) => n * v, 1);
  if (
    dimensions.some((v) => !Number.isSafeInteger(v) || v > AXIS_LIMIT) ||
    !Number.isSafeInteger(count) ||
    count > MESH_MAKE_SOLID_GRID_LIMIT
  )
    fail(
      'Das Raster wäre zu groß. Eine gröbere Rasterweite wählen (höchstens 500.000 Rasterpunkte und 160 je Achse).',
      'MESH_MAKE_SOLID_LIMIT',
    );
  if (
    origin.some((v) => !Number.isFinite(v)) ||
    !h ||
    h < Math.max(1, ...box.min.map(Math.abs), ...box.max.map(Math.abs)) * Number.EPSILON * 512
  )
    fail('Die Rasterweite ist für diese Objektgröße numerisch nicht sicher darstellbar.');
  const [nx, ny, nz] = dimensions,
    plane = nx * ny,
    index = (x, y, z) => x + y * nx + z * plane,
    point = (x, y, z) => [origin[0] + x * h, origin[1] + y * h, origin[2] + z * h];
  let operations = 0;
  const work = (n) => {
    operations += n;
    if (operations > GRID_WORK_LIMIT)
      fail(
        'Das begrenzte Raster-Arbeitsbudget wurde überschritten. Eine gröbere Rasterweite wählen.',
        'MESH_MAKE_SOLID_LIMIT',
      );
    abort(signal);
  };
  const border = (visit) => {
    for (let z = 0; z < nz; z++)
      for (let y = 0; y < ny; y++)
        for (let x = 0; x < nx; x++)
          if (!x || !y || !z || x === nx - 1 || y === ny - 1 || z === nz - 1) visit(index(x, y, z));
  };
  return {
    h,
    padding,
    origin,
    dimensions,
    count,
    nx,
    ny,
    nz,
    plane,
    index,
    point,
    work,
    border,
    operations: () => operations,
  };
}
/** Exact squared Euclidean distance between grid-center seeds, in cell units.
 * Separable lower envelopes of parabolas keep each transform O(grid size). */
function distanceTransform(mask, wanted, g, signal) {
  const INF = 1e15,
    data = new Float64Array(g.count);
  for (let i = 0; i < data.length; i++) {
    tick(i, signal);
    data[i] = mask[i] === wanted ? 0 : INF;
  }
  g.work(g.count);
  const max = Math.max(...g.dimensions),
    f = new Float64Array(max),
    d = new Float64Array(max),
    v = new Int32Array(max),
    z = new Float64Array(max + 1);
  function line(start, stride, n) {
    for (let q = 0; q < n; q++) f[q] = data[start + q * stride];
    let k = 0;
    v[0] = 0;
    z[0] = -Infinity;
    z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]));
      while (s <= z[k]) {
        k--;
        s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * (q - v[k]));
      }
      v[++k] = q;
      z[k] = s;
      z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) {
      while (z[k + 1] < q) k++;
      d[q] = (q - v[k]) ** 2 + f[v[k]];
    }
    for (let q = 0; q < n; q++) data[start + q * stride] = d[q];
  }
  for (let zz = 0; zz < g.nz; zz++) {
    tick(zz, signal);
    for (let yy = 0; yy < g.ny; yy++) line(g.index(0, yy, zz), 1, g.nx);
  }
  g.work(g.count * 2);
  for (let zz = 0; zz < g.nz; zz++) {
    tick(zz, signal);
    for (let xx = 0; xx < g.nx; xx++) line(g.index(xx, 0, zz), g.nx, g.ny);
  }
  g.work(g.count * 2);
  for (let yy = 0; yy < g.ny; yy++) {
    tick(yy, signal);
    for (let xx = 0; xx < g.nx; xx++) line(g.index(xx, yy, 0), g.plane, g.nz);
  }
  g.work(g.count * 2);
  return data;
}
function fillEnclosed(barrier, g, signal) {
  const outside = new Uint8Array(g.count),
    queue = new Int32Array(g.count);
  let tail = 0;
  g.border((i) => {
    if (!barrier[i] && !outside[i]) {
      outside[i] = 1;
      queue[tail++] = i;
    }
  });
  for (let head = 0; head < tail; head++) {
    tick(head, signal);
    const i = queue[head],
      x = i % g.nx,
      y = Math.floor(i / g.nx) % g.ny,
      z = Math.floor(i / g.plane),
      neighbors = [];
    if (x) neighbors.push(i - 1);
    if (x + 1 < g.nx) neighbors.push(i + 1);
    if (y) neighbors.push(i - g.nx);
    if (y + 1 < g.ny) neighbors.push(i + g.nx);
    if (z) neighbors.push(i - g.plane);
    if (z + 1 < g.nz) neighbors.push(i + g.plane);
    for (const next of neighbors)
      if (!outside[next] && !barrier[next]) {
        outside[next] = 1;
        queue[tail++] = next;
      }
  }
  g.work(tail * 7);
  const solid = new Uint8Array(g.count);
  let interior = 0,
    cells = 0;
  for (let i = 0; i < solid.length; i++) {
    solid[i] = outside[i] ? 0 : 1;
    cells += solid[i];
    if (solid[i] && !barrier[i]) interior++;
  }
  g.work(g.count);
  return { solid, interior, cells };
}
function interpolate(data, g, p) {
  const q = p.map((v, k) => (v - g.origin[k]) / g.h);
  if (q.some((v, k) => v < 0 || v > g.dimensions[k] - 1)) return -g.h * 4;
  const base = q.map((v, k) => Math.min(g.dimensions[k] - 2, Math.max(0, Math.floor(v)))),
    t = q.map((v, k) => v - base[k]);
  let value = 0;
  for (let z = 0; z < 2; z++)
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < 2; x++)
        value +=
          data[g.index(base[0] + x, base[1] + y, base[2] + z)] *
          (x ? t[0] : 1 - t[0]) *
          (y ? t[1] : 1 - t[1]) *
          (z ? t[2] : 1 - t[2]);
  return value;
}
function meshData(m) {
  const raw = m.getMesh(),
    verts = [];
  for (let i = 0; i < raw.vertProperties.length; i += raw.numProp) verts.push(...raw.vertProperties.slice(i, i + 3));
  return { verts, triangles: Array.from(raw.triVerts) };
}
function segmentDistance2(p, a, b) {
  const d = sub(b, a),
    q = sub(p, a),
    s = dot(d, d),
    t = s ? Math.max(0, Math.min(1, dot(q, d) / s)) : 0,
    r = q.map((v, k) => v - t * d[k]);
  return dot(r, r);
}
function pointTriangleDistance2(p, a, b, c) {
  const n = cross(sub(b, a), sub(c, a)),
    l = norm(n);
  if (l) {
    const u = n.map((v) => v / l);
    if (
      [
        [a, b],
        [b, c],
        [c, a],
      ].every(([x, y]) => dot(cross(sub(y, x), sub(p, x)), u) >= 0)
    ) {
      const d = dot(sub(p, a), u);
      return d * d;
    }
  }
  return Math.min(segmentDistance2(p, a, b), segmentDistance2(p, b, c), segmentDistance2(p, c, a));
}
function surfaceIndex(triangles, signal) {
  let visits = 0;
  const items = triangles.map((p, id) => ({ p, box: bounds(p), center: mean(p), id }));
  function tree(list) {
    tick(visits++, signal);
    const min = [Infinity, Infinity, Infinity],
      max = [-Infinity, -Infinity, -Infinity];
    for (const t of list)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], t.box.min[k]);
        max[k] = Math.max(max[k], t.box.max[k]);
      }
    const box = { min, max };
    if (list.length <= 12) return { box, list };
    const ranges = max.map((v, k) => v - min[k]),
      axis = ranges.indexOf(Math.max(...ranges));
    list.sort((a, b) => a.center[axis] - b.center[axis] || a.id - b.id);
    const mid = Math.floor(list.length / 2);
    return { box, a: tree(list.slice(0, mid)), b: tree(list.slice(mid)) };
  }
  const root = tree([...items]),
    boxDistance = (p, b) => p.reduce((s, v, k) => s + Math.max(0, b.min[k] - v, v - b.max[k]) ** 2, 0);
  return {
    samples() {
      const ps = [],
        count = Math.min(items.length, 585);
      for (let i = 0; i < count; i++) {
        const p = items[Math.floor((i * items.length) / count)].p;
        ps.push(...p, mean(p), mean([p[0], p[1]]), mean([p[1], p[2]]), mean([p[2], p[0]]));
      }
      return ps;
    },
    nearest(p) {
      let best = Infinity;
      const stack = [root];
      while (stack.length) {
        tick(visits++, signal);
        if (visits > 2000000)
          fail(
            'Die Vergleichsstichproben überschreiten ihr begrenztes Arbeitsbudget. Ein kleineres Netz verwenden.',
            'MESH_MAKE_SOLID_LIMIT',
          );
        const n = stack.pop();
        if (boxDistance(p, n.box) > best) continue;
        if (n.list) {
          for (const t of n.list) best = Math.min(best, pointTriangleDistance2(p, ...t.p));
        } else {
          const a = boxDistance(p, n.a.box),
            b = boxDistance(p, n.b.box);
          if (a < b) stack.push(n.b, n.a);
          else stack.push(n.a, n.b);
        }
      }
      return Math.sqrt(Math.max(0, best));
    },
  };
}
function compare(before, after, signal) {
  const a = surfaceIndex(before, signal),
    b = surfaceIndex(after, signal),
    pa = a.samples(),
    pb = b.samples();
  let forwardMax = 0,
    reverseMax = 0,
    squares = 0;
  for (let i = 0; i < pa.length; i++) {
    tick(i, signal);
    const d = b.nearest(pa[i]);
    forwardMax = Math.max(forwardMax, d);
    squares += d * d;
  }
  for (let i = 0; i < pb.length; i++) {
    tick(i, signal);
    const d = a.nearest(pb[i]);
    reverseMax = Math.max(reverseMax, d);
    squares += d * d;
  }
  return {
    method: 'deterministic-vertices-edges-centroids',
    sampleCountBefore: pa.length,
    sampleCountAfter: pb.length,
    forwardMax,
    reverseMax,
    maximum: Math.max(forwardMax, reverseMax),
    rms: Math.sqrt(squares / (pa.length + pb.length)),
    approximate: true,
  };
}
function openingProbes(topology, relative, worldAt, field, o, signal) {
  const seen = new Set(),
    probes = [];
  let eligible = 0;
  for (const seed of topology.edges.values())
    if (seed.incidents.length === 1 && !seen.has(seed.id)) {
      abort(signal);
      const ring = [],
        edgeIds = [];
      let edge = seed,
        v = seed.vertices[0],
        valid = true;
      do {
        ring.push(v);
        edgeIds.push(edge.id);
        seen.add(edge.id);
        const next = edge.vertices.find((w) => w !== v),
          at = topology.boundaryAt.get(next) ?? [];
        if (at.length !== 2) {
          valid = false;
          break;
        }
        v = next;
        edge = at.find((e) => e !== edge);
        if (ring.length > 512) {
          valid = false;
          break;
        }
      } while (v !== ring[0] && !seen.has(edge.id));
      if (!valid || v !== ring[0] || ring.length < 3) continue;
      const points = ring.map((id) => relative[id]),
        center = mean(points),
        normal = cross(sub(points[1], points[0]), sub(points[2], points[0])),
        length = norm(normal),
        extent = norm(sub(bounds(points).max, bounds(points).min));
      if (!length || !extent || points.some((p) => Math.abs(dot(sub(p, points[0]), normal)) / length > extent * 1e-7))
        continue;
      const drop = normal.map(Math.abs).indexOf(Math.max(...normal.map(Math.abs))),
        axes = [0, 1, 2].filter((k) => k !== drop),
        poly = points.map((p) => axes.map((k) => p[k])),
        q = axes.map((k) => center[k]);
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++)
        if (
          poly[i][1] > q[1] !== poly[j][1] > q[1] &&
          q[0] < ((poly[j][0] - poly[i][0]) * (q[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]
        )
          inside = !inside;
      if (!inside) continue;
      eligible++;
      if (probes.length < 64) {
        const value = field(center) + o.offset,
          sourceNeighborhoodAmbiguous = ring.some((v) => topology.unsafeBoundaryVertices.has(v));
        probes.push({
          ringId: edgeIds.sort()[0],
          edges: ring.length,
          point: worldAt(center),
          fieldValue: value,
          materialAtPoint: value > 0,
          sourceNeighborhoodAmbiguous,
          ambiguous: sourceNeighborhoodAmbiguous || Math.abs(value) <= o.resolution * 0.75,
        });
      }
    }
  return { probes, eligible };
}

// Preserve a single proven shell, optionally capping one simple planar rim.
// Never treat nested shells, ambiguous rims or intersecting surfaces as solid.
function surfaceCandidate(mesh, topology, signal) {
  const d = topology.diagnostics;
  if (d.nonmanifoldCount || d.orientationCount || d.degenerateCount || d.duplicateCount || d.boundaryCount > 32)
    return null;
  let source = mesh;
  if (d.boundaryCount) {
    const rings = boundaryRings(topology, signal);
    if (
      rings.length !== 1 ||
      rings[0].edgeCount !== d.boundaryCount ||
      topology.triangles + d.boundaryCount - 2 > OUTPUT_LIMIT
    )
      return null;
    try {
      source = fillPlanarHole(
        topology,
        {
          method: 'planar-cap-v1',
          geometryDigest: topology.geometryDigest,
          ringId: rings[0].id,
        },
        { signal },
      ).mesh;
    } catch (error) {
      if (error.code !== 'MESH_HOLE_FILL') throw error;
      return null;
    }
  }
  const triangles = source.triangles.map((v) => topology.representatives[v]);
  // Compact a triangle soup without snapping distinct coordinates together.
  const used = [...new Set(triangles)].sort((a, b) => a - b),
    ids = new Map(used.map((id, i) => [id, i])),
    result = {
      verts: used.flatMap((i) => mesh.verts.slice(3 * i, 3 * i + 3)),
      triangles: triangles.map((id) => ids.get(id)),
    },
    afterTopology = buildMeshSelectionTopology(result, { signal }),
    after = summary(afterTopology);
  if (after.componentCount !== 1 || solidGeometryIssue(result, afterTopology)) return null;
  abort(signal);
  return { result, after };
}

// The conservative mask is still used for flood filling. Locate the interface
// within each intersected cell from the nearest point on the source, without
// depending on triangle winding. Only correct cells with evidence of a filled
// interior and exterior. Keep the finite wrap on unsupported open sheets.
function refineBoundary(g, mask, barrier, solid, displacement, signed, offset, signal) {
  const steps = [1, g.nx, g.plane],
    bias = new Float64Array(g.count);
  let count = 0;
  for (let i = 0; i < g.count; i++) {
    tick(i, signal);
    if (!mask[i]) continue;
    let interior = false,
      exterior = false,
      bridge = false,
      dotProduct = 0;
    for (let z = -1; z <= 1; z++)
      for (let y = -1; y <= 1; y++)
        for (let x = -1; x <= 1; x++) {
          const j = i + x + y * g.nx + z * g.plane;
          if (barrier[j]) {
            if (!mask[j] && Math.abs(x) + Math.abs(y) + Math.abs(z) === 1) bridge = true;
            continue;
          }
          if (solid[j]) interior = true;
          else exterior = true;
          dotProduct +=
            (solid[j] ? 1 : -1) * (x * displacement[3 * i] + y * displacement[3 * i + 1] + z * displacement[3 * i + 2]);
        }
    if (!interior || !exterior) continue;
    const distance = Math.hypot(displacement[3 * i], displacement[3 * i + 1], displacement[3 * i + 2]);
    // A projection exactly on a plane can leave a tangential rounding
    // residual. It is still an interface sample, not a fully filled cell.
    if (distance > g.h * 1e-10 && !dotProduct) continue;
    // Keep a finite attachment where closing added a face-adjacent bridge.
    const measured = Math.sign(dotProduct) * distance;
    const refined = bridge ? Math.max(g.h * 0.125, measured) : measured;
    bias[i] = signed[i] - refined;
    signed[i] = refined;
    count++;
  }
  g.work(g.count);
  // Extend the subcell correction into the band sampled by an offset surface.
  // Don't spread it through a bridge introduced by the closing operation.
  const layers = 1 + Math.ceil(Math.abs(offset) / g.h);
  for (let layer = 1; layer <= layers && count; layer++) {
    const next = new Float64Array(g.count);
    for (let i = g.plane; i < g.count - g.plane; i++) {
      tick(i, signal);
      if (barrier[i] || bias[i] || Math.abs(signed[i]) > layer * g.h) continue;
      let total = 0,
        n = 0;
      for (const step of steps) {
        if (bias[i - step]) {
          total += bias[i - step];
          n++;
        }
        if (bias[i + step]) {
          total += bias[i + step];
          n++;
        }
      }
      if (n) next[i] = total / n;
    }
    for (let i = 0; i < g.count; i++)
      if (next[i]) {
        bias[i] = next[i];
        const value = signed[i] - next[i];
        // The uncut neighbours have a reliable sign from the exterior flood.
        signed[i] = solid[i] ? Math.max(value, g.h * 0.25) : Math.min(value, -g.h * 0.25);
      }
    g.work(2 * g.count);
  }
  return count;
}

function invalidSurface(after) {
  return (
    after.boundaryEdges ||
    ['duplicate', 'degenerate', 'orientation', 'nonmanifoldEdge', 'nonmanifoldVertex'].some(
      (key) => after.categories[key],
    )
  );
}

function wrapSurface({ mesh, topology, relative, used, transform, anchor, o, kernel, signal }) {
  const refine = o.method !== 'voxel-wrap-v1',
    closest = new Vector3(),
    center = new Vector3(),
    triangle = new Triangle(),
    box = bounds(used.map((i) => relative[i])),
    g = createGrid(box, o, signal),
    mask = new Uint8Array(g.count),
    displacement = refine ? new Float64Array(3 * g.count) : null,
    nearest2 = refine ? new Float64Array(g.count).fill(Infinity) : null,
    unique = new Set(),
    sourceTriangles = [];
  let rasterChecks = 0,
    ignoredDegenerateTriangles = 0,
    ignoredDuplicateTriangles = 0;
  for (let f = 0; f < topology.triangles; f++) {
    tick(f, signal);
    const raw = mesh.triangles.slice(f * 3, f * 3 + 3),
      logical = raw.map((v) => topology.representatives[v]),
      key = [...logical].sort((a, b) => a - b).join(':');
    if (topology.bad[f] === 1) {
      ignoredDegenerateTriangles++;
      continue;
    }
    if (unique.has(key)) {
      ignoredDuplicateTriangles++;
      continue;
    }
    unique.add(key);
    const p = raw.map((i) => relative[i]);
    if (!norm(cross(sub(p[1], p[0]), sub(p[2], p[0])))) continue;
    sourceTriangles.push(p);
    if (refine) {
      triangle.a.fromArray(p[0]);
      triangle.b.fromArray(p[1]);
      triangle.c.fromArray(p[2]);
    }
    const b = bounds(p),
      lo = b.min.map((v, k) => Math.max(0, Math.ceil((v - g.origin[k]) / g.h - 0.5 - 1e-10))),
      hi = b.max.map((v, k) => Math.min(g.dimensions[k] - 1, Math.floor((v - g.origin[k]) / g.h + 0.5 + 1e-10)));
    for (let z = lo[2]; z <= hi[2]; z++)
      for (let y = lo[1]; y <= hi[1]; y++)
        for (let x = lo[0]; x <= hi[0]; x++) {
          tick(rasterChecks, signal);
          if (++rasterChecks > RASTER_LIMIT)
            fail(
              'Die Oberflächenrasterung überschreitet ihr begrenztes Arbeitsbudget. Eine gröbere Rasterweite oder kleinere Quelle wählen.',
              'MESH_MAKE_SOLID_LIMIT',
            );
          const position = g.point(x, y, z);
          if (!triangleBox(p, position, g.h * 0.5000000001)) continue;
          const i = g.index(x, y, z);
          mask[i] = 1;
          if (refine) {
            center.fromArray(position);
            triangle.closestPointToPoint(center, closest);
            const d2 = center.distanceToSquared(closest);
            if (d2 < nearest2[i]) {
              nearest2[i] = d2;
              center.sub(closest).toArray(displacement, 3 * i);
            }
          }
        }
  }
  if (!sourceTriangles.length) fail('Die Quelle enthält keine auswertbare Oberfläche.');
  let occupiedSurfaceCells = mask.reduce((s, v) => s + v, 0);
  if (!occupiedSurfaceCells) fail('Die Oberfläche konnte bei dieser Rasterweite nicht erfasst werden.');
  g.border((i) => {
    if (mask[i]) fail('Die Rasterung berührt den äußeren Rechenrand. Keine abgeschnittene Annäherung erzeugen.');
  });
  let barrier = mask;
  if (o.closingRadius > 0) {
    const radius2 = (o.closingRadius / g.h) ** 2,
      distance = distanceTransform(mask, 1, g, signal),
      dilated = new Uint8Array(g.count);
    for (let i = 0; i < dilated.length; i++) dilated[i] = distance[i] <= radius2 + 1e-12 ? 1 : 0;
    g.work(g.count);
    const emptyDistance = distanceTransform(dilated, 0, g, signal);
    barrier = new Uint8Array(g.count);
    for (let i = 0; i < barrier.length; i++) barrier[i] = mask[i] || emptyDistance[i] > radius2 + 1e-12 ? 1 : 0;
    g.work(g.count);
  }
  g.border((i) => {
    if (barrier[i])
      fail('Der Schließradius erreicht den äußeren Rechenrand. Keine abgeschnittene Annäherung erzeugen.');
  });
  const occupiedClosedSurfaceCells = barrier.reduce((s, v) => s + v, 0),
    filled = fillEnclosed(barrier, g, signal),
    insideDistance = distanceTransform(filled.solid, 1, g, signal),
    outsideDistance = distanceTransform(filled.solid, 0, g, signal),
    signed = new Float64Array(g.count);
  for (let i = 0; i < signed.length; i++)
    signed[i] = filled.solid[i]
      ? (Math.sqrt(outsideDistance[i]) - 0.5) * g.h
      : -(Math.sqrt(insideDistance[i]) - 0.5) * g.h;
  g.work(g.count);
  g.border((i) => {
    if (signed[i] + o.offset >= -g.h)
      fail('Die neue Oberfläche wäre am Rechenrand abgeschnitten. Rasterweite oder Versatz ändern.');
  });
  const correctedCells = refine
    ? refineBoundary(g, mask, barrier, filled.solid, displacement, signed, o.offset, signal)
    : 0;
  const field = (p) => interpolate(signed, g, p);
  let levelSetSamples = 0;
  const sdf = (p) => {
    tick(levelSetSamples, signal);
    if (++levelSetSamples > SDF_LIMIT)
      fail(
        'Die Level-Set-Auswertung überschreitet ihr begrenztes Arbeitsbudget. Eine gröbere Rasterweite wählen.',
        'MESH_MAKE_SOLID_LIMIT',
      );
    return field(p);
  };
  // A crossing on a sampling vertex may leave touching fans after float32
  // storage. Retry on shifted sampling lattices of the same continuous field.
  // The part, resolution, level and shared sample budget stay fixed.
  const phases = refine
    ? [
        [0, 0, 0],
        [0.25, 0.25, 0.25],
        [0.13, 0.37, 0.21],
        [0.39, 0.17, 0.43],
      ]
    : [[0, 0, 0]];
  let after, result, samplingPhase;
  for (const phase of phases) {
    samplingPhase = phase;
    const m = kernel.Manifold.levelSet(
      sdf,
      {
        min: g.origin.map((v, k) => v + phase[k] * g.h),
        max: g.dimensions.map((n, k) => g.origin[k] + (n - 1 + phase[k]) * g.h),
      },
      g.h,
      -o.offset,
      refine ? g.h * 0.005 : -1,
    );
    try {
      abort(signal);
      if (m.status() !== 'NoError' || m.isEmpty() || !Number.isFinite(m.volume()) || m.volume() <= 0)
        fail('Diese Rasterweite und dieser Versatz ergeben keinen gültigen positiven Körper.');
      if (m.numTri() > OUTPUT_LIMIT)
        fail(
          'Die Annäherung überschreitet 150.000 Ergebnisdreiecke. Eine gröbere Rasterweite wählen.',
          'MESH_MAKE_SOLID_LIMIT',
        );
      const generated = meshData(m),
        verts = [];
      for (let i = 0; i < generated.verts.length; i += 3) {
        tick(i, signal);
        const p = transform.inverse(generated.verts.slice(i, i + 3)).map((v, k) => v + anchor[k]);
        if (p.some((v) => !Number.isFinite(v)))
          fail('Die neue Annäherung ist in der Quelllage nicht sicher speicherbar.');
        verts.push(...p);
      }
      const triangles = [...generated.triangles];
      if (transform.det < 0)
        for (let i = 0; i < triangles.length; i += 3)
          [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
      result = { verts, triangles };
      const b = m.boundingBox();
      if (
        b.min.some((v, k) => v <= g.origin[k] + g.h * 0.5) ||
        b.max.some((v, k) => v >= g.origin[k] + (g.dimensions[k] - 1.5) * g.h)
      )
        fail('Die erzeugte Annäherung liegt zu nah am äußeren Rechenrand.');

      after = summary(buildMeshSelectionTopology(result, { signal }));
      if (!invalidSurface(after)) break;
    } finally {
      m.delete();
    }
  }
  if (invalidSurface(after)) fail('Die neue Annäherung besitzt keine eindeutige geschlossene Netztopologie.');
  const { verts, triangles } = result;
  const worldAt = (p) => {
      const local = transform.inverse(p).map((v, k) => v + anchor[k]);
      return transform.world(local);
    },
    actualRelative = Array.from({ length: verts.length / 3 }, (_, i) =>
      transform.direction(sub(verts.slice(i * 3, i * 3 + 3), anchor)),
    ),
    actualTriangles = Array.from({ length: triangles.length / 3 }, (_, i) =>
      triangles.slice(i * 3, i * 3 + 3).map((v) => actualRelative[v]),
    ),
    sampledSurfaceDeviation = compare(sourceTriangles, actualTriangles, signal),
    probes = openingProbes(topology, relative, worldAt, field, o, signal);
  return {
    result,
    after,
    details: {
      samplingPhase,
      construction: refine ? 'subcell-wrap' : 'voxel-wrap',
      correctedCells,
      gridDimensions: g.dimensions,
      gridCellCount: g.count,
      gridOrigin: worldAt(g.origin),
      gridPaddingCells: g.padding,
      occupiedSurfaceCells,
      occupiedClosedSurfaceCells,
      closingAddedCells: occupiedClosedSurfaceCells - occupiedSurfaceCells,
      interiorFilledCells: filled.interior,
      solidCells: filled.cells,
      gridOperations: g.operations(),
      rasterChecks,
      levelSetSamples,
      sampledSurfaceDeviation,
      globalSurfaceDeviationBound: null,
      openingProbes: probes.probes,
      eligibleOpeningProbeRings: probes.eligible,
      openingProbeMeaning: 'planar-ring-interior-point-not-entire-opening',
      detailPreservationGuaranteed: false,
      ignoredDegenerateTriangles,
      ignoredDuplicateTriangles,
      surfaceVoxelRule: 'triangle-intersects-world-cell',
      exteriorConnectivity: 6,
      closingMetric: 'euclidean-grid-centers',
    },
  };
}

export function makeSolidMesh(node, options, { kernel, signal } = {}) {
  const o = validateMeshMakeSolidOptions(options),
    mesh = node?.mesh;
  abort(signal);
  if (mesh?.triangles?.length / 3 > MESH_MAKE_SOLID_LIMIT || mesh?.verts?.length / 3 > VERTEX_LIMIT)
    fail(
      `Make Solid unterstützt bis zu ${MESH_EDIT_LABEL} Dreiecke und ${MESH_VERTEX_LABEL} Punkte je Quelle.`,
      'MESH_MAKE_SOLID_LIMIT',
    );
  if (!kernel?.Manifold?.levelSet || !kernel.Mesh)
    fail('Der vorhandene Netz-Rechenkern mit Level-Set-Verfahren ist nicht verfügbar.');
  const topology = buildMeshSelectionTopology(mesh, { signal });
  if (o.geometryDigest !== topology.geometryDigest)
    fail('Die Netzgeometrie wurde geändert. Make Solid erneut öffnen.', 'MESH_MAKE_SOLID_STALE');
  if (node.metadata?.meshProtection?.regions?.length)
    fail(
      'Diese Quelle enthält Schutzbereiche. Eine allgemeine neue Annäherung kann deren exakte Flächen nicht erhalten. Schutzbereiche nur ausdrücklich an einer geeigneten Arbeitskopie freigeben.',
      'MESH_MAKE_SOLID_PROTECTION',
    );
  if (node.meshRole === 'hole') fail('Make Solid benötigt eine sichtbare Material-Netzquelle, kein loses Lochteil.');
  const transform = placement(node.transform),
    anchor = mesh.verts.slice(mesh.triangles[0] * 3, mesh.triangles[0] * 3 + 3),
    worldAnchor = transform.world(anchor),
    relative = new Array(topology.vertices);
  if (
    worldAnchor.some((v) => !Number.isFinite(v)) ||
    o.resolution <= Math.max(1, ...worldAnchor.map(Math.abs)) * Number.EPSILON * 512
  )
    fail(
      'Die Rasterweite ist an dieser weit entfernten Weltlage numerisch nicht sicher darstellbar. Quelle näher am Ursprung verwenden.',
      'MESH_MAKE_SOLID_NUMERIC',
    );
  for (let i = 0; i < relative.length; i++) {
    tick(i, signal);
    relative[i] = transform.direction(sub(mesh.verts.slice(i * 3, i * 3 + 3), anchor));
    if (relative[i].some((v) => !Number.isFinite(v)))
      fail('Die Weltlage überschreitet den numerisch auswertbaren Bereich.');
  }
  const used = [...new Set(mesh.triangles)],
    boundsBefore = bounds(used.map((i) => transform.world(mesh.verts.slice(i * 3, i * 3 + 3)))),
    candidate =
      o.method === 'precision-wrap-v2' && !o.closingRadius && !o.offset
        ? surfaceCandidate(mesh, topology, signal)
        : null;
  let local = null,
    world = null;
  try {
    let output = candidate;
    if (candidate) {
      const patched = !!topology.diagnostics.boundaryCount;
      output.details = {
        construction: patched ? 'planar-cap' : 'verified-surface',
        globalSurfaceDeviationBound: patched ? null : 0,
        detailPreservationGuaranteed: !patched,
        addedTriangles: candidate.result.triangles.length / 3 - topology.triangles,
        gridCellCount: 0,
        rasterChecks: 0,
        levelSetSamples: 0,
        openingProbes: [],
      };
    } else {
      output = wrapSurface({ mesh, topology, relative, used, transform, anchor, o, kernel, signal });
    }
    const { result, after, details } = output;
    const { verts, triangles } = result;
    const raw = new kernel.Mesh({
      numProp: 3,
      vertProperties: new Float32Array(verts),
      triVerts: new Uint32Array(triangles),
    });
    raw.merge();
    local = new kernel.Manifold(raw);
    if (local.status() !== 'NoError' || local.isEmpty() || local.volume() <= 0)
      fail('Die gespeicherte Annäherung ist in dieser affinen Quelllage kein gültiger positiver Körper.');
    world = local.transform(node.transform);
    if (world.status() !== 'NoError' || !Number.isFinite(world.volume()) || world.volume() <= 0)
      fail('Die gespeicherte Annäherung besteht die unabhängige Weltkörperprüfung nicht.');
    const before = summary(topology),
      boundsAfter = bounds(
        Array.from({ length: verts.length / 3 }, (_, i) => transform.world(verts.slice(i * 3, i * 3 + 3))),
      ),
      boundsDifference = Math.max(
        ...boundsBefore.min.map((v, k) => Math.abs(v - boundsAfter.min[k])),
        ...boundsBefore.max.map((v, k) => Math.abs(v - boundsAfter.max[k])),
      );
    abort(signal);
    return {
      mesh: result,
      report: {
        method: o.method,
        resolution: o.resolution,
        closingRadius: o.closingRadius,
        offset: o.offset,
        beforeTriangles: topology.triangles,
        afterTriangles: triangles.length / 3,
        ...details,
        componentsAfter: after.componentCount,
        volumeBefore: null,
        volumeAfter: world.volume(),
        volumeDifference: null,
        boundsBefore,
        boundsAfter,
        boundsDifference,
        boundaryEdgesBefore: before.boundaryEdges,
        boundaryEdgesAfter: after.boundaryEdges,
        topologyBefore: before,
        topologyAfter: after,
        sourceSolidProven: false,
        resultSolidProven: true,
        sourceUnchanged: true,
        protectedSourceAllowed: false,
        numericalAllowance:
          Math.max(1, ...boundsBefore.min.map(Math.abs), ...boundsBefore.max.map(Math.abs)) * Number.EPSILON * 512,
        budgets: {
          gridCells: MESH_MAKE_SOLID_GRID_LIMIT,
          axis: AXIS_LIMIT,
          rasterChecks: RASTER_LIMIT,
          gridOperations: GRID_WORK_LIMIT,
          levelSetSamples: SDF_LIMIT,
          outputTriangles: OUTPUT_LIMIT,
        },
      },
    };
  } finally {
    world?.delete();
    local?.delete();
  }
}
