import CAPACITY from '../backend/cad-capacity.json' with { type: 'json' };
import { cadIdentity } from './cad-affine.js';
import { cadProjectSnapshot } from './cad-project.js';
import { partFaceColors } from './cad-part-properties.js';
import { readCadBrep, transformCad } from './cad-native-kernel.js';
import { isGeometryRef } from './cad-geometry-ref.js';
import { isRigidStepPlacement } from './cad-step-io.js';
import { assertCadDrillSourcesReady } from './cad-drill-source-data.js';
import { exportCadExchangePackage } from './cad-exchange-package.js';
import { planCadExchangeProjectMotion } from './cad-exchange-project-motion.js';

// A package manifest ID starts with an ASCII letter or digit and contains at
// most 96 characters. Group IDs must stay unchanged because later motion data
// addresses the same CAD root. Occurrence IDs are derived from the stable
// project node ID so repeated exports of the same project stay reproducible.
const PACKAGE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/,
  MAX_DEFINITION_RECORDS = CAPACITY.roots;

function fail(message) {
  throw Error(message);
}

function projectSelection(project, ids) {
  const draft = cadProjectSnapshot(project);
  if (ids !== undefined) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      new Set(ids).size !== ids.length ||
      ids.some((id) => !draft.nodes.some((node) => node.id === id))
    )
      fail('Ungültiger CAD-Exportumfang.');
  }
  const layers = new Map(draft.layers.map((layer) => [layer.id, layer])),
    folders = new Map(draft.folders.map((folder) => [folder.id, folder]));
  function visible(node) {
    if (node.hidden || layers.get(node.layerId)?.hidden) return false;
    let id = node.folderId;
    while (id) {
      const folder = folders.get(id);
      if (!folder || folder.hidden) return false;
      id = folder.parentId ?? null;
    }
    return true;
  }
  const nodes = draft.nodes.filter(
    (node) => node.kind === 'cad' && node.solid && !node.suppressed && visible(node) && (!ids || ids.includes(node.id)),
  );
  if (!nodes.length) fail('Der Geometrieexport benötigt mindestens einen sichtbaren CAD-Körper.');
  assertCadDrillSourcesReady(draft, { ids: nodes.map((node) => node.id) });
  return { project: draft, nodes };
}

// The motion roots are the fixed bases and the children of the joints used by a
// screw drive. Only a real CAD group root can become a project folder: a native
// or STEP leaf stays a plain occurrence. This is the FU01-confirmed mapping for
// spindle and slider and also keeps an unrelated project free of empty folders.
function motionGroupNodes(project, exportedNodes) {
  const candidates = new Set(project.joints?.bases ?? []),
    byId = new Map((project.joints?.joints ?? []).map((joint) => [joint.id, joint]));
  for (const drive of project.joints?.drives ?? [])
    if (drive.kind === 'screw')
      for (const jointId of [drive.rotary, drive.linear]) {
        const joint = byId.get(jointId);
        if (joint) candidates.add(joint.childId);
      }
  const groups = exportedNodes.filter(
    (node) =>
      candidates.has(node.id) && node.source === 'group' && Array.isArray(node.children) && node.children.length,
  );
  for (const group of groups)
    if (!PACKAGE_ID.test(group.id))
      fail('Die stabile CAD-Wurzel-ID ist keine gültige Paketkennung (' + group.id + ').');
  return groups;
}

// A moving joint starts a new component. Only rigid connections are followed,
// so a part below a moving joint stays its own component. Group roots always
// own their folder even when a fixed joint would point to another root.
function folderAssignments(project, exportedNodes, groups) {
  const exported = new Set(exportedNodes.map((node) => node.id)),
    groupIds = new Set(groups.map((node) => node.id)),
    folderOf = new Map(),
    fixedChildren = new Map();
  for (const group of groups) folderOf.set(group.id, group.id);
  for (const joint of project.joints?.joints ?? []) {
    if (joint.kind !== 'fixed') continue;
    const children = fixedChildren.get(joint.parentId) ?? [];
    children.push(joint.childId);
    fixedChildren.set(joint.parentId, children);
  }
  const queue = groups.map((node) => node.id);
  while (queue.length) {
    const parentId = queue.shift(),
      folderId = folderOf.get(parentId);
    for (const childId of fixedChildren.get(parentId) ?? []) {
      if (!exported.has(childId) || groupIds.has(childId) || folderOf.has(childId)) continue;
      folderOf.set(childId, folderId);
      queue.push(childId);
    }
  }
  return folderOf;
}

