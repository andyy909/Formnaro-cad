import test from 'node:test';
import assert from 'node:assert/strict';
import {
  patternsForCadContourStates,
  planCadPatternContours,
  patternContourReferenceScope,
} from '../src/cad-linked-pattern-contour-data.js';
import { stampCadContourLink } from '../src/cad-linked-contours-data.js';
import { stampCadProjectParameters } from '../src/cad-project-parameters-data.js';

const target = (rootId, path = []) => ({ rootId, path });
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const profile = () => ({
  elements: [{ id: 'circle', type: 'circle', center: [0, 0], diameter: 20 }],
  loops: [{ id: 'outer', role: 'outer', elements: ['circle'] }],
});
const body = (id, overrides = {}) => ({
  id,
  kind: 'cad',
  source: 'native',
  solid: true,
  layerId: 'default',
  folderId: null,
  recipe: { type: 'cylinder', size: [20, 20, 10] },
  brep: { data: `${id} native brep` },
  transform: identity(),
  ...overrides,
});
const sketch = (id, overrides = {}) => {
  const node = body(id, {
    recipe: {
      type: 'sketch',
      size: [20, 20, 2],
      sketch: {
        version: 2,
        kind: 'profile',
        variables: [{ name: 'height', value: '2' }],
        dimensions: { height: 'height' },
        ...profile(),
      },
    },
    ...overrides,
  });
  return node;
};
const faceFrame = (z = 10) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, z, 1];
const scopeCode = (error) => error.code === 'PATTERN_CONTOUR_SCOPE_UNSUPPORTED';

function linkedFixture({ chain = false, bound = false, mirror = false } = {}) {
  const source = body('source'),
    copy = body('copy-a'),
    out1 = sketch('out-1'),
    out2 = sketch('out-2');
  // Mirrored + rotated + translated copy: a reflection is a legal affine placement.
  copy.transform = mirror
    ? [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 35, 7, -2, 1]
    : [0, 1, 0, 0, -1, 0, 0, 0, 0, 0, 1, 0, 35, 7, -2, 1];
  out1.transform[14] = 10;
  out2.transform[14] = 12;
  const pattern = {
    version: 1,
    id: 'pattern',
    sourceId: 'source',
    instances: [{ id: 'copy-a', index: 0 }],
    excluded: [],
    bindings: [],
  };
  const project = {
    nodes: [source, copy, out1, out2],
    layers: [{ id: 'default', hidden: false, locked: false }],
    folders: [],
    linkedPatterns: { version: 1, patterns: [pattern] },
    contourLinks: { version: 1, links: [] },
  };
  project.contourLinks.links.push(
    stampCadContourLink(
      project,
      { id: 'link-1', source: target('copy-a'), target: target('out-1'), selector: { kind: 'native-role', role: 'cylinder.cap.max' } },
      { profile: profile(), faceFrame: faceFrame(10), elementMap: [{ id: 'circle', sourceKey: 'cylinder.edge.cap.max' }] },
    ),
  );
  if (chain)
    project.contourLinks.links.push(
      stampCadContourLink(
        project,
        { id: 'link-2', source: target('out-1'), target: target('out-2'), selector: { kind: 'native-role', role: 'sketch.cap.max' } },
        { profile: profile(), faceFrame: faceFrame(12), elementMap: [{ id: 'circle', sourceKey: 'sketch.edge.circle' }] },
      ),
    );
  if (bound) {
    out1.recipe.sketch.variables[0].value = '3';
    project.projectParameters = stampCadProjectParameters(project, {
      version: 1,
      parameters: [{ id: 'height', name: 'height', value: 3 }],
      bindings: [
        { id: 'height-binding', parameterId: 'height', target: target('out-1'), field: 'sketch.variables.height' },
      ],
      variants: [],
      activeVariantId: null,
    });
  }
  return { project, source, copy, out1, out2, pattern };
}

test('empty or unrelated contour states select no pattern', () => {
  const { project, pattern } = linkedFixture();
  assert.deepEqual(patternsForCadContourStates(project, []), []);
  assert.deepEqual(patternsForCadContourStates(project, [{ target: target('unrelated') }]), []);
  assert.deepEqual(patternsForCadContourStates(project, [{ target: target('out-1') }]), [pattern]);
  project.contourLinks.links = [];
  assert.deepEqual(patternsForCadContourStates(project, [{ target: target('out-1') }]), []);
});

test('a state reaches every transitive contour root and selects each owning pattern exactly once', () => {
  const { project, pattern } = linkedFixture({ chain: true });
  assert.deepEqual(patternsForCadContourStates(project, [{ target: target('out-1') }]), [pattern]);
  assert.deepEqual(patternsForCadContourStates(project, [{ target: target('out-2') }]), [pattern]);
  assert.equal(patternsForCadContourStates(project, [{ target: target('out-2') }, { target: target('out-2') }]).length, 1);
  project.linkedPatterns.patterns.push({ ...pattern, id: 'other', instances: [{ id: 'copy-b', index: 0 }] });
  assert.deepEqual(
    patternsForCadContourStates(project, [{ target: target('out-2') }]).map((entry) => entry.id),
    ['pattern'],
  );
});

test('multiple state targets return matching patterns without mutating links or patterns', () => {
  const { project } = linkedFixture({ chain: true });
  const before = JSON.stringify(project);
  const second = {
    ...project.linkedPatterns.patterns[0],
    id: 'second',
    instances: [{ id: 'out-2', index: 0 }],
  };
  project.linkedPatterns.patterns.push(second);
  const selected = patternsForCadContourStates(project, [
    { target: target('out-1') },
    { target: target('out-2') },
    { target: target('out-2', ['missing']) },
  ]);
  assert.deepEqual(selected.map((entry) => entry.id), ['pattern']);
  assert.equal(JSON.stringify(project).includes('"id":"second"'), true);
  assert.equal(JSON.parse(before).linkedPatterns.patterns.length, 1);
});

