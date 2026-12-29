import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createCadWorkflowSettings } from '../src/cad-workflow-settings.js';
import {
  MESH_REPAIR_CHOICE_KEY,
  conversionPreviewNotice,
  createLocalStlEntryTask,
  createStlWorkflowSettings,
  localStlEntryPlan,
} from '../src/cad-stl-converter.js';

const require = createRequire(import.meta.url),
  { createStlConverter } = require('../backend/stl-converter.cjs'),
  bridgeFixture = path.resolve(import.meta.dirname, 'fixtures/stl-bridge-process.cjs');

const memory = () => {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
    removeItem: (key) => values.delete(key),
  };
};
const source = (overrides = {}) => ({
  target: { rootId: 'mesh', path: [] },
  digest: 'a'.repeat(64),
  revision: 'revision-1',
  localRepair: null,
  ...overrides,
});
const stl = (name = 'Technische Platte.stl') => new File([new Uint8Array([1, 2, 3])], name, { type: 'model/stl' });
const result = () => ({
  bytes: new Uint8Array([1, 2, 3]),
  report: {
    version: '0.10.0',
    valid: true,
    solids: 1,
    input_triangles: 12,
    output_faces: 6,
    bodies: [{ method: 'Fixture', stage: 'exact' }],
    deviation: { sampled_max_mm: 0 },
    tessellation_allowance_mm: 0,
    options: { tolerance: 0.15, unit: 1 },
  },
});
const bridge = (convert = result) => {
  const requests = [];
  return {
    requests,
    async convertStl(request) {
      requests.push(request);
      return convert(request);
    },
    async cancelStl() {
      return true;
    },
    onStlProgress() {
      return () => {};
    },
  };
};

test('Datei → CAD und Netz → CAD-Kopie use the same repair-ready local plan', () => {
  const workflowSettings = createCadWorkflowSettings(memory()),
    file = localStlEntryPlan({ workflowSettings }),
    mesh = localStlEntryPlan({ boundSource: { source: source() }, workflowSettings });
  assert.equal(file.intent, 'file');
  assert.equal(file.options.repair, true);
  assert.equal(file.repairLocked, false);
  assert.equal(mesh.intent, 'import');
  assert.equal(mesh.options.unit, 1, 'the selected scene mesh stays in millimetres');
  assert.equal(mesh.options.repair, true, 'the selected mesh is repair-ready by default');
  assert.equal(mesh.options.tolerance, file.options.tolerance);
  assert.equal(mesh.options.mode, file.options.mode);
});

test('Portable settings persist an explicit mesh repair opt-out across restart and reset', async (t) => {
  const { createProgramStorage } = await import('../src/program-storage.js');
  const { createProgramStore } = require('../backend/program-storage.cjs');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'formnaro-repair-settings-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const reopen = () => {
    const store = createProgramStore(path.join(root, 'Daten'), { cadOnly: true });
    const desktop = {
      initializeProgramData: ({ values }) => store.initialize(values),
      changeProgramData: (args) => ({ ...store.change(args), value: args.value }),
    };
    const storage = createProgramStorage(memory(), desktop, { cadOnly: true });
    return createStlWorkflowSettings(createCadWorkflowSettings(storage), storage);
  };
  const initial = reopen();
  assert.equal(initial.get().conversion.meshRepair, true);
  initial.update({ conversion: { meshRepair: false } });
  const saved = reopen();
  assert.equal(saved.meshRepairExplicit(), true);
  assert.equal(saved.get().conversion.meshRepair, false);
  assert.equal(saved.get().conversion.repair, true);
  saved.reset();
  assert.equal(reopen().get().conversion.meshRepair, true);
});

test('An explicit mesh repair setting is an opt-out, while the untouched default stays repair-ready', () => {
  const storage = memory(),
    wrapped = createStlWorkflowSettings(createCadWorkflowSettings(storage), storage);
  assert.equal(wrapped.get().conversion.meshRepair, true);
  assert.equal(wrapped.meshRepairExplicit(), false);
  wrapped.update({ conversion: { meshRepair: false } });
  assert.equal(wrapped.meshRepairExplicit(), true);
  assert.equal(wrapped.get().conversion.meshRepair, false);
  assert.equal(
    localStlEntryPlan({ boundSource: { source: source() }, workflowSettings: wrapped }).options.repair,
    false,
  );
  assert.equal(storage.getItem(MESH_REPAIR_CHOICE_KEY), '1');
  wrapped.reset();
  assert.equal(storage.getItem(MESH_REPAIR_CHOICE_KEY), null);
  assert.equal(wrapped.get().conversion.meshRepair, true, 'reset restores the repair-ready default');
});

