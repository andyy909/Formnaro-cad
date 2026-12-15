import assert from 'node:assert/strict';
import { openFnpack } from '../backend/fnpack.cjs';

import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const examples = new URL('../packaging/examples/', import.meta.url);
const manifest = JSON.parse(await readFile(new URL('manifest.json', examples), 'utf8'));
const entry = manifest.examples.find((row) => row.file === 'solid-schraubstock.fnpack');
const file = fileURLToPath(new URL(entry.file, examples));
const bytes = await readFile(file);
assert.equal(bytes.length, entry.bytes);
assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
assert.equal(entry.nodes, 38);
const reader = await openFnpack(file);
try {
  const { project, blocks } = reader.index;
  assert.equal(project.nodes.length, entry.nodes);
  assert.equal(project.joints.joints.length, 34);
  assert.equal(project.joints.drives.length, 1);
  assert.equal(blocks.length, 119);
  for (const block of blocks) await reader.read(block.sha256);
  console.log('Precision vise verified', project.nodes.length, 'roots,', blocks.length, 'geometry blocks');
} finally {
  await reader.close();
}
