import test from 'node:test';
import assert from 'node:assert/strict';
import {
  COMPONENT_DEFINITIONS_VERSION,
  validateComponentDefinition,
  validateComponentDefinitions,
  findComponentDefinition,
  findComponentInstances,
  getComponentIdentity,
  isSameComponent,
  registerComponentDefinition,
  removeComponentDefinition,
  attachComponentDefinition,
  detachComponentDefinition,
  hasComponentDefinitions,
} from '../src/cad-component-definitions.js';
import {
  createCadProject,
  cadProjectSnapshot,
  parseCadProject,
  serializeCadProject,
  cadProjectStoredVersion,
  COMPONENT_DEFINITION_PROJECT_VERSION,
  PART_NUMBER_PROJECT_VERSION,
} from '../src/cad-project.js';
import { createCadPersistence } from '../src/cad-persistence.js';
import { encodeFnpackProject } from '../src/cad-fnpack-data.js';

const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const sampleCube = (id = 'cube-1', name = 'Würfel') => ({
  id,
  kind: 'cad',
  name,
  solid: true,
  transform: [...identity],
  brep: { format: 'OpenCascade-BRep', data: 'DBRep_TaskModel\n1\n', triangulation: false },
  stats: { volume: 1000, bounds: { min: [0, 0, 0], max: [10, 10, 10] }, solids: 1 },
  recipe: { type: 'box', size: [10, 10, 10] },
  source: 'native',
  layerId: 'default',
  folderId: null,
});

test('Component definition validation enforces stable IDs, names and optional fields', () => {
  const valid = validateComponentDefinition({
    id: 'def-huelse-1',
    name: 'Distanzhülse 10mm',
    sourceNodeId: 'cube-1',
    partNumber: 'DH-010',
    description: 'Messing-Distanzhülse',
    metadata: { supplier: 'Normteile' },
  });
  assert.equal(valid.id, 'def-huelse-1');
  assert.equal(valid.name, 'Distanzhülse 10mm');
  assert.equal(valid.sourceNodeId, 'cube-1');
  assert.equal(valid.partNumber, 'DH-010');
  assert.equal(valid.description, 'Messing-Distanzhülse');
  assert.deepEqual(valid.metadata, { supplier: 'Normteile' });

  // Rejections
  assert.throws(() => validateComponentDefinition(null), /Ungültige Bauteildefinition/);
  assert.throws(() => validateComponentDefinition({ id: '', name: 'Test' }), /Ungültige Definitionskennung/);
  assert.throws(() => validateComponentDefinition({ id: 'd1', name: '' }), /Definitionsname mit 1–200 Zeichen/);
  assert.throws(() => validateComponentDefinition({ id: 'd1', name: 'Test', unknown: true }), /Unbekanntes Definitionsfeld/);
  assert.throws(
    () => validateComponentDefinition({ id: 'd1', name: 'Test', partNumber: 'A\nB' }),
    /Teilenummer mit 1–120 Zeichen in einer Zeile/
  );
});

test('Component definitions directory validates version, unique IDs and node references', () => {
  const defs = validateComponentDefinitions({
    version: 1,
    definitions: [
      { id: 'def-1', name: 'Teil 1' },
      { id: 'def-2', name: 'Teil 2', partNumber: 'P-002' },
    ],
  });
  assert.equal(defs.version, 1);
  assert.equal(defs.definitions.length, 2);

  // Duplicate ID rejection
  assert.throws(
    () =>
      validateComponentDefinitions({
        version: 1,
        definitions: [
          { id: 'def-1', name: 'Teil A' },
          { id: 'def-1', name: 'Teil B' },
        ],
      }),
    /Doppelte Definitionskennung def-1/
  );

  // Version mismatch rejection
  assert.throws(
    () =>
      validateComponentDefinitions({
        version: 2,
        definitions: [],
      }),
    /Unbekannte Version des Definitionsverzeichnisses/
  );

  // Dangling definitionId rejection against project nodes
  const nodes = [{ ...sampleCube('part-1'), definitionId: 'def-unbekannt' }];
  assert.throws(
    () =>
      validateComponentDefinitions(
        {
          version: 1,
          definitions: [{ id: 'def-1', name: 'Teil 1' }],
        },
        nodes
      ),
    /Referenzierte Definition def-unbekannt ist im Projekt nicht definiert/
  );
});

