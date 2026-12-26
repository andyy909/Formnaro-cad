import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectStlExportMesh, stlMeshWarning } from '../src/cad-stl-export-check.js';

// ---------- Test-Fixtruhen ----------

/** Einheitswürfel, Aussenorientierung (positives Volumen). */
function unitCube() {
  const v = [
    0, 0, 0, // 0
    1, 0, 0, // 1
    1, 1, 0, // 2
    0, 1, 0, // 3
    0, 0, 1, // 4
    1, 0, 1, // 5
    1, 1, 1, // 6
    0, 1, 1, // 7
  ];
  const t = [
    // Boden (y=0 nach aussen -z)
    0, 2, 1,
    0, 3, 2,
    // Deckel (y=1 nach aussen +z)
    4, 5, 6,
    4, 6, 7,
    // Vorne (y=0 nach aussen -y)
    0, 5, 4,
    0, 1, 5,
    // Hint (y=1 nach aussen +y)
    2, 3, 7,
    2, 7, 6,
    // Links (x=0 nach aussen -x)
    0, 7, 3,
    0, 4, 7,
    // Rechts (x=1 nach aussen +x)
    1, 6, 5,
    1, 2, 6,
  ];
  return { vertices: v, triangles: t };
}

/** Gleicher Würfel, alle Windungen umgekehrt (innenorientiert). */
function invertedCube() {
  const c = unitCube();
  const triangles = [];
  for (let i = 0; i < c.triangles.length; i += 3) {
    triangles.push(c.triangles[i], c.triangles[i + 2], c.triangles[i + 1]);
  }
  return { vertices: c.vertices, triangles };
}

/** Offenes Netz: ein einzelnes Quadrat aus zwei Dreiecken. */
function openSquare() {
  const v = [0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0];
  const t = [0, 1, 2, 0, 2, 3];
  return { vertices: v, triangles: t };
}

/** Vier Dreiecke teilen sich eine Kante (non-manifold). */
function fourFacesOneEdge() {
  const v = [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1];
  const t = [0, 1, 2, 0, 1, 3, 0, 1, 4, 0, 3, 1];
  return { vertices: v, triangles: t };
}

/** Degeneriertes Dreieck: zwei identische Ecken. */
function degenerateTriangle() {
  const v = [0, 0, 0, 1, 0, 0, 1, 0, 0];
  const t = [0, 1, 1];
  return { vertices: v, triangles: t };
}

/** Offene flache Komponente: ein einzelnes Dreieck. */
function singleTriangle() {
  const v = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  const t = [0, 1, 2];
  return { vertices: v, triangles: t };
}

/** Positive dünne Dreiecke: ein sehr flacher, geschlossener Würfel. */
function thinBox() {
  const eps = 1e-6;
  const v = [
    0, 0, 0, // 0
    1, 0, 0, // 1
    1, 1, 0, // 2
    0, 1, 0, // 3
    0, 0, eps, // 4
    1, 0, eps, // 5
    1, 1, eps, // 6
    0, 1, eps, // 7
  ];
  const t = [
    0, 2, 1, 0, 3, 2, // Boden
    4, 5, 6, 4, 6, 7, // Deckel
    0, 5, 4, 0, 1, 5, // Vorne
    2, 3, 7, 2, 7, 6, // Hint
    0, 7, 3, 0, 4, 7, // Links
    1, 6, 5, 1, 2, 6, // Rechts
  ];
  return { vertices: v, triangles: t };
}

/** Zwei getrennte geschlossene Würfel, einer davon invertiert. */
function twoCubesOneInverted() {
  const good = unitCube();
  const bad = invertedCube();
  // Verschiebe den zweiten Würfel um +10 in X, damit die Komponenten getrennt sind
  const shifted = bad.vertices.map((x, i) => (i % 3 === 0 ? x + 10 : x));
  return {
    vertices: [...good.vertices, ...shifted],
    triangles: [...good.triangles, ...bad.triangles.map((t) => t + 8)],
  };
}

// ---------- Tests ----------

test('Geschlossener manifold-Würfel liefert nur Nullen', () => {
  const result = inspectStlExportMesh(unitCube());
  assert.equal(result.openEdges, 0);
  assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.degenerateTriangles, 0);
  assert.equal(result.invertedClosedComponents, 0);
  assert.equal(result.openComponents, 0);
});

