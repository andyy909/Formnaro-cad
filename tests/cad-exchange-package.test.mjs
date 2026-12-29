import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { createCadExchangeManifest, validateCadExchangeManifest } from '../src/cad-exchange-manifest.js';
import { createCadExchangeArchive, exportCadExchangePackage, isCadExchangeImportName } from '../src/cad-exchange-package.js';
import { CAD_EXCHANGE_PACKAGE_LIMITS } from '../src/cad-exchange-package-limits.js';
import {
  CAD_EXCHANGE_PACKAGE_LIMITS as READER_CAD_EXCHANGE_PACKAGE_LIMITS,
  importCadExchangePackage,
} from '../src/cad-exchange-package-read.js';
import { exportCadExchangeStep, importCadExchangeStep } from '../src/cad-exchange-package-step.js';
import {
  CAD_EXCHANGE_REPORT_STATUS,
  createCadExchangeImportReport,
  summarizeCadExchangeImportReport,
} from '../src/cad-exchange-import-report.js';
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

// Synthetic F4 fixture: a 20 x 10 plate with one bore. It is not derived from a
// real model; the tests below edit it to prove the validator rules.
function closedSketch(id) {
  return {
    id,
    definitionId: 'bearing-a',
    plane: {
      origin: [10, 20, 30],
      xAxis: [1, 0, 0],
      yAxis: [0, 0.6, 0.8],
    },
    curves: [
      { id: 'bottom', type: 'line', start: [0, 0], end: [20, 0] },
      { id: 'right', type: 'line', start: [20, 0], end: [20, 10] },
      { id: 'top', type: 'line', start: [20, 10], end: [0, 10] },
      { id: 'left', type: 'line', start: [0, 10], end: [0, 0] },
      { id: 'spare-circle', type: 'circle', center: [10, 5], diameter: 6 },
    ],
  };
}

function featureManifest() {
  const value = manifest();
  value.sketches = [closedSketch('outline')];
  value.parameters = [
    { id: 'plate-thickness', name: 'Plattenstärke', value: 8 },
    { id: 'bore-diameter', name: 'Bohrungsdurchmesser', value: 6 },
  ];
  value.features = [
    {
      id: 'plate-body',
      definitionId: 'bearing-a',
      type: 'extrude',
      sketchId: 'outline',
      profile: ['bottom', 'right', 'top', 'left'],
      lengthParameterId: 'plate-thickness',
    },
    {
      id: 'bore',
      definitionId: 'bearing-a',
      type: 'hole',
      sketchId: 'outline',
      position: [10, 5],
      diameterParameterId: 'bore-diameter',
      extent: 'through',
    },
  ];
  return value;
}

// Synthetic F5 fixture: a revolute hinge, a prismatic slide and a rigid seat.
// Every frame is local to its occurrence; the joint axis is xAxis × yAxis.
function jointManifest() {
  const value = manifest();
  value.occurrences.push({ id: 'base', definitionId: 'bearing-b', name: 'Lager' });
  value.joints = [
    {
      id: 'hinge',
      name: 'Drehgelenk',
      kind: 'revolute',
      parentOccurrenceId: 'left',
      childOccurrenceId: 'right',
      parentFrame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
      childFrame: { origin: [0, 0, 0], xAxis: [0, 1, 0], yAxis: [-1, 0, 0] },
      limits: { min: -Math.PI / 2, max: Math.PI / 2 },
    },
    {
      id: 'slide',
      name: 'Schubgelenk',
      kind: 'prismatic',
      parentOccurrenceId: 'right',
      childOccurrenceId: 'spare',
      parentFrame: { origin: [5, 0, 0], xAxis: [0, 0, 1], yAxis: [1, 0, 0] },
      childFrame: { origin: [0, 0, 0], xAxis: [0, 0, 1], yAxis: [1, 0, 0] },
      limits: { min: 0, max: 40 },
    },
    {
      id: 'seat',
      name: 'Feste Verbindung',
      kind: 'fixed',
      parentOccurrenceId: 'left',
      childOccurrenceId: 'base',
      parentFrame: { origin: [-2, 1, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1] },
      childFrame: { origin: [2, 1, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1] },
    },
  ];
  return value;
}

// Synthetic STEP fixture for archive tests that need no CAD kernel. The writer
// transports these bytes unchanged, so the digest and the stored bytes must
// agree exactly.
const packageStepBytes = new TextEncoder().encode('ISO-10303-21;\nHEADER;\nENDSEC;\nEND-ISO-10303-21;\n');

function packageManifest(value = manifest(), stepBytes = packageStepBytes) {
  return { ...value, step: { sha256: createHash('sha256').update(stepBytes).digest('hex') } };
}

// Small synthetic archives for reader checks. Unlike createCadExchangeArchive,
// this helper stores exactly the supplied bytes, so invalid manifests, wrong
// digests and damaged entries reach the reader unchanged.
function syntheticArchive(manifestBytes, stepBytes = packageStepBytes, extra = {}) {
  return zipSync({
    'manifest.json': manifestBytes,
    'geometry.step': stepBytes,
    ...extra,
  });
}

const manifestBytesOf = (value) => strToU8(JSON.stringify(value));

// 'geometry.step' and 'manifest.json' share their length, so an existing valid
// archive can be turned into a duplicate-entry archive by byte replacement.
function replaceEqualLengthBytes(bytes, from, to) {
  assert.equal(from.length, to.length);
  const copy = new Uint8Array(bytes),
    needle = strToU8(from),
    replacement = strToU8(to);
  for (let index = 0; index <= copy.length - needle.length; index++)
    if (needle.every((value, offset) => copy[index + offset] === value)) copy.set(replacement, index);
  return copy;
}

// Stored entries expose their payload verbatim, so a single data byte can be
// changed without touching the central directory. The reader must notice the
// stale CRC instead of parsing the altered manifest.
function storedPackageArchive(value = packageManifest(), stepBytes = packageStepBytes) {
  return zipSync(
    {
      'manifest.json': strToU8(JSON.stringify(value) + '\n'),
      'geometry.step': stepBytes,
    },
    { level: 0 },
  );
}

function corruptFirstEntryBytes(bytes, text) {
  const copy = new Uint8Array(bytes),
    needle = strToU8(text);
  for (let index = 0; index <= copy.length - needle.length; index++) {
    if (needle.every((value, offset) => copy[index + offset] === value)) {
      copy[index] ^= 0xff;
      return copy;
    }
  }
  throw Error('Testeintrag nicht gefunden: ' + text);
}

// Patch only the central directory's declared uncompressed length. The local
// entry and its data stay intact, so the reader must reject the disagreement.
function patchCentralUncompressedSize(bytes, name, delta) {
  const copy = new Uint8Array(bytes),
    needle = strToU8(name);
  for (let index = 0; index + 46 <= copy.length; index++) {
    if ((copy[index] | (copy[index + 1] << 8) | (copy[index + 2] << 16) | (copy[index + 3] << 24)) >>> 0 !== 0x02014b50)
      continue;
    const nameLength = copy[index + 28] | (copy[index + 29] << 8);
    if (nameLength !== needle.length) continue;
    if (!needle.every((value, offset) => copy[index + 46 + offset] === value)) continue;
    const current =
        (copy[index + 24] | (copy[index + 25] << 8) | (copy[index + 26] << 16) | (copy[index + 27] << 24)) >>> 0,
      next = current + delta;
    copy[index + 24] = next & 0xff;
    copy[index + 25] = (next >>> 8) & 0xff;
    copy[index + 26] = (next >>> 16) & 0xff;
    copy[index + 27] = (next >>> 24) & 0xff;
    return copy;
  }
  throw Error('Zentralverzeichnis-Eintrag nicht gefunden: ' + name);
}

const le16 = (value) => [value & 0xff, (value >>> 8) & 0xff],
  le32 = (value) => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff],
  le64 = (value) => [...le32(value % 0x100000000), ...le32(Math.floor(value / 0x100000000))];

function archiveCrc32(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) {
    value ^= byte;
    for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  }
  return (value ^ 0xffffffff) >>> 0;
}

