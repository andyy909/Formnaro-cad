import test from 'node:test';
import assert from 'node:assert/strict';
import { stepMeshCapacity, stepMeshTask } from '../src/cad-step-mesh.js';
import { cadDisplayDeflectionLevels } from '../src/cad-display-scale.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../src/cad-recipes.js';
import { cadDisplayMesh, cadDisplayMeshFromBrep, writeCadBrep } from '../src/cad-native-kernel.js';

const quality = { deflection: 0.05, angleDegrees: 14 };
const source = 'x'.repeat(512 * 1024);
const mesh = {
  vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
  normals: [0, 0, 1, 0, 0, 1, 0, 0, 1],
  triangles: [0, 1, 2],
  faceGroups: [0, 3, 1],
};

test('parallel STEP meshing requires worker and memory headroom', async () => {
  const enough = () => ({ freeBytes: 2 * 1024 ** 3 });
  assert.equal(await stepMeshCapacity(1, 2e6, enough), false);
  assert.equal(await stepMeshCapacity(4, 1e4, enough), false);
  assert.equal(await stepMeshCapacity(4, 2e6, () => ({ freeBytes: 1e9 })), false);
  assert.equal(
    await stepMeshCapacity(4, 2e6, () => {
      throw Error('offline');
    }),
    false,
  );
  assert.equal(await stepMeshCapacity(4, 2e6, enough), true);
});

test('one verified body and exact display quality share the cached local mesh', async () => {
  const cache = new Map();
  let created = 0,
    stopped = 0,
    passed;
  function create() {
    created++;
    return {
      postMessage(data) {
        passed = data;
        this.onmessage({ data: mesh });
      },
      terminate() {
        stopped++;
      },
    };
  }
  for (let i = 0; i < 2; i++) {
    const task = stepMeshTask(quality, create);
    task.start(source, 'verified', cache);
    task.accept('verified', cache);
    await task.finish();
    task.dispose();
  }
  assert.deepEqual(passed, {
    brep: 'verified',
    quality: { deflection: cadDisplayDeflectionLevels(0.05 / (1 + 1e-9))[0], angleDegrees: 14 },
  });
  assert.equal(created, 1);
  assert.equal(stopped, 1);
  assert.deepEqual(cache.get(JSON.stringify([source, passed.quality])), mesh);
});

test('failed or stale optional meshing never populates the display cache', async () => {
  for (const failure of ['init', 'runtime', 'empty', 'partial', 'changed', 'timeout', 'cancel']) {
    const cache = new Map();
    let stopped = 0;
    const task = stepMeshTask(
      quality,
      () => {
        if (failure === 'init') throw Error('worker unavailable');
        return {
          postMessage() {
            if (failure === 'runtime') this.onerror({});
            else if (failure !== 'timeout')
              this.onmessage({ data: failure === 'partial' ? {} : failure === 'empty' ? null : mesh });
          },
          terminate() {
            stopped++;
          },
        };
      },
      5,
    );
    task.start(source, 'before', cache);
    if (failure !== 'cancel') {
      task.accept(failure === 'changed' ? 'after' : 'before', cache);
      await task.finish();
    }
    task.dispose();
    assert.equal(cache.size, 0, failure);
    assert.equal(stopped, failure === 'init' ? 0 : 1);
  }
});

test('independent OCCT kernels agree on display vertices, triangles and selectable face indices', async () => {
  const oc = await loadCadKernel(),
    secondary = await loadCadKernel();
  const shape = buildCadRecipe(oc, { type: 'cylinder', size: [20, 20, 10] });
  try {
    const bytes = writeCadBrep(oc, shape);
    assert.deepEqual(cadDisplayMeshFromBrep(secondary, bytes, quality), cadDisplayMesh(oc, shape, quality));
    assert.equal(writeCadBrep(oc, shape), bytes);
    assert.throws(() => cadDisplayMeshFromBrep(secondary, 'invalid', quality));
  } finally {
    shape.delete();
  }
});
