import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';
import { compileCadJointMotion, cadJointProblems } from '../src/cad-joints-data.js';
import { expandMachineParts } from '../src/cad-machine-parts.js';

export function createController() {
  return createCadController({
    createWorker: () => {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      const host = { postMessage: (value) => worker.postMessage(value), terminate: () => worker.terminate() };
      worker.on('message', (data) => host.onmessage?.({ data }));
      worker.on('error', (error) => host.onerror?.(error));
      return host;
    },
  });
}
export const create = (type, params = {}, axis = 'Z') => ({ op: 'machine', type, as: 'test', pos: [4, 3, 2], params, axis });

export function testNativeAssembly(type) {
  test('Native assembly ' + type + ' with joints, Apply and Undo', async () => {
    const cad = createController();
    try {
      const before = cad.serialize(),
        commands = expandMachineParts(create(type, {}, 'X'));
      const preview = await cad.preview({ kind: 'batch', commands }, { intermediateDisplay: 'final' });
      const project = preview.project;
      assert.equal(cad.serialize(), before);
      assert.deepEqual(cadJointProblems(project), []);
      assert(project.nodes.every((n) => n.kind === 'cad' && n.solid && n.stats.solids >= 1 && n.stats.volume > 0));
      assert(project.nodes.some((n) => n.id === preview.aliases.test));
      if (type === 'screwDrive' || type === 'gearPair' || type === 'bearing') {
        const k = type === 'gearPair' ? 'test_rotationA' : 'test_rotation';
        const pose = compileCadJointMotion(project).preview([{ jointId: k, value: 90 }]);
        const v = Object.fromEntries(pose.values.map((o) => [o.jointId, o.value]));
        if (type === 'screwDrive') {
          assert.equal(v.test_travel, -1);
          const flange = pose.placements.find((p) => p.rootId === preview.aliases.test_flange);
          assert(Math.abs(flange.delta[12] + 1) < 1e-8);
        }
        if (type === 'gearPair') assert.equal(v.test_rotationB, -50);
        if (type === 'bearing') assert(v.test_orbit > 0 && v.test_orbit < 45);
      }
      await cad.apply(preview);
      assert.equal(cad.state().undo, 1);
      const check = async (left, right, jointId, value, expected) => {
        const report = await cad.checkJointCollision({
          leftId: preview.aliases[left],
          rightId: preview.aliases[right],
          values: jointId ? [{ jointId, value }] : [],
          allowContact: true,
        });
        assert.equal(report.method, 'native-brep');
        assert.equal(report.intersects, false);
        if (expected !== undefined) assert(Math.abs(report.distance - expected) < 1e-4, JSON.stringify(report));
      };
      if (type === 'linearGuide') {
        await check('test', 'test_slide', 'test_travel', 0, 0.15);
        await check('test', 'test_slide', 'test_travel', 63.2, 0);
      }
      if (type === 'cable') await check('test', 'test_link1', 'test_bend1', 10, 0.1);
      if (type === 'screwDrive') await check('test', 'test_journalA', 'test_rotation', 13, 0.05);
      if (type === 'gearPair') await check('test_gearA', 'test_gearB', 'test_rotationA', 37);
      if (type === 'coupling') await check('test', 'test_bolt0', null, null, 0.138);
      if (type === 'toolHolder') await check('test_collet', 'test_mill', 'test_rotation', 110, 0);
      cad.undo();
      assert.equal(cad.serialize(), before);
    } finally {
      cad.dispose();
    }
  });
}
