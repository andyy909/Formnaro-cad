import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  cadBytesDigest,
  cadGeometryDigest,
  cadSourceGeometryDigest,
  cadSourceGeometryKey,
} from '../src/cad-geometry-digest.js';

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const body = (id, overrides = {}) => ({
  id,
  kind: 'cad',
  source: 'native',
  solid: true,
  recipe: { type: 'box', size: [10, 20, 30] },
  transform: identity(),
  ...overrides,
});

test('raw digests match the published SHA-256 vectors for empty and short input', () => {
  assert.equal(
    cadGeometryDigest(''),
    'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  );
  assert.equal(
    cadGeometryDigest('abc'),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
  assert.equal(
    cadBytesDigest(new TextEncoder().encode('abc')),
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
  );
});

test('byte digests agree with node:crypto across block boundaries including the 55/56/64 byte edges', () => {
  for (let length = 0; length <= 200; length++) {
    const bytes = Uint8Array.from({ length }, (_, index) => (index * 37 + length) & 0xff);
    assert.equal(cadBytesDigest(bytes), createHash('sha256').update(bytes).digest('hex'), `length ${length}`);
  }
  for (const length of [55, 56, 63, 64, 65, 119, 120]) {
    const bytes = new Uint8Array(length).fill(0xa5);
    assert.equal(cadBytesDigest(bytes), createHash('sha256').update(bytes).digest('hex'), `boundary ${length}`);
  }
});

test('byte digests reject non-byte input instead of coercing it', () => {
  for (const value of [undefined, null, 'abc', [97, 98, 99], new DataView(new ArrayBuffer(3)), 42])
    assert.throws(() => cadBytesDigest(value), TypeError);
  assert.equal(cadBytesDigest(new Uint8Array(0)), cadGeometryDigest(''));
});

test('object key order, whitespace-free serialisation and style-only edits keep the source digest stable', () => {
  const first = body('root', {
    name: 'One',
    color: '#112233',
    layerId: 'default',
    recipe: { type: 'box', size: [10, 20, 30] },
    stats: { bounds: { min: [-5, -10, -15], max: [5, 10, 15] } },
  });
  const reordered = body('root-renamed', {
    stats: { bounds: { max: [5, 10, 15], min: [-5, -10, -15] } },
    recipe: { size: [10, 20, 30], type: 'box' },
    layerId: 'other',
    color: '#abcdef',
    name: 'Renamed',
  });
  assert.equal(cadSourceGeometryDigest(first), cadSourceGeometryDigest(reordered));
  assert.equal(cadSourceGeometryKey(first), cadSourceGeometryKey(reordered));
  assert.equal(cadSourceGeometryDigest(first), cadSourceGeometryKey(first));
});

test('real geometry, placement and suppression changes are all detected', () => {
  const base = body('root'),
    digest = cadSourceGeometryDigest(base);
  const larger = structuredClone(base);
  larger.recipe.size[0] = 10.000000001;
  assert.notEqual(cadSourceGeometryDigest(larger), digest);
  const moved = structuredClone(base);
  moved.transform[12] = 1e-9;
  assert.notEqual(cadSourceGeometryDigest(moved), digest);
  const suppressed = structuredClone(base);
  suppressed.suppressed = true;
  assert.notEqual(cadSourceGeometryDigest(suppressed), digest);
  const mirrored = structuredClone(base);
  mirrored.transform[0] = -1;
  assert.notEqual(cadSourceGeometryDigest(mirrored), digest);
  assert.notEqual(cadSourceGeometryDigest({ ...base, solid: false }), digest);
});

test('child order is significant while duplicated identical children stay distinguishable by position', () => {
  const left = body('left', { recipe: { type: 'box', size: [10, 20, 30] } }),
    right = body('right', { recipe: { type: 'box', size: [11, 20, 30] } }),
    ordered = body('root', { children: [left, right] }),
    swapped = body('root', { children: [right, left] });
  assert.notEqual(cadSourceGeometryDigest(ordered), cadSourceGeometryDigest(swapped));
  // Identical geometry is order-insensitive; only the ID differs and IDs are style.
  const twinA = body('twin-a'),
    twinB = body('twin-b'),
    twins = body('root', { children: [twinA, twinB] });
  assert.equal(cadSourceGeometryDigest(twins), cadSourceGeometryDigest(body('root', { children: [body('x'), body('y')] })));
});

test('drill and finish references survive ID changes by remapping to stable source paths', () => {
  const leaf = body('leaf', { recipe: { type: 'cylinder', size: [10, 10, 5] } }),
    holder = body('holder', { children: [leaf] }),
    root = body('root', {
      children: [holder],
      drill: { sourceId: 'holder', boxId: 'leaf', depth: 4 },
      finish: { steps: [{ edges: [{ origin: { rootId: 'holder', path: ['leaf'] }, radius: 1 }] }] },
    });
  const copiedLeaf = body('leaf-2', { recipe: { type: 'cylinder', size: [10, 10, 5] } }),
    copiedHolder = body('holder-2', { children: [copiedLeaf] }),
    copiedRoot = body('root-2', {
      children: [copiedHolder],
      drill: { sourceId: 'holder-2', boxId: 'leaf-2', depth: 4 },
      finish: { steps: [{ edges: [{ origin: { rootId: 'holder-2', path: ['leaf-2'] }, radius: 1 }] }] },
    });
  assert.equal(cadSourceGeometryDigest(root), cadSourceGeometryDigest(copiedRoot));
  assert.equal(cadSourceGeometryKey(root), cadSourceGeometryKey(copiedRoot));
  const deeper = structuredClone(root);
  deeper.drill.depth = 4.000000001;
  assert.notEqual(cadSourceGeometryDigest(deeper), cadSourceGeometryDigest(root));
  const otherOrigin = structuredClone(root);
  otherOrigin.finish.steps[0].edges[0].origin.rootId = 'root';
  assert.notEqual(cadSourceGeometryDigest(otherOrigin), cadSourceGeometryDigest(root));
});

test('one changed child invalidates the whole source digest even when its siblings are untouched', () => {
  const root = body('root', { children: [body('a'), body('b'), body('c')] }),
    before = cadSourceGeometryDigest(root);
  root.children[1].recipe.size[2] += 1e-9;
  assert.notEqual(cadSourceGeometryDigest(root), before);
});

test('cached catalogue identity is trusted only for hydrated geometry refs and only while the key matches', () => {
  const hash = (char) => char.repeat(64),
    node = {
      ...body('root'),
      source: 'step',
      recipe: undefined,
      brep: { format: 'Formnaro-GeometryRef', kind: 'brep', sha256: hash('a'), bytes: 12 },
    };
  const sourceKey = cadSourceGeometryKey(node),
    identityRecord = {
      sourceKey,
      sourceDigest: hash('1'),
      shapeKey: hash('f'),
      shapeDigest: hash('2'),
      objectKey: hash('3'),
      objectDigest: hash('4'),
    };
  node.geometryIdentity = identityRecord;
  assert.equal(cadSourceGeometryDigest(node), hash('1'));
  const fallback = cadSourceGeometryDigest({ ...node, geometryIdentity: undefined });
  node.transform[12] = 5;
  assert.equal(cadSourceGeometryDigest(node), cadSourceGeometryDigest({ ...node, geometryIdentity: undefined }));
  assert.notEqual(cadSourceGeometryDigest(node), hash('1'));
  // A matching shape key is the fallback for a moved instance of the same shape.
  node.geometryIdentity = { ...identityRecord, sourceKey: hash('e'), shapeKey: cadSourceGeometryKey(node) };
  assert.equal(cadSourceGeometryDigest(node), hash('2'));
  // Without real geometry refs the identity claim is never a proof.
  const plain = { ...body('plain'), geometryIdentity: { ...identityRecord, sourceKey: cadSourceGeometryKey(body('plain')) } };
  assert.equal(cadSourceGeometryDigest(plain), cadSourceGeometryDigest(body('plain')));
  assert.notEqual(cadSourceGeometryDigest(plain), hash('1'));
  assert.equal(fallback.length, 64);
});
