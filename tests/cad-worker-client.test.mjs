import test from 'node:test';
import assert from 'node:assert/strict';
import {createCadWorkerClient,createCadCache} from '../src/cad-worker-client.js';
function fixture(){const workers=[];const client=createCadWorkerClient({confirmed:()=>({name:'Bestätigt'}),createWorker:()=>{const worker={messages:[],stopped:false,postMessage(data){this.messages.push(data);},terminate(){this.stopped=true;},send(data){this.onmessage?.({data});}};workers.push(worker);return worker;}});return {workers,client};}
const response=(worker,result)=>{const request=worker.messages.at(-1);return {...request,type:'result',result};};

test('Explicit trim keeps small workers, defers busy large workers, then releases capacity',async()=>{
 const {workers,client}=fixture();assert.equal(client.trim(),false);
 const one=client.run({job:'command'},{revision:'a'}),old=workers[0];old.send({...response(old,1),heapBytes:600*1024*1024});assert.equal(await one,1);assert.equal(old.stopped,false);
 const two=client.run({job:'query'},{revision:'a'});assert.equal(client.trim(),true);assert.equal(old.stopped,false);old.send(response(old,2));assert.equal(await two,2);assert.equal(old.stopped,true);assert.equal(client.state().heapBytes,0);client.dispose();
});

test('Large CAD worker retires only after all queued replies, preserving results and next confirmed initialization',async()=>{
 const {workers,client}=fixture(),first=client.run({job:'command'},{revision:'a'}),second=client.run({job:'query'},{revision:'a'}),old=workers[0],one=old.messages[1],two=old.messages[2];
 old.send({...one,type:'result',result:'imported',recycleWorker:true});assert.equal(await first,'imported');assert.equal(old.stopped,false);
 old.send({...two,type:'result',result:'queried'});assert.equal(await second,'queried');assert.equal(old.stopped,true);assert.equal(client.state().running,0);
 const next=client.run({job:'display'},{revision:'b'});assert.deepEqual(workers[1].messages[0].confirmed,{name:'Bestätigt'});workers[1].send(response(workers[1],42));assert.equal(await next,42);client.dispose();
});

test('A failed large import can release its worker without changing error semantics',async()=>{
 const {workers,client}=fixture(),request=client.run({job:'command'},{revision:'a'});workers[0].send({...workers[0].messages[1],type:'error',code:'STL_LIMIT',message:'limit',recycleWorker:true});
 await assert.rejects(request,{code:'STL_LIMIT'});assert.equal(workers[0].stopped,true);assert.equal(client.state().loaded,false);client.dispose();
});

test('Fatal native trap terminates a poisoned kernel and subsequent work restarts from confirmed state',async()=>{
 const {workers,client}=fixture(),a=client.run({job:'command'},{revision:'a'}),b=client.run({job:'query'},{revision:'a'}),first=workers[0],request=first.messages[1];
 first.send({...request,type:'error',code:'CAD_KERNEL_FATAL',message:'Native trap'});await assert.rejects(a,{code:'CAD_KERNEL_FATAL'});await assert.rejects(b,{code:'CAD_KERNEL_FATAL'});assert.equal(first.stopped,true);assert.equal(client.state().running,0);
 const next=client.run({job:'query'},{revision:'a'});assert.deepEqual(workers[1].messages[0].confirmed,{name:'Bestätigt'});workers[1].send(response(workers[1],'Recovered'));assert.equal(await next,'Recovered');client.dispose();
});

test('CAD worker remains loaded across computations and ignores foreign revision responses',async()=>{
  const {workers,client}=fixture();const a=client.run({job:'build'},{revision:'a'}),worker=workers[0];assert.equal(worker.messages[0].type,'initialize');assert.deepEqual(worker.messages[0].confirmed,{name:'Bestätigt'});
  worker.send({...response(worker,'wrong'),revision:'foreign'});assert.equal(client.state().running,1);worker.send(response(worker,'A'));assert.equal(await a,'A');
  const b=client.run({job:'build'},{revision:'b'});assert.equal(workers.length,1);worker.send(response(worker,'B'));assert.equal(await b,'B');client.dispose();assert.equal(worker.stopped,true);
});

