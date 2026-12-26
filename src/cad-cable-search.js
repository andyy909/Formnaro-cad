// Coordinates are in mm. Each signed direction is ±1, ±2 or ±3 for X, Y, Z.
// Obstacles have already been inflated by cable radius plus requested clearance.
const axes = [0, 1, 2],
  eps = 1e-6;
export const axisOf = (dir) => Math.abs(dir) - 1;
export function step(p, dir, length) {
  const q = [...p];
  q[axisOf(dir)] += Math.sign(dir) * length;
  return q;
}
const outside = (value, b, k) => value < b.min[k] - eps || value > b.max[k] + eps;
const key = (p) => p.join(',');
const manhattan = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

// Slab test for the arbitrary-angle straight connection. Touching the
// inflated box is treated as blocked, so numerical ties favor more clearance.
function intersectsLine(a, b, box) {
  let lo = 0,
    hi = 1;
  for (const i of axes) {
    const d = b[i] - a[i];
    if (Math.abs(d) < eps) {
      if (outside(a[i], box, i)) return false;
      continue;
    }
    const u = (box.min[i] - eps - a[i]) / d,
      v = (box.max[i] + eps - a[i]) / d;
    lo = Math.max(lo, Math.min(u, v));
    hi = Math.min(hi, Math.max(u, v));
    if (lo > hi) return false;
  }
  return true;
}
function aligned(from, to, dir) {
  if (!dir) return true;
  const k = axisOf(dir);
  return (to[k] - from[k]) * dir > 0 && axes.every((i) => i === k || from[i] === to[i]);
}

// A quarter-circle intersects a rectangle in its positive quadrant iff
// its radius is between the nearest and furthest radii of the intersection.
export function elbowBlocked(corner, incoming, outgoing, r, boxes) {
  const i = axisOf(incoming),
    j = axisOf(outgoing),
    k = 3 - i - j;
  const cx = corner[i] - Math.sign(incoming) * r,
    cy = corner[j] + Math.sign(outgoing) * r;
  for (const b of boxes) {
    if (outside(corner[k], b, k)) continue;
    const x1 = incoming > 0 ? b.min[i] - cx : cx - b.max[i],
      x2 = incoming > 0 ? b.max[i] - cx : cx - b.min[i];
    if (x2 < -eps || x1 > r + eps) continue;
    const y1 = outgoing < 0 ? b.min[j] - cy : cy - b.max[j],
      y2 = outgoing < 0 ? b.max[j] - cy : cy - b.min[j];
    if (y2 < -eps || y1 > r + eps) continue;
    if (Math.hypot(Math.max(0, x1), Math.max(0, y1)) <= r + eps && Math.hypot(x2, y2) >= r - eps) return true;
  }
  return false;
}
function queue() {
  const heap = [];
  return {
    push(entry) {
      let i = heap.length;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (heap[parent].score <= entry.score) break;
        heap[i] = heap[parent];
        i = parent;
      }
      heap[i] = entry;
    },
    take() {
      if (!heap.length) return;
      const result = heap[0],
        last = heap.pop();
      if (heap.length) {
        let i = 0;
        for (;;) {
          let child = 2 * i + 1;
          if (child >= heap.length) break;
          if (child + 1 < heap.length && heap[child + 1].score < heap[child].score) child++;
          if (heap[child].score >= last.score) break;
          heap[i] = heap[child];
          i = child;
        }
        heap[i] = last;
      }
      return result;
    },
  };
}

// Compressed rectilinear grid. Keep the port coordinates, approach lengths,
// nearby obstacle silhouettes and three global bypass lanes on each side.
function lanes(ports, boxes, r, margin, limit) {
  const lo = axes.map((i) => Math.min(...ports.map((p) => p.point[i]))),
    hi = axes.map((i) => Math.max(...ports.map((p) => p.point[i])));
  const proximity = (b) => axes.reduce((s, k) => s + Math.max(0, lo[k] - b.max[k], b.min[k] - hi[k]), 0);
  const ordered = boxes.map((box) => ({ box, cost: proximity(box) })).sort((a, b) => a.cost - b.cost);
  return axes.map((i) => {
    const coords = new Set(ports.map((p) => p.point[i]));
    const add = (x) => {
      if (Math.abs(x) < 100000 - margin && ![...coords].some((v) => Math.abs(v - x) < eps)) coords.add(x);
    };
    const gap = 0.05;
    for (const sign of [-1, 1]) {
      const exterior = sign < 0 ? lo[i] : hi[i];
      const far =
        sign < 0 ? Math.min(lo[i], ...boxes.map((b) => b.min[i])) : Math.max(hi[i], ...boxes.map((b) => b.max[i]));
      for (const v of [
        exterior + sign * (r + margin + gap),
        exterior + sign * (2 * r + margin + gap),
        far + sign * (r + gap),
      ])
        add(v);
    }
    add((lo[i] + hi[i]) / 2);
    for (const p of ports) if (p.dir && axisOf(p.dir) === i) add(p.point[i] + Math.sign(p.dir) * (r + margin + gap));
    for (const { box } of ordered) {
      if (coords.size >= limit) break;
      add(box.min[i] - r - gap);
      add(box.max[i] + r + gap);
      add(box.min[i] - gap);
      add(box.max[i] + gap);
    }
    return [...coords].sort((a, b) => a - b);
  });
}

