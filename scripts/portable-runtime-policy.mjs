import {zipSync} from 'fflate';
import {verifySourceConverter} from './converter-build-manifest.mjs';
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {execFileSync} from 'node:child_process';
const profile=JSON.parse(fs.readFileSync(new URL('./portable-freecad-profile.json',import.meta.url),'utf8'));
const nativeExclusions=new Map(profile.nativeExclusions.map(row=>[row.file.toLowerCase(),row]));
for(const name of ['bin/freecad.exe','bin/freecadcmd.exe','bin/python.exe','bin/freecad.pyd','bin/python3.dll','bin/python311.dll','bin/opengl32sw.dll','lib/part.pyd','lib/sketcher.pyd','lib/mesh.pyd','lib/meshpart.pyd','lib/import.pyd','lib/surface.pyd','formnaro-container.exe'])if(nativeExclusions.has(name))throw Error('Core runtime cannot be excluded: '+name);
const omittedPythonPackages=new Set(profile.omittedPythonPackages.map(n=>n.toLowerCase()));

// Workbench exclusions follow the checked Formnaro worker imports and supported
// dynamic module catalogue. Core DLLs and Python dependencies remain intact.
export const omittedWorkbenches=new Set(['BIM','Fem','CAM','Idf','OpenSCAD','Robot','ReverseEngineering','Inspection','AddonManager','Test','Tux',...profile.extraOmittedWorkbenches]);
const qtTools=new Set('androiddeployqt androiddeployqt6 androidtestrunner designer dumpcpp dumpdoc idc lconvert linguist lrelease lupdate pixeltool qdbuscpp2xml qdbusviewer qdbusxml2cpp qdistancefieldgenerator qdoc qmake qmake6 qmldom qmleasing qmlformat qmllint qmlls qmlplugindump qmlpreview qmlprofiler qmltc qmltestrunner qmltime qtdiag qtdiag6 qtpaths qtpaths6 qtplugininfo testcon windeployqt windeployqt6 svgtoqml'.split(' ').map(n=>n+'.exe'));
export function cadExclusion(file){
 const n=file.replaceAll('\\','/');
 if(nativeExclusions.has(n.toLowerCase()))return 'audited-unused-native-component';
 if(n.startsWith('bin/Lib/site-packages/')&&omittedPythonPackages.has(n.split('/')[3].toLowerCase()))return 'unused-python-package';
 if(n.startsWith('lib/vtk-9.3/'))return 'unused-vtk-wrapper-build-data';
 if(n.endsWith('.pyi'))return 'development-type-stubs';
 if(/^lib\/(?:Fem|FemGui|Path|PathGui|Robot|RobotGui|ReverseEngineering|ReverseEngineeringGui|Inspection|InspectionGui)\.pyd$/.test(n))return 'unused-workbench';
 if(n.startsWith('Mod/')&&omittedWorkbenches.has(n.split('/')[1]))return 'unused-workbench';
 if(n==='bin/Lib/test'||n.startsWith('bin/Lib/test/')||n.split('/').some(part=>['test','tests','idle_test','TDTest'].includes(part)||/^[A-Za-z]+Tests$/i.test(part)))return 'upstream-test-data';
 if(/^Mod\/[^/]+\/Test[^/]*\.py$/.test(n))return 'upstream-test-data';
 if(n.startsWith('data/examples/'))return 'upstream-example-data';
 if(n.startsWith('sources/'))return 'separate-source-archive';
 if(n.endsWith('.pdb'))return 'debug-symbols';
 if(/^(?:include\/|lib\/(?:cmake|pkgconfig)\/|lib\/qt6\/(?:mkspecs|metatypes|modules)\/)/.test(n))return 'build-metadata';
 if(/^lib\/[^/]+\.(?:a|lib|prl)$/.test(n))return 'linker-input';
 if(n.startsWith('lib/qt6/bin/')&&(qtTools.has(path.posix.basename(n))||n.endsWith('.bat')))return 'qt-development-tool';
 // Keep rcc/uic and all Qt DLLs/plugins for runtime Python/GUI loading.
 if(/^lib\/qt6\/(?:cmake_automoc_parser|lprodump|lrelease-pro|lupdate-pro|moc|qlalr|qmlaotstats|qmljsrootgen|qmltyperegistrar|qtattributionsscanner|qvkgen|syncqt|tracegen|tracepointgen)\.exe$/.test(n))return 'qt-development-tool';
 return null;
}
export function sourceAssetNotice(manifest){return `Formnaro integrated CAD runtime: FreeCAD ${manifest.version}, Windows x64 / Python ${manifest.python}.\nDeveloper tools, build metadata and debug symbols are omitted.\nFormnaro replaces Pillow 12.0.0 _imagingmath and updates RECORD for CVE-2026-137940.\nPatch: https://github.com/python-pillow/Pillow/commit/f1d7ae17507a9131ee5f7599dd045a6ef4d40e08\nBuild instructions: python-runtime/security-pillow/README.md in the Formnaro source package.\nFreeCAD is a separate executable and retains its upstream licenses.\nLicenses: doc/LICENSE.html, doc/ThirdPartyLibraries.html, share/doc and Python package notices.\nCorresponding FreeCAD source and Formnaro launcher source are supplied separately in Formnaro-FreeCAD-Quellen-${manifest.version}.zip alongside this portable package.\nUpstream source archive: ${manifest.source.url}\nSource SHA256: ${manifest.source.sha256}\nDependency package/build versions: packages.txt; recipes: https://github.com/conda-forge/feedstocks\nBundle build: https://github.com/FreeCAD/FreeCAD-Bundle\nNo FreeCAD or Python installation is required on the user's computer.\n`;}
// Apply the backport only to the portable output, after verifying the upstream inputs.
const site = 'bin/Lib/site-packages/';
const extension = '_imagingmath.cp311-win_amd64.pyd';
const imageMath = site + 'PIL/' + extension;
const record = site + 'pillow-12.0.0.dist-info/RECORD';
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function pillowReplacements() {
 const binary = fs.readFileSync(new URL('../python-runtime/security-pillow/' + extension, import.meta.url));
 const digest = sha256(binary);
 if (digest !== '5f92bf413b9b8b01c698cb7dcb36ed7206e931314630e9407f4613be069ca845')
  throw Error('Unexpected Pillow security build');
 const row = 'PIL/' + extension + ',sha256=';
 return new Map([
  [imageMath, {input:'86ca9921887add1b42fb2d13f1dacf88ac8f63267f2086f79181e358b0697156', apply:()=>binary}],
  [record, {
   input:'eaf9158329b720c3c5d11ee3f5d241d5692b42264e2b3260f7a1a276534916f6',
   apply:bytes=>Buffer.from(bytes.toString().replace(
    row + 'hsqZIYh63RtC-y0T8drPiKyPYyZ_IIb3kYHjWLBpcVY,25088',
    row + Buffer.from(digest,'hex').toString('base64url') + ',' + binary.length)),
  }],
 ]);
}