// A stored archive whose central directory declares both entries through
// entry-level ZIP64 extras, but without a ZIP64 end record. fflate resolves
// such extras only when the end record exists, so the reader must name this
// unsupported ZIP64 variant instead of reporting the 0xffffffff placeholders
// as an oversized entry.
function zip64EntryArchiveWithoutEndRecord(manifestValue) {
  const files = [
      ['manifest.json', manifestBytesOf(manifestValue)],
      ['geometry.step', packageStepBytes],
    ],
    local = [],
    directory = [];
  let offset = 0;
  for (const [name, data] of files) {
    const nameBytes = strToU8(name),
      crc = archiveCrc32(data),
      extra = [...le16(0x0001), ...le16(16), ...le64(data.length), ...le64(data.length)];
    local.push(
      ...le32(0x04034b50),
      ...le16(45),
      ...le16(0),
      ...le16(0),
      ...le16(0),
      ...le16(0),
      ...le32(crc),
      ...le32(data.length),
      ...le32(data.length),
      ...le16(nameBytes.length),
      ...le16(0),
      ...nameBytes,
      ...data,
    );
    directory.push(
      ...le32(0x02014b50),
      ...le16(45),
      ...le16(45),
      ...le16(0),
      ...le16(0),
      ...le16(0),
      ...le16(0),
      ...le32(crc),
      ...le32(0xffffffff),
      ...le32(0xffffffff),
      ...le16(nameBytes.length),
      ...le16(extra.length),
      ...le16(0),
      ...le16(0),
      ...le16(0),
      ...le32(0),
      ...le32(offset),
      ...nameBytes,
      ...extra,
    );
    offset += 30 + nameBytes.length + data.length;
  }
  return Uint8Array.from([
    ...local,
    ...directory,
    ...le32(0x06054b50),
    ...le16(0),
    ...le16(0),
    ...le16(files.length),
    ...le16(files.length),
    ...le32(directory.length),
    ...le32(offset),
    ...le16(0),
  ]);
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
    [(m) => (m.version = 3), /version/i],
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
    [(m) => (m.archive = {}), /Felder im CAD-Austauschmanifest \(Kopf\)/],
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

test('Optional parameters and features bind lengths and a through-hole to one definition', () => {
  const input = featureManifest(),
    validated = validateCadExchangeManifest(input);
  assert.deepEqual(validated, input);
  assert.deepEqual(
    validated.parameters.map(({ id, value }) => [id, value]),
    [
      ['plate-thickness', 8],
      ['bore-diameter', 6],
    ],
  );
  assert.deepEqual(validated.features[0].profile, ['bottom', 'right', 'top', 'left']);
  assert.equal(validated.features[0].lengthParameterId, 'plate-thickness');
  assert.deepEqual(validated.features[1].position, [10, 5]);
  assert.equal(validated.features[1].diameterParameterId, 'bore-diameter');
  assert.equal(validated.features[1].extent, 'through');

  assert.notEqual(validated.parameters[0], input.parameters[0]);
  assert.notEqual(validated.features[0], input.features[0]);
  assert.notEqual(validated.features[0].profile, input.features[0].profile);
  assert.notEqual(validated.features[1].position, input.features[1].position);
  input.parameters[0].value = 99;
  input.parameters[1].name = 'Anders';
  input.features[0].profile.length = 0;
  input.features[1].position[0] = 99;
  assert.equal(validated.parameters[0].value, 8);
  assert.equal(validated.parameters[1].name, 'Bohrungsdurchmesser');
  assert.deepEqual(validated.features[0].profile, ['bottom', 'right', 'top', 'left']);
  assert.deepEqual(validated.features[1].position, [10, 5]);
});

test('Editing a bound parameter changes only its own length or diameter', () => {
  function bound(edit) {
    const input = featureManifest();
    edit(input);
    const validated = validateCadExchangeManifest(input),
      parameters = new Map(validated.parameters.map(({ id, value }) => [id, value])),
      [extrude, hole] = validated.features;
    return {
      thickness: parameters.get(extrude.lengthParameterId),
      diameter: parameters.get(hole.diameterParameterId),
      bindings: validated.features.map(
        ({ lengthParameterId, diameterParameterId }) => lengthParameterId ?? diameterParameterId,
      ),
      features: validated.features,
      sketches: validated.sketches,
      definitions: validated.definitions,
      occurrences: validated.occurrences,
    };
  }
  const base = bound(() => {}),
    thicker = bound((value) => (value.parameters[0].value = 12)),
    wider = bound((value) => (value.parameters[1].value = 8)),
    both = bound((value) => {
      value.parameters[0].value = 12;
      value.parameters[1].value = 8;
    });
  assert.deepEqual([base.thickness, base.diameter], [8, 6]);
  assert.deepEqual([thicker.thickness, thicker.diameter], [12, 6]);
  assert.deepEqual([wider.thickness, wider.diameter], [8, 8]);
  assert.deepEqual([both.thickness, both.diameter], [12, 8]);
  for (const variant of [thicker, wider, both]) {
    assert.deepEqual(variant.bindings, base.bindings);
    assert.deepEqual(variant.definitions, base.definitions);
    assert.deepEqual(variant.occurrences, base.occurrences);
    assert.deepEqual(variant.sketches, base.sketches);
    assert.deepEqual(
      variant.features.map(({ id }) => id),
      ['plate-body', 'bore'],
    );
  }
});

test('Parameters and features stay optional and keep the F3 manifest shape', () => {
  const legacy = manifest(),
    validated = validateCadExchangeManifest(legacy);
  assert.equal(Object.hasOwn(validated, 'parameters'), false);
  assert.equal(Object.hasOwn(validated, 'features'), false);
  assert.deepEqual(validated, legacy);
  assert.deepEqual(validateCadExchangeManifest({ ...manifest(), parameters: [], features: [] }), {
    ...manifest(),
    parameters: [],
    features: [],
  });

  const sketchesOnly = sketchManifest();
  assert.deepEqual(validateCadExchangeManifest(sketchesOnly), sketchesOnly);
});

test('Each definition owns one extrusion and its holes in feature order', () => {
  const input = featureManifest(),
    second = closedSketch('second-outline');
  second.definitionId = 'bearing-b';
  input.sketches.push(second);
  input.parameters.push({ id: 'second-thickness', name: 'Zweite Stärke', value: 4 });
  input.features = [
    input.features[0],
    {
      id: 'second-body',
      definitionId: 'bearing-b',
      type: 'extrude',
      sketchId: 'second-outline',
      profile: ['bottom', 'right', 'top', 'left'],
      lengthParameterId: 'second-thickness',
    },
    input.features[1],
    {
      id: 'second-bore',
      definitionId: 'bearing-b',
      type: 'hole',
      sketchId: 'second-outline',
      position: [5, 5],
      diameterParameterId: 'bore-diameter',
      extent: 'through',
    },
  ];
  assert.deepEqual(
    validateCadExchangeManifest(input).features.map(({ id }) => id),
    ['plate-body', 'second-body', 'bore', 'second-bore'],
  );

  const early = structuredClone(input);
  early.features = [early.features[0], early.features[3], early.features[1], early.features[2]];
  assert.throws(() => validateCadExchangeManifest(early), /vorangehende Extrusion/);
});

test('The manifest rejects malformed parameter and feature records', () => {
  const cases = [
    [(m) => (m.parameters = null), /Parameter im CAD-Austauschmanifest erfordern eine Liste/],
    [(m) => (m.parameters = {}), /Parameter im CAD-Austauschmanifest erfordern eine Liste/],
    [(m) => (m.features = 'plate-body'), /Features im CAD-Austauschmanifest erfordern eine Liste/],
    [
      (m) =>
        (m.parameters = Array.from({ length: 501 }, (_, index) => ({ id: 'p' + index, name: 'P' + index, value: 1 }))),
      /höchstens 500/,
    ],
    [(m) => (m.parameters[0].unit = 'mm'), /Felder im CAD-Austauschmanifest \(Parameter, Eintrag 1\)/],
    [(m) => delete m.parameters[0].value, /Felder im CAD-Austauschmanifest \(Parameter, Eintrag 1\)/],
    [(m) => (m.parameters[0].id = 'bad id'), /Parameterkennung/],
    [(m) => (m.parameters[1].id = m.parameters[0].id), /Doppelte Parameterkennung/],
    [(m) => (m.parameters[0].name = '   '), /Parametername/],
    [(m) => (m.parameters[0].name = 'A'.repeat(201)), /Parametername/],
    [(m) => (m.parameters[0].name = 'Dicke\u0007'), /Parametername/],
    [(m) => (m.parameters[0].name = '\ud800'), /Parametername/],
    [(m) => (m.parameters[0].value = '8'), /positiven, endlichen Längenwert/],
    [(m) => (m.parameters[0].value = 0), /positiven, endlichen Längenwert/],
    [(m) => (m.parameters[1].value = -6), /positiven, endlichen Längenwert/],
    [(m) => (m.parameters[0].value = NaN), /positiven, endlichen Längenwert/],
    [(m) => (m.parameters[1].value = Infinity), /positiven, endlichen Längenwert/],
    [(m) => (m.parameters[0].value = null), /positiven, endlichen Längenwert/],
    [(m) => (m.features[1].type = 'pocket'), /Featuretyp/],
    [
      (m) => {
        delete m.features[1].diameterParameterId;
        m.features[1].diameter = 'bore-diameter';
      },
      /Felder im CAD-Austauschmanifest \(Features, Eintrag 2\)/,
    ],
    [(m) => (m.features[0].extent = 'through'), /Felder im CAD-Austauschmanifest \(Features, Eintrag 1\)/],
    [(m) => (m.features[1].profile = ['bottom']), /Felder im CAD-Austauschmanifest \(Features, Eintrag 2\)/],
    [(m) => (m.features[1].id = m.features[0].id), /Doppelte Featurekennung/],
    [(m) => (m.features[0].id = 'plate body'), /Featurekennung/],
    [(m) => (m.features[0].definitionId = 'missing'), /Unbekannte Definition für CAD-Austauschfeature/],
    [(m) => (m.features[1].sketchId = 'missing'), /Unbekannte Skizze für CAD-Austauschfeature/],
    [(m) => (m.sketches[0].definitionId = 'bearing-b'), /verschiedenen Definitionen/],
    [(m) => (m.features[0].lengthParameterId = 'missing'), /Unbekannter CAD-Austauschparameter/],
    [(m) => (m.features[1].diameterParameterId = 'missing'), /Unbekannter CAD-Austauschparameter/],
    [(m) => (m.features[0].lengthParameterId = 'bottom'), /Unbekannter CAD-Austauschparameter/],
    [(m) => m.features.push({ ...structuredClone(m.features[0]), id: 'second-body' }), /genau eine Extrusion/],
    [(m) => m.features.reverse(), /vorangehende Extrusion/],
    [(m) => (m.features[1].extent = 'blind'), /Tiefe "through"/],
    [(m) => delete m.features[1].extent, /Felder im CAD-Austauschmanifest \(Features, Eintrag 2\)/],
    [(m) => (m.features[1].position = [10, 5, 0]), /2D-Punkt/],
    [(m) => (m.features[1].position = [10, '5']), /2D-Punkt/],
    [(m) => (m.features[1].position = [10, NaN]), /2D-Punkt/],
    [(m) => (m.features[0].profile = []), /erfordert einen Kreis oder mindestens drei Linien/],
    [(m) => (m.features[0].profile = ['bottom', 'right']), /erfordert einen Kreis oder mindestens drei Linien/],
    [(m) => (m.features[0].profile = 'bottom'), /erfordert einen Kreis oder mindestens drei Linien/],
    [(m) => (m.features[0].profile = null), /erfordert einen Kreis oder mindestens drei Linien/],
    [(m) => m.features[0].profile.pop(), /ist nicht geschlossen/],
    [(m) => (m.features[0].profile = ['left', 'top', 'right', 'bottom']), /ist nicht geschlossen/],
    [(m) => (m.features[0].profile = ['bottom', 'right', 'top', 'missing']), /Unbekannte Profilkurve/],
    [(m) => (m.features[0].profile = ['bottom', 'bottom', 'top', 'left']), /Doppelte Profilkurve/],
    [(m) => (m.features[0].profile = ['bottom', 'right', 'top', 'spare-circle']), /erfordert Linien/],
    [(m) => (m.features[0].profile = ['bottom']), /mit einem Eintrag erfordert einen Kreis/],
    [(m) => (m.features[0].profile = [42]), /Profilkurvenkennung/],
    [(m) => delete m.features[0].profile[1], /Profilkurvenkennung/],
    [(m) => (m.features[0].profile = Array(6).fill('bottom')), /mehr Eintr.ge als vorhandene Skizzenkurven/],
  ];
  for (const [change, error] of cases) {
    const input = featureManifest();
    change(input);
    assert.throws(() => validateCadExchangeManifest(input), error);
  }
});

test('Circle profiles, rotated loops and prepared parameters stay valid', () => {
  const circleProfile = featureManifest();
  circleProfile.features[0].profile = ['spare-circle'];
  assert.deepEqual(validateCadExchangeManifest(circleProfile).features[0].profile, ['spare-circle']);

  const rotated = featureManifest();
  rotated.features[0].profile = ['right', 'top', 'left', 'bottom'];
  assert.deepEqual(validateCadExchangeManifest(rotated).features[0].profile, ['right', 'top', 'left', 'bottom']);

  const reversed = featureManifest();
  reversed.sketches[0].curves.push(
    { id: 'bottom-reversed', type: 'line', start: [20, 0], end: [0, 0] },
    { id: 'right-reversed', type: 'line', start: [20, 10], end: [20, 0] },
    { id: 'top-reversed', type: 'line', start: [0, 10], end: [20, 10] },
    { id: 'left-reversed', type: 'line', start: [0, 0], end: [0, 10] },
  );
  reversed.features[0].profile = ['left-reversed', 'top-reversed', 'right-reversed', 'bottom-reversed'];
  assert.deepEqual(validateCadExchangeManifest(reversed).features[0].profile, reversed.features[0].profile);

  const prepared = featureManifest();
  prepared.parameters.push({ id: 'plate-width', name: 'Plattenbreite', value: 20 });
  assert.equal(validateCadExchangeManifest(prepared).parameters.length, 3);

  const separateNamespace = featureManifest();
  separateNamespace.parameters[1].id = 'bottom';
  separateNamespace.features[1].diameterParameterId = 'bottom';
  const namespaced = validateCadExchangeManifest(separateNamespace);
  assert.equal(namespaced.features[0].profile[0], 'bottom');
  assert.equal(namespaced.features[1].diameterParameterId, 'bottom');

  const caseDifferent = featureManifest();
  caseDifferent.parameters[1].id = 'Bore-Diameter';
  caseDifferent.features[1].diameterParameterId = 'Bore-Diameter';
  assert.equal(validateCadExchangeManifest(caseDifferent).parameters[1].id, 'Bore-Diameter');
  const caseDuplicateFeature = featureManifest();
  caseDuplicateFeature.features[1].id = 'Bore';
  assert.equal(validateCadExchangeManifest(caseDuplicateFeature).features[1].id, 'Bore');

  const sharedDiameter = featureManifest();
  sharedDiameter.features.push({
    ...structuredClone(sharedDiameter.features[1]),
    id: 'bore-2',
    position: [-5, -5],
  });
  assert.equal(validateCadExchangeManifest(sharedDiameter).features.length, 3);
});

test('Optional joints bind fixed, revolute and prismatic connections to occurrences', () => {
  const input = jointManifest(),
    validated = validateCadExchangeManifest(input);
  assert.deepEqual(validated, input);
  assert.deepEqual(
    validated.joints.map(({ id, kind, parentOccurrenceId, childOccurrenceId }) => [
      id,
      kind,
      parentOccurrenceId,
      childOccurrenceId,
    ]),
    [
      ['hinge', 'revolute', 'left', 'right'],
      ['slide', 'prismatic', 'right', 'spare'],
      ['seat', 'fixed', 'left', 'base'],
    ],
  );
  assert.deepEqual(validated.joints[0].parentFrame, { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] });
  assert.deepEqual(validated.joints[0].childFrame, { origin: [0, 0, 0], xAxis: [0, 1, 0], yAxis: [-1, 0, 0] });
  assert.deepEqual(validated.joints[0].limits, { min: -Math.PI / 2, max: Math.PI / 2 });
  assert.deepEqual(validated.joints[1].limits, { min: 0, max: 40 });
  assert.equal(Object.hasOwn(validated.joints[2], 'limits'), false);

  assert.notEqual(validated.joints[0], input.joints[0]);
  assert.notEqual(validated.joints[0].parentFrame, input.joints[0].parentFrame);
  assert.notEqual(validated.joints[0].parentFrame.origin, input.joints[0].parentFrame.origin);
  assert.notEqual(validated.joints[0].limits, input.joints[0].limits);
  input.joints[0].name = 'Anders';
  input.joints[0].parentFrame.origin[0] = 99;
  input.joints[0].limits.max = 99;
  input.joints[1].childOccurrenceId = 'left';
  input.joints.pop();
  assert.equal(validated.joints[0].name, 'Drehgelenk');
  assert.deepEqual(validated.joints[0].parentFrame.origin, [0, 0, 0]);
  assert.equal(validated.joints[0].limits.max, Math.PI / 2);
  assert.equal(validated.joints[1].childOccurrenceId, 'spare');
  assert.equal(validated.joints.length, 3);

  const combined = jointManifest();
  combined.sketches = [sketch('outline-left')];
  combined.parameters = [{ id: 'plate-thickness', name: 'Plattenstärke', value: 8 }];
  combined.features = [];
  const full = validateCadExchangeManifest(combined);
  assert.deepEqual(full, combined);
  assert.equal(full.joints.length, 3);
  assert.equal(full.sketches.length, 1);
});

