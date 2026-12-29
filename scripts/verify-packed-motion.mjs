import { parseExpressionAt } from 'acorn';
import { extractFile, listPackage } from '@electron/asar';
import assert from 'node:assert/strict';

// Only accept the bundled literal. Never run renderer code in the test process.
function value(node) {
  switch (node.type) {
    case 'Literal':
      return node.value;
    case 'TemplateLiteral':
      assert.equal(node.expressions.length, 0);
      return node.quasis[0].value.cooked;
    case 'UnaryExpression':
      assert.equal(node.operator, '-');
      return -value(node.argument);
    case 'ArrayExpression':
      return node.elements.map(value);
    case 'ObjectExpression':
      return Object.fromEntries(
        node.properties.map((p) => {
          assert(p.type === 'Property' && !p.computed && p.kind === 'init');
          return [p.key.name ?? p.key.value, value(p.value)];
        }),
      );
    default:
      throw Error('Unsupported motion data: ' + node.type);
  }
}
export function verifyPackedMotion(archive, sequence) {
  for (const name of listPackage(archive)) {
    const file = name.slice(1);
    if (!/^dist[\\/]assets[\\/].+\.js$/.test(file)) continue;
    const source = extractFile(archive, file).toString('utf8');
    const marker = source.indexOf(sequence.name);
    if (marker < 0) continue;
    const offset = source.lastIndexOf('{jointIds:', marker);
    if (offset < 0) continue;
    const expression = parseExpressionAt(source, offset, { ecmaVersion: 'latest' });
    const preset = value(expression.type === 'SequenceExpression' ? expression.expressions[0] : expression);
    if (preset.name !== sequence.name) continue;
    assert.equal(JSON.stringify(preset) === JSON.stringify(sequence), true, 'Motion differs from packaged R6 preset');
    return file;
  }
  throw Error('Packaged R6 preset missing');
}