test('Offenes Netz meldet offene Kanten und offene Komponente', () => {
  const result = inspectStlExportMesh(openSquare());
  assert.equal(result.openEdges, 4);
  assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.degenerateTriangles, 0);
  assert.equal(result.invertedClosedComponents, 0);
  assert.equal(result.openComponents, 1);
});

test('Vier Fläches je Kante meldet non-manifold-Kanten', () => {
  const result = inspectStlExportMesh(fourFacesOneEdge());
  assert.equal(result.nonManifoldEdges, 1);
  assert.equal(result.openComponents, 1);
  assert.equal(result.degenerateTriangles, 0);
  assert.equal(result.invertedClosedComponents, 0);
});

test('Degeneriertes Dreieck wird gezählt', () => {
  const result = inspectStlExportMesh(degenerateTriangle());
  assert.equal(result.degenerateTriangles, 1);
  assert.equal(result.openEdges, 0);
  assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.invertedClosedComponents, 0);
  assert.equal(result.openComponents, 0);
});

test('Geschlossener invertierter Würfel meldet invertedClosedComponents=1', () => {
  const result = inspectStlExportMesh(invertedCube());
  assert.equal(result.invertedClosedComponents, 1);
  assert.equal(result.openEdges, 0);
  assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.degenerateTriangles, 0);
  assert.equal(result.openComponents, 0);
});

test('Offene flache Komponente hat kein Vorzeichenbefund', () => {
  const result = inspectStlExportMesh(singleTriangle());
  assert.equal(result.openComponents, 1);
  assert.equal(result.openEdges, 3);
  assert.equal(result.invertedClosedComponents, 0);
});

test('Positive dünne Dreiecke liefern nur Nullen', () => {
  const result = inspectStlExportMesh(thinBox());
  assert.equal(result.openEdges, 0);
  assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.degenerateTriangles, 0);
  assert.equal(result.invertedClosedComponents, 0);
  assert.equal(result.openComponents, 0);
});

test('Zwei getrennte Würfel: einer invertiert → invertedClosedComponents=1', () => {
  const result = inspectStlExportMesh(twoCubesOneInverted());
  assert.equal(result.invertedClosedComponents, 1);
  assert.equal(result.openComponents, 0);
  assert.equal(result.openEdges, 0);
  assert.equal(result.nonManifoldEdges, 0);
  assert.equal(result.degenerateTriangles, 0);
});

test('Ergebnis enthält nur ganzzahlige Felder', () => {
  const result = inspectStlExportMesh(unitCube());
  assert.equal(typeof result.openEdges, 'number');
  assert.equal(Number.isInteger(result.openEdges), true);
  assert.equal(typeof result.nonManifoldEdges, 'number');
  assert.equal(Number.isInteger(result.nonManifoldEdges), true);
  assert.equal(typeof result.degenerateTriangles, 'number');
  assert.equal(Number.isInteger(result.degenerateTriangles), true);
  assert.equal(typeof result.invertedClosedComponents, 'number');
  assert.equal(Number.isInteger(result.invertedClosedComponents), true);
  assert.equal(typeof result.openComponents, 'number');
  assert.equal(Number.isInteger(result.openComponents), true);
});

test('Ungültige Eingabe wirft Fehler', () => {
  assert.throws(() => inspectStlExportMesh(null));
  assert.throws(() => inspectStlExportMesh(undefined));
  assert.throws(() => inspectStlExportMesh({}));
  assert.throws(() => inspectStlExportMesh({ vertices: [], triangles: [] }));
});

test('Koordinaten und Indizes bleiben unverändert', () => {
  const mesh = { vertices: [0, 0, 0, 1, 0, 0, 0, 1, 0], triangles: [0, 1, 2] };
  const before = { v: [...mesh.vertices], t: [...mesh.triangles] };
  inspectStlExportMesh(mesh);
  assert.deepEqual(mesh.vertices, before.v);
  assert.deepEqual(mesh.triangles, before.t);
});

test('export reports the topology limit and still propagates invalid input', () => {
  const mesh = unitCube();
  mesh.triangles = Array.from({ length: 500001 * 3 }, (_, i) => i % 3);
  assert.deepEqual(stlMeshWarning('Large', mesh), { partName: 'Large', code: 'STL_DIAGNOSIS_LIMIT' });
  assert.throws(() => stlMeshWarning('Invalid', { vertices: [], triangles: [] }));
});
