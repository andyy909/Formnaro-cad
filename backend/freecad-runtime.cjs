// Bundled CAD is authoritative. A damaged bundle must never silently fall back
// to another FreeCAD/Python installed on this computer.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const message='Die integrierte CAD-Laufzeit fehlt oder ist beschädigt. Formnaro vollständig neu entpacken; das Modell bleibt erhalten.';
const fail=detail=>Object.assign(Error(message+(detail?' ('+detail+')':'')),{code:'FREECAD_RUNTIME_INVALID'});
function readManifest(root){const bytes=fs.readFileSync(path.join(root,'manifest.json'));if(isPackaged()&&createHash('sha256').update(bytes).digest('hex')!==require('./freecad-runtime-pin.json').sha256)throw fail('Manifestprüfsumme');return JSON.parse(bytes);}
function isPackaged(){return !!process.versions.electron&&!!require('electron').app?.isPackaged;}
function runtimeRoot(){
 const override=process.env.FORMNARO_FREECAD_RUNTIME;
 if(override)return path.resolve(override);
 return isPackaged()?path.join(process.resourcesPath,'freecad'):path.resolve(__dirname,process.platform==='linux'?'../freecad-runtime/linux':process.platform==='darwin'?'../freecad-runtime/macos':'../freecad-runtime/runtime');
}
function external(){
 for(const root of [process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean)){
  let names=[];try{names=fs.readdirSync(root).filter(n=>/^FreeCAD(?:[ ._-]|$)/i.test(n)).sort().reverse();}catch{}
  for(const name of names){const file=path.join(root,name,'bin/FreeCADCmd.exe');if(fs.existsSync(file))return file;}
 }return null;
}
// Manifests produced for the Windows bundle carry the Windows core files. Tests
// and older fixtures omit the explicit platform field, so the core file names
// decide which layout is being inspected.
function manifestPlatform(manifest){
 if(manifest?.platform==='linux')return 'linux';
 if(manifest?.platform==='macos'||manifest?.platform==='darwin')return 'darwin';
 if(Array.isArray(manifest?.files)&&manifest.files.some(row=>String(row.file).toLowerCase()==='bin/freecadcmd.exe'))return 'win32';
 if(Array.isArray(manifest?.files)&&manifest.files.some(row=>String(row.file).toLowerCase()==='freecad.app/contents/resources/bin/freecadcmd'))return 'darwin';
 return process.platform;
}
const windowsCoreFiles=['bin/FreeCADCmd.exe','bin/FreeCAD.exe','bin/FreeCAD.pyd','bin/FreeCADApp.dll','bin/FreeCADBase.dll','bin/FreeCADGui.dll','bin/FreeCADGui.pyd','bin/python3.dll','bin/python311.dll','lib/Part.pyd','lib/Sketcher.pyd','lib/Mesh.pyd','lib/MeshPart.pyd','lib/Import.pyd','lib/Surface.pyd','formnaro-container.exe'];
const macosCoreFiles=['FreeCAD.app/Contents/Resources/bin/freecadcmd','FreeCAD.app/Contents/Resources/bin/freecad','FreeCAD.app/Contents/Resources/bin/python','FreeCAD.app/Contents/Resources/lib/libFreeCADBase.dylib','FreeCAD.app/Contents/Resources/lib/libFreeCADApp.dylib','FreeCAD.app/Contents/Resources/lib/libFreeCADGui.dylib','FreeCAD.app/Contents/Resources/lib/libpython3.11.dylib'];
function coreFiles(manifest){
 const platform=manifestPlatform(manifest);
 if(platform==='linux')return Array.isArray(manifest.coreFiles)&&manifest.coreFiles.length?manifest.coreFiles:['AppRun','usr/bin/freecadcmd','usr/bin/freecad'];
 if(platform==='darwin')return Array.isArray(manifest.coreFiles)&&manifest.coreFiles.length?manifest.coreFiles:macosCoreFiles;
 return windowsCoreFiles;
}
function executableFor(manifest,root){
 const platform=manifestPlatform(manifest);
 if(platform==='darwin')return path.join(root,manifest.executable??'FreeCAD.app/Contents/Resources/bin/freecadcmd');
 return path.join(root,platform==='linux'?(manifest.executable??'usr/bin/freecadcmd'):'bin/FreeCADCmd.exe');
}
function resolveRuntime({root=runtimeRoot(),packaged=isPackaged(),findExternal=external}={}){
 if(fs.existsSync(root)||packaged){
  try{
   const manifest=readManifest(root);
   if(manifest.schema!==1||manifest.version!=='1.1.4'||!Array.isArray(manifest.files)||!manifest.files.length)throw fail('Manifest');
   const platform=manifestPlatform(manifest);
   if(platform!=='win32'&&platform!=='linux'&&platform!=='darwin')throw fail('Plattform');
   const required=platform==='linux'||platform==='darwin'?coreFiles(manifest):['bin/FreeCADCmd.exe','bin/FreeCAD.exe','bin/python311.dll','formnaro-container.exe'];
   for(const file of required){
    let isFile=false;try{isFile=fs.statSync(path.join(root,file)).isFile();}catch{}
    if(!isFile||!manifest.files.some(row=>String(row.file).toLowerCase()===file.toLowerCase()))throw fail(file);
   }
   return {available:true,executable:executableFor(manifest,root),root,version:manifest.version,bundled:true,externalInstallation:false,platform};
  }catch(e){return {available:false,executable:null,root,bundled:true,externalInstallation:false,platform:process.platform,error:message,code:'FREECAD_RUNTIME_INVALID'};}
 }
 const executable=findExternal();
 return {available:!!executable,executable,bundled:false,externalInstallation:!!executable,platform:process.platform};
}
async function verifyRuntime(root=runtimeRoot(),{signal,background=!!process.versions.electron,startupOnly=false}={}){
 signal?.throwIfAborted();
 let manifest;try{manifest=readManifest(root);}catch{throw fail('Manifest');}
 if(manifest.schema!==1||manifest.version!=='1.1.4'||!Array.isArray(manifest.files)||!manifest.files.length)throw fail('Manifest');
 const totalFiles=manifest.files.length;
 if(startupOnly){
  const required=new Set(coreFiles(manifest).map(name=>name.toLowerCase()));
  const rows=manifest.files.filter(row=>typeof row.file==='string'&&required.has(row.file.toLowerCase()));
  if(rows.length!==required.size||new Set(rows.map(row=>row.file.toLowerCase())).size!==required.size)throw fail('Kernkomponenten');
  manifest={...manifest,totalFiles,scope:'startup-core',files:rows};
 }else{
  manifest={...manifest,totalFiles,scope:'complete'};
 }
 if(!manifest.files.length)throw fail('Kernkomponenten');
 if(!background)return require('./freecad-integrity-worker.cjs').verifyFiles(root,manifest,{signal});
 // Use the already delivered executable in its Node mode: file I/O is then
 // independent of Electron's live message loop, including worker-thread I/O.
 const {spawn}=require('node:child_process'),source=fs.readFileSync(path.join(__dirname,'freecad-integrity-worker.cjs'),'utf8');
 const tempRoot=path.resolve(require('node:os').tmpdir()),host=await fs.promises.mkdtemp(path.join(tempRoot,'formnaro-integrity-'));
 if(path.dirname(path.resolve(host))!==tempRoot||!path.basename(host).startsWith('formnaro-integrity-'))throw fail('Prüfordner');
 try{
 const script=path.join(host,'verify.cjs');await fs.promises.writeFile(script,source,{flag:'wx'});signal?.throwIfAborted();
 return await new Promise((resolve,reject)=>{
  const env={ELECTRON_RUN_AS_NODE:'1',FORMNARO_INTEGRITY_CHILD:'1'};
  for(const key of ['SystemRoot','WINDIR','SystemDrive','TEMP','TMP','HOME','PATH','LANG','LC_ALL','XDG_RUNTIME_DIR'])if(process.env[key])env[key]=process.env[key];
  const child=spawn(process.execPath,[script,'formnaro-integrity',root],{env,windowsHide:true,stdio:['pipe','pipe','pipe']});let done=false,stdout='',stderr='';
  const finish=(error,value)=>{if(done)return;done=true;signal?.removeEventListener('abort',abort);if(error)reject(error);else resolve(value);};
  const abort=()=>{if(!done)child.kill();};
  child.stdout.on('data',chunk=>{stdout+=chunk;if(stdout.length>64000)child.kill();});child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-4000);});
  child.once('error',error=>finish(error));child.once('close',code=>{if(signal?.aborted)return finish(signal.reason);try{if(code!==0)throw fail('Prüfprozess '+code);const reply=JSON.parse(stdout);if(!reply.ok)throw Object.assign(Error(reply.error),{code:reply.code});if(reply.value?.ok!==true||reply.value.files!==manifest.files.length||reply.value.version!==manifest.version)throw fail('Prüfantwort');finish(null,reply.value);}catch(error){finish(error.code?error:fail('Prüfantwort'));}});
  child.stdin.on('error',()=>{});child.stdin.end(JSON.stringify(manifest));
  signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
 });
 }finally{await fs.promises.rm(host,{recursive:true,force:true});}
}
let verification;
async function prepareRuntime(exe,{signal}={}){
 signal?.throwIfAborted();
 const s=resolveRuntime();
 if(s.bundled){if(!s.available)throw fail();if(path.resolve(exe)!==path.resolve(s.executable))throw fail('Laufzeitauswahl');
  // Check startup components before the first job. Full distribution integrity
  // is checked during packaging/acceptance, without rereading all optional
  // modules, examples, symbols and licenses on ordinary model requests.
  // Verification belongs to the runtime. A caller can stop waiting without
  // cancelling other jobs that need the same check. Failed checks may retry.
  verification??=verifyRuntime(s.root,{startupOnly:true}).catch(e=>{verification=undefined;throw e;});
  if(signal)await new Promise((resolve,reject)=>{
   const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};
   signal.addEventListener('abort',abort,{once:true});
   verification.then(value=>{signal.removeEventListener('abort',abort);resolve(value);},error=>{signal.removeEventListener('abort',abort);reject(error);});
   if(signal.aborted)abort();
  });else await verification;
  signal?.throwIfAborted();
 }
 return s;
}
module.exports={resolveRuntime,verifyRuntime,prepareRuntime,runtimeRoot,message,manifestPlatform};
