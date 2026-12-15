import { existsSync, realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// A Windows junction can give argv[1] and the loaded module different drive letters.
export function isEntryPoint(url) {
  const entry = process.argv[1];
  return Boolean(entry && existsSync(entry) && realpathSync(entry) === realpathSync(fileURLToPath(url)));
}
