import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { verifyModules, pythonArchive } from './setup-local-ai.mjs';
export function stageLocalAI(target) {
  const root = 'packaging/ai-modules';
  verifyModules(root);
  const model = Object.fromEntries(
    JSON.parse(fs.readFileSync('backend/local-ai-files.json')).map((f) => [f.name, f.sha256]),
  );
  const { files } = JSON.parse(fs.readFileSync(path.join(root, 'modules.json')));
  const adapters = Object.fromEntries(Object.entries(files).map(([k, f]) => [k, f.sha256]));
  fs.writeFileSync(path.join(target, 'release-files.json'), JSON.stringify({ model, adapters }));
  fs.copyFileSync(path.join(root, 'modules.json'), path.join(target, 'modules.json'));
  execFileSync(
    process.execPath,
    [
      '--experimental-vm-modules',
      '--input-type=module',
      '-e',
      "import {stageTrainingWorkers} from './scripts/stage-local-training.mjs';stageTrainingWorkers(process.cwd(),process.argv[1],true)",
      path.join(target, 'lab'),
    ],
    { stdio: 'inherit' },
  );
  const worker = path.join(target, 'worker');
  fs.mkdirSync(worker, { recursive: true });
  for (const name of fs.readdirSync('ai/training')) {
    if (!name.startsWith('test_') && /\.(py|json)$/.test(name))
      fs.copyFileSync(path.join('ai/training', name), path.join(worker, name));
  }
  verifyModules(root, path.join(target, 'modules.json'));
}
export function packageLocalAI(resources) {
  const zip = pythonArchive();
  const target = path.join(resources, 'local-ai'),
    python = path.join(target, 'python'),
    lib = path.join(python, 'Lib', 'site-packages');
  fs.mkdirSync(target);
  stageLocalAI(target);
  execFileSync('python', ['-m', 'zipfile', '-e', zip, python]);
  fs.writeFileSync(path.join(python, 'python312._pth'), 'python312.zip\n.\nLib/site-packages\nimport site\n');
  const exe = path.join(python, 'python.exe');
  execFileSync(
    'uv',
    [
      'pip',
      'install',
      '--python',
      exe,
      '--target',
      lib,
      '--link-mode',
      'copy',
      '--torch-backend',
      'cpu',
      '--only-binary',
      ':all:',
      '-r',
      'ai/training/requirements-cpu.txt',
    ],
    { stdio: 'inherit' },
  );
  // Exclude upstream test trees in this fresh staging directory, as required by the ZIP policy.
  function trim(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const child = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) throw Error('Unerwartete Verknüpfung im KI-Paket');
      if (!entry.isDirectory()) continue;
      if (['tests', '__pycache__'].includes(entry.name.toLowerCase())) fs.rmSync(child, { recursive: true });
      else trim(child);
    }
  }
  trim(lib);
  // The embedded CPU runtime loads DLLs. Static linker inputs are only used to build native extensions.
  const torchLib = path.join(lib, 'torch', 'lib');
  for (const entry of fs.readdirSync(torchLib, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name.toLowerCase().endsWith('.lib')) fs.unlinkSync(path.join(entry.parentPath, entry.name));
  }
  fs.copyFileSync('licenses/manifold-3d-Apache-2.0.txt', path.join(lib, 'Apache-2.0.txt'));
  execFileSync(exe, ['-I', '-B', 'scripts/verify-local-ai.py'], {
    stdio: 'inherit',
  });
}
