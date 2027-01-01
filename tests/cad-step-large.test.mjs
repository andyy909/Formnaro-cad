import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { CAD_PROJECT_LIMITS } from '../src/cad-project.js';
import { fnpackRequestRoots } from '../src/cad-fnpack-controller.js';
import { validateGeometryRef } from '../src/cad-geometry-ref.js';
import { geometryReferences } from '../backend/fnpack.cjs';
import { checkedSplineVolume } from '../src/cad-spline-volume.js';
import { cadBounds, transformCad, validateCadSolid } from '../src/cad-native-kernel.js';
import { buildCadRecipe } from '../src/cad-recipes.js';

test('binary STEP data is never enumerated for project IDs, explicit selectors still work', () => {
  const part = { id: 'base', name: 'Base' };
  const bytes = new Uint8Array(10);
  Object.defineProperty(bytes, 'sourceId', {
    enumerable: true,
    get() {
      throw Error('enumerated file');
    },
  });
  const request = { job: 'command', operation: { kind: 'importStepAssembly', bytes } };
  assert.deepEqual(fnpackRequestRoots({ nodes: [part] }, request), []);
  request.operation.options = { sourceId: 'base' };
  assert.deepEqual(fnpackRequestRoots({ nodes: [part] }, request), ['base']);
});

test('native STEP reader, project validator and package references agree on the individual BRep limit', async () => {
  const limit = 24 * 1024 * 1024;
  assert.equal(CAD_PROJECT_LIMITS.brepBytes, limit);
  const cpp = await readFile(new URL('../cad-kernel-build/wrappers/formnaro-cad-bridge.cpp', import.meta.url), 'utf8');
  assert.match(cpp, /brep.size\(\)>24\*1024\*1024 \|\| brepBytes>40\*1024\*1024/);
  const ref = { format: 'Formnaro-GeometryRef', kind: 'brep', sha256: 'a'.repeat(64), bytes: limit };
  assert.deepEqual(validateGeometryRef(ref, 'brep'), ref);
  assert.equal(geometryReferences({ brep: ref }).size, 1);
  ref.bytes++;
  assert.throws(() => validateGeometryRef(ref, 'brep'));
  assert.throws(() => geometryReferences({ brep: ref }));
});

test('solid bounds agree with exact OCCT bounds for placed native and affine spline bodies', async () => {
  const oc = await loadCadKernel();
  assert.equal(typeof oc.FormnaroCadBridge.AddSolidBounds, 'function');
  const original = buildCadRecipe(oc, { type: 'cylinder', size: [20, 20, 10] });
  const moved = transformCad(oc, original, [1.3, 0.2, 0, 0, 0, 1.1, 0, 0, 0.5, 0, 1, 0, 50, 5, 7, 1]);
  try {
    for (const shape of [original, moved]) {
      const box = new oc.Bnd_Box();
      try {
        oc.BRepBndLib.AddOptimal(shape, box, false, false);
        const bounds = cadBounds(oc, shape);
        assert.deepEqual(bounds.min, [box.GetXMin(), box.GetYMin(), box.GetZMin()]);
        assert.deepEqual(bounds.max, [box.GetXMax(), box.GetYMax(), box.GetZMax()]);
      } finally {
        box.delete();
      }
    }
  } finally {
    moved.delete();
    original.delete();
  }
});

test('dense cylindrical pcurves retain the native volume with both seam orientations', async () => {
  const oc = await loadCadKernel();
  const shape = buildCadRecipe(oc, { type: 'cylinder', size: [20, 20, 10] });
  const p = new oc.gp_Pnt(4, -3, 6),
    n = new oc.gp_Dir(1, Math.SQRT2, Math.sqrt(3)),
    plane = new oc.gp_Pln(p, n);
  // Represent each straight UV trim as the same degree-one spline with
  // 101 uniformly spaced knots. All geometry and derivatives remain OCCT's.
  let rational = false;
  function DenseCurve(edge, face) {
    const c = new oc.BRepAdaptor_Curve2d(edge, face);
    const t = (i) => c.FirstParameter() + (c.LastParameter() - c.FirstParameter()) * ((i - 1) / 100);
    return {
      GetType: () => oc.GeomAbs_CurveType.GeomAbs_BSplineCurve,
      IsRational: () => rational,
      IsPeriodic: () => false,
      Degree: () => 1,
      NbKnots: () => 101,
      FirstParameter: () => c.FirstParameter(),
      LastParameter: () => c.LastParameter(),
      BSpline: () => ({ NbPoles: () => 101, NbKnots: () => 101, Knot: t, Pole: (i) => c.Value(t(i)), delete() {} }),
      D1: (...args) => c.D1(...args),
      delete: () => c.delete(),
    };
  }
  const kernel = Object.create(oc, { BRepAdaptor_Curve2d: { value: DenseCurve } });
  try {
    const integrate = () => checkedSplineVolume(kernel, shape, '\n7 0 0  1 101 101 ', plane, p, n);
    const expected = validateCadSolid(oc, shape).volume;
    assert.ok(Math.abs(integrate() - expected) < 1e-8);
    rational = true;
    assert.equal(integrate(), null, 'unsupported rational trims use the native fallback');
  } finally {
    plane.delete();
    p.delete();
    n.delete();
    shape.delete();
  }
});
