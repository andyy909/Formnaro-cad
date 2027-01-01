const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createCuda } = require('../backend/local-ai-cuda.cjs');

function requirements(suffix) {
  return fs.readFileSync(path.join(__dirname, '../ai/training/requirements' + suffix + '.txt'), 'utf8')
    .trim().split(/\r?\n/).sort();
}

test('CPU and CUDA environments differ only by the PyTorch build', () => {
  const cpu = requirements('-cpu');
  assert.ok(cpu.includes('torch==2.14.1+cpu'));
  assert.ok(cpu.includes('transformers==5.27.1'));
  assert.ok(cpu.includes('setuptools==84.2.1'));
  const cuda = cpu.map((pin) => pin.replace('+cpu', '+cu130'));
  assert.deepEqual(requirements('-auto'), cuda);
  assert.deepEqual(requirements(''), cuda);
});

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-cuda-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, 'runtime');
  const script = path.join(root, 'worker/cuda_setup.py');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.mkdirSync(path.join(root, 'python'));
  return { dir, root, script, cuda: createCuda(root, dir), signal: new AbortController().signal };
}
test('Missing GPU probe keeps CPU usable without any network request', async (t) => {
  const { cuda, signal } = setup(t);
  const net = t.mock.method(global, 'fetch', () => {
    throw Error('network');
  });
  await cuda.check(signal);
  assert.equal(cuda.state().name, '');
  assert.equal(cuda.location(), '');
  await assert.rejects(
    cuda.install(signal, () => {}),
    /GPU/,
  );
  assert.equal(net.mock.callCount(), 0);
});

// Simulate a driver response without requiring an NVIDIA card on CI.
function withDriver(t, dir) {
  const cp = require('node:child_process');
  const key = require.resolve('../backend/local-ai-cuda.cjs');
  const original = require.cache[key];
  delete require.cache[key];
  t.after(() => {
    require.cache[key] = original;
  });
  const previous = cp.execFile;
  const exec = (cp.execFile = t.mock.fn((exe, args, opts, done) => {
    assert.equal(args.length, 3);
    done(null, { stdout: 'RTX test' });
  }));
  try {
    return { cuda: require(key).createCuda('runtime', dir), exec };
  } finally {
    cp.execFile = previous;
  }
}

test('CUDA is opt-in and damaged bytes cannot trigger extraction', async (t) => {
  const { dir, signal } = setup(t);
  const { cuda, exec } = withDriver(t, dir);
  const net = t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(new URL(url).hostname, 'download-r2.pytorch.org');
    assert.equal(decodeURIComponent(new URL(url).pathname), '/whl/cu130/torch-2.14.1+cu130-cp312-cp312-win_amd64.whl');
    assert.equal(options.redirect, 'error');
    return new Response('invalid');
  });
  await cuda.check(signal);
  assert.equal(cuda.state().name, 'RTX test');
  assert.equal(net.mock.callCount(), 0);
  await assert.rejects(
    cuda.install(signal, () => {}),
    /Prüfsumme/,
  );
  assert.equal(exec.mock.callCount(), 1);
  assert.equal(cuda.location(), '');
  assert.equal(cuda.state().installed, false);
});

test('Cancellation before download preserves CPU mode', async (t) => {
  const { dir, signal } = setup(t);
  const { cuda } = withDriver(t, dir);
  const net = t.mock.method(global, 'fetch', () => {
    throw Error('network');
  });
  await cuda.check(signal);
  await assert.rejects(
    cuda.install(AbortSignal.abort(), () => {}),
    { name: 'AbortError' },
  );
  assert.equal(net.mock.callCount(), 0);
  assert.equal(cuda.location(), '');
});
