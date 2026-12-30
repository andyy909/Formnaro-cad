// Read-only XY gantry planner. All lengths are mm, all angles absolute degrees.
// Search is conservative: no path in this roadmap is not proof of infeasibility.
const rad = Math.PI / 180;
const near = (x, y) => Math.abs(x - y) < 1e-7;
const same = (a, b) => a.every((v, i) => near(v, b[i]));
const point = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);
const duration = (p, q, v) => Math.max(...q.map((x, i) => Math.abs(x - p[i]) / v[i]));
const positive = (x) => Number.isFinite(x) && x > 0;
const vector = (p) => Array.isArray(p) && p.length === 3 && p.every(Number.isFinite);
const check = (condition, detail) => {
  if (!condition) throw Object.assign(Error(detail), { code: 'JOINT_PATH_INPUT' });
};
const rounded = (x) => Math.round(x * 1e7) / 1e7;
const unique = (a) => [...new Set(a.map(rounded))].sort((a, b) => a - b);

export const jointPathContract =
  'Read-only app/planJointPath for XY gantries with two gear-coupled rectangular loads on Z spindles, zero home and fixed axis-aligned boxes. Options: goal:[X,Y,A], clearance:mm, maxSteps, stops?:[[X,Y,A]], speeds?:[mm/s,mm/s,deg/s], maxSeconds?. Add points:[[X,Y,A],...] to check your own path, omitting the start. Returns absolute points, simultaneous linear travel time and conservative continuous clearance. A failed search is inconclusive. Only status clear is certified for this model. Spatial mode: add axes:[independent joint IDs in order], goal and all points in those absolute coordinates, stops optional. obstacles:[fixed root IDs] defaults to all fixed bodies, zones:[{center:[x,y,z],size:[dx,dy,dz]}] are extra fixed world boxes, selfPairs:[[jointA,jointB]] selects moving group pairs. Only these obstacles and pairs are checked by continuous conservative rigid envelopes. Cables and dynamics excluded. With axes, toolTarget:{axis,home,position,rotation,seed} solves a TCP target (home and position xyz mm, rotation XYZ degrees relative to home, seed joint vector). Alternatively cell:{stations,parts,grips} and transfers:[part>station@grip strings] simulate pickup, transit, release and return.';

