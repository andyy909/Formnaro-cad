// The import report is a read-only summary of the already checked package. It
// derives every row from the validated manifest and the placed preview tree,
// copies the values it reports and never edits either input. Source of the
// actual preview geometry is always the STEP payload; the optional manifest
// sections only describe design data that follows the same definitions.
export const CAD_EXCHANGE_REPORT_STATUS = Object.freeze({
  STEP_GEOMETRY: 'step-geometry',
  SKETCHES_WITHOUT_FEATURES: 'sketches-without-features',
  CONSTRUCTION_FEATURES: 'construction-features',
});

const PARAMETER_BINDING = Object.freeze({
  extrude: ['length', 'lengthParameterId'],
  hole: ['diameter', 'diameterParameterId'],
});

function groupBy(records, key) {
  const groups = new Map();
  for (const record of records ?? []) {
    const value = record[key];
    if (!groups.has(value)) groups.set(value, []);
    groups.get(value).push(record);
  }
  return groups;
}

// Collect the solid leaves of the checked STEP tree in display order. A group
// only has children; every leaf already carries the manifest IDs F7 bound.
function leaves(nodes) {
  const result = [];
  for (const node of nodes) {
    if (Array.isArray(node.children)) result.push(...leaves(node.children));
    else result.push(node);
  }
  return result;
}

function reportSketches(sketches) {
  return sketches.map(({ id, curves }) => ({ id, curveCount: curves.length }));
}

// A parameter appears only because a feature of this definition references it.
// A shared parameter therefore repeats in each referencing feature, while a
// prepared but unreferenced parameter never reaches the report.
function reportFeatures(features, parameters) {
  return features.map((feature) => {
    const [role, field] = PARAMETER_BINDING[feature.type],
      parameter = parameters.get(feature[field]);
    if (!parameter) throw Error('CAD-Austauschfeature verweist auf einen fehlenden Parameter (' + feature.id + ').');
    return {
      id: feature.id,
      type: feature.type,
      sketchId: feature.sketchId,
      parameters: [{ role, id: parameter.id, name: parameter.name, value: parameter.value }],
    };
  });
}

// Both endpoints are matched by their exact occurrence IDs, never by a name,
// a definition or a STEP entity. The joint order of the manifest is kept.
function jointsByOccurrence(joints) {
  const bindings = new Map();
  const bind = (occurrenceId, joint, role) => {
    if (!bindings.has(occurrenceId)) bindings.set(occurrenceId, []);
    bindings.get(occurrenceId).push({ id: joint.id, name: joint.name, kind: joint.kind, role });
  };
  for (const joint of joints ?? []) {
    bind(joint.parentOccurrenceId, joint, 'parent');
    bind(joint.childOccurrenceId, joint, 'child');
  }
  return bindings;
}

function statusOf(sketches, features) {
  if (features.length) return CAD_EXCHANGE_REPORT_STATUS.CONSTRUCTION_FEATURES;
  if (sketches.length) return CAD_EXCHANGE_REPORT_STATUS.SKETCHES_WITHOUT_FEATURES;
  return CAD_EXCHANGE_REPORT_STATUS.STEP_GEOMETRY;
}

/** Build the read-only import report for a checked package. The caller passes
 * the validated manifest and the preview tree from the same package check, so
 * this function neither re-reads the archive nor touches a project. */
export function createCadExchangeImportReport(manifest, tree) {
  const parameters = new Map((manifest.parameters ?? []).map((parameter) => [parameter.id, parameter])),
    sketches = groupBy(manifest.sketches, 'definitionId'),
    features = groupBy(manifest.features, 'definitionId'),
    joints = jointsByOccurrence(manifest.joints),
    parts = leaves(tree).map((leaf, index) => {
      if (!leaf.occurrenceId)
        throw Error('Vorschau-Blatt ohne Vorkommenskennung im CAD-Austauschpaket (' + (leaf.name ?? '?') + ').');
      const partSketches = sketches.get(leaf.definitionId) ?? [],
        partFeatures = features.get(leaf.definitionId) ?? [];
      return {
        row: index + 1,
        occurrenceId: leaf.occurrenceId,
        name: leaf.name,
        definitionId: leaf.definitionId,
        definitionName: leaf.definitionName,
        geometrySource: 'step',
        status: statusOf(partSketches, partFeatures),
        sketches: reportSketches(partSketches),
        features: reportFeatures(partFeatures, parameters),
        joints: (joints.get(leaf.occurrenceId) ?? []).map((joint) => ({ ...joint })),
      };
    });
  const occurrences = new Set(parts.map(({ occurrenceId }) => occurrenceId));
  const groupJoints = (manifest.joints ?? []).filter(({ parentOccurrenceId, childOccurrenceId }) =>
    !occurrences.has(parentOccurrenceId) && !occurrences.has(childOccurrenceId));
  return {
    ...(groupJoints.length ? { groupJoints: groupJoints.map(({ id, name, kind, parentOccurrenceId, childOccurrenceId }) =>
      ({ id, name, kind, parentOccurrenceId, childOccurrenceId })) } : {}),
    geometrySource: 'step',
    // F8 reads an exported package; it has not reconstructed anything. Whether
    // the part would be natively editable is not examined here, so the report
    // leaves that question open instead of asserting either answer.
    reconstruction: false,
    nativeEditability: 'not-checked',
    parts,
  };
}

/** Count a checked report for a compact import summary. Report rows repeat the
 * shared definitions, so definitions, sketches, features and joints are counted
 * once by their IDs. The counts never turn supplied manifest data into native
 * features or joints and are not a statement about native editability. */
export function summarizeCadExchangeImportReport(report) {
  if (!report || !Array.isArray(report.parts) || !report.parts.length)
    throw Error('Der CAD-Austauschbericht enthält keine Teile.');
  const definitions = new Set(),
    sketches = new Set(),
    features = new Set(),
    joints = new Set((report.groupJoints ?? []).map(({ id }) => id));
  let constructionFeatures = 0,
    sketchesWithoutFeatures = 0,
    stepGeometry = 0;
  for (const part of report.parts) {
    if (typeof part?.definitionId !== 'string' || !part.definitionId)
      throw Error('Ein CAD-Austauschberichtsteil ohne Definitionskennung.');
    definitions.add(part.definitionId);
    for (const sketch of part.sketches ?? []) sketches.add(part.definitionId + '\u0000' + sketch.id);
    for (const feature of part.features ?? []) features.add(part.definitionId + '\u0000' + feature.id);
    for (const joint of part.joints ?? []) joints.add(joint.id);
    if (part.status === CAD_EXCHANGE_REPORT_STATUS.CONSTRUCTION_FEATURES) constructionFeatures++;
    else if (part.status === CAD_EXCHANGE_REPORT_STATUS.SKETCHES_WITHOUT_FEATURES) sketchesWithoutFeatures++;
    else if (part.status === CAD_EXCHANGE_REPORT_STATUS.STEP_GEOMETRY) stepGeometry++;
    else throw Error('Unbekannter Status im CAD-Austauschbericht (' + part.status + ').');
  }
  return {
    parts: report.parts.length,
    definitions: definitions.size,
    sketches: sketches.size,
    features: features.size,
    joints: joints.size,
    constructionFeatures,
    sketchesWithoutFeatures,
    stepGeometry,
  };
}
