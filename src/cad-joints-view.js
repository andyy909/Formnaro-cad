import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import { Matrix4, Plane, Vector3 } from 'three';
import { validateAffineMatrix } from './cad-project.js';

/** A display-only owner. Geometry, project serialization and worker clients are
 * deliberately absent; temporary materials are restored on exit. */
export function createCadJointView({ objectsForRoot, begin = () => {}, end = () => {}, invalidate = () => {} }) {
  const originals = new Map();
  const masks = new Map();
  function mask(object, placement) {
    if (!object.material || !(placement.absent || Number.isFinite(placement.clipTop))) return;
    if (!masks.has(object)) {
      const original = object.material;
      const plane = new Plane(new Vector3(0, 0, -1), 0);
      const copy = [original].flat().map((material) => {
        const clone = material.clone();
        clone.clippingPlanes = [...(clone.clippingPlanes || []), plane];
        return clone;
      });
      masks.set(object, { original, plane, copy });
    }
    const { original, plane, copy } = masks.get(object);
    plane.constant = placement.absent ? -1e12 : placement.clipTop;
    object.material = Array.isArray(original) ? copy : copy[0];
  }
  let active = false;
  function preview(placements) {
    if (
      !Array.isArray(placements) ||
      placements.length > CAPACITY.roots ||
      new Set(placements.map((p) => p.rootId)).size !== placements.length
    )
      throw Error('Ungültige Gelenkanzeige.');
    for (const p of placements) {
      if (typeof p.rootId !== 'string') throw Error('Teilkennung fehlt.');
      validateAffineMatrix(p.delta);
    }
    if (!active) {
      begin();
      active = true;
    }
    for (const [object, original] of originals) {
      object.matrix.copy(original);
      object.matrixWorldNeedsUpdate = true;
    }
    for (const [object, mask] of masks) object.material = mask.original;
    for (const p of placements) {
      const delta = new Matrix4().fromArray(p.delta);
      for (const object of objectsForRoot(p.rootId)) {
        if (!originals.has(object)) originals.set(object, object.matrix.clone());
        mask(object, p);
        object.matrix.copy(delta).multiply(originals.get(object));
        object.matrixWorldNeedsUpdate = true;
      }
    }
    invalidate('joint-motion');
  }
  function clear({ restore = true } = {}) {
    if (!active) return false;
    if (restore)
      for (const [object, original] of originals) {
        object.matrix.copy(original);
        object.matrixWorldNeedsUpdate = true;
      }
    for (const [object, { original, copy }] of masks) {
      object.material = original;
      for (const material of copy) material.dispose();
    }
    masks.clear();
    originals.clear();
    active = false;
    end();
    invalidate('joint-motion-end');
    return true;
  }
  return { preview, clear, state: () => ({ active, objects: originals.size }) };
}
