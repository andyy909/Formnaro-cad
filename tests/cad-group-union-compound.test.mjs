import test from 'node:test';
import assert from 'node:assert/strict';
import {BoxGeometry} from 'three';
import {loadCadKernel} from '../src/cad-kernel-loader.js';
import {createCadService} from '../src/cad-service.js';
import {createCadTransactions} from '../src/cad-transactions.js';
import {createCadToolsNative} from '../src/cad-tools-native.js';
import {cadProjectRevision, createCadProject, parseCadProject, serializeCadProject} from '../src/cad-project.js';
import {poisonCadKernel} from '../src/cad-kernel-fatal.js';
import {createCadWorkerClient} from '../src/cad-worker-client.js';
import {createCadWorkerRuntime} from '../src/cad-worker-runtime.js';
import {cadIdentity} from '../src/cad-affine.js';
import {exportCadStep} from '../src/cad-step-io.js';
import {
  cadBoolean,
  cadBounds,
  cadClassifyPoint,
  cadFuseMany,
  cadRayHits,
  cadVolume,
  readCadBrep,
  validateCadSolid,
  writeCadBrep,
} from '../src/cad-native-kernel.js';

const oc = await loadCadKernel({print: () => {}, printErr: () => {}});
const near = (a, b, tolerance = 1e-6) => assert.ok(Math.abs(a - b) <= Math.max(1, Math.abs(b)) * tolerance, `${a} != ${b}`);
const placed = (x) => {
  const transform = cadIdentity();
  transform[12] = x;
  return transform;
};
function body(service, id, x, size = [4, 4, 4], solid = true) {
  return service.nativeNode({type: 'box', size}, {id, transform: placed(x), solid});
}
function mesh(geometry) {
  try {
    return {
      verts: Array.from(geometry.attributes.position.array),
      triangles: geometry.index
        ? Array.from(geometry.index.array)
        : Array.from({length: geometry.attributes.position.count}, (_, i) => i),
    };
  } finally {
    geometry.dispose();
  }
}
// One reversed face yields a body that BRepCheck rejects while every individual
// curve/face stays usable, i.e. the exact failure a boolean can produce.
function invalidBoxBrep() {
  const make = new oc.BRepPrimAPI_MakeBox(10, 10, 10),
    box = make.Shape(),
    shell = new oc.TopoDS_Shell(),
    builder = new oc.TopoDS_Builder();
  builder.MakeShell(shell);
  const explorer = new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_FACE);
  let index = 0;
  try {
    while (explorer.More()) {
      const face = explorer.Current(),
        member = index++ ? face : face.Reversed();
      builder.Add(shell, member);
      if (member !== face) member.delete();
      face.delete();
      explorer.Next();
    }
    const maker = new oc.BRepBuilderAPI_MakeSolid(shell),
      solid = maker.Solid();
    try {
      assert.throws(() => validateCadSolid(oc, solid), (error) => error.code === 'INVALID_CAD_TOPOLOGY');
      return writeCadBrep(oc, solid);
    } finally {
      solid.delete();
      maker.delete();
    }
  } finally {
    explorer.delete();
    builder.delete();
    shell.delete();
    box.delete();
    make.delete();
  }
}

