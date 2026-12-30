import fs from 'node:fs';
import { Box3, Matrix4, Vector3 } from 'three';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { compileProgram } from '../src/cad-motion-program.js';
import { compileMotionTracks } from '../src/cad-motion-tracks.js';
import { compileCadJointMotion } from '../src/cad-joints-data.js';
import { checkPurchaseClearance } from '../src/cad-purchase-native.js';
const p = JSON.parse(fs.readFileSync(process.argv[2] + '/full.ocad'));
import { execFile } from 'node:child_process';
const dir = process.argv[2];
if (process.argv[3]) {
  const service = createCadService({ oc: await loadCadKernel({ print() {}, printErr() {} }) });
  let count = 0;
  try {
    for (const [i, j, x, y, f] of JSON.parse(fs.readFileSync(process.argv[3]))) {
      try {
        count += checkPurchaseClearance(service, [{ ...p.nodes[j], transform: y }], [{ ...p.nodes[i], transform: x }]);
      } catch (e) {
        if (!/Kollision/.test(e.message)) throw e;
        console.log('CONTACT', f, i, j, p.nodes[i].name, p.nodes[j].name);
      }
    }
  } finally {
    service.dispose();
  }
  console.log('pairs', count);
  process.exit(0);
}
const tasks = [];
const local = p.nodes.map((n) => new Box3(new Vector3(...n.stats.bounds.min), new Vector3(...n.stats.bounds.max)));
const parent = new Map(p.joints.joints.map((j) => [j.childId, j]));
function zone(id) {
  const j = parent.get(id);
  return !j ? id : j.kind === 'fixed' ? zone(j.parentId) : j.id;
}
const zones = p.nodes.map((n) => zone(n.id));
const seen = new Set(),
  clashes = new Set();
let pairs = 0,
  frames = 0;
for (const program of p.motionPrograms) {
  const seq = compileProgram(p, program),
    solver = compileCadJointMotion(p),
    tracks = compileMotionTracks(p, seq);
  for (const [f, q] of seq.frames.entries()) {
    const pose = solver.preview(seq.jointIds.map((jointId, i) => ({ jointId, value: q[i] })));
    const map = new Map(tracks.place(pose.placements, f).map((v) => [v.rootId, v.transform]));
    const parts = p.nodes.map((n) => ({ ...n, transform: map.get(n.id) ?? n.transform }));
    const transforms = parts.map((n) => new Matrix4().fromArray(n.transform)),
      inv = transforms.map((m) => m.clone().invert());
    const boxes = local.map((b, i) => b.clone().applyMatrix4(transforms[i]).expandByScalar(-0.0001));
    const order = parts.map((n, i) => i).sort((a, b) => boxes[a].min.x - boxes[b].min.x);
    for (let left = 0; left < parts.length; left++) {
      const u = order[left];
      for (let right = left + 1; right < parts.length; right++) {
        const v = order[right];
        if (boxes[v].min.x > boxes[u].max.x) break;
        const i = Math.max(u, v),
          j = Math.min(u, v);
        if ((frames && zones[i] === zones[j]) || !boxes[i].intersectsBox(boxes[j])) continue;
        const rel = inv[i].clone().multiply(transforms[j]);
        if (
          !local[i].clone().expandByScalar(-0.0001).intersectsBox(local[j].clone().applyMatrix4(rel)) ||
          !local[j].clone().expandByScalar(-0.0001).intersectsBox(local[i].clone().applyMatrix4(rel.clone().invert()))
        )
          continue;
        const key = [i, j, ...rel.toArray().map((x) => Math.round(x * 1e6))].join('/');
        if (seen.has(key)) continue;
        seen.add(key);
        tasks.push([i, j, parts[i].transform, parts[j].transform, frames]);
      }
    }
    frames++;
  }
}
console.log('tasks', tasks.length, 'frames', frames);
let cursor = 0;
async function lane(i) {
  while (cursor < tasks.length) {
    const start = cursor;
    cursor += 550;
    const file = dir + '/batch-' + start + '.json',
      result = file + '.txt';
    fs.writeFileSync(file, JSON.stringify(tasks.slice(start, start + 550)));
    const output = await new Promise((resolve, reject) =>
      execFile(process.execPath, [process.argv[1], dir, file], { windowsHide: true }, (e, out, err) =>
        e ? reject(Error(err.slice(-900))) : resolve(out),
      ),
    );
    fs.writeFileSync(result, output);
    fs.unlinkSync(file);
    pairs += Number(output.match(/pairs (\d+)/)[1]);
    for (const l of output.split('\n')) if (l.startsWith('CONTACT')) clashes.add(l);
    console.log(start, output.slice(0, 125));
  }
}
await Promise.all([0, 1, 2].map(lane));
console.log({ frames, pairs, clashes: clashes.size });
if (clashes.size) process.exitCode = 1;
