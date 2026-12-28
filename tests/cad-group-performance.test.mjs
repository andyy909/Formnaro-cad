import test from 'node:test';
import assert from 'node:assert/strict';
import {loadCadKernel} from '../src/cad-kernel-loader.js';
import {cadColorPartsNative} from '../src/cad-analysis-native.js';
import {createCadCache} from '../src/cad-worker-client.js';
import {createCadService} from '../src/cad-service.js';
import {createCadTransactions} from '../src/cad-transactions.js';
import {createCadToolsNative} from '../src/cad-tools-native.js';
import {createCadProject,parseCadProject,serializeCadProject} from '../src/cad-project.js';
import {cadIdentity} from '../src/cad-affine.js';
import {cadFuseMany,cadBoolean,cadVolume,validateCadSolid,writeCadBrep} from '../src/cad-native-kernel.js';
import {createCadJoint} from '../src/cad-joints-data.js';
const oc=await loadCadKernel({print:()=>{},printErr:()=>{}}),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-5,`${a} != ${b}`);
// OCCT marks a TShape non-free when it becomes a compound child. This
// ownership flag is not geometry; all other bytes must remain unchanged.
const geometryBytes=shape=>writeCadBrep(oc,shape).replace(/\n[01]([01]{6})\n/g,'\n$1\n');
function fixture(service,{spacing=3,affine=false,holes=false}={}){
 return createCadProject({nodes:Array.from({length:7},(_,i)=>{
  const transform=affine?[-1.2,0,0,0,.3,.8,0,0,.1,.2,1.1,0,-i*spacing,0,0,1]:cadIdentity();if(!affine)transform[12]=i*spacing;
  return service.nativeNode({type:'box',size:[4,4,4]},{id:'p'+i,transform,solid:!holes,color:i%2?'#ff7700':'#3366aa'});
 })});
}
test('Balanced native union preserves material, bounds and operands for overlaps, contacts, gaps and affine frames',()=>{
 const service=createCadService({oc});try{for(const spacing of [3,4,12])for(const affine of [false,true]){
  const p=fixture(service,{spacing,affine}),shapes=p.nodes.map(service.worldShape),before=shapes.map(geometryBytes);let result,reference;
  try{
   result=cadFuseMany(oc,shapes,{balanced:true});reference=cadFuseMany(oc,shapes);const actual=validateCadSolid(oc,result),expected=validateCadSolid(oc,reference);near(actual.volume,expected.volume);assert.equal(actual.solids,expected.solids);assert.deepEqual(actual.bounds,expected.bounds);
   for(const [left,right] of [[result,reference],[reference,result]]){const difference=cadBoolean(oc,'difference',left,right,{allowEmpty:true});try{assert.ok(!difference||cadVolume(oc,difference)<1e-7);}finally{difference?.delete();}}
   assert.deepEqual(shapes.map(geometryBytes),before);
  }finally{result?.delete();reference?.delete();shapes.forEach(s=>s.delete());}
 }}finally{service.dispose();}
});
test('Group preview, source editing, suppression, dissolve, reload and Undo preserve exact source data',async()=>{
 const service=createCadService({oc});try{for(const holes of [false,true]){
  const p=await service.rebuild(fixture(service,{holes})),store=createCadTransactions({initial:p,build:p=>service.rebuild(p)}),tools=createCadToolsNative({oc,service,transactions:store}),before=store.serialize();
  const preview=await tools.previewGroup({ids:p.nodes.map(n=>n.id),id:'g',revision:store.revision()});assert.equal(store.serialize(),before);store.apply(preview);const grouped=store.serialize(),root=store.snapshot().nodes[0];near(root.stats.volume,352);assert.equal(root.solid,!holes);assert.deepEqual(root.children,p.nodes);assert.equal(store.state().undo,1);
  store.undo();assert.equal(store.serialize(),before);store.redo();assert.equal(store.serialize(),grouped);
  assert.equal(serializeCadProject(await service.rebuild(parseCadProject(grouped))),grouped);
  store.apply(await tools.previewSuppressSource({groupId:'g',path:['p3'],suppressed:true,revision:store.revision()}));near(store.snapshot().nodes[0].stats.volume,320);store.undo();assert.equal(store.serialize(),grouped);
  store.apply(await tools.previewEditSource({groupId:'g',path:['p0'],patch:{recipe:{type:'box',size:[6,4,4]}},revision:store.revision()}));assert.ok(store.snapshot().nodes[0].stats.volume>352);store.undo();assert.equal(store.serialize(),grouped);
  store.apply(await tools.previewDissolve({id:'g',revision:store.revision()}));assert.equal(store.serialize(),before);
 }}finally{service.dispose();}
});
test('Group and dissolve guard only removed joint root endpoints and keep confirmed project unchanged on rejection',async()=>{
 const service=createCadService({oc});try{
  const p=await service.rebuild(fixture(service));
  p.joints=createCadJoint(p,{id:'ab',kind:'fixed',parentId:'p0',childId:'p1',origin:[1.5,0,0]});
  const jointProject=await service.rebuild(p),store=createCadTransactions({initial:jointProject,build:p=>service.rebuild(p)}),tools=createCadToolsNative({oc,service,transactions:store});
  const initial=store.serialize(),depth=store.state().undo;
  assert.throws(()=>tools.previewGroup({ids:['p0','p1'],id:'bad-group',revision:store.revision()}),{code:'JOINT_GROUP_ENDPOINT'});
  assert.equal(store.serialize(),initial);assert.equal(store.state().undo,depth);assert.equal(store.state().busy,false);
  const allowed=await tools.previewGroup({ids:['p2','p3'],id:'unrelated-group',revision:store.revision()});store.apply(allowed);
  const grouped=store.snapshot(),group=grouped.nodes.find(n=>n.id==='unrelated-group');
  const blocked=structuredClone(grouped);blocked.joints=createCadJoint(blocked,{id:'group-joint',kind:'fixed',parentId:group.id,childId:'p4',origin:[10.5,0,0]});
  const blockedStore=createCadTransactions({initial:blocked,build:p=>service.rebuild(p)}),blockedTools=createCadToolsNative({oc,service,transactions:blockedStore});
  const beforeBlocked=blockedStore.serialize(),blockedDepth=blockedStore.state().undo;
  assert.throws(()=>blockedTools.previewDissolve({id:group.id,revision:blockedStore.revision()}),{code:'JOINT_DISSOLVE_ENDPOINT'});
  assert.equal(blockedStore.serialize(),beforeBlocked);assert.equal(blockedStore.state().undo,blockedDepth);assert.equal(blockedStore.state().busy,false);
  const dissolveStore=createCadTransactions({initial:grouped,build:p=>service.rebuild(p)}),dissolveTools=createCadToolsNative({oc,service,transactions:dissolveStore});
  const beforeDissolve=dissolveStore.serialize(),beforeDepth=dissolveStore.state().undo;
  const unrelatedDissolve=await dissolveTools.previewDissolve({id:group.id,revision:dissolveStore.revision()});dissolveStore.apply(unrelatedDissolve);
  assert.equal(dissolveStore.snapshot().nodes.some(n=>n.id===group.id),false);assert.equal(dissolveStore.snapshot().joints.joints[0].id,'ab');
 }finally{service.dispose();}
});
test('Failed balanced calculation falls back; persistent failures leave the confirmed transaction unchanged',async()=>{
 const service=createCadService({oc});try{
  const p=await service.rebuild(fixture(service)),store=createCadTransactions({initial:p,build:p=>service.rebuild(p)}),tools=createCadToolsNative({oc,service,transactions:store}),before=store.serialize(),original=oc.BRepAlgoAPI_Fuse.prototype.Build;let calls=0;
  try{oc.BRepAlgoAPI_Fuse.prototype.Build=function(...args){if(++calls===3)throw Error('Injected group failure');return original.apply(this,args);};const preview=await tools.previewGroup({ids:p.nodes.map(n=>n.id),id:'g',revision:store.revision()});assert.ok(calls>3);near(preview.project.nodes[0].stats.volume,352);}
  finally{oc.BRepAlgoAPI_Fuse.prototype.Build=original;}
  const fresh=createCadService({oc}),failedStore=createCadTransactions({initial:p,build:p=>fresh.rebuild(p)}),failedTools=createCadToolsNative({oc,service:fresh,transactions:failedStore});
  try{oc.BRepAlgoAPI_Fuse.prototype.Build=function(){throw Error('Persistent group failure');};await assert.rejects(failedTools.previewGroup({ids:p.nodes.map(n=>n.id),id:'g',revision:failedStore.revision()}),/Persistent group failure/);assert.equal(failedStore.serialize(),before);assert.equal(failedStore.state().undo,0);assert.equal(failedStore.state().busy,false);}
  finally{oc.BRepAlgoAPI_Fuse.prototype.Build=original;fresh.dispose();}
  assert.equal(store.serialize(),before);assert.equal(store.state().undo,0);assert.equal(store.state().busy,false);store.apply(await tools.previewGroup({ids:p.nodes.map(n=>n.id),id:'g',revision:store.revision()}));near(store.snapshot().nodes[0].stats.volume,352);
 }finally{service.dispose();}
});

