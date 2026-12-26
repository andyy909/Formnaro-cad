import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';
import { createCadAutomationAccess } from '../src/cad-automation-access.js';
import { createCadTransactions } from '../src/cad-transactions.js';
import { parseCadProject, serializeCadProject, cadProjectSnapshot } from '../src/cad-project.js';
import { cadTemplateSelection, createCadPersistence } from '../src/cad-persistence.js';
import { createFollowCable } from '../src/cad-follow-cable.js';
import { remapFollowCables } from '../src/cad-follow-cables.js';

function setup(t) {
  const c = createCadController({
    createWorker: () => {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      const port = { postMessage: (m) => worker.postMessage(m), terminate: () => worker.terminate() };
      worker.on('message', (data) => port.onmessage?.({ data }));
      worker.on('error', (e) => port.onerror?.(e));
      return port;
    },
  });
  t.after(() => c.dispose());
  const access = createCadAutomationAccess({ controller: c, getLivePreviewEnabled: () => false });
  const preview = (...commands) => access.preview({ revision: c.revision(), commands });
  const query = async (kind, options) => {
    const r = await access.dispatch('analysis', {
      revision: c.revision(),
      queries: [{ engine: 'app', kind, options, id: 'inspect' }],
    });
    return r.results[0].value;
  };
  return { c, access, preview, query };
}
const box = (as, x) => ({ op: 'create', type: 'box', as, size: [10, 10, 10], pos: [x, 0, 0] });
async function connectors(ctx) {
  const p = await ctx.preview(box('supply', 0), box('slide', 80));
  ctx.c.apply(p);
  return { leftId: p.aliases.supply, rightId: p.aliases.slide, reserve: 15 };
}

test('A cable definition uses project format 44 and malformed definitions cannot enter through file import', async (t) => {
  const ctx = setup(t),
    options = await connectors(ctx);
  const draft = ctx.c.snapshot(),
    cable = createFollowCable(draft, options);
  assert(draft.version < 43);
  draft.followCables = [cable];
  const saved = JSON.parse(serializeCadProject(draft));
  assert.equal(saved.version, 44);
  assert.deepEqual(parseCadProject(saved).followCables, [cable]);
  assert.throws(() => parseCadProject({ ...saved, version: 43 }));
  const invalid = (followCables) => assert.throws(() => parseCadProject({ ...saved, followCables }));
  invalid([cable, cable]);
  invalid([{ ...cable, length: 0 }]);
  invalid([{ ...cable, leftId: cable.rightId }]);
  invalid([{ ...cable, direction: [0, 0, 0] }]);
  invalid([{ ...cable, startLocal: [1, 2] }]);
  invalid([{ ...cable, points: [] }]);
  invalid(Array.from({ length: 25 }, (_, i) => ({ ...cable, id: 'c' + i })));
});

test('Autosave and library round trip preserve only complete cables and remap both endpoints on insertion', async (t) => {
  const ctx = setup(t),
    options = await connectors(ctx),
    draft = ctx.c.snapshot();
  const cable = createFollowCable(draft, options);
  const initial = cadProjectSnapshot({ ...draft, followCables: [cable] });
  const { leftId, rightId } = options;
  assert.equal(cadTemplateSelection(initial, [leftId]).followCables, undefined);
  assert.deepEqual(cadTemplateSelection(initial, [leftId, rightId]).followCables, [cable]);
  assert.deepEqual(remapFollowCables([cable], new Map([[leftId, 'left']])), []);
  const [copy] = remapFollowCables(
    [cable],
    new Map([
      [leftId, 'left'],
      [rightId, 'right'],
    ]),
    () => 'c1',
  );
  assert.deepEqual(copy, { ...cable, id: 'c1', leftId: 'left', rightId: 'right' });
  assert.notEqual(copy.startLocal, cable.startLocal);
  const transactions = createCadTransactions({ initial, build: async (p) => p });
  const store = new Map();
  const persistence = createCadPersistence({
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, v) },
    transactions,
    verify: async (p) => p,
  });
  persistence.autosave();
  assert.deepEqual((await persistence.readAutosave()).followCables, [cable]);
  const template = persistence.saveTemplate({ name: 'Achse', ids: [leftId, rightId] });
  const library = JSON.parse(persistence.exportLibrary());
  assert.equal(library.version, 44);
  await assert.rejects(persistence.importLibrary(JSON.stringify({ ...library, version: 43 })));
  const revision = transactions.revision();
  const preview = await persistence.previewTemplate({ id: template.id, revision });
  assert.equal(transactions.revision(), revision);
  const inserted = transactions.apply(preview).project;
  assert.equal(inserted.nodes.length, 4);
  assert.equal(inserted.followCables.length, 2);
  const [original, duplicate] = inserted.followCables;
  assert.deepEqual(original, cable);
  assert.notEqual(duplicate.id, original.id);
  assert.deepEqual(
    [duplicate.leftId, duplicate.rightId],
    inserted.nodes.slice(2).map((n) => n.id),
  );
  assert.deepEqual(duplicate.endLocal, original.endLocal);
  transactions.undo();
  assert.equal(transactions.revision(), revision);
});

