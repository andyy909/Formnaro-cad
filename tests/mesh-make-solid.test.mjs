import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import {makeSolidMesh,validateMeshMakeSolidOptions,MESH_MAKE_SOLID_LIMIT,MESH_MAKE_SOLID_GRID_LIMIT} from '../src/mesh-make-solid.js';
import {meshSelectionGeometryDigest,buildMeshSelectionTopology} from '../src/mesh-selection-data.js';
import {inspectMeshTopology} from '../src/mesh-inspector.js';
import {fromMesh,meshData} from '../src/mesh-engine/geometry.js';
import {meshNode,reductionKernel,denseDrilledMesh} from './fixtures/mesh-reduce-fixtures.mjs';
const fixture=()=>JSON.parse(fs.readFileSync(new URL('../backend/mesh-make-solid-fixture.json',import.meta.url),'utf8'));
const options=(n,patch={})=>({method:'voxel-wrap-v1',geometryDigest:meshSelectionGeometryDigest(n),resolution:.6,closingRadius:.6,offset:0,...patch});
const run=async(n,patch={},extra={})=>makeSolidMesh(n,options(n,patch),{kernel:await reductionKernel(),...extra});
function healthy(mesh){const t=buildMeshSelectionTopology(mesh),r=inspectMeshTopology(t,{smallTriangleLimit:0});assert.equal(t.diagnostics.boundaryCount,0);for(const k of ['duplicate','degenerate','orientation','nonmanifoldEdge','nonmanifoldVertex'])assert.equal(r.categories[k].count,0,k);return {t,r};}
async function box(size=[4,4,4]){const k=await reductionKernel(),m=k.Manifold.cube(size);try{return meshNode(meshData(m));}finally{m.delete();}}
test('Strict voxel options bind the original geometry and bound physical resolution, closing and offset',async()=>{const n=await box(),o=options(n);assert.deepEqual(validateMeshMakeSolidOptions(o),o);for(const patch of [{method:'repair'},{extra:true},{geometryDigest:'bad'},{resolution:0},{resolution:-1},{resolution:NaN},{resolution:'1'},{resolution:1e7},{closingRadius:-1},{closingRadius:2},{offset:2},{offset:Infinity}])assert.throws(()=>validateMeshMakeSolidOptions({...o,...patch}));await assert.rejects(()=>run(n,{geometryDigest:'a'.repeat(64)}),{code:'MESH_MAKE_SOLID_STALE'});});
test('Damaged open flipped technical source produces a new closed positive approximation without any source mutation',async()=>{const f=fixture(),n=meshNode(f.mesh),before=structuredClone(n),r=await run(n);assert.deepEqual(n,before);assert.equal(r.report.beforeTriangles,1007);assert.equal(r.report.afterTriangles,7864);assert.equal(r.report.boundaryEdgesBefore,3);assert.equal(r.report.boundaryEdgesAfter,0);assert.equal(r.report.componentsAfter,1);assert.equal(r.report.sourceSolidProven,false);assert.equal(r.report.volumeBefore,null);assert.equal(r.report.volumeDifference,null);assert.equal(r.report.resultSolidProven,true);assert.equal(r.report.sourceUnchanged,true);assert.ok(r.report.volumeAfter>1100&&r.report.volumeAfter<1200);assert.ok(r.report.boundsDifference>.49&&r.report.boundsDifference<.51);assert.ok(r.report.closingAddedCells>0&&r.report.interiorFilledCells>0);healthy(r.mesh);const m=fromMesh(r.mesh);try{assert.equal(m.status(),'NoError');assert.ok(m.volume()>0);assert.ok(Math.abs(m.volume()-r.report.volumeAfter)<1e-6);}finally{m.delete();}});
test('Fine and coarse comparisons reveal a real intentional through-bore that the approximation can close',async()=>{const n=meshNode(fixture().mesh),fine=await run(n,{resolution:.3,closingRadius:0}),coarse=await run(n),a=fromMesh(fine.mesh),b=fromMesh(coarse.mesh);try{assert.equal(a.rayCast([0,0,-3],[0,0,11]).length,0);assert.equal(b.rayCast([0,0,-3],[0,0,11]).length,2);assert.ok(coarse.report.sampledSurfaceDeviation.forwardMax>3);assert.ok(fine.report.afterTriangles>coarse.report.afterTriangles);assert.equal(fine.report.detailPreservationGuaranteed,false);assert.equal(coarse.report.detailPreservationGuaranteed,false);}finally{a.delete();b.delete();}});
test('Triangle winding and exact duplicate faces do not dictate inside classification or create duplicate output walls',async()=>{const n=await box(),flipped=structuredClone(n),duplicated=structuredClone(n);for(let i=0;i<flipped.mesh.triangles.length;i+=3)[flipped.mesh.triangles[i+1],flipped.mesh.triangles[i+2]]=[flipped.mesh.triangles[i+2],flipped.mesh.triangles[i+1]];duplicated.mesh.triangles.push(...duplicated.mesh.triangles);const a=await run(n),b=await run(flipped),c=await run(duplicated);assert.deepEqual(a.mesh,b.mesh);assert.deepEqual(a.mesh,c.mesh);assert.equal(c.report.ignoredDuplicateTriangles,12);healthy(c.mesh);});
test('An explicitly open sheet creates a finite closed wrap and reports that it has no proven original volume',async()=>{const n=meshNode({verts:[0,0,0,6,0,0,6,6,0,0,6,0],triangles:[0,1,2,0,2,3]}),r=await run(n,{resolution:.5,closingRadius:0});assert.equal(r.report.boundaryEdgesBefore,4);assert.equal(r.report.boundaryEdgesAfter,0);assert.ok(r.report.volumeAfter>0);assert.ok(r.report.boundsAfter.max[2]>0&&r.report.boundsAfter.min[2]<0);assert.equal(r.report.volumeBefore,null);healthy(r.mesh);});
test('Positive and negative world offsets change actual closed geometry in the requested direction',async()=>{const n=await box(),inside=await run(n,{closingRadius:0,offset:-.3}),zero=await run(n,{closingRadius:0}),outside=await run(n,{closingRadius:0,offset:.3});assert.ok(inside.report.volumeAfter<zero.report.volumeAfter);assert.ok(outside.report.volumeAfter>zero.report.volumeAfter);for(let k=0;k<3;k++){assert.ok(outside.report.boundsAfter.min[k]<zero.report.boundsAfter.min[k]);assert.ok(outside.report.boundsAfter.max[k]>zero.report.boundsAfter.max[k]);}healthy(inside.mesh);healthy(outside.mesh);});
test('Separated source islands remain separate output components when the grid can resolve their gap',async()=>{const k=await reductionKernel(),a=k.Manifold.cube([2,2,2]),b=a.translate([8,0,0]);let m;try{m=k.Manifold.compose([a,b]);const n=meshNode(meshData(m)),r=await run(n,{resolution:.5,closingRadius:0});assert.equal(r.report.componentsAfter,2);healthy(r.mesh);}finally{m?.delete();a.delete();b.delete();}});
test('Any source protection and a loose hole role refuse approximation without silently dropping or changing masks',async()=>{const n=await box(),before=structuredClone(n);n.metadata.meshProtection={format:'FormnaroMeshProtection',version:1,regions:[{id:'contact',name:'Anlagefläche',purpose:'contact',geometryDigest:meshSelectionGeometryDigest(n),triangleIds:[0]}]};const protectedBefore=structuredClone(n);await assert.rejects(()=>run(n),{code:'MESH_MAKE_SOLID_PROTECTION'});assert.deepEqual(n,protectedBefore);const hole={...before,meshRole:'hole'};await assert.rejects(()=>run(hole),/Lochteil/);assert.deepEqual(before,{...hole,meshRole:'solid'});});
test('Mirrored sheared nonuniform placement returns source-local positive geometry with independently positive world material',async()=>{const n=await box(),m=new THREE.Matrix4().set(-1,.3,0,25,0,1.4,0,10,0,0,1.8,7,0,0,0,1).premultiply(new THREE.Matrix4().makeRotationY(.4));n.transform=m.toArray();const before=structuredClone(n),r=await run(n,{resolution:.5,closingRadius:0}),local=fromMesh(r.mesh),world=local.transform(n.transform);try{assert.ok(local.volume()>0);assert.ok(world.volume()>0);assert.ok(Math.abs(world.volume()-r.report.volumeAfter)<1e-5);assert.deepEqual(n,before);assert.ok(r.report.boundsBefore.min[0]>10);assert.ok(r.report.boundsAfter.min[0]>10);healthy(r.mesh);}finally{world.delete();local.delete();}});
test('World translation leaves local approximation unchanged while numerically unresolvable far-away grids are refused',async()=>{const n=await box(),a=await run(n,{resolution:.5,closingRadius:0}),far=structuredClone(n);far.transform[12]=far.transform[13]=far.transform[14]=1e8;const b=await run(far,{resolution:.5,closingRadius:0});assert.deepEqual(a.mesh,b.mesh);assert.ok(Math.abs(a.report.volumeAfter-b.report.volumeAfter)<1e-5);assert.ok(Math.abs(a.report.boundsDifference-b.report.boundsDifference)<1e-7);const unresolvable=structuredClone(far);unresolvable.transform[12]=1e15;await assert.rejects(()=>run(unresolvable,{resolution:.5,closingRadius:0}),{code:'MESH_MAKE_SOLID_NUMERIC'});const positive=structuredClone(n);positive.transform[0]=1.2;positive.transform[5]=.8;positive.transform[10]=2;const r=await run(positive,{resolution:.5,closingRadius:0});healthy(r.mesh);assert.ok(r.report.volumeAfter>0);});
test('Sampling and opening diagnostics remain explicitly limited and do not invent a global surface error guarantee',async()=>{const n=meshNode(fixture().mesh),r=await run(n),d=r.report.sampledSurfaceDeviation;assert.equal(d.approximate,true);assert.equal(d.maximum,Math.max(d.forwardMax,d.reverseMax));assert.ok(d.sampleCountBefore>0&&d.sampleCountBefore<=4095);assert.ok(d.sampleCountAfter>0&&d.sampleCountAfter<=4095);assert.ok(d.rms>0&&d.rms<=d.maximum);assert.equal(r.report.globalSurfaceDeviationBound,null);assert.equal(r.report.openingProbeMeaning,'planar-ring-interior-point-not-entire-opening');assert.equal(r.report.openingProbes.length,1);assert.equal(r.report.openingProbes[0].sourceNeighborhoodAmbiguous,true);assert.equal(r.report.openingProbes[0].ambiguous,true);assert.equal(r.report.openingProbes[0].materialAtPoint,true);});
test('Padding encloses closing and offset work and output remains clear of every outer grid boundary',async()=>{const n=await box(),r=await run(n,{resolution:.6,closingRadius:1.8,offset:1.8});assert.equal(r.report.gridPaddingCells,10);const origin=r.report.gridOrigin;for(let k=0;k<3;k++){assert.ok(r.report.boundsAfter.min[k]>origin[k]+.3);assert.ok(r.report.boundsAfter.max[k]<origin[k]+(r.report.gridDimensions[k]-1.5)*.6);}assert.ok(r.report.gridCellCount<=MESH_MAKE_SOLID_GRID_LIMIT);assert.ok(r.report.gridOperations<=r.report.budgets.gridOperations);assert.ok(r.report.rasterChecks<=r.report.budgets.rasterChecks);assert.ok(r.report.levelSetSamples<=r.report.budgets.levelSetSamples);});
test('Tiny resolutions, oversized input, empty area and vanished negative-offset wraps fail safely before publishing anything',async()=>{const n=await box(),before=structuredClone(n);await assert.rejects(()=>run(n,{resolution:.0001,closingRadius:0}),{code:'MESH_MAKE_SOLID_LIMIT'});assert.throws(()=>makeSolidMesh({...n,mesh:{...n.mesh,triangles:{length:(MESH_MAKE_SOLID_LIMIT+1)*3}}},options(n),{kernel:{Manifold:{levelSet(){}}}}),{code:'MESH_MAKE_SOLID_LIMIT'});const flat=meshNode({verts:[0,0,0,1,0,0,2,0,0],triangles:[0,1,2]});await assert.rejects(()=>run(flat,{resolution:.5,closingRadius:0}),/Oberfläche/);const sheet=meshNode({verts:[0,0,0,3,0,0,0,3,0],triangles:[0,1,2]});await assert.rejects(()=>run(sheet,{resolution:.5,closingRadius:0,offset:-1.5}),/Körper/);assert.deepEqual(n,before);});
test('Cancellation before work and from the native level-set callback preserves the original source',async()=>{const n=await box(),before=structuredClone(n),kernel=await reductionKernel(),ac=new AbortController();ac.abort();assert.throws(()=>makeSolidMesh(n,options(n),{kernel,signal:ac.signal}),{name:'AbortError'});const late=new AbortController(),wrapped={...kernel,Manifold:new Proxy(kernel.Manifold,{get(target,key,receiver){if(key==='levelSet')return(sdf,...rest)=>target.levelSet(p=>{late.abort();return sdf(p);},...rest);return Reflect.get(target,key,receiver);}})};assert.throws(()=>makeSolidMesh(n,options(n),{kernel:wrapped,signal:late.signal}),{name:'AbortError'});assert.deepEqual(n,before);});
test('Repeated approximation is deterministic in arrays and measurements and does not mutate the source',async()=>{const n=await box(),before=structuredClone(n),a=await run(n),b=await run(n);assert.deepEqual(a,b);assert.deepEqual(n,before);});

