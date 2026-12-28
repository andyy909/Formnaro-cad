import { Matrix4, Quaternion, Vector3 } from 'three';

// Optional bundled trajectories for unjointed workpieces, tools and carriers.
// Each sample is a displacement in world mm, optional Y rotation in radians
// about the original local origin and optional build height (absolute world Z).
// For arbitrary rigid orientation use [dx, dy, dz, qx, qy, qz, qw].
// Null means the part has not yet been printed. The saved pose has no tracks.
export function compileMotionTracks(project, sequence) {
  const tracks = sequence?.tracks;
  if (!tracks?.length) return { ids: [], place: (placements) => placements };
  const nodes = new Map(project.nodes.map((n) => [n.id, n]));
  const bound = new Set();
  for (const j of project.joints?.joints ?? []) {
    bound.add(j.childId);
    bound.add(j.parentId);
  }
  for (const c of project.followCables ?? []) {
    bound.add(c.leftId);
    bound.add(c.rightId);
  }
  const parts = tracks.map(({ rootId, home, samples }) => {
    const node = nodes.get(rootId);
    if (!node || node.suppressed || bound.has(rootId) ||
        !Array.isArray(home) || home.length !== 16 || home.some((v,i) => !Number.isFinite(v) || Math.abs(node.transform[i]-v) > 1e-6) ||
        !Array.isArray(samples) || samples.length !== sequence.frames.length ||
        samples.some(p => {
          if (p === null) return false;
          if (!Array.isArray(p) || !p.every(Number.isFinite)) return true;
          if (p.length === 7) return Math.abs(Math.hypot(...p.slice(3)) - 1) > 1e-6;
          return p.length < 3 || p.length > 5;
        }))
      throw Error('Bewegungsfolge passt nicht zur Baugruppe. Ausgangspositionen und Verbindungen prüfen.');
    bound.add(rootId);
    return { rootId, base: new Matrix4().fromArray(node.transform), samples };
  });
  const matrix = new Matrix4(), pivot = new Vector3(), shift = new Vector3(), rotation = new Quaternion();
  return {
    ids: parts.map((p) => p.rootId),
    place(placements, index) {
      if (index < 0) return placements;
      const result = placements.slice();
      for (const {rootId, base, samples} of parts) {
        const sample = samples[index];
        const [dx, dy, dz, angle = 0] = sample ?? [0, 0, 0];
        const spatial = sample?.length === 7;
        if (spatial) matrix.makeRotationFromQuaternion(rotation.fromArray(sample, 3).normalize());
        else matrix.makeRotationY(angle);
        pivot.setFromMatrixPosition(base);
        shift.copy(pivot).applyMatrix4(matrix).negate().add(pivot);
        matrix.setPosition(dx + shift.x, dy + shift.y, dz + shift.z);
        const clipTop = spatial ? undefined : sample?.[4];
        result.push({rootId, delta:matrix.toArray(), transform:matrix.multiply(base).toArray(),
          absent:sample === null, clipTop});
      }
      return result;
    },
  };
}
