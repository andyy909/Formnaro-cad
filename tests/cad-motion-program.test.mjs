import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import { createCadController } from '../src/cad-controller.js';
import { createCadProject, parseCadProject } from '../src/cad-project.js';
import { cadIdentity } from '../src/cad-affine.js';
const body = (id) => ({
  id,
  kind: 'cad',
  name: id,
  source: 'native',
  solid: true,
  transform: cadIdentity(),
  recipe: { type: 'box', size: [10, 8, 4] },
  brep: { format: 'OpenCascade-BRep', data: 'storage-only-' + id, triangulation: false },
  stats: { bounds: { min: [-5, -4, 0], max: [5, 4, 4] }, volume: 320, solids: 1 },
});
function fixture() {
  let jobs = 0;
  const initial = createCadProject({ nodes: [body('a'), body('b')] });
  initial.nodes[1].transform[12] = 20;
  const cad = createCadController({
    initial,
    createWorker: () => {
      jobs++;
      throw Error('Joint preview initialized CAD');
    },
    createMeshWorker: () => {
      jobs++;
      throw Error('Joint preview initialized mesh');
    },
  });
  return { cad, jobs: () => jobs };
}
const request = {
  action: 'create',
  joint: {
    id: 'ab',
    name: 'Hinge',
    kind: 'revolute',
    parentId: 'a',
    childId: 'b',
    origin: [0, 0, 0],
    axis: [0, 0, 1],
    limits: { min: -90, max: 90 },
  },
};
import { createCadJoint } from '../src/cad-joints-data.js';
import { newProgram, compileProgram, toolSolver } from '../src/cad-motion-program.js';
import { programAccess } from '../src/cad-motion-program-api.js';
import { encodeFnpackProject } from '../src/cad-fnpack-data.js';
import { validateCadProject } from '../src/cad-project.js';
function setup() {
  const p = createCadProject({ nodes: ['base', 'tool', 'part'].map(body) });
  p.nodes[1].transform[12] = 12;
  p.nodes[2].transform[12] = 18;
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
  const a = newProgram(p);
  a.tool = { rootId: 'tool', point: [1, 0, 0] };
  a.steps = [
    { kind: 'LIN', value: 20, speed: 30, accel: 100 },
    { kind: 'WAIT', value: 0.5 },
  ];
  return { p, a };
}
test('tool lifts vertically, rejects an unreachable height and never changes inputs', () => {
  const { p, a } = setup(),
    before = JSON.stringify(p);
  const seq = compileProgram(p, a);
  assert.ok(Math.abs(seq.frames.at(-1)[0] - 20) < 0.01);
  const tcp = toolSolver(p, a).pose(seq.frames.at(-1));
  assert.equal(tcp.elements[12], 13);
  assert.equal(JSON.stringify(p), before);
  a.steps[0].value = 60;
  assert.throws(() => compileProgram(p, a), /Schritt 1/);
});
test('quintic time law bounds velocity and acceleration; loop requires return', () => {
  const { p, a } = setup();
  a.positions.push({ name: 'High', q: [24] });
  const ptp = { kind: 'PTP', target: 'High', speed: 14, accel: 40 };
  a.steps = [ptp];
  a.loop = true;
  assert.throws(() => compileProgram(p, a), /Wiederholung/);
  a.steps.push({ ...ptp, target: 'Start' });
  const { frames, fps } = compileProgram(p, a);
  const v = frames.slice(1).map(([z], i) => (z - frames[i][0]) * fps);
  assert.ok(v.every((x, i) => Math.abs(x) <= 14.001 && (!i || Math.abs(x - v[i - 1]) * fps <= 40.001)));
});
test('pick and release persist through subsequent stages; disabled steps are ignored', () => {
  const { p, a } = setup();
  a.steps = [
    { kind: 'PICK', rootId: 'part' },
    a.steps[0],
    { kind: 'DROP', rootId: 'part' },
    { ...a.steps[0], value: -20 },
    { kind: 'WAIT', value: 100, disabled: true },
  ];
  const seq = compileProgram(p, a);
  assert.ok(Math.abs(seq.tracks[0].samples.at(-1)[2] - 20) < 0.01);
  assert.equal(seq.closed, false);
  a.steps[0].rootId = 'tool';
  assert.throws(() => compileProgram(p, a), /Werkstück/);
});
test('FN-Pack keeps editable steps, rejects foreign fields, preserves stale references for repair', () => {
  const { p, a } = setup();
  p.motionPrograms = [a];
  p.version = 45;
  const stored = encodeFnpackProject(p).project;
  assert.deepEqual(stored.motionPrograms, [a]);
  assert.throws(() => validateCadProject({ ...stored, version: 44 }), /45/);
  a.bindings[0][0] = 'gone';
  validateCadProject(p);
  assert.throws(() => compileProgram(p, a), /zuordnen/);
  a.steps[0].script = 'unexpected';
  assert.throws(() => validateCadProject(p));
});
test('program API enforces revision and edits via a single undoable commit', async () => {
  const { cad } = fixture();
  try {
    cad.apply(await cad.previewJoints(request));
    const { revision, template } = await programAccess(cad, { action: 'list' });
    template.steps = [{ kind: 'PTP', target: 'Start', speed: 25, accel: 50 }];
    await programAccess(cad, { action: 'save', revision, program: template });
    assert.equal(cad.readSnapshot().motionPrograms.length, 1);
    await assert.rejects(programAccess(cad, { action: 'remove', revision, id: template.id }), {
      code: 'STALE_REVISION',
    });
    cad.undo();
    assert.equal(cad.readSnapshot().motionPrograms, undefined);
    cad.redo();
    assert.equal(cad.readSnapshot().motionPrograms[0].name, template.name);
    await programAccess(cad, { action: 'remove', revision: cad.revision(), id: template.id });
    assert.equal(cad.readSnapshot().motionPrograms, undefined);
  } finally {
    cad.dispose();
  }
});
