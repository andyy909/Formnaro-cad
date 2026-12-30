import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
// A native joint tree needs at least one root among the possible parts.
// Exchange records may also describe closed chains or repeated endpoints.
const tree = CAPACITY.roots - 1;
export const CAD_JOINT_LIMITS = Object.freeze({
  tree, fixed: tree, moving: 256, bases: CAPACITY.roots, linear: 100000, angular: 36000,
});

export function cadJointCounts(joints = []) {
  let fixedTotal = 0;
  for (const joint of joints) if (joint?.kind === 'fixed') ++fixedTotal;
  return { fixedTotal, movingTotal: joints.length - fixedTotal };
}
