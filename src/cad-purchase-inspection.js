import { Matrix4, Vector3 } from 'three';
import { readCadBrep, transformCad } from './cad-native-kernel.js';
const ev = (v) => v.value ?? v,
  xyz = (p) => new Vector3(p.X(), p.Y(), p.Z());
const mm = (v) => Math.round(v * 1000) / 1000;
const scope = () => {
  const refs = [];
  return { hold: (v) => (refs.push(v), v), end: () => refs.reverse().forEach((v) => v.delete()) };
};
// A cylinder is evidence of a possible axis, not proof of a functioning joint.
// Positions are relative to the imported envelope centre, in source orientation.
export function inspectPurchase(service, nodes, extent) {
  const oc = service.kernel,
    cylinders = [];
  const report = { sizeMm: extent.map(mm), roots: nodes.length, solids: 0, holes: [], patterns: [], clearanceMm: null };
  let faceCount = 0;
  for (const n of nodes) {
    const pool = scope(),
      m = new Matrix4().fromArray(n.transform);
    try {
      const body = pool.hold(readCadBrep(oc, n.brep.data));
      const solids = pool.hold(new oc.TopExp_Explorer(body, oc.TopAbs_ShapeEnum.TopAbs_SOLID));
      for (; solids.More(); solids.Next()) report.solids++;
      const faces = pool.hold(new oc.TopExp_Explorer(body, oc.TopAbs_ShapeEnum.TopAbs_FACE));
      for (; faces.More(); faces.Next()) {
        if (++faceCount > 12000) {
          report.partial = true;
          break;
        }
        const tmp = scope(),
          hold = tmp.hold;
        try {
          const face = hold(oc.TopoDS.Face(hold(faces.Current()))),
            surface = hold(new oc.BRepAdaptor_Surface(face, true));
          if (ev(surface.GetType()) !== ev(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder)) continue;
          const cylinder = hold(surface.Cylinder()),
            axis = hold(cylinder.Axis()),
            r = cylinder.Radius();
          const dir = xyz(hold(axis.Direction())).transformDirection(m);
          const k = dir
            .toArray()
            .map(Math.abs)
            .findIndex((v) => v > 0.999999);
          if (k < 0 || !Number.isFinite(r) || r < 0.2) continue;
          const sweep = surface.LastUParameter() - surface.FirstUParameter();
          if (sweep < Math.PI - 0.0001) continue;
          const point = xyz(hold(axis.Location())).applyMatrix4(m).toArray();
          const z = point.splice(k, 1)[0],
            sign = dir.getComponent(k);
          const mid = mm(z + (sign * (surface.FirstVParameter() + surface.LastVParameter())) / 2);
          cylinders.push({
            k,
            point: point.map(mm),
            mid,
            r: mm(r),
            inner: ev(face.Orientation()) === ev(oc.TopAbs_Orientation.TopAbs_REVERSED),
            sweep,
          });
        } finally {
          tmp.end();
        }
      }
    } finally {
      pool.end();
    }
  }
  if (report.partial || !cylinders.length) return report;
  const rings = new Map();
  for (const c of cylinders) {
    const key = [c.k, ...c.point, c.mid, c.r, c.inner].join('/');
    if (rings.has(key)) rings.get(key).sweep += c.sweep;
    else rings.set(key, c);
  }
  const full = [...rings.values()].filter((c) => c.sweep >= 2 * Math.PI - 0.001);
  const host = full.filter((c) => !c.inner && Math.hypot(...c.point) < 0.12 * c.r).sort((a, b) => b.r - a.r)[0];
  if (!host) return report;
  const { k, point } = host;
  const axis = [0, 0, 0];
  axis[k] = 1;
  const origin = point.slice();
  origin.splice(k, 0, 0);
  report.axis = 'XYZ'[k];
  report.axisPointMm = origin;
  report.lengthMm = report.sizeMm[k];
  report.diameterMm = mm(Math.max(...extent.filter((_, i) => i !== k)));
  const features = new Map(),
    groups = new Map();
  let centralRadius = 0;
  for (const c of full) {
    if (c.k !== k || !c.inner) continue;
    const x = c.point[0] - point[0],
      y = c.point[1] - point[1],
      radius = Math.hypot(x, y);
    if (radius < 0.05) {
      centralRadius = Math.max(centralRadius, c.r);
      continue;
    }
    if (c.r >= radius) continue;
    const key = c.point.join(',');
    if (!features.has(key) || features.get(key).r > c.r) features.set(key, { ...c, radius, angle: Math.atan2(y, x) });
  }
  for (const hole of features.values()) {
    const key = hole.r + '/' + Math.round(hole.radius * 20);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(hole);
    if (report.holes.length < 80) report.holes.push({ diameterMm: mm(2 * hole.r), offsetMm: hole.point });
  }
  report.holeCount = features.size;
  for (const group of groups.values()) {
    if (group.length < 3) continue;
    group.sort((a, b) => a.angle - b.angle);
    if (group.every((h, i) => Math.abs(h.angle - group[0].angle - (i * 2 * Math.PI) / group.length) < 0.005))
      report.patterns.push({ count: group.length, pcdMm: mm(2 * group[0].radius), holeMm: mm(group[0].r * 2) });
  }
  if (!centralRadius || report.solids === 0) return report;
  // The minimum native distance to the finite axial segment bounds every
  // circular cable section across the full assembly, even on stepped shafts.
  const scratch = scope(),
    hold = scratch.hold;
  try {
    const a = origin.slice(),
      b = origin.slice();
    a[k] = -extent[k] / 2 - 2;
    b[k] = extent[k] / 2 + 2;
    const line = hold(
      hold(new oc.BRepBuilderAPI_MakeEdge(hold(new oc.gp_Pnt(...a)), hold(new oc.gp_Pnt(...b)))).Edge(),
    );
    let radius = centralRadius;
    for (const node of nodes) {
      const local = hold(readCadBrep(oc, node.brep.data)),
        world = hold(transformCad(oc, local, node.transform));
      const query = hold(new oc.BRepExtrema_DistShapeShape(line, world));
      if (!query.IsDone() || !Number.isFinite(query.Value())) return report;
      radius = Math.min(radius, query.Value());
      if (radius < 0.001) break;
    }
    report.clearanceMm = [40, 32, 25, 20, 16, 12, 10, 8, 6, 4].find((d) => d + 0.001 < 2 * radius) ?? 0;
  } finally {
    scratch.end();
  }
  return report;
}
