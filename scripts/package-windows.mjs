import {packageLocalAI} from './stage-local-ai.mjs';
import {verifyWindows} from './verify-windows-extended.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {packager} from '@electron/packager';
import {copyPortableApp, copyPortableCAD, trimElectronLocales, writeCADSourceAsset, converterRuntime} from './portable-runtime-policy.mjs';
import {verifySourceConverter} from './converter-build-manifest.mjs';
import cadRuntime from '../backend/freecad-runtime.cjs';
import {FORMNARO_VERSION as version, FORMNARO_BUILD_LABEL} from '../src/version.js';

const root = process.cwd();
const revision = FORMNARO_BUILD_LABEL.split(' ')[0];
assert.match(revision, /^r\d+$/);
assert.equal(process.platform, 'win32');
assert.equal(process.arch, 'x64');
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const hash = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const meta = read('package.json');
assert.equal(meta.version, version);
const run = (exe, args) => execFileSync(exe, args, {stdio:'inherit', windowsHide:true});
const node = (...args) => run(process.execPath, args);
const python = (...args) => run('python', ['-B', ...args]);
const out = path.resolve('output', 'Formnaro-v' + version + '-' + revision);
const cad = path.resolve('freecad-runtime/runtime');
const converter = converterRuntime(root);
assert(fs.existsSync(path.join(converter,'source-build.json')), 'Run setup:converter-runtime in a fresh checkout');
fs.mkdirSync('output', {recursive:true});
fs.mkdirSync(out);
const proof = fs.mkdtempSync(path.resolve('output', 'checks-'));
const stage = path.join(proof,'stage');
const portable = path.join(proof,'freecad');
node('cad-kernel-build/verify-runtime.mjs');
node('scripts/verify-windows-runtime.mjs','--prepared',proof);
node('scripts/verify-storage-failures.mjs',path.join(proof,'storage-source.json'));
node('scripts/check-windows-release.mjs');
console.log('Checking and preparing FreeCAD');
await cadRuntime.verifyRuntime(cad);
run(path.join(cad,'bin/python.exe'), ['-B','scripts/audit-freecad-imports.py','--root',root,'--output',path.join(proof,'imports.json')]);
copyPortableCAD(cad, portable);
run(path.join(portable, 'bin/python.exe'), ['-I', '-B', 'scripts/verify-imagemath.py']);
writeCADSourceAsset(cad, out);
console.log('Assembling the Electron application');
copyPortableApp(root,stage);
fs.writeFileSync(path.join(stage,'backend/freecad-runtime-pin.json'), JSON.stringify({sha256:hash(path.join(portable,'manifest.json'))}));
const license = path.join(stage,'licenses/cad-kernel');
for(const name of ['licenses','README.md','integrity.json','upstream-lock.json','system-license-lock.json','build-inputs.json','formnaro_cad.provenance.json','formnaro_cad.build-manifest.json']){
  fs.cpSync(path.join('cad-kernel-build/runtime',name),path.join(license,name),{recursive:true});
}
const [runtime] = await packager({
  dir:stage, name:'Formnaro', icon:path.join(stage,'dist/formnaro-icon.ico'),
  platform:'win32', arch:'x64', out, asar:true, prune:false, overwrite:false,
  electronVersion:meta.devDependencies.electron, appVersion:version,
  appCopyright:'Copyright (c) 2026 '+meta.author,
});
trimElectronLocales(runtime);
const resources = path.join(runtime,'resources');
packageLocalAI(resources);
fs.renameSync(portable,path.join(resources,'freecad'));
fs.cpSync(fs.realpathSync(converter),path.join(resources,'converter'),{recursive:true});
verifySourceConverter(root,path.join(resources,'converter'));
for(const name of ['LICENSE.txt','LIES-MICH.txt','THIRD-PARTY-LICENSES.txt','ai','docs']){
  fs.cpSync(path.join(stage,name),path.join(runtime,name),{recursive:true});
}
for(const kind of ['electron','converter','freecad']){
  const dir = kind==='electron' ? runtime : path.join(resources,kind);
  python('scripts/audit-native-dependencies.py','--kind',kind,'--runtime',dir,'--output',path.join(proof,kind+'.json'));
}
const exe = path.join(runtime,'Formnaro.exe');
// The ZIP writer adds the manifest templates after this test. Test those
// exact inputs with the freshly assembled EXE and isolated user profiles.
node('scripts/verify-release-extras.mjs');
// The font suite needs more than the standard 120 s per-file CI budget.
node('--test','tests/cad-fonts.test.mjs');
verifyWindows({exe, proof, staged:true});
console.log('Extended Windows acceptance passed. Verifying portable ZIP');
python('scripts/package-portable-zip.py','--runtime',runtime,'--version',version,'--revision',revision,'--output',out,'--report',path.join(proof,'zip.json'));
const zip = read(path.join(proof,'zip.json'));
assert(zip.ok && zip.allReadbackVerified);
fs.writeFileSync(path.join(out,'SHA256SUMS.txt'), [zip.archive,zip.sourceAsset].map(file=>hash(file)+'  '+path.basename(file)+'\n').join(''));
console.log('Windows package checked:',out);
