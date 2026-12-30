#!/usr/bin/env node
// Verifies an extracted Formnaro Linux package without starting Electron or
// FreeCAD. Checks the portable layout, the build report, the FreeCAD manifest
// including every relative symlink, the bundled converter, examples, licenses,
// the packaged application archive and checksums.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';
import {listPackage, extractFile} from '@electron/asar';

const root=path.resolve(process.argv[2]??'');
if(!process.argv[2])throw Error('Usage: node scripts/verify-linux-package.mjs <extracted-package-dir> [--report <file>]');
const reportIndex=process.argv.indexOf('--report');
const reportFile=reportIndex>0?path.resolve(process.argv[reportIndex+1]):null;
const runtime=path.join(root,'Formnaro-linux-x64');
const checks=[],failures=[];
function check(condition,label,detail){if(condition)checks.push(label);else failures.push(detail?label+': '+detail:label);}
const sha=file=>new Promise((resolve,reject)=>{const hash=createHash('sha256'),stream=fs.createReadStream(file);stream.on('error',reject);stream.on('data',chunk=>hash.update(chunk));stream.on('end',()=>resolve(hash.digest('hex')));});
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const lstat=file=>{try{return fs.lstatSync(file);}catch{return null;}};
function walk(dir,visit){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isSymbolicLink())visit(file,'link');else if(entry.isDirectory()){visit(file,'dir');walk(file,visit);}else visit(file,'file');}}
function inRoot(target){const relative=path.relative(path.resolve(root),path.resolve(target));return relative&&!relative.startsWith('..')&&!path.isAbsolute(relative);}

let build=null;
const buildFile=path.join(root,'BUILD-LINUX.json');
check(fs.existsSync(buildFile),'Baubericht BUILD-LINUX.json vorhanden');
if(fs.existsSync(buildFile)){
 try{
  build=JSON.parse(fs.readFileSync(buildFile,'utf8'));
  check(build.ok===true&&/^\d+\.\d+\.\d+$/.test(build.version??'')&&/^r\d+$/.test(build.revision??'')&&typeof build.buildLabel==='string','Baubericht enthält gültige Version und Revision');
 }catch(error){failures.push('Baubericht lesbar: '+error.message);}
}
const version=build?.version??'',buildLabel=build?.buildLabel??'';
const freecadVersion=build?.freecadVersion??'1.1.4';
const converterIncluded=build?.converterIncluded!==false;

