import test from 'node:test';
import assert from 'node:assert/strict';
import {createCadProject,CAD_IDENTITY_MATRIX,serializeCadProject,cadProjectNeedsPackage} from '../src/cad-project.js';
import {createCadTransactions} from '../src/cad-transactions.js';
import {encodeFnpackProject,createFnpackResolver} from '../src/cad-fnpack-data.js';

test('preview identity accepts a retained-source project above the plain JSON file limit; package roundtrip and Undo remain exact',async()=>{
 const data='source geometry '.repeat(Math.ceil(10*1024*1024/16)),body=id=>({id,kind:'cad',name:id,source:'step',solid:true,transform:[...CAD_IDENTITY_MATRIX],brep:{format:'OpenCascade-BRep',data,triangulation:false},stats:{bounds:{min:[0,0,0],max:[10,10,10]},volume:1000,solids:1}});
 const initial=createCadProject({nodes:[0,1,2,3].map(i=>body('body'+i))}),store=createCadTransactions({initial,build:async p=>p}),revision=store.revision(),original=store.serialize(),candidate=store.snapshot();candidate.nodes.push(body('result'));
 assert(JSON.stringify(candidate).length>50*1024*1024);
 const preview=await store.preview({revision,project:candidate});assert.equal(store.serialize(),original);assert.equal(store.state().undo,0);
 store.apply(preview);assert.equal(store.state().undo,1);assert.notEqual(store.revision(),revision);
 assert.equal(cadProjectNeedsPackage(store.readSnapshot()),true);assert.equal(cadProjectNeedsPackage(initial),false);
 assert.throws(()=>serializeCadProject(store.readSnapshot()),/50 MB/,'Plain JSON file limit remains independent');
 const encoded=encodeFnpackProject(store.readSnapshot()),blocks=new Map(encoded.blocks.map(b=>[b.sha256,b.bytes]));assert.equal(blocks.size,1);
 const hydrated=await createFnpackResolver({readBlock:async h=>blocks.get(h)}).hydrate(encoded.project);assert.equal(hydrated.nodes.length,5);assert.equal(hydrated.nodes[4].brep.data,data);
 store.undo();assert.equal(store.serialize(),original);store.redo();assert.equal(store.snapshot().nodes[4].brep.data,data);
});

test('2000 roots with 20000 nodes preserve sources, independent edits, Undo and pagination',async()=>{
 const {selectCadScene}=await import('../src/cad-command-reference.js');
 const body=id=>({id,kind:'cad',name:id,source:'step',solid:true,transform:[...CAD_IDENTITY_MATRIX],
  brep:{format:'OpenCascade-BRep',data:'X',triangulation:false},
  stats:{bounds:{min:[0,0,0],max:[10,10,10]},volume:1000,solids:1}});
 const nodes=Array.from({length:2000},(_,i)=>({...body('g'+i),source:'group',operation:'union',
   children:Array.from({length:9},(_,j)=>body('s'+i+'_'+j))}));
 const p=createCadProject({nodes});
 assert.throws(()=>createCadProject({nodes:[...nodes.map(n=>body(n.id)),body('excess')]}));
 nodes[1999].children.push(body('extraSource'));
 assert.throws(()=>createCadProject({nodes}));
 const encoded=encodeFnpackProject(p);
 assert.equal(encoded.blocks.length,1);
 const store=createCadTransactions({initial:p,build:async p=>p}),candidate=store.snapshot();
 candidate.nodes[0].children[0].brep.data='Y';
 const preview=await store.preview({revision:store.revision(),project:candidate});
 store.apply(preview);
 assert.equal(encodeFnpackProject(store.readSnapshot()).blocks.length,2);
 assert.equal(store.readSnapshot().nodes[1].children[0].brep.data,'X');
 store.undo();
 assert.equal(store.readSnapshot().nodes[0].children[0].brep.data,'X');
 const scene={revision:'r1',objects:p.nodes.map(n=>({target:{rootId:n.id,path:[]}}))};
 const query={rootsOnly:true,limit:200};
 const first=selectCadScene(scene,query);
 assert.equal(first.scope.page.nextOffset,200);
 assert.equal(first.objects.length,200);
 assert.throws(()=>selectCadScene(scene,{...query,offset:200}));
 assert.throws(()=>selectCadScene(scene,{...query,offset:200,revision:'old'}));
 const last=selectCadScene(scene,{...query,offset:1800,revision:'r1'});
 assert.equal(last.scope.page.nextOffset,null);
 assert.equal(last.objects.at(-1).target.rootId,'g1999');
});
