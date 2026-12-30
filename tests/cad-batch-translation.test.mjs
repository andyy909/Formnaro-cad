import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';
import { createCadService } from '../src/cad-service.js';
import { createCadProject } from '../src/cad-project.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';

const batch = (...commands) => ({ kind: 'batch', commands });
const tool = (...commands) => ({ op: 'tool', engine: 'cad', operation: batch(...commands) });
const box = (as, pos, size = [10, 10, 10]) => ({ op: 'create', type: 'box', as, pos, size });
function fixture(getDisplayIds) {
  const submitted = [];
  let prepared;
  const controller = createCadController({
    getDisplayIds,
    createWorker() {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      const adapter = {
        postMessage: (data) => {
          if (data.type === 'compute') submitted.push(data.request);
          worker.postMessage(data);
        },
        terminate: () => worker.terminate(),
      };
      worker.on('message', (data) => adapter.onmessage?.({ data }));
      worker.on('error', (error) => adapter.onerror?.(error));
      return adapter;
    },
    reuseTranslations: true,
    onBuildPreview: () => {},
    prepareCommit: async (project, { preparedView }) => {
      prepared = preparedView ?? { ...(await controller.display(project)), scene: await controller.describe(project) };
      return prepared;
    },
  });
  return { controller, submitted, prepared: () => prepared };
}

test('root translation plus rebind reuses the native view and leaves the original intact', async () => {
  const { controller: cad, submitted, prepared } = fixture();
  try {
    const { aliases } = await cad.execute(
      batch(box('base', [0, 0, 0]), box('flag', [30, 0, 0]), {
        op: 'joint',
        action: 'create',
        joint: { id: 'clamp', kind: 'fixed', parentId: '$base', childId: '$flag', origin: [30, 0, 0], axis: [0, 0, 1] },
      }),
    );
    const start = cad.serialize(),
      count = submitted.length;
    assert.deepEqual((await cad.describe()).objects[1].worldBounds.center, [30, 0, 0]);
    assert.equal(submitted.length, count);
    const candidate = await cad.preview(
      batch(
        { op: 'update', target: aliases.flag, set: { pos: [40, 0, 0] } },
        { op: 'transform', target: { rootId: aliases.flag, path: [] }, translate: [0, 1, 0] },
        { op: 'joint', action: 'rebind', jointId: 'clamp', origin: [40, 1, 0], axis: [0, 0, 1] },
      ),
      { livePreview: true, intermediateDisplay: 'final' },
    );
    const scene = await cad.describe(candidate.project);
    assert.equal(submitted.length, count);
    assert.deepEqual(scene.objects[1].worldBounds.center, [40, 1, 0]);
    assert.deepEqual(prepared().meshes[1].transform.slice(12, 15), [40, 1, 0]);
    assert.equal(candidate.jointReport.actions, 1);
    assert.equal(cad.serialize(), start);
    const patch = await cad.preview(
      batch(
        { op: 'transform', target: aliases.flag, translate: [0, 3, 0] },
        { op: 'joint', action: 'rebind', jointId: 'clamp', origin: [40, 4, 0], axis: [0, 0, 1] },
      ),
      { project: structuredClone(candidate.project), intermediateDisplay: 'final' },
    );
    assert.deepEqual((await cad.describe(patch.project)).objects[1].worldBounds.center, [40, 4, 0]);
    assert.equal(submitted.length, count);
    assert.equal(cad.serialize(), start);
    scene.objects[1].worldBounds.center[0] = 900;
    assert.deepEqual((await cad.describe(candidate.project)).objects[1].worldBounds.center, [40, 1, 0]);
    const changed = structuredClone(candidate.project);
    changed.nodes[1].transform[12] = 80;
    assert.equal((await cad.describe(changed)).objects[1].worldBounds.center[0], 80);
    cad.apply(candidate);
    assert.deepEqual((await cad.describe()).objects[1].worldBounds.center, [40, 1, 0]);
    cad.undo();
    assert.equal(cad.serialize(), start);
  } finally {
    cad.dispose();
  }
});

