import test from 'node:test';
import assert from 'node:assert/strict';
import {planCadDrillRebind} from '../src/cad-drill-rebind-plan.js';

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const target = (rootId, path = []) => ({rootId, path});
const layer = {id: 'default', name: 'Standard', hidden: false, locked: false};
const projectShell = (nodes) => ({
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
function drilledPart() {
  const part = native('part', [20, 20, 10], {
    source: 'group',
    operation: 'intersection',
    children: [native('body', [20, 20, 10])],
    drill: {
      version: 1,
      sourceId: 'body',
      boxId: 'body',
      feature: 'box-face-top',
      anchor: {point: [0, 0, 5], normal: [0, 0, 1]},
      sourceBounds: {min: [-10, -10, -5], max: [10, 10, 5]},
      termination: 'through',
      kind: 'plain',
      diameter: 6,
      depth: 10,
      gap: 0,
    },
  });
  return projectShell([part]);
}
function parameterData(value = 6) {
  return {
    version: 1,
    parameters: [{id: 'p-diameter', name: 'diameter', value}],
    bindings: [{id: 'b-diameter', parameterId: 'p-diameter', target: target('part'), field: 'drill.diameter'}],
    variants: [],
    activeVariantId: null,
  };
}
function parameterProject() {
  const project = drilledPart();
  project.projectParameters = parameterData(6);
  return project;
}
function patternProject() {
  const project = projectShell([native('part'), native('copy1', [2, 2, 2])]);
  project.projectParameters = {
    version: 1,
    parameters: [{id: 'p-count', name: 'count', value: 3}],
    bindings: [],
    variants: [],
    activeVariantId: null,
  };
  project.linkedPatterns = {
    version: 1,
    patterns: [
      {
        id: 'pattern-1',
        sourceId: 'part',
        kind: 'line',
        count: 3,
        step: [20, 0, 0],
        excluded: [],
        instances: [{index: 1, id: 'copy1'}],
        bindings: [{field: 'count', parameterId: 'p-count'}],
      },
    ],
  };
  project.drawings = {sheets: [{id: 'sheet-1', views: [{id: 'view-1', sourceIds: ['copy1']}], annotations: []}]};
  return project;
}

test('rebind plans require one to thirteen non-empty string drill paths', () => {
  const project = drilledPart();
  for (const bindings of [
    [],
    Array.from({length: 14}, () => ({path: []})),
    [{path: 'part'}],
    [{path: [4]}],
    [{path: ['']}],
    [{path: Array.from({length: 13}, () => 'x')}],
  ])
    assert.throws(() => planCadDrillRebind(project, {id: 'part', bindings}), {code: 'CAD_DRILL_REBIND_REQUIRED'});
});

test('a parameterless rebind plan returns the exact target scope without touching project data', () => {
  const project = drilledPart();
  const before = JSON.stringify(project);
  const plan = planCadDrillRebind(project, {id: 'part', bindings: [{path: []}]});
  assert.deepEqual(plan.targets, [target('part')]);
  assert.deepEqual(plan.buildTargets, [target('part')]);
  assert.deepEqual(plan.dependentTargets, [target('part')]);
  assert.deepEqual(plan.bindingIds, []);
  assert.deepEqual(plan.requiredRootIds, ['part']);
  assert.equal(plan.patternIds.size, 0);
  assert.deepEqual(plan.patterns, []);
  assert.deepEqual(plan.drawingViews, []);
  assert.deepEqual(plan.contourIds, []);
  assert.deepEqual(plan.freecadTargets, []);
  assert.equal(plan.stockReplacement, null);
  assert.equal(JSON.stringify(project), before);
});

test('a value-only parameter change plans the pending drill binding and keeps the layout intact', () => {
  const project = parameterProject();
  const plan = planCadDrillRebind(project, {id: 'part', bindings: [{path: []}], parameterData: parameterData(8)});
  assert.equal(plan.plan.evaluation.values['p-diameter'], 8);
  assert.deepEqual(plan.plan.changedBindings.map((b) => b.id), ['b-diameter']);
  assert.deepEqual(plan.bindingIds, ['b-diameter']);
  assert.deepEqual(plan.dependentTargets, [target('part')]);
  assert.deepEqual(plan.requiredRootIds, ['part']);
  assert.equal(plan.plan.problems.length, 0);
  assert.equal(project.projectParameters.parameters[0].value, 6, 'the supplied project must stay unchanged');
});

test('rebinding refuses renamed parameters or additional bindings because only values may change', () => {
  const project = parameterProject();
  const renamed = parameterData(8);
  renamed.parameters[0].name = 'bore';
  assert.throws(
    () => planCadDrillRebind(project, {id: 'part', bindings: [{path: []}], parameterData: renamed}),
    {code: 'CAD_DRILL_PARAMETER_LAYOUT_CHANGED'},
  );
  const extra = parameterData(8);
  extra.bindings.push({id: 'b-extra', parameterId: 'p-diameter', target: target('part'), field: 'drill.depth'});
  assert.throws(
    () => planCadDrillRebind(project, {id: 'part', bindings: [{path: []}], parameterData: extra}),
    {code: 'CAD_DRILL_PARAMETER_LAYOUT_CHANGED'},
  );
  const extraParameter = parameterData(8);
  extraParameter.parameters.push({id: 'p-other', name: 'other', value: 1});
  assert.throws(
    () => planCadDrillRebind(project, {id: 'part', bindings: [{path: []}], parameterData: extraParameter}),
    {code: 'CAD_DRILL_PARAMETER_LAYOUT_CHANGED'},
  );
});

test('unresolved stored bindings block the rebind until they are explicitly included', () => {
  const project = parameterProject();
  project.projectParameters.bindings[0].target = target('part', ['gone']);
  assert.throws(() => planCadDrillRebind(project, {id: 'part', bindings: [{path: []}]}), {
    code: 'CAD_DRILL_PARAMETERS_UNRESOLVED',
  });
});

test('a stale pattern parameter blocks the rebind when no common preview data is supplied', () => {
  const project = patternProject();
  project.projectParameters.parameters[0].value = 4;
  assert.throws(() => planCadDrillRebind(project, {id: 'part', bindings: [{path: []}]}), {
    code: 'CAD_DRILL_PARAMETERS_UNRESOLVED',
  });
});

test('one preview scopes parameter, pattern copy and drawing view in dependency order', () => {
  const project = patternProject();
  const data = structuredClone(project.projectParameters);
  data.parameters[0].value = 4;
  const plan = planCadDrillRebind(project, {id: 'part', bindings: [{path: []}], parameterData: data});
  assert.equal(plan.plan.evaluation.values['p-count'], 4);
  assert.deepEqual(plan.patternIds, new Set(['pattern-1']));
  assert.deepEqual(plan.patterns.map((p) => p.id), ['pattern-1']);
  assert.deepEqual(plan.drawingViews, [{sheetId: 'sheet-1', viewId: 'view-1'}]);
  assert.deepEqual(plan.requiredRootIds, ['part', 'copy1']);
  assert.deepEqual(plan.patternDrawings.views, [{sheetId: 'sheet-1', viewId: 'view-1'}]);
  assert.equal(plan.patternContours.linkIds.length, 0);
});

test('contour rebinding accepts only one free ray per existing contour on the same retained source', () => {
  const project = drilledPart();
  const ray = {origin: [0, 0, 20], direction: [0, 0, -1]};
  assert.throws(
    () => planCadDrillRebind(project, {id: 'part', bindings: [{path: []}], contourBindings: [{id: 'c1', reference: {ray}}]}),
    {code: 'CAD_DRILL_REBIND_REQUIRED'},
  );
  assert.throws(
    () =>
      planCadDrillRebind(project, {
        id: 'part',
        bindings: [{path: []}],
        contourBindings: [
          {id: 'c1', reference: {ray}},
          {id: 'c1', reference: {ray}},
        ],
      }),
    {code: 'CAD_DRILL_REBIND_REQUIRED'},
  );
  assert.throws(
    () =>
      planCadDrillRebind(project, {
        id: 'part',
        bindings: [{path: []}],
        contourBindings: [{id: 'c1', reference: {ray, point: [0, 0, 0]}}],
      }),
    {code: 'CAD_DRILL_REBIND_REQUIRED'},
  );
});

test('the plan carries an explicit source replacement and adds both roots to its lazy load scope', () => {
  const part = native('part', [20, 20, 10], {
    source: 'group',
    operation: 'intersection',
    children: [],
    drill: {
      version: 1,
      sourceId: 'oldbody',
      boxId: 'oldbody',
      feature: 'box-face-top',
      anchor: {point: [0, 0, 5], normal: [0, 0, 1]},
      sourceBounds: {min: [-10, -10, -5], max: [10, 10, 5]},
      termination: 'through',
      kind: 'plain',
      diameter: 6,
      depth: 10,
      gap: 0,
    },
  });
  const source = native('newbase', [30, 30, 12]);
  const project = projectShell([part, source]);
  const plan = planCadDrillRebind(project, {
    id: 'part',
    bindings: [{path: []}],
    sourceReplacement: {path: [], source: target('newbase')},
  });
  assert.equal(plan.stockReplacement.version, 1);
  assert.deepEqual(plan.stockReplacement.sourceTarget, target('newbase'));
  assert.deepEqual(plan.stockReplacement.stockTarget, target('part', ['oldbody']));
  assert.deepEqual(plan.buildTargets, [target('part'), target('part', ['oldbody'])]);
  assert.deepEqual(plan.requiredRootIds, ['part', 'newbase']);
  assert.equal(plan.stockReplacement.project.nodes[0].drill.sourceId, 'oldbody');
});
