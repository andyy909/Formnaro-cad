// Standalone native assembly, dimensions in mm. Never modifies an open document.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Matrix4, Vector3, Quaternion } from 'three';
import { createCadProject, validateCadProject } from '../src/cad-project.js';
import { createCadJoint, cadJointProblems, applyCadJointRequest } from '../src/cad-joints-data.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { createCadCommandRouter } from '../src/cad-command-router.js';
import { cadRecipeForShape } from '../src/cad-form-controls.js';
import { cableRouteCommands } from '../src/cad-cable-route.js';
import { applyPurchase, drilledRing } from '../src/cad-purchase-native.js';
import { catalogInfo, catalogTag } from '../src/cad-purchase-catalog.js';
import { encodeFnpackProject } from '../src/cad-fnpack-data.js';
import { createPartPropertiesService } from '../src/cad-part-properties-service.js';
import { readCadBrep } from '../src/cad-native-kernel.js';
import fnpack from '../backend/fnpack.cjs';
import { isEntryPoint } from './is-entry-point.mjs';

const Z = [0, 0, 1],
  X = [1, 0, 0],
  Y = [0, 1, 0],
  N = [0, -1, 0],
  back = [-1, 0, 0];
const dark = '#233546',
  black = '#142332',
  metal = '#bcd0dc',
  steel = '#587488',
  orange = '#fa901d',
  amber = '#ffb337',
  aqua = '#10cbce';
const v = (a) => new Vector3(...a),
  offset = (p, d, s) => v(p).addScaledVector(v(d), s).toArray();
function frame(p, d = Z) {
  return new Matrix4()
    .makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(v(Z), v(d).normalize()))
    .setPosition(...p);
}
const at = (p, d) => frame(p, d).toArray();
const local = (m, p) => v(p).applyMatrix4(m).toArray();
const H = 370,
  point = (x, y, z = 0) => [x, y, H + z];