test('A multi-body compound enters the union as single solids, never as one operand', () => {
  const service = createCadService({oc}),
    shapes = [0, 12, 24].map((x, i) => service.worldShape(body(service, 'p' + i, x)));
  let compound, overlap, result;
  try {
    compound = cadFuseMany(oc, shapes, {balanced: true});
    assert.equal(validateCadSolid(oc, compound).solids, 3, 'compound fixture must keep three bodies');
    overlap = service.worldShape(body(service, 'overlap', 2));
    const List = oc.NCollection_List_TopoDS_Shape,
      appended = [];
    let builds = 0,
      build = oc.BRepAlgoAPI_Fuse.prototype.Build;
    function RecordingList(...args) {
      const list = new List(...args),
        original = list.Append.bind(list);
      list.Append = (shape) => {
        appended.push(validateCadSolid(oc, shape).solids);
        return original(shape);
      };
      return list;
    }
    RecordingList.prototype = List.prototype;
    oc.NCollection_List_TopoDS_Shape = RecordingList;
    oc.BRepAlgoAPI_Fuse.prototype.Build = function (...args) {
      builds++;
      return build.apply(this, args);
    };
    try {
      result = cadFuseMany(oc, [compound, overlap], {balanced: true});
    } finally {
      oc.NCollection_List_TopoDS_Shape = List;
      oc.BRepAlgoAPI_Fuse.prototype.Build = build;
    }
    // A compound operand used to reach the boolean with all of its solids at
    // once; that is the configuration that produced invalid topology and native
    // traps on STL-reconstructed bodies.
    assert.ok(appended.length >= 2);
    assert.ok(appended.every((solids) => solids === 1), 'boolean operand contained a multi-solid compound');
    assert.equal(builds, 1, 'only the overlapping pair may need a boolean');
    const checked = validateCadSolid(oc, result);
    assert.equal(checked.solids, 3);
    near(checked.volume, 224);
  } finally {
    result?.delete();
    compound?.delete();
    overlap?.delete();
    shapes.forEach((shape) => shape.delete());
    service.dispose();
  }
});

test('Grouping many bodies with holes and nested groups survives save, reopen, dissolve and Undo/Redo', async () => {
  const service = createCadService({oc});
  try {
    const nodes = [
      body(service, 'a', 0, [6, 6, 4]),
      body(service, 'b', 8, [6, 6, 4]),
      body(service, 'd', 16, [4, 4, 4]),
      body(service, 'hole', 0, [2, 2, 8], false),
    ];
    const project = createCadProject({nodes}),
      store = createCadTransactions({initial: project, build: (p) => service.rebuild(p)}),
      tools = createCadToolsNative({oc, service, transactions: store}),
      initial = store.serialize();
    store.apply(await tools.previewGroup({ids: ['a', 'b', 'hole'], id: 'inner', revision: store.revision()}));
    const inner = store.snapshot().nodes.find((node) => node.id === 'inner');
    assert.equal(inner.solid, true);
    near(inner.stats.volume, 2 * 6 * 6 * 4 - 2 * 2 * 4);

    store.apply(await tools.previewGroup({ids: ['d', 'inner'], id: 'outer', revision: store.revision()}));
    const outer = store.snapshot().nodes.find((node) => node.id === 'outer');
    assert.equal(outer.solid, true);
    near(outer.stats.volume, 2 * 6 * 6 * 4 - 2 * 2 * 4 + 4 * 4 * 4);
    assert.deepEqual(outer.children.map((child) => child.id).sort(), ['d', 'inner']);
    const grouped = store.serialize();
    assert.equal(store.state().undo, 2);

    // Save, reopen from the serialized project and regroup deterministically.
    const reopened = await service.rebuild(parseCadProject(grouped));
    assert.equal(serializeCadProject(reopened), grouped);
    near(reopened.nodes.find((node) => node.id === 'outer').stats.volume, 2 * 6 * 6 * 4 - 2 * 2 * 4 + 4 * 4 * 4);

    store.undo();
    assert.equal(store.state().undo, 1);
    store.undo();
    assert.equal(store.serialize(), initial);
    store.redo();
    store.redo();
    assert.equal(store.serialize(), grouped);
    store.apply(await tools.previewDissolve({id: 'outer', revision: store.revision()}));
    assert.equal(store.snapshot().nodes.some((node) => node.id === 'outer'), false);
    assert.equal(store.snapshot().nodes.some((node) => node.id === 'inner'), true);
    store.undo();
    assert.equal(store.serialize(), grouped);
  } finally {
    service.dispose();
  }
});