test('Joints stay optional, keep the F4 manifest shape and accept an empty list', () => {
  const legacy = manifest(),
    validated = validateCadExchangeManifest(legacy);
  assert.equal(Object.hasOwn(validated, 'joints'), false);
  assert.deepEqual(validated, legacy);
  assert.deepEqual(validateCadExchangeManifest({ ...manifest(), joints: [] }), { ...manifest(), joints: [] });
  assert.deepEqual(validateCadExchangeManifest(featureManifest()), featureManifest());
});

test('Joint IDs and occurrence references survive renames, reordering and limit edits', () => {
  const base = validateCadExchangeManifest(jointManifest()),
    edited = jointManifest();
  edited.occurrences.reverse();
  edited.occurrences[0].name = 'Grundplatte';
  edited.joints[0].name = 'Klappgelenk';
  edited.joints[0].limits = { min: -Math.PI, max: Math.PI };
  edited.joints[2].parentFrame = { origin: [1, 2, 3], xAxis: [0, 0, 1], yAxis: [0, 1, 0] };
  const changed = validateCadExchangeManifest(edited);
  assert.deepEqual(
    changed.joints.map(({ id }) => id),
    ['hinge', 'slide', 'seat'],
  );
  assert.deepEqual(
    changed.joints.map(({ parentOccurrenceId, childOccurrenceId }) => [parentOccurrenceId, childOccurrenceId]),
    base.joints.map(({ parentOccurrenceId, childOccurrenceId }) => [parentOccurrenceId, childOccurrenceId]),
  );
  assert.equal(changed.joints[0].name, 'Klappgelenk');
  assert.deepEqual(changed.joints[0].limits, { min: -Math.PI, max: Math.PI });

  const cases = [
    [(m) => (m.joints = {}), /Gelenke im CAD-Austauschmanifest erfordern eine Liste/],
    [(m) => (m.joints[0] = null), /Nicht unterstützte Gelenkart/],
    [(m) => (m.joints[0].kind = 'cylindrical'), /Nicht unterstützte Gelenkart/],
    [(m) => delete m.joints[0].kind, /Nicht unterstützte Gelenkart/],
    [(m) => (m.joints[0].value = 0), /Felder im CAD-Austauschmanifest \(Gelenke, Eintrag 1\)/],
    [(m) => delete m.joints[0].limits, /Felder im CAD-Austauschmanifest \(Gelenke, Eintrag 1\)/],
    [(m) => delete m.joints[0].name, /Felder im CAD-Austauschmanifest \(Gelenke, Eintrag 1\)/],
    [(m) => (m.joints[2].limits = { min: -1, max: 1 }), /Felder im CAD-Austauschmanifest \(Gelenke, Eintrag 3\)/],
    [(m) => (m.joints[2].axis = [0, 0, 1]), /Felder im CAD-Austauschmanifest \(Gelenke, Eintrag 3\)/],
    [(m) => (m.joints[0].id = 'hinge 1'), /Gelenkkennung/],
    [(m) => (m.joints[1].id = m.joints[0].id), /Doppelte Gelenkkennung/],
    [(m) => (m.joints[0].name = ' '), /Gelenkname/],
    [(m) => (m.joints[0].name = 'A'.repeat(201)), /Gelenkname/],
    [(m) => (m.joints[0].name = 'Gelenk\u0007'), /Gelenkname/],
    [(m) => (m.joints[0].parentOccurrenceId = 'missing'), /Unbekanntes Elternvorkommen/],
    [(m) => (m.joints[0].childOccurrenceId = 'bearing-a'), /Unbekanntes Kindvorkommen/],
    [(m) => (m.joints[0].childOccurrenceId = m.joints[0].parentOccurrenceId), /zwei verschiedene Vorkommen/],
    [(m) => (m.joints[0].parentFrame = null), /Felder im CAD-Austauschmanifest \(Elternrahmen/],
    [(m) => delete m.joints[1].childFrame.yAxis, /Felder im CAD-Austauschmanifest \(Kindrahmen/],
    [(m) => (m.joints[0].parentFrame.zAxis = [0, 0, 1]), /Felder im CAD-Austauschmanifest \(Elternrahmen/],
    [(m) => (m.joints[0].parentFrame.origin = [0, 0]), /3D-Vektor/],
    [(m) => (m.joints[0].parentFrame.origin = [0, 0, Infinity]), /3D-Vektor/],
    [(m) => (m.joints[0].parentFrame.origin = [0, 0, NaN]), /3D-Vektor/],
    [(m) => (m.joints[0].childFrame.xAxis = [2, 0, 0]), /Einheitsachsen/],
    [(m) => (m.joints[0].childFrame.yAxis = [0, 0, 0]), /Einheitsachsen/],
    [(m) => (m.joints[0].childFrame.yAxis = [0, 1, 0]), /senkrechte Achsen/],
    [(m) => (m.joints[1].limits = null), /Felder im CAD-Austauschmanifest \(Grenzen/],
    [(m) => (m.joints[1].limits.value = 0), /Felder im CAD-Austauschmanifest \(Grenzen/],
    [(m) => (m.joints[1].limits.min = '0'), /endliche Grenzen/],
    [(m) => (m.joints[1].limits.max = Infinity), /endliche Grenzen/],
    [(m) => (m.joints[0].limits = { min: 1, max: -1 }), /geordnete Grenzen/],
    [(m) => (m.joints[0].limits.max = 700), /Bewegungsbereich/],
    [(m) => (m.joints[1].limits.min = -100001), /Bewegungsbereich/],
    [
      (m) =>
        (m.joints = Array.from({ length: 2000 }, (_, index) => ({ ...structuredClone(m.joints[2]), id: 'j' + index }))),
      /höchstens 1999/,
    ],
    [
      (m) =>
        (m.joints = Array.from({ length: 257 }, (_, index) => ({ ...structuredClone(m.joints[0]), id: 'j' + index }))),
      /höchstens 256/,
    ],
  ];
  for (const [change, error] of cases) {
    const input = jointManifest();
    change(input);
    assert.throws(() => validateCadExchangeManifest(input), error);
  }
});

test('Joint frames accept every right-handed basis and the full motion ranges', () => {
  function frame(origin, xAxis, yAxis) {
    const input = jointManifest();
    input.joints[0].parentFrame = { origin, xAxis, yAxis };
    input.joints[0].childFrame = { origin, xAxis, yAxis };
    return validateCadExchangeManifest(input).joints[0];
  }
  // z = xAxis × yAxis: +Z, +X, +Y and -X bases are all right-handed.
  assert.deepEqual(frame([0, 0, 0], [1, 0, 0], [0, 1, 0]).parentFrame.xAxis, [1, 0, 0]);
  assert.deepEqual(frame([0, 0, 0], [0, 0, 1], [1, 0, 0]).parentFrame.yAxis, [1, 0, 0]);
  assert.deepEqual(frame([0, 0, 0], [0, 1, 0], [0, 0, 1]).parentFrame.xAxis, [0, 1, 0]);
  assert.deepEqual(frame([0, 0, 0], [0, 0, -1], [0, 1, 0]).parentFrame.xAxis, [0, 0, -1]);
  assert.deepEqual(
    frame([1e6, -1e6, 2.5e-3], [Math.SQRT1_2, Math.SQRT1_2, 0], [0, 0, 1]).parentFrame.origin,
    [1e6, -1e6, 2.5e-3],
  );

  const widest = jointManifest();
  widest.joints[0].limits = { min: -200 * Math.PI, max: 200 * Math.PI };
  widest.joints[1].limits = { min: -100000, max: 100000 };
  assert.deepEqual(validateCadExchangeManifest(widest).joints[1].limits, { min: -100000, max: 100000 });

  const locked = jointManifest();
  locked.joints[1].limits = { min: 12, max: 12 };
  assert.deepEqual(validateCadExchangeManifest(locked).joints[1].limits, { min: 12, max: 12 });

  const several = jointManifest();
  several.joints.push({
    ...structuredClone(several.joints[1]),
    id: 'slide-2',
    parentOccurrenceId: 'left',
  });
  assert.deepEqual(
    validateCadExchangeManifest(several).joints.map(({ id }) => id),
    ['hinge', 'slide', 'seat', 'slide-2'],
  );
});

test('The v1 archive has exactly a UTF-8 manifest and the unchanged STEP bytes', async () => {
  const expected = packageManifest(),
    input = structuredClone(expected),
    archive = await createCadExchangeArchive(input, packageStepBytes);
  // The archive owns its records; later caller edits cannot reach the ZIP.
  input.occurrences[0].name = 'Geändert';
  input.step.sha256 = '1'.repeat(64);

  const entries = unzipSync(archive);
  assert.deepEqual(Object.keys(entries).sort(), ['geometry.step', 'manifest.json']);
  assert.deepEqual(entries['geometry.step'], packageStepBytes);

  const manifestEntry = strFromU8(entries['manifest.json']),
    stored = JSON.parse(manifestEntry);
  assert.deepEqual(stored, expected);
  assert.equal(stored.step.sha256, createHash('sha256').update(entries['geometry.step']).digest('hex'));
  assert.equal(manifestEntry.endsWith('\n'), true);
  // A geometry-only package keeps the geometry-only manifest shape.
  for (const section of ['sketches', 'parameters', 'features', 'joints'])
    assert.equal(Object.hasOwn(stored, section), false);
});

test('The archive writer binds optional sketches, parameters, features and joints', async () => {
  const detail = featureManifest(),
    expected = packageManifest({
      ...jointManifest(),
      sketches: detail.sketches,
      parameters: detail.parameters,
      features: detail.features,
    }),
    entries = unzipSync(await createCadExchangeArchive(expected, packageStepBytes)),
    stored = JSON.parse(strFromU8(entries['manifest.json']));
  assert.deepEqual(stored, expected);
  assert.equal(stored.step.sha256, createHash('sha256').update(entries['geometry.step']).digest('hex'));
  assert.deepEqual(
    stored.sketches.map(({ id }) => id),
    ['outline'],
  );
  assert.deepEqual(
    stored.parameters.map(({ id }) => id),
    ['plate-thickness', 'bore-diameter'],
  );
  assert.deepEqual(
    stored.features.map(({ id }) => id),
    ['plate-body', 'bore'],
  );
  assert.deepEqual(
    stored.joints.map(({ id, kind, parentOccurrenceId, childOccurrenceId }) => [
      id,
      kind,
      parentOccurrenceId,
      childOccurrenceId,
    ]),
    [
      ['hinge', 'revolute', 'left', 'right'],
      ['slide', 'prismatic', 'right', 'spare'],
      ['seat', 'fixed', 'left', 'base'],
    ],
  );
  assert.deepEqual(stored.joints[0].limits, { min: -Math.PI / 2, max: Math.PI / 2 });
});

test('The archive writer rejects invalid references and a mismatched digest', async () => {
  const document = packageManifest(jointManifest());

  const missingChild = structuredClone(document);
  missingChild.joints[0].childOccurrenceId = 'missing';
  await assert.rejects(createCadExchangeArchive(missingChild, packageStepBytes), /Unbekanntes Kindvorkommen/);

  const missingDefinition = structuredClone(document);
  missingDefinition.sketches = [sketch('outline')];
  missingDefinition.sketches[0].definitionId = 'missing';
  await assert.rejects(
    createCadExchangeArchive(missingDefinition, packageStepBytes),
    /Unbekannte Definition für CAD-Austauschskizze/,
  );

  const duplicatedJoint = structuredClone(document);
  duplicatedJoint.joints[1].id = duplicatedJoint.joints[0].id;
  await assert.rejects(createCadExchangeArchive(duplicatedJoint, packageStepBytes), /Doppelte Gelenkkennung/);

  await assert.rejects(createCadExchangeArchive(document, new TextEncoder().encode('other STEP bytes')), /SHA-256/);
  await assert.rejects(createCadExchangeArchive(document, new Uint8Array()), /STEP-Geometrie/);

  // Optional sections fail before the costly STEP export or any archive.
  await assert.rejects(
    exportCadExchangePackage(null, catalog, [], null, { joint: [] }),
    /Unbekannter optionaler Bereich/,
  );
  await assert.rejects(exportCadExchangePackage(null, catalog, [], null, []), /Optionale CAD-Austauschdaten/);
});

test('The package reader rejects invalid archives, missing entries and unexpected names', async () => {
  const encoder = new TextEncoder();
  await assert.rejects(importCadExchangePackage(null, new Uint8Array()), /fehlt oder ist leer/);
  await assert.rejects(importCadExchangePackage(null, 'kein Paket'), /fehlt oder ist leer/);
  await assert.rejects(importCadExchangePackage(null, encoder.encode('kein ZIP-Archiv')), /kein gültiges ZIP-Archiv/);
  const archive = await createCadExchangeArchive(packageManifest(), packageStepBytes);
  await assert.rejects(importCadExchangePackage(null, archive.slice(0, 100)), /kein gültiges ZIP-Archiv/);

  await assert.rejects(importCadExchangePackage(null, zipSync({})), /Manifest fehlt/);
  await assert.rejects(
    importCadExchangePackage(null, zipSync({ 'manifest.json': manifestBytesOf(packageManifest()) })),
    /STEP-Geometrie fehlt/,
  );
  await assert.rejects(
    importCadExchangePackage(null, zipSync({ 'geometry.step': packageStepBytes })),
    /Manifest fehlt/,
  );
  await assert.rejects(
    importCadExchangePackage(
      null,
      syntheticArchive(manifestBytesOf(packageManifest()), packageStepBytes, { 'notes.txt': strToU8('x') }),
    ),
    /Unbekannter Eintrag im CAD-Austauschpaket \(notes.txt\)/,
  );
  await assert.rejects(
    importCadExchangePackage(
      null,
      syntheticArchive(manifestBytesOf(packageManifest()), packageStepBytes, { 'unterordner/': new Uint8Array() }),
    ),
    /Ordner sind im CAD-Austauschpaket nicht zulässig/,
  );
  await assert.rejects(
    importCadExchangePackage(null, replaceEqualLengthBytes(archive, 'geometry.step', 'manifest.json')),
    /Doppelter Eintrag im CAD-Austauschpaket \(manifest.json\)/,
  );
  await assert.rejects(
    importCadExchangePackage(null, syntheticArchive(new Uint8Array(), packageStepBytes)),
    /Das Manifest im CAD-Austauschpaket ist leer/,
  );
  await assert.rejects(
    importCadExchangePackage(null, syntheticArchive(manifestBytesOf(packageManifest()), new Uint8Array())),
    /Die STEP-Geometrie im CAD-Austauschpaket ist leer/,
  );
});

test('The package reader bounds the archive and the actually inflated entry sizes', async () => {
  // ZIP framing has its own allowance; the payload budget is not reduced by it.
  assert.equal(
    CAD_EXCHANGE_PACKAGE_LIMITS.expandedBytes,
    CAD_EXCHANGE_PACKAGE_LIMITS.manifestBytes + CAD_EXCHANGE_PACKAGE_LIMITS.stepBytes,
  );
  assert.equal(
    CAD_EXCHANGE_PACKAGE_LIMITS.archiveBytes,
    CAD_EXCHANGE_PACKAGE_LIMITS.expandedBytes + CAD_EXCHANGE_PACKAGE_LIMITS.zipOverheadBytes,
  );
  assert.ok(CAD_EXCHANGE_PACKAGE_LIMITS.zipOverheadBytes > 0);
  // Writer and reader share one contract module; the reader re-exports it.
  assert.deepEqual(READER_CAD_EXCHANGE_PACKAGE_LIMITS, CAD_EXCHANGE_PACKAGE_LIMITS);
  assert.equal(CAD_EXCHANGE_PACKAGE_LIMITS.manifestBytes, 4 * 1024 * 1024);
  assert.equal(CAD_EXCHANGE_PACKAGE_LIMITS.stepBytes, 128 * 1024 * 1024);

  await assert.rejects(
    importCadExchangePackage(null, new Uint8Array(CAD_EXCHANGE_PACKAGE_LIMITS.archiveBytes + 1)),
    /Das CAD-Austauschpaket überschreitet 132 MB/,
  );

  const oversizedManifest = syntheticArchive(
    new Uint8Array(CAD_EXCHANGE_PACKAGE_LIMITS.manifestBytes + 1),
    packageStepBytes,
  );
  await assert.rejects(
    importCadExchangePackage(null, oversizedManifest),
    /Das Manifest im CAD-Austauschpaket überschreitet 4 MB/,
  );

  const oversizedGeometry = syntheticArchive(
    manifestBytesOf(packageManifest()),
    new Uint8Array(CAD_EXCHANGE_PACKAGE_LIMITS.stepBytes + 1),
  );
  await assert.rejects(
    importCadExchangePackage(null, oversizedGeometry),
    /Die STEP-Geometrie im CAD-Austauschpaket überschreitet 128 MB/,
  );
});

test('The archive writer refuses oversized manifests and STEP payloads before writing', async () => {
  // Valid apart from its size: the validator accepts this manifest, only its
  // stored UTF-8 JSON exceeds the 4 MiB limit the reader enforces.
  const curves = Array.from({ length: 60000 }, (_, index) => ({
      id: 'c' + index,
      type: 'circle',
      center: [index % 100, index % 50],
      diameter: 6,
    })),
    oversized = packageManifest();
  oversized.sketches = [
    {
      id: 'oversized-outline',
      definitionId: 'bearing-a',
      plane: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
      curves,
    },
  ];
  const validated = validateCadExchangeManifest(oversized);
  assert.equal(validated.sketches[0].curves.length, 60000);
  assert.ok(
    strToU8(JSON.stringify(validated, null, 2)).length > CAD_EXCHANGE_PACKAGE_LIMITS.manifestBytes,
    'Testmanifest muss die Manifestgrenze überschreiten',
  );
  await assert.rejects(
    createCadExchangeArchive(oversized, packageStepBytes),
    /Das Manifest im CAD-Austauschpaket überschreitet 4 MB\. Das CAD-Austauschpaket wird nicht geschrieben\./,
  );

  const oversizedStep = new Uint8Array(CAD_EXCHANGE_PACKAGE_LIMITS.stepBytes + 1);
  await assert.rejects(
    createCadExchangeArchive(packageManifest(manifest(), oversizedStep), oversizedStep),
    /Die STEP-Geometrie im CAD-Austauschpaket überschreitet 128 MB\. Das CAD-Austauschpaket wird nicht geschrieben\./,
  );

  // The same contract leaves an ordinary F6 package writable.
  const archive = await createCadExchangeArchive(packageManifest(), packageStepBytes);
  assert.ok(archive.length <= CAD_EXCHANGE_PACKAGE_LIMITS.archiveBytes);
});

test('Entry-level ZIP64 data without a ZIP64 end record is a named format problem', async () => {
  await assert.rejects(
    importCadExchangePackage(null, zip64EntryArchiveWithoutEndRecord(packageManifest())),
    (error) => {
      assert.match(error.message, /ZIP64-Angaben ohne ZIP64-Endsatz/);
      assert.match(error.message, /ZIP64-Format wird nicht unterstützt/);
      // The 0xffffffff placeholders must not surface as a size complaint.
      assert.doesNotMatch(error.message, /überschreitet/);
      return true;
    },
  );
});

test('The package reader verifies both ZIP CRCs and the declared entry lengths', async () => {
  const stored = storedPackageArchive(packageManifest());
  await assert.rejects(
    importCadExchangePackage(null, corruptFirstEntryBytes(stored, 'formnaro-cad-exchange')),
    /ZIP-Prüfsumme von manifest\.json stimmt nicht/,
  );
  await assert.rejects(
    importCadExchangePackage(null, corruptFirstEntryBytes(stored, 'ISO-10303-21')),
    /ZIP-Prüfsumme von geometry\.step stimmt nicht/,
  );
  await assert.rejects(
    importCadExchangePackage(null, patchCentralUncompressedSize(stored, 'manifest.json', 1)),
    /entpackte Länge von manifest\.json stimmt nicht/,
  );
  await assert.rejects(
    importCadExchangePackage(null, patchCentralUncompressedSize(stored, 'geometry.step', 1)),
    /entpackte Länge von geometry\.step stimmt nicht/,
  );
});

test('The package reader decodes a strict UTF-8 manifest and applies the v1 validator', async () => {
  const valid = packageManifest(),
    cases = [
      [new Uint8Array([0xff, 0x7b]), /nicht gültig UTF-8-kodiert/],
      [strToU8('\ufeff' + JSON.stringify(valid)), /Byte-Order-Markierung/],
      [strToU8('{'), /kein gültiges JSON/],
      [manifestBytesOf({ ...valid, format: 'fnpack' }), /Unbekanntes CAD-Austauschformat/],
      [manifestBytesOf({ ...valid, version: 3 }), /Nicht unterstützte CAD-Austauschversion/],
      [
        manifestBytesOf({ ...valid, units: { length: 'in', angle: 'rad' } }),
        /Nicht unterstützte CAD-Austauscheinheiten/,
      ],
      [manifestBytesOf({ ...valid, occurrences: [] }), /Vorkommen im CAD-Austauschmanifest erfordern 1 bis 2000/],
    ];
  for (const [manifestBytes, error] of cases)
    await assert.rejects(importCadExchangePackage(null, syntheticArchive(manifestBytes)), error);
});

test('The package reader checks the digest and the STEP format before the native reader', async () => {
  const encoder = new TextEncoder(),
    otherStep = encoder.encode('ISO-10303-21;\nHEADER;\nENDSEC;\n\nEND-ISO-10303-21;\n'),
    wrongDigest = packageManifest();
  assert.notEqual(wrongDigest.step.sha256, createHash('sha256').update(otherStep).digest('hex'));
  await assert.rejects(
    importCadExchangePackage(null, syntheticArchive(manifestBytesOf(wrongDigest), otherStep)),
    /stimmt nicht mit der SHA-256-Prüfsumme/,
  );

  const notStep = encoder.encode('PK\u0003\u0004keine STEP-Datei');
  await assert.rejects(
    importCadExchangePackage(null, syntheticArchive(manifestBytesOf(packageManifest(manifest(), notStep)), notStep)),
    /keine STEP-Datei im unterstützten Textformat/,
  );
});

test('A real F6 archive yields the validated manifest and a placed preview tree', async () => {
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

    // Joint endpoints bind transitively through the occurrence aliases in STEP.
    const hinge = {
        id: 'hinge',
        name: 'Drehgelenk',
        kind: 'revolute',
        parentOccurrenceId: 'left',
        childOccurrenceId: 'right',
        parentFrame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
        childFrame: { origin: [0, 0, 0], xAxis: [0, 1, 0], yAxis: [-1, 0, 0] },
        limits: { min: -Math.PI, max: Math.PI },
      },
      jointed = await importCadExchangeStep(oc, { ...document, joints: [hinge] }, stepBytes);
    assert.equal(jointed[0].children[1].occurrenceId, 'spare');
    await assert.rejects(
      importCadExchangeStep(oc, { ...document, joints: [{ ...hinge, childOccurrenceId: 'missing' }] }, stepBytes),
      /Unbekanntes Kindvorkommen/,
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

    // F6: the archive writer packs the validated optional sections together
    // with the exact STEP bytes its manifest describes.
    const optionalSections = {
        sketches: [closedSketch('outline')],
        parameters: [
          { id: 'plate-thickness', name: 'Plattenstärke', value: 8 },
          { id: 'bore-diameter', name: 'Bohrungsdurchmesser', value: 6 },
        ],
        features: [
          {
            id: 'plate-body',
            definitionId: 'bearing-a',
            type: 'extrude',
            sketchId: 'outline',
            profile: ['bottom', 'right', 'top', 'left'],
            lengthParameterId: 'plate-thickness',
          },
          {
            id: 'bore',
            definitionId: 'bearing-a',
            type: 'hole',
            sketchId: 'outline',
            position: [10, 5],
            diameterParameterId: 'bore-diameter',
            extent: 'through',
          },
        ],
        joints: [hinge],
      },
      archive = await exportCadExchangePackage(oc, catalog, parts, assemblyTree, optionalSections),
      archiveEntries = unzipSync(archive),
      archiveGeometry = archiveEntries['geometry.step'],
      archiveManifest = JSON.parse(strFromU8(archiveEntries['manifest.json']));
    assert.deepEqual(Object.keys(archiveEntries).sort(), ['geometry.step', 'manifest.json']);
    assert.equal(archiveManifest.step.sha256, createHash('sha256').update(archiveGeometry).digest('hex'));
    assert.deepEqual(archiveManifest.sketches, optionalSections.sketches);
    assert.deepEqual(archiveManifest.parameters, optionalSections.parameters);
    assert.deepEqual(archiveManifest.features, optionalSections.features);
    assert.deepEqual(archiveManifest.joints, optionalSections.joints);
    assert.deepEqual(
      archiveManifest.occurrences.map(({ id }) => id),
      ['left', 'right', 'spare'],
    );
    // The archived bytes are still the native STEP payload: importing them
    // binds the same occurrences and the hinge endpoints.
    const [archiveRoot] = await importCadExchangeStep(oc, archiveManifest, archiveGeometry),
      [archiveDrive, archiveSpare] = archiveRoot.children,
      [archiveLeft, archiveRight] = archiveDrive.children;
    assert.deepEqual(
      [archiveLeft, archiveRight, archiveSpare].map(({ occurrenceId }) => occurrenceId),
      ['left', 'right', 'spare'],
    );
    assert.equal(archiveSpare.name, 'Lager');

    // F7: the package reader returns the validated manifest and the same
    // placed tree. Identical display names keep separate occurrence IDs and
    // keep their own world placements.
    const {
        manifest: previewManifest,
        tree: [previewRoot],
      } = await importCadExchangePackage(oc, archive),
      [previewDrive, previewSpare] = previewRoot.children,
      [previewLeft, previewRight] = previewDrive.children;
    assert.deepEqual(previewManifest, archiveManifest);
    assert.equal(previewRoot.name, 'Baugruppe');
    assert.equal(previewDrive.name, 'Antrieb');
    assert.deepEqual(
      [previewLeft, previewRight, previewSpare].map(({ occurrenceId, name, definitionId, definitionName }) => [
        occurrenceId,
        name,
        definitionId,
        definitionName,
      ]),
      [
        ['left', 'Lager', 'bearing-a', 'Läger'],
        ['right', 'Lager', 'bearing-a', 'Läger'],
        ['spare', 'Lager', 'bearing-b', 'Läger'],
      ],
    );
    assert.deepEqual(
      [previewLeft, previewRight, previewSpare].map(({ worldTransform }) => worldTransform[12]),
      [0, 30, 0],
    );
    assert.ok(previewLeft.brep?.data && previewRight.brep?.data && previewSpare.brep?.data);
    assert.deepEqual(previewLeft.brep.data, previewRight.brep.data);

    // Without optional data the same writer produces a geometry-only package.
    const plainArchive = await exportCadExchangePackage(oc, catalog, parts, assemblyTree),
      plainEntries = unzipSync(plainArchive),
      plainManifest = JSON.parse(strFromU8(plainEntries['manifest.json']));
    assert.deepEqual(Object.keys(plainEntries).sort(), ['geometry.step', 'manifest.json']);
    assert.equal(plainManifest.step.sha256, createHash('sha256').update(plainEntries['geometry.step']).digest('hex'));
    for (const section of ['sketches', 'parameters', 'features', 'joints'])
      assert.equal(Object.hasOwn(plainManifest, section), false);
    const [plainRoot] = await importCadExchangeStep(oc, plainManifest, plainEntries['geometry.step']);
    assert.deepEqual(
      [plainRoot.children[0].children[0], plainRoot.children[0].children[1], plainRoot.children[1]].map(
        ({ occurrenceId }) => occurrenceId,
      ),
      ['left', 'right', 'spare'],
    );
    const {
      manifest: plainPreviewManifest,
      tree: [plainPreviewRoot],
      report: plainPreviewReport,
    } = await importCadExchangePackage(oc, plainArchive);
    assert.deepEqual(plainPreviewManifest, plainManifest);
    for (const section of ['sketches', 'parameters', 'features', 'joints'])
      assert.equal(Object.hasOwn(plainPreviewManifest, section), false);
    // A geometry-only package reports every leaf as pure STEP geometry.
    assert.deepEqual(
      plainPreviewReport.parts.map(({ occurrenceId, status }) => [occurrenceId, status]),
      [
        ['left', 'step-geometry'],
        ['right', 'step-geometry'],
        ['spare', 'step-geometry'],
      ],
    );
    assert.deepEqual(
      plainPreviewReport.parts.map(({ sketches, features, joints }) => [
        sketches.length,
        features.length,
        joints.length,
      ]),
      [
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ],
    );
    assert.deepEqual(
      [
        plainPreviewRoot.children[0].children[0],
        plainPreviewRoot.children[0].children[1],
        plainPreviewRoot.children[1],
      ].map(({ occurrenceId }) => occurrenceId),
      ['left', 'right', 'spare'],
    );

    // Contradictory STEP aliases and manifest/STEP disagreements are rejected
    // through the package reader as well.
    const contradictoryStep = new TextEncoder().encode(
        new TextDecoder().decode(archiveGeometry).replaceAll('FORMNARO-O-right', 'FORMNARO-O-left'),
      ),
      contradictoryManifest = structuredClone(archiveManifest);
    contradictoryManifest.step.sha256 = createHash('sha256').update(contradictoryStep).digest('hex');
    await assert.rejects(
      importCadExchangePackage(oc, await createCadExchangeArchive(contradictoryManifest, contradictoryStep)),
      /Unbekanntes STEP-Vorkommen/,
    );

    const conflicting = structuredClone(archiveManifest);
    conflicting.occurrences[0].definitionId = 'bearing-b';
    await assert.rejects(
      importCadExchangePackage(oc, await createCadExchangeArchive(conflicting, archiveGeometry)),
      /widersprüchliche STEP-Definition/,
    );

    const missingOccurrence = structuredClone(archiveManifest);
    missingOccurrence.occurrences.push({ id: 'missing', name: 'Lager', definitionId: 'bearing-a' });
    await assert.rejects(
      importCadExchangePackage(oc, await createCadExchangeArchive(missingOccurrence, archiveGeometry)),
      /fehlt in der STEP-Geometrie/,
    );
  } finally {
    shape.delete();
  }
});

test('A real F6 package reports one row per STEP leaf with shared and separate definitions', async () => {
  const reportCatalog = {
      definitions: [
        { id: 'bearing-a', name: 'Läger' },
        { id: 'bearing-b', name: 'Läger' },
        { id: 'carrier-c', name: 'Träger' },
      ],
      occurrences: [
        { id: 'left', definitionId: 'bearing-a', name: 'Lager' },
        { id: 'right', definitionId: 'bearing-a', name: 'Lager' },
        { id: 'spare', definitionId: 'bearing-b', name: 'Lager' },
        { id: 'plain', definitionId: 'carrier-c', name: 'Lager' },
      ],
    },
    // bearing-b carries only a sketch, carrier-c neither a sketch nor a feature.
    seatSketch = { ...closedSketch('seat-outline'), definitionId: 'bearing-b' },
    sections = {
      sketches: [closedSketch('outline'), seatSketch],
      parameters: [
        { id: 'plate-thickness', name: 'Plattenstärke', value: 8 },
        { id: 'bore-diameter', name: 'Bohrungsdurchmesser', value: 6 },
        { id: 'plate-width', name: 'Plattenbreite', value: 20 },
      ],
      features: [
        {
          id: 'plate-body',
          definitionId: 'bearing-a',
          type: 'extrude',
          sketchId: 'outline',
          profile: ['bottom', 'right', 'top', 'left'],
          lengthParameterId: 'plate-thickness',
        },
        {
          id: 'bore',
          definitionId: 'bearing-a',
          type: 'hole',
          sketchId: 'outline',
          position: [10, 5],
          diameterParameterId: 'bore-diameter',
          extent: 'through',
        },
      ],
      joints: [
        {
          id: 'hinge',
          name: 'Drehgelenk',
          kind: 'revolute',
          parentOccurrenceId: 'left',
          childOccurrenceId: 'right',
          parentFrame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0] },
          childFrame: { origin: [0, 0, 0], xAxis: [0, 1, 0], yAxis: [-1, 0, 0] },
          limits: { min: -Math.PI / 2, max: Math.PI / 2 },
        },
        {
          id: 'slide',
          name: 'Schubgelenk',
          kind: 'prismatic',
          parentOccurrenceId: 'right',
          childOccurrenceId: 'spare',
          parentFrame: { origin: [5, 0, 0], xAxis: [0, 0, 1], yAxis: [1, 0, 0] },
          childFrame: { origin: [0, 0, 0], xAxis: [0, 0, 1], yAxis: [1, 0, 0] },
          limits: { min: 0, max: 40 },
        },
        {
          id: 'seat',
          name: 'Feste Verbindung',
          kind: 'fixed',
          parentOccurrenceId: 'left',
          childOccurrenceId: 'plain',
          parentFrame: { origin: [-2, 1, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1] },
          childFrame: { origin: [2, 1, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1] },
        },
        {
          id: 'lock',
          name: 'Feststellung',
          kind: 'fixed',
          parentOccurrenceId: 'spare',
          childOccurrenceId: 'plain',
          parentFrame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1] },
          childFrame: { origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 0, 1] },
        },
      ],
    },
    oc = await loadCadKernel({ print: () => {}, printErr: () => {} }),
    shape = buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] }),
    parts = [
      { occurrenceId: 'right', shape, placement: { translation: [30, 0, 0] } },
      { occurrenceId: 'spare', shape },
      { occurrenceId: 'left', shape },
      { occurrenceId: 'plain', shape, placement: { translation: [0, 40, 0] } },
    ],
    assemblyTree = {
      name: 'Baugruppe',
      children: [
        { name: 'Antrieb', children: [{ partIndex: 2 }, { partIndex: 0 }] },
        { name: 'Halter', children: [{ partIndex: 1 }, { partIndex: 3 }] },
      ],
    };
  try {
    const archive = await exportCadExchangePackage(oc, reportCatalog, parts, assemblyTree, sections),
      {
        manifest: reportManifest,
        tree: [reportRoot],
        report,
      } = await importCadExchangePackage(oc, archive);
    assert.deepEqual(CAD_EXCHANGE_REPORT_STATUS, {
      STEP_GEOMETRY: 'step-geometry',
      SKETCHES_WITHOUT_FEATURES: 'sketches-without-features',
      CONSTRUCTION_FEATURES: 'construction-features',
    });

    // One row per leaf in exactly the checked STEP tree order. Equal display
    // names stay distinct through occurrenceId; the shared and the separate
    // definitions carry their own definitionId.
    const stepOrder = [];
    (function walk(nodes) {
      for (const node of nodes) node.children ? walk(node.children) : stepOrder.push(node.occurrenceId);
    })(reportRoot.children);
    assert.deepEqual(stepOrder, ['left', 'right', 'spare', 'plain']);
    assert.deepEqual(
      report.parts.map(({ row, occurrenceId }) => [row, occurrenceId]),
      [
        [1, 'left'],
        [2, 'right'],
        [3, 'spare'],
        [4, 'plain'],
      ],
    );
    assert.deepEqual(
      report.parts.map(({ occurrenceId }) => occurrenceId),
      stepOrder,
    );
    assert.equal(new Set(report.parts.map(({ occurrenceId }) => occurrenceId)).size, 4);
    assert.deepEqual(
      report.parts.map(({ name }) => name),
      ['Lager', 'Lager', 'Lager', 'Lager'],
    );
    assert.deepEqual(
      report.parts.map(({ definitionId }) => definitionId),
      ['bearing-a', 'bearing-a', 'bearing-b', 'carrier-c'],
    );
    assert.deepEqual(
      report.parts.map(({ definitionName }) => definitionName),
      ['Läger', 'Läger', 'Läger', 'Träger'],
    );
    assert.equal(report.geometrySource, 'step');
    assert.deepEqual(
      report.parts.map(({ geometrySource, status }) => [geometrySource, status]),
      [
        ['step', 'construction-features'],
        ['step', 'construction-features'],
        ['step', 'sketches-without-features'],
        ['step', 'step-geometry'],
      ],
    );
    assert.equal(report.reconstruction, false);
    // F8 did not examine native editability, so the report must leave it open
    // rather than claim that the parts are or are not natively editable.
    assert.equal(report.nativeEditability, 'not-checked');
    assert.equal(Object.hasOwn(report, 'nativeEditable'), false);

    const [left, right, spare, plain] = report.parts;
    assert.notEqual(left, right);
    assert.deepEqual(left.features, right.features);
    assert.notEqual(left.features[0], right.features[0]);
    assert.deepEqual(left.sketches, [{ id: 'outline', curveCount: 5 }]);
    assert.deepEqual(
      left.features.map(({ id, type, sketchId }) => [id, type, sketchId]),
      [
        ['plate-body', 'extrude', 'outline'],
        ['bore', 'hole', 'outline'],
      ],
    );
    // Only parameters referenced by this definition's features appear, each on
    // its own feature. The prepared but unreferenced plate-width is absent.
    assert.deepEqual(
      left.features.map(({ parameters }) => parameters.map(({ role, id, name, value }) => [role, id, name, value])),
      [[['length', 'plate-thickness', 'Plattenstärke', 8]], [['diameter', 'bore-diameter', 'Bohrungsdurchmesser', 6]]],
    );
    assert.equal(JSON.stringify(report).includes('plate-width'), false);
    assert.equal(JSON.stringify(report).includes('Plattenbreite'), false);

    assert.deepEqual(spare.sketches, [{ id: 'seat-outline', curveCount: 5 }]);
    assert.deepEqual(spare.features, []);
    assert.deepEqual(plain.sketches, []);
    assert.deepEqual(plain.features, []);

    // Joints hang on the exact occurrence rows of their two endpoints, keep
    // their manifest order and never migrate to another instance of the same
    // definition.
    assert.deepEqual(left.joints, [
      { id: 'hinge', name: 'Drehgelenk', kind: 'revolute', role: 'parent' },
      { id: 'seat', name: 'Feste Verbindung', kind: 'fixed', role: 'parent' },
    ]);
    assert.deepEqual(right.joints, [
      { id: 'hinge', name: 'Drehgelenk', kind: 'revolute', role: 'child' },
      { id: 'slide', name: 'Schubgelenk', kind: 'prismatic', role: 'parent' },
    ]);
    assert.deepEqual(spare.joints, [
      { id: 'slide', name: 'Schubgelenk', kind: 'prismatic', role: 'child' },
      { id: 'lock', name: 'Feststellung', kind: 'fixed', role: 'parent' },
    ]);
    assert.deepEqual(plain.joints, [
      { id: 'seat', name: 'Feste Verbindung', kind: 'fixed', role: 'child' },
      { id: 'lock', name: 'Feststellung', kind: 'fixed', role: 'child' },
    ]);
    assert.deepEqual(
      report.parts.flatMap(({ joints }) => joints.map(({ id }) => id)),
      ['hinge', 'seat', 'hinge', 'slide', 'slide', 'lock', 'seat', 'lock'],
    );

    // The builder is read-only: it copies its inputs, and the package reader
    // keeps the same manifest and tree beside the report.
    const manifestSnapshot = structuredClone(reportManifest),
      treeSnapshot = structuredClone(reportRoot),
      direct = createCadExchangeImportReport(reportManifest, [reportRoot]);
    assert.deepEqual(direct, report);
    direct.parts[0].features[0].parameters[0].value = 999;
    direct.parts[0].sketches.length = 0;
    direct.parts[0].joints.length = 0;
    assert.deepEqual(reportManifest, manifestSnapshot);
    assert.deepEqual(reportRoot, treeSnapshot);
    assert.equal(report.parts[0].features[0].parameters[0].value, 8);
    assert.equal(report.parts[0].sketches.length, 1);
    assert.equal(report.parts[0].joints.length, 2);
  } finally {
    shape.delete();
  }
});

