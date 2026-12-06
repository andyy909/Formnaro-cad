import { cadIdentity, inverseCadMatrix, multiplyCadMatrices } from './cad-affine.js';
import { isRigidStepPlacement } from './cad-step-io.js';

// The motion sections reuse the confirmed FU04 export mapping: group IDs are the
// unchanged CAD root IDs, joint endpoints name those groups or the derived leaf
// occurrence IDs, and group anchors stay the only occurrence assignment. Frames
// and limits describe the current export pose as the zero position, so a reader
// never has to move a joint to reach the modelled geometry.
const PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/,
  DEGREE_TO_RAD = Math.PI / 180,
  AXIS_TOLERANCE = 1e-6;

function fail(message) {
  throw Error(message);
}

// Manifest group matrices are written row-major while project matrices keep the
// column-major layout of the existing affine data.
function matrixRows(matrix) {
  return [0, 1, 2, 3].map((row) => [0, 1, 2, 3].map((column) => matrix[column * 4 + row]));
}

// A non-rigid placement is baked into world geometry by the STEP export (see
// cad-exchange-project-export.js), so its occurrence reaches the reader at the
// identity placement. Frames must use exactly that exported world.
function exportedWorld(node) {
  return isRigidStepPlacement(node.transform) ? [...node.transform] : cadIdentity();
}

function unit(vector) {
  const length = Math.hypot(...vector);
  return length ? vector.map((value) => value / length) : vector;
}

// The manifest stores origin, X and Y; Z is derived as X x Y. A mirrored or
// scaled joint frame cannot be represented, so the export refuses it instead of
// silently changing the confirmed axis.
function frameRecord(matrix, jointId, endpoint) {
  const origin = [matrix[12], matrix[13], matrix[14]],
    x = [matrix[0], matrix[1], matrix[2]],
    y = [matrix[4], matrix[5], matrix[6]],
    z = [matrix[8], matrix[9], matrix[10]];
  if (
    ![...origin, ...x, ...y, ...z].every(Number.isFinite) ||
    Math.abs(Math.hypot(...x) - 1) > AXIS_TOLERANCE ||
    Math.abs(Math.hypot(...y) - 1) > AXIS_TOLERANCE ||
    Math.abs(x[0] * y[0] + x[1] * y[1] + x[2] * y[2]) > AXIS_TOLERANCE
  )
    fail('Der ' + endpoint + 'rahmen des Gelenks ' + jointId + ' ist nicht starr.');
  const cross = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]],
    determinant = cross[0] * z[0] + cross[1] * z[1] + cross[2] * z[2];
  if (determinant <= 0)
    fail('Der ' + endpoint + 'rahmen des Gelenks ' + jointId + ' ist gespiegelt und nicht exportierbar.');
  // Re-orthonormalise the exported axes so the manifest's 1e-9 rule holds even
  // after chained matrix multiplications. Directions stay unchanged.
  const normX = unit(x),
    projected = y[0] * normX[0] + y[1] * normX[1] + y[2] * normX[2],
    normY = unit([y[0] - projected * normX[0], y[1] - projected * normX[1], y[2] - projected * normX[2]]);
  return { origin, xAxis: normX, yAxis: normY };
}

function motionLimits(joint) {
  if (joint.kind === 'fixed') return null;
  const limits = joint.limits;
  if (!limits || !['min', 'max'].every((side) => typeof limits[side] === 'number' && Number.isFinite(limits[side])))
    fail('Das Gelenk ' + joint.id + ' benötigt endliche Bewegungsgrenzen.');
  // The exported geometry is the current pose, so the stored limits are moved
  // relative to the current joint value. Angles are written in rad, travels mm.
  const shift = joint.value;
  return joint.kind === 'revolute'
    ? { min: (limits.min - shift) * DEGREE_TO_RAD, max: (limits.max - shift) * DEGREE_TO_RAD }
    : { min: limits.min - shift, max: limits.max - shift };
}

function jointId(value) {
  if (typeof value !== 'string' || !PACKAGE_ID.test(value))
    fail('Die Gelenkkennung ' + String(value) + ' ist keine gültige Paketkennung.');
  return value;
}

function jointName(value, id) {
  if (typeof value === 'string' && value.trim()) return value;
  return id;
}

function missingEndpointId(nodeId, endpointFor, reference) {
  const exported = nodeId ? endpointFor(nodeId) : null;
  if (exported) return exported.id;
  const plan = reference();
  const group = plan?.mapping.groups.find((entry) => entry.nodeId === nodeId);
  if (group) return group.id;
  const occurrence = plan?.mapping.occurrences.find((entry) => entry.nodeId === nodeId);
  if (occurrence) return occurrence.id;
  return nodeId;
}

/** Build the v2 motion sections from a validated Formnaro project and the FU04
 * export plan. Returns null when the project carries no joints, so a pure
 * geometry project keeps the unchanged v1 archive. Connections whose endpoints
 * are not part of the selection are omitted and reported in skippedConnections;
 * this list never enters the ZIP. */