test('Editing one child reuses only identical balanced subtrees and matches a full native rebuild',async()=>{
 const service=createCadService({oc});
 const proto=oc.BRepAlgoAPI_Fuse.prototype,original=proto.Build;
 let calls=0;
 try{
  proto.Build=function(...args){calls++;return original.apply(this,args);};
  for(const affine of [false,true]){
   const children=fixture(service,{affine}).nodes;
   const group={...children[0],source:'group',operation:'union',children,id:'root',transform:cadIdentity()};
   delete group.recipe;
   const initial=createCadProject({nodes:[group]});
   calls=0;
   const before=await service.rebuild(initial),fullCalls=calls;
   const originalText=serializeCadProject(before);
   assert.equal(fullCalls,children.length-1);
   for(const [index,dx] of [[0,.22],[6,-.13],[2,.19]]){
    const draft=structuredClone(before);
    draft.nodes[0].children[index].transform[12]+=dx;
    calls=0;
    const updated=await service.rebuild(draft,{baseline:before});
    assert.ok(calls>0&&calls<fullCalls,`expected fewer than ${fullCalls} Fuse builds, got ${calls}`);
    const changed=updated.nodes[0],parts=changed.children.map(service.worldShape);
    let reference,actual;
    try{
     reference=cadFuseMany(oc,parts,{balanced:true});
     assert.equal(changed.brep.data,writeCadBrep(oc,reference));
     actual=service.worldShape(changed);
     const proof=validateCadSolid(oc,reference);
     assert.equal(changed.stats.solids,proof.solids);
     near(changed.stats.volume,proof.volume);
     assert.deepEqual(changed.stats.bounds,{min:proof.bounds.min,max:proof.bounds.max});
     for(const [a,b] of [[actual,reference],[reference,actual]]){
      const diff=cadBoolean(oc,'difference',a,b,{allowEmpty:true});
      try{assert.ok(!diff||Math.abs(cadVolume(oc,diff))<1e-7);}
      finally{diff?.delete();}
     }
    }finally{actual?.delete();reference?.delete();parts.forEach(p=>p.delete());}
    assert.equal(serializeCadProject(before),originalText);
   }
   service.releaseCaches();
   const fresh=structuredClone(before);
   fresh.nodes[0].children[0].transform[12]+=.11;
   calls=0;await service.rebuild(fresh);
   assert.equal(calls,fullCalls);
  }
 }finally{proto.Build=original;service.dispose();}
});