// ---------------------------------------------------------------------------
// v2: groups on assembly endpoints and the screw drive
// ---------------------------------------------------------------------------

const IDENTITY_TRANSFORM = [
  [1, 0, 0, 0],
  [0, 1, 0, 0],
  [0, 0, 1, 0],
  [0, 0, 0, 1],
];

function frameAt(origin = [0, 0, 0], xAxis = [1, 0, 0], yAxis = [0, 1, 0]) {
  return { origin, xAxis, yAxis };
}

// Synthetic v2 fixture: a revolute and a prismatic joint end on registered
// groups, a fixed seat holds the base and one screw drive couples both joints.
function motionManifest() {
  const value = manifest();
  value.version = 2;
  value.occurrences.push({ id: 'base', definitionId: 'bearing-b', name: 'Lager' });
  value.groups = [
    {
      id: 'group-drive',
      anchorOccurrenceId: 'left',
      ancestorLevels: 1,
      worldTransform: structuredClone(IDENTITY_TRANSFORM),
    },
    {
      id: 'group-root',
      anchorOccurrenceId: 'left',
      ancestorLevels: 2,
      worldTransform: structuredClone(IDENTITY_TRANSFORM),
    },
  ];
  value.joints = [
    {
      id: 'hinge',
      name: 'Drehgelenk',
      kind: 'revolute',
      parentOccurrenceId: 'group-drive',
      childOccurrenceId: 'right',
      parentFrame: frameAt(),
      childFrame: frameAt(),
      limits: { min: null, max: Math.PI },
    },
    {
      id: 'slide',
      name: 'Schubgelenk',
      kind: 'prismatic',
      parentOccurrenceId: 'group-drive',
      childOccurrenceId: 'spare',
      parentFrame: frameAt([5, 0, 0], [0, 0, 1], [1, 0, 0]),
      childFrame: frameAt(),
      limits: { min: -5, max: 20 },
    },
    {
      id: 'seat',
      name: 'Feste Verbindung',
      kind: 'fixed',
      parentOccurrenceId: 'left',
      childOccurrenceId: 'base',
      parentFrame: frameAt(),
      childFrame: frameAt(),
    },
  ];
  value.screwDrives = [
    { id: 'drive', rotaryJointId: 'hinge', linearJointId: 'slide', leadMmPerTurn: 3, direction: -1 },
  ];
  value.fixedBaseId = 'group-drive';
  return value;
}

