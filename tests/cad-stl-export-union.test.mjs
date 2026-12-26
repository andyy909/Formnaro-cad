import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { unionStlExportMeshes } from '../src/cad-stl-export-union.js';

// Manifold-Kern wie in den Netz-Workern initialisiert, hier direkt im Node-Test
// (kein Electron, kein CAD-Worker nötig).
const wasmFile = fileURLToPath(await import.meta.resolve('manifold-3d/manifold.wasm'));
const Module = (await import('manifold-3d/manifold')).default;
const kernel = await Module({ wasmBinary: new Uint8Array(readFileSync(wasmFile)) });
kernel.setup();

const CUBE_VERTS = [
  0, 0, 0, 0, 0, 1, 0, 1, 0, 0, 1, 1,
  1, 0, 0, 1, 0, 1, 1, 1, 0, 1, 1, 1,
];
// Geschlossener Einheitswürfel, nach Außen orientiert (Manifold-Konvention).
const CUBE_TRIS = [
  1, 0, 4, 2, 4, 0, // Front (y = 0)
  1, 3, 0, 3, 1, 5, // Links (x = 0)
  3, 2, 0, 3, 7, 2, // Rückseite (y = 1)
  5, 4, 6, 5, 1, 4, // Boden (z = 0)
  6, 4, 2, 7, 6, 2, // Rechts (x = 1)
  7, 3, 5, 7, 5, 6, // Deckel (z = 1)
];

function cubeMesh(dx = 0, dy = 0, dz = 0) {
  const vertices = [];
  for (let i = 0; i < CUBE_VERTS.length; i += 3) {
    vertices.push(CUBE_VERTS[i] + dx, CUBE_VERTS[i + 1] + dy, CUBE_VERTS[i + 2] + dz);
  }
  return { vertices, triangles: [...CUBE_TRIS] };
}

// Geschlossener Würfel ohne Deckelfläche: offene Außenseite.
function openBoxMesh() {
  // Geschlossener Würfel minus die beiden Deckel-Dreiecke (z = 1): offene Außenseite.
  return {
    vertices: [...CUBE_VERTS],
    triangles: CUBE_TRIS.filter((_, flatIndex) => {
      const triangle = Math.floor(flatIndex / 3);
      return triangle !== 3 && triangle !== 11;
    }), // Dreiecke 4 und 12 (0-basiert 3 und 11) sind der Deckel (z = 1)
  };
}

function part(mesh, id = 'teil', name = 'Teil') {
  return { id, name, mesh };
}

function assertUnionFailed(call, contains) {
  let error;
  try {
    call();
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'Erwarteter STL_UNION-Fehler wurde nicht geworfen.');
  assert.strictEqual(error.code, 'STL_UNION_FAILED');
  assert.ok(typeof error.message === 'string' && error.message.length > 0, 'Die Fehlermeldung muss verständlich sein.');
  if (contains) assert.match(error.message, new RegExp(contains, 'i'));
  return error;
}

function checkedVolume(mesh) {
  const shape = kernel.Manifold.ofMesh(
    new kernel.Mesh({
      numProp: 3,
      vertProperties: new Float32Array(mesh.vertices),
      triVerts: new Uint32Array(mesh.triangles),
    }),
  );
  try {
    assert.strictEqual(shape.status(), 'NoError');
    return shape.volume();
  } finally {
    shape.delete();
  }
}

test('zwei flächig aneinanderliegende geschlossene Würfel ergeben eine Hülle mit erwartetem Volumen und ohne innere Kontaktflächen', () => {
  const parts = [part(cubeMesh(), 'a', 'Würfel A'), part(cubeMesh(1, 0, 0), 'b', 'Würfel B')];
  const before = structuredClone(parts);
  const result = unionStlExportMeshes(kernel, parts);
  assert.deepEqual(parts, before, 'Eingabe-Netze dürfen nicht verändert werden.');
  assert.ok(Array.isArray(result.vertices) && result.vertices.length % 3 === 0);
  assert.ok(Array.isArray(result.triangles) && result.triangles.length % 3 === 0);
  // Zwei Einheitswürfel: die 4 Dreiecke der beiden geteilten Kontaktflächen
  // (x = 1) werden entfernt; die Hülle hat 20 Dreiecke, 12 Spitzen und Volumen 2.
  // Zwei Einheitswürfel: die 4 Dreiecke der beiden geteilten Kontaktflächen
  // (x = 1) werden entfernt; die Hülle hat 20 Dreiecke (60 Indizes), 12 Spitzen (36 Koordinaten)
  // und Volumen 2 mm³.
  assert.strictEqual(result.triangles.length, 60, 'Keine inneren Kontaktflächen mehr in der Hülle.');
  assert.strictEqual(result.vertices.length, 36);
  assert.ok(Math.abs(checkedVolume(result) - 2) < 1e-6, 'Erwartetes Volumen der Vereinigung: 2 mm³.');
  // Kein Dreieck der Hülle liegt mehr in der ehemaligen Kontaktfläche x = 1.
  let contactTriangles = 0;
  for (let i = 0; i < result.triangles.length; i += 3) {
    const points = result.triangles.slice(i, i + 3).map((index) => result.vertices.slice(index * 3, index * 3 + 3));
    if (points.every((point) => point[0] === 1)) contactTriangles++;
  }
  assert.strictEqual(contactTriangles, 0, 'Die ehemalige Kontaktfläche ist innen nicht mehr enthalten.');
});

test('überlappende Würfel ergeben das Volumen der Vereinigung', () => {
  const result = unionStlExportMeshes(kernel, [part(cubeMesh()), part(cubeMesh(0.5, 0, 0))]);
  // Vereinigung = [0, 1.5] x [0, 1] x [0, 1], Volumen 1.5 mm³
  assert.ok(Math.abs(checkedVolume(result) - 1.5) < 1e-6);
  assert.strictEqual(result.triangles.length % 3, 0);
});

