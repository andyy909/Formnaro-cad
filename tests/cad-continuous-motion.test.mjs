import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { cadIdentity } from '../src/cad-affine.js';
import { createCadController } from '../src/cad-controller.js';
import { createCadAutomationAccess } from '../src/cad-automation-access.js';
import { inspectMechanics } from '../src/cad-mechanics.js';
import { createCadJoint, applyCadJointRequest } from '../src/cad-joints-data.js';

const axis = (jointId, to, from = 0) => ({ jointId, from, to });
const pair = (leftId, rightId) => ({ leftId, rightId });
const route = { continuous: true, steps: 1, axes: [axis('slide', 100)], pairs: [pair('car', 'stop')] };
function mechanism() {
  const project = {
    layers: [],
    folders: [],
    nodes: ['base', 'arm', 'car', 'stop', 'follower', 'drive'].map((id) => ({
      id,
      kind: 'cad',
      solid: true,
      transform: cadIdentity(),
      stats: { bounds: { min: [-0.01, -0.01, -0.01], max: [0.01, 0.01, 0.01] } },
    })),
  };
  const add = (id, kind, parentId, childId, axis = [0, 0, 1], origin = [0, 0, 0]) => {
    const limits = kind === 'fixed' ? undefined : { min: -720, max: 720 };
    project.joints = createCadJoint(project, { id, kind, parentId, childId, axis, origin, limits });
  };
  project.nodes.find((n) => n.id === 'car').transform[12] = 10;
  add('table', 'revolute', 'base', 'arm');
  add('slide', 'prismatic', 'arm', 'car', [1, 0, 0]);
  add('spin', 'revolute', 'base', 'drive');
  add('fixed', 'fixed', 'car', 'follower');
  return { project, add };
}
const run = (p, options, check, signal) =>
  inspectMechanics(p, 'simulate_motion', { ...route, ...options }, check, signal);
const measure = (distance) => ({
  method: 'native-brep',
  classification: distance < 0 ? 'interference' : 'separated',
  passed: distance >= 0,
  distance: Math.max(distance, 0),
});

test('native BRep catches a thin stop missed by discrete endpoints and bounds the earliest impact', async () => {
  let stall = false,
    interrupted = false;
  const controller = createCadController({
    createWorker() {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      let delayed;
      const adapter = {
        postMessage(data) {
          if (stall && data.type === 'compute') {
            stall = false;
            delayed = setTimeout(() => {
              delayed = undefined;
              worker.postMessage(data);
            }, 1000);
          } else worker.postMessage(data);
        },
        terminate() {
          if (delayed) {
            clearTimeout(delayed);
            interrupted = true;
          }
          return worker.terminate();
        },
      };
      worker.on('message', (data) => adapter.onmessage?.({ data }));
      worker.on('error', (error) => adapter.onerror?.(error));
      return adapter;
    },
  });
  try {
    const access = createCadAutomationAccess({ controller, getLivePreviewEnabled: () => false });
    const box = (as, x, y = 0) => ({ op: 'create', type: 'box', as, size: [0.02, 2, 2], pos: [x, y, 0], solid: true });
    const { aliases } = await controller.execute({
      kind: 'batch',
      commands: [
        box('base', 0, 10),
        box('car', 0),
        box('stop', 37.42),
        { ...box('rail', 50, 2.15), size: [101, 2, 2] },
        box('rotor', 10),
        {
          op: 'joint',
          action: 'create',
          joint: {
            id: 'spin',
            kind: 'revolute',
            parentId: '$base',
            childId: '$rotor',
            origin: [0, 0, 0],
            axis: [0, 0, 1],
            limits: { min: 0, max: 360 },
          },
        },
        {
          op: 'joint',
          action: 'create',
          joint: {
            id: 'slide',
            kind: 'prismatic',
            parentId: '$base',
            childId: '$car',
            origin: [0, 0, 0],
            axis: [1, 0, 0],
          },
        },
      ],
    });
    const revision = controller.revision();
    const probe = async (continuous, options = {}) =>
      (
        await access.dispatch('analysis', {
          revision,
          queries: [
            {
              id: 'test',
              engine: 'app',
              kind: 'simulate_motion',
              options: {
                ...route,
                continuous,
                pairs: [pair(aliases.car, aliases.stop)],
                ...options,
              },
            },
          ],
        })
      ).results[0].value;
    const discrete = await probe(false);
    assert.equal(discrete.complete, true);
    assert.equal(discrete.firstViolation, undefined);
    const result = await probe(true);
    assert.equal(result.status, 'violation');
    assert.equal(result.firstViolation.violation.classification, 'interference');
    assert.ok(result.firstInterval.from <= 0.374 && result.firstInterval.to >= 0.374);
    assert.ok(result.firstViolation.t >= 0.374 && result.firstViolation.t < 0.3744);
    assert.ok(result.tests < 32);
    const guide = { pairs: [pair(aliases.car, aliases.rail)], maxTests: 1 };
    const clear = await probe(true, { ...guide, minimumDistance: 0.1 });
    assert.equal(clear.status, 'clear');
    assert.equal(clear.tests, 1);
    assert.ok(Math.abs(clear.closest.distance - 0.15) < 1e-5);
    const tooClose = await probe(true, { ...guide, minimumDistance: 0.2 });
    assert.equal(tooClose.firstViolation.t, 0);
    assert.equal(tooClose.firstViolation.violation.classification, 'clearance-violation');
    const turn = await probe(true, { pairs: [pair(aliases.rotor, aliases.base)], axes: [axis('spin', 360)] });
    assert.equal(turn.status, 'violation');
    assert.ok(turn.firstViolation.t > 0.2 && turn.firstViolation.t < 0.25);
    stall = true;
    const expired = await probe(true, { timeLimitMs: 100 });
    assert.equal(expired.reason, 'time-limit');
    assert.equal(expired.status, 'inconclusive');
    assert.equal(interrupted, true);
    assert.equal((await probe(true, guide)).status, 'clear');
    assert.equal(controller.revision(), revision);
  } finally {
    controller.dispose();
  }
});

