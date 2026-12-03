import { MAX_STEP_BYTES } from './cad-step-io.js';

const MIB = 1024 * 1024,
  MAX_MANIFEST_BYTES = 4 * MIB,
  // The payload budget stays the sum of both entry limits. The archive bound
  // adds a fixed allowance for two local and two central records, their names,
  // optional data descriptors and the end record, so ZIP framing never shrinks
  // the payload budget.
  MAX_EXPANDED_BYTES = MAX_STEP_BYTES + MAX_MANIFEST_BYTES,
  MAX_ZIP_OVERHEAD_BYTES = 64 * 1024;

/** Size limits of the v1 package. Writer and reader share this one contract,
 * so an archive the writer accepts can always be read back. The manifest limit
 * applies to the stored UTF-8 JSON bytes, the STEP limit to the payload bytes
 * and the archive limit to the finished ZIP file. */
export const CAD_EXCHANGE_PACKAGE_LIMITS = Object.freeze({
  archiveBytes: MAX_EXPANDED_BYTES + MAX_ZIP_OVERHEAD_BYTES,
  expandedBytes: MAX_EXPANDED_BYTES,
  manifestBytes: MAX_MANIFEST_BYTES,
  stepBytes: MAX_STEP_BYTES,
  zipOverheadBytes: MAX_ZIP_OVERHEAD_BYTES,
});

export const cadExchangeMegabytes = (bytes) => Math.round(bytes / MIB);

/** German size-limit sentence shared by writer and reader. */
export const cadExchangeLimitText = (subject, limit) =>
  subject + ' überschreitet ' + cadExchangeMegabytes(limit) + ' MB.';