const precise = { method: 'precision-wrap-v2', closingRadius: 0, resolution: 0.5 };
test('A certified shell retains a through bore and its exact coordinates in a mirrored affine frame', async () => {
  const node = meshNode(await denseDrilledMesh(1));
  node.transform = [-1.2,.15,0,0,.2,.9,.05,0,.1,0,1.1,0,20,-15,8,1];
  const before = structuredClone(node);
  const {mesh, report} = await run(node, precise);
  assert.equal(report.construction, 'verified-surface');
  assert.equal(report.globalSurfaceDeviationBound, 0);
  assert.equal(report.boundsDifference, 0);
  assert.equal(report.gridCellCount, 0);
  assert.deepEqual(mesh, node.mesh);
  assert.notEqual(mesh.verts, node.mesh.verts);
  assert.notEqual(mesh.triangles, node.mesh.triangles);
  assert.deepEqual(node, before);
  healthy(mesh);
});

test('Planar opening is capped without moving surviving faces, including unindexed STL vertices', async () => {
  const node = await box([4,5,6]);
  const ids = node.mesh.triangles;
  const soup = ids.flatMap(i=>node.mesh.verts.slice(3*i,3*i+3));
  node.mesh = {verts:soup.slice(9), triangles:ids.slice(3).map((_,i)=>i)};
  const original = structuredClone(node);
  const {mesh, report} = await run(node,precise);
  assert.equal(report.construction,'planar-cap');
  assert.equal(report.addedTriangles,1);
  assert.equal(report.boundaryEdgesBefore,3);
  assert.equal(report.globalSurfaceDeviationBound,null);
  assert.deepEqual(mesh.triangles.slice(0,-3).flatMap(i=>mesh.verts.slice(i*3,i*3+3)), original.mesh.verts);
  assert.ok(Math.abs(report.volumeAfter-120)<1e-6);
  assert.deepEqual(node,original);
  healthy(mesh);
});

