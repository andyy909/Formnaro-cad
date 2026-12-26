import { cableError, validateFollowCableDefinition } from './cad-follow-cable-data.js';

export function validateFollowCables(list) {
  if (!Array.isArray(list) || list.length > 24) cableError('Maximal 24 mitlaufende Leitungen pro Projekt.');
  const ids = new Set();
  return list.map((item) => {
    const cable = validateFollowCableDefinition(item);
    if (ids.has(cable.id)) cableError('Leitungskennung ist bereits vorhanden.');
    ids.add(cable.id);
    return structuredClone(cable);
  });
}

export function remapFollowCables(items = [], nodeIds, makeId) {
  return items
    .filter((c) => nodeIds.has(c.leftId) && nodeIds.has(c.rightId))
    .map((c) => ({
      ...structuredClone(c),
      id: makeId ? makeId() : c.id,
      leftId: nodeIds.get(c.leftId),
      rightId: nodeIds.get(c.rightId),
    }));
}
