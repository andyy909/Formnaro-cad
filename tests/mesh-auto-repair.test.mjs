import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {Worker} from 'node:worker_threads';
import Module from 'manifold-3d/manifold';
import {createMeshEngineAdapter} from '../src/mesh-engine-adapter.js';
import {meshEngineRequest} from '../src/mesh-engine-runtime.js';
import {createCadProject,cadProjectSnapshot,parseCadProject,serializeCadProject} from '../src/cad-project.js';
import {meshSelectionGeometryDigest} from '../src/mesh-selection-data.js';
import {createCadWorkerClient} from '../src/cad-worker-client.js';

const kernel=await Module({wasmBinary:fs.readFileSync(new URL('../node_modules/manifold-3d/manifold.wasm',import.meta.url))});
kernel.setup();
const engine=createMeshEngineAdapter({kernel});
const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
const node=project=>project.nodes.find(n=>n.id==='body');
const native=()=>({id:'native',kind:'cad',name:'Unrelated native body',source:'native',recipe:{type:'box',size:[5,6,7]},brep:{format:'OpenCascade-BRep',data:'synthetic-boundary-only',triangulation:false},stats:{bounds:{min:[0,0,0],max:[5,6,7]},volume:210,solids:1},transform:[...identity],solid:true,color:'#4488cc',layerId:'default',folderId:null});
const unrelated=()=>({id:'unrelated',kind:'mesh',name:'Unrelated open mesh',transform:[...identity],mesh:{verts:[30,0,0,31,0,0,30,1,0],triangles:[0,1,2]},color:'#aabbcc',layerId:'default',folderId:null});
async function cube(){
  const result=await engine.edit({project:createCadProject(),operation:{type:'mesh-create',shape:'box',id:'body',position:[0,0,5],size:[20,20,10]}});
  return cadProjectSnapshot({...result.project,nodes:[native(),...result.project.nodes,unrelated()]});
}
const query=(project,extra={})=>meshEngineRequest(engine,{job:'toolsQuery',project,kind:'autoRepair',id:'body',attemptedDigests:[],...extra});
const duplicate=project=>node(project).mesh.triangles.push(...node(project).mesh.triangles.slice(0,3));
const pointSet=mesh=>new Set(Array.from({length:mesh.verts.length/3},(_,i)=>JSON.stringify(mesh.verts.slice(i*3,i*3+3))));
function unchanged(project,before){assert.deepEqual(project,before,'a repair query must leave the input project unchanged');}
async function applyChecked(project,proposal){
  const before=structuredClone(project),source=structuredClone(node(project));
  assert.equal(proposal.status,'repaired');
  assert.equal(proposal.geometryDigest,meshSelectionGeometryDigest(source));
  const result=await engine.edit({project,operation:proposal.operation}),repaired=node(result.project);
  assert.equal(engine.inspectSolid(repaired).ok,true,'only a proven material body can be accepted');
  assert.equal(proposal.outputDigest,meshSelectionGeometryDigest(repaired));
  assert.deepEqual(repaired.transform,source.transform,'the complete source placement must remain exact');
  assert.deepEqual(repaired.meshSource.sources,[source],'the complete damaged original must be retained');
  assert.deepEqual(result.project.nodes.find(n=>n.id==='native'),before.nodes.find(n=>n.id==='native'));
  assert.deepEqual(result.project.nodes.find(n=>n.id==='unrelated'),before.nodes.find(n=>n.id==='unrelated'));
  const originalPoints=pointSet(source.mesh);
  for(const point of pointSet(repaired.mesh))assert.ok(originalPoints.has(point),'repair must not move or invent a point');
  assert.deepEqual(parseCadProject(serializeCadProject(result.project)),result.project,'the repaired original must survive project serialization');
  unchanged(project,before);
  return repaired;
}

