import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { validateCadExchangeManifest } from '../src/cad-exchange-manifest.js';
import { exportCadExchangeStep, importCadExchangeStep } from '../src/cad-exchange-package-step.js';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../src/cad-recipes.js';

const catalog = {
  definitions: [
    { id: 'bearing-a', name: 'Läger' },
    { id: 'bearing-b', name: 'Läger' },
  ],
  occurrences: [
    { id: 'left', definitionId: 'bearing-a', name: 'Lager' },
    { id: 'right', definitionId: 'bearing-a', name: 'Lager' },
    { id: 'spare', definitionId: 'bearing-b', name: 'Lager' },
  ],
};

function manifest() {
  return {
    format: 'formnaro-cad-exchange',
    version: 1,
    units: { length: 'mm', angle: 'rad' },
    coordinates: { handedness: 'right', up: '+Z' },
    step: { sha256: '0'.repeat(64) },
    ...structuredClone(catalog),
  };
}

function sketch(id) {
  return {
    id,
    definitionId: 'bearing-a',
    plane: {
      origin: [10, 20, 30],
      xAxis: [1, 0, 0],
      yAxis: [0, 0.6, 0.8],
    },
    curves: [
      { id: 'edge-1', type: 'line', start: [0, 0], end: [20, 0] },
      { id: 'edge-2', type: 'line', start: [20, 0], end: [20, 10] },
      { id: 'edge-3', type: 'line', start: [20, 10], end: [0, 10] },
      { id: 'bore', type: 'circle', center: [10, 5], diameter: 6 },
    ],
  };
}

function sketchManifest() {
  const value = manifest();
  value.sketches = [sketch('outline-left'), sketch('outline-right')];
  return value;
}

test('The v1 manifest has an explicit millimetre, radian and Z-up contract', () => {
  const input = manifest(),
    validated = validateCadExchangeManifest(input);
  assert.deepEqual(validated, input);
  assert.equal(Object.hasOwn(validated, 'sketches'), false);
  assert.deepEqual(validateCadExchangeManifest({ ...input, sketches: [] }), { ...input, sketches: [] });
  input.occurrences[0].name = 'Changed';
  assert.equal(validated.occurrences[0].name, 'Lager');
});

test('The manifest rejects unsupported headers, ambiguous IDs and missing geometry references', () => {
  const cases = [
    [(m) => (m.format = 'fnpack'), /format/i],
    [(m) => (m.version = 2), /version/i],
    [(m) => (m.units.length = 'in'), /einheiten/i],
    [(m) => (m.coordinates.up = '+Y'), /koordinatensystem/i],
    [(m) => (m.step.sha256 = 'abc'), /SHA-256/],
    [(m) => (m.definitions[1].id = m.definitions[0].id), /Doppelte Definitionskennung/],
    [(m) => (m.occurrences[1].id = m.occurrences[0].id), /Doppelte Vorkommenskennung/],
    [(m) => (m.occurrences[0].definitionId = 'missing'), /Unbekannte Definition/],
    [(m) => (m.occurrences[2].definitionId = 'bearing-a'), /ohne Vorkommen/],
    [(m) => (m.occurrences[1] = null), /Vorkommen/],
    [(m) => delete m.occurrences[1], /Vorkommen/],
  ];
  for (const [change, error] of cases) {
    const input = manifest();
    change(input);
    assert.throws(() => validateCadExchangeManifest(input), error);
  }
});

test('Optional sketches keep stable IDs, definition-local planes and ordered curves', () => {
  const input = sketchManifest(),
    validated = validateCadExchangeManifest(input);
  assert.deepEqual(validated, input);

  input.sketches[0].plane.origin[0] = 99;
  input.sketches[0].plane.xAxis[0] = 0;
  input.sketches[0].curves[0].start[0] = 99;
  input.sketches[0].curves[3].diameter = 99;
  input.sketches[0].curves.push({ id: 'extra', type: 'line', start: [0, 0], end: [1, 1] });
  assert.deepEqual(validated.sketches[0].plane.origin, [10, 20, 30]);
  assert.deepEqual(validated.sketches[0].plane.xAxis, [1, 0, 0]);
  assert.deepEqual(validated.sketches[0].curves[0].start, [0, 0]);
  assert.equal(validated.sketches[0].curves[3].diameter, 6);
  assert.equal(validated.sketches[0].curves.length, 4);
});

