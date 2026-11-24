import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Module from 'manifold-3d';
import { meshSectionContours } from '../src/mesh-section-contours.js';
import {
  BORE_SOURCE_LIMITS,
  boreSourceFromOpening,
  checkBoreSourceSection,
  measureBoreSourceStages,
  measuredBoreOpenings,
  openBoreSources,
  saveBoreSources,
  setBoreSourceStageDiameter,
  steppedBoreSource,
  transformBoreSource,
  validateBoreSource,
} from '../src/mesh-stepped-bores.js';
import { cadBoreCutter, cadBoreCutters } from '../src/cad-tools-native.js';

// Usage: node --test --test-concurrency=1 tests/cad-r04-bore-sources.test.mjs
// The r7 inputs are the only measurement source. No value in this test is
// invented: the fixtures below only give the measured bore a surrounding body,
// and every expected opening/stage comes from the input JSON files.

const kernel = await Module();
kernel.setup();

const read = (path) => JSON.parse(readFileSync(new URL('../' + path, import.meta.url), 'utf8'));
const profile = read('work/inputs/profile.json');
const frontCheck = read('work/inputs/Kamerahalter-Frontbohrung-Gegenprobe.json');
const boreSteps = read('work/inputs/Kamerahalter-Gemessene-Bohrungsstufen.json');
const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const close = (actual, expected, epsilon = 1e-6, what = 'Punkt') => {
  assert.equal(actual.length, expected.length, what);
  for (let i = 0; i < expected.length; i++)
    assert.ok(Math.abs(actual[i] - expected[i]) <= epsilon, `${what}[${i}]: ${actual[i]} statt ${expected[i]}`);
};

const r7 = measuredBoreOpenings({
  frontSection: profile.profiles.armHead,
  rearSection: profile.profiles.incompleteCutDemonstration,
  frontCheck,
  boreSteps,
});

function meshNode(kernel, id, build) {
  const owned = [];
  const own = (shape) => (owned.push(shape), shape);
  try {
    const shape = build(kernel.Manifold, own);
    const raw = shape.getMesh(),
      verts = [];
    for (let i = 0; i < raw.vertProperties.length; i += raw.numProp)
      verts.push(...raw.vertProperties.slice(i, i + 3));
    return {
      id,
      kind: 'mesh',
      name: id,
      transform: [...identity],
      meshRole: 'solid',
      color: '#7ba8bf',
      opacity: 1,
      hidden: false,
      locked: false,
      metadata: { notes: 'R04 fixture around measured bores' },
      mesh: { verts, triangles: Array.from(raw.triVerts) },
    };
  } finally {
    for (const shape of owned.reverse()) shape.delete();
  }
}

// A 24 x 12 x 22 mm arm block with the measured front bore along +Y.
function armNode({ x, z }, diameterMM) {
  return meshNode(kernel, 'r04-arm', (M, own) => {
    const block = own(M.cube([24, 12, 22]).translate([-45.2, 8, 86]));
    const bore = own(
      M.cylinder(14, diameterMM / 2, diameterMM / 2, 96)
        .rotate([90, 0, 0])
        .translate([x, 21, z]),
    );
    return own(block.subtract(bore));
  });
}

// A 14 x 14 mm plate from z = 0 to 9.037 with the r7 stepped bore. Every stage
// keeps its own measured centre unless `coaxial` is requested explicitly.
function steppedNode(source, { coaxial = false } = {}) {
  const [small, large] = source.stages;
  return meshNode(kernel, 'r04-plate', (M, own) => {
    const plate = own(M.cube([14, 14, 9.037]).translate([-26.5, 44.6, 0]));
    const lower = own(
      M.cylinder(small.to[2] - small.from[2], small.diameterMM / 2, small.diameterMM / 2, 96).translate([
        small.from[0],
        small.from[1],
        small.from[2],
      ]),
    );
    const upper = own(
      M.cylinder(large.to[2] - large.from[2], large.diameterMM / 2, large.diameterMM / 2, 96).translate([
        coaxial ? small.from[0] : large.from[0],
        coaxial ? small.from[1] : large.from[1],
        large.from[2],
      ]),
    );
    return own(plate.subtract(lower).subtract(upper));
  });
}