test('automatic repair leaves a valid cube and all project bytes unchanged',async()=>{
  const project=await cube(),before=structuredClone(project),result=await query(project);
  assert.equal(result.status,'healthy');
  assert.equal(result.geometryDigest,meshSelectionGeometryDigest(node(project)));
  assert.equal(result.operation,undefined);
  unchanged(project,before);
});

test('automatic duplicate cleanup proposes the existing source-bound simple repair and preserves unrelated objects',async()=>{
  const project=await cube();duplicate(project);
  node(project).metadata.sourceReference={objectId:'original-cad-source',geometryDigest:'a'.repeat(64),operation:'cad-to-mesh'};
  const before=structuredClone(project),proposal=await query(project);
  unchanged(project,before);
  assert.equal(proposal.operation.type,'mesh-simple-repair');
  assert.equal(proposal.operation.options.geometryDigest,meshSelectionGeometryDigest(node(project)));
  assert.deepEqual(proposal.operation.options.removeComponents,[],'small components must never be selected for automatic deletion');
  const repaired=await applyChecked(project,proposal);
  assert.deepEqual(repaired.metadata.sourceReference,node(project).metadata.sourceReference,'historical source identity must survive automatic cleanup');
  assert.equal(repaired.mesh.triangles.length,node(project).mesh.triangles.length-3);
  assert.equal(engine.inspectSolid(repaired).volume,4000);
  const stale=structuredClone(project);node(stale).mesh.verts[0]+=.1;
  await assert.rejects(engine.edit({project:stale,operation:proposal.operation}),{code:'MESH_REPAIR_STALE'});
});

test('automatic repair corrects one reversed face through the existing simple recipe',async()=>{
  const project=await cube(),triangles=node(project).mesh.triangles;
  [triangles[1],triangles[2]]=[triangles[2],triangles[1]];
  const before=structuredClone(project),proposal=await query(project);
  unchanged(project,before);
  assert.equal(proposal.operation.type,'mesh-simple-repair');
  assert.equal(proposal.operation.options.orient,true);
  const repaired=await applyChecked(project,proposal);
  assert.equal(repaired.mesh.triangles.length,triangles.length);
  assert.equal(engine.inspectSolid(repaired).volume,4000);
});

test('automatic small-hole repair closes a missing cube top through the existing bounded recipe',async()=>{
  const project=await cube(),mesh=node(project).mesh,maxZ=Math.max(...mesh.verts.filter((_,i)=>i%3===2));
  const faces=Array.from({length:mesh.triangles.length/3},(_,i)=>mesh.triangles.slice(i*3,i*3+3));
  const top=faces.filter(face=>face.every(index=>mesh.verts[index*3+2]===maxZ));
  assert.equal(top.length,2,'the synthetic defect removes exactly the two top triangles');
  mesh.triangles=faces.filter(face=>!face.every(index=>mesh.verts[index*3+2]===maxZ)).flat();
  const before=structuredClone(project),proposal=await query(project);
  unchanged(project,before);
  assert.equal(proposal.operation.type,'mesh-repair');
  assert.equal(proposal.operation.fillSmallHoles,true);
  const repaired=await applyChecked(project,proposal);
  assert.equal(repaired.mesh.triangles.length,36);
  assert.equal(engine.inspectSolid(repaired).volume,4000);
});

