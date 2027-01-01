import { cadKernelFailure } from './cad-kernel-fatal.js';
import { cadNativeScope } from './cad-native-memory.js';

// Gauss-Legendre pairs on [-1,1]. Compare each smooth boundary interval
// independently so that opposite signed errors cannot mask one another.
function rule(pairs) {
  return (a, b, f) => {
    const h = (b - a) / 2,
      m = a + h;
    let s = 0;
    for (const [x, w] of pairs) s += w * (f(m - x * h) + f(m + x * h));
    return h * s;
  };
}
const low = rule([
  [0.2386191860831969, 0.467913934572691],
  [0.6612093864662645, 0.3607615730481386],
  [0.932469514203152, 0.17132449237917036],
]);
const high = rule([
  [0.14887433898163122, 0.29552422471475287],
  [0.4333953941292472, 0.26926671930999635],
  [0.6794095682990244, 0.21908636251598204],
  [0.8650633666889845, 0.1494513491505806],
  [0.9739065285171717, 0.06667134430868814],
]);

function knots(envelope) {
  let array;
  try {
    array = (envelope.theUKnots ?? envelope.theTKnots ?? envelope).Array1();
    const count = array.Length();
    if (count < 2 || count > 96) return null;
    const start = array.Lower(),
      values = Array.from({ length: count }, (_, i) => array.Value(start + i));
    return values.every((v, i) => Number.isFinite(v) && (!i || v > values[i - 1])) ? values : null;
  } finally {
    array?.delete();
    if (envelope[Symbol.dispose]) envelope[Symbol.dispose]();
    else envelope.delete();
  }
}

// A line or a non-rational spline with monotone control abscissae crosses
// each interior U knot at most once. Reject folds and periodic boundaries.
function monotone(oc, curve, uk, scope) {
  if (curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line) return true;
  if (
    curve.GetType() !== oc.GeomAbs_CurveType.GeomAbs_BSplineCurve ||
    curve.Degree() > 3 ||
    curve.IsRational() ||
    curve.IsPeriodic() ||
    curve.NbPoles() > 96
  )
    return false;
  const spline = scope.keep(curve.BSpline());
  let min = Infinity,
    max = -Infinity,
    last,
    up = true,
    down = true;
  for (let j = 1; j <= spline.NbPoles(); j++) {
    const pole = spline.Pole(j),
      x = pole.X();
    pole.delete();
    if (!Number.isFinite(x)) return false;
    if (j > 1) {
      up &&= x >= last;
      down &&= x <= last;
    }
    min = Math.min(min, x);
    max = Math.max(max, x);
    last = x;
  }
  return up || down || !uk.slice(1, -1).some((u) => u >= min && u <= max);
}

function partition(t, uk, x) {
  const grid = t.slice();
  for (let j = 1; j < t.length; j++) {
    const l = t[j - 1],
      r = t[j],
      xl = x(l),
      xr = x(r);
    if (!Number.isFinite(xl + xr)) return null;
    for (let i = 1; i < uk.length - 1; i++) {
      const u = uk[i];
      if (u <= Math.min(xl, xr) || u >= Math.max(xl, xr)) continue;
      let lo = l,
        hi = r;
      for (let k = 0; k < 52; k++) {
        const m = (lo + hi) / 2;
        if (m === lo || m === hi) break;
        const below = x(m) < u;
        if (below === xl < xr) lo = m;
        else hi = m;
      }
      grid.push((hi + lo) / 2);
    }
  }
  return grid.sort((a, b) => a - b);
}