function gantry(project, clearance) {
  const joints = project.joints?.joints ?? [],
    gears = project.joints?.gears ?? [];
  const byId = (id) => joints.find((j) => j.id === id);
  const x = joints.find((j) => j.kind === 'prismatic' && same(j.childFrame.slice(8, 11), [1, 0, 0]));
  const y = joints.find((j) => j.kind === 'prismatic' && j.parentId === x?.childId);
  const g = gears[0],
    a = byId(g?.jointA),
    b = byId(g?.jointB);
  const unsupported =
    'Benötigt einen unverdrehten XY-Schlitten mit zwei zentrischen Z-Drehachsen in Nullstellung und außenverzahnten Quaderlasten.';
  check(
    joints.length === 4 &&
      gears.length === 1 &&
      g.kind === 'external' &&
      g.axisSign === 1 &&
      g.phase === 0 &&
      x &&
      y &&
      same(y.childFrame.slice(8, 11), [0, 1, 0]) &&
      joints.every((j) => j.value === 0 && j.limits) &&
      !project.joints.drives?.length &&
      [a, b].every(
        (j) =>
          j?.kind === 'revolute' &&
          j.parentId === y.childId &&
          same(j.childFrame.slice(8, 11), [0, 0, 1]) &&
          near(j.childFrame[12], 0) &&
          near(j.childFrame[13], 0),
      ),
    unsupported,
  );
  const ratio = g.teethA / g.teethB;
  const limits = [x, y, a].map((j) => [j.limits.min, j.limits.max]);
  limits[2] = [Math.max(limits[2][0], -b.limits.max / ratio), Math.min(limits[2][1], -b.limits.min / ratio)];
  check(
    positive(ratio) &&
      positive(clearance) &&
      project.nodes.length <= 69 &&
      limits.every(([l, h]) => Number.isFinite(l) && Number.isFinite(h) && l <= 0 && h >= 0),
    'Grenzen, Abstand oder Anzahl der Hindernisse prüfen.',
  );
  const boxes = project.nodes.map((n) => {
    const t = n.transform,
      size = n.recipe?.size;
    check(
      n.kind === 'cad' &&
        n.solid &&
        n.source === 'native' &&
        n.recipe?.type === 'box' &&
        vector(size) &&
        size.every(positive) &&
        same(t.slice(0, 12), [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]),
      'Nur achsparallele native Quader in der Ausgangslage sind unterstützt.',
    );
    return { id: n.id, c: t.slice(12, 15), h: size.map((s) => s / 2) };
  });
  const box = (id) => boxes.find((n) => n.id === id);
  const carriers = [x.parentId, x.childId, y.childId].map(box);
  const loads = [a, b].map((j, i) => {
    const n = box(j.childId);
    return { ...n, k: i ? -ratio : 1, r: Math.hypot(n.h[0], n.h[1]) };
  });
  const verticalGap = (p, q) => Math.abs(p.c[2] - q.c[2]) - p.h[2] - q.h[2];
  const [u, v] = loads;
  check(
    Math.hypot(u.c[0] - v.c[0], u.c[1] - v.c[1]) >= u.r + v.r + clearance,
    'Freiraum zwischen den beiden Lasten ist nicht gesichert.',
  );
  const obstacles = boxes.filter((o) => !carriers.includes(o) && !loads.some((l) => l.id === o.id));
  check(
    carriers.every((c, i) =>
      [...loads, ...obstacles, ...carriers.slice(i + 1)].every((o) => verticalGap(c, o) >= clearance),
    ),
    'Schlitten und Träger müssen in getrennten Höhen über oder unter dem Arbeitsraum liegen.',
  );
  const pairs = loads.flatMap((l) =>
    obstacles
      .filter((o) => verticalGap(l, o) < clearance)
      .map((o) => ({
        l,
        id: o.id,
        x: o.c[0] - l.c[0],
        y: o.c[1] - l.c[1],
        w: o.h[0],
        h: o.h[1],
      })),
  );
  return { limits, loads, pairs, clearance, axes: [x.id, y.id, a.id], ratio };
}

function span(l, angle) {
  if (angle === null) return [l.r, l.r];
  const c = Math.abs(Math.cos(l.k * angle * rad)),
    s = Math.abs(Math.sin(l.k * angle * rad));
  return [c * l.h[0] + s * l.h[1], s * l.h[0] + c * l.h[1]];
}

// A fixed orientation uses its projected half sizes. During any rotation
// the swept load is contained in the moving disk with half-diagonal radius.
function obstacles(m, a) {
  return m.pairs.map(({ l, x, y, w, h }) => {
    const [dx, dy] = span(l, a),
      pad = m.clearance + 0.001;
    return [x - w - dx - pad, x + w + dx + pad, y - h - dy - pad, y + h + dy + pad];
  });
}
function hit(rects, p, q) {
  // Parametric segment vs expanded obstacles, including both endpoints.
  for (const r of rects) {
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 2; i++) {
      const d = q[i] - p[i],
        u = r[2 * i] - p[i],
        v = r[2 * i + 1] - p[i];
      if (!d) {
        if (u > 0 || v < 0) {
          lo = 2;
          break;
        }
      } else {
        lo = Math.max(lo, (d > 0 ? u : v) / d);
        hi = Math.min(hi, (d > 0 ? v : u) / d);
      }
    }
    if (lo <= hi) return true;
  }
  return false;
}

