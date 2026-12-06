import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCadKernel } from '../src/cad-kernel-loader.js';
import { buildCadRecipe } from '../src/cad-recipes.js';
import { exportCadStep, importCadStepAssembly, joinStepStringLines } from '../src/cad-step-io.js';

// Open CASCADE wraps long Part 21 string literals, also inside a \X2\ hex run.
// Its own reader then decodes the line break as hex and garbles the name
// ("Präzisionsschraubstock" became "Ԁr…k", a longer one became "?"). Line breaks
// carry no meaning inside a Part 21 string, so the reader removes them first.
const oc = await loadCadKernel({ print: () => {}, printErr: () => {} });
const encode = (text) => new TextEncoder().encode(text);
const decode = (bytes) => new TextDecoder().decode(bytes);

test('joinStepStringLines removes line breaks only inside string literals', () => {
  const source =
    "#1 = PRODUCT(\n'\\X2\\\r\n0050\n00E4\\X0\\',\n  'It''s\nok','',(#2));\n" +
    "/* a 'comment\nwith quote *//*/ another 'comment\r\n */ #2 = X('a\nb');\n";
  assert.equal(
    decode(joinStepStringLines(encode(source))),
    "#1 = PRODUCT(\n'\\X2\\005000E4\\X0\\',\n  'It''sok','',(#2));\n" +
      "/* a 'comment\nwith quote *//*/ another 'comment\r\n */ #2 = X('ab');\n",
  );
});

test('joinStepStringLines returns the original bytes when nothing is wrapped', () => {
  const bytes = encode("#1 = PRODUCT('Teil','Teil','',(#2));\n");
  assert.equal(joinStepStringLines(bytes), bytes);
});

test('Long Unicode assembly and part names survive the STEP round trip', () => {
  const box = buildCadRecipe(oc, { type: 'box', size: [10, 10, 10] });
  const names = {
    root: 'Präzisionsschraubstock',
    group: 'Beweglicher Schlitten · zwei Wellenführungen und Mutteraufnahme',
    part: 'Spindel aus Stahl · Tr12 × 3 und Lagerzapfen',
  };
  try {
    const bytes = exportCadStep(oc, [{ shape: box, name: names.part, color: '#cc3322', opacity: 1 }], {
      assemblyTree: { name: names.root, children: [{ name: names.group, children: [{ partIndex: 0 }] }] },
    });
    // Reproduce a line break inside the hex sequence regardless of writer version.
    const wrapped = decode(bytes).replace(/(\\X2\\\s*[0-9a-f]{2})\s*(?=[0-9a-f]{2})/gi, '$1\r\n');
    assert.ok(/\\X2\\\s*[0-9a-f]{2}\r\n[0-9a-f]{2}/i.test(wrapped), 'Die Testdaten enthalten einen Hex-Umbruch.');
    const withComment = wrapped.replace('DATA;', "DATA;\r\n/*/ A comment with an apostrophe ' */\r\n");
    const [root] = importCadStepAssembly(oc, encode(withComment));
    assert.equal(root.name, names.root);
    assert.equal(root.children[0].name, names.group);
    assert.equal(root.children[0].children[0].name, names.part);
  } finally {
    box.delete();
  }
});
