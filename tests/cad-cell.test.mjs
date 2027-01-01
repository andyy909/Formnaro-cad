import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';

function controller() {
  const native = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
  const adapter = {
    postMessage: (data) => native.postMessage(data),
    terminate: () => native.terminate(),
  };
  native.on('message', (data) => adapter.onmessage?.({ data }));
  native.on('error', (error) => adapter.onerror?.(error));
  return createCadController({ createWorker: () => adapter });
}

const runtime = () => ({ signal: new AbortController().signal, createController: controller });

import { openFnpack } from '../backend/fnpack.cjs';
import { planJointPath } from '../src/cad-joint-path.js';
import { cellTasks, cellTraining, calibrateCell, runCell } from '../src/cad-lab-cell.js';
import { cellBudget, cellRound, resetCellRound } from '../src/cad-lab-cell-budget.js';
import { studioPlan } from '../src/cad-lab-studio.js';
import { setupArm } from '../src/cad-lab-spatial-arm.js';
test('Zelle · Rundenbudget profilweit, auch nach Fehler und Modellwechsel', async () => {
  const data = new Map(),
    storage = { getItem: (k) => data.get(k), setItem: (k, v) => data.set(k, v) };
  const budget = (model, run = model, seed = 1) =>
    cellBudget({ storage, model, run, seed, price: { input: 1, output: 3 }, rate: { usdPerEur: 1 } });
  const charge = (b, usd = 0.01) => {
    b.before();
    b.after({ benchmarkModelRequests: 1, estimatedCostUSD: { max: usd } });
  };
  const first = budget('A'),
    second = budget('B');
  charge(first);
  assert.throws(() => charge(budget('A', '2')));
  assert.throws(() => charge(budget('B', '2', 2)));
  for (let i = 1; i < 4; i++) charge(first);
  for (let i = 0; i < 4; i++) charge(second);
  assert.throws(() => charge(second));
  assert.equal(cellRound(storage).used, 8);
  resetCellRound(storage);
  charge(budget('A'), 0.249);
  assert.throws(() => charge(budget('B')));
  resetCellRound(storage);
  const c = budget('A');
  c.before();
  c.after();
  assert.throws(() => charge(c));
  const { limits } = await studioPlan('motionCell');
  assert.deepEqual([limits.version, limits.maxModelRequests, limits.requests], [27, 4, 4]);
  await assert.rejects(studioPlan('motionCell', { attempts: 3 }));
  await assert.rejects(studioPlan('motionCell', { pathMode: 'manual' }));
});
test('Zelle · Stufen 3 bis 8 unabhängig kalibriert, Fehlgriff, Puffer, Takt und Rückweg', async () => {
  const [a, b] = cellTasks(),
    cad = controller();
  try {
    await setupArm(cad, b);
    const p = cad.snapshot(),
      save = cad.serialize();
    for (const t of [a, b, ...cellTraining(), ...cellTasks(2)]) {
      const ref = await calibrateCell(p, t);
      console.log(t.id, t.seed, ref.checked, ref.best);
      if (t.level === 8) {
        assert.equal(ref.checked, 0);
        continue;
      }
      assert.ok(ref.best, t.id);
      const r = await planJointPath(p, { ...t.spatial, transfers: ref.best.transfers });
      assert.equal(r.status, 'clear');
      assert.deepEqual(r.legs.at(-1).points.at(-1), Array(6).fill(0));
      assert.ok(r.legs.every((l) => l.lowerBound >= 5));
    }
    const go = (t, ...transfers) => planJointPath(p, { ...t.spatial, transfers });
    assert.equal((await go(a, 'W>T@N')).status, 'envelopeBlocked');
    assert.equal((await go(b, 'X>B@U')).status, 'occupied');
    assert.equal((await go(b, 'Z>P@L')).status, 'grip');
    assert.equal((await go(b, 'Z>P@R', 'Y>C@L', 'X>B@N', 'Z>A@N')).status, 'timeLimit');
    const obstacle = structuredClone(a);
    obstacle.spatial.zones.push({ center: [-100, 875, 1060], size: [16, 16, 16] });
    const fail = await go(obstacle, 'W>T@R');
    assert.equal(fail.status, 'envelopeBlocked');
    assert.ok(fail.pair.includes('Teil W'));
    await assert.rejects(planJointPath(p, { ...b.spatial, transfers: ['Z>P@D'] }, AbortSignal.abort()), {
      name: 'AbortError',
    });
    assert.equal(cad.serialize(), save);
  } finally {
    cad.dispose();
  }
});
import { r6CellAtBase, r6HeightOffset } from '../src/cad-teach-spatial.js';
test('Zelle · echte R6-Baugruppe, inverse Zielpose mit Drehung', async () => {
  const h = await openFnpack('packaging/examples/atlas-r6.fnpack');
  const p = h.index.project;
  await h.close();
  const a = cellTasks()[0];
  assert.equal(r6HeightOffset(p), -205);
  const r = await planJointPath(p, { ...r6CellAtBase(p, a.spatial), transfers: ['W>T@R'] });
  assert.equal(r.status, 'clear');
  const target = {
    axis: 'A6',
    home: [875, 100, 855],
    position: [-100, 875, 855],
    rotation: [0, 0, 90],
    seed: [85, 0, 0, 0, 0, 0],
  };
  const t = await planJointPath(p, { axes: a.spatial.axes, toolTarget: target, obstacles: [] });
  assert.equal(t.status, 'pose');
  assert.equal(t.pathChecked, false);
  assert.ok(Math.hypot(...t.position.map((x, i) => x - target.position[i])) < 0.002);
});
test('Zelle · eine Werkzeugabfrage, unveränderliche Vorgaben und finale Wertung', async () => {
  const task = cellTasks()[0];
  let count = 0;
  const r = await runCell(task, {
    ...runtime(),
    generate: async ({ scene }) => {
      assert.ok(!JSON.stringify(scene).includes('best'));
      if (!count++)
        return {
          revision: scene.revision,
          analysis: [{ engine: 'app', kind: 'planJointPath', options: { transfers: ['W>T@N'] } }],
        };
      assert.equal(scene.feedback.status, 'envelopeBlocked');
      return { message: 'W>T@R' };
    },
  });
  assert.equal(count, 2);
  assert.equal(r.input.executed.status, 'clear');
  assert.equal(r.cellAssessment.corrected, true);
  const f = await runCell(task, { ...runtime(), generate: async () => ({ message: 'W>T@N' }) });
  assert.ok(!f.checks[0].passed);
});

