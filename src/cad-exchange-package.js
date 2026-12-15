import { zipSync, strToU8 } from 'fflate';
import { validateCadExchangeManifest } from './cad-exchange-manifest.js';
import { CAD_EXCHANGE_PACKAGE_LIMITS, cadExchangeLimitText } from './cad-exchange-package-limits.js';
import { cadExchangeStepDigest, exportCadExchangeStep } from './cad-exchange-package-step.js';

// A v1 archive carries exactly these two top-level entries. Assembly structure
// and placements stay inside the STEP payload.
export const CAD_EXCHANGE_ARCHIVE_FILES = Object.freeze({
  manifest: 'manifest.json',
  geometry: 'geometry.step',
});
// The desktop import uses this Windows file-name extension. The package format
// itself is the ZIP archive above, so callers that work with bytes do not need
// the suffix.
export const CAD_EXCHANGE_IMPORT_EXTENSION = '.fnexchange';

/** Detect the exchange package by its Windows file name, so file selection and
 * drag-and-drop choose the same package operation as a direct call. The name
 * may carry a path; a suffix alone without a file name is not a package. */
export function isCadExchangeImportName(name) {
  if (typeof name !== 'string') return false;
  const base = name.split(/[\\/]/).pop() ?? '';
  return (
    base.length > CAD_EXCHANGE_IMPORT_EXTENSION.length && base.toLowerCase().endsWith(CAD_EXCHANGE_IMPORT_EXTENSION)
  );
}

const OPTIONAL_SECTIONS = Object.freeze([
  'version',
  'sketches',
  'parameters',
  'features',
  'joints',
  'groups',
  'screwDrives',
  'fixedBaseId',
]);

// Optional design and motion sections are accepted as one plain object. The
// manifest validator owns their record rules, so a geometry-only package simply
// omits the object and keeps the geometry-only manifest shape. Version 2 is
// requested explicitly by the caller; a v1 header rejects motion fields.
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

/** Write the archive from an already validated manifest and the exact STEP
 * bytes it describes. Version 1 and 2 share both archive entries; the manifest
 * validator owns the version-specific rules. The size contract is enforced here
 * as well, because a package that the reader would refuse must never be
 * produced. Validation, limits, digest and buffer ownership run before any
 * archive bytes are created. */
export async function createCadExchangeArchive(manifest, stepBytes) {
  const validated = validateCadExchangeManifest(manifest),
    limits = CAD_EXCHANGE_PACKAGE_LIMITS,
    notWritten = ' Das CAD-Austauschpaket wird nicht geschrieben.';
  if (!(stepBytes instanceof Uint8Array) || !stepBytes.length)
    throw Error('Fehlende STEP-Geometrie im CAD-Austauschpaket.');
  if (stepBytes.length > limits.stepBytes)
    throw Error(cadExchangeLimitText('Die STEP-Geometrie im CAD-Austauschpaket', limits.stepBytes) + notWritten);
  // Serialise the manifest once, so the limit applies to exactly the UTF-8
  // bytes the reader later decodes.
  const manifestBytes = strToU8(JSON.stringify(validated, null, 2) + '\n');
  if (manifestBytes.length > limits.manifestBytes)
    throw Error(cadExchangeLimitText('Das Manifest im CAD-Austauschpaket', limits.manifestBytes) + notWritten);
  // Keep a private copy so a reused caller buffer cannot alter stored bytes.
  const bytes = new Uint8Array(stepBytes);
  if ((await cadExchangeStepDigest(bytes)) !== validated.step.sha256)
    throw Error('Die STEP-Geometrie stimmt nicht mit der SHA-256-Prüfsumme im CAD-Austauschmanifest überein.');
  const archive = zipSync({
    [CAD_EXCHANGE_ARCHIVE_FILES.manifest]: manifestBytes,
    [CAD_EXCHANGE_ARCHIVE_FILES.geometry]: bytes,
  });
  if (archive.length > limits.archiveBytes)
    throw Error(cadExchangeLimitText('Das fertige CAD-Austauschpaket', limits.archiveBytes) + notWritten);
  return archive;
}

/** Validate and write the complete v1 package. The ordinary STEP/payload path
 * remains callable as exportCadExchangeStep for callers without an archive. */
export async function exportCadExchangePackage(oc, catalog, parts, assemblyTree, optionalSections) {
  const sections = readOptionalSections(optionalSections),
    { manifest, stepBytes } = await exportCadExchangeStep(oc, catalog, parts, assemblyTree);
  return createCadExchangeArchive(sections ? { ...manifest, ...sections } : manifest, stepBytes);
}