test('The v2 manifest binds groups, open joint limits, the screw drive and a fixed base', () => {
  const input = motionManifest(),
    validated = validateCadExchangeManifest(input);
  assert.deepEqual(validated, input);
  assert.equal(validated.version, 2);
  assert.deepEqual(
    validated.groups.map(({ id, anchorOccurrenceId, ancestorLevels }) => [id, anchorOccurrenceId, ancestorLevels]),
    [
      ['group-drive', 'left', 1],
      ['group-root', 'left', 2],
    ],
  );
  assert.deepEqual(validated.joints[0].limits, { min: null, max: Math.PI });
  assert.deepEqual(validated.joints[1].limits, { min: -5, max: 20 });
  assert.equal(Object.hasOwn(validated.joints[2], 'limits'), false);
  assert.deepEqual(validated.screwDrives, [
    { id: 'drive', rotaryJointId: 'hinge', linearJointId: 'slide', leadMmPerTurn: 3, direction: -1 },
  ]);
  assert.equal(validated.fixedBaseId, 'group-drive');

  // The validator copies its input; later caller edits cannot reach the result.
  input.groups[0].worldTransform[0][0] = 2;
  input.groups[0].ancestorLevels = 99;
  input.joints[0].limits.max = 99;
  input.screwDrives[0].direction = 1;
  input.fixedBaseId = 'right';
  assert.equal(validated.groups[0].worldTransform[0][0], 1);
  assert.equal(validated.groups[0].ancestorLevels, 1);
  assert.equal(validated.joints[0].limits.max, Math.PI);
  assert.equal(validated.screwDrives[0].direction, -1);
  assert.equal(validated.fixedBaseId, 'group-drive');

  // Both open sides mean unlimited. One open side stays a one-sided limit.
  for (const limits of [
    { min: null, max: null },
    { min: 0, max: null },
    { min: null, max: 0 },
  ]) {
    const open = motionManifest();
    open.joints[0].limits = limits;
    assert.deepEqual(validateCadExchangeManifest(open).joints[0].limits, limits);
  }

  // Exact boundary values remain valid, a tiny positive lead is enough.
  const bounds = motionManifest();
  bounds.joints[0].limits = { min: -200 * Math.PI, max: 200 * Math.PI };
  bounds.joints[1].limits = { min: -100000, max: 100000 };
  bounds.screwDrives[0].leadMmPerTurn = 1e-9;
  assert.deepEqual(validateCadExchangeManifest(bounds).joints[0].limits, bounds.joints[0].limits);
  assert.deepEqual(validateCadExchangeManifest(bounds).joints[1].limits, bounds.joints[1].limits);
  assert.equal(validateCadExchangeManifest(bounds).screwDrives[0].leadMmPerTurn, 1e-9);

  // A v2 package without drives does not need a base; a present base is still
  // validated and used.
  const driven = motionManifest();
  delete driven.screwDrives;
  delete driven.fixedBaseId;
  const plain = validateCadExchangeManifest(driven);
  assert.equal(Object.hasOwn(plain, 'screwDrives'), false);
  assert.equal(Object.hasOwn(plain, 'fixedBaseId'), false);
  driven.fixedBaseId = 'base';
  assert.equal(validateCadExchangeManifest(driven).fixedBaseId, 'base');
  const emptyDrives = motionManifest();
  emptyDrives.screwDrives = [];
  delete emptyDrives.fixedBaseId;
  assert.deepEqual(validateCadExchangeManifest(emptyDrives).screwDrives, []);

  // The node plan may carry v2 sections explicitly through the writer.
  assert.deepEqual(
    createCadExchangeManifest(manifest(), '0'.repeat(64), {
      version: 2,
      groups: validateCadExchangeManifest(motionManifest()).groups,
    }).groups,
    validateCadExchangeManifest(motionManifest()).groups,
  );
  assert.throws(
    () => createCadExchangeManifest(manifest(), '0'.repeat(64), { groups: [] }),
    /Unbekannter optionaler Bereich im CAD-Austauschpaket \(groups\)/,
  );
});

