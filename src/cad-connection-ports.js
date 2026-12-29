import { catalogTag, catalogGeometryMatches } from './cad-purchase-catalog.js';
import { Vector3, Matrix4, Quaternion, Euler, Ray } from 'three';
import { cadPoint, inverseCadMatrix, multiplyCadMatrices } from './cad-affine.js';
import { identifyFit, fitFeatures } from './cad-mechanical-fit-sources.js';
import { rigidDelta, triangleTree } from './cad-motion-contact.js';
import { flags } from './organization.js';

function middle(f) {
  return f.center.clone().addScaledVector(f.z, (f.start + f.end) / 2);
}

// Derived from the current model. No second, independently moving frame store.
export function connectionPorts(project, id, records) {
  const part = project.nodes.find((n) => n.id === id);
  if (!part || part.suppressed) return [];
  const all = [];
  const purchase = catalogTag(part);
  if (purchase?.source === 'model' && catalogGeometryMatches(part)) {
    const { role, item } = purchase;
    const axis = role === 'body' ? part.transform.slice(4, 7) : part.transform.slice(8, 11);
    const port = (name, kind, local, diameter) =>
      all.push({ name, kind, point: cadPoint(part.transform, local), local, diameter, axis });
    if (role === 'body') port('Motorleitung · radial (schematisch)', 'wire', [0, item.bodyDiameter / 2, item.provider === 'mini' ? -14 : -28], 8);
    if (role === 'base' || role === 'output') {
      const z = part.stats.bounds[role === 'base' ? 'min' : 'max'][2];
      port(role === 'base' ? 'Montage · Bohrung' : 'Abtrieb · Bohrung', 'axis', [0, 0, z], item.bore);
      const circle = role === 'base' ? item.housing : item.output;
      if (circle)
        for (let i = 0; i < circle.count; i++) {
          const a = (i * 2 * Math.PI) / circle.count;
          port(
            circle.thread + ' · Loch ' + (i + 1),
            'axis',
            [(circle.pcd / 2) * Math.cos(a), (circle.pcd / 2) * Math.sin(a), z],
            circle.bore,
          );
        }
    }
  }
  for (const d of project.followCables ?? []) {
    for (const [owner, p, side] of [
      [d.leftId, d.startLocal, 'Start'],
      [d.rightId, d.endLocal, 'Ende'],
    ])
      if (owner === id)
        all.push({
          name: d.name + ' · ' + side,
          kind: 'wire',
          point: cadPoint(part.transform, p),
          local: p.slice(),
          diameter: d.diameter,
        });
  }
  for (const j of project.joints?.joints ?? []) {
    if (j.kind === 'fixed' || (j.childId !== id && j.parentId !== id)) continue;
    const frame = multiplyCadMatrices(part.transform, j.childId === id ? j.childFrame : j.parentFrame);
    all.push({ name: j.name + ' · Gelenkachse', kind: 'axis', point: frame.slice(12, 15), axis: frame.slice(8, 11) });
  }
  for (const f of fitFeatures(part)) {
    if (f.reason) continue;
    all.push({
      name: (f.inner ? 'Bohrung' : 'Welle') + ' Ø ' + Number((f.radius * 2).toFixed(3)),
      kind: 'axis',
      point: middle(f).toArray(),
      axis: f.z.toArray(),
    });
  }
  if (records) {
    const tree = triangleTree(records);
    if (tree)
      for (const [i, name] of ['X', 'Y', 'Z'].entries())
        for (const sign of [-1, 1]) {
          const origin = tree.box.getCenter(new Vector3());
          origin.setComponent(i, (sign > 0 ? tree.box.max : tree.box.min).getComponent(i) + sign);
          const ray = new Ray(origin, new Vector3().setComponent(i, -sign));
          let distance = Infinity;
          const hit = new Vector3(),
            p = new Vector3();
          function scan(t) {
            if (!ray.intersectsBox(t.box)) return;
            if (!t.items) {
              scan(t.left);
              scan(t.right);
              return;
            }
            for (const tri of t.items)
              if (ray.intersectTriangle(tri.a, tri.b, tri.c, false, p) && origin.distanceTo(p) < distance) {
                distance = origin.distanceTo(p);
                hit.copy(p);
              }
          }
          scan(tree);
          if (Number.isFinite(distance))
            all.push({
              name: 'Oberfläche ' + (sign > 0 ? '+' : '−') + name,
              kind: 'surface',
              point: hit.toArray(),
              local: cadPoint(inverseCadMatrix(part.transform), hit.toArray()),
            });
        }
  }
  return all;
}

export function alignmentCommand(project, leftId, rightId) {
  const [left, right] = [leftId, rightId].map((id) => project.nodes.find((n) => n.id === id));
  if (
    !left ||
    !right ||
    left === right ||
    [left, right].some((n) => n.suppressed || flags(n, project).hidden) ||
    flags(right, project).locked
  )
    throw Error('Zwei sichtbare Teile wählen. Das zweite muss frei beweglich sein.');
  if (
    project.joints?.joints.some((j) => j.childId === rightId || j.parentId === rightId) ||
    project.followCables?.some((c) => c.leftId === rightId || c.rightId === rightId)
  )
    throw Error('Das zweite Teil ist bereits verbunden. Zum Ausrichten ein freies Teil wählen.');
  const { shaft, bore, reason } = identifyFit(left, right, new Map());
  if (reason) throw Error(reason);
  if (shaft.isThread || shaft.radius > bore.radius)
    throw Error('Gewinde oder Übermaß erfordern eine eigene Passungsprüfung.');
  const [a, b] = shaft.root === left ? [shaft, bore] : [bore, shaft];
  const base = rigidDelta(right.transform);
  if (!base || base.determinant() < 0) throw Error('Zum Ausrichten eine unskalierte, ungespiegelte Quelle wählen.');
  const target = a.z.clone().multiplyScalar(a.z.dot(b.z) < 0 ? -1 : 1);
  const rot = new Matrix4().makeRotationFromQuaternion(new Quaternion().setFromUnitVectors(b.z, target));
  const axes = base.clone().setPosition(0, 0, 0);
  const local = axes.clone().transpose().multiply(rot).multiply(axes);
  const rotate = new Euler()
    .setFromRotationMatrix(local, 'ZYX')
    .toArray()
    .slice(0, 3)
    .map((v) => (v * 180) / Math.PI);
  const center = new Vector3().setFromMatrixPosition(base);
  const translate = middle(a).sub(middle(b).sub(center).applyMatrix4(rot).add(center)).toArray();
  return { op: 'transform', target: rightId, space: 'world', translate, rotate };
}
