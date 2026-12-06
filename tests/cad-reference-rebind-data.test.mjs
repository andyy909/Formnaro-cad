import test from 'node:test';
import assert from 'node:assert/strict';
import { planCadReferenceRebind } from '../src/cad-reference-rebind-data.js';

const hash = (char) => char.repeat(64);
const target = (rootId, path = []) => ({ rootId, path });
const faceReference = (id, rootId = 'body') => ({
  id,
  kind: 'face',
  target: target(rootId),
  selector: { kind: 'face', signature: hash('a'), point: [1, 2, 3], normal: [0, 0, 1], surface: { kind: 'plane' } },
});
const edgeReference = (id, rootId = 'body') => ({
  id,
  kind: 'edge',
  target: target(rootId),
  selector: {
    kind: 'edge',
    signature: hash('b'),
    point: [0, 0, 0],
    curveKind: 'line',
    samples: [0, 1, 2, 3, 4].map((n) => [n, 0, 0]),
  },
});
const sourceReference = (id) => ({ id, kind: 'sketch', target: target('sketch', ['profile']) });
const project = () => ({
  nodes: [{ id: 'body' }, { id: 'sketch' }, { id: 'nested', children: [{ id: 'child' }] }],
  featureReferences: {
    items: [faceReference('face'), edgeReference('edge'), sourceReference('source')],
  },
  joints: { joints: [{ id: 'hinge' }, { id: 'slider' }, { id: 'unused' }] },
});
const request = (features, joints = []) => ({ features, joints });
const throwsCode = (fn, code) => assert.throws(fn, (error) => error.code === code);

test('valid face, edge and construction-source rebinds are cloned while the saved reference record stays authoritative', () => {
  const data = project(),
    input = request(
      [
        {
          id: 'face',
          target: target('body'),
          ray: { origin: [0, 0, 10], direction: [0, 0, -1], near: 1, far: 20, tolerance: 0.01 },
          originTarget: target('body', ['child']),
        },
        { id: 'edge', target: target('body'), edgeSignature: hash('c') },
        { id: 'source', target: target('sketch', ['profile']) },
      ],
      [{ jointId: 'hinge', origin: [1, 2, 3], axis: [0, 1, 0], parentId: 'base', childId: 'lid' }],
    ),
    before = JSON.stringify(input),
    plan = planCadReferenceRebind(data, input);
  assert.equal(plan.features.length, 3);
  assert.equal(plan.features[0].reference, data.featureReferences.items[0]);
  assert.deepEqual(plan.features[0].ray, input.features[0].ray);
  assert.deepEqual(plan.features[0].originTarget, target('body', ['child']));
  assert.equal(plan.features[1].edgeSignature, hash('c'));
  assert.equal(plan.features[2].ray, undefined);
  assert.deepEqual(plan.joints, input.joints);
  assert.deepEqual(plan.geometryRootIds, ['body']);
  assert.equal(JSON.stringify(input), before, 'the request must not be mutated');
});

test('edge rebinds require a complete 64-hex signature and never accept a free ray', () => {
  const data = project();
  for (const signature of [undefined, '', hash('c').slice(1), hash('c').toUpperCase(), 'g'.repeat(64), 123])
    throwsCode(
      () => planCadReferenceRebind(data, request([{ id: 'edge', target: target('body'), edgeSignature: signature }])),
      'REFERENCE_REBIND_INVALID',
    );
  throwsCode(
    () =>
      planCadReferenceRebind(
        data,
        request([{ id: 'edge', target: target('body'), edgeSignature: hash('c'), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } }]),
      ),
    'REFERENCE_REBIND_INVALID',
  );
  throwsCode(
    () => planCadReferenceRebind(data, request([{ id: 'edge', target: target('body') }])),
    'REFERENCE_REBIND_INVALID',
  );
});

test('face rebinds require a finite free ray and clone it away from the caller', () => {
  const data = project(),
    ray = { origin: [199999, -200000, 0], direction: [0, 1, 0], near: 0, far: 0.000001, tolerance: 0 },
    input = request([{ id: 'face', target: target('body'), ray }]),
    plan = planCadReferenceRebind(data, input);
  assert.deepEqual(plan.features[0].ray, ray);
  assert.notEqual(plan.features[0].ray, ray);
  assert.notEqual(plan.features[0].ray.origin, ray.origin);
  assert.equal(plan.features[0].edgeSignature, undefined);
});