function stableToken(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index++) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36).padStart(7, '0');
}

function compactId(prefix, text) {
  const readable = text.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+/, '');
  return (prefix + readable).slice(0, 60) + '-' + stableToken(text);
}

function uniqueId(base, used) {
  if (!PACKAGE_ID.test(base)) base = compactId('id-', base);
  let candidate = base,
    suffix = 2;
  while (used.has(candidate)) {
    const tail = '-' + suffix++;
    candidate = base.slice(0, 96 - tail.length) + tail;
  }
  used.add(candidate);
  return candidate;
}

function occurrenceId(nodeId, used, groupIds) {
  const direct = nodeId + '-occ';
  if (PACKAGE_ID.test(direct) && !groupIds.has(direct) && !used.has(direct)) {
    used.add(direct);
    return direct;
  }
  // A group anchor must keep the documented <root-id>-occ form. A collision or
  // an invalid root ID cannot be repaired without changing the stable mapping.
  if (groupIds.has(nodeId)) fail('CAD-Wurzel-ID kann keinen eindeutigen Anker bilden (' + nodeId + ').');
  return uniqueId(compactId('occ-', nodeId), used);
}

function presentationKey(node) {
  const faces = partFaceColors(node)
    .map((style) => [style.faceIndex, style.color.toLowerCase(), style.opacity])
    .sort((left, right) => left[0] - right[0]);
  return JSON.stringify([(node.color ?? '').toLowerCase(), node.opacity ?? 1, faces]);
}

function geometryKey(node) {
  if (isGeometryRef(node.brep)) fail('Geometrie vor dem CAD-Austauschexport vollständig laden (' + node.name + ').');
  if (typeof node.brep?.data !== 'string') fail('CAD-Körper ohne native Geometrie (' + node.name + ').');
  if (!isRigidStepPlacement(node.transform)) return 'baked:' + node.id;
  return node.brep.data + '\u0000' + presentationKey(node);
}

function definitionPlan(leafItems, project) {
  const definitions = new Map(),
    byId = new Map((project.componentDefinitions?.definitions ?? []).map((definition) => [definition.id, definition])),
    groups = new Map();
  for (const item of leafItems) {
    const key = item.node.definitionId ? 'definition:' + item.node.definitionId : 'node';
    const entries = groups.get(key) ?? [];
    entries.push(item);
    groups.set(key, entries);
  }
  const usedIds = new Set(),
    assigned = new Map(),
    ordered = [];
  function register(id, name) {
    if (definitions.has(id)) return definitions.get(id);
    if (ordered.length >= MAX_DEFINITION_RECORDS)
      fail('CAD-Austauschpaket überschreitet ' + MAX_DEFINITION_RECORDS + ' Definitionen.');
    const value = { id, name };
    definitions.set(id, value);
    ordered.push(value);
    return value;
  }
  for (const [key, items] of groups) {
    if (!key.startsWith('definition:')) {
      for (const item of items) {
        const id = uniqueId(compactId('part-', item.node.id), usedIds);
        assigned.set(item, register(id, item.node.name));
      }
      continue;
    }
    const definitionId = key.slice('definition:'.length),
      definition = byId.get(definitionId),
      name = definition?.name ?? items[0].node.name,
      sharedBase = definitionId,
      partitions = new Map();
    for (const item of items) {
      const partKey = geometryKey(item.node),
        entries = partitions.get(partKey) ?? [];
      entries.push(item);
      partitions.set(partKey, entries);
    }
    let shared = false;
    for (const entries of partitions.values()) {
      // Only occurrences that prove the same local geometry, presentation and
      // rigid placement may share the component definition. The first such
      // partition keeps the stable definition ID; contradicting geometry gets
      // its own deterministic per-node definition instead.
      if (entries.length > 1 && !shared) {
        const id = uniqueId(sharedBase, usedIds);
        for (const item of entries) assigned.set(item, register(id, name));
        shared = true;
        continue;
      }
      if (items.length === 1) {
        const id = uniqueId(sharedBase, usedIds);
        assigned.set(entries[0], register(id, name));
        shared = true;
        continue;
      }
      for (const item of entries) {
        const id = uniqueId(compactId('part-', item.node.id), usedIds),
          value = register(id, item.node.name);
        assigned.set(item, value);
      }
    }
  }
  return { definitions: ordered, assigned };
}

