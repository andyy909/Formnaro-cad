import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
for (const [entry, mode] of [['run-cad-release-gates.mjs', 'test'], ['package-cad-release.mjs', 'package']]) {
  for (const version of ['0.113.1', '0.114.0']) {
    test(`${entry} forwards ${version} without historical work inputs`, t => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'formnaro-release-entry-'));
      t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
      fs.mkdirSync(path.join(dir, 'scripts'));
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({version}));
      fs.copyFileSync(path.join(root, 'scripts', entry), path.join(dir, 'scripts', entry));
      // Capture the real compatibility entry's handoff without running CAD or packaging.
      fs.writeFileSync(path.join(dir, 'scripts/current-release.mjs'), `
        import fs from 'node:fs';
        console.log(JSON.stringify({args: process.argv.slice(2), version: JSON.parse(fs.readFileSync('package.json')).version}));
      `);
      const result = spawnSync(process.execPath, ['scripts/' + entry, 'r7'], {cwd: dir, encoding: 'utf8'});
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), {args: [mode, 'r7'], version});
      assert.equal(fs.existsSync(path.join(dir, 'work')), false);
    });
  }
}

test('npm release commands select the current pipeline', () => {
  const {scripts} = JSON.parse(fs.readFileSync(path.join(root, 'package.json')));
  assert.equal(scripts.package, 'node scripts/current-release.mjs package');
  assert.equal(scripts['test:cad-release'], 'node scripts/current-release.mjs test');
});

test('Windows acceptance rejects removed tools, routes, examples and test coverage', async () => {
  const {compareCapabilities} = await import('../scripts/release-inventory.mjs');
  const previous = {tools:['fillet'], operations:['POST /preview'], node:['save'], other:['desktop'], examples:{robot:500}};
  const current = {...previous,tools:['fillet','chamfer'],examples:{robot:500,lathe:475}};
  assert.deepEqual(compareCapabilities(previous,current).tools.added,['chamfer']);
  for (const field of ['tools','operations','node','other']) {
    assert.throws(()=>compareCapabilities(previous,{...current,[field]:[]}), /Entfallen/);
  }
  assert.throws(()=>compareCapabilities(previous,{...current,examples:{robot:499}}), /verkleinert/);
  assert.throws(()=>compareCapabilities(previous,{...current,node:[],other:['desktop','save']}), /Entfallen/);
});

test('STL verification rejects missing faces, wrong orientation and wrong dimensions', async () => {
  const {checkSTL} = await import('../backend/release-verification.cjs');
  const side = Math.cbrt(6 * 5337.855);
  const pts = [[0,0,0],[side,0,0],[0,side,0],[0,0,side]];
  const faces = [[0,2,1],[0,1,3],[0,3,2],[1,2,3]];
  const text = (list, scale = 1) => list.flat().map(i => 'vertex ' + pts[i].map(x => x * scale).join(' ')).join('\n');
  assert.equal(checkSTL(text(faces)).triangles,4);
  assert.throws(()=>checkSTL(text(faces.slice(1))),/STL-Kante/);
  assert.throws(()=>checkSTL(text([[0,1,2],...faces.slice(1)])),/STL-Kante/);
  assert.throws(()=>checkSTL(text(faces,2)),/Muttervolumen/);
  assert.throws(()=>checkSTL(''));
});
