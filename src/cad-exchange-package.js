import { zipSync, strToU8 } from 'fflate';
import { validateCadExchangeManifest } from './cad-exchange-manifest.js';
import { cadExchangeStepDigest, exportCadExchangeStep } from './cad-exchange-package-step.js';

// A v1 archive carries exactly these two top-level entries. Assembly structure
// and placements stay inside the STEP payload.
export const CAD_EXCHANGE_ARCHIVE_FILES = Object.freeze({
  manifest: 'manifest.json',
  geometry: 'geometry.step',
});
const OPTIONAL_SECTIONS = Object.freeze(['sketches', 'parameters', 'features', 'joints']);

// Optional design sections are accepted as one plain object. The manifest
// validator owns their record rules, so a geometry-only package simply omits
// the object and keeps the geometry-only manifest shape.
function readOptionalSections(source) {
  if (source === undefined) return null;
  if (!source || typeof source !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(source)))
    throw Error('Optionale CAD-Austauschdaten benötigen ein Objekt mit Skizzen, Parametern, Features und Gelenken.');
  const sections = {};
  for (const [key, value] of Object.entries(source)) {
    if (!OPTIONAL_SECTIONS.includes(key))
      throw Error('Unbekannter optionaler Bereich im CAD-Austauschpaket (' + key + ').');
    sections[key] = value;
  }
  return sections;
}

/** Write the v1 archive from an already validated manifest and the exact STEP
 * bytes it describes. Validation, digest and buffer ownership run before any
 * archive bytes are created. */
export async function createCadExchangeArchive(manifest, stepBytes) {
  const validated = validateCadExchangeManifest(manifest);
  if (!(stepBytes instanceof Uint8Array) || !stepBytes.length)
    throw Error('Fehlende STEP-Geometrie im CAD-Austauschpaket.');
  // Keep a private copy so a reused caller buffer cannot alter stored bytes.
  const bytes = new Uint8Array(stepBytes);
  if ((await cadExchangeStepDigest(bytes)) !== validated.step.sha256)
    throw Error('Die STEP-Geometrie stimmt nicht mit der SHA-256-Prüfsumme im CAD-Austauschmanifest überein.');
  return zipSync({
    [CAD_EXCHANGE_ARCHIVE_FILES.manifest]: strToU8(JSON.stringify(validated, null, 2) + '\n'),
    [CAD_EXCHANGE_ARCHIVE_FILES.geometry]: bytes,
  });
}

/** Validate and write the complete v1 package. The ordinary STEP/payload path
 * remains callable as exportCadExchangeStep for callers without an archive. */
export async function exportCadExchangePackage(oc, catalog, parts, assemblyTree, optionalSections) {
  const sections = readOptionalSections(optionalSections),
    { manifest, stepBytes } = await exportCadExchangeStep(oc, catalog, parts, assemblyTree);
  return createCadExchangeArchive(sections ? { ...manifest, ...sections } : manifest, stepBytes);
}
