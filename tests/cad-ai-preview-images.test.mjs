import test from 'node:test';
import assert from 'node:assert/strict';
import { renderAIPreviewImages } from '../src/cad-ai-preview-images.js';

const LIMIT = 64 * 1024 * 1024;
const BUDGET_MESSAGE = 'Die KI-Bildvorschau überschreitet das Grafikbudget.';
const isBudgetError = (error) => error?.message === BUDGET_MESSAGE;
const display = (...meshes) => ({ meshes });
const entry = (mesh) => ({ mesh });
const isDomlessRendererFailure = (error) =>
  error instanceof ReferenceError && /document is not defined/.test(error.message);

test('The vertex budget rejects one byte over the limit before touching project or renderer state', () => {
  const oversized = display(entry({ vertices: { length: LIMIT / 4 + 1 } }));
  assert.throws(() => renderAIPreviewImages(null, oversized), isBudgetError);
  assert.throws(() => renderAIPreviewImages(undefined, oversized, { benchmarkThumbnail: true }), isBudgetError);
});

test('The 64 MiB boundary itself is inclusive and only the next vertex is rejected', () => {
  assert.throws(
    () => renderAIPreviewImages(null, display(entry({ vertices: { length: LIMIT / 4 } }))),
    isDomlessRendererFailure,
  );
  assert.throws(
    () => renderAIPreviewImages(null, display(entry({ vertices: { length: LIMIT / 4 + 1 } }))),
    isBudgetError,
  );
});

test('Triangles and the vertices/verts alias use the same four bytes per entry', () => {
  assert.throws(
    () => renderAIPreviewImages(null, display(entry({ vertices: null, triangles: { length: LIMIT / 4 } }))),
    isDomlessRendererFailure,
  );
  assert.throws(
    () => renderAIPreviewImages(null, display(entry({ vertices: null, triangles: { length: LIMIT / 4 + 1 } }))),
    isBudgetError,
  );
  assert.throws(
    () => renderAIPreviewImages(null, display(entry({ verts: { length: LIMIT / 4 } }))),
    isDomlessRendererFailure,
  );
  assert.throws(() => renderAIPreviewImages(null, display(entry({ verts: { length: LIMIT / 4 + 1 } }))), isBudgetError);
});

test('A present vertices array wins over verts, so the alias is not double counted', () => {
  const both = entry({ vertices: { length: 0 }, verts: { length: LIMIT / 4 + 1 } });
  assert.throws(() => renderAIPreviewImages(null, display(both)), isDomlessRendererFailure);
  const aliasOnly = entry({ vertices: undefined, verts: { length: LIMIT / 4 + 1 } });
  assert.throws(() => renderAIPreviewImages(null, display(aliasOnly)), isBudgetError);
});

test('Counts add up across meshes and the total may not cross the limit', () => {
  const eighth = LIMIT / 8;
  const exact = display(entry({ vertices: { length: eighth } }), entry({ triangles: { length: eighth } }));
  assert.throws(() => renderAIPreviewImages(null, exact), isDomlessRendererFailure);
  const over = display(
    entry({ vertices: { length: eighth } }),
    entry({ triangles: { length: eighth } }),
    entry({ vertices: { length: 1 } }),
  );
  assert.throws(() => renderAIPreviewImages(null, over), isBudgetError);
});

test('Empty or count-less meshes contribute zero and never fail the budget check', () => {
  for (const meshes of [[], [entry({})], [entry({ vertices: null, triangles: null })], [entry({ verts: null })]])
    assert.throws(() => renderAIPreviewImages(null, { meshes }), isDomlessRendererFailure);
  assert.equal(LIMIT % 4, 0);
});

test('The pre-check reads only vertices and triangles, not element contents', () => {
  const reads = [];
  const mesh = new Proxy(
    { vertices: { length: LIMIT / 4 + 1 }, triangles: { length: 0 } },
    {
      get(target, key) {
        reads.push(String(key));
        if (key !== 'vertices' && key !== 'triangles') throw Error('unexpected read: ' + String(key));
        return target[key];
      },
    },
  );
  assert.throws(() => renderAIPreviewImages(null, display(entry(mesh))), isBudgetError);
  assert.deepEqual(reads, ['vertices', 'triangles']);
});

test('The rejection is deterministic, exact and independent of the thumbnail flag', () => {
  const frozen = Object.freeze(display(Object.freeze(entry(Object.freeze({ vertices: { length: LIMIT / 4 + 1 } })))));
  for (let i = 0; i < 3; i++) {
    assert.throws(() => renderAIPreviewImages(null, frozen), isBudgetError);
    assert.throws(() => renderAIPreviewImages(null, frozen, { benchmarkThumbnail: true }), isBudgetError);
  }
  assert.deepEqual(Object.keys(frozen), ['meshes']);
});
