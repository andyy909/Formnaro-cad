import { Euler, Matrix4, Vector3 } from 'three';
import { spatialGeometry, planSpatialPath } from './cad-spatial-path.js';
import { solveToolPose } from './cad-motion-program.js';

const vector = (v, n = 3) => Array.isArray(v) && v.length === n && v.every(Number.isFinite);
const check = (v, s) => {
  if (!v) throw Object.assign(Error(s), { code: 'JOINT_PATH_INPUT' });
};
const frame = (xyz, angles) => {
  check(vector(xyz) && vector(angles), 'Werkzeugposition und XYZ-Winkel prüfen.');
  return new Matrix4().makeRotationFromEuler(new Euler(...angles.map((n) => (n * Math.PI) / 180))).setPosition(...xyz);
};
export function inverseTool(project, options, signal) {
  signal?.throwIfAborted();
  const t = options.toolTarget;
  const m = spatialGeometry(project, options, { kinematics: true });
  check(t && m.groups.includes(t.axis) && vector(t.home), 'Werkzeugachse oder Nullpunkt fehlt.');
  const seed = t.seed ?? m.start,
    goal = frame(t.position, t.rotation);
  check(
    vector(seed, m.start.length) && seed.every((v, i) => v >= m.limits[i][0] && v <= m.limits[i][1]),
    'Startwinkel prüfen.',
  );
  const pose = (q) =>
    m
      .positions(q, t.axis)
      .clone()
      .multiply(new Matrix4().makeTranslation(...t.home));
  const vars = m.limits.map(([min, max], i) => ({ i, j: { limits: { min, max } } }));
  let q;
  try {
    q = solveToolPose(seed, goal, pose, vars);
  } catch (e) {
    if (e.code !== 'IK_UNRESOLVED') throw e;
    return { status: 'unresolved' };
  }
  if (!vector(q, seed.length)) return { status: 'unresolved' };
  m.native(q);
  return {
    status: 'pose',
    axes: options.axes,
    q,
    position: new Vector3().setFromMatrixPosition(pose(q)).toArray(),
    pathChecked: false,
  };
}

const name = /^[A-Za-z0-9_-]{1,24}$/;
const parse = (s) =>
  typeof s === 'string' && /^([A-Za-z0-9_-]{1,24})>([A-Za-z0-9_-]{1,24})@([A-Za-z0-9_-]{1,24})$/.exec(s);
const own = (o, k) => Object.hasOwn(o, k);
const equal = (a, b) => a.elements.every((v, i) => Math.abs(v - b.elements[i]) < 1e-5);

