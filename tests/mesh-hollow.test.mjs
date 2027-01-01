import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {hollowMesh,validateMeshHollowOptions,MESH_HOLLOW_LIMIT,MESH_HOLLOW_GRID_LIMIT} from '../src/mesh-hollow.js';
import {buildMeshSelectionTopology,meshSelectionGeometryDigest} from '../src/mesh-selection-data.js';
import {inspectMeshTopology} from '../src/mesh-inspector.js';
import {fromMesh,meshData} from '../src/mesh-engine/geometry.js';
import {reductionKernel,meshNode} from './fixtures/mesh-reduce-fixtures.mjs';
import {hollowNode,hollowOptions} from './fixtures/mesh-hollow-fixtures.mjs';
import {makeSolidMesh} from '../src/mesh-make-solid.js';
const run=async(n=hollowNode(),patch={},extra={})=>hollowMesh(n,hollowOptions(n,patch),{kernel:await reductionKernel(),...extra});
const bottom={center:[0,0,.75],direction:[0,0,-1],diameter:2,length:6};
const release={wallThickness:1.5,resolution:.4,drains:[bottom]};
function healthy(mesh){const t=buildMeshSelectionTopology(mesh),r=inspectMeshTopology(t,{smallTriangleLimit:0});assert.equal(t.diagnostics.boundaryCount,0);for(const k of ['duplicate','degenerate','orientation','nonmanifoldEdge','nonmanifoldVertex'])assert.equal(r.categories[k].count,0,k);const m=fromMesh(mesh);try{assert.equal(m.status(),'NoError');assert.ok(m.volume()>0);}finally{m.delete();}return r;}
test('Strict physical options bind source digest and normalize fresh explicit world drain vectors',async()=>{const n=hollowNode(),o=hollowOptions(n),d={...bottom,direction:[0,0,-7]},v=validateMeshHollowOptions({...o,drains:[d]});assert.deepEqual(v.drains[0].direction,[0,0,-1]);assert.deepEqual(d.direction,[0,0,-7]);for(const patch of [{method:'shell'},{geometryDigest:'bad'},{extra:1},{wallThickness:0},{wallThickness:NaN},{wallThickness:'1'},{resolution:-1},{resolution:Infinity},{resolution:1e7},{drains:null},{drains:Array(9).fill(bottom)},{drains:[{...bottom,offset:1}]},{drains:[{...bottom,direction:[0,0,0]}]},{drains:[{...bottom,center:[1,2]}]},{drains:[{...bottom,diameter:0}]},{drains:[{...bottom,length:-1}]}])assert.throws(()=>validateMeshHollowOptions({...o,...patch}));await assert.rejects(()=>run(n,{geometryDigest:'a'.repeat(64)}),{code:'MESH_HOLLOW_STALE'});});
test('Closed box gains a real sealed cavity while exact original saved outer faces and coordinates remain unchanged',async()=>{const n=hollowNode(),before=structuredClone(n),r=await run(n);assert.deepEqual(n,before);assert.deepEqual(r.mesh.verts.slice(0,n.mesh.verts.length),n.mesh.verts);assert.deepEqual(r.mesh.triangles.slice(0,n.mesh.triangles.length),n.mesh.triangles);healthy(r.mesh);const m=fromMesh(r.mesh);try{assert.equal(m.rayCast([0,0,-2],[0,0,10]).length,4);assert.equal(m.rayCast([0,0,3],[0,0,5]).length,0);assert.equal(m.rayCast([5,0,-2],[5,0,10]).length,2);assert.ok(Math.abs(m.volume()-r.report.volumeAfter)<1e-6);}finally{m.delete();}assert.equal(r.report.volumeBefore,960);assert.ok(r.report.volumeAfter<960);assert.equal(r.report.cavityCount,1);assert.equal(r.report.drainedCavityCount,0);assert.equal(r.report.sealedCavityCount,1);assert.equal(r.report.materialBodiesAfter,1);assert.equal(r.report.topologyAfter.componentCount,2);assert.equal(r.report.outerSurfaceCoordinatesExact,true);assert.equal(r.report.boundsDifference,0);assert.ok(r.report.minimumWallThicknessBound>=1);assert.equal(r.report.wallBoundMeaning,'entire-cavity-surface-to-original-surface-before-intentional-drains');});
test('Complete cavity triangle clearance agrees with analytic box planes including stored affine roundtrip allowance',async()=>{const n=hollowNode(),r=await run(n);let minimum=Infinity;for(let i=n.mesh.verts.length;i<r.mesh.verts.length;i+=3){const [x,y,z]=r.mesh.verts.slice(i,i+3);minimum=Math.min(minimum,x+6,6-x,y+5,5-y,z,8-z);}assert.ok(Math.abs(minimum-r.report.measuredMinimumCavityDistance)<1e-5);assert.ok(r.report.minimumWallThicknessBound<=minimum);assert.ok(r.report.minimumWallThicknessBound>=r.report.wallThickness);assert.ok(r.report.safety.completeCavityDistanceChecked);assert.ok(r.report.safety.cavityContained);assert.ok(r.report.safety.sourceIntersectionPairs>0);});
test('Increasing requested wall creates less cavity and more material; finer resolution reduces conservative excess',async()=>{const n=hollowNode(),thin=await run(n,{wallThickness:.7}),thick=await run(n,{wallThickness:1.5}),fine=await run(n,{resolution:.3});assert.ok(thin.report.cavityVolume>thick.report.cavityVolume);assert.ok(thin.report.volumeAfter<thick.report.volumeAfter);assert.ok(fine.report.minimumWallThicknessBound<thin.report.minimumWallThicknessBound+.3);assert.ok(fine.report.approximationMargin<thin.report.approximationMargin);assert.ok(fine.report.cavityVolume>thin.report.cavityVolume);});
test('Explicit bottom drain is an actual exterior-to-cavity passage with complete endpoint envelope and saved body verification',async()=>{const n=hollowNode(),before=structuredClone(n),r=await run(n,release);assert.deepEqual(n,before);healthy(r.mesh);assert.equal(r.report.drainCount,1);assert.equal(r.report.drainedCavityCount,1);assert.equal(r.report.sealedCavityCount,0);assert.equal(r.report.outerSurfaceCoordinatesExact,false);assert.ok(r.report.volumeAfter<r.report.volumeBefore-r.report.cavityVolume);const d=r.report.drains[0];assert.deepEqual(d.innerEndpoint,[0,0,3.75]);assert.deepEqual(d.outerEndpoint,[0,0,-2.25]);assert.equal(d.connectsExteriorToCavity,true);assert.equal(d.cavityEndpointVerified,true);assert.equal(d.exteriorEndpointVerified,true);assert.equal(d.actualStoredPassageVerified,true);assert.ok(d.guaranteedPassageDiameter>1.9&&d.guaranteedPassageDiameter<2);assert.ok(d.removedVolume>0);const m=fromMesh(r.mesh);try{assert.equal(m.rayCast([0,0,-2],[0,0,4]).length,0);assert.equal(m.rayCast([0,0,-2],[0,0,10]).length,2);assert.equal(m.rayCast([4.5,0,-2],[4.5,0,10]).length,2);}finally{m.delete();}});
test('Two opposite drains form a true through passage but refer to the same single inner cavity',async()=>{const n=hollowNode(),r=await run(n,{...release,drains:[bottom,{...bottom,center:[0,0,7.25],direction:[0,0,1]}]});assert.equal(r.report.drainCount,2);assert.equal(r.report.drainedCavityCount,1);assert.equal(r.report.sealedCavityCount,0);assert.equal(r.report.topologyAfter.componentCount,1);const m=fromMesh(r.mesh);try{assert.equal(m.rayCast([0,0,-2],[0,0,10]).length,0);}finally{m.delete();}healthy(r.mesh);});
test('Blind, off-body, short, oversized and duplicate drain requests fail without source mutation',async()=>{const n=hollowNode(),before=structuredClone(n);for(const drains of [[{...bottom,length:2}],[{...bottom,center:[20,0,0]}],[{...bottom,center:[0,0,4],length:2}],[{...bottom,diameter:20}],[bottom,bottom]])await assert.rejects(()=>run(n,{...release,drains}),{code:'MESH_HOLLOW_DRAIN'});assert.deepEqual(n,before);});
test('Protection, open surfaces, inward winding, duplicate faces, already nested shells and disconnected sources reject',async()=>{await assert.rejects(()=>run(hollowNode({protectedRegion:true})),{code:'MESH_HOLLOW_PROTECTION'});const hole=hollowNode();hole.meshRole='hole';await assert.rejects(()=>run(hole),/Lochteil/);const open=hollowNode();open.mesh.triangles.splice(0,3);await assert.rejects(()=>run(open),/geschlossene/);const reversed=hollowNode();for(let i=0;i<reversed.mesh.triangles.length;i+=3)[reversed.mesh.triangles[i+1],reversed.mesh.triangles[i+2]]=[reversed.mesh.triangles[i+2],reversed.mesh.triangles[i+1]];await assert.rejects(()=>run(reversed),/positiver/);const doubled=hollowNode();doubled.mesh.triangles.push(...doubled.mesh.triangles);await assert.rejects(()=>run(doubled),/geschlossene/);const shell=await run();await assert.rejects(()=>run(meshNode(shell.mesh)),/innere Schalen/);const k=await reductionKernel(),a=k.Manifold.cube([6,6,6]),b=a.translate([9,0,0]),c=k.Manifold.compose([a,b]);try{await assert.rejects(()=>run(meshNode(meshData(c))),/getrennte Bestandteile/);}finally{[c,b,a].forEach(m=>m.delete());}});
test('Source self intersection is rejected through the actual geometric audit rather than topology acceptance',async()=>{const n=hollowNode();n.mesh.verts.splice(0,3,8,0,4);const t=buildMeshSelectionTopology(n.mesh);assert.equal(t.diagnostics.boundaryCount,0);await assert.rejects(()=>run(n),{code:'MESH_HOLLOW_INTERSECTION'});});
test('Coplanar adjacent overlap and numerically thin source triangles fail closed',async()=>{const overlap=hollowNode();overlap.mesh.verts.splice(0,3,6,4,8);await assert.rejects(()=>run(overlap),e=>['MESH_HOLLOW_INTERSECTION','MESH_HOLLOW_NUMERIC','MESH_HOLLOW'].includes(e.code));const thin=hollowNode();thin.mesh.verts[0]=thin.mesh.verts[3]+1e-12;thin.mesh.verts[1]=thin.mesh.verts[4];thin.mesh.verts[2]=thin.mesh.verts[5]+1e-12;await assert.rejects(()=>run(thin),e=>['MESH_HOLLOW_INTERSECTION','MESH_HOLLOW_NUMERIC','MESH_HOLLOW'].includes(e.code));});
test('Mirrored sheared rotated nonuniform world placement preserves positive local/world material and world wall bound',async()=>{const n=hollowNode();n.transform=new THREE.Matrix4().set(-1,.2,0,25,0,1.2,0,10,0,0,1.5,7,0,0,0,1).premultiply(new THREE.Matrix4().makeRotationY(.35)).toArray();const before=structuredClone(n),r=await run(n,{resolution:.6}),a=fromMesh(r.mesh),b=a.transform(n.transform);try{assert.ok(a.volume()>0&&b.volume()>0);assert.ok(Math.abs(b.volume()-r.report.volumeAfter)<1e-5);}finally{b.delete();a.delete();}assert.deepEqual(n,before);assert.deepEqual(r.mesh.verts.slice(0,n.mesh.verts.length),n.mesh.verts);assert.deepEqual(r.mesh.triangles.slice(0,n.mesh.triangles.length),n.mesh.triangles);assert.ok(r.report.minimumWallThicknessBound>=1);assert.ok(r.report.storageRoundtripAllowance>0);healthy(r.mesh);});
test('Saved drain corridor is independently proved after mirrored affine storage',async()=>{const n=hollowNode(),matrix=new THREE.Matrix4().set(-1,.2,0,25,0,1.2,0,10,0,0,1.5,7,0,0,0,1).premultiply(new THREE.Matrix4().makeRotationY(.35));n.transform=matrix.toArray();const center=new THREE.Vector3(0,0,.75).applyMatrix4(matrix).toArray(),direction=new THREE.Vector3(0,0,-1).transformDirection(matrix).toArray(),r=await run(n,{wallThickness:1.5,resolution:.5,drains:[{center,direction,diameter:2,length:8}]});assert.equal(r.report.drains[0].actualStoredPassageVerified,true);assert.ok(r.report.drains[0].guaranteedPassageDiameter>1.9);assert.ok(r.report.minimumWallThicknessBound>=1.5);healthy(r.mesh);});
test('Large representable world translation keeps local shell deterministic while unresolvable placement is rejected',async()=>{const n=hollowNode(),a=await run(n),far=structuredClone(n);far.transform[12]=far.transform[13]=far.transform[14]=1e8;const b=await run(far);assert.deepEqual(a.mesh,b.mesh);assert.ok(Math.abs(a.report.volumeAfter-b.report.volumeAfter)<1e-5);assert.ok(b.report.minimumWallThicknessBound>=1);const absurd=structuredClone(n);absurd.transform[12]=1e15;await assert.rejects(()=>run(absurd),{code:'MESH_HOLLOW_NUMERIC'});for(const transform of [[0,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1],[1e-12,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]])await assert.rejects(()=>run({...n,transform}),{code:'MESH_HOLLOW_NUMERIC'});});
test('Fine grids, oversized source and walls that leave no usable interior reject boundedly',async()=>{const n=hollowNode(),before=structuredClone(n);await assert.rejects(()=>run(n,{resolution:.0001}),{code:'MESH_HOLLOW_LIMIT'});await assert.rejects(()=>run(n,{wallThickness:4}),{code:'MESH_HOLLOW_NO_CAVITY'});assert.throws(()=>hollowMesh({...n,mesh:{...n.mesh,triangles:{length:(MESH_HOLLOW_LIMIT+1)*3}}},hollowOptions(n),{kernel:{Manifold:{levelSet(){}}}}),{code:'MESH_HOLLOW_LIMIT'});assert.deepEqual(n,before);});
test('All recorded work stays inside explicit budgets and surface-shell counts are distinct from material body count',async()=>{const r=await run();assert.ok(r.report.gridCellCount<=MESH_HOLLOW_GRID_LIMIT);assert.ok(r.report.levelSetSamples<=r.report.budgets.levelSetSamples);assert.ok(r.report.safety.surfaceDistancePairs<=r.report.budgets.surfacePairs);assert.ok(r.report.safety.sourceIntersectionPairs<=r.report.budgets.sourcePairs);assert.ok(r.report.safety.searchVisits<=r.report.budgets.searchVisits);assert.equal(r.report.materialBodiesAfter,1);assert.equal(r.report.componentsAfter,2);});
test('Cancellation before work and during native callback leaves all input data unchanged',async()=>{const n=hollowNode(),before=structuredClone(n),kernel=await reductionKernel(),ac=new AbortController();ac.abort();assert.throws(()=>hollowMesh(n,hollowOptions(n),{kernel,signal:ac.signal}),{name:'AbortError'});const late=new AbortController(),wrapped={...kernel,Manifold:new Proxy(kernel.Manifold,{get(target,key,receiver){if(key==='levelSet')return(sdf,...rest)=>target.levelSet(p=>{late.abort();return sdf(p);},...rest);return Reflect.get(target,key,receiver);}})};assert.throws(()=>hollowMesh(n,hollowOptions(n),{kernel:wrapped,signal:late.signal}),{name:'AbortError'});assert.deepEqual(n,before);});
test('Repeated hollowing and drain construction is deterministic in geometry and report',async()=>{const n=hollowNode(),before=structuredClone(n),a=await run(n,release),b=await run(n,release);assert.deepEqual(a,b);assert.deepEqual(n,before);});

