import { repairFassungFromReport, meshRepairFassungSummary } from './mesh-repair-fassung.js';

export const hasLocalStlConverter = () => typeof globalThis.window?.offlinecadDesktop?.convertStl === 'function';

const finiteNumber = (value) => {
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/**
 * The selected mesh uses the same repair-ready default as the file entry until
 * the user changes the mesh repair setting explicitly. The small separate
 * marker keeps that choice without rewriting the versioned workflow store, so
 * older settings stay readable and are not changed during startup.
 */
export const MESH_REPAIR_CHOICE_KEY = 'offlinecad-workflow-mesh-repair-v1';
export function createStlWorkflowSettings(settings, storage, key = MESH_REPAIR_CHOICE_KEY) {
  const chosen = () => storage.getItem(key) === '1';
  const choose = () => storage.setItem(key, '1');
  const current = () => {
    const value = settings.get();
    if (!chosen() && value?.conversion) value.conversion.meshRepair = true;
    return value;
  };
  return {
    ...settings,
    meshRepairExplicit: chosen,
    get: current,
    set(value) {
      const before = current().conversion?.meshRepair,
        result = settings.set(value);
      if (!chosen() && value?.conversion?.meshRepair !== before) choose();
      return result;
    },
    update(patch) {
      const result = settings.update(patch);
      if (patch?.conversion && Object.hasOwn(patch.conversion, 'meshRepair')) choose();
      return result;
    },
    reset() {
      storage.removeItem(key);
      return settings.reset();
    },
  };
}

function staleSourceError() {
  const error = Error('Quellnetz oder Projekt geändert. Das Netz erneut auswählen.');
  error.code = 'STL_SOURCE_STALE';
  return error;
}

/** One option plan for Datei → CAD and Netz → CAD-Kopie. */
export function localStlEntryPlan({
  boundSource = null,
  workflowSettings = null,
  initialOptions = {},
  revision = null,
  meshRepairExplicit = workflowSettings?.meshRepairExplicit?.() === true,
} = {}) {
  if (boundSource && (!boundSource.source || typeof boundSource.source !== 'object'))
    throw Error('Für die Netzübernahme fehlt der Quellnachweis.');
  if (boundSource && revision !== null && boundSource.source.revision !== revision) throw staleSourceError();
  const defaults = workflowSettings?.get?.() ?? {},
    conversion = defaults.conversion ?? {},
    intent = boundSource ? 'import' : 'file',
    proof = boundSource?.source?.localRepair ?? null,
    requested = Object.hasOwn(initialOptions ?? {}, 'repair') ? initialOptions.repair : undefined,
    configured =
      intent === 'import' ? (meshRepairExplicit ? (conversion.meshRepair ?? true) : true) : (conversion.repair ?? true),
    repair = proof ? false : requested === undefined ? configured : !!requested,
    options = {
      unit: intent === 'import' ? 1 : (defaults.import?.unit ?? 1),
      tolerance: conversion.tolerance ?? 0.15,
      mode: conversion.mode ?? 'auto',
      fallback: conversion.fallback ?? true,
      ...initialOptions,
      repair,
    };
  // A confirmed repair and the selected scene mesh keep their fixed unit.
  if (intent === 'import') options.unit = 1;
  return {
    intent,
    options,
    proof,
    repair,
    repairLocked: !!proof,
    source: boundSource?.source ?? null,
  };
}

/**
 * The single local converter task behind both desktop entries. A bound scene
 * mesh is only returned while its source and project revision are unchanged.
 */
export function createLocalStlEntryTask({
  desktop = globalThis.window?.offlinecadDesktop,
  file,
  options,
  source = null,
  current = () => true,
  onProgress = () => {},
} = {}) {
  const conversion = createLocalStlConversion({ desktop, onProgress }),
    valid = () => !source || !!current();
  return {
    cancel: conversion.cancel,
    run: async () => {
      if (!file) throw Error('Keine STL-Datei ausgewählt.');
      if (!valid()) throw staleSourceError();
      const value = await conversion.run(file, options);
      if (!valid()) throw staleSourceError();
      return value;
    },
  };
}

/** Understandable preview notes for intended openings and difficult spots. */
export function conversionPreviewNotice(report, deviation = null) {
  if (!report || typeof report !== 'object') return '';
  const notes = [],
    admission = report.repairs?.admission,
    before = finiteNumber(admission?.openings?.before ?? admission?.topology?.before?.openings),
    after = finiteNumber(admission?.openings?.after ?? admission?.topology?.after?.openings);
  if (before !== null && before > 0)
    notes.push(
      after === null || after === before
        ? `${before} gewollte oder belegte Öffnung${before === 1 ? '' : 'en'} bleiben in der Vorschau erhalten.`
        : `Öffnungen im Original: ${before}, im Ergebnis: ${after}. Die Vorschau zeigt die verbliebenen Öffnungen.`,
    );
  if (admission?.openings?.bridged === true)
    notes.push('Eine gewollte Öffnung wurde überbrückt; die Reparatur ist nicht freigegeben.');
  const faceted = (report.bodies ?? []).filter((body) => body?.stage === 'exact').length;
  if (faceted)
    notes.push(
      `${faceted} problematische Stelle${faceted === 1 ? '' : 'n'} bleiben facettiert und sind in der Vorschau als Originalfacetten zu prüfen.`,
    );
  const tolerance = finiteNumber(report.options?.tolerance),
    distances = Array.isArray(deviation?.distances_mm)
      ? deviation.distances_mm.filter((value) => Number.isFinite(value))
      : [];
  if (tolerance !== null && distances.length) {
    const marked = distances.filter((distance) => distance >= tolerance / 2).length;
    if (marked)
      notes.push(
        `${marked} deutliche Abweichungsstelle${marked === 1 ? '' : 'n'} in der Ansicht „Abweichung“ markiert.`,
      );
  }
  const max = finiteNumber(report.deviation?.sampled_max_mm);
  if (max !== null && max > 0) notes.push(`Größte geprüfte Abweichung ${max.toFixed(6)} mm.`);
  return notes.join(' ');
}
export function conversionControls(prefix) {
  return `<label class="dialog-label">Abweichungsbudget (mm)<input id="${prefix}-tolerance" type="number" min="0.0001" max="100" step="0.01" value="0.15"></label><label class="dialog-label">Verfahren<select id="${prefix}-mode"><option value="auto">Automatisch · Flächen, Profile und Freiformen</option><option value="smooth">Gekrümmte Flächen</option><option value="planar">Planare Näherung</option><option value="exact">Originalfacetten</option></select></label><label class="check-line"><input id="${prefix}-fallback" type="checkbox" checked> Facetten als Rückfall erlauben</label><p class="small-note">Zusammenhängende Ebenen, Zylinder, Kegel und geeignete Freiformen werden geprüft. Schwierige Bereiche können facettiert bleiben. Abweichungen sind beidseitige Stichproben gegen die Original-STL, keine garantierten Maximalfehler. Konstruktionshistorie wird nicht wiederhergestellt.</p>`;
}
export function readConversionControls(prefix) {
  const element = (suffix) => document.getElementById(prefix + '-' + suffix),
    tolerance = Number(element('tolerance').value);
  if (!Number.isFinite(tolerance) || tolerance < 0.0001 || tolerance > 100)
    throw Error('Die Toleranz muss zwischen 0,0001 und 100 mm liegen.');
  return { tolerance, mode: element('mode').value, fallback: element('fallback').checked };
}
/** Topology, threshold, both measured directions and the admitted repair version. */
export function repairAdmissionSummary(report) {
  const admission = report?.repairs?.admission;
  if (!admission || typeof admission !== 'object' || Array.isArray(admission)) return '';
  const before = admission.topology?.before,
    after = admission.topology?.after,
    measurement = admission.measurement,
    directions = measurement?.directions,
    parts = [];
  if (before && after)
    parts.push(
      `Netz ${before.faces}→${after.faces} Flächen, ${before.edges}→${after.edges} Kanten, ${before.openings}→${after.openings} Löcher.`,
    );
  if (admission.kind === 'unchanged') parts.push('Netz unverändert; keine Reparaturmessung nötig.');
  else if (directions?.original_to_repaired && directions?.repaired_to_original)
    parts.push(
      `Stichprobe ${Number(measurement.samples_per_direction).toLocaleString('de-DE')} Punkte je Richtung: Original→Reparatur ${Number(directions.original_to_repaired.max_mm).toFixed(6)} mm, Reparatur→Original ${Number(directions.repaired_to_original.max_mm).toFixed(6)} mm.`,
    );
  const outer = measurement?.outer_skin,
    raw = measurement?.raw?.directions;
  if (measurement?.decided_by === 'outer-skin' && outer && raw?.original_to_repaired && raw?.repaired_to_original)
    parts.push(
      `Außenhaut ${outer.method}: ${Number(outer.excluded_faces).toLocaleString('de-DE')} Dreiecke / ${Number(outer.excluded_area_mm2).toFixed(3)} mm² ausgeschlossen, Nachbarschaft ${Number(outer.excluded_neighbourhood_mm).toLocaleString('de-DE')} mm; Rohwert Original→Reparatur ${Number(raw.original_to_repaired.max_mm).toFixed(6)} mm, Reparatur→Original ${Number(raw.repaired_to_original.max_mm).toFixed(6)} mm.`,
    );
  parts.push(`Schwelle ${Number(admission.threshold_mm).toLocaleString('de-DE')} mm.`);
  parts.push(admission.accepted ? 'Übernahme freigegeben.' : `Abgelehnt (${admission.reason ?? 'Budget'}).`);
  if (admission.outside_repair_region?.preserved)
    parts.push(`Außerhalb des Reparaturbereichs ${admission.outside_repair_region.faces} Flächen unverändert.`);
  try {
    const fassung = repairFassungFromReport(report);
    if (fassung) parts.push(`Reparaturfassung ${meshRepairFassungSummary(fassung)}.`);
  } catch {
    // An absent or stale version identifier never hides the measured values.
  }
  return ' ' + parts.join(' ');
}

export function conversionSummary(report) {
  const max = Number(report.deviation?.sampled_max_mm),
    allowance = Number(report.tessellation_allowance_mm);
  const methods = [...new Set(report.bodies.map((body) => body.method))].join('; '),
    faceted = report.bodies.some((body) => body.stage === 'exact');
  return `STL-Konverter ${report.version}: ${report.input_triangles} Dreiecke → ${report.output_faces} CAD-Flächen, ${report.solids} Körper. ${methods}. Stichproben-Abstand maximal ${max.toFixed(6)} mm; Vernetzungsreserve ${allowance.toFixed(6)} mm; Budget ${report.options.tolerance} mm.${faceted ? ' Rundungen bleiben facettiert.' : ''}${repairAdmissionSummary(report)} Keine ursprüngliche Konstruktionshistorie.`;
}
export function createLocalStlConversion({
  desktop = globalThis.window?.offlinecadDesktop,
  onProgress = () => {},
} = {}) {
  const id = crypto.randomUUID();
  let cancelled = false;
  const unsubscribe =
    desktop.onStlProgress?.((value) => {
      if (value.id === id && !cancelled) onProgress(value.message);
    }) ?? (() => {});
  const abort = () => {
    if (cancelled) {
      const e = Error('Konvertierung abgebrochen.');
      e.name = 'AbortError';
      throw e;
    }
  };
  return {
    cancel: () => {
      cancelled = true;
      unsubscribe();
      return desktop.cancelStl({ id });
    },
    run: async (file, options) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        abort();
        const result = await desktop.convertStl({ id, name: file.name, bytes, options });
        abort();
        return result;
      } finally {
        unsubscribe();
      }
    },
  };
}

export function createLocalStlAnalysis({ desktop = globalThis.window?.offlinecadDesktop, onProgress = () => {} } = {}) {
  const id = crypto.randomUUID();
  let cancelled = false;
  const unsubscribe =
    desktop.onStlProgress?.((value) => {
      if (value.id === id && !cancelled) onProgress(value.message);
    }) ?? (() => {});
  const abort = () => {
    if (cancelled) {
      const e = Error('Flächenanalyse abgebrochen.');
      e.name = 'AbortError';
      throw e;
    }
  };
  return {
    cancel: () => {
      cancelled = true;
      unsubscribe();
      return desktop.cancelStl({ id });
    },
    run: async (file, options, { edits = null, commands = [] } = {}) => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        abort();
        const result = await desktop.analyseStl({ id, name: file.name, bytes, options, edits, commands });
        abort();
        return result.analysis;
      } finally {
        unsubscribe();
      }
    },
  };
}
