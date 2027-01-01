const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path');
const { createHash } = require('node:crypto');
const { installModel, files, total } = require('../backend/local-ai-download.cjs');
const name = 'model.safetensors',
  list = [{ name, bytes: 6, sha256: createHash('sha256').update('abcdef').digest('hex') }];
function setup(t) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-model-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, name),
    part = file + '.part';
  return { file, part, run: (get, signal) => installModel(dir, { list, get, signal }) };
}
test('Pinned Qwen release has the required files', () => {
  assert.equal(files.length, 6);
  assert.equal(total, 1514745022);
  for (const f of files) {
    assert.match(f.sha256, /^[a-f0-9]{64}$/);
    assert.equal(path.basename(f.name), f.name);
  }
});
test('Resume exact range and reopen offline', async (t) => {
  const { file, part, run } = setup(t);
  fs.writeFileSync(part, 'abc');
  await run(async (f, n) => {
    assert.equal(n, 3);
    return new Response('def', { status: 206, headers: { 'content-range': 'bytes 3-5/6' } });
  });
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcdef');
  await run(() => assert.fail('offline'));
});
test('Restart on full response, reject corrupt and wrong ranges', async (t) => {
  const { file, part, run } = setup(t);
  fs.writeFileSync(part, 'abc');
  await assert.rejects(run(() => new Response('def', { status: 206, headers: { 'content-range': 'bytes 1-3/6' } })));
  assert.equal(fs.readFileSync(part, 'utf8'), 'abc');
  await assert.rejects(
    run(() => new Response('abcdeg')),
    /Prüfsumme/,
  );
  assert.equal(fs.existsSync(file), false);
  fs.writeFileSync(part, 'abc');
  await run(() => new Response('abcdef'));
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcdef');
});
test('Cancel never publishes incomplete weights', async (t) => {
  const { file, run } = setup(t),
    ctrl = new AbortController();
  await assert.rejects(
    run(() => {
      ctrl.abort();
      return new Response('abcdef');
    }, ctrl.signal),
  );
  assert.equal(fs.existsSync(file), false);
});
test('Retry an interrupted connection and reject redirects to other hosts', async (t) => {
  const { run, file } = setup(t);
  let attempts = 0;
  const mock = t.mock.method(globalThis, 'fetch', async () => {
    if (!attempts++) throw new TypeError('fetch failed');
    return new Response('abcdef');
  });
  await run();
  assert.equal(attempts, 2);
  fs.unlinkSync(file);
  mock.mock.mockImplementation(
    async () => new Response(null, { status: 302, headers: { location: 'https://example.org/weights' } }),
  );
  await assert.rejects(run(), /Weiterleitung/);
  assert.equal(fs.existsSync(file), false);
});