test('full rotation from a reverse driven screw uses expanded angles even when endpoint poses coincide', async () => {
  const { project } = mechanism();
  applyCadJointRequest(project, {
    action: 'drive-create',
    drive: { id: 'screw', kind: 'screw', rotary: 'spin', linear: 'slide', lead: 4 },
  });
  const before = structuredClone(project);
  project.nodes.find((n) => n.id === 'drive').stats.bounds = { min: [9.99, -0.01, 0], max: [10.01, 0.01, 0.02] };
  const result = await run(project, { axes: [axis('slide', 4)], pairs: [pair('drive', 'stop')] }, ({ values }) =>
    measure(20 * Math.abs(Math.sin(Math.PI * (values[0].value / 4 - 0.25))) - 0.02),
  );
  assert.equal(result.status, 'violation');
  assert.ok(result.firstViolation.t <= 0.25 && result.firstViolation.t > 0.249);
  assert.deepEqual(project.joints, before.joints);
});

test('simultaneous rotation and extension bound an increasing radius and ignore shared rigid motion', async () => {
  const { project } = mechanism();
  const axes = [axis('slide', 40), axis('table', 180)];
  const result = await run(project, { axes }, ({ values }) => {
    const radius = 10 + values[0].value,
      angle = (Math.PI * values[1].value) / 180;
    return measure(Math.hypot(radius * Math.cos(angle), radius * Math.sin(angle) - 30) - 0.02);
  });
  assert.equal(result.status, 'violation');
  assert.ok(result.firstViolation.t <= 0.5);
  const rigid = await run(project, { axes, pairs: [pair('car', 'follower')], maxTests: 1 }, () => measure(0));
  assert.equal(rigid.status, 'clear');
  assert.equal(rigid.tests, 1);
});

test('adaptive separation proves a narrow near miss and distinguishes a later pair from the first collision', async () => {
  const { project } = mechanism();
  // Intentionally loose local bounds so only the exact distance can prove the near miss.
  for (const n of project.nodes.filter((n) => ['stop', 'drive'].includes(n.id)))
    n.stats.bounds = { min: [0, -1, -1], max: [100, 1, 1] };
  const result = await run(project, {}, ({ values }) => measure(Math.hypot(values[0].value - 35, 0.2) - 0.05));
  assert.equal(result.status, 'clear');
  assert.equal(result.complete, true);
  assert.ok(result.subdivisions > 1 && result.tests < 40);
  const reverse = await run(
    project,
    { axes: [axis('slide', 0, 100)], pairs: [pair('car', 'stop'), pair('car', 'drive')] },
    ({ values, rightId }) => measure(Math.abs(values[0].value - (rightId === 'stop' ? 50 : 72)) - 0.015),
  );
  assert.equal(reverse.firstViolation.violation.rightId, 'drive');
  assert.ok(reverse.firstViolation.t < 0.28);
});