// BRepGProp_Face.Normal includes face orientation. The trimming edges must
// therefore be explored on the FORWARD face even for a cavity wall.
function integrate(oc, face, ctx) {
  const scope = cadNativeScope(oc, 'spline-volume'),
    { keep } = scope;
  try {
    // Prevent narrow rational spikes that both quadrature orders could miss.
    const spline = keep(keep(new oc.BRepAdaptor_Surface(face, true)).BSpline());
    let min = Infinity,
      max = 0;
    for (let i = 1; i <= spline.NbUPoles(); i++)
      for (let j = 1; j <= spline.NbVPoles(); j++) {
        const w = spline.Weight(i, j);
        min = Math.min(w, min);
        max = Math.max(w, max);
      }
    if (!(min > 0 && max <= 2 * min)) return null;
    const a = keep(new oc.BRepGProp_Face(face, true)),
      forward = keep(face.Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD));
    const { U1, U2, V1, V2 } = a.Bounds(),
      uk = knots(a.GetUKnots(U1, U2));
    if (!uk || uk.length < 10 || uk[0] !== U1 || uk.at(-1) !== U2) return null;
    const p = keep(new oc.gp_Pnt()),
      norm = keep(new oc.gp_Vec()),
      uv = keep(new oc.gp_Pnt2d()),
      der = keep(new oc.gp_Vec2d());
    let u,
      quad,
      sum = 0,
      count = 0;
    const { gx, gy, gz, offset } = ctx;
    // Match OCCT's plane convention: (N dot n) * (P dot n - plane.D).
    function inner(v) {
      a.Normal(u, v, p, norm);
      return (norm.X() * gx + norm.Y() * gy + norm.Z() * gz) * (offset + p.X() * gx + p.Y() * gy + p.Z() * gz);
    }
    function outer(t) {
      a.D12d(t, uv, der);
      // Green's theorem in the other direction: V has only one knot
      // span. Each U knot is still a boundary of the outer quadrature.
      u = uv.X();
      const v = uv.Y();
      // A trim may extend slightly beyond the nominal parameter interval.
      // Keep that actual curve (no clamping) and check convergence on it.
      const pad = (V2 - V1) * 1e-3;
      if (u < U1 - 1e-12 || u > U2 + 1e-12 || v < V1 - pad || v > V2 + pad) return NaN;
      if (der.X() === 0 || v === V1) return 0;
      const mid = (V1 + v) / 2;
      return -(quad(V1, mid, inner) + quad(mid, v, inner)) * der.X();
    }
    const localFace = keep(oc.TopoDS.Face(forward));
    const ex = keep(new oc.TopExp_Explorer(forward, oc.TopAbs_ShapeEnum.TopAbs_EDGE));
    for (; ex.More(); ex.Next()) {
      if (++count > 16) return null;
      const edge = keep(oc.TopoDS.Edge(keep(ex.Current())));
      if (
        !oriented(oc, edge) ||
        !monotone(oc, keep(new oc.BRepAdaptor_Curve2d(edge, localFace)), uk, scope) ||
        !a.Load(edge)
      )
        return null;
      const t = knots(a.GetTKnots(a.FirstParameter(), a.LastParameter()));
      if (!t) return null;
      const grid = partition(t, uk, (z) => {
        a.D12d(z, uv, der);
        return uv.X();
      });
      if (!grid) return null;
      for (let j = 1; j < grid.length; j++) {
        if ((ctx.work += uk.length) > 100000) return null;
        quad = low;
        const coarse = quad(grid[j - 1], grid[j], outer);
        quad = high;
        const fine = quad(grid[j - 1], grid[j], outer);
        ctx.error += Math.abs(fine - coarse);
        if (!(ctx.error <= 1e-6)) return null;
        sum += fine;
      }
    }
    return count ? sum : null;
  } finally {
    scope.close();
  }
}

