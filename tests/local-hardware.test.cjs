const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const cp = require('node:child_process');

function harness(t, exit) {
  const devices = [];
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-hardware-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  t.mock.method(cp, 'spawn', (_exe, args, options) => {
    const child = new EventEmitter();
    for (const name of ['stdin', 'stdout', 'stderr']) child[name] = new PassThrough();
    const device = options.env.FORMNARO_AI_DEVICE;
    devices.push(device);
    if (args.includes('--resident')) {
      child.stdin.on('data', (chunk) => {
        const { id } = JSON.parse(chunk);
        const response =
          device === 'auto'
            ? { error: 'CUDA out of memory', retryCPU: true }
            : { status: { gpu: 'CPU' }, answer: { answer: 'test' } };
        child.stdout.write(JSON.stringify({ request: id, ...response }) + '\n');
      });
      child.stdin.on('end', () => child.emit('close', 0));
    } else setImmediate(() => child.emit('close', device === 'auto' ? exit : 1));
    return child;
  });
  for (const name of ['ai-resident', 'ai-training'])
    delete require.cache[require.resolve('../backend/' + name + '.cjs')];
  return { tmp, devices };
}

test('A resident CUDA fault restarts once on CPU and repeats the request', async (t) => {
  const { tmp, devices } = harness(t);
  const worker = require('../backend/ai-resident.cjs').createResident(process.execPath, tmp, tmp, tmp);
  const result = await worker.request({ parent: 'base', text: 'Box' });
  assert.equal(result.answer, 'test');
  assert.equal(worker.state().gpu, 'CPU');
  await worker.release();
  assert.deepEqual(devices, ['auto', 'cpu']);
});

for (const code of [1, 78])
  test('Trainer retry policy for exit ' + code, async (t) => {
    const { tmp, devices } = harness(t, code);
    fs.writeFileSync(path.join(tmp, 'model.safetensors'), 'test');
    const home = path.join(tmp, '.venv', 'Scripts');
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(path.join(home, 'python.exe'), 'test');
    fs.mkdirSync(path.join(tmp, 'Qwen3-0.6B'));
    fs.copyFileSync(path.join(tmp, 'model.safetensors'), path.join(tmp, 'Qwen3-0.6B', 'model.safetensors'));
    const lab = require('../backend/ai-training.cjs').createTraining(tmp, tmp, tmp);
    lab.api({ action: 'start', mode: 'train', count: 400, epochs: 1, parent: 'base', repeat: 0, name: 'Auto' });
    for (let i = 0; i < 20 && lab.api({ action: 'state' }).current.running; i++)
      await new Promise((r) => setImmediate(r));
    assert.equal(lab.api({ action: 'state' }).current.phase, 'error');
    assert.deepEqual(devices, code === 78 ? ['auto', 'cpu'] : ['auto']);
    assert.equal(lab.api({ action: 'state' }).records.length, 0);
  });
