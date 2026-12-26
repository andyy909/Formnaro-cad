import test from 'node:test';
import assert from 'node:assert/strict';
import { elbowBlocked } from '../src/cad-cable-search.js';
import { createCadJoint } from '../src/cad-joints-data.js';
import { cadRecipeForShape } from '../src/cad-form-controls.js';
import { planCableRoute, cableRouteCommands } from '../src/cad-cable-route.js';
import { cadIdentity } from '../src/cad-affine.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { createCadCommandRouter } from '../src/cad-command-router.js';
import { createCadProject } from '../src/cad-project.js';

function part(id, x = 0, min = [-5, -5, -5], max = [5, 5, 5]) {
  const transform = cadIdentity();
  transform[12] = x;
  return {
    id,
    name: id,
    kind: 'cad',
    solid: true,
    layerId: 'default',
    folderId: null,
    transform,
    stats: { bounds: { min, max } },
  };
}
const scene = (...nodes) => ({ nodes, folders: [], layers: [{ id: 'default', hidden: false, locked: false }] });
const straight = { start: [-50, 0, 0], end: [50, 0, 0] };
const obstacle = () => part('block', 0, [-10, -20, -30], [10, 20, 30]);
const between = { leftId: 'base', rightId: 'slide' };

test('clear arbitrary-angle path has exact length and a native cylinder', () => {
  const plan = planCableRoute(scene(), { start: [0, 0, 0], end: [3, 4, 12], color: '#223344' });
  assert.equal(plan.length, 13);
  assert.equal(plan.bends, 0);
  const commands = cableRouteCommands(plan, 'test');
  assert.equal(commands.length, 1);
  assert.equal(commands[0].as, 'test');
  assert.equal(commands[0].color, '#223344');
  assert.deepEqual(commands[0].pos, [1.5, 2, 6]);
  assert.deepEqual(commands[0].size, [6, 6, 13]);
});

test('routing includes invisible material, clears inflated boxes along straights and tangent bends', () => {
  const block = obstacle();
  block.hidden = true;
  const project = scene(block);
  const plan = planCableRoute(project, { ...straight, diameter: 8, bendRadius: 10, clearance: 3 });
  assert.ok(plan.bends >= 2);
  assert.equal(plan.segments.length, plan.bends * 2 + 1);
  for (const segment of plan.segments) {
    if (segment.kind === 'arc') {
      assert.equal(segment.radius, 10);
      assert.equal(segment.length, Math.PI * 5);
    }
  }
  for (const [i, p] of plan.points.entries()) {
    if (!i) continue;
    const prev = plan.points[i - 1];
    for (let n = 0; n <= 50; n++) {
      const point = p.map((v, k) => prev[k] + ((v - prev[k]) * n) / 50);
      assert.ok(point.some((v, k) => Math.abs(v) > block.stats.bounds.max[k] + 7));
    }
  }
  assert.equal(
    plan.length,
    plan.segments.reduce((sum, s) => sum + s.length, 0),
  );
  assert.deepEqual(plan, planCableRoute(project, { ...straight, diameter: 8, bendRadius: 10, clearance: 3 }));
  assert.equal(planCableRoute(project, { ...straight, ignoreIds: ['block'] }).bends, 0);
  assert.equal(planCableRoute(scene({ ...block, suppressed: true }), straight).bends, 0);
  assert.equal(planCableRoute(scene({ ...block, solid: false }), straight).bends, 0);
});

test('quarter-circle check catches a small box between clear tangent spans', () => {
  const box = { min: [-3.1, 2.8, -1], max: [-2.8, 3.1, 1] };
  assert.ok(elbowBlocked([0, 0, 0], 1, 2, 10, [box]));
  assert.ok(elbowBlocked([0, 0, 0], -2, -1, 10, [box]));
  assert.ok(!elbowBlocked([0, 0, 2], 1, 2, 10, [box]));
  assert.ok(!elbowBlocked([0, 0, 0], 1, -2, 10, [box]));
});