test('A long drain vents every traversed cavity across a narrow neck rather than reporting a falsely sealed cavity',async()=>{const k=await reductionKernel(),M=k.Manifold,handles=[],own=m=>{handles.push(m);return m;};try{const raw=own(M.cube([10,10,6])),lower=own(raw.translate([-5,-5,0])),upper=own(lower.translate([0,0,10])),neckRaw=own(M.cube([2,2,4])),neck=own(neckRaw.translate([-1,-1,6])),pair=own(lower.add(neck)),body=own(pair.add(upper)),n=meshNode(meshData(body)),base=await run(n,{wallThickness:.6,resolution:.3,drains:[]});assert.equal(base.report.cavityCount,2);assert.equal(base.report.sealedCavityCount,2);const r=await run(n,{wallThickness:.6,resolution:.3,drains:[{center:[0,0,5.5],direction:[0,0,1],diameter:1,length:15}]});assert.equal(r.report.cavityCount,2);assert.equal(r.report.drainedCavityCount,2);assert.equal(r.report.sealedCavityCount,0);assert.deepEqual(r.report.drains[0].connectedCavityIndices,[0,1]);assert.equal(r.report.drains[0].actualStoredPassageVerified,true);healthy(r.mesh);}finally{handles.reverse().forEach(m=>m.delete());}});
test('A curved faceted sphere gains a genuine cavity while the full original exterior facets stay exact',async()=>{const k=await reductionKernel(),m=k.Manifold.sphere(6,24);try{const n=meshNode(meshData(m)),before=structuredClone(n),r=await run(n,{wallThickness:.8,resolution:.6});assert.equal(r.report.beforeTriangles,288);assert.deepEqual(r.mesh.verts.slice(0,n.mesh.verts.length),n.mesh.verts);assert.deepEqual(r.mesh.triangles.slice(0,n.mesh.triangles.length),n.mesh.triangles);assert.ok(r.report.minimumWallThicknessBound>=.8);assert.ok(r.report.cavityVolume>0&&r.report.volumeAfter<r.report.volumeBefore);const body=fromMesh(r.mesh);try{assert.equal(body.rayCast([.17,.23,-8],[.17,.23,8]).length,4);}finally{body.delete();}assert.deepEqual(n,before);healthy(r.mesh);}finally{m.delete();}});

