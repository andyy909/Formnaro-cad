// Usage: node scripts/atlas-motion-programs.mjs <assembly directory> <new directory>
import fs from 'node:fs';
import { Matrix4, Vector3 } from 'three';
import assert from 'node:assert/strict';
import { newProgram, compileProgram, toolSolver } from '../src/cad-motion-program.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { encodeFnpackProject } from '../src/cad-fnpack-data.js';
import { validateCadProject } from '../src/cad-project.js';
import fnpack from '../backend/fnpack.cjs';
import { isEntryPoint } from './is-entry-point.mjs';
export function programScene(service, p) {
  const station = (name, color, size, x, y, z, type = 'box') => {
    const n = service.nativeNode(
      {
        type,
        size,
        params:
          type === 'box' ? { edgeStyle: 'round', edgeScope: 'vertical', edgeSize: Math.min(12, size[2] / 3) } : {},
      },
      { name, color, transform: new Matrix4().makeTranslation(x, y, z).toArray() },
    );
    p.nodes.push(n);
    return n.id;
  };
  const a = newProgram(p, 'Greifen und Umsetzen');
  a.loop = true;
  a.tool = { rootId: p.nodes.find((n) => n.name === 'Greifer · Führungsplatte').id, point: [0, 0, 19] };
  a.gripper = { id: 'G', zero: 48, scale: -1 / 30 };
  assert.deepEqual(
    a.bindings.map((t) => t[0]),
    ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'G'],
  );
  const tcp = toolSolver(p, a),
    home = a.positions[0].q;
  for (const [name, yaw] of [
    ['Aufnahme', -26],
    ['Ablage', 26],
  ]) {
    const q = [yaw, 52, 80, 0, -62, 0, 0];
    a.positions.push({ name, q });
    const [x, y, z] = new Vector3().setFromMatrixPosition(tcp.pose(q)).toArray();
    const h = z - 80 - 46;
    station(name + ' · Fuß', '#354b61', [158, 158, 14], x, y, 7);
    station(name + ' · Säule', '#51697b', [90, 90, h - 32], x, y, 14 + (h - 32) / 2);
    station(name + ' · Tisch', '#253b50', [158, 158, 14], x, y, h - 11);
    station(name + ' · Einlage', yaw < 0 ? '#13adb5' : '#f8921c', [110, 110, 4], x, y, h - 2, 'cylinder');
    if (yaw < 0) station('Werkstück · Prüfzylinder', '#e3ba5a', [32, 32, 58], x, y, h + 29, 'cylinder');
  }
  const rootId = p.nodes.find((n) => n.name === 'Werkstück · Prüfzylinder').id;
  const ptp = (target) => ({ kind: 'PTP', target, speed: 45, accel: 100 }),
    lin = (value) => ({ kind: 'LIN', value, speed: 100, accel: 250 }),
    grip = (value) => ({ kind: 'GRIP', value, speed: 35, accel: 100 }),
    wait = { kind: 'WAIT', value: 0.32 };
  const pick = () => [lin(-80), grip(32), { kind: 'PICK', rootId }, wait, lin(80)];
  const drop = () => [lin(-80), { kind: 'DROP', rootId }, grip(48), wait, lin(80)];
  a.steps = [
    ptp('Aufnahme'),
    ...pick(),
    ptp('Ablage'),
    ...drop(),
    { kind: 'WAIT', value: 0.8 },
    ...pick(),
    ptp('Aufnahme'),
    ...drop(),
    ptp('Start'),
  ];
  const b = structuredClone(a);
  b.name = 'Achsvorführung';
  b.id = crypto.randomUUID();
  b.positions.length = 1;
  b.steps = [];
  for (const [i, v] of [34, 68, 72, 48, -10, -74].entries()) {
    const q = [...home];
    q[i] = v;
    const name = 'Achse ' + (i + 1);
    b.positions.push({ name, q });
    b.steps.push(ptp(name), ptp('Start'));
  }
  b.steps.push(grip(8), wait, grip(48));
  const c = structuredClone(b);
  c.name = 'Grundstellung';
  c.id = crypto.randomUUID();
  c.positions.length = 1;
  c.loop = false;
  c.steps = [grip(48), ptp('Start')];
  p.motionPrograms = [a, b, c];
  p.version = 45;
  return validateCadProject(p);
}
if (isEntryPoint(import.meta.url)) {
  const [src, dir] = process.argv.slice(2);
  const service = createCadService({ oc: await loadCadKernel({ print() {}, printErr() {} }) });
  try {
    const p = programScene(service, JSON.parse(fs.readFileSync(src + '/preview.ocad')));
    for (const a of p.motionPrograms) {
      const s = compileProgram(p, a);
      console.log(a.name, s.frames.length, s.tracks.length, s.closed);
    }
    fs.mkdirSync(dir);
    const packet = encodeFnpackProject(p),
      file = dir + '/ATLAS R6 Industrial 950.fnpack';
    await fnpack.writeFnpack(file, { ...packet, createOnly: true });
    const saved = await fnpack.openFnpack(file);
    try {
      assert.deepEqual(saved.index.project.motionPrograms, p.motionPrograms);
    } finally {
      await saved.close();
    }
    fs.writeFileSync(dir + '/full.ocad', JSON.stringify(p));
    console.log('Reopened', p.nodes.length);
  } catch (e) {
    console.error(e.stack.slice(0, 800));
    process.exitCode = 1;
  } finally {
    service.dispose();
  }
}
