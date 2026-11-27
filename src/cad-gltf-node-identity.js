// Stable part identity for glTF/GLB documents.
//
// The current CAD export writes one mesh node per part, but only copies the
// display name. Two parts with the same name are therefore indistinguishable
// in the file; the remaining link is the node order of that one export.
// A stable part-ID mapping needs an explicit value on the node. The documented
// key is node.extras.formnaroPartId. This module only reads and annotates
// in-memory documents; it does not change the exporter or the import path.
export const CAD_GLTF_PART_ID_KEY = 'formnaroPartId';

function sceneNodeIndices(document) {
  const roots = document?.scenes?.[document.scene ?? 0]?.nodes;
  if (!Array.isArray(roots)) throw Error('glTF-Szene fehlt.');
  const indices = [],
    stack = [...roots].reverse(),
    seen = new Set();
  while (stack.length) {
    const index = stack.pop();
    if (!Number.isSafeInteger(index)) throw Error('glTF-Knotenindex ist ungültig.');
    if (seen.has(index)) throw Error('glTF-Knoten ist mehrfach in der Szene.');
    seen.add(index);
    const node = document.nodes?.[index];
    if (!node || typeof node !== 'object') throw Error('glTF-Knoten fehlt.');
    indices.push(index);
    const children = node.children ?? [];
    if (!Array.isArray(children)) throw Error('glTF-Kindliste ist ungültig.');
    for (let i = children.length - 1; i >= 0; i--) stack.push(children[i]);
  }
  return indices;
}

/** Reads the static node identity without changing the document. */
export function cadGltfNodeIdentity(document) {
  const nodes = Array.isArray(document?.nodes) ? document.nodes : [],
    byPartId = new Map(),
    byName = new Map(),
    duplicatePartIds = [],
    unidentified = [];
  nodes.forEach((node, index) => {
    if (!node || typeof node !== 'object') return;
    if (typeof node.name === 'string' && node.name) {
      const indices = byName.get(node.name) ?? [];
      indices.push(index);
      byName.set(node.name, indices);
    }
    const partId = node.extras?.[CAD_GLTF_PART_ID_KEY];
    if (typeof partId === 'string' && partId) {
      if (byPartId.has(partId)) duplicatePartIds.push(partId);
      else byPartId.set(partId, index);
    } else if (node.mesh !== undefined) unidentified.push(index);
  });
  return {
    byPartId,
    byName,
    ambiguousNames: [...byName].filter(([, indices]) => indices.length > 1).map(([name]) => name),
    duplicatePartIds,
    unidentified,
    complete: unidentified.length === 0 && duplicatePartIds.length === 0,
  };
}

/** Returns a copy whose mesh nodes carry the given part IDs in scene order. */
export function cadGltfWithPartIds(document, partIds) {
  const copy = structuredClone(document),
    indices = sceneNodeIndices(copy).filter((index) => copy.nodes[index].mesh !== undefined);
  if (!Array.isArray(partIds) || partIds.length !== indices.length)
    throw Error('Für jeden Netz-Knoten genau eine Teile-ID angeben.');
  indices.forEach((nodeIndex, i) => {
    const partId = partIds[i];
    if (typeof partId !== 'string' || !partId) throw Error('Ungültige Teile-ID.');
    const node = copy.nodes[nodeIndex];
    node.extras = { ...(node.extras ?? {}), [CAD_GLTF_PART_ID_KEY]: partId };
  });
  return copy;
}
