import test from 'node:test';
import assert from 'node:assert/strict';
import {
  openingConcurrency,
  packageBatches,
  packageWorkerCount,
  preparePackageView,
} from '../src/cad-package-opening.js';
import { createCadProject } from '../src/cad-project.js';
import { createCadService } from '../src/cad-service.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';

function catalogue() {
  return {
    nodes: Array.from({ length: 80 }, (_, i) => ({
      id: 'part' + i,
      kind: 'cad',
      brep: {
        format: 'Formnaro-GeometryRef',
        kind: 'brep',
        sha256: String(i % 40).padStart(64, '0'),
        bytes: i % 40 === 0 ? 1048576 : 1000,
      },
    })),
  };
}
test('opening keeps identical geometry together, never mutates the catalogue and falls back for mixed projects', () => {
  const p = catalogue(),
    original = structuredClone(p);
  assert.equal(openingConcurrency({ deviceMemory: 4, hardwareConcurrency: 12 }), 1);
  assert.equal(openingConcurrency({ deviceMemory: 8, hardwareConcurrency: 12 }), 3);
  assert.equal(openingConcurrency({ hardwareConcurrency: 4 }), 2);
  assert.equal(openingConcurrency({ hardwareConcurrency: 12 }), 3);
  assert.equal(openingConcurrency({ deviceMemory: 16, hardwareConcurrency: 8 }), 3);
  assert.equal(openingConcurrency({ deviceMemory: 16, hardwareConcurrency: 12 }), 6);
  const groups = packageBatches(p, 3);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.flat().sort(), p.nodes.map((n) => n.id).sort());
  for (let i = 0; i < 40; i++) assert(groups.find((g) => g.includes('part' + i)).includes('part' + (i + 40)));
  assert.deepEqual(original, p);
  p.nodes[3].kind = 'mesh';
  assert.equal(packageBatches(p, 3), undefined);
});

test('worker selection respects the device ceiling, current RAM and missing desktop information', async () => {
  const GiB = 1024 ** 3;
  const count = (cpu, ram, free, total = ram) =>
    packageWorkerCount(
      openingConcurrency({ hardwareConcurrency: cpu, deviceMemory: ram }),
      300,
      32 * 1024 ** 2,
      async () => ({ totalBytes: total * GiB, freeBytes: free * GiB }),
    );
  assert.equal(openingConcurrency(undefined), 1);
  assert.equal(await count(2, 8, 6), 1);
  assert.equal(await count(4, 8, 6), 2);
  assert.equal(await count(8, 32, 24), 3);
  assert.equal(await count(12, 16, 10), 6);
  assert.equal(await count(12, 32, 10, 16), 6);
  assert.equal(await count(12, 32, 2), 1);
  assert.equal(await count(12, 32, 5), 3);
  assert.equal(await count(12, 32, 6), 6);
  assert.equal(await count(12, 32, 7), 8);
  assert.equal(await count(12, 32, 9), 12);
  assert.equal(await count(64, 64, 40), 12);
  assert.equal(await count(32, undefined, 12), 3);
  assert.equal(await packageWorkerCount(12, 240, 16 * 1024 ** 2), 6);
  assert.equal(
    await packageWorkerCount(12, 240, 16 * 1024 ** 2, () => {
      throw Error('unavailable');
    }),
    6,
  );
  assert.equal(await packageWorkerCount(12, 240, 16 * 1024 ** 2, () => ({ freeBytes: NaN })), 6);
});

test('wide batches keep instances together and allow a dominant body to start alone', () => {
  const p = catalogue();
  const batches = packageBatches(p, 12);
  assert.equal(batches.length, 12);
  assert.deepEqual(batches.flat().sort(), p.nodes.map((n) => n.id).sort());
  assert.deepEqual(
    batches.find((b) => b.includes('part0')),
    ['part0', 'part40'],
  );
  for (let i = 0; i < 40; i++) assert.ok(batches.find((b) => b.includes('part' + i)).includes('part' + (i + 40)));
});

test('large worker pools require enough distinct selected geometry, and cancellation releases every batch', async () => {
  for (const [unique, bytes, expected, limit = 6, free = 10] of [
    [240, 70000, 12, 12],
    [240, 70000, 8, 12, 8],
    [240, 60000, 6, 12],
    [239, 80000, 6, 12],
    [120, 60000, 3, 12],
    [120, 70000, 6],
    [120, 60000, 3],
    [119, 80000, 3],
  ]) {
    const p = catalogue();
    p.nodes = Array.from({ length: 240 }, (_, i) => ({
      ...p.nodes[0],
      id: 'part' + i,
      brep: { ...p.nodes[0].brep, sha256: String(i % unique).padStart(64, '0'), bytes },
    }));
    const batches = [];
    let cancelled = 0;
    await assert.rejects(
      preparePackageView(p, {
        concurrency: limit,
        readMemory: async () => ({ freeBytes: free * 1024 ** 3, totalBytes: 32 * 1024 ** 3 }),
        createWorker: () => assert.fail('worker created before geometry resolution'),
        resolveGeometry: async (_, ids, { signal }) => {
          batches.push(ids);
          if (batches.length === 1) throw Error('rejected');
          return new Promise((resolve, reject) =>
            signal.addEventListener('abort', () => {
              cancelled++;
              reject(Error('cancelled'));
            }),
          );
        },
      }),
      /rejected/,
    );
    assert.equal(batches.length, expected);
    assert.equal(cancelled, expected - 1);
    assert.deepEqual(batches.flat().sort(), p.nodes.map((n) => n.id).sort());
  }
});