// Independent continuous certificate for a proposed segment. At its midpoint
// project onto both boxes' axes. A separating gap can shrink by at most
// the projected translation plus the farthest corner's angular travel.
function certify(m, p, q, stats, signal) {
  let lower = Infinity;
  function visit(lo, hi, depth) {
    signal?.throwIfAborted();
    if (++stats.samples > 120000) return { status: 'unresolved' };
    const mid = (lo + hi) / 2,
      [x, y, a] = point(p, q, mid),
      half = (hi - lo) / 2;
    let bound = Infinity;
    for (const pair of m.pairs) {
      const { l, w, h } = pair,
        dx = pair.x - x,
        dy = pair.y - y;
      const c = Math.cos(a * l.k * rad),
        s = Math.sin(a * l.k * rad);
      const turn = Math.abs((q[2] - p[2]) * l.k) * rad * l.r;
      let gap = -Infinity,
        safe = -Infinity;
      for (const [u, v] of [
        [1, 0],
        [0, 1],
        [c, s],
        [-s, c],
      ]) {
        const d =
          Math.abs(dx * u + dy * v) -
          Math.abs(u) * w -
          Math.abs(v) * h -
          Math.abs(c * u + s * v) * l.h[0] -
          Math.abs(-s * u + c * v) * l.h[1];
        gap = Math.max(gap, d);
        safe = Math.max(safe, d - half * (Math.abs((q[0] - p[0]) * u + (q[1] - p[1]) * v) + turn));
      }
      if (gap <= 0) return { status: 'collision', load: l.id, wall: pair.id, at: mid };
      if (gap < m.clearance) {
        // A corner and its nearest point on the other box give an upper
        // bound. Never classify failure from a small lower bound alone.
        let upper = Infinity;
        for (const u of [-1, 1])
          for (const v of [-1, 1]) {
            const ax = c * u * l.h[0] - s * v * l.h[1] - dx,
              ay = s * u * l.h[0] + c * v * l.h[1] - dy;
            const bx = dx + u * w,
              by = dy + v * h;
            upper = Math.min(
              upper,
              Math.hypot(Math.max(0, Math.abs(ax) - w), Math.max(0, Math.abs(ay) - h)),
              Math.hypot(
                Math.max(0, Math.abs(c * bx + s * by) - l.h[0]),
                Math.max(0, Math.abs(-s * bx + c * by) - l.h[1]),
              ),
            );
          }
        if (upper < m.clearance - 1e-9)
          return { status: 'clearanceViolation', load: l.id, wall: pair.id, at: mid, distance: upper };
      }
      bound = Math.min(bound, safe);
    }
    if (bound >= m.clearance + 1e-9) {
      lower = Math.min(lower, bound);
      return null;
    }
    if (depth >= 17) return { status: 'unresolved', at: mid };
    return visit(lo, mid, depth + 1) ?? visit(mid, hi, depth + 1);
  }
  return visit(0, 1, 0) ?? { status: 'clear', lowerBound: Number.isFinite(lower) ? lower : null };
}

function orientations(m) {
  // Minimize the maximum projected width of the geared pair along each axis.
  const [min, max] = m.limits[2],
    angles = [0, min, max];
  check((max - min) * Math.max(1, m.ratio) <= 7200, 'Winkelbereich für die Suche zu groß.');
  for (const l of m.loads) {
    const step = 90 / Math.abs(l.k);
    for (let k = Math.ceil(min / step); k <= Math.floor(max / step); k++) angles.push(k * step);
  }
  const cuts = unique(angles),
    out = [0];
  for (const dim of [0, 1]) {
    const cost = (a) => Math.max(...m.loads.map((l) => span(l, a)[dim]));
    let best = 0;
    for (let i = 1; i < cuts.length; i++) {
      let lo = cuts[i - 1],
        hi = cuts[i];
      for (let j = 0; j < 44; j++) {
        const s = (2 * lo + hi) / 3,
          t = (lo + 2 * hi) / 3;
        if (cost(s) < cost(t)) hi = t;
        else lo = s;
      }
      for (const v of [cuts[i - 1], cuts[i], (lo + hi) / 2]) {
        if (cost(v) < cost(best) - 1e-7 || (near(cost(v), cost(best)) && Math.abs(v) < Math.abs(best))) best = v;
      }
    }
    out.push(rounded(best));
  }
  return unique(out).filter((a) => a >= min && a <= max);
}

