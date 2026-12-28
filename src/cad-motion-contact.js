import { Box3, Matrix4, Ray, Triangle, Vector3 } from 'three';

// Trees live in the saved world pose, including any initial scale or shear.
// Joint deltas must be rigid to compare radii and distances in this frame.
const vec = (p) => new Vector3().fromArray(p);
const eps = 1e-6;
const rayDirection = new Vector3(1, 0.327195, 0.183167).normalize();

function tree(items, compact) {
  const box = new Box3();
  for (const t of items) box.expandByPoint(t.a).expandByPoint(t.b).expandByPoint(t.c);
  if (items.length <= 12) return { box, items: compact ? true : items };
  const size = box.getSize(new Vector3()),
    k = size.x > size.y ? (size.x > size.z ? 'x' : 'z') : size.y > size.z ? 'y' : 'z';
  const cut = (box.min[k] + box.max[k]) * 1.5;
  let left = [],
    right = [];
  for (const t of items) (t.a[k] + t.b[k] + t.c[k] < cut ? left : right).push(t);
  if (Math.min(left.length, right.length) < items.length / 10) {
    const n = items.length >> 1;
    left = items.slice(0, n);
    right = items.slice(n);
  }
  return { box, left: tree(left, compact), right: tree(right, compact) };
}

export function triangleTree(records, compact = false) {
  const items = [];
  for (const record of records ?? []) {
    const { mesh, transform } = record;
    const points = mesh?.vertices ?? mesh?.verts,
      idx = mesh?.triangles;
    if (
      !points?.length ||
      points.length % 3 ||
      !idx?.length ||
      idx.length % 3 ||
      !points.every(Number.isFinite) ||
      transform?.length !== 16 ||
      !transform.every(Number.isFinite)
    )
      return null;
    const m = new Matrix4().fromArray(transform);
    const v = [];
    for (let i = 0; i < points.length; i += 3) v.push(new Vector3().fromArray(points, i).applyMatrix4(m));
    for (let i = 0; i < idx.length; i += 3) {
      const a = v[idx[i]],
        b = v[idx[i + 1]],
        c = v[idx[i + 2]];
      if (!a || !b || !c) return null;
      const t = new Triangle(a, b, c);
      if (t.getArea() > 0) items.push(t);
    }
  }
  return items.length ? tree(items, compact) : null;
}

function visit(node, filter, fn) {
  if (!filter(node.box)) return false;
  return node.items ? node.items.some(fn) : visit(node.left, filter, fn) || visit(node.right, filter, fn);
}

function outside(node, point) {
  if (!node.box.containsPoint(point)) return true;
  const ray = new Ray(point, rayDirection),
    q = new Vector3(),
    hits = [];
  visit(
    node,
    (b) => ray.intersectsBox(b),
    (t) => {
      if (ray.intersectTriangle(t.a, t.b, t.c, false, q)) hits.push(q.distanceTo(point));
      return false;
    },
  );
  hits.sort((a, b) => a - b);
  return hits.length % 2 === 0 && hits.every((x, i) => !i || x - hits[i - 1] > eps);
}

// Closest points on two finite segments, also for zero-length axes.
export function segmentDistance(a, b, c, d, where) {
  const u = b.clone().sub(a),
    v = d.clone().sub(c),
    w = a.clone().sub(c);
  const A = u.dot(u),
    B = u.dot(v),
    C = v.dot(v),
    D = u.dot(w),
    E = v.dot(w);
  const det = A * C - B * B,
    clamp = (x) => Math.max(0, Math.min(1, x));
  let s = det > 0 ? clamp((B * E - C * D) / det) : 0;
  let t = C ? (B * s + E) / C : 0;
  if (!C || t < 0 || t > 1) {
    t = clamp(t);
    s = A ? clamp((t * B - D) / A) : 0;
  }
  where.copy(a).addScaledVector(u, s);
  return where.distanceTo(v.multiplyScalar(t).add(c));
}

function surfaceDistance(node, a, b, pad, closest) {
  const bounds = new Box3().setFromPoints([a, b]).expandByScalar(pad);
  const dir = b.clone().sub(a),
    length = dir.length(),
    ray = new Ray(a, dir.normalize());
  let best = Infinity;
  const tmp = new Vector3();
  function update(distance, p) {
    if (distance < best) {
      best = distance;
      closest.copy(p);
    }
  }
  visit(
    node,
    (box) => bounds.intersectsBox(box),
    (t) => {
      if (length && ray.intersectTriangle(t.a, t.b, t.c, false, tmp) && tmp.distanceTo(a) <= length) {
        update(0, tmp);
        return true;
      }
      update(t.closestPointToPoint(a, tmp).distanceTo(a), a);
      update(t.closestPointToPoint(b, tmp).distanceTo(b), b);
      update(segmentDistance(a, b, t.a, t.b, tmp), tmp);
      update(segmentDistance(a, b, t.b, t.c, tmp), tmp);
      update(segmentDistance(a, b, t.c, t.a, tmp), tmp);
      return best === 0;
    },
  );
  return best;
}

