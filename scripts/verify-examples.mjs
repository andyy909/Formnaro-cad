import {compileCadJointMotion} from '../src/cad-joints-data.js';
import assert from 'node:assert/strict';
import { readFile, lstat } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { openFnpack } from '../backend/fnpack.cjs';
import { EXAMPLES } from '../backend/projects.cjs';
import { compileProgram } from '../src/cad-motion-program.js';
import { verifyVise } from './verify-vise-example.mjs';

const directory = new URL('../packaging/examples/', import.meta.url);
const { examples, motionDemo } = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
assert.deepEqual(examples.map(({ id, file }) => [id, file]), Object.entries(EXAMPLES));
assert.equal(motionDemo.id, 'motionDemo');
assert.equal(motionDemo.file, 'atlas-r6.fnpack');
for (const entry of [...examples, motionDemo]) {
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
    if (entry.id === 'robot') {
      const axes = new Set(project.joints.joints.map(j => j.id));
      for (const id of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'he_rotor', 'he_left', 'he_right']) assert.ok(axes.has(id), id);
      assert.ok(project.nodes.some(n => n.name.startsWith('K31 · Kurzfinger')));
      assert.ok(project.nodes.some(n => n.name.startsWith('OpenMV N6')));
      compileCadJointMotion(project);
      const program = project.motionPrograms.find(p => p.id === entry.programId);
      assert.ok(program);
      assert.equal(compileProgram(project, program).frames.length, 403);
    }
    if (entry.id === 'motionDemo') {
      const axes = new Set(project.joints.joints.map(j => j.id));
      for (const id of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'G']) assert.ok(axes.has(id), id);
      assert.ok(!axes.has('A7') && !axes.has('A7R'), 'The freestanding example must not include the rail');
      assert.ok(!project.nodes.some(n => /Kobra S1|Regal ·|Schriftträger|A7 ·/.test(n.name)));
      assert.ok(project.nodes.some(n => n.name === 'S · Kompaktsteuerung'));
      assert.ok(project.nodes.some(n => n.name.includes('Basler dart')));
      compileCadJointMotion(project);
      for (const [prefix,id] of [['A3','sicht-A3'],['A5','r6-h60']]) {
        const outlet = project.nodes.find(n=>n.name.startsWith(prefix+' · Kabelausgang'));
        assert.ok(outlet && project.joints.joints.some(j=>j.kind==='fixed' && j.childId===outlet.id));
        assert.ok(project.followCables.some(c=>c.id===id && c.leftId===outlet.id));
      }
      const ids = new Set(project.nodes.map(n => n.id));
      for (const cable of project.followCables) assert.ok(ids.has(cable.leftId) && ids.has(cable.rightId));
    }
    if (entry.id === 'vise') await verifyVise(project);
    console.log(entry.file, entry.nodes, 'roots,', entry.blocks, 'verified geometry blocks');
  } finally {
    await reader.close();
  }
}