test('Curved group edits match a fresh service through cache eviction, disconnection and rejoining',async()=>{
 const service=createCadService({oc,maxEntries:3});
 try{
  const children=Array.from({length:8},(_,i)=>{
   const transform=cadIdentity();transform[12]=i*3;
   return service.nativeNode({type:i%2?'cylinder':'box',size:[4,4,4]},{id:'c'+i,transform});
  });
  const group={...children[0],source:'group',id:'g',operation:'union',children};
  delete group.recipe;
  const initial=createCadProject({nodes:[group]});
  for(const [index,x] of [[0,0],[0,.25],[7,28],[7,21],[4,12.25]]){
   initial.nodes[0].children[index].transform[12]=x;
   const built=await service.rebuild(initial);
   const cold=createCadService({oc,maxBytes:1});
   try{
    const reference=await cold.rebuild(initial);
    assert.equal(built.nodes[0].stats.solids,x===28?2:1);
    assert.ok(serializeCadProject(built)===serializeCadProject(reference),'source, BRep or placement differs');
   }finally{cold.dispose();}
  }
 }finally{service.dispose();}
});

test('Display reuses the remaining native color regions only with identical geometry and source order',async()=>{
 const service=createCadService({oc});
 try{
  const children=Array.from({length:8},(_,i)=>{
   const transform=cadIdentity(); transform[12]=i*8;
   return service.nativeNode({type:'box',size:[4,4,4]},{id:'color'+i,name:'Part '+i,transform,color:i%2?'#ff7700':'#3366aa'});
  });
  const group={...children[0],source:'group',operation:'union',children,id:'root',multicolor:true,transform:cadIdentity()};
  delete group.recipe;
  const before=await service.rebuild(createCadProject({nodes:[group]}));
  const cache=createCadCache();
  let hits=0,displayHits=0;
  const regionCache={set:cache.set,get(key){
   const value=cache.get(key);
   if(value && key.startsWith('["display-remainder",')) hits++;
   if(value && key.startsWith('display:')) displayHits++;
   return value;
  }};
  function parts(root,options){
   const result=cadColorPartsNative(oc,root,options);
   try{return result.map(({shape,name,color,opacity,displayBrep})=>({name,color,opacity,brep:displayBrep??writeCadBrep(oc,shape),volume:cadVolume(oc,shape)}));}
   finally{result.forEach(p=>p.shape.delete());}
  }
  const warm=project=>parts(project.nodes[0],{display:true,regionCache});
  const fresh=project=>parts(project.nodes[0],{display:true});
  assert.deepEqual(warm(before),fresh(before));
  const draft=structuredClone(before);
  draft.nodes[0].children[1].transform[12]+=0.5;
  Object.assign(draft.nodes[0].children[6],{name:'Updated',color:'#abcdef',opacity:0.6});
  const moved=await service.rebuild(draft,{baseline:before});
  assert.deepEqual(warm(moved),fresh(moved));
  assert.equal(hits,1);
  assert.deepEqual(warm(moved),fresh(moved));
  assert.equal(displayHits,1,'an identical display can reuse the complete partition');
  assert.deepEqual(parts(moved.nodes[0],{regionCache}),parts(moved.nodes[0],{}));
  assert.equal(hits,1,'export never consumes a display remainder');
  assert.equal(displayHits,1,'export never consumes a display-only partition');
  const reordered=structuredClone(moved),sources=reordered.nodes[0].children;
  [sources[6],sources[7]]=[sources[7],sources[6]];
  const changed=await service.rebuild(reordered,{baseline:moved});
  assert.deepEqual(warm(changed),fresh(changed));
  assert.equal(hits,1,'ordered input must match');
  const cut=structuredClone(before);
  cut.nodes[0].children.push({...structuredClone(children[7]),id:'cutter',solid:false});
  const drilled=await service.rebuild(cut,{baseline:before});
  assert.deepEqual(warm(drilled),fresh(drilled));
  assert.equal(hits,1,'a different remaining body invalidates the reuse');
 }finally{service.dispose();}
});

