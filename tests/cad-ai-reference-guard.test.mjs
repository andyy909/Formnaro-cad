import test from 'node:test';
import assert from 'node:assert/strict';
import {hasTransientCadReference, rejectStaleCadReferences} from '../src/cad-ai-reference-guard.js';

const STALE = error => error?.code === 'STALE_CAD_REFERENCE';
const referenceKeys = ['reference', 'sourceReference', 'targetReference', 'positionReference', 'stopReference'];
const deepFreeze = value => {
  if (value && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
};

test('Scalars, empty containers and non-CAD payloads are never transient references', () => {
  for (const value of [undefined, null, false, true, 0, 42, 'reference', 'ai-ref:abc', [], [[]], {}, {op: 'modeling'}, {op: 'modeling', operation: {}}])
    assert.equal(hasTransientCadReference(value), false, JSON.stringify(value));
});

test('Every reference key is detected with a token object or a face index object', () => {
  for (const key of referenceKeys) {
    assert.equal(hasTransientCadReference({op: 'create', [key]: {token: 'ai-ref:abcdef'}}), true, key + ' token');
    assert.equal(hasTransientCadReference({op: 'create', [key]: {faceIndex: 0}}), true, key + ' faceIndex');
  }
});

test('Transient references are found in nested arrays inside a multi-command proposal', () => {
  const proposal = {
    kind: 'batch',
    commands: [
      {op: 'create', type: 'box', size: [10, 10, 10]},
      {op: 'modeling', id: 'outer', operation: {kind: 'fillet', args: [{radius: 1, targetReference: {token: 'ai-ref:1'}}]}},
    ],
  };
  assert.equal(hasTransientCadReference(proposal), true);
  assert.equal(hasTransientCadReference(proposal.commands[1].operation.args), true);
  assert.equal(hasTransientCadReference(proposal.commands[0]), false);
});

test('Modeling face indices count as transient only at the operation level', () => {
  assert.equal(hasTransientCadReference({op: 'modeling', operation: {faceIndex: 2}}), true);
  assert.equal(hasTransientCadReference({op: 'modeling', operation: {faceIndices: [0, 3]}}), true);
  assert.equal(hasTransientCadReference({op: 'modeling', operation: {faceIndex: 0}}), true);
  assert.equal(hasTransientCadReference({op: 'modeling', operation: {faceToken: 'ai-ref:1'}}), false);
  assert.equal(hasTransientCadReference({op: 'modeling', operation: {args: {faceIndex: 2}}}), false);
  assert.equal(hasTransientCadReference({op: 'create', operation: {faceIndex: 2}}), false);
  assert.equal(hasTransientCadReference({op: 'modeling', type: 'faceIndex'}), false);
});

test('Reference keys only count when they carry a token or face index object', () => {
  for (const value of [{reference: 'token'}, {reference: 0}, {reference: null}, {reference: [1, 2]}, {reference: {}}])
    assert.equal(hasTransientCadReference(value), false, JSON.stringify(value));
  assert.equal(hasTransientCadReference({reference: {token: ''}}), true);
  assert.equal(hasTransientCadReference({sourceReference: {faceIndex: 7, extra: true}}), true);
});

test('Unknown token-bearing keys and boundary face keys are ignored', () => {
  assert.equal(hasTransientCadReference({token: 'ai-ref:1'}), false);
  assert.equal(hasTransientCadReference({faceIndex: 3}), false);
  assert.equal(hasTransientCadReference({node: {token: 'ai-ref:1'}}), false);
  assert.equal(hasTransientCadReference({selection: [{id: 'x', face: 1}]}), false);
});

test('Detection is deterministic and never mutates a frozen payload', () => {
  const command = deepFreeze({op: 'modeling', operation: {kind: 'chamfer', reference: {token: 'ai-ref:frozen'}}});
  const before = JSON.stringify(command);
  for (let i = 0; i < 5; i++) assert.equal(hasTransientCadReference(command), true);
  assert.equal(JSON.stringify(command), before);
});

test('Stale references are rejected only after a previous mutating command', () => {
  const command = {op: 'create', sourceReference: {token: 'ai-ref:1'}};
  assert.equal(rejectStaleCadReferences(command, false), undefined);
  assert.equal(rejectStaleCadReferences({op: 'create', size: [1, 2, 3]}, true), undefined);
  for (const key of referenceKeys) {
    assert.throws(
      () => rejectStaleCadReferences({op: 'create', [key]: {token: 'ai-ref:1'}}, true),
      error => STALE(error) && /veraltet/.test(error.message),
      key,
    );
  }
});

test('A proposal is walked per command: stale references fail, freshly rebuilt commands pass', () => {
  const commands = [
    {op: 'create', type: 'box', size: [10, 10, 10], as: 'base'},
    {op: 'modeling', id: 'base', operation: {kind: 'fillet', faceIndex: 1, radius: 1}},
    {op: 'create', type: 'cylinder', radius: 2, height: 5, positionReference: {token: 'ai-ref:1'}},
    {op: 'create', type: 'cylinder', radius: 2, height: 5, position: [0, 0, 10]},
  ];
  const rejected = [];
  commands.forEach((command, index) => {
    try {
      rejectStaleCadReferences(command, index > 0);
    } catch (error) {
      rejected.push([index, error.code]);
    }
  });
  assert.deepEqual(rejected, [[1, 'STALE_CAD_REFERENCE'], [2, 'STALE_CAD_REFERENCE']]);
  assert.equal(rejectStaleCadReferences(commands[3], true), undefined);
});

test('Large command arrays stay correct at both ends and in later nesting', () => {
  const clean = Array.from({length: 5000}, (_, i) => ({op: 'create', type: 'box', size: [i + 1, 1, 1]}));
  assert.equal(hasTransientCadReference(clean), false);
  clean[4999] = {op: 'modeling', operation: {faceIndices: [0, 1]}};
  assert.equal(hasTransientCadReference(clean), true);
  const nested = Array.from({length: 2000}, (_, i) => ({commands: [{op: 'create', size: [i, 1, 1]}]}));
  assert.equal(hasTransientCadReference(nested), false);
  nested.push({commands: [{op: 'create', targetReference: {faceIndex: 4}}]});
  assert.equal(hasTransientCadReference(nested), true);
});
