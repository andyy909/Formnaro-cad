#!/usr/bin/env node
// Verifies an assembled Formnaro macOS package without starting Electron or
// FreeCAD. Checks the bundle layout, the FreeCAD manifest including every
// relative symlink, the bundled converter, examples, notices and checksums.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {unzipSync} from 'fflate';
import {inspectMachO} from './macos-macho-architectures.mjs';

const root=path.resolve(process.argv[2]??'');
if(!process.argv[2])throw Error('Usage: node scripts/verify-macos-package.mjs <package-dir> [--report <file>]');
const reportIndex=process.argv.indexOf('--report');
const reportFile=reportIndex>0?path.resolve(process.argv[reportIndex+1]):null;
const app=path.join(root,'Formnaro.app');
const contents=path.join(app,'Contents');
const resources=path.join(contents,'Resources');
const checks=[],failures=[];
function check(condition,label,detail){if(condition)checks.push(label);else failures.push(detail?label+': '+detail:label);}
const sha=file=>new Promise((resolve,reject)=>{const hash=createHash('sha256'),stream=fs.createReadStream(file);stream.on('error',reject);stream.on('data',chunk=>hash.update(chunk));stream.on('end',()=>resolve(hash.digest('hex')));});
const lstat=file=>{try{return fs.lstatSync(file);}catch{return null;}};
function walk(dir,visit){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isSymbolicLink())visit(file,'link');else if(entry.isDirectory()){visit(file,'dir');walk(file,visit);}else visit(file,'file');}}
function inRoot(target,base=root){const relative=path.relative(path.resolve(base),path.resolve(target));return relative&&!relative.startsWith('..')&&!path.isAbsolute(relative);}
function plistValue(plist,key){
 const result=spawnSync('plutil',['-extract',key,'raw','-o','-',plist],{encoding:'utf8'});
 if(result.status===0)return result.stdout.trim();
 // Fallback for inspecting a package outside macOS.
 try{
  const match=new RegExp('<key>'+key+'</key>\\s*<string>([^<]*)</string>').exec(fs.readFileSync(plist,'utf8'));
  return match?match[1].trim():null;
 }catch{return null;}
}