test('Overlapping, touching and separated bodies keep exact volumes in one group', () => {
  const service = createCadService({oc});
  try {
    const nodes = [
      body(service, 'left', 0, [4, 4, 4]),
      body(service, 'touch', 4, [4, 4, 4]),
      body(service, 'overlap', 2, [4, 4, 4]),
      body(service, 'far', 20, [4, 4, 4]),
    ];
    const shapes = nodes.map((node) => service.worldShape(node));
    let result;
    try {
      result = cadFuseMany(oc, shapes, {balanced: true});
      const checked = validateCadSolid(oc, result);
      // left and overlap merge to 0..6, touch joins at 4..6, far stays separate.
      near(checked.volume, 4 * 4 * 8 + 4 * 4 * 4);
      assert.equal(checked.solids, 2);
      assert.deepEqual(cadBounds(oc, result).size.map((v) => Math.round(v * 1e6) / 1e6), [24, 4, 4]);
    } finally {
      result?.delete();
      shapes.forEach((shape) => shape.delete());
    }
  } finally {
    service.dispose();
  }
});

test('STEP import and STL reconstruction group with native bodies without changing sources', async () => {
  const service = createCadService({oc});
  try {
    const source = service.nativeNode({type: 'box', size: [8, 8, 4]}, {id: 'source'});
    const shape = service.worldShape(source);
    let step;
    try {
      step = exportCadStep(oc, [{shape, name: 'Synthetic STEP'}]);
    } finally {
      shape.delete();
    }
    const imported = service.stepNode(step, {id: 'step', name: 'STEP body'});
    near(imported.stats.volume, 8 * 8 * 4);

    const housing = service.stlHousingNode(mesh(new BoxGeometry(20, 20, 4)), {id: 'stl', name: 'STL body'});
    near(housing.stats.volume, 20 * 20 * 4, 1e-3);

    for (const [id, source, base] of [
      ['step', imported, 8 * 8 * 4],
      ['stl', housing, 20 * 20 * 4],
    ]) {
      const cube = body(service, 'cube-' + id, 2, [4, 4, 4]);
      const project = createCadProject({nodes: [source, cube]}),
        before = serializeCadProject(project),
        store = createCadTransactions({initial: project, build: (p) => service.rebuild(p)}),
        tools = createCadToolsNative({oc, service, transactions: store});
      store.apply(
        await tools.previewGroup({ids: [source.id, 'cube-' + id], id: 'g-' + id, revision: store.revision()}),
      );
      const group = store.snapshot().nodes.find((node) => node.id === 'g-' + id);
      // The cube lies completely inside the imported body: a union must not add
      // mass or alter the imported source.
      near(group.stats.volume, base, 1e-5);
      assert.equal(group.children[0].brep.data, project.nodes[0].brep.data, 'imported source bytes must stay untouched');
      store.undo();
      assert.equal(store.serialize(), before);
    }
  } finally {
    service.dispose();
  }
});

test('A fatal WebAssembly trap in a boolean is reported and never recomputed on the damaged kernel', async () => {
  const fatal = await loadCadKernel({print: () => {}, printErr: () => {}});
  const service = createCadService({oc: fatal});
  const Analyzer = fatal.BRepCheck_Analyzer;
  let analyses = 0;
  fatal.BRepCheck_Analyzer = function (...args) {
    analyses++;
    return new Analyzer(...args);
  };
  try {
    const nodes = [body(service, 'a', 0), body(service, 'b', 2), body(service, 'hole', 1, [2, 2, 8], false)];
    const project = createCadProject({nodes}),
      store = createCadTransactions({initial: project, build: (p) => service.rebuild(p)}),
      tools = createCadToolsNative({oc: fatal, service, transactions: store}),
      before = store.serialize(),
      build = fatal.BRepAlgoAPI_Fuse.prototype.Build;
    fatal.BRepAlgoAPI_Fuse.prototype.Build = function () {
      throw new WebAssembly.RuntimeError('injected trap');
    };
    let error;
    try {
      await tools.previewGroup({ids: ['a', 'b', 'hole'], id: 'g', revision: store.revision()});
    } catch (failure) {
      error = failure;
    } finally {
      fatal.BRepAlgoAPI_Fuse.prototype.Build = build;
    }
    assert.equal(error?.code, 'CAD_KERNEL_FATAL');
    // The confirmed model, its sources and the history stay byte-identical.
    assert.equal(store.serialize(), before);
    assert.equal(store.state().undo, 0);
    assert.equal(store.state().busy, false);
    // Further work must fail before touching the native kernel again.
    analyses = 0;
    const shape = fatal.BRepToolsWrapper.Read(project.nodes[0].brep.data);
    try {
      assert.throws(() => validateCadSolid(fatal, shape), (value) => value.code === 'CAD_KERNEL_FATAL');
      assert.throws(() => cadBounds(fatal, shape), (value) => value.code === 'CAD_KERNEL_FATAL');
    } finally {
      shape.delete();
    }
    assert.equal(analyses, 0, 'the poisoned kernel must not run another native analysis');
  } finally {
    fatal.BRepCheck_Analyzer = Analyzer;
    service.dispose();
  }
});

