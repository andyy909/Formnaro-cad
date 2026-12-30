import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadWorkerRuntime } from '../src/cad-worker-runtime.js';
import { createCadController } from '../src/cad-controller.js';
import { designTasks, runDesign } from '../src/cad-lab-design.js';

function controller(kernel) {
  function createWorker() {
    const worker = {};
    const runtime = createCadWorkerRuntime({
      createKernel: async () => kernel,
      postMessage: (data) => queueMicrotask(() => worker.onmessage?.({ data })),
    });
    worker.postMessage = (data) => runtime.receive(structuredClone(data));
    worker.terminate = () => runtime.dispose();
    return worker;
  }
  return createCadController({ createWorker });
}

const tasks = designTasks(1, 'precise');
test('Gleiche Saat erzeugt dieselben Maße und eindeutige Aufgaben', () => {
  assert.equal(new Set(tasks.map((t) => t.id)).size, 28);
  assert.deepEqual(designTasks(1, 'precise'), tasks);
  const variants = designTasks(2, 'precise');
  for (const brief of ['user', 'goal']) {
    const other = designTasks(1, brief);
    tasks.forEach((task, i) => {
      assert.deepEqual(task.parts, other[i].parts);
      assert.notEqual(task.prompt, other[i].prompt);
      assert.notDeepEqual(task.parts, variants[i].parts);
    });
  }
});
test('Native Referenzläufe einschließlich Parameterprobe und intaktem Werkstück', async (t) => {
  const kernel = await loadCadKernel({ print: () => {}, printErr: () => {} });

  const runtime = { signal: new AbortController().signal, createController: () => controller(kernel) };
  for (const task of tasks) {
    await t.test(task.label, async () => {
      const { checks } = await runDesign(task, runtime);
      assert.deepEqual(
        checks.filter((c) => !c.passed),
        [],
      );
      assert.ok(checks.some((c) => c.label.includes('Abweichendes Material')));
      if (task.parameter) assert.ok(checks.some((c) => c.label.startsWith('Probe ')));
    });
  }
  await t.test('Gleiches Volumen bei verschobenem Lochbild reicht nicht aus', async () => {
    const task = structuredClone(tasks.find((t) => t.id === 'design-offset'));
    task.start[2].pos[0] = 18;
    const { checks } = await runDesign({ ...task, repair: null }, runtime);
    assert.ok(checks.some((c) => c.label.startsWith('Materialvolumen') && c.passed));
    assert.ok(checks.some((c) => c.label.startsWith('Abweichendes Material') && !c.passed));
  });
  await t.test('Einmalig korrekte Maße ohne Abhängigkeit fallen bei der Probe durch', async () => {
    const task = structuredClone(tasks.find((t) => t.id === 'design-pitch'));
    task.parameter.fields[1][2] = String(task.parameter.end / 2);
    const { checks } = await runDesign(task, runtime);
    assert.ok(checks.some((c) => c.label.startsWith('Abweichendes Material') && c.passed));
    assert.ok(checks.some((c) => c.label.startsWith('Probe ') && !c.passed));
  });
  await t.test('Leere Freigabe und vorschneller Eingriff in ein korrektes Teil scheitern', async () => {
    const task = tasks.find((t) => t.repair === null);
    for (const generate of [
      async () => ({ message: 'Keine Ahnung' }),
      async ({ scene }) => ({ revision: scene.revision, commands: [{ op: 'create', type: 'box', size: [1, 1, 1] }] }),
    ]) {
      const { checks } = await runDesign(task, { ...runtime, generate });
      assert.ok(checks.some((c) => !c.passed));
    }
  });
});
