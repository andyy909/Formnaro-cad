'use strict';
const {execFile}=require('node:child_process');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const executable=path.join(os.homedir(),'.local','bin',process.platform==='win32'?'claude.exe':'claude');
const isolated=['--restricted','--settings',JSON.stringify({fastMode:false,disableAllHooks:true}),'--strict-mcp-config','--setting-sources',''];
// The CLI lists only current aliases. Keep exact versions verified on Pro as well.
// Never offer Fable, fast mode, or paid extended-context variants.
const versions={
 sonnet:['5-6','5-5','5','4-6'],
 opus:['5-6','5-5','5','4-8','4-7','4-6','4-5'],
 haiku:['5-5','4-5']
};
const models=Object.entries(versions).flatMap(([family,list])=>list.map(version=>({
 id:'claude-'+family+'-'+version,
 name:'Claude '+family[0].toUpperCase()+family.slice(1)+' '+version.replace('-','.'),
 input_modalities:['text','image']
})));
const defaultModel=models[0].id;
const allowed=id=>models.some(m=>m.id===id);
function checkEnvironment(env){
 if(Object.keys(env).some(k=>env[k]&&/^(ANTHROPIC_|CLAUDE_CODE_(USE_|OAUTH|API_|.*TOKEN)|CLAUDE_CONFIG_DIR)/i.test(k)))
  throw Error('Claude Code gestoppt. Abweichende Anmeldung oder API-Konfiguration erkannt.');
}
function checkAccount(info){
 if(info.loggedIn!==true||info.authMethod!=='claude.ai'||info.apiProvider!=='firstParty'||info.subscriptionType!=='pro'||info.apiKeySource)
  throw Error('Claude Code benötigt ein direkt angemeldetes Claude-Pro-Konto. Bitte claude auth login ausführen.');
}
function run(args,input,signal){
 checkEnvironment(process.env);
 signal?.throwIfAborted();
 const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(USERPROFILE|HOME|PATH|PATHEXT|SYSTEMROOT|COMSPEC|TEMP|TMP|APPDATA|LOCALAPPDATA|PROGRAMFILES.*|PROGRAMDATA|HOMEDRIVE|HOMEPATH|WINDIR|USERNAME)$/i.test(k)));
 env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC='1';
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-pro-'));
 return new Promise((resolve,reject)=>{
  const child=execFile(executable,[...isolated,...args],{cwd,env,signal,windowsHide:true,timeout:input?300000:15000,maxBuffer:16000000},(error,out,err)=>{
   if(signal?.aborted)return reject(signal.reason);
   let result;
   try{result=input?out.trim().split('\n').map(line=>JSON.parse(line)).find(event=>event.type==='result'):JSON.parse(out);}catch{}
   if(error||!result||result.is_error||result.subtype?.startsWith('error')){
    const reason=String(result?.result||err||'');
    if(/selected model|model.*not available|model.*not found/i.test(reason))return reject(Error('Dieses Claude-Modell ist nicht verfügbar. Bitte eine andere Version wählen.'));
    if(/usage limit|rate limit|out of.*usage|credits|resets|hit your limit/i.test(reason))return reject(Error('Claude-Pro-Limit erreicht. Bitte bis zur Freigabe warten.'));
    return reject(Error(error?.code==='ENOENT'?'Claude Code fehlt in ~/.local/bin.':input?'Claude Code konnte die Anfrage nicht abschließen. Zugang und Abo-Limit prüfen.':'Claude Code ist nicht angemeldet. Bitte claude auth login ausführen.'));
   }
   resolve(result);
  });
  child.stdin.on('error',()=>{});
  child.stdin.end(input);
 }).finally(()=>fs.rmSync(cwd,{recursive:true,force:true}));
}
async function status(signal){
 try{checkAccount(await run(['auth','status','--json'],null,signal));return {connected:true,error:''};}
 catch(error){signal?.throwIfAborted();return {connected:false,error:error.message};}
}
function message({system,user,input}){
 const content=[{type:'text',text:system}];
 for(const turn of [...input.history,{role:'user',text:user,images:input.images}]){
  content.push({type:'text',text:turn.role+': '+turn.text});
  for(const image of turn.images||[]){
   const match=/^data:(image\/(?:png|jpeg|gif|webp));base64,([A-Za-z0-9+/=]+)$/.exec(image);
   if(!match)throw Error('Ungültiges Bild für Claude Code.');
   content.push({type:'image',source:{type:'base64',media_type:match[1],data:match[2]}});
  }
 }
 return JSON.stringify({type:'user',message:{role:'user',content}})+'\n';
}
async function complete(envelope,signal){
 const {model,effort}=envelope;
 if(!allowed(model))throw Error('Claude Code benötigt eine freigegebene Pro-Modellversion.');
 const account=await status(signal);
 if(!account.connected)throw Error(account.error);
 const reply=await run(['-p','--model',model,...(effort?['--effort',effort]:[]),'--tools','','--disable-slash-commands','--no-session-persistence','--permission-mode','dontAsk','--system-prompt','You are the Formnaro CAD engine. Follow the supplied application contract. Return one JSON object only, without Markdown.','--input-format','stream-json','--output-format','stream-json','--verbose'],message(envelope),signal);
 if(reply.type!=='result'||typeof reply.result!=='string')throw Error('Ungültige Claude-Code-Antwort.');
 const reported=Object.keys(reply.modelUsage||{});
 if(reported.length&&!reported.includes(model))throw Error('Claude Code hat eine andere Modellversion gemeldet. Bitte die Modellauswahl prüfen.');
 return {text:reply.result,data:{model,usage:reply.usage}};
}
module.exports={models,defaultModel,allowed,status,complete,checkEnvironment,checkAccount,message};

