import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, Vector3 } from 'three';
import { createCadAutomationAccess } from '../src/cad-automation-access.js';
import { createCadJoint } from '../src/cad-joints-data.js';
import { inspectionFrame } from '../src/cad-ai-inspection-frame.js';
import { inspectionPlan } from '../src/cad-ai-inspection-options.js';
import { labelSamples } from '../src/cad-ai-inspection-labels.js';
import { renderAIPreviewImages } from '../src/cad-ai-preview-images.js';

const at = (x = 0, y = 0, z = 0) => new Matrix4().makeTranslation(x, y, z).toArray();
function fixture() {
  const part = (id, x) => ({ id, name: id, layerId: 'visible', kind: 'cad', solid: true, transform: at(x) });
  const project = {
    nodes: [
      part('base', 0),
      part('axis', 20),
      { ...part('tool', 30), solid: false },
      { ...part('other', 50), layerId: 'hidden' },
    ],
    layers: [{ id: 'visible' }, { id: 'hidden', hidden: true }],
    folders: [],
  };
  const display = {
    meshes: project.nodes.map(({ id, transform }) => ({
      id,
      kind: 'cad',
      transform,
      mesh: { vertices: [-2, -4, -1, 2, 4, 1], triangles: [0, 1, 0] },
    })),
  };
  return { project, display };
}
test('inspection limits display to visible material roots, validates arguments before CAD work', () => {
  const { project } = fixture();
  assert.deepEqual(inspectionPlan(project, {}).ids, ['base', 'axis']);
  assert.deepEqual(inspectionPlan(project, { ids: ['axis'], quality: 'fast' }).quality, {
    deflection: 0.25,
    angleDegrees: 20,
  });
  for (const options of [
    null,
    [],
    { id: 'base' },
    { ids: [] },
    { ids: ['base', 'base'] },
    { ids: ['tool'] },
    { focusId: 'other' },
    { ids: ['base'], transparentIds: ['axis'] },
    { zoom: 0 },
    { explode: Infinity },
    { opacity: 2 },
    { quality: 'weird' },
    { section: { normal: [1, 0, 0] } },
    { direction: [0, 0, 0] },
    { up: [0, 1, NaN] },
    { labels: 'yes' },
    { values: [{ jointId: 'j', value: 1, extra: true }] },
  ])
    assert.throws(() => inspectionPlan(project, options), { code: 'INVALID_INSPECTION' });
});
test('orthographic detail uses world coordinates, clips the requested side and changes no model or display data', () => {
  const { project, display } = fixture(),
    before = structuredClone({ project, display });
  const { camera, plane, report } = inspectionFrame(project, display, {
    focusId: 'axis',
    direction: [0, 0, 2],
    zoom: 2,
    section: { normal: [0, -2, 0], point: [20, 1, 0] },
  });
  assert.deepEqual(report.target, [20, 0, 0]);
  assert.deepEqual(report.direction, [0, 0, 1]);
  assert.equal(report.spanMm, 4.4);
  assert.ok(new Vector3(20, 0, 0).project(camera).length() < 1);
  assert.equal(plane.distanceToPoint(new Vector3(20, 0, 0)), 1);
  assert.equal(plane.distanceToPoint(new Vector3(20, 2, 0)), -1);
  assert.deepEqual(
    inspectionFrame(project, display, { direction: [1, 2, 3], target: [6, 5, 4] }).report.target,
    [6, 5, 4],
  );
  assert.throws(() => inspectionFrame(project, display, { direction: [0, 0, 1], up: [0, 0, -1] }), /parallel/);
  assert.throws(
    () => inspectionFrame(project, display, { section: { point: [40, 0, 0], normal: [1, 0, 0] } }),
    /gesamte Auswahl/,
  );
  assert.deepEqual({ project, display }, before);
});
test('inspection applies pose deltas to each colored part frame, then explodes roots as rigid units', () => {
  const { project, display } = fixture();
  project.joints = createCadJoint(project, {
    id: 'j',
    kind: 'prismatic',
    parentId: 'base',
    childId: 'axis',
    origin: [0, 0, 0],
    axis: [1, 0, 0],
  });
  const axis = display.meshes[1];
  display.meshes.push({ ...axis, rootId: 'axis', transform: at(24) });
  const before = structuredClone({ project, display });
  const { roots, report } = inspectionFrame(project, display, {
    values: [{ jointId: 'j', value: 10 }],
    explode: 1,
    focusId: 'axis',
  });
  // Posed assembly spans -2..36. Root centers 0 and 32 each move away from x=17.
  assert.equal(roots.get('base').records[0].transform.elements[12], -17);
  assert.deepEqual(
    roots.get('axis').records.map((i) => i.transform.elements[12]),
    [45, 49],
  );
  assert.deepEqual(report.target, [47, 0, 0]);
  assert.deepEqual(report.values, [{ jointId: 'j', value: 10 }]);
  assert.throws(() => inspectionFrame(project, display, { values: [{ jointId: 'j', value: 102 }] }), {
    code: 'JOINT_LIMIT',
  });
  assert.deepEqual({ project, display }, before);
});
test('inspection enforces the image budget after isolation and rejects missing geometry before WebGL', () => {
  const { project, display } = fixture();
  display.meshes[0].mesh.vertices = { length: 64 * 1024 * 1024 };
  assert.throws(() => renderAIPreviewImages(project, display, { inspection: {} }), /Grafikbudget/);
  assert.deepEqual(inspectionFrame(project, display, { ids: ['axis'] }).report.target, [20, 0, 0]);
  assert.throws(() => inspectionFrame(project, { meshes: [] }, { ids: ['axis'] }), /Anzeigedaten/);
});
test('label anchors use actual visible pixels, including 16-bit part IDs around a central bore', () => {
  const side = 13,
    pixels = new Uint8Array(4 * side * side);
  for (let y = 0; y < side; y++)
    for (let x = 0; x < side; x++)
      if (Math.hypot(x - 6, y - 6) > 3) {
        pixels[4 * (y * side + x)] = 44;
        pixels[4 * (y * side + x) + 1] = 1;
      }
  const [label] = labelSamples(pixels, side);
  assert.equal(label.slot, 300);
  assert.ok(Math.hypot(label.x - 0.5, label.y - 0.5) > 3 / side);
});
test('confirmed inspection binds revision and scope, uses only the requested roots, never calls shared screenshot', async () => {
  const { project } = fixture();
  let scope = 1,
    calls = 0;
  const controller = {
    revision: () => 'v1',
    projectScope: () => scope,
    readSnapshot: () => project,
    display: async (p, q, o) => {
      assert.equal(p, project);
      assert.deepEqual(q, { deflection: 0.25, angleDegrees: 20 });
      assert.deepEqual(o.ids, ['axis']);
      calls++;
      scope++;
      return { meshes: [] };
    },
  };
  const access = createCadAutomationAccess({ controller, screenshot: () => assert.fail('workspace capture') });
  const request = { revision: 'v1', inspection: { ids: ['axis'], quality: 'fast' } };
  await assert.rejects(access.dispatch('screenshot', { ...request, previewId: 'unknown' }), {
    code: 'PREVIEW_MISSING',
  });
  await assert.rejects(access.dispatch('screenshot', { ...request, revision: 'old' }), { code: 'STALE_REVISION' });
  await assert.rejects(access.dispatch('screenshot', { ...request, other: true }), /revision/);
  await assert.rejects(access.dispatch('screenshot', { inspection: {} }), /revision/);
  assert.equal(calls, 0);
  for (let i = 0; i < 2; i++) await assert.rejects(access.dispatch('screenshot', request), { code: 'STALE_REVISION' });
  assert.equal(calls, 2);
});
