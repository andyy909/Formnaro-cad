import { Vector3 } from 'three';
import { cadPoint, inverseCadMatrix, multiplyCadMatrices } from './cad-affine.js';
import { cadInterfaceLocalBounds } from './cad-interface-state.js';
import { projectObjectIsHole } from './project-objects.js';
import { cableError, cableSize, checkCablePoint, validateFollowCableDefinition } from './cad-follow-cable-data.js';
export { validateFollowCableDefinition };
const axes = [0, 1, 2],
  preferences = [
    [0, 0, 1],
    [0, 1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [0, -1, 0],
    [0, 0, -1],
  ];
const dimensions = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });
const mm = (x) => dimensions.format(x) + ' mm';

function endpoints(project, { leftId, rightId }) {
  return [leftId, rightId].map((id, i) => {
    const part = project.nodes.find((n) => n.id === id);
    if (!part || part.suppressed || projectObjectIsHole(part))
      cableError((i ? 'Ziel' : 'Start') + ' der Leitung fehlt oder ist kein aktives Materialteil.');
    return part;
  });
}
export function validateFollowCable(project, d) {
  validateFollowCableDefinition(d);
  endpoints(project, d);
  return d;
}

// Exact extrema of an affine image of a local box, also for mirrors or shear.
function worldBox(node, matrix) {
  const { min, max } = cadInterfaceLocalBounds(node);
  const lo = matrix.slice(12, 15),
    hi = lo.slice();
  for (let i = 0; i < 3; i++)
    for (let j = 0; j < 3; j++) {
      const a = min[j] * matrix[4 * j + i],
        b = max[j] * matrix[4 * j + i];
      lo[i] += Math.min(a, b);
      hi[i] += Math.max(a, b);
    }
  if (!lo.every(Number.isFinite) || !hi.every(Number.isFinite)) cableError('Ungültige Hüllbox im Leitungsbereich.');
  return { id: node.id, name: node.name ?? node.id, lo, hi };
}
function scene(project, pair, placements) {
  const moves = placements instanceof Map ? placements : new Map(placements.map((m) => [m.rootId, m]));
  const boxes = [];
  let left, right;
  for (const node of project.nodes) {
    if (node.suppressed || projectObjectIsHole(node)) continue;
    const move = moves.get(node.id);
    const matrix = move?.transform ?? (move?.delta ? multiplyCadMatrices(move.delta, node.transform) : node.transform);
    if (node === pair[0]) left = matrix;
    if (node === pair[1]) right = matrix;
    boxes.push(worldBox(node, matrix));
  }
  return { left, right, boxes };
}
function transverse(axis, preferred) {
  const p = new Vector3(...preferred).normalize();
  p.addScaledVector(axis, -p.dot(axis));
  if (p.lengthSq() < 1e-12) {
    p.set(...(Math.abs(axis.z) < 0.85 ? preferences[0] : preferences[1]));
    p.addScaledVector(axis, -p.dot(axis));
  }
  return p.normalize();
}