test('Threaded union display preserves overlapping source priority and does not populate export regions',async()=>{
 const service=createCadService({oc});
 try{
  const children=fixture(service).nodes.slice(0,2);
  const transform=cadIdentity(); transform[12]=16;
  children.push(service.nativeNode({type:'thread',size:[8,8,2.5],params:{length:2.5,leadIn:0.2}},
   {id:'spindle',name:'Spindle',color:'#abcdef',transform}));
  const group={...children[0],source:'group',operation:'union',children,id:'root',multicolor:true,transform:cadIdentity()};
  delete group.recipe;
  const project=await service.rebuild(createCadProject({nodes:[group]}));
  const root=project.nodes[0],before=serializeCadProject(project),regions=new Map();
  const parts=cadColorPartsNative(oc,root,{display:true,regionCache:regions});
  try{
   assert.equal(regions.size,0);
   assert.deepEqual(parts.map(p=>p.color),children.map(p=>p.color));
   near(cadVolume(oc,parts[0].shape),64);
   near(cadVolume(oc,parts[1].shape),48);
   near(cadVolume(oc,parts[2].shape),root.children[2].stats.volume);
   near(parts.reduce((v,p)=>v+cadVolume(oc,p.shape),0),root.stats.volume);
   assert.equal(serializeCadProject(project),before);
  }finally{parts.forEach(p=>p.shape.delete());}
 }finally{service.dispose();}
});
