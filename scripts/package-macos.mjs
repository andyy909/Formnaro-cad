#!/usr/bin/env node
// Builds a native, unsigned macOS test package from this checkout. The Windows
// and Linux packaging entries stay untouched; this script assembles the .app
// bundle, the integrated FreeCAD runtime, the optional STL converter and the
// portable source/notice files. Signing and notarisation are separate steps.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {packager} from '@electron/packager';
import {zipSync} from 'fflate';
import {copyPortableApp} from './portable-runtime-policy.mjs';
const root=process.cwd();
const metadata=JSON.parse(fs.readFileSync('package.json','utf8'));
const revision=process.argv[2]??'r1';
assert.match(revision,/^r\d+$/);
assert.equal(process.platform,'darwin','This package step requires macOS.');
const arch=process.env.FORMNARO_MACOS_ARCH??process.arch;
assert(['arm64','x64'].includes(arch),'Formnaro supports macOS arm64 and x64.');
const version=metadata.version;
const buildNumber=Number(revision.slice(1));
const buildLabel='macOS Build '+buildNumber;
const name='Formnaro-v'+version+'-'+revision+'-macOS-'+arch;
const buildRoot=path.resolve(process.env.FORMNARO_MACOS_BUILD_ROOT??'work/macos-build');
const temp=path.join(buildRoot,name);
const stage=path.join(temp,'stage');
const out=path.resolve(process.env.FORMNARO_MACOS_OUTPUT_ROOT??'output');
const final=path.join(out,name);
const archive=path.join(out,name+'.zip');
const sourceRuntime=path.resolve('freecad-runtime/macos');
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run=(command,args,options={})=>{const result=spawnSync(command,args,{stdio:'inherit',...options});assert.equal(result.status,0,command+' failed');return result;};
assert(fs.existsSync(path.join(sourceRuntime,'manifest.json')),'macOS CAD runtime missing; run node scripts/setup-freecad-runtime-macos.mjs first.');
const sourceManifest=JSON.parse(fs.readFileSync(path.join(sourceRuntime,'manifest.json')));
assert.equal(sourceManifest.platform,'macos','CAD runtime manifest is not macOS.');
assert.equal(sourceManifest.arch,arch,'CAD runtime arch '+sourceManifest.arch+' differs from package arch '+arch+'.');
assert(!fs.existsSync(temp)&&!fs.existsSync(final)&&!fs.existsSync(archive),'Build or output directory already exists; choose another revision.');
fs.mkdirSync(stage,{recursive:true});
fs.mkdirSync(final,{recursive:true});
console.log('Building renderer');
const versionFile=path.join(root,'src','version.js');
const versionSource=fs.readFileSync(versionFile);
fs.writeFileSync(versionFile,`export const FORMNARO_VERSION = ${JSON.stringify(version)};\nexport const FORMNARO_BUILD_LABEL = ${JSON.stringify(buildLabel)};\n`);
let build;
try{
 build=spawnSync(process.execPath,[path.join(root,'node_modules/vite/bin/vite.js'),'build','--base','./'],{stdio:'inherit'});
}finally{
 fs.writeFileSync(versionFile,versionSource);
}
assert.equal(build.status,0,'Vite build failed');
copyPortableApp(root,stage);
// macOS uses a user-data folder, so no Daten/Projekte folders are created next
// to the bundle. License files still stay readable next to Formnaro.app.
const appLicenseFiles=['LICENSE.txt','THIRD-PARTY-LICENSES.txt','LIES-MICH.txt'];
for(const file of appLicenseFiles)fs.copyFileSync(path.join(root,file),path.join(final,file));
function createIcon(png,directory){
 const iconset=path.join(directory,'Formnaro.iconset');fs.mkdirSync(iconset,{recursive:true});
 const sizes=[[16,'icon_16x16.png'],[32,'icon_16x16@2x.png'],[32,'icon_32x32.png'],[64,'icon_32x32@2x.png'],[128,'icon_128x128.png'],[256,'icon_128x128@2x.png'],[256,'icon_256x256.png'],[512,'icon_256x256@2x.png'],[512,'icon_512x512.png'],[1024,'icon_512x512@2x.png']];
 for(const [size,file] of sizes)run('sips',['-z',String(size),String(size),png,'--out',path.join(iconset,file)],{stdio:'ignore'});
 const icns=path.join(directory,'Formnaro.icns');
 run('iconutil',['-c','icns',iconset,'-o',icns],{stdio:'ignore'});
 return icns;
}
const icns=createIcon(path.join(stage,'dist','formnaro-icon.png'),temp);
// The portable manifest is regenerated without the corresponding source
// archive, which ships as a separate ZIP. Rows are byte-identical to the
// verified upstream files, so the pinned hash covers the delivered subset.
const runtimeRows=sourceManifest.files.filter(row=>typeof row.file==='string'&&row.file!=='manifest.json'&&row.file!=='sources'&&!row.file.startsWith('sources/'));
const portableManifest={...sourceManifest,scope:'Portable runtime; corresponding source supplied separately.',files:runtimeRows};
const portableManifestBytes=Buffer.from(JSON.stringify(portableManifest,null,2));
const portableManifestSha256=createHash('sha256').update(portableManifestBytes).digest('hex');
fs.mkdirSync(path.join(stage,'backend'),{recursive:true});
fs.writeFileSync(path.join(stage,'backend/freecad-runtime-pin.json'),JSON.stringify({sha256:portableManifestSha256}));
console.log('Packaging Electron for darwin-'+arch);
const [runtimeDir]=await packager({
 tmpdir:temp,dir:stage,name:'Formnaro',platform:'darwin',arch,out,
 asar:true,prune:false,overwrite:false,electronVersion:metadata.devDependencies.electron,
 appVersion:version,appCopyright:'Copyright (c) 2026 '+metadata.author,
 icon:icns,executableName:'Formnaro',appBundleId:'de.formnaro.cad',
 appCategoryType:'public.app-category.graphics-design',
 extendInfo:{NSHumanReadableCopyright:'Copyright (c) 2026 '+metadata.author,LSApplicationCategoryType:'public.app-category.graphics-design'},
});
const app=path.join(final,'Formnaro.app');
fs.renameSync(path.join(runtimeDir,'Formnaro.app'),app);
fs.rmSync(runtimeDir,{recursive:true,force:true});
const contents=path.join(app,'Contents'),resources=path.join(contents,'Resources');
console.log('Copying the FreeCAD runtime without its corresponding source archive');
fs.mkdirSync(path.join(resources,'freecad'),{recursive:true});
run('ditto',[sourceRuntime,path.join(resources,'freecad')]);
fs.rmSync(path.join(resources,'freecad','sources'),{recursive:true,force:true});
fs.writeFileSync(path.join(resources,'freecad','manifest.json'),portableManifestBytes);
assert.equal(hash(path.join(resources,'freecad','manifest.json')),portableManifestSha256,'CAD manifest hash changed during packaging');
const converterMacos=path.join(root,'converter','runtime-v010-macos');
const converterIncluded=fs.existsSync(path.join(converterMacos,'Formnaro-Konverter'));
if(converterIncluded){
 fs.cpSync(converterMacos,path.join(resources,'converter'),{recursive:true,verbatimSymlinks:true});
 fs.cpSync(path.join(root,'converter/examples'),path.join(resources,'converter','examples'),{recursive:true});
}else if(process.env.FORMNARO_REQUIRE_CONVERTER==='1'){
 assert.fail('macOS converter runtime missing; this build requires the STL→STEP converter.');
}else console.warn('macOS converter runtime missing; the STL→STEP feature will report it as unavailable.');
fs.cpSync(path.join(root,'packaging/examples'),path.join(resources,'examples'),{recursive:true});
const sourceDir=path.join(sourceRuntime,'sources');
const sourceFile=fs.readdirSync(sourceDir).find(file=>file.endsWith('.tar.gz'));
assert(sourceFile,'FreeCAD source archive missing');
const sourceNotice=fs.readFileSync(path.join(resources,'freecad','SOURCE-NOTICE.txt'));
const sourceZip=path.join(final,'Formnaro-FreeCAD-Quellen-'+sourceManifest.version+'-macOS.zip');
fs.writeFileSync(sourceZip,zipSync({
 ['sources/'+sourceFile]:[new Uint8Array(fs.readFileSync(path.join(sourceDir,sourceFile))),{level:0}],
 ['SOURCE-NOTICE.txt']:[new Uint8Array(sourceNotice),{level:0}],
},{level:0}));
fs.writeFileSync(path.join(final,'LIES-MICH-MACOS.txt'),`Formnaro ${version} · ${buildLabel} – unsignierter macOS-Testkandidat (${arch})

Start: Formnaro.app doppelklicken. Diese Ausgabe ist nicht signiert und nicht
notarisiert. Beim ersten Start blockiert macOS sie deshalb. Einmalig im
Terminal:
  xattr -dr com.apple.quarantine "Formnaro.app"
Danach Formnaro.app normal öffnen. Alternativ Rechtsklick → Öffnen.
Auf fremden Rechnern kann der Start aus einem read-only verschobenen
Quarantäneordner (App Translocation) scheitern; die App dann nach
/Applications oder in einen eigenen Ordner verschieben.

Enthalten: integrierte FreeCAD-${sourceManifest.version}-Laufzeit (unveränderte
FreeCAD.app), CAD-WASM-Kern, Beispiele und Quellenhinweise.
${converterIncluded?'Der native STL-Konverter für macOS ist enthalten.':'Der separate STL-Konverter ist in dieser Ausgabe nicht enthalten; die STL→STEP-Funktion meldet das beim Aufruf.'}

Eigene Daten liegen unter ~/Library/Application Support/offlinecad (Daten,
Projekte, Layouts). Die FreeCAD-Quellen liegen als separates ZIP daneben.
Die SHA-256-Prüfsumme des ZIP steht in der gleichnamigen .sha256-Datei.
`);
fs.writeFileSync(path.join(final,'NICHT-FREIGEGEBEN.txt'),`Formnaro ${version} – unsignierter macOS-Testkandidat (${buildLabel}, ${arch}).\r\nAusschließlich zur technischen Prüfung; keine signierte Freigabe.\r\n`);
const checksums=[
 [hash(path.join(contents,'MacOS','Formnaro')),'Formnaro.app/Contents/MacOS/Formnaro'],
 [hash(path.join(resources,'app.asar')),'Formnaro.app/Contents/Resources/app.asar'],
 [hash(path.join(resources,'freecad','manifest.json')),'Formnaro.app/Contents/Resources/freecad/manifest.json'],
 ...(converterIncluded?[[hash(path.join(resources,'converter','Formnaro-Konverter')),'Formnaro.app/Contents/Resources/converter/Formnaro-Konverter']]:[]),
 [hash(sourceZip),path.basename(sourceZip)],
];
fs.writeFileSync(path.join(final,'SHA256SUMS.txt'),checksums.map(([sha,file])=>sha+'  '+file).join('\n')+'\n');
const converterVersion=converterIncluded?JSON.parse(fs.readFileSync(path.join(converterMacos,'provenance.json'),'utf8')).engine:null;
const report={
 ok:true,signed:false,notarized:false,version,revision,buildLabel,platform:process.platform,arch,node:process.version,
 electron:metadata.devDependencies.electron,freecadVersion:sourceManifest.version,freecadArchiveSha256:sourceManifest.archive.sha256,
 executable:'Formnaro.app/Contents/MacOS/Formnaro',runtimeFiles:runtimeRows.length,runtimeLinks:runtimeRows.filter(row=>row.link!==undefined).length,
 converter:converterIncluded,converterVersion,source:path.basename(sourceZip),archive:path.basename(archive),
 startedAt:new Date().toISOString(),
};
fs.writeFileSync(path.join(final,'BUILD-MACOS.json'),JSON.stringify(report,null,2));
console.log('Creating portable archive '+path.basename(archive));
run('ditto',['-c','-k','--sequesterRsrc','--keepParent',final,archive]);
const archiveSha256=hash(archive),archiveBytes=fs.statSync(archive).size;
fs.writeFileSync(archive+'.sha256',`${archiveSha256}  ${path.basename(archive)}\n`);
const archiveReport={...report,archiveBytes,archiveSha256};
fs.writeFileSync(path.join(out,name+'.BUILD.json'),JSON.stringify(archiveReport,null,2));
if(process.env.FORMNARO_KEEP_MACOS_STAGE!=='1')fs.rmSync(temp,{recursive:true,force:true});
console.log(JSON.stringify(archiveReport,null,2));
