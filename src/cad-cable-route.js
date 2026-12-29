import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import { cadPoint } from './cad-affine.js';
import { cadInterfaceLocalBounds } from './cad-interface-state.js';
import { compileCadJointMotion } from './cad-joints-data.js';
import { projectObjectIsHole } from './project-objects.js';
import { axisOf, step, searchCable } from './cad-cable-search.js';

const axes = [0, 1, 2];
const fields = [
  'start',
  'end',
  'leftId',
  'rightId',
  'diameter',
  'bendRadius',
  'clearance',
  'color',
  'ignoreIds',
  'values',
];
const isId = (v) => typeof v === 'string' && v.trim().length && v.length <= 200;
const isPoint = (v) =>
  Array.isArray(v) && v.length === 3 && axes.every((k) => Number.isFinite(v[k]) && Math.abs(v[k]) <= 100000);
const length = (a, b) => Math.hypot(...a.map((v, k) => b[k] - v));
function fail(message, details = {}) {
  throw Object.assign(Error(message), { code: 'CABLE_ROUTE_INVALID', ...details });
}
function size(value, lo, hi, label) {
  if (!Number.isFinite(value) || value < lo || value > hi)
    fail(label + ' muss zwischen ' + lo + ' und ' + hi + ' mm liegen.');
  return value;
}

function bounds(node, transform) {
  const b = cadInterfaceLocalBounds(node);
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let mask = 0; mask < 8; mask++) {
    const p = cadPoint(
      transform,
      axes.map((k) => (mask & (1 << k) ? b.max[k] : b.min[k])),
    );
    for (const k of axes) {
      min[k] = Math.min(min[k], p[k]);
      max[k] = Math.max(max[k], p[k]);
    }
  }
  if (!min.every(Number.isFinite) || !max.every(Number.isFinite)) fail('Ungültige Hüllbox für ' + node.name + '.');
  return { id: node.id, min, max };
}

// Given points are world coordinates in the confirmed pose. A linked point is
// transformed by the joint delta, not the absolute placement of the root.
function ports(input, id, parts, moves, side, offset) {
  if (input === undefined && !id) fail(side + ' als Weltpunkt oder Bauteil angeben.');
  const point = input === undefined ? null : moves.has(id) ? cadPoint(moves.get(id).delta, input) : [...input];
  if (!id) return [{ point }];
  const b = parts.get(id);
  if (!b) fail(side + ' benötigt ein vorhandenes Materialteil.');
  const center = b.min.map((x, k) => (x + b.max[k]) / 2);
  const ports = [];
  for (const k of axes)
    for (const sign of [-1, 1]) {
      const face = sign < 0 ? b.min[k] : b.max[k];
      const p = point ?? center.map((x, i) => (i === k ? face : x));
      ports.push({ point: p, owner: id, dir: sign * (k + 1), gap: (p[k] - face) * sign });
    }
  if (!point) {
    if (!offset) return ports;
    // A screw or a cooling rib may occupy a face midpoint. Try additional
    // positions inset by the cable radius from the edges of that same face.
    const extra = [];
    for (const port of ports) {
      const i = axisOf(port.dir),
        j = (i + 1) % 3,
        k = (i + 2) % 3;
      const edge = (axis) => Math.max(0, center[axis] - b.min[axis] - offset - 0.05);
      for (const a of [-1, 0, 1])
        for (const c of [-1, 0, 1]) {
          if ((!a && !c) || (a && !edge(j)) || (c && !edge(k))) continue;
          const p = [...port.point];
          p[j] += a * edge(j);
          p[k] += c * edge(k);
          extra.push({ ...port, point: p });
        }
    }
    return ports.concat(extra);
  }
  // Explicit ports on the face leave along its normal. A remote attachment is
  // a free waypoint carried by this part, with no exception for the owner.
  const nearest = Math.max(...ports.map((p) => p.gap));
  if (nearest > 1e-5) return [{ point }];
  return ports.filter((p) => Math.abs(p.gap - nearest) < 1e-6);
}

