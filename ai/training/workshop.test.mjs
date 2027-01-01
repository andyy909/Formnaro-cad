import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { exercise } from './workshop.mjs';
const { examples } = JSON.parse(readFileSync(new URL('./workshop.json', import.meta.url)));
const oc = await loadCadKernel({ print() {}, printErr() {} });
const run = (n, cmd, text) => exercise(oc, { ...examples[n - 1], cmd, text: text ?? examples[n - 1].text });
const near = (x, y) => assert.ok(Math.abs(x - y) < 0.001);

test('Szenenübung lehnt falsche Richtung, zusätzliche Maße, falsche Szene und Verneinung ab', () => {
  for (const args of [
    [17, ['right', 6, 18, 10]],
    [17, ['left', 6, 18, 11]],
    [14, ['blind', 8, 6]],
    [28, ['center', 8], 'Bitte nicht bohren, Ø8.'],
    [5, ['sleeve', 25.4, 1.2, 4]],
    [28, ['center', 8], 'Ø8 or Ø10'],
  ])
    assert.throws(() => run(...args));
});
test('Maßkonflikt, Antwort und STEP-Rückweg', () => {
  const { wallPair } = run(1, ['askBore', 28, 32]);
  const r = exercise(oc, { scene: 'gap', cmd: ['wall', 3], wallPair, text: 'Wand 3' });
  assert.equal(r.values.inner, 22);
  assert.deepEqual(run(2, ['checkWall', 28, 18, 3, 32]).values, { inside: 22, wall: 5 });
  near(run(5, ['sleeveCm', 25.4, 1.2, 4]).values.measured, 23);
  const step = run(53, ['step']).values;
  assert.equal(step.step, true);
  near(step.volume, 2560 * Math.PI);
});
test('Weltbezug, Mindeststeg und unterschiedliche Verankerung', () => {
  assert.deepEqual(run(12, ['local', 30, 15, 6, 4]).values, { axis: [85, 50], z: 11 });
  assert.equal(run(15, ['through', 8, 4, 30]).kind, 'Stopp');
  assert.equal(run(15, ['through', 8, 5, 30], 'Durchgang Ø8 an X5 Y30.').values.web, 1);
  assert.equal(run(17, ['left', 6, 18, 10]).values.x, 28);
  assert.equal(run(18, ['right', 6, 18, 10]).values.x, 112);
  assert.deepEqual(run(19, ['keepBottom', 4]).values, { low: 4, high: 14 });
  assert.deepEqual(run(20, ['keepTop', 4]).values, { low: 0, high: 10 });
});
test('Langloch und zusätzliche Abträge', () => {
  near(run(25, ['slot', 30, 8]).values.removed, 8 * (176 + 16 * Math.PI));
  for (const [n, c, v] of [
    [26, ['recessTop', 12, 4], 108],
    [27, ['blind', 8, 11], 176],
    [28, ['center', 8], 224],
    [30, ['recessBottom', 10, 3], 56.25],
  ])
    near(run(n, c).values.removed, v * Math.PI);
});
test('Muster, Auswahl, Bewegung und veraltete Vorschau', () => {
  assert.deepEqual(run(36, ['secondRight', 9]).values.holes, [
    [10, 25, 6],
    [75, 25, 9],
    [140, 25, 6],
  ]);
  assert.deepEqual(
    run(37, ['longer', 4]).values.parts.map((p) => p.length),
    [25, 29],
  );
  assert.equal(run(38, ['longer', 4]).kind, 'Rückfrage');
  assert.deepEqual(run(44, ['advance', 18]).values, { x: 80, excess: 5 });
  assert.deepEqual(run(45, ['sweep', 0, 90]).values, { clear: true, collision: 45 });
  assert.deepEqual(run(46, ['localX', 5]).values.position, [20, 45, 0]);
  assert.equal(run(52, ['accept']).kind, 'Stopp');
});
