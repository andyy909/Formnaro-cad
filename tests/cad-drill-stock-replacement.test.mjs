import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareCadDrillSourceReplacement,
  remapCadDrillStockParameters,
} from '../src/cad-drill-source-replacement-data.js';

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const translated = (x, y, z) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const target = (rootId, path = []) => ({rootId, path});
const layer = {id: 'default', name: 'Standard', hidden: false, locked: false};
const projectShell = (nodes = []) => ({
  nodes,
  layers: [layer],
  folders: [],
  workplane: {origin: [0, 0, 0], orientation: [0, 0, 0, 1], reference: null},
});
function native(id, size = [20, 20, 10], extra = {}) {
  return {
    id,
    kind: 'cad',
    layerId: 'default',
    folderId: null,
    source: 'native',
    solid: true,
    transform: identity(),
    recipe: {type: 'box', size},
    stats: {bounds: {min: size.map((v) => -v / 2), max: size.map((v) => v / 2)}, volume: size[0] * size[1] * size[2]},
    ...extra,
  };
}
function drill(id, sourceId, children, extra = {}) {
  return {
    id,
    kind: 'cad',
    layerId: 'default',
    folderId: null,
    source: 'group',
    solid: true,
    operation: 'intersection',
    transform: identity(),
    drill: {
      version: 1,
      sourceId,
      boxId: sourceId,
      feature: 'box-face-top',
      anchor: {point: [0, 0, 5], normal: [0, 0, 1]},
      sourceBounds: {min: [-10, -10, -5], max: [10, 10, 5]},
      termination: 'through',
      kind: 'plain',
      diameter: 6,
      depth: 10,
      gap: 0,
      ...extra,
    },
    stats: {bounds: {min: [-10, -10, -5], max: [10, 10, 5]}, volume: 1000},
    children,
  };
}
function replacementProject() {
  const part = drill('part', 'body', [native('body', [20, 20, 10])]);
  const source = native('newbase', [30, 30, 12], {transform: translated(50, 0, 0)});
  return {project: projectShell([part, source]), source};
}

test('replacing the bore source rewrites one stock slot and captures the chosen source geometry and placement', () => {
  const {project, source} = replacementProject();
  const before = JSON.stringify(project);
  const plan = prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('newbase')}, [{path: []}]);
  assert.equal(plan.version, 1);
  assert.deepEqual(plan.sourceTarget, target('newbase'));
  assert.deepEqual(plan.previousStockTarget, target('part', ['body']));
  assert.deepEqual(plan.stockTarget, target('part', ['body']));
  assert.equal(plan.oldNode.id, 'body');
  const stock = plan.project.nodes[0].children[0];
  assert.deepEqual(stock.transform, source.transform);
  assert.deepEqual(stock.stats, source.stats);
  assert.deepEqual(stock.recipe, {type: 'box', size: [30, 30, 12]});
  assert.equal(stock.sourceId, undefined);
  assert.equal(plan.project.nodes[0].drill.sourceId, 'body');
  assert.equal(plan.project.nodes[0].drill.boxId, 'body');
  assert.deepEqual(plan.requiredRootIds, ['part', 'newbase']);
  assert.equal(JSON.stringify(project), before, 'the input project must stay untouched');
});

test('a multi-level drill branch maps relative placement against its own parent and rewrites every drill slot', () => {
  const inner = drill('inner', 'body', [native('body', [20, 20, 10])], {diameter: 4});
  inner.transform = translated(0, 0, 10);
  const part = drill('part', 'inner', [inner], {diameter: 6});
  const source = native('newbase', [30, 30, 12], {transform: translated(50, 0, 0)});
  const project = projectShell([part, source]);
  const plan = prepareCadDrillSourceReplacement(
    project,
    'part',
    {path: [], source: target('newbase')},
    [{path: []}, {path: ['inner']}],
  );
  assert.deepEqual(plan.drills.map((entry) => entry.target), [target('part'), target('part', ['inner'])]);
  assert.deepEqual(plan.previousStockTarget, target('part', ['inner', 'body']));
  const stock = plan.project.nodes[0].children[0].children[0];
  assert.deepEqual(stock.transform, translated(50, 0, -10));
  assert.equal(plan.project.nodes[0].drill.sourceId, 'inner');
  assert.equal(plan.project.nodes[0].drill.boxId, 'body');
  assert.equal(plan.project.nodes[0].children[0].drill.sourceId, 'body');
  assert.equal(plan.project.nodes[0].children[0].drill.boxId, 'body');
});