function direction(a, b) {
  const axis = axes.find((k) => Math.abs(b[k] - a[k]) > 1e-7);
  return (axis + 1) * Math.sign(b[axis] - a[axis]);
}
function roundPath(corners, r) {
  const segments = [],
    points = [[...corners[0]]];
  let total = 0;
  function line(end) {
    const start = points.at(-1),
      d = length(start, end);
    if (d < 0.01 || d > 10000) fail('Gerades Leitungsstück außerhalb des CAD-Größenbereichs.');
    segments.push({ kind: 'line', start, end, length: d });
    points.push([...end]);
    total += d;
  }
  for (let i = 1; i < corners.length - 1; i++) {
    const point = corners[i],
      incoming = direction(corners[i - 1], point),
      outgoing = direction(point, corners[i + 1]);
    const start = step(point, incoming, -r),
      end = step(point, outgoing, r);
    const center = step(start, outgoing, r);
    line(start);
    const arc = (r * Math.PI) / 2;
    segments.push({ kind: 'arc', start, end, center, incoming, outgoing, radius: r, length: arc });
    total += arc;
    for (let j = 1; j < 18; j++) {
      const a = (j * Math.PI) / 36;
      points.push(step(step(center, incoming, r * Math.sin(a)), outgoing, -r * Math.cos(a)));
    }
    points.push([...end]);
  }
  line(corners.at(-1));
  return { segments, points, length: total };
}

export function planCableRoute(project, options = {}) {
  if (
    !options ||
    Object.getPrototypeOf(options) !== Object.prototype ||
    Object.keys(options).some((k) => !fields.includes(k))
  )
    fail('Unbekannte Optionen für die Leitungsführung.');
  const { start, end, leftId, rightId, values, ignoreIds = [], color = '#286a98' } = options;
  const diameter = size(options.diameter === undefined ? 6 : options.diameter, 0.1, 250, 'Außendurchmesser');
  const bendRadius = size(
    options.bendRadius === undefined ? 2 * diameter : options.bendRadius,
    0.1,
    3000,
    'Biegeradius',
  );
  const clearance = size(options.clearance === undefined ? 2 : options.clearance, 0, 1000, 'Spiel');
  if (bendRadius <= diameter / 2 + 0.001)
    fail('Biegeradius der Mittellinie muss größer als der halbe Außendurchmesser sein.');
  if (typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) fail('Leitungsfarbe als #RRGGBB angeben.');
  if ([start, end].some((v) => v !== undefined && !isPoint(v)))
    fail('Start und Ziel benötigen je drei endliche Weltkoordinaten.');
  if ([leftId, rightId].some((v) => v !== undefined && !isId(v))) fail('Ungültige Anschlusskennung.');
  if (
    !Array.isArray(ignoreIds) ||
    ignoreIds.length > CAPACITY.roots ||
    !ignoreIds.every(isId) ||
    new Set(ignoreIds).size !== ignoreIds.length
  )
    fail('Eindeutige Bauteil-IDs zum Auslassen angeben.');
  if (values !== undefined && (!Array.isArray(values) || values.length > 256)) fail('Gelenkwerte als Liste angeben.');
  const pose = values?.length ? compileCadJointMotion(project).preview(values) : null;
  const moves = new Map(pose?.placements.map((p) => [p.rootId, p]));
  const parts = new Map(),
    boxes = [],
    margin = diameter / 2 + clearance;
  const ignored = new Set(ignoreIds);
  for (const n of project.nodes) {
    if (n.suppressed || projectObjectIsHole(n)) continue;
    const b = bounds(n, moves.get(n.id)?.transform ?? n.transform);
    parts.set(n.id, b);
    if (!ignored.has(n.id))
      boxes.push({ id: n.id, min: b.min.map((v) => v - margin), max: b.max.map((v) => v + margin) });
  }
  for (const id of ignored)
    if (!parts.has(id) || id === leftId || id === rightId) fail('Ausgelassenes Teil fehlt oder ist ein Anschluss.');
  const from = ports(start, leftId, parts, moves, 'Start'),
    to = ports(end, rightId, parts, moves, 'Ziel');
  if ((start && end && length(from[0].point, to[0].point) < 0.02) || (leftId && leftId === rightId && (!start || !end)))
    fail('Zwei unterschiedliche Anschlüsse wählen.');
  let result = searchCable(from, to, boxes, bendRadius, margin);
  if (!result.corners && (!start || !end)) {
    const optionsA = ports(start, leftId, parts, moves, 'Start', diameter / 2);
    const optionsB = ports(end, rightId, parts, moves, 'Ziel', diameter / 2);
    if (optionsA.length > from.length || optionsB.length > to.length)
      result = searchCable(optionsA, optionsB, boxes, bendRadius, margin);
  }
  const { corners, blocked, blockers, attempts } = result;
  if (blocked) {
    const names = blockers.slice(0, 3).map((id) => project.nodes.find((n) => n.id === id)?.name ?? id);
    fail(blocked + ' liegt im Schutzbereich von ' + names.join(', ') + '. Anschluss-ID, Position oder Spiel prüfen.', {
      blocked,
      blockers,
    });
  }
  if (!corners) fail('Kein freier Leitungsweg im Suchraster. Anschlusslage, Spiel oder Biegeradius ändern.');
  const route = roundPath(corners, bendRadius);
  if (
    axes.some(
      (k) => Math.max(...route.points.map((p) => p[k])) - Math.min(...route.points.map((p) => p[k])) + diameter > 10000,
    ) ||
    route.points.some((p) => p.some((v) => Math.abs(v) + diameter / 2 > 100000))
  )
    fail('Leitung überschreitet den CAD-Arbeitsbereich.');
  const bends = corners.length - 2;
  const summary =
    'Leitung Ø ' +
    diameter +
    ' mm · Länge ' +
    route.length.toLocaleString('de-DE', { maximumFractionDigits: 2 }) +
    ' mm · Bögen ' +
    bends +
    ' · Radius ' +
    bendRadius +
    ' mm · Spiel ' +
    clearance +
    ' mm. ' +
    boxes.length +
    ' Hüllboxen berücksichtigt. ' +
    (ignoreIds.length ? ignoreIds.length + ' Teile ausgelassen. ' : '') +
    (leftId || rightId ? 'Anschlüsse am Bauteil prüfen. ' : '') +
    'Gilt nur für die berechnete Stellung.';
  return {
    ...route,
    corners,
    bends,
    diameter,
    bendRadius,
    clearance,
    color,
    summary,
    attempts,
    obstacleCount: boxes.length,
    ignoredIds: [...ignoreIds],
    values: pose?.values ?? [],
    start: route.points[0],
    end: route.points.at(-1),
  };
}

