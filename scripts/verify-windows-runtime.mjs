import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import cad from '../backend/freecad-runtime.cjs';
import { converterRuntime } from './portable-runtime-policy.mjs';
import { validateInventory } from './test-coverage.mjs';
import { discoverTests } from './test-discovery.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
const manifest = read('tests/manifest.json');
validateInventory(discoverTests(root), manifest);
const files = manifest.filter((t) => t.status === 'windows-runtime').map((t) => t.file);
const first = 'tests/freecad-runtime-junction.test.cjs';
assert(files.includes(first) && files.length >= 30, 'Incomplete Windows runtime suite');
assert.equal(process.platform, 'win32');
const [source, output] = process.argv.slice(2);
const resources = source === '--prepared' ? null : source;
const local = cad.runtimeRoot();
const runtime = fs.realpathSync(resources ? path.join(resources, 'freecad') : local);
if (!resources) assert(!fs.lstatSync(local).isSymbolicLink(), 'Use the resources argument for an installed runtime');
const converter = path.join(
  resources ? path.join(resources, 'converter') : converterRuntime(root),
  'Formnaro-Konverter.exe',
);
assert(fs.statSync(converter).isFile());
const integrity = await cad.verifyRuntime(runtime);
assert(integrity.ok && integrity.version === '1.1.4' && integrity.scope === 'complete');
const report = { integrity, files, runs: [], ok: false };
const proof = output ? path.resolve(output) : null;
if (proof) fs.mkdirSync(proof, { recursive: true });
function save() {
  if (proof) fs.writeFileSync(path.join(proof, 'windows-runtime.json'), JSON.stringify(report, null, 2));
}
function run(name, tests) {
  const res = spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', '--test-concurrency=2', '--test-timeout=900000', ...tests],
    {
      cwd: root,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, FORMNARO_STL_AUTOMATION_CONVERTER: path.resolve(converter) },
    },
  );
  if (res.error) throw res.error;
  const text = res.stdout + '\n' + res.stderr;
  if (proof) fs.writeFileSync(path.join(proof, name + '.log'), text);
  const count = Number(text.match(/^# pass (\d+)\s*$/m)?.[1]);
  const ok =
    res.status === 0 &&
    count >= tests.length &&
    ['fail', 'cancelled', 'skipped', 'todo'].every((key) => new RegExp('^# ' + key + ' 0\\s*$', 'm').test(text));
  report.runs.push({ name, files: tests.length, count, ok });
  console.log(name, tests.length, 'files', count, 'passed', ok ? 'OK' : 'FAILED');
  if (!ok) console.error(text);
  save();
}
let linked = false;
try {
  if (!fs.existsSync(local)) {
    fs.mkdirSync(path.dirname(local), { recursive: true });
    fs.symlinkSync(runtime, local, 'junction');
    linked = true;
  }
  assert.equal(fs.realpathSync(local), runtime, 'A different development runtime is already prepared');
  assert.equal(cad.resolveRuntime().bundled, true);
  assert.equal(cad.resolveRuntime().available, true);
  save();
  run('junction', [first]);
  run(
    'native',
    files.filter((f) => f !== first),
  );
  assert(
    report.runs.every((r) => r.ok),
    'Windows runtime suite failed',
  );
  report.ok = true;
  save();
} finally {
  if (linked) {
    assert(fs.lstatSync(local).isSymbolicLink() && fs.realpathSync(local) === runtime);
    fs.unlinkSync(local);
  }
}