test('automatic repair preserves open STL imports independently of editable notes',async()=>{
  const project=await cube(),mesh=node(project).mesh,maxZ=Math.max(...mesh.verts.filter((_,i)=>i%3===2));
  mesh.triangles=Array.from({length:mesh.triangles.length/3},(_,i)=>mesh.triangles.slice(i*3,i*3+3))
    .filter(face=>!face.every(index=>mesh.verts[index*3+2]===maxZ)).flat();
  assert.equal(mesh.triangles.length/3,10);
  const importedFile={name:'open.stl',type:'stl'},report=JSON.stringify({format:'FormnaroMeshImport'});
  const scenarios=[
    ['edited note',{importedFile,notes:'Keep the intentional opening.'},'unrepairable'],
    ['empty note',{importedFile,notes:''},'unrepairable'],
    ['other valid JSON',{importedFile,notes:'{}'},'unrepairable'],
    ['intact import report',{importedFile,notes:report},'unrepairable'],
    ['legacy report without file marker',{notes:report},'unrepairable'],
    ['absent note',{importedFile},'unrepairable'],
    ['ordinary mesh',{notes:'Repair this synthetic defect.'},'repaired'],
    ['non-STL import',{importedFile:{name:'open.obj',type:'obj'},notes:'Repair this synthetic defect.'},'repaired'],
  ];
  for(const [name,metadata,status] of scenarios){
    node(project).metadata=metadata;
    const restored=parseCadProject(serializeCadProject(project)),before=structuredClone(restored),result=await query(restored);
    assert.equal(result.status,status,name);
    assert.deepEqual(node(restored).metadata,metadata,'metadata survives project roundtrip: '+name);
    unchanged(restored,before);
    if(status==='unrepairable'){
      assert.equal(result.operation,undefined,name);
      assert.equal(node(restored).mesh.triangles.length/3,10,name);
    }else{
      assert.equal(result.operation.type,'mesh-repair',name);
      assert.equal((await applyChecked(restored,result)).mesh.triangles.length/3,12,name);
    }
  }
  node(project).metadata={importedFile,notes:'Explicitly close this opening now.'};
  const before=structuredClone(project),manual=await engine.edit({project,operation:{type:'mesh-repair',id:'body',fillSmallHoles:true}});
  assert.equal(node(manual.project).mesh.triangles.length/3,12,'explicit hole repair remains available for STL imports');
  assert.deepEqual(node(manual.project).meshSource.sources,[node(before)],'manual repair retains the complete source');
  assert.deepEqual(parseCadProject(serializeCadProject(manual.project)),manual.project);
  unchanged(project,before);
});

test('an irreparable open triangle has no operation and remains byte-for-byte unchanged',async()=>{
  const project=await cube();node(project).mesh={verts:[0,0,0,1,0,0,0,1,0],triangles:[0,1,2]};delete node(project).meshSource;
  const before=structuredClone(project),result=await query(project);
  assert.equal(result.status,'unrepairable');
  assert.equal(result.geometryDigest,meshSelectionGeometryDigest(node(project)));
  assert.equal(result.operation,undefined);
  assert.ok(result.reason);
  unchanged(project,before);
});

test('automatic repair keeps disconnected material components and never deletes an open island to obtain a solid',async()=>{
  const project=await cube(),mesh=node(project).mesh,vertices=mesh.verts.length/3,firstMesh=structuredClone(mesh);
  mesh.verts.push(...firstMesh.verts.map((v,i)=>i%3===0?v+3:v));
  mesh.triangles.push(...firstMesh.triangles.map(index=>index+vertices));
  delete node(project).meshSource;duplicate(project);
  const proposal=await query(project),repaired=await applyChecked(project,proposal);
  assert.equal(engine.inspectSolid(repaired).volume,8000,'both disconnected cubes must remain material');
  assert.deepEqual(proposal.operation.options.removeComponents,[]);
  const withIsland=structuredClone(project),island=node(withIsland).mesh,index=island.verts.length/3;
  island.verts.push(10,0,0,11,0,0,10,1,0);island.triangles.push(index,index+1,index+2);
  const before=structuredClone(withIsland),result=await query(withIsland);
  assert.equal(result.status,'unrepairable');
  assert.equal(result.operation,undefined);
  unchanged(withIsland,before);
});

