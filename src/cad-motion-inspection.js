import { beginVolumeReview, knownVolumes } from './cad-motion-volume-review.js';
import { compileMotionTracks } from './cad-motion-tracks.js';
import { Matrix4, Vector3 } from 'three';
import { cadInterfaceLocalBounds } from './cad-interface-state.js';
import { rigidDelta, contactResolver, refineCable } from './cad-motion-contact.js';
import { motionPoses, cablePath, pathContact, poseValues } from './cad-route-motion.js';
import { compileCadJointMotion } from './cad-joints-data.js';

export function inspectionPose(project, sequence, frame) {
  const solver = compileCadJointMotion(project);
  let last = solver.preview([]);
  for (let i = 0; i < frame; i++) last = solver.preview(poseValues(sequence, i));
  return { ...last, placements: compileMotionTracks(project, sequence).place(last.placements, frame - 1) };
}

// Rigidly connected components have invariant internal distances. Check
// relative motion across components, including stationary obstacles.
function components(project) {
  const fixed = new Map(),
    moving = new Set();
  for (const j of project.joints?.joints ?? []) {
    if (j.kind === 'fixed') fixed.set(j.childId, j.parentId);
    else moving.add(j.childId);
  }
  const groups = new Map();
  for (const node of project.nodes) {
    let id = node.id;
    while (fixed.has(id)) id = fixed.get(id);
    groups.set(node.id, id);
  }
  return { groups, moving };
}
// Project both transformed local bounds onto their six face normals.
// A separating plane suffices to discard a candidate, even with affine scale.
function orientedBounds(project) {
  const local = new Map(),
    placed = new Map();
  for (const node of project.nodes) local.set(node.id, node);
  return (pose) => {
    for (const id of pose.changed) {
      const { min, max } = cadInterfaceLocalBounds(local.get(id));
      const m = new Matrix4().fromArray(pose.transforms.get(id));
      const center = new Vector3(...min).lerp(new Vector3(...max), 0.5).applyMatrix4(m);
      const dirs = [0, 1, 2].map((i) => new Vector3().setFromMatrixColumn(m, i));
      const normals = dirs.map((v, i) =>
        v
          .clone()
          .cross(dirs[(i + 1) % 3])
          .normalize(),
      );
      const spans = dirs.map((v, i) => v.multiplyScalar((max[i] - min[i]) * 0.5));
      placed.set(id, { center, spans, normals });
    }
    function extent(box, n) {
      return Math.abs(n.dot(box.spans[0])) + Math.abs(n.dot(box.spans[1])) + Math.abs(n.dot(box.spans[2]));
    }
    return (x, y) => {
      const a = placed.get(x),
        b = placed.get(y);
      for (const group of [a, b])
        for (const n of group.normals)
          if (Math.abs(n.dot(a.center) - n.dot(b.center)) > extent(a, n) + extent(b, n) + 1e-6) return true;
      return false;
    };
  };
}
function sweep(boxes, groups, moving, visit) {
  const sorted = boxes.slice().sort((a, b) => a.lo[0] - b.lo[0]);
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i],
      left = groups.get(a.id);
    for (let k = i + 1; k < sorted.length; k++) {
      const b = sorted[k];
      if (b.lo[0] > a.hi[0]) break;
      if (a.lo[1] > b.hi[1] || b.lo[1] > a.hi[1] || a.lo[2] > b.hi[2] || b.lo[2] > a.hi[2]) continue;
      const right = groups.get(b.id);
      if (left === right || (!moving.has(left) && !moving.has(right))) continue;
      if (a.id < b.id) visit(a, b);
      else visit(b, a);
    }
  }
}

