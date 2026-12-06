import test from 'node:test';
import assert from 'node:assert/strict';
import {
  identifyCadCylinderFaceAnchor,
  remapCadCylinderFaceAnchor,
} from '../src/cad-cylinder-face-anchor.js';

// Bounds are local to one retained unrounded cylinder. 2^-20 and 2^-19 are used
// on purpose: both are exact binary fractions, so the 1e-6 tolerance boundary
// below is decided by the module and not by floating-point rounding of the test.
const CYLINDER = { min: [-5, -5, 0], max: [5, 5, 10] };
const bounds = (min, max) => ({ min, max });
const unit = (v) => v[2] === 1 || v[2] === -1;
const bottom = (point = [0, 0, 0]) => ({ point, normal: [0, 0, -1] });
const top = (point = [0, 0, 10]) => ({ point, normal: [0, 0, 1] });

test('identifies both semantic end faces of an unrounded cylinder exactly once', () => {
  assert.equal(identifyCadCylinderFaceAnchor(bottom(), CYLINDER), 'cylinder-face-bottom');
  assert.equal(identifyCadCylinderFaceAnchor(top([3, 0, 10]), CYLINDER), 'cylinder-face-top');
  assert.equal(identifyCadCylinderFaceAnchor(top([0, -4.5, 10]), CYLINDER), 'cylinder-face-top');
});

test('identify returns null for a point on the lateral surface, mid-height or outside the axis', () => {
  // radial == radius is the lateral boundary, one tolerance below the radius.
  assert.equal(identifyCadCylinderFaceAnchor(top([5, 0, 10]), CYLINDER), null);
  // z in the middle of the cylinder matches neither end-face plane.
  assert.equal(identifyCadCylinderFaceAnchor({ point: [0, 0, 5], normal: [0, 0, 1] }, CYLINDER), null);
  // radial 6 exceeds the radius.
  assert.equal(identifyCadCylinderFaceAnchor(bottom([6, 0, 0]), CYLINDER), null);
});

test('remap translates only the signed end plane and keeps the radial anchor position', () => {
  const current = bounds([-5, -5, -3], [5, 5, 14]);
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor: bottom([2, -1, 0]), previousBounds: CYLINDER, currentBounds: current }), {
    point: [2, -1, -3],
    normal: [0, 0, -1],
  });
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: top([0, 3, 10]), previousBounds: CYLINDER, currentBounds: current }), {
    point: [0, 3, 14],
    normal: [0, 0, 1],
  });
});

test('remap normalises a non-unit but correctly signed normal and rejects the opposite sign', () => {
  const current = bounds([-5, -5, 0], [5, 5, 12]);
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: { point: [0, 0, 10], normal: [0, 0, 7] }, previousBounds: CYLINDER, currentBounds: current }).normal, [0, 0, 1]);
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: { point: [0, 0, 10], normal: [0, 0, -1] }, previousBounds: CYLINDER, currentBounds: current }), null);
  // 1e-4 lateral normal component is far outside the 1e-8 normal tolerance.
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: { point: [0, 0, 10], normal: [1e-4, 0, 1] }, previousBounds: CYLINDER, currentBounds: current }), null);
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: { point: [0, 0, 10], normal: [0, 0, 0] }, previousBounds: CYLINDER, currentBounds: current }), null);
});

test('remap accepts the anchor plane exactly on the tolerance and rejects 1.9e-6 beyond it', () => {
  const current = bounds([-5, -5, 0], [5, 5, 12]);
  const atTolerance = { point: [0, 0, 2 ** -20], normal: [0, 0, -1] };
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor: atTolerance, previousBounds: CYLINDER, currentBounds: current }).point, [0, 0, 0]);
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor: { point: [0, 0, 2 ** -19], normal: [0, 0, -1] }, previousBounds: CYLINDER, currentBounds: current }), null);
  // A negative offset of one tolerance is still accepted (absolute distance).
  assert.notEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor: { point: [0, 0, -(2 ** -20)], normal: [0, 0, -1] }, previousBounds: CYLINDER, currentBounds: current }), null);
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor: { point: [0, 0, 1e-5], normal: [0, 0, -1] }, previousBounds: CYLINDER, currentBounds: current }), null);
});

