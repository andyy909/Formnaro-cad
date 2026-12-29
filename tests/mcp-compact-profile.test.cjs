const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),http=require('node:http');const {spawn}=require('node:child_process');const {ACPClient}=require('../backend/mistral-acp.cjs');
for(const runtime of ['node','python'])test(runtime+' compact and legacy MCP keep routing, command details and validation feedback',async()=>{
 const {cadAIContext}=await import('../src/cad-ai-context.js'),{compactCadContext,cadCommandReference}=await import('../src/cad-command-reference.js'),full=cadAIContext();full.agentUI.available=true;const calls=[];
 const server=http.createServer(async(req,res)=>{let body;const chunks=[];for await(const c of req)chunks.push(c);if(chunks.length)body=JSON.parse(Buffer.concat(chunks));const op=req.url.slice(4);calls.push({op,body});res.setHeader('Content-Type','application/json');if(op==='context')res.end(JSON.stringify(body?.profile==='compact'?compactCadContext(full):full));else if(op==='command_info')res.end(JSON.stringify(cadCommandReference(full,body??{})));else if(op==='preview'){res.writeHead(400);res.end(JSON.stringify({code:'INVALID_COMMAND',error:'unchanged full validation',feedback:{code:'INVALID_COMMAND',applied:false}}));}else res.end(JSON.stringify({ok:true}));});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const folder=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-profile-')),connection=path.join(folder,'connection.json');fs.writeFileSync(connection,JSON.stringify({url:'http://127.0.0.1:'+server.address().port,token:'a'.repeat(64)}));
 try{const sizes=[];for(const profile of ['full','compact']){const client=new ACPClient(runtime==='node'?{command:process.execPath,args:[path.resolve('backend/mistral-mcp.cjs'),connection,'--profile='+profile]}:{command:'python',args:[path.resolve('scripts/offlinecad_ai.py'),'--connection',connection,'--mcp','--profile',profile]});try{await client.call('initialize');const tools=(await client.call('tools/list')).tools;sizes.push(Buffer.byteLength(JSON.stringify(tools)));assert.ok(tools.some(t=>t.name==='offlinecad_command_info'));const context=JSON.parse((await client.call('tools/call',{name:'offlinecad_context',arguments:{}})).content[0].text);assert.equal(context.profile??'full',profile);const info=await client.call('tools/call',{name:'offlinecad_command_info',arguments:{command:'create',type:'thread'}});assert.equal(info.isError,false);assert.equal(JSON.parse(info.content[0].text).shape.type,'thread');const scene=await client.call('tools/call',{name:'offlinecad_scene',arguments:{ids:['root']}});assert.equal(scene.isError,false);assert.deepEqual(calls.at(-1),{op:'scene',body:{ids:['root']}});const failure=await client.call('tools/call',{name:'offlinecad_preview',arguments:{revision:'0123456789abcdef',commands:[{op:'unknown'}]}});assert.equal(failure.isError,true);assert.equal(JSON.parse(failure.content[0].text).code,'INVALID_COMMAND');for(const name of ['save','status','cancel','preview_result']){const value=await client.call('tools/call',{name:'offlinecad_'+name,arguments:{jobId:'j'}});assert.equal(value.isError,false,name);} }finally{await client.stop();}}assert.ok(sizes[1]<sizes[0]/5,JSON.stringify(sizes));if(runtime==='python'){const child=spawn('python',[path.resolve('scripts/offlinecad_ai.py'),'--connection',connection,'command_info']);let out='';child.stdout.on('data',chunk=>out+=chunk);assert.equal(await new Promise(resolve=>child.once('exit',resolve)),0);assert.ok(JSON.parse(out).commands.some(c=>c.command==='save'));assert.deepEqual(calls.at(-1),{op:'command_info',body:{}});}}
 finally{await new Promise(resolve=>server.close(resolve));fs.rmSync(folder,{recursive:true,force:true});}
});

test('Python MCP discovers checked edits through loopback and retains review and UI',async t=>{
 const {startBridge}=require('../backend/api-bridge.cjs');
 const {createCadAutomationAccess}=await import('../src/cad-automation-access.js');
 const access=createCadAutomationAccess({controller:{},onUI:()=>{}});
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'formnaro-direct-'));
 const calls=[];
 const bridge=await startBridge({directory,rpc:async(method,args)=>{
  if(method==='context')return access.context(args);
  assert.equal(method,'execute');calls.push(args);
  return {applied:true,revision:'1234567890abcdef'};
 }});
 t.after(async()=>{await bridge.close();fs.rmSync(directory,{recursive:true,force:true});});
 const client=new ACPClient({command:'python',args:[path.resolve('scripts/offlinecad_ai.py'),'--connection',path.join(directory,'ai-bridge.json'),'--mcp','--profile','compact']});
 try{
  await client.call('initialize');
  const tools=(await client.call('tools/list')).tools;
  for(const name of ['preview','apply','ui','execute','execute_start','execute_result'])assert(tools.some(t=>t.name==='offlinecad_'+name),name);
  const direct=tools.find(t=>t.name==='offlinecad_execute');
  assert.equal(direct.annotations.destructiveHint,true);
  assert(!direct.inputSchema.properties.patchPreviewId);
  const call=async(name,args)=>{
   const response=await client.call('tools/call',{name:'offlinecad_'+name,arguments:args});
   assert.equal(response.isError,false,response.content[0].text);return JSON.parse(response.content[0].text);
  };
  const args={revision:'1234567890abcdef',commands:[{op:'create',type:'box',size:[3,4,5]}]};
  assert((await call('execute',args)).applied);
  const {jobId}=await call('execute_start',args);
  assert((await call('execute_result',{jobId})).applied);
  assert.deepEqual(calls,[args,args]);
 }finally{await client.stop();}
});
