import * as THREE from 'three';
import { compileCadJointMotion } from './cad-joints-data.js';
import { inspectionPlan } from './cad-ai-inspection-options.js';

const vector = (values) => new THREE.Vector3(...values);

export function inspectionFrame(project, display, inspection) {
  const { selected, quality } = inspectionPlan(project, inspection);
  const records = display.meshes.filter((record) => selected.has(record.rootId ?? record.id));
  const bytes = records.reduce(
    (sum, { mesh }) => sum + 4 * ((mesh.vertices ?? mesh.verts)?.length ?? 0) + 4 * (mesh.triangles?.length ?? 0),
    0,
  );
  if (bytes > 64 * 1024 * 1024)
    throw Error('Die KI-Bildvorschau überschreitet das Grafikbudget. Weniger Teile isolieren.');
  const pose = inspection.values && compileCadJointMotion(project).preview(inspection.values);
  const moves = new Map(pose?.placements.map((p) => [p.rootId, new THREE.Matrix4().fromArray(p.delta)]));
  const roots = new Map(),
    world = new THREE.Box3();
  for (const record of records) {
    const id = record.rootId ?? record.id;
    if (!roots.has(id)) roots.set(id, { node: selected.get(id), bounds: new THREE.Box3(), records: [] });
    const root = roots.get(id);
    const transform = new THREE.Matrix4().fromArray(record.transform);
    // Display records may have a local colored-part frame. Keep that offset.
    if (moves.has(id)) transform.premultiply(moves.get(id));
    const box = new THREE.Box3().setFromArray(record.mesh.vertices ?? record.mesh.verts).applyMatrix4(transform);
    root.bounds.union(box);
    world.union(box);
    root.records.push({ record, transform });
  }
  if (world.isEmpty() || [...selected.keys()].some((id) => !roots.has(id)))
    throw Error('Anzeigedaten der ausgewählten Teile fehlen.');
  if (inspection.explode && roots.size > 1) {
    const center = world.getCenter(new THREE.Vector3()),
      radius = world.getSize(new THREE.Vector3()).length() / 2;
    world.makeEmpty();
    let index = 0;
    for (const root of roots.values()) {
      const delta = root.bounds.getCenter(new THREE.Vector3()).sub(center);
      if (delta.length() < 1e-8) {
        // A radial displacement alone cannot separate concentric bearings.
        const phi = (2 * Math.PI * index) / roots.size;
        delta.set(Math.cos(phi), Math.sin(phi), 0).multiplyScalar(radius * 0.5);
      }
      delta.multiplyScalar(inspection.explode);
      for (const item of root.records) {
        const e = item.transform.elements;
        e[12] += delta.x;
        e[13] += delta.y;
        e[14] += delta.z;
      }
      world.union(root.bounds.translate(delta));
      index++;
    }
  }
  const fitted = inspection.focusId ? roots.get(inspection.focusId).bounds : world;
  const center = fitted.getCenter(new THREE.Vector3());
  const target = inspection.target ? vector(inspection.target) : center.clone();
  const direction = vector(inspection.direction ?? [1, -1.3, 1]).normalize();
  const up = vector(inspection.up ?? (Math.abs(direction.z) > 0.999 ? [0, 1, 0] : [0, 0, 1])).normalize();
  const right = up.clone().cross(direction);
  if (right.length() < 1e-7) throw Error('Blickrichtung und Hochachse dürfen nicht parallel sein.');
  up.crossVectors(direction, right.normalize()).normalize();
  const half = fitted.getSize(new THREE.Vector3()).multiplyScalar(0.5);
  const extent = (axis) => Math.abs(axis.x) * half.x + Math.abs(axis.y) * half.y + Math.abs(axis.z) * half.z;
  const span = (1.1 * Math.max(0.01, extent(right), extent(up))) / (inspection.zoom ?? 1);
  const distance =
    target.distanceTo(world.getCenter(new THREE.Vector3())) + world.getSize(new THREE.Vector3()).length() + 1;
  const camera = new THREE.OrthographicCamera(-span, span, span, -span, 0.01, distance * 2);
  camera.up.copy(up);
  camera.position.copy(target).addScaledVector(direction, distance);
  camera.lookAt(target);
  camera.updateMatrixWorld(true);
  const plane = inspection.section
    ? new THREE.Plane().setFromNormalAndCoplanarPoint(
        vector(inspection.section.normal).normalize(),
        vector(inspection.section.point),
      )
    : null;
  if (plane && !plane.intersectsBox(world) && plane.distanceToPoint(world.getCenter(new THREE.Vector3())) < 0)
    throw Error('Der Schnitt blendet die gesamte Auswahl aus.');
  return {
    roots,
    camera,
    plane,
    report: {
      target: target.toArray(),
      direction: direction.toArray(),
      up: up.toArray(),
      spanMm: span * 2,
      quality,
      rootCount: roots.size,
      explode: inspection.explode ?? 0,
      ...(pose ? { values: pose.values } : {}),
      ...(plane ? { section: { point: [...inspection.section.point], normal: plane.normal.toArray() } } : {}),
    },
  };
}
