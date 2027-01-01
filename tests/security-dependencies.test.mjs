import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {createHash} from 'node:crypto';import {unzipSync,strFromU8} from 'fflate';
const json=p=>JSON.parse(fs.readFileSync(new URL('../'+p,import.meta.url)));
test('The Windows package pins Electron and Undici, and the Android package has no Electron runtime',()=>{
 const pkg=json('package.json'),lock=json('package-lock.json');
 assert.equal(pkg.devDependencies.electron,'44.10.0');
 assert.equal(lock.packages['node_modules/electron'].version,'44.10.0');
 for(const [name,p]of Object.entries(lock.packages))if(name.endsWith('/undici'))assert.equal(p.version,'7.30.1');
 for(const [name,p] of Object.entries(lock.packages))if(name.endsWith('/glob')){
  const [major,minor,patch]=p.version.split('.').map(Number);
  assert.ok(major>15||(major===15&&(minor>0||patch>=14)),name+' requires the glob ignore and traversal fixes');
 }
 const androidLock=json('mini/package-lock.json');
 assert.ok(!androidLock.packages['node_modules/electron']);
 assert.ok(!androidLock.packages['node_modules/@electron/packager']);
});
test('Actual scientific security wheels match their complete SHA and installed metadata',()=>{
 const manifest=json('python-runtime/packages/manifest.json'),overrides=json('python-runtime/packages/security-overrides.json');
 for(const [name,version]of [['pillow','13.0.0'],['setuptools','84.2.1']]){
  const row=manifest.packages.find(p=>p.name===name);assert.equal(row.version,version);assert.equal(row.sha256,overrides[name].sha256);
  const bytes=fs.readFileSync(new URL('../python-runtime/packages/'+row.file,import.meta.url));assert.equal(createHash('sha256').update(bytes).digest('hex'),row.sha256);
  const contents=unzipSync(bytes),metadata=Object.entries(contents).find(([k])=>k.endsWith('.dist-info/METADATA'));assert.ok(metadata);assert.match(strFromU8(metadata[1]),new RegExp('^Version: '+version.replaceAll('.','\\.')+'$','m'));
 }
 for(const file of fs.readdirSync(new URL('../python-runtime/packages/',import.meta.url)))assert.ok(!/^pillow-12\.|^setuptools-82\./.test(file));
});

test('Bundled Pyodide loads the corrected Pillow wheel and runs ImageMath', async () => {
 const root = new URL('../python-runtime/', import.meta.url);
 const {fileURLToPath} = await import('node:url');
 const {loadPyodide} = await import(new URL('pyodide.mjs', root));
 const lock = json('python-runtime/pyodide-lock.json');
 const p = json('python-runtime/packages/manifest.json').packages.find(row => row.name === 'pillow');
 const bytes = fs.readFileSync(new URL('packages/' + p.file, root));
 assert.equal(bytes.length, p.bytes);
 const contents = unzipSync(bytes);
 const extension = 'PIL/_imagingmath.cpython-314-wasm32-emscripten.so';
 const binary = contents[extension];
 const hash = createHash('sha256').update(binary).digest('base64url');
 const record = strFromU8(contents['pillow-13.0.0.dist-info/RECORD']);
 assert.deepEqual(record.split(/\r?\n/).filter(row => row.startsWith(extension + ',')),
  [extension + ',sha256=' + hash + ',' + binary.length]);
 Object.assign(lock.packages.pillow, {version:p.version, file_name:p.file, sha256:p.sha256, depends:p.depends});
 const py = await loadPyodide({
  indexURL:fileURLToPath(root), packageBaseUrl:fileURLToPath(new URL('packages/', root)),
  lockFileContents:JSON.stringify(lock),
 });
 await py.loadPackage('pillow');
 py.runPython(fs.readFileSync(new URL('../scripts/verify-imagemath.py', import.meta.url), 'utf8'));
});
