import assert from 'node:assert/strict';
import { readFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openFnpack } from '../backend/fnpack.cjs';
import { EXAMPLES } from '../backend/projects.cjs';
import { verifyVise } from './verify-vise-example.mjs';

const directory = new URL('../packaging/examples/', import.meta.url);
const { examples } = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
assert.deepEqual(examples.map(({ id, file }) => [id, file]), Object.entries(EXAMPLES));
for (const entry of examples) {
  const file = fileURLToPath(new URL(entry.file, directory));
  const stat = await lstat(file);
  assert.ok(stat.isFile() && !stat.isSymbolicLink());
  assert.equal(stat.size, entry.bytes);
  assert.equal(createHash('sha256').update(await readFile(file)).digest('hex'), entry.sha256);
  const reader = await openFnpack(file);
  try {
    const { project, blocks } = reader.index;
    assert.equal(project.nodes.length, entry.nodes);
    for (const key of ['joints', 'drives', 'gears']) assert.equal(project.joints[key].length, entry[key]);
    assert.equal(project.followCables?.length ?? 0, entry.followCables);
    assert.equal(blocks.length, entry.blocks);
    for (const block of blocks) await reader.read(block.sha256);
    if (entry.id === 'vise') await verifyVise(project);
    console.log(entry.file, entry.nodes, 'roots,', entry.blocks, 'verified geometry blocks');
  } finally {
    await reader.close();
  }
}