test('locked, hidden, inherited locked or hidden, and protected meshes are skipped unchanged',async()=>{
  const changes=[
    project=>{node(project).locked=true;},
    project=>{node(project).hidden=true;},
    project=>{project.layers[0].locked=true;},
    project=>{project.layers[0].hidden=true;},
    project=>{project.folders=[{id:'parent',name:'Parent',layerId:'default',parentId:null,locked:true,hidden:false},{id:'child',name:'Child',layerId:'default',parentId:'parent',locked:false,hidden:false}];node(project).folderId='child';},
    project=>{project.folders=[{id:'parent',name:'Parent',layerId:'default',parentId:null,locked:false,hidden:true},{id:'child',name:'Child',layerId:'default',parentId:'parent',locked:false,hidden:false}];node(project).folderId='child';},
    project=>{node(project).metadata.meshProtection={format:'FormnaroMeshProtection',version:1,regions:[{id:'contact',name:'Contact area',purpose:'contact',geometryDigest:meshSelectionGeometryDigest(node(project)),triangleIds:[0]}]};}
  ];
  for(const change of changes){
    const project=await cube();duplicate(project);change(project);
    const before=structuredClone(project),result=await query(project);
    assert.equal(result.status,'skipped');assert.equal(result.operation,undefined);unchanged(project,before);
  }
});

test('the same attempted source digest is skipped while a genuinely changed source remains eligible',async()=>{
  const project=await cube();duplicate(project);
  const before=structuredClone(project),geometryDigest=meshSelectionGeometryDigest(node(project));
  const result=await query(project,{attemptedDigests:[geometryDigest]});
  assert.equal(result.status,'skipped');assert.equal(result.geometryDigest,geometryDigest);assert.equal(result.operation,undefined);unchanged(project,before);
  const changed=structuredClone(project);node(changed).mesh.triangles.push(...node(changed).mesh.triangles.slice(3,6));
  assert.notEqual(meshSelectionGeometryDigest(node(changed)),geometryDigest);
  assert.equal((await query(changed,{attemptedDigests:[geometryDigest]})).status,'repaired');
});

test('automatic repair retains mirrored, translated and sheared affine placement exactly',async()=>{
  const project=await cube();duplicate(project);
  node(project).transform=[-20,.3,0,0,5,20,.4,0,0,.2,10,0,40,-12,27,1];
  Object.assign(node(project),{name:'Mirrored original',color:'#123456',opacity:.55,meshRole:'hole'});
  node(project).metadata.notes='Retain these exact source notes.';
  const before=structuredClone(project),proposal=await query(project),repaired=await applyChecked(project,proposal);
  unchanged(project,before);
  assert.deepEqual(repaired.transform,node(project).transform);
  for(const field of ['name','color','opacity','meshRole','metadata']){
    if(field==='metadata')assert.equal(repaired.metadata.notes,node(project).metadata.notes);
    else assert.deepEqual(repaired[field],node(project)[field]);
  }
});

test('the actual mesh worker carries the pure repair proposal and applies the existing operation unchanged',async()=>{
  const project=await cube();duplicate(project);const before=structuredClone(project);
  const service=createCadWorkerClient({confirmed:()=>project,createWorker:()=>{
    const worker=new Worker(new URL('./fixtures/mesh-engine-node-worker.mjs',import.meta.url));
    const bridge={onmessage:null,onerror:null,postMessage:data=>worker.postMessage(data),terminate:()=>worker.terminate()};
    worker.on('message',data=>bridge.onmessage?.({data}));worker.on('error',error=>bridge.onerror?.(error));return bridge;
  }});
  try{
    const proposal=await service.run({job:'toolsQuery',project,kind:'autoRepair',id:'body',attemptedDigests:[]},{revision:'source-revision'});
    assert.equal(proposal.status,'repaired');unchanged(project,before);
    const result=await service.run({job:'edit',project,operation:proposal.operation},{revision:'source-revision'});
    assert.equal(engine.inspectSolid(node(result.project)).ok,true);
    assert.equal(meshSelectionGeometryDigest(node(result.project)),proposal.outputDigest);
    assert.deepEqual(node(result.project).meshSource.sources,[node(before)]);
    assert.deepEqual(result.project.nodes.find(n=>n.id==='native'),before.nodes.find(n=>n.id==='native'));
    assert.deepEqual(result.project.nodes.find(n=>n.id==='unrelated'),before.nodes.find(n=>n.id==='unrelated'));
    unchanged(project,before);
  }finally{service.dispose();}
});

