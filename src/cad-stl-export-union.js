// B05 · Gezielte Vereinigung ausgewählter STL-Netzteile für den Druckexport.
// Kombiniert bereits transformierte Netzteile mit dem vorhandenen Manifold-Kern
// zu einem neuen geschlossenen Netz. Kein Remesh-Fallback, keine stillen
// Änderungen an Eingaben, Einheiten oder Indizes.
//
// Präzision (Eingabe / Ausgabe):
// - Geometrie in Millimetern. Mesh = {vertices: number[], triangles: number[]}
//   mit flachen Koordinaten in doppelter Genauigkeit (IEEE 754) und
//   Null-basierten Indextripeln. Keine Umrechnung, keine Orts- oder
//   Indexverschiebung; die Eingabe-Netze werden nicht verändert.
// - Der Manifold-Kern speichert Spitzen als Float32 (einfache Genauigkeit).
//   Eingabekoordinaten werden beim Einlesen auf Float32 gerundet; die Ausgabe
//   enthält diese Float32-Werte als Zahlen. Bei typischen Druckteil-
//   Koordinaten (< 10^5 mm) liegt der Rundungsfehler weit unter 0,01 mm.
//   Bei großen Weltversätze steigt der Float32-Abstand (ca. 0,06 mm bei
//   10^5 mm, ca. 0,5 mm bei 10^6 mm); extreme Koordinatbereiche können die
//   Vereinigung scheitern lassen (dann reproducibler Blockfehler
//   STL_UNION_FAILED).
// - Ausgabe ist ein neues Mesh ohne native Handles; der Aufrufer gibt für das
//   Ergebnis nichts frei. Zwischenergebnisse im Kern werden hier freigegeben.

const fail = (message, cause) => {
  const error = new Error(message);
  error.code = 'STL_UNION_FAILED';
  if (cause) error.cause = cause;
  throw error;
};

function partName(part, index) {
  if (part && typeof part === 'object') {
    if (part.name) return part.name;
    if (part.id) return part.id;
  }
  return `Netzteil ${index}`;
}

function validateMeshBuffer(mesh, name) {
  const { vertices, triangles } = mesh;
  if (!Array.isArray(vertices) || vertices.length % 3 !== 0 || vertices.length < 3)
    fail(`${name}: vertices muss ein Array mit 3n endlichen Koordinaten enthalten.`);
  if (!Array.isArray(triangles) || triangles.length % 3 !== 0 || triangles.length < 3)
    fail(`${name}: triangles muss ein Array mit 3n Indizes enthalten.`);
  if (!vertices.every((value) => Number.isFinite(value)))
    fail(`${name}: alle Koordinaten müssen endliche Zahlen in Millimetern sein.`);
  const vertexCount = vertices.length / 3;
  if (!triangles.every((index) => Number.isInteger(index) && index >= 0 && index < vertexCount))
    fail(`${name}: alle Triangle-Indizes müssen nullbasiert und im Vertexbereich liegen.`);
}

// Manifold liefert je geschlossener Oberfläche eine Komponente.
// Innenwände umschließen negatives Volumen, getrennte Körper positives.
function countSolids(result) {
  const shells = result.decompose();
  try {
    return shells.filter((shell) => shell.volume() > 0).length;
  } finally {
    for (const shell of shells) shell.delete();
  }
}

export function unionStlExportMeshes(kernel, parts) {
  const { Manifold, Mesh } = kernel ?? {};
  if (typeof Manifold !== 'function' || typeof Mesh !== 'function')
    fail('Der Manifold-Rechenkern fehlt oder ist nicht initialisiert.');
  if (!Array.isArray(parts) || parts.length === 0)
    fail('Die Vereinigung benötigt mindestens ein Netzteil als Array.');

  const shapes = [];
  let result;
  try {
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const name = partName(part, i);
      if (!part || typeof part !== 'object') fail(`${name}: Objekt mit id, name und mesh erforderlich.`);
      if (!part.mesh || typeof part.mesh !== 'object') fail(`${name}: mesh erforderlich.`);
      validateMeshBuffer(part.mesh, name);

      let shape;
      try {
        shape = Manifold.ofMesh(
          new Mesh({
            numProp: 3,
            vertProperties: new Float32Array(part.mesh.vertices),
            triVerts: new Uint32Array(part.mesh.triangles),
          }),
        );
      } catch (error) {
        fail(`${name}: kein valides geschlossenes Netz (${error.message}).`, error);
      }
      shapes.push(shape);
      if (shape.isEmpty() || shape.status() !== 'NoError' || !(shape.volume() > 0))
        fail(`${name}: kein geschlossener Volumenkörper.`);
    }

    if (shapes.length === 1) {
      result = shapes[0];
    } else {
      try {
        result = Manifold.union(shapes);
      } catch (error) {
        fail(`Vereinigung der Netzteile fehlgeschlagen: ${error.message}`, error);
      }
    }

    if (result.isEmpty() || result.status() !== 'NoError' || !(result.volume() > 0))
      fail('Die Vereinigung ergibt keinen geschlossenen Volumenkörper.');
    const raw = result.getMesh();
    if (!raw || !raw.triVerts || raw.triVerts.length % 3 !== 0 || raw.triVerts.length === 0)
      fail('Die Vereinigung liefert kein auswertbares Netz.');
    const components = countSolids(result);
    if (components !== 1)
      fail(
        `Die Netzteile ergeben ${components} getrennte Außenhüllen statt eines zusammenhängenden Körpers. Getrennte Teile werden nicht stillschweigend vereinigt.`,
      );

    return {
      vertices: Array.from(raw.vertProperties),
      triangles: Array.from(raw.triVerts),
    };
  } catch (error) {
    if (error.code === 'STL_UNION_FAILED') throw error;
    fail(`Vereinigung der Netzteile fehlgeschlagen: ${error.message}`, error);
  } finally {
    for (const shape of shapes) shape.delete();
    if (result && result !== shapes[0]) result.delete();
  }
}