test('relative displacement includes both moving slides and preserves an unresolved prefix', async () => {
  const { project, add } = mechanism();
  project.nodes.find((n) => n.id === 'stop').transform[12] = 100;
  add('approach', 'prismatic', 'base', 'stop', [-1, 0, 0]);
  const axes = [axis('slide', 80), axis('approach', 60)];
  const check = ({ values }) => measure(Math.abs(90 - values[0].value - values[1].value) - 0.02);
  const result = await run(project, { axes }, check);
  assert.equal(result.status, 'violation');
  assert.ok(result.firstInterval.from <= 89.98 / 140 && result.firstViolation.t >= 89.98 / 140);
  assert.ok(result.firstViolation.t < 90.02 / 140);
  const partial = await run(project, { axes, pairs: [pair('car', 'base'), pair('car', 'stop')] }, (request) =>
    request.rightId === 'base' ? { passed: null } : check(request),
  );
  assert.equal(partial.status, 'violation');
  assert.equal(partial.firstInterval.reason, 'distance-unavailable');
  assert.equal(partial.firstInterval.from, 0);
  assert.equal(partial.firstViolation.violation.rightId, 'stop');
  assert.ok(partial.unresolved > 0);
});

test('budget, uncertain measurements and cancellation never grant clearance', async () => {
  const { project } = mechanism();
  for (const [options, check, reason] of [
    [{ maxTests: 1 }, () => measure(1), 'test-limit'],
    [{ maxDepth: 2 }, () => measure(1), 'depth-limit'],
    [{}, () => ({ passed: null }), 'distance-unavailable'],
    [{}, () => ({ ...measure(200), method: 'cad-mesh-approximation' }), 'distance-unavailable'],
  ]) {
    const result = await run(project, options, check);
    assert.equal(result.status, 'inconclusive');
    assert.equal(result.passed, null);
    assert.equal(result.complete, false);
    assert.equal(result.firstInterval.reason, reason);
    assert.ok(result.tests <= (options.maxTests ?? 64));
  }
  const cancel = new AbortController();
  const timedOut = await run(project, { timeLimitMs: 1 }, async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    return measure(200);
  });
  assert.equal(timedOut.status, 'inconclusive');
  assert.equal(timedOut.reason, 'time-limit');
  await assert.rejects(
    run(
      project,
      {},
      () => {
        cancel.abort();
        return measure(200);
      },
      cancel.signal,
    ),
    { code: 'ABORTED' },
  );
  for (const options of [
    { maxDepth: 25 },
    { maxDepth: 0 },
    { pairs: [] },
    { pairs: undefined },
    { pairs: [null] },
    { axes: [null] },
    { continuous: 1 },
    { engagement: {} },
    { stopAtFirst: false },
  ])
    await assert.rejects(
      run(project, options, () => measure(200)),
      { code: 'MECHANICAL_QUERY_INVALID' },
    );
});

test('only an active nonlinear linkage prevents the affine proof', async () => {
  const { project, add } = mechanism();
  add('swivel', 'revolute', 'base', 'stop', [0, 0, 1], [0, -30, 0]);
  project.nodes.push({ ...project.nodes[0], id: 'ram' });
  add('extension', 'prismatic', 'stop', 'ram', [20, 30, 0], [20, 0, 0]);
  applyCadJointRequest(project, {
    action: 'drive-create',
    drive: {
      id: 'tilt',
      kind: 'actuator',
      table: 'table',
      swivel: 'swivel',
      extension: 'extension',
      attachment: [20, 0, 0],
    },
  });
  assert.equal((await run(project, { axes: [axis('table', 10)] }, () => assert.fail())).reason, 'nonlinear-drive');
  assert.equal((await run(project, {}, () => measure(200))).status, 'clear');
});
