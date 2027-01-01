import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import packs from '../backend/fnpack.cjs';
import { verifyPackedMotion } from './verify-packed-motion.mjs';
import { verifySolids } from './verify-motion-solids.mjs';
import { inspectMotion } from '../src/cad-motion-inspection.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const [file, python, dir] = process.argv.slice(2);
const save = (name, value) => fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 2));
const reader = await packs.openFnpack(file);
const project = reader.index.project;
await reader.close();
const seq = JSON.parse(fs.readFileSync(path.join(root, 'src/motion-presets/atlas-arm.json'), 'utf8'));
const asset = verifyPackedMotion(path.resolve(path.dirname(python), '../../app.asar'), seq);
assert.equal(seq.frames.length, 1344);
const joints = new Map(project.joints.joints.map((j) => [j.id, j]));
for (const [id, kind, a, b] of seq.bindings) {
  const j = joints.get(id);
  assert.deepEqual([j.kind, j.parentId, j.childId], [kind, a, b]);
}
const surfaceFile = path.join(dir, 'meshes.jsonl');
const result = spawnSync(python, ['-I', '-B', path.join(root, 'scripts/verify-robot.py'), file, surfaceFile], {
  windowsHide: true,
  timeout: 300000,
  encoding: 'utf8',
});
if (result.error) throw result.error;
assert.equal(result.status, 0, result.stderr);
const meshes = new Map();
for await (const line of createInterface({ input: fs.createReadStream(surfaceFile) })) {
  const [key, mesh] = JSON.parse(line);
  meshes.set(key, mesh);
}
fs.unlinkSync(surfaceFile);
const records = new Map(
  project.nodes.map((n) => {
    const mesh = meshes.get(n.brep.sha256);
    assert(mesh?.triangles.length && mesh.vertices.length);
    return [n.id, [{ mesh, transform: n.transform }]];
  }),
);
let last = 0;
const report = await inspectMotion(project, seq, (id) => records.get(id), {
  progress(frame) {
    if (frame - last >= 100) {
      last = frame;
      console.log('R6', frame, '/', seq.frames.length);
    }
  },
});
save('motion.json', report);
console.log(
  JSON.stringify({
    frames: report.frames,
    tests: report.tests,
    contacts: report.findings.length,
    pairs: report.pairs.length,
    newPairs: report.pairs.filter((p) => !p.initial).length,
    complete: report.complete,
  }),
);
assert.equal(report.complete, true, report.findings.find((f) => f.invalid)?.text);
assert.equal(report.frames, seq.frames.length + 1);
assert.equal(report.leads, 9);
assert.equal(report.tests, report.frames * 9);
assert(report.bodySamples > 0);

const solids = await verifySolids(project, seq, report, file, python, dir);
const summary = {
  asset,
  frames: report.frames,
  tests: report.tests,
  bodySamples: report.bodySamples,
  leads: report.leads,
  findings: report.findings,
  initialPairs: report.pairs.filter((p) => p.initial).length,
  separated: report.separated.length,
  ...solids,
};
save('motion-summary.json', summary);
assert.equal(report.findings.filter((f) => f.level === 'bad' || f.invalid).length, 0, 'R6 cable or motion error');
assert.equal(
  solids.hits.length,
  0,
  'R6 collision: ' + solids.hits.map((h) => h.frame + ' ' + h.text + ' ' + h.volume + ' mm³').join(', '),
);