export function copyPortableCAD(from,to){
 if(fs.existsSync(to))throw Error('CAD output must be a new directory.');
 const original=JSON.parse(fs.readFileSync(path.join(from,'manifest.json'))),removed=[],files=[];
 const replacements=pillowReplacements();
 for(const row of original.files){
  if(typeof row.file!=='string'||row.file.split('/').some(part=>!part||part==='.'||part==='..'||/[\\:\0]/.test(part)))throw Error('Unsafe CAD manifest path');
  const nativeRule=nativeExclusions.get(row.file.toLowerCase());if(nativeRule&&nativeRule.sha256!==row.sha256)throw Error('Native exclusion needs a new dependency audit: '+row.file);
  const pySource=row.file.replace(/\/__pycache__\/([^/]+)\.cpython-[^.]+(?:\.opt-\d+)?\.pyc$/, '/$1.py').replace(/\.pyc$/,'.py');
  const reason=row.file.endsWith('.pyc')&&pySource!==row.file&&fs.existsSync(path.join(from,pySource))?'python-bytecode-cache':cadExclusion(row.file);if(reason){removed.push({...row,reason});continue;}
  const input=path.join(from,row.file),output=path.join(to,row.file);fs.mkdirSync(path.dirname(output),{recursive:true});
  let bytes=row.file==='SOURCE-NOTICE.txt'?Buffer.from(sourceAssetNotice(original)):fs.readFileSync(input);
  if(row.file!=='SOURCE-NOTICE.txt'&&(bytes.length!==row.size||sha256(bytes)!==row.sha256))throw Error('CAD input damaged: '+row.file);
  const replacement=replacements.get(row.file);
  if(replacement){
   if(row.sha256!==replacement.input)throw Error('Review changed FreeCAD Pillow input: '+row.file);
   bytes=replacement.apply(bytes);
   replacements.delete(row.file);
  }else if(/\/_imagingmath.*\.pyd$/i.test(row.file))throw Error('Unexpected extra ImageMath extension: '+row.file);
  fs.writeFileSync(output,bytes);files.push({file:row.file,size:bytes.length,sha256:sha256(bytes)});
 }
 if(replacements.size)throw Error('Missing FreeCAD Pillow inputs: '+[...replacements.keys()].join(', '));
 const manifest={...original,scope:'Portable runtime with Pillow ImageMath fix f1d7ae1; developer tools, build metadata and debug symbols omitted. Corresponding source supplied separately.',files};
 fs.writeFileSync(path.join(to,'manifest.json'),JSON.stringify(manifest,null,2));
 return {files:files.length,removedFiles:removed.length,savedBytes:removed.reduce((a,r)=>a+r.size,0),removed};
}
// The Advanced Lab drawing oracle imports plain modules in Electron's main process.
// This runtime closure follows the transitive imports of cad-drawing-data
// (cad-part-properties -> mesh-appearance) and stays separate from the frozen pins.
export const benchmarkDrawingRuntimeSources=['cad-drawing-data','cad-drawing-measure','cad-geometry-digest','cad-geometry-ref','cad-part-properties','mesh-appearance'];
export function copyBenchmarkSources(source,stage){
 const required=new Map();
 for(const suite of ['benchmark-core-v1.json','benchmark-advanced-v2.json','benchmark-guided-v1.json']){
  for(const entry of JSON.parse(fs.readFileSync(path.join(source,'ai',suite),'utf8')).dependencies){
   if(!entry.path.startsWith('src/'))continue;
   if(!/^src\/[\w-]+\.js$/.test(entry.path)||!/^[a-f0-9]{64}$/.test(entry.sha256))throw Error('Invalid benchmark source pin: '+entry.path);
   if(required.has(entry.path)&&required.get(entry.path)!==entry.sha256)throw Error('Conflicting benchmark source pin: '+entry.path);
   required.set(entry.path,entry.sha256);
  }
 }
 const checked=[...required].map(([file,sha256])=>{
  const bytes=fs.readFileSync(path.join(source,file));
  if(createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Benchmark source changed: '+file);
  return {file,bytes};
 });
 if(fs.existsSync(path.join(source,'backend','ai-benchmark-advanced-evaluate.cjs'))) for(const name of benchmarkDrawingRuntimeSources){
  const file='src/'+name+'.js';
  if(!required.has(file))checked.push({file,bytes:fs.readFileSync(path.join(source,file))});
 }
 for(const {file,bytes} of checked){const target=path.join(stage,file);fs.mkdirSync(path.dirname(target),{recursive:true});fs.writeFileSync(target,bytes);}
 return checked.map(({file})=>file);
}
export function copyPortableApp(source,stage){
 const aiManifest='packaging/ai-modules/modules.json';
 if(fs.existsSync(path.join(source,aiManifest))){
  fs.mkdirSync(path.join(stage,'packaging/ai-modules'),{recursive:true});
  fs.copyFileSync(path.join(source,aiManifest),path.join(stage,aiManifest));
 }
 const exampleManifest='packaging/examples/manifest.json';
 if(fs.existsSync(path.join(source,exampleManifest))){
  fs.mkdirSync(path.join(stage,'packaging/examples'),{recursive:true});
  fs.copyFileSync(path.join(source,exampleManifest),path.join(stage,exampleManifest));
 }
 const docs=new Set(['Formnaro-CAD-Handbuch-DE.txt']);
 for(const n of ['backend','ai','licenses','dist','electron.cjs','preload.cjs','package.json','LICENSE.txt','LIES-MICH.txt','THIRD-PARTY-LICENSES.txt'])fs.cpSync(path.join(source,n),path.join(stage,n),{recursive:true,filter:file=>{
  const name=path.basename(file);
  // Local Python imports must never leak bytecode caches into the archive.
  if(name==='__pycache__'||/\.py[co]$/.test(name))return false;
  // The web build fetches bundled examples. Desktop reads the checked templates in Projekte/Beispiele.
  if(n==='dist'&&file.endsWith('.fnpack'))return false;
  return n!=='backend'||!(/verification|fixture|^all-functions|^\./.test(name)||file.endsWith('.cs'));
 }});
 for(const n of docs){const input=path.join(source,'docs',n);if(fs.existsSync(input)){fs.mkdirSync(path.join(stage,'docs'),{recursive:true});fs.copyFileSync(input,path.join(stage,'docs',n));}}
 copyBenchmarkSources(source,stage);
 // Both the Electron main process and the renderer check the same CAD parameter schema.
 if(fs.existsSync(path.join(stage,'backend','practice-ui-policy.cjs'))){
  fs.mkdirSync(path.join(stage,'src'),{recursive:true});
  fs.copyFileSync(path.join(source,'src','parameters.js'),path.join(stage,'src','parameters.js'));
 }
 // The lab ZIP export runs in Electron's main process, outside the renderer bundle.
 const require=createRequire(import.meta.url);
 const fflate=path.dirname(require.resolve('fflate/package.json'));
 const packaged=path.join(stage,'node_modules','fflate');
 for(const file of ['package.json','LICENSE',path.relative(fflate,require.resolve('fflate'))]){
  const target=path.join(packaged,file);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.copyFileSync(path.join(fflate,file),target);
 }
 // Pairing generates its QR code in the Electron main process.
 if(fs.existsSync(path.join(stage,'backend','tablet-transfer.cjs'))){
  const entry=require.resolve('qrcode-generator');
  const moduleRoot=path.dirname(path.dirname(entry));
  const target=path.join(stage,'node_modules','qrcode-generator');
  fs.mkdirSync(path.join(target,'dist'),{recursive:true});
  fs.copyFileSync(path.join(moduleRoot,'package.json'),path.join(target,'package.json'));
  fs.copyFileSync(entry,path.join(target,'dist','qrcode.js'));
  execFileSync(process.execPath,[path.join(source,'scripts','build-tablet-runtime.mjs'),stage],
   {stdio:'inherit',windowsHide:true});
 }
 // The public bridge client and acceptance/build scripts stay in the source repository.
}
export function writeCADSourceAsset(from,directory){
 const manifest=JSON.parse(fs.readFileSync(path.join(from,'manifest.json'))),entries={};
 if(!manifest.files.some(row=>row.file.startsWith('sources/')&&row.file.endsWith('.tar.gz')))throw Error('A complete FreeCAD source input is required to create the corresponding source archive');
 for(const row of manifest.files.filter(r=>r.file.startsWith('sources/'))){const bytes=fs.readFileSync(path.join(from,row.file));if(createHash('sha256').update(bytes).digest('hex')!==row.sha256)throw Error('CAD source damaged');entries[row.file]=[new Uint8Array(bytes),{level:0}];}
 entries['SOURCE-NOTICE.txt']=new TextEncoder().encode(sourceAssetNotice(manifest));
 fs.mkdirSync(directory,{recursive:true});const file=path.join(directory,`Formnaro-FreeCAD-Quellen-${manifest.version}.zip`);fs.writeFileSync(file,zipSync(entries,{level:0}));return file;
}

export function converterRuntime(root){
 const provenance=JSON.parse(fs.readFileSync(path.join(root,'converter/provenance.json'),'utf8'));
 if(!/^runtime-v010(?:-[a-z0-9]+)*$/.test(provenance.runtimeDirectory))throw Error('Invalid converter runtime directory');
 const directory=path.join(root,'converter',provenance.runtimeDirectory),exe=path.join(directory,'Formnaro-Konverter.exe');
 if(!fs.existsSync(exe))throw Error('Converter runtime is missing. Run npm run setup:converter-runtime.');
 if(fs.existsSync(path.join(directory,'source-build.json')))verifySourceConverter(root,directory);
 else if(createHash('sha256').update(fs.readFileSync(exe)).digest('hex')!==provenance.headlessExeSha256)throw Error('Converter executable differs from its provenance');
 return directory;
}

export function trimElectronLocales(runtime){
 const directory=path.join(runtime,'locales'),keep=new Set(['de.pak','en-US.pak','en-GB.pak']);
 // Only a newly assembled runtime may call this helper. Never recurse through
 // links or apply a name-based deletion to a user-selected directory.
 const executable=['Formnaro.exe','Formnaro'].some(name=>fs.existsSync(path.join(runtime,name)));
 if(!executable||!fs.existsSync(path.join(runtime,'resources/app.asar'))||fs.lstatSync(directory).isSymbolicLink()||path.dirname(fs.realpathSync(directory))!==fs.realpathSync(runtime))throw Error('Expected a freshly packaged Electron runtime');
 for(const name of ['de.pak','en-US.pak'])if(!fs.existsSync(path.join(directory,name)))throw Error('Required Electron locale missing: '+name);
 const removed=[];
 for(const entry of fs.readdirSync(directory,{withFileTypes:true})){
  if(!entry.isFile()||! /^[A-Za-z0-9-]+\.pak$/.test(entry.name)||keep.has(entry.name))continue;
  const file=path.join(directory,entry.name);removed.push({file:entry.name,bytes:fs.statSync(file).size});fs.unlinkSync(file);
 }
 return {kept:[...keep].filter(name=>fs.existsSync(path.join(directory,name))),removed,savedBytes:removed.reduce((sum,row)=>sum+row.bytes,0)};
}