/** Build the reproducible geometry-only exchange document from a Formnaro
 * project. Only visible production bodies are considered. The derived STEP
 * structure gives the fixed base and every screw-drive motion root an explicit
 * folder. Its stable node ID is the group ID and its own body is the first,
 * directly exported occurrence `<id>-occ`. Geometry stays the stored local
 * BRep; the node transform remains the occurrence placement. */
export function planCadExchangeProject(project, { ids } = {}) {
  const { project: draft, nodes } = projectSelection(project, ids),
    groups = motionGroupNodes(draft, nodes),
    groupIds = new Set(groups.map((node) => node.id)),
    folderOf = folderAssignments(draft, nodes, groups),
    groupById = new Map(groups.map((node) => [node.id, node])),
    usedOccurrenceIds = new Set(),
    leafItems = [],
    treeChildren = [],
    groupPlans = new Map();

  // Top-level occurrences keep the project order. Folders follow in project
  // order; their own body is the anchor and stays the first direct leaf.
  for (const node of nodes) {
    if (folderOf.has(node.id)) continue;
    const item = {
      node,
      occurrenceId: occurrenceId(node.id, usedOccurrenceIds, groupIds),
      groupId: null,
      treePath: [treeChildren.length],
    };
    leafItems.push(item);
    treeChildren.push({ kind: 'leaf', item });
  }
  for (const group of groups) {
    const members = nodes.filter((node) => folderOf.get(node.id) === group.id),
      anchor = members.find((node) => node.id === group.id);
    if (!anchor) continue;
    const folderIndex = treeChildren.length,
      folder = { kind: 'folder', group, children: [], path: [folderIndex] },
      ordered = [anchor, ...members.filter((node) => node.id !== group.id)];
    for (const [index, node] of ordered.entries()) {
      const item = {
        node,
        occurrenceId: occurrenceId(node.id, usedOccurrenceIds, groupIds),
        groupId: group.id,
        treePath: [folderIndex, index],
      };
      leafItems.push(item);
      folder.children.push({ kind: 'leaf', item });
    }
    groupPlans.set(group.id, folder);
    treeChildren.push(folder);
  }

  const definitions = definitionPlan(leafItems, draft);

  function stepTreeEntry(entry) {
    if (entry.kind === 'leaf') return { partIndex: leafItems.indexOf(entry.item) };
    return {
      name: entry.group.name,
      children: entry.children.map(stepTreeEntry),
    };
  }
  const rootName = typeof draft.name === 'string' && draft.name.trim() ? draft.name : 'Baugruppe';
  if (rootName.length > 1000) fail('Ungültiger STEP-Baugruppenname.');
  const assemblyTree = { name: rootName, children: treeChildren.map(stepTreeEntry) };
  const occurrences = leafItems.map((item) => ({
    id: item.occurrenceId,
    name: item.node.name,
    definitionId: definitions.assigned.get(item).id,
  }));
  const mapping = {
    rootName,
    groups: groups.map((group) => {
      const folder = groupPlans.get(group.id),
        anchor = leafItems.find((item) => item.node.id === group.id);
      return {
        id: group.id,
        name: group.name,
        nodeId: group.id,
        anchorOccurrenceId: anchor.occurrenceId,
        ancestorLevels: 1,
        worldTransform: cadIdentity(),
        treePath: [...folder.path],
        anchorTreePath: [...anchor.treePath],
      };
    }),
    occurrences: leafItems.map((item) => ({
      id: item.occurrenceId,
      nodeId: item.node.id,
      groupId: item.groupId,
      treePath: [...item.treePath],
    })),
    definitions: definitions.definitions.map((definition) => ({ ...definition })),
  };
  return {
    project: draft,
    catalog: { definitions: definitions.definitions, occurrences },
    assemblyTree,
    leafItems,
    definitions: definitions.assigned,
    groups,
    groupById,
    groupIds,
    mapping,
  };
}

function treeNodeAt(tree, path) {
  let node = tree;
  for (const index of path) {
    if (!node || !Array.isArray(node.children) || !Number.isSafeInteger(index)) return null;
    node = node.children[index];
  }
  return node ?? null;
}

