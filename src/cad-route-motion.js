import { compileMotionTracks } from './cad-motion-tracks.js';
import { Vector3, Box3 } from 'three';
import { compileCadJointMotion } from './cad-joints-data.js';
import { compileCableScene } from './cad-follow-cable.js';
import { contactResolver, refineCable, segmentDistance } from './cad-motion-contact.js';

export function poseValues(sequence, index) {
  if (index < 0) return [];
  return sequence?.jointIds.map((jointId, i) => ({ jointId, value: sequence.frames[index][i] })) ?? [];
}

// Always include the saved assembly. Reuse exactly the drive/gear solver used
// by Play. A direction is chosen once for the entire sequence.
export async function* motionPoses(project, sequence, { signal, current, progress } = {}) {
  const solver = compileCadJointMotion(project),
    build = compileCableScene(project);
  const tracks = compileMotionTracks(project, sequence);
  const count = sequence?.frames.length ?? 0;
  let tick = performance.now();
  for (let index = -1; index < count; index++) {
    if (performance.now() - tick > 24) {
      progress?.(index + 1, count + 1);
      await new Promise((resolve) => setTimeout(resolve, 0));
      tick = performance.now();
    }
    signal?.throwIfAborted();
    current?.();
    const values = poseValues(sequence, index);
    let placements;
    try {
      placements = tracks.place(solver.preview(values).placements, index);
    } catch (error) {
      error.frame = index + 1;
      throw error;
    }
    const moves = new Map(placements.map((m) => [m.rootId, m]));
    yield { frame: index + 1, values, placements, moves, pose: build(placements) };
  }
  signal?.throwIfAborted();
  current?.();
}
export function cablePath(d, r) {
  const points = r.points.map((p) => new Vector3(...p));
  const tolerance =
    1e-6 + (r.minRadius ? 2 * r.minRadius * Math.sin(d.length / (4 * r.minRadius * (points.length - 1))) ** 2 : 0);
  const box = new Box3().setFromPoints(points).expandByScalar(d.diameter / 2 + d.clearance + tolerance);
  return { d, points, tolerance, box };
}
export function pathContact(a, b) {
  if (!a.box.intersectsBox(b.box)) return null;
  const r = (a.d.diameter + b.d.diameter) / 2,
    error = a.tolerance + b.tolerance;
  const pad = r + Math.max(a.d.clearance, b.d.clearance) + error;
  const tmp = new Vector3(),
    box = new Box3();
  let hit = null;
  for (let i = 1; i < a.points.length; i++) {
    box
      .makeEmpty()
      .expandByPoint(a.points[i - 1])
      .expandByPoint(a.points[i])
      .expandByScalar(pad);
    for (let j = 1; j < b.points.length; j++) {
      const c = b.points[j - 1],
        d = b.points[j];
      if (
        Math.min(c.x, d.x) > box.max.x ||
        Math.max(c.x, d.x) < box.min.x ||
        Math.min(c.y, d.y) > box.max.y ||
        Math.max(c.y, d.y) < box.min.y ||
        Math.min(c.z, d.z) > box.max.z ||
        Math.max(c.z, d.z) < box.min.z
      )
        continue;
      const gap = segmentDistance(a.points[i - 1], a.points[i], c, d, tmp);
      if (gap <= pad) hit = { status: gap < r - error ? 'contact' : 'near', point: tmp.toArray() };
      if (hit?.status === 'contact') return hit;
    }
  }
  return hit;
}

export async function routeThroughMotion(project, definition, sequence, records, options = {}) {
  const resolver = contactResolver(records);
  const dirs = [
    definition.direction,
    [0, 0, 1],
    [0, 0, -1],
    [0, 1, 0],
    [0, -1, 0],
    [1, 0, 0],
    [-1, 0, 0],
    [1, 1, 0],
    [-1, 1, 0],
    [1, -1, 0],
    [-1, -1, 0],
    [0, 1, 1],
    [0, -1, 1],
    [0, 1, -1],
    [0, -1, -1],
  ];
  let candidates = dirs
    .filter((dir, i) => dirs.findIndex((v) => v.every((x, k) => x === dir[k])) === i)
    .map((direction) => ({ d: { ...definition, direction }, minReserve: Infinity, minRadius: Infinity }));
  const others = (project.followCables ?? []).filter((d) => d.id !== definition.id);
  let count = 0,
    last;
  for await (const { pose, moves, frame } of motionPoses(project, sequence, options)) {
    count++;
    const paths = others.map((d) => cablePath(d, pose.check(d)));
    candidates = candidates.filter((c) => {
      const raw = pose.check(c.d);
      const report = refineCable(raw, c.d, moves, resolver);
      if (!report.ok) {
        last = report.warnings.join(' ');
        return false;
      }
      const path = cablePath(c.d, report);
      for (const other of paths)
        if (pathContact(path, other)) {
          last = 'Abstand zu ' + other.d.name + '.';
          return false;
        }
      // Reject a jump in the bow plane near a direction parallel to the chord.
      const bow = path.points[Math.floor(path.points.length / 2)]
        .clone()
        .sub(path.points[0].clone().lerp(path.points.at(-1), 0.5));
      if (frame > 1 && bow.length() > c.d.diameter && c.previous.length() > c.d.diameter && bow.dot(c.previous) < 0) {
        last = 'Sprung der Bogenrichtung.';
        return false;
      }
      c.previous = bow;
      c.minReserve = Math.min(c.minReserve, report.reserve);
      c.minRadius = Math.min(c.minRadius, report.minRadius ?? Infinity);
      return true;
    });
    if (!candidates.length)
      throw Error('Kein geprüfter Bogen frei · ' + (frame ? 'Bild ' + frame : 'Grundstellung') + ' · ' + last);
  }
  const { d, minReserve, minRadius } = candidates[0];
  return { definition: d, minReserve, minRadius, count, alternatives: candidates.length };
}
