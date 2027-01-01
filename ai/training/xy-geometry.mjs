import { readFileSync } from 'node:fs';
import {
  cadBoolean,
  cadRayHits,
  cadClassifyPoint,
  transformCad,
  validateCadSolid,
  readCadBrep,
  writeCadBrep,
} from '../../src/cad-native-kernel.js';
import { buildCadThread, cadThreadDefinition } from '../../src/cad-screw-surfaces.js';
import { buildCadRecipe } from '../../src/cad-recipes.js';
const source = JSON.parse(readFileSync(new URL('./xy-part.json', import.meta.url), 'utf8')).brep;
const profiles = { 6: [5, 1], 8: [6.8, 1.25], 10: [8.5, 1.5] };
const close = (a, b) => Math.abs(a - b) < 0.002;
const ev = (v) => v.value ?? v;
const move = (x, y, z, mirror = false) => [1, 0, 0, 0, 0, mirror ? -1 : 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];

// Locate complete, vertical inner cylinders from the actual shape, in plate-local coordinates.
export function readHoles(oc, shape) {
  const faces = new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE),
    found = [];
  try {
    for (; faces.More(); faces.Next()) {
      const values = [],
        keep = (v) => (values.push(v), v);
      try {
        const face = keep(oc.TopoDS.Face(keep(faces.Current()))),
          ad = keep(new oc.BRepAdaptor_Surface(face, true));
        if (
          ev(ad.GetType()) !== ev(oc.GeomAbs_SurfaceType.GeomAbs_Cylinder) ||
          !close(ad.LastUParameter() - ad.FirstUParameter(), 2 * Math.PI)
        )
          continue;
        const cylinder = keep(ad.Cylinder()),
          axis = keep(cylinder.Axis()),
          dir = keep(axis.Direction()),
          loc = keep(axis.Location());
        if (Math.abs(dir.Z()) < 0.9999999) continue;
        const x = loc.X(),
          y = loc.Y(),
          radius = cylinder.Radius();
        const heights = [ad.FirstVParameter(), ad.LastVParameter()].map((v) => loc.Z() + v * dir.Z());
        const bottom = Math.min(...heights),
          top = Math.max(...heights),
          z = (bottom + top) / 2;
        const at = (a, b) => cadClassifyPoint(oc, shape, [x + a, y + b, z]);
        if (at(0, 0) !== 'outside' || at(radius + 0.025, 0) !== 'inside' || at(radius - 0.025, 0) !== 'outside')
          continue;
        found.push({ x, y, diameter: 2 * radius, bottom, top });
      } finally {
        for (const v of values.reverse()) v.delete();
      }
    }
  } finally {
    faces.delete();
  }
  return found;
}
const onAxis = (h, c) => close(h.x, c.x) && close(h.y, c.y);
export function inspectXY(holes, c) {
  const { x, y, diameter: d } = c,
    r = d / 2;
  if (![x, y, d].every(Number.isInteger) || !['pilot', 'bore'].includes(c.op))
    return 'Ungültige Koordinaten oder Werkzeugangaben.';
  if (Math.min(x, 80 - x, y, 60 - y) < r + 1) return 'Zu wenig Abstand zum Rand.';
  const pilot = c.op === 'pilot',
    at = holes.filter((h) => onAxis(h, c));
  if (pilot) {
    if (!profiles[d] || !['left', 'right'].includes(c.hand)) return 'Gewinde nicht verfügbar.';
    if (at.length !== 1) return 'Kein eindeutiges Kernloch an dieser Position.';
    const h = at[0];
    if (!close(h.top, 10) || !close(h.bottom, 0)) return 'Kein vollständiger Durchgang.';
    if (!close(h.diameter, profiles[d][0])) return 'Kernloch Ø ' + h.diameter + ' passt im Labor nicht zu M' + d + '.';
  } else if (d < 2 || d > 12 || !Number.isInteger(c.depth) || c.depth < 0 || c.depth > 9)
    return 'Durchmesser oder Tiefe außerhalb der Laborgrenzen.';
  if (holes.some((h) => !(pilot && onAxis(h, c)) && Math.hypot(x - h.x, y - h.y) < r + h.diameter / 2 + 1 - 1e-6))
    return 'Zu wenig Abstand zu einer vorhandenen Bohrung.';
  return null;
}
function threadProof(oc, part, p, c, r0) {
  const { major, minor, crest, gap, flank } = cadThreadDefinition(p);
  // Integrate only the radial portion outside the measured pilot, clipping both flanks.
  const lower = Math.max(minor, r0);
  const flat = (radius) => Math.max(0, radius ** 2 - r0 ** 2);
  const rise = (flank * (major - lower)) / (major - minor);
  const area =
    crest * flat(major) + gap * flat(minor) + rise * ((major ** 2 + major * lower + lower ** 2) / 3 - r0 ** 2);
  const expected = (2 * Math.PI * 10 * area) / p.pitch;
  const ray = (turn, dx, dy) => {
    const hits = cadRayHits(oc, part, { origin: [c.x, c.y, turn * p.pitch], direction: [dx, dy, 0] });
    if (!hits.length) throw Error('Kein Gewindeprofil.');
    return Math.hypot(hits[0].point[0] - c.x, hits[0].point[1] - c.y);
  };
  const sign = p.hand === 'right' ? 1 : -1;
  const err = Math.max(
    ...[
      [1, 1, 0, major],
      [0.5, 1, 0, lower],
      [1.5, 1, 0, lower],
      [1.25, 0, sign, major],
      [1.25, 0, -sign, lower],
      [0.75, 0, -sign, major],
    ].map(([t, x, y, r]) => Math.abs(ray(t, x, y) - r)),
  );
  return { expected, maxError: err, profile: err < 0.005, pitch: p.pitch, hand: p.hand };
}
export function verifyXY(oc, c, exportResult) {
  const stock = readCadBrep(oc, source);
  try {
    const holes = readHoles(oc, stock);
    if (holes.length !== 4) return { valid: false, error: 'Ausgangsbohrungen nicht eindeutig messbar.' };
    const error = inspectXY(holes, c);
    if (error) return { valid: false, error };
    const pilot = c.op === 'pilot',
      d = c.diameter,
      depth = c.depth || 10;
    const pre = validateCadSolid(oc, stock),
      input = holes.find((h) => onAxis(h, c));
    const p = pilot
      ? {
          kind: 'cutter',
          profile: 'metric',
          diameter: d,
          pitch: profiles[d][1],
          length: 10,
          hand: c.hand,
          clearance: 0,
          leadIn: 0,
        }
      : null;
    let failure;
    for (const winding of pilot ? ['left', 'right'] : [null]) {
      let raw, tool, part;
      try {
        const h = depth + (depth === 10 ? 2 : 1);
        raw = pilot
          ? buildCadThread(oc, { ...p, hand: winding })
          : buildCadRecipe(oc, { type: 'cylinder', size: [d, d, h] });
        tool = transformCad(oc, raw, move(c.x, c.y, pilot ? 5 : 11 - h / 2, pilot && winding !== p.hand));
        part = cadBoolean(oc, 'difference', stock, tool);
        const { solids, bounds, volume } = validateCadSolid(oc, part),
          removed = pre.volume - volume;
        const after = readHoles(oc, part);
        const preserved = holes
          .filter((b) => b !== input)
          .every((b) =>
            after.some(
              (a) => onAxis(a, b) && close(a.diameter, b.diameter) && close(a.bottom, b.bottom) && close(a.top, b.top),
            ),
          );
        const point = (z) => cadClassifyPoint(oc, part, [c.x, c.y, z]);
        const floor =
          point(10 - depth + 0.2) === 'outside' &&
          point(9.8) === 'outside' &&
          point(10 - depth - 0.2) === (depth === 10 ? 'outside' : 'inside') &&
          point(0.2) === (depth === 10 ? 'outside' : 'inside');
        const proof = pilot
          ? threadProof(oc, part, p, c, input.diameter / 2)
          : {
              expected: (Math.PI * d * d * depth) / 4,
              profile: after.some(
                (a) => onAxis(a, c) && close(a.diameter, d) && close(a.top, 10) && close(a.bottom, 10 - depth),
              ),
            };
        const valid =
          preserved &&
          floor &&
          proof.profile &&
          solids === 1 &&
          bounds.size.every((a, i) => close(a, [80, 60, 10][i]) && close(bounds.min[i], 0)) &&
          Math.abs(removed - proof.expected) < Math.max(0.002, proof.expected * (pilot ? 0.005 : 0.00001));
        if (valid) {
          if (exportResult) exportResult({ before: source, after: writeCadBrep(oc, part) });
          return {
            valid,
            removed,
            remaining: 10 - depth,
            depth,
            through: depth === 10,
            preserved,
            x: c.x,
            y: c.y,
            coreDiameter: input?.diameter,
            reflected: pilot && winding !== p.hand,
            ...proof,
          };
        }
        failure = 'Kontrolle von Lage, Nachbarlöchern, Profil, Tiefe oder Abtrag fehlgeschlagen.';
      } catch (e) {
        if (e.code === 'CAD_KERNEL_FATAL' || e instanceof WebAssembly.RuntimeError) throw e;
        failure = e.message;
      } finally {
        part?.delete();
        tool?.delete();
        raw?.delete();
      }
    }
    return { valid: false, error: failure };
  } finally {
    stock.delete();
  }
}