test('translation shortcut cannot bypass root or container locks, fields, world limits, or bad rebinds', async () => {
  const { controller: cad } = fixture();
  try {
    const {
      aliases: { body },
    } = await cad.execute(batch(box('body', [0, 0, 0])));
    const move = { op: 'update', target: body, set: { pos: [2, 3, 4] } };
    const start = cad.serialize();
    for (const request of [
      batch({ ...move, unknown: true }),
      batch({ ...move, set: { pos: [99999, 0, 0] } }),
      batch({ ...move, set: { pos: [Number.NaN, 0, 0] } }),
      batch({ ...move, set: { pos: [1, 2, 3], unknown: true } }),
      batch(move, { op: 'joint', action: 'rebind', jointId: 'missing', origin: [0, 0, 0], axis: [0, 0, 1] }),
      batch({ op: 'transform', target: body, translate: [1, 2, 3], position: [1, 2, 3] }),
      batch(...Array.from({ length: 201 }, () => move)),
    ]) {
      await assert.rejects(cad.preview(request));
      assert.equal(cad.serialize(), start);
    }
    for (const selector of [(p) => p.nodes[0], (p) => p.layers[0]]) {
      const draft = cad.snapshot();
      selector(draft).locked = true;
      cad.apply(await cad.preview(undefined, { project: draft }));
      const before = cad.serialize();
      await assert.rejects(cad.preview(batch(move)), (e) => e.code === 'LOCKED_CAD_OBJECT');
      assert.equal(cad.serialize(), before);
      cad.undo();
    }
  } finally {
    cad.dispose();
  }
});

test('a different load set cannot reuse the previous preview meshes', async () => {
  let visible = null;
  const { controller: cad, prepared, submitted } = fixture(() => visible);
  try {
    const { aliases } = await cad.execute(batch(box('base', [0, 0, 0]), box('arm', [50, 0, 0])));
    const revision = cad.revision();
    const move = batch({ op: 'transform', target: aliases.arm, position: [51, 0, 0] });
    const previous = await cad.preview(move);
    assert.equal(prepared().meshes.length, 2);
    cad.discard(previous.previewId);
    visible = [aliases.arm];
    submitted.length = 0;
    const next = await cad.preview(move);
    assert.deepEqual(
      prepared().meshes.map((record) => record.rootId ?? record.id),
      visible,
    );
    assert.equal(
      submitted.some((request) => request.job === 'display'),
      true,
    );
    assert.equal(cad.revision(), revision);
    cad.discard(next.previewId);
  } finally {
    cad.dispose();
  }
});

test('nested native batch resolves inner aliases after creation and remaps retained outer sources', async () => {
  const { controller: cad } = fixture();
  try {
    const before = cad.serialize();
    const p = await cad.preview(
      batch(
        box('stock', [0, 0, 0]),
        tool(
          { ...box('cut', [0, 0, 0], [4, 4, 12]), solid: false },
          { op: 'group', targets: [{ rootId: '$stock', path: [] }, '$cut'], name: 'Plate', as: 'plate' },
          { op: 'update', target: { rootId: '$cut', path: [] }, set: { name: 'Inner bore' } },
        ),
        { op: 'update', target: '$cut', set: { name: 'Bore' } },
      ),
      { livePreview: true, intermediateDisplay: 'final' },
    );
    assert.equal(cad.serialize(), before);
    const plate = p.project.nodes[0];
    assert.equal(p.aliases.plate, plate.id);
    assert.deepEqual(p.aliases.stock, { rootId: plate.id, path: [plate.children[0].id] });
    assert.deepEqual(p.aliases.cut, { rootId: plate.id, path: [plate.children[1].id] });
    assert.equal(plate.children[1].name, 'Bore');
    assert.ok(Math.abs(plate.stats.volume - 840) < 1e-5);
    cad.discard(p.previewId);
    await assert.rejects(cad.preview(batch(box('dup', [0, 0, 0]), tool(box('dup', [0, 0, 20])))));
    const injection = tool(box('safe', [0, 0, 20]));
    injection.operation.initialAliases = { intruder: 'alias' };
    await assert.rejects(cad.preview(batch(injection)));
    assert.equal(cad.serialize(), before);
  } finally {
    cad.dispose();
  }
});

