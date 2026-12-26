import { multiplyCadMatrices } from './cad-affine.js';

// Joint world bases are accepted to 1e-7 per vector and dot product.
// Inflate each motion contribution and keep a separate distance guard in mm.
const FRAME_PAD = 1 + 1e-6;
const DISTANCE_PAD = 1e-6;
const hasNativeDistance = (hit) =>
  hit.method === 'native-brep' && typeof hit.passed === 'boolean' && Number.isFinite(hit.distance) && hit.distance >= 0;

// Only gears and screw drives are affine in the commanded coordinates. An
// unrelated actuator may remain in the model, but must not be driven here.
function nonlinearDrive(data, axes) {
  const active = new Set(axes.map((a) => a.jointId));
  const links = [...(data.gears ?? []), ...(data.drives ?? [])];
  for (;;) {
    const before = active.size;
    for (const link of links) {
      if (link.kind === 'actuator') {
        if ([link.table, link.swivel, link.extension].some((id) => active.has(id))) return true;
      } else {
        const [a, b] = link.kind === 'screw' ? [link.linear, link.rotary] : [link.jointA, link.jointB];
        if (active.has(a) || active.has(b)) active.add(a).add(b);
      }
    }
    if (active.size === before) return false;
  }
}

function relativePaths(joints, pairs) {
  const incoming = new Map(joints.map((j) => [j.childId, j]));
  function path(id) {
    const result = [];
    for (let j = incoming.get(id); j; j = incoming.get(j.parentId)) result.push(j);
    return result;
  }
  return pairs.map(([leftId, rightId]) => {
    const left = path(leftId),
      right = path(rightId);
    // Rigid motion of a common carrier preserves all pair distances.
    while (left.length && left.at(-1) === right.at(-1)) {
      left.pop();
      right.pop();
    }
    return { leftId, rightId, left, right };
  });
}

// Bound speed with time normalized to this interval. In each joint's parent
// frame the child chain may have moved by at most its accumulated travel. This
// also bounds any growth in radius during simultaneous rotation and extension.
// Use angular travel, not the chord between poses (which vanishes at 360°).
function travel(id, chain, start, end) {
  let length = 0;
  for (const j of chain) {
    if (j.kind === 'fixed') continue;
    const delta = Math.abs(end.coordinates.get(j.id) - start.coordinates.get(j.id));
    if (delta === 0) continue;
    if (j.kind === 'prismatic') {
      length += delta * FRAME_PAD;
      continue;
    }
    const frame = multiplyCadMatrices(start.transform(j.parentId), j.parentFrame);
    const [u, v, w] = frame.slice(8, 11);
    const radius = Math.max(
      ...start.box(id).corners.map((p) => {
        const [x, y, z] = p.map((c, i) => c - frame[i + 12]);
        return Math.hypot(y * w - z * v, z * u - x * w, x * v - y * u);
      }),
    );
    length += ((radius + length) * delta * Math.PI * FRAME_PAD) / 180;
  }
  return length;
}

// For slide-only relative motion each projected gap is affine in time.
// In the common carrier's initial frame we can therefore check both ends
// of the projection, even for long rails with very small lateral clearance.
function slideGap(pair, start, end, distance, margin) {
  const delta = [0, 0, 0];
  for (const chain of [pair.left, pair.right]) {
    for (const j of chain) {
      if (j.kind === 'fixed') continue;
      const step = end.coordinates.get(j.id) - start.coordinates.get(j.id);
      if (!step) continue;
      if (j.kind !== 'prismatic') return false;
      const frame = multiplyCadMatrices(start.transform(j.parentId), j.parentFrame);
      for (let k = 0; k < 3; k++) delta[k] += frame[8 + k] * step * (chain === pair.left ? 1 : -1);
    }
  }
  const left = start.box(pair.leftId),
    right = start.box(pair.rightId);
  return delta.some((change, k) => {
    const gap = left.min[k] - right.max[k],
      opposite = right.min[k] - left.max[k];
    if (Math.max(gap, opposite) > distance + DISTANCE_PAD) return false;
    return Math.max(gap + Math.min(0, change), opposite - Math.max(0, change)) > margin;
  });
}

