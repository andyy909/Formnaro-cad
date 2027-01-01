import { buildCadRecipe } from '../../src/cad-recipes.js';
import {
  cadBoolean,
  cadClassifyPoint,
  transformCad,
  validateCadSolid,
  readCadBrep,
} from '../../src/cad-native-kernel.js';
import { exportCadStep, importCadStep } from '../../src/cad-step-io.js';
import { readHoles, verifyXY } from './xy-geometry.mjs';

const near = (x, y) => Math.abs(x - y) < 0.001;
function check(value) {
  if (!value) throw Error('CAD-Prüfung von Abmessungen, Profil oder Volumen fehlgeschlagen.');
}
const pi = Math.PI;
const volume = (d, z) => (pi * d * d * z) / 4;
export function geometry(oc, fn) {
  const handles = [];
  function own(x) {
    handles.push(x);
    return x;
  }
  const move = (shape, x, y, z, rotation = [1, 0, 0, 0, 1, 0, 0, 0, 1]) => {
    const [a, b, c, d, e, f, g, h, i] = rotation;
    return own(transformCad(oc, shape, [a, b, c, 0, d, e, f, 0, g, h, i, 0, x, y, z, 1]));
  };
  const body = (type, size) => own(buildCadRecipe(oc, { type, size }));
  const stats = (shape) => validateCadSolid(oc, shape);
  const assertBody = (shape, target, size) => {
    const v = stats(shape);
    check(v.solids === 1 && near(v.volume, target) && (!size || size.every((n, i) => near(n, v.bounds.size[i]))));
    return v;
  };
  const box = (x, y, z, x0 = 0, y0 = 0, z0 = 0) => move(body('box', [x, y, z]), x0 + x / 2, y0 + y / 2, z0 + z / 2);
  const cyl = (d, h, x = 0, y = 0, z = 0) => move(body('cylinder', [d, d, h]), x, y, z + h / 2);
  const subtract = (stock, tool, removed) => {
    const shape = own(cadBoolean(oc, 'difference', stock, tool));
    assertBody(shape, stats(stock).volume - removed);
    return shape;
  };
  const at = (part, p, state) => check(cadClassifyPoint(oc, part, p) === state);
  function cut(stock, x, y, d, z0, z1, { bottom = false, depth = z1 - z0, pilot = 0 } = {}) {
    const first = bottom ? z0 : z1 - depth,
      last = first + depth;
    const lo = first - (near(first, z0) ? 1 : 0),
      hi = last + (near(last, z1) ? 1 : 0);
    const part = subtract(stock, cyl(d, hi - lo, x, y, lo), volume(d, depth) - volume(pilot, depth));
    const holes = readHoles(oc, part);
    check(
      holes.some(
        (h) => near(h.x, x) && near(h.y, y) && near(h.diameter, d) && near(h.bottom, first) && near(h.top, last),
      ),
    );
    const probe = x + (pilot + d) / 4;
    at(part, [probe, y, first + 0.05], 'outside');
    at(part, [probe, y, last - 0.05], 'outside');
    if (first > z0) at(part, [probe, y, first - 0.05], 'inside');
    if (last < z1) at(part, [probe, y, last + 0.05], 'inside');
    at(part, [x + d / 2 + 0.05, y, (first + last) / 2], 'inside');
    return part;
  }
  function pattern(length, width, depth, holes) {
    let part = box(length, width, depth);
    for (const [x, y, d] of holes) part = cut(part, x, y, d, 0, depth);
    const after = readHoles(oc, part);
    check(
      after.length === holes.length &&
        holes.every(([x, y, d]) => after.some((h) => near(h.x, x) && near(h.y, y) && near(h.diameter, d))),
    );
    return part;
  }
  function sleeve(outer, inner, length, step = false) {
    check(inner > 0 && outer > inner && length > 0);
    const part = subtract(cyl(outer, length), cyl(inner, length + 2, 0, 0, -1), volume(inner, length));
    const expected = volume(outer, length) - volume(inner, length);
    function verify(shape) {
      const { volume: v } = assertBody(shape, expected, [outer, outer, length]);
      const holes = readHoles(oc, shape);
      check(holes.length === 1 && near(holes[0].diameter, inner) && near(holes[0].top - holes[0].bottom, length));
      for (const z of [0.05, length / 2, length - 0.05]) {
        at(shape, [0, 0, z], 'outside');
        at(shape, [(outer + inner) / 4, 0, z], 'inside');
      }
      return { volume: v, measured: holes[0].diameter };
    }
    const original = verify(part);
    if (!step) return original;
    const bytes = exportCadStep(oc, [{ shape: part, name: 'Huelse', color: '#397669' }]);
    const copy = importCadStep(oc, bytes);
    check(copy.stats.solids === 1);
    const result = verify(own(readCadBrep(oc, copy.brep.data)));
    check(near(result.volume, verify(part).volume));
    return { ...result, step: true };
  }
  function slot(length, width) {
    const dx = (length - width) / 2,
      r = width / 2;
    const stock = box(100, 50, 8);
    let cutter = box(2 * dx, width, 10, 50 - dx, 25 - r, -1);
    for (const x of [50 - dx, 50 + dx]) cutter = own(cadBoolean(oc, 'union', cutter, cyl(width, 10, x, 25, -1)));
    const removed = (width * 2 * dx + pi * r * r) * 8;
    const result = subtract(stock, cutter, removed);
    for (const sign of [-1, 1]) {
      at(result, [50 + sign * (length / 2 - 0.05), 25, 4], 'outside');
      at(result, [50 + sign * (length / 2 + 0.05), 25, 4], 'inside');
      at(result, [50, 25 + sign * (r - 0.05), 4], 'outside');
      at(result, [50, 25 + sign * (r + 0.05), 4], 'inside');
    }
    return removed;
  }
  function rotated(x, y, d, depth) {
    const part = cut(box(80, 60, 10), x, y, d, 0, 10, { depth });
    const world = move(part, 100, 20, 5, [0, 1, 0, -1, 0, 0, 0, 0, 1]);
    const axis = [100 - y, 20 + x];
    at(world, [...axis, 15 - depth + 0.05], 'outside');
    at(world, [...axis, 15 - depth - 0.05], 'inside');
    const hole = readHoles(oc, world)[0];
    check(near(hole.x, axis[0]) && near(hole.y, axis[1]) && near(hole.top, 15));
    return axis;
  }
  function side(d, depth) {
    const stock = box(40, 40, 40);
    const tool = move(cyl(d, depth + 1), 40 - depth, 20, 20, [0, 0, -1, 0, 1, 0, 1, 0, 0]);
    const shape = subtract(stock, tool, volume(d, depth));
    at(shape, [40 - depth + 0.05, 20, 20], 'outside');
    at(shape, [40 - depth - 0.05, 20, 20], 'inside');
    at(shape, [39.95, 20 + d / 2 + 0.05, 20], 'inside');
  }
  function coneCheck() {
    const stock = box(40, 40, 10, -20, -20);
    const cutter = move(
      own(buildCadRecipe(oc, { type: 'cone', size: [7.2, 7.2, 12], params: { topDiameter: 4.8 } })),
      0,
      0,
      5,
    );
    const part = subtract(stock, cutter, (Math.PI * 10 * (49 + 35 + 25)) / 12);
    check(readHoles(oc, part).length === 0);
    for (const z of [1, 5, 9]) {
      const r = 3.5 - 0.1 * z;
      at(part, [r - 0.05, 0, z], 'outside');
      at(part, [r + 0.05, 0, z], 'inside');
    }
    return { start: 7, end: 5 };
  }
  function threadCheck() {
    // Das schon geschnittene Ausgangsteil einmal anlegen und sein Profil messen.
    const v = verifyXY(oc, { op: 'pilot', x: 64, y: 15, diameter: 8, hand: 'right' });
    check(v.valid);
    return { thread: 8 };
  }
  function splitStep() {
    const parts = [0, 20].map((z) => ({
      shape: subtract(cyl(24, 12, 0, 0, z), cyl(16, 14, 0, 0, z - 1), volume(16, 12)),
      name: 'Ring ' + z,
      color: '#397669',
    }));
    const { stats: copy } = importCadStep(oc, exportCadStep(oc, parts));
    check(copy.solids === 2);
    return { solids: copy.solids };
  }
  try {
    return fn({
      coneCheck,
      threadCheck,
      splitStep,
      stats,
      box,
      cyl,
      at,
      assertBody,
      volume,
      cut,
      pattern,
      sleeve,
      slot,
      rotated,
      side,
      readHoles: (part) => readHoles(oc, part),
    });
  } finally {
    for (const shape of handles.reverse()) shape.delete();
  }
}
