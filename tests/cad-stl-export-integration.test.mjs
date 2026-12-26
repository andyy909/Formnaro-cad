import test from 'node:test';
import assert from 'node:assert/strict';
import { createCadControllerExport } from '../src/cad-controller-export.js';
import { inspectStlExportMesh } from '../src/cad-stl-export-check.js';
import { encodeFnpackProject, createFnpackResolver } from '../src/cad-fnpack-data.js';

function projectFixture(extra = {}) {
  return {
    format: 'OfflineCAD',
    version: 30,
    name: 'Testmodell',
    nodes: [],
    bed: [200, 200],
    workplane: { origin: [0, 0, 0], orientation: [0, 0, 0, 1], reference: null },
    coordinateMode: 'plane',
    ruler: null,
    layers: [{ id: 'default', name: 'Standard', hidden: false, locked: false }],
    folders: [],
    activeLayerId: 'default',
    activeFolderId: null,
    ...extra,
  };
}

function meshNode(id, { hidden = false, hole = false, transform = null, name = null } = {}) {
  return {
    id,
    name: name ?? `Netz ${id}`,
    kind: 'mesh',
    layerId: 'default',
    folderId: null,
    hidden,
    meshRole: hole ? 'hole' : 'solid',
    mesh: {
      verts: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0],
      triangles: [0, 1, 2, 0, 2, 3],
    },
    meshSource: {
      format: 'Formnaro-MeshSource',
      version: 1,
      node: {
        id: id + '-source',
        name: `Quelle ${id}`,
        type: 'import',
        pos: [0, 0, 0],
        rot: [0, 0, 0],
        size: [1, 1, 1],
        color: '#77a8b5',
        solid: !hole,
        mesh: { verts: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0], triangles: [0, 1, 2, 0, 2, 3] },
      },
    },
    metadata: {},
    transform: transform ?? [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
  };
}

function cadNode(id, { hidden = false, solid = true, name = null } = {}) {
  return {
    id,
    name: name ?? `CAD ${id}`,
    kind: 'cad',
    layerId: 'default',
    folderId: null,
    hidden,
    suppressed: false,
    solid,
    source: 'native',
    recipe: { type: 'box', size: [1, 1, 1] },
    transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1],
    brep: { format: 'OpenCascade-BRep', data: 'AA==', triangulation: false },
    stats: { bounds: { min: [0, 0, 0], max: [1, 1, 1] }, volume: 1, solids: 1 },
  };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const VALID_UNION_MESH = {
  mesh: {
    vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 10, 0, 0, 11, 0, 0, 11, 1, 0, 10, 1, 0],
    triangles: [0, 1, 2, 0, 2, 3, 3, 4, 5, 3, 5, 6],
  },
};

function makeHarness({
  project = projectFixture(),
  revision = 1,
  resolveGeometry,
  meshImpl = () => Promise.resolve(VALID_UNION_MESH),
  workerImpl = () => Promise.resolve({ data: new Uint8Array([1, 2, 3]), extension: 'stl', mime: 'model/stl' }),
} = {}) {
  const state = { project, revision, busy: false, disposed: false };
  const calls = { worker: [], mesh: [], busy: [], progress: [] };
  const alive = () => {
    if (state.disposed) throw Error('CAD-Anwendung wurde geschlossen.');
  };
  const store = {
    readSnapshot: () => state.project,
    revision: () => state.revision,
    state: () => ({ busy: state.busy }),
  };
  const meshWorker = {
    run(request, options) {
      calls.mesh.push({ request, options });
      return meshImpl(request, options);
    },
  };
  const worker = {
    run(request, options) {
      calls.worker.push({ request, options });
      return workerImpl(request, options);
    },
  };
  const progress = (value) => calls.progress.push(value);
  const factory = createCadControllerExport({
    alive,
    store,
    worker,
    meshWorker,
    onBusy: (value) => calls.busy.push(value),
    progress,
    resolveGeometry,
  });
  return { state, calls, impl: { mesh: meshImpl, worker: workerImpl }, factory, progress };
}

// ---------- Test: Gemeinsamer STL-Druckexport ----------