test('Make Solid facets with nearly parallel edges sharing an exact endpoint can be hollowed without relaxing intersection checks',async()=>{
 const original=hollowNode();original.mesh.verts=original.mesh.verts.map((v,i)=>i%3===0?v/12:i%3===1?v/10:(v-4)/8);original.transform=[12,0,0,0,0,10,0,0,0,0,8,0,0,0,4,1];
 const before=structuredClone(original),wrapped=makeSolidMesh(original,{method:'voxel-wrap-v1',geometryDigest:meshSelectionGeometryDigest(original),resolution:.6,closingRadius:0,offset:0},{kernel:await reductionKernel()}),n={...original,mesh:wrapped.mesh};
 assert.equal(wrapped.report.afterTriangles,7792);const r=await run(n,{wallThickness:1.5,resolution:.8});
 assert.deepEqual(original,before);assert.deepEqual(r.mesh.verts.slice(0,n.mesh.verts.length),n.mesh.verts);assert.deepEqual(r.mesh.triangles.slice(0,n.mesh.triangles.length),n.mesh.triangles);assert.equal(r.report.cavityCount,1);assert.ok(r.report.minimumWallThicknessBound>=1.5);assert.ok(r.report.volumeAfter<wrapped.report.volumeAfter);healthy(r.mesh);
 const crossed=structuredClone(n);crossed.mesh.verts.splice(0,3,0,0,0);await assert.rejects(()=>run(crossed,{wallThickness:1.5,resolution:.8}),e=>['MESH_HOLLOW_INTERSECTION','MESH_HOLLOW_NUMERIC','MESH_HOLLOW'].includes(e.code));
});

