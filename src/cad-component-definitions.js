// Component definitions data and validation for Formnaro assemblies
// Enables reusable internal component definitions with stable identities across placements.

export const COMPONENT_DEFINITIONS_VERSION = 1;
export const COMPONENT_DEFINITION_LIMITS = Object.freeze({
  maxDefinitions: 1000,
  maxIdLength: 200,
  maxNameLength: 200,
  maxPartNumberLength: 120,
  maxDescriptionLength: 4000,
});

const fail = (message) => {
  throw Object.assign(new Error(message), { code: 'INVALID_COMPONENT_DEFINITION' });
};

const isPlainObject = (v) =>
  Boolean(v && typeof v === 'object' && !Array.isArray(v) && [Object.prototype, null].includes(Object.getPrototypeOf(v)));

/** Validate a single component definition. */
export function validateComponentDefinition(value) {
  if (!isPlainObject(value)) fail('Ungültige Bauteildefinition.');
  const allowed = ['id', 'name', 'sourceNodeId', 'partNumber', 'description', 'metadata'];
  for (const k of Object.keys(value)) {
    if (!allowed.includes(k)) fail(`Unbekanntes Definitionsfeld ${k}.`);
  }
  if (typeof value.id !== 'string' || !value.id.trim() || value.id.length > COMPONENT_DEFINITION_LIMITS.maxIdLength) {
    fail('Ungültige Definitionskennung.');
  }
  if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > COMPONENT_DEFINITION_LIMITS.maxNameLength) {
    fail('Definitionsname mit 1–200 Zeichen erforderlich.');
  }

  const out = {
    id: value.id.trim(),
    name: value.name.trim(),
  };

  if (value.sourceNodeId !== undefined) {
    if (value.sourceNodeId !== null && (typeof value.sourceNodeId !== 'string' || !value.sourceNodeId.trim() || value.sourceNodeId.length > COMPONENT_DEFINITION_LIMITS.maxIdLength)) {
      fail('Ungültige Quellkörperkennung in Definition.');
    }
    out.sourceNodeId = value.sourceNodeId ? value.sourceNodeId.trim() : null;
  }

  if (value.partNumber !== undefined) {
    if (
      typeof value.partNumber !== 'string' ||
      !value.partNumber.trim() ||
      value.partNumber.length > COMPONENT_DEFINITION_LIMITS.maxPartNumberLength ||
      /[\r\n]/.test(value.partNumber)
    ) {
      fail('Teilenummer mit 1–120 Zeichen in einer Zeile eingeben oder offen lassen.');
    }
    out.partNumber = value.partNumber.trim();
  }

  if (value.description !== undefined) {
    if (typeof value.description !== 'string' || value.description.length > COMPONENT_DEFINITION_LIMITS.maxDescriptionLength) {
      fail('Ungültige Definitionsbeschreibung.');
    }
    out.description = value.description;
  }

  if (value.metadata !== undefined) {
    if (!isPlainObject(value.metadata)) fail('Ungültige Definitions-Metadaten.');
    out.metadata = structuredClone(value.metadata);
  }

  return out;
}

/** Validate the project-level component definitions directory. */
export function validateComponentDefinitions(value, projectNodes = null) {
  if (!isPlainObject(value)) fail('Ungültiges Definitionsverzeichnis.');
  const allowed = ['version', 'definitions'];
  for (const k of Object.keys(value)) {
    if (!allowed.includes(k)) fail(`Unbekanntes Feld ${k} in Definitionsverzeichnis.`);
  }
  if (value.version !== COMPONENT_DEFINITIONS_VERSION) {
    fail('Unbekannte Version des Definitionsverzeichnisses.');
  }
  if (!Array.isArray(value.definitions) || value.definitions.length > COMPONENT_DEFINITION_LIMITS.maxDefinitions) {
    fail('Ungültige Definitionsliste.');
  }

  const seenIds = new Set();
  const definitions = value.definitions.map((def) => {
    const valid = validateComponentDefinition(def);
    if (seenIds.has(valid.id)) fail(`Doppelte Definitionskennung ${valid.id}.`);
    seenIds.add(valid.id);
    return valid;
  });

  if (Array.isArray(projectNodes)) {
    const checkNode = (node) => {
      if (node?.definitionId !== undefined && node?.definitionId !== null) {
        if (!seenIds.has(node.definitionId)) {
          fail(`Referenzierte Definition ${node.definitionId} ist im Projekt nicht definiert.`);
        }
      }
      if (Array.isArray(node?.children)) {
        for (const child of node.children) checkNode(child);
      }
    };
    for (const n of projectNodes) checkNode(n);
  }

  return {
    version: COMPONENT_DEFINITIONS_VERSION,
    definitions,
  };
}

