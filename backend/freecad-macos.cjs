// Native FreeCAD execution for macOS. The Windows bundle uses an AppContainer
// launcher and Linux uses bubblewrap. macOS runs the signed FreeCAD.app CLI in a
// private HOME/TMPDIR with a minimal environment; the private test build has no
// kernel-level network or file sandbox, so the runtime stays read-only by
// contract and the job directory is the only writable path.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),{spawn}=require('node:child_process');
function isolation(){return 'macos-subprocess';}
function environment(job,gui,runtime){
 const home=path.join(job,'user'),temp=path.join(job,'temp');
 fs.mkdirSync(home,{recursive:true});fs.mkdirSync(temp,{recursive:true});
 const env={};
 // FreeCAD's bundled Python aborts when PYTHONHOME points at a foreign runtime,
 // so the child receives a deliberately minimal environment without it.
 const bundledBin=runtime?.root?path.join(runtime.root,'FreeCAD.app/Contents/Resources/bin'):null;
 Object.assign(env,{
  PATH:[bundledBin,'/usr/bin','/bin','/usr/sbin','/sbin'].filter(Boolean).join(':'),
  HOME:home,TMPDIR:temp,
  FREECAD_USER_HOME:home,FREECAD_USER_DATA:home,FREECAD_USER_TEMP:temp,
  FORMNARO_FREECAD_JOB:job,FORMNARO_CAD_ISOLATION:isolation(),
  PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',
  LANG:process.env.LANG||'en_US.UTF-8',
  QT_QPA_PLATFORM:gui?'cocoa':'offscreen',
 });
 return {env,home,temp};
}
async function execute(command,args,{cwd,env,signal,timeout=300000}={}){
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  let log='',timedOut=false;
  const child=spawn(command,args,{cwd,env,stdio:['ignore','pipe','pipe']});
  const abort=()=>child.kill();
  const timer=setTimeout(()=>{timedOut=true;child.kill();},timeout);
  signal?.addEventListener('abort',abort,{once:true});
  for(const stream of [child.stdout,child.stderr])stream.on('data',b=>log=(log+b.toString()).slice(-16000));
  const clean=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);};
  child.once('error',e=>{clean();reject(e);});
  child.once('close',code=>{clean();
   if(signal?.aborted)reject(Object.assign(Error('FreeCAD-Python abgebrochen.'),{code:'ABORTED'}));
   else if(timedOut)reject(Object.assign(Error('FreeCAD-Python-Zeitlimit erreicht.'),{code:'FREECAD_TIMEOUT'}));
   else if(code!==0)reject(Object.assign(Error('FreeCAD-Python-Prozess ('+code+'): '+log),{code:'FREECAD_PYTHON_FAILED'}));
   else{if(process.env.FORMNARO_CAD_DEBUG==='1')console.error('[freecad-macos] '+log.slice(-8000));resolve(log);}
  });
 });
}
async function run({exe,runtime,job,worker,gui=false,signal,timeout=300000}){
 if(!exe||!path.isAbsolute(exe))throw Object.assign(Error('Die integrierte CAD-Laufzeit fehlt oder ist beschädigt.'),{code:'FREECAD_RUNTIME_INVALID'});
 if(runtime?.root&&!path.resolve(exe).startsWith(path.resolve(runtime.root)+path.sep))throw Object.assign(Error('Die CAD-Programmdatei liegt außerhalb der geprüften Laufzeit.'),{code:'FREECAD_RUNTIME_INVALID'});
 const {env}=environment(job,gui,runtime);
 try{
  await execute(exe,[worker],{cwd:job,env,signal,timeout});
 }catch(error){
  // The workers place the native traceback in process.log on failures.
  try{const file=path.join(job,'process.log'),stat=await fsp.lstat(file);if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=64000)error.message+='\n'+(await fsp.readFile(file,'utf8')).slice(-12000);}catch{}
  throw error;
 }
}
module.exports={run,isolation,environment};
