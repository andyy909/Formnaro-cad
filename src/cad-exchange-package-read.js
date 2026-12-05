import { unzipSync } from 'fflate';
import { validateCadExchangeManifest } from './cad-exchange-manifest.js';
import { CAD_EXCHANGE_PACKAGE_LIMITS, cadExchangeLimitText } from './cad-exchange-package-limits.js';
import { CAD_EXCHANGE_ARCHIVE_FILES } from './cad-exchange-package.js';
import { importCadExchangeStep } from './cad-exchange-package-step.js';
import { createCadExchangeImportReport } from './cad-exchange-import-report.js';

const {
  archiveBytes: MAX_ARCHIVE_BYTES,
  expandedBytes: MAX_EXPANDED_BYTES,
  manifestBytes: MAX_MANIFEST_BYTES,
  stepBytes: MAX_STEP_BYTES,
} = CAD_EXCHANGE_PACKAGE_LIMITS;

// The limits live in one shared contract module; re-export them here so the
// existing reader entry point keeps its callable surface.
export { CAD_EXCHANGE_PACKAGE_LIMITS };

// Package errors stay distinguishable from ZIP-library failures, so a damaged
// archive never hides a precise package message.
class CadExchangePackageError extends Error {}

const ZIP_LOCAL = 0x04034b50,
  ZIP_CENTRAL = 0x02014b50,
  ZIP_EOCD = 0x06054b50,
  ZIP64_LOCATOR = 0x07064b50,
  ZIP64_EOCD = 0x06064b50,
  ZIP64_EXTRA = 0x0001;

const u16 = (bytes, offset) => bytes[offset] | (bytes[offset + 1] << 8),
  u32 = (bytes, offset) =>
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24)) >>> 0;

function u64(bytes, offset) {
  const value = u32(bytes, offset) + u32(bytes, offset + 4) * 0x100000000;
  if (!Number.isSafeInteger(value)) invalidZip();
  return value;
}

function invalidZip() {
  throw new CadExchangePackageError('Das CAD-Austauschpaket ist kein gültiges ZIP-Archiv.');
}

// fflate resolves entry-level ZIP64 extras only when the archive also carries
// the ZIP64 end record. An archive using such extras without that record is a
// format this reader does not support. The 0xffffffff fields are placeholders,
// so reporting them as an oversized entry would be a misleading size error.
function unsupportedZip64() {
  throw new CadExchangePackageError(
    'Das CAD-Austauschpaket verwendet ZIP64-Angaben ohne ZIP64-Endsatz. Dieses ZIP64-Format wird nicht unterstützt; bitte das Paket als normales ZIP-Archiv speichern.',
  );
}

// fflate's unzipSync checks neither the central CRC nor the declared
// uncompressed length. The reader therefore reads the central directory once,
// bounds every declaration and later compares both values with the bytes that
// fflate actually inflated.
function endOfCentralDirectory(bytes) {
  const start = Math.max(0, bytes.length - 22 - 0xffff);
  for (let offset = bytes.length - 22; offset >= start; offset--)
    if (u32(bytes, offset) === ZIP_EOCD && offset + 22 + u16(bytes, offset + 20) === bytes.length) return offset;
  return invalidZip();
}

function directoryInfo(bytes, eocd) {
  let count = u16(bytes, eocd + 10),
    size = u32(bytes, eocd + 12),
    offset = u32(bytes, eocd + 16),
    zip64 = false;
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator < 0 || u32(bytes, locator) !== ZIP64_LOCATOR) unsupportedZip64();
    const record = u64(bytes, locator + 8);
    if (record + 56 > bytes.length) invalidZip();
    if (u32(bytes, record) !== ZIP64_EOCD) unsupportedZip64();
    count = u64(bytes, record + 32);
    size = u64(bytes, record + 40);
    offset = u64(bytes, record + 48);
    zip64 = true;
  }
  if (offset + size > bytes.length) invalidZip();
  return { count, size, offset, zip64 };
}

