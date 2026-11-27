import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../src/cad-recipes.js';
import { transformCad } from '../src/cad-native-kernel.js';
import { exportCadStep, importCadStepAssembly } from '../src/cad-step-io.js';

// D2: the optional assembly path writes exactly one named XCAF assembly node
// above separately named part labels. Every part keeps its already verified,
// placed shape with an identity occurrence location, so the part position lives
// in the body itself and no local occurrence transform is added here.
const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });

function fixture() {
  const plate = buildCadRecipe(oc, { type: 'box', size: [100, 60, 5] }),
    bearing = transformCad(
      oc,
      buildCadRecipe(oc, { type: 'box', size: [10, 6, 4] }),
      [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 40, 0, 2, 1],
    );
  return {
    plate,
    bearing,
    parts: [
      { shape: plate, name: 'Grundplatte', color: '#cc3322', opacity: 1 },
      { shape: bearing, name: 'Lager', color: '#2277cc', opacity: 1 },
    ],
    close() {
      plate.delete();
      bearing.delete();
    },
  };
}

const near = (actual, expected, message) =>
    assert.ok(Math.abs(actual - expected) < 1e-5, message ?? `${actual} != ${expected}`),
  nearBounds = (stats, min, max) => {
    min.forEach((value, index) => near(stats.bounds.min[index], value, `min[${index}]`));
    max.forEach((value, index) => near(stats.bounds.max[index], value, `max[${index}]`));
  },
  colors = (nodes) => nodes.map((node) => node.appearance);

test('Named assembly export writes one XCAF node over separately named, placed and coloured parts', () => {
  const f = fixture();
  try {
    const bytes = exportCadStep(oc, f.parts, { assemblyName: 'Prüfbaugruppe' }),
      text = new TextDecoder().decode(bytes),
      tree = importCadStepAssembly(oc, bytes);
    assert.equal(tree.length, 1, 'genau eine Baugruppenwurzel');
    const root = tree[0];
    assert.equal(root.name, 'Prüfbaugruppe');
    assert.equal(root.children.length, 2);
    assert.deepEqual(
      root.children.map((child) => child.name),
      ['Grundplatte', 'Lager'],
    );
    // The assembly label is organisation only: no body, no merged geometry.
    assert.equal(root.stats, undefined);
    assert.deepEqual(root.appearance, {});
    assert.ok(root.children.every((child) => !child.children));

    const [plate, bearing] = root.children;
    near(plate.stats.volume, 100 * 60 * 5);
    near(bearing.stats.volume, 10 * 6 * 4);
    // Identity occurrence placement keeps the authored positions unchanged.
    nearBounds(plate.stats, [-50, -30, -2.5], [50, 30, 2.5]);
    nearBounds(bearing.stats, [35, -3, 0], [45, 3, 4]);
    assert.deepEqual(colors(root.children), [
      { color: '#cc3322', opacity: 1 },
      { color: '#2277cc', opacity: 1 },
    ]);

    // One PRODUCT for the assembly and one per separate part definition, plus
    // exactly two assembly usages with identity locations.
    assert.equal([...text.matchAll(/PRODUCT\(/g)].length, 3, 'Baugruppe und zwei getrennte Teile');
    assert.equal([...text.matchAll(/NEXT_ASSEMBLY_USAGE_OCCURRENCE\(/g)].length, 2, 'zwei Vorkommen');
    assert.doesNotMatch(text, /TRIANGULATED_FACE|TESSELLATED_SHAPE|POLYGONAL_FACE_SET/);
  } finally {
    f.close();
  }
});

test('Flat export stays unchanged without an assembly name', () => {
  const f = fixture();
  try {
    const flatBytes = exportCadStep(oc, f.parts),
      explicitBytes = exportCadStep(oc, f.parts, {});
    for (const bytes of [flatBytes, explicitBytes]) {
      const tree = importCadStepAssembly(oc, bytes);
      assert.deepEqual(
        tree.map((node) => node.name),
        ['Grundplatte', 'Lager'],
      );
      assert.ok(tree.every((node) => !node.children));
      assert.deepEqual(colors(tree), [
        { color: '#cc3322', opacity: 1 },
        { color: '#2277cc', opacity: 1 },
      ]);
      assert.equal([...new TextDecoder().decode(bytes).matchAll(/PRODUCT\(/g)].length, 2);
    }
  } finally {
    f.close();
  }
});

test('Assembly name is validated before any XCAF work', () => {
  const f = fixture();
  try {
    for (const assemblyName of ['', 'x'.repeat(1001), 42, null])
      assert.throws(() => exportCadStep(oc, f.parts, { assemblyName }), /STEP-Baugruppenname/);
    assert.throws(() => exportCadStep(oc, [], { assemblyName: 'Prüfbaugruppe' }), /mindestens einen/);
  } finally {
    f.close();
  }
});
