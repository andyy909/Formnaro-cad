import fs from 'node:fs';
import { Matrix4, Vector3, Box3 } from 'three';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { checkPurchaseClearance } from '../src/cad-purchase-native.js';
import { compileCadJointMotion, cadJointProblems } from '../src/cad-joints-data.js';
import assert from 'node:assert/strict';
const dir = process.argv[2],
  p = JSON.parse(fs.readFileSync(dir + '/flat.ocad')),
  { zones, home, route } = JSON.parse(fs.readFileSync(dir + '/layout.json'));
const service = createCadService({ oc: await loadCadKernel({ print() {}, printErr() {} }) });
const points = (node) => new Box3(new Vector3(...node.stats.bounds.min), new Vector3(...node.stats.bounds.max));
const seen = new Set(),
  clashes = [];
let pairs = 0;
const poses = [],
  leadIds = new Map(p.nodes.map((n, i) => [n.id, i]));
const trunk = route.slice(
  route.findIndex((r) => r.name === 'Kabel · Sockeleintritt'),
  route.findIndex((r) => r.name === 'Kabel · Greifer') + 1,
);
const delta = (part, t) => new Matrix4().fromArray(t).multiply(new Matrix4().fromArray(part.transform).invert());
function inspect(q, mode) {
  const pose = compileCadJointMotion(p).preview(
    q.map((value, i) => ({ jointId: ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'GL', 'GR'][i], value })),
  );
  const placements = new Map(pose.placements.map((v) => [v.rootId, v.transform]));
  const parts = p.nodes.map((n, i) => ({ ...n, transform: placements.get(n.id) ?? n.transform }));
  const transforms = parts.map((n) => new Matrix4().fromArray(n.transform));
  const bounds = parts.map((n, i) => points(n).applyMatrix4(transforms[i]).expandByScalar(-0.0001));
  const toWorld = (r, vec) => {
    const index = leadIds.get(r.id);
    return new Vector3(...vec).applyMatrix4(delta(p.nodes[index], parts[index].transform));
  };
  const gap = Math.max(
    ...trunk.slice(1).map((r, i) => toWorld(r, r.start).distanceTo(toWorld(trunk[i], trunk[i].end))),
  );
  assert(gap < 1e-5, 'Gap between harness stations ' + gap);
  const camera = route.find((r) => r.name === 'Kabel · Kamerazweig');
  const supply = trunk.at(-2);
  const tap = toWorld(supply, [807, 0, 370]);
  assert(Math.abs(toWorld(camera, camera.start).distanceTo(tap) - supply.dia / 2) < 1e-5);
  const floor = Math.min(...bounds.filter((b, i) => zones[i] > 0).map((b) => b.min.z));
  const jaws = pose.values.filter((o) => ['GL', 'GR'].includes(o.jointId));
  assert(Math.abs(jaws[0].value - jaws[1].value) < 1e-7);
  const pads = parts.flatMap((n, i) =>
    n.name === 'Greifer · Elastomerauflage' ? [points(n).getCenter(new Vector3()).applyMatrix4(transforms[i])] : [],
  );
  assert.equal(pads.length, 2);
  const opening = pads[0].distanceTo(pads[1]) - 4;
  assert(Math.abs(opening - (48 - 2 * jaws[0].value)) < 1e-5);
  poses.push({ q, gap, floor, opening });
  const inv = transforms.map((m) => m.clone().invert());
  let added = 0;
  for (const [i, n] of parts.entries())
    for (let j = 0; j < i; j++) {
      if (!bounds[i].intersectsBox(bounds[j]) || (mode && zones[i] === zones[j])) continue;
      const m = inv[i].clone().multiply(transforms[j]),
        k =
          i +
          ' ' +
          j +
          ' ' +
          m
            .toArray()
            .map((x) => Math.round(x * 1e6))
            .join(' ');
      if (seen.has(k)) continue;
      seen.add(k);
      if (
        !points(n).expandByScalar(-0.0001).intersectsBox(points(parts[j]).applyMatrix4(m)) ||
        !points(parts[j]).expandByScalar(-0.0001).intersectsBox(points(n).applyMatrix4(m.clone().invert()))
      )
        continue;
      try {
        pairs += checkPurchaseClearance(service, [parts[j]], [n]);
        added++;
      } catch (e) {
        if (!/Kollision/.test(e.message)) throw e;
        console.log('CONTACT', q.join('/'), i, j, n.name, parts[j].name);
        clashes.push({ q, i, j, name: n.name, other: parts[j].name });
      }
    }
  console.log('Pose', q.join('/'), added, 'pairs', pairs, 'contacts', clashes.length);
}
try {
  assert.deepEqual(cadJointProblems(p), []);
  for (const value of [-420, 0, 360, 1380]) {
    const pose = compileCadJointMotion(p).preview([{ jointId: 'G', value }]);
    for (const id of ['GL', 'GR'])
      assert(Math.abs(pose.values.find((j) => j.jointId === id).value - value / 60) < 1e-7);
  }
  inspect([], false);
  inspect(home, true);
  if (process.argv[3] === 'all') {
    for (const [i, id] of ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'GL'].entries()) {
      const { min, max } = p.joints.joints.find((j) => j.id === id).limits;
      for (const a of [min, max]) {
        const q = i === 1 && a === min ? [0, 0, 0, 0, 0, 0] : [...home];
        q[i] = a;
        inspect(q, true);
      }
    }
    for (let j = 1; j <= 9; j++)
      inspect(
        home.map((v) => (v * j) / 10),
        true,
      );
    for (const q of [
      [25, 40, 65, 20, -28, -35, 12, 12],
      [-40, 58, 98, -35, 40, 50, 23, 23],
      [0, 85, 110, 60, -45, 90, 0, 0],
    ])
      inspect(q, true);
  }
  fs.writeFileSync(dir + '/motion.json', JSON.stringify({ pairs, clashes, poses }));
  if (clashes.length || poses.some((v) => v.floor < 0)) process.exitCode = 1;
} finally {
  service.dispose();
}