test('malformed rays are rejected at every numeric boundary', () => {
  const data = project();
  const invalid = [
    undefined,
    {},
    { origin: [0, 0], direction: [0, 0, 1] },
    { origin: [0, 0, Infinity], direction: [0, 0, 1] },
    { origin: [0, 0, 0], direction: [0, 0, 0] },
    { origin: [0, 0, 0], direction: [1e-11, 0, 0] },
    { origin: [0, 0, 0], direction: [0, 0, 1], near: -1 },
    { origin: [0, 0, 0], direction: [0, 0, 1], near: 5, far: 5 },
    { origin: [0, 0, 0], direction: [0, 0, 1], near: 5, far: 4 },
    { origin: [0, 0, 0], direction: [0, 0, 1], tolerance: -1e-9 },
    { origin: [0, 0, 0], direction: [0, 0, 1], extra: true },
    { origin: [0, 0, 0], direction: [0, 0, 1], near: '1' },
    { origin: [200001, 0, 0], direction: [0, 0, 1] },
  ];
  for (const ray of invalid)
    throwsCode(() => planCadReferenceRebind(data, request([{ id: 'face', target: target('body'), ray }])), 'REFERENCE_REBIND_INVALID');
  const accepted = { origin: [200000, -200000, 0], direction: [0, 0, 1], near: 0, far: 1e-9 };
  assert.doesNotThrow(() => planCadReferenceRebind(data, request([{ id: 'face', target: target('body'), ray: accepted }])));
});

test('spatial selections stay on the finished part while construction sources stay path-qualified', () => {
  const data = project();
  for (const id of ['face', 'edge'])
    throwsCode(
      () =>
        planCadReferenceRebind(
          data,
          request(
            id === 'face'
              ? [{ id, target: target('nested', ['child']), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } }]
              : [{ id, target: target('nested', ['child']), edgeSignature: hash('c') }],
          ),
        ),
      'REFERENCE_REBIND_INVALID',
    );
  throwsCode(
    () =>
      planCadReferenceRebind(
        data,
        request([{ id: 'source', target: target('sketch', ['profile']), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } }]),
      ),
    'REFERENCE_REBIND_INVALID',
  );
  throwsCode(
    () => planCadReferenceRebind(data, request([{ id: 'source', target: target('sketch', ['profile']), edgeSignature: hash('c') }])),
    'REFERENCE_REBIND_INVALID',
  );
  assert.deepEqual(
    planCadReferenceRebind(data, request([{ id: 'source', target: target('sketch', ['profile']) }])).features[0].target,
    target('sketch', ['profile']),
  );
});

test('feature origins are allowed for faces and bores only and must belong to the same finished part', () => {
  const data = project(),
    bore = { id: 'bore', kind: 'bore', target: target('body'), selector: { kind: 'face' } };
  data.featureReferences.items.push(bore);
  const base = { id: 'face', target: target('body'), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } };
  assert.deepEqual(
    planCadReferenceRebind(data, request([{ ...base, originTarget: target('body') }])).features[0].originTarget,
    target('body'),
  );
  assert.equal(planCadReferenceRebind(data, request([{ ...base, originTarget: null }])).features[0].originTarget, null);
  assert.deepEqual(
    planCadReferenceRebind(data, request([{ id: 'bore', target: target('body'), ray: base.ray, originTarget: target('body') }]))
      .features[0].target,
    target('body'),
  );
  throwsCode(
    () => planCadReferenceRebind(data, request([{ ...base, originTarget: target('other') }])),
    'REFERENCE_REBIND_INVALID',
  );
  throwsCode(
    () => planCadReferenceRebind(data, request([{ id: 'edge', target: target('body'), edgeSignature: hash('c'), originTarget: null }])),
    'REFERENCE_REBIND_INVALID',
  );
  throwsCode(
    () =>
      planCadReferenceRebind(
        data,
        request([{ id: 'source', target: target('sketch', ['profile']), originTarget: target('sketch', ['profile']) }]),
      ),
    'REFERENCE_REBIND_INVALID',
  );
});

test('duplicate IDs, empty requests, unknown fields and non-plain request objects are rejected', () => {
  const data = project(),
    face = { id: 'face', target: target('body'), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } };
  throwsCode(() => planCadReferenceRebind(data, request([face, { ...face }])), 'REFERENCE_REBIND_INVALID');
  throwsCode(
    () =>
      planCadReferenceRebind(
        data,
        request([], [
          { jointId: 'hinge', origin: [0, 0, 0], axis: [0, 1, 0] },
          { jointId: 'hinge', origin: [0, 0, 0], axis: [0, 1, 0] },
        ]),
      ),
    'REFERENCE_REBIND_INVALID',
  );
  throwsCode(() => planCadReferenceRebind(data, request([])), 'REFERENCE_REBIND_INVALID');
  throwsCode(() => planCadReferenceRebind(data, { features: [], joints: [], extra: 1 }), 'REFERENCE_REBIND_INVALID');
  throwsCode(() => planCadReferenceRebind(data, { features: null, joints: [] }), 'REFERENCE_REBIND_INVALID');
  throwsCode(() => planCadReferenceRebind(data, { features: [face], joints: null }), 'REFERENCE_REBIND_INVALID');
  class Request {
    constructor() {
      this.features = [face];
      this.joints = [];
    }
  }
  throwsCode(() => planCadReferenceRebind(data, new Request()), 'REFERENCE_REBIND_INVALID');
  throwsCode(() => planCadReferenceRebind(data, undefined), 'REFERENCE_REBIND_INVALID');
});

