// Native FreeCAD execution for Linux. The Windows bundle uses an AppContainer
// launcher; on Linux the same job contract runs in a dedicated temporary home.
// Bubblewrap is used when the host supports unprivileged sandboxes so the CAD
// process sees the runtime read-only, writes only its job directory and has no
// network access. Otherwise the job still runs with a minimal environment.
const fs=require('node:fs'),fsp=require('node:fs/promises'),path=require('node:path'),{spawn,spawnSync}=require('node:child_process');
let bwrapState;
function bwrapAvailable(){
 if(bwrapState!==undefined)return bwrapState;
 try{
  const probe=spawnSync('bwrap',['--ro-bind','/','/','--dev','/dev','--proc','/proc','--unshare-net','--die-with-parent','true'],{stdio:'ignore',timeout:5000});
  bwrapState=probe.status===0;
 }catch{bwrapState=false;}
 return bwrapState;
}
function isolation(){return bwrapAvailable()?'linux-bwrap':'linux-subprocess';}
function pythonHome(root){
 try{
  const entries=fs.readdirSync(path.join(root,'usr/lib')).filter(name=>/^python3\.\d+$/.test(name)).sort().reverse();
  return entries.length?path.join(root,'usr'):null;
 }catch{return null;}
}
function environment(runtime,job,gui){
 const home=path.join(job,'user'),temp=path.join(job,'temp');
 fs.mkdirSync(home,{recursive:true});fs.mkdirSync(temp,{recursive:true});
 const env={};
 for(const key of ['DISPLAY','WAYLAND_DISPLAY','XAUTHORITY','XDG_RUNTIME_DIR','XDG_SESSION_TYPE','LANG','LC_ALL','LANGUAGE','TZ','FONTCONFIG_PATH','FONTCONFIG_FILE','DBUS_SESSION_BUS_ADDRESS'])if(process.env[key])env[key]=process.env[key];
 const lib=path.join(runtime.root,'usr/lib'),lib64=path.join(runtime.root,'usr/lib/x86_64-linux-gnu'),py=pythonHome(runtime.root);
 const libs=[lib,lib64,process.env.LD_LIBRARY_PATH].filter(value=>value&&fs.existsSync(value));
 Object.assign(env,{
  PATH:'/usr/local/bin:/usr/bin:/bin',
  HOME:home,TMPDIR:temp,TEMP:temp,TMP:temp,
  PREFIX:path.join(runtime.root,'usr'),PATH_TO_FREECAD_LIBDIR:path.join(runtime.root,'usr/lib'),
  SSL_CERT_FILE:path.join(runtime.root,'usr/ssl/cacert.pem'),GIT_SSL_CAINFO:path.join(runtime.root,'usr/ssl/cacert.pem'),
  FONTCONFIG_FILE:env.FONTCONFIG_FILE||'/etc/fonts/fonts.conf',FONTCONFIG_PATH:env.FONTCONFIG_PATH||'/etc/fonts',
  XDG_CONFIG_HOME:path.join(home,'.config'),XDG_CACHE_HOME:path.join(home,'.cache'),XDG_DATA_HOME:path.join(home,'.local/share'),
  FREECAD_USER_HOME:home,FREECAD_USER_DATA:home,FREECAD_USER_TEMP:temp,
  FORMNARO_FREECAD_JOB:job,FORMNARO_CAD_ISOLATION:isolation(),
  PYTHONDONTWRITEBYTECODE:'1',PYTHONNOUSERSITE:'1',
  LANG:env.LANG||'C.UTF-8',
 });
 if(py)env.PYTHONHOME=py;
 if(libs.length)env.LD_LIBRARY_PATH=libs.join(':');
 const hasDisplay=!!(env.DISPLAY||env.WAYLAND_DISPLAY);
 Object.assign(env,{QT_QPA_PLATFORM:gui?(env.DISPLAY?'xcb':env.WAYLAND_DISPLAY?'wayland':'offscreen'):'offscreen'});
 return {env,home,temp};
}
function sandboxArgs(runtime,job,exe,worker){
 const args=['--ro-bind','/','/','--dev','/dev','--proc','/proc','--tmpfs','/tmp'];
 // The private home and job directory are the only writable paths. When X11 is
 // used, its socket directory must survive the /tmp mask for GUI document jobs.
 const x11='/tmp/.X11-unix';
 if(fs.existsSync(x11))args.push('--ro-bind',x11,x11);
 if(fs.existsSync('/dev/dri'))args.push('--ro-bind','/dev/dri','/dev/dri');
 args.push('--bind',job,job,'--unshare-net','--unshare-pid','--unshare-ipc','--unshare-uts','--die-with-parent','--chdir',job,exe,worker);
 return args;
}
async function execute(command,args,{cwd,env,signal,timeout=300000}={}){
 signal?.throwIfAborted();
 return new Promise((resolve,reject)=>{
  let log='',timedOut=false;
  const child=spawn(command,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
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
   else{if(process.env.FORMNARO_CAD_DEBUG==='1')console.error('[freecad-linux] '+log.slice(-8000));resolve(log);}
  });
 });
}
async function run({exe,runtime,job,worker,gui=false,signal,timeout=300000}){
 const {env}=environment(runtime,job,gui);
 const sandbox=bwrapAvailable();
 try{
  await execute(sandbox?'bwrap':exe,sandbox?sandboxArgs(runtime,job,exe,worker):[worker],{cwd:job,env,signal,timeout});
 }catch(error){
  // The workers place the native traceback in process.log on failures.
  try{const file=path.join(job,'process.log'),stat=await fsp.lstat(file);if(stat.isFile()&&!stat.isSymbolicLink()&&stat.size<=64000)error.message+='\n'+(await fsp.readFile(file,'utf8')).slice(-12000);}catch{}
  throw error;
 }
}
module.exports={run,isolation,bwrapAvailable};
