const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
test('Windows release requires 16 verified adapters and rejects missing or corrupt input', async (t) => {
  const { verifyModules } = await import('../scripts/setup-local-ai.mjs');
  assert.equal(verifyModules().size, 16);
  const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-package-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  assert.throws(() => verifyModules(temp), /ENOENT/);
  const m = JSON.parse(fs.readFileSync('packaging/ai-modules/modules.json'));
  m.hashes[m.stack.core] = '0'.repeat(64);
  const file = path.join(temp, 'modules.json');
  fs.writeFileSync(file, JSON.stringify(m));
  assert.throws(() => verifyModules('packaging/ai-modules', file), { code: 'ERR_ASSERTION' });
});
test('examples resume on click, reject bad data and reuse verified local files', async (t) => {
  const { exampleFile } = require('../backend/optional-downloads.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-example-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sha256 = require('node:crypto').createHash('sha256').update('data').digest('hex');
  const entry = { file: 'demo.fnpack', bytes: 4, sha256 };
  const expected = path.join(dir, sha256, entry.file);
  let count = 0;
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url.href, 'https://formnaro.de/downloads/beispiele/' + sha256 + '/demo.fnpack');
    if (++count === 1) return new Response('oops');
    if (count === 2) {
      assert.equal(options.headers.Range, 'bytes=2-');
      return new Response('ta', { status: 206, headers: { 'content-range': 'bytes 2-3/4' } });
    }
    return new Response('data');
  });
  await assert.rejects(exampleFile(entry, dir), /konnte nicht geladen/);
  assert.equal(fs.existsSync(expected), false);
  fs.writeFileSync(expected + '.part', 'da');
  assert.equal(await exampleFile(entry, dir), expected);
  assert.equal(await exampleFile(entry, dir), expected);
  assert.equal(count, 2);
  fs.writeFileSync(expected, 'oops');
  assert.equal(fs.readFileSync(await exampleFile(entry, dir), 'utf8'), 'data');
  assert.equal(count, 3);
});

test('module download reuses good files and repairs a corrupt adapter', async (t) => {
  const { createModules } = require('../backend/optional-downloads.cjs');
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-adapter-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = require('node:crypto').randomUUID();
  const sha256 = require('node:crypto').createHash('sha256').update('data').digest('hex');
  const files = {};
  for (const name of ['adapter_config.json', 'adapter_model.safetensors'])
    files[id + '/' + name] = { bytes: 4, sha256 };
  const modules = createModules(dir, { hashes: { [id]: sha256 }, files });
  const calls = [];
  t.mock.method(global, 'fetch', async (url) => {
    calls.push(url.href);
    return new Response('data');
  });
  assert.equal(await modules.check(), false);
  assert.deepEqual(calls, []);
  await modules.install(undefined, () => {});
  assert.equal(await modules.check(), true);
  fs.writeFileSync(path.join(dir, id, 'adapter_model.safetensors'), 'oops');
  assert.equal(await modules.check(), false);
  await modules.install(undefined, () => {});
  assert.equal(await modules.check(), true);
  assert.equal(calls.length, 3);
  assert.equal(calls[2], 'https://formnaro.de/downloads/qwen/14e/' + id + '/adapter_model.safetensors');
});