test('CAD abort terminates immediately and discards replies from a previous worker generation',async()=>{
  const {workers,client}=fixture(),controller=new AbortController();const a=client.run({job:'build'},{revision:'a',signal:controller.signal}),old=workers[0],savedHandler=old.onmessage,late=response(old,'Late');
  controller.abort();assert.equal(old.stopped,true);await assert.rejects(a,{name:'AbortError'});assert.equal(client.state().running,0);
  const b=client.run({job:'build'},{revision:'a'}),current=workers[1];savedHandler({data:late});assert.equal(client.state().running,1);assert.equal(current.messages[0].confirmed.name,'Bestätigt');current.send(response(current,'New'));assert.equal(await b,'New');client.dispose();
});

test('CAD worker crash releases pending requests and allows a clean restart from the confirmed model',async()=>{
  const {workers,client}=fixture(),a=client.run({}, {revision:'a'}),b=client.run({}, {revision:'a'});workers[0].onerror({message:'Kernel failed'});
  await assert.rejects(a,/Kernel failed/);await assert.rejects(b,/Kernel failed/);assert.equal(workers[0].stopped,true);
  const next=client.run({}, {revision:'a'});workers[1].send(response(workers[1],42));assert.equal(await next,42);client.dispose();await assert.rejects(client.run({}, {revision:'a'}),{name:'AbortError'});
});

test('CAD LRU keeps explicit entry/byte bounds during repeated editing and deletes handles once',()=>{
  const deleted=[],cache=createCadCache({maxEntries:3,maxBytes:10,dispose:value=>deleted.push(value)});
  cache.set('A',0,3);cache.set('B',1,3);cache.set('C',2,3);assert.equal(cache.get('A'),0);cache.set('D',3,3);assert.equal(cache.get('B'),undefined);assert.deepEqual(deleted,[1]);
  assert.equal(cache.set('A',999,11),false);assert.equal(cache.get('A'),0);
  for(let i=4;i<1004;i++){cache.set('edit',i,2);assert.ok(cache.state().entries<=3);assert.ok(cache.state().bytes<=10);}
  cache.clear();assert.equal(cache.state().bytes,0);assert.equal(new Set(deleted).size,deleted.length);assert.equal(deleted.length,1004);
});

const unionKey='ab'.repeat(32);
test('A union retry drains the old worker and repeats once on a fresh one with the exact identity',async()=>{
 const {workers,client}=fixture(),union=client.run({job:'command'},{revision:'a'}),queued=client.run({job:'query'},{revision:'a'}),old=workers[0],[,first,second]=old.messages;
 old.send({...first,type:'error',code:'INVALID_CAD_TOPOLOGY',message:'x',recycleWorker:true,retryExactUnion:unionKey});
 assert.equal(old.stopped,false);assert.equal(client.state().running,2);old.send({...second,type:'result',result:'queried'});assert.equal(await queued,'queried');
 assert.equal(old.stopped,true);assert.equal(workers.length,2);assert.deepEqual(workers[1].messages[0].exactUnions,[unionKey]);assert.deepEqual(workers[1].messages[1].exactUnions,[unionKey]);
 // The exact identity failed as well: report it instead of looping.
 workers[1].send({...workers[1].messages[1],type:'error',code:'INVALID_CAD_TOPOLOGY',message:'final',recycleWorker:true,retryExactUnion:unionKey});
 await assert.rejects(union,{code:'INVALID_CAD_TOPOLOGY',message:'final'});assert.equal(workers.length,2);
 // A known problematic union starts with its exact identity in later jobs.
 const later=client.run({job:'command'},{revision:'a'});assert.deepEqual(workers[2].messages[1].exactUnions,[unionKey]);workers[2].send(response(workers[2],1));assert.equal(await later,1);client.dispose();
});

test('A waiting union retry is rejected by cancellation, a worker crash and disposal',async()=>{
 for(const end of ['abort','crash','dispose']){
  const {workers,client}=fixture(),controller=new AbortController(),union=client.run({job:'command'},{revision:'a',signal:controller.signal}),queued=client.run({job:'query'},{revision:'a'}),old=workers[0],[,first]=old.messages;
  old.send({...first,type:'error',code:'INVALID_CAD_TOPOLOGY',message:'x',recycleWorker:true,retryExactUnion:unionKey});
  const settled=Promise.allSettled([union,queued]);
  if(end==='abort')controller.abort();else if(end==='crash')old.onerror({message:'crash'});else client.dispose();
  assert.deepEqual((await settled).map(v=>v.status),['rejected','rejected']);assert.equal(workers.length,1);assert.equal(client.state().running,0);client.dispose();
 }
});