// Use the analytic angular integral of the cylindrical plane flux.
// A helical trim can wind many times: split the original pcurve at every
// knot and adapt the remaining 1D integral locally, even for a reversed edge.
function cylinderVolume(oc, face, ctx) {
  const scope = cadNativeScope(oc, 'cylinder-volume'),
    { keep } = scope;
  try {
    const forward = keep(face.Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD)),
      local = keep(oc.TopoDS.Face(forward)),
      ex = keep(new oc.TopExp_Explorer(forward, oc.TopAbs_ShapeEnum.TopAbs_EDGE)),
      edges = [];
    let dense = false;
    for (; ex.More(); ex.Next()) {
      if (edges.length >= 32) return null;
      const edge = keep(oc.TopoDS.Edge(keep(ex.Current())));
      if (!oriented(oc, edge)) return null;
      const curve = keep(new oc.BRepAdaptor_Curve2d(edge, local)),
        first = curve.FirstParameter(),
        last = curve.LastParameter(),
        grid = [first];
      if (!(Number.isFinite(first + last) && last > first)) return null;
      if (curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_BSplineCurve) {
        if (curve.IsRational() || curve.IsPeriodic() || curve.Degree() > 3 || curve.NbKnots() > 2048) return null;
        const spline = keep(curve.BSpline());
        for (let j = 1; j <= spline.NbKnots(); j++) {
          const t = spline.Knot(j);
          if (t > first && t < last) grid.push(t);
        }
        // A non-rational span stays in the hull of degree+1 successive
        // poles. Bound angular variation to avoid undersampling many turns.
        let previous;
        for (let j = 1; j <= spline.NbPoles(); j++) {
          const pole = spline.Pole(j),
            x = pole.X();
          pole.delete();
          if (!Number.isFinite(x) || (j > 1 && Math.abs(x - previous) > Math.PI)) return null;
          previous = x;
        }
        if (grid.length >= 96) dense = true;
      } else if (curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Line) {
        const a = keep(curve.Value(first)),
          b = keep(curve.Value(last));
        if (Math.abs(b.X() - a.X()) > 2 * Math.PI + 1e-8) return null;
      } else return null;
      grid.push(last);
      edges.push({ curve, grid, sign: edge.Orientation() === oc.TopAbs_Orientation.TopAbs_FORWARD ? 1 : -1 });
    }
    if (!dense) return null;
    const a = keep(new oc.BRepGProp_Face(face, true)),
      { U1, V1, V2 } = a.Bounds(),
      uv = keep(new oc.gp_Pnt2d()),
      der = keep(new oc.gp_Vec2d()),
      p = keep(new oc.gp_Pnt()),
      norm = keep(new oc.gp_Vec()),
      { gx, gy, gz, offset } = ctx;
    // With t = U - U1 the projected normal is A cos(t) + B sin(t),
    // and the projected point is C(V) + D cos(t) + E sin(t). C is
    // affine. Integrate their product analytically from U1, retaining
    // the kernel's boundary convention even for small trim gaps.
    function sample(t, v) {
      a.Normal(U1 + t, v, p, norm);
      return [norm.X() * gx + norm.Y() * gy + norm.Z() * gz, offset + p.X() * gx + p.Y() * gy + p.Z() * gz];
    }
    const [A, start] = sample(0, V1),
      [B, quarter] = sample(Math.PI / 2, V1),
      center = (start + sample(Math.PI, V1)[1]) / 2,
      D = start - center,
      E = quarter - center,
      rise = sample(0, V2)[1] - start;
    if (!(V2 > V1)) return null;
    let sum = 0,
      error = 0;
    for (const { curve, grid, sign } of edges) {
      function flux(t) {
        curve.D1(t, uv, der);
        const angle = uv.X() - U1,
          s = Math.sin(angle),
          c = Math.cos(angle),
          axial = center + rise * ((uv.Y() - V1) / (V2 - V1));
        return (
          sign *
          der.Y() *
          (axial * (A * s + B * (1 - c)) +
            ((A * D + B * E) * angle + (A * D - B * E) * s * c + (A * E + B * D) * s * s) / 2)
        );
      }
      function interval(l, r, depth) {
        if (++ctx.work > 100000) return NaN;
        const coarse = low(l, r, flux),
          fine = high(l, r, flux),
          delta = Math.abs(coarse - fine);
        if (delta > 1e-11) {
          if (depth >= 10) return NaN;
          const m = (l + r) / 2;
          return interval(l, m, depth + 1) + interval(m, r, depth + 1);
        }
        error += delta + Math.abs(fine) * Number.EPSILON * 16;
        return fine;
      }
      for (let j = 1; j < grid.length; j++) {
        sum += interval(grid[j - 1], grid[j], 0);
        if (!Number.isFinite(sum) || error > 1e-6) return null;
      }
    }
    ctx.error += error;
    return sum;
  } finally {
    scope.close();
  }
}