import { stlMeshWarning } from '../src/cad-stl-export-check.js';
function addCube(mesh, scale, dx, dy, dz, reverse=false) {
  const offset = mesh.verts.length / 3;
  const ids = mesh.triangles.map(id => id + offset);
  mesh.verts.push(...mesh.verts.map((v,i)=>v*scale+[dx,dy,dz][i%3]));
  mesh.triangles.push(...(reverse ? ids.reverse() : ids));
}
function exportWarning(mesh) {
  return stlMeshWarning('Probe',{vertices:mesh.verts,triangles:mesh.triangles});
}
test('Closed intersecting, pinched and double-filled shells never pass as healthy or export silently', async () => {
  for (const [options,reason] of [
    [[1,.4,.5,.6],/schneidende/],
    [[1,1,1,1],/Punktverbindung/],
    [[.5,0,0,0],/Verschachtelte/],
  ]) {
    const project=await cube(), n=node(project);
    delete n.meshSource;
    addCube(n.mesh,...options);
    const before=structuredClone(project),proposal=await query(project);
    assert.equal(proposal.status,'unrepairable');
    assert.match(proposal.reason,reason);
    assert.equal(proposal.operation,undefined);
    assert.match(exportWarning(n.mesh).reason,reason);
    assert.throws(()=>engine.toolsQuery({project,id:'body',kind:'partProperties'}),reason);
    unchanged(project,before);
  }
});
test('A proper cavity keeps its negative inner volume and exports without a warning',async()=>{
  const project=await cube(),n=node(project);
  delete n.meshSource;
  addCube(n.mesh,.5,0,0,0,true);
  assert.equal((await query(project)).status,'healthy');
  assert.equal(exportWarning(n.mesh),null);
  const props=engine.toolsQuery({project,id:'body',kind:'partProperties'});
  assert.ok(Math.abs(props.volumeMm3-3500)<1e-6);
});
test('A single inward STL shell can be reoriented without filling or moving material',async()=>{
  const project=await cube(), n=node(project);
  delete n.meshSource;
  n.metadata={importedFile:{type:'stl',name:'inward.stl'}};
  n.mesh.triangles.reverse();
  const proposal=await query(project);
  assert.equal(proposal.operation.fillSmallHoles,false);
  const repaired=await applyChecked(project,proposal);
  assert.equal(repaired.mesh.triangles.length,n.mesh.triangles.length);
  assert.equal(exportWarning(repaired.mesh),null);
});

const repairNow = project => meshEngineRequest(engine, {
  job:'edit', project, operation:{type:'mesh-quick-repair', id:'body'},
});

async function expectRepair(project) {
  const before = structuredClone(project);
  const {project:out,report} = await repairNow(project);
  unchanged(project,before);
  assert.equal(report.status,'repaired',report.reason);
  const repaired = node(out);
  assert.equal(engine.inspectSolid(repaired).ok,true);
  assert.equal(exportWarning(repaired.mesh),null);
  assert.equal(repaired.meshSource.operation.options.method,'automatic-v1');
  assert.deepEqual(repaired.meshSource.sources,[node(before)]);
  assert.deepEqual(repaired.transform,node(before).transform);
  assert.deepEqual(out.nodes.filter(n=>n.id!=='body'),before.nodes.filter(n=>n.id!=='body'));
  assert.deepEqual(parseCadProject(serializeCadProject(out)),out);
  const again=await repairNow(out);
  assert.equal(again.report.status,'healthy');
  assert.deepEqual(again.project,out);
  return {repaired,report};
}