const frontSource = () => boreSourceFromOpening(r7.openings[0]);
const steppedSource = (index = 1) => steppedBoreSource(boreSteps.steps[index], { index: 0 });

test('R04-01: vordere und hintere Öffnung werden getrennt aus der r7-Messung gelesen', () => {
  assert.equal(r7.kind, 'measuredBoreOpenings');
  assert.equal(r7.ok, true);
  assert.equal(r7.openings.length, 2);
  const [front, rear] = r7.openings;
  assert.equal(front.id, 'bohrung-vorne');
  assert.equal(rear.id, 'bohrung-hinten');
  assert.notEqual(front.label, rear.label);
  // The two measured world points, each in its own cut.
  assert.deepEqual(front.point, [-33.142158, 14.370003, 96.499972]);
  assert.deepEqual(front.cut.planePoint, [0, 14.37, 0]);
  assert.deepEqual(front.axis, [0, 1, 0]);
  assert.equal(front.diameterMM, 19.50341);
  assert.deepEqual(rear.point, [-33.300042, 60.190003, 96.600438]);
  assert.deepEqual(rear.cut.planePoint, [0, 60.19, 0]);
  assert.deepEqual(rear.axis, [0, 1, 0]);
  assert.equal(rear.diameterMM, 22.2051);
  // Each point lies in the plane of the cut that measured it.
  for (const opening of r7.openings) {
    const offset = opening.point
      .map((value, k) => value - opening.cut.planePoint[k])
      .reduce((sum, value, k) => sum + value * opening.axis[k], 0);
    assert.ok(Math.abs(offset) < 1e-5, `${opening.id}: ${offset} mm neben dem Schnitt`);
  }
  // The rear point is cross-checked against the measured Ø22.2051 stage.
  assert.deepEqual(rear.measuredStage.from, [-33.30004, 58.9, 96.60044]);
  assert.deepEqual(rear.measuredStage.to, [-33.30004, 67.101, 96.60044]);
  assert.equal(rear.measuredStage.depthMM, 8.201);
  // The front point is confirmed by the independent front-bore counter-check.
  assert.equal(r7.checks.find((entry) => entry.id === 'gegenprobe-vorne').centerDistanceMM, 0);
  assert.equal(r7.checks.find((entry) => entry.id === 'gegenprobe-vorne').diameterDifferenceMM, 0);
  // The front result is 0.187 mm beside the rear bearing axis: not interchangeable.
  assert.ok(Math.abs(r7.lateralOffsetMM - 0.1872) < 0.0005, `Versatz ${r7.lateralOffsetMM}`);
  assert.ok(r7.offsetMM > 40, 'Die Öffnungen liegen in verschiedenen Schnitten');

  // A rear-bore section cannot impersonate the front opening.
  const mixed = () =>
    measuredBoreOpenings({
      frontSection: profile.profiles.incompleteCutDemonstration,
      rearSection: profile.profiles.incompleteCutDemonstration,
      frontCheck,
      boreSteps,
    });
  assert.throws(mixed, { code: 'BORE_SOURCE_MEASUREMENT' });
});

