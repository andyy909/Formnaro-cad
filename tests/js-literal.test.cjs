const test = require('node:test');
const assert = require('node:assert/strict');
const { jsLiteral } = require('../backend/js-literal.cjs');

test('jsLiteral escapes HTML/script-breaking and line-separator characters while preserving values', () => {
  const cases = [
    '</script><img src=x onerror=1>',
    'a/b/c\\d"e\'f\ng\rh\ti\u2028j\u2029k',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/Wf8AAAAASUVORK5CYII=',
    { selector: '[data-action="group"]', nested: ['<tag>', 'x/y', '\u2028\u2029'], ok: true, count: 42, empty: null },
    0,
    false,
    null,
  ];
  for (const value of cases) {
    const encoded = jsLiteral(value);
    assert.doesNotMatch(encoded, /[<>/\u2028\u2029]/);
    assert.deepEqual(JSON.parse(encoded), value);
  }
  assert.equal(jsLiteral(undefined), 'undefined');
});