function zip64Sizes(bytes, extraStart, extraLength, compressedSize, uncompressedSize, localOffset) {
  const end = extraStart + extraLength;
  for (let offset = extraStart; offset + 4 <= end;) {
    const id = u16(bytes, offset),
      size = u16(bytes, offset + 2),
      dataStart = offset + 4,
      dataEnd = dataStart + size;
    if (dataEnd > end) invalidZip();
    if (id === ZIP64_EXTRA) {
      let value = dataStart;
      if (uncompressedSize === 0xffffffff) {
        if (value + 8 > dataEnd) invalidZip();
        uncompressedSize = u64(bytes, value);
        value += 8;
      }
      if (compressedSize === 0xffffffff) {
        if (value + 8 > dataEnd) invalidZip();
        compressedSize = u64(bytes, value);
        value += 8;
      }
      if (localOffset === 0xffffffff) {
        if (value + 8 > dataEnd) invalidZip();
        localOffset = u64(bytes, value);
      }
      return { compressedSize, uncompressedSize, localOffset };
    }
    offset = dataEnd;
  }
  return invalidZip();
}

// The local header is the entry's second copy of name, method and range. Both
// copies must agree, and the declared compressed range must stay in the file.
function checkLocalEntry(bytes, { localOffset, nameBytes, compressedSize, compression }) {
  if (localOffset + 30 > bytes.length || u32(bytes, localOffset) !== ZIP_LOCAL) invalidZip();
  const localCompression = u16(bytes, localOffset + 8),
    nameLength = u16(bytes, localOffset + 26),
    extraLength = u16(bytes, localOffset + 28),
    nameStart = localOffset + 30,
    dataStart = nameStart + nameLength + extraLength;
  if (localCompression !== compression || nameLength !== nameBytes.length || dataStart + compressedSize > bytes.length)
    invalidZip();
  for (let index = 0; index < nameLength; index++) if (bytes[nameStart + index] !== nameBytes[index]) invalidZip();
}

const entryName = (bytes) =>
  new TextDecoder()
    .decode(bytes)
    .replace(/[\u0000-\u001f\u007f]/g, '?')
    .slice(0, 200);

function canonicalEntryName(bytes) {
  for (const name of [CAD_EXCHANGE_ARCHIVE_FILES.manifest, CAD_EXCHANGE_ARCHIVE_FILES.geometry])
    if (bytes.length === name.length && [...name].every((character, index) => bytes[index] === character.charCodeAt(0)))
      return name;
  return null;
}

function declaredEntries(bytes) {
  const { count, size, offset: directoryOffset, zip64 } = directoryInfo(bytes, endOfCentralDirectory(bytes)),
    entries = new Map();
  let expanded = 0,
    offset = directoryOffset;
  for (let index = 0; index < count; index++) {
    if (offset + 46 > bytes.length || u32(bytes, offset) !== ZIP_CENTRAL) invalidZip();
    const compression = u16(bytes, offset + 10),
      crc = u32(bytes, offset + 16),
      nameLength = u16(bytes, offset + 28),
      extraLength = u16(bytes, offset + 30),
      commentLength = u16(bytes, offset + 32),
      nameStart = offset + 46,
      extraStart = nameStart + nameLength,
      next = extraStart + extraLength + commentLength;
    if (next > bytes.length) invalidZip();
    let compressedSize = u32(bytes, offset + 20),
      uncompressedSize = u32(bytes, offset + 24),
      localOffset = u32(bytes, offset + 42);
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      if (!zip64) unsupportedZip64();
      ({ compressedSize, uncompressedSize, localOffset } = zip64Sizes(
        bytes,
        extraStart,
        extraLength,
        compressedSize,
        uncompressedSize,
        localOffset,
      ));
    }
    if (!Number.isSafeInteger(compressedSize) || compressedSize < 0 || !Number.isSafeInteger(uncompressedSize))
      invalidZip();
    if (compression !== 0 && compression !== 8) invalidZip();
    const nameBytes = bytes.subarray(nameStart, nameStart + nameLength),
      display = entryName(nameBytes),
      name = canonicalEntryName(nameBytes);
    if (name === null) {
      if (nameBytes[nameBytes.length - 1] === 0x2f)
        throw new CadExchangePackageError('Ordner sind im CAD-Austauschpaket nicht zulässig (' + display + ').');
      throw new CadExchangePackageError(
        'Unbekannter Eintrag im CAD-Austauschpaket (' +
          display +
          '). Zulässig sind genau manifest.json und geometry.step.',
      );
    }
    if (entries.has(name)) throw new CadExchangePackageError('Doppelter Eintrag im CAD-Austauschpaket (' + name + ').');
    checkLocalEntry(bytes, { localOffset, nameBytes, compressedSize, compression });
    const limit = name === CAD_EXCHANGE_ARCHIVE_FILES.manifest ? MAX_MANIFEST_BYTES : MAX_STEP_BYTES;
    if (uncompressedSize > limit)
      throw new CadExchangePackageError(
        cadExchangeLimitText(
          (name === CAD_EXCHANGE_ARCHIVE_FILES.manifest ? 'Das Manifest' : 'Die STEP-Geometrie') +
            ' im CAD-Austauschpaket',
          limit,
        ),
      );
    expanded += uncompressedSize;
    if (expanded > MAX_EXPANDED_BYTES)
      throw new CadExchangePackageError('Das CAD-Austauschpaket ist entpackt zu groß.');
    entries.set(name, { compression, crc, compressedSize, uncompressedSize });
    offset = next;
  }
  if (offset !== directoryOffset + size) invalidZip();
  if (!entries.has(CAD_EXCHANGE_ARCHIVE_FILES.manifest))
    throw new CadExchangePackageError(
      'Manifest fehlt im CAD-Austauschpaket (' + CAD_EXCHANGE_ARCHIVE_FILES.manifest + ').',
    );
  if (!entries.has(CAD_EXCHANGE_ARCHIVE_FILES.geometry))
    throw new CadExchangePackageError(
      'STEP-Geometrie fehlt im CAD-Austauschpaket (' + CAD_EXCHANGE_ARCHIVE_FILES.geometry + ').',
    );
  return entries;
}

