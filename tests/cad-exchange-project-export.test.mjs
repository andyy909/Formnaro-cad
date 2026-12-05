import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test, { after } from 'node:test';
import { strFromU8, unzipSync } from 'fflate';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { createCadService } from '../src/cad-service.js';
import { createCadProject } from '../src/cad-project.js';
import { importCadExchangePackage } from '../src/cad-exchange-package-read.js';
import {
  exportCadExchangeProject,
  planCadExchangeProject,
  resolveCadExchangeGroupAnchor,
} from '../src/cad-exchange-project-export.js';

// Small parameterised test assembly: a fixed base, a driven spindle and a
// driven slider. The spindle carries a real trapezoidal thread so the export
// proves that stored FNPACK/native geometry is transferred unchanged. The
// slider carries one rigid child and two occurrences of a shared pin
// definition. Two same-named variants deliberately share a definition id but
// have different geometry, so they must not share a STEP definition.
const SIZES = Object.freeze({
  base: [30, 20, 5],
  slider: [10, 8, 6],
  nut: [4, 4, 4],
  pin: [2, 2, 6],
  knob: [2, 2, 2],
  spare: [1, 1, 1],
  variantA: [4, 4, 4],
  variantB: [5, 5, 5],
});

const oc = await loadCadKernel({ print: () => {}, printErr: () => {} }),
  service = createCadService({ oc });

after(() => service.dispose());

function translation(x, y, z) {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
}

const identity = translation(0, 0, 0);

function group(id, name, child, transform) {
  return {
    id,
    kind: 'cad',
    name,
    solid: true,
    source: 'group',
    operation: 'union',
    transform,
    children: [child],
    brep: structuredClone(child.brep),
    stats: structuredClone(child.stats),
  };
}

function joint(id, kind, parentId, childId, limits) {
  return {
    id,
    name: id,
    kind,
    parentId,
    childId,
    parentFrame: [...identity],
    childFrame: [...identity],
    value: 0,
    ...(limits ? { limits } : {}),
  };
}

async function smallAssembly() {
  const baseBody = service.nativeNode({ type: 'box', size: SIZES.base }, { id: 'base-body', name: 'Grundplatte' }),
    spindleBody = service.nativeNode(
      { type: 'thread', size: [16, 16, 16], params: { profile: 'trapezoid', diameter: 16, pitch: 4, length: 16 } },
      { id: 'spindle-body', name: 'Gewindespindel' },
    ),
    sliderBody = service.nativeNode({ type: 'box', size: SIZES.slider }, { id: 'slider-body', name: 'Schlitten' }),
    nut = service.nativeNode(
      { type: 'box', size: SIZES.nut },
      { id: 'nut', name: 'Mutter', transform: translation(20, 0, 0) },
    ),
    pinA = service.nativeNode(
      { type: 'box', size: SIZES.pin },
      { id: 'pin-a', name: 'Stift', transform: translation(20, 0, 0) },
    ),
    pinB = service.nativeNode(
      { type: 'box', size: SIZES.pin },
      { id: 'pin-b', name: 'Stift', transform: translation(24, 0, 0) },
    ),
    variantA = service.nativeNode(
      { type: 'box', size: SIZES.variantA },
      { id: 'var-a', name: 'Variante', transform: translation(40, 0, 0) },
    ),
    variantB = service.nativeNode(
      { type: 'box', size: SIZES.variantB },
      { id: 'var-b', name: 'Variante', transform: translation(50, 0, 0) },
    ),
    knob = service.nativeNode(
      { type: 'box', size: SIZES.knob },
      { id: 'knob', name: 'Knebel', transform: translation(10, 0, 0) },
    ),
    spare = service.nativeNode(
      { type: 'box', size: SIZES.spare },
      { id: 'spare', name: 'Reserve', transform: translation(60, 0, 0) },
    ),
    hidden = service.nativeNode(
      { type: 'box', size: SIZES.spare },
      { id: 'hidden-part', name: 'Versteckt', transform: translation(70, 0, 0), hidden: true },
    ),
    base = group('base-root', 'Grundgestell', baseBody, translation(5, 7, 0)),
    spindle = group('spindle-root', 'Spindelgruppe', spindleBody, translation(10, 0, 0)),
    slider = group('slider-root', 'Schlittengruppe', sliderBody, translation(20, 0, 0));

  const project = createCadProject({
    name: 'Prüfbaugruppe',
    layers: [
      { id: 'default', name: 'Standard', hidden: false, locked: false },
      { id: 'hidden-layer', name: 'Versteckt', hidden: true, locked: false },
    ],
    componentDefinitions: {
      version: 1,
      definitions: [
        { id: 'pin-def', name: 'Stift' },
        { id: 'variant-def', name: 'Variante' },
      ],
    },
    joints: {
      version: 3,
      bases: ['base-root'],
      gears: [],
      drives: [
        {
          id: 'vise-drive',
          kind: 'screw',
          name: 'Spindelantrieb',
          rotary: 'vise-rotation',
          linear: 'vise-slide',
          lead: 3,
          direction: -1,
          phase: 0,
        },
      ],
      joints: [
        joint('vise-rotation', 'revolute', 'base-root', 'spindle-root', { min: -360, max: 360 }),
        joint('vise-slide', 'prismatic', 'base-root', 'slider-root', { min: -3, max: 21 }),
        joint('nut-joint', 'fixed', 'slider-root', 'nut'),
        joint('pin-a-joint', 'fixed', 'slider-root', 'pin-a'),
        joint('pin-b-joint', 'fixed', 'slider-root', 'pin-b'),
        joint('knob-joint', 'prismatic', 'spindle-root', 'knob', { min: -1, max: 1 }),
      ],
    },
    nodes: [base, spindle, slider, nut, pinA, pinB, variantA, variantB, knob, spare, hidden].map((node) => {
      if (['pin-a', 'pin-b'].includes(node.id)) return { ...node, definitionId: 'pin-def' };
      if (['var-a', 'var-b'].includes(node.id)) return { ...node, definitionId: 'variant-def' };
      if (node.id === 'hidden-part') return { ...node, layerId: 'hidden-layer' };
      return node;
    }),
  });
  return { project: await service.rebuild(project) };
}