test('Druckmodus vereinigt zwei ausgewählte Netzteile zu einer STL und liefert Facetten', async () => {
  const a = meshNode('a');
  const b = meshNode('b', { transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 10, 0, 0, 1] });
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({ project, revision: 2 });

  h.impl.mesh = ({ job, parts }) => {
    assert.equal(job, 'exportStlUnion');
    assert.equal(parts.length, 2);
    // Weltkoordinaten: Teil b ist um +10 in X verschoben
    assert.equal(parts[1].mesh.vertices[0], 10);
    return Promise.resolve(VALID_UNION_MESH);
  };

  const result = await h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });

  assert.equal(result.extension, 'stl');
  assert.equal(result.mime, 'model/stl');
  assert.ok(result.data instanceof Uint8Array);
  const stlText = new TextDecoder().decode(result.data);
  assert.ok(stlText.includes('solid '));
  assert.ok(stlText.includes('facet normal'));
  assert.ok(stlText.includes('endsolid'));
  assert.equal(h.calls.mesh.length, 1);
  assert.equal(h.calls.worker.length, 0, 'Druckmodus ruft keinen CAD-Export-Worker auf.');
  assert.equal(h.calls.busy[0], true);
  assert.equal(h.calls.busy[1], false);
});

test('Druckmodus schließt ungewählte Teile aus', async () => {
  const a = meshNode('a');
  const b = meshNode('b');
  const c = meshNode('c');
  const project = projectFixture({ nodes: [a, b, c] });
  const h = makeHarness({ project, revision: 3 });

  h.impl.mesh = ({ parts }) => {
    assert.equal(parts.length, 2);
    assert.equal(parts[0].id, 'a');
    assert.equal(parts[1].id, 'b');
    return Promise.resolve(VALID_UNION_MESH);
  };

  await h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });
  // Teil c darf nicht in den Druck einfließen.
  const meshRequest = h.calls.mesh[0];
  assert.ok(!meshRequest.request.parts.some((p) => p.id === 'c'));
});

test('Druckmodus schließt Löcher aus', async () => {
  const a = meshNode('a');
  const hole = meshNode('hole', { hole: true });
  const project = projectFixture({ nodes: [a, hole] });
  const h = makeHarness({ project, revision: 4 });

  h.impl.mesh = ({ parts }) => {
    assert.equal(parts.length, 1);
    return Promise.resolve(VALID_UNION_MESH);
  };

  await assert.rejects(
    h.factory.exportModel({
      format: 'stl',
      stlMode: 'union-selected-meshes',
      ids: ['a', 'hole'],
    }),
    { code: 'STL_PRINT_SELECTION_REQUIRED' },
  );
});

test('Druckmodus schließt CAD-Teile aus (keine Mischung)', async () => {
  const a = meshNode('a');
  const cad = cadNode('cad');
  const project = projectFixture({ nodes: [a, cad] });
  const h = makeHarness({ project, revision: 5 });

  h.impl.mesh = ({ parts }) => {
    assert.equal(parts.length, 1);
    return Promise.resolve(VALID_UNION_MESH);
  };

  await assert.rejects(
    h.factory.exportModel({
      format: 'stl',
      stlMode: 'union-selected-meshes',
      ids: ['a', 'cad'],
    }),
    { code: 'STL_PRINT_SELECTION_REQUIRED' },
  );
});

test('Druckmodus benötigt mindestens zwei Teile', async () => {
  const a = meshNode('a');
  const project = projectFixture({ nodes: [a] });
  const h = makeHarness({ project, revision: 6 });

  await assert.rejects(
    h.factory.exportModel({
      format: 'stl',
      stlMode: 'union-selected-meshes',
      ids: ['a'],
    }),
    { code: 'STL_PRINT_SELECTION_REQUIRED' },
  );
});

test('Druckmodus ohne stlMode geht über den bisherigen Pfad', async () => {
  const a = meshNode('a');
  const project = projectFixture({ nodes: [a] });
  const h = makeHarness({ project, revision: 7 });

  await h.factory.exportModel({ format: 'stl', ids: ['a'] });
  assert.deepEqual(h.calls.mesh.map(({ request }) => request.job), ['diagnoseStlExport']);
  assert.equal(h.calls.worker.length, 1);
  assert.equal(h.calls.worker[0].request.job, 'exportModel');
});

// ---------- Test: Falsche Auswahl ----------