let crcTable;
function crc32(bytes) {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let index = 0; index < 256; index++) {
      let value = index;
      for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
      crcTable[index] = value >>> 0;
    }
  }
  let value = 0xffffffff;
  for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
  return (value ^ 0xffffffff) >>> 0;
}

function readCadExchangeArchive(archiveBytes) {
  if (!(archiveBytes instanceof Uint8Array) || !archiveBytes.length)
    throw new CadExchangePackageError('CAD-Austauschpaket fehlt oder ist leer.');
  if (archiveBytes.length > MAX_ARCHIVE_BYTES)
    throw new CadExchangePackageError(cadExchangeLimitText('Das CAD-Austauschpaket', MAX_ARCHIVE_BYTES));
  const declared = declaredEntries(archiveBytes),
    names = new Set();
  let expanded = 0,
    entries;
  try {
    entries = unzipSync(archiveBytes, {
      filter(entry) {
        const name = entry.name;
        if (name.endsWith('/'))
          throw new CadExchangePackageError('Ordner sind im CAD-Austauschpaket nicht zulässig (' + name + ').');
        if (name !== CAD_EXCHANGE_ARCHIVE_FILES.manifest && name !== CAD_EXCHANGE_ARCHIVE_FILES.geometry)
          throw new CadExchangePackageError(
            'Unbekannter Eintrag im CAD-Austauschpaket (' +
              name +
              '). Zulässig sind genau manifest.json und geometry.step.',
          );
        if (names.has(name))
          throw new CadExchangePackageError('Doppelter Eintrag im CAD-Austauschpaket (' + name + ').');
        names.add(name);
        const limit = name === CAD_EXCHANGE_ARCHIVE_FILES.manifest ? MAX_MANIFEST_BYTES : MAX_STEP_BYTES;
        if (!Number.isSafeInteger(entry.originalSize) || entry.originalSize < 0 || entry.originalSize > limit)
          throw new CadExchangePackageError(
            cadExchangeLimitText(
              (name === CAD_EXCHANGE_ARCHIVE_FILES.manifest ? 'Das Manifest' : 'Die STEP-Geometrie') +
                ' im CAD-Austauschpaket',
              limit,
            ),
          );
        expanded += entry.originalSize;
        if (expanded > MAX_EXPANDED_BYTES)
          throw new CadExchangePackageError('Das CAD-Austauschpaket ist entpackt zu groß.');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof CadExchangePackageError) throw error;
    invalidZip();
  }

  const manifestBytes = entries[CAD_EXCHANGE_ARCHIVE_FILES.manifest],
    stepBytes = entries[CAD_EXCHANGE_ARCHIVE_FILES.geometry];
  for (const [name, bytes] of [
    [CAD_EXCHANGE_ARCHIVE_FILES.manifest, manifestBytes],
    [CAD_EXCHANGE_ARCHIVE_FILES.geometry, stepBytes],
  ]) {
    const entry = declared.get(name);
    if (!(bytes instanceof Uint8Array) || bytes.length !== entry.uncompressedSize)
      throw new CadExchangePackageError(
        'Das CAD-Austauschpaket ist beschädigt: Die entpackte Länge von ' +
          name +
          ' stimmt nicht mit der ZIP-Deklaration überein.',
      );
    if (crc32(bytes) !== entry.crc)
      throw new CadExchangePackageError(
        'Das CAD-Austauschpaket ist beschädigt: Die ZIP-Prüfsumme von ' + name + ' stimmt nicht.',
      );
  }
  if (!manifestBytes.length) throw new CadExchangePackageError('Das Manifest im CAD-Austauschpaket ist leer.');
  if (!stepBytes.length) throw new CadExchangePackageError('Die STEP-Geometrie im CAD-Austauschpaket ist leer.');
  if (manifestBytes.length + stepBytes.length > MAX_EXPANDED_BYTES)
    throw new CadExchangePackageError('Das CAD-Austauschpaket ist entpackt zu groß.');
  return { manifestBytes, stepBytes };
}

// v1 manifests are UTF-8 JSON without a byte-order mark. TextDecoder strips a
// BOM by default, so the raw bytes are checked before decoding. The existing
// validator owns every record rule and returns its own copied manifest.
function readCadExchangeManifest(manifestBytes) {
  if (manifestBytes.length >= 3 && manifestBytes[0] === 0xef && manifestBytes[1] === 0xbb && manifestBytes[2] === 0xbf)
    throw new CadExchangePackageError('Das Manifest im CAD-Austauschpaket beginnt mit einer Byte-Order-Markierung.');
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes);
  } catch {
    throw new CadExchangePackageError('Das Manifest im CAD-Austauschpaket ist nicht gültig UTF-8-kodiert.');
  }
  let source;
  try {
    source = JSON.parse(text);
  } catch {
    throw new CadExchangePackageError('Das Manifest im CAD-Austauschpaket ist kein gültiges JSON.');
  }
  return validateCadExchangeManifest(source);
}

