import test from 'node:test';
import assert from 'node:assert/strict';
import {loadCadKernel} from '../src/cad-kernel-loader.js';
import {cadBoolean, cadCutMany, cadVolume} from '../src/cad-native-kernel.js';
import {poisonCadKernel} from '../src/cad-kernel-fatal.js';

const load = () => loadCadKernel({print: () => {}, printErr: () => {}});
const near = (a, b) => assert.ok(Math.abs(a - b) <= Math.max(1, Math.abs(b)) * 1e-6, `${a} != ${b}`);
function box(oc, offset = 0) {
  const corner = new oc.gp_Pnt(offset, offset, offset),
    make = new oc.BRepPrimAPI_MakeBox(corner, 10, 10, 10);
  try {
    return make.Shape();
  } finally {
    make.delete();
    corner.delete();
  }
}
function list(oc, shape) {
  const result = new oc.NCollection_List_TopoDS_Shape();
  result.Append(shape);
  return result;
}
function fixture(oc) {
  const left = box(oc),
    right = box(oc, 5),
    plane = new oc.gp_Pln(),
    maker = new oc.BRepBuilderAPI_MakeFace(plane),
    face = maker.Face();
  maker.delete();
  return {left, right, plane, face, dispose: () => [face, plane, right, left].forEach((item) => item.delete())};
}
// The reserved WASM heap never shrinks, so any growth after the warm-up is native
// memory that an already deleted builder still holds.
function heapGrowth(oc, work, {warmup = 20, rounds}) {
  for (let i = 0; i < warmup; i++) work();
  const before = oc.wasmMemory.buffer.byteLength;
  for (let i = 0; i < rounds; i++) work();
  return oc.wasmMemory.buffer.byteLength - before;
}
function withLists(oc, type, left, right) {
  const args = list(oc, left),
    tools = list(oc, right),
    builder = new oc[type]();
  builder.SetArguments(args);
  builder.SetTools(tools);
  builder.SetNonDestructive(true);
  builder.Build();
  builder.Shape().delete();
  builder.delete();
  args.delete();
  tools.delete();
}
const builders = {
  Cut: (oc, f) => withLists(oc, 'BRepAlgoAPI_Cut', f.left, f.right),
  Fuse: (oc, f) => withLists(oc, 'BRepAlgoAPI_Fuse', f.left, f.right),
  Common: (oc, f) => withLists(oc, 'BRepAlgoAPI_Common', f.left, f.right),
  Splitter: (oc, f) => withLists(oc, 'BRepAlgoAPI_Splitter', f.left, f.face),
  Section: (oc, f) => {
    const builder = new oc.BRepAlgoAPI_Section(f.right, f.plane, true);
    builder.Shape().delete();
    builder.delete();
  },
};
for (const [name, run] of Object.entries(builders))
  test(`Deleted ${name} builders return their native working memory`, async () => {
    const oc = await load(),
      f = fixture(oc);
    try {
      assert.equal(heapGrowth(oc, () => run(oc, f), {rounds: 1500}), 0);
    } finally {
      f.dispose();
    }
  });

test('Repeated production booleans keep the kernel heap and exact volumes', async () => {
  const oc = await load(),
    f = fixture(oc);
  const round = () => {
    for (const [operation, volume] of [
      ['union', 1875],
      ['difference', 875],
      ['intersection', 125],
    ]) {
      const result = cadBoolean(oc, operation, f.left, f.right);
      near(cadVolume(oc, result), volume);
      result.delete();
    }
    const cut = cadCutMany(oc, f.left, [f.right, f.right]);
    near(cadVolume(oc, cut), 875);
    cut.delete();
  };
  try {
    assert.equal(heapGrowth(oc, round, {rounds: 100}), 0);
  } finally {
    f.dispose();
  }
});

test('A subtraction releases its Cut before it integrates the common volume', async () => {
  const oc = await load(),
    f = fixture(oc),
    Cut = oc.BRepAlgoAPI_Cut.prototype,
    Common = oc.BRepAlgoAPI_Common.prototype,
    cutBuild = Cut.Build,
    commonBuild = Common.Build;
  let cut, aliveDuringCommon;
  Cut.Build = function (...args) {
    cut = this;
    return cutBuild.apply(this, args);
  };
  Common.Build = function (...args) {
    aliveDuringCommon = !cut.isDeleted();
    return commonBuild.apply(this, args);
  };
  let result;
  try {
    result = cadBoolean(oc, 'difference', f.left, f.right);
    near(cadVolume(oc, result), 875);
    assert.equal(aliveDuringCommon, false, 'two boolean working sets were alive at once');
  } finally {
    Cut.Build = cutBuild;
    Common.Build = commonBuild;
    result?.delete();
    f.dispose();
  }
});

test('Deleting a builder of a locked kernel runs no further native cleanup', async () => {
  const oc = await load(),
    builder = new oc.BRepAlgoAPI_Cut(),
    Base = oc.BRepAlgoAPI_Algo.prototype,
    clear = Base.Clear;
  let cleared = 0;
  Base.Clear = function (...args) {
    cleared++;
    return clear.apply(this, args);
  };
  try {
    poisonCadKernel(oc);
    builder.delete();
    assert.equal(cleared, 0);
    // Not even the destructor runs: on a damaged heap it traps and masks the original error.
    assert.equal(builder.isDeleted(), false);
  } finally {
    Base.Clear = clear;
  }
});

test('A trap while releasing a builder locks the kernel', async () => {
  const oc = await load(),
    f = fixture(oc),
    Base = oc.BRepAlgoAPI_Algo.prototype,
    clear = Base.Clear;
  Base.Clear = function () {
    throw new WebAssembly.RuntimeError('injected trap');
  };
  try {
    assert.throws(() => cadBoolean(oc, 'union', f.left, f.right), WebAssembly.RuntimeError);
  } finally {
    Base.Clear = clear;
  }
  assert.throws(() => cadVolume(oc, f.left), (error) => error.code === 'CAD_KERNEL_FATAL');
});
