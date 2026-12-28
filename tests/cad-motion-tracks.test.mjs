import test from 'node:test';
import assert from 'node:assert/strict';
import { Matrix4, MeshBasicMaterial } from 'three';
import { compileMotionTracks } from '../src/cad-motion-tracks.js';
import { createCadJointView } from '../src/cad-joints-view.js';

const home = new Matrix4().makeTranslation(17, 3, 5).toArray();
const project = { nodes: [{ id: 'tool', transform: home }] };
const track = { rootId: 'tool', home, samples: [null, [4, 5, 6, Math.PI/2, 12], [0, 0, 0]] };
const sequence = { frames: [[], [], []], tracks: [track] };

test('Werkstück bewegt sich um den eigenen Ursprung, ohne die Baulage zu ändern', () => {
  const tracks = compileMotionTracks(project, sequence);
  const input = [];
  assert.equal(compileMotionTracks(project, {}).place(input, 1), input);
  assert.equal(tracks.place(input, -1), input);
  assert.equal(tracks.place(input, 0)[0].absent, true);
  const [pose] = tracks.place(input, 1);
  assert.ok([21, 8, 11].every((v, i) => Math.abs(pose.transform[12+i] - v) < 1e-10));
  assert.equal(pose.clipTop, 12);
  assert.equal(input.length, 0);
  assert.deepEqual(tracks.place(input, 2)[0].transform, home);
});
test('Keine doppelte Ansteuerung, falsche Baulage oder ungültige Zeitschritte', () => {
  const conflict = { ...project, joints: { joints: [{ childId: 'tool' }] } };
  assert.throws(() => compileMotionTracks(conflict, sequence));
  assert.throws(() => compileMotionTracks({ ...project, followCables: [{leftId:'tool'}] }, sequence));
  for (const tracks of [[track,track], [{...track, home: new Matrix4().toArray()}],
      [{...track, samples: []}], [{...track,samples:[null,null,[0,0,Infinity]]}]]) {
    assert.throws(() => compileMotionTracks(project, {...sequence, tracks}));
  }
});
test('Druckhöhe und Abbruch lassen gemeinsame Materialien unverändert', () => {
  const tracks = compileMotionTracks(project, sequence);
  const material = new MeshBasicMaterial();
  const object = {matrix:new Matrix4().fromArray(home), material};
  const view = createCadJointView({objectsForRoot: () => [object]});
  view.preview(tracks.place([],0));
  const clone = object.material;
  assert.notEqual(clone, material);
  view.preview(tracks.place([],1));
  assert.equal(clone.clippingPlanes[0].constant, 12);
  assert.equal(material.clippingPlanes, null);
  view.preview(tracks.place([],2));
  assert.equal(object.material,material);
  view.preview(tracks.place([],1));
  view.clear();
  assert.equal(object.material,material);
  assert.deepEqual(object.matrix.toArray(),home);
});

test('Rotierende Werkstuecke halten den Kontaktpunkt und setzen keine Druckgrenze', () => {
  const h = Math.SQRT1_2;
  const frames = [[0, 2, 0, 0, 0, h, h], null, null];
  const sequence3D = { ...sequence, tracks: [{ ...track, samples: frames }] };
  const [pose] = compileMotionTracks(project, sequence3D).place([], 0);
  assert.equal(pose.clipTop, undefined);
  assert.ok([17, 5, 5].every((v, i) => Math.abs(pose.transform[12+i] - v) < 1e-10));
  assert.ok(Math.abs(pose.transform[1] - 1) < 1e-10);
  frames[0][6] = 0;
  assert.throws(() => compileMotionTracks(project, sequence3D));
});