function search(starts, ends, boxes, r, coords, budget) {
  const targets = new Map(ends.map((e) => [key(e.point), e]));
  const best = new Map(),
    frontier = queue();
  const estimate = (p) => Math.min(...ends.map((e) => manhattan(p, e.point)));
  for (const port of starts) frontier.push({ p: port.point, port, cost: 0, depth: 0, score: estimate(port.point) });
  const spans = new Map();
  function slabs(p, i) {
    const j = (i + 1) % 3,
      k = (i + 2) % 3,
      id = i + ':' + p[j] + ':' + p[k];
    if (!spans.has(id))
      spans.set(
        id,
        boxes.filter((b) => !outside(p[j], b, j) && !outside(p[k], b, k)),
      );
    return spans.get(id);
  }
  let node;
  while ((node = frontier.take())) {
    if (node.goal) {
      const result = [];
      for (let v = node; v; v = v.prev) result.push(v.p);
      return result.reverse();
    }
    if (node.depth >= 22 || (node.id && best.get(node.id) < node.cost)) continue;
    const { p, dir, port } = node;
    for (const i of axes) {
      if ((dir && axisOf(dir) === i) || (port?.dir && axisOf(port.dir) !== i)) continue;
      const relevant = slabs(p, i);
      for (const sign of [-1, 1]) {
        const next = sign * (i + 1);
        if (port?.dir && next !== port.dir) continue;
        if (dir && elbowBlocked(p, dir, next, r, boxes)) continue;
        for (const coordinate of coords[i]) {
          const length = sign * (coordinate - p[i]);
          if (length < 0.02) continue;
          if (++budget.attempts > budget.limit) return;
          const q = [...p];
          q[i] = coordinate;
          const goal = targets.get(key(q));
          if (goal?.dir && goal.dir !== -next) continue;
          // Room for both tangent offsets and a non-degenerate straight span.
          if (length < (dir ? r : 0) + (goal ? 0 : r) + 0.02) continue;
          const id = key(q) + ':' + next;
          const cost = node.cost + length + (dir ? r * 0.15 : 0);
          if (best.has(id) && best.get(id) <= cost) continue;
          if (
            relevant.some(
              (b) =>
                b.id !== port?.owner &&
                b.id !== goal?.owner &&
                Math.min(coordinate, p[i]) <= b.max[i] + eps &&
                Math.max(coordinate, p[i]) >= b.min[i] - eps,
            )
          )
            continue;
          best.set(id, cost);
          frontier.push({
            p: q,
            prev: node,
            dir: next,
            id,
            goal,
            cost,
            depth: node.depth + 1,
            score: cost + estimate(q),
          });
        }
      }
    }
  }
}

export function searchCable(starts, ends, boxes, r, margin) {
  const blocks = (p, b) => b.id !== p.owner && axes.every((i) => !outside(p.point[i], b, i));
  const clear = (p) => !boxes.some((b) => blocks(p, b));
  const from = starts.filter(clear),
    to = ends.filter(clear);
  if (!from.length || !to.length) {
    const ports = !from.length ? starts : ends;
    return {
      blocked: !from.length ? 'Start' : 'Ziel',
      blockers: boxes.filter((b) => ports.some((p) => blocks(p, b))).map((b) => b.id),
    };
  }
  let length = Infinity,
    corners;
  for (const a of from)
    for (const b of to) {
      const distance = Math.hypot(...a.point.map((v, k) => v - b.point[k]));
      if (
        distance < 0.02 ||
        distance >= length ||
        !aligned(a.point, b.point, a.dir) ||
        !aligned(b.point, a.point, b.dir)
      )
        continue;
      if (boxes.some((o) => o.id !== a.owner && o.id !== b.owner && intersectsLine(a.point, b.point, o))) continue;
      length = distance;
      corners = [a.point, b.point];
    }
  if (corners) return { corners, attempts: 0 };
  let attempts = 0;
  for (const [limit, edges] of [
    [22, 60000],
    [44, 260000],
  ]) {
    const coords = lanes([...from, ...to], boxes, r, margin, limit);
    const budget = { limit: edges, attempts: 0 };
    corners = search(from, to, boxes, r, coords, budget);
    attempts += budget.attempts;
    if (corners) return { corners, attempts };
  }
  return { attempts };
}