test('Explicit repair removes duplicate and degenerate facets, orients and caps an imported STL in one edit',async()=>{
  const project=await cube(), n=node(project);
  delete n.meshSource;
  n.metadata={importedFile:{type:'stl',name:'test.stl'}};
  const t=n.mesh.triangles;
  t.splice(0,3);
  [t[0],t[1]]=[t[1],t[0]];
  duplicate(project);
  t.push(t[0],t[0],t[2]);
  assert.equal((await query(project)).status,'unrepairable');
  const {repaired,report}=await expectRepair(project);
  assert.equal(report.volume,4000);
  assert.equal(repaired.mesh.triangles.length,36);
  assert.equal(repaired.metadata.importedFile.name,'test.stl');
});

test('Explicit repair closes two larger planar rims, including on mirrored and translated parts',async()=>{
  const project=await cube(),n=node(project),verts=[],triangles=[];
  delete n.meshSource;
  for(let i=0;i<12;i++){
    const a=2*Math.PI*i/12;
    for(const z of [0,10])verts.push(5*Math.cos(a),5*Math.sin(a),z);
    const j=i*2,k=(j+2)%24;
    triangles.push(j,k,k+1,j,k+1,j+1);
  }
  n.mesh={verts,triangles};
  n.transform=[-1,0,0,0,0,1,0,0,0,0,1,0,30,20,10,1];
  const {repaired,report}=await expectRepair(project);
  assert.deepEqual(report.steps,['cap','cap']);
  assert.ok(Math.abs(report.volume-750)<0.001);
  assert.deepEqual(pointSet(repaired.mesh),pointSet(n.mesh));
});

test('A missing collinear STL strip is restitched without moving or inventing vertices',async()=>{
  const project=await cube(),n=node(project);
  delete n.meshSource;
  const {verts,triangles:t}=n.mesh;
  const [a,b,c]=t.splice(0,3),v=verts.length/3;
  for(const s of [.25,.5,.75])for(let i=0;i<3;i++)verts.push(verts[a*3+i]*(1-s)+verts[b*3+i]*s);
  t.push(a,v,c,v,v+1,c,v+1,v+2,c,v+2,b,c);
  const {repaired,report}=await expectRepair(project);
  assert.ok(report.steps.includes('split'));
  assert.deepEqual(pointSet(repaired.mesh),pointSet(n.mesh));
  assert.equal(report.volume,4000);
});

test('Intersecting shells in one STL are united without changing the other scene objects',async()=>{
  const project=await cube(),n=node(project);
  delete n.meshSource;
  addCube(n.mesh,1,.5,0,0);
  const {report}=await expectRepair(project);
  assert.ok(report.steps.includes('union'));
  assert.equal(report.volume,6000);
});

test('Explicit repair separates coincident edge fans even after float32 STL welding',async()=>{
  const project=await cube(), n=node(project);
  delete n.meshSource;
  addCube(n.mesh,1,1,1,0);
  assert.ok(exportWarning(n.mesh));
  assert.equal((await query(project)).status,'unrepairable');
  const {repaired,report}=await expectRepair(project);
  assert.ok(report.steps.includes('separate'));
  assert.ok(report.sampledDeviationMm>0 && report.sampledDeviationMm<=0.001);
  assert.ok(Math.abs(report.volume-8000)<1.6);
  // An STL reader may collapse every pair of identical vertices.
  const {verts,triangles}=repaired.mesh;
  const points=[], map=new Map();
  const welded=triangles.map(v=>{
    const p=verts.slice(v*3,v*3+3).map(Math.fround), key=p.join();
    if(!map.has(key)){map.set(key,points.length/3);points.push(...p);}
    return map.get(key);
  });
  assert.equal(exportWarning({verts:points,triangles:welded}),null);
  assert.equal(welded.length,72);
});

