// Joint programs store editable targets. No executable expressions or cached geometry.
import { flags } from './organization.js';
import { Matrix4, Vector3, Quaternion } from 'three';
import { cadJointMotionMatrix, compileCadJointMotion } from './cad-joints-data.js';
import { check, validatePrograms } from './cad-motion-program-data.js';
export function newProgram(p, name = 'Neues Programm') {
  const drives = p.joints?.drives ?? [],
    followers = new Set(drives.map((d) => d.linear));
  const joints = (p.joints?.joints ?? []).filter((j) => j.kind !== 'fixed' && !followers.has(j.id));
  const bindings = joints.map((j) => [j.id, j.kind, j.parentId, j.childId]);
  const a = {
    id: crypto.randomUUID(),
    name,
    bindings,
    positions: [{ name: 'Start', q: joints.map((j) => j.value) }],
    steps: [],
    loop: false,
  };
  const template = p.motionPrograms?.find((v) => JSON.stringify(v.bindings) === JSON.stringify(bindings));
  if (template?.tool) a.tool = structuredClone(template.tool);
  if (template?.gripper) a.gripper = structuredClone(template.gripper);
  return a;
}
export function programAxes(p, a) {
  const joints = new Map(p.joints?.joints.map((j) => [j.id, j]));
  return a.bindings.map(([id, kind, parent, child]) => {
    const j = joints.get(id);
    check(j && j.kind === kind && j.parentId === parent && j.childId === child, 'Gelenk neu zuordnen · ' + id);
    return j;
  });
}
// The staged solver retains independent axes and computes coupled followers.
export function jogProgramAxis(solver, axes, index, value) {
  const pose = solver.preview([{ jointId: axes[index].id, value }]);
  const resolved = new Map(pose.values.map((j) => [j.jointId, j.value]));
  return { placements: pose.placements, q: axes.map((j) => resolved.get(j.id)) };
}
export function editPrograms(p, request) {
  const list = [...(p.motionPrograms ?? [])];
  if (request.action === 'remove') {
    const i = list.findIndex((a) => a.id === request.id);
    check(i >= 0, 'Programm fehlt.');
    list.splice(i, 1);
  } else {
    check(request.action === 'save');
    const program = validatePrograms([request.program])[0];
    const i = list.findIndex((a) => a.id === program.id);
    if (i >= 0) list[i] = program;
    else list.push(program);
  }
  if (list.length) {
    p.motionPrograms = validatePrograms(list);
    p.version = 45;
  } else delete p.motionPrograms;
  return { metadataOnly: true, action: request.action };
}
const mat = (a) => new Matrix4().fromArray(a);
const point = (m) => new Vector3().setFromMatrixPosition(m);
function orientation(m) {
  return new Quaternion().setFromRotationMatrix(m).normalize();
}
function error6(m, target) {
  const v = point(target).sub(point(m)),
    q = orientation(target).multiply(orientation(m).invert());
  const w = 200 * (q.w < 0 ? -1 : 1);
  return [v.x, v.y, v.z, w * q.x, w * q.y, w * q.z];
}
// Damped least squares in the 6D task space. Rotations use a 100 mm characteristic radius.
function solve(columns, e) {
  const a = e.map((n, i) => [...e.map((_, j) => columns.reduce((v, c) => v + c[i] * c[j], i === j ? 0.01 : 0)), n]);
  for (let j = 0; j < 6; j++) {
    const r = a[j],
      d = r[j];
    for (let k = j; k <= 6; k++) r[k] /= d;
    for (let i = 0; i < 6; i++)
      if (i !== j) {
        const f = a[i][j];
        for (let k = j; k <= 6; k++) a[i][k] -= f * r[k];
      }
  }
  return columns.map((c) => c.reduce((v, n, i) => v + n * a[i][6], 0));
}
export function toolSolver(p, a) {
  const nodes = new Map(p.nodes.map((n) => [n.id, n])),
    incoming = new Map(p.joints.joints.map((j) => [j.childId, j]));
  const chain = [],
    seen = new Set();
  let id = a.tool?.rootId;
  check(nodes.has(id), 'Werkzeug und lokalen Greifpunkt festlegen.');
  while (incoming.has(id)) {
    check(!seen.has(id));
    seen.add(id);
    const j = incoming.get(id),
      i = a.bindings.findIndex((b) => b[0] === j.id);
    if (j.kind !== 'fixed') check(i >= 0 && j.id !== a.gripper?.id, 'Werkzeug an einem starren Flanschteil wählen.');
    chain.unshift({ j, i, parent: mat(j.parentFrame), inv: mat(j.childFrame).invert() });
    id = j.parentId;
  }
  const base = mat(nodes.get(id).transform),
    offset = new Matrix4().makeTranslation(...a.tool.point);
  const pose = (q) => {
    const m = base.clone();
    for (const { j, i, parent, inv } of chain) {
      m.multiply(parent);
      if (i >= 0) m.multiply(mat(cadJointMotionMatrix(j.kind, q[i])));
      m.multiply(inv);
    }
    return m.multiply(offset);
  };
  const vars = chain.filter((c) => c.i >= 0);
  function vertical(from, dz) {
    const target = pose(from);
    target.elements[14] += dz;
    return solveToolPose(from, target, pose, vars);
  }
  return { pose, vertical };
}