// A circular bend is an analytic torus intersected with a quadrant. The
// resulting end disks are exactly tangent to the adjacent native cylinders.
export function cableRouteCommands(plan, alias = 'leitung') {
  if (typeof alias !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(alias)) fail('Ungültiger Leitungsalias.');
  const { diameter: d, segments, color } = plan;
  const commands = [],
    targets = [];
  const create = (as, type, size, pos, rot, name, params = {}) => {
    commands.push({ op: 'create', as, type, size, pos, rot, color, params, solid: true, name: alias + ' · ' + name });
    return '$' + as;
  };
  for (const [i, s] of segments.entries()) {
    const ref = alias + '_p' + i;
    if (s.kind === 'line') {
      const [x, y, z] = s.end.map((v, k) => v - s.start[k]);
      const rot = [0, (Math.atan2(Math.hypot(x, y), z) * 180) / Math.PI, (Math.atan2(y, x) * 180) / Math.PI];
      targets.push(
        create(
          segments.length === 1 ? alias : ref,
          'cylinder',
          [d, d, s.length],
          s.start.map((v, k) => (v + s.end[k]) / 2),
          rot,
          'Leitungsstück ' + (i / 2 + 1),
        ),
      );
    } else {
      const normal = 3 - axisOf(s.incoming) - axisOf(s.outgoing);
      const rot = [
        [0, 90, 0],
        [90, 0, 0],
        [0, 0, 0],
      ][normal];
      const span = s.radius + d / 2 + 0.1;
      const center = step(step(s.center, s.incoming, span / 2), s.outgoing, -span / 2);
      const outer = 2 * s.radius + d;
      const ring = create(ref + '_ring', 'torus', [outer, outer, d], s.center, rot, 'Bogenrohling', { wall: d });
      const box = create(
        ref + '_clip',
        'box',
        axes.map((k) => (k === normal ? d + 0.2 : span)),
        center,
        [0, 0, 0],
        'Bogenbegrenzung',
      );
      commands.push({
        op: 'group',
        operation: 'intersection',
        targets: [ring, box],
        name: alias + ' · Bogen ' + (i + 1) / 2,
        as: ref,
      });
      targets.push('$' + ref);
    }
  }
  if (targets.length > 1) commands.push({ op: 'group', targets, as: alias, name: alias + ' · Leitung Ø ' + d + ' mm' });
  return commands;
}