function oriented(oc, entity) {
  const o = entity.Orientation();
  return o === oc.TopAbs_Orientation.TopAbs_FORWARD || o === oc.TopAbs_Orientation.TopAbs_REVERSED;
}

function candidate(oc, face, cylinders) {
  const s = new oc.BRepAdaptor_Surface(face, true);
  try {
    if (cylinders && s.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) return 'cylinder';
    return (
      s.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface &&
      s.UDegree() === 3 &&
      s.VDegree() === 2 &&
      s.NbUKnots() >= 10 &&
      s.NbUKnots() <= 64 &&
      s.NbVKnots() === 2 &&
      !s.IsUPeriodic() &&
      !s.IsVPeriodic() &&
      s.LastUParameter() - s.FirstUParameter() < 1e-3
    );
  } finally {
    s.delete();
  }
}

// Only called AFTER the native topology and solid coverage checks. Never
// integrate free faces, open shells or unverified caller data as a solid.
// The BRep text is only a cheap rejection filter for non-spline models.
export function checkedSplineVolume(oc, shape, brep, plane, point, normal) {
  const cylinders = /\n7 0 0 +[123] \d+ \d{3,} /.test(brep);
  if (!cylinders && !/\n9 [01] [01] 0 0 3 2 \d+ 3 \d{2,} 2 /.test(brep)) return null;
  if (typeof shape.ShapeType !== 'function' || shape.ShapeType() !== oc.TopAbs_ShapeEnum.TopAbs_SOLID) return null;
  const scope = cadNativeScope(oc, 'spline-solid'),
    { keep } = scope;
  try {
    const shells = keep(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_SHELL));
    if (!shells.More()) return null;
    for (; shells.More(); shells.Next()) {
      const shell = keep(shells.Current());
      if (!oriented(oc, shell) || !shell.Closed() || !oc.BRep_Tool.IsClosed(shell)) return null;
      scope.drop(shell);
    }
    const gx = normal.X(),
      gy = normal.Y(),
      gz = normal.Z();
    const ctx = { gx, gy, gz, offset: point.X() * gx + point.Y() * gy + point.Z() * gz, error: 0, work: 0 };
    const special = new Map(),
      faces = keep(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE));
    let index = 0;
    for (; faces.More(); faces.Next(), index++) {
      const current = keep(faces.Current()),
        face = keep(oc.TopoDS.Face(current));
      if (!oriented(oc, face)) return null;
      const kind = candidate(oc, face, cylinders);
      if (kind === 'cylinder') {
        const value = cylinderVolume(oc, face, ctx);
        if (Number.isFinite(value)) special.set(index, value);
      } else if (kind) {
        const value = integrate(oc, face, ctx);
        if (!Number.isFinite(value)) return null;
        special.set(index, value);
      }
      scope.drop(face);
      scope.drop(current);
    }
    if (!special.size) return null;
    const all = keep(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE)),
      props = keep(new oc.GProp_GProps());
    let sum = 0,
      correction = 0,
      absolute = 0;
    index = 0;
    for (; all.More(); all.Next(), index++) {
      let v = special.get(index);
      if (v === undefined) {
        const face = keep(all.Current());
        const err = oc.BRepGProp.VolumePropertiesGK(face, props, plane, 1e-10, false, true, false, false, false);
        scope.drop(face);
        if (!(err >= 0 && Number.isFinite(err))) return null;
        v = props.Mass();
      }
      absolute += Math.abs(v);
      const y = v - correction,
        next = sum + y;
      correction = next - sum - y;
      sum = next;
    }
    // Reject ill-conditioned sums and require convergence relative to the
    // whole solid as well as an absolute budget far below 0.001 mm³.
    return Number.isFinite(sum) && sum > 0 && ctx.error + absolute * Number.EPSILON * 16 <= Math.min(1e-6, sum * 1e-10)
      ? sum
      : null;
  } catch (error) {
    if (cadKernelFailure(oc, error)?.code === 'CAD_KERNEL_FATAL' || error?.code === 'CAD_MEMORY_BUDGET') throw error;
    return null;
  } finally {
    scope.close();
  }
}