export async function inspectContinuousMotion({
  joints,
  motion,
  lookup,
  bounds,
  pairs,
  axes,
  stepCount,
  check,
  signal,
  minimumDistance,
  tolerance,
  allowContact,
  maxTests,
  deadline,
  maxDepth,
}) {
  const paths = relativePaths(joints.joints, pairs);
  const margin = minimumDistance + tolerance + DISTANCE_PAD;
  const timeout = new AbortController();
  const pairSignal = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal;
  let tests = 0,
    processed = 0,
    unresolved = 0,
    subdivisions = 0,
    certified = 0;
  let firstInterval, firstViolation, closest, stopped;
  function guard() {
    if (signal?.aborted) throw Object.assign(Error('Prüfung abgebrochen.'), { code: 'ABORTED' });
    if (timeout.signal.aborted || performance.now() >= deadline) stopped = 'time-limit';
    return stopped;
  }
  function pose(t) {
    const values = axes.map(({ jointId, from, to }) => ({ jointId, value: t === 1 ? to : from + (to - from) * t }));
    const result = motion.preview(values);
    const placement = new Map(result.placements.map((p) => [p.rootId, p.transform]));
    const transform = (id) => placement.get(id) ?? lookup(id).transform;
    const boxes = new Map();
    return {
      t,
      values,
      transform,
      measurements: new Map(),
      coordinates: new Map(result.values.map((v) => [v.jointId, v.value])),
      box(id) {
        if (!boxes.has(id)) boxes.set(id, bounds(lookup(id), transform(id)));
        return boxes.get(id);
      },
    };
  }
  async function measure(p, pair) {
    if (guard()) return;
    if (p.measurements.has(pair)) return p.measurements.get(pair);
    if (tests >= maxTests) {
      stopped = 'test-limit';
      return;
    }
    const { leftId, rightId } = pair;
    const { t, values } = p;
    tests++;
    let response;
    try {
      response = await check({ leftId, rightId, values, minimumDistance, tolerance, allowContact }, pairSignal);
    } catch (error) {
      if (!timeout.signal.aborted || signal?.aborted || (error.code !== 'ABORTED' && error.name !== 'AbortError'))
        throw error;
      stopped = 'time-limit';
      return;
    }
    guard();
    const { classification, method, volume, distance, passed } = response;
    const hit = { leftId, rightId, classification, method, volume, distance, passed };
    p.measurements.set(pair, hit);
    if (method === 'native-brep') {
      if (passed === false && (!firstViolation || t < firstViolation.t)) firstViolation = { t, values, violation: hit };
      if (Number.isFinite(distance) && (!closest || distance < closest.distance)) closest = { ...hit, t };
    }
    return hit;
  }
  function pending(a, b, reason, pair) {
    if (reason !== 'violation') unresolved++;
    firstInterval ??= { from: a.t, to: b.t, reason, ...(pair && { leftId: pair.leftId, rightId: pair.rightId }) };
  }
  async function visit(a, b, active, depth) {
    if (guard()) return pending(a, b, stopped);
    const uncertain = [];
    for (const pair of active) {
      const left = await measure(a, pair);
      if (stopped) return pending(a, b, stopped, pair);
      if (firstViolation?.t === a.t) return pending(a, a, 'violation', pair);
      if (!hasNativeDistance(left)) {
        pending(a, b, 'distance-unavailable', pair);
        continue;
      }
      const length = travel(pair.leftId, pair.left, a, b) + travel(pair.rightId, pair.right, a, b);
      if (
        length === 0 ||
        left.distance > length + margin ||
        (left.distance > margin && slideGap(pair, a, b, left.distance, margin))
      ) {
        certified++;
        continue;
      }
      const right = await measure(b, pair);
      if (stopped) return pending(a, b, stopped, pair);
      // Distance is Lipschitz: the safe spans from opposite ends must overlap.
      if (right.passed === true && hasNativeDistance(right) && left.distance + right.distance > length + 2 * margin) {
        certified++;
        continue;
      }
      if (!hasNativeDistance(right) && !(right.method === 'native-brep' && right.passed === false)) {
        pending(a, b, 'distance-unavailable', pair);
        continue;
      }
      uncertain.push(pair);
    }
    if (!uncertain.length) return;
    if (depth >= maxDepth) {
      const hit = firstViolation?.t === b.t && firstViolation.violation;
      return pending(a, b, hit ? 'violation' : 'depth-limit', hit || uncertain[0]);
    }
    subdivisions++;
    const mid = pose((a.t + b.t) / 2);
    await visit(a, mid, uncertain, depth + 1);
    if (!stopped && (!firstViolation || firstViolation.t > mid.t)) await visit(mid, b, uncertain, depth + 1);
  }
  const timer = setTimeout(() => timeout.abort(), Math.max(0, Math.ceil(deadline - performance.now())));
  try {
    guard();
    if (nonlinearDrive(joints, axes)) pending({ t: 0 }, { t: 1 }, 'nonlinear-drive');
    else {
      let a = pose(0);
      const end = pose(1); // Validate coupled limits even when a collision stops the search early.
      for (let i = 1; i <= stepCount; i++) {
        const b = i === stepCount ? end : pose(i / stepCount);
        await visit(a, b, paths, 0);
        if (stopped || firstViolation) break;
        processed++;
        a = b;
        if (i % 8 === 0 && i < stepCount) await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    clearTimeout(timer);
  }
  const status = firstViolation ? 'violation' : firstInterval ? 'inconclusive' : 'clear';
  return {
    continuous: true,
    status,
    passed: status === 'clear' ? true : firstViolation ? false : null,
    complete: status === 'clear',
    reason: stopped ?? firstInterval?.reason ?? 'finished',
    tests,
    processed,
    requested: stepCount,
    unresolved,
    subdivisions,
    certified,
    firstInterval,
    firstViolation,
    closest,
    scope:
      'Nur gewählte Paare. Fahrtparameter t von 0 bis 1. Erstes nicht freigegebenes Intervall und früheste gemessene Verletzung. Kein exakter Aufprallzeitpunkt. Abstand nur an Messstellen.',
  };
}