test('Definition anlegen und über stabile Kennung wiederfinden', () => {
  const p0 = createCadProject({
    nodes: [sampleCube('part-1', 'Hülse A')],
  });
  assert.equal(findComponentDefinition(p0, 'def-huelse'), null);

  const defInput = {
    id: 'def-huelse',
    name: 'Distanzhülse M5',
    partNumber: 'DIN-912-M5',
  };
  const p1 = registerComponentDefinition(p0, defInput);
  assert.equal(p1.componentDefinitions.version, COMPONENT_DEFINITIONS_VERSION);
  assert.equal(p1.componentDefinitions.definitions.length, 1);

  const found = findComponentDefinition(p1, 'def-huelse');
  assert.ok(found);
  assert.equal(found.id, 'def-huelse');
  assert.equal(found.name, 'Distanzhülse M5');
  assert.equal(found.partNumber, 'DIN-912-M5');

  // Instance attachment and discovery
  attachComponentDefinition(p1.nodes[0], 'def-huelse');
  const instances = findComponentInstances(p1, 'def-huelse');
  assert.equal(instances.length, 1);
  assert.equal(instances[0].id, 'part-1');
});

test('Gleichnamiges Fremdteil ohne diese Definition besitzt eindeutig eine andere Identität', () => {
  const nodeA = sampleCube('sleeve-1', 'Distanzhülse');
  nodeA.transform[12] = 0;
  attachComponentDefinition(nodeA, 'def-distanz');

  const nodeB = sampleCube('sleeve-2', 'Distanzhülse');
  nodeB.transform[12] = 50; // Versetzte zweite Platzierung
  attachComponentDefinition(nodeB, 'def-distanz');

  const foreignNode = sampleCube('sleeve-foreign', 'Distanzhülse');
  foreignNode.transform[12] = 100; // Fremdteil: gleicher Name, keine Definition!

  const otherDefNode = sampleCube('sleeve-other', 'Distanzhülse');
  attachComponentDefinition(otherDefNode, 'def-other');

  const project = cadProjectSnapshot({
    format: 'OfflineCAD',
    version: 36,
    name: 'Baugruppe Distanzen',
    nodes: [nodeA, nodeB, foreignNode, otherDefNode],
    componentDefinitions: {
      version: 1,
      definitions: [
        { id: 'def-distanz', name: 'Distanzhülse', partNumber: 'DH-50' },
        { id: 'def-other', name: 'Distanzhülse Variante 2', partNumber: 'DH-VAR' },
      ],
    },
    bed: [200, 200],
    workplane: { origin: [0, 0, 0], orientation: [0, 0, 0, 1], reference: null },
    coordinateMode: 'plane',
    layers: [{ id: 'default', name: 'Standard', hidden: false, locked: false }],
    folders: [],
    activeLayerId: 'default',
    activeFolderId: null,
    ruler: null,
  });

  // Placements with the same definition share component identity
  assert.equal(isSameComponent(project, nodeA, nodeB), true);

  // Foreign part with the same name does NOT share component identity
  assert.equal(isSameComponent(project, nodeA, foreignNode), false);
  assert.equal(isSameComponent(project, nodeB, foreignNode), false);

  // Part with a different definition does NOT share component identity
  assert.equal(isSameComponent(project, nodeA, otherDefNode), false);

  // Verify identity descriptor structure
  const idA = getComponentIdentity(project, nodeA);
  assert.equal(idA.kind, 'definition');
  assert.equal(idA.definitionId, 'def-distanz');
  assert.equal(idA.partNumber, 'DH-50');

  const idForeign = getComponentIdentity(project, foreignNode);
  assert.equal(idForeign.kind, 'standalone');
  assert.equal(idForeign.nodeId, 'sleeve-foreign');
  assert.equal(idForeign.name, 'Distanzhülse');
  assert.equal(idForeign.definition, null);
});

