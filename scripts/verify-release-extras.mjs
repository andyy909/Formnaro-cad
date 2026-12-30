// Source-side complements to the installed EXE acceptance. Requires npm run build.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const python = [
  'tests/agent-ui-adapters.test.py',
  'tests/client-timeout.test.py',
  'tests/audit-python-regressions.test.py',
  'tests/python-sdk.test.py',
  'tests/python-sdk-profile.test.py',
  'tests/stl-trimesh-repair.test.py',
];
const desktop = [
  'tests/cad-sidebar-overlap-ui.test.cjs',
  'tests/cad-reference-rebind-ui.test.cjs',
  'tests/cad-drill-rebind-ui.test.cjs',
];
function run(exe, args) {
  const res = spawnSync(exe, args, { encoding: 'utf8', windowsHide: true, timeout: 1200000 });
  if (res.error) throw res.error;
  const output = res.stdout + '\n' + res.stderr;
  console.log(output);
  assert.equal(res.status, 0, args.join(' '));
  return output;
}
assert(fs.existsSync('dist/index.html'), 'Run npm run build first');
for (const test of python) {
  const converter = 'converter/.venv/Scripts/python.exe';
  const exe = test.includes('trimesh') && fs.existsSync(converter) ? converter : 'python';
  console.log('Checking', test);
  const output = run(exe, ['-B', test]);
  assert.match(output, /Ran [1-9]\d* tests? in/);
  assert.match(output, /^OK\s*$/m);
}
const ui = run(process.execPath, ['--test', '--test-concurrency=1', ...desktop]);
assert.match(ui, /^# skipped 0\s*$/m);
assert.match(ui, /^# pass 3\s*$/m);