test('compact installer verifies local and remote ZIPs before publishing a package', async (t) => {
  const { install, hasPackage } = require('../backend/compact.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-compact-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const id = 'converter';
  const zip = path.join(root, 'local.zip');
  const digest = require('node:crypto').createHash('sha256').update('good').digest('hex');
  const catalog = {
    tag: 'v0.173.0-r18',
    packages: {
      converter: {
        name: 'converter.zip',
        bytes: 4,
        sha256: digest,
        files: {
          'Formnaro-Konverter.exe': [7, require('node:crypto').createHash('sha256').update('example').digest('hex')],
        },
      },
    },
  };
  let requests = 0;
  let extracts = 0;
  const config = {
    root,
    id,
    catalog,
    signal: new AbortController().signal,
    progress: () => {},
    get: async (url) => {
      assert.equal(url, 'https://github.com/andyy909/Formnaro-cad/releases/download/v0.173.0-r18/converter.zip');
      return new Response(++requests === 1 ? 'evil' : 'good');
    },
    extract: async (file, target) => {
      assert.equal(fs.readFileSync(file, 'utf8'), 'good');
      extracts++;
      fs.writeFileSync(path.join(target, 'Formnaro-Konverter.exe'), 'example');
    },
  };
  fs.writeFileSync(zip, 'evil');
  await assert.rejects(install({ ...config, file: zip }), /Prüfsumme/);
  await assert.rejects(install(config), /Prüfsumme/);
  assert.equal(extracts, 0);
  assert.equal(await hasPackage(root, id, catalog), false);
  assert.deepEqual(fs.readdirSync(root), ['local.zip']);
  fs.writeFileSync(zip, 'good');
  await assert.rejects(
    install({
      ...config,
      file: zip,
      extract: async () => {
        throw Error('interrupted');
      },
    }),
    /interrupted/,
  );
  await assert.rejects(install({ ...config, file: zip, extract: async () => {} }), /Incomplete/);
  await assert.rejects(install({ ...config, id: '../freecad' }), /Unknown package/);
  assert.deepEqual(fs.readdirSync(root), ['local.zip']);
  await install(config);
  assert.equal(await hasPackage(root, id, catalog), true);
  await install(config);
  assert.equal(requests, 2);
  assert.equal(extracts, 1);
});

test('compact prompts require the owning renderer and cancellation keeps the base install intact', async (t) => {
  const { mount } = require('../backend/compact.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-compact-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let handler,
    prompts = 0;
  const sender = { mainFrame: {} };
  const win = { webContents: sender, once() {}, isDestroyed: () => false, setProgressBar() {} };
  mount(win, root, { packages: { freecad: { bytes: 1000, name: 'freecad.zip' } } }, () => assert.fail(), {
    ipcMain: { handle: (_, fn) => (handler = fn) },
    dialog: {
      showMessageBox: async () => {
        prompts++;
        return { response: 2 };
      },
    },
  });
  const event = { sender, senderFrame: sender.mainFrame };
  assert.equal((await handler({ ...event, senderFrame: {} }, { id: 'freecad' })).ok, false);
  assert.equal(prompts, 0);
  assert.deepEqual(await handler(event, { id: 'freecad' }), { ok: true, value: false });
  assert.equal(prompts, 1);
  assert.deepEqual(fs.readdirSync(root), []);
});

test('compact checks all three runtimes, including secondary files with unchanged size', async (t) => {
  const { inspect } = require('../backend/compact.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hash = require('node:crypto').createHash('sha256').update('good').digest('hex');
  for (const [id, marker] of Object.entries({
    freecad: 'bin/freecadcmd.exe',
    converter: 'Formnaro-Konverter.exe',
    'local-ai': 'python/python.exe',
  })) {
    const cache = new Map();
    const catalog = { packages: { [id]: { files: { [marker]: [4, hash], 'library.dll': [4, hash] } } } };
    const exe = path.join(root, id, marker),
      dll = path.join(root, id, 'library.dll');
    const state = () => inspect(root, id, catalog, undefined, cache);
    assert.equal(await state(), 'missing');
    fs.mkdirSync(path.dirname(exe), { recursive: true });
    fs.writeFileSync(exe, '');
    assert.equal(await state(), 'damaged');
    fs.writeFileSync(exe, 'good');
    assert.equal(await state(), 'damaged');
    fs.writeFileSync(dll, 'good');
    assert.equal(await state(), 'ready');
    fs.writeFileSync(dll, 'evil');
    fs.utimesSync(dll, new Date(10000), new Date(10000));
    assert.equal(await state(), 'damaged');
    fs.unlinkSync(exe);
    assert.equal(await state(), 'damaged');
  }
});

test('compact repair verifies replacement before swapping and rolls back a failed publish', async (t) => {
  const { install, publish } = require('../backend/compact.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-repair-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const hash = require('node:crypto').createHash('sha256').update('good').digest('hex');
  const id = 'converter',
    marker = 'Formnaro-Konverter.exe',
    target = path.join(root, id),
    file = path.join(root, 'restore.zip');
  fs.mkdirSync(target);
  fs.writeFileSync(file, 'good');
  fs.writeFileSync(path.join(target, 'personal.txt'), 'preserved');
  const catalog = {
    packages: { [id]: { name: 'restore.zip', bytes: 4, sha256: hash, files: { [marker]: [4, hash] } } },
  };
  const args = { root, id, catalog, file, signal: new AbortController().signal };
  await assert.rejects(
    install({ ...args, extract: async (_, dir) => fs.writeFileSync(path.join(dir, marker), 'evil') }),
    /Incomplete/,
  );
  assert.equal(fs.readFileSync(path.join(target, 'personal.txt'), 'utf8'), 'preserved');
  const next = path.join(root, 'staged');
  fs.mkdirSync(next);
  await assert.rejects(
    publish(root, id, next, async (from, to) => {
      if (from === next) throw Error('locked');
      await fs.promises.rename(from, to);
    }),
    /locked/,
  );
  assert.equal(fs.readFileSync(path.join(target, 'personal.txt'), 'utf8'), 'preserved');
  const saved = await install({ ...args, extract: async (_, dir) => fs.writeFileSync(path.join(dir, marker), 'good') });
  assert.equal(fs.readFileSync(path.join(saved, 'personal.txt'), 'utf8'), 'preserved');
  assert.equal(fs.readFileSync(path.join(target, marker), 'utf8'), 'good');
});

test('local AI restores missing and malformed module metadata from the pinned application copy', async (t) => {
  const { inspect } = require('../backend/compact.cjs');
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-catalog-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const pins = (bytes) => [bytes.length, require('node:crypto').createHash('sha256').update(bytes).digest('hex')];
  const raw = fs.readFileSync('packaging/ai-modules/modules.json');
  const id = 'local-ai',
    dir = path.join(root, id),
    file = path.join(dir, 'modules.json');
  fs.mkdirSync(path.join(dir, 'python'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'python/python.exe'), 'test');
  const catalog = { packages: { [id]: { files: { 'python/python.exe': pins('test'), 'modules.json': pins(raw) } } } };
  fs.writeFileSync(file, '{');
  let handler;
  const win = { once() {}, webContents: { mainFrame: {} } };
  require('../backend/local-ai.cjs').installLocalAI(win, dir, path.join(root, 'model'), {
    ipcMain: {
      handle(channel, callback) {
        if (channel === 'cad-ai:local') handler = callback;
      },
    },
  });
  const result = await handler(
    { sender: win.webContents, senderFrame: win.webContents.mainFrame },
    { action: 'state' },
  );
  assert.equal(result.ok, true);
  assert.equal(result.value.count, Object.keys(JSON.parse(raw).hashes).length);
  const training = (action) =>
    handler({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, { action: 'training', request: { action } });
  const status = await training('state');
  assert.equal(status.ok, true);
  assert.equal(status.value.ready, false);
  assert.deepEqual(status.value.records, []);
  assert.deepEqual((await training('examples')).value, []);
  const drafts = path.join(root, 'KI-Training');
  fs.mkdirSync(drafts, { recursive: true });
  const own = [{ text: 'Box', type: 'box', size: [10, 20, 30] }];
  fs.writeFileSync(path.join(drafts, 'eigene.json'), JSON.stringify(own));
  assert.deepEqual((await training('examples')).value, own);
  assert.equal((await training('release')).value.ready, false);
  assert.equal((await training('scan')).ok, true);
  assert.equal((await training('start')).ok, false);
  fs.unlinkSync(file);
  for (const corrupt of [null, '{', Buffer.alloc(raw.length)]) {
    if (corrupt) fs.writeFileSync(file, corrupt);
    assert.equal(await inspect(root, id, catalog), 'ready');
    assert.deepEqual(fs.readFileSync(file), raw);
  }
});

test('damaged compact package automatically fetches pinned release and offers recovery only on failure', async (t) => {
  const { mount } = require('../backend/compact.cjs');
  const base = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'formnaro-repair-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const root = path.join(base, 'app', 'resources'),
    dest = path.join(root, 'converter'),
    marker = 'Formnaro-Konverter.exe';
  fs.mkdirSync(dest, { recursive: true });
  fs.writeFileSync(path.join(dest, marker), 'bad');
  const sha = (s) => require('node:crypto').createHash('sha256').update(s).digest('hex');
  const catalog = {
    tag: 'v1-test',
    packages: {
      converter: { name: 'converter.zip', bytes: 4, sha256: sha('good'), files: { [marker]: [4, sha('good')] } },
    },
  };
  const sender = { mainFrame: {} },
    win = { webContents: sender, once() {}, isDestroyed: () => false, setProgressBar() {} };
  const events = [];
  let handler;
  t.mock.method(globalThis, 'fetch', async (url) => {
    events.push(url);
    if (events.length === 1) throw new TypeError('offline');
    if (events.length === 3) return new Response(null, { status: 404 });
    return new Response('fake');
  });
  mount(win, root, catalog, () => assert.fail(), {
    ipcMain: { handle: (_, fn) => (handler = fn) },
    dialog: {
      showMessageBox: async (_, opts) => {
        events.push(opts.detail);
        return { response: events.length < 6 ? 0 : 2 };
      },
    },
  });
  assert.deepEqual(await handler({ sender, senderFrame: sender.mainFrame }, { id: 'converter' }), {
    ok: true,
    value: false,
  });
  assert.equal(events.length, 6);
  for (const i of [0, 2, 4])
    assert.equal(events[i], 'https://github.com/andyy909/Formnaro-cad/releases/download/v1-test/converter.zip');
  assert.match(events[1], /offline/);
  assert.match(events[3], /404/);
  assert.match(events[5], /Prüfsumme/);
  assert.equal(fs.readFileSync(path.join(dest, marker), 'utf8'), 'bad');
  assert.deepEqual(fs.readdirSync(root), ['converter']);
});