export function rigidDelta(delta) {
  const m = new Matrix4().fromArray(delta);
  const r = m.clone().setPosition(0, 0, 0);
  return r
    .clone()
    .transpose()
    .multiply(r)
    .elements.every((x, i) => Math.abs(x - (i % 5 === 0 ? 1 : 0)) < 1e-8)
    ? m
    : null;
}

export function contactResolver(recordsFor) {
  const cache = new Map();
  const clusters = new Map();
  function getBoundsTree(id) {
    if (cache.has(id)) return cache.get(id);
    if (!clusters.has(id)) clusters.set(id, triangleTree(recordsFor(id), true));
    return clusters.get(id);
  }
  function getTree(id) {
    if (!cache.has(id)) cache.set(id, triangleTree(recordsFor(id)));
    return cache.get(id);
  }
  function test(id, report, d, moves) {
    const delta = moves.get(id)?.delta;
    const mat = delta ? rigidDelta(delta) : moves.has(id) ? null : new Matrix4();
    const node = getTree(id);
    const owner = id === d.leftId || id === d.rightId;
    const fallback = {
      id,
      status: 'unknown',
      point:
        id === d.leftId
          ? report.start
          : id === d.rightId
            ? report.end
            : report.points[Math.floor(report.points.length / 2)],
    };
    // At a socket a hit on the union box doesn't identify where the permitted
    // contact ends. Do not silently drop it or call it penetration.
    if (!node || !mat) return fallback;
    const inv = mat.clone().invert();
    const points = report.points.map((p) => vec(p).applyMatrix4(inv));
    const radius = d.diameter / 2;
    const error =
      (report.minRadius
        ? 2 * report.minRadius * Math.sin(d.length / (4 * report.minRadius * (points.length - 1))) ** 2
        : 0) + eps;
    const pad = radius + d.clearance + error;
    if (owner) {
      // A single radius at the terminal can touch the socket. Keep any
      // overlap beyond this zone unresolved, even for an embedded connector.
      if (id === d.rightId) points.reverse();
      const p = points[0];
      const i = points.findIndex((q) => q.distanceTo(p) > pad + eps);
      if (i < 1) return fallback;
      let a = points[i - 1].clone(),
        b = points[i].clone();
      for (let j = 0; j < 26; j++) {
        const mid = a.clone().lerp(b, 0.5);
        if (mid.distanceTo(p) > pad + eps) b = mid;
        else a = mid;
      }
      points.splice(0, i, b);
    }
    const point = new Vector3(),
      tmp = new Vector3();
    let best = Infinity;
    for (let i = 1; i < points.length; i++) {
      const gap = surfaceDistance(node, points[i - 1], points[i], pad, tmp);
      if (gap < best) {
        best = gap;
        point.copy(tmp);
      }
      if (best < radius - error) break;
    }
    if (best > pad) return outside(node, points[0]) ? null : fallback;
    if (owner) return { ...fallback, point: point.applyMatrix4(mat).toArray() };
    return {
      id,
      status: best < radius - error ? 'contact' : 'near',
      point: point.applyMatrix4(mat).toArray(),
      gap: best - radius,
    };
  }
  return { getBoundsTree, test };
}

export function refineCable(raw, definition, moves, resolver) {
  if (!raw.blockers.length) return raw;
  const contacts = raw.blockers.map((id) => resolver.test(id, raw, definition, moves)).filter(Boolean);
  const other = raw.warnings.slice(0, -1);
  const hit = contacts.some((c) => c.status === 'contact');
  const message = hit
    ? 'Kontakt am Dreiecksnetz.'
    : contacts.length
      ? 'Abstand knapp oder Kontakt ungeklärt.'
      : 'Kein Kontakt am geprüften Dreiecksnetz.';
  const warnings = contacts.length ? [...other, message] : other;
  return {
    ...raw,
    boxCandidates: raw.blockers,
    blockers: contacts.map((c) => c.id),
    contacts,
    warnings,
    ok: !warnings.length,
    uncertain: !hit && !other.length && contacts.length > 0,
    summary: raw.summary.replace(raw.warnings.at(-1), message),
  };
}
