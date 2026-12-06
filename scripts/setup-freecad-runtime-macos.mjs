#!/usr/bin/env node
// Prepares the official FreeCAD 1.1.4 macOS app bundle as Formnaro's integrated
// CAD runtime. The upstream FreeCAD.app is copied unmodified so its Developer ID
// signature stays valid; only the extraction, source notice and integrity
// manifest are added here.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
const force=process.argv.includes('--force');
const root=path.resolve('freecad-runtime/macos');
const cache=path.resolve('work/freecad-runtime-macos/download');
const arches={
 arm64:{dmg:'FreeCAD_1.1.4-macOS-arm64-py311.dmg',sha256:'071343b4abb70492b75c973f41eaf1d2528f9b9c7ea018d22a4f46ae14d27ac0'},
 x64:{dmg:'FreeCAD_1.1.4-macOS-x86_64-py311.dmg',sha256:'e173d0dcf47a5166b59cbb33adccf54cd751eb9ceaa2c86486230d0d079648c1'},
};
const target=arches[process.arch];
if(!target)throw Error('Diese Laufzeit wird nur für macOS arm64 oder x64 erstellt.');
const source='freecad_source_1.1.4.tar.gz';
const sourceSha256='674f2c42dc060b71c8b052c70b04a9a995dde6cb868fe568615d3ff3f2717748';
const url=name=>'https://github.com/FreeCAD/FreeCAD/releases/download/1.1.4/'+name;
const hash=file=>createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const run=(command,args,options={})=>{const result=spawnSync(command,args,{stdio:'inherit',...options});if(result.status!==0)throw Error(command+' failed with status '+result.status);return result;};
if(process.platform!=='darwin')throw Error('Diese Laufzeit wird nur unter macOS erstellt.');
if(fs.existsSync(path.join(root,'manifest.json'))&&!force){console.log(JSON.stringify({ok:true,existing:true,root}));process.exit(0);}
if(fs.existsSync(root))throw Error('Unvollständige CAD-Laufzeit vorhanden: '+root+' (mit --force neu erstellen)');
fs.mkdirSync(cache,{recursive:true});
function download(name,sha){
 const file=path.join(cache,name);
 if(!fs.existsSync(file)||hash(file)!==sha){
  run('curl',['-L','--fail','--silent','--show-error','-o',file,url(name)]);
 }
 if(hash(file)!==sha)throw Error('FreeCAD archive checksum mismatch: '+name);
 return file;
}
const dmg=download(target.dmg,target.sha256),sourceArchive=download(source,sourceSha256);
const mount=path.join(cache,'mount');
fs.rmSync(mount,{recursive:true,force:true});fs.mkdirSync(mount,{recursive:true});
console.log('Mounting the official FreeCAD disk image');
run('hdiutil',['attach','-nobrowse','-readonly','-mountpoint',mount,dmg]);
try{
 const app=path.join(mount,'FreeCAD.app');
 if(!fs.existsSync(path.join(app,'Contents','MacOS','FreeCAD')))throw Error('FreeCAD.app missing in the official disk image');
 fs.mkdirSync(path.dirname(root),{recursive:true});
 fs.rmSync(root,{recursive:true,force:true});
 fs.mkdirSync(root,{recursive:true});
 console.log('Copying FreeCAD.app without modifying its signed contents');
 run('ditto',[app,path.join(root,'FreeCAD.app')]);
}finally{
 spawnSync('hdiutil',['detach',mount,'-force'],{stdio:'ignore'});
}
fs.mkdirSync(path.join(root,'sources'),{recursive:true});
fs.copyFileSync(sourceArchive,path.join(root,'sources',source));
fs.writeFileSync(path.join(root,'SOURCE-NOTICE.txt'),`Formnaro integrated CAD runtime: FreeCAD 1.1.4, official macOS ${process.arch} app bundle / Python 3.11.
The upstream FreeCAD.app contents are unmodified; its Developer ID signature is retained.
No personal settings, add-ons or user data are copied.
FreeCAD is a separate executable and is not covered by the Formnaro application license.
Licenses: FreeCAD.app/Contents/Resources/share/doc, share/licenses and Python package notices.
FreeCAD corresponding source: sources/${source}
Upstream source: https://github.com/FreeCAD/FreeCAD/tree/1.1.4
Dependency packages and build strings: FreeCAD.app/Contents/packages.txt
FreeCAD bundle build: https://github.com/FreeCAD/FreeCAD-Bundle
Formnaro starts the bundled FreeCADCmd for isolated CAD jobs only.
No runtime download, registration, Python installation or FreeCAD installation is performed on the user's computer.
`);
function inventory(dir,prefix=''){
 const rows=[];
 for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
  const file=prefix+entry.name,absolute=path.join(dir,entry.name);
  if(entry.isSymbolicLink()){
   const link=fs.readlinkSync(absolute);
   // Reject links that escape the runtime or point at absolute host paths.
   const resolved=path.resolve(path.dirname(absolute),link);
   if(path.isAbsolute(link)||path.relative(root,resolved).startsWith('..'))throw Error('Unsafe runtime symlink: '+file+' -> '+link);
   rows.push({file,link});
  }else if(entry.isDirectory())rows.push(...inventory(absolute,file+'/'));
  else if(entry.isFile())rows.push({file,size:fs.statSync(absolute).size,sha256:hash(absolute)});
  else throw Error('Unexpected runtime entry: '+file);
 }
 return rows;
}
const files=inventory(root).sort((a,b)=>a.file.localeCompare(b.file,'en'));
const coreFiles=[
 'FreeCAD.app/Contents/Resources/bin/freecadcmd',
 'FreeCAD.app/Contents/Resources/bin/freecad',
 'FreeCAD.app/Contents/Resources/bin/python',
 'FreeCAD.app/Contents/Resources/lib/libFreeCADBase.dylib',
 'FreeCAD.app/Contents/Resources/lib/libFreeCADApp.dylib',
 'FreeCAD.app/Contents/Resources/lib/libFreeCADGui.dylib',
 'FreeCAD.app/Contents/Resources/lib/libpython3.11.dylib',
];
for(const file of coreFiles)if(!files.some(row=>row.file===file))throw Error('FreeCAD core file missing: '+file);
const manifest={
 schema:1,version:'1.1.4',python:'3.11',platform:'macos',arch:process.arch,
 archive:{url:url(target.dmg),sha256:target.sha256},
 source:{url:url(source),sha256:sourceSha256},
 executable:'FreeCAD.app/Contents/Resources/bin/freecadcmd',
 gui:'FreeCAD.app/Contents/Resources/bin/freecad',
 coreFiles,
 scope:'Complete unmodified upstream app bundle plus sources and notices',
 files,
};
fs.writeFileSync(path.join(root,'manifest.json'),JSON.stringify(manifest,null,2));
// The extracted runtime plus a retained disk image no longer fit the 14 GB
// macOS CI runner. The pinned checksum makes a later re-download cheap.
if(process.env.FORMNARO_KEEP_MACOS_DMG!=='1')fs.rmSync(dmg,{force:true});
console.log(JSON.stringify({ok:true,root,files:files.length,links:files.filter(row=>row.link).length,bytes:files.reduce((sum,row)=>sum+(row.size??0),0),manifestSha256:hash(path.join(root,'manifest.json'))}));
