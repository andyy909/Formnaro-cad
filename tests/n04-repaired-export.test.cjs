const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path'),
  os = require('node:os');
const { createStlConverter } = require('../backend/stl-converter.cjs');
const fixture = path.resolve(__dirname, 'fixtures/n03b-outer-skin-process.cjs');
const args = (target_faces) => ({
  id: 'n04-export',
  name: 'Halter.stl',
  bytes: new Uint8Array([1, 2, 3]),
  options: { unit: 1, tolerance: 0.15, mode: 'auto', rounds: 'keep', repair: true, fallback: true, samples: 6000, target_faces },
});
async function context() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'formnaro-n04-export-'));
  return {
    root,
    runner: createStlConverter({ command: process.execPath, prefix: [fixture], tempRoot: root }),
    dispose: () => fs.rm(root, { recursive: true, force: true }),
  };
}

test('N04 repaired 3MF is hash-checked and reported next to the repaired STL', async () => {
  const c = await context();
  try {
    const value = await c.runner.convert(args(500));
    assert.equal(value.report.repaired_mesh, 'Halter.repariert.stl');
    assert.equal(value.report.repaired_3mf, 'Halter.repariert.3mf');
    assert.equal(Buffer.from(value.artifacts.repaired_3mf).toString(), 'repaired-3mf-package');
    assert.equal(Buffer.from(value.artifacts.repaired_stl).toString(), 'repaired-stl');
    assert.match(value.report.repair_fassung.repaired_stl_sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(await fs.readdir(c.root), []);
  } finally {
    await c.dispose();
  }
});

test('N04 an unaccepted repair leaves no accepted export and no files behind', async () => {
  const c = await context();
  try {
    await assert.rejects(c.runner.convert(args(506)), /Reparatur abgelehnt/);
    assert.deepEqual(await fs.readdir(c.root), []);
  } finally {
    await c.dispose();
  }
});
