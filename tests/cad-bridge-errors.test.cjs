const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {loadDesktopTestModules}=require('./fixtures/load-desktop-test-modules.cjs');

test('Native error codes cross the original preload and desktop RPC into real HTTP conflicts, retaining legacy compatibility',async()=>{
  const work=path.resolve(__dirname,'../work/cad-v011');fs.mkdirSync(work,{recursive:true});const fixture=fs.mkdtempSync(path.join(work,'bridge-errors-')),handlers=new Map(),mainListeners=new Map(),rendererListeners=new Map(),webContents={send:(channel,request)=>rendererListeners.get(channel)?.({},request),on:()=>{}},win=Object.assign(new (require('node:events').EventEmitter)(),{webContents,isDestroyed:()=>false});let desktop;
  const electron={app:{getPath:()=>fixture},safeStorage:{isEncryptionAvailable:()=>false},ipcMain:{handle:(name,fn)=>handlers.set(name,fn),on:(name,fn)=>mainListeners.set(name,fn)},ipcRenderer:{on:(name,fn)=>rendererListeners.set(name,fn),removeListener:(name,fn)=>{if(rendererListeners.get(name)===fn)rendererListeners.delete(name);},send:(name,value)=>mainListeners.get(name)?.({sender:webContents},value)},contextBridge:{exposeInMainWorld:(name,value)=>{if(name==='offlinecadDesktop')desktop=value;}}};
  const installed=loadDesktopTestModules(electron).installDesktopAI(win,{settingsFile:path.join(fixture,'ai-settings.json')});
  desktop.onAutomation((_method,args)=>{if(args.revision==='legacy')throw Error('STALE_REVISION: older renderer');if(args.revision==='success')return {format:'FormnaroAutomationReply',version:1,ok:true,value:{applied:true}};return {format:'FormnaroAutomationReply',version:1,ok:false,error:{message:'Die Übernahme gehört zu einer anderen Revision.',feedback:{code:'STALE_REVISION',message:'stale',commandIndex:2,target:{rootId:'part',path:[]},retryable:false,applied:false},code:args.revision==='invalid-code'?'unsafe\ncode':'STALE_REVISION'}};});
  const event={sender:webContents},save=handlers.get('cad-ai:save');
  try{
    const enabled=await save(event,{config:{bridgeEnabled:true},clearKey:true});assert.equal(enabled.ok,true);assert.equal(enabled.value.hasKey,false);
    const descriptor=JSON.parse(fs.readFileSync(path.join(fixture,'ai-bridge.json'),'utf8'));
    for(const [revision,status,code] of [['native',409,'STALE_REVISION'],['legacy',409,undefined],['invalid-code',400,undefined]]){
      const response=await fetch(descriptor.url+'/v1/apply',{method:'POST',headers:{Authorization:'Bearer '+descriptor.token,'Content-Type':'application/json'},body:JSON.stringify({previewId:'isolated-fixture',revision})});const body=await response.json();assert.equal(response.status,status);assert.equal(body.code,code);assert.equal(typeof body.error,'string');if(revision==='native'){assert.equal(body.feedback.commandIndex,2);assert.equal(body.feedback.retryable,false);assert.equal(body.feedback.target.rootId,'part');}
    }
    const success=await fetch(descriptor.url+'/v1/apply',{method:'POST',headers:{Authorization:'Bearer '+descriptor.token,'Content-Type':'application/json'},body:JSON.stringify({revision:'success'})});assert.equal(success.status,200);assert.deepEqual(await success.json(),{applied:true});
  }finally{await save(event,{config:{bridgeEnabled:false},clearKey:true});await installed.syncBridge();assert.equal(fs.existsSync(path.join(fixture,'ai-bridge.json')),false);}
});
