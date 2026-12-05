#!/usr/bin/env node
// Prepares the official FreeCAD 1.1.4 Linux x86_64 AppImage as Formnaro's
// integrated CAD runtime. The upstream files stay unmodified; only the
// extraction, source notice and integrity manifest are added here.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const force=process.argv.includes('--force');
const root=path.resolve('freecad-runtime/linux');
const cache=path.resolve('work/freecad-runtime-linux/download');
const archive='FreeCAD_1.1.4-Linux-x86_64-py311.AppImage';
const archiveSha256='f6dc6ba676e5ac96a565ebc8d657232f94c6158e85b4352141bd1a46f6b43434';
const source='freecad_source_1.1.4.tar.gz';
const sourceSha256='674f2c42dc060b71c8b052c70b04a9a995dde6cb868fe568615d3ff3f2717748';
const url=name=>'https://github.com/FreeCAD/FreeCAD/releases/download/1.1.4/'+name;
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
if(process.platform!=='linux')throw Error('Diese Laufzeit wird nur unter Linux erstellt.');
if(fs.existsSync(path.join(root,'manifest.json'))&&!force){console.log(JSON.stringify({ok:true,existing:true,root}));process.exit(0);}
if(fs.existsSync(root))throw Error('Unvollständige CAD-Laufzeit vorhanden: '+root+' (mit --force neu erstellen)');
fs.mkdirSync(cache,{recursive:true});
function download(name,sha){
 const file=path.join(cache,name);
 if(!fs.existsSync(file)||hash(file)!==sha){
  const result=spawnSync('curl',['-L','--fail','--silent','--show-error','-o',file,url(name)],{stdio:'inherit'});
  if(result.status!==0)throw Error('FreeCAD download failed: '+name);
 }
 if(hash(file)!==sha)throw Error('FreeCAD archive checksum mismatch: '+name);
 return file;
}
const appimage=download(archive,archiveSha256),sourceArchive=download(source,sourceSha256);
fs.chmodSync(appimage,0o755);
const extracted=path.join(cache,'squashfs-root');
fs.rmSync(extracted,{recursive:true,force:true});
console.log('Extracting the official FreeCAD AppImage');
const unpack=spawnSync(appimage,['--appimage-extract'],{cwd:cache,stdio:'inherit'});
if(unpack.status!==0||!fs.existsSync(extracted))throw Error('FreeCAD AppImage extraction failed');
fs.mkdirSync(path.dirname(root),{recursive:true});
fs.renameSync(extracted,root);
fs.mkdirSync(path.join(root,'sources'),{recursive:true});
fs.copyFileSync(sourceArchive,path.join(root,'sources',source));
fs.writeFileSync(path.join(root,'SOURCE-NOTICE.txt'),`Formnaro integrated CAD runtime: FreeCAD 1.1.4, official Linux x86_64 AppImage / Python 3.11.
The upstream files are unmodified. No personal settings, add-ons or user data are copied.
FreeCAD is a separate executable and is not covered by the Formnaro application license.
Licenses: usr/share/doc, usr/share/licenses and Python package notices.
FreeCAD corresponding source: sources/${source}
Upstream source: https://github.com/FreeCAD/FreeCAD/tree/1.1.4
Dependency packages and build strings: packages.txt.
FreeCAD bundle build: https://github.com/FreeCAD/FreeCAD-AppImage
The Linux launcher in Formnaro starts isolated CAD jobs only.
No runtime download, registration, Python installation or FreeCAD installation is performed on the user's computer.
`);
function inventory(dir,prefix=''){
 const rows=[];
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
  const file=prefix+entry.name,absolute=path.join(dir,entry.name);
  if(entry.isSymbolicLink())rows.push({file,link:fs.readlinkSync(absolute)});
  else if(entry.isDirectory())rows.push(...inventory(absolute,file+'/'));
  else if(entry.isFile())rows.push({file,size:fs.statSync(absolute).size,sha256:hash(absolute)});
  else throw Error('Unexpected runtime entry: '+file);
 }
 return rows;
}
const files=inventory(root).sort((a,b)=>a.file.localeCompare(b.file,'en'));
const manifest={
 schema:1,version:'1.1.4',python:'3.11',platform:'linux',
 archive:{url:url(archive),sha256:archiveSha256},
 source:{url:url(source),sha256:sourceSha256},
 executable:'usr/bin/freecadcmd',
 coreFiles:['AppRun','usr/bin/freecadcmd','usr/bin/freecad','usr/lib/libFreeCADBase.so','usr/lib/libFreeCADApp.so','usr/lib/libpython3.11.so.1.0'],
 scope:'Complete unmodified upstream portable distribution plus sources and notices',
 files,
};
fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify(manifest,null,2));
console.log(JSON.stringify({ok:true,root,files:files.length,links:files.filter(row=>row.link).length,bytes:files.reduce((sum,row)=>sum+(row.size??0),0),manifestSha256:hash(path.join(root,'manifest.json'))}));