test('Druckmodus ohne IDs wird abgelehnt', async () => {
  const h = makeHarness({ revision: 8 });
  await assert.rejects(
    h.factory.exportModel({ format: 'stl', stlMode: 'union-selected-meshes' }),
    { code: 'STL_PRINT_SELECTION_REQUIRED' },
  );
});

test('Druckmodus mit leerer ID-Liste wird abgelehnt', async () => {
  const h = makeHarness({ revision: 9 });
  await assert.rejects(
    h.factory.exportModel({ format: 'stl', stlMode: 'union-selected-meshes', ids: [] }),
    { code: 'STL_PRINT_SELECTION_REQUIRED' },
  );
});

// ---------- Test: Fehlgeschlagene Union ----------

test('Druckmodus liefert bei fehlgeschlagener Union keine defekte STL', async () => {
  const a = meshNode('a');
  const b = meshNode('b');
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({
    project,
    revision: 10,
    meshImpl: () => Promise.reject(Error('Manifold-Vereinigung fehlgeschlagen.')),
  });

  await assert.rejects(h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  }), /Vereinigung|fehlgeschlagen/);
  assert.equal(h.calls.busy[0], true);
  assert.equal(h.calls.busy[1], false);
});

// ---------- Test: Projektwechsel während des Jobs ----------

test('Druckmodus erkennt Projektwechsel vor dem Mesh-Worker', async () => {
  const a = meshNode('a');
  const b = meshNode('b');
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({ project, revision: 11 });

  const colors = deferred();
  h.impl.mesh = () => colors.promise;
  const pending = h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });
  h.state.revision = 12;
  colors.resolve(VALID_UNION_MESH);
  await assert.rejects(pending, { code: 'STALE_REVISION' });
});

test('Druckmodus erkennt Projektwechsel nach dem Mesh-Worker', async () => {
  const a = meshNode('a');
  const b = meshNode('b');
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({ project, revision: 13 });

  const answer = deferred();
  h.impl.mesh = () => answer.promise;
  const pending = h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });
  h.state.revision = 14;
  answer.resolve(VALID_UNION_MESH);
  await assert.rejects(pending, { code: 'STALE_REVISION' });
});

// ---------- Test: Nicht-STL-Pfad ----------

test('Nicht-STL-Format behält bisherigen Ausgabepfad bei', async () => {
  const a = meshNode('a');
  const project = projectFixture({ nodes: [a] });
  const h = makeHarness({ project, revision: 15 });

  const result = await h.factory.exportModel({
    format: 'step',
    stlMode: 'union-selected-meshes',
    ids: ['a'],
  });
  assert.equal(result.extension, 'stl');
  assert.equal(h.calls.worker.length, 1);
  assert.equal(h.calls.worker[0].request.job, 'exportModel');
  assert.equal(h.calls.worker[0].request.options.stlMode, 'union-selected-meshes');
  assert.equal(h.calls.mesh.length, 0);
});

// ---------- Test: STL-Facettenprüfung ----------

test('Zurückgelieferte Druck-STL enthält gültige ASCII-Facetten', async () => {
  const a = meshNode('a');
  const b = meshNode('b', { transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 5, 0, 0, 1] });
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({ project, revision: 16 });

  h.impl.mesh = () =>
    Promise.resolve({
      mesh: {
        vertices: [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0, 5, 0, 0, 6, 0, 0, 6, 1, 0, 5, 1, 0],
        triangles: [0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7],
      },
    });

  const result = await h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });

  const stlText = new TextDecoder().decode(result.data);
  const facetMatches = stlText.match(/facet normal/g);
  assert.ok(facetMatches, 'STL enthält Facetten.');
  assert.equal(facetMatches.length, 4, 'Erwartet 4 Facetten (2 je Teil).');
  const vertexMatches = stlText.match(/vertex /g);
  assert.equal(vertexMatches.length, 12, 'Jede Facette hat 3 Eckpunkte.');
});

// ---------- Test: Diagnose-Warnungen ----------

