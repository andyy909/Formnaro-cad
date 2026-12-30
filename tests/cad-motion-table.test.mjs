import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4 } from 'three';
import { inspectTable, tableProbe, tableText, tableHit } from '../src/cad-motion-table.js';
import { newProgram } from '../src/cad-motion-program.js';
import { programAccess } from '../src/cad-motion-program-api.js';
import { createCadProject } from '../src/cad-project.js';
import { createCadJoint } from '../src/cad-joints-data.js';
const shift = (z) => new Matrix4().makeTranslation(0, 0, z).toArray();
function fixture() {
  const p = createCadProject({
    nodes: ['base', 'tool', 'foot', 'tip', 'load'].map((id) => ({
      id,
      name: id,
      kind: 'cad',
      source: 'native',
      solid: true,
      transform: shift(0),
      recipe: { type: 'box', size: [10, 8, 4] },
      brep: { format: 'OpenCascade-BRep', data: 'storage-only-' + id, triangulation: false },
      stats: { bounds: { min: [-5, -4, 0], max: [5, 4, 4] }, volume: 320, solids: 1 },
    })),
  });
  p.joints = createCadJoint(p, {
    id: 'slide',
    name: 'Z',
    kind: 'prismatic',
    parentId: 'base',
    childId: 'tool',
    origin: [0, 0, 0],
    axis: [0, 0, 1],
    limits: { min: -30, max: 30 },
  });
  for (const [childId, parentId] of [
    ['foot', 'base'],
    ['tip', 'tool'],
  ])
    p.joints = createCadJoint(p, {
      id: childId + 'bolt',
      name: childId,
      kind: 'fixed',
      parentId,
      childId,
      origin: [0, 0, 0],
      axis: [0, 0, 1],
    });
  return p;
}
const record = (z) => ({
  mesh: { verts: [0, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, -999], triangles: [0, 1, 2] },
  transform: shift(z),
});
const surface = (id) => [record({ tip: 4, tool: 10, load: 1 }[id] ?? -100)];
const seq = { jointIds: ['slide'], frames: [[0], [-4], [-6], [-10], [0]], fps: 10 };
test('fixed descendants move with their axis, stationary mounting hardware is excluded, table contact allowed', async () => {
  const p = fixture(),
    r = await inspectTable(p, seq, surface);
  assert.equal(r.minimum.rootId, 'tip');
  assert.equal(r.first.frame, 2);
  assert.equal(r.minimum.frame, 3);
  assert.equal(r.clearance, -6);
  assert.equal(tableProbe(p, surface)([]).z, 4);
  assert.match(tableText(r.first, 0, 0, 10), /Tischkollision.*tip.*0,2 s/);
  assert.equal((await inspectTable(p, seq, surface, { level: -6 })).clear, true);
  assert.equal((await inspectTable(p, seq, surface, { margin: 1 })).first.frame, 1);
  assert.equal(tableHit({ z: -1e-8 }, 0, 0), false);
});
test('track load and absent frames', async () => {
  const r = await inspectTable(
    fixture(),
    { ...seq, tracks: [{ rootId: 'load', home: shift(0), samples: [null, [0, 0, -12], null, null, null] }] },
    surface,
  );
  assert.equal(r.first.frame, 1);
  assert.equal(r.minimum.rootId, 'load');
  assert.equal(r.clearance, -11);
});
test('rotated triangle checked on real vertices, ignoring unused vertex', () => {
  const probe = tableProbe(fixture(), () => [record(0)]);
  const delta = new Matrix4().makeRotationAxis({ x: Math.SQRT1_2, y: Math.SQRT1_2, z: 0 }, Math.PI / 2).toArray();
  assert.ok(Math.abs(probe(['tool', 'tip'].map((rootId) => ({ rootId, delta }))).z) < 1e-7);
});
test('invalid surface, interrupted check and invalid margin never give clearance', async () => {
  await assert.rejects(
    inspectTable(fixture(), seq, () => []),
    /Geometrie/,
  );
  await assert.rejects(inspectTable(fixture(), seq, surface, { margin: -1 }), /Mindestabstand/);
  await assert.rejects(
    inspectTable(fixture(), seq, surface, {
      check() {
        throw Error('aborted');
      },
    }),
    /aborted/,
  );
});
test('motion program API reports failing frame and blocks playback', async () => {
  const p = fixture(),
    program = newProgram(p);
  program.steps = [{ kind: 'WAIT', value: 1 }];
  const controller = {
    readSnapshot: () => p,
    revision: () => 'v1',
    motionSequence() {
      assert.fail('should not run');
    },
  };
  const options = { program, revision: 'v1', tableZ: 5 },
    view = { motionSurfaces: surface };
  const r = await programAccess(controller, { ...options, action: 'check' }, view);
  assert.equal(r.table.first.frame, 0);
  assert.equal(r.table.clear, false);
  await assert.rejects(programAccess(controller, { ...options, action: 'play' }, view), /Start gesperrt/);
});