// Reuse the same damped six-dimensional solver for a complete target pose.
export function solveToolPose(from, target, pose, vars) {
    const q = [...from];
    for (let iter = 0; iter < 45; iter++) {
      const m = pose(q),
        e = error6(m, target);
      if (Math.hypot(...e.slice(0, 3)) < 0.002 && Math.hypot(...e.slice(3)) < 0.002) return q;
      const cols = vars.map(({ i }) => {
        const t = [...q];
        t[i] += 0.0001;
        return error6(m, pose(t)).map((v) => v * 10000);
      });
      const step = solve(cols, e),
        factor = 4 / Math.max(4, ...step.map(Math.abs));
      vars.forEach(({ i, j }, k) => {
        q[i] = Math.max(j.limits.min, Math.min(j.limits.max, q[i] + factor * step[k]));
      });
    }
    throw Object.assign(Error('Zielpose nicht erreichbar. Hub, Werkzeug und Achsgrenzen prüfen.'),{code:'IK_UNRESOLVED'});
}

// Quintic easing has peak normalized velocity 1.875 and acceleration 10/sqrt(3).
export function compileProgram(p, a, { fps = 24 } = {}) {
  validatePrograms([a]);
  const joints = programAxes(p, a),
    jointIds = joints.map((j) => j.id);
  const gi = a.gripper ? jointIds.indexOf(a.gripper.id) : -1;
  check(!a.gripper || gi >= 0, 'Greifer neu zuordnen.');
  const initial = joints.map((j) => j.value),
    frames = [],
    ranges = [],
    tracks = [],
    contacts = [];
  const tool = a.tool ? toolSolver(p, a) : null;
  const nodes = new Map(p.nodes.map((n) => [n.id, n]));
  const solver = compileCadJointMotion(p);
  let q = initial,
    held = null;
  const free = new Map();
  for (const step of a.steps)
    if (!step.disabled && step.kind === 'PICK' && !free.has(step.rootId)) {
      const node = nodes.get(step.rootId);
      check(
        node &&
          !node.suppressed &&
          !flags(node, p).locked &&
          !p.joints.joints.some((j) => j.parentId === node.id || j.childId === node.id) &&
          !(p.followCables ?? []).some((c) => c.leftId === node.id || c.rightId === node.id),
        'Freies Werkstück neu zuordnen.',
      );
      const track = { rootId: node.id, home: node.transform, samples: [] };
      tracks.push(track);
      free.set(node.id, { track, world: mat(node.transform), origin: point(mat(node.transform)) });
    }
  const limit = Math.min(2000, Math.floor(60000 / joints.length), 300 * fps);
  check(tracks.length <= 64 && fps >= 1 && fps <= 120);
  function emit(next) {
    check(frames.length < limit, 'Programm zu lang. Schritte aufteilen oder Zeit verkürzen.');
    q = next;
    solver.preview(jointIds.map((jointId, i) => ({ jointId, value: q[i] })));
    frames.push(q);
    if (held) free.get(held.id).world = tool.pose(q).multiply(held.relative);
    contacts.push(held?.id ?? null);
    for (const { track, world, origin } of free.values()) {
      const rot = orientation(world).multiply(orientation(mat(track.home)).invert());
      track.samples.push([...point(world).sub(origin).toArray(), ...rot.toArray()]);
    }
  }
  emit(q);
  for (const [index, s] of a.steps.entries()) {
    if (s.disabled) continue;
    const start = frames.length;
    try {
      if (s.kind === 'WAIT') {
        const count = Math.max(1, Math.ceil(fps * s.value));
        check(count <= limit, 'Pause zu lang.');
        for (let k = 0; k < count; k++) emit(q);
      } else if (s.kind === 'PICK' || s.kind === 'DROP') {
        const part = free.get(s.rootId);
        check(tool && part, 'Werkstück oder Werkzeug fehlt.');
        if (s.kind === 'PICK') {
          check(!held, 'Greifer ist belegt.');
          held = { id: s.rootId, relative: tool.pose(q).invert().multiply(part.world) };
        } else {
          check(held?.id === s.rootId, 'Werkstück wurde nicht aufgenommen.');
          held = null;
        }
        emit(q);
      } else {
        const from = q,
          goal = [...from];
        let distance;
        if (s.kind === 'PTP') {
          const pos = a.positions.find((t) => t.name === s.target);
          check(pos, 'Position fehlt · ' + s.target);
          pos.q.forEach((v, i) => {
            if (i !== gi) goal[i] = v;
          });
          distance = Math.max(...goal.map((v, i) => Math.abs(v - from[i])));
        } else if (s.kind === 'GRIP') {
          check(gi >= 0, 'Greifer konfigurieren.');
          goal[gi] = (s.value - a.gripper.zero) / a.gripper.scale;
          distance = Math.abs((goal[gi] - from[gi]) * a.gripper.scale);
        } else {
          check(tool, 'Werkzeug auswählen.');
          distance = Math.abs(s.value);
        }
        const n = Math.max(
          1,
          Math.ceil(
            fps * Math.max((1.875 * distance) / s.speed, Math.sqrt(((10 / Math.sqrt(3)) * distance) / s.accel)),
          ),
        );
        check(n + start <= limit, 'Programm zu lang. Schritte aufteilen oder Zeit verkürzen.');
        const tcp = s.kind === 'LIN' ? tool.pose(from) : null;
        for (let k = 1; k <= n; k++) {
          const u = k / n,
            f = u * u * u * (10 + u * (-15 + 6 * u));
          if (tcp) {
            const target = tcp.elements[14] + f * s.value;
            const next = tool.vertical(q, target - tool.pose(q).elements[14]);
            const actual = tool.pose(next);
            check(
              Math.hypot(
                actual.elements[12] - tcp.elements[12],
                actual.elements[13] - tcp.elements[13],
                actual.elements[14] - target,
              ) <= 0.1 && orientation(actual).angleTo(orientation(tcp)) <= Math.PI / 1800,
              'Abweichung der Werkzeugbahn zu groß.',
            );
            emit(next);
          } else emit(k === n ? goal : goal.map((v, i) => from[i] + f * (v - from[i])));
        }
      }
      ranges.push({ index, start, end: frames.length - 1 });
    } catch (e) {
      throw Error('Schritt ' + (index + 1) + ' · ' + e.message);
    }
  }
  const closed =
    !held &&
    q.every((v, i) => Math.abs(v - initial[i]) < 0.01) &&
    tracks.every((t) => {
      const v = t.samples.at(-1);
      return Math.hypot(...v.slice(0, 3)) < 0.1 && Math.abs(v[6]) > 0.999999;
    });
  if (a.loop) check(closed, 'Für Wiederholung zur Ausgangsstellung zurückkehren und Werkstücke zurücklegen.');
  const fingerJoints = new Set((p.joints.drives ?? []).filter((d) => d.rotary === a.gripper?.id).map((d) => d.linear));
  if (a.gripper) fingerJoints.add(a.gripper.id);
  const fingers = new Set(joints.filter((j) => fingerJoints.has(j.id)).map((j) => j.childId));
  for (const j of p.joints.joints) if (fingerJoints.has(j.id)) fingers.add(j.childId);
  let count;
  do {
    count = fingers.size;
    for (const j of p.joints.joints) if (j.kind === 'fixed' && fingers.has(j.parentId)) fingers.add(j.childId);
  } while (count !== fingers.size);
  return {
    name: a.name,
    bindings: a.bindings,
    frames,
    jointIds,
    fps,
    tracks,
    ranges,
    contacts,
    fingers: [...fingers],
    closed,
  };
}