test('Union recovery never falls back to a fuzzy boolean that can remove material', () => {
  const service = createCadService({oc}),
    leftNode = body(service, 'left', 0, [10, 10, 10]),
    rightNode = body(service, 'right', 5, [10, 10, 10]),
    left = service.worldShape(leftNode),
    right = service.worldShape(rightNode),
    invalid = invalidBoxBrep(),
    fuseShape = oc.BRepAlgoAPI_Fuse.prototype.Shape,
    cutShape = oc.BRepAlgoAPI_Cut.prototype.Shape,
    fuzzy = oc.BRepAlgoAPI_Fuse.prototype.SetFuzzyValue;
  let fuzzyCalls = 0;
  const breakShape = (original) =>
    function (...args) {
      const shape = original.apply(this, args);
      shape.delete();
      return oc.BRepToolsWrapper.Read(invalid);
    };
  oc.BRepAlgoAPI_Fuse.prototype.Shape = breakShape(fuseShape);
  oc.BRepAlgoAPI_Cut.prototype.Shape = breakShape(cutShape);
  oc.BRepAlgoAPI_Fuse.prototype.SetFuzzyValue = function (...args) {
    fuzzyCalls++;
    return fuzzy.apply(this, args);
  };
  try {
    assert.throws(
      () => cadBoolean(oc, 'union', left, right),
      (error) => error.code === 'INVALID_CAD_TOPOLOGY' && /Vereinigung ergibt keine gültige Geometrie/.test(error.message),
    );
    // A fuzzy union measurably lost material on a real STL body, so it must not
    // be attempted at all.
    assert.equal(fuzzyCalls, 0);
  } finally {
    oc.BRepAlgoAPI_Fuse.prototype.Shape = fuseShape;
    oc.BRepAlgoAPI_Cut.prototype.Shape = cutShape;
    oc.BRepAlgoAPI_Fuse.prototype.SetFuzzyValue = fuzzy;
    left.delete();
    right.delete();
    service.dispose();
  }
});

test('A rejected group keeps the confirmed model, its sources and history intact', async () => {
  const service = createCadService({oc});
  try {
    const nodes = [body(service, 'a', 0), body(service, 'b', 2)],
      project = createCadProject({nodes}),
      store = createCadTransactions({initial: project, build: (p) => service.rebuild(p)}),
      tools = createCadToolsNative({oc, service, transactions: store}),
      before = store.serialize(),
      invalid = invalidBoxBrep(),
      fuseShape = oc.BRepAlgoAPI_Fuse.prototype.Shape,
      cutShape = oc.BRepAlgoAPI_Cut.prototype.Shape;
    const breakShape = (original) =>
      function (...args) {
        const shape = original.apply(this, args);
        shape.delete();
        return oc.BRepToolsWrapper.Read(invalid);
      };
    oc.BRepAlgoAPI_Fuse.prototype.Shape = breakShape(fuseShape);
    oc.BRepAlgoAPI_Cut.prototype.Shape = breakShape(cutShape);
    try {
      await assert.rejects(
        tools.previewGroup({ids: ['a', 'b'], id: 'g', revision: store.revision()}),
        (error) => error.code === 'INVALID_CAD_TOPOLOGY',
      );
    } finally {
      oc.BRepAlgoAPI_Fuse.prototype.Shape = fuseShape;
      oc.BRepAlgoAPI_Cut.prototype.Shape = cutShape;
    }
    assert.equal(store.serialize(), before);
    assert.equal(store.state().undo, 0);
    assert.equal(store.state().busy, false);
    // The rejection leaves a usable kernel: the same grouping succeeds once the
    // native path is intact again.
    store.apply(await tools.previewGroup({ids: ['a', 'b'], id: 'g', revision: store.revision()}));
    near(store.snapshot().nodes.find((node) => node.id === 'g').stats.volume, 96);
  } finally {
    service.dispose();
  }
});

