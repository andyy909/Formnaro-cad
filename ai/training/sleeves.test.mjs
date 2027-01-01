import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { verifySleeve } from './sleeve-geometry.mjs';

test('Distanzhülse aus Wandstärke und Innenmaß ergibt denselben offenen Körper', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  for (const [outer, inner, length] of [
    [22, 18, 35],
    [60, 4, 80],
    [12, 10, 5],
  ]) {
    const base = { op: 'sleeve', outer, length };
    const a = verifySleeve(oc, { ...base, inner }),
      b = verifySleeve(oc, { ...base, wall: (outer - inner) / 2 });
    assert.ok(a.valid && a.through && a.profile);
    assert.deepEqual(a, b);
    assert.ok(Math.abs(a.volume - (Math.PI * (outer - inner) * (outer + inner) * length) / 4) < 0.001);
  }
  for (const spec of [
    { inner: 22 },
    { inner: 14, wall: 4 },
    { inner: 21 },
    { inner: 2 },
    { wall: 0 },
    { wall: -1 },
    { wall: 2.5 },
    { length: 81, inner: 4 },
    { inner: '12' },
    {},
  ])
    assert.equal(verifySleeve(oc, { op: 'sleeve', outer: 22, length: 35, ...spec }).valid, false);
});