// Slice each orientation's configuration space at obstacle events. Centers
// of the open intervals are candidates even for sub-millimeter slots.
function coordinates(limits, layers, d, start, end) {
  const [low, high] = limits[d],
    [bottom, top] = limits[1 - d];
  const values = [start[d], end[d], (low + high) / 2];
  const i = 2 * d,
    j = 2 - i;
  for (const rects of layers) {
    const cuts = unique([bottom, top, ...rects.flatMap((r) => [r[j], r[j + 1]]).filter((v) => v > bottom && v < top)]);
    const ordered = rects.slice().sort((a, b) => a[i] - b[i]);
    for (let k = 1; k < cuts.length; k++) {
      const v = (cuts[k] + cuts[k - 1]) / 2;
      let edge = low;
      for (const r of ordered) {
        if (v < r[j] || v > r[j + 1] || r[i + 1] <= edge) continue;
        if (r[i] > edge) values.push((edge + Math.min(high, r[i])) / 2);
        edge = r[i + 1];
        if (edge >= high) break;
      }
      if (edge < high) values.push((edge + high) / 2);
    }
  }
  return unique(values).filter((v) => v >= low && v <= high);
}

async function road(m, start, end, speeds, signal) {
  const angles = unique([...orientations(m), start[2], end[2]]);
  const layers = angles.map((a) => obstacles(m, a)),
    disk = obstacles(m, null);
  const x = coordinates(m.limits, layers, 0, start, end),
    y = coordinates(m.limits, layers, 1, start, end);
  if (x.length * y.length * angles.length > 18000) return null;
  const nodes = [],
    lines = new Map();
  for (let k = 0; k < angles.length; k++)
    for (const u of x)
      for (const v of y) {
        const p = [u, v, angles[k]];
        if (hit(layers[k], p, p)) continue;
        const node = { p, k, cost: Infinity, lines: [] };
        for (const key of ['x' + k + ':' + v, 'y' + k + ':' + u, 'a' + u + ':' + v]) {
          if (!lines.has(key)) lines.set(key, []);
          lines.get(key).push(node);
          node.lines.push(lines.get(key));
        }
        nodes.push(node);
      }
  const first = nodes.find((n) => same(n.p, start)),
    last = nodes.find((n) => same(n.p, end));
  if (!first || !last) return null;
  first.cost = 0;
  const open = new Set([first]);
  let visits = 0;
  while (open.size) {
    if (++visits % 150 === 0) await new Promise((resolve) => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    let node;
    for (const n of open) if (!node || n.estimate < node.estimate) node = n;
    open.delete(node);
    if (node === last) {
      const path = [];
      for (let n = node; n; n = n.prev) path.push(n.p);
      path.reverse();
      path[0] = start;
      path[path.length - 1] = end;
      return smooth(path, disk, layers, angles);
    }
    for (const line of node.lines)
      for (const n of line) {
        const cost = node.cost + duration(node.p, n.p, speeds) + 0.15;
        if (cost >= n.cost - 1e-8 || hit(n.k === node.k ? layers[n.k] : disk, node.p, n.p)) continue;
        n.prev = node;
        n.cost = cost;
        n.estimate = cost + duration(n.p, end, speeds);
        open.add(n);
      }
  }
  return null;
}

function smooth(path, disk, layers, angles) {
  const layer = (a) => layers[angles.findIndex((v) => near(v, a))];
  // Extend an in-place turn into adjoining moves while the entire disk
  // remains clear. Only move along the existing free segments.
  const approach = (p, q) => {
    if (!q || !near(p[2], q[2])) return p;
    if (!hit(disk, p, q)) return q;
    let lo = 0,
      hi = 1;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (hit(disk, p, point(p, q, mid))) hi = mid;
      else lo = mid;
    }
    return point(p, q, lo).map(rounded);
  };
  const out = path.slice();
  for (let i = 1; i < path.length; i++) {
    const p = path[i - 1],
      q = path[i];
    if (near(p[2], q[2])) continue;
    const u = approach(p, out[i - 2]),
      v = approach(q, path[i + 1]);
    if (!hit(disk, u, v)) {
      out[i - 1] = u;
      out[i] = v;
    }
  }
  for (let i = 1; i < out.length - 1;) {
    const p = out[i - 1],
      q = out[i + 1],
      r = out[i];
    if (same(p, r) || same(q, r) || !hit(near(p[2], q[2]) ? layer(p[2]) : disk, p, q)) out.splice(i, 1);
    else i++;
  }
  return out.slice(1);
}