test('Curved bodies keep their union although native bounds carry a 1e-7 mm gap', () => {
  const service = createCadService({oc}),
    shape = (recipe) => service.worldShape(service.nativeNode(recipe, {id: 'curved-' + recipe.type})),
    sphere = shape({type: 'sphere', size: [10, 10, 10]}),
    cylinder = shape({type: 'cylinder', size: [6, 6, 20]}),
    torus = shape({type: 'torus', size: [20, 20, 4]}),
    box = shape({type: 'box', size: [10, 10, 10]}),
    results = [];
  try {
    const joined = cadBoolean(oc, 'union', sphere, cylinder);
    results.push(joined);
    // Sphere R=5 plus cylinder r=3, h=20 minus their common part 4/3*pi*(R^3-(R^2-r^2)^1.5).
    near(cadVolume(oc, joined), Math.PI * ((4 / 3) * 125 + 180 - (4 / 3) * (125 - 64)), 1e-7);
    const ring = cadBoolean(oc, 'union', torus, box);
    results.push(ring);
    assert.equal(validateCadSolid(oc, ring).solids, 1);
  } finally {
    results.forEach((result) => result.delete());
    [sphere, cylinder, torus, box].forEach((item) => item.delete());
    service.dispose();
  }
});

test('One body touching several separated bodies never creates a multi-solid operand', () => {
  const service = createCadService({oc}),
    at = (x, y, z, size) => {
      const transform = placed(x);
      transform[13] = y;
      transform[14] = z;
      return service.worldShape(service.nativeNode({type: 'box', size}, {id: `at-${x}-${z}`, transform}));
    },
    blocks = [0, 10, 20, 30].map((x) => at(x, 0, 0, [4, 4, 4])),
    bar = at(15, 0, 2, [34, 4, 4]),
    List = oc.NCollection_List_TopoDS_Shape;
  try {
    for (const balanced of [true, false])
      for (const operands of [
        [...blocks, bar],
        [bar, ...blocks],
      ]) {
        const appended = [];
        let result;
        function RecordingList(...args) {
          const list = new List(...args),
            original = list.Append.bind(list);
          list.Append = (item) => {
            appended.push(validateCadSolid(oc, item).solids);
            return original(item);
          };
          return list;
        }
        oc.NCollection_List_TopoDS_Shape = RecordingList;
        try {
          result = cadFuseMany(oc, operands, {balanced});
        } finally {
          oc.NCollection_List_TopoDS_Shape = List;
        }
        try {
          assert.deepEqual([...new Set(appended)], [1], 'every operand must be one solid');
          const checked = validateCadSolid(oc, result);
          assert.equal(checked.solids, 1);
          // Four 64 mm3 blocks, a 544 mm3 bar and four 4x4x2 overlaps.
          near(checked.volume, 4 * 64 + 34 * 16 - 4 * 32);
        } finally {
          result.delete();
        }
      }
  } finally {
    [...blocks, bar].forEach((item) => item.delete());
    service.dispose();
  }
});

test('A body inside foreign bounds without contact stays separate in one group', () => {
  const service = createCadService({oc}),
    outer = service.worldShape(body(service, 'outer', 0, [20, 20, 4])),
    window = service.worldShape(body(service, 'window', 0, [16, 16, 8])),
    inner = service.worldShape(body(service, 'inner', 0, [4, 4, 4])),
    bridge = service.worldShape(body(service, 'bridge', 5, [8, 2, 2]));
  let frame, loose, joined;
  try {
    frame = cadBoolean(oc, 'difference', outer, window);
    loose = cadFuseMany(oc, [frame, inner], {balanced: true});
    assert.equal(validateCadSolid(oc, loose).solids, 2);
    near(cadVolume(oc, loose), 20 * 20 * 4 - 16 * 16 * 4 + 64);
    // The bridge spans x=1..9 and connects the block with the frame.
    joined = cadFuseMany(oc, [frame, inner, bridge], {balanced: true});
    assert.equal(validateCadSolid(oc, joined).solids, 1);
    near(cadVolume(oc, joined), 20 * 20 * 4 - 16 * 16 * 4 + 64 + 6 * 4);
  } finally {
    [joined, loose, frame, bridge, inner, window, outer].forEach((item) => item?.delete());
    service.dispose();
  }
});