check(fs.existsSync(root)&&fs.statSync(root).isDirectory(),'Paketordner vorhanden',root);
check(fs.existsSync(app)&&fs.statSync(app).isDirectory(),'Formnaro.app vorhanden');
check(fs.existsSync(contents)&&fs.statSync(contents).isDirectory(),'App-Bundle-Inhalt vorhanden');
const plist=path.join(contents,'Info.plist');
check(fs.existsSync(plist),'Info.plist vorhanden');
if(fs.existsSync(plist)){
 check(plistValue(plist,'CFBundleIdentifier')==='de.formnaro.cad','Bundle-Kennung ist de.formnaro.cad',String(plistValue(plist,'CFBundleIdentifier')));
 check(plistValue(plist,'CFBundleExecutable')==='Formnaro','Bundle-Programm ist Formnaro',String(plistValue(plist,'CFBundleExecutable')));
 const icon=plistValue(plist,'CFBundleIconFile');
 check(!!icon&&fs.existsSync(path.join(resources,icon.replace(/\.icns$/,'')+'.icns')),'App-Symbol vorhanden',String(icon));
}
for(const [file,label] of [['MacOS/Formnaro','Formnaro-Programm'],['Resources/app.asar','Anwendungsarchiv']]){
 const target=path.join(contents,file);check(fs.existsSync(target)&&fs.statSync(target).isFile(),label+' vorhanden');
}
const executable=path.join(contents,'MacOS','Formnaro');
if(fs.existsSync(executable))check((fs.statSync(executable).mode&0o111)!==0,'Formnaro-Programm ausführbar');
const buildFile=path.join(root,'BUILD-MACOS.json');
let build=null;
try{build=JSON.parse(fs.readFileSync(buildFile,'utf8'));}catch(error){failures.push('Build-Metadaten lesbar: '+error.message);}
const buildLabel=/^r\d+$/.test(build?.revision??'')?'macOS Build '+Number(build.revision.slice(1)):null;
const validBuild=typeof build?.version==='string'&&build.version.length>0&&buildLabel!==null&&build.buildLabel===buildLabel;
check(validBuild,'Build-Metadaten enthalten eine konsistente macOS-Buildnummer');
check(build?.signed===false&&build?.notarized===false,'Build-Metadaten kennzeichnen den unsignierten Testkandidaten');
const guide=path.join(root,'LIES-MICH-MACOS.txt');
check(fs.existsSync(guide),'Startanleitung vorhanden');
if(fs.existsSync(guide)){
 const text=fs.readFileSync(guide,'utf8');
 check(validBuild&&text.startsWith(`Formnaro ${build.version} · ${buildLabel} `),'Startanleitung entspricht den Build-Metadaten');
 check(/Formnaro\.app/.test(text),'Startanleitung nennt Formnaro.app');
 check(/xattr -dr com\.apple\.quarantine/.test(text),'Startanleitung nennt die Quarantäne-Umgehung');
 check(/FreeCAD-1\.1\.4/.test(text),'Startanleitung nennt FreeCAD 1.1.4');
 check(/STL-Konverter/.test(text),'Startanleitung nennt den STL-Konverter');
 check(/Library\/Application Support\/offlinecad/.test(text),'Startanleitung nennt den macOS-Datenordner');
}
const examples=path.join(resources,'examples');
const exampleFiles=fs.existsSync(examples)?fs.readdirSync(examples):[];
check(exampleFiles.filter(name=>name.endsWith('.ocad')).length>=3,'Mindestens drei Beispielprojekte vorhanden',exampleFiles.join(', '));
check(exampleFiles.includes('manifest.json'),'Beispielmanifest vorhanden');
const freecad=path.join(resources,'freecad');
const freecadManifestFile=path.join(freecad,'manifest.json');
check(fs.existsSync(freecadManifestFile),'FreeCAD-Manifest vorhanden');
let manifest=null;
if(fs.existsSync(freecadManifestFile)){
 try{manifest=JSON.parse(fs.readFileSync(freecadManifestFile,'utf8'));}catch(error){failures.push('FreeCAD-Manifest lesbar: '+error.message);}
}
if(manifest){
 check(manifest.platform==='macos'&&manifest.version==='1.1.4','FreeCAD-Manifest ist macOS 1.1.4',manifest.version);
 check(build?.arch===undefined||manifest.arch===build.arch,'FreeCAD-Manifest passt zur Paketarchitektur',String(manifest.arch));
 check(Array.isArray(manifest.files)&&manifest.files.length>0,'FreeCAD-Manifest enthält Dateien');
 const seen=new Set();let links=0,bytes=0,missing=0,broken=0,hashMismatch=0,sizeMismatch=0;
 for(const row of manifest.files??[]){
  const relative=typeof row.file==='string'?row.file:'';const file=path.join(freecad,relative),stat=lstat(file);
  if(!relative||path.isAbsolute(relative)||relative.includes('\\')||relative.split('/').some(part=>!part||part==='.'||part==='..')){failures.push('Ungültiger Manifestpfad: '+relative);missing++;continue;}
  if(seen.has(relative)){failures.push('Doppelter Manifesteintrag: '+relative);continue;}seen.add(relative);
  if(row.link!==undefined){
   links++;
   if(!stat||!stat.isSymbolicLink()){failures.push('Manifestlink fehlt: '+relative);missing++;continue;}
   const link=fs.readlinkSync(file);
   if(link!==row.link)hashMismatch++;
   const target=path.resolve(path.dirname(file),link);
   if(path.isAbsolute(link)||!inRoot(target,freecad)||!fs.existsSync(target)){broken++;failures.push('Ungültiges oder totes Symlinkziel: '+relative+' -> '+link);}
  }else{
   if(!stat||!stat.isFile()){failures.push('Manifestdatei fehlt: '+relative);missing++;continue;}
   if(stat.size!==row.size){sizeMismatch++;failures.push('Größe weicht ab: '+relative);continue;}
   bytes+=row.size;
   // Hashing the complete runtime is intentional: the package must match it.
   if(await sha(file)!==row.sha256){hashMismatch++;failures.push('SHA-256 weicht ab: '+relative);}
  }
 }
 check(missing===0,'Alle Manifesteinträge vorhanden',missing+' fehlen');
 check(broken===0,'Alle relativen FreeCAD-Symlinks gültig und vorhanden',broken+' tot');
 check(hashMismatch===0,'Alle Manifestlinks und Dateihashes stimmen',hashMismatch+' Abweichungen');
 check(sizeMismatch===0,'Alle Manifestgrößen stimmen',sizeMismatch+' Abweichungen');
 check(!fs.existsSync(path.join(freecad,'sources')),'FreeCAD-Quellen nicht doppelt im Bundle');
 checks.push(`FreeCAD-Manifest: ${seen.size} Einträge, ${links} Symlinks, ${(bytes/1024/1024).toFixed(1)} MiB geprüft`);
}
const notice=path.join(freecad,'SOURCE-NOTICE.txt');
check(fs.existsSync(notice),'FreeCAD-Lizenzhinweis vorhanden');
if(fs.existsSync(notice)){
 const text=fs.readFileSync(notice,'utf8');
 check(/FreeCAD 1\.1\.4/.test(text),'FreeCAD-Hinweis nennt Version 1.1.4');
 check(/source/i.test(text),'FreeCAD-Hinweis nennt die Quellen');
}
const freecadApp=path.join(freecad,'FreeCAD.app');
const freecadCmd=path.join(freecadApp,'Contents','Resources','bin','freecadcmd');
const freecadGui=path.join(freecadApp,'Contents','Resources','bin','freecad');
check(fs.existsSync(freecadCmd),'FreeCAD-CLI vorhanden');
check(fs.existsSync(freecadGui),'FreeCAD-GUI-Programm vorhanden');
for(const file of [freecadCmd,freecadGui])if(fs.existsSync(file))check((fs.statSync(file).mode&0o111)!==0,'FreeCAD-Programm ausführbar: '+path.basename(file));
if(process.platform==='darwin'&&fs.existsSync(freecadApp)){
 const signature=spawnSync('codesign',['--verify','--strict',freecadApp],{encoding:'utf8'});
 check(signature.status===0,'Upstream-Signatur von FreeCAD.app unverändert',(signature.stderr||'').trim().slice(-300));
}
const converter=path.join(resources,'converter');
const converterExe=path.join(converter,'Formnaro-Konverter');
if(fs.existsSync(converterExe)){
 check((fs.statSync(converterExe).mode&0o111)!==0,'macOS-STL-Konverter ausführbar');
 try{const provenance=JSON.parse(fs.readFileSync(path.join(converter,'provenance.json'),'utf8'));check(provenance.engine==='0.10.0','Konverter-Provenance nennt Engine 0.10.0',String(provenance.engine));}catch(error){failures.push('Konverter-Provenance lesbar: '+error.message);}
 const converterExamples=path.join(converter,'examples');
 check(fs.existsSync(converterExamples)&&fs.readdirSync(converterExamples).some(name=>name.endsWith('.stl')),'Konverter-Beispiele vorhanden');
 check(fs.existsSync(path.join(converter,'Lizenzen'))&&fs.readdirSync(path.join(converter,'Lizenzen')).length>0,'Konverter-Lizenzhinweise vorhanden');
}else if(build?.converter)check(false,'Build-Metadaten nennen einen Konverter, der fehlt');
else checks.push('STL-Konverter nicht enthalten (Build-Metadaten stimmen überein)');
for(const file of ['LICENSE.txt','THIRD-PARTY-LICENSES.txt','NICHT-FREIGEGEBEN.txt'])check(fs.existsSync(path.join(root,file)),'Hinweis vorhanden: '+file);
const sourceZip=fs.readdirSync(root).find(name=>/^Formnaro-FreeCAD-Quellen-1\.1\.4-macOS\.zip$/.test(name));
check(!!sourceZip,'Passendes FreeCAD-Quellenarchiv vorhanden');
if(sourceZip){
 try{
  const entries=unzipSync(new Uint8Array(fs.readFileSync(path.join(root,sourceZip))));
  const names=Object.keys(entries);
  check(names.some(name=>/^sources\/freecad_source_1\.1\.4\.tar\.gz$/.test(name)),'FreeCAD-Quellenarchiv enthält die Quelltextdatei');
  check(names.includes('SOURCE-NOTICE.txt'),'FreeCAD-Quellenarchiv enthält den Quellenhinweis');
  check((entries['sources/freecad_source_1.1.4.tar.gz']?.length??0)>90000000,'FreeCAD-Quelltextdatei ist vollständig');
 }catch(error){failures.push('FreeCAD-Quellenarchiv lesbar: '+error.message);}
}
const checksums=path.join(root,'SHA256SUMS.txt');
check(fs.existsSync(checksums),'SHA256SUMS.txt vorhanden');
if(fs.existsSync(checksums)){
 let verified=0;
 for(const line of fs.readFileSync(checksums,'utf8').split(/\r?\n/)){
  const match=/^([a-f0-9]{64})  (.+)$/.exec(line.trim());if(!match)continue;
  const file=path.join(root,match[2]);
  if(!fs.existsSync(file)){failures.push('Prüfsummendatei fehlt: '+match[2]);continue;}
  if(await sha(file)!==match[1])failures.push('Prüfsumme weicht ab: '+match[2]);else verified++;
 }
 check(verified>0,'SHA256SUMS.txt geprüft ('+verified+' Einträge)');
}
// Catch broken links in Electron and FreeCAD, not only in the manifest.
let brokenLinks=0,totalLinks=0;
walk(app,(file,kind)=>{if(kind!=='link')return;totalLinks++;const target=path.resolve(path.dirname(file),fs.readlinkSync(file));if(!inRoot(target,app)||!fs.existsSync(target))brokenLinks++;});
check(brokenLinks===0,'Keine toten Symlinks im App-Bundle',brokenLinks+' von '+totalLinks);
// Every native executable, library and extension module must contain the CPU
// of this package. Universal binaries are accepted when they contain it too.
const expectedMacho = build?.arch === 'x64' ? 'x86_64' : build?.arch === 'arm64' ? 'arm64' : null;
let macho = null;
if (expectedMacho) {
  macho = inspectMachO(root, expectedMacho);
  check(macho.files > 0, 'Mach-O-Dateien gefunden', String(macho.files));
  check(macho.withoutExpected.length === 0,
    'Alle Mach-O-Dateien enthalten ' + expectedMacho,
    macho.withoutExpected.slice(0, 20).map(row => row.file + ' [' + row.architectures.join(',') + ']').join('; '));
  check((macho.byArea.freecad?.files ?? 0) > 0, 'FreeCAD enthält native ' + expectedMacho + '-Programme');
  check((macho.byArea.converter?.files ?? 0) > 0, 'STL-Konverter enthält native ' + expectedMacho + '-Programme');
  check((macho.byArea['electron-main']?.files ?? 0) > 0, 'Electron-Hauptprogramm ist nativ vorhanden');
  checks.push(`Mach-O: ${macho.files} Dateien (${macho.universal} universal), ${expectedMacho} überall vorhanden`);
}
if (process.platform === 'darwin') {
  check(build?.arch === process.arch, 'Paketarchitektur entspricht dem Runner', `${build?.arch} auf ${process.arch}`);
}
const result={ok:failures.length===0,root,app,checks,failures,manifestEntries:manifest?.files?.length??0,totalLinks,architectures:macho?{
  expected:expectedMacho,files:macho.files,universal:macho.universal,byArea:macho.byArea,
  counts:macho.architectures,withoutExpected:macho.withoutExpected.slice(0,50),
}:null,generatedAt:new Date().toISOString()};
if(reportFile){fs.mkdirSync(path.dirname(reportFile),{recursive:true});fs.writeFileSync(reportFile,JSON.stringify(result,null,2)+'\n');}
console.log(JSON.stringify(result,null,2));
if(failures.length)process.exitCode=1;