const flange = (n, pcd, bore) => ({ count: n, pcd, bore });
export const axes = [
  ['A1', 'Sockel', 'FHA-25C-100-H-C1024', [0, 0, 114], Z, -165, 165],
  ['A2', 'Schulter', 'FHA-32C-160-H-C1024-B', point(0, -24), N, 0, 105],
  ['A3', 'Ellenbogen', 'FHA-25C-160-H-C1024-B', point(392, 63), Y, -10, 119],
  ['A4', 'Unterarm', 'FHA-17C-160-H-C1024-B', point(608.5, 0), X, -175, 175],
  ['A5', 'Handgelenk', 'FHA-17C-160-H-C1024-B', point(730, -40.5), N, -102, 68],
  ['A6', 'Werkzeug', 'FHA-14C-100-D200-E', point(873, 0), X, -150, 150],
];
export const home = [0, 85, 96, 0, -34, 0];
const values = (q) => q.map((value, i) => ({ jointId: i < 6 ? 'A' + (i + 1) : i === 6 ? 'GL' : 'GR', value }));
export async function makeRobot(service) {
  const router = createCadCommandRouter({ oc: service.kernel, service, makeRecipe: cadRecipeForShape });
  let p = createCadProject({ bed: [1400, 800], name: 'ATLAS R6 Industrial · 950 / 5' });
  const joints = [],
    zones = new Map(),
    route = [],
    seats = [],
    feeds = [];
  const by = (id) => p.nodes.find((n) => n.id === id);
  function fix(parent, n, zone, kind = 'fixed', args = {}) {
    if (!by(n.id)) p.nodes.push(n);
    zones.set(n.id, zone);
    if (parent)
      joints.push(
        createCadJoint(
          { ...p, nodes: [by(parent), n] },
          { kind, parentId: parent, childId: n.id, name: n.name, origin: [0, 0, 0], ...args },
        ).joints[0],
      );
    return n.id;
  }
  const primitive = (type, size, pos, d, color, name, params = {}) =>
    service.nativeNode({ type, size, params }, { transform: at(pos, d), name, color });
  const cyl = (dia, len, pos, d = Z, color = metal, name = 'Sitz') =>
    primitive('cylinder', [dia, dia, len], pos, d, color, name);
  const box = (size, pos, d = Z, r = 0, color = dark, name = 'Form') =>
    primitive('box', size, pos, d, color, name, r ? { edgeStyle: 'round', edgeScope: 'vertical', edgeSize: r } : {});
  const ring = (name, dia, bore, len, pos, d, color, pattern) =>
    drilledRing(service, { name, diameter: dia, bore, length: len, transform: at(pos, d), color, pattern });
  function cut(base, ...holes) {
    const inv = new Matrix4().fromArray(base.transform).invert();
    for (const n of holes) {
      n.solid = false;
      n.transform = inv.clone().multiply(new Matrix4().fromArray(n.transform)).toArray();
    }
    if (base.children) {
      base.children.push(...holes);
      return base;
    }
    const a = { ...base, id: crypto.randomUUID(), transform: new Matrix4().toArray() };
    delete base.recipe;
    return Object.assign(base, { source: 'group', operation: 'union', children: [a, ...holes] });
  }
  function head(parent, zone, pos, d, m = 5, length = 0) {
    const name = 'M' + m + (length ? ' × ' + length : '') + ' · Innensechskant';
    const base = cyl(m * 1.65, m, offset(pos, d, m / 2), d, metal, name);
    const slot = primitive('hexagon', [m * 0.94, m * 0.94, m], offset(pos, d, m), d, black, 'Schlüsselaufnahme');
    const g = cut(base, slot);
    if (length) {
      const stem = cyl(m - 0.2, length + 0.1, [0, 0, -(m + length) / 2 + 0.05], Z, metal, 'Schaft');
      g.children.splice(1, 0, stem);
    }
    fix(parent, g, zone);
  }
  function bolts(parent, zone, pos, d, pattern, m, depth) {
    const f = frame(pos, d);
    for (let i = 0; i < pattern.count; i++) {
      const a = (i * 2 * Math.PI) / pattern.count;
      head(parent, zone, local(f, [(pattern.pcd / 2) * Math.cos(a), (pattern.pcd / 2) * Math.sin(a), 0]), d, m, depth);
    }
  }
  // Axis frames point towards the load. Both housing and output holes are native cuts.
  const drives = [];
  for (const [id, title, sku, o, d, min, max] of axes) {
    const item = catalogInfo(sku),
      i = drives.length;
    const temp = createCadProject();
    const result = applyPurchase(service, temp, { op: 'catalog_insert', id: sku, pos: o, axis: d });
    const [base, body, out] = temp.nodes;
    for (const n of temp.nodes) {
      n.name = id + ' · ' + n.name;
      p.nodes.push(n);
      zones.set(n.id, n === out ? i + 1 : i);
    }
    for (const j of temp.joints.joints) {
      if (j.kind === 'revolute') Object.assign(j, { id, name: id + ' · ' + title, limits: { min, max } });
      joints.push(j);
    }
    const front = offset(o, d, (item.flangeLength ?? 15) + (item.outputLength ?? 10));
    const tail = offset(front, d, -item.length);
    const info = { o, d, base: base.id, out: out.id, tail, front, item };
    drives.push(info);
  }
  const sockets = [-21, 20];
  const foot = fix(
    null,
    cut(
      ring('Fußplatte · 8 Ankerbohrungen', 274, 60, 18, [0, 0, 9], Z, dark, flange(8, 246, 13)),
      ...sockets.flatMap((y) => [cyl(9, 86, [-54, y, 9], X), cyl(11, 17, [-89, y, 12], Z)]),
    ),
    0,
  );
  const owner = [foot, ...drives.map((s) => s.out)];
  const put = (zone, node) => fix(owner[zone], node, zone);
  for (const [i, s] of drives.entries()) {
    const { base, item, o, d, tail, front } = s;
    fix(owner[i], by(base), i);
    const mounting = item.housing,
      m = Number(mounting.thread.slice(1)),
      r = item.diameter / 2;
    const flangeSize = item.flangeLength ?? 15,
      flangeEnd = offset(o, d, flangeSize);
    const sleeveLength = item.length - flangeSize - (item.outputLength ?? 10);
    const outer = item.diameter + (i === 5 ? 0 : 8);
    const inner = item.bodyDiameter + 2;
    const pad = ring('A' + (i + 1) + ' · Sitzflansch', outer, inner, 9, offset(o, d, -4.5), d, dark, {
      ...mounting,
      bore: m,
    });
    put(i, pad);
    bolts(base, i, flangeEnd, d, mounting, m, flangeSize + 7);
    const length = sleeveLength - 9;
    for (const [a, b, color, label] of [
      [0, 5, dark, 'Trennfuge'],
      [5, 8, aqua, 'Statusring'],
      [8, length - 6, orange, 'Gelenkmantel'],
      [length - 6, length, dark, 'Dichtkragen'],
    ]) {
      put(
        i,
        ring(
          'A' + (i + 1) + ' · ' + label,
          outer - (color === aqua ? 1 : 0),
          outer - 6,
          b - a,
          offset(tail, d, (a + b) / 2),
          d,
          color,
        ),
      );
    }
    const t = [6, 8.5, 5.5, 7, 24, 7][i],
      end = offset(tail, d, -t);
    const rear = ring(
      'A' + (i + 1) + ' · rückseitige Durchführung',
      outer,
      item.bore + 1,
      t,
      offset(tail, d, -t / 2),
      d,
      steel,
    );

    const radius = item.bodyDiameter / 2,
      outward = local(frame([0, 0, 0], d), Y);
    const mid = offset(tail, d, -t / 2),
      pathPoint = offset(mid, outward, radius + 5);
    const wireSize = [24, 23, 20, 12, 10, 6][i],
      plugAt = offset(tail, d, sleeveLength / 2 - (i === 5 ? 14 : 28));
    const port = offset(plugAt, outward, radius),
      jack = offset(port, outward, 5);
    // Two connector seats in the insulated feed plate, ending at the hollow-shaft insert.
    const lengthIn = radius + 5 - item.bore / 2;
    cut(
      rear,
      cyl(4.5, t / 2 + 3, offset(pathPoint, d, t / 4 + 0.5), d),
      cyl(4.5, lengthIn + 2, offset(pathPoint, outward, -lengthIn / 2), outward),
    );
    if (i === 4) cut(rear, ...[-1, 1].map((side) => cyl(116, 9, offset(mid, d, 9 * side), d)));
    put(i, rear);
    const receiving = offset(tail, d, t < 7 ? 5 : 6);
    put(i, ring('A' + (i + 1) + ' · Zugentlastung', item.bore, wireSize + 0.4, 7, receiving, d, black));
    put(i, ring('A' + (i + 1) + ' · Kantenschutz', item.bore, wireSize + 0.4, 5, offset(front, d, -4), d, black));
    const sock = put(
      i,
      ring('A' + (i + 1) + ' · Verteiler im Achsdurchgang', item.bore - 0.4, wireSize + 0.6, 5, mid, d, black),
    );
    const radialLength = radius + 5 - item.bore / 2;
    const tap = put(
      i,
      cyl(
        3.6,
        radialLength - 2,
        offset(pathPoint, outward, -1 - radialLength / 2),
        outward,
        aqua,
        'Abzweig · A' + (i + 1),
      ),
    );
    const branch = put(
      i,
      cyl(
        3.6,
        v(jack).distanceTo(v(pathPoint)),
        v(jack).lerp(v(pathPoint), 0.5).toArray(),
        d,
        black,
        'Motorleitung · A' + (i + 1),
      ),
    );
    put(i, cyl(7, 3.2, offset(port, outward, 1.6), outward, steel, 'Motor · Winkelstecker A' + (i + 1)));
    feeds.push({ zone: i, sock, tap, branch, port });

    // Load adapter with actual clearance holes and recessed drive-side thread positions.
    const adapterD = [110, 124, 102, 88, 88, 64][i],
      l = [10, 10, 10, 8, 8, 6][i];
    const face = offset(front, d, l);
    const adapter = ring(
      'A' + (i + 1) + ' · Abtriebsadapter',
      adapterD,
      item.bore + 1,
      l,
      offset(front, d, l / 2),
      d,
      dark,
      { ...item.output, bore: m + 0.5 },
    );
    put(i + 1, adapter);
    bolts(s.out, i + 1, face, d, item.output, m, l + (item.outputLength ?? 10) - 2);
    seats.push({ axis: i + 1, from: tail, to: front, diameter: item.bore });
    Object.assign(s, { end, face, adapterD });
  }

  // Service pans: open towards the cover, hollow behind each drive, bolted edge.
  function panel(zone, label, center, size, normal, r, color, openings = [], cover = true) {
    const [w, h, t] = size,
      m = frame(center, normal);
    const localPoint = (x, y, z) => local(m, [x, y, z]);
    const outer = box(size, center, normal, r, color, label);
    const lip = cover ? 7 : 4;
    const inner = box(
      [w - 2 * lip, h - 2 * lip, t - 3],
      localPoint(0, 0, 2.5),
      normal,
      Math.max(1, r - lip),
      dark,
      'Kabelkammer',
    );
    const bores = openings.map(([pos, d, dia, len = 14]) => cyl(dia, len, pos, d));
    const screws = [];
    if (cover) {
      const dx = w / 2 - Math.max(r, 14),
        dy = h / 2 - 3.5;
      for (const x of w > 260 ? [-dx, 0, dx] : [-dx, dx]) for (const y of [-dy, dy]) screws.push([x, y]);
    }
    const holes = (height, depth, dia) => screws.map(([x, y]) => cyl(dia, depth, localPoint(x, y, height), normal));
    put(zone, cut(outer, inner, ...bores, ...holes(t / 2 - 4, 10, 4)));
    if (!cover) return;
    put(
      zone,
      cut(
        box([w - 1, h - 1, 4], localPoint(0, 0, t / 2 + 2), normal, r - 0.5, dark, label + ' · Wartungsdeckel'),
        ...holes(t / 2 + 2, 6, 4.4),
      ),
    );
    for (const [x, y] of screws) head(owner[zone], zone, localPoint(x, y, t / 2 + 4), normal, 4, 11);
  }
  const recess = (i, diameter) => [drives[i].face, drives[i].d, diameter, 15];
  const opening = (i) => [drives[i].end, drives[i].d, drives[i].item.bore + 2];
  // Structural flange surrounding the head recess preserves an annular seating land.
  panel(
    1,
    'Joch · Drehkonsole',
    [0, 69, 190],
    [132, 242, 82],
    Z,
    38,
    orange,
    [recess(0, 88), [[0, 152, 231], Z, 34]],
    false,
  );
  put(1, box([129, 157, 5], [0, 30, 233.5], Z, 25, dark, 'Drehkonsole · Serviceklappe'));
  for (const x of [-45, 45]) for (const y of [-30, 90]) head(owner[1], 1, [x, y, 236], Z, 4);
  panel(1, 'Joch · Schulterträger', [0, 152, 326], [132, 190, 80], Y, 23, orange, [
    opening(1),
    [[0, 152, 231], Z, 34, 32],
  ]);
  panel(2, 'Oberarm · Kabelwanne', point(196, -101), [542, 146, 78], N, 69, orange, [
    recess(1, 108),
    [point(392, -62), Y, 35],
  ]);
  put(2, ring('A3 · Zentrierring', 125, 35, 10, point(392, -57), Y, dark));
  panel(3, 'Ellenbogen · Rückführung', point(410, 129), [198, 126, 62], Y, 30, orange, [
    recess(2, 89),
    [point(489, 98), Y, 23],
  ]);
  // Short milled bridge blocks have a cross-drilled and plugged raceway.
  function bridge(zone, label, x0, x1, y0, y1, channelX, dia, outward) {
    const x = (x0 + x1) / 2,
      y = (y0 + y1) / 2;
    const blank = box([x1 - x0, y1 - y0, 80], point(x, y), Z, 3, steel, label);
    const alongX = outward > 0 ? [channelX - 4, x1 + 1] : [x0 - 1, channelX + 4];
    const cutY = y1 > 50 ? [-dia / 2 - 2, y1 + 1] : [y0 - 1, dia / 2 + 2];
    const pockets = [-1, 1].map((sign) => box([18, y1 - y0 - 18, x1 - x0 + 4], point(x, y, sign * 25), X, 7));
    put(
      zone,
      cut(
        blank,
        ...pockets,
        ...(zone === 5 ? [cyl(8, 45, point(807, 0, 20), Z)] : []),
        cyl(dia, alongX[1] - alongX[0], point((alongX[1] + alongX[0]) / 2, 0), X),
        cyl(dia, cutY[1] - cutY[0], point(channelX, (cutY[1] + cutY[0]) / 2), Y),
      ),
    );
  }
  bridge(3, 'A4 · Eingangskanal', 474, 506, -40, 98, 489, 24, 1);
  // The load flange bears on the full width skirt of the output manifold.
  const manifold = box([25, 119, 96], point(649, 19.5), Z, 3, orange, 'A4 · Abtriebsbrücke');
  put(
    4,
    cut(
      manifold,
      ...[-1, 1].map((sign) => box([27, 94, 23], point(652, 19, sign * 28), X, 9)),
      cyl(74, 7.5, point(639.75, 0), X),
      cyl(17, 17, point(645, 0), X),
      cyl(17, 91, point(649, 34), Y),
    ),
  );
  panel(4, 'Handgelenk · Eintritt', point(712, 104), [151, 108, 50], Y, 12, orange, [
    opening(4),
    [point(649, 89), Y, 21, 36],
  ]);
  panel(5, 'Handgelenk · Werkzeugseite', point(752, -92.5), [142, 102, 48], N, 12, orange, [
    recess(4, 74),
    [point(807, -68.5), Y, 16],
  ]);
  bridge(5, 'A6 · Kabelträger', 798.5, 818, -68.5, 42, 807, 14, 1);
  // Removable housing details and side markings on the accessible maintenance panel.
  function trim(z, name, x, y, h, w, b, r, c, depth = 2) {
    return put(z, box([w, b, depth], point(x, y, h), N, r, c, name));
  }
  trim(2, 'Oberarm · eingelegte Blende', 196, -145, 0, 252, 95, 33, steel);
  trim(2, 'Oberarm · Blendenkern', 196, -147, 0, 243, 87, 31, black);
  trim(2, 'Oberarm · Lichtleiter', 196, -148.8, -25, 176, 3, 1, aqua, 1.6);
  for (let i = 0; i < 5; i++) trim(2, 'Lüftung · Lamelle ' + (i + 1), 113 + i * 9, -149, 6, 4, 30, 1.9, steel);
  // Compact raised R6 mark using native rounded strokes.
  for (const [x, z, w, h] of [
    [181, 5, 5, 36],
    [195.6, 21, 23.8, 5],
    [205, 13, 5, 10.6],
    [195.6, 5, 23.8, 5],
    [219, 5, 5, 36],
    [232, 21, 20.6, 5],
    [233.6, 4, 23.8, 5],
    [233.6, -11, 23.8, 5],
    [243, -3.5, 5, 9.6],
  ]) {
    trim(2, 'Typzeichen R6', x, -149, z, w, h, 1.3, metal);
  }
  const leg = box([5, 16, 2], point(200, -149, -6.2), N, 1.5, metal, 'R · Diagonale');
  leg.transform = frame(point(200, -149, -6.2), N)
    .multiply(new Matrix4().makeRotationZ(0.53))
    .toArray();
  put(2, leg);
  for (const [x, id, r] of [
    [0, 'A2', 55],
    [392, 'A3', 54],
  ]) {
    put(2, ring(id + ' · Kontrastring', 2 * r, 2 * r - 5, 2, point(x, -145), N, aqua));
    put(2, cyl(2 * r - 10, 4, point(x, -146), N, steel, id + ' · Revisionskappe'));
    put(2, cyl(2 * r - 20, 3, point(x, -149.5), N, orange, id + ' · Stirnblende'));
    for (let j = 0; j < 6; j++) {
      const a = (j * Math.PI) / 3;
      head(owner[2], 2, point(x + 34 * Math.cos(a), -151, 34 * Math.sin(a)), N, 4);
    }
  }
  // Base connector panel in a recessed feed pedestal.
  put(
    0,
    cut(
      ring('Sockel · Standkragen', 204, 192, 92, [0, 0, 64], Z, orange),
      ...sockets.map((y) => cyl(14, 24, [-100, y, 55], X)),
    ),
  );
  put(0, ring('Sockel · Kennring', 202, 192, 4, [0, 0, 112], Z, aqua));
  put(0, ring('Sockel · Abschluss', 204, 163, 15, [0, 0, 121.5], Z, dark));
  put(
    0,
    cut(
      box([16, 88, 72], [-110, 0, 54], Z, 3, dark, 'Sockel · Steckfeld'),
      ...sockets.map((y) => cyl(14, 18, [-110, y, 55], X)),
    ),
  );
  put(
    0,
    cut(cyl(59.8, 18, [0, 0, 9], Z, steel, 'Sockel · Klemmenblock'), ...sockets.map((y) => cyl(8, 36, [-26, y, 9], X))),
  );
  for (const [y, d] of [
    [-21, 25],
    [20, 20],
  ]) {
    put(0, ring('Steckverbinder · Schirm', d, d - 5, 12, [-124, y, 55], back, metal));
    put(0, ring('Steckverbinder · Durchführung', 13.5, 8, 22, [-107, y, 55], X, steel));
    put(0, cyl(d - 5.2, 9, [-122.5, y, 55], back, black, 'Steckverbinder · Isolator'));
    for (let j = 0; j < 4; j++)
      put(
        0,
        cyl(
          2,
          3,
          [-128.5, y + 4 * Math.sin((j * Math.PI) / 2), 55 + 4 * Math.cos((j * Math.PI) / 2)],
          back,
          amber,
          'Kontakt',
        ),
      );
  }

  // Camera bracket belongs to the non-rolling part of A6.
  put(
    5,
    cut(box([18, 30, 75], point(807.5, 0, 77.5), Z, 3, dark, 'Kamera · Hals'), cyl(9, 79, point(807, 0, 77.5), Z)),
  );
  put(
    5,
    cut(
      box([66, 38, 10], point(831, 0, 120), Z, 6, steel, 'Kamera · Schlitten'),
      cyl(9, 14, point(807, 0, 120), Z),
      cyl(9, 44, point(823, 0, 120), X),
      cyl(9, 10, point(840, 0, 124), Z),
    ),
  );
  const optics = point(854, 0, 143),
    lensStart = point(883, 0, 132),
    lensDir = v(point(950, 0)).sub(v(lensStart)).normalize().toArray();
  const housing = box([84, 58, 36], optics, Z, 7, dark, 'Kamera · fest kalibriert');
  put(5, cut(housing, box([90, 96, 60], offset(lensStart, lensDir, 30), lensDir), cyl(9, 12, point(840, 0, 126), Z)));
  put(5, box([80, 54, 4], point(854, 0, 163), Z, 7, orange, 'Kamera · Serviceklappe'));
  for (const x of [822, 886]) for (const y of [-19, 19]) head(owner[5], 5, point(x, y, 165), Z, 3);
  for (const [len, dia, s, c, name] of [
    [6, 30, 3, steel, 'Fassung'],
    [10, 27, 11, black, 'Objektiv'],
    [2, 28, 17, aqua, 'Lichtring'],
    [1, 22, 18.5, '#244a60', 'Schutzglas'],
  ])
    put(5, cyl(dia, len, offset(lensStart, lensDir, s), lensDir, c, 'Kamera · ' + name));
  // Parallel gripper and two independently editable slides.
  const grip = box([62, 114, 32], point(913, 0), X, 10, dark, 'Greifer · Elektroantrieb');
  put(
    6,
    cut(
      grip,
      cyl(53, 8, point(900, 0), X),
      cyl(12, 18, point(905, 0), X),
      cyl(8, 110, point(922, 0), Y),
      box([18, 104, 16], point(924, 0), Z),
    ),
  );
  const sp = fix(owner[6], cyl(7.9, 110, point(922, 0), Y, metal, 'Greifer · gegenläufige Spindel'), 6, 'revolute', {
    id: 'G',
    origin: point(922, 0),
    axis: Y,
    limits: { min: -420, max: 1380 },
  });
  put(
    6,
    cut(box([52, 109, 4], point(931, 0), X, 5, steel, 'Greifer · Führungsplatte'), box([8, 104, 16], point(931, 0), Z)),
  );
  for (const side of [-1, 1]) {
    const id = side < 0 ? 'GL' : 'GR',
      a = [0, -side, 0];
    const finger = box([46, 16, 44], point(955, side * 36), X, 4, orange, 'Greifer · Backe ' + id);
    const jaw = fix(owner[6], finger, 7 + (side > 0 ? 1 : 0), 'prismatic', {
      id,
      origin: point(933, side * 36),
      axis: a,
      limits: { min: -7, max: 23 },
    });
    const detail = (n) => fix(jaw, n, 7 + (side > 0 ? 1 : 0));
    detail(
      cut(
        box([18, 14, 15.8], point(924, side * 36), Z, 1, steel, 'Greifer · Spindelmutter ' + id),
        cyl(8, 16, point(922, side * 36), Y),
      ),
    );
    detail(box([42, 4, 40], point(956, side * 26), X, 1.5, black, 'Greifer · Elastomerauflage'));
    for (const z of [-11, 11]) detail(cyl(7, 2, point(953, side * 45, z), Y, metal, 'Greifer · Haltestift'));
  }
  // Coaxial endpoints separate the moving harness sections. A swept envelope
  // represents the bundle, not its individual conductor or fatigue behaviour.
  async function loom(zone, name, dia, corners, r, color = aqua) {
    const segs = [];
    const dir = (a, b) => {
      let k = b.findIndex((v, i) => Math.abs(v - a[i]) > 1e-6);
      return Math.sign(b[k] - a[k]) * (k + 1);
    };
    const step = (p, a, l) => p.map((v, i) => v + (i + 1 === Math.abs(a) ? l * Math.sign(a) : 0));
    let prev = corners[0];
    function line(q) {
      const length = v(prev).distanceTo(v(q));
      assert(length > 0.01);
      segs.push({ kind: 'line', start: prev, end: q, length });
      prev = q;
    }
    for (let i = 1; i < corners.length - 1; i++) {
      const q = corners[i],
        incoming = dir(corners[i - 1], q),
        outgoing = dir(q, corners[i + 1]),
        radius = Array.isArray(r) ? r[i - 1] : r;
      const start = step(q, incoming, -radius),
        end = step(q, outgoing, radius),
        center = step(start, outgoing, radius);
      assert.equal(dir(prev, start), incoming);
      line(start);
      segs.push({ kind: 'arc', start, end, center, incoming, outgoing, radius, length: (Math.PI * radius) / 2 });
      prev = end;
    }
    line(corners.at(-1));
    const result = await router.run(createCadProject(), {
      kind: 'batch',
      commands: cableRouteCommands({ segments: segs, color, diameter: dia }, 'Strang'),
    });
    const wire = result.project.nodes[0];
    wire.name = name;
    put(zone, wire);
    route.push({
      id: wire.id,
      zone,
      name,
      dia,
      r,
      length: segs.reduce((s, n) => s + n.length, 0),
      start: corners[0],
      end: corners.at(-1),
    });
  }
  for (const y of sockets)
    await loom(
      0,
      y < 0 ? 'Kabel · Leistungseingang' : 'Kabel · Dateneingang',
      6,
      [
        [-118, y, 55],
        [-89, y, 55],
        [-89, y, 9],
        [-8, y, 9],
      ],
      [6, 4],
      y < 0 ? black : aqua,
    );
  await loom(0, 'Kabel · Sockeleintritt', 24, [[0, 0, 18], drives[0].face], 0);
  await loom(
    1,
    'Kabel · A1 zu A2',
    23,
    [drives[0].face, [0, 0, 192], [0, 152, 192], point(0, 152), drives[1].face],
    [31, 31, 31],
  );
  await loom(2, 'Kabel · Schulterausgang', 20, [drives[1].face, point(0, -101), point(64, -101)], 30);
  const radius = 90,
    angle = Math.acos(1 - 22 / radius),
    span = radius * Math.sin(angle);
  const a0 = (392 - 4 * span) / 2;
  const straight = async (x0, x1, tag) => loom(2, 'Kabel · ' + tag, 20, [point(x0, -101), point(x1, -101)], 0);
  await straight(64, a0, 'Klemme links');
  for (let i = 0; i < 4; i++) {
    const sign = [1, -1, -1, 1][i],
      ang = [0, angle, 0, -angle][i];
    const start = point(a0 + i * span, -101, [0, 22, 44, 22][i]);
    const center = offset(start, [-Math.sin(ang), 0, Math.cos(ang)], sign * radius);

    const blank = primitive('torus', [200, 200, 20], center, N, aqua, 'Reservebogen', { wall: 20 });
    const keep = [blank];
    for (const [a, orientation] of [
      [ang, 1],
      [ang + sign * angle, -1],
    ]) {
      const tangent = [Math.cos(a) * orientation, 0, Math.sin(a) * orientation];
      const cutter = box([240, 240, 240], offset(center, tangent, 120), tangent);
      cutter.transform = frame(center, N).invert().multiply(new Matrix4().fromArray(cutter.transform)).toArray();
      keep.push(cutter);
    }
    blank.transform = new Matrix4().toArray();
    const arc = {
      id: crypto.randomUUID(),
      kind: 'cad',
      solid: true,
      name: 'Kabel · Reservebogen ' + (i + 1),
      color: aqua,
      transform: at(center, N),
      source: 'group',
      operation: 'intersection',
      children: keep,
      brep: blank.brep,
      stats: blank.stats,
    };
    put(2, arc);
    route.push({
      id: arc.id,
      zone: 2,
      name: arc.name,
      dia: 20,
      r: radius,
      length: angle * radius,
      start,
      end: point(a0 + (i + 1) * span, -101, [22, 44, 22, 0][i]),
    });
  }
  await straight(392 - a0, 328, 'Klemme rechts');
  for (const x of [65, 327]) {
    put(2, ring('Zugentlastung · Schelle', 30, 20.5, 12, point(x, -101), X, steel));
    put(2, cut(box([12, 36, 17], point(x, -84), Z, 2, dark, 'Zugentlastung · Fuß'), cyl(30, 14, point(x, -101), X)));
  }
  await loom(2, 'Kabel · Ellenbogeneintritt', 20, [point(328, -101), point(392, -101), drives[2].face], 30);
  await loom(
    3,
    'Kabel · A3 zu A4',
    12,
    [drives[2].face, point(392, 130), point(489, 130), point(489, 0), drives[3].face],
    [22, 19, 12],
  );
  await loom(
    4,
    'Kabel · A4 zu A5',
    10,
    [drives[3].face, point(649, 0), point(649, 102), point(730, 102), drives[4].face],
    [8, 14, 14],
  );
  await loom(
    5,
    'Kabel · A5 zu A6',
    6,
    [drives[4].face, point(730, -92), point(807, -92), point(807, 0), drives[5].face],
    [14, 12, 7],
  );
  await loom(6, 'Kabel · Greifer', 6, [drives[5].face, point(914, 0)], 0);

  await loom(
    5,
    'Kabel · Kamerazweig',
    4,
    [point(807, 0, 3), point(807, 0, 120), point(840, 0, 120), point(840, 0, 131)],
    [4, 4],
    black,
  );
  // Recessed wrist identification and repeated contrasting cover seams.
  put(5, ring('A5 · Servicering', 74, 69, 2, point(730, -121.5), N, aqua));
  put(5, cyl(64, 3, point(730, -122), N, steel, 'A5 · Wartungsdeckel Mitte'));
  put(5, cyl(50, 2, point(730, -124.5), N, orange, 'A5 · Stirnblende'));
  for (let i = 0; i < 4; i++) {
    const a = (i * Math.PI) / 2;
    head(owner[5], 5, point(730 + 18 * Math.cos(a), -125.5, 18 * Math.sin(a)), N, 3);
  }
  const layers = {
    default: '01 · Tragwerk',
    drives: '02 · Antriebe',
    cover: '03 · Gehäuse und Deckel',
    bolts: '04 · Befestigungen',
    loom: '05 · Innenverkabelung',
    tool: '06 · Greifer und Kamera',
  };
  p.layers = Object.entries(layers).map(([id, name]) => ({ id, name, hidden: false, locked: false }));
  for (const n of p.nodes) {
    n.layerId = catalogTag(n)
      ? 'drives'
      : /Kabel ·|Zugentlastung|Kantenschutz|Klemmenblock|Motorleitung|Motor · Winkel|Abzweig|Verteiler|Kontakt|Steckverbinder/.test(
            n.name,
          )
        ? 'loom'
        : /^M\d/.test(n.name)
          ? 'bolts'
          : /Greifer|Kamera/.test(n.name)
            ? 'tool'
            : /Statusring|Servicering|Gelenkmantel|kragen|Deckel|deckel|Blende|blende|Typzeichen|Lichtleiter|Belüftung|Lüftung|Kontrast|Revisionskappe|R · Diagonale|Trennfuge|Serviceklappe/i.test(
                  n.name,
                )
              ? 'cover'
              : 'default';
    const z = zones.get(n.id),
      folderId = n.layerId + '-' + z;
    if (!p.folders.some((f) => f.id === folderId))
      p.folders.push({
        id: folderId,
        name: [
          'Fuß',
          'A1 · Konsole',
          'A2 · Oberarm',
          'A3 · Unterarm',
          'A4 · Handaufnahme',
          'A5 · Handgelenk',
          'A6 · Werkzeug',
          'Backe links',
          'Backe rechts',
        ][z],
        layerId: n.layerId,
        parentId: null,
        hidden: false,
        locked: false,
      });
    n.folderId = folderId;
    if (catalogTag(n)) continue;
    const [name, densityGcm3] = /^M\d|Spindel|Haltestift/.test(n.name)
      ? ['Stahl', 7.85]
      : /^Kabel/.test(n.name)
        ? ['Leitungsbündel · Ansatz', 1.65]
        : /Gelenkmantel|Trennfuge|Dichtkragen|Statusring|Wartungsdeckel|Stirnblende|Blendenkern|Elastomer|Typzeichen|Kamera · fest|Standkragen|Objektiv|Revisionskappe/.test(
              n.name,
            )
          ? ['Kunststoff · Ansatz', 1.18]
          : ['Aluminium · Ansatz', 2.7];
    n.metadata = { ...n.metadata, partProperties: { version: 1, material: { name, densityGcm3 } } };
  }

  p.joints = {
    version: 3,
    bases: [foot],
    joints,
    gears: [],
    drives: ['GL', 'GR'].map((id) => ({
      id: 's' + id,
      name: 'Greifer · ' + id,
      kind: 'screw',
      rotary: 'G',
      linear: id,
      lead: 6,
      direction: 1,
      phase: 0,
    })),
  };
  console.log('Rebuild', p.nodes.length);
  p = await service.rebuild(p);
  assert.deepEqual(cadJointProblems(p), []);
  return { p: validateCadProject(p), zones, drives, route, seats };
}
function massGeometry(oc, n) {
  const volumeMm3 = n.stats.volume,
    shape = readCadBrep(oc, n.brep.data),
    props = new oc.GProp_GProps();
  let center;
  try {
    const err = oc.BRepGProp.VolumePropertiesGK(shape, props, 1e-5, true, true, true, false, false);
    assert(err >= 0 && Math.abs(props.Mass() - volumeMm3) < Math.max(0.001, volumeMm3 * 0.0001), n.name);
    center = props.CentreOfMass();
    const centerMm = local(new Matrix4().fromArray(n.transform), [center.X(), center.Y(), center.Z()]);
    return { volumeMm3, centerMm };
  } finally {
    center?.delete();
    props.delete();
    shape.delete();
  }
}
if (isEntryPoint(import.meta.url)) {
  const service = createCadService({ oc: await loadCadKernel({ print() {}, printErr() {} }) });
  try {
    const { p, zones, drives, route, seats } = await makeRobot(service);
    console.log('native', p.nodes.length, p.joints.joints.length);
    const target = process.argv[2];
    if (!target || fs.existsSync(target)) throw Error('Use a new empty target directory');
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, 'flat.ocad'), JSON.stringify(p));
    const move = (q) => {
      const copy = { ...p, nodes: p.nodes.map((n) => ({ ...n })), joints: structuredClone(p.joints) };
      applyCadJointRequest(copy, { action: 'move', values: values(q) });
      assert.deepEqual(cadJointProblems(copy), []);
      return copy;
    };
    const posed = move(home);
    fs.writeFileSync(path.join(target, 'preview.ocad'), JSON.stringify(posed));
    fs.writeFileSync(
      path.join(target, 'layout.json'),
      JSON.stringify({ zones: [...zones.values()], route, seats, axes, home }),
    );
    const packet = encodeFnpackProject(posed),
      file = path.join(target, 'ATLAS R6 Industrial 950.fnpack');
    await fnpack.writeFnpack(file, { ...packet, createOnly: true });
    const saved = await fnpack.openFnpack(file);
    try {
      assert.deepEqual(validateCadProject(saved.index.project).nodes, validateCadProject(packet.project).nodes);
    } finally {
      await saved.close();
    }
    console.log('reopened', file);
    if (process.env.ATLAS_SKIP_MASS) process.exitCode = 0;
    else {
      const summary = await createPartPropertiesService({
        revision: () => 1,
        materialize: async () => p,
        query: async (_, q) =>
          massGeometry(
            service.kernel,
            p.nodes.find((n) => n.id === q.id),
          ),
      }).measure({ grouped: true });
      assert(
        summary.rows.every((row) => Number.isFinite(row.massG)),
        'Missing mass in assembly',
      );
      console.log('BOM', summary.totalCount, summary.knownMassG);
      fs.writeFileSync(path.join(target, 'bom.json'), JSON.stringify(summary));
    }
  } catch (e) {
    console.error(e.stack.slice(0, 1200));
    process.exitCode = 1;
  } finally {
    service.dispose();
  }
}
