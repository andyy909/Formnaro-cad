import test from 'node:test';import assert from 'node:assert/strict';import {Matrix4} from 'three';
import {createCadJoint,createCadJoints,validateCadJoints,compileCadJointMotion,cadJointProblems,remapCadJoints,applyCadJointRequest} from '../src/cad-joints-data.js';
import {cadIdentity,multiplyCadMatrices,cadPoint} from '../src/cad-affine.js';
const transform=(x=0,y=0,z=0)=>new Matrix4().makeTranslation(x,y,z).toArray();
const node=(id,matrix=transform())=>({id,kind:'cad',solid:true,transform:matrix,layerId:'default',folderId:null,stats:{bounds:{min:[-1,-1,-1],max:[1,1,1]}}});
const project=nodes=>({nodes,layers:[{id:'default',hidden:false,locked:false}],folders:[]});
const add=(p,options)=>p.joints=createCadJoint(p,options),near=(a,b)=>assert.ok(Math.abs(a-b)<1e-7,`${a} != ${b}`);
test('revolute preview moves only bounded matrices and leaves all model bytes and references untouched',()=>{const p=project([node('base'),node('arm',transform(10))]);add(p,{id:'hinge',kind:'revolute',parentId:'base',childId:'arm',origin:[0,0,0]});const before=JSON.stringify(p),arm=p.nodes[1],m=compileCadJointMotion(p),r=m.preview([{jointId:'hinge',value:90}]);assert.deepEqual(r.affectedIds,['arm']);near(r.placements[0].transform[12],0);near(r.placements[0].transform[13],10);assert.equal(JSON.stringify(p),before);assert.equal(p.nodes[1],arm);assert.deepEqual(m.reset().placements,[]);});
test('prismatic limits, fixed descendants and staged parent-child motion follow one tree exactly once',()=>{const p=project([node('base'),node('slide',transform(10)),node('tip',transform(12)),node('other',transform(50))]);add(p,{id:'slide',kind:'prismatic',parentId:'base',childId:'slide',origin:[0,0,0],axis:[1,0,0],limits:{min:-5,max:25}});add(p,{id:'fixed',kind:'fixed',parentId:'slide',childId:'tip',origin:[12,0,0]});const m=compileCadJointMotion(p),r=m.preview([{jointId:'slide',value:20}]);assert.deepEqual(r.affectedIds,['slide','tip']);near(r.placements[0].transform[12],30);near(r.placements[1].transform[12],32);assert.ok(!r.placements.some(v=>v.rootId==='other'));assert.throws(()=>m.preview([{jointId:'slide',value:26}]),{code:'JOINT_LIMIT'});assert.equal(m.data().joints[0].value,20);});
test('mirrored and sheared parents/children retain their full affine linear maps under world-rigid rotation',()=>{const parent=[-1.2,0,0,0,.35,1.1,0,0,.2,.1,1.4,0,40,-10,5,1],child=[1.5,0,0,0,.2,-.8,0,0,.1,.3,1.1,0,50,-10,5,1],p=project([node('base',parent),node('arm',child)]);add(p,{id:'r',kind:'revolute',parentId:'base',childId:'arm',origin:[40,-10,5]});assert.deepEqual(cadJointProblems(p),[]);const r=compileCadJointMotion(p).preview([{jointId:'r',value:90}]).placements[0].transform,rotation=multiplyCadMatrices(transform(40,-10,5),multiplyCadMatrices(new Matrix4().makeRotationZ(Math.PI/2).toArray(),transform(-40,10,-5))),expected=multiplyCadMatrices(rotation,child);r.forEach((v,k)=>near(v,expected[k]));near(new Matrix4().fromArray(r).determinant(),new Matrix4().fromArray(child).determinant());assert.deepEqual(p.nodes[0].transform,parent);});
test('cycles, duplicate parents, absent bases and invalid fixed/limit fields reject before motion',()=>{const p=project([node('a'),node('b'),node('c')]);add(p,{id:'ab',kind:'fixed',parentId:'a',childId:'b',origin:[0,0,0]});for(const f of [s=>s.bases=[],s=>s.joints.push({...s.joints[0],id:'duplicate'}),s=>s.joints.push({...s.joints[0],id:'ba',parentId:'b',childId:'a'}),s=>s.joints[0].value=1,s=>s.joints[0].limits={min:0,max:1},s=>s.joints[0].foreign=true]){const s=structuredClone(p.joints);f(s);assert.throws(()=>validateCadJoints(s));}assert.throws(()=>add(p,{id:'cb',kind:'fixed',parentId:'c',childId:'b',origin:[0,0,0]}),{code:'JOINT_TREE'});});
test('stale frames, missing parts and locked moved descendants cannot produce partial placements',()=>{const p=project([node('a'),node('b',transform(10)),node('c',transform(12))]);add(p,{id:'ab',kind:'revolute',parentId:'a',childId:'b',origin:[0,0,0]});add(p,{id:'bc',kind:'fixed',parentId:'b',childId:'c',origin:[0,0,0]});p.nodes[2].locked=true;const m=compileCadJointMotion(p);assert.throws(()=>m.preview([{jointId:'ab',value:10}]),{code:'LOCKED_JOINT_TARGET'});assert.equal(m.data().joints[0].value,0);p.nodes[2].locked=false;p.nodes[1].transform[12]+=.001;assert.equal(cadJointProblems(p)[0].code,'JOINT_FRAME_STALE');assert.throws(()=>compileCadJointMotion(p),{code:'JOINT_FRAME_STALE'});p.nodes.splice(1,1);assert.ok(cadJointProblems(p).some(v=>v.code==='JOINT_REFERENCE_LOST'));});
test('frozen heavy mesh arrays are read only at compilation, never copied or consumed during slider previews',()=>{const p=project([node('a'),{id:'mesh',kind:'mesh',meshRole:'solid',transform:transform(10),layerId:'default',folderId:null,mesh:{verts:Object.freeze([-1,-1,0,1,-1,0,0,1,0]),triangles:Object.freeze([0,1,2])}}]);add(p,{id:'m',kind:'prismatic',parentId:'a',childId:'mesh',origin:[0,0,0],axis:[1,0,0]});const mesh=p.nodes[1].mesh,m=compileCadJointMotion(p);Object.defineProperty(p.nodes[1],'mesh',{get(){throw Error('preview touched geometry');}});for(let i=0;i<40;i++)near(m.preview([{jointId:'m',value:i}]).placements[0]?.transform[12]??10,10+i);assert.equal(mesh.verts.length,9);});
test('partial copy remaps only internal joints, creates an independent base and never points back to old roots',()=>{const p=project([node('a'),node('b'),node('c')]);add(p,{id:'ab',kind:'fixed',parentId:'a',childId:'b',origin:[0,0,0]});add(p,{id:'bc',kind:'fixed',parentId:'b',childId:'c',origin:[0,0,0]});const copy=remapCadJoints(p.joints,new Map([['b','B'],['c','C']]));assert.deepEqual(copy.bases,['B']);assert.equal(copy.joints.length,1);assert.equal(copy.joints[0].parentId,'B');assert.equal(copy.joints[0].childId,'C');assert.notEqual(copy.joints[0].id,'bc');});