test('The manifest rejects malformed sketches, planes and curves', () => {
  const cases = [
    [(m) => (m.features = []), /Felder im CAD-Austauschmanifest \(Kopf\)/],
    [(m) => (m.sketches = {}), /Skizzen/],
    [(m) => (m.sketches[0] = null), /Felder im CAD-Austauschmanifest \(Skizzen, Eintrag 1\)/],
    [(m) => (m.sketches[0].label = 'Kontur'), /Felder im CAD-Austauschmanifest \(Skizzen, Eintrag 1\)/],
    [(m) => delete m.sketches[0].curves, /Felder im CAD-Austauschmanifest \(Skizzen, Eintrag 1\)/],
    [(m) => (m.sketches[0].id = 'bad id'), /Skizzenkennung/],
    [(m) => (m.sketches[1].id = m.sketches[0].id), /Doppelte Skizzenkennung/],
    [(m) => (m.sketches[0].definitionId = 'missing'), /Unbekannte Definition für CAD-Austauschskizze/],
    [(m) => (m.sketches[0].plane = null), /Felder im CAD-Austauschmanifest \(Bezugsebene/],
    [(m) => delete m.sketches[0].plane.yAxis, /Felder im CAD-Austauschmanifest \(Bezugsebene/],
    [(m) => (m.sketches[0].plane.normal = [0, 0, 1]), /Felder im CAD-Austauschmanifest \(Bezugsebene/],
    [(m) => (m.sketches[0].plane.origin = [10, 20]), /3D-Vektor/],
    [(m) => (m.sketches[0].plane.origin = [10, 20, '30']), /3D-Vektor/],
    [(m) => (m.sketches[0].plane.origin = [10, 20, Infinity]), /3D-Vektor/],
    [(m) => (m.sketches[0].plane.origin = [10, 20, NaN]), /3D-Vektor/],
    [(m) => (m.sketches[0].plane.xAxis = [2, 0, 0]), /Einheitsachsen/],
    [(m) => (m.sketches[0].plane.yAxis = [0, 1, 0.1]), /Einheitsachsen/],
    [(m) => (m.sketches[0].plane.xAxis = [0.8, 0.6, 0]), /senkrechte Achsen/],
    [(m) => (m.sketches[0].curves = {}), /Kurven/],
    [(m) => (m.sketches[0].curves = []), /Kurven/],
    [(m) => (m.sketches[0].curves[0] = null), /Kurventyp/],
    [(m) => (m.sketches[0].curves[0].type = 'arc'), /Kurventyp/],
    [(m) => (m.sketches[0].curves[0].radius = 2), /Felder im CAD-Austauschmanifest \(Kurven/],
    [(m) => delete m.sketches[0].curves[0].end, /Felder im CAD-Austauschmanifest \(Kurven/],
    [(m) => (m.sketches[0].curves[0].id = 'bad id'), /Kurvenkennung/],
    [(m) => (m.sketches[0].curves[1].id = m.sketches[0].curves[0].id), /Doppelte Kurvenkennung/],
    [(m) => (m.sketches[0].curves[0].start = [0]), /2D-Punkt/],
    [(m) => (m.sketches[0].curves[0].start = [0, '1']), /2D-Punkt/],
    [(m) => (m.sketches[0].curves[0].end = [0, NaN]), /2D-Punkt/],
    [(m) => (m.sketches[0].curves[0].end = [0, 0]), /verschiedene Start- und Endpunkte/],
    [(m) => (m.sketches[0].curves[3].center = [10]), /2D-Punkt/],
    [(m) => (m.sketches[0].curves[3].center = [10, Infinity]), /2D-Punkt/],
    [(m) => (m.sketches[0].curves[3].diameter = 0), /Durchmesser/],
    [(m) => (m.sketches[0].curves[3].diameter = -1), /Durchmesser/],
    [(m) => (m.sketches[0].curves[3].diameter = Infinity), /Durchmesser/],
    [(m) => (m.sketches[0].curves[3].diameter = '6'), /Durchmesser/],
  ];
  for (const [change, error] of cases) {
    const input = sketchManifest();
    change(input);
    assert.throws(() => validateCadExchangeManifest(input), error);
  }
});

test('Package STEP binds repeated and independent parts with identical display names', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} }),
    shape = buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] }),
    parts = [
      { occurrenceId: 'right', shape, placement: { translation: [30, 0, 0] } },
      { occurrenceId: 'spare', shape },
      { occurrenceId: 'left', shape },
    ],
    assemblyTree = {
      name: 'Baugruppe',
      children: [{ name: 'Antrieb', children: [{ partIndex: 2 }, { partIndex: 0 }] }, { partIndex: 1 }],
    };
  try {
    const result = await exportCadExchangeStep(oc, catalog, parts, assemblyTree),
      { manifest: document, stepBytes } = result;
    assert.equal(document.step.sha256, createHash('sha256').update(stepBytes).digest('hex'));

    const step = new TextDecoder().decode(stepBytes);
    assert.match(step, /PRODUCT\(\s*'FORMNARO-D-bearing-a'/);
    assert.match(step, /PRODUCT\(\s*'FORMNARO-D-bearing-b'/);
    assert.match(step, /NEXT_ASSEMBLY_USAGE_OCCURRENCE\(\s*'[^']*'\s*,\s*'FORMNARO-O-right'/);
    assert.equal([...step.matchAll(/MANIFOLD_SOLID_BREP/g)].length, 2);

    const [root] = await importCadExchangeStep(oc, { ...document, sketches: [sketch('outline')] }, stepBytes),
      [drive, spare] = root.children,
      [left, right] = drive.children;
    assert.equal(root.name, 'Baugruppe');
    assert.equal(drive.name, 'Antrieb');
    assert.deepEqual(
      [left, right, spare].map((part) => part.name),
      ['Lager', 'Lager', 'Lager'],
    );
    assert.deepEqual(
      [left, right, spare].map((part) => part.definitionName),
      ['Läger', 'Läger', 'Läger'],
    );
    assert.deepEqual(
      [left, right, spare].map((part) => part.occurrenceId),
      ['left', 'right', 'spare'],
    );
    assert.deepEqual(
      [left, right, spare].map((part) => part.definitionId),
      ['bearing-a', 'bearing-a', 'bearing-b'],
    );
    assert.deepEqual(
      [left, right, spare].map((part) => part.worldTransform[12]),
      [0, 30, 0],
    );

    const changedBytes = new Uint8Array([...stepBytes, 32]);
    await assert.rejects(importCadExchangeStep(oc, document, changedBytes), /SHA-256/);

    const wrong = structuredClone(document);
    wrong.occurrences[0].definitionId = 'bearing-b';
    await assert.rejects(importCadExchangeStep(oc, wrong, stepBytes), /widersprüchliche STEP-Definition/);

    const missing = structuredClone(document);
    missing.occurrences.push({ id: 'missing', name: 'Lager', definitionId: 'bearing-a' });
    await assert.rejects(importCadExchangeStep(oc, missing, stepBytes), /fehlt in der STEP-Geometrie/);

    const extra = structuredClone(document);
    extra.occurrences.shift();
    await assert.rejects(importCadExchangeStep(oc, extra, stepBytes), /Unbekanntes STEP-Vorkommen/);
    await assert.rejects(
      exportCadExchangeStep(oc, catalog, [parts[0], parts[0], parts[2]], assemblyTree),
      /mehrfach belegtes CAD-Austauschvorkommen/,
    );
    await assert.rejects(
      exportCadExchangeStep(oc, catalog, parts, { ...assemblyTree, name: 'A'.repeat(201) }),
      /ungültigen Namen/,
    );

    const modified = new TextEncoder().encode(step.replaceAll('FORMNARO-O-right', 'FORMNARO-O-left')),
      modifiedManifest = structuredClone(document);
    modifiedManifest.step.sha256 = createHash('sha256').update(modified).digest('hex');
    await assert.rejects(importCadExchangeStep(oc, modifiedManifest, modified), /Unbekanntes STEP-Vorkommen/);

    const renamed = structuredClone(catalog);
    renamed.occurrences[1].name = 'Rücklager';
    const coincident = await exportCadExchangeStep(
      oc,
      renamed,
      [{ ...parts[0], placement: undefined }, parts[1], parts[2]],
      { name: 'Baugruppe', children: [{ partIndex: 1 }, { partIndex: 0 }, { partIndex: 2 }] },
    );
    const [coincidentRoot] = await importCadExchangeStep(oc, coincident.manifest, coincident.stepBytes);
    assert.deepEqual(
      coincidentRoot.children.map(({ occurrenceId }) => occurrenceId),
      ['spare', 'right', 'left'],
    );
    assert.equal(coincidentRoot.children[1].name, 'Rücklager');
    assert.deepEqual(coincidentRoot.children[1].worldTransform, coincidentRoot.children[2].worldTransform);
  } finally {
    shape.delete();
  }
});