test('remapping stock parameters follows bindings, variant states, base states and FreeCAD inputs', () => {
  const previousStockTarget = target('part', ['old-stock']);
  const stockTarget = target('part', ['new-stock']);
  const plan = {previousStockTarget, stockTarget};
  const data = {
    version: 2,
    parameters: [{id: 'p-width', name: 'width', value: 20}],
    bindings: [{id: 'b-width', parameterId: 'p-width', target: previousStockTarget, field: 'size.0'}],
    variants: [{id: 'v-wide', name: 'Breit', values: [], states: [{target: previousStockTarget, hidden: true}]}],
    baseStates: [{target: previousStockTarget, hidden: false, suppressed: false}],
    activeVariantId: null,
    freecad: [{target: previousStockTarget, inputs: [{name: 'input1', target: previousStockTarget}]}],
  };
  const before = JSON.stringify(data);
  const next = remapCadDrillStockParameters(data, plan);
  assert.notEqual(next, data);
  assert.deepEqual(next.bindings[0].target, stockTarget);
  assert.deepEqual(next.variants[0].states[0].target, stockTarget);
  assert.deepEqual(next.baseStates[0].target, stockTarget);
  assert.deepEqual(next.freecad[0].target, stockTarget);
  assert.deepEqual(next.freecad[0].inputs[0].target, stockTarget);
  assert.equal(next.parameters[0].value, 20);
  assert.equal(JSON.stringify(data), before, 'remapping must not mutate the supplied parameter data');
  assert.equal(remapCadDrillStockParameters(undefined, plan), undefined);
  const same = remapCadDrillStockParameters(data, {previousStockTarget, stockTarget: previousStockTarget});
  assert.equal(same, data, 'an unchanged slot returns the original object');
});

test('a lost source gets a fresh collision-free stock identity and existing parameter slots follow it', () => {
  const part = drill('part', 'oldbody', [], {});
  const colliding = native('oldbody', [8, 8, 8]);
  const source = native('newbase', [30, 30, 12]);
  const project = projectShell([part, colliding, source]);
  project.projectParameters = {
    version: 1,
    parameters: [{id: 'p-width', name: 'width', value: 20}],
    bindings: [{id: 'b-width', parameterId: 'p-width', target: target('part', ['oldbody']), field: 'size.0'}],
    variants: [],
    activeVariantId: null,
  };
  const plan = prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('newbase')}, [{path: []}]);
  assert.equal(plan.previousStockTarget.rootId, 'part');
  assert.deepEqual(plan.previousStockTarget.path, ['oldbody']);
  assert.match(plan.stockTarget.path[0], /^drill-stock-[a-f0-9]{32}$/);
  assert.equal(plan.project.nodes[0].children.length, 1);
  assert.equal(plan.project.nodes[0].children[0].id, plan.stockTarget.path[0]);
  assert.equal(plan.project.nodes[0].drill.sourceId, plan.stockTarget.path[0]);
  assert.deepEqual(plan.project.projectParameters.bindings[0].target, plan.stockTarget);
  assert.deepEqual(project.projectParameters.bindings[0].target, target('part', ['oldbody']));
});