test('ten descendants are placed once each while a locked basis and unrelated branch remain exact',()=>{
 const p=project(Array.from({length:12},(_,i)=>node('n'+i,transform(i*3))));
 add(p,{id:'drive',kind:'prismatic',parentId:'n0',childId:'n1',origin:[0,0,0],axis:[1,0,0]});
 for(let i=2;i<=10;i++)add(p,{id:'fixed'+i,kind:'fixed',parentId:'n'+(i-1),childId:'n'+i,origin:[0,0,0]});
 p.nodes[0].locked=true;const before=JSON.stringify(p),m=compileCadJointMotion(p),r=m.preview([{jointId:'drive',value:25}]);
 assert.equal(r.placements.length,10);assert.equal(new Set(r.affectedIds).size,10);for(let i=0;i<10;i++)near(r.placements[i].transform[12],(i+1)*3+25);assert.ok(!r.affectedIds.includes('n11'));assert.equal(JSON.stringify(p),before);
});

test('lost references survive storage and can be explicitly removed or cleared without inventing a part',()=>{
 const p=project([node('a'),node('b'),node('c')]);add(p,{id:'ab',kind:'fixed',parentId:'a',childId:'b',origin:[0,0,0]});add(p,{id:'bc',kind:'fixed',parentId:'b',childId:'c',origin:[0,0,0]});p.nodes.splice(1,1);
 const bodies=JSON.stringify(p.nodes);assert.throws(()=>compileCadJointMotion(p),{code:'JOINT_REFERENCE_LOST'});applyCadJointRequest(p,{action:'remove',jointId:'ab'});assert.equal(p.joints.joints.length,1);assert.ok(cadJointProblems(p).length);applyCadJointRequest(p,{action:'remove',jointId:'bc'});assert.deepEqual(cadJointProblems(p),[]);assert.equal(JSON.stringify(p.nodes),bodies);
 const clear=project([node('a'),node('b')]);add(clear,{id:'ab',kind:'fixed',parentId:'a',childId:'b',origin:[0,0,0]});clear.nodes.pop();applyCadJointRequest(clear,{action:'clear'});assert.equal(clear.joints,undefined);assert.equal(clear.nodes.length,1);
});