test('R04-02: vordere Bohrquelle liegt am eigenen Messpunkt; ein vertauschter hinterer Punkt fällt durch', () => {
  const source = frontSource();
  assert.equal(source.kind, 'boreSource');
  assert.equal(validateBoreSource(source).id, 'bohrung-vorne');
  assert.deepEqual(source.point, [-33.142158, 14.370003, 96.499972]);
  assert.deepEqual(source.axis, [0, 1, 0]);
  assert.equal(source.stages[0].diameterMM, 19.50341);
  assert.deepEqual(source.open, ['axiale Enden']);

  // A section through the finished front opening confirms the measured location.
  const arm = armNode({ x: source.point[0], z: source.point[2] }, source.stages[0].diameterMM);
  const section = meshSectionContours(arm, {
    normal: source.cut.normal,
    planePoint: source.cut.planePoint,
    summaryOnly: true,
  });
  const confirmed = checkBoreSourceSection(source, section);
  assert.equal(confirmed.ok, true, JSON.stringify(confirmed.problems));
  const centerCheck = confirmed.checks.find((entry) => entry.id === 'mitte'),
    diameterCheck = confirmed.checks.find((entry) => entry.id === 'durchmesser');
  assert.ok(centerCheck.distanceMM <= BORE_SOURCE_LIMITS.pointToleranceMM);
  assert.ok(diameterCheck.differenceMM <= BORE_SOURCE_LIMITS.diameterToleranceMM);
  assert.ok(centerCheck.distanceMM < 0.01, `Schnittmitte ${centerCheck.actual}`);
  assert.ok(diameterCheck.differenceMM < 0.02, `Schnittdurchmesser ${diameterCheck.actualMM}`);

  // The native cutting source sits on the measured point and axis.
  const cutter = cadBoreCutter(source, { lengthMM: 20 });
  assert.equal(cutter.recipe.type, 'cylinder');
  assert.deepEqual(cutter.recipe.size, [19.50341, 19.50341, 20]);
  assert.deepEqual(cutter.axis, [0, 1, 0]);
  assert.deepEqual([cutter.transform[12], cutter.transform[13], cutter.transform[14]], source.point);
  // Local +Z of the cutter maps onto the measured axis.
  const localZ = [cutter.transform[8], cutter.transform[9], cutter.transform[10]].map((value) => Math.round(value));
  assert.deepEqual(localZ, [0, 1, 0]);
  close(cutter.from, [-33.142158, 4.370003, 96.499972]);
  close(cutter.to, [-33.142158, 24.370003, 96.499972]);
  assert.equal(cadBoreCutters(source, { lengthMM: 20 }).length, 1);

  // Deliberately swapped: the rear measured centre (X/Z) is used in the front
  // cut. Only the lateral point is swapped; the cut plane stays the front one.
  const rear = r7.openings[1];
  const swappedCutter = cadBoreCutter(
    { ...source, point: [rear.point[0], source.point[1], rear.point[2]] },
    { lengthMM: 20 },
  );
  const swappedArm = meshNode(kernel, 'r04-arm-swapped', (M, own) => {
    const block = own(M.cube([24, 12, 22]).translate([-45.2, 8, 86]));
    const bore = own(
      M.cylinder(swappedCutter.lengthMM, swappedCutter.diameterMM / 2, swappedCutter.diameterMM / 2, 96)
        .rotate([90, 0, 0])
        .translate([swappedCutter.from[0], swappedCutter.to[1], swappedCutter.from[2]]),
    );
    return own(block.subtract(bore));
  });
  const swappedSection = meshSectionContours(swappedArm, {
    normal: source.cut.normal,
    planePoint: source.cut.planePoint,
    summaryOnly: true,
  });
  const swapped = checkBoreSourceSection(source, swappedSection);
  assert.equal(swapped.ok, false);
  assert.ok(swapped.problems.some((problem) => problem.id === 'mitte'));
  const swappedCenter = swapped.checks.find((entry) => entry.id === 'mitte');
  assert.ok(swappedCenter.distanceMM > BORE_SOURCE_LIMITS.pointToleranceMM);
  assert.ok(Math.abs(swappedCenter.distanceMM - 0.1872) < 0.005, `Versatz ${swappedCenter.distanceMM}`);
});

