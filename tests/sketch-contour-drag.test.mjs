import assert from 'node:assert/strict';
import test from 'node:test';
import { cadSketchExpression } from '../src/cad-sketch.js';
import { legacyRectangleProfile, sketchContourAt, sketchContourDragHandles } from '../src/sketch-contour-drag.js';
import {
  moveProfilePoints,
  profileGeometryHandles,
  profileHandles,
  profilePrimitive,
  resolveSketchProfile,
} from '../src/sketch-profile.js';

const contourData = (sketch) => {
  const geometry = resolveSketchProfile(sketch, cadSketchExpression, { geometryOnly: true });
  return { geometry, handles: profileGeometryHandles(geometry.elements) };
};

const rectangleSketch = () => {
  const outer = profilePrimitive('rectangle', [0, 0], [20, 10]);
  const hole = profilePrimitive('rectangle', [6, 2], [10, 6]);
  return {
    version: 2,
    kind: 'profile',
    variables: [],
    dimensions: { height: '5' },
    elements: [...outer, ...hole],
    loops: [
      { id: 'outer', role: 'outer', elements: outer.map((element) => element.id) },
      { id: 'hole', role: 'hole', elements: hole.map((element) => element.id) },
    ],
  };
};

test('contour hit picks the loop under the point, prefers a hole and ignores open or outside points', () => {
  const sketch = rectangleSketch();
  const data = contourData(sketch);
  assert.equal(sketchContourAt(sketch, data, [2, 2]), 'outer');
  assert.equal(sketchContourAt(sketch, data, [8, 4]), 'hole');
  assert.equal(sketchContourAt(sketch, data, [30, 30]), null);

  const open = rectangleSketch();
  open.loops[0] = { ...open.loops[0], elements: open.loops[0].elements.slice(0, 3) };
  assert.equal(sketchContourAt(open, contourData(open), [2, 2]), null);
});

test('contour hit picks the hole on each edge, including the visible stroke', () => {
  const sketch = rectangleSketch();
  const data = contourData(sketch);
  for (const point of [
    [6, 4],
    [10, 4],
    [8, 2],
    [8, 6],
  ]) {
    assert.equal(sketchContourAt(sketch, data, point), 'hole');
  }
  assert.equal(sketchContourAt(sketch, data, [10.1, 4], 0.2), 'hole');
  assert.equal(sketchContourAt(sketch, data, [10.3, 4], 0.2), 'outer');
  assert.equal(sketchContourAt(sketch, data, [20, 5]), 'outer');
});

test('contour hit finds a full circle and its exact edge between sample vertices', () => {
  const circle = profilePrimitive('circle', [0, 0], [10, 0]);
  const sketch = {
    version: 2,
    kind: 'profile',
    variables: [],
    dimensions: { height: '5' },
    elements: circle,
    loops: [{ id: 'circle', role: 'outer', elements: [circle[0].id] }],
  };
  const data = contourData(sketch);
  assert.equal(sketchContourAt(sketch, data, [2, 2]), 'circle');
  const angle = Math.PI / 64;
  assert.equal(sketchContourAt(sketch, data, [10 * Math.cos(angle), 10 * Math.sin(angle)]), 'circle');
  assert.equal(sketchContourAt(sketch, data, [40, 0]), null);
});

test('contour hit picks a rounded hole on the arc between sample vertices', () => {
  const sketch = rectangleSketch();
  const hole = profilePrimitive('slot', [6, 2], [14, 6]);
  sketch.elements = [...sketch.elements.slice(0, 4), ...hole];
  sketch.loops[1].elements = hole.map((element) => element.id);
  const data = contourData(sketch);
  const arc = data.geometry.elements.find(({ type }) => type === 'arc');
  const angle = arc.startAngle + arc.sweep / 64;
  const point = [arc.center[0] + arc.radius * Math.cos(angle), arc.center[1] + arc.radius * Math.sin(angle)];
  assert.equal(sketchContourAt(sketch, data, point), 'hole');
});