test('remap keeps radial anchors strictly inside both the old and the new radius', () => {
  const shrunk = bounds([-3, -3, 0], [3, 3, 10]);
  // radial 4 still fits the old radius 5 but not the shrunk radius 3.
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: top([4, 0, 10]), previousBounds: CYLINDER, currentBounds: shrunk }), null);
  const grown = bounds([-8, -8, 0], [8, 8, 10]);
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: top([4, 0, 10]), previousBounds: CYLINDER, currentBounds: grown }).point, [4, 0, 10]);
  // Inside the tolerance band the anchor counts as the rim and is rejected;
  // clearly inside the radius it is accepted.
  const edgeBand = { point: [5 - 1e-7, 0, 10], normal: [0, 0, 1] };
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: edgeBand, previousBounds: CYLINDER, currentBounds: grown }), null);
  assert.notEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor: { point: [5 - 2e-6, 0, 10], normal: [0, 0, 1] }, previousBounds: CYLINDER, currentBounds: grown }), null);
});

test('circle recognition tolerates exactly 1e-6 of eccentricity and non-uniform radius', () => {
  const exact = 2 ** -20;
  const tooMuch = 2 ** -19;
  const accepted = bounds([-5, -(5 - exact), 0], [5, 5 - exact, 10]);
  const rejected = bounds([-5, -(5 - tooMuch), 0], [5, 5 - tooMuch, 10]);
  const anchor = top([0, 0, 10]);
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: accepted, currentBounds: accepted }).point, [0, 0, 10]);
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: rejected, currentBounds: rejected }), null);
  // Offset centre: |min + max| is bounded by the same tolerance.
  const offsetOk = bounds([-5, -5, 0], [5 + exact, 5, 10]);
  const offsetBad = bounds([-5, -5, 0], [5 + tooMuch, 5, 10]);
  assert.notEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: offsetOk, currentBounds: offsetOk }), null);
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: offsetBad, currentBounds: offsetBad }), null);
});

test('degenerate, inverted and malformed bounds are rejected instead of producing a radius', () => {
  const anchor = top([0, 0, 10]);
  // Zero height: min >= max on the third axis.
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: bounds([-5, -5, 10], [5, 5, 10]), currentBounds: CYLINDER }), null);
  // Inverted box.
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: bounds([5, -5, 0], [-5, 5, 10]), currentBounds: CYLINDER }), null);
  // Missing and non-finite vectors.
  for (const broken of [null, {}, bounds([-5, -5], [5, 5, 10]), bounds([-5, -5, NaN], [5, 5, 10]), bounds([-5, -5, 0], [5, 5, '10'])])
    assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: broken, currentBounds: CYLINDER }), null);
  // An ellipse with a 2:1 axis ratio is not a circular end face.
  assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: bounds([-5, -2, 0], [5, 2, 10]), currentBounds: CYLINDER }), null);
});

test('invalid tolerances and unknown face names yield null', () => {
  const anchor = top([0, 0, 10]);
  const current = bounds([-5, -5, 0], [5, 5, 12]);
  for (const tolerance of [0, -1e-6, Number.NaN, Infinity, 1e-4 + 1e-9, '1e-6'])
    assert.equal(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: CYLINDER, currentBounds: current, tolerance }), null);
  // 1e-4 is the inclusive upper bound.
  assert.notEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-top', anchor, previousBounds: CYLINDER, currentBounds: current, tolerance: 1e-4 }), null);
  for (const feature of ['cylinder-face-side', 'CYLINDER-FACE-TOP', '', undefined])
    assert.equal(remapCadCylinderFaceAnchor({ feature, anchor, previousBounds: CYLINDER, currentBounds: current }), null);
});

test('remap never mutates its inputs and returns fresh arrays', () => {
  const previous = structuredClone(CYLINDER);
  const current = bounds([-5, -5, -3], [5, 5, 14]);
  const anchor = bottom([1.5, -2.5, 0]);
  const snapshot = JSON.stringify({ previous, current, anchor });
  const result = remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor, previousBounds: previous, currentBounds: current });
  assert.equal(JSON.stringify({ previous, current, anchor }), snapshot);
  assert.notEqual(result.point, anchor.point);
  assert.notEqual(result.normal, anchor.normal);
  assert.ok(unit(result.normal));
  // The same call is deterministic.
  assert.deepEqual(remapCadCylinderFaceAnchor({ feature: 'cylinder-face-bottom', anchor, previousBounds: previous, currentBounds: current }), result);
});

test('identify requires a valid anchor object and stays null for empty input', () => {
  for (const anchor of [undefined, null, {}, { point: [0, 0, 0] }, { normal: [0, 0, -1] }, { point: [0, 0, 0], normal: [0, 1, 0] }])
    assert.equal(identifyCadCylinderFaceAnchor(anchor, CYLINDER), null);
  assert.equal(identifyCadCylinderFaceAnchor(bottom(), null), null);
  assert.equal(identifyCadCylinderFaceAnchor(bottom(), bounds([-5, -5, 4], [5, 5, 4])), null);
});
