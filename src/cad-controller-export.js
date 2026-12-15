import { hasCurrentPartSurfaceGroups } from './cad-part-properties.js';
import { meshColorsEnabled } from './mesh-appearance.js';
import { flags } from './organization.js';
import { assertCadDrillSourcesReady } from './cad-drill-source-data.js';
import { assertCadLinkedPatternExportReady } from './cad-linked-pattern-data.js';
import { cadProjectParameterExportProblems } from './cad-project-parameters-export.js';
import { cadContourLinkProblems } from './cad-linked-contours-data.js';
import { cadPoint } from './cad-affine.js';
import { stlMeshWarning } from './cad-stl-export-check.js';
import { cadStlAscii } from './cad-mesh-formats.js';
import { isGeometryRef } from './cad-geometry-ref.js';

export function createCadControllerExport({ alive, store, worker, meshWorker, onBusy, progress, resolveGeometry }) {
  async function meshPartsForExport(project, ids) {
    const selected = project.nodes.filter(
      (node) =>
        node.kind === 'mesh' &&
        node.meshRole !== 'hole' &&
        !flags(node, project).hidden &&
        (!ids || ids.includes(node.id)),
    );
    const referenced = selected.filter((node) => isGeometryRef(node.mesh));
    let hydratedById;
    if (referenced.length) {
      const hydrated = await resolveGeometry(
        project,
        referenced.map(({ id }) => id),
      );
      hydratedById = new Map(hydrated.nodes.map((node) => [node.id, node]));
    }
    const parts = [];
    for (const original of selected) {
      const n = hydratedById?.get(original.id) ?? original;
      const vertices = [];
      for (let i = 0; i < n.mesh.verts.length; i += 3)
        vertices.push(...cadPoint(n.transform, n.mesh.verts.slice(i, i + 3)));
      const triangles = [...n.mesh.triangles];
      const m = n.transform;
      const det =
        m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
      if (det < 0)
        for (let i = 0; i < triangles.length; i += 3)
          [triangles[i + 1], triangles[i + 2]] = [triangles[i + 2], triangles[i + 1]];
      parts.push({ id: n.id, name: n.name, mesh: { vertices, triangles } });
    }
    return parts;
  }

  async function exportModel(options) {
    alive();
    assertExportReady(options);
    const project = store.readSnapshot(),
      revision = store.revision();
    onBusy(true);
    try {
      // Druckmodus: vereinigt explizit ausgewählte sichtbare materielle Netzteile zu einer Druck-STL.
      if (options.format === 'stl' && options.stlMode === 'union-selected-meshes') {
        if (!Array.isArray(options.ids) || options.ids.length < 2)
          throw Object.assign(Error('Druckmodus benötigt mindestens zwei ausgewählte Netzteile.'), {
            code: 'STL_PRINT_SELECTION_REQUIRED',
          });
        const parts = await meshPartsForExport(project, options.ids);
        if (parts.length < 2)
          throw Object.assign(Error('Druckmodus benötigt mindestens zwei sichtbare materielle Netzteile.'), {
            code: 'STL_PRINT_SELECTION_REQUIRED',
          });
        if (store.revision() !== revision)
          throw Object.assign(Error('Projekt während des Exports geändert.'), { code: 'STALE_REVISION' });
        const union = await meshWorker.run({ job: 'exportStlUnion', parts }, { revision, progress });
        if (store.revision() !== revision)
          throw Object.assign(Error('Projekt während des Exports geändert. Erneut exportieren.'), {
            code: 'STALE_REVISION',
          });
        const warnings = parts.map(({ name, mesh }) => stlMeshWarning(name, mesh)).filter(Boolean);
        const data = new TextEncoder().encode(cadStlAscii([{ name: project.name, mesh: union.mesh }]));
        return { data, extension: 'stl', mime: 'model/stl', warnings };
      }
      let meshColorParts;
      if (['obj', '3mf', 'gltf', 'glb'].includes(options.format)) {
        const ids = project.nodes
          .filter(
            (n) =>
              n.kind === 'mesh' &&
              !hasCurrentPartSurfaceGroups(n) &&
              meshColorsEnabled(n) &&
              n.meshRole !== 'hole' &&
              !flags(n, project).hidden &&
              (!options.ids || options.ids.includes(n.id)),
          )
          .map((n) => n.id);
        if (ids.length)
          meshColorParts = await meshWorker.run(
            { job: 'toolsQuery', kind: 'colors', ids, project },
            { revision, progress },
          );
      }
      if (store.revision() !== revision)
        throw Object.assign(Error('Projekt während des Exports geändert.'), { code: 'STALE_REVISION' });
      const result = await worker.run(
        { job: 'exportModel', project, options: { ...options, meshColorParts } },
        { revision, progress },
      );
      if (store.revision() !== revision)
        throw Object.assign(Error('Projekt während des Exports geändert. Erneut exportieren.'), {
          code: 'STALE_REVISION',
        });
      if (options.format === 'stl') {
        const parts = await meshPartsForExport(project, options.ids);
        if (store.revision() !== revision)
          throw Object.assign(Error('Projekt während des Exports geändert.'), { code: 'STALE_REVISION' });
        if (parts.length) {
          const warnings = await meshWorker.run({ job: 'diagnoseStlExport', parts }, { revision, progress });
          if (store.revision() !== revision)
            throw Object.assign(Error('Projekt während des Exports geändert. Erneut exportieren.'), {
              code: 'STALE_REVISION',
            });
          if (warnings?.length) return { ...result, warnings };
        }
      }
      return result;
    } finally {
      onBusy(store.state().busy);
    }
  }
  function assertExportReady(options = {}) {
    alive();
    const current = store.readSnapshot();
    assertCadDrillSourcesReady(current, options);
    assertCadLinkedPatternExportReady(current, options);
    const problems = cadProjectParameterExportProblems(current, options);
    if (problems.length)
      throw Object.assign(
        Error(
          'Betroffene Projektparameter oder Varianten zuerst aktualisieren oder den verlorenen Bezug ausdrücklich lösen. ' +
            problems[0].message,
        ),
        { code: 'PARAMETERS_UPDATE_REQUIRED', problems },
      );
    const contours = cadContourLinkProblems(current, current.contourLinks, options);
    if (contours.length)
      throw Object.assign(
        Error(
          'Betroffene Konturverknüpfungen zuerst aktualisieren, neu zuordnen oder ausdrücklich lösen. ' +
            contours[0].message,
        ),
        { code: 'CONTOUR_UPDATE_REQUIRED', problems: contours },
      );
    return true;
  }
  return { exportModel, assertExportReady };
}