test('R04-03: Durchmesser und Tiefe beider Stufen messbar, seitlicher Versatz bleibt erhalten', () => {
  const source = steppedSource();
  assert.equal(source.kind, 'boreSource');
  assert.deepEqual(source.axis, [0, 0, 1]);
  assert.deepEqual(source.stages.map((stage) => stage.diameterMM), [3.28135, 6.80456]);
  assert.deepEqual(source.stages.map((stage) => stage.depthMM), [4.352, 4.685]);
  assert.deepEqual(source.stages[0].from, [-19.5427, 51.63567, 0]);
  assert.deepEqual(source.stages[0].to, [-19.5427, 51.63567, 4.352]);
  assert.deepEqual(source.stages[1].from, [-19.59967, 51.63939, 4.352]);
  assert.deepEqual(source.stages[1].to, [-19.59967, 51.63939, 9.037]);
  assert.equal(source.totalDepthMM, 9.037);
  // The measured stages are not coaxial: 0.0571 mm lateral offset.
  assert.equal(source.lateralOffsets.length, 1);
  assert.ok(Math.abs(source.lateralOffsets[0].offsetMM - 0.05709) < 1e-9);

  const measured = measureBoreSourceStages(steppedNode(source), source);
  assert.equal(measured.ok, true, JSON.stringify(measured.problems));
  for (const stage of measured.stages) {
    assert.ok(stage.deviations.diameterMM <= BORE_SOURCE_LIMITS.diameterToleranceMM, `Ø ${stage.index}`);
    assert.ok(stage.deviations.depthMM <= BORE_SOURCE_LIMITS.depthToleranceMM, `Tiefe ${stage.index}`);
  }
  assert.equal(measured.stages[0].samples >= 20, true);
  assert.ok(Math.abs(measured.stages[0].actual.diameterMM - 3.28135) < 0.05);
  assert.ok(Math.abs(measured.stages[1].actual.diameterMM - 6.80456) < 0.05);
  assert.ok(Math.abs(measured.stages[0].actual.depthMM - 4.352) <= 0.15);
  assert.ok(Math.abs(measured.stages[1].actual.depthMM - 4.685) <= 0.15);
  assert.ok(
    Math.abs(measured.lateralOffsets[0].offsetMM - 0.05709) <= BORE_SOURCE_LIMITS.offsetToleranceMM,
    `gemessener Versatz ${measured.lateralOffsets[0].offsetMM}`,
  );
  assert.ok(measured.lateralOffsets[0].offsetMM > 0.03);

  // Forcing the stages coaxial destroys the measured offset and is caught.
  const forced = measureBoreSourceStages(steppedNode(source, { coaxial: true }), source);
  assert.equal(forced.ok, false);
  const offsetCheck = forced.checks.find((entry) => entry.id === 'seitlicher-versatz');
  assert.equal(offsetCheck.ok, false);
  assert.ok(Math.abs(offsetCheck.actualMM) < 0.005);
  assert.ok(Math.abs(offsetCheck.expectedMM - 0.05709) < 1e-9);
  assert.ok(offsetCheck.differenceMM > BORE_SOURCE_LIMITS.offsetToleranceMM);
  // Dimensions alone stay confirmed: only the offset is wrong.
  assert.ok(forced.checks.filter((entry) => entry.id.endsWith('durchmesser')).every((entry) => entry.ok));
  assert.ok(forced.checks.filter((entry) => entry.id.endsWith('tiefe')).every((entry) => entry.ok));
});

