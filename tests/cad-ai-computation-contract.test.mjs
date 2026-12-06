import test from 'node:test';
import assert from 'node:assert/strict';
import { AI_COMPUTATION_TOOLS } from '../src/cad-ai-computation-contract.js';
import { createAIWorkspace } from '../src/cad-ai-workspace.js';

const TOP_LEVEL_KEYS = ['analysis', 'example', 'largeResults', 'library', 'sectionTransitions', 'workspace'];
const TEXT_SECTIONS = TOP_LEVEL_KEYS.filter((key) => key !== 'example');

test('The contract exports exactly five guidance sections and one runnable example', () => {
  assert.deepEqual(Object.keys(AI_COMPUTATION_TOOLS).sort(), TOP_LEVEL_KEYS);
  for (const key of TEXT_SECTIONS) {
    assert.equal(typeof AI_COMPUTATION_TOOLS[key], 'string', key);
    assert.ok(AI_COMPUTATION_TOOLS[key].trim().length > 100, key + ' must carry real guidance');
    assert.equal(AI_COMPUTATION_TOOLS[key], AI_COMPUTATION_TOOLS[key].trim(), key + ' has edge whitespace');
  }
  assert.equal(typeof AI_COMPUTATION_TOOLS.example, 'object');
  assert.ok(!Array.isArray(AI_COMPUTATION_TOOLS.example));
});

test('The analysis example has the exact executable shape promised by the contract', () => {
  const { example } = AI_COMPUTATION_TOOLS;
  assert.deepEqual(Object.keys(example).sort(), ['engine', 'id', 'kind', 'options']);
  assert.equal(example.id, 'measure');
  assert.equal(example.engine, 'python');
  assert.equal(example.kind, 'run');
  assert.deepEqual(Object.keys(example.options).sort(), ['code', 'name']);
  assert.equal(example.options.name, 'Measure original mesh');
  assert.match(example.options.code, /^from formnaro import model, workspace\n/);
  assert.match(example.options.code, /await model\.snapshot\(\)/);
  assert.match(example.options.code, /mesh\(n\)/);
  assert.match(example.options.code, /await workspace\.write_json\("bounds\.json"/);
  assert.match(example.options.code, /"triangles": len\(m\.faces\)/);
  assert.doesNotMatch(example.options.code, /[ \t]+$/m);
});

test('Each guidance section keeps its load-bearing contract terms', () => {
  const required = {
    largeResults: [
      'workspaceResult.path',
      'workspace.read_json(path)',
      'Do not rerun successful measurements',
      'Never interpret missing inline values as failed',
    ],
    sectionTransitions: ['just below AND above', 'Do not infer a taper through a discontinuity'],
    analysis: ['No model mutation', 'compact JSON-compatible result', 'never copy the whole mesh to the provider'],
    workspace: ['32MiB/256 files', 'Relative names only', 'Host filesystem, shell, credentials, network'],
    library: ['Existing versions remain immutable', 'Read by exact SHA256 revision', 'untrusted reference data'],
  };
  for (const [section, phrases] of Object.entries(required))
    for (const phrase of phrases) assert.ok(AI_COMPUTATION_TOOLS[section].includes(phrase), section + ': ' + phrase);
});

test('The contract is plain JSON data with no cycles, URLs or credential material', () => {
  const text = JSON.stringify(AI_COMPUTATION_TOOLS);
  assert.equal(text, JSON.stringify(AI_COMPUTATION_TOOLS));
  assert.deepEqual(JSON.parse(text), AI_COMPUTATION_TOOLS);
  assert.equal(typeof AI_COMPUTATION_TOOLS.example.options.code, 'string');
  assert.doesNotMatch(text, /https?:\/\//);
  assert.doesNotMatch(text, /\bBearer\b|api[ _-]?key|authorization|password/i);
  assert.ok(text.length < 12000);
  assert.doesNotThrow(() => structuredClone(AI_COMPUTATION_TOOLS));
});

test('The advertised 256-file workspace limit is the limit the implementation enforces', () => {
  const workspace = createAIWorkspace();
  const files = Object.fromEntries(Array.from({ length: 256 }, (_, i) => ['measure/part-' + i + '.json', '{}']));
  assert.deepEqual(workspace.request({ action: 'replace', files }), { files: 256 });
  assert.equal(workspace.request({ action: 'list' }).length, 256);
  assert.throws(() => workspace.request({ action: 'write', path: 'measure/part-256.json', text: '{}' }), {
    code: 'AI_WORKSPACE_INVALID',
  });
  assert.equal(workspace.request({ action: 'list' }).length, 256);
});

test('The advertised 32 MiB workspace limit is exact, including the path and contents', () => {
  const maxBytes = 32 * 1024 * 1024;
  const workspace = createAIWorkspace();
  assert.equal(workspace.request({ action: 'write', path: 'a', text: 'x'.repeat(maxBytes - 1) }).bytes, maxBytes - 1);
  assert.throws(() => workspace.request({ action: 'write', path: 'a', text: 'x'.repeat(maxBytes) }), {
    code: 'AI_WORKSPACE_INVALID',
  });
  assert.equal(workspace.request({ action: 'read', path: 'a' }).length, maxBytes - 1);
});

test('The advertised relative-name rule rejects host paths, traversal and invalid text', () => {
  const workspace = createAIWorkspace();
  for (const path of [
    '/etc/passwd',
    'C:\\temp\\x.json',
    'dir/file:stream',
    '../x',
    'a/../b',
    'a//b',
    '',
    'x'.repeat(201),
  ])
    assert.throws(() => workspace.request({ action: 'read', path }), { code: 'AI_WORKSPACE_INVALID' }, path);
  assert.throws(() => workspace.request({ action: 'write', path: 'ok.json', text: { not: 'text' } }), {
    code: 'AI_WORKSPACE_INVALID',
  });
  assert.deepEqual(workspace.request({ action: 'list' }), []);
});

test('Reading the contract never mutates it, even when the example is cloned and edited', () => {
  const before = JSON.stringify(AI_COMPUTATION_TOOLS);
  const clone = structuredClone(AI_COMPUTATION_TOOLS.example);
  clone.options.code = 'return {}';
  clone.id = 'other';
  assert.equal(JSON.stringify(AI_COMPUTATION_TOOLS), before);
  assert.equal(AI_COMPUTATION_TOOLS.example.id, 'measure');
  assert.equal(AI_COMPUTATION_TOOLS.example.options.code.includes('return {}'), false);
});
