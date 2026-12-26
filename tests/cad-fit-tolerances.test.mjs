import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4 } from 'three';
import { inspectTolerances } from '../src/cad-fit-tolerances.js';
import { inspectFit } from '../src/cad-mechanical-fit.js';
import { createCadJoint } from '../src/cad-joints-data.js';

const tr = (x = 0, z = 0) => new Matrix4().makeTranslation(x, 0, z).toArray();
const part = (id, type, size, params = {}, transform = tr()) => ({
  id,
  name: id,
  kind: 'cad',
  source: 'native',
  solid: true,
  recipe: { type, size, params },
  transform,
});
const cylinders = (d = 20.2, t) => ({
  nodes: [part('s', 'cylinder', [20, 20, 30]), part('b', 'tube', [30, 30, 18], { wall: (30 - d) / 2 }, t)],
  folders: [],
  layers: [],
});
const screw = (changes = {}) => ({
  nodes: ['external', 'nut'].map((kind, i) =>
    part(i ? 'b' : 's', 'thread', [16, 16, 16], {
      kind,
      diameter: 16,
      pitch: 4,
      profile: 'trapezoid',
      length: i ? 16 : 64,
      clearance: i ? 0.15 : 0,
      leadIn: 0.4,
      ...(i ? changes : {}),
    }),
  ),
  folders: [],
  layers: [],
});
const options = { leftId: 's', rightId: 'b', shaftLower: 0, shaftUpper: 0, boreLower: 0, boreUpper: 0 };
const inspect = (p, o = {}, ...args) => inspectTolerances(p, { ...options, ...o }, ...args);
const close = (x, y) => assert(Number.isFinite(x) && Math.abs(x - y) < 1e-8, 'expected ' + y + ', got ' + x);

test('Signed diameter limits use the physical shaft and bore in either selection order', async () => {
  for (const [leftId, rightId] of [
    ['s', 'b'],
    ['b', 's'],
  ]) {
    const r = await inspect(cylinders(), {
      leftId,
      rightId,
      shaftLower: -0.02,
      shaftUpper: 0.03,
      boreLower: -0.01,
      boreUpper: 0.02,
      offsetDeviation: 0.01,
      minimumDistance: 0.02,
      maxClearance: 0.16,
    });
    assert.equal(r.passed, true);
    assert.equal(r.classification, 'clearance');
    close(r.shaft.minDiameter, 19.98);
    close(r.shaft.maxDiameter, 20.03);
    close(r.bore.minDiameter, 20.19);
    close(r.bore.maxDiameter, 20.22);
    close(r.minDiametralClearance, 0.16);
    close(r.maxDiametralClearance, 0.24);
    close(r.minRadialClearance, 0.07);
    close(r.maxRadialClearance, 0.13);
    close(r.lowerReserve, 0.05);
    close(r.upperReserve, 0.03);
    close(r.toleranceReserve, 0.03);
    assert.match(r.summary, /Reserve 0,03 mm/);
  }
});

test('Dimension classes, boundary contact and functional clearance limits are independent', async () => {
  for (const [o, classification, passed] of [
    [{}, 'line-to-line', true],
    [{ allowContact: false }, 'line-to-line', false],
    [{ boreUpper: 0.03 }, 'clearance', true],
    [{ boreLower: -0.01, boreUpper: 0.02 }, 'transition', false],
    [{ shaftUpper: 0.03 }, 'interference', false],
    [{ shaftLower: 0.02, shaftUpper: 0.03 }, 'interference', false],
    [{ boreUpper: 0.2, maxClearance: 0.09 }, 'clearance', false],
    [{ boreUpper: 0.2, minimumDistance: 0.01 }, 'clearance', false],
  ]) {
    const r = await inspect(cylinders(20), o);
    assert.equal(r.classification, classification);
    assert.equal(r.passed, passed);
  }
});

test('Unilateral tolerances can exclude nominal contact and the actual offset consumes clearance once', async () => {
  const r = await inspect(cylinders(20, tr(0.02)), { boreLower: 0.06, boreUpper: 0.08, allowContact: false });
  assert.equal(r.nominal.passed, false);
  assert.equal(r.passed, true);
  close(r.minRadialClearance, 0.01);
  close(r.maxRadialClearance, 0.06);
});

test('Angular uncertainty pivots at the start of engagement and includes elliptic projection', async () => {
  const r = await inspect(cylinders(20.2, tr(0.005)), { offsetDeviation: 0.01, angleDeviation: 0.3 });
  const a = Math.PI / 600;
  close(r.minRadialClearance, 10.1 - 10 / Math.cos(a) - 0.015 - 18 * Math.tan(a));
  close(r.maxRadialClearance, 0.1 + 0.015 + 18 * Math.tan(a));
  assert.equal(r.passed, false);
  assert.equal(r.classification, 'clearance');
  assert(r.toleranceReserve < 0);
});

