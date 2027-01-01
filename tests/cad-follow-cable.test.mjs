import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4 } from 'three';
import { cadPoint } from '../src/cad-affine.js';
import { compileCadJointMotion, createCadJoint } from '../src/cad-joints-data.js';
import { createFollowCable, evaluateFollowCable, validateFollowCable } from '../src/cad-follow-cable.js';
import { validateFollowCableDefinition } from '../src/cad-follow-cable-data.js';
const move = (x, y = 0, z = 0) => new Matrix4().makeTranslation(x, y, z).toArray();
function node(id, x) {
  return {
    id,
    name: id,
    kind: 'cad',
    solid: true,
    layerId: 'default',
    folderId: null,
    transform: move(x),
    stats: { bounds: { min: [-5, -5, -5], max: [5, 5, 5] } },
  };
}
function machine() {
  const p = {
    nodes: [node('base', 0), node('x', 110), node('z', 220)],
    folders: [],
    layers: [{ id: 'default', hidden: false, locked: false }],
  };
  for (const [id, parentId, axis] of [
    ['x', 'base', [1, 0, 0]],
    ['z', 'x', [0, 0, 1]],
  ]) {
    p.joints = createCadJoint(p, { id, kind: 'prismatic', parentId, childId: id, origin: [0, 0, 0], axis });
  }
  return p;
}
const pair = { leftId: 'x', rightId: 'z' };
const fixed = { ...pair, start: [115, 0, 0], end: [215, 0, 0], reserve: 40, direction: [0, 1, 0] };
const polyline = (points) =>
  points.slice(1).reduce((s, p, i) => s + Math.hypot(...p.map((x, k) => x - points[i][k])), 0);
function near(x, y, eps = 1e-8) {
  assert.ok(Math.abs(x - y) < eps, x + ' != ' + y);
}

test('two nested carriages move local ports while arc length is fixed, placements can be a map or an array', () => {
  const p = machine(),
    before = JSON.stringify(p),
    motion = compileCadJointMotion(p);
  const d = createFollowCable(p, fixed);
  assert.deepEqual(d.startLocal, [5, 0, 0]);
  assert.deepEqual(d.endLocal, [-5, 0, 0]);
  assert.equal(d.length, 140);
  const original = JSON.stringify(d);
  for (const x of [-25, 0, 30])
    for (const z of [-20, 0, 40]) {
      const pose = motion.preview([
        { jointId: 'x', value: x },
        { jointId: 'z', value: z },
      ]);
      const r = evaluateFollowCable(p, d, pose.placements);
      assert.deepEqual(r, evaluateFollowCable(p, d, new Map(pose.placements.map((v) => [v.rootId, v]))));
      assert.deepEqual(r.start, [115 + x, 0, 0]);
      assert.deepEqual(r.end, [215 + x, 0, z]);
      assert.deepEqual(r.points[0], r.start);
      assert.deepEqual(r.points.at(-1), r.end);
      near(r.distance, Math.hypot(100, z));
      near(r.reserve, 140 - r.distance);
      near(polyline(r.points), 140, 0.003);
      assert.ok(r.ok, r.summary);
      assert.ok(r.minRadius > 12);
    }
  assert.equal(JSON.stringify(p), before);
  assert.equal(JSON.stringify(d), original);
});
test('radius is analytical even on a major arc and a parallel preferred axis gets a stable fallback', () => {
  const p = machine();
  const d = createFollowCable(p, { ...fixed, direction: [1, 0, 0], length: 50 * Math.PI, bendRadius: 51 });
  const r = evaluateFollowCable(p, d);
  near(r.minRadius, 50);
  assert.equal(r.ok, false);
  assert.match(r.summary, /Biegeradius/);
  near(r.points[(r.points.length - 1) / 2][2], 50);
  const large = evaluateFollowCable(p, { ...d, length: 250, bendRadius: 12 });
  near(polyline(large.points), 250, 0.005);
  assert.ok(large.points.some(([x]) => x < 115));
});
test('taut, overextended and coincident connectors have finite and explicit diagnostic geometry', () => {
  const p = machine(),
    d = createFollowCable(p, { ...fixed, reserve: 0 });
  const taut = evaluateFollowCable(p, d);
  assert.equal(taut.minRadius, null);
  assert.equal(taut.ok, true);
  const short = evaluateFollowCable(p, d, [{ rootId: 'z', delta: move(20) }]);
  assert.equal(short.reserve, -20);
  assert.equal(short.ok, false);
  assert.match(short.summary, /zu kurz/);
  assert.equal(short.points.length, 2);
  const same = evaluateFollowCable(p, d, [{ rootId: 'z', transform: move(120) }]);
  assert.equal(same.ok, false);
  assert.equal(same.distance, 0);
  assert.ok(same.points.flat().every(Number.isFinite));
});

