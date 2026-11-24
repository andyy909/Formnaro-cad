import test from 'node:test';
import assert from 'node:assert/strict';
import { Worker } from 'node:worker_threads';
import Module from 'manifold-3d';
import { createCadController } from '../src/cad-controller.js';
import { prepareImportStl } from '../src/mesh-import-core.js';
import { cadStlAscii } from '../src/cad-mesh-formats.js';
import { remodelStl } from '../src/cad-lab-stl-remodel.js';
import { composeCameraHolderAssembly } from '../src/camera-holder-assembly.js';

// Usage: node --test --test-concurrency=1 tests/cad-r05-lab-path.test.mjs
// The R05 route runs the normal lab pipeline with a FIXED answer (the measured
// assembly). `generate` throws: no provider request may happen.

globalThis.Worker = class {
  constructor(url) {
    if (String(url).includes('model-deviation-worker')) return factory('./fixtures/model-deviation-node-worker.mjs')();
    if (!String(url).includes('mesh-import-worker')) throw Error('Unerwarteter Worker ' + url);
  }
  postMessage({ buffer, options }) {
    prepareImportStl(buffer, options).then(
      (result) => this.onmessage({ data: { type: 'result', result } }),
      (e) => this.onmessage({ data: { type: 'error', message: e.message, code: e.code, name: e.name } }),
    );
  }
  terminate() {}
};
const factory = (file = './fixtures/cad-node-worker.mjs') => () => {
  const worker = new Worker(new URL(file, import.meta.url)),
    adapter = { onmessage: null, onerror: null, postMessage: (m) => worker.postMessage(m), terminate: () => worker.terminate() };
  worker.on('message', (m) => adapter.onmessage?.({ data: m }));
  worker.on('error', (e) => adapter.onerror?.(e));
  return adapter;
};
const createController = () =>
  createCadController({ createWorker: factory(), createMeshWorker: factory('./fixtures/mesh-engine-node-worker.mjs') });

const kernel = await Module();
kernel.setup();

function meshOf(shape) {
  const raw = shape.getMesh(),
    numProp = raw.numProp ?? 3,
    verts = [];
  for (let i = 0; i < raw.vertProperties.length; i += numProp)
    verts.push(raw.vertProperties[i], raw.vertProperties[i + 1], raw.vertProperties[i + 2]);
  return { verts, triangles: Array.from(raw.triVerts) };
}

const PLANE = { origin: [0, 0, 0], uAxis: [1, 0, 0], vAxis: [0, 1, 0], normal: [0, 0, 1] };
function measuredBody(kind, name, size, center) {
  const shape = kernel.Manifold.cube(size, true).translate(center);
  try {
    return {
      version: 1,
      kind,
      name,
      status: 'complete',
      plane: structuredClone(PLANE),
      sketch: { version: 2, size: [1, 1, 1], elements: [] },
      extrusion: { near: 0, far: 1, thickness: 1, direction: [0, 0, 1] },
      measured: { near: 0, far: 1, thickness: 1, normal: [0, 0, 1], origin: [0, 0, 0] },
      mesh: meshOf(shape),
      volume: shape.volume(),
    };
  } finally {
    shape.delete();
  }
}

const plate = measuredBody('basePlateBody', 'Grundplatte', [40, 40, 8], [0, 0, 4]),
  arm = measuredBody('armHeadBody', 'Armkopf', [10, 10, 40], [0, 0, 20]),
  assembly = composeCameraHolderAssembly(kernel, { arm, plate, bores: [] }),
  stl = new TextEncoder().encode(cadStlAscii([{ name: 'Synthetischer Halter', mesh: { vertices: assembly.mesh.verts, triangles: assembly.mesh.triangles } }])).buffer;

function verify(controller, body, _result, add) {
  add('Körpergröße 40 x 40 x 40 mm', true, { bounds: body.stats?.bounds ?? null });
}

test('R05-01: der Laborweg übernimmt die gemessene Baugruppe ohne Modellaufruf und speichert die Quellen', async () => {
  let requests = 0;
  const result = await remodelStl(
    stl,
    {
      createController,
      generate: async () => {
        requests++;
        throw Error('Feste Antwort: kein Modellaufruf vorgesehen.');
      },
      signal: new AbortController().signal,
      assembly,
    },
    'synthetisch.stl',
    verify,
  );
  assert.equal(requests, 0);
  assert.equal(result.passed, true, result.reason ?? '');
  assert.equal(result.source, 'measured-assembly');
  assert.equal(result.decidedBy, result.proven ? 'outer-skin' : 'raw');
  assert.ok(result.deviation <= 0.15, `Abweichung ${result.deviation}`);
  assert.ok(result.rawDeviation <= 0.15, `Roh ${result.rawDeviation}`);
  assert.equal(result.features.length, 1);
  assert.equal(result.features[0].passed, true);
  assert.ok(typeof result.saved === 'string' && result.saved.length > 100);
  const project = JSON.parse(result.saved),
    body = project.nodes.find((node) => node.id === 'kamerahalter-koerper');
  assert.ok(body, 'Baugruppe fehlt im gespeicherten Entwurf');
  assert.equal(body.kind, 'mesh');
  assert.equal(body.hidden, false);
  assert.ok(project.nodes.some((node) => node.name === 'STL-Vorlage'));
  assert.ok(project.nodes.some((node) => node.id === 'r05-quelle-armkopf' && node.hidden));
  assert.ok(project.nodes.some((node) => node.id === 'r05-quelle-grundplatte' && node.hidden));
  assert.equal(result.draftRecord.sources.plate.name, 'Grundplatte');
  assert.equal(result.draftRecord.sources.arm.name, 'Armkopf');
});

test('R05-03: eine Baugruppe über dem Budget bleibt gesperrt und behält Roh- und Außenhautwert', async () => {
  const tooLarge = composeCameraHolderAssembly(kernel, {
      arm,
      plate: measuredBody('basePlateBody', 'Grundplatte', [60, 60, 8], [0, 0, 4]),
      bores: [],
    }),
    result = await remodelStl(
      stl,
      { createController, generate: async () => assert.fail('kein Modellaufruf'), signal: new AbortController().signal, assembly: tooLarge },
      'synthetisch.stl',
      verify,
    );
  assert.equal(result.passed, false);
  assert.match(result.reason, /Budget/);
  assert.ok(result.deviation > 0.15, `Abweichung ${result.deviation}`);
  assert.ok(result.rawDeviation >= result.deviation - 1e-9);
  assert.equal(result.saved, undefined);
  assert.ok(result.runs.length >= 1);
});