test('Thread phase and per-pitch drift consume radial flank clearance, with a physical cap', async () => {
  const r = await inspect(screw(), { phaseDeviation: 0.01, pitchDeviation: 0.005, shaftUpper: 0.02, boreUpper: 0.04 });
  const drift = (0.005 * 15.2) / 4,
    erosion = (0.01 + drift) / Math.tan(Math.PI / 12);
  close(r.bore.nominalDiameter, 16.3);
  close(r.thread.pitchDrift, drift);
  close(r.minRadialClearance, 0.15 - erosion - 0.01);
  close(r.maxRadialClearance, 0.15 + erosion + 0.02);
  assert.equal(r.passed, true);
  const bad = await inspect(screw(), { phaseDeviation: 4 });
  assert.equal(bad.passed, false);
  close(bad.minRadialClearance, 0.15 - 2);
  close(bad.maxRadialClearance, 0.15 + 2);
  assert.equal((await inspect(screw(), { pitchDeviation: 0.015 })).passed, false);
});

test('Eccentricity modifies helix azimuth and excessive clearance can lose radial engagement', async () => {
  const r = await inspect(screw(), { offsetDeviation: 0.02 });
  assert(r.thread.azimuthShift > 0);
  assert(r.minRadialClearance < 0.13);
  const lost = await inspect(screw(), { boreUpper: 3.8 });
  assert(lost.minRadialClearance > 0);
  assert.equal(lost.passed, false);
  assert(lost.issues.some((i) => i.code === 'engagement'));
  assert.equal((await inspect(screw(), { offsetDeviation: 6 })).passed, null);
});

test('Flank envelope contains displaced two-start left-hand profiles at both diameter limits', async () => {
  const p = screw();
  for (const n of p.nodes) Object.assign(n.recipe.params, { hand: 'left', starts: 2 });
  p.nodes[0].recipe.params.clearance = 0.04;
  const r = await inspect(p, {
    shaftLower: -0.02,
    shaftUpper: 0.03,
    boreLower: -0.01,
    boreUpper: 0.02,
    phaseDeviation: 0.01,
  });
  assert.equal(r.passed, true);
  for (const delta of [-0.01, 0, 0.01]) {
    for (const [s, b] of [
      [0.03, -0.01],
      [-0.02, 0.02],
    ]) {
      const actual = structuredClone(p);
      actual.nodes[0].recipe.params.clearance -= s / 2;
      actual.nodes[1].recipe.params.clearance += b / 2;
      actual.nodes[1].transform = tr(0, delta);
      const gap = await inspectFit(actual, { leftId: 's', rightId: 'b' });
      assert(gap.minimumRadialClearance >= r.minRadialClearance - 1e-8);
      assert(gap.maximumRadialClearance <= r.maxRadialClearance + 1e-8);
    }
  }
});

test('Incompatible and unknown nominal sources are never certified by diameter alone', async () => {
  const imported = cylinders();
  imported.nodes[1].source = 'step';
  const r = await inspect(imported);
  assert.equal(r.passed, null);
  assert.equal(r.classification, 'unknown');
  assert.equal(r.toleranceReserve, null);
  assert.equal((await inspect(screw({ hand: 'left' }))).passed, false);
  assert.equal((await inspect(cylinders(20.2, tr(0, 30)))).passed, false);
  const tilt = new Matrix4().makeRotationY(0.00001).toArray();
  assert.equal((await inspect(cylinders(20.2, tilt))).passed, null);
});

test('Joint positions change the evaluated engagement without editing the model', async () => {
  const p = cylinders();
  p.joints = createCadJoint(p, {
    kind: 'prismatic',
    parentId: 's',
    childId: 'b',
    origin: [0, 0, 0],
    id: 'slide',
    limits: { min: -20, max: 20 },
  });
  const before = structuredClone(p);
  const values = [{ jointId: 'slide', value: 20 }];
  const r = await inspect(p, { values, angleDeviation: 0.3 });
  close(r.nominal.effectiveOverlap, 4);
  close(r.alignment.runout, 4 * Math.tan(Math.PI / 600));
  assert.equal(r.passed, true);
  assert.deepEqual(p, before);
});

test('Optional BRep verification is restricted to the nominal pose and failures remain visible', async () => {
  assert.equal((await inspect(cylinders(), { exact: true })).passed, null);
  const result = await inspect(cylinders(), { exact: true, shaftUpper: 0.02 }, async (o) => {
    assert.equal(o.leftId, 's');
    assert(!Object.hasOwn(o, 'shaftUpper'));
    return { method: 'native-brep', passed: false, intersects: true };
  });
  assert.equal(result.passed, false);
  assert.equal(result.nominal.verification.intersects, true);
});

test('Incomplete, reversed or impossible limits and unsupported inputs are rejected', async () => {
  for (const o of [
    { shaftLower: undefined },
    { shaftLower: 1 },
    { boreUpper: -1 },
    { boreLower: -21 },
    { shaftLower: NaN },
    { angleDeviation: 90 },
    { offsetDeviation: -0.1 },
    { maxClearance: 0.01, minimumDistance: 0.02 },
    { pitchDeviation: 0.001 },
    { shaftTolerance: 0.01 },
    { exact: 1 },
  ])
    await assert.rejects(inspect(cylinders(), o), { code: 'MECHANICAL_QUERY_INVALID' });
  for (const o of [{ pitchDeviation: 4 }, { shaftLower: -12 }])
    await assert.rejects(inspect(screw(), o), { code: 'MECHANICAL_QUERY_INVALID' });
  await assert.rejects(inspect(cylinders(), {}, undefined, AbortSignal.abort()), { code: 'ABORTED' });
});