// v2 group records identify a path through the checked STEP tree. Names are
// never used as identity: the anchor must be an exported leaf and
// ancestorLevels must reach an existing container. Each resolved container may
// be named by at most one record, so two IDs cannot claim the same path.
function validateCadExchangeGroupAnchors(tree, manifest) {
  if (manifest.version !== 2 || !manifest.groups?.length) return;
  const leaves = new Map(),
    resolvedPaths = new Set();
  function visit(node, ancestors) {
    if (Array.isArray(node.children)) {
      node.children.forEach((child) => visit(child, [...ancestors, node]));
      return;
    }
    if (leaves.has(node.occurrenceId))
      throw new CadExchangePackageError('Doppeltes Blatt im geprüften STEP-Baum (' + node.occurrenceId + ').');
    leaves.set(node.occurrenceId, ancestors);
  }
  tree.forEach((node) => visit(node, []));
  for (const group of manifest.groups) {
    const ancestors = leaves.get(group.anchorOccurrenceId);
    if (!ancestors) throw new CadExchangePackageError('Gruppenanker fehlt im geprüften STEP-Baum (' + group.id + ').');
    if (group.ancestorLevels > ancestors.length)
      throw new CadExchangePackageError(
        'Gruppenanker überschreitet die Baumtiefe im geprüften STEP-Baum (' + group.id + ').',
      );
    const resolved = ancestors[ancestors.length - group.ancestorLevels];
    if (resolvedPaths.has(resolved))
      throw new CadExchangePackageError('Doppelter Gruppenpfad im geprüften STEP-Baum (' + group.id + ').');
    resolvedPaths.add(resolved);
  }
}

/** Read the package from its ZIP bytes as data only. Archive layout, ZIP
 * integrity, declared lengths, UTF-8 JSON, manifest rules, SHA-256 and STEP
 * aliases are checked before the native reader binds the local assembly tree.
 * Returns `{ manifest, tree, report }` and never changes a project, writes a
 * host file or executes package content. The report is a read-only summary of
 * the same checked package. */
export async function importCadExchangePackage(oc, archiveBytes) {
  const { manifestBytes, stepBytes } = readCadExchangeArchive(archiveBytes),
    manifest = readCadExchangeManifest(manifestBytes),
    head = new TextDecoder().decode(stepBytes.subarray(0, 256));
  // Reject a wrong payload format before the native reader sees any bytes.
  if (!/ISO-10303-21\s*;/i.test(head))
    throw new CadExchangePackageError(
      'Die STEP-Geometrie im CAD-Austauschpaket ist keine STEP-Datei im unterstützten Textformat.',
    );
  const tree = await importCadExchangeStep(oc, manifest, stepBytes);
  validateCadExchangeGroupAnchors(tree, manifest);
  return { manifest, tree, report: createCadExchangeImportReport(manifest, tree) };
}