test('The v2 manifest rejects malformed groups, drives, bases and unknown versions', () => {
  const cases = [
    [(m) => (m.groups = {}), /Gruppen im CAD-Austauschmanifest erfordern eine Liste/],
    [(m) => (m.groups[0] = null), /Felder im CAD-Austauschmanifest \(Gruppen, Eintrag 1\)/],
    [(m) => delete m.groups[0].worldTransform, /Felder im CAD-Austauschmanifest \(Gruppen, Eintrag 1\)/],
    [(m) => (m.groups[0].id = 'bad id'), /Gruppenkennung/],
    [(m) => (m.groups[1].id = m.groups[0].id), /Doppelte Gruppenkennung/],
    [(m) => (m.groups[0].id = 'left'), /getrennte Kennungen/],
    [(m) => (m.groups[0].anchorOccurrenceId = 'missing'), /Unbekannter Gruppenanker/],
    [(m) => (m.groups[0].ancestorLevels = 0), /positive ganzzahlige Ankertiefe/],
    [(m) => (m.groups[0].ancestorLevels = 1.5), /positive ganzzahlige Ankertiefe/],
    [(m) => (m.groups[0].ancestorLevels = '1'), /positive ganzzahlige Ankertiefe/],
    [(m) => (m.groups[1].ancestorLevels = 1), /Doppelter Gruppenpfad/],
    [(m) => (m.groups[0].worldTransform = null), /Weltmatrix der CAD-Austauschgruppe/],
    [(m) => (m.groups[0].worldTransform = [[1, 0, 0, 0]]), /Weltmatrix der CAD-Austauschgruppe/],
    [(m) => (m.groups[0].worldTransform[0] = [1, 0, 0]), /Weltmatrix der CAD-Austauschgruppe/],
    [(m) => (m.groups[0].worldTransform[0][0] = '1'), /Weltmatrix der CAD-Austauschgruppe/],
    [(m) => (m.groups[0].worldTransform[3] = [0, 0, 0, 2]), /letzte Zeile \[0,0,0,1\]/],
    [(m) => (m.groups[0].worldTransform[0][0] = 2), /Einheitsvektoren/],
    [
      (m) => {
        m.groups[0].worldTransform[0][1] = 0.6;
        m.groups[0].worldTransform[1][1] = 0.8;
      },
      /senkrechte Achsen/,
    ],
    [
      (m) => {
        m.groups[0].worldTransform[0] = [-1, 0, 0, 0];
      },
      /Determinante \+1/,
    ],
    [(m) => (m.joints[0].parentOccurrenceId = 'missing'), /Unbekannter Elternendpunkt/],
    [(m) => (m.joints[0].childOccurrenceId = 'group-missing'), /Unbekannter Kindendpunkt/],
    [(m) => (m.joints[0].childOccurrenceId = m.joints[0].parentOccurrenceId), /zwei verschiedene Endpunkte/],
    [(m) => (m.groups = []), /Unbekannter Elternendpunkt/],
    [(m) => (m.joints[0].limits.min = '0'), /endlichen Wert oder null/],
    [(m) => (m.joints[0].limits.max = Infinity), /endlichen Wert oder null/],
    [(m) => (m.joints[0].limits = { min: 0, max: -1 }), /geordnete Grenzen/],
    [(m) => (m.joints[0].limits.max = 200 * Math.PI + 1), /Bewegungsbereich/],
    [(m) => (m.joints[1].limits.min = -100001), /Bewegungsbereich/],
    [(m) => (m.screwDrives = {}), /Schraubantriebe im CAD-Austauschmanifest erfordern eine Liste/],
    [(m) => (m.screwDrives[0].id = 'bad id'), /Antriebskennung/],
    [(m) => m.screwDrives.push({ ...structuredClone(m.screwDrives[0]) }), /Doppelte Antriebskennung/],
    [(m) => (m.screwDrives[0].rotaryJointId = 'missing'), /Unbekanntes Drehgelenk/],
    [(m) => (m.screwDrives[0].linearJointId = 'missing'), /Unbekanntes Schubgelenk/],
    [(m) => (m.screwDrives[0].rotaryJointId = 'slide'), /benötigt ein Drehgelenk als rotaryJointId/],
    [(m) => (m.screwDrives[0].linearJointId = 'hinge'), /benötigt ein Schubgelenk als linearJointId/],
    [(m) => (m.screwDrives[0].leadMmPerTurn = 0), /positive, endliche Steigung/],
    [(m) => (m.screwDrives[0].leadMmPerTurn = -3), /positive, endliche Steigung/],
    [(m) => (m.screwDrives[0].leadMmPerTurn = NaN), /positive, endliche Steigung/],
    [(m) => (m.screwDrives[0].leadMmPerTurn = Infinity), /positive, endliche Steigung/],
    [(m) => (m.screwDrives[0].direction = 0), /Richtung \+1 oder -1/],
    [(m) => (m.screwDrives[0].direction = 2), /Richtung \+1 oder -1/],
    [(m) => (m.screwDrives[0].direction = -2), /Richtung \+1 oder -1/],
    [(m) => (m.screwDrives[0].direction = NaN), /Richtung \+1 oder -1/],
    [(m) => (m.screwDrives[0].direction = '1'), /Richtung \+1 oder -1/],
    [(m) => delete m.fixedBaseId, /feste Basis \(fixedBaseId\)/],
    [(m) => (m.fixedBaseId = 'missing'), /Unbekannte feste Basis/],
    [(m) => (m.fixedBaseId = 'right'), /feste Basis im CAD-Austauschmanifest ist bewegt/],
    [(m) => (m.fixedBaseId = null), /Ungültige feste Basis/],
  ];
  for (const [change, error] of cases) {
    const input = motionManifest();
    change(input);
    assert.throws(() => validateCadExchangeManifest(input), error);
  }

  // A referenced group must be registered even when the ID pattern is valid.
  const unregistered = motionManifest();
  unregistered.groups = [unregistered.groups[1]];
  assert.throws(() => validateCadExchangeManifest(unregistered), /Unbekannter Elternendpunkt/);

  // Each rotary and each linear joint may feed at most one drive.
  const reused = motionManifest();
  reused.joints.push({ ...structuredClone(reused.joints[1]), id: 'slide-2', childOccurrenceId: 'left' });
  reused.screwDrives.push({
    id: 'drive-2',
    rotaryJointId: 'hinge',
    linearJointId: 'slide-2',
    leadMmPerTurn: 4,
    direction: 1,
  });
  assert.throws(() => validateCadExchangeManifest(reused), /mehreren Antrieben referenziert/);

  // Version 1 keeps rejecting every v2-only header field.
  for (const key of ['groups', 'screwDrives', 'fixedBaseId']) {
    const legacy = manifest();
    legacy[key] = key === 'fixedBaseId' ? 'left' : [];
    assert.throws(() => validateCadExchangeManifest(legacy), /Felder im CAD-Austauschmanifest \(Kopf\)/);
  }
  for (const version of [0, 3, 1.5, '2', null])
    assert.throws(
      () => validateCadExchangeManifest({ ...motionManifest(), version }),
      /Nicht unterstützte CAD-Austauschversion/,
    );
});

