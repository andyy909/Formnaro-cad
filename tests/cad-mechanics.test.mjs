import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';
import { createCadAutomationAccess } from '../src/cad-automation-access.js';
import { inspectMotion } from '../src/cad-motion-inspection.js';
import { inspectMechanics } from '../src/cad-mechanics.js';
import { cadAIContext } from '../src/cad-ai-context.js';
import { compactCadContext, cadCommandReference } from '../src/cad-command-reference.js';

function setup() {
  const controller = createCadController({
    reuseTranslations: true,
    createWorker: () => {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      const port = { postMessage: (m) => worker.postMessage(m), terminate: () => worker.terminate() };
      worker.on('message', (data) => port.onmessage?.({ data }));
      worker.on('error', (e) => port.onerror?.(e));
      return port;
    },
  });
  return { controller, access: createCadAutomationAccess({ controller, getLivePreviewEnabled: () => false }) };
}
const box = (x, as) => ({
  op: 'create',
  type: 'box',
  name: as,
  as,
  size: [10, 10, 10],
  pos: [x, 0, 0],
  solid: true,
  color: '#123456',
});
test('machine families and inspection modes are discoverable in compact and full profiles', () => {
  const context = cadAIContext(),
    compact = compactCadContext(context);
  assert.equal(Object.keys(compact.machineParts).length, 10);
  assert.equal(cadCommandReference(context, { command: 'machine', type: 'bearing' }).example.type, 'bearing');
  assert.ok(compact.mechanicalQueries.simulate_motion);
  assert.ok(compact.requestSchema.properties.patchPreviewId);
});
test('preview patches preserve aliases, recheck dimensions, leave predecessor and undo intact', async () => {
  const { controller: c, access } = setup();
  try {
    const revision = c.revision(),
      first = await access.preview({
        revision,
        commands: [box(0, 'first')],
        checks: [{ kind: 'size', space: 'edit', target: '$first', expected: [10, 10, 10] }],
      });
    const patch = (set) =>
      access.preview({
        revision,
        patchPreviewId: first.previewId,
        commands: [{ op: 'update', target: '$first', set }],
      });
    await assert.rejects(patch({ size: [11, 10, 10], sizeAnchor: 'center' }));
    const later = await patch({ pos: [11, 0, 0] });
    assert.equal(access.getPreview(first.previewId).nodes[0].transform[12], 0);
    assert.equal(access.getPreview(later.previewId).nodes[0].transform[12], 11);
    assert.equal(c.snapshot().nodes.length, 0);
    assert.equal(later.aliases.first, first.aliases.first);
    c.apply({ previewId: later.previewId, revision });
    assert.equal(c.snapshot().nodes.length, 1);
    await assert.rejects(patch({ pos: [12, 0, 0] }), { code: 'STALE_REVISION' });
    c.undo();
    assert.equal(c.snapshot().nodes.length, 0);
  } finally {
    c.dispose();
  }
});
test('continuations keep aliases and checks on children after grouping', async () => {
  const { controller: c, access } = setup();
  try {
    const revision = c.revision();
    const first = await access.preview({
      revision,
      commands: [box(0, 'a'), box(10, 'b')],
      checks: [{ kind: 'size', space: 'edit', target: '$a', expected: [10, 10, 10] }],
    });
    const grouped = await access.preview({
      revision,
      patchPreviewId: first.previewId,
      commands: [{ op: 'group', targets: ['$a', '$b'], as: 'g' }],
    });
    assert.deepEqual(grouped.aliases.a, { rootId: grouped.aliases.g, path: [first.aliases.a] });
    const later = await access.preview({
      revision,
      patchPreviewId: grouped.previewId,
      commands: [{ op: 'update', target: '$a', set: { name: 'Updated' } }],
    });
    assert.equal(access.getPreview(later.previewId).nodes[0].children[0].name, 'Updated');
    assert.equal(access.getPreview(first.previewId).nodes.length, 2);
    assert.equal(c.snapshot().nodes.length, 0);
  } finally {
    c.dispose();
  }
});
test('collision measurement preserves STEP occurrence definitions and confirmed state', async () => {
  const { controller: c, access } = setup();
  try {
    const revision = c.revision();
    const first = await access.preview({ revision, commands: [box(0, 'a'), box(5, 'b')] });
    c.apply({ previewId: first.previewId, revision });
    const project = c.snapshot();
    project.componentDefinitions = { version: 1, definitions: [{ id: 'def-box', name: 'Box' }] };
    for (const n of project.nodes) n.definitionId = 'def-box';
    await c.open(project);
    const before = c.serialize();
    const report = await c.checkJointCollision({ leftId: first.aliases.a, rightId: first.aliases.b });
    assert.ok(Math.abs(report.volume - 500) < 1e-5);
    assert.equal(c.serialize(), before);
  } finally {
    c.dispose();
  }
});
test('automation expands native linear guide, samples two selected roots and never changes the confirmed revision', async () => {
  const { controller: c, access } = setup();
  try {
    const revision = c.revision();
    const p = await access.preview({
      revision,
      commands: [{ op: 'machine', type: 'linearGuide', axis: 'X', as: 'probe' }],
    });
    c.apply({ previewId: p.previewId, revision });
    const a = p.aliases,
      rev = c.revision(),
      pair = { leftId: a.probe, rightId: a.probe_slide };
    const probe = async (kind, options = {}) =>
      (await access.dispatch('analysis', { revision: rev, queries: [{ id: 'm', engine: 'app', kind, options }] }))
        .results[0].value;
    const pending = async () => {
      const report = await inspectMotion(c.readSnapshot(), undefined, () => []);
      assert.ok(report.complete);
      return report.pairs.some(h => [h.leftId, h.rightId].includes(pair.leftId) && [h.leftId, h.rightId].includes(pair.rightId));
    };
    assert.equal(await pending(), true);
    const measured = await probe('measure_clearance', pair);
    assert.equal(await pending(), false);
    assert.ok(Math.abs(measured.distance - 0.15) < 1e-4);
    const graph = await probe('trace_drive', { targetId: a.probe_slide });
    assert.equal(graph.axes.length, 1);
    const result = await probe('simulate_motion', {
      pairs: [pair],
      steps: 2,
      axes: [{ jointId: graph.axes[0].jointId, from: -1, to: 1 }],
      minimumDistance: 0.2,
    });
    assert.equal(result.firstViolation.index, 0);
    const estimate = await probe('performance_estimate');
    assert.equal(estimate.roots, c.snapshot().nodes.length);
    assert.equal(c.revision(), rev);
  } finally {
    c.dispose();
  }
});
test('boxes only cull separated pairs; contact, interference, unknown, limits and disconnected material are distinct', async () => {
  const { controller: c, access } = setup();
  try {
    const p = await access.preview({
      revision: c.revision(),
      commands: [box(0, 'a'), box(10, 'b'), box(17, 'd'), box(60, 'e')],
    });
    const project = access.getPreview(p.previewId),
      q = (kind, o, check) => inspectMechanics(project, kind, o, check);
    const native = ({ leftId }) =>
      leftId === p.aliases.a
        ? { distance: 0, intersects: false, passed: true }
        : { intersects: true, passed: false, volume: 300 };
    const r = await q('find_interferences', {}, native);
    assert.equal(r.tests, 2);
    assert.equal(r.matchCount, 1);
    assert.equal((await q('find_contacts', {}, native)).matchCount, 1);
    assert.deepEqual((await q('find_unconnected', { physical: true }, native)).isolated, [p.aliases.e]);
    assert.equal((await q('inspect_assembly', { maxTests: 1 }, native)).complete, false);
    assert.equal((await q('inspect_assembly', {}, () => ({ passed: null }))).unresolved, 2);
    await assert.rejects(q('measure_clearance', { leftId: 'absent', rightId: 'none' }, native));
  } finally {
    c.dispose();
  }
});
test('cable route, native preview and undo work on the same revision, preview does not accept a virtual pose', async () => {
  const { controller: c, access } = setup();
  try {
    const first = await access.preview({
      revision: c.revision(),
      commands: [box(0, 'start'), box(65, 'end'), box(30, 'obstacle')],
    });
    c.apply(first);
    const revision = c.revision(),
      options = { leftId: first.aliases.start, rightId: first.aliases.end, bendRadius: 4, diameter: 2, clearance: 1 };
    const analysis = await access.dispatch('analysis', {
      revision,
      queries: [{ engine: 'app', kind: 'route_cable', options, id: 'wire' }],
    });
    const plan = analysis.results[0].value;
    assert.ok(plan.length > 55 && plan.bends >= 2);
    const command = { op: 'routeCable', as: 'supply', ...options };
    await assert.rejects(access.preview({ revision, commands: [{ ...command, values: [] }] }));
    await assert.rejects(access.preview({ revision, commands: [command, box(100, 'extra')] }));
    const result = await access.preview({ revision, commands: [command] });
    const cable = access.getPreview(result.previewId).nodes.find((n) => n.id === result.aliases.supply);
    assert.ok(Math.abs(cable.stats.volume - Math.PI * plan.length) < 0.02);
    assert.equal(c.readSnapshot().nodes.length, 3);
    c.apply(result);
    assert.equal(c.readSnapshot().nodes.length, 4);
    c.undo();
    assert.equal(c.revision(), revision);
  } finally {
    c.dispose();
  }
});