test('An exact Float32 frame avoids rounding away a very narrow valid STL facet',async()=>{
  const n=hollowNode(),m=n.mesh;
  // Split a box edge near its endpoint. The corner-relative native frame
  // rounds the translated coordinates while the original is lossless.
  m.verts[0]=m.verts[3]=m.verts[6]=m.verts[9]=Math.fround(-6.1);
  m.verts.push(Math.fround(6-.00005),-5,0);
  m.triangles.splice(0,6,1,0,8,1,8,4,2,4,8,2,8,0);
  const before=structuredClone(n);
  const result=await run(n,{resolution:1});
  assert.equal(result.report.sourceNativeRoundingBound,0);
  assert.ok(result.report.minimumWallThicknessBound>=1);
  assert.equal(result.report.outerSurfaceCoordinatesExact,true);
  assert.deepEqual(n,before);
});

const accurate = {method:'signed-distance-shell-v2',wallThickness:.8,resolution:.5,drains:[]};
test('Adaptive cavity hits the requested thickness on a box without adding a voxel diagonal',async()=>{
  const n=hollowNode(),before=structuredClone(n), legacy=await run(n,{wallThickness:.8});
  for (const resolution of [.5,.8]){
    const {mesh,report:r}=await run(n,{...accurate,resolution});
    assert.ok(r.minimumWallThicknessBound>=.8 && r.minimumWallThicknessBound<.81);
    assert.ok(r.wallSamples.median>=.8 && r.wallSamples.median<.81);
    assert.ok(r.wallSamples.p95>=r.wallSamples.median);
    assert.ok(r.removedVolume>legacy.report.removedVolume);
    assert.equal(r.boundsDifference,0);
    assert.deepEqual(mesh.verts.slice(0,n.mesh.verts.length),n.mesh.verts);
    assert.deepEqual(mesh.triangles.slice(0,n.mesh.triangles.length),n.mesh.triangles);
    let minimum=Infinity;
    for(let i=n.mesh.verts.length;i<mesh.verts.length;i+=3){
      const [x,y,z]=mesh.verts.slice(i,i+3);
      minimum=Math.min(minimum,x+6,6-x,y+5,5-y,z,8-z);
    }
    assert.ok(Math.abs(minimum-r.measuredMinimumCavityDistance)<1e-5);
    healthy(mesh);
  }
  assert.deepEqual(n,before);
});