test('source replacement rejects foreign request keys, missing or inactive sources and non-single CAD bodies', () => {
  const {project} = replacementProject();
  assert.throws(
    () => prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('newbase'), extra: true}, [{path: []}]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
  const groupSource = native('group-source', [30, 30, 12]);
  groupSource.source = 'group';
  groupSource.children = [native('child')];
  const withGroup = projectShell([structuredClone(project.nodes[0]), groupSource]);
  assert.throws(
    () => prepareCadDrillSourceReplacement(withGroup, 'part', {path: [], source: target('group-source')}, [{path: []}]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
  const hiddenSource = native('hidden-source', [30, 30, 12], {hidden: true});
  const withHidden = projectShell([structuredClone(project.nodes[0]), hiddenSource]);
  assert.throws(
    () => prepareCadDrillSourceReplacement(withHidden, 'part', {path: [], source: target('hidden-source')}, [{path: []}]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
  const lockedBranch = structuredClone(project);
  lockedBranch.nodes[0].locked = true;
  assert.throws(
    () => prepareCadDrillSourceReplacement(lockedBranch, 'part', {path: [], source: target('newbase')}, [{path: []}]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
});

test('missing replacement source roots, paths and drill branches carry CAD_DRILL_SOURCE_REPLACEMENT_INVALID', () => {
  const {project} = replacementProject();
  const before = structuredClone(project);
  const code = 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID';
  const replace = (id, path, source) => () =>
    prepareCadDrillSourceReplacement(project, id, {path, source}, [{path: []}]);
  assert.throws(replace('part', [], target('missing')), {code, message: 'Das CAD-Bezugsobjekt fehlt.'});
  assert.throws(replace('part', [], target('newbase', ['gone'])), {code, message: 'Die ausgewählte CAD-Quelle fehlt.'});
  assert.throws(replace('part', [], {rootId: 'newbase'}), {code});
  assert.throws(replace('missing', [], target('newbase')), {code, message: 'Das CAD-Bezugsobjekt fehlt.'});
  assert.throws(replace('part', ['gone'], target('newbase')), {code, message: 'Die ausgewählte CAD-Quelle fehlt.'});
  assert.deepEqual(project, before);
});

test('source replacement requires an explicit binding for every drill and blocks pending source parameters', () => {
  const inner = drill('inner', 'body', [native('body', [20, 20, 10])]);
  const part = drill('part', 'inner', [inner]);
  const source = native('newbase', [30, 30, 12]);
  const project = projectShell([part, source]);
  assert.throws(
    () => prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('newbase')}, [{path: []}]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
  project.projectParameters = {
    version: 1,
    parameters: [{id: 'p-width', name: 'width', value: 30}],
    bindings: [{id: 'b-width', parameterId: 'p-width', target: target('newbase'), field: 'size.0'}],
    variants: [],
    activeVariantId: null,
  };
  assert.throws(
    () =>
      prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('newbase')}, [
        {path: []},
        {path: ['inner']},
      ]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
});

test('STEP replacement sources accept a single body but refuse retained drill patterns', () => {
  const source = {
    id: 'step-source',
    kind: 'cad',
    layerId: 'default',
    folderId: null,
    source: 'step',
    solid: true,
    transform: identity(),
    brep: {data: 'b'.repeat(32)},
    stats: {bounds: {min: [-10, -10, 0], max: [10, 10, 10]}, volume: 2000},
    metadata: {importedFile: 'base.step'},
  };
  const part = drill('part', 'body', [native('body', [20, 20, 10])], {
    pattern: {version: 1, kind: 'line', count: 2, step: [10, 0, 0], skip: []},
  });
  const project = projectShell([part, source]);
  assert.throws(
    () => prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('step-source')}, [{path: []}]),
    {code: 'CAD_DRILL_SOURCE_REPLACEMENT_INVALID'},
  );
  delete part.drill.pattern;
  const plan = prepareCadDrillSourceReplacement(project, 'part', {path: [], source: target('step-source')}, [{path: []}]);
  assert.equal(plan.version, 3);
  const stock = plan.project.nodes[0].children[0];
  assert.deepEqual(stock.brep, source.brep);
  assert.equal(stock.metadata.importedFile, 'base.step');
  assert.equal(stock.recipe, undefined);
});