const { project } = await smallAssembly(),
  nodeById = new Map(project.nodes.map((node) => [node.id, node])),
  expectedOccurrences = [
    'var-a-occ',
    'var-b-occ',
    'knob-occ',
    'spare-occ',
    'base-root-occ',
    'spindle-root-occ',
    'slider-root-occ',
    'nut-occ',
    'pin-a-occ',
    'pin-b-occ',
  ];

const near = (actual, expected, tolerance, message) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, message ?? `${actual} != ${expected}`);

function leafAt(root, path) {
  let node = root;
  for (const index of path) node = node.children[index];
  return node;
}

function occurrences(root) {
  const ids = [];
  (function visit(node) {
    if (Array.isArray(node.children)) node.children.forEach(visit);
    else ids.push(node.occurrenceId);
  })(root);
  return ids;
}

test('Project export writes an F6 archive with reproducible IDs and the FU01 group representation', async () => {
  const result = await exportCadExchangeProject(oc, project),
    entries = unzipSync(result.archive),
    step = entries['geometry.step'],
    manifest = JSON.parse(strFromU8(entries['manifest.json']));
  assert.deepEqual(Object.keys(entries).sort(), ['geometry.step', 'manifest.json']);
  assert.equal(manifest.step.sha256, createHash('sha256').update(step).digest('hex'));
  assert.deepEqual(
    manifest.occurrences.map((occurrence) => occurrence.id),
    expectedOccurrences,
  );
  assert.equal(
    manifest.occurrences.some(({ id }) => id === 'hidden-part-occ'),
    false,
  );
  assert.deepEqual(
    result.mapping.groups.map(({ id }) => id),
    ['base-root', 'spindle-root', 'slider-root'],
  );

  const { manifest: previewManifest, tree } = await importCadExchangePackage(oc, result.archive),
    root = tree[0];
  assert.deepEqual(previewManifest, manifest);
  assert.equal(root.name, 'Prüfbaugruppe');
  assert.deepEqual(new Set(occurrences(root)), new Set(expectedOccurrences));
  assert.equal(root.children.at(-1).name, 'Schlittengruppe');
  assert.deepEqual(
    root.children.at(-1).children.map((child) => child.occurrenceId),
    ['slider-root-occ', 'nut-occ', 'pin-a-occ', 'pin-b-occ'],
  );

  // Both moving roots resolve exactly one anchor through the confirmed export
  // mapping. The anchor is the immediate and first leaf below its group folder.
  for (const groupId of ['spindle-root', 'slider-root']) {
    const anchor = resolveCadExchangeGroupAnchor(tree, result.mapping, groupId),
      node = nodeById.get(groupId);
    assert.equal(anchor.leaf.occurrenceId, `${groupId}-occ`);
    assert.deepEqual(anchor.group.treePath, anchor.group.anchorTreePath.slice(0, -1));
    assert.equal(anchor.group.ancestorLevels, 1);
    assert.equal(anchor.parent.children[0], anchor.leaf);
    assert.equal(anchor.leaf.stats.solids, node.stats.solids);
    near(anchor.leaf.stats.volume, node.stats.volume, 1e-6, `${groupId}-Volumen`);
    near(anchor.leaf.worldTransform[12], node.transform[12], 1e-9, `${groupId}-Welt-X`);
    near(anchor.leaf.worldTransform[13], node.transform[13], 1e-9, `${groupId}-Welt-Y`);
    near(anchor.leaf.worldTransform[14], node.transform[14], 1e-9, `${groupId}-Welt-Z`);
  }

  // The thread is the stored native geometry, not a rebuilt approximation.
  const spindleAnchor = resolveCadExchangeGroupAnchor(tree, result.mapping, 'spindle-root'),
    spindleNode = nodeById.get('spindle-root');
  near(spindleAnchor.leaf.stats.volume, spindleNode.stats.volume, 1e-5, 'Gewindegeometrie');
  for (const key of ['min', 'max'])
    for (const axis of [0, 1, 2])
      near(
        spindleAnchor.leaf.stats.bounds[key][axis],
        spindleNode.stats.bounds[key][axis],
        1e-6,
        `Gewindemaß ${key}[${axis}]`,
      );

  // The group IDs stay the unchanged CAD root IDs; group and leaf IDs are
  // disjoint. Same-named pins share one proven definition, while the two
  // variants with identical IDs but different geometry keep separate ones.
  const groupIds = new Set(result.mapping.groups.map(({ id }) => id)),
    occurrenceIds = new Set(manifest.occurrences.map(({ id }) => id));
  assert.equal(
    [...groupIds].some((id) => occurrenceIds.has(id)),
    false,
  );
  const pinA = manifest.occurrences.find(({ id }) => id === 'pin-a-occ'),
    pinB = manifest.occurrences.find(({ id }) => id === 'pin-b-occ'),
    variantA = manifest.occurrences.find(({ id }) => id === 'var-a-occ'),
    variantB = manifest.occurrences.find(({ id }) => id === 'var-b-occ');
  assert.equal(pinA.definitionId, pinB.definitionId);
  assert.equal(manifest.definitions.find(({ id }) => id === pinA.definitionId).name, 'Stift');
  assert.notEqual(variantA.definitionId, variantB.definitionId);
  assert.equal(
    new Set(manifest.occurrences.map(({ definitionId }) => definitionId)).size,
    new Set(manifest.definitions.map(({ id }) => id)).size,
    'jede Definition wird von einem Vorkommen verwendet',
  );

  // All placed leaves keep the exact modelled world position and body count.
  for (const occurrence of result.mapping.occurrences) {
    const node = nodeById.get(occurrence.nodeId),
      leaf = leafAt(root, occurrence.treePath);
    assert.equal(leaf.occurrenceId, occurrence.id);
    assert.equal(leaf.stats.solids, node.stats.solids);
    for (const axis of [12, 13, 14])
      near(leaf.worldTransform[axis], node.transform[axis], 1e-9, `${occurrence.id}-Weltlage`);
  }
});