test('A v2 package round-trips groups and drives through the checked STEP tree', async () => {
  const motionCatalog = {
      definitions: [
        { id: 'bearing-a', name: 'Läger' },
        { id: 'bearing-b', name: 'Läger' },
      ],
      occurrences: [
        { id: 'left', definitionId: 'bearing-a', name: 'Lager' },
        { id: 'right', definitionId: 'bearing-a', name: 'Lager' },
        { id: 'spare', definitionId: 'bearing-b', name: 'Lager' },
        { id: 'base', definitionId: 'bearing-b', name: 'Lager' },
      ],
    },
    oc = await loadCadKernel({ print: () => {}, printErr: () => {} }),
    shape = buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] }),
    parts = [
      { occurrenceId: 'left', shape },
      { occurrenceId: 'right', shape, placement: { translation: [30, 0, 0] } },
      { occurrenceId: 'spare', shape, placement: { translation: [0, 20, 0] } },
      { occurrenceId: 'base', shape, placement: { translation: [0, 0, 20] } },
    ],
    // left and right share the folder 'Antrieb'; spare and base stay directly
    // below the root. group-drive therefore resolves one level above left and
    // group-root two levels above it.
    assemblyTree = {
      name: 'Baugruppe',
      children: [
        { name: 'Antrieb', children: [{ partIndex: 0 }, { partIndex: 1 }] },
        { partIndex: 2 },
        { partIndex: 3 },
      ],
    },
    groups = [
      {
        id: 'group-drive',
        anchorOccurrenceId: 'left',
        ancestorLevels: 1,
        worldTransform: structuredClone(IDENTITY_TRANSFORM),
      },
      {
        id: 'group-root',
        anchorOccurrenceId: 'left',
        ancestorLevels: 2,
        worldTransform: structuredClone(IDENTITY_TRANSFORM),
      },
    ],
    joints = [
      {
        id: 'hinge',
        name: 'Drehgelenk',
        kind: 'revolute',
        parentOccurrenceId: 'group-drive',
        childOccurrenceId: 'right',
        parentFrame: frameAt(),
        childFrame: frameAt(),
        limits: { min: -Math.PI, max: Math.PI },
      },
      {
        id: 'slide',
        name: 'Schubgelenk',
        kind: 'prismatic',
        parentOccurrenceId: 'group-drive',
        childOccurrenceId: 'spare',
        parentFrame: frameAt(),
        childFrame: frameAt(),
        limits: { min: -5, max: 20 },
      },
      {
        id: 'seat',
        name: 'Feste Verbindung',
        kind: 'fixed',
        parentOccurrenceId: 'left',
        childOccurrenceId: 'base',
        parentFrame: frameAt(),
        childFrame: frameAt(),
      },
    ],
    drives = [{ id: 'drive', rotaryJointId: 'hinge', linearJointId: 'slide', leadMmPerTurn: 3, direction: -1 }];
  try {
    const geometry = await exportCadExchangeStep(oc, motionCatalog, parts, assemblyTree),
      motion = {
        ...geometry.manifest,
        version: 2,
        groups: structuredClone(groups),
        joints: structuredClone(joints),
        screwDrives: structuredClone(drives),
        fixedBaseId: 'group-drive',
      },
      expected = validateCadExchangeManifest(motion),
      archive = await createCadExchangeArchive(motion, geometry.stepBytes),
      {
        manifest: read,
        tree: [root],
        report,
      } = await importCadExchangePackage(oc, archive);
    assert.deepEqual(read, expected);
    assert.equal(read.version, 2);
    assert.deepEqual(
      read.groups.map(({ id }) => id),
      ['group-drive', 'group-root'],
    );
    assert.equal(read.fixedBaseId, 'group-drive');
    assert.deepEqual(read.joints[0].limits, { min: -Math.PI, max: Math.PI });
    assert.deepEqual(read.screwDrives, [
      { id: 'drive', rotaryJointId: 'hinge', linearJointId: 'slide', leadMmPerTurn: 3, direction: -1 },
    ]);

    const leaves = [];
    (function walk(nodes) {
      for (const node of nodes) node.children ? walk(node.children) : leaves.push(node.occurrenceId);
    })(root.children);
    assert.deepEqual(leaves, ['left', 'right', 'spare', 'base']);
    assert.equal(root.children[0].name, 'Antrieb');
    assert.equal(report.parts.length, 4);
    // The v2 report still binds the joint rows to the same leaves.
    assert.deepEqual(
      report.parts[0].joints.map(({ id }) => id),
      ['seat'],
    );
    assert.deepEqual(
      report.parts[1].joints.map(({ id }) => id),
      ['hinge'],
    );
    assert.deepEqual(
      report.parts[2].joints.map(({ id }) => id),
      ['slide'],
    );

    // The writer path carries the explicit v2 sections through the same
    // validated archive and reads back identically.
    const written = await exportCadExchangePackage(oc, motionCatalog, parts, assemblyTree, {
        version: 2,
        groups,
        joints,
        screwDrives: drives,
        fixedBaseId: 'group-drive',
      }),
      writtenManifest = JSON.parse(strFromU8(unzipSync(written)['manifest.json']));
    assert.equal(writtenManifest.version, 2);
    assert.deepEqual(writtenManifest.groups, validateCadExchangeManifest(motion).groups);
    assert.deepEqual(writtenManifest.joints, validateCadExchangeManifest(motion).joints);
    assert.deepEqual(writtenManifest.screwDrives, validateCadExchangeManifest(motion).screwDrives);
    const writtenRead = await importCadExchangePackage(oc, written);
    assert.deepEqual(writtenRead.manifest, validateCadExchangeManifest(writtenManifest));

    // v2 with joints but no screw drive and no base needs and uses no fixing.
    const withoutDrive = { ...geometry.manifest, version: 2, groups, joints };
    delete withoutDrive.screwDrives;
    delete withoutDrive.fixedBaseId;
    const withoutDriveRead = await importCadExchangePackage(
      oc,
      await createCadExchangeArchive(withoutDrive, geometry.stepBytes),
    );
    assert.equal(Object.hasOwn(withoutDriveRead.manifest, 'screwDrives'), false);
    assert.equal(Object.hasOwn(withoutDriveRead.manifest, 'fixedBaseId'), false);
    assert.deepEqual(withoutDriveRead.manifest.groups, validateCadExchangeManifest(motion).groups);
  } finally {
    shape.delete();
  }
});