test('getrennte Würfel werden nicht stillschweigend vereinigt', () => {
  const error = assertUnionFailed(
    () => unionStlExportMeshes(kernel, [part(cubeMesh()), part(cubeMesh(3, 0, 0))]),
    /getrennt|mehrere|hüllen|außenhüllen/i,
  );
  assert.ok(error.cause || error.message, 'Blocker ist reproduzierbar.');
});

test('drei aneinandergereihte Würfel ergeben einen zusammenhängenden Körper', () => {
  const result = unionStlExportMeshes(kernel, [
    part(cubeMesh()),
    part(cubeMesh(1, 0, 0)),
    part(cubeMesh(2, 0, 0)),
  ]);
  // Cuboid 3 x 1 x 1: 14 Außenflächen · 2 Dreiecke = 28 Dreiecke (84 Indizes), 16 Spitzen (48 Koordinaten),
  // keine Dreiecke mehr in den ehemaligen Kontaktflächen x = 1 und x = 2.
  assert.strictEqual(result.triangles.length, 84);
  assert.ok(Math.abs(checkedVolume(result) - 3) < 1e-6);
  for (const plane of [1, 2]) {
    let contactTriangles = 0;
    for (let i = 0; i < result.triangles.length; i += 3) {
      const points = result.triangles.slice(i, i + 3).map((index) => result.vertices.slice(index * 3, index * 3 + 3));
      if (points.every((point) => point[0] === plane)) contactTriangles++;
    }
    assert.strictEqual(contactTriangles, 0, `Keine Dreiecke mehr in der ehemaligen Kontaktfläche x = ${plane}.`);
  }
});

test('relevanter Weltversatz wird beibehalten, keine stille Ortsänderung', () => {
  const offset = [123456, 78901, -3450];
  const result = unionStlExportMeshes(kernel, [
    part(cubeMesh(...offset)),
    part(cubeMesh(offset[0] + 1, offset[1], offset[2])),
  ]);
  assert.ok(Math.abs(checkedVolume(result) - 2) < 1e-6);
  // Die erste Spitze des ersten Würfels muss am versetzten Ursprung liegen
  // (bis auf die dokumentierte Float32-Rundung).
  const tolerance = 0.02;
  assert.ok(Math.abs(result.vertices[0] - offset[0]) < tolerance, 'X-Versatz beibehalten.');
  assert.ok(Math.abs(result.vertices[1] - offset[1]) < tolerance, 'Y-Versatz beibehalten.');
  assert.ok(Math.abs(result.vertices[2] - offset[2]) < tolerance, 'Z-Versatz beibehalten.');
});

test('offenes Eingangsnetz wird nicht stillschweigend entfernt', () => {
  assertUnionFailed(
    () => unionStlExportMeshes(kernel, [part(openBoxMesh(), 'open', 'Offener Würfel')]),
    /geschlossen|Netz|manifold/i,
  );
});

test('ungültige Eingaben werden mit STL_UNION_FAILED abgelehnt', () => {
  const valid = part(cubeMesh());
  assertUnionFailed(() => unionStlExportMeshes(undefined, [valid]), /Kern/);
  assertUnionFailed(() => unionStlExportMeshes({}, [valid]), /Kern/);
  assertUnionFailed(() => unionStlExportMeshes(kernel, []), /mindestens ein Netzteil/);
  assertUnionFailed(() => unionStlExportMeshes(kernel, null), /Array/);

  const badIndex = part(cubeMesh());
  badIndex.mesh.triangles[0] = 8; // außerhalb des Vertexbereichs
  assertUnionFailed(() => unionStlExportMeshes(kernel, [badIndex]), /Index|index|Bereich/);

  const badCoords = part(cubeMesh());
  badCoords.mesh.vertices[0] = NaN;
  assertUnionFailed(() => unionStlExportMeshes(kernel, [badCoords]), /Koordinaten/);

  const noMesh = { id: 'x', name: 'Ohne Netz' };
  assertUnionFailed(() => unionStlExportMeshes(kernel, [noMesh]), /mesh/);
});

test('Rückgabe ist ein neues Mesh ohne native Handles, Eingabe bleibt unverändert', () => {
  const parts = [part(cubeMesh()), part(cubeMesh(1, 0, 0))];
  const before = structuredClone(parts);
  const result = unionStlExportMeshes(kernel, parts);
  assert.deepEqual(parts, before);
  assert.notDeepEqual(result.vertices, parts[0].mesh.vertices);
  assert.notDeepEqual(result.triangles, parts[0].mesh.triangles);
  assert.ok(result.vertices.every((value) => Number.isFinite(value)));
  assert.ok(result.triangles.every((index) => Number.isInteger(index)));
});

test('closed cavity is retained, a floating solid inside it is rejected', () => {
  const outer = kernel.Manifold.cube(10, true);
  const inner = kernel.Manifold.cube(6, true);
  const hollow = outer.subtract(inner);
  try {
    const raw = hollow.getMesh();
    const box = part({ vertices: Array.from(raw.vertProperties), triangles: Array.from(raw.triVerts) });
    const joined = unionStlExportMeshes(kernel, [box, part(cubeMesh(4.5))]);
    assert.ok(Math.abs(checkedVolume(joined) - 784.5) < 1e-6);
    assertUnionFailed(() => unionStlExportMeshes(kernel, [box, part(cubeMesh())]), /getrennt/);
  } finally {
    hollow.delete();
    inner.delete();
    outer.delete();
  }
});
