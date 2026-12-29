import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createProjectFiles } from '../backend/projects.cjs';
import { createCadController } from '../src/cad-controller.js';
import { projectTasks, runProject } from '../src/cad-lab-projects.js';

function createWorker() {
  const thread = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
  const adapter = {
    postMessage: (data) => thread.postMessage(data),
    terminate: () => thread.terminate(),
  };
  thread.on('message', (data) => adapter.onmessage?.({ data }));
  thread.on('error', (error) => adapter.onerror?.(error));
  return adapter;
}

function runtime(t) {
  const store = createProjectFiles({ directory: process.cwd(), exampleDirectory: 'packaging/examples' });
  t.after(() => store.close());
  return {
    signal: new AbortController().signal,
    desktop: { openProject: store.open, readGeometryBlock: store.readBlock },
    createController: (options) => createCadController({ createWorker, ...options }),
  };
}

test('Auftragsvarianten ändern Hilfestellung und Zielwerte reproduzierbar', () => {
  const tasks = projectTasks(7, 'precise');
  assert.equal(new Set(tasks.map((task) => task.id)).size, 4);
  assert.deepEqual(tasks, projectTasks(7, 'precise'));
  for (const [i, task] of tasks.entries()) {
    const user = projectTasks(7, 'user')[i];
    const goal = projectTasks(7, 'goal')[i];
    assert.deepEqual(task.values, goal.values);
    assert.deepEqual(task.values, user.values);
    assert.notDeepEqual(task.values, projectTasks(8, 'precise')[i].values);
    assert.equal(new Set([task.prompt, user.prompt, goal.prompt]).size, 3);
  }
});

for (const task of projectTasks(7, 'user')) {
  test(task.label + ' · echte Vorlage, native Bewegung und Undo', async (t) => {
    const { checks, input } = await runProject(task, runtime(t));
    assert.deepEqual(input.prompts, [task.prompt]);
    assert.ok(checks.length > task.values.length);
    assert.deepEqual(checks.filter((check) => !check.passed), []);
  });
}

test('Schraubstock · eine falsche Schlittenposition scheitert trotz gültiger Kopplung', async (t) => {
  const [task] = projectTasks(7, 'goal');
  const { checks } = await runProject(task, {
    ...runtime(t),
    generate: async ({ scene }) => {
      const slide = scene.joints.joints.find((joint) => joint.kind === 'prismatic');
      return {
        revision: scene.revision,
        commands: [{ op: 'joint', action: 'move', values: [{ jointId: slide.id, value: 1 }] }],
      };
    },
  });
  assert.equal(checks.find((check) => check.label.includes('link_moving'))?.passed, false);
  assert.equal(checks.find((check) => check.label.includes('link_spindle'))?.passed, false);
  assert.equal(checks.at(-1).passed, true);
});