test('A mixed ATLAS tree counts all fixed links independently of moving axes, including paged summaries', async () => {
  const { cadJointsSummary } = await import('../src/cad-joints-automation.js');
  const { inspectMechanics } = await import('../src/cad-mechanics.js');
  function assembly(fixed, moving) {
    const p = project(Array.from({ length: 1 + fixed + moving }, (_, i) => node('b' + i)));
    p.joints = { version: 1, bases: ['b0'], joints: p.nodes.slice(1).map((child, i) => ({
      id: 'j' + i, parentId: 'b0', childId: child.id, name: 'Link ' + i,
      parentFrame: cadIdentity(), childFrame: cadIdentity(), value: 0,
      ...(i < fixed ? { kind: 'fixed' } : {
        kind: i % 2 ? 'revolute' : 'prismatic', limits: { min: -10, max: 10 },
      }),
    })) };
    return p;
  }
  const p = assembly(259, 27);
  const page = cadJointsSummary(p, { offset: 270, limit: 3 });
  assert.equal(page.joints.length, 3);
  assert.deepEqual([page.total, page.fixedTotal, page.movingTotal], [286, 259, 27]);
  const estimate = await inspectMechanics(p, 'performance_estimate');
  assert.deepEqual([estimate.fixedSlots, estimate.movingSlots, estimate.treeSlots], [1740, 229, 1713]);
  assert.equal(validateCadJoints(assembly(499, 0).joints).joints.length, 499);
  assert.equal(validateCadJoints(assembly(243, 256).joints).joints.length, 499);
  assert.throws(() => validateCadJoints(assembly(1, 257).joints), /256 bewegliche/);
  assert.throws(() => validateCadJoints(assembly(2000, 0).joints), /1999 Verbindungen/);
});

test('1999 links preserve every placement across 100 changes and reject a locked tip atomically',()=>{
 const p=project(Array.from({length:2000},(_,i)=>node('b'+i)));
 p.joints={version:1,bases:['b0'],joints:p.nodes.slice(1).map((child,i)=>({
  id:'j'+i,parentId:'b'+i,childId:child.id,name:'j'+i,parentFrame:cadIdentity(),childFrame:cadIdentity(),value:0,
  ...(i?{kind:'fixed'}:{kind:'prismatic',limits:{min:-10,max:10}})
 }))};
 const m=compileCadJointMotion(p);
 for(let i=1;i<=100;i++){
  const result=m.preview([{jointId:'j0',value:i/10}]);
  assert.equal(result.placements.length,1999);
  near(result.placements.at(-1).transform[14],i/10);
 }
 assert.equal(m.data().joints.at(-1).value,0);
 assert.deepEqual(m.reset().placements,[]);
 p.nodes.at(-1).locked=true;
 assert.throws(()=>compileCadJointMotion(p).preview([{jointId:'j0',value:1}]),{code:'LOCKED_JOINT_TARGET'});
});
