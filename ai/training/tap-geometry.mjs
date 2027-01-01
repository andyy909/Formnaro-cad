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

const parts = JSON.parse(readFileSync(new URL('./tap-parts.json', import.meta.url), 'utf8'));
const pitches = JSON.parse(readFileSync(new URL('./thread-pitches.json', import.meta.url), 'utf8'));
function paramsFor(c) {
  if (
    c.op !== 'tap' ||
    !Object.hasOwn(parts, c.target) ||
    !['right', 'left'].includes(c.hand) ||
    !Number.isInteger(c.diameter) ||
    c.diameter > 12 ||
    !pitches[c.diameter]?.includes(c.pitch)
  )
    throw Error('Ungültiger Gewindeschnitt.');
  const h = parts[c.target].size[2];
  if (!Number.isInteger(c.depth) || !(c.depth === 0 || (c.depth >= 4 && c.depth < h)))
    throw Error('Tiefe außerhalb des Zielteils.');
  return {
    kind: 'cutter',
    profile: 'metric',
    diameter: c.diameter,
    pitch: c.pitch,
    hand: c.hand,
    length: c.depth || h,
    clearance: 0,
    leadIn: 0,
  };
}
function verifyCut(oc, before, after, part, c, p) {
  const {
    center: [x, y, z],
    size,
  } = part;
  const { major, minor, crest, gap, flank } = cadThreadDefinition(p);
  const { pitch, length, hand } = p;
  const { bounds, volume, solids } = validateCadSolid(oc, after);
  const removed = before.volume - volume;
  const expected =
    ((2 * Math.PI * length) / pitch) *
    (crest * major ** 2 + gap * minor ** 2 + (flank * (major ** 2 + major * minor + minor ** 2)) / 3);
  const top = z + size[2] / 2,
    bottom = top - length;
  const point = (dx, dy, h) => cadClassifyPoint(oc, after, [x + dx, y + dy, h]);
  const base =
    point(0, 0, bottom - 0.25) === (c.depth ? 'inside' : 'outside') &&
    point(0, 0, z - size[2] / 2 + 0.25) === (c.depth ? 'inside' : 'outside');
  const open = point(0, 0, bottom + 0.25) === 'outside' && point(0, 0, top - 0.25) === 'outside';
  const preserved = [z, top - 0.3, z - size[2] / 2 + 0.3].every(
    (h) => point(14, 7, h) === 'outside' && point(16.85, 7, h) === 'outside' && point(17.15, 7, h) === 'inside',
  );
  const rim = point(major + 0.25, 0, top - 0.25) === 'inside';
  const ray = (turn, dx, dy) => {
    const hits = cadRayHits(oc, after, { origin: [x, y, bottom + turn * pitch], direction: [dx, dy, 0] });
    if (!hits.length) throw Error('Profil fehlt.');
    return Math.hypot(hits[0].point[0] - x, hits[0].point[1] - y);
  };
  const sign = hand === 'right' ? 1 : -1;
  const probes = [
    [ray(1, 1, 0), major],
    [ray(0.5, 1, 0), minor],
    [ray(1.5, 1, 0), minor],
    [ray(1.25, 0, sign), major],
    [ray(1.25, 0, -sign), minor],
    [ray(0.75, 0, -sign), major],
  ];
  const maxError = Math.max(...probes.map(([v, u]) => Math.abs(v - u)));
  const valid =
    solids === 1 &&
    open &&
    base &&
    rim &&
    preserved &&
    maxError < 0.005 &&
    Math.abs(removed - expected) < Math.max(0.001, 0.002 * expected) &&
    bounds.size.every((a, i) => Math.abs(a - size[i]) < 0.003 && Math.abs(bounds.center[i] - part.center[i]) < 0.003);
  return {
    valid,
    removed,
    depth: length,
    through: c.depth === 0,
    remaining: size[2] - length,
    open,
    base,
    rim,
    preserved,
    maxError,
    hand,
    pitch,
    major: probes[0][0] * 2,
    minor: probes[1][0] * 2,
  };
}

// Source BReps are independent, immutable inputs. Only the addressed solid enters the difference.
export function verifyTap(oc, c, exportResult) {
  const p = paramsFor(c);
  const part = parts[c.target];
  const [x, y, z] = part.center;
  const stock = readCadBrep(oc, part.brep);
  try {
    const before = validateCadSolid(oc, stock);
    let last;
    const first = p.diameter === 8 && p.pitch === 1.25 ? 'left' : p.hand;
    for (const winding of [first, first === 'left' ? 'right' : 'left']) {
      let raw, tool, cut;
      try {
        raw = buildCadThread(oc, { ...p, hand: winding });
        const reflected = winding !== p.hand;
        tool = transformCad(oc, raw, [
          1,
          0,
          0,
          0,
          0,
          reflected ? -1 : 1,
          0,
          0,
          0,
          0,
          1,
          0,
          x,
          y,
          z + (part.size[2] - p.length) / 2,
          1,
        ]);
        cut = cadBoolean(oc, 'difference', stock, tool);
        const proof = verifyCut(oc, before, cut, part, c, p);
        if (proof.valid) {
          if (exportResult)
            exportResult({
              target: c.target,
              before: part.brep,
              after: writeCadBrep(oc, cut),
              other: parts[c.target === 'plate' ? 'block' : 'plate'].brep,
            });
          return { ...proof, reflected };
        }
        last = 'Profil, Restboden oder vorhandene Bohrung nicht bestätigt.';
      } catch (e) {
        if (e.code === 'CAD_KERNEL_FATAL' || e instanceof WebAssembly.RuntimeError) throw e;
        last = e.message;
      } finally {
        cut?.delete();
        tool?.delete();
        raw?.delete();
      }
    }
    return { valid: false, error: last };
  } finally {
    stock.delete();
  }
}
