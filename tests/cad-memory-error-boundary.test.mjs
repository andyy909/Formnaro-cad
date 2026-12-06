import test from 'node:test';import assert from 'node:assert/strict';
import {createCadWorkerRuntime} from '../src/cad-worker-runtime.js';import {createCadProject,cadProjectRevision} from '../src/cad-project.js';
import {createCadWorkerClient} from '../src/cad-worker-client.js';
import {loadCadKernel} from '../src/cad-kernel-loader.js';

test('failed CAD request retires a worker already above the retirement threshold',async()=>{
 const project=createCadProject(),revision=cadProjectRevision(project);let finish;const done=new Promise(resolve=>{finish=resolve;});
 const runtime=createCadWorkerRuntime({createKernel:()=>loadCadKernel({print:()=>{},printErr:()=>{}}),memoryPolicy:{retireBytes:1,stopBytes:2*1024**3},postMessage:value=>{if(value.type==='error')finish(value);}});
 try{runtime.receive({type:'initialize',generation:1,confirmed:project});runtime.receive({type:'compute',id:1,generation:1,revision,request:{job:'invalid',project}});const result=await done;assert.equal(result.code,'CAD_ERROR');assert.equal(result.recycleWorker,true);assert.ok(Array.isArray(result.proofs));}finally{runtime.dispose();}
});
test('native tolerance error preserves measured value, limit and phase across runtime reply',async()=>{
 const project=createCadProject(),revision=cadProjectRevision(project);let reply;const done=new Promise(resolve=>{reply=resolve;});const runtime=createCadWorkerRuntime({createKernel:async()=>{throw Object.assign(Error('native failure'),{code:'CAD_TOPOLOGY_TOLERANCE',measuredTolerance:.0000647,allowedTolerance:.00005,cadPhase:'nut-subtraction'});},postMessage:value=>{if(value.type==='error')reply(value);}});runtime.receive({type:'initialize',generation:1,confirmed:project});runtime.receive({type:'compute',id:1,generation:1,revision,request:{job:'rebuild',project}});const value=await done;assert.equal(value.feedback.measuredTolerance,.0000647);assert.equal(value.feedback.allowedTolerance,.00005);assert.equal(value.feedback.phase,'nut-subtraction');runtime.dispose();
});
test('controlled budget retirement carries proofs into next private worker initialization',async()=>{
 const workers=[],proofs=[['native-key',{brepDigest:'digest',stats:{volume:1}}]],client=createCadWorkerClient({confirmed:()=>createCadProject(),createWorker:()=>{const worker={sent:[],postMessage:value=>worker.sent.push(value),terminate:()=>{}};workers.push(worker);return worker;}});const pending=client.run({job:'query'},{revision:'current'}),request=workers[0].sent[1];workers[0].onmessage({data:{...request,type:'error',code:'CAD_MEMORY_BUDGET',message:'budget',recycleWorker:true,proofs}});await assert.rejects(pending,{code:'CAD_MEMORY_BUDGET'});const next=client.run({job:'query'},{revision:'current'});assert.deepEqual(workers[1].sent[0].proofs,proofs);workers[1].onmessage({data:{...workers[1].sent[1],type:'result',result:{ok:true}}});assert.deepEqual(await next,{ok:true});client.dispose();
});
