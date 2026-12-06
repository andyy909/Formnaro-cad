#!/usr/bin/env node
// Verifies an extracted Formnaro Linux package without starting Electron or
// FreeCAD. Checks the portable layout, the FreeCAD manifest including every
// relative symlink, the bundled converter, examples and license notices.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {unzipSync} from 'fflate';

const root=path.resolve(process.argv[2]??'');
if(!process.argv[2])throw Error('Usage: node scripts/verify-linux-package.mjs <extracted-package-dir> [--report <file>]');
const reportIndex=process.argv.indexOf('--report');
const reportFile=reportIndex>0?path.resolve(process.argv[reportIndex+1]):null;
const runtime=path.join(root,'Formnaro-linux-x64');
const checks=[],failures=[];
function check(condition,label,detail){if(condition)checks.push(label);else failures.push(detail?label+': '+detail:label);}
const sha=file=>new Promise((resolve,reject)=>{const hash=createHash('sha256'),stream=fs.createReadStream(file);stream.on('error',reject);stream.on('data',chunk=>hash.update(chunk));stream.on('end',()=>resolve(hash.digest('hex')));});
const lstat=file=>{try{return fs.lstatSync(file);}catch{return null;}};
function walk(dir,visit){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const file=path.join(dir,entry.name);if(entry.isSymbolicLink())visit(file,'link');else if(entry.isDirectory()){visit(file,'dir');walk(file,visit);}else visit(file,'file');}}
function inRoot(target){const relative=path.relative(path.resolve(root),path.resolve(target));return relative&&!relative.startsWith('..')&&!path.isAbsolute(relative);}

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
const buildFile=path.join(root,'BUILD-LINUX.json');
let build=null;
try{build=JSON.parse(fs.readFileSync(buildFile,'utf8'));}catch(error){failures.push('Build-Metadaten lesbar: '+error.message);}
const buildLabel=/^r\d+$/.test(build?.revision??'')?'Linux Build '+Number(build.revision.slice(1)):null;
const validBuild=typeof build?.version==='string'&&build.version.length>0&&buildLabel!==null&&build.buildLabel===buildLabel;
check(validBuild,'Build-Metadaten enthalten eine konsistente Linux-Buildnummer');
const guide=path.join(root,'LIES-MICH-LINUX.txt');
check(fs.existsSync(guide),'Startanleitung vorhanden');
if(fs.existsSync(guide)){
 const text=fs.readFileSync(guide,'utf8');
 check(validBuild&&text.startsWith(`Formnaro ${build.version} · ${buildLabel} `),'Startanleitung entspricht den Build-Metadaten');
 check(/Formnaro starten\.sh/.test(text),'Startanleitung nennt Formnaro starten.sh');
 check(/FreeCAD-1\.1\.4/.test(text),'Startanleitung nennt FreeCAD 1.1.4');
 check(/STL-Konverter/.test(text),'Startanleitung nennt den STL-Konverter');
 check(/libwebkit2gtk-4\.1-0/.test(text),'Startanleitung nennt das Debian-WebKitGTK-Paket');
 check(/libopengl0/.test(text),'Startanleitung nennt das Debian-OpenGL-Paket');
 check(/Profile neu laden/.test(text),'Startanleitung nennt das Neuladen der Orca-Profile');
}
const examples=path.join(runtime,'Projekte','Beispiele');
const exampleFiles=fs.existsSync(examples)?fs.readdirSync(examples):[];
check(exampleFiles.filter(name=>name.endsWith('.ocad')).length>=3,'Mindestens drei Beispielprojekte vorhanden',exampleFiles.join(', '));
check(exampleFiles.includes('manifest.json'),'Beispielmanifest vorhanden');
const freecad=path.join(runtime,'resources','freecad');
const freecadManifestFile=path.join(freecad,'manifest.json');
check(fs.existsSync(freecadManifestFile),'FreeCAD-Manifest vorhanden');
let manifest=null;
if(fs.existsSync(freecadManifestFile)){
 try{manifest=JSON.parse(fs.readFileSync(freecadManifestFile,'utf8'));}catch(error){failures.push('FreeCAD-Manifest lesbar: '+error.message);}
}
if(manifest){
 check(manifest.platform==='linux'&&manifest.version==='1.1.4','FreeCAD-Manifest ist Linux 1.1.4',manifest.version);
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
   if(path.isAbsolute(link)||!inRoot(target)||!fs.existsSync(target)){broken++;failures.push('Ungültiges oder totes Symlinkziel: '+relative+' -> '+link);}
  }else{
   if(!stat||!stat.isFile()){failures.push('Manifestdatei fehlt: '+relative);missing++;continue;}
   if(stat.size!==row.size){sizeMismatch++;failures.push('Größe weicht ab: '+relative);continue;}
   bytes+=row.size;
   // Hashing all 2.2 GB is intentional: the package must match its manifest.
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
 checks.push(`FreeCAD-Manifest: ${seen.size} Einträge, ${links} Symlinks, ${(bytes/1024/1024).toFixed(1)} MiB geprüft`);
}
const notice=path.join(freecad,'SOURCE-NOTICE.txt');
check(fs.existsSync(notice),'FreeCAD-Lizenzhinweis vorhanden');
if(fs.existsSync(notice)){
 const text=fs.readFileSync(notice,'utf8');
 check(/FreeCAD 1\.1\.4/.test(text),'FreeCAD-Hinweis nennt Version 1.1.4');
 check(/source/i.test(text),'FreeCAD-Hinweis nennt die Quellen');
}
for(const file of ['AppRun','usr/bin/freecadcmd','usr/bin/freecad'])check(fs.existsSync(path.join(freecad,file)),'FreeCAD-Datei vorhanden: '+file);
for(const file of ['AppRun','usr/bin/freecadcmd','usr/bin/freecad'])if(fs.existsSync(path.join(freecad,file)))check((fs.statSync(path.join(freecad,file)).mode&0o111)!==0,'FreeCAD-Datei ausführbar: '+file);
const converter=path.join(runtime,'resources','converter');
const converterExe=path.join(converter,'Formnaro-Konverter');
check(fs.existsSync(converterExe),'Linux-STL-Konverter enthalten');
if(fs.existsSync(converterExe)){
 check((fs.statSync(converterExe).mode&0o111)!==0,'Linux-STL-Konverter ausführbar');
 try{const provenance=JSON.parse(fs.readFileSync(path.join(converter,'provenance.json'),'utf8'));check(provenance.engine==='0.10.0','Konverter-Provenance nennt Engine 0.10.0',String(provenance.engine));}catch(error){failures.push('Konverter-Provenance lesbar: '+error.message);}
 const converterExamples=path.join(converter,'examples');
 check(fs.existsSync(converterExamples)&&fs.readdirSync(converterExamples).some(name=>name.endsWith('.stl')),'Konverter-Beispiele vorhanden');
 const licenses=path.join(converter,'Lizenzen');
 check(fs.existsSync(licenses)&&fs.readdirSync(licenses).length>0,'Konverter-Lizenzhinweise vorhanden');
}
for(const file of ['LICENSE','LICENSES.chromium.html'])check(fs.existsSync(path.join(runtime,file)),'Lizenzhinweis vorhanden: '+file);
const sourceZip=fs.readdirSync(root).find(name=>/^Formnaro-FreeCAD-Quellen-1\.1\.4-Linux\.zip$/.test(name));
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
// Catch broken links outside the manifest as well.
let brokenLinks=0,totalLinks=0;
walk(runtime,(file,kind)=>{if(kind!=='link')return;totalLinks++;const target=path.resolve(path.dirname(file),fs.readlinkSync(file));if(!inRoot(target)||!fs.existsSync(target))brokenLinks++;});
check(brokenLinks===0,'Keine toten Symlinks in der gesamten Laufzeit',brokenLinks+' von '+totalLinks);
const result={ok:failures.length===0,root,runtime,checks,failures,manifestEntries:manifest?.files?.length??0,totalLinks,generatedAt:new Date().toISOString()};
if(reportFile){fs.mkdirSync(path.dirname(reportFile),{recursive:true});fs.writeFileSync(reportFile,JSON.stringify(result,null,2)+'\n');}
console.log(JSON.stringify(result,null,2));
if(failures.length)process.exitCode=1;