export function planCadExchangeProjectMotion(project, plan, { referencePlan } = {}) {
  const source = project?.joints,
    sourceJoints = source?.joints;
  if (!Array.isArray(sourceJoints) || !sourceJoints.length) return null;

  const nodes = new Map(project.nodes.map((node) => [node.id, node])),
    groupByNode = new Map(plan.mapping.groups.map((group) => [group.nodeId, group])),
    occurrenceByNode = new Map(plan.mapping.occurrences.map((occurrence) => [occurrence.nodeId, occurrence.id]));
  // The full unselected mapping is only needed to name a missing endpoint with
  // the identity an unselected export would have used. It is read once and a
  // failing full plan never blocks the selected export that is already valid.
  let referenceRead = false,
    referenceValue = null;
  function reference() {
    if (!referencePlan) return null;
    if (typeof referencePlan !== 'function') return referencePlan;
    if (!referenceRead) {
      referenceRead = true;
      try {
        referenceValue = referencePlan();
      } catch {
        referenceValue = null;
      }
    }
    return referenceValue;
  }

  function endpointFor(nodeId) {
    const group = groupByNode.get(nodeId);
    if (group) return { id: group.id, world: [...group.worldTransform] };
    const occurrence = occurrenceByNode.get(nodeId);
    if (!occurrence) return null;
    const node = nodes.get(nodeId);
    if (!node) return null;
    return { id: occurrence, world: exportedWorld(node) };
  }

  const groups = plan.mapping.groups.map((group) => ({
    id: group.id,
    anchorOccurrenceId: group.anchorOccurrenceId,
    ancestorLevels: group.ancestorLevels,
    worldTransform: matrixRows(group.worldTransform),
  }));

  const joints = [],
    exportedJoints = new Set(),
    skippedConnections = [];

  for (const joint of sourceJoints) {
    const id = jointId(joint.id),
      parent = endpointFor(joint.parentId),
      child = endpointFor(joint.childId);
    if (!parent || !child) {
      const missing = !parent ? joint.parentId : joint.childId;
      skippedConnections.push({
        id,
        reason: 'endpoint_excluded',
        missingOccurrenceId: missingEndpointId(missing, endpointFor, reference),
      });
      continue;
    }
    const parentNode = nodes.get(joint.parentId);
    if (!parentNode) fail('Der Elternendpunkt des Gelenks ' + id + ' fehlt im Projekt.');
    const worldFrame = multiplyCadMatrices(parentNode.transform, joint.parentFrame),
      parentFrame = frameRecord(multiplyCadMatrices(inverseCadMatrix(parent.world), worldFrame), id, 'Eltern'),
      childFrame = frameRecord(multiplyCadMatrices(inverseCadMatrix(child.world), worldFrame), id, 'Kind'),
      limits = motionLimits(joint);
    joints.push({
      id,
      name: jointName(joint.name, id),
      kind: joint.kind,
      parentOccurrenceId: parent.id,
      childOccurrenceId: child.id,
      parentFrame,
      childFrame,
      ...(limits ? { limits } : {}),
    });
    exportedJoints.add(id);
  }

  // The first stored base is the confirmed fixed reference. It is exported only
  // when its own geometry is part of the package; a partial export that drops
  // the base also drops every screw drive and never invents a substitute base.
  const baseId = source.bases?.[0],
    fixedBase = baseId ? endpointFor(baseId) : null,
    fixedBaseId = fixedBase?.id;

  const screwDrives = [];
  for (const drive of source.drives ?? []) {
    if (drive.kind !== 'screw') continue;
    if (!fixedBaseId) {
      skippedConnections.push({
        id: drive.id,
        reason: 'fixed_base_excluded',
        missingOccurrenceId: missingEndpointId(baseId, endpointFor, reference),
      });
      continue;
    }
    if (!exportedJoints.has(drive.rotary) || !exportedJoints.has(drive.linear)) {
      skippedConnections.push({
        id: drive.id,
        reason: 'joint_excluded',
        missingJointId: !exportedJoints.has(drive.rotary) ? drive.rotary : drive.linear,
      });
      continue;
    }
    if (typeof drive.id !== 'string' || !PACKAGE_ID.test(drive.id))
      fail('Die Antriebskennung ' + String(drive.id) + ' ist keine gültige Paketkennung.');
    screwDrives.push({
      id: drive.id,
      rotaryJointId: drive.rotary,
      linearJointId: drive.linear,
      leadMmPerTurn: drive.lead,
      direction: drive.direction,
    });
  }

  return {
    version: 2,
    groups,
    joints,
    screwDrives,
    ...(fixedBaseId ? { fixedBaseId } : {}),
    skippedConnections,
  };
}

/** One visible dialog message naming every omitted connection and its reason. */
export function cadExchangeSkippedConnectionsText(skippedConnections) {
  const reasons = {
    fixed_base_excluded: (entry) => 'feste Basis ' + entry.missingOccurrenceId + ' ist nicht im Export',
    joint_excluded: (entry) => 'benötigtes Gelenk ' + entry.missingJointId + ' ist nicht im Export',
    endpoint_excluded: (entry) => 'Endpunkt ' + entry.missingOccurrenceId + ' ist nicht im Export',
  };
  const lines = skippedConnections.map((entry) => {
    const reason = reasons[entry.reason];
    return entry.id + ' (' + (reason ? reason(entry) : entry.reason) + ')';
  });
  return 'Das Paket wurde gespeichert. Ausgelassene Verbindungen: ' + lines.join('; ') + '.';
}
