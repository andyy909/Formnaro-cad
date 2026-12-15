const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const {loadDesktopTestModules}=require('./fixtures/load-desktop-test-modules.cjs');
test('The desktop service shares one profile across CAD and converter and cancellation belongs to its requester',async t=>{
  const handlers=new Map(),webContents={on(){},send(){}},win=Object.assign(new (require('node:events').EventEmitter)(),{webContents,isDestroyed:()=>false}),received=[];let release;
  const directory=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-shared-ai-service-'));
  const electron={app:{getPath:()=>directory},ipcMain:{handle:(name,fn)=>handlers.set(name,fn),on(){}},safeStorage:{isEncryptionAvailable:()=>false}};
  t.mock.method(require('../backend/ai-provider.cjs'),'generate',async(config,key,args,signal)=>{
    received.push({config,key,args,signal});
    return new Promise((resolve,reject)=>{
      release=resolve;
      signal.addEventListener('abort',()=>reject(Object.assign(Error('cancelled'),{name:'AbortError'})));
    });
  });
  loadDesktopTestModules(electron,{loadPreload:false}).installDesktopAI(win,{settingsFile:path.join(directory,'ai-settings.json')});
  const call=(name,args)=>handlers.get('cad-ai:'+name)({sender:webContents},args);
  const config={protocol:'responses',baseUrl:'https://example.invalid/v1',model:'common-model',reasoningEffort:'high',rememberKey:false,bridgeEnabled:false};
  assert.equal((await call('save',{config,key:'synthetic-test-key'})).ok,true);
  const cad=call('generate',{domain:'cad'});await new Promise(r=>setImmediate(r));assert.equal(received[0].key,'synthetic-test-key');assert.equal((await call('generate',{domain:'converter',requestId:'other'})).ok,false);
  assert.equal((await call('cancel',{requestId:'other'})).value,false);assert.equal(received[0].signal.aborted,false);release({message:'CAD'});assert.equal((await cad).value.message,'CAD');
  const converter=call('generate',{domain:'converter',requestId:'converter-owned'});await new Promise(r=>setImmediate(r));assert.deepEqual(received[1].config,received[0].config);assert.equal(received[1].key,received[0].key);
  assert.equal((await call('cancel')).value,false);assert.equal(received[1].signal.aborted,false);assert.equal((await call('save',{config,key:''})).ok,false);assert.equal((await call('cancel',{requestId:'converter-owned'})).value,true);assert.equal((await converter).ok,false);
  const settings=(await call('get')).value;assert.equal(settings.hasKey,true);assert.ok(!JSON.stringify(settings).includes('synthetic-test-key'));assert.ok(!fs.readFileSync(path.join(directory,'ai-settings.json'),'utf8').includes('synthetic-test-key'));
});
test('Both AI domains use exactly the same Responses/chat transport with distinct contracts and unchanged provider configuration',async()=>{
  const {generate}=require('../backend/ai-provider.cjs'),calls=[];
  const mock=http.createServer(async(req,res)=>{const chunks=[];for await(const c of req)chunks.push(c);const body=JSON.parse(Buffer.concat(chunks));calls.push({path:req.url,body,authorization:req.headers.authorization});const messages=body.input??body.messages,raw=typeof messages==='string'?messages:messages.at(-1).content;const text=typeof raw==='string'?raw:raw[0].text,scene=JSON.parse(text.match(/Current scene \(data\):\n([\s\S]*?)\nUser task:/)[1]);const answer=JSON.stringify({revision:scene.revision,commands:[{op:'protect',regions:[2],enabled:true}]});res.setHeader('Content-Type','application/json');res.end(JSON.stringify(body.instructions?{output:[{type:'message',content:[{type:'output_text',text:answer}]}]}:{choices:[{message:{content:answer}}]}));});await new Promise(r=>mock.listen(0,'127.0.0.1',r));
  try{for(const protocol of ['responses','chat'])for(const domain of ['cad','converter']){const config={protocol,baseUrl:'http://127.0.0.1:'+mock.address().port+'/v1',model:'common-model'},before=JSON.stringify(config);await generate(config,'synthetic-test-key',{domain,prompt:'Schützen',scene:{revision:'same-revision'},context:{domain},chat:true});assert.equal(JSON.stringify(config),before);const c=calls.at(-1);assert.equal(c.authorization,'Bearer synthetic-test-key');assert.equal(c.body.model,'common-model');assert.equal(c.path,protocol==='responses'?'/v1/responses':'/v1/chat/completions');const system=c.body.instructions??c.body.messages[0].content;assert.match(system,domain==='converter'?/region assistant/:/CAD assistant/);}
    for(const protocol of ["responses","chat"]){const memory="FULL USER NOTES\n".repeat(1000);await generate({protocol,baseUrl:"http://127.0.0.1:"+mock.address().port+"/v1",model:"common-model"},"synthetic-test-key",{domain:"converter",prompt:"Automatisch",scene:{revision:"automatic"},context:{workflow:"automatic"},modelingContext:memory,chat:true});const body=calls.at(-1).body,system=body.instructions??body.messages[0].content;assert.ok(system.includes(memory));assert.match(system,/authorized automatic/);assert.ok(!system.includes("only explicit user Apply commits region corrections"));}
    const before=calls.length;await assert.rejects(generate({model:'x'},'synthetic-test-key',{domain:'unknown'}),/Unknown AI domain/);assert.equal(calls.length,before);
  }finally{mock.closeAllConnections();await new Promise(r=>mock.close(r));}
});
