import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const manifestName='source-build.json';
const exeName='Formnaro-Konverter';
const inputPaths=[
 'converter/Formnaro-Konverter-linux.spec','converter/bridge.py','converter/pyproject.toml',
 'converter/uv.lock','converter/examples/quader-mit-drei-radien.stl',
 'licenses/OCCT-LICENSE_LGPL_21.txt','licenses/OCCT-Exception.txt',
 'scripts/setup-converter-runtime-linux.py','scripts/converter-build-manifest-linux.mjs',
];

function listFiles(root,prefix=''){
 return fs.readdirSync(path.join(root,prefix),{withFileTypes:true}).flatMap(entry=>{
  const relative=prefix+entry.name;
  if(entry.isDirectory())return listFiles(root,relative+'/');
  assert(entry.isFile(),'Unexpected file type in converter build: '+relative);
  return [relative];
 });
}
function inventory(root,files){
 return Object.fromEntries(files.sort().map(file=>{
  const filename=path.join(root,file);
  assert(fs.lstatSync(filename).isFile(),'Invalid converter build input: '+file);
  return [file,createHash('sha256').update(fs.readFileSync(filename)).digest('hex')];
 }));
}
function buildInputs(root){
 const modules=['converter/stlstep/','converter/headless-vtk/']
  .flatMap(prefix=>listFiles(root,prefix).filter(file=>file.endsWith('.py')));
 return inventory(root,[...inputPaths,...modules]);
}
function runtimeInventory(directory,prefix=''){
 const entries={};
 for(const entry of fs.readdirSync(path.join(directory,prefix),{withFileTypes:true})){
  const relative=prefix+entry.name;
  if(entry.isSymbolicLink()){
   entries[relative]={link:fs.readlinkSync(path.join(directory,relative))};
  }else if(entry.isDirectory()){
   Object.assign(entries,runtimeInventory(directory,relative+'/'));
  }else{
   assert(entry.isFile(),'Unexpected file type in converter runtime: '+relative);
   entries[relative]=createHash('sha256').update(fs.readFileSync(path.join(directory,relative))).digest('hex');
  }
 }
 return entries;
}
function runtimeFiles(directory){
 const entries=runtimeInventory(directory);
 delete entries[manifestName];
 const files=Object.fromEntries(Object.entries(entries).sort(([a],[b])=>a.localeCompare(b,'en')));
 for(const file of [exeName,'_internal/libpython3.13.so.1.0','Lizenzen/Python313-LICENSE.txt','Lizenzen/pakete.json','provenance.json']){
  assert(files[file],'Missing Linux converter runtime file: '+file);
 }
 return files;
}
export function verifySourceConverterLinux(root,directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(directory,manifestName),'utf8'));
 assert.equal(manifest.schema,1,'Invalid Linux converter build manifest');
 assert.equal(manifest.platform,'linux','Linux converter build manifest requires platform linux');
 assert.deepEqual(buildInputs(root),manifest.inputs,'Converter sources changed. Rebuild the Linux converter runtime.');
 const files=runtimeFiles(directory);
 assert.deepEqual(files,manifest.files,'Converter runtime differs from its build manifest');
 const provenance=JSON.parse(fs.readFileSync(path.join(directory,'provenance.json'),'utf8'));
 assert.equal(provenance.platform,'linux','Linux converter provenance requires platform linux');
 assert.equal(provenance.runtimeDirectory,'runtime-v010-linux','Linux converter provenance requires runtime-v010-linux');
 assert.equal(provenance.headlessExeSha256,files[exeName],'Converter provenance does not match the built executable');
}
function recordSourceConverter(root,directory){
 const inputs=buildInputs(root);
 const previous=JSON.parse(fs.readFileSync(path.join(root,'converter/provenance.json'),'utf8'));
 const engineSourceFiles=Object.entries(inputs)
  .filter(([file])=>file.startsWith('converter/stlstep/'))
  .map(([file,sha256])=>({file:file.slice('converter/'.length),sha256}));
 const exeSha=inventory(directory,[exeName])[exeName];
 const provenance={
  engine:previous.engine,
  origin:'Built from the Formnaro checkout with uv.lock and PyInstaller',
  runtimeDirectory:'runtime-v010-linux',
  platform:'linux',
  headlessExeSha256:exeSha,
  bridgeProtocol:previous.bridgeProtocol,
  bridgeSourceSha256:inputs['converter/bridge.py'],
  engineSourceFiles,
  buildManifest:manifestName,
 };
 fs.writeFileSync(path.join(directory,'provenance.json'),JSON.stringify(provenance,null,2)+'\n',{flag:'wx'});
 const manifest={schema:1,platform:'linux',inputs,files:runtimeFiles(directory)};
 fs.writeFileSync(path.join(directory,manifestName),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
}
if(process.argv[1]&&import.meta.url===pathToFileURL(path.resolve(process.argv[1])).href){
 const [,,directory]=process.argv;
 assert(directory,'Usage: node scripts/converter-build-manifest-linux.mjs <new Linux runtime directory>');
 recordSourceConverter(process.cwd(),path.resolve(directory));
}