test('The shared package reader rejects invalid group anchors and duplicate paths in the STEP tree', async () => {
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} }),
    shape = buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] }),
    catalog = {
      definitions: [{ id: 'bearing-a', name: 'Läger' }],
      occurrences: [
        { id: 'left', definitionId: 'bearing-a', name: 'Lager' },
        { id: 'right', definitionId: 'bearing-a', name: 'Lager' },
        { id: 'spare', definitionId: 'bearing-a', name: 'Lager' },
      ],
    },
    parts = [
      { occurrenceId: 'left', shape },
      { occurrenceId: 'right', shape },
      { occurrenceId: 'spare', shape },
    ],
    identity = structuredClone(IDENTITY_TRANSFORM);
  try {
    const nested = await exportCadExchangeStep(oc, catalog, parts, {
        name: 'Baugruppe',
        children: [{ name: 'Antrieb', children: [{ partIndex: 0 }, { partIndex: 1 }] }, { partIndex: 2 }],
      }),
      flat = await exportCadExchangeStep(oc, catalog, parts, {
        name: 'Baugruppe',
        children: [{ partIndex: 0 }, { partIndex: 1 }, { partIndex: 2 }],
      });
    const archiveOf = (geometry, groups) =>
      createCadExchangeArchive({ ...geometry.manifest, version: 2, groups }, geometry.stepBytes);

    // spare is a direct child of the root in the flat tree: depth 2 does not exist.
    await assert.rejects(
      importCadExchangePackage(
        oc,
        await archiveOf(flat, [
          { id: 'group-deep', anchorOccurrenceId: 'spare', ancestorLevels: 2, worldTransform: identity },
        ]),
      ),
      /Gruppenanker überschreitet die Baumtiefe im geprüften STEP-Baum \(group-deep\)/,
    );
    // Depth 1 reaches the root and stays valid.
    const rootRead = await importCadExchangePackage(
      oc,
      await archiveOf(flat, [
        { id: 'group-root', anchorOccurrenceId: 'spare', ancestorLevels: 1, worldTransform: identity },
      ]),
    );
    assert.deepEqual(
      rootRead.manifest.groups.map(({ id }) => id),
      ['group-root'],
    );

    // Two anchors below the same folder identify the same container path.
    await assert.rejects(
      importCadExchangePackage(
        oc,
        await archiveOf(nested, [
          { id: 'group-left', anchorOccurrenceId: 'left', ancestorLevels: 1, worldTransform: identity },
          { id: 'group-right', anchorOccurrenceId: 'right', ancestorLevels: 1, worldTransform: identity },
        ]),
      ),
      /Doppelter Gruppenpfad im geprüften STEP-Baum \(group-right\)/,
    );
    // A different anchor at a different depth is a different path.
    const distinct = await importCadExchangePackage(
      oc,
      await archiveOf(nested, [
        { id: 'group-folder', anchorOccurrenceId: 'left', ancestorLevels: 1, worldTransform: identity },
        { id: 'group-root', anchorOccurrenceId: 'right', ancestorLevels: 2, worldTransform: identity },
      ]),
    );
    assert.deepEqual(
      distinct.manifest.groups.map(({ id }) => id),
      ['group-folder', 'group-root'],
    );
  } finally {
    shape.delete();
  }
});

test('the desktop import detects .fnexchange and counts its report once per definition', () => {
  for (const name of [
    'Baugruppe.fnexchange',
    'ZWEITE.FNEXCHANGE',
    'C:\\Pfad\\Teil.FnExchange',
    'ordner/baugruppe.fnexchange',
  ])
    assert.equal(isCadExchangeImportName(name), true, name);
  for (const name of ['Baugruppe.zip', 'Baugruppe.fnexchange.zip', '.fnexchange', 'fnexchange', '', null, undefined])
    assert.equal(isCadExchangeImportName(name), false, String(name));

  const part = (definitionId, status, sketches = [], features = [], joints = []) => ({
    definitionId,
    status,
    sketches,
    features,
    joints,
  });
  const report = {
    parts: [
      part('a', CAD_EXCHANGE_REPORT_STATUS.CONSTRUCTION_FEATURES, [{ id: 's' }], [{ id: 'f' }], [{ id: 'j' }, { id: 'k' }]),
      part('a', CAD_EXCHANGE_REPORT_STATUS.CONSTRUCTION_FEATURES, [{ id: 's' }], [{ id: 'f' }], [{ id: 'j' }, { id: 'l' }]),
      part('b', CAD_EXCHANGE_REPORT_STATUS.SKETCHES_WITHOUT_FEATURES, [{ id: 't' }], [], [{ id: 'l' }]),
      part('c', CAD_EXCHANGE_REPORT_STATUS.STEP_GEOMETRY),
    ],
  };
  assert.deepEqual(summarizeCadExchangeImportReport(report), {
    parts: 4,
    definitions: 3,
    sketches: 2,
    features: 1,
    joints: 3,
    constructionFeatures: 2,
    sketchesWithoutFeatures: 1,
    stepGeometry: 1,
  });
  assert.throws(() => summarizeCadExchangeImportReport({ parts: [] }), /keine Teile/);
  assert.throws(() => summarizeCadExchangeImportReport({ parts: [part('a', 'other')] }), /Status/);
  assert.throws(() => summarizeCadExchangeImportReport({ parts: [{ status: 'step-geometry' }] }), /Definitionskennung/);
});


test('An exchange report counts joints supplied between two registered groups', () => {
  const joint = { id: 'hinge', name: 'Drehgelenk', kind: 'revolute', parentOccurrenceId: 'frame', childOccurrenceId: 'lid' };
  const report = createCadExchangeImportReport({ version: 2, groups: [{id: 'frame'}, {id: 'lid'}], joints: [joint] }, [
    { children: [{occurrenceId: 'a', definitionId: 'A'}] },
    { children: [{occurrenceId: 'b', definitionId: 'B'}] },
  ]);
  assert.deepEqual(report.groupJoints, [joint]);
  assert.equal(summarizeCadExchangeImportReport(report).joints, 1);
});

test('Exchange counts fixed and moving records independently and preserves their order', () => {
  const m = jointManifest();
  const fixed = m.joints[2];
  m.joints = Array.from({ length: 259 }, (_, i) => ({ ...fixed, id: 'fixed' + i })).concat(m.joints.slice(0, 2));
  assert.deepEqual(validateCadExchangeManifest(m).joints.map(j => j.id), m.joints.map(j => j.id));
});
