import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { exportCadExchangePackage } from '../../src/cad-exchange-package.js';
import { buildCadRecipe } from '../../src/cad-recipes.js';
import { importCadStep } from '../../src/cad-step-io.js';

test('component plan writes one local STEP per definition and rejects corrupt input', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const dir = await mkdtemp(fileURLToPath(new URL('./.g1-test-', import.meta.url)));
  const packagePath = join(dir, 'Austausch ü mit Leerzeichen.fnexchange');
  const workDir = join(dir, 'Arbeitsordner mit Leerzeichen');
  await mkdir(workDir);
  const helper = fileURLToPath(new URL('./read-package.mjs', import.meta.url));
  const read = (target = workDir) => promisify(execFile)(process.execPath, [helper, packagePath, target]);
  const shared = buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] });
  const wide = buildCadRecipe(oc, { type: 'box', size: [14, 9, 5] });
  const tall = buildCadRecipe(oc, { type: 'box', size: [20, 8, 2] });
  try {
    const catalog = {
      definitions: [
        { id: 'a', name: 'Läger' },
        { id: 'b', name: 'Läger' },
        { id: 'c', name: 'Träger' },
      ],
      occurrences: [
        { id: 'shared-flat', name: 'Links', definitionId: 'a' },
        { id: 'shared-nested', name: 'Rechts', definitionId: 'a' },
        { id: 'same-label-a', name: 'Links', definitionId: 'b' },
        { id: 'same-label-b', name: 'Gleich', definitionId: 'c' },
      ],
    };
    const archive = await exportCadExchangePackage(
      oc,
      catalog,
      [
        { occurrenceId: 'shared-flat', shape: shared },
        {
          occurrenceId: 'shared-nested',
          shape: shared,
          placement: { translation: [30, 20, -10], rotationZ: Math.PI / 2 },
        },
        { occurrenceId: 'same-label-a', shape: wide },
        { occurrenceId: 'same-label-b', shape: tall, placement: { translation: [-5, 7, 3] } },
      ],
      {
        name: 'Antrieb',
        children: [
          { name: 'Halter', children: [{ partIndex: 0 }] },
          { name: 'Lagerung', children: [{ partIndex: 1 }, { partIndex: 2 }] },
          { partIndex: 3 },
        ],
      },
    );
    await writeFile(packagePath, archive);

    const { stdout, stderr } = await read();
    assert.equal(stderr, '');
    const plan = JSON.parse(stdout);
    assert.deepEqual(Object.keys(plan), ['version', 'nodes', 'definitions', 'joints', 'screwDrives']);
    assert.equal(plan.version, 1);
    assert.deepEqual(plan.joints, []);
    assert.deepEqual(plan.screwDrives, []);

    const [root] = plan.nodes;
    assert.deepEqual(Object.keys(root), ['name', 'children']);
    assert.equal(root.name, 'Antrieb');
    assert.equal(root.children[0].name, 'Halter');
    assert.equal(root.children[1].name, 'Lagerung');
    const first = root.children[0].children[0],
      [second, third] = root.children[1].children,
      fourth = root.children[2];
    for (const leaf of [first, second, third, fourth])
      assert.deepEqual(Object.keys(leaf), [
        'name',
        'definitionId',
        'definitionName',
        'occurrenceId',
        'occurrencePath',
        'worldTransform',
      ]);
    assert.deepEqual(
      [first, second, third, fourth].map(({ occurrenceId, definitionId, name, definitionName }) => [
        occurrenceId,
        definitionId,
        name,
        definitionName,
      ]),
      [
        ['shared-flat', 'a', 'Links', 'Läger'],
        ['shared-nested', 'a', 'Rechts', 'Läger'],
        ['same-label-a', 'b', 'Links', 'Läger'],
        ['same-label-b', 'c', 'Gleich', 'Träger'],
      ],
    );
    // Nested reuse keeps one definition but gives each instance its own anchor.
    assert.notEqual(first.occurrencePath, second.occurrencePath);
    assert.deepEqual(second.worldTransform.slice(12, 15), [30, 20, -10]);
    assert.ok(Math.abs(second.worldTransform[1] - 1) < 1e-8);
    assert.ok(Math.abs(second.worldTransform[4] + 1) < 1e-8);
    assert.deepEqual(fourth.worldTransform.slice(12, 15), [-5, 7, 3]);

    assert.deepEqual(
      plan.definitions.map(({ id }) => id),
      ['a', 'b', 'c'],
    );
    for (const [index, definition] of plan.definitions.entries()) {
      assert.deepEqual(Object.keys(definition), ['id', 'stepFile']);
      // The file name is assigned by order, never from an id or name.
      assert.equal(definition.stepFile, `definition-${index + 1}.step`);
      const size = [
          [10, 6, 4],
          [14, 9, 5],
          [20, 8, 2],
        ][index],
        step = await importCadStep(oc, await readFile(join(workDir, definition.stepFile)));
      size.forEach((value, axis) => {
        assert.ok(Math.abs(step.stats.bounds.max[axis] - step.stats.bounds.min[axis] - value) < 1e-6);
        // Definition-local geometry stays at the origin, not the placed world pose.
        assert.ok(Math.abs(step.stats.bounds.min[axis] + value / 2) < 1e-6);
        assert.ok(Math.abs(step.stats.bounds.max[axis] - value / 2) < 1e-6);
      });
    }

    // A damaged package is rejected before any definition file is written.
    const cases = [
      ['abgeschnittenes ZIP', archive.subarray(0, archive.length - 20), /ZIP|beschädigt/],
      ['falsche STEP-Prüfsumme', null, /SHA-256/],
      ['unbekanntes Vorkommen', null, /Unbekanntes STEP-Vorkommen/],
    ];
    const files = unzipSync(archive);
    const manifest = JSON.parse(strFromU8(files['manifest.json']));
    cases[1][1] = zipSync({
      ...files,
      'manifest.json': strToU8(JSON.stringify({ ...manifest, step: { sha256: '0'.repeat(64) } })),
    });
    cases[2][1] = zipSync({
      ...files,
      'manifest.json': strToU8(
        JSON.stringify({
          ...manifest,
          occurrences: manifest.occurrences.map((leaf) =>
            leaf.id === 'shared-nested' ? { ...leaf, id: 'moved' } : leaf,
          ),
        }),
      ),
    });
    for (const [index, [name, bytes, pattern]] of cases.entries()) {
      const target = join(dir, `korrupt-${index}`);
      await mkdir(target);
      await writeFile(packagePath, bytes);
      await assert.rejects(
        read(target),
        (error) => error.code === 1 && !error.stdout && pattern.test(error.stderr),
        name,
      );
      assert.deepEqual(await readdir(target), [], `${name}: kein Definitions-Step geschrieben`);
    }
  } finally {
    shared.delete();
    wide.delete();
    tall.delete();
    await rm(dir, { recursive: true, force: true });
  }
});