check(fs.existsSync(root)&&fs.statSync(root).isDirectory(),'Paketordner vorhanden',root);
check(fs.existsSync(runtime)&&fs.statSync(runtime).isDirectory(),'Laufzeitordner Formnaro-linux-x64 vorhanden');
const start=path.join(runtime,'Formnaro starten.sh');
check(fs.existsSync(start)&&fs.statSync(start).isFile(),'Startskript vorhanden');
if(fs.existsSync(start)){
 check((fs.statSync(start).mode&0o111)!==0,'Startskript ausführbar');
 const text=fs.readFileSync(start,'utf8');
 check(text.includes('exec ./Formnaro'),'Startskript startet ./Formnaro',text.trim());
}
for(const [file,label] of [['Formnaro','Formnaro-Programm'],['chrome-sandbox','Electron-Sandbox'],['resources/app.asar','Anwendungsarchiv']]){
 const target=path.join(runtime,file);check(fs.existsSync(target)&&fs.statSync(target).isFile(),label+' vorhanden');
}
const executable=path.join(runtime,'Formnaro');
if(fs.existsSync(executable))check((fs.statSync(executable).mode&0o111)!==0,'Formnaro-Programm ausführbar');
const guide=path.join(root,'LIES-MICH-LINUX.txt');
check(fs.existsSync(guide),'Startanleitung vorhanden');
if(fs.existsSync(guide)){
 const text=fs.readFileSync(guide,'utf8');
 check(build&&text.includes('Formnaro '+version+' · '+buildLabel),'Startanleitung nennt Version und Linux-Build',build?version+' · '+buildLabel:'kein Baubericht');
 check(/Formnaro starten\.sh/.test(text),'Startanleitung nennt Formnaro starten.sh');
 check(text.includes('FreeCAD-'+freecadVersion),'Startanleitung nennt FreeCAD '+freecadVersion);
 if(converterIncluded)check(/STL-Konverter/.test(text),'Startanleitung nennt den STL-Konverter');
 check(/libwebkit2gtk-4\.1-0/.test(text),'Startanleitung nennt das Debian-WebKitGTK-Paket');
 check(/libopengl0/.test(text),'Startanleitung nennt das Debian-OpenGL-Paket');
 check(/Profile neu laden/.test(text),'Startanleitung nennt das Neuladen der Orca-Profile');
}
const examples=path.join(runtime,'Projekte','Beispiele');
let exampleManifest=null;
try{exampleManifest=JSON.parse(fs.readFileSync(path.join(examples,'manifest.json'),'utf8'));}catch(error){failures.push('Beispielmanifest lesbar: '+error.message);}
if(exampleManifest){
 check(Array.isArray(exampleManifest.examples)&&exampleManifest.examples.length>=4,'Vier mitgelieferte Beispielprojekte im Manifest',String(exampleManifest.examples?.length));
 const expectedIds=['atlas','lathe','robot','vise'];
 check(expectedIds.every(id=>exampleManifest.examples.some(entry=>entry.id===id)),'Beispielmanifest enthält ATLAS-5, ATLAS T6, ATLAS R6 und Schraubstock');
 const reported=new Map((build?.examples??[]).map(entry=>[entry.file,entry]));
 for(const entry of exampleManifest.examples??[]){
  const file=path.join(examples,entry.file),stat=lstat(file);
  check(stat?.isFile()&&stat.size===entry.bytes,'Beispieldatei vorhanden und groß: '+entry.file);
  if(stat?.isFile())check(await sha(file)===entry.sha256,'Beispielprüfsumme stimmt: '+entry.file);
  const row=reported.get(entry.file);
  check(!!row&&row.sha256===entry.sha256&&row.bytes===entry.bytes,'Baubericht bindet Beispiel: '+entry.file);
 }
 check(exampleManifest.examples.every(entry=>reported.has(entry.file))&&reported.size===exampleManifest.examples.length,'Baubericht listet alle Beispiele');
}
const freecad=path.join(runtime,'resources','freecad');
const freecadManifestFile=path.join(freecad,'manifest.json');
check(fs.existsSync(freecadManifestFile),'FreeCAD-Manifest vorhanden');
let manifest=null;
if(fs.existsSync(freecadManifestFile)){
 try{manifest=JSON.parse(fs.readFileSync(freecadManifestFile,'utf8'));}catch(error){failures.push('FreeCAD-Manifest lesbar: '+error.message);}
}
if(manifest){
 check(manifest.platform==='linux'&&manifest.version===freecadVersion,'FreeCAD-Manifest ist Linux '+freecadVersion,manifest.version);
 check(Array.isArray(manifest.files)&&manifest.files.length>0,'FreeCAD-Manifest enthält Dateien');
 check(manifest.files.some(row=>row.file===(manifest.executable??'usr/bin/freecadcmd')),'FreeCAD-Manifest enthält die ausführbare Datei');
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
   if(path.isAbsolute(link)||!inRoot(target)||!fs.existsSync(target)){broken++;failures.push('Ungültiges oder totes Symlinkziel: '+relative+' -> '+link);}
  }else{
   if(!stat||!stat.isFile()){failures.push('Manifestdatei fehlt: '+relative);missing++;continue;}
   if(stat.size!==row.size){sizeMismatch++;failures.push('Größe weicht ab: '+relative);continue;}
   bytes+=row.size;
   // Hashing all runtime bytes is intentional: the package must match its manifest.
   if(await sha(file)!==row.sha256){hashMismatch++;failures.push('SHA-256 weicht ab: '+relative);}
  }
 }
 check(missing===0,'Alle Manifesteinträge vorhanden',missing+' fehlen');
 check(broken===0,'Alle relativen FreeCAD-Symlinks gültig und vorhanden',broken+' tot');
 check(hashMismatch===0,'Alle Manifestlinks und Dateihashes stimmen',hashMismatch+' Abweichungen');
 check(sizeMismatch===0,'Alle Manifestgrößen stimmen',sizeMismatch+' Abweichungen');
 check(!seen.has('usr/compiler_compat/ld')&&!seen.has('usr/x86_64-conda-linux-gnu/bin/ld'),'Ungenutzte ld-Buildlinks entfernt');
 check(!fs.existsSync(path.join(freecad,'usr/compiler_compat/ld'))&&!fs.existsSync(path.join(freecad,'usr/x86_64-conda-linux-gnu/bin/ld')),'ld-Buildlinks nicht im Paket');
 check(manifest.files.length===seen.size,'Manifest enthält keine Duplikate');
 for(const core of manifest.coreFiles??['AppRun','usr/bin/freecadcmd','usr/bin/freecad'])check(seen.has(core),'FreeCAD-Kerndatei im Manifest: '+core);
 checks.push(`FreeCAD-Manifest: ${seen.size} Einträge, ${links} Symlinks, ${(bytes/1024/1024).toFixed(1)} MiB geprüft`);
}
const notice=path.join(freecad,'SOURCE-NOTICE.txt');
check(fs.existsSync(notice),'FreeCAD-Lizenzhinweis vorhanden');
if(fs.existsSync(notice)){
 const text=fs.readFileSync(notice,'utf8');
 check(text.includes('FreeCAD '+freecadVersion),'FreeCAD-Hinweis nennt Version '+freecadVersion);
 check(/source/i.test(text),'FreeCAD-Hinweis nennt die Quellen');
}
for(const file of ['AppRun','usr/bin/freecadcmd','usr/bin/freecad'])check(fs.existsSync(path.join(freecad,file)),'FreeCAD-Datei vorhanden: '+file);
for(const file of ['AppRun','usr/bin/freecadcmd','usr/bin/freecad'])if(fs.existsSync(path.join(freecad,file)))check((fs.statSync(path.join(freecad,file)).mode&0o111)!==0,'FreeCAD-Datei ausführbar: '+file);
const converter=path.join(runtime,'resources','converter');
const converterExe=path.join(converter,'Formnaro-Konverter');
if(converterIncluded){
 check(fs.existsSync(converterExe),'Linux-STL-Konverter enthalten');
 check(build?.converter===true||build?.converterIncluded===true,'Baubericht meldet den Konverter als enthalten');
}else{
 check(build?.converterIncluded===false,'Baubericht meldet fehlenden Konverter');
}
if(converterIncluded&&fs.existsSync(converterExe)){
 check((fs.statSync(converterExe).mode&0o111)!==0,'Linux-STL-Konverter ausführbar');
 try{
  const provenance=JSON.parse(fs.readFileSync(path.join(converter,'provenance.json'),'utf8'));
  check(provenance.engine==='0.10.0'&&provenance.engine===build?.converterVersion,'Konverter-Provenance nennt Engine '+String(build?.converterVersion),String(provenance.engine));
  check(provenance.bridgeProtocol===2,'Konverter-Provenance nennt Bridge-Protokoll 2',String(provenance.bridgeProtocol));
  check(provenance.headlessExeSha256===await sha(converterExe),'Konverter-Provenance passt zur ausführbaren Datei');
  if(build?.converterExecutableSha256)check(build.converterExecutableSha256===provenance.headlessExeSha256,'Baubericht bindet die Konverter-EXE');
  const sourceBuild=path.join(converter,'source-build.json');
  check(fs.existsSync(sourceBuild),'Konverter-Quellbau-Manifest vorhanden');
  if(fs.existsSync(sourceBuild)){
   const recorded=JSON.parse(fs.readFileSync(sourceBuild,'utf8'));
   check(recorded.schema===1&&recorded.platform==='linux'&&recorded.files?.['Formnaro-Konverter']===provenance.headlessExeSha256,'Konverter-Quellbau manifestiert die ausführbare Datei');
  }
 }catch(error){failures.push('Konverter-Provenance lesbar: '+error.message);}
 const converterExamples=path.join(converter,'examples');
 check(fs.existsSync(converterExamples)&&fs.readdirSync(converterExamples).some(name=>name.endsWith('.stl')),'Konverter-Beispiele vorhanden');
 const licenses=path.join(converter,'Lizenzen');
 check(fs.existsSync(licenses)&&fs.readdirSync(licenses).length>0,'Konverter-Lizenzhinweise vorhanden');
}
for(const file of ['LICENSE.txt','LIES-MICH.txt','THIRD-PARTY-LICENSES.txt','ai/offlinecad_ai.py','ai/python/formnaro','ai/FORMNARO-MODELLIERFREIRAUM.json','docs/Formnaro-CAD-Handbuch-DE.txt']){
 check(fs.existsSync(path.join(runtime,file)),'Begleitdatei vorhanden: '+file);
}
for(const file of ['LICENSE','LICENSES.chromium.html'])check(fs.existsSync(path.join(runtime,file)),'Lizenzhinweis vorhanden: '+file);
for(const directory of ['Daten','Projekte','Layouts']){
 const target=path.join(runtime,directory);
 check(fs.existsSync(target)&&fs.statSync(target).isDirectory(),'Portabler Ordner vorhanden: '+directory);
}
for(const directory of ['Daten/KI-Modelle','Daten/Eigene Modelle']){
 const target=path.join(runtime,directory);
 check(fs.existsSync(target)&&fs.statSync(target).isDirectory(),'Portabler Unterordner vorhanden: '+directory);
 if(fs.existsSync(target))check(fs.readdirSync(target).length===0,'Portabler Ordner bleibt leer: '+directory);
}
const asar=path.join(runtime,'resources','app.asar');
if(fs.existsSync(asar)){
 try{
  const files=listPackage(asar).map(file=>file.replaceAll('\\','/').replace(/^\//,''));
  const metadata=JSON.parse(extractFile(asar,'package.json'));
  check(metadata.version===version,'Anwendungsarchiv hat Version '+version,String(metadata.version));
  for(const file of ['electron.cjs','preload.cjs','backend/freecad-linux.cjs','backend/freecad-runtime.cjs','backend/freecad-runtime-pin.json','backend/orca-slicer.cjs','licenses/cad-kernel/integrity.json','licenses/cad-kernel/README.md','src/cad-drawing-data.js']){
   check(files.includes(file),'Anwendungsarchiv enthält '+file);
  }
  check(!files.some(file=>/(^|\/)(work|tests|outputs|Daten|Layouts|\.codex[^/]*)(\/|$)|__pycache__|\.pyc$|\.map$|(^|\/)(ai-bridge\.json|ai-settings\.json|\.env[^/]*)$/.test(file)),'Anwendungsarchiv enthält keine Quell-, Profil- oder Zugangsdaten');
  if(manifest){
   const pin=JSON.parse(extractFile(asar,'backend/freecad-runtime-pin.json'));
   check(pin.sha256===await sha(freecadManifestFile),'Laufzeit-Pin im Anwendungsarchiv passt zum FreeCAD-Manifest');
  }
 }catch(error){failures.push('Anwendungsarchiv lesbar: '+error.message);}
}
const sourceZip=fs.readdirSync(root).find(name=>name===build?.source)??fs.readdirSync(root).find(name=>new RegExp('^Formnaro-FreeCAD-Quellen-'+freecadVersion.replaceAll('.','\\.')+'-Linux\\.zip$').test(name));
check(!!sourceZip,'Passendes FreeCAD-Quellenarchiv vorhanden');
if(sourceZip&&manifest){
 try{
  const entries=unzipSync(new Uint8Array(fs.readFileSync(path.join(root,sourceZip))));
  const names=Object.keys(entries);
  const sourceName='sources/'+(path.basename(new URL(manifest.source.url).pathname));
  check(names.includes(sourceName),'FreeCAD-Quellenarchiv enthält '+sourceName,names.join(', '));
  check(names.includes('SOURCE-NOTICE.txt'),'FreeCAD-Quellenarchiv enthält den Quellenhinweis');
  if(names.includes(sourceName))check(digest(entries[sourceName])===manifest.source.sha256,'FreeCAD-Quelltext stimmt mit dem Manifest überein');
 }catch(error){failures.push('FreeCAD-Quellenarchiv lesbar: '+error.message);}
}
const checksums=path.join(root,'SHA256SUMS.txt');
check(fs.existsSync(checksums),'SHA256SUMS.txt vorhanden');
if(fs.existsSync(checksums)){
 const seen=new Set();let verified=0;
 for(const line of fs.readFileSync(checksums,'utf8').split(/\r?\n/)){
  if(!line.trim())continue;
  const match=/^([a-f0-9]{64})  (.+)$/.exec(line.trim());
  if(!match){failures.push('Ungültige Prüfsummenzeile: '+line.slice(0,120));continue;}
  if(seen.has(match[2])){failures.push('Doppelter Prüfsummeneintrag: '+match[2]);continue;}seen.add(match[2]);
  const file=path.resolve(root,match[2]);
  if(!inRoot(file)||!fs.existsSync(file)){failures.push('Prüfsummendatei fehlt: '+match[2]);continue;}
  if(await sha(file)!==match[1])failures.push('Prüfsumme weicht ab: '+match[2]);else verified++;
 }
 for(const required of ['Formnaro-linux-x64/Formnaro','Formnaro-linux-x64/resources/app.asar','Formnaro-linux-x64/resources/freecad/manifest.json',...(converterIncluded?['Formnaro-linux-x64/resources/converter/Formnaro-Konverter','Formnaro-linux-x64/resources/converter/provenance.json']:[]),'LIES-MICH-LINUX.txt','BUILD-LINUX.json',build?.source??sourceZip])if(required)check(seen.has(required),'SHA256SUMS enthält '+required);
 check(verified>0,'SHA256SUMS.txt geprüft ('+verified+' Einträge)');
}
// Catch broken links outside the manifest as well.
let brokenLinks=0,totalLinks=0;
walk(runtime,(file,kind)=>{if(kind!=='link')return;totalLinks++;const target=path.resolve(path.dirname(file),fs.readlinkSync(file));if(!inRoot(target)||!fs.existsSync(target))brokenLinks++;});
check(brokenLinks===0,'Keine toten Symlinks in der gesamten Laufzeit',brokenLinks+' von '+totalLinks);
const result={ok:failures.length===0,root,runtime,version,buildLabel,checks,failures,manifestEntries:manifest?.files?.length??0,totalLinks,generatedAt:new Date().toISOString()};
if(reportFile){fs.mkdirSync(path.dirname(reportFile),{recursive:true});fs.writeFileSync(reportFile,JSON.stringify(result,null,2)+'\n');}
console.log(JSON.stringify(result,null,2));
if(failures.length)process.exitCode=1;
