import { inspectPurchase } from './cad-purchase-inspection.js';
import { cadBytesDigest } from './cad-geometry-digest.js';
import { originalStep } from './cad-purchase-catalog.js';
import { Matrix4, Vector3, Quaternion } from 'three';
import {
  catalogGeometryMatches,
  catalogInfo,
  catalogSchemas,
  catalogTag,
  identifyPurchase,
} from './cad-purchase-catalog.js';
import { createCadJoint, cadJointProblems } from './cad-joints-data.js';
import { readCadBrep, transformCad, cadBoolean } from './cad-native-kernel.js';
import { flags } from './organization.js';
import { validateAffineMatrix } from './cad-project.js';

const tr = (x, y, z) => new Matrix4().makeTranslation(x, y, z);
const shift = (frame, z) =>
  frame
    .clone()
    .multiply(tr(0, 0, z))
    .toArray();
function check(ok, text) {
  if (!ok) throw Error(text);
}
function vector(v) {
  check(
    Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n) && Math.abs(n) <= 100000),
    'Drei endliche Koordinaten erforderlich.',
  );
  return new Vector3(...v);
}
function frameAt(pos, axis = [0, 0, 1]) {
  const z = vector(axis);
  check(z.length() > 1e-8, 'Montageachse fehlt.');
  return new Matrix4()
    .makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0, 0, 1), z.normalize()))
    .setPosition(vector(pos));
}
function mountFrame(project, id) {
  const n = project.nodes.find((n) => n.id === id);
  check(
    n?.kind === 'cad' && n.solid && !n.suppressed && !flags(n, project).locked,
    'Eine freie, ungesperrte CAD-Montagefläche wählen.',
  );
  const frame = new Matrix4().fromArray(validateAffineMatrix(n.transform));
  const { min, max } = n.stats.bounds;
  const axes = [0, 1, 2].map((k) => new Vector3().setFromMatrixColumn(frame, k));
  check(
    axes.every((a) => Math.abs(a.length() - 1) < 1e-7) && Math.abs(frame.determinant() - 1) < 1e-7,
    'Starres Bezugssystem ohne Skalierung erforderlich.',
  );
  return frame.multiply(tr((min[0] + max[0]) / 2, (min[1] + max[1]) / 2, max[2]));
}
// The base frame is the mounting plane. Only documented bolt circles are
// drilled. Shoulder positions and ring boundaries are envelope assumptions.
function sections(p) {
  switch (p.category) {
    case 'actuator': {
      const flange = p.flangeLength ?? 15,
        output = p.outputLength ?? 10,
        body = p.length - flange - output;
      return [
        ['base', 'Gehäuseflansch', p.diameter, p.bore, flange, flange / 2, p.housing],
        ['body', 'Servogehäuse', p.bodyDiameter, p.bore, body, -body / 2],
        ['output', 'Abtrieb', p.outputDiameter ?? 85, p.bore, output, flange + output / 2, p.output],
      ];
    }
    case 'motor':
      return [
        ['base', 'Stator', p.diameter, 56, p.length, p.length / 2],
        ['output', 'Rotor', 55.6, p.bore, p.rotorLength, p.length / 2],
      ];
    case 'gear':
      return [
        ['base', 'Getriebegehäuse', p.diameter, p.bore, 45, 22.5, p.housing],
        ['output', 'Abtriebsflansch', 90, p.bore, 10.5, 50.25, p.output],
      ];
    case 'bearing':
      return [
        ['base', 'Außenring', p.diameter, p.pitch + 0.1, p.length, p.length / 2, p.housing],
        ['output', 'Innenring', p.pitch - 0.1, p.bore, p.length, p.length / 2, p.output],
      ];
  }
}
export function drilledRing(
  service,
  { id = crypto.randomUUID(), name, diameter, bore, length, transform, pattern, color },
) {
  const body = service.nativeNode(
    { type: 'tube', size: [diameter, diameter, length], params: { wall: (diameter - bore) / 2 } },
    { name },
  );
  if (!pattern) return { ...body, id, transform, color };
  const children = [body];
  for (let i = 0; i < pattern.count; i++) {
    const angle = (i * Math.PI * 2) / pattern.count,
      d = pattern.bore,
      r = pattern.pcd / 2;
    children.push(
      service.nativeNode(
        { type: 'cylinder', size: [d, d, length + 2] },
        {
          name: 'Bohrung ' + (i + 1),
          solid: false,
          transform: tr(r * Math.cos(angle), r * Math.sin(angle), 0).toArray(),
        },
      ),
    );
  }
  return {
    id,
    name,
    color,
    kind: 'cad',
    source: 'group',
    operation: 'union',
    children,
    solid: true,
    transform,
    brep: body.brep,
    stats: body.stats,
  };
}
function bounds(n) {
  const { min, max } = n.stats.bounds,
    m = new Matrix4().fromArray(n.transform);
  const lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < 8; i++) {
    const a = new Vector3(...min.map((v, k) => (i & (1 << k) ? max[k] : v))).applyMatrix4(m).toArray();
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], a[k]);
      hi[k] = Math.max(hi[k], a[k]);
    }
  }
  return { lo, hi };
}
function shape(oc, n) {
  check(n.brep?.data, 'Kollisionsprüfung benötigt geladene CAD-Geometrie.');
  const local = readCadBrep(oc, n.brep.data);
  try {
    return transformCad(oc, local, n.transform);
  } finally {
    local.delete();
  }
}
export function checkPurchaseSeat(service, parent, base) {
  const oc = service.kernel;
  let a, b, distance;
  try {
    a = shape(oc, parent);
    b = shape(oc, base);
    distance = new oc.BRepExtrema_DistShapeShape(a, b);
    check(
      distance.IsDone() && Number.isFinite(distance.Value()) && distance.Value() <= 1e-5,
      'Kein Kontakt mit der Montagefläche. Andere Auflage wählen.',
    );
  } finally {
    distance?.delete();
    b?.delete();
    a?.delete();
  }
}
export function checkPurchaseClearance(service, existing, added) {
  const oc = service.kernel;
  const other = existing.filter((n) => !n.suppressed && n.kind === 'cad' && n.solid).map((n) => [n, bounds(n)]);
  let pairs = 0;
  for (const n of added) {
    const box = bounds(n);
    let left;
    try {
      for (const [prior, b] of other) {
        if (box.lo.some((v, i) => v >= b.hi[i] - 1e-7 || box.hi[i] <= b.lo[i] + 1e-7)) continue;
        check(++pairs <= 500, 'Zu viele mögliche Kontakte. Montagebereich einschränken.');
        left ??= shape(oc, n);
        const right = shape(oc, prior);
        let result;
        try {
          result = cadBoolean(oc, 'intersection', left, right, { allowEmpty: true });
          check(!result, 'Kollision zwischen ' + n.name + ' und ' + prior.name + '. Einbaulage prüfen.');
        } finally {
          result?.delete();
          right.delete();
        }
      }
    } finally {
      left?.delete();
    }
  }
  return pairs;
}
export function applyPurchase(service, project, command) {
  const fields = catalogSchemas[command.op];
  check(
    fields &&
      Object.keys(command).every((k) => k === 'op' || Object.hasOwn(fields.properties, k)) &&
      fields.required.every((k) => Object.hasOwn(command, k)),
    'Ungültiger Kaufteilauftrag.',
  );
  const item = catalogInfo(command.id);
  check(item.quality === 'Maßmodell', 'Nur Datenblatt verfügbar. Lokales STEP zuordnen.');
  if (command.op === 'catalog_replace') {
    const selected = project.nodes.find((n) => n.id === command.target),
      old = selected && catalogTag(selected);
    check(
      old?.source === 'model' && old.item.interface === item.interface,
      'Schnittstelle abweichend oder Original-STEP. Separat einsetzen und Montage neu prüfen.',
    );
    const group = project.nodes.filter((n) => catalogTag(n)?.owner === old.owner);
    const expected = sections(item);
    check(
      group.length === expected.length && expected.every(([role]) => group.some((n) => catalogTag(n).role === role)),
      'Kaufteil unvollständig oder kopiert. Platzierung neu einfügen.',
    );
    const base = group.find((n) => catalogTag(n).role === 'base');
    for (const n of group) {
      const tag = catalogTag(n);
      check(
        !flags(n, project).locked &&
          !n.suppressed &&
          !n.definitionId &&
          catalogGeometryMatches(n, group.length) &&
          tag.item.id === old.item.id &&
          tag.source === 'model',
        'Verknüpfte, gesperrte oder inkonsistente Baugruppe.',
      );
      check(
        n === base || project.joints?.joints.some((j) => j.parentId === base.id && j.childId === n.id),
        'Zuordnung der Kaufteilgelenke fehlt.',
      );
      n.name = item.id + ' · ' + expected.find(([r]) => r === tag.role)[1];
      identifyPurchase(n, item, tag.role, tag.owner);
    }
    check(!cadJointProblems(project).length, 'Gelenke vor Variantenwechsel prüfen.');
    return {
      baseId: base.id,
      ids: group.map((n) => n.id),
      outputId: group.find((n) => catalogTag(n).role === 'output').id,
    };
  }
  const frame =
    command.op === 'catalog_mount' ? mountFrame(project, command.parentId) : frameAt(command.pos, command.axis);
  const owner = crypto.randomUUID(),
    added = [];
  const origin = new Vector3().setFromMatrixPosition(frame).toArray(),
    axis = new Vector3().setFromMatrixColumn(frame, 2).toArray();
  for (const [role, label, diameter, bore, length, z, pattern] of sections(item)) {
    const n = drilledRing(service, {
      name: item.id + ' · ' + label,
      diameter,
      bore,
      length,
      pattern,
      transform: shift(frame, z),
      color: role === 'output' ? '#d2dee6' : role === 'body' ? '#344a5e' : '#758fa4',
    });
    identifyPurchase(n, item, role, owner);
    n.folderId = project.activeFolderId ?? null;
    n.layerId = project.activeLayerId;
    check(!flags(n, project).locked, 'Aktive Ablage gesperrt.');
    project.nodes.push(n);
    added.push(n);
  }
  const base = added[0];
  function connect(parentId, childId, kind, name) {
    project.joints = createCadJoint(project, { parentId, childId, kind, origin, axis, name });
  }
  if (command.parentId) connect(command.parentId, base.id, 'fixed', 'Montage · ' + item.series);
  for (const n of added.slice(1))
    connect(
      base.id,
      n.id,
      catalogTag(n).role === 'output' ? 'revolute' : 'fixed',
      item.series + ' · ' + catalogTag(n).role,
    );
  return { baseId: base.id, ids: added.map((n) => n.id), outputId: added.at(-1).id };
}
export async function importPurchaseStep(service, project, { id, bytes, pos, inspect = false }) {
  const item = catalogInfo(id),
    before = project.nodes.length;
  check(
    bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 128 * 1024 ** 2,
    'STEP-Datei bis 128 MiB wählen.',
  );
  let digest = item.downloadBytes ? cadBytesDigest(bytes) : null;
  if (item.provider === 'freecad') {
    const prefix = new TextEncoder().encode('blob ' + bytes.length + '\0'),
      data = new Uint8Array(prefix.length + bytes.length);
    data.set(prefix);
    data.set(bytes, prefix.length);
    digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', data)), (v) =>
      v.toString(16).padStart(2, '0'),
    ).join('');
  }
  if (item.checksum) check(digest === item.checksum, 'Datei stimmt nicht mit dem Katalogeintrag überein.');
  const original = !!item.checksum || originalStep(item, digest);
  service.stepAssembly(project, bytes, { name: item.id });
  const added = project.nodes.slice(before),
    owner = crypto.randomUUID();
  check(added.length, 'Keine Körper in STEP.');
  const boxes = added.map(bounds),
    lo = [0, 1, 2].map((k) => Math.min(...boxes.map((v) => v.lo[k]))),
    hi = [0, 1, 2].map((k) => Math.max(...boxes.map((v) => v.hi[k])));
  const sizes = hi.map((v, i) => v - lo[i]).sort((a, b) => a - b);
  check(
    item.checksum
      ? sizes.every((v) => Number.isFinite(v) && v > 0)
      : item.provider === 'pololu'
        ? sizes.every((v, i) => Math.abs(v - [36.8, 36.8, 84.2][i]) < 0.25)
        : sizes[1] >= item.diameter * 0.9 &&
          sizes[2] <= item.diameter * 1.6 &&
          sizes[0] >= item.length * 0.8 &&
          sizes[0] <= item.length * 1.4,
    'Abmessungen weichen von der Kaufteilhülle ab. Datei und Variante prüfen.',
  );
  const delta = vector(pos).sub(new Vector3(...lo.map((v, k) => (v + hi[k]) / 2)));
  for (const [i, n] of added.entries()) {
    n.transform = tr(...delta.toArray())
      .multiply(new Matrix4().fromArray(n.transform))
      .toArray();
    identifyPurchase(n, item, i === 0 ? 'base' : 'component', owner, 'step', added.length, original);
  }
  checkPurchaseClearance(service, project.nodes.slice(0, before), added);
  if (inspect) {
    const scan = inspectPurchase(
      service,
      added,
      hi.map((v, k) => v - lo[k]),
    );
    check(scan.solids > 0, 'STEP enthält keinen Volumenkörper.');
    return { purchase: scan };
  }
}