test('Local correction around a through bore checks the entire cavity, not only its vertices',async()=>{
 const k=await reductionKernel(),box=k.Manifold.cube([12,10,8],true),cylinder=k.Manifold.cylinder(12,1.5,1.5,32,true),body=box.subtract(cylinder);
 try{
  const n=meshNode(meshData(body)),{mesh,report:r}=await run(n,accurate);
  assert.ok(r.refinementPasses>0 && r.maxLocalCorrection>0);
  assert.ok(r.minimumWallThicknessBound>=.8 && r.minimumWallThicknessBound<.81);
  assert.ok(r.safety.completeCavityDistanceChecked && r.safety.cavityContained);
  assert.ok(r.wallSamples.median<.82);
  assert.equal(r.outerSurfaceCoordinatesExact,true);
  healthy(mesh);
 }finally{body.delete();cylinder.delete();box.delete();}
});

test('An accurate shell keeps a real drain open and refuses a wall with no interior',async()=>{
 const n=hollowNode(),before=structuredClone(n);
 const {mesh,report:r}=await run(n,{...accurate,...release});
 assert.equal(r.drainedCavityCount,1);
 assert.ok(r.minimumWallThicknessBound>=1.5 && r.minimumWallThicknessBound<1.51);
 assert.equal(r.drains[0].actualStoredPassageVerified,true);
 healthy(mesh);
 await assert.rejects(()=>run(n,{...accurate,wallThickness:4}),{code:'MESH_HOLLOW_NO_CAVITY'});
 assert.deepEqual(n,before);
});

test('Mirrored affine storage preserves the requested minimum and all exterior points on a sphere',async()=>{
 const k=await reductionKernel(),sphere=k.Manifold.sphere(5,24);
 try{
   const n=meshNode(meshData(sphere));
   n.transform=new THREE.Matrix4().set(-1,.15,0,20,0,1.2,0,10,0,0,1.1,7,0,0,0,1).toArray();
   const {mesh,report:r}=await run(n,accurate);
   assert.ok(r.minimumWallThicknessBound>=.8 && r.minimumWallThicknessBound<.81);
   assert.ok(r.wallSamples.median<.83);
   assert.deepEqual(mesh.verts.slice(0,n.mesh.verts.length),n.mesh.verts);
   healthy(mesh);
 }finally{sphere.delete();}
});
