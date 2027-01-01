import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { createPackage } from '@electron/asar';
import { copyPortableApp } from './portable-runtime-policy.mjs';
import { FORMNARO_VERSION, FORMNARO_BUILD_LABEL } from '../src/version.js';

// After npm run build, supply a verified full ZIP and a new output directory.
// --reuse-packages allows rebuilding only the compact app against existing ZIPs.
const [archive, destination, reuse] = process.argv.slice(2);
if (!archive || !destination) throw Error('Expected full Windows ZIP and destination');
const tag = 'v' + FORMNARO_VERSION + '-' + FORMNARO_BUILD_LABEL.split(' ')[0];
const args = ['-X', 'utf8', 'scripts/package-compact.py', archive, destination, tag];
if (reuse !== '--reuse-packages') execFileSync('python', args, { stdio: 'inherit' });
const catalog = JSON.parse(fs.readFileSync(path.join(destination, 'compact.json')));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'Formnaro-compact-'));
try {
  const stage = path.join(tmp, 'app');
  fs.mkdirSync(stage);
  copyPortableApp(process.cwd(), stage);
  fs.writeFileSync(path.join(stage, 'backend/compact.json'), JSON.stringify(catalog));
  fs.writeFileSync(
    path.join(stage, 'backend/freecad-runtime-pin.json'),
    JSON.stringify({ sha256: catalog.freecadManifest }),
  );
  for (const name of [
    'licenses',
    'README.md',
    'integrity.json',
    'upstream-lock.json',
    'system-license-lock.json',
    'build-inputs.json',
    'formnaro_cad.provenance.json',
    'formnaro_cad.build-manifest.json',
  ]) {
    fs.cpSync(path.join('cad-kernel-build/runtime', name), path.join(stage, 'licenses/cad-kernel', name), {
      recursive: true,
    });
  }
  const asar = path.join(tmp, 'app.asar');
  await createPackage(stage, asar);
  execFileSync('python', [...args, '--app', asar], { stdio: 'inherit' });
} finally {
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