test('automatic ports can leave the face away from blocked midpoints', () => {
  const box = part('base', 0, [-20, -20, -20], [20, 20, 20]);
  const caps = [];
  for (let i = 0; i < 3; i++)
    for (const sign of [-1, 1]) {
      const p = [0, 0, 0];
      p[i] = sign * 23;
      caps.push(
        part(
          'cap' + i + '_' + sign,
          0,
          p.map((v) => v - 2),
          p.map((v) => v + 2),
        ),
      );
    }
  const plan = planCableRoute(scene(box, ...caps), { leftId: 'base', end: [100, 0, 0] });
  assert.ok(plan.start.filter((v) => v !== 0).length >= 2);
  assert.equal(Math.max(...plan.start.map(Math.abs)), 20);
});

test('linked points and inferred ports use the requested joint pose without editing the model', () => {
  const project = scene(part('base'), part('slide', 40));
  project.joints = createCadJoint(project, {
    id: 'j',
    kind: 'prismatic',
    parentId: 'base',
    childId: 'slide',
    origin: [0, 0, 0],
    axis: [1, 0, 0],
    limits: { min: -20, max: 20 },
  });
  const before = JSON.stringify(project),
    values = [{ jointId: 'j', value: 12 }];
  assert.deepEqual(planCableRoute(project, between).points, [
    [5, 0, 0],
    [35, 0, 0],
  ]);
  assert.deepEqual(planCableRoute(project, { ...between, values }).points, [
    [5, 0, 0],
    [47, 0, 0],
  ]);
  assert.deepEqual(planCableRoute(project, { ...between, start: [5, 1, 1], end: [35, 1, 1], values }).points, [
    [5, 1, 1],
    [47, 1, 1],
  ]);
  assert.throws(() => planCableRoute(project, { ...between, values: [{ jointId: 'j', value: 21 }] }), {
    code: 'JOINT_LIMIT',
  });
  assert.equal(JSON.stringify(project), before);
});

test('blocked ports report the obstructing roots and invalid requests fail closed', () => {
  const project = scene(obstacle());
  assert.throws(() => planCableRoute(project, { ...straight, start: [0, 0, 0] }), {
    code: 'CABLE_ROUTE_INVALID',
    blocked: 'Start',
    blockers: ['block'],
  });
  for (const change of [
    { diameter: 0 },
    { bendRadius: 3 },
    { clearance: -1 },
    { start: [NaN, 1, 0] },
    { end: straight.start },
    { leftId: 'unknown' },
    { start: undefined },
    { ignoreIds: ['unknown'] },
    { unexpected: 0 },
  ])
    assert.throws(() => planCableRoute(project, { ...straight, ...change }), { code: 'CABLE_ROUTE_INVALID' });
});

test('native cylinders and quadrant torus intersections produce a single solid of the calculated volume', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} }),
    service = createCadService({ oc }),
    router = createCadCommandRouter({ oc, service, makeRecipe: cadRecipeForShape });

  try {
    for (const options of [
      straight,
      { start: [-40, 0, 0], end: [80, 30, 40] },
      { start: [-15, -80, 70], end: [16, 48, 70] },
    ]) {
      const plan = planCableRoute(scene(obstacle()), options);
      const commands = cableRouteCommands(plan),
        q = createCadProject();
      assert.equal(commands.at(-1).as, 'leitung');
      assert.equal(commands.filter((c) => c.operation === 'intersection').length, plan.bends);
      const { project } = await router.run(q, { kind: 'batch', commands }, { baseline: q });
      assert.equal(project.nodes.length, 1);
      const body = project.nodes[0];
      assert.equal(body.stats.solids, 1);
      const expected = Math.PI * (plan.diameter / 2) ** 2 * plan.length;
      assert.ok(Math.abs(body.stats.volume / expected - 1) < 1e-6);
    }
  } finally {
    service.dispose();
  }
});
