import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { combineFnpackSources, openFnpack, publishRecovery, writeFnpack } from '../backend/fnpack.cjs';
import { createFnpackStore } from '../backend/fnpack-store.cjs';

const MiB = 1024 ** 2;
function block(value, size = 43) {
  const bytes = Buffer.alloc(size, value);
  return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}
const project = (...blocks) => ({
  format: 'OfflineCAD',
  version: 17,
  nodes: blocks.map(({ sha256, bytes }, i) => ({
    id: 'part-' + i,
    brep: { format: 'Formnaro-GeometryRef', kind: 'brep', sha256, bytes: bytes.length },
  })),
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'formnaro-copy-'));
  const file = (name) => path.join(dir, name + '.fnpack');
  const readers = [];
  t.after(async () => {
    for (const reader of readers) await reader.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const source = async (name, blocks, onRead) => {
    await writeFnpack(file(name), { project: project(...blocks), blocks });
    const reader = await openFnpack(file(name), { onRead });
    readers.push(reader);
    return reader;
  };
  return { file, source, dir };
}

test('copy joins only consecutive source ranges up to 1 MiB and retains payload and output order', async (t) => {
  const { file, source } = await fixture(t);
  const a = block(1, MiB - 43),
    b = block(2),
    c = block(3),
    d = block(4),
    e = block(5);
  const f = block(6),
    g = block(7),
    h = block(8),
    large = block(9, MiB + 1);
  const first = await source('first', [a, b, c, d, e, large]);
  // The second source starts its next range at the very same offset as the end of c.
  const second = await source('second', [block(10, MiB + 43), f, g, h]);
  const runs = [];
  for (const reader of [first, second]) {
    const original = reader.copyRun;
    reader.copyRun = (hashes, ...args) => {
      runs.push(hashes);
      return original(hashes, ...args);
    };
  }
  const combined = combineFnpackSources([first, second]);
  const order = [a, b, c, f, g, h, e, d, large, a];
  await writeFnpack(file('output'), { project: project(...order), blocks: [h], source: combined });
  assert.deepEqual(runs, [
    [a.sha256, b.sha256],
    [f.sha256, g.sha256],
  ]);
  await writeFnpack(file('expected'), { project: project(...order), blocks: order.slice(0, -1) });
  assert.deepEqual(await fs.readFile(file('output')), await fs.readFile(file('expected')));
});

test('bad second digest, cancellation and commit conflict all preserve the previous target', async (t) => {
  const { file, source, dir } = await fixture(t);
  const a = block(1),
    b = block(2);
  const abort = new AbortController();
  const reader = await source('source', [a, b], (e) => {
    if (e.kind === 'copy') abort.abort();
  });
  const args = { project: project(a, b), source: reader };
  const prior = Buffer.from('keep this target');
  await fs.writeFile(file('out'), prior);
  await assert.rejects(writeFnpack(file('out'), { ...args, signal: abort.signal }), { name: 'AbortError' });
  await assert.rejects(writeFnpack(file('out'), { ...args, shouldCommit: () => false }), { code: 'ABORTED' });
  const data = await fs.readFile(file('source'));
  data[data.length - 1] ^= 1;
  await fs.writeFile(file('source'), data);
  await assert.rejects(writeFnpack(file('out'), args), /beschädigt/);
  assert.deepEqual(await fs.readFile(file('out')), prior);
  assert.deepEqual((await fs.readdir(dir)).sort(), ['out.fnpack', 'source.fnpack']);
});

test('a concurrent change immediately after publishing must not become the next accepted recovery stamp', async (t) => {
  const { file } = await fixture(t);
  const temp = file('pending');
  const target = file('published');
  await fs.writeFile(temp, 'probe');
  await assert.rejects(
    publishRecovery(temp, target, async (from, to) => {
      await fs.rename(from, to);
      await fs.utimes(to, 100, 100);
    }),
    { code: 'RECOVERY_CHANGED' },
  );
  assert.equal(await fs.readFile(target, 'utf8'), 'probe');
});

test('recovery copies a verified run and rejects a replaced source without losing the previous recovery', async (t) => {
  const { file, source } = await fixture(t);
  const a = block(3),
    b = block(4);
  await source('source', [a, b]);
  const store = createFnpackStore({ recoveryFile: file('recovery') });
  try {
    const opened = await store.open(file('source'));
    const args = { project: opened.project, sourceIds: [opened.fnpack.sourceId], blocks: [] };
    assert.equal((await store.saveRecovery(args)).saved, true);
    const previous = await fs.readFile(file('source'));
    assert.deepEqual(await fs.readFile(file('recovery')), previous);
    await writeFnpack(file('source'), { project: project(b, a), blocks: [a, b] });
    await assert.rejects(store.saveRecovery(args), /geändert/);
    assert.deepEqual(await fs.readFile(file('recovery')), previous);
  } finally {
    await store.close();
  }
});
