import { cadBoolean, cadClassifyPoint, readCadBrep, validateCadSolid } from '../../src/cad-native-kernel.js';
import { exportCadStep, importCadStep } from '../../src/cad-step-io.js';
import { geometry } from './workshop-geometry.mjs';
import { readHoles } from './xy-geometry.mjs';

export const rounded = (n) => Math.round(n * 1e4) / 1e4;
const near = (x, y) => Math.abs(x - y) < 0.0005;
function check(
  ok,
  msg = 'Die Geometrie passt nicht zu einer einfachen Platte mit senkrechten Bohrungen oder einer Hülse.',
) {
  if (!ok) throw Error(msg);
}
function native(oc, fn) {
  const owned = [];
  function keep(v) {
    owned.push(v);
    return v;
  }
  try {
    return geometry(oc, (g) =>
      fn({ ...g, keep, subtract: (part, tool) => keep(cadBoolean(oc, 'difference', part, tool)) }),
    );
  } finally {
    for (const shape of owned.reverse()) shape.delete();
  }
}
function blank(g, part) {
  const [x, y, z] = part.min,
    [a, b, h] = part.size;
  return part.ring ? g.cyl(a, h, x + a / 2, y + b / 2, z) : g.box(a, b, h, x, y, z);
}
function toolFor(g, hole, plate) {
  const lo = hole.bottom - (near(hole.bottom, plate.min[2]) ? 1 : 0);
  const hi = hole.top + (near(hole.top, plate.max[2]) ? 1 : 0);
  return g.cyl(hole.diameter, hi - lo, hole.x, hole.y, lo);
}
function build(g, plate) {
  let part = blank(g, plate);
  for (const hole of plate.holes) part = g.subtract(part, toolFor(g, hole, plate));
  return part;
}
// Only the fixture writer sees the construction data. Inspection starts from STEP bytes.
export function exampleStep(oc, spec) {
  return native(oc, (g) => {
    const [x, y, z] = spec.min,
      [a, b, height] = spec.size;
    const plate = {
      min: spec.min,
      size: spec.size,
      max: [x + a, y + b, z + height],
      ring: !!spec.ring,
      holes: spec.holes.map(([u, v, d, type, depth]) => ({
        x: x + u,
        y: y + v,
        diameter: d,
        bottom: type === 'top' ? z + height - depth : z,
        top: type === 'bottom' ? z + depth : z + height,
      })),
    };
    const part = build(g, plate);
    const list = [{ shape: part, name: 'Teil', color: '#247266' }];
    if (spec.extra) list.push({ shape: g.box(9, 8, 7, x + a + 12, y, z), name: 'Zweites Teil', color: '#247266' });
    return exportCadStep(oc, list);
  });
}
function measure(oc, shape) {
  const { bounds, volume, solids } = validateCadSolid(oc, shape);
  check(solids === 1, 'Mehrere Körper. Bitte ein einzelnes Teil auswählen.');
  const min = bounds.min.map(rounded),
    max = bounds.max.map(rounded),
    size = bounds.size.map(rounded);
  check(
    size.every((n) => n >= 0.5 && n <= 2000) && min.every((n) => Math.abs(n) < 10000),
    'Teil außerhalb des Messbereichs.',
  );
  // Extending a blind bore can leave the old and new cylindrical walls
  // as separate, adjacent faces. Never bridge a gap or a diameter change.
  const spans = [];
  for (const h of readHoles(oc, shape).sort((a, b) => a.bottom - b.bottom)) {
    const last = spans.find(
      (q) => ['x', 'y', 'diameter'].every((k) => Math.abs(q[k] - h[k]) < 1e-7) && Math.abs(q.top - h.bottom) < 1e-7,
    );
    if (last) last.top = h.top;
    else spans.push({ ...h });
  }
  const holes = spans.map((h) => {
    const [x, y, diameter, bottom, top] = [h.x, h.y, h.diameter, h.bottom, h.top].map(rounded);
    const low = near(bottom, min[2]),
      high = near(top, max[2]);
    check((low || high) && diameter >= 0.5 && top - bottom >= 0.5);
    return { x, y, diameter, bottom, top, type: low && high ? 'through' : low ? 'bottom' : 'top' };
  });
  check(holes.length <= 5, 'Mehr als fünf Bohrungen. Bitte ein einfacheres Teil auswählen.');
  holes.forEach((v, i) => {
    v.id = 'ABCDE'[i];
  });
  holes.sort((a, b) => a.x - b.x || a.y - b.y);
  const v = holes[0];
  const ring =
    holes.length === 1 &&
    v.type === 'through' &&
    near(size[0], size[1]) &&
    near(2 * v.x, min[0] + max[0]) &&
    near(2 * v.y, min[1] + max[1]) &&
    cadClassifyPoint(oc, shape, [min[0] + 0.03, min[1] + 0.03, min[2] + size[2] / 2]) === 'outside';
  return { min, max, size, volume, holes, ring };
}
export function web(part, target, d = target.diameter) {
  const { x, y } = target;
  if (part.ring) return { gap: rounded((part.size[0] - d) / 2), limit: 'Außenmantel' };
  const gaps = [
    [x - part.min[0], 'X−'],
    [part.max[0] - x, 'X+'],
    [y - part.min[1], 'Y−'],
    [part.max[1] - y, 'Y+'],
  ];
  for (const h of part.holes)
    if (h.id !== target.id) gaps.push([Math.hypot(x - h.x, y - h.y) - h.diameter / 2, 'Bohrung ' + h.id]);
  const [dist, limit] = gaps.sort((a, b) => a[0] - b[0])[0];
  return { gap: rounded(dist - d / 2), limit };
}
function match(oc, g, shape, measured) {
  for (const h of measured.holes) check(web(measured, h).gap >= 0.05);
  const copy = build(g, measured);
  const expected = g.stats(copy).volume;
  const both = g.keep(cadBoolean(oc, 'intersection', shape, copy));
  const common = g.stats(both).volume;
  check(
    near(expected, measured.volume) && near(common, measured.volume),
    'Zusätzliche Kontur, schiefe Fläche oder nicht eindeutig messbares Lochprofil. Keine Vorschau.',
  );
}
// Native handles never cross an asynchronous model call.
export function readPart(oc, bytes, dimensionsOnly = false) {
  return native(oc, (g) => {
    const { brep } = importCadStep(oc, bytes);
    const shape = g.keep(readCadBrep(oc, brep.data));
    if (dimensionsOnly) {
      const { solids, bounds } = g.stats(shape);
      check(solids === 1, 'Mehrere Körper. Bitte ein einzelnes Teil auswählen.');
      return { part: { min: bounds.min.map(rounded), max: bounds.max.map(rounded), size: bounds.size.map(rounded) } };
    }
    const part = measure(oc, shape);
    match(oc, g, shape, part);
    return { part, brep: brep.data };
  });
}
export function preview(oc, snapshot, h, op, value) {
  const { part, brep } = snapshot;
  return native(oc, (g) => {
    const changed = { ...h };
    if (op === 'widen') changed.diameter = value;
    else if (h.type === 'top') changed.bottom = rounded(h.top - value);
    else changed.top = rounded(h.bottom + value);
    const before = g.keep(readCadBrep(oc, brep));
    const after = g.subtract(before, toolFor(g, changed, part));
    const result = measure(oc, after);
    const expected = part.holes.map((v) => (v.id === h.id ? changed : v));
    const removed = g.volume(changed.diameter, changed.top - changed.bottom) - g.volume(h.diameter, h.top - h.bottom);
    check(
      removed > 0 && near(part.volume - result.volume, removed) && near(g.stats(before).volume, part.volume),
      'Abtrag stimmt nicht mit dem Soll überein.',
    );
    check(
      result.holes.length === expected.length &&
        expected.every((v) =>
          result.holes.some(
            (q) => ['x', 'y', 'diameter', 'bottom', 'top'].every((k) => near(v[k], q[k])) && q.type === v.type,
          ),
        ),
      'Nachbarbohrung oder Zielprofil verändert.',
    );
    check(['min', 'max'].every((key) => part[key].every((n, i) => near(n, result[key][i]))));
    match(oc, g, after, result);
    const side = h.type === 'bottom' ? 1 : -1;
    for (const z of [changed.bottom + 0.05, changed.top - 0.05]) {
      g.at(after, [h.x, h.y, z], 'outside');
      g.at(after, [h.x + changed.diameter / 2 + 0.03, h.y, z], 'inside');
    }
    if (h.type !== 'through')
      g.at(after, [h.x, h.y, (side === 1 ? changed.top : changed.bottom) + side * 0.03], 'inside');
    return { changed, removed: rounded(part.volume - result.volume) };
  });
}
