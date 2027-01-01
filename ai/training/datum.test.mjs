import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { datumStep, measureDatum } from './datum-geometry.mjs';
import { exampleStep } from './survey-geometry.mjs';
import { inspectDatum } from './datum.mjs';
const kernel = await loadCadKernel({ print() {}, printErr() {} });
const samples = JSON.parse(readFileSync(new URL('./datum.json', import.meta.url)));
const bytes = samples.map((p) => datumStep(kernel, p));
const near = (x, y) => assert.ok(Math.abs(x - y) < 0.00015, x + ' ≠ ' + y);
test('Der Plattenbezug folgt der lokalen Geometrie, auch bei gedrehtem STEP-Einzelteil', () => {
  for (const [i, spec] of samples.entries()) {
    const before = bytes[i].slice(),
      p = measureDatum(kernel, bytes[i]);
    assert.deepEqual(bytes[i], before);
    if (i === 5) {
      assert.equal(p.ambiguous, true);
      continue;
    }
    assert.deepEqual(p.size, spec.size);
    assert.deepEqual(p.origin, spec.offset);
    assert.equal(p.holes.length, spec.holes.length);
    for (const [x, y, d, tilt, azimuth] of spec.holes) {
      const h = p.holes.find((h) => h.x === x && h.y === y);
      assert.equal(h.diameter, d);
      near(h.angle, tilt);
      const rad = Math.PI / 180,
        t = spec.size[2];
      near(h.length, t / Math.cos(tilt * rad));
      near(h.exit[0], x + t * Math.tan(tilt * rad) * Math.cos(azimuth * rad));
      near(h.exit[1], y + t * Math.tan(tilt * rad) * Math.sin(azimuth * rad));
      near(h.exit[2], 0);
      near(h.entry[2], t);
    }
  }
});
test('Bei einer gekippten Platte bleibt der senkrechte Durchgang bei 0°', () => {
  const p = measureDatum(kernel, bytes[2]);
  near(p.holes[0].angle, 0);
  assert.notEqual(p.axes[2][2], 1);
});
test('Ablehnung bei Sackloch, Mehrkörper oder Neigung über 60°', () => {
  const sample = { size: [125, 60, 8], min: [0, 0, 0], holes: [[40, 25, 8, 'top', 4]] };
  for (const spec of [sample, { ...sample, extra: true }])
    assert.throws(() => measureDatum(kernel, exampleStep(kernel, spec)));
  assert.throws(() => measureDatum(kernel, datumStep(kernel, { ...samples[0], holes: [[30, 30, 6, 64, 0]] })));
});
async function run(i, first, ref, next, text = 'Welchen Winkel hat das Loch?') {
  const responses = [first, ref, next];
  return inspectDatum(kernel, { bytes: bytes[i], text }, async () => JSON.stringify(responses.shift()));
}
test('Modell muss Plane und Ziel treffen. Bei gleicher X-Lage und Quadrat nachfragen.', async () => {
  const id = (i) => measureDatum(kernel, bytes[i]).rows[0][1];
  const q = await run(0, ['tilt', 'only'], ['face', id(0)], ['axis', 'A']);
  assert.equal(q.trace.length, 3);
  near(q.values.hole.angle, 30);
  assert.equal((await run(0, ['tilt', 'only'], ['face', '?'], ['axis', 'A'])).kind, 'Abgelehnt');
  assert.equal((await run(0, ['tilt', 'only'], ['face', id(0)], ['axis', 'B'])).kind, 'Abgelehnt');
  assert.equal((await run(3, ['tilt', 'left'], ['face', id(3)], ['ask'])).kind, 'Rückfrage');
  assert.equal((await run(5, ['frame'], ['ask'])).kind, 'Rückfrage');
  assert.equal((await run(4, ['points', 'only'], ['face', id(4)], ['none'])).kind, 'Stopp');
  assert.equal((await run(0, ['frame'], ['face', id(0)], null, 'Langloch fräsen')).kind, 'Abgelehnt');
});
