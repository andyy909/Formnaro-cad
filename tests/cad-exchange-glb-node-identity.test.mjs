import test from 'node:test';
import assert from 'node:assert/strict';
import { cadGltf } from '../src/cad-mesh-formats.js';
import { gltfToGlb } from '../src/exchange-formats.js';
import { CAD_GLTF_PART_ID_KEY, cadGltfNodeIdentity, cadGltfWithPartIds } from '../src/cad-gltf-node-identity.js';

function glbJson(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  assert.equal(view.getUint32(0, true), 0x46546c67, 'GLB magic');
  assert.equal(view.getUint32(4, true), 2, 'GLB version');
  assert.equal(view.getUint32(8, true), bytes.byteLength, 'GLB length');
  const jsonLength = view.getUint32(12, true);
  assert.equal(view.getUint32(16, true), 0x4e4f534a, 'JSON chunk');
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)));
}

const plate = (x) => ({
  vertices: [x, 0, 0, x + 10, 0, 0, x + 10, 10, 0, x, 10, 0],
  triangles: [0, 1, 2, 0, 2, 3],
});

// Synthetic counterpart of the reference mechanism's moving parts: two small
// bodies at different local positions. Both intentionally share one name.
const parts = [
  {
    id: 'slider-a',
    name: 'Schlitten',
    color: '#c13f24',
    opacity: 1,
    mesh: plate(0),
  },
  {
    id: 'slider-b',
    name: 'Schlitten',
    color: '#135ac1',
    opacity: 1,
    mesh: plate(40),
  },
];

test('GLB export keeps equal-named parts only by node order; a stable part ID needs an explicit node extra', () => {
  const text = cadGltf(parts, { roundingBudget: 0.005 }),
    document = glbJson(gltfToGlb(text));

  // The static export contains one flat mesh node per part and no animation.
  assert.equal(document.nodes.length, 2);
  assert.equal(document.animations, undefined, 'static export carries no motion times');
  assert.deepEqual(
    document.nodes.map((node) => node.name),
    ['Schlitten', 'Schlitten'],
  );
  assert.deepEqual(document.scenes[0].nodes, [0, 1]);
  document.nodes.forEach((node, index) => assert.equal(node.mesh, index));

  // Only the ordinal position links a part to its node; the part ID is dropped.
  assert.equal(Object.hasOwn(document.nodes[0], 'extras'), false);
  assert.equal(Object.hasOwn(document.nodes[1], 'extras'), false);
  assert.equal(text.includes('slider-a'), false);
  assert.equal(text.includes('slider-b'), false);
  assert.notEqual(document.nodes[0].translation[0], document.nodes[1].translation[0]);
  assert.ok(
    Math.abs(document.nodes[1].translation[0] - document.nodes[0].translation[0] - 0.04) < 1e-6,
    'each node keeps its own local placement',
  );

  const existing = cadGltfNodeIdentity(document);
  assert.equal(existing.byPartId.size, 0);
  assert.deepEqual(existing.byName.get('Schlitten'), [0, 1]);
  assert.deepEqual(existing.ambiguousNames, ['Schlitten']);
  assert.deepEqual(existing.unidentified, [0, 1]);
  assert.equal(existing.complete, false);

  // A filtered export renumbers the remaining node, so an index cannot be the
  // stable identity either: the only surviving part is still just "Schlitten".
  const subset = glbJson(gltfToGlb(cadGltf([parts[1]], { roundingBudget: 0.005 })));
  assert.deepEqual(
    subset.nodes.map((node) => node.name),
    ['Schlitten'],
  );
  assert.equal(subset.nodes[0].mesh, 0);
  assert.deepEqual(cadGltfNodeIdentity(subset).unidentified, [0]);

  // Basis for a stable mapping: annotate the mesh nodes with the part IDs.
  const annotated = cadGltfWithPartIds(
      document,
      parts.map((part) => part.id),
    ),
    stable = cadGltfNodeIdentity(annotated);
  assert.equal(annotated.nodes[0].extras[CAD_GLTF_PART_ID_KEY], 'slider-a');
  assert.equal(annotated.nodes[1].extras[CAD_GLTF_PART_ID_KEY], 'slider-b');
  assert.equal(stable.complete, true);
  assert.equal(stable.byPartId.get('slider-a'), 0);
  assert.equal(stable.byPartId.get('slider-b'), 1);
  assert.deepEqual(stable.ambiguousNames, ['Schlitten'], 'equal names stay ambiguous');

  // Reordering the nodes breaks name/order lookups but not the ID lookup.
  const reordered = structuredClone(annotated);
  reordered.nodes.reverse();
  reordered.scenes[0].nodes.reverse();
  const reorderedIdentity = cadGltfNodeIdentity(reordered);
  assert.equal(reorderedIdentity.byPartId.get('slider-a'), 1);
  assert.equal(reorderedIdentity.byPartId.get('slider-b'), 0);
  assert.deepEqual(
    reordered.nodes[reorderedIdentity.byPartId.get('slider-a')].translation,
    document.nodes[0].translation,
    'the part ID still resolves to its own local transform',
  );
});