test('a pattern without selected contour links returns the exact empty plan', () => {
  const { project, pattern } = linkedFixture();
  project.contourLinks.links = [];
  assert.deepEqual(planCadPatternContours(project, pattern), {
    linkIds: [],
    directLinkIds: [],
    targetRootIds: [],
    requiredRootIds: [],
    targetAddresses: [],
    targetBindings: [],
  });
  project.linkedPatterns.patterns[0].instances = [];
  project.contourLinks.links = [];
  assert.deepEqual(planCadPatternContours(project, pattern).linkIds, []);
});

test('a mirrored and rotated copy still plans its link in dependency order with exact target roots', () => {
  for (const mirror of [false, true]) {
    const { project, pattern } = linkedFixture({ chain: true, mirror }),
      plan = planCadPatternContours(project, pattern);
    assert.deepEqual(plan.linkIds, ['link-1', 'link-2']);
    assert.deepEqual(plan.directLinkIds, ['link-1']);
    assert.deepEqual(plan.targetRootIds, ['out-1', 'out-2']);
    assert.deepEqual(plan.requiredRootIds, ['out-1', 'out-2', 'copy-a']);
    assert.deepEqual(plan.targetAddresses, [target('out-1'), target('out-2')]);
    assert.deepEqual(plan.targetBindings, []);
    assert.equal(project.nodes.find((node) => node.id === 'copy-a').transform[0], mirror ? -1 : 0);
  }
});

test('target parameter bindings remain in the plan while their height control is deferred', () => {
  const { project, pattern } = linkedFixture({ bound: true }),
    plan = planCadPatternContours(project, pattern);
  assert.deepEqual(plan.targetBindings.map((binding) => binding.id), ['height-binding']);
  assert.deepEqual(plan.targetBindings[0].target, target('out-1'));
  assert.equal(plan.targetBindings[0].field, 'sketch.variables.height');
  assert.equal(plan.targetBindings[0].value, 3);
  assert.equal(plan.linkIds.length, 1);
});

test('a copied contour cannot be its own target and a missing sketch is reported as unsupported', () => {
  const { project, pattern } = linkedFixture();
  project.contourLinks.links[0].target = target('copy-a');
  assert.throws(() => planCadPatternContours(project, pattern), scopeCode);
  const missing = linkedFixture();
  missing.project.contourLinks.links[0].target = target('ghost');
  assert.throws(() => planCadPatternContours(missing.project, missing.pattern), scopeCode);
  const lost = linkedFixture();
  lost.project.nodes = lost.project.nodes.filter((node) => node.id !== 'out-1');
  assert.throws(() => planCadPatternContours(lost.project, lost.pattern), scopeCode);
});

test('hidden containers and non-sketch target features are refused before materialisation', () => {
  const hidden = linkedFixture();
  hidden.project.layers[0].hidden = true;
  assert.throws(() => planCadPatternContours(hidden.project, hidden.pattern), scopeCode);
  const protectedTarget = linkedFixture();
  protectedTarget.out1.finish = { steps: [] };
  assert.throws(() => planCadPatternContours(protectedTarget.project, protectedTarget.pattern), scopeCode);
  const plainBody = linkedFixture();
  plainBody.out1.recipe = { type: 'cylinder', size: [20, 20, 10] };
  assert.throws(() => planCadPatternContours(plainBody.project, plainBody.pattern), scopeCode);
});

test('reference scope drops only the permitted copied links and keeps the caller data intact', () => {
  const { project } = linkedFixture({ chain: true }),
    data = project.contourLinks,
    before = JSON.stringify(data),
    affected = new Set(['copy-a']),
    retained = new Set(['copy-a']),
    scoped = patternContourReferenceScope(data, ['link-1'], affected, retained);
  assert.notEqual(scoped, data);
  assert.deepEqual(scoped.links.map((link) => link.id), ['link-2']);
  assert.deepEqual(data.links.map((link) => link.id), ['link-1', 'link-2']);
  assert.equal(JSON.stringify(data), before);
  assert.equal(patternContourReferenceScope(null, ['link-1'], affected, retained), null);
  assert.equal(patternContourReferenceScope(data, [], affected, retained), data);
});

test('reference scope refuses unsupported or disappearing copies, including path-qualified sources', () => {
  const { project } = linkedFixture({ chain: true }),
    data = project.contourLinks,
    affected = new Set(['copy-a']),
    retained = new Set(['copy-a']);
  assert.throws(() => patternContourReferenceScope(data, ['link-1'], new Set(['other']), retained), scopeCode);
  assert.throws(() => patternContourReferenceScope(data, ['link-1'], affected, new Set(['other'])), scopeCode);
  assert.throws(() => patternContourReferenceScope(data, ['link-1'], new Set(['copy-a', 'out-1']), retained), scopeCode);
  const nested = linkedFixture();
  nested.project.contourLinks.links[0].source = target('copy-a', ['child']);
  assert.throws(
    () => patternContourReferenceScope(nested.project.contourLinks, ['link-1'], affected, retained),
    scopeCode,
  );
  assert.doesNotThrow(() =>
    patternContourReferenceScope(nested.project.contourLinks, ['link-1'], affected, retained, {
      sourceBindings: [{ target: target('copy-a', ['child']) }],
    }),
  );
  assert.deepEqual(
    patternContourReferenceScope(data, ['unknown-link'], affected, retained).links.map((link) => link.id),
    ['link-1', 'link-2'],
  );
});