import { expertCells, searchShifts } from '../src/cad-lab-cell-expert.js';
test('Expertenzelle · beide Varianten, unabhängige Zeitrechnung und keine Referenz im Auftrag', async () => {
  for (const seed of [1, 2]) {
    const { limits, ladders } = await studioPlan('motionCell', { area: 'shift', seed });
    assert.equal(limits.version, 28);
    assert.equal(limits.maxModelRequests, 4);
    const tasks = [...ladders.values()].flatMap((l) => l.tasks);
    assert.deepEqual(
      tasks.map((t) => t.level),
      [9, 10],
    );
    for (const t of tasks) {
      const stats = searchShifts(t);
      assert.deepEqual(
        [stats.complete, stats.within],
        t.level === 9 ? [1020, seed === 1 ? 52 : 62] : [3532, seed === 1 ? 2 : 4],
      );
      assert.ok(stats.deadEnds > 0);
      let count = 0;
      const result = await runCell(t, {
        ...runtime(),
        generate: async ({ scene, prompt }) => {
          assert.ok(!JSON.stringify({ scene, prompt }).includes(stats.best.join(' ')));
          assert.ok(!scene.finalists && !scene.best);
          if (!count++)
            return {
              revision: scene.revision,
              analysis: [{ kind: 'planJointPath', engine: 'app', options: { transfers: stats.best } }],
            };
          assert.equal(scene.feedback.status, 'clear');
          assert.ok(!scene.feedback.legs);
          return { message: stats.best.join(' ') };
        },
      });
      assert.equal(count, 2);
      assert.ok(result.checks.every((c) => c.passed));
      const r = result.input.executed;
      assert.ok(Math.abs(r.seconds - stats.fastest) < 1e-8);
      assert.equal(r.completed, t.maxMoves);
      assert.equal(r.legs.length, 2 * t.maxMoves + 1);
      assert.ok(r.legs.every((l) => l.lowerBound >= 5));
      assert.ok(r.legs.some((l) => l.wait > 0));
    }
  }
  await assert.rejects(studioPlan('motionCell', { area: 'shift', seed: 3 }));
  const single = await studioPlan('motionCell', { area: 'cell-shift-10' });
  assert.equal(single.limits.maxModelRequests, 2);
  assert.equal(single.ladders.size, 1);
});
test('Expertenzelle · Pflichtstation, Zeitfenster, Umgreifen und Zeit einschließlich Rückkehr', async () => {
  const cad = controller(),
    t = expertCells()[1],
    steps = searchShifts(t).best;
  try {
    await setupArm(cad, t);
    const p = cad.snapshot(),
      save = cad.serialize();
    const go = (transfers, opt = t.spatial) => planJointPath(p, { ...opt, transfers });
    assert.equal((await go(['X>M@N'])).status, 'sequence');
    assert.equal((await go(['Z>M@N', 'Z>K@N'])).status, 'regrip');
    assert.equal((await go(['X>H@N', 'Y>H@N'])).status, 'occupied');
    assert.equal((await go(['Z>M@N', 'Y>K@R', 'W>H@D', 'Y>H@U'])).status, 'occupied');
    const short = structuredClone(t.spatial);
    Object.assign(short.cell.parts.Z.work[0], { min: 0, max: 1 });
    assert.equal((await go(steps, short)).status, 'expired');
    const time = await go(steps, { ...t.spatial, maxSeconds: 104 });
    assert.equal(time.status, 'timeLimit');
    assert.equal(time.legs.at(-1).action, 'Rückkehr');
    assert.equal((await go(steps, { ...t.spatial, maxSeconds: time.seconds })).status, 'clear');
    assert.equal(cad.serialize(), save);
  } finally {
    cad.dispose();
  }
});
