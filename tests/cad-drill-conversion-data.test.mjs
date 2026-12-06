import test from 'node:test';
import assert from 'node:assert/strict';
import {
  prepareCadDrillConversionStock,
  reparentCadDrillConversionReferences,
  remapCadDrillConversionBindings,
  cadDrillConversionCandidates,
  CAD_DRILL_CONVERSION_BINDING_FIELDS,
} from '../src/cad-drill-conversion-data.js';
import {CAD_DRILL_SCALAR_FIELDS, isCadDrillScalarField} from '../src/cad-drill-parameter-fields.js';

const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const target = (rootId, path = []) => ({rootId, path});
const layer = {id: 'default', name: 'Standard', hidden: false, locked: false};
const projectShell = (nodes) => ({nodes, layers: [layer], folders: [], workplane: {origin: [0, 0, 0], orientation: [0, 0, 0, 1], reference: null}});
function native(id, size = [20, 20, 20], extra = {}) {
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
function legacyGroup({id = 'group', name = 'Alte Bohrgruppe'} = {}) {
  return {
    id,
    name,
    kind: 'cad',
    layerId: 'default',
    folderId: null,
    source: 'group',
    solid: true,
    operation: 'intersection',
    transform: identity(),
    annotations: [{id: 'mark', kind: 'label'}],
    metadata: {partProperties: {partNumber: 'ALT-1'}},
    geometryIdentity: {sourceDigest: 'a'.repeat(64)},
    stats: {bounds: {min: [-10, -10, -10], max: [10, 10, 10]}, volume: 7000},
    children: [
      native('stock', [20, 20, 20]),
      native('tool1', [4, 4, 20], {solid: false, drill: {diameter: 4, depth: 20}}),
      native('tool2', [6, 6, 20], {solid: false, drill: {diameter: 6, depth: 20}}),
    ],
  };
}

test('conversion stock keeps authored tree, suppresses cutters and moves every child to the new stock slot', () => {
  const legacy = legacyGroup();
  const before = JSON.stringify(legacy);
  const plan = prepareCadDrillConversionStock(legacy, {makeId: () => 'converted-stock'});
  assert.equal(plan.stock.id, 'converted-stock');
  assert.deepEqual(plan.stock.transform, identity());
  assert.equal(plan.stock.name.startsWith('Alte Bohrgruppe'), true);
  assert.equal(plan.stock.name.length <= 200, true);
  assert.equal(plan.stock.annotations, undefined);
  assert.equal(plan.stock.metadata, undefined);
  assert.equal(plan.stock.geometryIdentity, undefined);
  assert.deepEqual(plan.suppressedIds, ['tool1', 'tool2']);
  assert.deepEqual(plan.target, target('group'));
  assert.deepEqual(plan.moves, [
    {from: target('group', ['stock']), to: target('group', ['converted-stock', 'stock'])},
    {from: target('group', ['tool1']), to: target('group', ['converted-stock', 'tool1'])},
    {from: target('group', ['tool2']), to: target('group', ['converted-stock', 'tool2'])},
  ]);
  assert.equal(plan.stock.children[0].suppressed, undefined);
  assert.equal(plan.stock.children[1].suppressed, true);
  assert.equal(plan.stock.children[2].suppressed, true);
  assert.equal(JSON.stringify(legacy), before, 'the authored legacy group must not be mutated');
});

test('conversion target path is prepended to every move and the generated name is bounded', () => {
  const legacy = legacyGroup({name: 'X'.repeat(240)});
  const plan = prepareCadDrillConversionStock(legacy, {
    makeId: () => 'stock-2',
    target: target('root', ['group']),
  });
  assert.deepEqual(plan.target, target('root', ['group']));
  assert.deepEqual(plan.moves[0], {
    from: target('root', ['group', 'stock']),
    to: target('root', ['group', 'stock-2', 'stock']),
  });
  assert.equal(plan.stock.name.length, 200);
});

test('conversion rejects non-group, drilled, protected and ambiguous legacy trees with the documented code', () => {
  const cases = [];
  const plain = native('plain');
  cases.push(plain);
  const drilled = legacyGroup();
  drilled.drill = {version: 1, sourceId: 'stock', boxId: 'stock'};
  cases.push(drilled);
  const finished = legacyGroup();
  finished.finish = {steps: []};
  cases.push(finished);
  const noTool = legacyGroup();
  noTool.children[1].suppressed = true;
  noTool.children[2].suppressed = true;
  cases.push(noTool);
  const twoBodies = legacyGroup();
  twoBodies.children[0] = native('stock-a');
  twoBodies.children.push(native('stock-b'));
  cases.push(twoBodies);
  const protectedChild = legacyGroup();
  protectedChild.children = [
    {id: 'wrapper', kind: 'cad', source: 'group', solid: true, operation: 'union', transform: identity(), partition: {}, children: [native('stock'), native('tool1', [4, 4, 20], {solid: false})]},
  ];
  cases.push(protectedChild);
  for (const legacy of cases)
    assert.throws(() => prepareCadDrillConversionStock(legacy, {makeId: () => 'stock'}), {
      code: 'INVALID_CAD_DRILL_CONVERSION',
    });
});

test('conversion candidates expose the exact active positive spine and skip locked or suppressed branches', () => {
  const group = legacyGroup();
  const project = projectShell([group]);
  const candidates = cadDrillConversionCandidates(project, 'group');
  assert.equal(candidates.length, 1);
  assert.deepEqual(candidates[0].target, target('group'));
  assert.equal(candidates[0].label, 'Alte Bohrgruppe');
  assert.deepEqual(candidates[0].source, target('group', ['stock']));
  assert.deepEqual(candidates[0].suppressedIds, ['tool1', 'tool2']);

  const locked = legacyGroup();
  locked.locked = true;
  assert.deepEqual(cadDrillConversionCandidates(projectShell([locked]), 'group'), []);

  const nested = legacyGroup();
  nested.children = [
    {id: 'wrapper', kind: 'cad', source: 'group', solid: true, operation: 'union', transform: identity(), children: [native('stock'), native('tool1', [4, 4, 20], {solid: false})]},
  ];
  const nestedCandidates = cadDrillConversionCandidates(projectShell([nested]), 'group');
  assert.equal(nestedCandidates.length, 2);
  assert.deepEqual(nestedCandidates[0].source, target('group', ['wrapper', 'stock']));
  assert.deepEqual(nestedCandidates[0].suppressedIds, ['tool1']);
  assert.deepEqual(nestedCandidates[1].source, target('group', ['wrapper', 'stock']));
});

test('conversion reference reparenting moves bindings, workplane origins, feature references and finish edges idempotently', () => {
  const group = legacyGroup();
  const project = projectShell([
    group,
    {id: 'other', kind: 'cad', source: 'native', solid: true, transform: identity(), finish: {steps: [{edges: [{origin: target('group', ['tool1'])}]}]}},
  ]);
  project.workplane.reference = {objectId: 'group', topology: {origin: target('group', ['tool1'])}};
  project.featureReferences = {
    items: [{id: 'feature-1', target: target('group', ['tool1']), origin: {target: target('group', ['tool2'])}}],
  };
  project.projectParameters = {
    version: 1,
    parameters: [{id: 'p-width', name: 'width', value: 20}, {id: 'p-bore', name: 'bore', value: 4}],
    bindings: [
      {id: 'b-root', parameterId: 'p-width', target: target('group'), field: 'size.0'},
      {id: 'b-tool', parameterId: 'p-bore', target: target('group', ['tool1']), field: 'drill.diameter'},
    ],
    variants: [],
    activeVariantId: null,
  };
  const previous = structuredClone(project);
  const plan = prepareCadDrillConversionStock(group, {makeId: () => 'converted-stock'});
  const result = reparentCadDrillConversionReferences(project, previous, 'group', plan.stock.id, plan.moves);
  assert.equal(result, project);
  assert.deepEqual(project.projectParameters.bindings[0].target, target('group'));
  assert.deepEqual(project.projectParameters.bindings[1].target, target('group', ['converted-stock', 'tool1']));
  assert.deepEqual(project.workplane.reference.topology.origin, target('group', ['converted-stock', 'tool1']));
  assert.deepEqual(project.featureReferences.items[0].target, target('group', ['converted-stock', 'tool1']));
  assert.deepEqual(project.featureReferences.items[0].origin.target, target('group', ['converted-stock', 'tool2']));
  assert.deepEqual(project.nodes[1].finish.steps[0].edges[0].origin, target('group', ['converted-stock', 'tool1']));

  const once = JSON.stringify(project);
  reparentCadDrillConversionReferences(project, previous, 'group', plan.stock.id, plan.moves);
  assert.equal(JSON.stringify(project), once, 'reparenting the same moves must be idempotent');
});

function drilledPart() {
  const part = {
    id: 'part',
    kind: 'cad',
    layerId: 'default',
    folderId: null,
    source: 'group',
    solid: true,
    operation: 'intersection',
    transform: identity(),
    drill: {
      version: 1,
      sourceId: 'tool',
      boxId: 'tool',
      feature: 'box-face-top',
      anchor: {point: [0, 0, 5], normal: [0, 0, 1]},
      sourceBounds: {min: [-10, -10, -5], max: [10, 10, 5]},
      termination: 'through',
      kind: 'plain',
      diameter: 6,
      depth: 10,
      gap: 0,
    },
    stats: {bounds: {min: [-10, -10, -5], max: [10, 10, 5]}, volume: 1000},
    children: [native('tool', [20, 20, 10], {suppressed: true, drill: {diameter: 6, depth: 10}})],
  };
  const project = projectShell([part]);
  project.projectParameters = {
    version: 1,
    parameters: [{id: 'p-bore', name: 'bore', value: 6}, {id: 'p-depth', name: 'depth', value: 10}],
    bindings: [
      {id: 'b-diameter', parameterId: 'p-bore', target: target('part', ['tool']), field: 'drill.diameter'},
      {id: 'b-depth', parameterId: 'p-depth', target: target('part', ['tool']), field: 'drill.depth'},
    ],
    variants: [],
    activeVariantId: null,
  };
  return project;
}

test('remapping conversion bindings rewrites both slots in order and stamps confirmed correspondence', () => {
  const project = drilledPart();
  const mapped = remapCadDrillConversionBindings(
    project,
    target('part'),
    [
      {bindingId: 'b-diameter', field: 'drill.diameter'},
      {bindingId: 'b-depth', field: 'drill.depth'},
    ],
    ['tool'],
  );
  assert.deepEqual(mapped, [
    {bindingId: 'b-diameter', from: {target: target('part', ['tool']), field: 'drill.diameter'}, to: {target: target('part'), field: 'drill.diameter'}},
    {bindingId: 'b-depth', from: {target: target('part', ['tool']), field: 'drill.depth'}, to: {target: target('part'), field: 'drill.depth'}},
  ]);
  assert.deepEqual(project.projectParameters.bindings[0].target, target('part'));
  assert.deepEqual(project.projectParameters.bindings[1].target, target('part'));
  assert.equal(project.projectParameters.applied.inputs.length, 2);
  assert.deepEqual(project.projectParameters.applied.inputs.map((i) => i.bindingId), ['b-diameter', 'b-depth']);
  for (const input of project.projectParameters.applied.inputs) assert.match(input.signature, /^[a-f0-9]{64}$/);
});

test('remapping conversion bindings rejects unknown fields, duplicate slots, foreign targets and value drift', () => {
  const invalidEntry = drilledPart();
  assert.throws(
    () => remapCadDrillConversionBindings(invalidEntry, target('part'), [{bindingId: 'b-diameter', field: 'size.0'}], ['tool']),
    {code: 'INVALID_CAD_DRILL_CONVERSION'},
  );
  const unknownBinding = drilledPart();
  assert.throws(
    () => remapCadDrillConversionBindings(unknownBinding, target('part'), [{bindingId: 'missing', field: 'drill.diameter'}], ['tool']),
    {code: 'INVALID_CAD_DRILL_CONVERSION'},
  );
  const duplicateField = drilledPart();
  assert.throws(
    () =>
      remapCadDrillConversionBindings(
        duplicateField,
        target('part'),
        [
          {bindingId: 'b-diameter', field: 'drill.diameter'},
          {bindingId: 'b-depth', field: 'drill.diameter'},
        ],
        ['tool'],
      ),
    {code: 'INVALID_CAD_DRILL_CONVERSION'},
  );
  const outside = drilledPart();
  assert.throws(
    () => remapCadDrillConversionBindings(outside, target('part'), [{bindingId: 'b-diameter', field: 'drill.diameter'}], ['other']),
    {code: 'INVALID_CAD_DRILL_CONVERSION'},
  );
  const drift = drilledPart();
  drift.projectParameters.parameters[0].value = 8;
  assert.throws(
    () => remapCadDrillConversionBindings(drift, target('part'), [{bindingId: 'b-diameter', field: 'drill.diameter'}], ['tool']),
    {code: 'INVALID_CAD_DRILL_CONVERSION'},
  );
  const collision = drilledPart();
  collision.projectParameters.bindings.push({id: 'b-active', parameterId: 'p-bore', target: target('part'), field: 'drill.diameter'});
  assert.throws(
    () => remapCadDrillConversionBindings(collision, target('part'), [{bindingId: 'b-diameter', field: 'drill.diameter'}], ['tool']),
    {code: 'INVALID_CAD_DRILL_CONVERSION'},
  );
});

test('empty conversion selection is a no-op while more than 500 entries is rejected', () => {
  const project = drilledPart();
  const before = JSON.stringify(project.projectParameters);
  assert.deepEqual(remapCadDrillConversionBindings(project, target('part'), [], ['tool']), []);
  assert.equal(JSON.stringify(project.projectParameters), before);
  const tooMany = Array.from({length: 501}, () => ({bindingId: 'b-diameter', field: 'drill.diameter'}));
  assert.throws(() => remapCadDrillConversionBindings(project, target('part'), tooMany, ['tool']), {
    code: 'INVALID_CAD_DRILL_CONVERSION',
  });
});

test('drill scalar field catalogue is frozen, ordered and shared with the conversion binding fields', () => {
  assert.deepEqual(
    CAD_DRILL_SCALAR_FIELDS.map((item) => item.field),
    ['drill.diameter', 'drill.depth', 'drill.headDiameter', 'drill.headDepth', 'drill.angle', 'drill.gap'],
  );
  assert.deepEqual(
    CAD_DRILL_SCALAR_FIELDS.map((item) => item.unit),
    ['mm', 'mm', 'mm', 'mm', '°', 'mm'],
  );
  assert.equal(Object.isFrozen(CAD_DRILL_SCALAR_FIELDS), true);
  assert.equal(CAD_DRILL_SCALAR_FIELDS.length, 6);
  assert.deepEqual(CAD_DRILL_CONVERSION_BINDING_FIELDS, CAD_DRILL_SCALAR_FIELDS.map((item) => item.field));
  assert.equal(isCadDrillScalarField('drill.diameter'), true);
  assert.equal(isCadDrillScalarField('drill.gap'), true);
  assert.equal(isCadDrillScalarField('size.0'), false);
  assert.equal(isCadDrillScalarField('drill.Diameter'), false);
  assert.equal(isCadDrillScalarField(undefined), false);
});