// A narrow folded tetrahedron is attached to one edge of a unit cube.
// The bottom also has a tiny four-sided opening with a round-off residual.
function foldedBase(withRim) {
  const verts=[
    0,0,0, 1,0,0, 1,1,0, 0,1,0, 0,0,1, 1,0,1, 1,1,1, 0,1,1,
    .5,.0007,.002, .5,.0001,.008,
  ];
  const triangles=[
    0,2,1, 0,3,2, 4,5,6, 4,6,7, 0,1,5, 0,5,4, 1,2,6, 1,6,5,
    2,3,7, 2,7,6, 3,0,4, 3,4,7, 1,8,0, 9,1,0, 8,9,0, 9,8,1,
  ];
  if(withRim){
    triangles.splice(3,3, 0,3,10, 3,11,10, 3,2,11, 2,12,11, 2,13,12, 2,0,13, 0,10,13);
    verts.push(.2,.6,0, .2,.61,0, .21,.61,1e-13, .21,.6,0);
  }
  return {verts,triangles};
}

test('A folded face with or without an open rim is rebuilt at the original support plane',async()=>{
  for(const withRim of [false,true]){
    const project=await cube(), n=node(project);
    delete n.meshSource;
    n.mesh=foldedBase(withRim);
    n.transform=[...identity];
    if(!withRim){
      for(let j=0;j<n.mesh.verts.length;j+=3){
        const [x,y,z]=n.mesh.verts.slice(j,j+3);
        n.mesh.verts.splice(j,3,0-z,y,x);
      }
    }
    const {repaired,report}=await expectRepair(project);
    assert.deepEqual(report.steps,['rebuild-plane']);
    assert.ok(report.sampledDeviationMm<=0.01);
    assert.ok(Math.abs(report.volume-1)<1e-6);
    const axis=withRim?2:0;
    const levels=repaired.mesh.verts.filter((_,i)=>i%3===axis);
    assert.equal(Math.max(...levels)-Math.min(...levels),1);
  }
});

test('Plane repair cannot erase a separate microscopic cavity inside the repair depth',async()=>{
  const project=await cube(), n=node(project);
  delete n.meshSource;
  n.transform=[...identity];
  n.mesh=foldedBase(true);
  n.mesh.verts.push(.1,.2,.0001, .1,.21,.0001, .11,.21,.0001, .11,.2,.0003);
  n.mesh.triangles.push(16,17,15, 17,16,14, 15,17,14, 16,15,14);
  const before=structuredClone(project), result=await repairNow(project);
  assert.equal(result.report.status,'unrepairable');
  assert.deepEqual(result.project,before);
});

test('Explicit repair preserves valid hollows and declines ambiguous nested material and open islands',async()=>{
  for(const kind of ['hollow','nested','island','single']){
    const project=await cube(),n=node(project);
    delete n.meshSource;
    if(kind==='single')n.mesh=unrelated().mesh;
    else if(kind==='island'){
      const id=n.mesh.verts.length/3;
      n.mesh.verts.push(...unrelated().mesh.verts);
      n.mesh.triangles.push(id,id+1,id+2);
      duplicate(project);
    }else addCube(n.mesh,.5,0,0,0,kind==='hollow');
    const before=structuredClone(project),result=await repairNow(project);
    assert.equal(result.report.status==='healthy',kind==='hollow',kind);
    assert.notEqual(result.report.status,'repaired');
    assert.deepEqual(result.project,before);
    unchanged(project,before);
  }
});

test('Explicit repair respects layer locks, visibility and protected triangles',async()=>{
  for(const change of [p=>p.layers[0].locked=true,p=>node(p).hidden=true,p=>{
    node(p).metadata.meshProtection={format:'FormnaroMeshProtection',version:1,regions:[{
      id:'contact',name:'Contact',purpose:'contact',geometryDigest:meshSelectionGeometryDigest(node(p)),triangleIds:[0],
    }]};
  }]){
    const p=await cube();duplicate(p);change(p);
    const before=structuredClone(p);
    await assert.rejects(repairNow(p),/gesperrt|sichtbare|geschützte/);
    unchanged(p,before);
  }
});