test('one failed block cancels every pending batch before any display can be committed', async () => {
  let stopped = 0;
  await assert.rejects(
    preparePackageView(catalogue(), {
      createWorker() {
        assert.fail('worker started without a valid model');
      },
      concurrency: 3,
      resolveGeometry: async (p, ids, { signal }) => {
        if (ids.includes('part0')) throw Error('Missing block');
        return new Promise((resolve, reject) =>
          signal.addEventListener('abort', () => {
            stopped++;
            reject(Error('Cancelled'));
          }),
        );
      },
    }),
    /Missing block/,
  );
  assert.equal(stopped, 2);
});
test('primed bounds come from the native BRep and preserve exact rotated measurements and display', async () => {
  const oc = await loadCadKernel({ print() {}, printErr() {} });
  const create = () => createCadService({ oc });
  let s = create();
  try {
    const node = s.nativeNode({ type: 'box', size: [12, 6, 9] }, { id: 'stock' });
    const p = await s.rebuild(createCadProject({ nodes: [node] }));
    const part = p.nodes[0];
    const a = Math.PI / 5;
    part.transform = [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, 4, 8, -2, 1];
    const expected = s.inspect(part),
      mesh = s.display(p);
    s.dispose();
    s = create();
    part.stats.volume = 123;
    assert.deepEqual(s.display(p, undefined, { primeScene: true }), mesh);
    const original = oc.BRepToolsWrapper.Read;
    try {
      oc.BRepToolsWrapper.Read = () => {
        throw Error('duplicate native read');
      };
      assert.deepEqual(s.inspect(part), expected);
    } finally {
      oc.BRepToolsWrapper.Read = original;
    }
  } finally {
    s.dispose();
  }
});

test('a filtered assembly keeps omitted catalogue roots, validates only selected geometry and preserves order', async () => {
  const p = createCadProject({
    version: 17,
    nodes: catalogue().nodes.map((n) => ({
      ...n,
      name: n.id,
      source: 'step',
      solid: true,
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
      stats: { bounds: { min: [0, 0, 0], max: [1, 1, 1] }, volume: 1, solids: 1 },
    })),
  });
  p.nodes.push({ ...p.nodes[1], id: 'door' });
  const selected = p.nodes.slice(0, -1).map((n) => n.id),
    reads = [],
    requested = [];
  let stopped = 0;
  const view = await preparePackageView(p, {
    included: selected,
    concurrency: 3,
    progress() {},
    resolveGeometry: async (p, ids) => {
      reads.push(...ids);
      return p;
    },
    createWorker: () => ({
      terminate() {
        stopped++;
      },
      postMessage({ type, id, generation, revision, request }) {
        if (type !== 'compute') return;
        let result;
        if (request.job === 'display') {
          assert.equal(request.primeScene, true);
          result = request.ids.map((id) => ({ id, kind: 'cad' }));
        } else {
          requested.push(...request.sceneRootIds);
          result = {
            objects: request.sceneRootIds.map((id) => ({
              id,
              target: { rootId: id, path: [] },
              geometryLoaded: id !== 'door',
            })),
          };
        }
        queueMicrotask(() => this.onmessage({ data: { type: 'result', id, generation, revision, result } }));
      },
    }),
  });
  assert.equal(stopped, 3);
  assert.deepEqual(reads.sort(), selected.slice().sort());
  assert.deepEqual(requested.sort(), p.nodes.map((n) => n.id).sort());
  assert.deepEqual(
    view.meshes.map((m) => m.id),
    selected,
  );
  assert.deepEqual(
    view.scene.objects.map((m) => m.id),
    p.nodes.map((n) => n.id),
  );
  assert.equal(view.scene.objects.at(-1).geometryLoaded, false);
  await assert.rejects(
    preparePackageView(p, {
      included: selected,
      previous: view,
      concurrency: 3,
      resolveGeometry: async (p, ids, { fresh }) => {
        assert.equal(fresh, true);
        throw Error('damaged source');
      },
    }),
    /damaged source/,
  );
});

test('a fresh package read cannot silently use a cached block from another file', async () => {
  const { createFnpackResolver, encodeFnpackProject } = await import('../src/cad-fnpack-data.js');
  const { project, blocks } = encodeFnpackProject(
    createCadProject({
      nodes: [
        {
          id: 'part',
          kind: 'cad',
          name: 'part',
          source: 'step',
          solid: true,
          transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
          brep: { format: 'OpenCascade-BRep', triangulation: false, data: 'synthetic BRep' },
          stats: { bounds: { min: [0, 0, 0], max: [1, 1, 1] }, volume: 1, solids: 1 },
        },
      ],
    }),
  );
  const bytes = blocks[0].bytes.slice();
  const resolver = createFnpackResolver({ readBlock: async () => bytes });
  await resolver.hydrate(project);
  bytes[0] ^= 1;
  await assert.rejects(resolver.hydrate(project, null, { fresh: true }), /Prüfsumme/);
});

test('preview graphics are bounded, shared for instances and independent from model buffers', async () => {
  const { previewBuffers } = await import('../src/cad-package-preview.js');
  const mesh = { vertices: [1, 2, 3], triangles: [0, 0, 0], normals: [1, 0, 0] };
  const bodies = ['one', 'two'].map((id) => ({ userData: { record: { id, kind: 'cad', mesh } } }));
  const preview = previewBuffers(bodies, 36);
  assert.equal(preview.buffers.length, 1);
  assert.equal(preview.parts.length, 2);
  assert.equal(previewBuffers(bodies, 35), undefined);
  preview.buffers[0].positions[0] = 10;
  assert.equal(mesh.vertices[0], 1);
});