test('dragging an outer rectangle contour moves all four corners and keeps 20 by 10', () => {
  const outer = profilePrimitive('rectangle', [0, 0], [20, 10]);
  const sketch = {
    version: 2,
    kind: 'profile',
    variables: [],
    dimensions: { height: '5' },
    elements: outer,
    loops: [{ id: 'outer', role: 'outer', elements: outer.map((element) => element.id) }],
  };
  const data = contourData(sketch);
  const indices = sketchContourDragHandles(sketch, data, 'outer');
  assert.equal(indices.length, 4);
  const moved = moveProfilePoints(sketch, indices, [3, 4], cadSketchExpression);
  const before = profileHandles(sketch, cadSketchExpression);
  const after = profileHandles(moved, cadSketchExpression);
  for (const index of indices)
    for (const reference of before[index].references) {
      const match = after.find((handle) =>
        handle.references.some((ref) => ref.id === reference.id && ref.field === reference.field),
      );
      assert.deepEqual(
        match.point,
        before[index].point.map((value, axis) => value + [3, 4][axis]),
      );
    }
  const resolved = resolveSketchProfile(moved, cadSketchExpression);
  assert.deepEqual([resolved.size[0], resolved.size[1]], [20, 10]);
  assert.deepEqual(resolved.size, resolveSketchProfile(sketch, cadSketchExpression).size);
});

test('a circle contour drags through its centre handle', () => {
  const circle = profilePrimitive('circle', [0, 0], [10, 0]);
  const sketch = {
    version: 2,
    kind: 'profile',
    variables: [],
    dimensions: { height: '5' },
    elements: circle,
    loops: [{ id: 'circle', role: 'outer', elements: [circle[0].id] }],
  };
  const data = contourData(sketch);
  assert.deepEqual(sketchContourDragHandles(sketch, data, 'circle'), [0]);
  assert.deepEqual(data.handles[0].point, [0, 0]);
  assert.deepEqual(sketchContourDragHandles(sketch, data, 'fehlt'), []);
});

test('legacyRectangleProfile turns a 20 by 10 rectangle into movable numeric coordinates', () => {
  const legacy = {
    version: 1,
    kind: 'rectangle',
    variables: [],
    dimensions: { width: '20', depth: '10', diameter: '10', height: '5' },
    points: [
      ['-10', '-5'],
      ['10', '-5'],
      ['10', '5'],
      ['-10', '5'],
    ],
  };
  const profile = legacyRectangleProfile(legacy);
  assert.equal(profile.version, 2);
  assert.equal(profile.kind, 'profile');
  assert.equal(profile.loops.length, 1);
  assert.equal(profile.loops[0].role, 'outer');
  assert.equal(profile.loops[0].elements.length, 4);
  assert.ok(
    profile.elements.every((element) =>
      [...element.start, ...element.end].every((value) => typeof value === 'number' && Number.isFinite(value)),
    ),
  );

  const moved = moveProfilePoints(profile, [0, 1, 2, 3], [3, 4], cadSketchExpression);
  const resolved = resolveSketchProfile(moved, cadSketchExpression);
  assert.deepEqual([resolved.size[0], resolved.size[1]], [20, 10]);
  assert.deepEqual(
    resolved.elements.map((element) => element.start),
    [
      [-7, -1],
      [13, -1],
      [13, 9],
      [-7, 9],
    ],
  );
});

test('legacyRectangleProfile rejects formula dimensions with the contract message', () => {
  const legacy = {
    version: 1,
    kind: 'rectangle',
    variables: [{ name: 'w', value: '10' }],
    dimensions: { width: 'w*2', depth: '10', diameter: '10', height: '5' },
    points: [],
  };
  assert.throws(() => legacyRectangleProfile(legacy), {
    message: 'Formelgesteuertes Rechteck: zuerst das Ausgangsmaß ändern.',
  });
});

test('legacyRectangleProfile refuses other versions, kinds and incomplete sides unchanged', () => {
  const message = 'Formelgesteuertes Rechteck: zuerst das Ausgangsmaß ändern.';
  const rectangle = {
    version: 1,
    kind: 'rectangle',
    variables: [],
    dimensions: { width: '20', depth: '10', height: '5' },
    points: [],
  };
  assert.throws(() => legacyRectangleProfile({ ...rectangle, version: 2 }), { message });
  assert.throws(() => legacyRectangleProfile({ ...rectangle, kind: 'circle' }), { message });
  assert.throws(() => legacyRectangleProfile({ ...rectangle, dimensions: { width: '20', height: '5' } }), { message });
  assert.deepEqual(rectangle, {
    version: 1,
    kind: 'rectangle',
    variables: [],
    dimensions: { width: '20', depth: '10', height: '5' },
    points: [],
  });
});

test('invalid points, missing geometry and unknown contours yield no hit', () => {
  const sketch = rectangleSketch();
  const data = contourData(sketch);
  assert.equal(sketchContourAt(sketch, data, [Number.NaN, 0]), null);
  assert.equal(sketchContourAt(sketch, data, [0]), null);
  assert.equal(sketchContourAt(sketch, data, ['0', '0']), null);
  assert.equal(sketchContourAt(sketch, null, [2, 2]), null);
  assert.equal(sketchContourAt({ version: 2, loops: [] }, data, [2, 2]), null);
});