test('Project export honours the Formnaro selection, visibility and hidden-container rules', async () => {
  const result = await exportCadExchangeProject(oc, project, {
      ids: ['slider-root', 'nut', 'pin-a', 'knob', 'hidden-part'],
    }),
    { manifest, tree } = await importCadExchangePackage(oc, result.archive),
    root = tree[0];
  assert.deepEqual(
    manifest.occurrences.map(({ id }) => id),
    ['knob-occ', 'slider-root-occ', 'nut-occ', 'pin-a-occ'],
  );
  assert.equal(
    manifest.occurrences.some(({ id }) => id === 'hidden-part-occ'),
    false,
  );
  assert.deepEqual(
    result.mapping.groups.map(({ id }) => id),
    ['slider-root'],
  );
  const anchor = resolveCadExchangeGroupAnchor(tree, result.mapping, 'slider-root');
  assert.deepEqual(
    root.children.at(-1).children.map((child) => child.occurrenceId),
    ['slider-root-occ', 'nut-occ', 'pin-a-occ'],
  );
  near(anchor.leaf.stats.volume, nodeById.get('slider-root').stats.volume, 1e-6);
  near(anchor.leaf.worldTransform[12], nodeById.get('slider-root').transform[12], 1e-9);

  // The plan is pure and exposes the same deterministic mapping without
  // touching the archive. Repeated planning keeps the exact IDs.
  const first = planCadExchangeProject(project, { ids: ['slider-root', 'nut', 'pin-a', 'knob'] }),
    second = planCadExchangeProject(project, { ids: ['slider-root', 'nut', 'pin-a', 'knob'] });
  assert.deepEqual(first.mapping, second.mapping);
  assert.equal(first.mapping.groups[0].anchorOccurrenceId, 'slider-root-occ');
});

test('The CAD service exposes the exchange export through the existing export entry point', async () => {
  const viaModel = await service.exportModel(project, { format: 'fnexchange' }),
    viaDirect = await service.exportExchange(project);
  assert.equal(viaModel.extension, 'fnexchange');
  assert.equal(viaModel.mime, 'application/zip');
  assert.ok(viaModel.data instanceof Uint8Array && viaModel.data.length > 0);
  assert.ok(viaDirect.data instanceof Uint8Array && viaDirect.data.length > 0);
  const { manifest } = await importCadExchangePackage(oc, viaModel.data);
  assert.deepEqual(
    manifest.occurrences.map(({ id }) => id),
    expectedOccurrences,
  );
  assert.deepEqual(
    viaModel.mapping.groups.map(({ id }) => id),
    ['base-root', 'spindle-root', 'slider-root'],
  );
});
