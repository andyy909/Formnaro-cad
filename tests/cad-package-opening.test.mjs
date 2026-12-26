import test from 'node:test';
import assert from 'node:assert/strict';
import { openingConcurrency, packageBatches, preparePackageView } from '../src/cad-package-opening.js';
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
  const groups = packageBatches(p, 3);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.flat().sort(), p.nodes.map((n) => n.id).sort());
  for (let i = 0; i < 40; i++) assert(groups.find((g) => g.includes('part' + i)).includes('part' + (i + 40)));
  assert.deepEqual(original, p);
  p.nodes[3].kind = 'mesh';
  assert.equal(packageBatches(p, 3), undefined);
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
