const UNSAFE_JS_CHARS = {
  '<': '\\u003C',
  '>': '\\u003E',
  '/': '\\u002F',
  '\b': '\\b',
  '\f': '\\f',
  '\n': '\\n',
  '\r': '\\r',
  '\t': '\\t',
  '\0': '\\0',
  '\u2028': '\\u2028',
  '\u2029': '\\u2029',
};

function jsLiteral(value) {
  const json = JSON.stringify(value);
  if (json === undefined) return 'undefined';
  return json.replace(/[<>/\b\f\n\r\t\0\u2028\u2029]/g, (ch) => UNSAFE_JS_CHARS[ch]);
}

module.exports = { jsLiteral };