test('moving an invisible obstacle through the free arc changes the diagnosis without changing the routing plane', () => {
  const p = machine(),
    d = createFollowCable(p, fixed),
    r = evaluateFollowCable(p, d);
  const mid = r.points[(r.points.length - 1) / 2];
  p.nodes.push({ ...node('cover', 500), hidden: true });
  const moved = evaluateFollowCable(p, d, [{ rootId: 'cover', transform: move(...mid) }]);
  assert.deepEqual(moved.blockers, ['cover']);
  assert.match(moved.summary, /cover/);
  assert.deepEqual(moved.points, r.points);
  assert.equal(evaluateFollowCable(p, d).ok, true);
});
test('affine ports survive mirror, shear and subsequent rotations, leaving local definitions untouched', () => {
  const p = machine();
  const m = [-1.6, 0, 0, 0, 0.4, 1.5, 0, 0, 0, 0.2, 1, 0, 110, 0, 0, 1];
  p.nodes[1].transform = m;
  const start = cadPoint(m, [-5, 1, 2]),
    d = createFollowCable(p, { ...fixed, start });
  d.startLocal.forEach((v, k) => near(v, [-5, 1, 2][k]));
  const target = new Matrix4()
    .makeRotationZ(Math.PI / 3)
    .setPosition(140, 12, -5)
    .toArray();
  const r = evaluateFollowCable(p, d, new Map([['x', { transform: target }]]));
  r.start.forEach((v, k) => near(v, cadPoint(target, [-5, 1, 2])[k]));
});
test('automatic ports use a clear pair of faces and persist even when selection or parts change', () => {
  const p = machine(),
    d = createFollowCable(p, { ...pair, reserve: 20 });
  assert.deepEqual(d.startLocal, [5, 0, 0]);
  assert.deepEqual(d.endLocal, [-5, 0, 0]);
  assert.deepEqual(validateFollowCable(p, JSON.parse(JSON.stringify(d))), d);
  p.nodes.pop();
  assert.deepEqual(validateFollowCableDefinition(d), d);
  assert.throws(() => evaluateFollowCable(p, d), { code: 'FOLLOW_CABLE_INVALID' });
  assert.throws(() => validateFollowCable(p, d), { code: 'FOLLOW_CABLE_INVALID' });
});
test('when covers block all six face centres, auto attachment shifts on the face', () => {
  const p = machine();
  p.nodes[1].stats.bounds = { min: [-20, -20, -20], max: [20, 20, 20] };
  for (let k = 0; k < 3; k++)
    for (const sign of [-1, 1]) {
      const position = [110, 0, 0];
      position[k] += sign * 24;
      p.nodes.push({ ...node('cap' + k + '_' + sign, 0), transform: move(...position) });
    }
  const d = createFollowCable(p, { ...pair, diameter: 2, bendRadius: 10, clearance: 0.5, reserve: 30 });
  const r = evaluateFollowCable(p, d);
  assert.ok(r.ok, r.summary);
  assert.ok(d.startLocal.filter((v) => v !== 0).length > 1);
  assert.equal(Math.max(...d.startLocal.map(Math.abs)), 20);
});
test('an outward contact is allowed, but a straight route through its owner is flagged', () => {
  const p = machine();
  const d = createFollowCable(p, { ...fixed, start: [105, 0, 0], reserve: 0 });
  assert.deepEqual(evaluateFollowCable(p, d).blockers, ['x']);
});
test('invalid input or persisted data is rejected instead of coercing or silently omitting fields', () => {
  const p = machine(),
    d = createFollowCable(p, pair);
  for (const partial of [
    { name: '' },
    { leftId: 'z' },
    { diameter: 0 },
    { bendRadius: 3 },
    { clearance: -0.1 },
    { length: -1 },
    { direction: [0, 0, 0] },
    { direction: [0, Infinity, 1] },
    { color: 'red' },
    { bad: true },
  ]) {
    assert.throws(() => createFollowCable(p, { ...pair, ...partial }), { code: 'FOLLOW_CABLE_INVALID' });
    assert.throws(() => validateFollowCableDefinition({ ...d, ...partial }), { code: 'FOLLOW_CABLE_INVALID' });
  }
  assert.throws(() => validateFollowCableDefinition({ ...d, startLocal: [, 0, 0] }), { code: 'FOLLOW_CABLE_INVALID' });
  assert.throws(() => createFollowCable(p, { ...pair, reserve: -1 }), { code: 'FOLLOW_CABLE_INVALID' });
  assert.throws(() => createFollowCable(p, { ...pair, end: [NaN, 0, 0] }), { code: 'FOLLOW_CABLE_INVALID' });
});
import { editFollowCable } from '../src/cad-follow-cable-commands.js';

test('Direct cable edits preserve identity, attachment, list order and the original on validation failure', () => {
  const p = machine();
  const a = createFollowCable(p, { ...fixed, id: 'sensor' });
  const b = createFollowCable(p, { ...fixed, id: 'power' });
  p.followCables = [a, b];
  const request = { ...fixed, action: 'update', id: a.id, name: 'Probe', diameter: 2, color: '#b9e237',
    leftId: 'base', direction: [0, 0, 1], reserve: 12 };
  editFollowCable(p, request);
  const [updated, second] = p.followCables;
  assert.equal(updated.id, a.id);
  assert.equal(updated.leftId, a.leftId);
  assert.equal(updated.rightId, a.rightId);
  assert.equal(updated.length, 112);
  assert.deepEqual(updated.direction, request.direction);
  assert.deepEqual(second, b);
  const before = structuredClone(p);
  for (const invalid of [{id: 'missing'}, {diameter: 0}, {direction: [0,0,0]}, {start: fixed.end}]) {
    assert.throws(() => editFollowCable(p, {...request, ...invalid}));
    assert.deepEqual(p, before);
  }
  editFollowCable(p, {action:'remove', id:a.id});
  assert.deepEqual(p.followCables, [b]);
});