export async function planJointPath(project, options = {}, signal) {
  if (Object.hasOwn(options,'cell') || Object.hasOwn(options,'toolTarget')) {
    const { planCellPath, inverseTool } = await import('./cad-cell-path.js');
    return options.cell ? planCellPath(project,options,signal) : inverseTool(project,options,signal);
  }
  if (Object.hasOwn(options,'axes')) {
    const {planSpatialPath}=await import('./cad-spatial-path.js');
    return planSpatialPath(project,options,signal);
  }
  signal?.throwIfAborted();
  const { goal, points, stops = [], clearance = 1, maxSteps = 32, speeds = [60, 32, 180], maxSeconds } = options;
  check(
    Object.keys(options).every((k) =>
      ['goal', 'points', 'stops', 'clearance', 'maxSteps', 'speeds', 'maxSeconds'].includes(k),
    ) &&
      vector(goal) &&
      vector(speeds) &&
      speeds.every(positive) &&
      Number.isInteger(maxSteps) &&
      maxSteps > 0 &&
      maxSteps <= 64 &&
      (maxSeconds === undefined || positive(maxSeconds)) &&
      Array.isArray(stops) &&
      stops.length <= 6 &&
      stops.every(vector) &&
      (points === undefined ||
        (Array.isArray(points) && points.length > 0 && points.length <= 64 && points.every(vector))),
    'Erwartet goal:[X,Y,A], optional points, stops, clearance, maxSteps, speeds und maxSeconds.',
  );
  const m = gantry(project, clearance),
    start = [0, 0, 0],
    targets = [...stops, goal];
  signal?.throwIfAborted();
  const valid = (p) => p.every((v, i) => v >= m.limits[i][0] && v <= m.limits[i][1]);
  if (!targets.every(valid)) return { status: 'jointLimit', limits: m.limits };
  let from = start;
  const path = points ?? [];
  if (!points)
    for (const target of targets) {
      const leg = await road(m, from, target, speeds, signal);
      if (!leg) return { status: 'noPathFound', target };
      path.push(...leg);
      from = target;
    }
  let elapsed = 0,
    lower = Infinity,
    next = 0;
  const stats = { samples: 0 };
  from = start;
  for (const [i, p] of path.entries()) {
    if (!valid(p)) return { status: 'jointLimit', step: i + 1, limits: m.limits };
    const result = certify(m, from, p, stats, signal);
    if (result.status !== 'clear') return { ...result, step: i + 1, samples: stats.samples };
    if (result.lowerBound !== null) lower = Math.min(lower, result.lowerBound);
    elapsed += duration(from, p, speeds);
    if (next < targets.length && same(p, targets[next])) next++;
    from = p;
  }
  const status =
    !same(from, goal) || next !== targets.length
      ? 'missingTarget'
      : path.length > maxSteps
        ? 'stepLimit'
        : maxSeconds !== undefined && elapsed > maxSeconds + 1e-8
          ? 'timeLimit'
          : 'clear';
  return {
    status,
    axes: m.axes,
    points: path,
    seconds: elapsed,
    clearance,
    lowerBound: Number.isFinite(lower) ? lower : null,
    samples: stats.samples,
  };
}