/** Find a component definition by its stable ID. */
export function findComponentDefinition(project, definitionId) {
  if (!project || !definitionId) return null;
  const defs = project.componentDefinitions?.definitions;
  if (!Array.isArray(defs)) return null;
  return defs.find((d) => d.id === definitionId) ?? null;
}

/** Find all placed instances referencing a component definition. */
export function findComponentInstances(project, definitionId) {
  if (!project || !definitionId) return [];
  const instances = [];
  const collect = (node) => {
    if (node?.definitionId === definitionId) {
      instances.push(node);
    }
    if (Array.isArray(node?.children)) {
      for (const child of node.children) collect(child);
    }
  };
  for (const n of project.nodes ?? []) collect(n);
  return instances;
}

/** Compute the component identity of a node. */
export function getComponentIdentity(project, node) {
  if (!node) return null;
  if (node.definitionId) {
    const def = findComponentDefinition(project, node.definitionId);
    return {
      kind: 'definition',
      definitionId: node.definitionId,
      name: def?.name ?? node.name,
      partNumber: def?.partNumber ?? node.metadata?.partProperties?.partNumber ?? null,
      definition: def ? structuredClone(def) : null,
    };
  }
  return {
    kind: 'standalone',
    nodeId: node.id,
    name: node.name,
    partNumber: node.metadata?.partProperties?.partNumber ?? null,
    definition: null,
  };
}

/** Check if two nodes represent placements of the same component definition. */
export function isSameComponent(project, nodeA, nodeB) {
  if (!nodeA || !nodeB) return false;
  if (nodeA.definitionId && nodeB.definitionId) {
    if (nodeA.definitionId !== nodeB.definitionId) return false;
    // Verify definition exists in project if project is provided
    if (project?.componentDefinitions?.definitions) {
      return Boolean(findComponentDefinition(project, nodeA.definitionId));
    }
    return true;
  }
  // Standalone parts or parts without definition are distinct identities
  return false;
}

/** Add or update a definition in project.componentDefinitions. */
export function registerComponentDefinition(project, definitionInput) {
  const valid = validateComponentDefinition(definitionInput);
  const existing = project.componentDefinitions?.definitions ?? [];
  const idx = existing.findIndex((d) => d.id === valid.id);
  const updated = idx >= 0 ? existing.map((d, i) => (i === idx ? valid : d)) : [...existing, valid];
  return {
    ...project,
    componentDefinitions: {
      version: COMPONENT_DEFINITIONS_VERSION,
      definitions: updated,
    },
  };
}

/** Remove a definition from project.componentDefinitions and optionally detach instances. */
export function removeComponentDefinition(project, definitionId, { detachInstances = true } = {}) {
  const existing = project.componentDefinitions?.definitions ?? [];
  const updated = existing.filter((d) => d.id !== definitionId);
  const clean = (node) => {
    const copy = { ...node };
    if (detachInstances && copy.definitionId === definitionId) {
      delete copy.definitionId;
    }
    if (Array.isArray(copy.children)) {
      copy.children = copy.children.map(clean);
    }
    return copy;
  };
  const updatedNodes = (project.nodes ?? []).map(clean);
  const out = {
    ...project,
    nodes: updatedNodes,
  };
  if (updated.length > 0) {
    out.componentDefinitions = { version: COMPONENT_DEFINITIONS_VERSION, definitions: updated };
  } else {
    delete out.componentDefinitions;
  }
  return out;
}

/** Attach a definition ID to a placement node. */
export function attachComponentDefinition(node, definitionId) {
  if (!node || typeof node !== 'object') fail('Ungültiger Bauteilknoten.');
  if (typeof definitionId !== 'string' || !definitionId.trim() || definitionId.length > COMPONENT_DEFINITION_LIMITS.maxIdLength) {
    fail('Ungültige Definitionskennung.');
  }
  node.definitionId = definitionId.trim();
  return node;
}

/** Detach a definition ID from a placement node. */
export function detachComponentDefinition(node) {
  if (!node || typeof node !== 'object') fail('Ungültiger Bauteilknoten.');
  delete node.definitionId;
  return node;
}

/** Check if project contains any component definitions or references. */
export function hasComponentDefinitions(project) {
  if (!project) return false;
  if (project.componentDefinitions?.definitions?.length > 0) return true;
  const checkNode = (n) => {
    if (n?.definitionId !== undefined && n?.definitionId !== null) return true;
    if (n?.children?.some(checkNode)) return true;
    if (n?.meshSource?.sources?.some(checkNode)) return true;
    if (n?.meshSource?.node && checkNode(n.meshSource.node)) return true;
    return false;
  };
  return Boolean(project.nodes?.some(checkNode));
}
