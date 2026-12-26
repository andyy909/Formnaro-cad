import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { Matrix4 } from 'three';
import { inspectFit } from '../src/cad-mechanical-fit.js';
import { createCadJoint } from '../src/cad-joints-data.js';
import { createCadController } from '../src/cad-controller.js';

const tr = (x = 0, y = 0, z = 0) => new Matrix4().makeTranslation(x, y, z).toArray();
const part = (id, type, size, params = {}, transform = tr()) => ({
  id,
  name: id,
  kind: 'cad',
  source: 'native',
  solid: true,
  recipe: { type, size, params },
  transform,
});
const shaft = (d = 20, t) => part('s', 'cylinder', [d, d, 30], {}, t);
const bore = (d = 20.2, t) => part('b', 'tube', [30, 30, 18], { wall: (30 - d) / 2 }, t);
const thread = (kind, params = {}, t) =>
  part(
    kind,
    'thread',
    [8, 8, 16],
    {
      kind,
      diameter: 16,
      pitch: 4,
      profile: 'trapezoid',
      length: kind === 'external' ? 64 : 16,
      clearance: kind === 'external' ? 0 : 0.15,
      leadIn: 0.4,
      ...params,
    },
    t,
  );
const pair = (...nodes) => ({ nodes, layers: [], folders: [] });
const fit = (l, r, o = {}, ...extra) => inspectFit(pair(l, r), { leftId: l.id, rightId: r.id, ...o }, ...extra);
const close = (v, n) => assert(Math.abs(v - n) < 1e-6, 'Expected ' + n + ', got ' + v);
const mismatch = (r, code) => {
  assert.equal(r.passed, false);
  assert(
    r.issues.some((i) => i.code === code),
    JSON.stringify(r.issues),
  );
};
const group = (id, children, t = tr()) => ({
  id,
  source: 'group',
  kind: 'cad',
  operation: 'union',
  children,
  transform: t,
  solid: true,
});
test('Shaft fit measures radial and diametral gaps in either order, with axial scaling and reversed axes', async () => {
  const s = shaft(20, new Matrix4().makeScale(1, 1, 1.8).toArray()),
    b = bore(20.2, new Matrix4().makeRotationX(Math.PI).toArray());
  for (const [x, y] of [
    [s, b],
    [b, s],
  ]) {
    const r = await fit(x, y);
    assert.equal(r.passed, true);
    close(r.angleDeg, 0);
    close(r.axisOffset, 0);
    close(r.axialOverlap, 18);
    close(r.radialClearance, 0.1);
    close(r.diametralClearance, 0.2);
  }
  const gear = part('g', 'gear', [37, 37, 8], { bore: 20, thickness: 8 });
  assert.equal((await fit(s, gear)).passed, true);
  mismatch(await fit(s, gear, { allowContact: false }), 'minimum');
  mismatch(await fit(s, gear, { minimumDistance: 0.1 }), 'minimum');
  mismatch(await fit(s, b, { maxClearance: 0.05 }), 'maximum');
});
test('Tilt, eccentricity, small engagement and negative clearance are independent findings', async () => {
  mismatch(await fit(shaft(), bore(20.2, tr(0.08, 0))), 'offset');
  const offset = await fit(shaft(), bore(20.2, tr(0.08, 0)), { maxOffset: 0.1 });
  assert.equal(offset.passed, true);
  close(offset.minimumRadialClearance, 0.02);
  mismatch(await fit(shaft(), bore(20.2, new Matrix4().makeRotationY(0.2).toArray())), 'angle');
  mismatch(await fit(shaft(), bore(19.8)), 'interference');
  mismatch(await fit(shaft(), bore(20.2, tr(0, 0, 20)), { minOverlap: 6 }), 'overlap');
  mismatch(await fit(shaft(), bore(20.2, tr(0, 0, 26))), 'overlap');
});
test('A group cutter extending beyond its box only contributes material height and blind bottoms are checked', async () => {
  const plate = part('base', 'box', [50, 50, 12]),
    tool = { ...part('tool', 'cylinder', [20.2, 20.2, 60]), solid: false };
  const g = group('g', [plate, tool]);
  const ok = await fit(shaft(), g);
  assert.equal(ok.passed, true);
  close(ok.axialOverlap, 12);
  const blind = group('g', [plate, { ...tool, transform: tr(0, 0, 30) }]);
  mismatch(await fit(shaft(), blind), 'blind');
  const duplicate = group('g', [plate, tool, { ...tool, id: 'other' }]);
  assert.equal((await fit(shaft(), duplicate)).passed, null);
  const housing = part('case', 'cylinder', [36, 36, 14]);
  const hub = await fit(shaft(), group('hub', [housing, tool]));
  assert.equal(hub.passed, true);
  close(hub.axialOverlap, 14);
  assert.equal((await fit(shaft(), group('g', [housing, { ...tool, transform: tr(10, 0) }]))).passed, null);
});
test('A threaded nut buried in a translated mounting group uses source transforms and the actual thread length', async () => {
  const screw = thread('external'),
    nut = thread('nut', {}, tr(0, 0, 4)),
    holder = group('mount', [nut], tr(0, 0, 8));
  const r = await fit(screw, holder);
  assert.equal(r.passed, true);
  assert.equal(r.bore.id, 'nut');
  close(r.axialOverlap, 16);
  close(r.effectiveOverlap, 15.2);
  close(r.thread.profileGap, 0.15);
  close(r.thread.phaseError, 0);
  const box = { ...part('stop', 'box', [30, 30, 4]), stats: { bounds: { min: [-15, -15, -2], max: [15, 15, 2] } } };
  assert.equal((await fit(screw, group('g', [nut, box]))).passed, null);
});
test('Thread pitch, starts, direction, effective diameter and flank geometry must match', async () => {
  for (const [key, val, issue] of [
    ['hand', 'left', 'hand'],
    ['starts', 2, 'starts'],
    ['pitch', 3, 'pitch'],
    ['diameter', 16.5, 'diameter'],
    ['profile', 'metric', 'profile'],
  ])
    mismatch(await fit(thread('external'), thread('nut', { [key]: val })), issue);
  const reflected = thread('nut', {}, new Matrix4().makeScale(-1, 1, 1).toArray());
  mismatch(await fit(thread('external'), reflected), 'hand');
});
test('Equal diameters do not prove flank clearance. Phase and angular placement must match', async () => {
  const screw = thread('external');
  mismatch(await fit(screw, thread('nut', { phase: 180 })), 'interference');
  const displaced = thread('nut', {}, tr(0, 0, 1));
  mismatch(await fit(screw, displaced), 'interference');
  for (const hand of ['right', 'left']) {
    const sign = hand === 'right' ? 1 : -1;
    const aligned = new Matrix4()
      .makeRotationZ((sign * Math.PI) / 4)
      .setPosition(0, 0, 1)
      .toArray();
    const r = await fit(thread('external', { starts: 2, hand }), thread('nut', { starts: 2, hand }, aligned));
    assert.equal(r.passed, true);
    close(r.thread.phaseError, 0);
    close(r.thread.profileGap, 0.15);
  }
});
test('A small pitch drift over several turns or ambiguous contact with a head is left unresolved', async () => {
  const pitch = await fit(thread('external'), thread('nut', { pitch: 4.0008 }), { tolerance: 0.001 });
  assert.equal(pitch.passed, null);
  assert(pitch.issues.some((i) => i.code === 'pitch-drift'));
  const head = thread('external', { head: 'hex', headDiameter: 25, headHeight: 6 });
  const partial = await fit(head, thread('nut', {}, tr(0, 0, -32)));
  assert.equal(partial.passed, null);
  assert(partial.issues.some((i) => i.code === 'head'));
});
test('Queries evaluate the requested joint pose without mutating its model', async () => {
  const p = pair(shaft(), bore());
  p.joints = createCadJoint(p, {
    kind: 'prismatic',
    parentId: 's',
    childId: 'b',
    origin: [0, 0, 0],
    id: 'slide',
    limits: { min: -20, max: 20 },
  });
  const before = structuredClone(p);
  const r = await inspectFit(p, { leftId: 's', rightId: 'b', values: [{ jointId: 'slide', value: 20 }] });
  close(r.axialOverlap, 4);
  assert.deepEqual(p, before);
});
test('Unknown geometry, invalid parameters, aborted calls and failed exact checks do not certify a fit', async () => {
  const unknown = { ...shaft(), source: 'step' };
  assert.equal((await fit(unknown, bore())).passed, null);
  assert.equal((await fit(shaft(), bore(20.2, new Matrix4().makeScale(1, 0.9, 1).toArray()))).passed, null);
  assert.equal((await fit(shaft(), bore(), { exact: true })).passed, null);
  mismatch(
    await fit(shaft(), bore(), { exact: true }, async () => ({
      method: 'native-brep',
      passed: false,
      intersects: true,
    })),
    'collision',
  );
  await assert.rejects(fit(shaft(), bore(), { tolerance: -1 }), { code: 'MECHANICAL_QUERY_INVALID' });
  await assert.rejects(fit(shaft(), bore(), {}, undefined, AbortSignal.abort()), { code: 'ABORTED' });
});
test('Native BRep clearance independently verifies source-derived clearance', async () => {
  const cad = createCadController({
    createWorker: () => {
      const worker = new Worker(new URL('./fixtures/cad-node-worker.mjs', import.meta.url));
      const host = { postMessage: (v) => worker.postMessage(v), terminate: () => worker.terminate() };
      worker.on('message', (data) => host.onmessage?.({ data }));
      worker.on('error', (error) => host.onerror?.(error));
      return host;
    },
  });
  try {
    const p = await cad.preview({
      kind: 'batch',
      commands: [
        { op: 'create', type: 'cylinder', size: [20, 20, 30], as: 's', pos: [0, 0, 0] },
        { op: 'create', type: 'tube', size: [30, 30, 18], params: { wall: 4.9 }, as: 'b', pos: [0, 0, 0] },
      ],
    });
    await cad.apply(p);
    const r = await inspectFit(cad.readSnapshot(), { leftId: p.aliases.s, rightId: p.aliases.b, exact: true }, (v) =>
      cad.checkJointCollision(v),
    );
    assert.equal(r.passed, true);
    close(r.verification.distance, r.radialClearance);
    close(r.radialClearance, 0.1);
  } finally {
    cad.dispose();
  }
});
