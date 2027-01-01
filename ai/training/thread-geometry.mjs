import { readFileSync } from 'node:fs';
import { buildCadThread, cadThreadDefinition } from '../../src/cad-screw-surfaces.js';
import { cadRayHits, transformCad, validateCadSolid } from '../../src/cad-native-kernel.js';

const allowedPitches = JSON.parse(readFileSync(new URL('./thread-pitches.json', import.meta.url), 'utf8'));
// The lab uses an unchamfered single-start profile, no fit allowance and a round nut.
// An exact Y reflection reverses handedness while retaining the phase at positive X.
const reflectY = [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function measure(oc, solid, params) {
  const { major, minor, crest, gap, flank } = cadThreadDefinition(params);
  const { pitch, length, diameter, kind, hand } = params;
  const { bounds, volume, solids } = validateCadSolid(oc, solid);
  const external = kind === 'external',
    outer = external ? diameter : 2 * diameter;
  const full = crest * major ** 2 + gap * minor ** 2 + (flank * (major ** 2 + major * minor + minor ** 2)) / 3;
  const swept = (2 * Math.PI * length * full) / pitch;
  const expected = external ? swept : Math.PI * diameter ** 2 * length - swept;
  const ray = (turn, x, y) => {
    const hits = cadRayHits(oc, solid, { origin: [0, 0, -length / 2 + turn * pitch], direction: [x, y, 0] });
    if (!hits.length) throw Error('Keine Flanke getroffen.');
    return Math.hypot(...hits[0].point.slice(0, 2));
  };
  const sign = hand === 'right' ? 1 : -1;
  const top = ray(1, 1, 0),
    bottom = ray(0.5, 1, 0);
  const probes = [
    [top, major],
    [bottom, minor],
    [ray(1.5, 1, 0), minor],
    [ray(1.25, 0, sign), major],
    [ray(1.25, 0, -sign), minor],
    [ray(0.75, 0, -sign), major],
  ];
  const maxError = Math.max(...probes.map(([a, b]) => Math.abs(a - b)));
  const valid =
    solids === 1 &&
    bounds.size.every((v, i) => Math.abs(v - [outer, outer, length][i]) < 0.003) &&
    Math.abs(volume - expected) < Math.max(0.002 * swept, 0.001) &&
    maxError < 0.005;
  return { valid, volume, size: bounds.size, major: top * 2, minor: bottom * 2, maxError, pitch, hand };
}

export function verifyThread(oc, c) {
  if (
    c.op !== 'thread' ||
    !['external', 'nut'].includes(c.kind) ||
    !['right', 'left'].includes(c.hand) ||
    !Number.isInteger(c.diameter) ||
    !allowedPitches[c.diameter]?.includes(c.pitch) ||
    !Number.isInteger(c.length) ||
    c.length < 4 ||
    c.length > 24
  )
    throw Error('Gewinde außerhalb des Prüfbereichs.');
  const { kind, diameter, pitch, length, hand } = c;
  const params = {
    profile: 'metric',
    kind,
    diameter,
    pitch,
    length,
    hand,
    leadIn: 0,
    clearance: 0,
    outerShape: 'round',
    outerDiameter: 2 * diameter,
  };
  let last;
  // Use the opposite winding if a native Boolean fails or the resulting profile is missing.
  const primary = diameter === 8 && pitch === 1.25 ? 'left' : hand;
  for (const winding of [primary, primary === 'right' ? 'left' : 'right']) {
    let shape, reflected;
    try {
      shape = buildCadThread(oc, { ...params, hand: winding });
      if (winding !== hand) reflected = transformCad(oc, shape, reflectY);
      const proof = measure(oc, reflected || shape, params);
      if (proof.valid) return { ...proof, reflected: !!reflected };
      last = 'Profil, Drehrichtung, Volumen oder Maße nicht bestätigt.';
    } catch (e) {
      if (e.code === 'CAD_KERNEL_FATAL' || e instanceof WebAssembly.RuntimeError) throw e;
      last = e.message;
    } finally {
      reflected?.delete();
      shape?.delete();
    }
  }
  return { valid: false, error: last };
}