test('editing one of 150 translated parts avoids redundant native reads and keeps inspection independent', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const service = createCadService({ oc });
  const original = oc.BRepToolsWrapper.Read;
  let reads = 0;
  try {
    const nodes = Array.from({ length: 150 }, (_, i) => {
      const part = service.nativeNode({ type: 'box', size: [10, 8, i + 1] }, { id: 'plate-' + i });
      part.transform[12] = i * 20;
      return part;
    });
    oc.BRepToolsWrapper.Read = Object.assign(function (...args) {
      reads++;
      return original.apply(this, args);
    }, original);
    const baseline = await service.rebuild(createCadProject({ nodes }));
    service.resetConstructionState();
    const draft = structuredClone(baseline);
    draft.nodes[0].recipe.size[2] = 155;
    draft.nodes[1].stats.volume = 1;
    draft.nodes[1].stats.bounds.max[0] = 100002;
    const changed = await service.rebuild(draft, { baseline });
    assert.deepEqual(service.constructionState().counts, { 'plate-0': 1 });
    assert.deepEqual(changed.nodes.slice(1), baseline.nodes.slice(1));
    assert.ok(Math.abs(changed.nodes[0].stats.volume - 12400) < 1e-6);
    assert.equal(reads, 0);
    for (const part of changed.nodes) {
      const measured = service.inspect(part);
      assert.equal(measured.volume, part.stats.volume);
      assert.equal(measured.worldBounds.min[0], part.stats.bounds.min[0] + part.transform[12]);
    }
    assert.equal(reads, 0, 'scene inspection must not evict and reread the entire assembly');
    const plate = changed.nodes[0];
    plate.stats.bounds.max[0] = 9999;
    assert.notEqual(service.inspect(plate).localBounds.max[0], 9999);
    plate.transform = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 12, 0, 0, 1];
    const rotated = await service.rebuild(changed);
    const { worldBounds } = service.inspect(rotated.nodes[0]);
    assert.ok(Math.abs(worldBounds.size[0] - 8) < 1e-6);
    assert.ok(Math.abs(worldBounds.size[1] - 10) < 1e-6);
    assert.ok(reads > 0, 'new rotation needs a native placement check');
    const invalid = structuredClone(baseline.nodes[0]);
    invalid.brep.data = 'invalid BRep';
    assert.throws(() => service.inspect(invalid));
  } finally {
    oc.BRepToolsWrapper.Read = original;
    service.dispose();
  }
});

test('native proofs survive LRU eviction and worker recycle, but do not validate changed geometry', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const create = () => createCadService({ oc, maxEntries: 1 });
  let service = create();
  const original = oc.BRepToolsWrapper.Read;
  let reads = 0;
  try {
    const nodes = [1, 2, 3, 4].map((n) => service.nativeNode({ type: 'box', size: [n, 8, 7] }, { id: 'stock-' + n }));
    const baseline = await service.rebuild(createCadProject({ nodes }));
    const proofs = service.exportProofs();
    service.dispose();
    service = create();
    service.restoreProofs(proofs);
    oc.BRepToolsWrapper.Read = Object.assign(function (...args) {
      reads++;
      return original.apply(this, args);
    }, original);
    const draft = structuredClone(baseline);
    draft.nodes[1].transform[12] += 2;
    draft.nodes[1].stats.volume = 111;
    const moved = await service.rebuild(draft, { baseline });
    assert.equal(reads, 0);
    assert.equal(service.constructionState().total, 0);
    assert.deepEqual(moved.nodes[1].stats, baseline.nodes[1].stats);
    moved.nodes[1].recipe.size[1] = 12;
    const changed = await service.rebuild(moved, { baseline });
    assert.equal(service.constructionState().total, 1);
    assert.notEqual(changed.nodes[1].brep.data, baseline.nodes[1].brep.data);
    changed.nodes[1].transform[12] = 100001;
    await assert.rejects(service.rebuild(changed, { baseline }), /Arbeitsbereich/);
  } finally {
    oc.BRepToolsWrapper.Read = original;
    service.dispose();
  }
});
