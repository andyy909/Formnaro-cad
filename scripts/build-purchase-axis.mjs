// Local example. Does not read or replace the active model.
import assert from 'node:assert/strict';
import { cadRecipeForShape } from '../src/cad-form-controls.js';
import path from 'node:path';
import { Matrix4 } from 'three';
import { createCadProject, validateCadProject } from '../src/cad-project.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { createCadCommandRouter } from '../src/cad-command-router.js';
import { catalogInfo, catalogTag } from '../src/cad-purchase-catalog.js';
import { drilledRing, checkPurchaseClearance } from '../src/cad-purchase-native.js';
import { cadJointProblems, compileCadJointMotion, createCadJoint } from '../src/cad-joints-data.js';
import { cableRouteCommands } from '../src/cad-cable-route.js';
import { encodeFnpackProject } from '../src/cad-fnpack-data.js';
import fnpack from '../backend/fnpack.cjs';
import { isEntryPoint } from './is-entry-point.mjs';

export async function buildPurchaseAxis(service) {
  const oc = service.kernel,
    router = createCadCommandRouter({ oc, service, makeRecipe: cadRecipeForShape });
  const id = 'FHA-25C-100-H-C1024',
    item = catalogInfo(id);
  const at = (z, x = 0, y = 0) => new Matrix4().makeTranslation(x, y, z).toArray();
  const steel = '#cad8e3',
    dark = '#223440',
    orange = '#f39322',
    aqua = '#18cacc';
  const ring = (name, diameter, bore, length, z, color, pattern, x, y) =>
    drilledRing(service, { name, diameter, bore, length, transform: at(z, x, y), pattern, color });
  const support = ring('Tragflansch · Gehäuseseite', 196, 124, 10, -5, orange, { ...item.housing, bore: 6 });
  const jointRing = ring('Klemmsitze', 196, 176, 10, -5, orange, { count: 6, pcd: 186, bore: 4.5 });
  support.children.push(...jointRing.children.slice(1));
  let p = await service.rebuild(createCadProject({ name: 'R6 · Musterachse FHA-25C · Maßmodell', nodes: [support] }));
  p = (await router.run(p, { kind: 'batch', commands: [{ op: 'catalog_mount', id, parentId: support.id }] })).project;
  const drive = p.joints.joints.find((j) => j.kind === 'revolute');
  drive.limits = { min: -90, max: 90 };
  drive.name = 'A · Abtriebsflansch ±90°';
  const motor = p.nodes.find((n) => catalogTag(n)?.role === 'body');
  const output = drive.childId;
  function add(n, parentId = support.id) {
    p.nodes.push(n);
    p.joints = createCadJoint(p, { parentId, childId: n.id, kind: 'fixed', name: n.name, origin: [0, 0, 0] });
    return n;
  }
  const plate = add(
    ring('Abtriebsadapter · Lochkreis 74', 104, 36, 10, 30, orange, { ...item.output, bore: 6.6 }),
    output,
  );
  add(ring('Zentrierbund · angenommene Passung', 100, 85.3, 3, 23.5, dark), plate.id);
  add(ring('Abtriebsmarkierung', 103, 97, 1, 35.5, aqua), plate.id);
  const jacket = add(ring('Gehäusemantel', 196, 176, 98, -61, dark));
  add(ring('Gehäusefuge', 195, 176, 2, -11, aqua, { count: 6, pcd: 186, bore: 4.5 }));
  const cover = ring('Wartungsdeckel · abnehmbar', 196, 36, 6, -113, orange, { count: 6, pcd: 186, bore: 4.5 });
  cover.children.push(
    service.nativeNode(
      { type: 'cylinder', size: [12, 12, 10] },
      { solid: false, name: 'Durchführung Motoranschluss', transform: at(0, 0, 80) },
    ),
  );
  add(cover);
  add(ring('Tülle Motoranschluss', 12, 8.4, 6, -113, dark, null, 0, 80), cover.id);
  add(ring('Zugentlastung Motoranschluss', 14, 8.4, 5, -118.5, steel, null, 0, 80), cover.id);
  add(ring('Schutztülle Achse hinten', 36, 12, 6, -113, dark), cover.id);
  add(ring('Schutztülle Abtrieb', 36, 12, 10, 30, dark), plate.id);
  const lead = add(
    service.nativeNode(
      { type: 'cylinder', size: [10, 10, 158] },
      { name: 'Innenleitung · Ø 10 · Torsionsraum', transform: at(-41), color: aqua },
    ),
    cover.id,
  );
  const cable = cableRouteCommands(
    {
      diameter: 8,
      color: '#11959e',
      segments: [
        { kind: 'line', start: [0, 61, -73], end: [0, 65, -73], length: 4 },
        {
          kind: 'arc',
          start: [0, 65, -73],
          end: [0, 80, -88],
          center: [0, 65, -88],
          incoming: 2,
          outgoing: -3,
          radius: 15,
          length: Math.PI * 7.5,
        },
        { kind: 'line', start: [0, 80, -88], end: [0, 80, -123], length: 35 },
      ],
    },
    'Motor',
  );
  const wire = (await router.run(createCadProject(), { kind: 'batch', commands: cable })).project.nodes[0];
  add(wire, motor.id);
  const socket = (d, h) =>
    service.nativeNode(
      { type: 'hexagon', size: [d, d, h] },
      { solid: false, name: 'Innensechskant', transform: at(h / 2) },
    );
  function bolts(count, pcd, seat, length, m, parentId, sign = 1) {
    const d = m === 6 ? 10 : 7,
      h = m;
    for (let i = 0; i < count; i++) {
      const a = (i * 2 * Math.PI) / count,
        x = (pcd / 2) * Math.cos(a),
        y = (pcd / 2) * Math.sin(a);
      const head = service.nativeNode(
        { type: 'cylinder', size: [d, d, h], params: { edgeStyle: 'chamfer', edgeSize: 0.35, edgeScope: 'top' } },
        { name: 'Zylinderkopf' },
      );
      const stem = service.nativeNode(
        { type: 'cylinder', size: [m - 0.12, m - 0.12, length + 0.25] },
        { name: 'Schaft ohne Gewindegänge', transform: at(-(length + h) / 2 + 0.125) },
      );
      const transform = new Matrix4()
        .makeTranslation(x, y, seat + (sign * h) / 2)
        .multiply(new Matrix4().makeRotationX(sign < 0 ? Math.PI : 0))
        .toArray();
      add(
        {
          id: crypto.randomUUID(),
          kind: 'cad',
          name: 'M' + m + ' × ' + length + ' · ' + (i + 1),
          transform,
          solid: true,
          color: steel,
          source: 'group',
          operation: 'union',
          children: [head, stem, socket(m === 6 ? 5.77 : 3.46, h)],
          brep: head.brep,
          stats: head.stats,
        },
        parentId,
      );
    }
  }
  bolts(8, 142, 15, 24, 6, support.id);
  bolts(8, 74, 35, 18, 6, plate.id);
  bolts(6, 186, -116, 12, 4, cover.id, -1);
  bolts(6, 186, 0, 18, 4, support.id);
  // The service screws terminate in tapped seats in the sleeve.
  const recess = 8;
  const tapped = ring('Gehäusemantel · Deckelsitze', 196, 176, 98, -61, dark, { count: 6, pcd: 186, bore: 4 });
  for (const c of tapped.children.slice(1)) {
    c.recipe.size[2] = recess + 1;
    c.transform[14] = -49 + recess / 2 - 0.5;
  }
  delete jacket.recipe;
  Object.assign(jacket, { source: 'group', children: tapped.children, operation: 'union' });
  for (const c of tapped.children.slice(1)) {
    const twin = structuredClone(c);
    twin.id = crypto.randomUUID();
    twin.transform[14] *= -1;
    tapped.children.push(twin);
  }
  // Lift the whole connected assembly to the work plane.
  for (const n of p.nodes) n.transform[14] += 123;
  p = await service.rebuild(p);
  assert.deepEqual(cadJointProblems(p), []);
  let pairs = 0;
  for (let i = 0; i < p.nodes.length; i++) pairs += checkPurchaseClearance(service, p.nodes.slice(0, i), [p.nodes[i]]);
  const motion = compileCadJointMotion(p);
  let poses = 0;
  for (let a = -90; a <= 90; a += 5) {
    const r = motion.preview([{ jointId: drive.id, value: a }]);
    if (a) assert(r.affectedIds.includes(plate.id) && !r.affectedIds.includes(cover.id));
    // The through lead is coaxial. Re-evaluate the moving through-passages
    // against the complete static lead at each sampled pose.
    const moving = r.placements.map((v) => ({ ...p.nodes.find((n) => n.id === v.rootId), transform: v.transform }));
    checkPurchaseClearance(service, [p.nodes.find((n) => n.id === lead.id)], moving);
    poses++;
  }
  return { project: validateCadProject(p), pairs, poses };
}
if (isEntryPoint(import.meta.url)) {
  const file = process.argv[2];
  if (!file || path.extname(file) !== '.fnpack') throw Error('Neue .fnpack-Zieldatei angeben.');
  const oc = await loadCadKernel({ print() {}, printErr() {} });
  const service = createCadService({ oc });
  try {
    const { project, pairs, poses } = await buildPurchaseAxis(service);
    const packet = encodeFnpackProject(project);
    await fnpack.writeFnpack(file, { ...packet, createOnly: true });
    const saved = await fnpack.openFnpack(file);
    try {
      assert.deepEqual(validateCadProject(saved.index.project).nodes, validateCadProject(packet.project).nodes);
    } finally {
      await saved.close();
    }
    console.log({ file, nodes: project.nodes.length, joints: project.joints.joints.length, pairs, poses });
  } finally {
    service.dispose();
  }
}
