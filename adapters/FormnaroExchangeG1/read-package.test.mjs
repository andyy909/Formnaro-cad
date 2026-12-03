import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { exportCadExchangePackage } from '../../src/cad-exchange-package.js';
import { buildCadRecipe } from '../../src/cad-recipes.js';

test('component bridge reads a real package and rejects invalid bindings', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const dir = await mkdtemp(fileURLToPath(new URL('./.g1-test-', import.meta.url)));
  const box = buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] });
  const path = join(dir, 'Austausch ü mit Leerzeichen.fnexchange');
  const helper = fileURLToPath(new URL('./read-package.mjs', import.meta.url));
  const read = () => promisify(execFile)(process.execPath, [helper, path]);
  try {
    const catalog = {
      definitions: [
        { id: 'a', name: 'Läger' },
        { id: 'b', name: 'Läger' },
      ],
      occurrences: [
        { id: 'first', name: 'Links', definitionId: 'a' },
        { id: 'second', name: 'Rechts', definitionId: 'a' },
        { id: 'third', name: 'Links', definitionId: 'b' },
      ],
    };
    const archive = await exportCadExchangePackage(
      oc,
      catalog,
      [
        { occurrenceId: 'first', shape: box },
        { occurrenceId: 'second', shape: box, placement: { translation: [30, 20, -10], rotationZ: Math.PI / 2 } },
        { occurrenceId: 'third', shape: box },
      ],
      {
        name: 'Antrieb',
        children: [{ name: 'Halter', children: [{ partIndex: 0 }, { partIndex: 1 }] }, { partIndex: 2 }],
      },
    );
    await writeFile(path, archive);
    const { stdout, stderr } = await read();
    assert.equal(stderr, '');
    const [root] = JSON.parse(stdout);
    assert.deepEqual(Object.keys(root), ['name', 'children']);
    assert.equal(root.name, 'Antrieb');
    assert.equal(root.children[0].name, 'Halter');
    const [first, second] = root.children[0].children;
    const third = root.children[1];
    assert.deepEqual(Object.keys(second), ['name', 'definitionId', 'definitionName', 'occurrenceId', 'worldTransform']);
    assert.deepEqual(
      [first, second, third].map(({ occurrenceId, definitionId, name, definitionName }) => [
        occurrenceId,
        definitionId,
        name,
        definitionName,
      ]),
      [
        ['first', 'a', 'Links', 'Läger'],
        ['second', 'a', 'Rechts', 'Läger'],
        ['third', 'b', 'Links', 'Läger'],
      ],
    );
    assert.deepEqual(second.worldTransform.slice(12, 15), [30, 20, -10]);
    assert.ok(Math.abs(second.worldTransform[1] - 1) < 1e-8);
    assert.ok(Math.abs(second.worldTransform[4] + 1) < 1e-8);

    const files = unzipSync(archive);
    const manifest = JSON.parse(strFromU8(files['manifest.json']));
    for (const [bad, pattern] of [
      [{ ...manifest, step: { sha256: '0'.repeat(64) } }, /SHA-256/],
      [
        {
          ...manifest,
          occurrences: manifest.occurrences.map((leaf) => (leaf.id === 'second' ? { ...leaf, id: 'moved' } : leaf)),
        },
        /Unbekanntes STEP-Vorkommen/,
      ],
    ]) {
      await writeFile(path, zipSync({ ...files, 'manifest.json': strToU8(JSON.stringify(bad)) }));
      await assert.rejects(read(), (error) => error.code === 1 && !error.stdout && pattern.test(error.stderr));
    }
  } finally {
    box.delete();
    try {
      await unlink(path);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    await rmdir(dir);
  }
});