test('Forced raster reconstruction removes the outward bias on a non-grid-aligned box and still honors offsets',async()=>{
  const node=await box([6.2,5.1,4.4]);
  const old=await run(node,{...precise,method:'voxel-wrap-v1'});
  const result=await run(node,{...precise,method:'voxel-wrap-v2'});
  const inside=await run(node,{...precise,offset:-.2});
  const outside=await run(node,{...precise,offset:.2});
  const target=6.2*5.1*4.4;
  assert.ok(Math.abs(result.report.volumeAfter-target)<Math.abs(old.report.volumeAfter-target)*.25);
  assert.ok(result.report.boundsDifference<.08);
  assert.ok(result.report.sampledSurfaceDeviation.rms<old.report.sampledSurfaceDeviation.rms*.5);
  assert.ok(inside.report.volumeAfter<target && outside.report.volumeAfter>target);
  for(const r of [inside,result,outside]){
    assert.equal(r.report.construction,'subcell-wrap');
    assert.ok(r.report.correctedCells>0);
    healthy(r.mesh);
  }
});

test('Unsupported sheets, intersecting shells and an explicit closing radius stay on the raster path', async()=>{
  const node=await box(), sheet=meshNode({verts:[0,0,0,6,0,0,6,6,0,0,6,0],triangles:[0,1,2,0,2,3]});
  const joined=structuredClone(node);
  joined.mesh.triangles.push(...node.mesh.triangles.map(v=>v+node.mesh.verts.length/3));
  joined.mesh.verts.push(...node.mesh.verts.map(v=>v+1));
  for (const [source,closingRadius] of [[sheet,0],[joined,0],[node,.5]]){
    const r=await run(source,{...precise,closingRadius});
    assert.equal(r.report.construction,'subcell-wrap');
    assert.equal(r.report.detailPreservationGuaranteed,false);
    assert.ok(r.report.volumeAfter>0);
    healthy(r.mesh);
  }
});
