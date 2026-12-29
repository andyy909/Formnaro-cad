#!/usr/bin/env node
// Builds a native Linux x64 Formnaro package from this checkout. The Windows
// packaging entry stays untouched; this script assembles the Linux runtime and
// mirrors the current Windows package checks where they apply on Linux.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {packager} from '@electron/packager';
import {zipSync} from 'fflate';
import {copyPortableApp, trimElectronLocales} from './portable-runtime-policy.mjs';
import cadRuntime from '../backend/freecad-runtime.cjs';
const root=process.cwd();
const metadata=JSON.parse(fs.readFileSync('package.json','utf8'));
const lock=JSON.parse(fs.readFileSync('package-lock.json','utf8'));
const revision=process.argv[2]??'r1';
assert.match(revision,/^r\d+$/);
assert.equal(process.platform,'linux','This package step requires Linux.');
assert.equal(process.arch,'x64','This package step requires x64.');
const version=metadata.version;
assert.match(version,/^\d+\.\d+\.\d+$/,'A complete package version is required.');
assert.equal(lock.version,version,'package-lock.json version differs from package.json.');
assert.equal(lock.packages?.['']?.version,version,'package-lock.json root package version differs from package.json.');
const buildNumber=Number(revision.slice(1));
const buildLabel='Linux Build '+buildNumber;
const name='Formnaro-v'+version+'-'+revision+'-Linux';
const buildRoot=path.resolve(process.env.FORMNARO_LINUX_BUILD_ROOT??'work/linux-build');
const temp=path.join(buildRoot,name);
const proof=path.join(temp,'proof');
const stage=path.join(temp,'stage');
const out=path.resolve(process.env.FORMNARO_LINUX_OUTPUT_ROOT??'output');
const final=path.join(out,name);
const archive=path.join(out,name+'-x64.tar.gz');
const runtime=path.join(final,'Formnaro-linux-x64');
const sourceRuntime=path.resolve('freecad-runtime/linux');
const converterLinux=path.resolve('converter/runtime-v010-linux');
const converterExecutable=path.join(converterLinux,'Formnaro-Konverter');
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run=(label,exe,args,options={})=>{
 const result=spawnSync(exe,args,{stdio:'inherit',...options});
 assert.equal(result.status,0,label+' failed');
};
assert(fs.existsSync(path.join(sourceRuntime,'manifest.json')),'Linux CAD runtime missing; run node scripts/setup-freecad-runtime-linux.mjs first.');
assert(fs.existsSync(converterExecutable),'Linux converter runtime missing; build converter/runtime-v010-linux first.');
assert(fs.existsSync(path.join(converterLinux,'provenance.json')),'Linux converter provenance missing.');
assert(!fs.existsSync(temp)&&!fs.existsSync(final)&&!fs.existsSync(archive),'Build or output directory already exists; choose another revision.');
fs.mkdirSync(proof,{recursive:true});
fs.mkdirSync(stage,{recursive:true});
fs.mkdirSync(final,{recursive:true});
console.log('Checking the CAD kernel, examples, FreeCAD runtime and converter');
run('CAD kernel verification',process.execPath,['cad-kernel-build/verify-runtime.mjs']);
run('Example verification',process.execPath,['scripts/verify-examples.mjs']);
await cadRuntime.verifyRuntime(sourceRuntime);
run('FreeCAD worker import audit',process.env.PYTHON??'python3',['-B','scripts/audit-freecad-imports.py','--root',root,'--output',path.join(proof,'freecad-imports.json')]);
const converterProvenance=JSON.parse(fs.readFileSync(path.join(converterLinux,'provenance.json'),'utf8'));
assert.equal(converterProvenance.engine,'0.10.0','Unexpected Linux converter engine.');
assert.equal(converterProvenance.bridgeProtocol,2,'Unexpected Linux converter bridge protocol.');
assert.equal(converterProvenance.headlessExeSha256,hash(converterExecutable),'Linux converter executable differs from its provenance.');
assert(fs.existsSync(path.join(converterLinux,'source-build.json')),'Linux converter source-build manifest missing; rebuild with scripts/setup-converter-runtime-linux.py.');
{
 const {verifySourceConverterLinux}=await import('./converter-build-manifest-linux.mjs');
 verifySourceConverterLinux(root,converterLinux);
}
console.log('Building renderer');
const versionFile=path.join(root,'src','version.js');
const versionSource=fs.readFileSync(versionFile);
fs.writeFileSync(versionFile,`export const FORMNARO_VERSION = ${JSON.stringify(version)};\nexport const FORMNARO_BUILD_LABEL = ${JSON.stringify(buildLabel)};\n`);
let build;
try{
 build=spawnSync(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'build','--base','./','--configLoader','runner'],{stdio:'inherit'});
}finally{
 fs.writeFileSync(versionFile,versionSource);
}
assert.equal(build.status,0,'Vite build failed');
copyPortableApp(root,stage);
const license=path.join(stage,'licenses/cad-kernel');
fs.mkdirSync(license,{recursive:true});
for(const entry of ['licenses','README.md','integrity.json','upstream-lock.json','system-license-lock.json','build-inputs.json','formnaro_cad.provenance.json','formnaro_cad.build-manifest.json']){
 fs.cpSync(path.join('cad-kernel-build/runtime',entry),path.join(license,entry),{recursive:true});
}
// The Linux package has no Windows launcher. Keep the portable data folders next
// to the executable exactly like the Windows portable package.
const omittedWorkbenches=new Set(['BIM','Fem','CAM','Idf','OpenSCAD','Robot','ReverseEngineering','Inspection','AddonManager','Test','Tux','Plot']);
const omittedPython=new Set(['OCC','vtkmodules','ifcopenshell','pandas','scipy','sympy','mpmath','matplotlib','mpl_toolkits','debugpy','pip','clang','pygccxml','pybind11','pybind11_global','kiwisolver','contourpy']);
function excluded(file){
 const n=file.replaceAll('\\','/');
 if(n==='sources'||n.startsWith('sources/'))return true;
 if(n==='manifest.json'||n==='SOURCE-NOTICE.txt')return true;
 // These two upstream symlinks point at a linker that the AppImage does not
 // ship. They are build tools, not part of the FreeCAD/Python runtime.
 if(n==='usr/compiler_compat/ld'||n==='usr/x86_64-conda-linux-gnu/bin/ld')return true;
 if(n.startsWith('usr/Mod/')&&omittedWorkbenches.has(n.split('/')[2]))return true;
 if(n.startsWith('usr/lib/python3.11/site-packages/')&&omittedPython.has(n.split('/')[4]))return true;
 if(n.startsWith('usr/include/')||n.startsWith('usr/lib/cmake/')||n.startsWith('usr/lib/pkgconfig/')||n.startsWith('usr/share/man/'))return true;
 if(n.startsWith('usr/lib/python3.11/')&&['test','tests','idlelib','ensurepip','lib2to3','distutils'].includes(n.split('/')[3]))return true;
 if(/\.(?:a|la|prl|pyo)$/.test(n))return true;
 return false;
}
function copyRuntime(from,to){
 const rows=[];
 function walk(dir,prefix=''){
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
   const file=prefix+entry.name,absolute=path.join(dir,entry.name);
   if(excluded(file))continue;
   if(entry.isSymbolicLink()){
    const link=fs.readlinkSync(absolute);
    const target=path.join(to,file),parent=path.dirname(target);
    fs.mkdirSync(parent,{recursive:true});
    fs.symlinkSync(link,target);
    rows.push({file,link});
   }else if(entry.isDirectory()){
    fs.mkdirSync(path.join(to,file),{recursive:true});
    walk(absolute,file+'/');
   }else if(entry.isFile()){
    const target=path.join(to,file),parent=path.dirname(target),bytes=fs.readFileSync(absolute),mode=fs.statSync(absolute).mode&0o777;
    fs.mkdirSync(parent,{recursive:true});
    fs.writeFileSync(target,bytes,{mode});
    rows.push({file,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});
   }
  }
 }
 walk(from);
 return rows.sort((a,b)=>a.file.localeCompare(b.file,'en'));
}
console.log('Copying and trimming the Linux CAD runtime');
const portableCAD=path.join(temp,'freecad');
const rows=copyRuntime(sourceRuntime,portableCAD);
const original=JSON.parse(fs.readFileSync(path.join(sourceRuntime,'manifest.json')));
fs.writeFileSync(path.join(portableCAD,'SOURCE-NOTICE.txt'),`Formnaro integrated CAD runtime: FreeCAD ${original.version}, official Linux x86_64 AppImage / Python ${original.python}.
Runtime file contents are unchanged; developer/build files and unused workbenches are omitted.
FreeCAD is a separate executable and retains its upstream licenses.
Licenses: usr/share/doc, usr/share/licenses and Python package notices.
Corresponding FreeCAD source is supplied separately next to this package.
Upstream source: ${original.source.url}
Source SHA256: ${original.source.sha256}
`);
const portableManifest={...original,scope:'Portable runtime; build metadata and unused workbenches omitted. Corresponding source supplied separately.',files:rows};
fs.writeFileSync(path.join(portableCAD,'manifest.json'),JSON.stringify(portableManifest,null,2));
fs.mkdirSync(path.join(stage,'backend'),{recursive:true});
fs.writeFileSync(path.join(stage,'backend/freecad-runtime-pin.json'),JSON.stringify({sha256:hash(path.join(portableCAD,'manifest.json'))}));
// Corresponding source stays a separate archive as required by FreeCAD's license.
const sourceDir=path.join(sourceRuntime,'sources');
const sourceFile=fs.readdirSync(sourceDir).find(file=>file.endsWith('.tar.gz'));
assert(sourceFile,'FreeCAD source archive missing');
const sourceInput=path.join(sourceDir,sourceFile);
assert.equal(hash(sourceInput),original.source.sha256,'FreeCAD source archive differs from the runtime manifest.');
const sourceNotice=fs.readFileSync(path.join(portableCAD,'SOURCE-NOTICE.txt'));
const sourceZip=path.join(final,'Formnaro-FreeCAD-Quellen-'+original.version+'-Linux.zip');
fs.writeFileSync(sourceZip,zipSync({
 ['sources/'+sourceFile]:[new Uint8Array(fs.readFileSync(sourceInput)),{level:0}],
 ['SOURCE-NOTICE.txt']:[new Uint8Array(sourceNotice),{level:0}],
},{level:0}));
console.log('Packaging Electron for linux-x64');
const [runtimeDir]=await packager({
 tmpdir:temp,dir:stage,name:'Formnaro',platform:'linux',arch:'x64',out,
 asar:true,prune:false,overwrite:false,electronVersion:metadata.devDependencies.electron,
 appVersion:version,appCopyright:'Copyright (c) 2026 '+metadata.author,
 icon:path.join(stage,'dist','formnaro-icon.png'),executableName:'Formnaro',
});
const trimmedLocales=trimElectronLocales(runtimeDir);
// Move Electron's output into the final portable folder so data folders and the
// runtime stay next to the executable.
fs.rmSync(runtime,{recursive:true,force:true});
fs.renameSync(runtimeDir,runtime);
fs.cpSync(portableCAD,path.join(runtime,'resources','freecad'),{recursive:true,verbatimSymlinks:true});
const converterTarget=path.join(runtime,'resources','converter');
fs.cpSync(fs.realpathSync(converterLinux),converterTarget,{recursive:true,verbatimSymlinks:true});
if(!fs.existsSync(path.join(converterTarget,'examples'))||!fs.readdirSync(path.join(converterTarget,'examples')).some(file=>file.endsWith('.stl'))){
 fs.cpSync(path.join(root,'converter/examples'),path.join(converterTarget,'examples'),{recursive:true});
}
assert(fs.existsSync(path.join(converterTarget,'Formnaro-Konverter')),'Converter missing from the Linux runtime.');
assert((fs.statSync(path.join(converterTarget,'Formnaro-Konverter')).mode&0o111)!==0,'Converter is not executable.');
assert(fs.existsSync(path.join(converterTarget,'Lizenzen'))&&fs.readdirSync(path.join(converterTarget,'Lizenzen')).length>0,'Converter licenses missing.');
assert(fs.existsSync(path.join(converterTarget,'examples'))&&fs.readdirSync(path.join(converterTarget,'examples')).some(name=>name.endsWith('.stl')),'Converter examples missing.');
await cadRuntime.verifyRuntime(path.join(runtime,'resources','freecad'));
for(const entry of ['LICENSE.txt','LIES-MICH.txt','THIRD-PARTY-LICENSES.txt','ai','docs']){
 fs.cpSync(path.join(stage,entry),path.join(runtime,entry),{recursive:true});
}
for(const directory of ['Daten','Projekte','Layouts','Daten/KI-Modelle','Daten/Eigene Modelle'])fs.mkdirSync(path.join(runtime,directory),{recursive:true});
fs.cpSync(path.join(root,'packaging/examples'),path.join(runtime,'Projekte/Beispiele'),{recursive:true});
fs.writeFileSync(path.join(runtime,'Formnaro starten.sh'),'#!/bin/sh\ncd "$(dirname "$0")"\nexec ./Formnaro "$@"\n',{mode:0o755});
fs.writeFileSync(path.join(runtime,'Formnaro.desktop'),`[Desktop Entry]\nType=Application\nName=Formnaro\nComment=Lokale 3D-Werkstatt\nExec=Formnaro\nIcon=formnaro\nCategories=Graphics;Engineering;\nTerminal=false\n`);
fs.copyFileSync(path.join(stage,'dist','formnaro-icon.png'),path.join(runtime,'formnaro.png'));
fs.writeFileSync(path.join(final,'LIES-MICH-LINUX.txt'),`Formnaro ${version} · ${buildLabel} – native Linux-Ausgabe (x86_64)

Start: Formnaro-linux-x64/Formnaro  (oder "Formnaro starten.sh")
Kein Wine, keine Windows-EXE. Electron und FreeCAD laufen nativ.

Enthalten: integrierte FreeCAD-${original.version}-Laufzeit (AppImage-Inhalt),
CAD-WASM-Kern, Beispiele und Projekte, der native Linux-STL-Konverter.

3D-Druck: OrcaSlicer wird bei Bedarf portabel eingerichtet. Dafür werden die
Systembibliotheken WebKitGTK 4.1 und OpenGL benötigt. Unter Debian 13:
  sudo apt install libwebkit2gtk-4.1-0 libopengl0
JavaScriptCoreGTK wird von APT als Abhängigkeit installiert. Fehlt eine
Bibliothek, zeigt Formnaro die Paketnamen an. Nach der portablen Einrichtung
OrcaSlicer öffnen, den Einrichtungsassistenten mit Drucker und Filament
abschließen und in Formnaro „Profile neu laden“ wählen. Die Profile bleiben im
portablen Ordner tools/orca-slicer/data_dir erhalten.

Eigene Daten liegen portabel in Daten/ und Projekte/. Die
FreeCAD-Quellen liegen als separates ZIP daneben. Die SHA-256-Prüfsumme des
portablen Archivs steht in der gleichnamigen .sha256-Datei neben dem Archiv.
`);
const examplesManifest=JSON.parse(fs.readFileSync('packaging/examples/manifest.json','utf8'));
const report={
 ok:true,version,revision,buildLabel,platform:process.platform,arch:process.arch,node:process.version,
 electron:metadata.devDependencies.electron,freecadVersion:original.version,freecadArchiveSha256:original.archive.sha256,
 freecadSourceSha256:original.source.sha256,executable:path.join(runtime,'Formnaro'),runtimeFiles:rows.length,
 runtimeLinks:rows.filter(row=>row.link!==undefined).length,converter:true,converterIncluded:true,
 converterVersion:converterProvenance.engine,converterBridgeProtocol:converterProvenance.bridgeProtocol,
 converterExecutableSha256:hash(path.join(converterTarget,'Formnaro-Konverter')),
 examples:examplesManifest.examples.map(({id,file,bytes,sha256})=>({id,file,bytes,sha256})),
 source:path.basename(sourceZip),archive:path.basename(archive),
 checks:{cadKernel:true,examples:true,freecadRuntime:true,freecadImports:true,converter:true,localesTrimmed:trimmedLocales.removed.length},
 startedAt:new Date().toISOString(),
};
fs.writeFileSync(path.join(final,'BUILD-LINUX.json'),JSON.stringify(report,null,2));
const checksumFiles=[
 [hash(path.join(runtime,'Formnaro')),'Formnaro-linux-x64/Formnaro'],
 [hash(path.join(runtime,'resources','app.asar')),'Formnaro-linux-x64/resources/app.asar'],
 [hash(path.join(runtime,'resources','freecad','manifest.json')),'Formnaro-linux-x64/resources/freecad/manifest.json'],
 [hash(path.join(runtime,'resources','converter','Formnaro-Konverter')),'Formnaro-linux-x64/resources/converter/Formnaro-Konverter'],
 [hash(path.join(runtime,'resources','converter','provenance.json')),'Formnaro-linux-x64/resources/converter/provenance.json'],
 [hash(sourceZip),path.basename(sourceZip)],
 [hash(path.join(final,'LIES-MICH-LINUX.txt')),'LIES-MICH-LINUX.txt'],
 [hash(path.join(final,'BUILD-LINUX.json')),'BUILD-LINUX.json'],
];
fs.writeFileSync(path.join(final,'SHA256SUMS.txt'),checksumFiles.map(([sha,file])=>sha+'  '+file).join('\n')+'\n');
console.log('Creating portable archive '+report.archive);
const packed=spawnSync('tar',['-czf',archive,'-C',out,name],{stdio:'inherit'});
assert.equal(packed.status,0,'tar failed');
const archiveSha256=hash(archive),archiveBytes=fs.statSync(archive).size;
fs.writeFileSync(archive+'.sha256',`${archiveSha256}  ${path.basename(archive)}\n`);
const archiveReport={...report,archiveBytes,archiveSha256};
fs.writeFileSync(path.join(out,name+'-x64.BUILD.json'),JSON.stringify(archiveReport,null,2));
console.log(JSON.stringify(archiveReport,null,2));