test('Every native query refuses a kernel locked by a fatal trap', async () => {
  const locked = await loadCadKernel({print: () => {}, printErr: () => {}}),
    make = new locked.BRepPrimAPI_MakeBox(4, 4, 4),
    shape = make.Shape();
  poisonCadKernel(locked);
  const fatal = (error) => error.code === 'CAD_KERNEL_FATAL';
  assert.throws(() => cadVolume(locked, shape), fatal);
  assert.throws(() => cadRayHits(locked, shape, {origin: [0, 0, 0], direction: [1, 0, 0]}), fatal);
  assert.throws(() => cadClassifyPoint(locked, shape, [1, 1, 1]), fatal);
});

for (const reopened of [false, true])
test(`A union without memory for its exact recovery finishes on a fresh worker (${reopened ? 'reopened' : 'new'} group)`, async () => {
  const service = createCadService({oc});
  let client;
  try {
    let project = createCadProject({nodes: [body(service, 'a', 0), body(service, 'b', 2)]});
    if (reopened) {
      const store = createCadTransactions({initial: project, build: (p) => service.rebuild(p)}),
        tools = createCadToolsNative({oc, service, transactions: store});
      store.apply(await tools.previewGroup({ids: ['a', 'b'], id: 'g', revision: store.revision()}));
      // A saved project is recomputed while a worker initializes.
      project = parseCadProject(store.serialize());
    }
    const revision = cadProjectRevision(project),
      invalid = invalidBoxBrep(),
      errors = [];
    let workers = 0,
      freshFuses = 0;
    const createWorker = () => {
      const faulty = ++workers === 1,
        worker = {};
      const runtime = createCadWorkerRuntime({
        createKernel: async () => {
          const kernel = await loadCadKernel({print: () => {}, printErr: () => {}}),
            fuseShape = kernel.BRepAlgoAPI_Fuse.prototype.Shape,
            fuseBuild = kernel.BRepAlgoAPI_Fuse.prototype.Build;
          if (faulty) {
            // The failed native fuse leaves too little budget for a second boolean.
            let bytes = 256 * 1024 ** 2;
            Object.defineProperty(kernel, 'wasmMemory', {
              configurable: true,
              get: () => ({buffer: {byteLength: bytes}}),
            });
            kernel.BRepAlgoAPI_Fuse.prototype.Shape = function (...args) {
              fuseShape.apply(this, args).delete();
              bytes = 1900 * 1024 ** 2;
              return kernel.BRepToolsWrapper.Read(invalid);
            };
          } else
            kernel.BRepAlgoAPI_Fuse.prototype.Build = function (...args) {
              freshFuses++;
              return fuseBuild.apply(this, args);
            };
          return kernel;
        },
        postMessage: (data) => setTimeout(() => worker.onmessage?.({data})),
      });
      worker.postMessage = (data) => runtime.receive(structuredClone(data));
      worker.terminate = () => runtime.dispose();
      return worker;
    };
    client = createCadWorkerClient({createWorker, confirmed: () => project, onError: (error) => errors.push(error)});
    const result = await client.run(
      {job: 'command', project, operation: {kind: 'batch', commands: [reopened ? {op: 'create', type: 'box', size: [1, 1, 1]} : {op: 'group', targets: ['a', 'b']}]}},
      {revision},
    );
    const group = result.project.nodes.find((node) => node.source === 'group');
    near(group.stats.volume, 96);
    assert.equal(workers, 2);
    assert.equal(freshFuses, 0, 'the fresh kernel must start with the exact identity');
    assert.deepEqual(errors, [], 'an internal retry is not a user-visible failure');
  } finally {
    client?.dispose();
    service.dispose();
  }
});
