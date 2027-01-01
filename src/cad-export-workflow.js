import { easyExportIds } from './cad-easy-domain.js';
import { exportCadProjectSvg } from './cad-svg-export.js';
import { cadExchangeSkippedConnectionsText } from './cad-exchange-project-motion.js';

export function createCadExportWorkflow({
  project,
  activeEasyKind,
  getEasyDomainRevision,
  quality,
  controller,
  download,
  prepareDialog,
  modal,
  $,
  workflowSettings,
  getModalSequence,
  safe,
  selected,
  profileExport,
  getSelection,
  exportSvg = exportCadProjectSvg,
}) {
  async function exportModel(
    format,
    { ids, quality: exportQuality = quality.get().export, current = () => true, stlMode } = {},
  ) {
    const stepAssembly = format === 'step-assembly';
    if (stepAssembly) format = 'step';
    if (format === 'fnexchange' && activeEasyKind() === 'mesh')
      throw Error('Das Formnaro-Austauschpaket benötigt CAD-Körper. Zum CAD-Bereich wechseln.');
    ids = easyExportIds(project(), activeEasyKind(), ids, format);
    const domainRevision = getEasyDomainRevision(),
      originalCurrent = current;
    current = () => domainRevision === getEasyDomainRevision() && originalCurrent();
    if (format === 'svg') {
      const result = await exportSvg(controller, { ids, quality: exportQuality });
      if (!current()) return { canceled: true };
      await download(result.svg, project().name + '.svg', 'image/svg+xml', { numbered: true });
      return result;
    }
    const result = await controller.exportModel({
      format,
      ids,
      quality: exportQuality,
      ...(stepAssembly ? { stepAssembly } : {}),
      ...(stlMode ? { stlMode } : {}),
    });
    if (!current()) return { canceled: true };
    const saved = await download(result.data, project().name + '.' + result.extension, result.mime, { numbered: true });
    if (saved?.saved === false) return { canceled: true };
    return result;
  }

  function exportDialog() {
    prepareDialog();
    modal(
      'Modell exportieren',
      '<p>Exportiert werden dauerhaft sichtbare Teile. STL und OBJ enthalten CAD-Körper und Netzteile. 3MF, GLB und glTF enthalten zusätzlich Ansichtsvorlagen. STEP enthält native CAD-Körper. Das Formnaro-Austauschpaket enthält STEP-Geometrie mit Manifest für Fusion. Lose Lochteile werden ausgelassen. Die Auswahlisolation begrenzt nur die Ansicht.</p><label class="dialog-label">Format<select id="export-format"><option value="stl">STL · 3D-Druck</option><option value="step">STEP · CAD-Körper</option><option value="step-assembly">STEP · Baugruppenbaum</option><option value="fnexchange">fnexchange · Formnaro-Austauschpaket</option><option value="obj">OBJ + MTL</option><option value="3mf">3MF · Farben</option><option value="glb">GLB · Darstellung in einer Datei</option><option value="gltf">glTF · Darstellung</option><option value="svg">SVG · CAD- und Netzprojektion</option><option value="profile-svg">SVG · Schnittkontur 1:1</option><option value="profile-dxf">DXF · Schnittkontur 1:1</option><option value="profile-dxf-polylines">DXF · Geschlossene Polylinien 1:1</option></select></label><label class="dialog-label" id="export-profile-source-label" hidden>Konturquelle<select id="export-profile-source"><option value="face">Ebene CAD-Fläche anklicken</option><option value="sketch">Ausgewählte Skizze</option></select></label><label class="dialog-label">Umfang<select id="export-scope"><option value="all">Sichtbare Teile</option><option value="selection">Ausgewählte Teile</option></select></label><label class="dialog-label" id="export-union-label" hidden><input type="checkbox" id="export-union-meshes"> Ausgewählte Netzteile vereinigen</label><label class="dialog-label">Export-Abweichung (mm)<input id="export-deflection" type="number" min="0.0000001" step="0.001"></label><label class="dialog-label">Export-Winkel (Grad)<input id="export-angle" type="number" min="0.01" max="90"></label><p id="export-status" role="status"></p><div class="modal-actions"><button id="export-confirm" class="primary">Exportieren</button></div>',
    );
    $('export-format').value = workflowSettings.get().export.format;
    $('export-scope').value = workflowSettings.get().export.scope;
    $('export-deflection').value = quality.get().export.deflection;
    $('export-angle').value = quality.get().export.angleDegrees;
    if (activeEasyKind()) {
      const mesh = activeEasyKind() === 'mesh';
      if (mesh)
        for (const option of $('export-format').querySelectorAll(
          '[value^=step], [value=fnexchange], [value^="profile-"]',
        ))
          option.remove();
      if (!$('export-format').value) $('export-format').value = 'stl';
      $('export-scope').querySelector('[value=all]').textContent = mesh ? 'Sichtbare Netzteile' : 'Sichtbare CAD-Teile';
      $('modal-body').querySelector('p').textContent = mesh
        ? 'Exportiert nur die sichtbaren Netzteile dieses Arbeitsbereichs.'
        : 'Exportiert nur die sichtbaren CAD-Teile dieses Arbeitsbereichs.';
    }
    const session = getModalSequence(),
      dialog = $('modal'),
      status = $('export-status');
    const current = () => session === getModalSequence() && status.isConnected && dialog.open;
    const format = $('export-format'),
      profileMode = () => format.value.startsWith('profile-'),
      button = $('export-confirm');
    const unionLabel = $('export-union-label'),
      unionBox = $('export-union-meshes'),
      scopeSelect = $('export-scope');
    const unionAvailable = () => format.value === 'stl' && scopeSelect.value === 'selection';
    const syncUnion = () => {
      if (!unionLabel) return;
      unionLabel.hidden = !unionAvailable();
      if (!unionAvailable()) unionBox.checked = false;
    };
    const syncFormat = () => {
      const profile = profileMode();
      const source = $('export-profile-source-label');
      if (source) {
        source.hidden = !profile;
        for (const id of ['export-scope', 'export-deflection', 'export-angle']) $(id).closest('label').hidden = profile;
        button.textContent = profile && $('export-profile-source').value === 'face' ? 'Fläche wählen' : 'Exportieren';
      }
      status.textContent = '';
      syncUnion();
    };
    format.onchange = syncFormat;
    scopeSelect.onchange = () => {
      syncFormat();
      syncUnion();
    };
    const source = $('export-profile-source');
    if (source) source.onchange = syncFormat;
    syncFormat();
    syncUnion();
    button.onclick = () =>
      safe(async () => {
        if (!current()) return;
        status.textContent = '';
        try {
          if (profileMode()) {
            const extension = format.value.slice('profile-'.length);
            if ($('export-profile-source').value === 'face') {
              profileExport.pickFace(extension);
              dialog.close();
            } else {
              const result = await profileExport.saveSelection(getSelection(), extension);
              if (current() && !result?.canceled) dialog.close();
            }
            return;
          }
          const ids =
            $('export-scope').value === 'selection'
              ? selected({ roots: true }).map((value) => value.node.id)
              : undefined;
          const stlOptions =
            $('export-format').value === 'stl' && $('export-scope').value === 'selection' && unionBox.checked
              ? { stlMode: 'union-selected-meshes' }
              : {};
          const result = await exportModel($('export-format').value, {
            ids,
            quality: {
              deflection: Number($('export-deflection').value),
              angleDegrees: Number($('export-angle').value),
            },
            current,
            ...stlOptions,
          });
          if (!current()) return;
          if (result?.canceled) {
            status.textContent = 'Export abgebrochen.';
            return;
          }
          const skipped = result?.skippedConnections ?? result?.mapping?.skippedConnections ?? [];
          if (skipped.length) {
            // A successful partial download keeps the dialog open, so the user
            // sees exactly which connections the package left out.
            status.textContent = cadExchangeSkippedConnectionsText(skipped);
            return;
          }
          if (result?.warnings?.length) {
            status.textContent =
              'STL gespeichert. ' +
              result.warnings
                .map((w) =>
                  w.reason
                    ? w.partName + ' · ' + w.reason
                    : w.code === 'STL_DIAGNOSIS_LIMIT'
                      ? `${w.partName}: Netz für die automatische Prüfung zu groß`
                      : `${w.partName}: ${w.count} Netzproblem${w.count !== 1 ? 'e' : ''}`,
                )
                .join(' · ');
            return;
          }
          if (current()) dialog.close();
        } catch (error) {
          if (!current()) return;
          const isStl = $('export-format').value === 'stl';
          const unionError =
            isStl && (error.code === 'STL_UNION_FAILED' || error.code === 'STL_PRINT_SELECTION_REQUIRED');
          if (profileMode() || ['SVG_OPEN_MESH', 'SVG_INVALID_MESH'].includes(error.code) || unionError) {
            status.textContent = error.message;
            return;
          }
          throw error;
        }
      });
  }

  return { exportModel, exportDialog };
}