test('R04-04: Achsen und Endpunkte drehen mit, die Quelle bleibt nach JSON-Rundlauf änderbar', () => {
  const source = steppedSource(),
    front = frontSource(),
    // 90° about Z plus a translation (column-major, as in the CAD project).
    rotation = [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 100, 50, 0, 1],
    rotated = transformBoreSource(source, rotation),
    rotatedFront = transformBoreSource(front, rotation);

  assert.deepEqual(rotated.axis, [0, 0, 1]);
  close(rotated.stages[0].from, [48.36433, 30.4573, 0]);
  close(rotated.stages[1].from, [48.36061, 30.40033, 4.352]);
  close(rotated.stages[1].to, [48.36061, 30.40033, 9.037]);
  assert.equal(rotated.totalDepthMM, 9.037);
  assert.deepEqual(rotatedFront.axis, [-1, 0, 0]);
  close(rotatedFront.point, [85.629997, 16.857842, 96.499972]);
  assert.deepEqual(rotatedFront.cut.normal, [-1, 0, 0]);
  for (const [stage, rotatedStage] of source.stages.map((stage, i) => [stage, rotated.stages[i]]))
    assert.ok(Math.abs(stage.depthMM - rotatedStage.depthMM) < 1e-9);

  // The rotated source still measures the same stages on the rotated body.
  const rotatedNode = { ...steppedNode(source), transform: rotation, id: 'r04-plate-rotated' };
  const measured = measureBoreSourceStages(rotatedNode, rotated);
  assert.equal(measured.ok, true, JSON.stringify(measured.problems));
  assert.ok(Math.abs(measured.lateralOffsets[0].offsetMM - 0.05709) <= BORE_SOURCE_LIMITS.offsetToleranceMM);

  // Only rigid placements: no scale, no mirror.
  assert.throws(() => transformBoreSource(source, [2, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), {
    code: 'BORE_SOURCE_TRANSFORM',
  });
  assert.throws(() => transformBoreSource(source, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), {
    code: 'BORE_SOURCE_TRANSFORM',
  });

  // Save, reopen, edit and rebuild: the source stays a source, not a measurement snapshot.
  const saved = saveBoreSources([source, front]);
  const text = JSON.stringify(saved);
  const reopened = openBoreSources(JSON.parse(text));
  assert.equal(reopened.kind, 'boreSourceLibrary');
  assert.equal(reopened.status, 'editable');
  assert.equal(reopened.sources.length, 2);
  assert.deepEqual(reopened.sources[0], source);
  const edited = setBoreSourceStageDiameter(reopened.sources[0], 2, 7);
  assert.equal(edited.stages[1].diameterMM, 7);
  assert.deepEqual(edited.edited, { stage: 2, name: 'durchmesser', from: 6.80456, to: 7 });
  // Provenance stays untouched; the stage is the editable design value.
  assert.deepEqual(edited.stages[0], source.stages[0]);
  assert.deepEqual(reopened.sources[0].stages[1].diameterMM, 6.80456);
  assert.throws(() => setBoreSourceStageDiameter(reopened.sources[0], 3, 7), { code: 'BORE_SOURCE_DIMENSION' });
  assert.throws(() => setBoreSourceStageDiameter(reopened.sources[0], 2, -1), { code: 'BORE_SOURCE_INPUT' });

  // The edited source builds a measurable 7 mm stage; depth and offset survive.
  const rebuilt = measureBoreSourceStages(steppedNode(edited), edited);
  assert.equal(rebuilt.ok, true, JSON.stringify(rebuilt.problems));
  assert.ok(Math.abs(rebuilt.stages[1].actual.diameterMM - 7) < 0.05);
  assert.ok(Math.abs(rebuilt.stages[1].actual.depthMM - 4.685) <= BORE_SOURCE_LIMITS.depthToleranceMM);
  assert.ok(
    Math.abs(rebuilt.lateralOffsets[0].offsetMM - 0.05709) <= BORE_SOURCE_LIMITS.offsetToleranceMM,
    `Versatz nach Rundlauf ${rebuilt.lateralOffsets[0].offsetMM}`,
  );

  // A reopened source is persistable again.
  const again = openBoreSources(JSON.parse(JSON.stringify(saveBoreSources([edited, ...reopened.sources.slice(1)]))));
  assert.equal(again.sources[0].stages[1].diameterMM, 7);
});