// Prune pairs of disjoint triangle clusters. An exhausted budget or absent
// surface is inconclusive. This finds potential *surface* contact, not volume.
function surfacePairs(resolver) {
  const identity = new Matrix4();
  return (moves) => {
    const placed = new Map(),
      deltas = new Map();
    function matrix(id) {
      if (!moves.has(id)) return identity;
      if (!deltas.has(id)) deltas.set(id, rigidDelta(moves.get(id).delta));
      return deltas.get(id);
    }
    function bounds(n, m) {
      if (!placed.has(n)) placed.set(n, n.box.clone().applyMatrix4(m).expandByScalar(1e-5));
      return placed.get(n);
    }
    return (a, b) => {
      const x = resolver.getBoundsTree(a),
        y = resolver.getBoundsTree(b);
      const m = matrix(a),
        n = matrix(b);
      if (!x || !y || !m || !n) return true;
      let budget = 256;
      function visit(l, r) {
        if (--budget < 0) return true;
        const u = bounds(l, m),
          v = bounds(r, n);
        if (!u.intersectsBox(v)) return false;
        if (l.items && r.items) return true;
        if (r.items || (!l.items && u.min.distanceToSquared(u.max) > v.min.distanceToSquared(v.max)))
          return visit(l.left, r) || visit(l.right, r);
        return visit(l, r.left) || visit(l, r.right);
      }
      return visit(x, y);
    };
  };
}

