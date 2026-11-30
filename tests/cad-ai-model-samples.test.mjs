import test from 'node:test';
import assert from 'node:assert/strict';
import { modelPracticeSample } from '../src/cad-ai-model-samples.js';

const CATALOG = {
  'mistral-vibe:mistral-large-4': { cad: [3, 3], photo: [1, 1] },
  'https://api.deepseek.com:deepseek-flash': { cad: [10, 15], photo: [3, 4] },
};

test('The historical catalog returns exact CAD and photo practice profiles', () => {
  for (const [key, expected] of Object.entries(CATALOG)) {
    const separator = key.indexOf(':');
    const provider = key.slice(0, separator);
    const model = key.slice(separator + 1);
    assert.deepEqual(modelPracticeSample(provider, model, 'cad'), expected.cad, key + ' cad');
    assert.deepEqual(modelPracticeSample(provider, model, 'photo'), expected.photo, key + ' photo');
  }
});

test('Unknown providers, models and scopes return undefined instead of a default sample', () => {
  const unknown = [
    ['unknown', 'model', 'cad'],
    ['mistral-vibe', 'mistral-large-4-mini', 'cad'],
    ['mistral-vibe', 'mistral-large-4', 'drawing'],
    ['mistral-vibe', 'mistral-large-4', undefined],
    ['mistral-vibe', 'mistral-large-4', ''],
    ['', '', 'cad'],
  ];
  for (const args of unknown) assert.equal(modelPracticeSample(...args), undefined, JSON.stringify(args));
});

test('Provider and model lookup is exact, case-sensitive and does not trim whitespace', () => {
  assert.equal(modelPracticeSample('Mistral-Vibe', 'mistral-large-4', 'cad'), undefined);
  assert.equal(modelPracticeSample('mistral-vibe', 'Mistral-Large-4', 'cad'), undefined);
  assert.equal(modelPracticeSample(' mistral-vibe', 'mistral-large-4', 'cad'), undefined);
  assert.equal(modelPracticeSample('mistral-vibe ', 'mistral-large-4', 'cad'), undefined);
  assert.equal(modelPracticeSample('mistral-vibe', 'mistral-large-4 ', 'cad'), undefined);
  assert.equal(modelPracticeSample('https://api.deepseek.com', 'deepseek-flash-preview', 'photo'), undefined);
});

test('Prototype and inherited object names never resolve to a sample', () => {
  for (const name of ['__proto__', 'constructor', 'prototype', 'toString', 'hasOwnProperty', 'valueOf'])
    for (const scope of ['cad', 'photo'])
      assert.equal(modelPracticeSample(name, name, scope), undefined, name + '/' + scope);
  assert.equal(modelPracticeSample('mistral-vibe', '__proto__', 'cad'), undefined);
  assert.equal(modelPracticeSample('__proto__', 'mistral-large-4', 'cad'), undefined);
});

test('Non-string lookups do not crash and only exact concatenations hit the catalog', () => {
  for (const args of [
    [null, null, 'cad'],
    [undefined, undefined, 'cad'],
    [0, 0, 'cad'],
    [NaN, NaN, 'cad'],
    [true, false, 'photo'],
    ['mistral-vibe', null, 'cad'],
    ['mistral-vibe', 4, 'cad'],
  ])
    assert.equal(modelPracticeSample(...args), undefined, JSON.stringify(args));
});

test('Every sample is a pair of non-negative safe integers with attempts not above the total', () => {
  for (const [key, expected] of Object.entries(CATALOG)) {
    const separator = key.indexOf(':');
    for (const scope of ['cad', 'photo']) {
      const value = modelPracticeSample(key.slice(0, separator), key.slice(separator + 1), scope);
      assert.equal(Array.isArray(value), true, key + '/' + scope);
      assert.equal(value.length, 2, key + '/' + scope);
      for (const n of value) {
        assert.equal(Number.isSafeInteger(n), true);
        assert.ok(n >= 0);
      }
      assert.ok(value[0] <= value[1], key + '/' + scope + ' sample counts');
    }
  }
});

test('Lookup is deterministic and each scope returns an independent stable reference', () => {
  const cad = modelPracticeSample('https://api.deepseek.com', 'deepseek-flash', 'cad');
  const photo = modelPracticeSample('https://api.deepseek.com', 'deepseek-flash', 'photo');
  assert.notEqual(cad, photo);
  for (let i = 0; i < 100; i++) {
    assert.equal(modelPracticeSample('https://api.deepseek.com', 'deepseek-flash', 'cad'), cad);
    assert.deepEqual(cad, [10, 15]);
    assert.deepEqual(photo, [3, 4]);
  }
  assert.deepEqual(structuredClone(cad), cad);
});

test('Colon-containing lookups do not alias the two catalog entries', () => {
  assert.equal(modelPracticeSample('mistral-vibe:mistral-large-4', 'https', 'cad'), undefined);
  assert.equal(modelPracticeSample('mistral-vibe', 'mistral-large-4:photo', 'cad'), undefined);
  assert.deepEqual(modelPracticeSample('mistral-vibe', 'mistral-large-4', 'photo'), [1, 1]);
  assert.deepEqual(modelPracticeSample('https://api.deepseek.com', 'deepseek-flash', 'photo'), [3, 4]);
});
