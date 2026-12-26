import test from 'node:test';
import assert from 'node:assert/strict';
import { create, createController, testNativeAssembly } from './cad-machine-fixture.mjs';
import { compileCadJointMotion } from '../src/cad-joints-data.js';
import { cadRecipeForShape } from '../src/cad-form-controls.js';
import { nutRotation } from '../src/cad-machine-parts-transmission.js';
import { expandMachineParts, machinePartsCatalog, machinePartsSchema } from '../src/cad-machine-parts.js';

test('All catalog examples expand to bounded native commands with unambiguous aliases', () => {
  assert.equal(Object.keys(machinePartsCatalog).length, 10);
  assert.deepEqual(Object.keys(machinePartsCatalog), machinePartsSchema.properties.type.enum);
  for (const { example } of Object.values(machinePartsCatalog)) {
    const commands = expandMachineParts(example);
    assert(commands.length <= 200);
    assert(commands.every((c) => ['create', 'group', 'joint'].includes(c.op)));
    for (const c of commands) if (c.op === 'create') assert.doesNotThrow(() => cadRecipeForShape(c.type, c));
    const aliases = commands.map((c) => c.as).filter(Boolean);
    assert.equal(aliases.length, new Set(aliases).size);
    assert(aliases.includes(example.as));
  }
});
test('Sub-degree thread offsets and handedness are respected along all axes', () => {
  for (const hand of ['right', 'left'])
    for (const axis of ['X', 'Y', 'Z']) {
      const c = expandMachineParts(
        create('screwDrive', { hand, starts: 2, pitch: 3, length: 51.25, nutLength: 11 }, axis),
      );
      const sign = hand === 'right' ? 1 : -1;
      const drive = c.find((o) => o.action === 'drive-create').drive;
      assert.equal(drive.direction, -sign);
      assert.deepEqual(
        c.find((o) => o.joint?.kind === 'prismatic').joint.axis.map((v) => Math.round(Math.abs(v))),
        ['X', 'Y', 'Z'].map((k) => Number(k === axis)),
      );
      const theta = nutRotation(20.125, 3, 2, hand)[2];
      assert(Math.abs((20.125 - (sign * theta * 6) / 360) / 3 - 7) < 1e-8);
    }
});
test('Invalid dimensions and unknown fields are rejected before creating geometry', () => {
  for (const bad of [
    create('constructor'),
    create('shaft', { keyDepth: 18 }),
    create('shaft', { jornual: 16 }),
    create('bearing', { rollers: 8.5 }),
    create('linearGuide', { length: 31, carriage: 40 }),
    create('shaft', { length: NaN }),
    create('gearPair', { boreB: 100 }),
    create('cable', { links: 99 }),
    create('bearing', {}, 'U'),
    { ...create('shaft'), as: '123' },
    { ...create('bearing'), parentId: '  ' },
    { ...create('shaft'), pos: [1, 2] },
  ])
    assert.throws(() => expandMachineParts(bad), { code: 'MACHINE_PART_INVALID' });
});

test('A complete linear guide can be mounted to a carrier alias and follows its motion', async () => {
  const cad = createController();
  try {
    const commands = [
      { op: 'create', type: 'box', as: 'base', size: [10, 10, 10], pos: [0, -20, 0] },
      { op: 'create', type: 'box', as: 'carrier', size: [10, 10, 10], pos: [0, -10, 0] },
      {
        op: 'joint',
        action: 'create',
        joint: {
          id: 'slide',
          kind: 'prismatic',
          parentId: '$base',
          childId: '$carrier',
          axis: [1, 0, 0],
          origin: [0, 0, 0],
          limits: { min: -20, max: 20 },
        },
      },
      ...expandMachineParts({ ...create('linearGuide'), parentId: '$carrier' }),
    ];
    const preview = await cad.preview({ kind: 'batch', commands }, { intermediateDisplay: 'final' });
    const motion = compileCadJointMotion(preview.project).preview([
      { jointId: 'slide', value: 5 },
      { jointId: 'test_travel', value: 7 },
    ]);
    const shift = (key) => motion.placements.find((p) => p.rootId === preview.aliases[key]).delta.slice(12, 15);
    assert.deepEqual(shift('test'), [5, 0, 0]);
    assert.deepEqual(shift('test_slide'), [5, 0, 7]);
  } finally {
    cad.dispose();
  }
});

// Keep expensive native geometry in separate files under the per-file CI limit.
for (const type of Object.keys(machinePartsCatalog)) {
  if (!['screwDrive', 'boltedJoint', 'gearPair', 'driveUnit'].includes(type)) testNativeAssembly(type);
}