// Stations are taught poses. A grip is the workpiece frame at the saved
// tool position. At every dock all allowed grips must agree on one pose.
export async function planCellPath(project, options, signal) {
  signal?.throwIfAborted();
  const {
    cell,
    transfers,
    axes,
    clearance = 5,
    maxSeconds = Infinity,
    obstacles,
    zones = [],
    selfPairs = [],
    speeds,
  } = options;
  check(
    cell && Array.isArray(transfers) && transfers.length > 0 && transfers.length <= 16 && maxSeconds > 0,
    '1 bis 16 Transporte angeben.',
  );
  const { stations, grips, parts, axis, dwell = 0.5 } = cell;
  const base = { axes, clearance, obstacles, zones, selfPairs, speeds };
  const m = spatialGeometry(project, base, { kinematics: true });
  check(m.groups.includes(axis) && Number.isFinite(dwell) && dwell >= 0, 'Werkzeugachse und Greifzeit prüfen.');
  for (const [map, limit] of [
    [stations, 16],
    [parts, 12],
    [grips, 8],
  ])
    check(
      map &&
        Object.keys(map).length > 0 &&
        Object.keys(map).length <= limit &&
        Object.keys(map).every((k) => name.test(k)),
      'Stations-, Griff- und Werkstückliste prüfen.',
    );
  const grip = new Map(Object.entries(grips).map(([k, g]) => [k, frame(g.center, g.rotation)]));
  const dock = new Map();
  for (const [id, s] of Object.entries(stations)) {
    for (const [k, q] of Object.entries(s.poses)) {
      check(
        grip.has(k) && vector(q, axes.length) && q.every((v, i) => v >= m.limits[i][0] && v <= m.limits[i][1]),
        'Ungültige Greifstellung · ' + id,
      );
      const target = m.positions(q, axis).clone().multiply(grip.get(k));
      check(!dock.has(id) || equal(dock.get(id), target), 'Griffe ergeben verschiedene Werkstücklagen · ' + id);
      dock.set(id, target);
    }
    check(dock.has(id), 'Greifstellung fehlt · ' + id);
  }
  const loc = new Map();
  for (const [id, p] of Object.entries(parts)) {
    check(
      vector(p.size) &&
        p.size.every((n) => n > 0) &&
        dock.has(p.from) &&
        dock.has(p.to) &&
        ![...loc.values()].includes(p.from),
      'Werkstückdaten oder Belegung prüfen.',
    );
    loc.set(id, p.from);
  }
  const stages = new Map(),
    legs = [];
  for (const [id, p] of Object.entries(parts)) {
    if (p.work === undefined) continue;
    check(
      Array.isArray(p.work) &&
        p.work.length <= 15 &&
        p.work.every(
          (w) =>
            dock.has(w?.station) &&
            Number.isFinite(w.min) &&
            Number.isFinite(w.max) &&
            w.min >= 0 &&
            w.max >= w.min &&
            [0, 90].includes(w.turn ?? 0),
        ),
      'Bearbeitungsfolge oder Zeitfenster prüfen.',
    );
    stages.set(id, { index: 0 });
  }
  let at = m.start,
    seconds = 0,
    completed = 0,
    step = 0;
  const result = (status, extra = {}) => ({
    status,
    step,
    seconds,
    completed,
    locations: Object.fromEntries(loc),
    legs,
    ...extra,
  });
  const stationary = () => [...loc].map(([id, k]) => ({ id: 'Teil ' + id, frame: dock.get(k), size: parts[id].size }));
  async function move(action, goal, held, stops = []) {
    const points = cell.exactRoute ? [...stops, goal] : undefined;
    const r = await planSpatialPath(project, { ...base, goal, stops, points }, signal, {
      start: at,
      held,
      resting: stationary(),
    });
    if (r.status !== 'clear')
      return result(r.status, { action, pair: r.pair, at: r.at, endpoint: r.endpoint, segment: r.step });
    legs.push({ action, part: held?.id, points: r.points, seconds: r.seconds, lowerBound: r.lowerBound });
    seconds += r.seconds;
    at = goal;
  }
  for (const text of transfers) {
    step++;
    const token = parse(text);
    if (!token) return result('format');
    const [, id, to, k] = token,
      from = loc.get(id);
    if (!from || !dock.has(to) || !grip.has(k)) return result('unknown', { id, to, grip: k });
    if ([...loc.values()].includes(to)) return result('occupied', { to });
    const p = parts[id],
      src = stations[from],
      dst = stations[to];
    const blocked = [...(src.blockedBy ?? []), ...(dst.blockedBy ?? [])].find(
      (s) => s !== from && [...loc.values()].includes(s),
    );
    if (blocked) return result('interlock', { blocked });
    if (!own(src.poses, k) || !own(dst.poses, k) || (p.grips && !p.grips.includes(k)))
      return result('grip', { id, from, to, grip: k });
    const stage = stages.get(id);
    const previous = stage && p.work[stage.index - 1];
    if (stage) {
      const expected = stage.index === p.work.length ? p.to : p.work[stage.index]?.station;
      if (expected !== to) return result('sequence', { id, from, to, expected });
      if (previous?.turn) {
        const delta = Math.abs(stage.wrist - src.poses[k][axes.indexOf(axis)]);
        if (Math.abs((delta % 180) - 90) > 1e-6) return result('regrip', { id, from, grip: k });
      }
    }
    const err = await move('Greifen ' + id + ' / ' + from, src.poses[k]);
    if (err) return err;
    if (previous) {
      const elapsed = seconds - stage.release;
      if (elapsed > previous.max + 1e-8) return result('expired', { id, from, elapsed, latest: previous.max });
      const wait = Math.max(0, previous.min - elapsed);
      legs.at(-1).wait = wait;
      seconds += wait;
    }
    seconds += dwell;
    loc.delete(id);
    const held = { id: 'Teil ' + id, axis, frame: grip.get(k), size: p.size };
    const route = cell.via?.[from + '>' + to];
    const failure = await move('Ablegen ' + id + ' / ' + to, dst.poses[k], held, route?.[k] ?? []);
    if (failure) {
      loc.set(id, from);
      return { ...failure, locations: Object.fromEntries(loc) };
    }
    loc.set(id, to);
    seconds += dwell;
    if (stage) {
      stage.index++;
      stage.release = seconds;
      stage.wrist = dst.poses[k][axes.indexOf(axis)];
    }
    completed++;
  }
  const back = await move('Rückkehr', m.start);
  if (back) return back;
  if (
    [...stages].some(([id, s]) => s.index !== parts[id].work.length + 1) ||
    [...loc].some(([id, pos]) => parts[id].to !== pos)
  )
    return result('missingTarget');
  return result(seconds > maxSeconds + 1e-8 ? 'timeLimit' : 'clear');
}
