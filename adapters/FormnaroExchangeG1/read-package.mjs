import { open, readdir, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { CAD_EXCHANGE_PACKAGE_LIMITS, importCadExchangePackage } from '../../src/cad-exchange-package-read.js';
import { loadCadKernel } from '../../src/cad-kernel-loader.js';
import { readCadBrep } from '../../src/cad-native-kernel.js';
import { exportCadStep } from '../../src/cad-step-io.js';

// Internal protocol between this reader and the Python caller. The number
// describes the JSON contract, not the package version.
const PROTOCOL_VERSION = 1;

// The project tree stays exactly as the checked package exposed it. Leaves
// carry the validated Formnaro occurrence identity and its verified anchor path;
// registered v2 groups additionally carry their stable id and world matrix.
// The Python caller maps the world transform once into local placements.
function componentPlan(node) {
  if (node.children) {
    const plan = { name: node.name };
    if (node.groupId !== undefined) {
      plan.groupId = node.groupId;
      plan.worldTransform = node.worldTransform;
    }
    plan.children = node.children.map(componentPlan);
    return plan;
  }
  const { name, definitionId, definitionName, occurrenceId, occurrencePath, worldTransform } = node;
  return { name, definitionId, definitionName, occurrenceId, occurrencePath, worldTransform };
}

// Manifest group matrices are stored as four rows; the tree protocol uses the
// manifest's own flat column-major convention (X/Y/Z in columns 0/1/2,
// translation in column 3, last row [0,0,0,1]).
function groupWorldTransform(rows) {
  return Array.from({ length: 4 }, (_, column) => Array.from({ length: 4 }, (_, row) => rows[row][column])).flat();
}

// A v2 group names one exported leaf and the positive distance to its group
// ancestor. Resolve both anchor fields against the validated tree and attach
// the stable group id plus world matrix to exactly that container. Names are
// never used as identity, and two records may not claim the same container.
function annotateGroups(tree, groups) {
  if (!groups.length) return;
  const leaves = new Map(),
    claimed = new Set();
  function visit(node, ancestors) {
    if (node.children) {
      node.children.forEach((child) => visit(child, [...ancestors, node]));
      return;
    }
    leaves.set(node.occurrenceId, ancestors);
  }
  tree.forEach((node) => visit(node, []));
  for (const group of groups) {
    const ancestors = leaves.get(group.anchorOccurrenceId);
    if (!ancestors) throw Error('Gruppenanker fehlt im geprüften STEP-Baum (' + group.id + ').');
    if (group.ancestorLevels > ancestors.length)
      throw Error('Gruppenanker überschreitet die Baumtiefe im geprüften STEP-Baum (' + group.id + ').');
    const container = ancestors[ancestors.length - group.ancestorLevels];
    if (claimed.has(container))
      throw Error('Doppelter Gruppenpfad im geprüften STEP-Baum (' + group.id + ').');
    claimed.add(container);
    container.groupId = group.id;
    container.worldTransform = groupWorldTransform(group.worldTransform);
  }
}

// Keep the definition order deterministic and independent of every package
// label: the first leaf in tree order names definition-1, the next new
// definition-2, and so on. Two occurrences of one definition share its file.
function firstLeaves(nodes) {
  const leaves = new Map();
  const visit = (node) => {
    if (node.children) {
      node.children.forEach(visit);
      return;
    }
    if (!leaves.has(node.definitionId)) leaves.set(node.definitionId, node);
  };
  nodes.forEach(visit);
  return leaves;
}

// The Python caller owns the directory and cleans it up. Requiring it to be
// empty before the first file is written keeps a stale run from mixing older
// and newer definition files.
async function checkWorkDirectory(path) {
  if (typeof path !== 'string' || !path || !isAbsolute(path)) throw Error('Ein absoluter Arbeitsordner wird benötigt.');
  let info;
  try {
    info = await stat(path);
  } catch {
    throw Error('Der Arbeitsordner fehlt.');
  }
  if (!info.isDirectory()) throw Error('Der Arbeitsordner ist kein Verzeichnis.');
  if ((await readdir(path)).length) throw Error('Der Arbeitsordner muss leer sein.');
}

// One native STEP file per checked definition, written from its local BRep.
// The part name is deliberately generic, so neither the file name nor the
// payload depends on a package label.
async function writeDefinitionSteps(oc, nodes, directory) {
  const definitions = [];
  let index = 0;
  for (const [id, leaf] of firstLeaves(nodes)) {
    const stepFile = `definition-${++index}.step`,
      shape = readCadBrep(oc, leaf.brep.data);
    let bytes;
    try {
      bytes = exportCadStep(oc, [{ name: `Definition ${index}`, shape }]);
    } finally {
      shape.delete();
    }
    await writeFile(join(directory, stepFile), bytes);
    definitions.push({ id, stepFile });
  }
  return definitions;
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
  const [path, directory] = process.argv.slice(2);
  if (!path || !directory || process.argv.length !== 4)
    throw Error('Ein CAD-Austauschpaket und ein leerer Arbeitsordner werden benötigt.');
  await checkWorkDirectory(directory);
  const bytes = await readArchive(path);
  const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
  const { tree, manifest } = await importCadExchangePackage(oc, bytes);
  annotateGroups(tree, manifest.groups ?? []);
  const definitions = await writeDefinitionSteps(oc, tree, directory);
  process.stdout.write(
    JSON.stringify({
      version: PROTOCOL_VERSION,
      nodes: tree.map(componentPlan),
      definitions,
      joints: manifest.joints ?? [],
      screwDrives: manifest.screwDrives ?? [],
      fixedBaseId: manifest.fixedBaseId ?? null,
    }),
  );
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