test('Projekte ohne Definitionen bleiben beim alten Format (5/8/35); Definitionen verlangen Format 36', () => {
  // Plain project without definitions -> format 5
  const plain = createCadProject({
    nodes: [sampleCube('c1')],
  });
  assert.equal(plain.version, 5);
  assert.equal(cadProjectStoredVersion(plain), 5);

  // Project with part number from B01 -> format 35
  const numbered = createCadProject({
    nodes: [
      {
        ...sampleCube('c2'),
        metadata: { partProperties: { version: 1, partNumber: 'NR-100' } },
      },
    ],
  });
  assert.equal(numbered.version, PART_NUMBER_PROJECT_VERSION);
  assert.equal(cadProjectStoredVersion(numbered), PART_NUMBER_PROJECT_VERSION);

  // Project with component definitions -> format 36
  const defNode = sampleCube('c3');
  attachComponentDefinition(defNode, 'def-box');
  const withDefs = cadProjectSnapshot({
    format: 'OfflineCAD',
    version: 5, // Lower declaration will be upgraded to 36
    name: 'Baugruppe',
    nodes: [defNode],
    componentDefinitions: {
      version: 1,
      definitions: [{ id: 'def-box', name: 'Kasten' }],
    },
    bed: [200, 200],
    workplane: { origin: [0, 0, 0], orientation: [0, 0, 0, 1], reference: null },
    coordinateMode: 'plane',
    layers: [{ id: 'default', name: 'Standard', hidden: false, locked: false }],
    folders: [],
    activeLayerId: 'default',
    activeFolderId: null,
    ruler: null,
  });

  assert.equal(withDefs.version, COMPONENT_DEFINITION_PROJECT_VERSION);
  assert.equal(cadProjectStoredVersion(withDefs), COMPONENT_DEFINITION_PROJECT_VERSION);
  assert.equal(hasComponentDefinitions(withDefs), true);

  // Strict parser rejects definition with lower declared format
  assert.throws(
    () => parseCadProject({ ...withDefs, version: 35 }),
    /Bauteildefinitionen benötigen Projektformat 36/
  );
  assert.throws(
    () => parseCadProject({ ...withDefs, version: 34 }),
    /Bauteildefinitionen benötigen Projektformat 36/
  );
  assert.throws(
    () => parseCadProject({ ...withDefs, version: 5 }),
    /Bauteildefinitionen benötigen Projektformat 36/
  );

  // Serializing and deserializing roundtrip preserves component definitions and node definitionIds
  const roundtripped = parseCadProject(serializeCadProject(withDefs));
  assert.equal(roundtripped.version, 36);
  assert.equal(roundtripped.componentDefinitions.definitions.length, 1);
  assert.equal(roundtripped.componentDefinitions.definitions[0].id, 'def-box');
  assert.equal(roundtripped.nodes[0].definitionId, 'def-box');
});

test('Library and FNPACK persistence with component definitions', async () => {
  const node = sampleCube('cube-lib');
  attachComponentDefinition(node, 'def-lib-1');
  const project = cadProjectSnapshot({
    format: 'OfflineCAD',
    version: 36,
    name: 'LibPart',
    nodes: [node],
    componentDefinitions: {
      version: 1,
      definitions: [{ id: 'def-lib-1', name: 'Bibliotheksteil' }],
    },
    bed: [200, 200],
    workplane: { origin: [0, 0, 0], orientation: [0, 0, 0, 1], reference: null },
    coordinateMode: 'plane',
    layers: [{ id: 'default', name: 'Standard', hidden: false, locked: false }],
    folders: [],
    activeLayerId: 'default',
    activeFolderId: null,
    ruler: null,
  });

  // Library version 35 rejects component definitions
  const storage = new Map();
  const persistence = createCadPersistence({
    storage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
    },
    transactions: {
      snapshot: () => project,
      preview: async (p) => p,
      revision: () => 'r1',
    },
    verify: async (p) => p,
  });

  const lib35 = {
    format: 'FormnaroCADLibrary',
    version: 35,
    items: [{ id: 'item-1', name: 'Teil 1', project: serializeCadProject(project) }],
  };
  await assert.rejects(
    async () => persistence.importLibrary(JSON.stringify(lib35)),
    /Bauteildefinitionen benötigen Bibliotheksversion 36/
  );

  // Library version 36 accepts it
  const lib36 = {
    format: 'FormnaroCADLibrary',
    version: 36,
    items: [{ id: 'item-1', name: 'Teil 1', project: serializeCadProject(project) }],
  };
  await persistence.importLibrary(JSON.stringify(lib36));
  const listed = persistence.listTemplates();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].project.version, 36);

  // FNPACK package export
  const encoded = encodeFnpackProject(project);
  assert.ok(encoded.blocks.length >= 1);
  assert.equal(encoded.project.version, 36);
  assert.equal(encoded.project.componentDefinitions.definitions[0].id, 'def-lib-1');
  assert.equal(encoded.project.nodes[0].definitionId, 'def-lib-1');
});
