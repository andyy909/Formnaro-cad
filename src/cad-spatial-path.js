import { Box3, Matrix4, Vector3 } from 'three';
import { compileCadJointMotion } from './cad-joints-data.js';
import { expandDriveMotion } from './cad-drive-couplings.js';

const rad = Math.PI / 180;
const input = (ok, detail) => {
  if (!ok) throw Object.assign(Error(detail), { code: 'JOINT_PATH_INPUT' });
};
const tuple = (q, n) => Array.isArray(q) && q.length === n && q.every(Number.isFinite);
const same = (p, q) => p.every((v, i) => Math.abs(v - q[i]) < 1e-7);
const blend = (p, q, t) => p.map((v, i) => v + (q[i] - v) * t);
const matrix = (a) => new Matrix4().fromArray(a);
const dimensions = [0, 1, 2];
const point = (a) => new Vector3().fromArray(a);
function box(node) {
  const b = node?.stats?.bounds;
  input(
    tuple(b?.min, 3) && tuple(b.max, 3) && b.max.every((v, k) => v >= b.min[k]) && tuple(node.transform, 16),
    'Für die Bahn fehlen gültige Körpergrenzen · ' + (node?.name ?? 'Hindernis'),
  );
  return new Box3(point(b.min), point(b.max)).applyMatrix4(matrix(node.transform));
}
function body(id, bounds, chain = []) {
  const center = bounds.getCenter(new Vector3()),
    half = bounds.getSize(new Vector3()).multiplyScalar(0.5);
  // Enclose the radius of every point downstream of each pivot. Distances
  // between successive pivots are invariant except for intervening slides.
  let length = half.length(),
    last = center;
  const reach = chain
    .slice()
    .reverse()
    .map((j) => {
      length += last.distanceTo(j.origin);
      last = j.origin;
      return { j, length };
    });
  return { id, center, half: half.toArray(), chain, reach };
}
function sweep(b, q, r) {
  let slide = 0,
    speed = 0;
  for (const { j, length } of b.reach) {
    const delta = Math.abs(r[j.index] - q[j.index]) * Math.abs(j.factor);
    if (j.linear) {
      speed += delta;
      slide += Math.abs(j.factor) * Math.max(Math.abs(q[j.index] - j.base), Math.abs(r[j.index] - j.base));
    } else speed += rad * delta * (length + slide);
  }
  return speed * 1.00001;
}
function pose(b, m) {
  const axes = b.frame ? m.clone().multiply(b.frame) : m;
  return {
    center: b.center.clone().applyMatrix4(m),
    half: b.half,
    axes: dimensions.map((i) => new Vector3().setFromMatrixColumn(axes, i)),
  };
}
function gap(a, b) {
  const d = a.center.clone().sub(b.center);
  let best = -Infinity;
  function project(n) {
    let g = Math.abs(d.dot(n));
    for (let k = 0; k < 3; k++) g -= a.half[k] * Math.abs(a.axes[k].dot(n)) + b.half[k] * Math.abs(b.axes[k].dot(n));
    best = Math.max(best, g);
  }
  for (const v of a.axes) project(v);
  for (const v of b.axes) project(v);
  const normal = new Vector3();
  for (const v of a.axes)
    for (const w of b.axes) {
      normal.crossVectors(v, w);
      if (normal.lengthSq() > 1e-16) project(normal.normalize());
    }
  return best;
}
export function spatialGeometry(project, { axes, obstacles, zones = [], selfPairs = [] }, phase = {}) {
  const data = project.joints;
  input(
    Array.isArray(axes) && axes.length > 0 && axes.length <= 12 && new Set(axes).size === axes.length && data?.joints,
    '1 bis 12 unabhängige Achsen wählen.',
  );
  input(
    !data.drives?.some((d) => d.kind !== 'screw'),
    'Nichtlineare Antriebe werden in der räumlichen Bahnplanung nicht unterstützt.',
  );
  const motion = compileCadJointMotion(project);
  const nodes = new Map(project.nodes.map((n) => [n.id, n]));
  const movable = data.joints.filter((j) => j.kind !== 'fixed'),
    joint = new Map(movable.map((j) => [j.id, j]));
  const incoming = new Map(data.joints.map((j) => [j.childId, j]));
  const initial = new Map(movable.map((j) => [j.id, j.value])),
    links = new Map(),
    limits = [],
    start = [];
  for (const [index, id] of axes.entries()) {
    const drive = joint.get(id);
    input(drive, 'Unbekannte Antriebsachse · ' + id);
    const base = drive.value;
    start.push(base);
    let min = -Infinity,
      max = Infinity;
    const followers = expandDriveMotion(data, [{ jointId: id, value: base + 1 }], initial);
    for (const { jointId, value } of followers) {
      const j = joint.get(jointId),
        factor = value - j.value;
      input(
        !links.has(jointId) && Number.isFinite(factor) && factor !== 0,
        'Jede gekoppelte Gruppe nur einmal antreiben.',
      );
      const lo = base + (j.limits.min - j.value) / factor,
        hi = base + (j.limits.max - j.value) / factor;
      min = Math.max(min, Math.min(lo, hi));
      max = Math.min(max, Math.max(lo, hi));
      const frame = matrix(nodes.get(j.parentId).transform).multiply(matrix(j.parentFrame));
      links.set(jointId, {
        index,
        base,
        factor,
        id: jointId,
        linear: j.kind === 'prismatic',
        origin: new Vector3().setFromMatrixPosition(frame),
        axis: new Vector3().setFromMatrixColumn(frame, 2).normalize(),
      });
    }
    limits.push([min, max]);
  }
  const groups = new Map(),
    fixed = new Map();
  for (const n of project.nodes) {
    const chain = [];
    for (let j = incoming.get(n.id); j; j = incoming.get(j.parentId)) {
      if (links.has(j.id)) chain.unshift(links.get(j.id));
    }
    if (!chain.length) {
      fixed.set(n.id, n);
      continue;
    }
    const owner = chain.at(-1).id;
    if (!groups.has(owner)) groups.set(owner, { bounds: new Box3(), chain });
    groups.get(owner).bounds.union(box(n));
  }
  const bodies = [...groups].map(([id, { bounds, chain }]) => body(id, bounds, chain));
  const byAxis = new Map(bodies.map((b) => [b.id, b]));
  const selected = obstacles ?? [...fixed.keys()];
  input(
    Array.isArray(selected) &&
      new Set(selected).size === selected.length &&
      Array.isArray(zones) &&
      selected.length + zones.length <= 64,
    'Höchstens 64 feste Körper und Sperrräume auswählen.',
  );
  const walls = selected.map((id) => {
    input(fixed.has(id), 'Hindernis fehlt oder bewegt sich · ' + id);
    return body(id, box(fixed.get(id)));
  });
  for (const [i, z] of zones.entries()) {
    input(
      tuple(z?.center, 3) && tuple(z.size, 3) && z.size.every((v) => v > 0),
      'Sperrraum mit center und positiver size in mm angeben.',
    );
    walls.push(body('Zone ' + (i + 1), new Box3().setFromCenterAndSize(point(z.center), point(z.size))));
  }
  // Carry an oriented box in the tool frame. Its home centre, not its
  // pickup pose, is used to bound motion around every upstream pivot.
  function workpiece(part, chain) {
    const center = new Vector3().setFromMatrixPosition(part.frame);
    const item = body(part.id, new Box3().setFromCenterAndSize(center, point(part.size)), chain);
    item.frame = part.frame;
    return item;
  }
  for (const part of phase.resting ?? []) walls.push(workpiece(part));
  const held = phase.held;
  if (held) bodies.push(workpiece(held, byAxis.get(held.axis).chain));
  const pairs = bodies.flatMap((a) => walls.map((b) => [a, b]));
  if (held) {
    const load = bodies.at(-1);
    for (const link of byAxis.values()) if (link.id !== held.axis) pairs.push([load, link]);
  }
  input(Array.isArray(selfPairs) && selfPairs.length <= 64, 'Höchstens 64 Eigenpaare.');
  for (const pair of selfPairs) {
    input(
      Array.isArray(pair) && pair.length === 2 && pair[0] !== pair[1] && pair.every((s) => byAxis.has(s)),
      'Eigenpaar aus zwei bewegten Achsgruppen wählen.',
    );
    pairs.push(pair.map((s) => byAxis.get(s)));
  }
  input(
    (phase.kinematics || pairs.length) && pairs.length <= 2400,
    'Mindestens ein Hindernis, einen Sperrraum oder ein Eigenpaar wählen. Maximal 2400 Paare.',
  );
  const identity = new Matrix4(),
    stationary = new Map(walls.map((b) => [b, pose(b, identity)]));
  // Resting workpieces must also clear the fixture, including immediately
  // after release. Existing fixed machine parts may touch each other.
  let blocked;
  for(let i=walls.length-(phase.resting?.length??0);i<walls.length;i++){
    for(let j=0;j<i;j++){
      if(gap(stationary.get(walls[i]),stationary.get(walls[j]))<=phase.clearance+1e-5)
        blocked=[walls[i].id,walls[j].id];
    }
  }
  // Product of exponentials using the actual world axes in the saved pose.
  function positions(q, frameFor) {
    const transforms = new Map(),
      boxes = new Map(stationary);
    for (const b of bodies) {
      let m = identity;
      for (const j of b.chain) {
        if (!transforms.has(j)) {
          const v = (q[j.index] - j.base) * j.factor;
          let step;
          if (j.linear) step = new Matrix4().makeTranslation(j.axis.clone().multiplyScalar(v));
          else {
            step = new Matrix4().makeRotationAxis(j.axis, v * rad);
            step.setPosition(j.origin.clone().sub(j.origin.clone().applyMatrix4(step)));
          }
          transforms.set(j, m.clone().multiply(step));
        }
        m = transforms.get(j);
      }
      if (frameFor === b.id) return m;
      boxes.set(b, pose(b, m));
    }
    return boxes;
  }
  function native(q) {
    motion.reset();
    return motion.preview(axes.map((jointId, i) => ({ jointId, value: q[i] })));
  }
  return {
    blocked,
    start: phase.start ?? start,
    limits,
    native,
    pairs,
    positions,
    bodies,
    groups: bodies.map((b) => b.id),
    fixedCount: fixed.size,
    testedBodies: project.nodes.length - fixed.size,
    wallCount: walls.length,
  };
}

