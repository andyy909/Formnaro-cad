import { createFnpackResolver, materializedFnpackProject } from './cad-fnpack-data.js';
import manifest from '../packaging/examples/manifest.json';

// Only the four shipped web assets are accepted. User-selected FNPACK files
// still use the desktop reader, its size limits and lazy geometry catalogue.
export async function readWebExample({ id, url }) {
  const entry = manifest.examples.find((item) => item.id === id);
  const response = await fetch(url);
  const fail = () => { throw Error('Beispielprojekt konnte nicht geladen werden.'); };
  if (!entry || !response.ok) fail();
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== entry.bytes) fail();
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  if (Array.from(digest, (n) => n.toString(16).padStart(2, '0')).join('') !== entry.sha256) fail();

  // The checked index stores offsets relative to the end of the JSON header.
  const start = 64 + new DataView(bytes.buffer).getUint32(12, true);
  const { project, blocks } = JSON.parse(new TextDecoder().decode(bytes.subarray(64, start)));
  const byHash = new Map(blocks.map((block) => [block.sha256, block]));
  const resolver = createFnpackResolver({
    readBlock: (hash) => {
      const block = byHash.get(hash);
      if (!block) fail();
      return bytes.subarray(start + block.offset, start + block.offset + block.bytes);
    },
  });
  return materializedFnpackProject(await resolver.hydrate(project));
}