test('Per-run opt-out wins, but a confirmed repair proof cannot be enabled again', () => {
  const workflowSettings = createCadWorkflowSettings(memory()),
    proof = {
      method: 'simple-v1',
      planarSeam: true,
      note: 'Lokale ebene Naht am Original repariert; das Ergebnis wird nicht erneut repariert.',
    };
  assert.equal(
    localStlEntryPlan({ boundSource: { source: source() }, workflowSettings, initialOptions: { repair: false } })
      .options.repair,
    false,
  );
  for (const initialOptions of [{}, { repair: true }]) {
    const plan = localStlEntryPlan({
      boundSource: { source: source({ localRepair: proof }) },
      workflowSettings,
      initialOptions,
    });
    assert.equal(plan.repair, false, 'a confirmed repair is never applied twice');
    assert.equal(plan.repairLocked, true);
    assert.equal(plan.options.repair, false);
    assert.equal(plan.options.unit, 1);
  }
});

test('Both entries run through the existing local bridge fixture', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'formnaro-stl-entry-')),
    runner = createStlConverter({ command: process.execPath, prefix: [bridgeFixture], tempRoot: root }),
    desktop = {
      convertStl: (request) => runner.convert(request),
      cancelStl: (request) => runner.cancel(request?.id),
      onStlProgress: () => () => {},
    },
    workflowSettings = createCadWorkflowSettings(memory());
  try {
    const plans = [
      localStlEntryPlan({ workflowSettings }),
      localStlEntryPlan({ boundSource: { source: source() }, workflowSettings }),
    ];
    for (const plan of plans) {
      const task = createLocalStlEntryTask({
          desktop,
          file: stl(),
          options: plan.options,
          source: plan.source,
          current: () => true,
        }),
        value = await task.run();
      assert.match(new TextDecoder().decode(value.bytes), /ISO-10303-21/);
      assert.equal(value.report.valid, true);
    }
    assert.deepEqual(await fs.readdir(root), []);
  } finally {
    await runner.cancel();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('Cancel reaches the scoped bridge job and leaves no completed result', async () => {
  let release, started;
  const entered = new Promise((resolve) => (started = resolve)),
    cancelled = [],
    desktop = {
      convertStl: () =>
        new Promise((resolve) => {
          release = resolve;
          started();
        }),
      cancelStl: (request) => {
        cancelled.push(request);
        release?.(result());
        return true;
      },
      onStlProgress: () => () => {},
    },
    task = createLocalStlEntryTask({ desktop, file: stl(), options: { repair: true } }),
    pending = task.run();
  await entered;
  await task.cancel();
  await assert.rejects(pending, (error) => error.name === 'AbortError' && error.code !== 'STL_SOURCE_STALE');
  assert.equal(cancelled.length, 1);
  assert.equal(typeof cancelled[0].id, 'string');
});

test('A source change before or during conversion and a changed revision are refused', async () => {
  const workflowSettings = createCadWorkflowSettings(memory()),
    plan = localStlEntryPlan({ boundSource: { source: source() }, workflowSettings });
  let current = false,
    calls = 0;
  const before = createLocalStlEntryTask({
    desktop: bridge(() => {
      calls++;
      return result();
    }),
    file: stl(),
    options: plan.options,
    source: plan.source,
    current: () => current,
  });
  await assert.rejects(before.run(), (error) => error.code === 'STL_SOURCE_STALE');
  assert.equal(calls, 0, 'a stale source never starts a conversion');

  current = true;
  const during = createLocalStlEntryTask({
    desktop: bridge(() => {
      calls++;
      current = false;
      return result();
    }),
    file: stl(),
    options: plan.options,
    source: plan.source,
    current: () => current,
  });
  await assert.rejects(during.run(), (error) => error.code === 'STL_SOURCE_STALE');
  assert.equal(calls, 1, 'the late result of a changed source is not handed back');

  assert.throws(
    () => localStlEntryPlan({ boundSource: { source: source() }, workflowSettings, revision: 'revision-2' }),
    (error) => error.code === 'STL_SOURCE_STALE',
  );
});

test('Preview notes explain preserved openings, faceted spots and measured deviations', () => {
  const report = {
      bodies: [
        { method: 'Automatisch', stage: 'advanced' },
        { method: 'Originalfacetten', stage: 'exact' },
        { method: 'Originalfacetten', stage: 'exact' },
      ],
      deviation: { sampled_max_mm: 0.12 },
      options: { tolerance: 0.15 },
      repairs: {
        admission: {
          openings: { before: 2, after: 2, bridged: false },
          topology: { before: { openings: 2 }, after: { openings: 2 } },
        },
      },
    },
    notice = conversionPreviewNotice(report, { distances_mm: [0.2, 0.01, 0.09] });
  assert.match(notice, /2 gewollte oder belegte Öffnungen bleiben in der Vorschau erhalten\./);
  assert.match(notice, /2 problematische Stellen bleiben facettiert/);
  assert.match(notice, /2 deutliche Abweichungsstellen in der Ansicht „Abweichung“ markiert\./);
  assert.match(notice, /Größte geprüfte Abweichung 0\.120000 mm\./);
  assert.match(
    conversionPreviewNotice({
      ...report,
      repairs: { admission: { openings: { before: 2, after: 0, bridged: true } } },
    }),
    /Eine gewollte Öffnung wurde überbrückt; die Reparatur ist nicht freigegeben\./,
  );
});