test('Druckmodus fügt Diagnose-Warnungen für problematische Teile hinzu', async () => {
  const a = meshNode('a');
  const b = meshNode('b');
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({ project, revision: 17 });

  h.impl.mesh = () =>
    Promise.resolve({
      mesh: {
        vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0],
        triangles: [0, 1, 2],
      },
    });

  const result = await h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });

  assert.ok(Array.isArray(result.warnings));
  // Jedes Teil ist ein offenes Quadrat: 4 offene Kanten + 1 offene Komponente = 5 pro Teil
  assert.equal(result.warnings.length, 2);
  assert.equal(result.warnings[0].partName, 'Netz a');
  assert.equal(result.warnings[0].code, 'STL_MESH_DIAGNOSIS');
  assert.equal(result.warnings[0].count, 5);
  assert.equal(result.warnings[1].partName, 'Netz b');
  assert.equal(result.warnings[1].count, 5);
});

// ---------- Test: Umgedrehte Reihenfolge bei negativer Determinante (Standardexport) ----------

test('Standardexport kehrt Dreiecksreihenfolge bei negativer Determinante um', async () => {
  const a = meshNode('a', {
    transform: [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], // Spiegelung X → negativer Det
  });
  const b = meshNode('b');
  const project = projectFixture({ nodes: [a, b] });
  const h = makeHarness({ project, revision: 18 });

  h.impl.mesh = ({ parts }) => {
    assert.equal(parts.length, 2);
    // Teil a hat negativen Determinant: Dreiecksindizes werden getauscht
    assert.deepEqual(parts[0].mesh.triangles, [0, 2, 1, 0, 3, 2]);
    // Teil b hat positiven Determinant: Reihenfolge bleibt
    assert.deepEqual(parts[1].mesh.triangles, [0, 1, 2, 0, 2, 3]);
    return Promise.resolve(VALID_UNION_MESH);
  };

  await h.factory.exportModel({
    format: 'stl',
    stlMode: 'union-selected-meshes',
    ids: ['a', 'b'],
  });
});


test('large standard STL retains the exported bytes when diagnostics reach their limit', async () => {
  const { meshEngineRequest } = await import('../src/mesh-engine-runtime.js');
  const node = meshNode('large');
  node.mesh.triangles = Array.from({ length: 500001 * 3 }, (_, i) => i % 3);
  const h = makeHarness({
    project: projectFixture({ nodes: [node] }),
    meshImpl: request => meshEngineRequest({}, request),
  });
  const result = await h.factory.exportModel({ format: 'stl' });
  assert.deepEqual([...result.data], [1, 2, 3]);
  assert.deepEqual(result.warnings, [{ partName: 'Netz large', code: 'STL_DIAGNOSIS_LIMIT' }]);
});

test('Standard STL keeps the exported bytes and diagnoses only visible material in the mesh worker', async () => {
  const diagnostic = [{ partName: 'Netz open', code: 'STL_MESH_DIAGNOSIS', count: 4 }];
  const h = makeHarness({
    project: projectFixture({ nodes: [meshNode('open'), meshNode('hidden', { hidden: true }), meshNode('hole', { hole: true })] }),
    meshImpl: request => {
      assert.equal(request.job, 'diagnoseStlExport');
      assert.deepEqual(request.parts.map(part => part.id), ['open']);
      return Promise.resolve(diagnostic);
    },
  });
  const exported = await h.factory.exportModel({ format: 'stl' });
  assert.deepEqual([...exported.data], [1, 2, 3]);
  assert.deepEqual(exported.warnings, diagnostic);
});


test('STL diagnostics and print union hydrate only selected FNPACK mesh blocks', async () => {
  const { project, blocks } = encodeFnpackProject(projectFixture({ nodes: [
    meshNode('a'), meshNode('b'), meshNode('hidden', { hidden: true }),
  ] }));
  assert.equal(project.nodes[0].mesh.format, 'Formnaro-GeometryRef');
  const resolver = createFnpackResolver({ readBlock: sha => blocks.find(block => block.sha256 === sha).bytes });
  const hydrated = [];
  const h = makeHarness({
    project,
    resolveGeometry: async (current, ids) => { hydrated.push(ids); return resolver.hydrate(current, ids); },
    meshImpl: request => {
      assert.ok(request.parts.every(part => part.mesh.vertices.length && part.mesh.triangles.length));
      return request.job === 'diagnoseStlExport' ? [] : VALID_UNION_MESH;
    },
  });
  await h.factory.exportModel({ format: 'stl', ids: ['a'] });
  await h.factory.exportModel({ format: 'stl', stlMode: 'union-selected-meshes', ids: ['a', 'b', 'hidden'] });
  assert.deepEqual(hydrated, [['a'], ['a', 'b']]);
});