test('A job with host calls and malformed retry keys are never repeated',async()=>{
 for(const host of [true,false]){
  const {workers,client}=fixture(),job=client.run({job:'command'},{revision:'a',host:async()=>1}),worker=workers[0],message=worker.messages[1];
  if(host)worker.send({...message,type:'hostRequest',callId:1,request:{}});
  worker.send({...message,type:'error',code:'INVALID_CAD_TOPOLOGY',message:'x',recycleWorker:true,retryExactUnion:host?unionKey:'not-a-key'});
  await assert.rejects(job,{code:'INVALID_CAD_TOPOLOGY'});assert.equal(workers.length,1);client.dispose();
 }
});

test('Union retries of one job are bounded',async()=>{
 const {workers,client}=fixture(),job=client.run({job:'command'},{revision:'a'}),settled=assert.rejects(job,{code:'INVALID_CAD_TOPOLOGY'});
 for(let i=0;i<10;i++){const worker=workers.at(-1),message=worker.messages[1];if(worker.stopped)break;worker.send({...message,type:'error',code:'INVALID_CAD_TOPOLOGY',message:'x',recycleWorker:true,retryExactUnion:String(i).repeat(64)});}
 await settled;assert.equal(workers.length,5);client.dispose();
});

test('A repeated display job offers no mesh of the previous worker and shows the new geometry',async()=>{
 const mesh=x=>({vertices:[x,0,0,1,0,0,0,1,0],normals:[0,0,1,0,0,1,0,0,1],triangles:[0,1,2],faceGroups:[0,3,1]}),record=(id,x)=>({id,kind:'cad',meshToken:'cad-mesh-1',...(x===undefined?{}:{mesh:mesh(x)})});
 const {workers,client}=fixture(),first=client.run({job:'display'},{revision:'a'}),old=workers[0];old.send(response(old,[record('a',111)]));await first;
 const reused=client.run({job:'display'},{revision:'a'}),repeated=client.run({job:'display'},{revision:'a'}),[,,one,two]=old.messages;
 assert.deepEqual(two.request.knownMeshes,['cad-mesh-1']);
 old.send({...two,type:'error',code:'INVALID_CAD_TOPOLOGY',message:'x',recycleWorker:true,retryExactUnion:unionKey});
 // The old worker still answers its own queued jobs from its own meshes.
 old.send({...one,type:'result',result:[record('a')]});assert.equal((await reused)[0].mesh.vertices[0],111);
 // Every worker numbers its meshes from 1 again.
 const fresh=workers[1],message=fresh.messages[1];assert.deepEqual(message.request.knownMeshes,[]);
 fresh.send({...message,type:'result',result:[record('b',222),record('c')]});
 const shown=await repeated;assert.deepEqual(shown.map(v=>v.mesh.vertices[0]),[222,222]);client.dispose();
});

test('A repeated display job never resolves a mesh token of the previous worker',async()=>{
 const {workers,client}=fixture(),first=client.run({job:'display'},{revision:'a'}),old=workers[0];
 old.send(response(old,[{id:'a',kind:'cad',meshToken:'cad-mesh-1',mesh:{vertices:[1,0,0,1,1,0,0,1,0],normals:[0,0,1,0,0,1,0,0,1],triangles:[0,1,2],faceGroups:[0,3,1]}}]));await first;
 const repeated=client.run({job:'display'},{revision:'a'});old.send({...old.messages[2],type:'error',code:'INVALID_CAD_TOPOLOGY',message:'x',recycleWorker:true,retryExactUnion:unionKey});
 const fresh=workers[1];fresh.send({...fresh.messages[1],type:'result',result:[{id:'b',kind:'cad',meshToken:'cad-mesh-1'}]});
 await assert.rejects(repeated,/Anzeigeverweis ist nicht mehr vorhanden/);client.dispose();
});