// At each midpoint a fixed world projection must stay separated for the
// complete subinterval. Otherwise refine or fail closed, never sample-pass.
function certify(model, p, q, clearance, work) {
  const speeds = new Map(model.bodies.map((b) => [b, sweep(b, p, q)]));
  let bound = Infinity;
  function visit(lo, hi, pairs, depth) {
    if (++work.samples > work.budget) return { status: 'unresolved' };
    work.signal?.throwIfAborted();
    const t = (lo + hi) / 2,
      boxes = model.positions(blend(p, q, t)),
      pending = [];
    for (const pair of pairs) {
      const [a, b] = pair;
      const d = gap(boxes.get(a), boxes.get(b));
      if (!(d > clearance + 1e-5)) return { status: 'envelopeBlocked', pair: [a.id, b.id], at: t };
      const lower = d - ((hi - lo) / 2) * ((speeds.get(a) ?? 0) + (speeds.get(b) ?? 0)) - 1e-5;
      if (lower > clearance) bound = Math.min(bound, lower);
      else pending.push(pair);
    }
    if (!pending.length) return null;
    if (depth >= 18) return { status: 'unresolved' };
    return visit(lo, t, pending, depth + 1) ?? visit(t, hi, pending, depth + 1);
  }
  return visit(0, 1, model.pairs, 0) ?? { status: 'clear', lowerBound: bound };
}
function fraction(i, b) {
  let x = 0,
    place = 1;
  while (i > 0) {
    place /= b;
    x += place * (i % b);
    i = Math.floor(i / b);
  }
  return x;
}
const primes = [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37];
export async function planSpatialPath(project, options, signal, phase) {
  signal?.throwIfAborted();
  const { axes, goal, points, stops = [], clearance = 1, maxSteps = 32, maxSeconds } = options;
  const size = axes?.length;
  const speeds =
    options.speeds ??
    (Array.isArray(axes)
      ? axes.map((id) => (project.joints?.joints.find((j) => j.id === id)?.kind === 'prismatic' ? 120 : 45))
      : []);
  input(
    Object.keys(options).every((k) =>
      [
        'axes',
        'goal',
        'points',
        'stops',
        'speeds',
        'clearance',
        'maxSteps',
        'maxSeconds',
        'obstacles',
        'zones',
        'selfPairs',
      ].includes(k),
    ) &&
      tuple(goal, size) &&
      tuple(speeds, size) &&
      speeds.every((v) => v > 0) &&
      Number.isFinite(clearance) &&
      clearance > 0 &&
      Number.isInteger(maxSteps) &&
      maxSteps > 0 &&
      maxSteps <= 64 &&
      (maxSeconds === undefined || (Number.isFinite(maxSeconds) && maxSeconds > 0)) &&
      Array.isArray(stops) &&
      stops.length <= 6 &&
      stops.every((p) => tuple(p, size)) &&
      (points === undefined ||
        (Array.isArray(points) && points.length > 0 && points.length <= 64 && points.every((p) => tuple(p, size)))),
    'Achsen, Ziel, Wegpunkte, Grenzen und Geschwindigkeiten prüfen.',
  );
  const m = spatialGeometry(project, options, {...phase,clearance});
  if(m.blocked)return {status:'envelopeBlocked',pair:m.blocked,endpoint:'resting'};
  const work = { signal, budget: Math.max(3000, Math.min(70000, Math.floor(4500000 / m.pairs.length))), samples: 0 };
  const scope = {
    movingBodies: m.testedBodies,
    envelopes: m.groups.length,
    obstacles: m.wallCount,
    selfPairs: options.selfPairs?.length ?? 0,
    fixedBodies: m.fixedCount,
    cablesExcluded: !!project.followCables?.length,
  };
  const targets = [...stops, goal];
  const valid = (q) => q.every((v, i) => v >= m.limits[i][0] && v <= m.limits[i][1]);
  if (!valid(m.start) || !targets.every(valid) || (points && !points.every(valid)))
    return { status: 'jointLimit', axes, limits: m.limits, scope };
  const dt = (p, q) => Math.max(...p.map((v, i) => Math.abs(q[i] - v) / speeds[i]));
  const segment = (p, q) => certify(m, p, q, clearance, work);
  const path = points ?? [];
  if (!points) {
    let from = m.start;
    for (const target of targets) {
      const endpoints = [from, target].map((v) => segment(v, v));
      const blocked = endpoints.find((v) => v.status !== 'clear');
      if (blocked) return { ...blocked, endpoint: endpoints.indexOf(blocked) ? 'goal' : 'start', scope };
      const leg = await search(from, target);
      if (!leg)
        return { status: work.samples > work.budget ? 'unresolved' : 'noPathFound', scope, samples: work.samples };
      // Shorten the representation only before the final continuous verification.
      path.push(
        ...leg.map((p, i) =>
          i === leg.length - 1
            ? p
            : p.map((v, k) => Math.min(m.limits[k][1], Math.max(m.limits[k][0], Math.round(v * 1e5) / 1e5))),
        ),
      );
      from = target;
    }
  }
  let elapsed = 0,
    lower = Infinity,
    from = m.start,
    index = 0;
  for (const [i, to] of path.entries()) {
    const result = segment(from, to);
    if (result.status !== 'clear') return { ...result, step: i + 1, samples: work.samples, scope };
    lower = Math.min(lower, result.lowerBound);
    m.native(to);
    elapsed += dt(from, to);
    if (index < targets.length && same(to, targets[index])) index++;
    from = to;
  }
  const status =
    index !== targets.length || !same(from, goal)
      ? 'missingTarget'
      : path.length > maxSteps
        ? 'stepLimit'
        : elapsed > maxSeconds + 1e-8
          ? 'timeLimit'
          : 'clear';
  return { status, axes, points: path, seconds: elapsed, clearance, lowerBound: lower, samples: work.samples, scope };

  async function search(start, end) {
    const free = (p, q) => segment(p, q).status === 'clear';
    if (free(start, end)) return [end];
    const mids = [];
    // Coordinated early/late motion and offsets on each free axis.
    for (const f of [0.15, 0.3, 0.55, 0.9]) {
      for (const [i, [lo, hi]] of m.limits.entries()) {
        for (const value of [start[i], end[i], start[i] + f * (lo - start[i]), start[i] + f * (hi - start[i])]) {
          const q = blend(start, end, 0.5);
          q[i] = value;
          mids.push(q);
        }
      }
    }
    let best,
      cost = Infinity;
    const unique = [...new Map(mids.map((q) => [q.join(','), q])).values()];
    unique.sort((a, b) => dt(start, a) + dt(a, end) - dt(start, b) - dt(b, end));
    for (const [k, q] of unique.entries()) {
      if (k % 10 === 0) await new Promise((r) => setTimeout(r, 0));
      if (work.samples > work.budget * 0.75) break;
      if (free(q, q) && free(start, q) && free(q, end)) return [q, end];
    }
    // Deterministic bidirectional trees. Extend through low-discrepancy
    // samples and try to join the two nearest reachable branches.
    const sides = [[[start]], [[end]]];
    for (let i = 1; i <= 360 && work.samples < work.budget * 0.8; i++) {
      if (i % 8 === 0) await new Promise((r) => setTimeout(r, 0));
      const p = blend(start, end, fraction(i, 41));
      const q = m.limits.map(([l, h], k) => {
        const span = (h - l) * [0.12, 0.28, 0.5][i % 3];
        return Math.max(l, Math.min(h, p[k] + span * (2 * fraction(i, primes[k]) - 1)));
      });
      if (!free(q, q)) continue;
      const hit = sides.map((tree) =>
        tree
          .slice()
          .sort((a, b) => dt(q, a.at(-1)) - dt(q, b.at(-1)))
          .slice(0, 3)
          .find((leg) => free(leg.at(-1), q)),
      );
      for (const [k, leg] of hit.entries()) if (leg) sides[k].push([...leg, q]);
      if (hit.every(Boolean)) {
        const full = [...hit[0], q, ...hit[1].slice().reverse()];
        for (let k = 0; k < full.length - 2; k++)
          for (let j = full.length - 1; j > k + 1; j--) {
            if (free(full[k], full[j])) {
              full.splice(k + 1, j - k - 1);
              break;
            }
          }
        const seconds = full.slice(1).reduce((s, q, k) => s + dt(full[k], q), 0);
        if (seconds < cost) {
          best = full.slice(1);
          cost = seconds;
        }
        if (best.length <= maxSteps && (!(maxSeconds > 0) || cost <= maxSeconds)) break;
      }
    }
    return best;
  }
}