export async function inspectMotion(project, sequence, records, options = {}) {
  // A missing or unreadable review must never stop the live inspection.
  let review = await beginVolumeReview(project, sequence).catch(() => undefined);
  const measured = knownVolumes(project), candidates = new Set();
  const resolver = contactResolver(records);
  const findings = new Map(),
    pairs = new Map(),
    separated = new Map(),
    clusters = surfacePairs(resolver),
    defs = project.followCables ?? [];
  const result = {
    frames: 0,
    tests: 0,
    boxTests: 0,
    cleared: 0,
    bodySamples: 0,
    leads: defs.length,
    minReserve: null,
    minRadius: null,
    complete: false,
  };
  const add = (key, hit) => {
    const prior = findings.get(key);
    if (!prior || (prior.level === 'warn' && hit.level === 'bad')) findings.set(key, hit);
  };
  try {
    const poses = motionPoses(project, sequence, options);
    // Validate the graph before following any cached parent chains.
    compileCadJointMotion(project);
    const { groups, moving } = components(project),
      orient = orientedBounds(project);
    for (const id of compileMotionTracks(project, sequence).ids) moving.add(id);
    for await (const { frame, pose, moves } of poses) {
      const paths = [];
      for (const d of defs) {
        const raw = pose.check(d);
        const r = refineCable(raw, d, moves, resolver);
        const path = cablePath(d, r);
        result.tests++;
        result.boxTests += raw.blockers.length;
        result.cleared += raw.blockers.length - r.blockers.length;
        result.minReserve = Math.min(result.minReserve ?? Infinity, r.reserve);
        if (r.minRadius !== null) result.minRadius = Math.min(result.minRadius ?? Infinity, r.minRadius);
        const base = { frame, leftId: d.leftId, rightId: d.rightId, point: r.points[Math.floor(r.points.length / 2)] };
        for (const [key, invalid, text] of [
          ['length', r.reserve < -1e-7, 'zu kurz'],
          ['radius', r.minRadius !== null && r.minRadius < d.bendRadius - 1e-7, 'Biegeradius unterschritten'],
          ['ends', r.distance < d.diameter, 'Anschlüsse zu nah'],
        ])
          if (invalid) add(JSON.stringify([key, d.id]), { ...base, level: 'bad', text: d.name + ' · ' + text });
        for (const h of r.contacts ?? []) {
          const level = h.status === 'contact' ? 'bad' : 'warn';
          const note = level === 'bad' ? 'Netzkontakt' : h.status === 'near' ? 'Abstand knapp' : 'ungeklärt';
          const part = pose.boxes.find((b) => b.id === h.id);
          add(JSON.stringify(['cable', d.id, h.id]), {
            ...base,
            level,
            rightId: h.id,
            point: h.point,
            text: d.name + ' / ' + part.name + ' · ' + note,
          });
        }
        for (const other of paths) {
          const h = pathContact(path, other);
          if (h)
            add(JSON.stringify(['pair', d.id, other.d.id]), {
              ...base,
              point: h.point,
              level: h.status === 'contact' ? 'bad' : 'warn',
              text: d.name + ' / ' + other.d.name + (h.status === 'contact' ? ' · Kabelkontakt' : ' · Abstand knapp'),
            });
        }
        paths.push(path);
      }
      const apart = orient(pose),
        candidate = clusters(moves);
      sweep(pose.boxes, groups, moving, (a, b) => {
        if (apart(a.id, b.id)) return;
        const held = sequence?.contacts?.[frame-1];
        const gripping=!!held&&((held===a.id&&sequence.fingers.includes(b.id))||(held===b.id&&sequence.fingers.includes(a.id)));
        // A planned grasp is still checked. Never suppress a possible penetration.
        const key = JSON.stringify([a.id, b.id,gripping]);
        const was = pairs.get(key);
        result.bodySamples++;
        review?.add(a.id, b.id, pose);
        candidates.add(key);
        const volume = measured?.(a.id, b.id, pose);
        if (volume === 0 || was?.level === 'bad') return;
        const overlap = a.lo.map((v, k) => Math.min(a.hi[k], b.hi[k]) - Math.max(v, b.lo[k]));
        const depth = Math.min(...overlap);
        // Keep the first reproducible suspect pose per pair, never infer a solid
        // intersection from bounding boxes or equate depth with penetration.
        if (was && volume === undefined) return;
        const initial = was?.initial ?? separated.get(key)?.initial ?? frame === 0;
        const point = overlap.map((v, k) => Math.max(a.lo[k], b.lo[k]) + v / 2);
        if (volume > 0) {
          separated.delete(key);
          pairs.set(key, {
            leftId: a.id, rightId: b.id, level: 'bad', body: true, initial, point, frame, depth,
            text: a.name + ' / ' + b.name + ' · Volumenschnitt ' + Number(volume.toPrecision(6)) + ' mm³',
          });
          return;
        }
        if (!candidate(a.id, b.id)) {
          if (!was && !separated.has(key))
            separated.set(key, {
              leftId: a.id,
              rightId: b.id,
              frame,
              depth,
              initial,
              point,
              body: true,
              level: 'warn',
              text: a.name + ' / ' + b.name + ' · getrennte Netzoberflächen, Volumen ungeprüft',
            });
          return;
        }
        separated.delete(key);
        pairs.set(key, {
          leftId: a.id,
          rightId: b.id,
          level: 'warn',
          body: true,
          initial,
          point,
          frame,
          depth,
          text:
            a.name + ' / ' + b.name + (gripping ? ' · Greifkontakt geplant, Durchdringung prüfen' : initial ? ' · Hüllboxen auch in Grundstellung' : ' · neue Hüllboxüberdeckung'),
        });
      });
      if (review) await review.endFrame(frame).catch(() => { review = undefined; });
      result.frames++;
    }
    result.complete = true;
  } catch (error) {
    if (error.name === 'AbortError' || options.signal?.aborted || error.code === 'STALE_REVISION') throw error;
    const joint = project.joints?.joints.find((j) => j.id === error.jointId);
    const limit = error.code === 'JOINT_LIMIT';
    add('error', {
      frame: error.frame ?? result.frames,
      level: limit ? 'bad' : 'warn',
      invalid: true,
      leftId: joint?.parentId,
      rightId: joint?.childId,
      text:
        (joint ? joint.name + ' · ' : '') +
        error.message +
        (limit ? ' (' + error.value + ' außerhalb ' + error.min + ' … ' + error.max + ')' : ''),
    });
  }
  result.findings = [...findings.values()].sort((a, b) => Number(b.level === 'bad') - Number(a.level === 'bad'));
  result.separated = [...separated.values()];
  result.pairs = [...pairs.values()].sort((a, b) => Number(a.initial) - Number(b.initial) || b.depth - a.depth);
  result.candidatePairs = candidates.size;
  if (review && !result.pairs.some(h => h.level === 'bad') && await review.matches(result).catch(() => false)) {
    result.volumeReviewed = true;
    result.pairs = [];
    result.separated = [];
  }
  result.resolvedPairs = result.complete ? candidates.size - result.pairs.length - result.separated.length : 0;
  return result;
}
