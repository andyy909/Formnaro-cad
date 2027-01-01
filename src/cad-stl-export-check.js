import { solidGeometryIssue } from './mesh-solid-audit.js';
import { buildMeshSelectionTopology } from './mesh-selection-data.js';

/** Exact-coordinate union-find over face indices; linear memory. */
function unionFind(size) {
  const p = Uint32Array.from({ length: size }, (_, i) => i);
  const find = (i) => {
    let root = i;
    while (p[root] !== root) root = p[root];
    while (p[i] !== i) {
      const next = p[i];
      p[i] = root;
      i = next;
    }
    return root;
  };
  return {
    find,
    join(a, b) {
      a = find(a);
      b = find(b);
      if (a !== b) p[Math.max(a, b)] = Math.min(a, b);
    },
  };
}

/** Signed volume of one closed component via divergence theorem. */
function signedVolume(verts, tris, faces) {
  let volume = 0;
  for (const f of faces) {
    const a = tris[f * 3],
      b = tris[f * 3 + 1],
      c = tris[f * 3 + 2];
    const p0x = verts[a * 3],
      p0y = verts[a * 3 + 1],
      p0z = verts[a * 3 + 2];
    const p1x = verts[b * 3],
      p1y = verts[b * 3 + 1],
      p1z = verts[b * 3 + 2];
    const p2x = verts[c * 3],
      p2y = verts[c * 3 + 1],
      p2z = verts[c * 3 + 2];
    volume += (p0x * (p1y * p2z - p1z * p2y) + p0y * (p1z * p2x - p1x * p2z) + p0z * (p1x * p2y - p1y * p2x)) / 6;
  }
  return volume;
}

/**
 * Topologieprüfung je STL-Export-Teil.
 *
 * Mesh: {vertices: number[], triangles: number[]} – flache Koordinaten,
 * nullbasierte Indextripel. Koordinaten und Indizes bleiben unverändert.
 * Gemeinsame Punkte positionsbasiert erkannt, exakt gleiche Punkte
 * logisch zusammengeführt (kein automatisches Toleranzverschweißen).
 *
 * Ergebnis: ganzzahlige Befunde openEdges, nonManifoldEdges,
 * degenerateTriangles, invertedClosedComponents, openComponents.
 *
 * Kein Selbstüberschneidungsbefund, kein Vorzeichenbefund für offene
 * Komponenten. Speicher linear in Eingabegröße.
 */
export function inspectStlExportMesh(mesh) {
  return exportTopology(mesh).diagnosis;
}

function exportTopology(mesh) {
  if (!mesh || typeof mesh !== 'object') throw Error('inspectStlExportMesh: Netzdaten fehlen.');
  if (!Array.isArray(mesh.vertices) || !Array.isArray(mesh.triangles))
    throw Error('inspectStlExportMesh: vertices und triangles müssen Arrays sein.');

  const topology = buildMeshSelectionTopology({
    verts: mesh.vertices,
    triangles: mesh.triangles,
  });

  const { triangles: triCount, bad, edges } = topology;
  const { vertices: verts, triangles: tris } = mesh;

  // Degenerate Dreiecke (doppelte Indizes oder Null-Fläche)
  const degenerateTriangles = topology.diagnostics.degenerateCount;

  // Nicht-manifold Kanten: mehr als zwei incident faces
  let nonManifoldEdges = 0;
  // Offene Kanten: genau ein incident valides face
  let openEdges = 0;
  for (const edge of edges.values()) {
    if (edge.incidents.length > 2) nonManifoldEdges++;
    if (edge.incidents.length === 1 && !bad[edge.incidents[0].face]) openEdges++;
  }

  // Verbundene Komponenten über Kanten-Inzidenz (alle Kanten, nicht nur manifold)
  const uf = unionFind(triCount);
  for (const edge of edges.values()) {
    const incidents = edge.incidents;
    for (let i = 1; i < incidents.length; i++) {
      const f0 = incidents[0].face,
        f1 = incidents[i].face;
      if (!bad[f0] && !bad[f1]) uf.join(f0, f1);
    }
  }

  // Gültige Faces nach Komponenten-Wurzel gruppieren
  const byRoot = new Map();
  for (let face = 0; face < triCount; face++) {
    if (bad[face]) continue;
    const root = uf.find(face);
    const list = byRoot.get(root) ?? [];
    list.push(face);
    byRoot.set(root, list);
  }

  // Merke für jedes Face, ob es eine offene Randkante hat
  const faceHasBoundary = new Uint8Array(triCount);
  for (const edge of edges.values()) {
    if (edge.incidents.length === 1 && !bad[edge.incidents[0].face]) {
      faceHasBoundary[edge.incidents[0].face] = 1;
    }
  }

  let openComponents = 0;
  let invertedClosedComponents = 0;

  for (const faces of byRoot.values()) {
    let hasBoundary = false;
    for (const face of faces) {
      if (faceHasBoundary[face]) {
        hasBoundary = true;
        break;
      }
    }

    if (hasBoundary) {
      // Offene Komponente: kein Vorzeichenbefund
      openComponents++;
    } else {
      // Geschlossene Komponente: Orientierung über signiertes Volumen prüfen
      const volume = signedVolume(verts, tris, faces);
      if (volume < 0) invertedClosedComponents++;
    }
  }

  const diagnosis = {
    openEdges,
    nonManifoldEdges,
    degenerateTriangles,
    invertedClosedComponents,
    openComponents,
  };
  return { topology, diagnosis };
}

export function stlMeshWarning(partName, mesh) {
  // Keep the memory bound of the selection topology without blocking a valid export.
  let diagnosis, topology;
  try {
    ({ diagnosis, topology } = exportTopology(mesh));
  } catch (error) {
    if (error.code !== 'MESH_SELECTION_LIMIT') throw error;
    return { partName, code: 'STL_DIAGNOSIS_LIMIT' };
  }
  const { openEdges, nonManifoldEdges, degenerateTriangles, invertedClosedComponents, openComponents } = diagnosis;
  const count = openEdges + nonManifoldEdges + degenerateTriangles + openComponents;
  if (count) return { partName, code: 'STL_MESH_DIAGNOSIS', count: count + invertedClosedComponents };
  const issue = solidGeometryIssue(topology.mesh, topology);
  if (!issue) return null;
  if (issue.code === 'incomplete') return { partName, code: 'STL_DIAGNOSIS_LIMIT', reason: issue.reason };
  return { partName, code: 'STL_MESH_DIAGNOSIS', count: 1, reason: issue.reason };
}
