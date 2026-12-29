import { Matrix4 } from 'three';
import { compileCadJointMotion } from './cad-joints-data.js';
import { compileMotionTracks } from './cad-motion-tracks.js';

// World XY plane. The visible rectangle is a guide, the check extends past its edges.
function movingRoots(project) {
  const edges = new Map(),
    moving = new Set();
  for (const j of project.joints?.joints ?? []) {
    if (!edges.has(j.parentId)) edges.set(j.parentId, []);
    edges.get(j.parentId).push(j.childId);
    if (j.kind !== 'fixed') moving.add(j.childId);
  }
  for (const id of moving) for (const child of edges.get(id) ?? []) moving.add(child);
  return moving;
}

function surface(record) {
  const { mesh, transform } = record;
  const p = mesh?.vertices ?? mesh?.verts,
    idx = mesh?.triangles;
  if (
    !p?.length ||
    p.length % 3 ||
    !idx?.length ||
    idx.length % 3 ||
    transform?.length !== 16 ||
    !transform.every(Number.isFinite)
  )
    return null;
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  const used = new Uint8Array(p.length / 3);
  for (const i of idx) {
    if (!Number.isInteger(i) || i < 0 || i >= used.length) return null;
    if (used[i]) continue;
    used[i] = 1;
    for (let k = 0; k < 3; k++) {
      const v = p[3 * i + k];
      if (!Number.isFinite(v)) return null;
      lo[k] = Math.min(lo[k], v);
      hi[k] = Math.max(hi[k], v);
    }
  }
  return { p, used, lo, hi, base: new Matrix4().fromArray(transform) };
}

// Matrix row Z gives an inexpensive lower bound. Refine possible minima on actual mesh vertices.
export function tableProbe(project, surfaces, trackIds = []) {
  const moving = movingRoots(project),
    extra = new Set(trackIds);
  const names = new Map(project.nodes.map((n) => [n.id, n.name || n.id]));
  const parts = [...moving, ...extra].map((id) => {
    const records = (surfaces?.(id) ?? []).map(surface);
    if (!records.length || records.includes(null))
      throw Error('Tischprüfung unvollständig · Geometrie fehlt für ' + (names.get(id) ?? id));
    return { id, name: names.get(id) ?? id, records };
  });
  const matrix = new Matrix4(),
    delta = new Matrix4();
  return (placements) => {
    const byId = new Map(placements.map((p) => [p.rootId, p]));
    let z = Infinity,
      name,
      rootId;
    for (const part of parts) {
      const pose = byId.get(part.id);
      if (pose?.absent || (!pose && extra.has(part.id))) continue;
      if (pose) delta.fromArray(pose.delta);
      for (const { p, used, lo, hi, base } of part.records) {
        const e = (pose ? matrix.multiplyMatrices(delta, base) : base).elements;
        const a = e[2],
          b = e[6],
          c = e[10],
          d = e[14];
        const lower = a * (a < 0 ? hi : lo)[0] + b * (b < 0 ? hi : lo)[1] + c * (c < 0 ? hi : lo)[2] + d;
        if (!Number.isFinite(lower)) throw Error('Ungültige Lage · ' + part.name);
        if (lower >= z || lower > pose?.clipTop) continue;
        for (let i = 0; i < p.length; i += 3) {
          if (!used[i / 3]) continue;
          const h = a * p[i] + b * p[i + 1] + c * p[i + 2] + d;
          if (h < z && !(h > pose?.clipTop)) {
            z = h;
            name = part.name;
            rootId = part.id;
          }
        }
      }
    }
    return name ? { z, name, rootId } : null;
  };
}

export function tableHit(point, level, margin) {
  return point && point.z < level + margin - 1e-5;
}

export function tableText(point, level, margin, fps) {
  if (!point) return 'Keine bewegte Geometrie';
  const gap = point.z - level;
  const label = tableHit(point, level, margin)
    ? gap < -1e-5
      ? 'Tischkollision'
      : 'Mindestabstand unterschritten'
    : 'Tischabstand';
  return (
    label +
    ' ' +
    (Math.abs(gap) < 1e-5 ? 0 : gap).toLocaleString('de-DE', { maximumFractionDigits: 2 }) +
    ' mm · ' +
    point.name +
    (fps ? ' · ' + (point.frame / fps).toLocaleString('de-DE', { maximumFractionDigits: 3 }) + ' s' : '')
  );
}

export async function inspectTable(project, seq, surfaces, { level = 0, margin = 0, check = () => {} } = {}) {
  if (!Number.isFinite(level) || !Number.isFinite(margin) || margin < 0)
    throw Error('Tischhöhe und Mindestabstand prüfen.');
  const solver = compileCadJointMotion(project),
    tracks = compileMotionTracks(project, seq);
  const probe = tableProbe(project, surfaces, tracks.ids);
  let min = null,
    first = null,
    t = performance.now();
  for (const [frame, q] of seq.frames.entries()) {
    if (performance.now() - t > 45) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      check(frame);
      t = performance.now();
    }
    const result = solver.preview(q.map((value, i) => ({ jointId: seq.jointIds[i], value })));
    const sample = probe(tracks.place(result.placements, frame));
    if (sample && (!min || sample.z < min.z)) {
      min = { ...sample, frame };
      if (!first && tableHit(min, level, margin)) first = min;
    }
  }
  check(seq.frames.length);
  if (!min) throw Error('Tischprüfung ohne bewegte Geometrie.');
  return { level, margin, minimum: min, clearance: min.z - level, first, clear: !first };
}
