import test from 'node:test';
import assert from 'node:assert/strict';
import { controller, runtime } from './fixtures/lab-runtime.mjs';
import { engineeringTasks, runEngineering } from '../src/cad-lab-engineering.js';
import { assemblyCommands, assemblyTasks } from '../src/cad-lab-assemblies.js';
const tasks = [...engineeringTasks(3, 'goal'), ...assemblyTasks(3, 'goal')];
for (const task of tasks) {
  test(task.label, async () => {
    const { checks, input } = await runEngineering(task, runtime());
    assert.deepEqual(input.prompts, [task.prompt]);
    assert.deepEqual(checks.filter(c => !c.passed), []);
    assert.ok(checks.at(-1).label.startsWith('Undo'));
    if (task.axes) {
      assert.equal(checks.filter(c => c.label.includes('Lage und Orientierung')).length, 5);
      const distances = checks.filter(c => c.label.includes('2 mm Spiel'));
      assert.equal(distances.length, task.axes.length * 5);
      assert.ok(distances.every(c => Number.isFinite(c.actual) && c.actual >= 1.99));
    }
  });
}

test('Variante und Hilfestufe wirken reproduzierbar auf alle Aufträge', () => {
  assert.equal(new Set(tasks.map(task => task.id)).size, 16);
  assert.deepEqual([...engineeringTasks(3, 'goal'), ...assemblyTasks(3, 'goal')], tasks);
  const larger = [...engineeringTasks(4, 'goal'), ...assemblyTasks(4, 'goal')];
  const precise = [...engineeringTasks(3, 'precise'), ...assemblyTasks(3, 'precise')];
  tasks.forEach((task, i) => {
    assert.notEqual(task.prompt, larger[i].prompt);
    assert.ok(precise[i].prompt.startsWith(task.prompt));
  });
});

async function answer(task, respond) {
  let cad;
  const { checks } = await runEngineering(task, {
    ...runtime(), createController: () => (cad = controller()),
    generate: async () => ({ revision: cad.revision(), commands: respond(cad.snapshot().nodes) }),
  });
  assert.equal(checks.at(-1).passed, true);
  assert.ok(checks.at(-1).label.startsWith('Undo'));
  return checks.filter(c => !c.passed).map(c => c.label);
}

test('Versetzter Drehpunkt scheitert trotz korrekter Gelenkart, Grenzen und Winkel', async () => {
  const task = tasks.find(t => t.id === 'motion-swing');
  const [{ min, max, value }] = task.axes;
  const failures = await answer(task, ([base, arm]) => [
    { op: 'joint', action: 'create', joint: {
      id: 'pivot', kind: 'revolute', parentId: base.id, childId: arm.id,
      origin: [6, 0, 8], axis: [0, 0, 1], limits: { min, max },
    } },
    { op: 'joint', action: 'move', values: [{ jointId: 'pivot', value }] },
  ]);
  assert.equal(failures.filter(label => label.includes('Lage und Orientierung')).length, 5);
});

test('Alternativer Adapter mit runder Öffnung besteht, blockierter Zugang scheitert', async () => {
  const task = tasks.find(t => t.id === 'free-adapter');
  const h = task.design.size[2];
  const adapter = (diameter) => [
    { op: 'create', type: 'box', as: 'body', size: [64, 26, h], pos: [0, 0, h / 2], solid: true },
    ...[-25, 0, 25].map((x, i) => {
      const d = x === 0 ? diameter : 5;
      return { op: 'create', type: 'cylinder', as: 'cut' + i, size: [d, d, h + 2], pos: [x, 0, h / 2], solid: false };
    }),
    { op: 'group', targets: ['$body', '$cut0', '$cut1', '$cut2'], name: 'Runder Zugang' },
  ];
  assert.deepEqual(await answer(task, () => adapter(22)), []);
  assert.deepEqual(await answer(task, () => adapter(20)), ['Freiraum Ø22 bei (0,0,0)']);
});


test('Freie Baugruppe · echte Alternativform zulässig, fehlende Bohrung und falscher Drehpunkt fallen auf', async () => {
  const task = assemblyTasks(1, 'user')[2];
  const make = () => assemblyCommands(task.assembly);
  const alternative = make();
  alternative[0].size[0] -= 2;
  assert.deepEqual(await answer(task, () => alternative), []);
  const faulty = make();
  faulty.find(c => c.as === 'cut2_2').pos[0] += 1;
  faulty.at(-1).joint.origin = [0, 0, 14];
  const failures = await answer(task, () => faulty);
  assert.ok(failures.some(x => x.includes('Bohrung und Wand')));
  assert.ok(failures.some(x => x.includes('Lage und Orientierung')));
});

test('Greiferträger · keine freie Achse, alle Paare in elf Stellungen', async () => {
  const task = assemblyTasks(1, 'user')[3];
  const { checks } = await runEngineering(task, runtime());
  assert.deepEqual(checks.filter(c => !c.passed), []);
  assert.equal(checks.filter(c => c.label.includes('Mindestabstand') && c.actual >= 1.99).length, 11);
  const failures = await answer(task, () => assemblyCommands(task.assembly).slice(0, -1));
  assert.ok(failures.some(x => x.includes('Gelenkkette')));
});

import { planarCommands, planarTasks, sweptGap } from '../src/cad-lab-planar.js';

for (const task of planarTasks()) {
  test('Ebene Mechanismen · ' + task.label, async () => {
    const { checks } = await runEngineering(task, runtime());
    assert.deepEqual(checks.filter(c => !c.passed), []);
    const sweeps = checks.filter(c => c.label.startsWith('Abstand ·'));
    assert.equal(sweeps.length, (task.planar.setup.length - 1) * 2 + (task.planar.sequential ? 5 : 1));
    assert.ok(sweeps.every(c => c.actual.lowerBound >= 0.99));
  });
}

test('Engstelle zwischen Stützstellen erkannt, unklare Intervalle sind kein Erfolg', async () => {
  const { signal } = runtime();
  assert.equal((await sweptGap(t => 1000 * Math.abs(t - 0.291), 1000, signal)).status, 'collision');
  assert.equal((await sweptGap(() => 1, 2000, signal)).status, 'unresolved');
});

test('Drehpunkt bleibt frei, Kollision auf dem Weg trotz freier Endlagen wird erkannt', async () => {
  const task = planarTasks()[3];
  const failures = await answer(task, ([base]) => planarCommands(task.planar, base.id, [4, 3]));
  assert.ok(failures.includes('Abstand · Rechts zu Pfosten 3'));
  assert.ok(!failures.some(l => l.includes('Zielfenster')));
  const gate = planarTasks()[0];
  assert.deepEqual(await answer(gate, ([base]) => planarCommands(gate.planar, base.id, [1, 2])), []);
});