test('saved references and joints must exist before a rebind can quote them', () => {
  const data = project();
  throwsCode(
    () =>
      planCadReferenceRebind(
        data,
        request([{ id: 'missing', target: target('body'), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } }]),
      ),
    'REFERENCE_REBIND_INVALID',
  );
  throwsCode(
    () => planCadReferenceRebind(data, request([], [{ jointId: 'missing', origin: [0, 0, 0], axis: [0, 1, 0] }])),
    'REFERENCE_REBIND_INVALID',
  );
  const noProjectReferences = { joints: { joints: [{ id: 'hinge' }] } };
  throwsCode(
    () =>
      planCadReferenceRebind(
        noProjectReferences,
        request([{ id: 'face', target: target('body'), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } }]),
      ),
    'REFERENCE_REBIND_INVALID',
  );
  const noJoints = { featureReferences: { items: [sourceReference('source')] } };
  throwsCode(
    () => planCadReferenceRebind(noJoints, request([], [{ jointId: 'hinge', origin: [0, 0, 0], axis: [0, 1, 0] }])),
    'REFERENCE_REBIND_INVALID',
  );
});

test('joint rebinds need a world origin, a non-zero axis and bounded optional part IDs', () => {
  const data = project(),
    joint = { jointId: 'slice' };
  data.joints.joints.push({ id: 'slice' });
  assert.deepEqual(
    planCadReferenceRebind(data, request([], [{ ...joint, origin: [1, -2, 3], axis: [0, 0, 1] }])).joints,
    [{ ...joint, origin: [1, -2, 3], axis: [0, 0, 1] }],
  );
  const invalid = [
    { ...joint, origin: [1, 2], axis: [0, 0, 1] },
    { ...joint, origin: [1, 2, 3], axis: [0, 0, 0] },
    { ...joint, origin: [1, 2, 3], axis: [0, 0, 1e-11] },
    { ...joint, origin: [1, 2, Number.NaN], axis: [0, 0, 1] },
    { ...joint, origin: [1, 2, 3], axis: [0, 0, 1], parentId: '' },
    { ...joint, origin: [1, 2, 3], axis: [0, 0, 1], childId: 'x'.repeat(201) },
    { ...joint, origin: [1, 2, 3], axis: [0, 0, 1], parentId: 7 },
    { ...joint, origin: [1, 2, 3], axis: [0, 0, 1], extra: true },
  ];
  for (const entry of invalid)
    throwsCode(() => planCadReferenceRebind(data, request([], [entry])), 'REFERENCE_REBIND_INVALID');
  assert.equal(
    planCadReferenceRebind(data, request([], [{ ...joint, origin: [0, 0, 0], axis: [0, 0, 2] }])).joints[0].axis[2],
    2,
  );
});

test('feature and joint budgets are exact: 32/256 accepted and one more rejected', () => {
  const features = Array.from({ length: 33 }, (_, index) => faceReference('extra-' + index)),
    joints = Array.from({ length: 257 }, (_, index) => ({ id: 'joint-' + index }));
  const data = { featureReferences: { items: features }, joints: { joints } },
    faceBindings = features.map((reference) => ({
      id: reference.id,
      target: target('body'),
      ray: { origin: [0, 0, 0], direction: [0, 0, 1] },
    })),
    jointBindings = joints.map((joint) => ({ jointId: joint.id, origin: [0, 0, 0], axis: [0, 1, 0] }));
  assert.equal(planCadReferenceRebind(data, request(faceBindings.slice(0, 32))).features.length, 32);
  throwsCode(() => planCadReferenceRebind(data, request(faceBindings)), 'REFERENCE_REBIND_INVALID');
  assert.equal(planCadReferenceRebind(data, request([], jointBindings.slice(0, 256))).joints.length, 256);
  throwsCode(() => planCadReferenceRebind(data, request([], jointBindings)), 'REFERENCE_REBIND_INVALID');
  const duplicateRoot = planCadReferenceRebind(
    data,
    request([
      { id: 'extra-0', target: target('body'), ray: { origin: [0, 0, 0], direction: [0, 0, 1] } },
      { id: 'extra-1', target: target('body'), ray: { origin: [1, 0, 0], direction: [0, 0, 1] } },
    ]),
  );
  assert.deepEqual(duplicateRoot.geometryRootIds, ['body']);
});
