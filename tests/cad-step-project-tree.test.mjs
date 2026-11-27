import test from 'node:test';
import assert from 'node:assert/strict';
import { cadStepProjectTree } from '../src/cad-step-project-tree.js';

// D5: productionNodes/cadColorPartsNative already decided visibility and
// selection. This fixture therefore only describes the selected parts, two
// folder levels, same-named parts and several colour regions of one root node.
// `Ersatzteile`, `Ausgeblendet` and `Unbenutzt` keep no selected part and must
// not appear in the export tree.
function fixture() {
  const project = {
      name: 'Prüfbaugruppe',
      folders: [
        { id: 'drive', name: 'Antrieb', parentId: null, hidden: false, layerId: 'default' },
        { id: 'bearing', name: 'Lagerung', parentId: 'drive', hidden: false, layerId: 'default' },
        { id: 'housing', name: 'Gehäuse', parentId: null, hidden: false, layerId: 'default' },
        { id: 'spare', name: 'Ersatzteile', parentId: 'drive', hidden: false, layerId: 'default' },
        { id: 'hidden', name: 'Ausgeblendet', parentId: null, hidden: true, layerId: 'default' },
        { id: 'unused', name: 'Unbenutzt', parentId: null, hidden: false, layerId: 'default' },
        { id: 'frame', name: 'Rahmen', parentId: null, hidden: false, layerId: 'default' },
        { id: 'frame-plates', name: 'Platten', parentId: 'frame', hidden: false, layerId: 'default' },
      ],
      nodes: [
        { id: 'base', name: 'Grundplatte', folderId: null },
        { id: 'motor', name: 'Motor', folderId: 'drive' },
        { id: 'bearing-a', name: 'Lager', folderId: 'bearing' },
        { id: 'bearing-b', name: 'Lager', folderId: 'bearing' },
        { id: 'housing', name: 'Gehäuse', folderId: 'housing' },
        { id: 'spare-bolt', name: 'Schraube', folderId: 'spare' },
        { id: 'hidden-part', name: 'Versteckt', folderId: 'hidden' },
        { id: 'plate', name: 'Platte', folderId: 'frame-plates' },
      ],
    },
    parts = [
      { id: 'base', name: 'Grundplatte', color: '#aa0000', opacity: 1 },
      { id: 'motor', name: 'Motor', color: '#00aa00', opacity: 1 },
      { id: 'bearing-a', name: 'Lager', color: '#0000aa', opacity: 1, definitionId: 'lager' },
      { id: 'housing', name: 'Gehäuse', color: '#999999', opacity: 1 },
      { id: 'bearing-b', name: 'Lager', color: '#0000aa', opacity: 1, definitionId: 'lager' },
      { id: 'housing', name: 'Gehäuse-Deckel', color: '#777777', opacity: 1 },
      { id: 'housing', name: 'Gehäuse', color: '#999999', opacity: 1 },
      { id: 'plate', name: 'Platte', color: '#cccccc', opacity: 1 },
    ];
  return { project, parts };
}

test('groups selected parts into stable project folders without empty or hidden folders', () => {
  const { project, parts } = fixture(),
    beforeProject = structuredClone(project),
    beforeParts = structuredClone(parts),
    tree = cadStepProjectTree(project, parts);

  assert.deepEqual(tree, {
    name: 'Prüfbaugruppe',
    children: [
      { partIndex: 0 },
      {
        name: 'Antrieb',
        children: [{ partIndex: 1 }, { name: 'Lagerung', children: [{ partIndex: 2 }, { partIndex: 4 }] }],
      },
      { name: 'Gehäuse', children: [{ partIndex: 3 }, { partIndex: 5 }, { partIndex: 6 }] },
      { name: 'Rahmen', children: [{ name: 'Platten', children: [{ partIndex: 7 }] }] },
    ],
  });

  // Same-named parts keep their own part index; colour regions of one rootId
  // stay separate leaves in input order. The helper never copies identity or
  // presentation data into the tree.
  const leaves = [];
  const collect = (node) => {
    assert.deepEqual(Object.keys(node).sort(), ['children', 'name']);
    for (const child of node.children) {
      if (Object.hasOwn(child, 'partIndex')) {
        assert.deepEqual(Object.keys(child), ['partIndex']);
        leaves.push(child.partIndex);
      } else collect(child);
    }
  };
  collect(tree);
  assert.deepEqual(leaves, [0, 1, 2, 4, 3, 5, 6, 7]);
  assert.deepEqual(
    [...leaves].sort((a, b) => a - b),
    parts.map((_, index) => index),
  );

  // Filtering only removes empty folders; parts, colours and STEP definition
  // inputs remain exactly as supplied.
  assert.deepEqual(project, beforeProject);
  assert.deepEqual(parts, beforeParts);
});

test('keeps a selected descendant through both folder levels and prunes the filtered sibling', () => {
  const { project, parts } = fixture(),
    tree = cadStepProjectTree(project, parts),
    drive = tree.children.find((child) => child.name === 'Antrieb');

  assert.equal(drive.children[0].partIndex, 1);
  assert.equal(drive.children[1].name, 'Lagerung');
  assert.equal(
    drive.children.some((child) => child.name === 'Ersatzteile'),
    false,
  );
  assert.equal(
    tree.children.some((child) => child.name === 'Ausgeblendet'),
    false,
  );
  assert.equal(
    tree.children.some((child) => child.name === 'Unbenutzt'),
    false,
  );
});

test('rejects an empty selection and parts outside the project', () => {
  const { project, parts } = fixture();
  assert.throws(() => cadStepProjectTree(project, []), /mindestens ein sichtbares Teil/);
  assert.throws(() => cadStepProjectTree(project, [{ id: 'missing', name: 'Fehlt' }]), /Unbekanntes Teil/);
});

test('rejects a part selected from a hidden folder instead of exposing that folder', () => {
  const { project, parts } = fixture();
  assert.throws(
    () => cadStepProjectTree(project, [...parts, { id: 'hidden-part', name: 'Versteckt' }]),
    /ausgeblendeten Projektordner/,
  );
});

test('falls back to one named root for a nameless project', () => {
  const { project, parts } = fixture();
  assert.equal(cadStepProjectTree({ ...project, name: '  ' }, parts).name, 'Baugruppe');
});