test('Automation adds and removes a following cable via isolated previews and undo without adding a solid', async (t) => {
  const ctx = setup(t),
    options = await connectors(ctx);
  const { c, access, preview, query } = ctx;
  const joint = {
    id: 'travel',
    kind: 'prismatic',
    parentId: options.leftId,
    childId: options.rightId,
    origin: [0, 0, 0],
    axis: [1, 0, 0],
    limits: { min: -25, max: 25 },
  };
  c.apply(await c.previewJoints({ action: 'create', joint }));
  const before = c.revision(),
    original = c.snapshot();
  const command = { op: 'followCable', action: 'add', ...options, start: [5, 0, 0], end: [75, 0, 0] };
  const added = await preview(command);
  const { definition } = added.followCable;
  assert.equal(definition.leftId, options.leftId);
  assert.equal(definition.rightId, options.rightId);
  assert.equal(c.revision(), before);
  assert.equal(c.snapshot().followCables, undefined);
  assert.deepEqual(access.getPreview(added.previewId).followCables, [definition]);
  c.apply(added);
  const revision = c.revision();
  assert.notEqual(revision, before);
  assert.equal(c.snapshot().nodes.length, 2);
  assert.deepEqual(parseCadProject(serializeCadProject(c.snapshot())).followCables, [definition]);
  const saved = await query('follow_cable', { id: definition.id, values: [] });
  assert.equal(saved.length, definition.length);
  assert.ok(Math.abs(saved.reserve - 15) < 1e-6);
  assert.deepEqual((await query('follow_cable', {})).definitions, [definition]);
  const moved = await query('follow_cable', { id: definition.id, values: [{ jointId: joint.id, value: 20 }] });
  assert.equal(moved.length, saved.length);
  assert.deepEqual(moved.start, saved.start);
  assert.deepEqual(moved.end, [95, 0, 0]);
  assert.ok(Math.abs(moved.reserve + 5) < 1e-6);
  assert.equal(moved.ok, false);
  assert.ok(moved.warnings.length);
  const target = { id: definition.id, values: [{ jointId: joint.id, value: 20 }] };
  const travel = await query('follow_cable', { ...target, steps: 8 });
  assert.equal(travel.continuous, false);
  assert.equal(travel.samples, 9);
  assert.equal(travel.warningCount, 2);
  assert.equal(travel.firstWarning.index, 7);
  assert.ok(Math.abs(travel.minReserve + 5) < 1e-6);
  await assert.rejects(query('follow_cable', { ...target, steps: 61 }));
  await assert.rejects(preview({ ...command, id: definition.id }));
  assert.equal(c.revision(), revision);
  const removal = await preview({ op: 'followCable', action: 'remove', id: definition.id });
  assert.deepEqual(c.snapshot().followCables, [definition]);
  c.apply(removal);
  assert.equal(c.snapshot().followCables, undefined);
  // Advanced project formats are retained after removing the last instance.
  assert.deepEqual(c.snapshot().nodes, original.nodes);
  assert.deepEqual(c.snapshot().joints, original.joints);
  assert.deepEqual((await query('follow_cable', {})).definitions, []);
  c.undo();
  assert.equal(c.revision(), revision);
  assert.deepEqual(c.snapshot().followCables, [definition]);
  c.undo();
  assert.equal(c.revision(), before);
});

test('Direct cable analysis is read-only and invalid edits never change confirmed state', async (t) => {
  const ctx = setup(t),
    options = await connectors(ctx);
  const { c, preview, query } = ctx,
    revision = c.revision();
  const r = await query('follow_cable', options);
  assert.ok(Math.abs(r.reserve - 15) < 1e-6);
  assert.ok(r.summary);
  const command = { op: 'followCable', action: 'add', ...options };
  await assert.rejects(preview({ ...command, reserve: -1 }));
  await assert.rejects(preview({ ...command, rightId: command.leftId }));
  await assert.rejects(preview({ op: 'followCable', action: 'remove', id: 'missing' }));
  assert.equal(c.revision(), revision);
  assert.equal(c.snapshot().followCables, undefined);
});

test('The same native shaft supports tolerance and load analysis without a revision change', async (t) => {
  const { c, preview, query } = setup(t);
  const first = await preview(
    { op: 'create', type: 'cylinder', size: [20, 20, 80], pos: [0, 0, 0], as: 'shaft' },
    { op: 'create', type: 'tube', size: [30, 30, 18], pos: [0, 0, 0], params: { wall: 4.9 }, as: 'bore' },
  );
  c.apply(first);
  const revision = c.revision(),
    { shaft, bore } = first.aliases;
  const limits = await query('check_tolerances', {
    leftId: shaft,
    rightId: bore,
    shaftLower: -0.02,
    shaftUpper: 0.03,
    boreLower: -0.01,
    boreUpper: 0.02,
    offsetDeviation: 0.01,
    minimumDistance: 0.02,
  });
  assert.equal(limits.passed, true);
  assert.ok(Math.abs(limits.toleranceReserve - 0.05) < 1e-6);
  const load = await query('check_load', {
    targetId: shaft,
    loadCase: 'shaft',
    support: 'pinned-pinned',
    spanMm: 60,
    youngModulusMPa: 210000,
    transverseForceN: 120,
    torqueNm: 2,
  });
  assert.equal(load.geometry.outerDiameterMm, 20);
  assert.ok(load.results.deflectionMm > 0);
  assert.equal(c.revision(), revision);
});
