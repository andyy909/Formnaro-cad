import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { buildCadThread, cadThreadDefinition, hasOriginalThreadChamfer } from '../src/cad-screw-surfaces.js';
import { assertCadRecipeTolerance } from '../src/cad-recipes.js';
import { cadRayHits, validateCadSolid, writeCadBrep } from '../src/cad-native-kernel.js';
import { createCadProject, parseCadProject, serializeCadProject } from '../src/cad-project.js';
import { createCadService } from '../src/cad-service.js';
import { cadNativeMemory } from '../src/cad-native-memory.js';

const oc = await loadCadKernel({ print() {}, printErr() {} });
const trapezoid = { profile: 'trapezoid', diameter: 12, length: 124, pitch: 3, depth: 1.3, leadIn: 0.5 };

test('Tr12×3 spindle keeps core, flanks, crests and both chamfers over 124 mm', () => {
  const phases = [];
  const shape = buildCadThread(oc, trapezoid, { onPhase: (e) => phases.push(e.phase) });
  try {
    const stats = validateCadSolid(oc, shape);
    assert.equal(stats.solids, 1);
    assert.ok(Math.abs(stats.volume - 10561.14831926) < 0.05);
    assertCadRecipeTolerance(oc, shape, cadThreadDefinition(trapezoid).tolerance);
    assert.ok(phases.includes('thread-clip') && !phases.includes('thread-chamfer'));
    // Sample the original profile independently of the volume check.
    const slope = Math.tan(Math.PI / 12);
    for (const z of [-61.95, -61.7, -58.93, -31.4, -1.15, 0.12, 1, 1.49, 30, 60.93, 61.2, 61.92]) {
      const nearest = Math.abs(z + 62 - 3 * Math.round((z + 62) / 3));
      const radius = Math.max(4.7, Math.min(6, 6 - (nearest - 0.375) / slope));
      const expected = Math.min(radius, 5.5 + 62 - Math.abs(z));
      const hits = cadRayHits(oc, shape, { origin: [20, 0, z], direction: [-1, 0, 0] });
      assert.ok(Math.abs(hits[0].point[0] - expected) < 0.0001, 'radius at z=' + z);
    }
    // At the upper end the crest has rotated away from the X axis.
    for (const z of [-61.9, 61.9]) {
      const theta = ((z + 62) * 2 * Math.PI) / 3;
      const x = Math.cos(theta),
        y = Math.sin(theta);
      const [hit] = cadRayHits(oc, shape, { origin: [20 * x, 20 * y, z], direction: [-x, -y, 0] });
      assert.ok(Math.abs(Math.hypot(hit.point[0], hit.point[1]) - 5.6) < 0.0001);
    }
  } finally {
    shape.delete();
  }
});

test('a valid smooth cylinder cannot pass as a complete external thread', () => {
  const proto = oc.BRepAlgoAPI_Fuse.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, 'Shape');
  const cylinder = new oc.BRepPrimAPI_MakeCylinder(3, 1.25);
  const before = cadNativeMemory(oc).state().trackedHandles;
  try {
    proto.Shape = () => cylinder.Shape();
    assert.throws(() => buildCadThread(oc, { length: 1.25, leadIn: 0 }), { code: 'CAD_THREAD_VOLUME' });
    assert.equal(cadNativeMemory(oc).state().trackedHandles, before);
  } finally {
    if (original) Object.defineProperty(proto, 'Shape', original);
    else delete proto.Shape;
    cylinder.delete();
  }
});

test('a failed combined trim retries the separate chamfers and releases the failed construction', () => {
  const proto = oc.BRepAlgoAPI_Common.prototype;
  const original = Object.getOwnPropertyDescriptor(proto, 'HasErrors');
  const hasErrors = proto.HasErrors;
  const before = cadNativeMemory(oc).state().trackedHandles;
  const phases = [];
  const params = { length: 2.5, leadIn: 0.2 };
  let shape, first = true;
  try {
    proto.HasErrors = function () {
      if (!first) return hasErrors.call(this);
      first = false;
      return true;
    };
    shape = buildCadThread(oc, params, { onPhase: (e) => phases.push(e.phase) });
    assert.ok(phases.includes('thread-separate-chamfer') && phases.includes('thread-chamfer'));
    assert.equal(validateCadSolid(oc, shape).solids, 1);
    assert.ok(hasOriginalThreadChamfer(writeCadBrep(oc, shape), params));
    assertCadRecipeTolerance(oc, shape, cadThreadDefinition(params).tolerance);
  } finally {
    if (original) Object.defineProperty(proto, 'HasErrors', original);
    else delete proto.HasErrors;
    shape?.delete();
  }
  assert.equal(cadNativeMemory(oc).state().trackedHandles, before);
});

test('original and combined chamfers retain independent face order after reload and eviction', async () => {
  const params = { length: 2.5, leadIn: 0.2, hand: 'left', phase: 43 };
  const recipe = { type: 'thread', size: [8, 8, 2.5], params };
  const original = buildCadThread(oc, params, { separateChamfer: true });
  const service = createCadService({ oc });
  try {
    const current = service.nativeNode(recipe, { id: 'new' });
    const legacy = structuredClone(current);
    legacy.id = 'old';
    legacy.brep.data = writeCadBrep(oc, original);
    legacy.stats.volume = 1;
    assert.ok(hasOriginalThreadChamfer(legacy.brep.data, params));
    assert.ok(!hasOriginalThreadChamfer(current.brep.data, params));
    const project = await service.rebuild(createCadProject({ nodes: [legacy, current] }));
    assert.ok(project.nodes[0].brep.data === legacy.brep.data);
    assert.ok(project.nodes[1].brep.data === current.brep.data);
    assert.ok(Math.abs(project.nodes[0].stats.volume - current.stats.volume) < 0.001);
    const text = serializeCadProject(project);
    service.releaseCaches();
    assert.ok(serializeCadProject(await service.rebuild(parseCadProject(text))) === text);
  } finally {
    service.dispose();
    original.delete();
  }
});