function countOccurrence(tree, occurrenceId) {
  let count = 0;
  function visit(node) {
    if (!node) return;
    if (Array.isArray(node.children)) node.children.forEach(visit);
    else if (node.occurrenceId === occurrenceId) count++;
  }
  visit(tree);
  return count;
}

/** Resolve exactly one group anchor from a confirmed export mapping and the
 * reimported STEP tree. Names are never used as identity: the recorded tree
 * path must lead to the mapped leaf, its immediate parent must be the group
 * folder, and the anchor must be that folder's first child. */
export function resolveCadExchangeGroupAnchor(tree, mapping, groupId) {
  if (!Array.isArray(tree) || !tree.length) fail('STEP-Reimport liefert keinen Baugruppenbaum.');
  const group = mapping?.groups?.find((entry) => entry.id === groupId);
  if (!group) fail('Unbekannte Austauschgruppe (' + groupId + ').');
  const occurrence = mapping.occurrences?.find((entry) => entry.id === group.anchorOccurrenceId);
  if (!occurrence) fail('Gruppenanker ist nicht in der Exportzuordnung belegt (' + groupId + ').');
  const root = tree[0],
    leaf = treeNodeAt(root, group.anchorTreePath),
    parentPath = group.anchorTreePath.slice(0, -1),
    parent = treeNodeAt(root, parentPath);
  if (
    !leaf ||
    Array.isArray(leaf.children) ||
    leaf.occurrenceId !== group.anchorOccurrenceId ||
    !parent ||
    !Array.isArray(parent.children) ||
    JSON.stringify(group.anchorTreePath.slice(0, -1)) !== JSON.stringify(group.treePath) ||
    group.ancestorLevels !== 1 ||
    group.anchorTreePath[group.anchorTreePath.length - 1] !== 0 ||
    countOccurrence(root, group.anchorOccurrenceId) !== 1
  )
    fail('Gruppenanker ist im STEP-Reimport nicht eindeutig (' + groupId + ').');
  return { group, occurrence, leaf, parent };
}

/** Write the real F6 exchange archive from a project. Returned parts are local
 * BReps with their project placement; shared definitions are used only when the
 * stored geometry and presentation prove equality. Projects with native joints
 * add the v2 motion sections from the same confirmed mapping; omitted
 * connections are reported outside the archive. Caller-owned shapes live until
 * the archive bytes exist and are released in every case. */
export async function exportCadExchangeProject(oc, project, { ids } = {}) {
  if (!oc) fail('OpenCascade-Modul fehlt.');
  const plan = planCadExchangeProject(project, { ids }),
    referencePlan = ids === undefined ? undefined : () => planCadExchangeProject(project),
    motion = planCadExchangeProjectMotion(plan.project, plan, { referencePlan }),
    skippedConnections = motion?.skippedConnections ?? [],
    parts = [];
  try {
    for (const item of plan.leafItems) {
      const node = item.node,
        definition = plan.definitions.get(item),
        rigid = isRigidStepPlacement(node.transform),
        local = readCadBrep(oc, node.brep.data);
      let shape = local;
      if (!rigid) {
        try {
          shape = transformCad(oc, local, node.transform);
        } finally {
          local.delete();
        }
      }
      const faces = partFaceColors(node);
      parts.push({
        shape,
        occurrenceId: item.occurrenceId,
        name: node.name,
        ...(node.color ? { color: node.color } : {}),
        ...(node.opacity !== undefined ? { opacity: node.opacity } : {}),
        ...(faces.length ? { faceColors: faces } : {}),
        ...(node.color ? { occurrenceStyle: { color: node.color, opacity: node.opacity ?? 1 } } : {}),
        definitionId: definition.id,
        definitionName: definition.name,
        ...(rigid ? { placement: { matrix: [...node.transform] } } : {}),
      });
    }
    const sections = motion
        ? {
            version: motion.version,
            groups: motion.groups,
            joints: motion.joints,
            screwDrives: motion.screwDrives,
            ...(motion.fixedBaseId ? { fixedBaseId: motion.fixedBaseId } : {}),
          }
        : undefined,
      archive = await exportCadExchangePackage(oc, plan.catalog, parts, plan.assemblyTree, sections);
    return {
      archive,
      mapping: { ...plan.mapping, skippedConnections },
      skippedConnections,
      catalog: plan.catalog,
      assemblyTree: plan.assemblyTree,
    };
  } finally {
    for (const part of parts) part.shape?.delete?.();
  }
}
