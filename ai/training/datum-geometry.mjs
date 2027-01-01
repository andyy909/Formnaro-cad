import {
  cadBoolean,
  cadClassifyPoint,
  transformCad,
  readCadBrep,
  validateCadSolid,
} from '../../src/cad-native-kernel.js';
import { exportCadStep, importCadStep } from '../../src/cad-step-io.js';
import { geometry } from './workshop-geometry.mjs';
import { rounded } from './survey-geometry.mjs';
const rad = Math.PI / 180;
const scale = (a, k) => a.map((v) => v * k);
const add = (a, b) => a.map((v, i) => v + b[i]);
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const cross = ([x, y, z], [u, v, w]) => [y * w - z * v, z * u - x * w, x * v - y * u];
const xyz = (p) => [p.X(), p.Y(), p.Z()];
const unit = (v) => scale(v, 1 / Math.hypot(...v));
const ev = (v) => v.value ?? v;
const near = (x, y) => Math.abs(x - y) < 0.00005;
function check(
  v,
  msg = 'Nur rechteckige Platten mit getrennten zylindrischen Durchgängen durch die beiden Breitseiten.',
) {
  if (!v) throw Error(msg);
}
function native(oc, fn) {
  const owned = [];
  const keep = (v) => (owned.push(v), v);
  try {
    return geometry(oc, (g) => fn(g, keep));
  } finally {
    for (const v of owned.reverse()) v.delete();
  }
}
function move(oc, keep, shape, axes, offset) {
  return keep(transformCad(oc, shape, [...axes.flatMap((axis) => [...axis, 0]), ...offset, 1]));
}
// Fixture only. The reader receives STEP bytes, with no recipe or transformation.
export function datumStep(oc, spec) {
  return native(oc, (g, keep) => {
    const [a, b, t] = spec.size;
    let part = g.box(a, b, t);
    for (const [x, y, d, tilt, azimuth] of spec.holes) {
      const q = tilt * rad,
        p = azimuth * rad;
      const axis = [Math.sin(q) * Math.cos(p), Math.sin(q) * Math.sin(p), -Math.cos(q)];
      const u = [-Math.sin(p), Math.cos(p), 0],
        v = cross(axis, u);
      const tool = move(oc, keep, g.cyl(d, 4 * (t + d), 0, 0, -(t + d)), [u, v, axis], [x, y, t]);
      part = keep(cadBoolean(oc, 'difference', part, tool));
    }
    const [alpha, beta, gamma] = spec.rotation.map((x) => x * rad);
    const c = Math.cos(alpha),
      s = Math.sin(alpha),
      m = Math.cos(beta),
      n = Math.sin(beta),
      l = Math.cos(gamma),
      k = Math.sin(gamma);
    const axes = [
      [c * m, s * m, -n],
      [c * n * k - s * l, s * n * k + c * l, m * k],
      [c * n * l + s * k, s * n * l - c * k, m * l],
    ];
    const body = move(oc, keep, part, axes, spec.offset);
    return exportCadStep(oc, [{ shape: body, name: 'Prüfplatte', color: '#227788' }]);
  });
}
function surfaces(oc, shape) {
  const exp = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE),
    planes = [],
    bores = [];
  try {
    for (; exp.More(); exp.Next()) {
      const owned = [],
        keep = (v) => (owned.push(v), v);
      try {
        const face = keep(oc.TopoDS.Face(keep(exp.Current()))),
          s = keep(new oc.BRepAdaptor_Surface(face, true));
        const type = ev(s.GetType());
        const reverse = ev(face.Orientation()) === ev(oc.TopAbs_Orientation.TopAbs_REVERSED);
        if (type === ev(oc.GeomAbs_SurfaceType.GeomAbs_Plane)) {
          const plane = keep(s.Plane()),
            axes = keep(plane.Position());
          const normal = scale(cross(xyz(keep(axes.XDirection())), xyz(keep(axes.YDirection()))), reverse ? -1 : 1);
          planes.push({ id: 'ABCDEF'[planes.length], normal, distance: dot(normal, xyz(keep(plane.Location()))) });
        } else {
          check(
            type === ev(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) &&
              near(s.LastUParameter() - s.FirstUParameter(), 2 * Math.PI),
          );
          const c = keep(s.Cylinder()),
            axis = keep(c.Axis());
          bores.push({ point: xyz(keep(axis.Location())), dir: xyz(keep(axis.Direction())), diameter: c.Radius() * 2 });
        }
        check(planes.length <= 6 && bores.length <= 4);
      } finally {
        for (const v of owned.reverse()) v.delete();
      }
    }
  } finally {
    exp.delete();
  }
  check(planes.length === 6);
  return { planes, bores };
}
const positive = (v, order) => order.map((i) => v[i]).find((c) => Math.abs(c) > 1e-7) > 0;
function orient(pair, sign) {
  if (!sign) [pair.plus, pair.minus] = [pair.minus, pair.plus];
}
function pairsOf(planes) {
  const unused = new Set(planes),
    pairs = [];
  for (const a of unused) {
    unused.delete(a);
    const b = [...unused].find((b) => Math.hypot(...add(a.normal, b.normal)) < 1e-7);
    check(b);
    unused.delete(b);
    const span = a.distance + b.distance;
    check(span >= 0.5 && span <= 2000 && pairs.every((p) => Math.abs(dot(a.normal, p.plus.normal)) < 1e-7));
    pairs.push({ span, plus: a, minus: b });
  }
  pairs.sort((a, b) => a.span - b.span);
  const [z, y, x] = pairs;
  orient(z, positive(z.plus.normal, [2, 1, 0]));
  orient(x, positive(x.plus.normal, [0, 1, 2]));
  orient(y, dot(cross(z.plus.normal, x.plus.normal), y.plus.normal) > 0);
  return pairs;
}
export function measureDatum(oc, bytes) {
  return native(oc, (g, keep) => {
    const { brep } = importCadStep(oc, bytes);
    const part = keep(readCadBrep(oc, brep.data)),
      stats = validateCadSolid(oc, part);
    check(stats.solids === 1, 'Bitte einen einzelnen Volumenkörper auswählen.');
    const { planes, bores } = surfaces(oc, part);
    const pairs = pairsOf(planes);
    const [xp, yp, zp] = [...pairs].reverse(),
      dimensions = [xp.span, yp.span, zp.span],
      axes = [xp, yp, zp].map((p) => p.plus.normal);
    const [a, b, t] = dimensions;
    const origin = [xp, yp, zp].reduce((u, p) => add(u, scale(p.plus.normal, -p.minus.distance)), [0, 0, 0]);
    const rows = pairs.map((p) => [rounded(p.span), p.plus.id, p.minus.id]);
    if (new Set(rows.map((r) => r[0])).size !== 3 || near(a, b) || near(b, t)) return { rows, ambiguous: true };
    const toLocal = (p) => axes.map((axis) => dot(axis, add(p, scale(origin, -1))));
    const [, , normal] = axes;
    let expected = a * b * t;
    const holes = bores
      .map(({ point, dir, diameter }, i) => {
        if (dot(dir, normal) > 0) dir = scale(dir, -1);
        const cos = -dot(dir, normal);
        check(
          cos >= 0.5 - 1e-8 && diameter >= 0.5,
          'Bohrung zu flach oder zu klein. Grenze 60° zur Flächennormalen und Ø0,5 mm.',
        );
        const length = t / cos;
        const top = add(point, scale(dir, (dot(point, normal) - zp.plus.distance) / cos));
        const bottom = add(top, scale(dir, length));
        const entry = toLocal(top),
          exit = toLocal(bottom);
        const r = diameter / 2;
        for (const p of [entry, exit]) {
          for (const j of [0, 1]) {
            const radius = r * Math.hypot(1, dot(dir, axes[j]) / cos);
            check(Math.min(p[j], dimensions[j] - p[j]) > radius + 0.02);
          }
        }
        // Independently probe the axis, bore wall and stock at internal sections.

        for (const f of [0.2, 0.5, 0.8]) {
          const sample = add(top, scale(dir, length * f));
          check(cadClassifyPoint(oc, part, sample) === 'outside');
        }
        const mid = add(top, scale(dir, length / 2));
        const test = unit(cross(dir, cos > 0.999999999 ? axes[0] : normal));
        for (const sign of [-1, 1]) {
          check(cadClassifyPoint(oc, part, add(mid, scale(test, sign * (r - 0.01)))) === 'outside');
          check(cadClassifyPoint(oc, part, add(mid, scale(test, sign * (r + 0.01)))) === 'inside');
        }
        expected -= Math.PI * r * r * length;
        return {
          id: 'ABCD'[i],
          x: rounded(entry[0]),
          y: rounded(entry[1]),
          diameter: rounded(diameter),
          type: 'through',
          entry: entry.map(rounded),
          exit: exit.map(rounded),
          worldIn: top.map(rounded),
          worldOut: bottom.map(rounded),
          axis: dir.map(rounded),
          angle: rounded(Math.acos(Math.min(1, cos)) / rad),
          length: rounded(length),
        };
      })
      .sort((u, v) => u.x - v.x || u.y - v.y);
    check(
      Math.abs(stats.volume - expected) < Math.max(0.0005, expected * 1e-7),
      'Kontur oder Abtrag passt nicht zu den gemessenen Achsen.',
    );
    return {
      rows,
      holes,
      origin: origin.map(rounded),
      min: [0, 0, 0],
      size: dimensions.map(rounded),
      axes: axes.map((v) => v.map(rounded)),
      planes: planes.map((p) => ({ id: p.id, normal: p.normal.map(rounded), distance: rounded(p.distance) })),
    };
  });
}