// The free span is a circular arc of fixed neutral-axis length L. Its half
// angle a is the unique root sinc(a) = chord/L on [0, pi]. A major arc can
// absorb extra cable when the carriage travels back toward the fixed end.
function arc(start, end, length, direction) {
  const a = new Vector3(...start),
    b = new Vector3(...end);
  const axis = b.clone().sub(a),
    distance = axis.length(),
    reserve = length - distance;
  if (reserve <= 1e-8) return { points: [start, end], distance, reserve, minRadius: null, sagitta: 0 };
  if (distance < 1e-10) axis.copy(transverse(new Vector3(...direction).normalize(), preferences[2]));
  else axis.normalize();
  const normal = transverse(axis, direction),
    center = a.clone().lerp(b, 0.5);
  let low = 0,
    high = Math.PI;
  for (let i = 0; i < 46; i++) {
    const t = (low + high) * 0.5;
    if (Math.sin(t) * length > t * distance) low = t;
    else high = t;
  }
  const alpha = (low + high) * 0.5,
    minRadius = length / (2 * alpha);
  const count = Math.max(24, 2 * Math.ceil(alpha / 0.02)),
    points = [start];
  for (let i = 1; i < count; i++) {
    const t = alpha * ((2 * i) / count - 1);
    // Half-angle identity avoids subtracting two cosines in the taut limit.
    const h = 2 * minRadius * Math.sin((alpha + t) * 0.5) * Math.sin((alpha - t) * 0.5);
    points.push(
      center
        .clone()
        .addScaledVector(axis, minRadius * Math.sin(t))
        .addScaledVector(normal, h)
        .toArray(),
    );
  }
  points.push(end);
  return { points, distance, reserve, minRadius, sagitta: 2 * minRadius * Math.sin(alpha / (2 * count)) ** 2 };
}
function hit(a, b, box, pad) {
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 3; i++) {
    const d = b[i] - a[i],
      start = box.lo[i] - pad - a[i],
      stop = box.hi[i] + pad - a[i];
    if (Math.abs(d) < 1e-12) {
      if (start > 0 || stop < 0) return false;
      continue;
    }
    lo = Math.max(lo, (d > 0 ? start : stop) / d);
    hi = Math.min(hi, (d > 0 ? stop : start) / d);
    if (lo > hi) return false;
  }
  return true;
}
function clashes(points, box, pad, owner) {
  // Only the first connected contact with the attachment is expected. Test
  // in reverse for the far connector and count later re-entry as obstruction.
  const step = owner === -1 ? -1 : 1;
  let i = step === 1 ? 0 : points.length - 1,
    leaving = !!owner && hit(points[i], points[i], box, pad);
  const onFace = leaving && !hit(points[i], points[i], box, -1e-5);
  for (; i + step >= 0 && i + step < points.length; i += step) {
    const a = points[i],
      b = points[i + step];
    if (!hit(a, b, box, pad)) {
      leaving = false;
      continue;
    }
    if (!leaving || (onFace && hit(a, b, box, -1e-5))) return true;
    if (!hit(b, b, box, pad)) leaving = false;
  }
  return false;
}
function evaluate(d, boxes, start, end) {
  const { points, distance, reserve, minRadius, sagitta } = arc(start, end, d.length, d.direction);
  // Sagitta covers the deviation between samples, including very small obstacles.
  const pad = d.clearance + d.diameter / 2 + sagitta;
  const lo = [...start],
    hi = [...start];
  for (const p of points)
    for (let k = 0; k < 3; k++) {
      if (p[k] < lo[k]) lo[k] = p[k];
      if (p[k] > hi[k]) hi[k] = p[k];
    }
  const blockers = [];
  for (const box of boxes) {
    if (axes.some((i) => box.hi[i] + pad < lo[i] || box.lo[i] - pad > hi[i])) continue;
    const owner = box.id === d.leftId ? 1 : box.id === d.rightId ? -1 : 0;
    if (clashes(points, box, pad, owner)) blockers.push(box);
  }
  return { points, start, end, length: d.length, distance, reserve, minRadius, blockers };
}
function diagnose(d, result) {
  const { reserve, distance, minRadius, blockers } = result,
    warnings = [];
  if (reserve < -1e-7) warnings.push('Leitung um ' + mm(-reserve) + ' zu kurz. Die Gerade zeigt den Anschlussabstand.');
  if (distance < d.diameter) warnings.push('Anschlüsse liegen zu dicht beieinander.');
  if (minRadius !== null && minRadius < d.bendRadius - 1e-7)
    warnings.push('Biegeradius ' + mm(minRadius) + ' unterschreitet ' + mm(d.bendRadius) + '.');
  if (blockers.length)
    warnings.push(
      'Möglicher Kontakt mit ' +
        blockers.length +
        (blockers.length === 1 ? ' Hüllbox (' : ' Hüllboxen (') +
        blockers
          .slice(0, 3)
          .map((b) => b.name)
          .join(', ') +
        (blockers.length > 3 ? ', …' : '') +
        ').',
    );
  const summary =
    d.name +
    ' · Länge ' +
    mm(d.length) +
    ' · Reserve ' +
    mm(reserve) +
    ' · ' +
    (minRadius === null ? 'gerade' : 'Radius ' + mm(minRadius)) +
    '. ' +
    (warnings.length ? warnings.join(' ') : 'Aktuelle Stellung ohne Hüllboxkontakt.');
  return { ...result, ok: !warnings.length, warnings, blockers: blockers.map((b) => b.id), summary };
}
export function evaluateFollowCable(project, definition, placements = []) {
  const d = validateFollowCableDefinition(definition);
  const { left, right, boxes } = scene(project, endpoints(project, d), placements);
  return diagnose(
    d,
    evaluate(d, boxes, checkCablePoint(cadPoint(left, d.startLocal)), checkCablePoint(cadPoint(right, d.endLocal))),
  );
}
// One compiler per immutable project snapshot. A placement list describes
// the whole pose relative to that snapshot, not an incremental delta.
export function compileCableScene(project) {
  const active = project.nodes.filter((n) => !n.suppressed && !projectObjectIsHole(n));
  const previous = new Map();
  return function pose(placements = []) {
    const moves = new Map(placements.map((m) => [m.rootId, m]));
    const transforms = new Map(),
      changed = new Set();
    let boxes = active.map((node) => {
      const m = moves.get(node.id);
      const matrix = m?.transform ?? (m?.delta ? multiplyCadMatrices(m.delta, node.transform) : node.transform);
      const old = previous.get(node.id);
      if (old && old.matrix.every((v, i) => v === matrix[i])) {
        transforms.set(node.id, old.matrix);
        return old.box;
      }
      const box = worldBox(node, matrix),
        copy = matrix.slice();
      previous.set(node.id, { matrix: copy, box });
      transforms.set(node.id, copy);
      changed.add(node.id);
      return box;
    });
    // Never mutate cached bounds. Growth can change while the carrier stands still.
    if (placements.some(m => m.absent || Number.isFinite(m.clipTop))) {
      boxes = boxes.flatMap(box => {
        const m = moves.get(box.id);
        if (m?.absent || m?.clipTop < box.lo[2]) return [];
        if (!Number.isFinite(m?.clipTop)) return [box];
        const hi = box.hi.slice();
        hi[2] = Math.min(hi[2], m.clipTop);
        return [{ ...box, hi }];
      });
    }
    function check(definition) {
      const d = validateFollowCableDefinition(definition);
      const left = transforms.get(d.leftId),
        right = transforms.get(d.rightId);
      if (!left || !right) endpoints(project, d);
      return diagnose(
        d,
        evaluate(d, boxes, checkCablePoint(cadPoint(left, d.startLocal)), checkCablePoint(cadPoint(right, d.endLocal))),
      );
    }
    return { boxes, transforms, changed, check };
  };
}
function ports(node, point, boxes, pad) {
  if (point !== undefined)
    return [{ point: checkCablePoint(point), local: cadPoint(inverseCadMatrix(node.transform), point) }];
  const bounds = cadInterfaceLocalBounds(node);
  const center = bounds.min.map((x, k) => (x + bounds.max[k]) * 0.5);
  const candidates = [];
  // First try all face centres. On crowded assemblies also try shifted
  // locations clear of nearby caps or ribs, only during initial attachment.
  for (const offset of [0, 0.5, -0.5, 0.95, -0.95])
    for (const direction of preferences) {
      const normal = direction.findIndex((v) => v);
      for (const shift of offset ? [(normal + 1) % 3, (normal + 2) % 3] : [-1]) {
        const local = center.map((v, k) =>
          direction[k]
            ? bounds[direction[k] > 0 ? 'max' : 'min'][k]
            : k === shift
              ? v + offset * (bounds.max[k] - v)
              : v,
        );
        const p = cadPoint(node.transform, local);
        if (boxes?.some((b) => b.id !== node.id && hit(p, p, b, pad))) continue;
        candidates.push({ point: p, local });
        if (candidates.length >= 12) return candidates;
      }
      if (!boxes && candidates.length === 6) return candidates;
    }
  return candidates;
}
const allowed = [
  'id',
  'name',
  'leftId',
  'rightId',
  'start',
  'end',
  'length',
  'diameter',
  'bendRadius',
  'clearance',
  'reserve',
  'direction',
  'color',
];
export function createFollowCable(project, options = {}) {
  if (
    !options ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(options)) ||
    Object.keys(options).some((k) => !allowed.includes(k))
  )
    cableError('Ungültige Optionen für die mitlaufende Leitung.');
  const {
    id = globalThis.crypto.randomUUID(),
    name = 'Mitlaufende Leitung',
    leftId,
    rightId,
    start,
    end,
    diameter = 6,
    bendRadius = 2 * diameter,
    clearance = 2,
    reserve = 50,
    length,
    direction,
    color = '#286a98',
  } = options;
  const base = { id, name, leftId, rightId, diameter, bendRadius, clearance, color };
  cableSize(reserve, 0, 100000, 'Reserve');
  validateFollowCableDefinition({
    ...base,
    length: length === undefined ? 1 : length,
    direction: direction === undefined ? preferences[0] : direction,
    startLocal: [0, 0, 0],
    endLocal: [0, 0, 0],
  });
  const pair = endpoints(project, base),
    { boxes } = scene(project, pair, []);
  // Choose once at creation. Re-selecting faces or jumping to a different
  // routing plane during playback would make a connector slide on its part.
  let best,
    score = Infinity;
  function search(from, to) {
    for (const a of from)
      for (const b of to) {
        const chord = Math.hypot(...a.point.map((v, k) => v - b.point[k]));
        if (chord < 0.01 || (length === undefined && chord + reserve > 100000)) continue;
        const span = { ...base, startLocal: a.local, endLocal: b.local, length: length ?? chord + reserve };
        for (const dir of direction ? [direction] : preferences) {
          const d = { ...span, direction: [...dir] },
            r = evaluate(d, boxes, a.point, b.point);
          const tight = r.minRadius !== null && r.minRadius < d.bendRadius - 1e-7;
          const cost =
            (r.reserve < -1e-7 ? 1e9 : 0) +
            (tight || chord < diameter ? 1e8 : 0) +
            r.blockers.length * 1e5 +
            (length === undefined ? chord : Math.abs(r.reserve));
          if (cost < score) {
            // Store the initial bend normal when selecting a plane automatically.
            // A preference parallel to the initial chord could otherwise flip on
            // crossing that pose, even for an infinitesimal amount of travel.
            if (!direction) {
              const axis = new Vector3(...b.point).sub(new Vector3(...a.point)).normalize();
              d.direction = transverse(axis, dir).toArray();
            }
            score = cost;
            best = d;
          }
          if (cost < 1e5) break;
        }
      }
  }
  search(ports(pair[0], start), ports(pair[1], end));
  if (score >= 1e5 && (!start || !end)) {
    const pad = diameter / 2 + clearance;
    search(ports(pair[0], start, boxes, pad), ports(pair[1], end, boxes, pad));
  }
  if (!best) cableError('Die Anschlüsse liegen zusammen oder außerhalb des Leitungsbereichs.');
  return validateFollowCableDefinition(best);
}
