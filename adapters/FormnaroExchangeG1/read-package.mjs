import { open } from 'node:fs/promises';
import { CAD_EXCHANGE_PACKAGE_LIMITS, importCadExchangePackage } from '../../src/cad-exchange-package-read.js';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';

function componentPlan(node) {
  if (node.children) return { name: node.name, children: node.children.map(componentPlan) };
  const { name, definitionId, definitionName, occurrenceId, worldTransform } = node;
  return { name, definitionId, definitionName, occurrenceId, worldTransform };
}

async function readArchive(path) {
  const file = await open(path, 'r');
  try {
    const { size } = await file.stat();
    const limit = CAD_EXCHANGE_PACKAGE_LIMITS.archiveBytes;
    if (size > limit) throw Error('Das CAD-Austauschpaket überschreitet das Größenlimit.');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw Error('Das CAD-Austauschpaket wurde während des Lesens verändert.');
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

try {
  const path = process.argv[2];
  if (!path || process.argv.length !== 3) throw Error('Eine CAD-Austauschpaket-Datei angeben.');
  const bytes = await readArchive(path);
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const { tree } = await importCadExchangePackage(oc, bytes);
  process.stdout.write(JSON.stringify(tree.map(componentPlan)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
