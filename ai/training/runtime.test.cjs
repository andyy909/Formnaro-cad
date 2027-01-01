'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { trainingRuntime } = require('../../backend/training-runtime.cjs');

const source = { diagnosticHost: true, app: { isPackaged: false }, env: { FORMNARO_TRAINING_HOME: 'training' } };
const packaged = {
  ...source,
  app: { isPackaged: true },
  manifest: { diagnosticEdition: true, localTrainingEdition: true },
};

test('Training stays out of normal releases, practice, companion and verification windows', () => {
  for (const manifest of [{}, { diagnosticEdition: true }, { localTrainingEdition: true }]) {
    assert.equal(trainingRuntime({ ...packaged, manifest }), null);
  }
  for (const variant of [source, packaged]) {
    for (const overrides of [
      { diagnosticHost: false },
      { practiceChild: true },
      { companion: true },
      { verifyPath: 'test' },
    ]) {
      assert.equal(trainingRuntime({ ...variant, ...overrides }), null);
    }
  }
  assert.deepEqual(trainingRuntime(source), { home: path.resolve('training') });
  assert.equal(trainingRuntime({ ...source, env: {} }), null);
});

test('The local lab loads its own external worker and ignores the development environment', (t) => {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-lab-test-'));
  t.after(() => fs.rmSync(resources, { recursive: true, force: true }));
  const dir = path.join(resources, 'local-training');
  const home = path.join(resources, 'Test mit Leerzeichen');
  const worker = path.join(dir, 'ai', 'training');
  fs.mkdirSync(worker, { recursive: true });
  fs.writeFileSync(path.join(dir, 'runtime-path.txt'), home);
  assert.throws(() => trainingRuntime({ ...packaged, resources }), /unvollständig/);
  fs.writeFileSync(path.join(worker, 'runner.py'), '');
  assert.deepEqual(trainingRuntime({ ...packaged, resources }), { home, source: worker });
});
